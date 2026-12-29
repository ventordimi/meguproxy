/* MeguProxy: защита от утечки реального IP через WebRTC на проксируемых сайтах.
   Запускается до скриптов страницы. Конструкторы WebRTC оборачиваются так, что решение
   принимается в момент вызова: на проксируемом сайте создание соединения запрещается,
   на остальных всё работает как обычно. Пока ответ фона не пришёл, действует запрет. */
(() => {
  "use strict";
  const w = window.wrappedJSObject;
  if (!w || typeof exportFunction !== "function") return;
  let block = true;

  const names = ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection"];
  const handler = cloneInto({
    construct(target, args, newTarget) {
      if (block) throw new w.DOMException("WebRTC отключён на проксируемом сайте, чтобы не раскрыть реальный IP", "NotAllowedError");
      return w.Reflect.construct(target, args, newTarget);
    },
    apply(target, self, args) {
      if (block) throw new w.DOMException("WebRTC отключён на проксируемом сайте, чтобы не раскрыть реальный IP", "NotAllowedError");
      return w.Reflect.apply(target, self, args);
    },
  }, window, { cloneFunctions: true });

  const done = new Set();
  for (const n of names) {
    const orig = w[n];
    if (typeof orig !== "function" || done.has(orig)) continue;
    done.add(orig);
    try {
      const wrapped = new w.Proxy(orig, handler);
      for (const m of names) if (w[m] === orig) w[m] = wrapped;
    } catch (_) {}
  }

  const ask = () => browser.runtime.sendMessage({ action: "webrtc" })
    .then(r => { block = !!(r && r.block); })
    .catch(() => {});
  ask();
  browser.storage.onChanged.addListener((c, a) => {
    if (a === "local" && (c.enabled || c.blockWebRTC || c.rulesText || c.lists || c.proxies || c.directThirdParty)) ask();
  });
})();
