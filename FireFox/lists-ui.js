/* Управление списками — общий виджет для всплывающего окна и редактора */
"use strict";

function ListsUI(root, opts = {}) {
  const before = opts.beforeChange || (async () => true);
  const after = opts.afterChange || (() => {});
  let lists = [];
  let busy = false;

  root.classList.add("lists-ui");
  root.innerHTML = `
    <div class="lu-head">
      <span class="lu-title">Готовые списки</span>
      <button class="lu-update small" type="button" title="Скачать свежие версии всех списков"><span data-icon="refresh" class="icwrap"></span>Обновить</button>
    </div>
    <div class="lu-catalog"></div>
    <div class="lu-title lu-mt">Свой список по ссылке</div>
    <div class="lu-add">
      <input class="lu-url" type="text" placeholder="https://…/list.txt">
      <select class="lu-act"><option value="proxy">Проксировать</option><option value="block">Блокировать</option></select>
      <button class="lu-addbtn small primary" type="button">Добавить</button>
    </div>
    <div class="lu-custom"></div>
    <div class="lu-status"></div>`;
  MP.hydrateIcons(root);
  const $ = s => root.querySelector(s);
  const status = $(".lu-status");

  function flash(t, bad) {
    status.textContent = t; status.className = "lu-status" + (bad ? " bad" : "");
    if (!bad) setTimeout(() => { if (status.textContent === t) status.textContent = ""; }, 3000);
  }
  function info(l) {
    if (!l) return "";
    if (l.error) return l.error;
    if (!l.updatedAt) return "загрузка…";
    return l.count.toLocaleString("ru-RU") + " шт.";
  }
  function infoEl(l) {
    const e = el("span", "lu-info" + (l && l.error ? " bad" : ""));
    if (l && l.error) { e.title = l.error; MP.withIcon(e, "warn", l.error); } else e.textContent = info(l);
    return e;
  }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

  function actionSelect(l) {
    const s = el("select", "lu-rowact");
    s.innerHTML = `<option value="proxy">Прокси</option><option value="block">Блок</option>`;
    s.value = l.action;
    s.addEventListener("change", async () => {
      if (!(await before())) { s.value = l.action; return; }
      const cur = (await browser.storage.local.get("lists")).lists || [];
      cur.forEach(x => { if (x.id === l.id) x.action = s.value; });
      await browser.storage.local.set({ lists: cur });
      after();
    });
    return s;
  }

  async function run(fn, label) {
    if (busy) return;
    if (!(await before())) return;
    busy = true; flash(label || "Подождите…");
    try {
      const r = await fn();
      if (r && r.ok === false) flash((r.errors && r.errors.join("; ")) || r.error || "Ошибка", true);
      else flash("Готово");
    } catch (e) { flash(String(e.message || e), true); }
    busy = false;
    after();
  }

  function render() {
    const cat = $(".lu-catalog"); cat.textContent = "";
    let group = null;
    for (const c of MP.CATALOG) {
      if (c.cat !== group) { group = c.cat; cat.appendChild(el("div", "lu-group", group)); }
      const l = lists.find(x => x.kind === "builtin" && x.key === c.key);
      const row = el("label", "lu-row" + (l ? " on" : ""));
      const cb = el("input"); cb.type = "checkbox"; cb.checked = !!l;
      cb.addEventListener("change", () => {
        if (cb.checked) run(() => browser.runtime.sendMessage({ action: "addList", kind: "builtin", key: c.key }), "Загрузка «" + c.name + "»…");
        else run(() => browser.runtime.sendMessage({ action: "removeLists", ids: [l.id] }), "Удаление…");
      });
      row.appendChild(cb);
      row.appendChild(el("span", "lu-name", c.name));
      row.appendChild(infoEl(l));
      if (l) row.appendChild(actionSelect(l));
      cat.appendChild(row);
    }
    const cust = $(".lu-custom"); cust.textContent = "";
    for (const l of lists.filter(x => x.kind === "url")) {
      const row = el("div", "lu-row on");
      const name = el("span", "lu-name lu-link", l.url); name.title = l.url;
      row.appendChild(name);
      row.appendChild(infoEl(l));
      row.appendChild(actionSelect(l));
      const del = el("button", "lu-del"); del.appendChild(MP.icon("close")); del.type = "button"; del.title = "Удалить список";
      del.addEventListener("click", () => run(() => browser.runtime.sendMessage({ action: "removeLists", ids: [l.id] }), "Удаление…"));
      row.appendChild(del);
      cust.appendChild(row);
    }
  }

  $(".lu-addbtn").addEventListener("click", () => {
    const url = $(".lu-url").value.trim();
    if (!/^https?:\/\//i.test(url)) return flash("Введите ссылку http(s)", true);
    run(async () => {
      const r = await browser.runtime.sendMessage({ action: "addList", kind: "url", url, action: $(".lu-act").value });
      if (r && r.ok !== false) $(".lu-url").value = "";
      return r;
    }, "Загрузка списка…");
  });
  $(".lu-update").addEventListener("click", () => run(() => browser.runtime.sendMessage({ action: "updateLists", force: true }), "Обновление списков…"));

  async function load() { lists = (await browser.storage.local.get("lists")).lists || []; render(); }
  browser.storage.onChanged.addListener((c, a) => { if (a === "local" && c.lists) { lists = c.lists.newValue || []; render(); } });
  load();
  return { reload: load };
}
