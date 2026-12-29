// The test level sent from the Sauce Editor website (through editor-bridge.js), kept until that tab closes.

const get = (...keys) => chrome.storage.local.get(keys);

/** Only the editor's own website may hand over a level (top frame, exact host and folder). */
export function isEditorPage(sender) {
  if (sender?.frameId !== 0 || !sender.tab) return false;
  try {
    const u = new URL(sender.url || "");
    return u.origin === "https://shredsaucemods.github.io" && /^\/sauceeditor(\/|$)/i.test(u.pathname);
  } catch { return false; }
}

/** What was last sent: { title, bytes, version, time, tabId }, or null. */
export async function testInfo() { return (await get("webTest")).webTest ?? null; }
/** That level's data as base64, or null. */
export async function testLevel() { return (await get("webLevel")).webLevel ?? null; }

export async function setTestLevel(b64, title, tabId) {
  const last = await testInfo();
  const webTest = { title: String(title || "").slice(0, 80), bytes: Math.floor((b64.length * 3) / 4), version: (last?.version ?? 0) + 1, time: Date.now(), tabId };
  await chrome.storage.local.set({ webTest, webLevel: b64 });
}
/** Closing the editor's tab ends the test. */
export async function dropTestLevel(tabId) {
  const t = await testInfo();
  if (t && (tabId === undefined || t.tabId === tabId)) await chrome.storage.local.remove(["webTest", "webLevel"]);
}
export async function focusEditor() {
  const t = await testInfo();
  if (!t) return;
  try {
    const tab = await chrome.tabs.update(t.tabId, { active: true });
    if (tab) await chrome.windows.update(tab.windowId, { focused: true });
  } catch { await dropTestLevel(); }
}
