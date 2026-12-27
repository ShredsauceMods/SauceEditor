# Models

All 3D models, textures and object icons are in **`models.zip`**:

| Path | What it is |
|---|---|
| `manifest.json` | For each prefab path: display name, palette group, mesh files, texture and icon |
| `meshes/*.obj` | Models (OBJ, as exported from the game) |
| `textures/*.png` | Textures |
| `icons/*.png` | 128x128 icons for the object list |
| `CREDITS.md` | Credits for the models |

## Adding or replacing a model

1. Open `models.zip` with a zip tool. On Windows, right-click it and pick **Open with > File Explorer**, or use 7-Zip.
2. Put the `.obj` in `meshes/`, its texture in `textures/` and its icon in `icons/`.
3. In `manifest.json`, find the object's prefab path, like `"Objects/Rails/Small rail"`, and set `"meshes": ["meshes/your-file.obj"]`. Set `"texture"` and `"icon"` too if you added them.
4. Save the zip and upload it.

Objects without a model show as orange boxes.
