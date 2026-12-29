// Background worker: turns forwarded network copies into captures.
//
// Rules (safeguards):
//  * A "save" capture is taken only from the game's save-level request. You can only save
//    levels you own, so every save capture is yours. Its urlid is remembered as "owned".
//  * A "load" capture (a level download) is kept only if it mentions one of those owned urlids.
//    Downloads of anyone else's level are dropped; only a one-line note goes in the network log.
//  * apiKey, keyUid, uid, passwords, tokens, sessions and emails are dropped before anything is stored.

import { parseMultipart } from "./lib/multipart.js";
import { addCapture, countCaptures } from "./lib/db.js";
import { summarizeLevel } from "./lib/levelinfo.js";
import { testInfo, testLevel, setTestLevel, dropTestLevel, focusEditor, isEditorPage } from "./lib/editor.js";
import { isSensitive, redactUrl, redactJson, redactText } from "./lib/redact.js";

const TOOL_VERSION = chrome.runtime.getManifest().version;
const TRAFFIC_MAX = 500;
const dec = new TextDecoder();

const fromB64 = (s) => {
  const bin = atob(s);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
};

async function sha256(u8) {
  const h = await crypto.subtle.digest("SHA-256", u8);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The game's API wraps many bodies as base64(gzip(text)): they start with "H4sI".
async function unwrap(text) {
  if (typeof text !== "string") return null;
  const t = text.trim();
  if (!t.startsWith("H4sI")) return null;
  try {
    const gz = fromB64(t);
    const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  } catch { return null; }
}

// Shape only (key names, types, string lengths; never values), to learn the API's shape safely.
function keyShape(o, d = 0) {
  if (d >= 4) return ["…"];
  if (Array.isArray(o)) return [`[${o.length}]`, ...(o.length ? keyShape(o[0], d + 1).map((k) => `  ${k}`) : [])];
  if (!o || typeof o !== "object") return [typeof o === "string" ? `string(${o.length})` : typeof o];
  return Object.entries(o).map(([k, v]) =>
    isSensitive(k) ? `${k} [redacted]`
    : v && typeof v === "object" && !Array.isArray(v) ? `${k}{${keyShape(v, d + 1).join(",")}}`
    : Array.isArray(v) ? `${k}[${v.length}]${v.length && typeof v[0] === "object" ? `{${keyShape(v[0], d + 1).join(",")}}` : ""}`
    : typeof v === "string" ? `${k}:string(${v.length})` : `${k}:${typeof v}`);
}

// Decodes layers the game wraps around data: base64+gzip, JSON, and JSON-in-a-string. Returns the innermost value.
async function deepDecode(text, depth = 0) {
  if (typeof text !== "string" || depth > 4) return text;
  const unwrapped = await unwrap(text);
  if (unwrapped != null) return deepDecode(unwrapped, depth + 1);
  const t = text.trim();
  if (t.startsWith("{") || t.startsWith("[") || t.startsWith('"')) {
    try {
      const j = JSON.parse(t);
      if (typeof j === "string") return deepDecode(j, depth + 1);
      return j;
    } catch {}
  }
  return text;
}

// Form bodies whose field values are themselves wrapped (e.g. request=H4sI...): decode each value.
async function decodeFormValues(text) {
  if (!text || !/^[\w.%-]+=/.test(text)) return null;
  const out = {};
  try {
    for (const [k, v] of new URLSearchParams(text)) out[k] = isSensitive(k) ? "[redacted]" : await deepDecode(v);
  } catch { return null; }
  return out;
}

// Every string inside a decoded value, for the ownership check (urlids are short strings).
function allStrings(v, out = [], d = 0) {
  if (d > 6) return out;
  if (typeof v === "string") { if (v.length < 200) out.push(v); }
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, out, d + 1));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => allStrings(x, out, d + 1));
  return out;
}

// Serialize storage writes so concurrent messages don't clobber each other.
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

