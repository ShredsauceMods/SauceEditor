# Shredsauce level format: working notes

Status: **the whole file round-trips byte for byte (Python inspector and `@sauce/format`); some fields are still unnamed.** Based on 12 real levels (format version 5): an older 4,380-object level, "Scatterbrain", and 10 step-by-step test saves. Confirmed: parsing and rewriting it gives byte-identical output.

All values are little-endian. Strings are .NET `BinaryWriter` strings: a 7-bit-encoded length, then UTF-8 bytes. The writer is a Unity game.

## Save request

`POST https://shredsauce.com/api/v1/level/saveLevel.php`, sent as `multipart/form-data`. Unity builds the body itself (40-character boundary).

| Field | Example | Notes |
|---|---|---|
| `apiKey` | 64 hex chars | **Secret.** Never log or commit |
| `keyUid`, `uid` | numeric | Account ID |
| `icon` | base64 PNG, 256×256 | Thumbnail |
| `title`, `writeup` | text | `writeup` is sent twice |
| `levelType` | `0` | Meaning unknown |
| `dependencies` | JSON | `{"remoteFeatures":[paths…],"customFeatures":[],"skydomeUrlid":""}`. `remoteFeatures` is every `assets/…` and `level/assets/…` prefab used, in order of first use (confirmed exactly on the sample) |
| `urlid` | `zWEqHl` | Level ID (also in level URLs). Empty for a new level; the response body is then the new ID as plain text |
| `isNew`, `isPublished` | `true` / `false` | `isPublished` = saved as **public**; `false` = private. There are no drafts |
| `saveString` | file `levelData` | The binary level below |

## Other API calls seen (December 2026)

Most request and response bodies are **base64 of gzip** (they start with `H4sI`). The game now uses `fetch`.

| Endpoint | What it is |
|---|---|
| `api/v1/level/getOwnLevels.php` | The signed-in player's levels: a JSON object `{urlid: title, …}`. The capture extension uses it as the ownership list |
| `api/v1/level/getLevelInfo.php` | **The level download.** Form body `request=<base64+gzip JSON>&uid=…`; the JSON asks for `Urlids[]` and flags (`GetLevelData`, `GetTitle`, `GetUid`, `GetPassword`, …). The reply is base64+gzip of a JSON string holding a list: `[{urlid, title, uid (owner), createdBy, up, down, createdTime, isStarred, myRating, levelData}]`. `levelData` is the base64 of exactly the bytes sent as `saveString`. This is the call the test slot will swap |
| `api/v1/level/customFeatures/getCustomFeatureInfo.php` | Fetched once per downloadable feature (letters, light tower and so on) when a level loads |
| `api/v1/level/fetch_levels_for_level_selector.php` | Level browser pages |
| `level/timestamp.php` | Called right before each save |
| `api/v1/account/login.php` | Returns `uid`, `username`, `token` and more. **Secret**: never log |

## Level binary (`saveString`), version 5

