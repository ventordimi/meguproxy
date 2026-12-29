/* MeguProxy 2 — фоновый скрипт */
"use strict";

const S = {
  enabled: true, proxies: [], proxyMode: "failover", activeProxyId: null,
  rulesText: "", lists: [], directThirdParty: true, blockWebRTC: true,
};
let userM = new MP.Matcher("Мои правила");
let proxyMs = [];   // Matcher для списков «проксировать»
let blockMs = [];   // Matcher для списков «блокировать»
let exclRules = []; // правила с исключениями «// ...»

/* ---------------- Хранилище и миграция ---------------- */

const dataKey = id => "listData_" + id;

async function migrate() {
  const st = await browser.storage.local.get(null);
  if (st.schema >= 2) return;
  const out = { schema: 2 };
  // прокси из 1.x
  if (!Array.isArray(st.proxies) || !st.proxies.length) {
    const c = st.proxyConfig || { type: "socks", host: "127.0.0.1", port: 1080, username: "", password: "" };
    out.proxies = [{
      id: MP.uid(), name: "Прокси 1", type: c.type === "socks" ? "socks" : (c.type || "socks"),
      host: c.host || "127.0.0.1", port: Number(c.port) || 1080,
      username: c.username || "", password: c.password || "", enabled: true,
    }];
    out.activeProxyId = out.proxies[0].id;
  }
  if (typeof st.rulesText !== "string") {
    out.rulesText = (Array.isArray(st.proxyRules) ? st.proxyRules : []).map(r => String(r).trim()).filter(Boolean).join("\n");
  }
  if (!Array.isArray(st.lists)) {
    out.lists = [];
    for (const l of (Array.isArray(st.proxyLists) ? st.proxyLists : [])) {
      if (!l || !l.url) continue;
      const id = "u" + (l.id || MP.uid());
      const entries = (l.domains || []).map(d => {
        d = String(d).trim().toLowerCase();
        return d.startsWith("*.") || MP.ip4ToInt(d) !== null ? d : "*." + d;
      });
      out.lists.push({ id, kind: "url", url: l.url, name: l.url, action: l.type === "block" ? "block" : "proxy", count: entries.length, updatedAt: Date.now() });
      out[dataKey(id)] = { entries, added: [], removed: [] };
    }
  }
  if (typeof st.enabled !== "boolean") out.enabled = true;
  if (typeof st.directThirdParty !== "boolean") out.directThirdParty = true;
  if (typeof st.blockWebRTC !== "boolean") out.blockWebRTC = true;
  if (!st.proxyMode) out.proxyMode = "failover";
  await browser.storage.local.set(out);
}

async function loadAll() {
  const st = await browser.storage.local.get(["enabled", "proxies", "proxyMode", "activeProxyId", "rulesText", "lists", "directThirdParty", "blockWebRTC"]);
  Object.assign(S, MP.DEFAULTS, st);
  const keys = S.lists.map(l => dataKey(l.id));
  const data = keys.length ? await browser.storage.local.get(keys) : {};
  rebuild(data);
}

function effectiveEntries(d) {
  if (!d) return [];
  const removed = new Set(d.removed || []);
  const res = (d.entries || []).filter(e => !removed.has(e));
  for (const a of d.added || []) res.push(a);
  return res;
}

function rebuild(data) {
  userM = new MP.Matcher("Мои правила");
  exclRules = [];
  for (const line of S.rulesText.split("\n")) userM.addLine(line);
  exclRules.push(...userM.excl);
  proxyMs = []; blockMs = [];
  for (const l of S.lists) {
    const m = new MP.Matcher(MP.listHeader(l));
    const d = data[dataKey(l.id)];
    for (const e of effectiveEntries(d)) m.addEntry(e);
    exclRules.push(...m.excl);
    (l.action === "block" ? blockMs : proxyMs).push(m);
  }
  refreshAllIcons();
}

let reloadTimer = null;
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const relevant = Object.keys(changes).some(k =>
    k.startsWith("listData_") || ["enabled", "proxies", "proxyMode", "activeProxyId", "rulesText", "lists", "directThirdParty", "blockWebRTC"].includes(k));
  if (!relevant) return;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(loadAll, 150);
});

/* ---------------- Сопоставление ---------------- */

