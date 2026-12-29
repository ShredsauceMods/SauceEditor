# Sauce Editor (pre-alpha)

A standalone level editor for [Shredsauce](https://shredsauce.com/), plus the tools behind it. Not affiliated with Shredsauce.

## Use it

**<https://shredsaucemods.github.io/SauceEditor/>** in Chrome or Edge. Nothing to install, and your levels stay on your computer.

**Just trying it?** Click **Practice Level** on the start screen.

1. **Get the helper extension** (link on the start screen). Unzip it, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the folder.
2. **Get your level:** save it in Shredsauce, click the helper's icon, then **Download**. Open that file in the editor.
3. **Build.** Click an object on the shelf at the bottom (or press `Space`), then click in the level. `WASD` moves, `Q`/`E` go down and up, right-drag looks, right-click opens a menu, `F3` finds any command.
4. **Test in Game** (`Ctrl+Enter`). Once: in the helper, pick one of your levels as the **test slot**. Then reopen that level in Shredsauce to ride your edit.
5. **Keep it:** open the test level in the game's own editor and save it there. That is the only step that uploads anything.

**Tabs:** **Terrain**, **Features** and **Level** as in the game's editor, plus **Shape** (`Tab`), which reshapes blocks by their edges and faces.

**Reshaped blocks act as one object.** Move, turn, stretch or cut them like any block. **Edit > Join into One Shape** does the same for blocks you already have, and **Split into Blocks** undoes it. The outline view (`Shift+Z`) shows the real blocks.

**Tools menu:** Extend Slab, Fan Slab, Join Slab Edges, Hinge, Smooth Slabs, Check Slab Joints, Row or Circle, Along a Path, Wire, Rail or Pipe, Snow Chunks, Cut a Hole, Measure. Each shows a live preview: wheel to adjust, `Enter` to add, `Esc` to cancel.

**Changed your mind about a number?** After most actions a panel at the bottom left keeps the settings you just used. Change them there and it's redone.

**My Parts** (last tab on the shelf) saves things to reuse or share. Parts, groups, shapes and backups live in your browser, so **Export** your parts now and then.

**Trees** are a brush in the Terrain tab: drag to plant, `Shift`-drag to remove.

### Safety

- The helper stores no API key, password, token or cookies, only a one-way fingerprint of your account ID to recognize your levels.
- It only swaps the level you picked as test slot, and only when the server says you own it.
- It takes test levels only from this site's exact address. The site can't read your captures or account, and closing the editor tab ends the test.
- Parts can only be shared from levels confirmed as yours.

## For developers

| Folder | What it is |
|---|---|
| `apps/editor/` | Sauce Editor: TypeScript + Three.js. Models, textures and icons are in `apps/editor/public/models.zip` (see `MODELS.md` beside it) |
| `packages/format/` | `@sauce/format`: reads and writes Shredsauce levels byte for byte, plus the `sauce-format` CLI |
| `capture-extension/` | The helper extension: test slot and level captures |
| `packages/catalog/` | Draft mapping from game objects to models and icons |
| `tools/inspect_level.py` | Python inspector and diff tool for captures |
| `docs/FORMAT.md` | Everything known about the level format and the game's API |

**Icons:** always [Lucide](https://lucide.dev). Editor icons are listed in `apps/editor/src/icons.ts`, the helper's in `capture-extension/src/lib/icons.js`. **Font:** [Inter](https://rsms.me/inter/) (SIL Open Font License).

**Thanks to Gheat1** for working out custom features and trees in the level format, and for shapes that act as one object, join and split, reopening after a reload, and the drawings for objects without pictures.

**The website:** `.github/workflows/pages.yml` builds it on every push to `main`. One-time setup: repo **Settings → Pages → Source: GitHub Actions**.
If the repo or owner is renamed, or you use your own domain, change the address in `capture-extension/manifest.json` and `isEditorPage` in `capture-extension/src/lib/editor.js`.

To work on it locally you need Node.js 20+:

```bash
npm install
npm test                                        # format library tests
npm run dev --workspace @sauce/editor           # editor in a browser at http://localhost:5173 (no test slot)
```

## Format library

Needs Node.js 20 or newer.

```bash
npm install
npm test                      # unit tests, plus every level in test-fixtures/
npm run build
node packages/format/dist/cli.js info      capture.zip
node packages/format/dist/cli.js validate  capture.zip
node packages/format/dist/cli.js roundtrip capture.zip
node packages/format/dist/cli.js to-json   capture.zip level.json
node packages/format/dist/cli.js from-json level.json levelData.bin
```

```ts
import { readLevel, writeLevel, validateLevel, remoteFeatures } from "@sauce/format";
const level = readLevel(bytes);          // objects, terrain, paint; unknown parts kept as-is
level.objects[0].color = [1, 0.5, 0];
const out = writeLevel(level);           // unchanged levels come back byte-identical
const deps = remoteFeatures(level);      // the save request's remoteFeatures list, in the game's order
```

## The helper extension in detail

Works in Chrome, Edge, Brave and other Chromium browsers on Windows, macOS and Linux.

1. Download and unzip this repo.
2. Open `chrome://extensions` (Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `capture-extension` folder.
5. Optional: pin the extension so its badge (the number of captures) stays visible.

If Shredsauce was already open, reload its tab once.

## Use it

1. Open one of **your** levels in the Shredsauce level editor.
2. Save it. The badge count goes up within a few seconds.
3. Click the extension icon to open the **captures page**.
4. Write a short note on the capture saying what you changed (for example: “moved one 10x10x10 cube up 1 unit”).
5. Click **Download** for one capture, or **Download all**. Files go to `Downloads/shredsauce-captures/`.

Each download is a zip containing:

| File | What it is |
|---|---|
| `levelData.bin` | The level, byte for byte as the game sent it |
| `meta.json` | Title, description, urlid, levelType, publish state, dependencies, your note, and a summary |
| `icon.png` | The level thumbnail (saves only) |

**Pause capturing** stops new captures. **Export network log** saves a redacted list of the game's recent requests (addresses, sizes and field names only), which helps us map how the game loads levels.

### What's protected

- **Never stored:** your API key, `keyUid`/`uid`, cookies, passwords, tokens, session IDs or email. They're removed before anything is saved, and the network log shows only their names, marked `[redacted]`.
- **Only your levels:** a save capture comes from the game's save request, and you can only save levels you own. A level *download* is kept only if it's one of the levels you've saved while the extension was running. Downloads of anyone else's level are dropped.
- Everything stays in your browser until you click Download.

> This is a speed bump, not a lock. The game has to send level data to every player's browser, so a determined person with their own tools can always get those bytes. This extension just doesn't help with that.

## Inspect captures

Needs Python 3.9 or newer. No packages to install.

```bash
python tools/inspect_level.py summary  capture.zip
python tools/inspect_level.py objects  capture.zip --limit 20
python tools/inspect_level.py objects  capture.zip --json objects.json
python tools/inspect_level.py diff     before.zip after.zip
```

`summary` ends with a **rewrite check**: it rebuilds the file from what it parsed and confirms the result matches the original byte for byte.
