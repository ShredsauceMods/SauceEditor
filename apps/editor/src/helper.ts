// Talks to the Sauce Editor Helper extension when the editor runs in a browser. The extension's
// editor-bridge.js listens on this page; without the extension nobody answers.

interface Answer { id: number; error?: string; needsSlot?: boolean; sent?: boolean; opened?: boolean }
type Ask = { type: "hello" } | { type: "setup" } | { type: "level"; title: string; bytes: Uint8Array };

let lastId = 0;
/** Sends a message to the extension. null = no answer in time. */
function ask(message: Ask, timeout: number): Promise<Answer | null> {
  const id = ++lastId;
  return new Promise((resolve) => {
    const done = (a: Answer | null) => { window.removeEventListener("message", onMessage); clearTimeout(timer); resolve(a); };
    const onMessage = (e: MessageEvent) => { if (e.source === window && e.data?.sauceHelper?.id === id) done(e.data.sauceHelper as Answer); };
    const timer = setTimeout(() => done(null), timeout);
    window.addEventListener("message", onMessage);
    window.postMessage({ sauceEditor: { id, ...message } }, location.origin);
  });
}

/** "install": the extension isn't there. "slot": it has no test level chosen yet. */
export type TestResult = { ok: true; message: string } | { ok: false; message: string; help?: "install" | "slot" };

export async function sendToHelper(bytes: Uint8Array, title: string): Promise<TestResult> {
  const hello = await ask({ type: "hello" }, 1500); // (the extension may need a moment to wake up)
  if (!hello) return { ok: false, message: "Test in game needs the helper extension.", help: "install" };
  const r = hello.error ? hello : await ask({ type: "level", title, bytes }, 20000);
  if (!r) return { ok: false, message: "The helper extension didn't answer. Try again." };
  if (r.error) return { ok: false, message: r.error };
  if (r.needsSlot) return { ok: false, message: "Choose a test level first.", help: "slot" };
  return { ok: true, message: r.opened ? "Sent. Opening your test level." : "Sent. Reopen your test level in the game." };
}
export const openHelperSetup = (): Promise<unknown> => ask({ type: "setup" }, 3000);