async function getOwned() {
  const { ownedUrlids = [] } = await chrome.storage.local.get("ownedUrlids");
  return ownedUrlids;
}
async function addOwned(urlid, title) {
  if (!urlid || !/^[A-Za-z0-9_-]{3,32}$/.test(urlid)) return;
  const owned = await getOwned();
  const { ownedTitles = {} } = await chrome.storage.local.get("ownedTitles");
  if (!owned.includes(urlid)) owned.push(urlid);
  if (title) ownedTitles[urlid] = title;
  await chrome.storage.local.set({ ownedUrlids: owned, ownedTitles });
}

// The server's own list of the signed-in player's levels (getOwnLevels.php): { urlid: title, ... }
async function setOwnedFromServer(obj) {
  const ids = Object.keys(obj).filter((k) => /^[A-Za-z0-9_-]{3,32}$/.test(k));
  if (!ids.length) return;
  const owned = await getOwned();
  const { ownedTitles = {} } = await chrome.storage.local.get("ownedTitles");
  for (const id of ids) {
    if (!owned.includes(id)) owned.push(id);
    if (typeof obj[id] === "string" && obj[id]) ownedTitles[id] = obj[id];
  }
  await chrome.storage.local.set({ ownedUrlids: owned, ownedTitles, ownedFromServer: true });
}

// Your account id is never stored: only its SHA-256, to recognise levels you own.
async function hashUid(uid) { return sha256(new TextEncoder().encode("ss-owner:" + String(uid))); }
async function setOwnUid(uid) {
  if (uid == null || uid === "") return;
  await chrome.storage.local.set({ ownUidHash: await hashUid(uid) });
}
async function isOwnUid(uid) {
  if (uid == null || uid === "") return false;
  const { ownUidHash } = await chrome.storage.local.get("ownUidHash");
  return !!ownUidHash && ownUidHash === (await hashUid(uid));
}

async function logTraffic(entry) {
  const { traffic = [] } = await chrome.storage.local.get("traffic");
  traffic.push(entry);
  while (traffic.length > TRAFFIC_MAX) traffic.shift();
  await chrome.storage.local.set({ traffic });
}

async function refreshBadge() {
  const n = await countCaptures();
  const { paused } = await chrome.storage.local.get("paused");
  await chrome.action.setBadgeText({ text: paused ? "off" : n ? String(n) : "" });
  await chrome.action.setBadgeBackgroundColor({ color: paused ? "#888" : "#d9480f" });
}

function decodePart(part) {
  if (!part) return null;
  if (part.b64 != null) return { kind: part.kind, bytes: fromB64(part.b64) };
  return part;
}

// -> Map(name -> { text, bytes, filename, type })
function requestFields(rec) {
  const fields = new Map();
  const req = rec.request;
  if (!req) return fields;
  const add = (name, v) => { if (!fields.has(name)) fields.set(name, v); };
  if (req.kind === "formdata") {
    for (const e of req.data) {
      if (e.b64 != null) add(e.name, { bytes: fromB64(e.b64), filename: e.filename, type: e.type });
      else add(e.name, { text: e.value });
    }
  } else if (req.bytes && /multipart\/form-data/i.test(rec.requestContentType)) {
    for (const p of parseMultipart(req.bytes, rec.requestContentType) || []) {
      const isFile = !!p.filename;
      add(p.name, isFile ? { bytes: p.bytes, filename: p.filename, type: p.type } : { text: dec.decode(p.bytes) });
    }
  } else if (req.kind === "text" && /x-www-form-urlencoded/i.test(rec.requestContentType)) {
    for (const [k, v] of new URLSearchParams(req.data)) add(k, { text: v });
  }
  return fields;
}

function responseText(res) {
  if (!res) return null;
  if (res.kind === "text") return res.data;
  if (res.bytes && res.bytes.length < 64 * 1024 * 1024) {
    const t = dec.decode(res.bytes);
    if (!/[\x00-\x08\x0e-\x1f]/.test(t.slice(0, 2000))) return t;
  }
  return null;
}

function safeResponse(text) {
  if (text == null) return null;
  try { return redactJson(JSON.parse(text)); } catch { return redactText(text).slice(0, 2000); }
}

