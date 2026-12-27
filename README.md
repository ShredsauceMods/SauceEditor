# Sauce Editor (pre-alpha)

An unofficial level editor for [Shredsauce](https://shredsauce.com/). Not affiliated with Shredsauce.

## Install

Download from **Releases > Latest build**.

**Windows:** run `SauceEditor.exe`. If Windows says it protected your PC, click **More info > Run anyway**. The app isn't code-signed yet.

**Mac:** open `SauceEditor-mac.dmg` and drag Sauce Editor into Applications. If macOS blocks it, click **Done**, then go to **System Settings > Privacy & Security** and click **Open Anyway**.

**Linux:** use `SauceEditor-linux.AppImage` or `SauceEditor-linux.deb`.

**Helper extension** (Chrome, Edge, Brave and other Chromium browsers). You need it to capture levels and to test in game.

1. Download `SauceEditor-extension.zip` from the same page and unzip it.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the unzipped folder.
4. Reload Shredsauce if it was already open.

## Open a level

1. Save your level in the Shredsauce editor. The helper captures it within a few seconds.
2. Click the helper's icon, then **Download** on that capture.
3. Click **Choose a file** in Sauce Editor and pick the zip, or drag it onto the window.

## Test in game

Set up once: click the helper's icon, pick one of your levels under **Test slot** (a throwaway one is best) and tick **Use test slot**.

1. Press **Test in game** in Sauce Editor. The menu next to it picks where you start: the level's start, the middle of your view, or just before the selected feature.
2. The game tab comes to the front. Open your test-slot level again from the level list. You don't need to reload the page. In a browser, the level opens by itself if the game isn't open yet.
3. Press `Alt+Shift+E` in the game to go back to the editor. You can change this key at `chrome://extensions/shortcuts`.

Only you see the test version, and nothing is uploaded. To keep it, open the test-slot level in the game's own editor while the test slot is on, and save it there.

## Controls

Pick how the keys work in **Edit > Preferences > Controls**. On a Mac, use `Cmd` instead of `Ctrl`. You can change any shortcut there too.

| Action | Shredsauce | Blender | Unity |
|---|---|---|---|
| Move camera | `W` `A` `S` `D`, `Q` down, `E` up | Hold right mouse + the same keys | Hold right mouse + the same keys |
| Turn camera | Right-drag | Middle-drag to orbit | `Alt` + left-drag to orbit |
| Move object | `G` | `G` | `W` |
| Rotate object | `R` | `R` | `E` |
| Scale object | `T` | `S` | `R` |
| Duplicate | `Ctrl+D` | `Shift+D` or `Ctrl+D` | `Ctrl+D` |
| Delete | `X` or `Del` | `X` or `Del` | `Del` |

These are the same in every layout:

| Action | Key |
|---|---|
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` |
| Save | `Ctrl+S` |
| Focus on selection | `F` |
| Repeat last move or rotate on a new copy | `Shift+R` |
| Select more (same type, color, touching) | `Shift+G` |
| Mirror | `Ctrl+M` |
| Drop to ground | `End` |
| Hide / show only selected / show all | `H` / `Shift+H` / `Alt+H` |
| Reshape blocks | `Tab` |
| Test from the start / from here | `Ctrl+T` / `Ctrl+Shift+T` |
| Find any object or action | `F3` |
| Add an object | `Shift+A` |
| Full screen | `Shift+Space` |

While moving, rotating or scaling with a key, press `X`, `Y` or `Z` to lock an axis (twice for the object's own axis), type a number, then press `Enter`. Right-click an object for everything you can do with it.

## The window

- **Layout, Modeling, Terrain:** the tabs at the top switch between placing objects, reshaping blocks and shaping the ground.
- **Bottom:** the objects you can place. In full screen they move to a shelf over the level.
- **Top right:** everything in the level, by type. Click a name to select it, or use the eye and lock.
- **Bottom right:** what's selected, in tabs. Drag any number sideways to change it (`Shift` for small steps), or click it and type. Sums like `12*3` work.
- **Axis balls:** drag them to turn the view, or click X, Y or Z to look along it. The buttons below zoom and move the view when you drag them.
- **View style:** wireframe, plain gray or game colors, at the top right of the level.
- **Reloading** the page brings your level back, with unsaved changes and the camera where it was. Undo steps start over.
- Drag the gaps between panels to resize them. Double-click one to reset it.

## Features

- **Objects:** click one in the list, then click in the level, or drag it in.
- **Build:** makes kickers, quarter pipes and hills out of slabs.
- **Shapes:** a block you reshape stays one piece: click, move, turn, stretch or cut it like any object. The level still holds boxes, which you can see in wireframe. **Object > Join into one shape** does the same for blocks you already have.
- **Fans of slabs:** duplicate a slab, rotate the copy, then press **Repeat**. **Set pivot** picks a corner or edge to turn around.
- **My parts:** select objects and use **Object > Save as part** to place them again in any level. Export and import parts as a file.
- **Snap:** to a grid, to corners, or to the surface under the cursor. Hold `Ctrl` to turn it on or off while you move something.
- **Axes:** move along the object's own axes or the world's, with the axes menu above the level.
- **Stretch one side:** with **Scale** on and one block selected, drag a blue knob.
- **Align and spread:** select several objects and open the **Arrange** tab.
- **Copy and paste:** `Ctrl+C` and `Ctrl+V`, also between levels.
- **Subtract:** select blocks, then `Shift`+click the cutter last, to cut out doors and windows.
- **Terrain:** raise, lower, flatten, smooth and paint. `[` and `]` change the brush size, and `Shift` flips raise and lower. The tree tool doesn't work yet.
- **Outliner:** search, hide and lock objects.

### Reshape blocks

Works on cubes and concrete blocks. Select some and press `Tab`, then pick **Edges** (`2`) or **Faces** (`3`). Drag a face or edge to move it.

| Action | Key |
|---|---|
| Extrude a face | `E` (`Shift+E` in the Shredsauce layout) |
| Inset a face | `I` |
| Taper a face | `S` (`Shift+S` or `T` in the Shredsauce layout, the **Taper** button with Unity keys) |
| Bevel an edge | `Ctrl+B`, wheel for a rounder corner |
| Loop cut | `Ctrl+R`, wheel for more cuts |
| Slide an edge | `G` `G` |
| Bridge two faces | `F` |
| Select an edge loop | `Alt`+click |
| Delete a part | `X` |

Press `Tab` again when you're done, or **Cancel** to throw the changes away. The shape is rebuilt from the game's blocks. Raise **Precision** for fewer blocks, lower it for sharper corners. To edit the shape again, select its blocks and press `Tab`.

## Privacy

- The helper never stores your API key, password, tokens, cookies, email or account ID. It keeps a hash of your account ID to recognize your levels.
- It only captures your own levels. Other people's levels are dropped.
- It only swaps the level you picked as your test slot, and only if the server says you own it.
- Captures stay in your browser until you download them.
- Test levels stay on your own computer. Only Sauce Editor's own page can send one to the helper.

The game sends level data to every player's browser, so someone with their own tools can still copy a level. The helper doesn't do that.

## Capture files

Captures download to `Downloads/shredsauce-captures/`. Each zip contains:

| File | What it is |
|---|---|
| `levelData.bin` | The level, byte for byte |
| `meta.json` | Title, description, level ID, dependencies, your note and a summary |
| `icon.png` | The thumbnail (saves only) |

**Pause capturing** stops new captures. **Export network log** saves the game's last 500 requests: addresses, sizes and field names, with private ones marked `[redacted]`.

## Development

| Folder | What it is |
|---|---|
| `apps/editor/` | The editor: TypeScript, Three.js and Tauri (Rust). Models are in `public/models.zip`, see [MODELS.md](apps/editor/public/MODELS.md) |
| `capture-extension/` | The helper extension. Load this folder unpacked to work on it |
| `packages/format/` | `@sauce/format`: reads and writes levels byte for byte, with a CLI |
| `packages/catalog/` | Draft mapping from game objects to models and icons |
| `tools/inspect_level.py` | Inspects and compares captures |
| `docs/FORMAT.md` | The level format and the game's API |

You need Node.js 20.19+ or 22.12+, and Rust for the desktop app. Linux also needs the packages listed in [build.yml](.github/workflows/build.yml).

```bash
npm install
npm test                                        # format library tests
npm run dev --workspace @sauce/editor           # editor at http://localhost:5173
npm run tauri --workspace @sauce/editor -- dev  # desktop app with hot reload
```

### Web version

The editor also runs as a website, with Test in game working through the helper extension.

1. Add the site's address to the `editor-bridge.js` entry in `capture-extension/manifest.json`, e.g. `"https://example.com/editor/*"`. Until then the helper only answers `localhost:5173`.
2. Run `npm run build --workspace @sauce/editor` and upload `apps/editor/dist` to any static host. The helper is included as `SauceEditor-extension.zip`.

### Hidden features

`apps/editor/src/features.ts` switches features on and off. `openFromLink` (open a level by pasting its shredsauce.com link) is off for now.

### Format library

```bash
npm run build --workspace @sauce/format
node packages/format/dist/cli.js info      capture.zip
node packages/format/dist/cli.js validate  capture.zip
node packages/format/dist/cli.js roundtrip capture.zip
node packages/format/dist/cli.js to-json   capture.zip level.json
node packages/format/dist/cli.js from-json level.json levelData.bin
```

```ts
import { readLevel, writeLevel, remoteFeatures } from "@sauce/format";
const level = readLevel(bytes);
level.objects[0].color = [1, 0.5, 0];
const out = writeLevel(level);        // an unchanged level comes back byte-identical
const deps = remoteFeatures(level);   // the save request's remoteFeatures list
```

### Inspect captures

Needs Python 3.9+, no packages.

```bash
python tools/inspect_level.py summary capture.zip
python tools/inspect_level.py objects capture.zip --limit 20
python tools/inspect_level.py objects capture.zip --json objects.json
python tools/inspect_level.py diff    before.zip after.zip
```

`summary` also checks that the parsed level can be written back byte for byte.

### Builds

GitHub Actions builds Windows, macOS and Linux apps and the extension zip on every push to `main`, and updates the **Latest build** release. Pushing a `v*` tag makes a normal release.
