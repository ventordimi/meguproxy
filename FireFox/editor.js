"use strict";
document.addEventListener("DOMContentLoaded", async () => {
  const $ = id => document.getElementById(id);
  MP.hydrateIcons();
  let dirty = false, saving = false, loading = false;

  /* --- редактор (CodeMirror: показывает только видимые строки, поэтому тянет сотни тысяч записей) --- */
  const deco = new CM.MatchDecorator({
    regexp: /^\s*#.*$|(?<=\S\s*)\/\/.*$/g,
    decoration: m => CM.Decoration.mark({ class: m[0].trimStart().startsWith("#") ? "cm-mp-head" : "cm-mp-excl" }),
  });
  const decoPlugin = CM.ViewPlugin.fromClass(class {
    constructor(v) { this.decorations = deco.createDeco(v); }
    update(u) { this.decorations = deco.updateDeco(u, this.decorations); }
  }, { decorations: v => v.decorations });
  const theme = CM.EditorView.theme({
    "&": { color: "var(--fg)", backgroundColor: "var(--input)", fontSize: "13.5px" },
    ".cm-scroller": { fontFamily: 'Consolas, "JetBrains Mono", monospace', lineHeight: "20px" },
    ".cm-content": { caretColor: "var(--fg)", padding: "10px 0" },
    ".cm-gutters": { backgroundColor: "var(--input)", color: "var(--muted)", border: "none", borderRight: "1px solid var(--line)" },
    ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--fg) 5%, transparent)" },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--fg)" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--accent) 40%, transparent) !important" },
    ".cm-cursor": { borderLeftColor: "var(--fg)" },
    ".cm-mp-head": { color: "var(--accent)", fontWeight: "700" },
    ".cm-mp-excl": { color: "var(--warn)" },
  });
  const extensions = [
    CM.lineNumbers(), CM.highlightActiveLineGutter(), CM.history(), CM.drawSelection(), CM.highlightActiveLine(),
    CM.keymap.of([...CM.defaultKeymap, ...CM.historyKeymap, CM.indentWithTab]),
    theme, decoPlugin,
    CM.EditorView.updateListener.of(u => {
      if (u.docChanged && !loading) { setDirty(true); clearTimeout(vt); vt = setTimeout(validate, 700); }
    }),
  ];
  let vt = null;
  const view = new CM.EditorView({ parent: $("editor"), state: CM.EditorState.create({ doc: "", extensions }) });
  const getText = () => view.state.doc.toString();
  function setText(t) {
    loading = true;
    const top = view.scrollDOM.scrollTop;
    view.setState(CM.EditorState.create({ doc: t, extensions }));
    view.scrollDOM.scrollTop = top;
    loading = false;
  }
  let lists = [], data = {};

  /* --- оформление по теме браузера / сайта --- */
  MP.adaptToTab(null);
  try { browser.theme.onUpdated.addListener(() => MP.adaptToTab(null)); } catch (_) {}

  function status(t, bad) {
    $("status").textContent = t; $("status").className = "st" + (bad ? " bad" : "");
    if (!bad) setTimeout(() => { if ($("status").textContent === t) $("status").textContent = ""; }, 3000);
  }
  function setDirty(v) { dirty = v; $("dirty").classList.toggle("on", v); }

  const effective = d => {
    if (!d) return [];
    const rm = new Set(d.removed || []);
    return (d.entries || []).filter(e => !rm.has(e)).concat(d.added || []);
  };

  /* ================= Загрузка текста ================= */
  async function load() {
    const st = await browser.storage.local.get(["rulesText", "lists", "directThirdParty", "enabled", "blockWebRTC"]);
    lists = Array.isArray(st.lists) ? st.lists : [];
    data = lists.length ? await browser.storage.local.get(lists.map(l => "listData_" + l.id)) : {};
    const parts = [String(st.rulesText || "").replace(/\s+$/, "")];
    for (const l of lists) {
      const body = effective(data["listData_" + l.id]).join("\n");
      parts.push("# " + MP.listHeader(l) + (body ? "\n" + body : ""));
    }
    setText(parts.filter((p, i) => i > 0 || p).join("\n\n") + "\n");
    $("directThirdParty").checked = st.directThirdParty !== false;
    $("enabled").checked = st.enabled !== false;
    $("blockWebRTC").checked = st.blockWebRTC !== false;
    setDirty(false);
    $("banner").classList.remove("on");
    updateCount();
    validate();
  }

  function updateCount() {
    const n = lists.reduce((s, l) => s + effective(data["listData_" + l.id]).length, 0);
    $("count").textContent = `${lists.length} спис. · ${n.toLocaleString("ru-RU")} записей в списках`;
  }

  /* ================= Разбор и сохранение ================= */
  function parseEditor(text) {
    const byHeader = {};
    for (const l of lists) {
      byHeader[MP.listHeader(l).toLowerCase()] = l;
      byHeader[(l.name || "").toLowerCase()] = l;
      if (l.url) byHeader[l.url.toLowerCase()] = l;
    }
    const catByName = Object.fromEntries(MP.CATALOG.map(c => [c.name.toLowerCase(), c]));
    const user = [], sections = new Map(), added = [];
    let cur = null, bad = [];
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith("#")) {
        const h = t.replace(/^#+/, "").trim(), hl = h.toLowerCase();
        const l = byHeader[hl];
        if (l) { cur = sections.get(l.id) || { list: l, lines: [] }; sections.set(l.id, cur); return; }
        if (/^https?:\/\/\S+$/i.test(h)) { cur = { spec: { kind: "url", url: h }, lines: [] }; added.push(cur); return; }
        const c = catByName[hl];
        if (c) { cur = { spec: { kind: "builtin", key: c.key }, lines: [] }; added.push(cur); return; }
        if (!cur) user.push(line);
        return;
      }
      if (!cur) { user.push(line); const p = MP.parseLine(t); if (p && p.bad) bad.push(i + 1); return; }
      if (!t) return;
      const src = cur.list ? data["listData_" + cur.list.id] : null;
      if (src && cur.entrySet === undefined) cur.entrySet = new Set(src.entries || []);
      if (cur.entrySet && cur.entrySet.has(t)) { cur.lines.push(t); return; }
      const p = MP.parseLine(t);
      if (!p || p.bad) { bad.push(i + 1); return; }
      cur.lines.push(p.excl.length ? t : p.key);
    });
    return { user, sections, added, bad };
  }

  function validate() {
    const { bad } = parseEditor(getText());
    if (bad.length) MP.withIcon($("bad"), "warn", `Нераспознанных строк: ${bad.length} (строка ${bad.slice(0, 5).join(", ")}${bad.length > 5 ? "…" : ""}) — они не действуют`);
    else $("bad").textContent = "";
  }

  async function save() {
    if (saving) return false;
    const { user, sections, added } = parseEditor(getText());
    const removedLists = lists.filter(l => !sections.has(l.id));
    if (removedLists.length && !confirm("Заголовки этих списков удалены, списки будут отключены:\n\n" + removedLists.map(MP.listHeader).join("\n") + "\n\nПродолжить?")) return false;
    saving = true;
    try {
      const set = { rulesText: user.join("\n").replace(/\s+$/, "") };
      for (const [id, s] of sections) {
        const d = data["listData_" + id] || { entries: [] };
        const entries = d.entries || [];
        const es = new Set(entries), ls = new Set(s.lines);
        const add = [...ls].filter(x => !es.has(x));
        const rem = entries.filter(x => !ls.has(x));
        const old = d;
        if (JSON.stringify(add) !== JSON.stringify(old.added || []) || rem.length !== (old.removed || []).length || rem.some((x, i) => x !== old.removed[i]))
          set["listData_" + id] = { entries, added: add, removed: rem };
      }
      if (removedLists.length) {
        await browser.runtime.sendMessage({ action: "removeLists", ids: removedLists.map(l => l.id) });
      }
      await browser.storage.local.set(set);
      setDirty(false);
      let msg = "Сохранено";
      for (const a of added) {
        status("Загрузка списка " + (a.spec.url || a.spec.key) + "…");
        const r = await browser.runtime.sendMessage({ action: "addList", ...a.spec, added: [...new Set(a.lines)] });
        if (r && r.ok === false) msg = "Сохранено, но: " + ((r.errors && r.errors.join("; ")) || r.error);
      }
      await load();
      status(msg, msg !== "Сохранено");
      return true;
    } finally { saving = false; }
  }

  $("saveBtn").addEventListener("click", save);
  document.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") { e.preventDefault(); $("q").focus(); $("q").select(); }
  });
  window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

  /* ================= Переключатели ================= */
  $("directThirdParty").addEventListener("change", () => browser.storage.local.set({ directThirdParty: $("directThirdParty").checked }));
  $("enabled").addEventListener("change", () => browser.storage.local.set({ enabled: $("enabled").checked }));
  $("blockWebRTC").addEventListener("change", () => browser.storage.local.set({ blockWebRTC: $("blockWebRTC").checked }));

  /* ================= Поиск ================= */
  let results = [], sel = -1;
  function search() {
    const q = $("q").value.trim().toLowerCase();
    const box = $("results");
    box.textContent = ""; results = []; sel = -1;
    if (!q) { box.classList.remove("open"); $("qcnt").textContent = ""; return; }
    const lines = getText().split("\n");
    let offset = 0, section = "Мои правила", total = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isHead = line.startsWith("#") && lists.some(l => line.replace(/^#+/, "").trim().toLowerCase() === MP.listHeader(l).toLowerCase());
      if (isHead) section = line.replace(/^#+/, "").trim();
      const idx = line.toLowerCase().indexOf(q);
      if (idx !== -1) {
        total++;
        if (results.length < 300) results.push({ i, offset, idx, line, section, head: isHead });
      }
      offset += line.length + 1;
    }
    $("qcnt").textContent = total ? `${total.toLocaleString("ru-RU")}` : "нет";
    // заголовки списков — первыми
    results.sort((a, b) => (b.head - a.head) || (a.i - b.i));
    for (const r of results) {
      const row = document.createElement("div");
      row.className = "res" + (r.head ? " head" : "");
      const ln = document.createElement("span"); ln.className = "ln"; ln.textContent = r.i + 1;
      const tx = document.createElement("span"); tx.className = "tx";
      const s = Math.max(0, r.idx - 40);
      tx.append((s ? "…" : "") + r.line.slice(s, r.idx));
      const m = document.createElement("mark"); m.textContent = r.line.slice(r.idx, r.idx + q.length); tx.append(m);
      tx.append(r.line.slice(r.idx + q.length, r.idx + q.length + 120));
      const sec = document.createElement("span"); sec.className = "sec"; sec.textContent = r.head ? "список" : r.section;
      row.append(ln, tx, sec);
      row.addEventListener("mousedown", e => { e.preventDefault(); jump(r, q.length); });
      box.appendChild(row);
    }
    if (total > results.length) {
      const more = document.createElement("div"); more.className = "res more";
      more.textContent = `Показано ${results.length} из ${total.toLocaleString("ru-RU")} — уточните запрос`;
      box.appendChild(more);
    }
    if (!total) { const n = document.createElement("div"); n.className = "res more"; n.textContent = "Ничего не найдено"; box.appendChild(n); }
    box.classList.add("open");
  }
  function jump(r, len) {
    const from = r.offset + r.idx;
    view.dispatch({ selection: { anchor: from, head: from + len }, effects: CM.EditorView.scrollIntoView(from, { y: "center" }) });
    view.focus();
    $("results").classList.remove("open");
  }
  function highlight() {
    [...$("results").querySelectorAll(".res:not(.more)")].forEach((el, i) => el.classList.toggle("sel", i === sel));
    const el = $("results").querySelectorAll(".res:not(.more)")[sel];
    if (el) el.scrollIntoView({ block: "nearest" });
  }
  let st = null;
  $("q").addEventListener("input", () => { clearTimeout(st); st = setTimeout(search, 160); });
  $("q").addEventListener("focus", () => { if ($("q").value.trim()) search(); });
  $("q").addEventListener("blur", () => setTimeout(() => $("results").classList.remove("open"), 120));
  $("q").addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(results.length - 1, sel + 1); highlight(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); highlight(); }
    else if (e.key === "Enter") { e.preventDefault(); const r = results[sel < 0 ? 0 : sel]; if (r) jump(r, $("q").value.trim().length); }
    else if (e.key === "Escape") { $("results").classList.remove("open"); }
  });

  /* ================= Панели ================= */
  function togglePanel(id, btn) {
    const open = !$(id).classList.contains("open");
    ["side", "help"].forEach(x => $(x).classList.remove("open"));
    ["listsBtn", "helpBtn"].forEach(x => $(x).classList.remove("on"));
    if (open) { $(id).classList.add("open"); $(btn).classList.add("on"); }
  }
  $("listsBtn").addEventListener("click", () => togglePanel("side", "listsBtn"));
  $("helpBtn").addEventListener("click", () => togglePanel("help", "helpBtn"));

  ListsUI($("listsUi"), {
    beforeChange: async () => {
      if (!dirty) return true;
      if (!confirm("В редакторе есть несохранённые изменения. Сохранить их перед изменением списков?")) return false;
      return save();
    },
    afterChange: () => load(),
  });

  /* ================= Изменения из других окон ================= */
  let rt = null;
  browser.storage.onChanged.addListener((c, a) => {
    if (a !== "local" || saving) return;
    if (c.directThirdParty) $("directThirdParty").checked = c.directThirdParty.newValue !== false;
    if (c.enabled) $("enabled").checked = c.enabled.newValue !== false;
    if (c.blockWebRTC) $("blockWebRTC").checked = c.blockWebRTC.newValue !== false;
    if (!(c.rulesText || c.lists || Object.keys(c).some(k => k.startsWith("listData_")))) return;
    clearTimeout(rt);
    rt = setTimeout(() => { if (saving) return; if (dirty) $("banner").classList.add("on"); else load(); }, 300);
  });
  $("reloadBtn").addEventListener("click", () => { if (!dirty || confirm("Несохранённые изменения будут потеряны. Загрузить заново?")) load(); });

  await load();
  const hash = decodeURIComponent(location.hash.slice(1));
  if (hash) { $("q").value = hash; search(); }
});