function findUrlid(obj, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 6) return null;
  for (const [k, v] of Object.entries(obj)) {
    if (/^url_?id$/i.test(k) && typeof v === "string") return v;
    const inner = findUrlid(v, depth + 1);
    if (inner) return inner;
  }
  return null;
}

async function handle(rec) {
  const { paused } = await chrome.storage.local.get("paused");
  rec.request = decodePart(rec.request);
  rec.response = decodePart(rec.response);
  const fields = requestFields(rec);
  const fieldNames = [...fields.keys()];
  const rawResText = responseText(rec.response);
  const resText = (await unwrap(rawResText)) ?? rawResText;
  const rawReqText = rec.request?.kind === "text" ? String(rec.request.data || "")
    : rec.request?.bytes && rec.request.bytes.length < 100000 ? dec.decode(rec.request.bytes) : "";
  const reqText = (await unwrap(rawReqText)) ?? rawReqText;
  const resBytes = rec.response?.bytes || (typeof rec.response?.data === "string" ? new TextEncoder().encode(rec.response.data) : null);

  const traffic = {
    time: new Date(rec.started || Date.now()).toISOString(),
    via: rec.via, method: rec.method, url: redactUrl(rec.url), status: rec.status, ms: rec.ms,
    requestContentType: rec.requestContentType, responseContentType: rec.responseContentType,
    requestFields: fieldNames.map((n) => (isSensitive(n) ? `${n} [redacted]` : n)),
    requestBytes: rec.request?.bytes?.length ?? (typeof rec.request?.data === "string" ? rec.request.data.length : 0),
    responseBytes: resBytes ? resBytes.length : 0,
    responseStart: resBytes ? [...resBytes.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join(" ") : "",
    captured: null,
  };
  // Log shapes only (never values) so we can learn the API.
  if (resText !== rawResText) traffic.responseEncoding = "base64+gzip";
  if (reqText !== rawReqText) traffic.requestEncoding = "base64+gzip";
  const resValue = await deepDecode(rawResText ?? "");
  const hideSensitive = (k) => (isSensitive(k.split(/[:{[(]/)[0].trim()) ? `${k.split(/[:{[(]/)[0]} [redacted]` : k);
  if (resValue && typeof resValue === "object") traffic.responseKeys = keyShape(resValue).map(hideSensitive);
  else if (typeof resValue === "string" && resValue) traffic.responseKeys = [`text(${resValue.length})`];
  const formValues = await decodeFormValues(reqText);
  const reqValue = formValues ?? (await deepDecode(reqText));
  if (reqValue && typeof reqValue === "object") traffic.requestKeys = keyShape(reqValue).map(hideSensitive);

  if (/account\/login/i.test(rec.url) && resValue && typeof resValue === "object" && !Array.isArray(resValue) && resValue.uid != null) {
    await setOwnUid(resValue.uid);
    traffic.captured = "noted which account is signed in (stored as a hash only)";
  }

  if (/getOwnLevels/i.test(rec.url) && resText) {
    try { await setOwnedFromServer(JSON.parse(resText)); traffic.captured = "updated your level list from the server"; } catch {}
  }

  const save = fields.get("saveString");
  const isSave = /savelevel/i.test(rec.url) || !!save;

  if (!paused && isSave && save) {
    const levelData = save.bytes || new TextEncoder().encode(save.text || "");
    const text = (n) => fields.get(n)?.text;
    let icon = null;
    try {
      const raw = fromB64((text("icon") || "").trim());
      if (raw[0] === 0x89 && raw[1] === 0x50) icon = raw; // PNG
    } catch {}
    let deps = text("dependencies");
    try { deps = JSON.parse(deps); } catch {}

    const otherFields = {};
    const redactedFields = [];
    for (const [name, v] of fields) {
      if (["saveString", "icon", "title", "writeup", "urlid", "levelType", "isNew", "isPublished", "dependencies"].includes(name)) continue;
      if (isSensitive(name)) { redactedFields.push(name); continue; }
      otherFields[name] = v.text != null ? v.text : `[${v.bytes.length} bytes]`;
    }
    const response = safeResponse(resText);
    if (fields.get("uid")?.text) await setOwnUid(fields.get("uid").text);
    let urlid = text("urlid") || "";
    if (!urlid && response && typeof response === "object") urlid = findUrlid(response) || "";
    // A brand-new level's id comes back as the whole (plain text) response, e.g. "Y1je2A".
    if (!urlid && typeof response === "string" && /^[A-Za-z0-9_-]{4,16}$/.test(response.trim())) urlid = response.trim();
    // only a save the server accepted proves the level is yours
    if (rec.status >= 200 && rec.status < 300) await addOwned(urlid, text("title"));

    const meta = {
      kind: "save",
      capturedAt: traffic.time,
      toolVersion: TOOL_VERSION,
      endpoint: redactUrl(rec.url),
      httpStatus: rec.status,
      title: text("title") || "",
      writeup: text("writeup") || "",
      urlid,
      levelType: text("levelType") ?? "",
      isNew: text("isNew") ?? "",
      isPublished: text("isPublished") ?? "",
      dependencies: deps ?? null,
      otherFields,
      redactedFields,
      saveResponse: response,
      levelDataBytes: levelData.length,
      levelDataSha256: await sha256(levelData),
      summary: summarizeLevel(levelData),
      note: "",
    };
    const id = await addCapture(meta, { levelData, icon });
    traffic.captured = `save #${id}`;
  } else if (!paused && !isSave && !/getOwnLevels|fetch_levels_for_level_selector/i.test(rec.url) && resBytes && resBytes.length > 1024) {
    const owned = await getOwned();
    const haystack = rec.url + " " + reqText + " " + allStrings(reqValue).join(" ") + " " + [...fields.values()].map((v) => v.text || "").join(" ");
    const items = Array.isArray(resValue) ? resValue : resValue && typeof resValue === "object" ? [resValue] : [];
    // A reply can hold several levels: only ever look at one that is yours.
    const levelItems = items.filter((it) => it && typeof it === "object" && typeof it.levelData === "string");
    let levelItem = levelItems.find((it) => owned.includes(it.urlid));
    for (const it of levelItems) if (await isOwnUid(it.uid)) { levelItem = it; break; }
    const foreignOnly = levelItems.length > 0 && !levelItem;
    let match = owned.find((u) => new RegExp(`(^|[^A-Za-z0-9_-])${u.replace(/[-]/g, "\\-")}([^A-Za-z0-9_-]|$)`).test(haystack));
    let ownedBy = match ? "your level list" : "";
    if (levelItem && (await isOwnUid(levelItem.uid))) {
      match = typeof levelItem.urlid === "string" ? levelItem.urlid : match || "unknown";
      ownedBy = "the level's owner matches your signed-in account";
      await addOwned(match, levelItem.title);
    } else if (levelItem && levelItem.uid != null && (await chrome.storage.local.get("ownUidHash")).ownUidHash) {
      match = undefined; // the server says someone else owns it
    } else if (levelItem) match = levelItem.urlid; // it's in your level list
    if (foreignOnly) match = undefined; // mentioning one of your levels isn't enough
    if (match) {
      // A JSON response may carry account details next to the level: store it with sensitive keys removed.
      let stored = resBytes;
      let storedAs = "raw";
      let levelInfo = null;
      if (levelItem) {
        stored = fromB64(levelItem.levelData);
        storedAs = "levelData (decoded from the level download)";
        levelInfo = redactJson(Object.fromEntries(Object.entries(levelItem).filter(([k]) => k !== "levelData")));
      } else if (resValue && typeof resValue === "object") {
        stored = new TextEncoder().encode(JSON.stringify(redactJson(resValue), null, 1)); storedAs = "json (decoded; sensitive fields removed)";
      } else if (typeof resValue === "string" && resValue !== rawResText) {
        stored = new TextEncoder().encode(redactText(resValue)); storedAs = "text (decoded)";
      }
      const { ownedTitles = {} } = await chrome.storage.local.get("ownedTitles");
      const meta = {
        kind: "load",
        capturedAt: traffic.time,
        toolVersion: TOOL_VERSION,
        endpoint: redactUrl(rec.url),
        httpStatus: rec.status,
        title: levelItem?.title || ownedTitles[match] || "",
        ownedBy,
        levelInfo,
        urlid: match,
        responseContentType: rec.responseContentType,
        requestFields: Object.fromEntries([...fields].filter(([n]) => !isSensitive(n)).map(([n, v]) => [n, v.text ?? `[${v.bytes.length} bytes]`])),
        requestKeys: traffic.requestKeys || null,
        responseKeys: traffic.responseKeys || null,
        storedAs,
        levelDataBytes: stored.length,
        levelDataSha256: await sha256(stored),
        summary: summarizeLevel(stored),
        note: "",
      };
      const id = await addCapture(meta, { levelData: stored, icon: null });
      traffic.captured = `load #${id}`;
    } else if (/level/i.test(rec.url)) {
      traffic.captured = "skipped: not one of your levels";
    }
  }

  await logTraffic(traffic);
  await refreshBadge();
}

// ---------- Test slot ----------
// When the game downloads the level chosen as the test slot, and the server says the signed-in
// player owns it, replace its levelData with the level last sent from Sauce Editor (lib/editor.js).

async function decodeLayers(text) {
  const layers = [];
  let cur = text;
  for (let depth = 0; depth < 6; depth++) {
    if (typeof cur !== "string") break;
    const un = await unwrap(cur);
    if (un != null) { layers.push("gzip64"); cur = un; continue; }
    try {
      const j = JSON.parse(cur);
      if (typeof j === "string") { layers.push("json-string"); cur = j; continue; }
      layers.push("json");
      return { value: j, layers };
    } catch { return null; }
  }
  return null;
}

async function gzipB64(text) {
  const stream = new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream("gzip"));
  const u8 = new Uint8Array(await new Response(stream).arrayBuffer());
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

async function encodeLayers(value, layers) {
  let cur = value;
  for (const layer of [...layers].reverse()) {
    if (layer === "json" || layer === "json-string") cur = JSON.stringify(cur);
    else if (layer === "gzip64") cur = await gzipB64(cur);
  }
  return cur;
}

const toB64 = (u8) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};

async function trySwap(text) {
  const { testSlot } = await chrome.storage.local.get("testSlot");
  if (!testSlot?.enabled || !testSlot.urlid) return null;
  const decoded = await decodeLayers(text);
  if (!decoded) return null;
  const items = Array.isArray(decoded.value) ? decoded.value : [decoded.value];
  const item = items.find((it) => it && typeof it === "object" && it.urlid === testSlot.urlid && typeof it.levelData === "string");
  if (!item) return null;

  const note = (msg) => serial(() => logTraffic({ time: new Date().toISOString(), via: "test-slot", method: "", url: "getLevelInfo.php", status: 0, captured: msg }));
  // Ownership: the server's own answer must say you own this level.
  const { ownUidHash, ownedUrlids = [], ownedFromServer } = await chrome.storage.local.get(["ownUidHash", "ownedUrlids", "ownedFromServer"]);
  const ownerOk = (ownUidHash && (await isOwnUid(item.uid))) || (!ownUidHash && ownedFromServer && ownedUrlids.includes(item.urlid));
  if (!ownerOk) { await note(`test slot NOT used: ${item.urlid} isn't yours according to the server`); return null; }

  const test = await testLevel();
  if (!test) { await note("test slot NOT used: no test level yet (click Test in game in Sauce Editor)"); return null; }
  const bytes = fromB64(test);
  const summary = summarizeLevel(bytes);
  if (!summary.ok) { await note(`test slot NOT used: the editor's level didn't pass checks (${summary.error || "unrecognized"})`); return null; }

  item.levelData = toB64(bytes);
  const out = await encodeLayers(decoded.value, decoded.layers);
  await note(`test slot: swapped in the editor's level (${summary.objectCount} objects, ${(bytes.length / 1048576).toFixed(2)} MB) for ${item.urlid}`);
  await chrome.action.setBadgeText({ text: "TEST" });
  await chrome.action.setBadgeBackgroundColor({ color: "#2b8a3e" });
  setTimeout(refreshBadge, 8000);
  return out;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "ss-swap") return;
  let host = "";
  try { host = new URL(sender.url || sender.tab?.url || "").hostname; } catch {}
  if (host !== "shredsauce.com") { sendResponse({ text: null }); return; }
  trySwap(msg.text).then((text) => sendResponse({ text }), () => sendResponse({ text: null }));
  return true; // answer asynchronously
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== "ss-capture") return;
  let host = "";
  try { host = new URL(sender.url || sender.tab?.url || "").hostname; } catch {}
  if (host !== "shredsauce.com") return;
  serial(() => handle(msg.rec).catch((e) => console.warn("[ss-capture]", e)));
});

