// The level to test. It comes from the desktop app (a small server on this computer) or from
// Sauce Editor open in a browser tab. Whichever sent one last is used.
const APP = "http://127.0.0.1:47615";
const store = chrome.storage.local;

async function appStatus() {
  try {
    const r = await fetch(`${APP}/status`, { cache: "no-store" });
    if (!r.ok) return null;
    const s = await r.json();
    // The version starts over when the app restarts, so `started` is part of the key.
    return { key: `${s.started ?? ""}:${s.levelVersion ?? 0}`, hasLevel: !!s.hasLevel, title: s.title, bytes: s.bytes };
  } catch { return null; }
}

/** -> { connected, hasLevel, from: "app" | "tab", key, title, bytes } */
export async function testLevel() {
  const app = await appStatus();
  let { appLevel, tabLevel } = await store.get(["appLevel", "tabLevel"]);
  if (app?.hasLevel && app.key !== appLevel?.key) {
    appLevel = { key: app.key, time: Date.now() };
    await store.set({ appLevel });
  }
  // (an older tab level isn't used when the app sent the last one and was closed since)
  if (tabLevel && !(appLevel?.time > tabLevel.time)) return { connected: true, hasLevel: true, from: "tab", key: `tab:${tabLevel.time}`, title: tabLevel.title, bytes: tabLevel.bytes };
  return app ? { connected: true, from: "app", ...app } : { connected: false, hasLevel: false };
}

/** The level's bytes, or null. */
export async function testLevelBytes() {
  const level = await testLevel();
  if (!level.hasLevel) return null;
  if (level.from === "app") {
    const r = await fetch(`${APP}/level`, { cache: "no-store" });
    return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
  }
  const { tabLevelData } = await store.get("tabLevelData");
  return Uint8Array.from(atob(tabLevelData), (c) => c.charCodeAt(0));
}

export async function saveTabLevel(title, b64, bytes) {
  await testLevel(); // note what the app sent before this
  const { lastTestVersion = "none" } = await store.get("lastTestVersion");
  await store.set({ tabLevel: { title: String(title || "").slice(0, 80), bytes, time: Date.now() }, tabLevelData: b64, lastTestVersion });
}

export async function focusEditor() {
  if ((await testLevel()).from !== "tab") { await fetch(`${APP}/focus`, { method: "POST" }); return; }
  const { editorTab } = await store.get("editorTab");
  const tab = await chrome.tabs.update(editorTab, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}
