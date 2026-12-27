// Opens a level from its shredsauce.com link. One request, the same one the game makes for a visitor
// who isn't signed in, so it only gets levels anyone can open.
import type { OpenedFile } from "./io";

const API = "https://shredsauce.com/api/v1/level/getLevelInfo.php";
const MAX_REPLY = 64 * 1024 * 1024;
const LINK = /^(?:https?:\/\/)?(?:www\.)?shredsauce\.com\/level\/([A-Za-z0-9]{4,12})(?:[/?#]\S*)?$/i;

/** The level ID in a pasted link (or a bare ID), or null. */
export function levelId(text: string): string | null {
  const t = text.trim();
  if (/^[A-Za-z0-9]{6}$/.test(t)) return t;
  return LINK.exec(t)?.[1] ?? null;
}
export const levelPage = (id: string): string => `https://shredsauce.com/level/${id}/map`;

const fromB64 = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/** Reads the API's reply (JSON, usually inside base64 + gzip) and returns the level. */
export async function readReply(text: string, id: string): Promise<OpenedFile> {
  let data: unknown;
  try {
    let t = text.trim();
    if (t.startsWith("H4sI")) t = await new Response(new Blob([fromB64(t)]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
    data = JSON.parse(t);
    if (typeof data === "string") data = JSON.parse(data);
  } catch { throw new Error("Shredsauce sent something unexpected. Try again later."); }
  const e = Array.isArray(data) ? (data as Record<string, unknown>[]).find((x) => x?.urlid === id) : undefined;
  if (!e || typeof e.levelData !== "string" || !e.levelData) throw new Error("No level at that link, or it's private.");
  const title = String(e.title ?? "") || id;
  return { name: title, path: null, bytes: fromB64(e.levelData), meta: { title, createdBy: String(e.createdBy ?? ""), urlid: id } };
}

export async function fetchLevel(id: string): Promise<OpenedFile> {
  const request = JSON.stringify({ Urlids: [id], GetTitle: true, GetLevelData: true, GetCreatedBy: true });
  let r: Response;
  try {
    r = await fetch(API, { method: "POST", body: new URLSearchParams({ request, uid: "0" }), credentials: "omit", signal: AbortSignal.timeout(45000) });
  } catch { throw new Error("Couldn't reach Shredsauce. Check your connection."); }
  if (!r.ok) throw new Error(`Shredsauce returned an error (${r.status}). Try again later.`);
  const text = await r.text();
  if (text.length > MAX_REPLY) throw new Error("That level is too big.");
  return readReply(text, id);
}