// The editor's website: "are you there?" and "play this level". Any other page is ignored.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "ss-editor-hello" && msg?.type !== "ss-editor-test") return;
  if (!isEditorPage(sender)) { sendResponse({ ok: false }); return; }
  (async () => {
    if (msg.type === "ss-editor-test") {
      if (typeof msg.b64 !== "string" || !summarizeLevel(fromB64(msg.b64)).ok) return { ok: false, message: "The helper couldn't read this level." };
      await setTestLevel(msg.b64, msg.title, sender.tab.id);
    }
    const { testSlot = {} } = await chrome.storage.local.get("testSlot");
    const game = await chrome.tabs.query({ url: "https://shredsauce.com/*" }), slot = !!(testSlot.enabled && testSlot.urlid);
    // no game open yet: open the test level (a game tab that's already there notices by itself)
    const opened = msg.type === "ss-editor-test" && slot && !game.length && /^[A-Za-z0-9]{4,16}$/.test(testSlot.urlid);
    if (opened) await chrome.tabs.create({ url: `https://shredsauce.com/level/${testSlot.urlid}/test` });
    return { ok: true, version: TOOL_VERSION, slot, gameOpen: game.length > 0, ...(opened ? { opened } : {}) };
  })().then(sendResponse, () => sendResponse({ ok: false, message: "The helper couldn't keep this level." }));
  return true;
});
chrome.tabs.onRemoved.addListener((id) => { dropTestLevel(id); });
chrome.runtime.onStartup.addListener(() => { dropTestLevel(); });

