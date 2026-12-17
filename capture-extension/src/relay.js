// Runs in the extension's isolated world. Receives copies from page-hook.js and forwards
// them to the background worker. Extension messaging is JSON-only, so bytes become base64.
(() => {
  const MARK = "__ssCapture_v1";

  function b64(buf) {
    const u8 = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function enc(part) {
    if (!part) return part;
    if (part.data instanceof ArrayBuffer) return { kind: part.kind, b64: b64(part.data) };
    if (part.kind === "formdata") {
      return {
        kind: "formdata",
        data: part.data.map((e) => (e.bytes ? { name: e.name, filename: e.filename, type: e.type, b64: b64(e.bytes) } : e)),
      };
    }
    return part;
  }

  // Test slot: forward swap questions to the background and the answer back to the page.
  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || typeof ev.data[MARK + "_swapAsk"] !== "string") return;
    const id = ev.data[MARK + "_swapAsk"];
    const reply = (text) => window.postMessage({ [MARK + "_swapReply"]: id, text }, location.origin);
    try {
      chrome.runtime.sendMessage({ type: "ss-swap", text: ev.data.text }).then((res) => reply(res && res.text), () => reply(null));
    } catch { reply(null); }
  });

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || ev.data[MARK] !== true) return;
    try {
      const rec = ev.data.rec;
      const out = { ...rec, request: enc(rec.request), response: enc(rec.response), pageUrl: location.href };
      chrome.runtime.sendMessage({ type: "ss-capture", rec: out }).catch(() => {});
    } catch { /* extension reloaded or message too large; ignore */ }
  });
})();