function proxiedBy(host) {
  if (!host) return null;
  if (userM.match(host)) return userM.name;
  for (const m of proxyMs) if (m.match(host)) return m.name;
  return null;
}
function blockedBy(host) {
  for (const m of blockMs) if (m.match(host)) return m.name;
  return null;
}

function hostOf(u) {
  try { const x = new URL(u); return x.hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch (_) { return ""; }
}
function portOf(u) {
  try {
    const x = new URL(u);
    if (x.port) return +x.port;
    return { "https:": 443, "wss:": 443, "http:": 80, "ws:": 80 }[x.protocol] || null;
  } catch (_) { return null; }
}

function excludedOn(top, host, port) {
  if (!top) return false;
  for (const r of exclRules) {
    if (!MP.patternMatches(r.pattern, top)) continue;
    for (const ex of r.excl) if (MP.exclusionMatches(ex, host, port)) return true;
  }
  return false;
}

/* ---------------- Прокси ---------------- */

function toInfo(p) {
  const type = p.type === "socks4" ? "socks4" : p.type === "socks" ? "socks" : p.type === "https" ? "https" : "http";
  const info = { type, host: p.host, port: Number(p.port), failoverTimeout: 5 };
  if (type === "socks" || type === "socks4") {
    info.proxyDNS = true;
    if (p.username) { info.username = p.username; info.password = p.password || ""; }
  } else if (p.username) {
    info.proxyAuthorizationHeader = "Basic " + btoa(unescape(encodeURIComponent(p.username + ":" + (p.password || ""))));
  }
  return info;
}

function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }

function proxyChain(host) {
  const on = S.proxies.filter(p => p.enabled && p.host && p.port);
  if (!on.length) return null;
  let chain;
  if (S.proxyMode === "single") {
    const a = on.find(p => p.id === S.activeProxyId) || on[0];
    chain = [a];
  } else if (S.proxyMode === "balance") {
    const i = hash(host) % on.length;
    chain = on.slice(i).concat(on.slice(0, i));
  } else {
    chain = on;
  }
  return chain.map(toInfo);
}

/* ---------------- Состояние вкладок и иконки ---------------- */

const tabTop = {};    // tabId -> хост основного сайта
const tabState = {};  // tabId -> {top, topProxied, sub:Set}
const tabDomains = {};// tabId -> Set всех хостов вкладки

function iconSet(name) {
  const p = {};
  for (const s of [16, 32, 48, 64, 96, 128]) p[s] = `icons/${name}-${s}.png`;
  return p;
}
function stateIcon(st) {
  if (!S.enabled) return "off";
  if (!st) return "direct";
  if (st.topProxied) return "on";
  if (st.sub && st.sub.size) return "partial";
  return "direct";
}
const lastIcon = {};
function setTabIcon(tabId) {
  if (tabId < 0) return;
  const name = stateIcon(tabState[tabId]);
  lastIcon[tabId] = name;
  browser.action.setIcon({ tabId, path: iconSet(name) }).catch(() => {});
  const st = tabState[tabId];
  let title = "MeguProxy";
  if (!S.enabled) title += " — выключено";
  else if (name === "on") title += " — сайт проксируется";
  else if (name === "partial") title += ` — проксируются отдельные соединения (${st.sub.size})`;
  else title += " — сайт не проксируется";
  browser.action.setTitle({ tabId, title }).catch(() => {});
}
async function refreshAllIcons() {
  const tabs = await browser.tabs.query({}).catch(() => []);
  for (const t of tabs) {
    if (!tabState[t.id] && /^https?:/.test(t.url || "")) {
      const h = hostOf(t.url);
      tabState[t.id] = { top: h, topProxied: false, sub: new Set() };
      tabTop[t.id] = h;
    }
    const st = tabState[t.id];
    if (st) st.topProxied = !!proxiedBy(st.top);
    setTabIcon(t.id);
  }
}

browser.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url && !/^https?:/.test(info.url)) { delete tabState[tabId]; delete tabTop[tabId]; }
  if (info.url || info.status) setTabIcon(tabId);
});
browser.tabs.onRemoved.addListener(tabId => {
  delete tabTop[tabId]; delete tabState[tabId]; delete tabDomains[tabId]; delete lastIcon[tabId];
});

/* ---------------- Решение по запросу ---------------- */