| Offset | Type | Value in sample | Meaning |
|---|---|---|---|
| 0 | u8 | 5 | Format version |
| 1 | i32 | 1 | ? |
| 5 | u8, u8 | 1, 1 | ? |
| 7 | u8, u8 | 0, 0 | ? |
| 9 | f32 ×3 | 2048, 1024, 2048 | Probably terrain size X, height Y, Z |
| 21 | i32 ×2 | 257, 257 | Heightmap resolution |
| 29 | f32 × (257·257) | 0.10–0.44 | Heights, normalized 0..1 (× size Y) |
| … | i32 ×3 | 512, 512, 512 | Paint map width, height, ? (maybe resolution) |
| … | i32 | 1–4 | Paint layer count. A new level has 1 layer; painting with another texture adds one (about 1 MB each at 512×512) |
| … | i32 × layers | 0, 4, 3, 2 | Which terrain texture each layer uses |
| … | f32 × (w·h·layers) | — | Paint weights, layer index changing fastest; each cell adds up to 1 (to within about 0.2%) |
| … | i32 | 145 (0 in every new level) | Tree count |
| … | 48 bytes × count | — | Trees (Unity's tree list): i32 kind, f32 ×3 color, f32 ×3 lightmap color, f32 height scale, f32 width scale, f32 ×3 position (0..1 across the terrain). Worked out by Gheat1; checked on a level with 145 trees, which all stand on the ground |
| … | i32 | 4380 | Object count |
| … | object × count | | See below |
| end | i32 | 0 | Unknown trailing value (maybe an empty list) |

### Object record

| Type | Field | Notes |
|---|---|---|
| i32 | id | Unique. The current editor gives each new object a higher id than the last and writes new objects first. Existing objects can come back in reversed order after a reload, so file order carries no meaning beyond the dependency list |
| string | prefab path | e.g. `Objects/Primitives/10x10x10 cube`, `Objects/Rails/Short flat rail`, `assets/features/{version}/{platform}/bigcylinder` |
| f32 ×3 | position | World units |
| f32 ×4 | rotation | Quaternion (x, y, z, w) |
| f32 ×3 | scale | 0.05–333 seen |
| u8 | flag | Always 1 so far |
| u8 | hasColor | 0 or 1. The editor only lets players tint concrete, letters and some features; new concrete is 0.729 gray |
| f32 ×3 | color RGB | Present only if hasColor = 1; values 0..1 |
| i32 | concrete type | **1 none, 2 slide, 3 box, 4 rail** (confirmed with one block of each). 0 on anything that isn't concrete, and on most concrete in the older level |
| u8 | hasData | 0 or 1 |
| string | data | Only when hasData = 1. On `Objects/Primitives/Custom feature` it's the custom feature's ID, e.g. `CMwsdK` (found by Gheat1) |

### Prefab paths (confirmed from the game's saves)

- `Objects/Primitives/`: `10x10x10 cube`, `1x1x1 concrete block`, `5x1x1 concrete block`, `10x1x2 concrete block`, `10x10x1 concrete block`
- `Objects/Rails/`: `Short flat rail`, `Long flat rail`, `Flat rail`, `Flat-down rail`, `Small rail`, `Box`, `Small box`, `Logo box`, `Battleship`, `dfd rail`, `Tube rainbow`, `Tube dfd`, `Tube battleship`
- `Objects/Jumps/`: `Little jump`, `Big jump` (placed at scale 13.40 × 15.93 × 30.51), `Big kicky jump`
- `Objects/Pipe/`: `Medium_qp`, `Halfpipe`
- `Objects/Landings/`: `Block landing`, `Medium landing`, `Big landing`
- `Objects/Decoration/`: `Start gate`, `Stairs`, `Orange fencing` (placed at scale 0.15 × 2.23 × 2.41), `Banner flag`
- `Objects/PlayerStartPosition`: a new level starts with one, at (0, 410, −1020)
- Remote features `assets/features/{version}/{platform}/…`: `bigcylinder`, `sbox`, `cbox`, `lighttower`, `lightsource`, `shinylightcube`, `letters/alpa`…, `letters/num0`…, `letters/symexclamation`… Older levels also use `level/assets/{version}/{platform}/letters/…`.
- `shinylightcube` with **no folder**: placing a `lighttower` adds two of these at its lamps. They are not listed in dependencies.

### Dependencies rule

`remoteFeatures` = every `assets/…` or `level/assets/…` prefab, plus `Objects/Rails/Battleship`, `Objects/Rails/Box` and `Objects/Rails/dfd rail`, each once, in the order objects appear in the file. The game once left out a `dfd rail` it had just placed and listed it on later saves, so the editor always lists them. An older level used `Box` without listing it: this list changes between game versions.

## Open questions

- Header bytes 1–8 and the third `512`: identical in every level so far.
- The per-object flag (always 1); `levelType` (always 0 so far).
- How the game loads a level: the endpoint and whether the response is the same binary.
- Limits: maximum object count, file size and coordinates.
