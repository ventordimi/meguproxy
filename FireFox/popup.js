"use strict";
document.addEventListener("DOMContentLoaded", async () => {
  const $ = id => document.getElementById(id);
  MP.hydrateIcons();
  const setStatusIcon = n => { $("statusIcon").textContent = ""; $("statusIcon").appendChild(MP.icon(n)); };
  let activeTab = null;
  let st = {};

  /* --- цвет сайта --- */
  try { [activeTab] = await browser.tabs.query({ active: true, currentWindow: true }); } catch (_) {}
  MP.adaptToTab(activeTab);

  /* --- вкладки --- */
  document.querySelectorAll(".tab").forEach(t => t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(x => x.classList.toggle("active", x === t));
    document.querySelectorAll(".panel").forEach(p => p.classList.toggle("active", p.id === t.dataset.p));
    browser.storage.local.set({ popupTab: t.dataset.p }).catch(() => {});
  }));

  function flash(el, text, bad) {
    el.textContent = text; el.className = "hint" + (bad ? " bad" : "");
    setTimeout(() => { if (el.textContent === text) el.textContent = ""; }, 2500);
  }

  /* --- выключатель --- */
  function renderEnabled() {
    $("enabled").checked = st.enabled !== false;
    $("enabledText").textContent = st.enabled !== false ? "Вкл" : "Выкл";
    document.body.classList.toggle("disabled", st.enabled === false);
  }
  $("enabled").addEventListener("change", async () => {
    st.enabled = $("enabled").checked;
    renderEnabled();
    await browser.storage.local.set({ enabled: st.enabled });
  });

  /* ================= Правила ================= */
  const normalize = v => MP.normalizeHost(String(v || "").replace(/^\*\./, ""));
  const toGui = v => { const h = normalize(v); return h ? "*." + h : ""; };

  async function refreshStatus() {
    const v = $("domainInput").value.trim();
    if (!v) { setStatusIcon("no"); $("why").textContent = ""; return; }
    const r = await browser.runtime.sendMessage({ action: "checkHost", host: v });
    if (r.blockedBy) { setStatusIcon("block"); $("why").textContent = "Блокируется: " + r.blockedBy; }
    else if (r.proxiedBy) { setStatusIcon("ok"); $("why").textContent = "Проксируется: " + r.proxiedBy; }
    else { setStatusIcon("no"); $("why").textContent = "Не проксируется"; }
  }

  async function refreshTabLine() {
    if (!activeTab || !/^https?:/.test(activeTab.url || "")) { $("tabText").textContent = "Служебная страница"; return; }
    const r = await browser.runtime.sendMessage({ action: "tabInfo", tabId: activeTab.id });
    let icon = "direct", text = "Основной сайт идёт напрямую";
    if (st.enabled === false) { icon = "off"; text = "Расширение выключено"; }
    else if (r.topProxied) { icon = "on"; text = "Основной сайт проксируется"; }
    else if (r.sub.length) { icon = "partial"; text = `Сайт напрямую, через прокси ${r.sub.length} соедин.`; $("tabText").title = r.sub.join("\n"); }
    $("tabIcon").src = `icons/${icon}-32.png`;
    $("tabText").textContent = text;
  }

  async function reloadIfMatches(rule) {
    if (!activeTab || !activeTab.url) return;
    try {
      const h = new URL(activeTab.url).hostname;
      const p = MP.parsePattern(rule);
      if (p && MP.patternMatches(p, h)) await browser.tabs.reload(activeTab.id);
    } catch (_) {}
  }

  function userKeys(text) {
    return new Set(text.split("\n").map(l => MP.parseLine(l)).filter(r => r && !r.bad).map(r => r.key));
  }

  $("addRuleBtn").addEventListener("click", async () => {
    const rule = toGui($("domainInput").value);
    if (!rule) return flash($("rulesStatus"), "Пустое правило", true);
    $("domainInput").value = rule;
    const { rulesText = "" } = await browser.storage.local.get("rulesText");
    if (userKeys(rulesText).has(rule)) { flash($("rulesStatus"), "Уже есть"); return; }
    await browser.storage.local.set({ rulesText: rulesText.replace(/\s*$/, "") + (rulesText.trim() ? "\n" : "") + rule });
    flash($("rulesStatus"), "Добавлено");
    setTimeout(() => { refreshStatus(); reloadIfMatches(rule); }, 250);
  });

  $("addAllBtn").addEventListener("click", async () => {
    if (!activeTab) return;
    const r = await browser.runtime.sendMessage({ action: "tabInfo", tabId: activeTab.id });
    const { rulesText = "" } = await browser.storage.local.get("rulesText");
    const have = userKeys(rulesText);
    const add = [...new Set((r.unproxied || []).map(toGui).filter(x => x && !have.has(x)))];
    if (!add.length) return flash($("rulesStatus"), "Новых доменов нет");
    await browser.storage.local.set({ rulesText: rulesText.replace(/\s*$/, "") + (rulesText.trim() ? "\n" : "") + add.join("\n") });
    flash($("rulesStatus"), "Добавлено: " + add.length);
    setTimeout(() => browser.tabs.reload(activeTab.id), 250);
  });

  $("removeRuleBtn").addEventListener("click", async () => {
    const rule = toGui($("domainInput").value);
    if (!rule) return flash($("rulesStatus"), "Пустое правило", true);
    const host = normalize(rule);
    const keys = new Set([rule, host, "www." + host]);
    const { rulesText = "" } = await browser.storage.local.get("rulesText");
    const lines = rulesText.split("\n");
    const kept = lines.filter(l => { const p = MP.parseLine(l); return !(p && !p.bad && keys.has(p.key)); });
    let removed = lines.length - kept.length;
    const set = {};
    if (removed) set.rulesText = kept.join("\n");
    // убрать эту же запись из списков (сохранится как правка списка)
    const { lists = [] } = await browser.storage.local.get("lists");
    const data = lists.length ? await browser.storage.local.get(lists.map(l => "listData_" + l.id)) : {};
    for (const l of lists.filter(x => x.action === "proxy")) {
      const k = "listData_" + l.id, d = data[k];
      if (!d) continue;
      const hit = [...keys].filter(x => (d.entries || []).includes(x) || (d.added || []).includes(x));
      if (!hit.length) continue;
      set[k] = { ...d, added: (d.added || []).filter(x => !keys.has(x)), removed: [...new Set([...(d.removed || []), ...hit.filter(x => (d.entries || []).includes(x))])] };
      removed += hit.length;
    }
    if (!removed) { flash($("rulesStatus"), "Такого правила нет", true); }
    else { await browser.storage.local.set(set); flash($("rulesStatus"), "Удалено"); }
    setTimeout(async () => {
      await refreshStatus();
      const r = await browser.runtime.sendMessage({ action: "checkHost", host });
      if (r.proxiedBy) flash($("rulesStatus"), "Домен ещё попадает под: " + r.proxiedBy, true);
      reloadIfMatches(rule);
    }, 300);
  });

  $("openEditorBtn").addEventListener("click", () => { browser.tabs.create({ url: "editor.html" }); window.close(); });
  $("domainInput").addEventListener("input", refreshStatus);

  /* ================= Прокси ================= */
  let editingId = null;
  const typeName = { socks: "SOCKS5", socks4: "SOCKS4", http: "HTTP", https: "HTTPS" };
  const modeNotes = {
    failover: "Все включённые прокси работают вместе: используется первый, при его недоступности — следующий.",
    balance: "Сайты распределяются между включёнными прокси, остальные служат резервом.",
    single: "Работает только отмеченный прокси.",
  };

  function renderProxies() {
    const box = $("proxyList"); box.textContent = "";
    $("proxyMode").value = st.proxyMode || "failover";
    $("modeNote").textContent = modeNotes[$("proxyMode").value];
    const single = $("proxyMode").value === "single";
    const list = st.proxies || [];
    if (!list.length) { const e = document.createElement("div"); e.className = "muted"; e.style.textAlign = "center"; e.style.padding = "8px"; e.textContent = "Прокси пока нет"; box.appendChild(e); }
    list.forEach((p, i) => {
      const row = document.createElement("div");
      const isActive = single ? (p.id === st.activeProxyId || (!list.some(x => x.id === st.activeProxyId) && i === 0)) : p.enabled;
      row.className = "proxy" + (isActive ? "" : " off");
      const sel = document.createElement("input");
      sel.type = single ? "radio" : "checkbox"; sel.name = "ap"; sel.checked = isActive;
      sel.title = single ? "Использовать этот прокси" : "Включён";
      sel.addEventListener("change", () => {
        if (single) { st.activeProxyId = p.id; p.enabled = true; save({ activeProxyId: p.id, proxies: list }); }
        else { p.enabled = sel.checked; save({ proxies: list }); }
      });
      const inf = document.createElement("div"); inf.className = "pinfo";
      const n = document.createElement("div"); n.className = "pname"; n.textContent = p.name || `${p.host}:${p.port}`;
      const a = document.createElement("div"); a.className = "paddr"; a.textContent = `${typeName[p.type] || p.type} · ${p.host}:${p.port}`;
      if (p.username) { const k = MP.icon("key"); a.appendChild(k); a.title = "С авторизацией"; }
      inf.append(n, a);
      const btn = (t, title, fn, cls) => { const b = document.createElement("button"); b.className = "ib " + (cls || ""); b.appendChild(MP.icon(t)); b.title = title; b.addEventListener("click", fn); return b; };
      row.append(sel, inf,
        btn("up", "Выше", () => { if (i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; save({ proxies: list }); } }),
        btn("edit", "Изменить", () => openForm(p)),
        btn("close", "Удалить", () => { if (confirm(`Удалить прокси «${p.name || p.host}»?`)) save({ proxies: list.filter(x => x.id !== p.id) }); }, "del"));
      box.appendChild(row);
    });
  }

  async function save(obj) {
    Object.assign(st, obj);
    await browser.storage.local.set(obj);
    renderProxies();
  }

  function openForm(p) {
    editingId = p ? p.id : null;
    $("fName").value = p ? p.name || "" : "";
    $("fType").value = p ? p.type : "socks";
    $("fHost").value = p ? p.host : "";
    $("fPort").value = p ? p.port : "";
    $("fUser").value = p ? p.username || "" : "";
    $("fPass").value = p ? p.password || "" : "";
    $("proxyForm").classList.add("open");
    $("fHost").focus();
  }
  $("addProxyBtn").addEventListener("click", () => openForm(null));
  $("fCancel").addEventListener("click", () => $("proxyForm").classList.remove("open"));
  $("fSave").addEventListener("click", async () => {
    let host = $("fHost").value.trim(), port = Number($("fPort").value);
    const m = /^(.+):(\d+)$/.exec(host);
    if (m && !port) { host = m[1]; port = +m[2]; }
    if (!host || !port || port > 65535) return flash($("proxyStatus"), "Заполните хост и порт", true);
    const list = st.proxies || [];
    const data = { name: $("fName").value.trim(), type: $("fType").value, host, port, username: $("fUser").value.trim(), password: $("fPass").value };
    if (editingId) { const p = list.find(x => x.id === editingId); if (p) Object.assign(p, data); }
    else list.push({ id: MP.uid(), enabled: true, ...data });
    const extra = {};
    if (!st.activeProxyId || !list.some(x => x.id === st.activeProxyId)) extra.activeProxyId = list[0].id;
    await save({ proxies: list, ...extra });
    $("proxyForm").classList.remove("open");
    flash($("proxyStatus"), "Сохранено");
  });
  $("proxyMode").addEventListener("change", () => save({ proxyMode: $("proxyMode").value }));

  /* ================= Списки ================= */
  ListsUI($("listsUi"), { afterChange: () => setTimeout(refreshStatus, 300) });

  /* ================= Загрузка ================= */
  st = await browser.storage.local.get(["enabled", "proxies", "proxyMode", "activeProxyId", "popupTab", "lastProxyError"]);
  renderEnabled();
  renderProxies();
  if (st.popupTab && $(st.popupTab)) document.querySelector(`.tab[data-p="${st.popupTab}"]`).click();
  if (activeTab && /^https?:/.test(activeTab.url || "")) {
    try { $("domainInput").value = toGui(new URL(activeTab.url).hostname); } catch (_) {}
  }
  refreshStatus();
  refreshTabLine();

  browser.storage.onChanged.addListener((c, a) => {
    if (a !== "local") return;
    if (c.enabled) { st.enabled = c.enabled.newValue; renderEnabled(); refreshTabLine(); }
    if (c.proxies || c.proxyMode || c.activeProxyId) {
      for (const k of ["proxies", "proxyMode", "activeProxyId"]) if (c[k]) st[k] = c[k].newValue;
      renderProxies();
    }
    if (c.lastProxyError && c.lastProxyError.newValue) flash($("proxyStatus"), "Ошибка прокси: " + c.lastProxyError.newValue, true);
  });
});