function topHostFor(d) {
  if (d.type === "main_frame") return hostOf(d.url);
  if (Array.isArray(d.frameAncestors) && d.frameAncestors.length) {
    const h = hostOf(d.frameAncestors[d.frameAncestors.length - 1].url);
    if (h) return h;
  }
  if (d.tabId >= 0 && tabTop[d.tabId]) return tabTop[d.tabId];
  return d.documentUrl ? hostOf(d.documentUrl) : "";
}

/* Пойдёт ли соединение с host через прокси, если основной сайт вкладки — top */
function wouldProxy(host, top, main, tabId, port) {
  if (!proxiedBy(host)) return false;
  if (!main && top && top !== host) {
    if (excludedOn(top, host, port)) return false;
    if (S.directThirdParty && tabId >= 0 && !proxiedBy(top)) return false;
  }
  return true;
}

function onRequest(d) {
  if (!S.enabled) return { type: "direct" };
  const host = hostOf(d.url);
  if (!host) return { type: "direct" };
  const main = d.type === "main_frame";
  const top = topHostFor(d);

  if (main && d.tabId >= 0) {
    tabTop[d.tabId] = host;
    tabState[d.tabId] = { top: host, topProxied: false, sub: new Set() };
  }

  const chain = wouldProxy(host, top, main, d.tabId, portOf(d.url)) ? proxyChain(host) : null;
  if (d.tabId >= 0) {
    const st = tabState[d.tabId];
    if (main && st) { st.topProxied = !!chain; setTabIcon(d.tabId); }
    else if (st && chain && !st.topProxied && !st.sub.has(host)) { st.sub.add(host); setTabIcon(d.tabId); }
  }
  if (!chain) return { type: "direct" };
  return chain.concat([{ type: "direct" }]);
}

browser.proxy.onRequest.addListener(onRequest, { urls: ["<all_urls>"] });
browser.proxy.onError.addListener(e => { browser.storage.local.set({ lastProxyError: String(e && e.message || e) }).catch(() => {}); });

/* Авторизация HTTP-прокси, если сервер запросил её */
browser.webRequest.onAuthRequired.addListener(d => {
  if (!d.isProxy || !d.proxyInfo) return {};
  const p = S.proxies.find(x => x.host === d.proxyInfo.host && Number(x.port) === Number(d.proxyInfo.port) && x.username);
  return p ? { authCredentials: { username: p.username, password: p.password || "" } } : {};
}, { urls: ["<all_urls>"] }, ["blocking"]);

/* Блокировка и сбор доменов вкладки */
browser.webRequest.onBeforeRequest.addListener(d => {
  const host = hostOf(d.url);
  if (d.tabId >= 0 && host) {
    if (d.type === "main_frame") tabDomains[d.tabId] = new Set();
    (tabDomains[d.tabId] || (tabDomains[d.tabId] = new Set())).add(host);
  }
  if (S.enabled && host && blockMs.length && blockedBy(host)) return { cancel: true };
  return {};
}, { urls: ["<all_urls>"] }, ["blocking"]);

/* ---------------- Загрузка списков ---------------- */

function readVarint(b, pos) {
  let r = 0, mul = 1, c;
  do { c = b[pos.i++]; r += (c & 0x7f) * mul; mul *= 128; } while (c & 0x80);
  return r;
}
function* pbFields(b, start, end) {
  const pos = { i: start };
  while (pos.i < end) {
    const key = readVarint(b, pos), f = Math.floor(key / 8), t = key & 7;
    if (t === 0) { yield [f, t, readVarint(b, pos)]; }
    else if (t === 2) { const l = readVarint(b, pos); const s = pos.i; pos.i += l; yield [f, t, s, s + l]; }
    else if (t === 5) { pos.i += 4; } else if (t === 1) { pos.i += 8; }
    else throw new Error("protobuf wire type " + t);
  }
}
const td = new TextDecoder();

