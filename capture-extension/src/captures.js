import { listCaptures, getBlobs, updateCapture, deleteCapture } from "./lib/db.js";
import { buildZip } from "./lib/zip.js";

const $ = (s) => document.querySelector(s);
const enc = new TextEncoder();

const safe = (s) => String(s || "").replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().replace(/\s+/g, " ").slice(0, 40);
const stamp = (iso) => iso.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const fmtBytes = (n) => (n > 1048576 ? (n / 1048576).toFixed(2) + " MB" : (n / 1024).toFixed(1) + " KB");

function folderName(c) {
  return `${stamp(c.capturedAt)}_${safe(c.title) || c.urlid || "level"}_${c.kind}_${c.id}`;
}

async function filesFor(c, prefix = "") {
  const blobs = (await getBlobs(c.id)) || {};
  const files = [
    { name: prefix + "levelData.bin", data: new Uint8Array(blobs.levelData || []) },
    { name: prefix + "meta.json", data: enc.encode(JSON.stringify({ captureId: c.id, ...c, id: undefined }, null, 2)) },
  ];
  if (blobs.icon) files.push({ name: prefix + "icon.png", data: new Uint8Array(blobs.icon) });
  return files;
}

async function download(bytes, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  try {
    await chrome.downloads.download({ url, filename: "shredsauce-captures/" + filename, saveAs: false });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

async function render() {
  const caps = (await listCaptures()).sort((a, b) => b.id - a.id);
  const list = $("#list");
  list.textContent = "";
  if (!caps.length) {
    list.append(el("p", { class: "muted" }, "No captures yet. Save one of your levels in Shredsauce and it will appear here."));
  }
  for (const c of caps) {
    const blobs = await getBlobs(c.id);
    const img = blobs?.icon
      ? el("img", { src: URL.createObjectURL(new Blob([blobs.icon], { type: "image/png" })), alt: "" })
      : el("div", { class: "noicon" });

    const s = c.summary || {};
    const valid = s.ok ? el("span", { class: "tag ok" }, "format recognized")
                       : el("span", { class: "tag warn", title: s.error || "" }, "format not recognized");
    const state = c.kind === "save" ? el("span", { class: "tag" }, c.isPublished === "true" ? "published" : "draft") : null;

    const facts = [
      new Date(c.capturedAt).toLocaleString(),
      c.urlid && `urlid ${c.urlid}`,
      fmtBytes(c.levelDataBytes),
      s.ok && `${s.objectCount} objects`,
      s.heightmap && `terrain ${s.heightmap.join("×")}`,
      s.version != null && `format v${s.version}`,
      c.levelType !== undefined && c.levelType !== "" && `levelType ${c.levelType}`,
      `sha ${c.levelDataSha256.slice(0, 8)}`,
    ].filter(Boolean).join(" · ");

    let t;
    const note = el("textarea", { placeholder: c.kind === "save" ? "What did you change before this save?" : "Notes about this level download" });
    note.value = c.note || "";
    note.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => updateCapture(c.id, { note: note.value }), 400); });

    const dl = el("button", { onclick: async () => {
      dl.disabled = true;
      try { await download(buildZip(await filesFor({ ...c, note: note.value })), folderName(c) + ".zip"); }
      finally { dl.disabled = false; }
    } }, "Download");
    const del = el("button", { class: "danger", onclick: async () => {
      if (!confirm(`Delete capture “${c.title || c.urlid}”? This can't be undone.`)) return;
      await deleteCapture(c.id); render();
    } }, "Delete");

    list.append(el("div", { class: "card" },
      img,
      el("div", {},
        el("div", { class: "title" }, c.title || "(untitled)", el("span", { class: "tag" }, c.kind), state, valid),
        el("div", { class: "facts" }, facts),
        note),
      el("div", { class: "actions" }, dl, del)));
  }

  const { ownedUrlids = [] } = await chrome.storage.local.get("ownedUrlids");
  $("#owned").textContent = ownedUrlids.length
    ? `Your levels (only these can be captured when loaded): ${ownedUrlids.length} known${(await chrome.storage.local.get("ownedFromServer")).ownedFromServer ? ", from the game's own list" : ""}`
    : "";
  renderTraffic();
}

