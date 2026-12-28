// Runs only on the Sauce Editor website. Lets its "Test in game" button hand the open level to the
// helper. The page can ask two things (is the helper here? / play this level) and gets no captures,
// account details or level lists back.
(() => {
  const ASK = "sauce-editor", ANSWER = "sauce-helper";
  function b64(buf) {
    const u8 = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  window.addEventListener("message", async (ev) => {
    const m = ev.data;
    if (ev.source !== window || ev.origin !== location.origin || m?.to !== ANSWER || typeof m.id !== "string") return;
    const reply = (r) => window.postMessage({ to: ASK, id: m.id, ...r }, location.origin);
    try {
      if (m.type === "hello") reply(await chrome.runtime.sendMessage({ type: "ss-editor-hello" }));
      else if (m.type === "test" && m.level instanceof ArrayBuffer) reply(await chrome.runtime.sendMessage({ type: "ss-editor-test", title: String(m.title || ""), b64: b64(m.level) }));
    } catch { reply({ ok: false, stale: true }); } // the helper was updated or turned off since this page opened
  });
})();