function geositeExtract(buf, tags) {
  const b = new Uint8Array(buf), out = {};
  for (const [f, , s, e] of pbFields(b, 0, b.length)) {
    if (f !== 1) continue;
    let tag = null, doms = [];
    for (const [f2, , s2, e2] of pbFields(b, s, e)) {
      if (f2 === 1) { tag = td.decode(b.subarray(s2, e2)).toUpperCase(); if (!tags.has(tag)) break; }
      else if (f2 === 2) doms.push([s2, e2]);
    }
    if (!tag || !tags.has(tag)) continue;
    const res = [];
    for (const [s2, e2] of doms) {
      let type = 0, val = "";
      for (const [f3, t3, a, z] of pbFields(b, s2, e2)) {
        if (f3 === 1 && t3 === 0) type = a;
        else if (f3 === 2 && t3 === 2) val = td.decode(b.subarray(a, z));
      }
      if (!val) continue;
      if (type === 0) res.push("~" + val.toLowerCase());
      else if (type === 1) res.push("/" + val + "/");
      else if (type === 2) res.push("*." + val.toLowerCase());
      else res.push(val.toLowerCase());
    }
    out[tag] = res;
  }
  return out;
}

function geoipExtract(buf, tags) {
  const b = new Uint8Array(buf), out = {};
  for (const [f, , s, e] of pbFields(b, 0, b.length)) {
    if (f !== 1) continue;
    let tag = null; const nets = [];
    for (const [f2, , s2, e2] of pbFields(b, s, e)) {
      if (f2 === 1) tag = td.decode(b.subarray(s2, e2)).toUpperCase();
      else if (f2 === 2) {
        let ip = null, prefix = 0;
        for (const [f3, t3, a, z] of pbFields(b, s2, e2)) {
          if (f3 === 1 && t3 === 2) ip = b.subarray(a, z);
          else if (f3 === 2 && t3 === 0) prefix = a;
        }
        if (ip && ip.length === 4) nets.push(`${ip[0]}.${ip[1]}.${ip[2]}.${ip[3]}/${prefix}`);
      }
    }
    if (tag && tags.has(tag)) out[tag] = nets;
  }
  return out;
}

async function fetchBuf(url) {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.arrayBuffer();
}

