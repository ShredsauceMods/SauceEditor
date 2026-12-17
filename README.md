# Sauce Editor (pre-alpha)

A standalone level editor for [Shredsauce](https://shredsauce.com/), plus the tools behind it. Not affiliated with Shredsauce.

## For map makers

1. **Download** `SauceEditor.exe` from this repo's **Releases → Latest build** page and double-click it. No install needed.
   The first time, Windows may say it protected your PC (the app isn't code-signed yet): click **More info → Run anyway**.
2. **Install the helper extension** (needed for Test in game): download `SauceEditor-extension.zip` from the same page and unzip it.
   Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**, click **Load unpacked**, and pick the unzipped folder.
3. **Get a level into the editor:** open Shredsauce, open one of your levels and save it. The helper captures it. Click the helper's icon, then **Download** on that capture, and open the zip in Sauce Editor (or drag it onto the window).
4. **Edit.** The default **Shredsauce layout** works like the game's own editor: `W`/`A`/`S`/`D` move (W goes where you look), `Q`/`E` go down/up, right-drag turns the view, and the arrows follow the object's own axes. Prefer **Blender keys** or **Unity keys**? Switch at the top right (or Level tab → Editor).
   - The right panel has the game's three tabs: **Terrain**, **Features** (the selected object) and **Level** (save, play, editor settings, interface size).
   - The object list on the left uses the game's order (Rails, Jumps, Landings, Pipe, Primitives, Decoration). Click an item then click in the level, or drag it straight in. Click a group's name to fold it.
   - Mouse: pick Move / Rotate / Scale in the icon bar on the left and drag the gizmo. The 5th icon switches between the object's own axes and world axes, like the game. With Scale and one block selected, the small blue knobs stretch just one side.
   - Keyboard: Shredsauce layout `G` move, `R` rotate, `T` scale; Blender `G`/`R`/`S`; then `X`/`Y`/`Z` (twice for the object's own axis), type a number, `Enter`. Unity: `Q`/`W`/`E`/`R` switch tools.
   - Under the viewport: **Focus**, **Duplicate**, **Reset rotation**, **Delete** (same as the game), then the extras.
   - **Fans of slabs** (curved hills and transitions): duplicate a slab, rotate the copy, then **Repeat** (`Shift+R`, or ×5/×10/×20 from the button) keeps going with the same turn. **Set pivot** lets you click a corner or edge to turn around, so each slab hinges on the last.
   - **Build** (top of the object list): kicker, quarter pipe and hill/roller made of slabs in one click. Set height, angle, width and number of slabs, then click in the level.
   - **My parts**: select objects, **More → Save as part**, then place them again in any level. Export/Import shares them as a file.
   - **Terrain tab**: raise/lower (Shift flips), flatten, smooth and paint brushes with Size, Amount and three brush shapes (`[`/`]` resize), and **Slope up/down** for the whole hill (objects can move with the ground). Each stroke is one undo. The tree tool needs a capture before it can work.
   - **⚙ Settings** (top right): change any shortcut and the camera keys, camera move speed, look/orbit sensitivity, zoom speed and invert, interface size, which helpers show, snapping steps and testing options. Changes save straight away; Reset puts them back.
   - Every action has a button: the **action bar** under the viewport shows what you can do with the current selection (with its key), and **right-click** opens the same list plus copy, hide and frame. Hovering an object outlines it in blue.
   - **Snap** (toggle, or hold `Ctrl` to flip it): Grid steps, Corners (lines objects up corner-to-corner and edge-to-edge), or Surface (drops objects onto whatever's under the cursor, optionally tilted to it).
   - Global/Local axes and Median/Individual pivot are in the viewport bar. `End` drops objects to the ground; the properties panel aligns and spreads several objects.
   - **Mirror** (`Ctrl+M`): a mirrored copy on the +X/Y/Z side, or flip in place. **Subtract**: select blocks, then Shift+click the cutter last, and the cutter is cut out of them (doors, windows). **Select** more: same type (`Shift+G`), same color, or everything touching (`Ctrl+L`).
   - **Edit mode: reshape blocks** (cube and concrete blocks). Select blocks and press `Tab` (or click **Edit**).
      - Click **Edges** (`2`) or **Faces** (`3`). Click to select, Shift+click to add, Alt+click an edge for its whole loop.
      - **Drag** a face to push or pull it; drag an edge to move it. Or use `G` (then `X`/`Y`/`Z`, twice = along the normal), type a value, `Enter`.
      - `Ctrl+R` **loop cut** (wheel for more cuts), then drag the new edge: that's how you make a roof ridge or a ramp. `G` `G` slides an edge along the shape.
      - `E` **extrude**, `I` **inset** (then pull it out: chimneys, ledges), `S` on a face **tapers** it, `Ctrl+B` **bevel** (wheel for a rounder corner), `F` **bridges** two selected faces, `X` deletes a part.
      - The properties panel sets the color and concrete type of the parts you select.
      - Press **Done** (`Tab`) and the shape is rebuilt from the game's blocks. Straight blocks stay single blocks; slanted shapes are built from a few blocks that only stick out where nobody sees it (into the ground, or into the shape itself), and never more than **Precision** (top bar, default 0.05) anywhere else. The action bar shows how many blocks it will take. Raise Precision for fewer blocks, lower it for sharper corners.
      - Selecting those blocks again and pressing `Tab` gives you the clean shape back to keep editing. **Cancel** throws the edit away; `Ctrl+Z` undoes steps inside edit mode.
   - The **Outliner** tab lists every object by type, with search, hide and lock. `H` hides, `Shift+H` shows only the selection, `Alt+H` shows everything.
   - `Ctrl+C`/`Ctrl+V` copy and paste (also between levels), `Ctrl+D` duplicates, `Shift+G` selects every object of the same type. The **Edit** menu lists all of it.
5. **Test in game:**
   - In the helper's page, under **Test slot**, pick one of your levels (a throwaway one is best) and tick **Use test slot**. You only do this once.
   - In Sauce Editor, press **Test in game** (`Ctrl+T`). The ▾ next to it picks where the ride starts:
     - **From the start**: the level's real start.
     - **From here** (`Ctrl+Shift+T`): on the ground in the middle of your view, facing where the camera looks.
     - **Before the selected feature**: a run-up (30 by default) before what you selected, coming from the camera's side.
     Only the test copy is changed; the level you save keeps its real start.
   - The game tab comes to the front with a short note. Open your test-slot level again from the game's level list. There's no page reload, so you stay signed in. Only you see the test version; nothing is uploaded.
   - `Alt+Shift+E` in the game takes you back to the editor (change it at `chrome://extensions/shortcuts`). Untick **Bring the game forward on Test** in the helper if you'd rather switch yourself.
6. **Keep it:** open the test-slot level in the game's own editor while the test slot is on, and save it there (public or private).
   That's the only step that uploads anything, and it's the game's own save button.

### Safety

- The editor shares your test level only with your own computer (127.0.0.1); web pages can't read it.
- The helper only swaps a level the server says **you** own, and only the one you picked as your test slot.
- The helper never stores your API key, password, token, cookies or account ID. It keeps only a one-way fingerprint (hash) of your account ID to recognize your levels.

## For developers

| Folder | What it is |
|---|---|
| `apps/editor/` | Sauce Editor: TypeScript + Three.js UI in a Tauri (Rust) desktop shell. Models, textures and icons are in `apps/editor/public/models.zip` (see `MODELS.md` beside it) |
| `packages/format/` | `@sauce/format`: reads and writes Shredsauce levels byte for byte, plus the `sauce-format` CLI |
| `capture-extension/` | The helper extension: test slot and level captures |
| `packages/catalog/` | Draft mapping from game objects to models and icons |
| `tools/inspect_level.py` | Python inspector and diff tool for captures |
| `docs/FORMAT.md` | Everything known about the level format and the game's API |

GitHub Actions builds the Windows `.exe` (plus macOS and Linux) on every push to `main` and updates the **Latest build** release.
To work on it locally you need Node.js 20+ and Rust (plus, on Linux, the WebKitGTK packages listed in the workflow):

```bash
npm install
npm test                                        # format library tests
npm run dev --workspace @sauce/editor           # editor in a browser at http://localhost:5173 (no test slot)
npm run tauri --workspace @sauce/editor -- dev  # the desktop app with hot reload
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
