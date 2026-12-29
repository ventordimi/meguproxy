/* MeguProxy — общий код: разбор правил, сопоставление доменов, каталог встроенных списков, цвета. */
"use strict";

const MP = (() => {
  const LISTS_BASE = "https://github.com/ushan0v/forkop-lists/releases/latest/download";

  /* Встроенный каталог списков. tag — имя записи в geosite/geoip. */
  const CATALOG = [
    { key: "ru_blocked_all", name: "RU Blocked (All)", cat: "Регионы", subnets: true },
    { key: "ru_blocked_rkn", name: "RU Blocked (RKN)", cat: "Регионы", subnets: true },
    { key: "ru_blocked_geo", name: "RU Blocked (Geo)", cat: "Регионы", subnets: true },
    { key: "ru_only", name: "RU Only", cat: "Регионы" },
    { key: "ua_blocked", name: "UA Blocked", cat: "Регионы" },
    { key: "ai", name: "AI", cat: "Сервисы", subnets: true },
    { key: "chatgpt", name: "ChatGPT", cat: "Сервисы" },
    { key: "claude", name: "Claude", cat: "Сервисы", subnets: true },
    { key: "cloudflare", name: "Cloudflare", cat: "Сервисы", subnets: true },
    { key: "digitalocean", name: "DigitalOcean", cat: "Сервисы", subnets: true },
    { key: "discord", name: "Discord", cat: "Сервисы", subnets: true },
    { key: "facebook", name: "Facebook", cat: "Сервисы" },
    { key: "gemini", name: "Gemini", cat: "Сервисы" },
    { key: "github", name: "GitHub", cat: "Сервисы" },
    { key: "google_play", name: "Google Play", cat: "Сервисы" },
    { key: "hetzner", name: "Hetzner", cat: "Сервисы", subnets: true },
    { key: "instagram", name: "Instagram", cat: "Сервисы" },
    { key: "ovh", name: "OVH", cat: "Сервисы", subnets: true },
    { key: "roblox", name: "Roblox", cat: "Сервисы", subnets: true },
    { key: "spotify", name: "Spotify", cat: "Сервисы" },
    { key: "supercell", name: "Supercell", cat: "Сервисы" },
    { key: "telegram", name: "Telegram", cat: "Сервисы", subnets: true },
    { key: "tiktok", name: "TikTok", cat: "Сервисы" },
    { key: "twitch", name: "Twitch", cat: "Сервисы" },
    { key: "whatsapp", name: "WhatsApp", cat: "Сервисы", subnets: true },
    { key: "x", name: "X (Twitter)", cat: "Сервисы", subnets: true },
    { key: "youtube", name: "YouTube", cat: "Сервисы" },
    { key: "ads", name: "Ads (реклама и трекеры)", cat: "Блокировка", block: true },
  ];
  CATALOG.forEach(c => { c.tag = c.key.replace(/_/g, "-").toUpperCase(); });
  const catalogByKey = Object.fromEntries(CATALOG.map(c => [c.key, c]));

  const DEFAULTS = {
    enabled: true,
    proxies: [],
    proxyMode: "failover",       // failover | balance | single
    activeProxyId: null,
    rulesText: "",
    lists: [],
    directThirdParty: true,       // не проксировать второстепенные соединения на непроксируемых сайтах
    blockWebRTC: true,            // запрет WebRTC на проксируемых сайтах (утечка реального IP)
  };

  /* ---------- IP ---------- */
  function ip4ToInt(s) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
    if (!m) return null;
    let n = 0;
    for (let i = 1; i <= 4; i++) { const o = +m[i]; if (o > 255) return null; n = n * 256 + o; }
    return n;
  }
  function isIp6(s) { return (s.match(/:/g) || []).length >= 2 && /^[0-9a-f:.]+$/i.test(s); }
  function parseCidr(s) {
    const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(s);
    if (!m) return null;
    const base = ip4ToInt(m[1]), bits = +m[2];
    if (base === null || bits > 32) return null;
    const size = 2 ** (32 - bits);
    const start = Math.floor(base / size) * size;
    return { start, end: start + size - 1 };
  }

  /* ---------- Хосты ---------- */
  function normalizeHost(v) {
    let s = String(v || "").trim().toLowerCase();
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/^[^@]*@/, "");
    if (s.startsWith("[")) { const e = s.indexOf("]"); return e > 0 ? s.slice(1, e) : s; }
    if ((s.match(/:/g) || []).length === 1) s = s.replace(/:\d+$/, "");
    return s.replace(/\.$/, "");
  }

  /* Разбор шаблона хоста. Синтаксис:
     *.site.com   — домен и все поддомены
     site.com     — только этот домен (и www.)
     ~слово       — домен содержит подстроку
     /regex/      — регулярное выражение
     1.2.3.4      — IP
     1.2.3.0/24   — подсеть */
  function parsePattern(raw) {
    let s = String(raw || "").trim();
    if (!s) return null;
    if (s.length > 2 && s.startsWith("/") && s.endsWith("/")) {
      try { return { t: "re", v: s, re: new RegExp(s.slice(1, -1), "i") }; } catch (_) { return null; }
    }
    if (s.startsWith("~")) { const v = s.slice(1).trim().toLowerCase(); return v ? { t: "kw", v } : null; }
    const cidr = parseCidr(s);
    if (cidr) return { t: "cidr", v: s, ...cidr };
    let suffix = false;
    if (s.startsWith("*.")) { suffix = true; s = s.slice(2); }
    else if (s.startsWith(".")) { suffix = true; s = s.slice(1); }
    const h = normalizeHost(s);
    if (!h) return null;
    if (ip4ToInt(h) !== null || isIp6(h)) return { t: "exact", v: h };
    if (!/^[a-z0-9_*-]+(\.[a-z0-9_-]+)*$/i.test(h) && !/^xn--/.test(h)) {
      if (!/^[\p{L}\p{N}_.-]+$/u.test(h)) return null;
    }
    return { t: suffix ? "suffix" : "exact", v: h };
  }

  /* Строка вида "правило // искл1; искл2:443; 1.2.3.0/24" */
  function splitExclusions(line) {
    const m = /(^|[^:])\/\/(.*)$/.exec(line);
    if (!m) return { rule: line.trim(), excl: [] };
    const rule = line.slice(0, m.index + m[1].length).trim();
    const excl = m[2].split(/[;,\s]+/).map(x => x.trim()).filter(Boolean);
    return { rule, excl };
  }

  function parseExclusion(s) {
    s = s.trim().toLowerCase();
    if (!s) return null;
    const cidr = parseCidr(s);
    if (cidr) return { t: "cidr", ...cidr, port: null };
    let host = s, port = null;
    let m = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
    if (m) { host = m[1]; port = m[2] ? +m[2] : null; }
    else if ((m = /^(.+):(\d+)$/.exec(s)) && !isIp6(s)) { host = m[1]; port = +m[2]; }
    let suffix = true;
    if (host.startsWith("*.")) host = host.slice(2);
    host = normalizeHost(host);
    if (!host) return null;
    if (ip4ToInt(host) !== null || isIp6(host)) suffix = false;
    return { t: suffix ? "suffix" : "exact", v: host, port };
  }

  function exclusionMatches(ex, host, port) {
    if (ex.port !== null && ex.port !== undefined && ex.port !== port) return false;
    if (ex.t === "cidr") { const n = ip4ToInt(host); return n !== null && n >= ex.start && n <= ex.end; }
    if (ex.t === "exact") return host === ex.v;
    return host === ex.v || host.endsWith("." + ex.v);
  }

  /* Разбор строки редактора: null — пустая/комментарий; {bad:true} — нераспознанная. */
  function parseLine(line) {
    const s = String(line || "").trim();
    if (!s || s.startsWith("#") || s.startsWith("!")) return null;
    const { rule, excl } = splitExclusions(s);
    const pattern = parsePattern(rule);
    if (!pattern) return { bad: true, text: s };
    const ex = excl.map(parseExclusion).filter(Boolean);
    return { pattern, excl: ex, key: canonical(pattern) };
  }

  function canonical(p) {
    if (p.t === "suffix") return "*." + p.v;
    if (p.t === "kw") return "~" + p.v;
    return p.v;
  }

  /* ---------- Набор правил ---------- */
  class Matcher {
    constructor(name) {
      this.name = name;
      this.exact = new Set(); this.suffix = new Set();
      this.kw = []; this.re = []; this.cidr = [];
      this.excl = [];   // [{pattern, excl}]
      this.size = 0;
    }
    addPattern(p) {
      this.size++;
      switch (p.t) {
        case "exact": this.exact.add(p.v); break;
        case "suffix": this.suffix.add(p.v); break;
        case "kw": this.kw.push(p.v); break;
        case "re": this.re.push(p.re); break;
        case "cidr": this.cidr.push(p); break;
      }
    }
    addLine(line) {
      const r = parseLine(line);
      if (!r || r.bad) return;
      this.addPattern(r.pattern);
      if (r.excl.length) this.excl.push(r);
    }
    /* Быстрое добавление уже канонических записей из списков */
    addEntry(e) {
      if (e.includes("//")) return this.addLine(e);
      const c = e.charCodeAt(0);
      if (c === 42 /* * */ && e.charCodeAt(1) === 46) { this.suffix.add(e.slice(2)); this.size++; return; }
      if (c === 126 || c === 47 || /\/\d+$/.test(e)) { const p = parsePattern(e); if (p) this.addPattern(p); return; }
      this.exact.add(e); this.size++;
    }
    match(host) {
      if (!host) return false;
      if (this.exact.has(host)) return true;
      if (host.startsWith("www.") && this.exact.has(host.slice(4))) return true;
      if (this.suffix.size) {
        let i = -1, h = host;
        if (this.suffix.has(h)) return true;
        while ((i = h.indexOf(".")) !== -1) { h = h.slice(i + 1); if (this.suffix.has(h)) return true; }
      }
      for (const k of this.kw) if (host.includes(k)) return true;
      for (const r of this.re) if (r.test(host)) return true;
      if (this.cidr.length) {
        const n = ip4ToInt(host);
        if (n !== null) for (const c of this.cidr) if (n >= c.start && n <= c.end) return true;
      }
      return false;
    }
  }

  function patternMatches(p, host) {
    const m = new Matcher(""); m.addPattern(p); return m.match(host);
  }

  /* ---------- Списки по ссылке: hosts / adblock / домены / наш синтаксис ---------- */
  function parseListText(text) {
    const out = new Set();
    for (let line of String(text).split(/\r?\n/)) {
      line = line.trim();
      if (!line || line.startsWith("!") || line.startsWith("#") || line.startsWith("[")) continue;
      const l = line.toLowerCase();
      let m = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+([^\s#]+)/.exec(l);
      if (m) { if (m[1] !== "localhost" && m[1] !== "0.0.0.0") out.add("*." + m[1]); continue; }
      if (l.startsWith("||")) {
        const d = l.slice(2).split(/[\^/$:*|]/)[0];
        if (d && d.includes(".")) out.add("*." + d);
        continue;
      }
      if (l.startsWith("@@")) continue;
      m = /^(?:domain|domain-suffix|host-suffix):(.+)$/.exec(l) || /^(?:full|domain-full|host):(.+)$/.exec(l);
      if (m) { out.add((/^(?:full|domain-full|host):/.test(l) ? "" : "*.") + m[1].trim()); continue; }
      const p = parsePattern(l);
      if (!p) continue;
      if (p.t === "exact" && ip4ToInt(p.v) === null && !isIp6(p.v)) out.add("*." + p.v);
      else out.add(canonical(p));
    }
    return Array.from(out);
  }

  /* ---------- Цвета (подстройка под сайт) ---------- */
  function parseColour(c) {
    if (!c) return null;
    if (Array.isArray(c)) return { r: c[0], g: c[1], b: c[2], a: 1 };
    c = String(c).trim();
    let m = /^#([0-9a-f]{3,8})$/i.exec(c);
    if (m) {
      let h = m[1];
      if (h.length <= 4) h = h.split("").map(x => x + x).join("");
      return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
    }
    m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/i.exec(c);
    if (m) {
      let a = m[4] === undefined ? 1 : (m[4].endsWith("%") ? parseFloat(m[4]) / 100 : +m[4]);
      return { r: +m[1], g: +m[2], b: +m[3], a };
    }
    try {
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.fillStyle = "#010203"; ctx.fillStyle = c;
      if (ctx.fillStyle !== "#010203" || /^#?010203$/i.test(c)) return parseColour(ctx.fillStyle);
    } catch (_) {}
    return null;
  }
  const lum = ({ r, g, b }) => {
    const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const mix = (a, b, t) => ({ r: Math.round(a.r + (b.r - a.r) * t), g: Math.round(a.g + (b.g - a.g) * t), b: Math.round(a.b + (b.b - a.b) * t) });
  const css = c => `rgb(${c.r}, ${c.g}, ${c.b})`;

  /* Применить палитру на основе цвета фона сайта */
  function applyPalette(bg) {
    const base = parseColour(bg);
    const root = document.documentElement.style;
    if (!base || base.a < 0.5) return false;
    const dark = lum(base) < 0.4;
    const fg = dark ? { r: 242, g: 243, b: 245 } : { r: 24, g: 25, b: 28 };
    const black = { r: 0, g: 0, b: 0 };
    root.setProperty("--bg", css(base));
    root.setProperty("--card", css(mix(base, fg, dark ? 0.07 : 0.05)));
    root.setProperty("--input", css(dark ? mix(base, black, 0.28) : mix(base, fg, 0.09)));
    root.setProperty("--line", css(mix(base, fg, dark ? 0.16 : 0.14)));
    root.setProperty("--fg", css(fg));
    root.setProperty("--muted", css(mix(fg, base, 0.38)));
    root.setProperty("--chip", css(mix(base, fg, dark ? 0.14 : 0.1)));
    document.documentElement.dataset.scheme = dark ? "dark" : "light";
    return true;
  }

  /* Цвет из темы браузера (если сайт недоступен) */
  async function themeColour(windowId) {
    try {
      const t = await browser.theme.getCurrent(windowId);
      const c = t && t.colors;
      if (c) return c.toolbar || c.frame || c.popup || c.ntp_background || null;
    } catch (_) {}
    return null;
  }

  /* Функция, внедряемая во вкладку: цвет сайта (meta theme-color → верхний широкий элемент → body → html) */
  function pageColourProbe() {
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const sel = dark ? 'meta[name="theme-color"][media*="dark"]' : 'meta[name="theme-color"][media*="light"]';
    const meta = document.querySelector(sel) || document.querySelector('meta[name="theme-color"]:not([media])');
    const out = { theme: meta ? meta.content : null, page: null };
    const ok = el => {
      if (!(el instanceof Element)) return null;
      const st = getComputedStyle(el);
      if (st.backgroundColor === "rgba(0, 0, 0, 0)" || st.backgroundColor === "transparent" || st.opacity === "0") return null;
      return st.backgroundColor;
    };
    const minW = innerWidth * 0.9;
    const cand = document.elementsFromPoint(innerWidth / 2, 3)
      .filter(e => e instanceof HTMLElement && e.offsetWidth >= minW && e.offsetHeight >= 20);
    for (const el of cand.concat([document.body, document.documentElement])) {
      const c = ok(el);
      if (c && !/rgba\([^)]*,\s*0(\.0+)?\)$/.test(c)) { out.page = c; break; }
    }
    return out;
  }

  async function adaptToTab(tab) {
    let colour = null;
    if (tab && /^https?:/.test(tab.url || "")) {
      try {
        const [res] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: pageColourProbe });
        const r = res && res.result;
        if (r) {
          const page = parseColour(r.page), theme = parseColour(r.theme);
          colour = (page && page.a >= 0.5) ? r.page : (theme ? r.theme : null);
        }
      } catch (_) {}
    }
    if (!colour) colour = await themeColour(tab && tab.windowId);
    if (!colour) colour = matchMedia("(prefers-color-scheme: light)").matches ? "#f2f3f5" : "#1e1f22";
    applyPalette(colour);
  }


  /* ---------- SVG-иконки (вместо эмодзи) ---------- */
  const C = (r, cx = 12, cy = 12) => ["circle", { cx, cy, r }];
  const P = d => ["path", { d }];
  const ICONS = {
    ok: [C(9), P("M8 12.5l2.7 2.7L16.2 9.6")],
    no: [C(9), P("M9 9l6 6M15 9l-6 6")],
    block: [C(9), P("M5.7 5.7l12.6 12.6")],
    key: [C(3.5, 8, 15), P("M10.6 12.4L19 4M15.5 7.5l2.2 2.2M13.4 9.6l2 2")],
    up: [P("M12 19V5M6 11l6-6 6 6")],
    edit: [P("M4 20h4L19 9l-4-4L4 16v4z"), P("M13 7l4 4")],
    close: [P("M6 6l12 12M18 6L6 18")],
    refresh: [P("M20 12a8 8 0 1 1-2.34-5.66"), P("M20 4v5h-5")],
    warn: [P("M12 3.5L21.5 20h-19L12 3.5z"), P("M12 10v4.5"), P("M12 17.3v.2")],
    search: [C(7, 11, 11), P("M20.5 20.5l-4.6-4.6")],
    dot: [["circle", { cx: 12, cy: 12, r: 5, fill: "currentColor", stroke: "none" }]],
    plus: [P("M12 5v14M5 12h14")],
  };
  const SVGNS = "http://www.w3.org/2000/svg";
  function icon(name, cls) {
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "ic ic-" + name + (cls ? " " + cls : ""));
    for (const [tag, attrs] of ICONS[name] || []) {
      const e = document.createElementNS(SVGNS, tag);
      for (const k in attrs) e.setAttribute(k, attrs[k]);
      svg.appendChild(e);
    }
    return svg;
  }
  /* <span data-icon="search"></span> в разметке → SVG */
  function hydrateIcons(root) {
    (root || document).querySelectorAll("[data-icon]").forEach(el => {
      if (el.firstChild && el.firstChild.nodeName === "svg") return;
      el.prepend(icon(el.dataset.icon));
    });
  }
  /* Текст с иконкой спереди */
  function withIcon(el, name, text) {
    el.textContent = "";
    el.appendChild(icon(name));
    if (text) el.appendChild(document.createTextNode(text));
    return el;
  }

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function listHeader(l) { return l.kind === "builtin" ? l.name : (l.url || l.name); }

  return {
    LISTS_BASE, CATALOG, catalogByKey, DEFAULTS,
    ip4ToInt, parseCidr, normalizeHost, parsePattern, parseLine, parseExclusion, exclusionMatches,
    splitExclusions, canonical, Matcher, patternMatches, parseListText,
    parseColour, applyPalette, adaptToTab, themeColour, uid, listHeader, icon, hydrateIcons, withIcon,
  };
})();
if (typeof module !== "undefined") module.exports = MP;