let updating = null;
async function updateLists(ids, force) {
  if (updating) await updating.catch(() => {});
  updating = (async () => {
    const st = await browser.storage.local.get("lists");
    const lists = Array.isArray(st.lists) ? st.lists : [];
    const now = Date.now();
    const todo = lists.filter(l => (ids ? ids.includes(l.id) : true) && (force || !l.updatedAt || now - l.updatedAt > 12 * 3600e3));
    if (!todo.length) return { ok: true, updated: 0 };
    const set = {};
    let updated = 0;

    const builtins = todo.filter(l => l.kind === "builtin");
    if (builtins.length) {
      const tags = new Set(builtins.map(l => MP.catalogByKey[l.key] && MP.catalogByKey[l.key].tag).filter(Boolean));
      try {
        const site = geositeExtract(await fetchBuf(MP.LISTS_BASE + "/geosite.dat"), tags);
        let ip = {};
        if (builtins.some(l => MP.catalogByKey[l.key] && MP.catalogByKey[l.key].subnets)) {
          try { ip = geoipExtract(await fetchBuf(MP.LISTS_BASE + "/geoip.dat"), tags); } catch (_) {}
        }
        const old = await browser.storage.local.get(builtins.map(l => dataKey(l.id)));
        for (const l of builtins) {
          const tag = MP.catalogByKey[l.key] && MP.catalogByKey[l.key].tag;
          const entries = (site[tag] || []).concat(ip[tag] || []);
          if (!entries.length) { l.error = "Список пуст или не найден"; continue; }
          const prev = old[dataKey(l.id)] || {};
          set[dataKey(l.id)] = { entries, added: prev.added || [], removed: prev.removed || [] };
          l.count = entries.length; l.updatedAt = now; l.error = ""; updated++;
        }
      } catch (e) {
        builtins.forEach(l => { l.error = "Ошибка загрузки: " + (e.message || e); });
      }
    }

    for (const l of todo.filter(x => x.kind === "url")) {
      try {
        const r = await fetch(l.url, { cache: "no-store" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const entries = MP.parseListText(await r.text());
        if (!entries.length) throw new Error("в файле не найдено адресов");
        const prev = (await browser.storage.local.get(dataKey(l.id)))[dataKey(l.id)] || {};
        set[dataKey(l.id)] = { entries, added: prev.added || [], removed: prev.removed || [] };
        l.count = entries.length; l.updatedAt = now; l.error = ""; updated++;
      } catch (e) {
        l.error = "Ошибка загрузки: " + (e.message || e);
      }
    }
    // списки могли измениться, пока шла загрузка: применяем только к существующим
    const cur = (await browser.storage.local.get("lists")).lists || [];
    const byId = Object.fromEntries(todo.map(l => [l.id, l]));
    const merged = cur.map(l => byId[l.id] ? { ...l, count: byId[l.id].count, updatedAt: byId[l.id].updatedAt, error: byId[l.id].error } : l);
    for (const k of Object.keys(set)) if (!merged.some(l => dataKey(l.id) === k)) delete set[k];
    set.lists = merged;
    await browser.storage.local.set(set);
    const errors = todo.filter(l => l.error).map(l => MP.listHeader(l) + ": " + l.error);
    return { ok: !errors.length, updated, errors };
  })();
  return updating;
}

async function addList(spec) {
  const st = await browser.storage.local.get("lists");
  const lists = Array.isArray(st.lists) ? st.lists : [];
  let l;
  if (spec.kind === "builtin") {
    const c = MP.catalogByKey[spec.key];
    if (!c) return { ok: false, error: "Неизвестный список" };
    if (lists.some(x => x.kind === "builtin" && x.key === spec.key)) return { ok: true, exists: true };
    l = { id: "b_" + spec.key, kind: "builtin", key: spec.key, name: c.name, action: spec.action || (c.block ? "block" : "proxy"), count: 0, updatedAt: 0 };
  } else {
    const url = String(spec.url || "").trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: "Нужна ссылка http(s)" };
    if (lists.some(x => x.url === url)) return { ok: true, exists: true };
    l = { id: "u" + MP.uid(), kind: "url", url, name: url, action: spec.action === "block" ? "block" : "proxy", count: 0, updatedAt: 0 };
  }
  lists.push(l);
  await browser.storage.local.set({ lists, [dataKey(l.id)]: { entries: [], added: spec.added || [], removed: [] } });
  const r = await updateLists([l.id], true);
  return { ...r, id: l.id };
}

async function removeLists(ids) {
  const st = await browser.storage.local.get("lists");
  const lists = (st.lists || []).filter(l => !ids.includes(l.id));
  await browser.storage.local.set({ lists });
  await browser.storage.local.remove(ids.map(dataKey));
  return { ok: true };
}

/* ---------------- Сообщения от интерфейса ---------------- */

browser.runtime.onMessage.addListener((msg, sender) => {
  switch (msg && msg.action) {
    case "tabInfo": {
      const st = tabState[msg.tabId];
      const all = Array.from(tabDomains[msg.tabId] || []);
      return Promise.resolve({
        top: st ? st.top : null,
        topProxied: st ? st.topProxied : false,
        sub: st ? Array.from(st.sub) : [],
        unproxied: all.filter(h => !proxiedBy(h) && !blockedBy(h)),
      });
    }
    case "checkHost": {
      const h = MP.normalizeHost(String(msg.host || "").replace(/^\*\./, ""));
      return Promise.resolve({ host: h, proxiedBy: proxiedBy(h), blockedBy: blockedBy(h) });
    }
    case "webrtc": {
      // Блокировать WebRTC в кадре, если вкладка или сам кадр идут через прокси
      if (!S.enabled || !S.blockWebRTC || !sender || !sender.tab) return Promise.resolve({ block: false });
      const tabId = sender.tab.id;
      const top = tabTop[tabId] || hostOf(sender.tab.url || "");
      const frame = hostOf(sender.url || "") || top;
      const has = !!(S.proxies || []).some(p => p.enabled && p.host && p.port);
      const block = has && (wouldProxy(top, top, true, tabId, null) || (frame !== top && wouldProxy(frame, top, false, tabId, null)));
      return Promise.resolve({ block });
    }
    case "addList": return addList(msg);
    case "removeLists": return removeLists(msg.ids || []);
    case "updateLists": return updateLists(msg.ids || null, !!msg.force);
  }
  return false;
});

browser.alarms.create("updateLists", { periodInMinutes: 60 });
browser.alarms.onAlarm.addListener(a => { if (a.name === "updateLists") updateLists(null, false).catch(() => {}); });

/* ---------------- Запуск ---------------- */

(async () => {
  try { await browser.proxy.settings.clear({}); } catch (_) {}  // убрать PAC, оставшийся от версии 1.x
  await migrate();
  await loadAll();
  updateLists(null, false).catch(() => {});
})();
