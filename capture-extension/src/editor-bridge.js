// Runs on Sauce Editor's own page. Passes its messages to the background worker and the answers back.
// To allow another address, add it to this script's "matches" in manifest.json. Nothing else needs changing.
(() => {
  const TYPES = { hello: "ss-editor-hello", level: "ss-editor-level", setup: "ss-editor-setup" };

  function b64(u8) {
    let s = "";
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }

  window.addEventListener("message", async (ev) => {
    const ask = ev.data?.sauceEditor;
    if (ev.source !== window || !ask || !Object.hasOwn(TYPES, ask.type)) return;
    let answer;
    try {
      const msg = { type: TYPES[ask.type] };
      if (ask.type === "level") { msg.title = ask.title; msg.b64 = b64(ask.bytes); }
      answer = await chrome.runtime.sendMessage(msg);
    } catch {
      answer = { error: "The helper extension was updated. Save your level, then reload this page." };
    }
    window.postMessage({ sauceHelper: { id: ask.id, ...answer } }, location.origin);
  });
})();