// Fast testing: game tabs ask every couple of seconds whether the editor sent a new test level.
// When it did, the game tab comes to the front and shows a short note. Nothing else is read.
let pollChain = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "ss-poll") return;
  let host = "";
  try { host = new URL(sender.url || sender.tab?.url || "").hostname; } catch {}
  if (host !== "shredsauce.com" || !sender.tab) { sendResponse({}); return; }
  pollChain = pollChain.then(async () => {
    const t = await testInfo();
    if (!t) return {};
    const { testSlot = {}, lastTest } = await chrome.storage.local.get(["testSlot", "lastTest"]);
    if (lastTest === t.time) return {};
    await chrome.storage.local.set({ lastTest: t.time });
    if (Date.now() - t.time > 15000) return {}; // sent a while ago: not news
    if (!testSlot.enabled) return {};
    if (testSlot.bringForward !== false) {
      try {
        await chrome.tabs.update(sender.tab.id, { active: true });
        await chrome.windows.update(sender.tab.windowId, { focused: true });
      } catch { /* tab closed */ }
    }
    return { fresh: true, title: String(t.title || "your level").slice(0, 80) };
  }).catch(() => ({}));
  pollChain.then(sendResponse);
  return true;
});

// Shortcut from the game back to the editor (default Alt+Shift+E; change it at chrome://extensions/shortcuts).
chrome.commands?.onCommand.addListener((cmd) => {
  if (cmd === "back-to-editor") focusEditor();
});

chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL("src/captures.html") }));
chrome.runtime.onInstalled.addListener(refreshBadge);
chrome.runtime.onStartup.addListener(refreshBadge);
chrome.storage.onChanged.addListener((c) => { if ("paused" in c) refreshBadge(); });