async function renderTraffic() {
  const { traffic = [] } = await chrome.storage.local.get("traffic");
  const box = $("#traffic");
  box.textContent = "";
  if (!traffic.length) { box.append(el("p", { class: "muted" }, "Empty.")); return; }
  const table = el("table", {}, el("tr", {}, ...["Time", "Method", "URL", "Status", "Sent", "Received", "Fields", "Result"].map((h) => el("th", {}, h))));
  for (const r of traffic.slice().reverse()) {
    table.append(el("tr", {},
      el("td", {}, r.time.slice(11, 19)), el("td", {}, r.method), el("td", {}, r.url), el("td", {}, String(r.status)),
      el("td", {}, fmtBytes(r.requestBytes || 0)), el("td", {}, fmtBytes(r.responseBytes || 0)),
      el("td", {}, (r.requestFields || []).join(", ")), el("td", {}, r.captured || "")));
  }
  box.append(table);
}

$("#dlAll").addEventListener("click", async () => {
  const caps = await listCaptures();
  const files = [];
  for (const c of caps) files.push(...(await filesFor(c, folderName(c) + "/")));
  const { traffic = [] } = await chrome.storage.local.get("traffic");
  files.push({ name: "network-log.json", data: enc.encode(JSON.stringify({ toolVersion: chrome.runtime.getManifest().version, traffic }, null, 2)) });
  await download(buildZip(files), `all-captures_${stamp(new Date().toISOString())}.zip`);
});

$("#dlTraffic").addEventListener("click", async () => {
  const { traffic = [] } = await chrome.storage.local.get("traffic");
  const bytes = enc.encode(JSON.stringify({ toolVersion: chrome.runtime.getManifest().version, traffic }, null, 2));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/json" }));
  await chrome.downloads.download({ url, filename: `shredsauce-captures/network-log_${stamp(new Date().toISOString())}.json`, saveAs: false });
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});

$("#clearTraffic").addEventListener("click", async () => { await chrome.storage.local.set({ traffic: [] }); renderTraffic(); });

const paused = $("#paused");
chrome.storage.local.get("paused").then(({ paused: p }) => { paused.checked = !!p; });
paused.addEventListener("change", () => chrome.storage.local.set({ paused: paused.checked }));

// Refresh when a new capture lands (badge/log updates arrive via storage).
let rt;
chrome.storage.onChanged.addListener((ch) => {
  if (!("traffic" in ch) && !("ownedUrlids" in ch)) return;
  clearTimeout(rt);
  rt = setTimeout(() => { if (!document.activeElement || document.activeElement.tagName !== "TEXTAREA") render(); }, 500);
});

// ---------- Test slot ----------
const slotLevel = $("#slotLevel"), slotOn = $("#slotOn"), slotForward = $("#slotForward"), editorState = $("#editorState");
async function setSlot(patch) {
  const { testSlot = {} } = await chrome.storage.local.get("testSlot");
  await chrome.storage.local.set({ testSlot: { ...testSlot, ...patch } });
}

async function renderSlot() {
  const { ownedUrlids = [], ownedTitles = {}, testSlot = {} } = await chrome.storage.local.get(["ownedUrlids", "ownedTitles", "testSlot"]);
  const current = testSlot.urlid || "";
  slotLevel.textContent = "";
  slotLevel.add(new Option(ownedUrlids.length ? "Choose a level…" : "Open Shredsauce and sign in first…", ""));
  for (const id of ownedUrlids) slotLevel.add(new Option(`${ownedTitles[id] || "(untitled)"} · ${id}`, id));
  slotLevel.value = ownedUrlids.includes(current) ? current : "";
  slotOn.checked = !!testSlot.enabled && !!slotLevel.value;
  slotOn.disabled = !slotLevel.value;
  slotForward.checked = testSlot.bringForward !== false;
}
slotLevel.addEventListener("change", async () => {
  await setSlot({ urlid: slotLevel.value, enabled: !!slotLevel.value && slotOn.checked });
  renderSlot();
});
slotOn.addEventListener("change", () => setSlot({ urlid: slotLevel.value, enabled: slotOn.checked }));
slotForward.addEventListener("change", () => setSlot({ bringForward: slotForward.checked }));

async function pollEditor() {
  try {
    const r = await fetch("http://127.0.0.1:47615/status", { cache: "no-store" });
    const s = await r.json();
    editorState.className = s.hasLevel ? "ok-dot" : "muted";
    editorState.textContent = s.hasLevel
      ? `Sauce Editor connected · test level “${s.title || "untitled"}” (${(s.bytes / 1048576).toFixed(2)} MB, sent #${s.levelVersion})`
      : "Sauce Editor connected · click Test in game there to send a level";
  } catch {
    editorState.className = "bad-dot";
    editorState.textContent = "Sauce Editor isn't running";
  }
}
setInterval(pollEditor, 3000);
pollEditor();
renderSlot();
chrome.storage.onChanged.addListener((ch) => { if ("ownedUrlids" in ch || "ownedTitles" in ch || "testSlot" in ch) renderSlot(); });

render();
