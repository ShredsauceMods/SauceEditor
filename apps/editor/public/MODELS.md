# Models

All 3D models, textures and catalog icons live in **`models.zip`** (one file, so the repo stays small and easy to upload).

Inside the zip:

| Path | What it is |
|---|---|
| `manifest.json` | The list of game objects: for each prefab path, its display name, palette group, mesh files, texture and icon |
| `meshes/*.obj` | Models (OBJ, as exported from the game) |
| `textures/*.png` | Textures |
| `icons/*.png` | 128×128 catalog icons shown in the object palette |
| `CREDITS.md` | Credits for the models |

## Adding or replacing a model

1. Open `models.zip` with any zip tool (on Windows: right-click → Open with → File Explorer, or 7-Zip).
2. Put the new `.obj` in `meshes/` (and its texture in `textures/`, its icon in `icons/`).
3. In `manifest.json`, find the object's prefab path (for example `"Objects/Rails/Small rail"`) and set `"meshes": ["meshes/your-file.obj"]`, plus `"texture"` and `"icon"` if you added them.
4. Save the zip and upload it. Objects without a model show as orange boxes until then.
