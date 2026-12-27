#!/usr/bin/env python3
"""Inspect and compare Shredsauce level captures.

Accepts a capture .zip from the extension, a folder containing levelData.bin, or a raw
levelData.bin file. Standard library only (Python 3.9+).

  python inspect_level.py summary  CAPTURE
  python inspect_level.py objects  CAPTURE [--json out.json]
  python inspect_level.py diff     CAPTURE_A CAPTURE_B
"""
from __future__ import annotations

import argparse
import io
import json
import struct
import sys
import zipfile
from collections import Counter
from pathlib import Path


# ---------- loading ----------

def load(path: str) -> tuple[bytes, dict]:
    p = Path(path)
    if p.is_dir():
        meta = json.loads((p / "meta.json").read_text("utf-8")) if (p / "meta.json").exists() else {}
        return (p / "levelData.bin").read_bytes(), meta
    if zipfile.is_zipfile(p):
        with zipfile.ZipFile(p) as z:
            names = z.namelist()
            data_name = next((n for n in names if n.endswith("levelData.bin")), None)
            if not data_name:
                sys.exit(f"{path}: no levelData.bin inside (for 'Download all' zips, unzip first and pass one folder)")
            if sum(n.endswith("levelData.bin") for n in names) > 1:
                sys.exit(f"{path}: contains several captures; unzip it and pass one folder")
            meta_name = data_name.replace("levelData.bin", "meta.json")
            meta = json.loads(z.read(meta_name)) if meta_name in names else {}
            return z.read(data_name), meta
    return p.read_bytes(), {}


# ---------- parsing (format v5 as decoded so far) ----------

class Reader:
    def __init__(self, data: bytes, pos: int = 0):
        self.d, self.p = data, pos

    def take(self, fmt: str):
        v = struct.unpack_from("<" + fmt, self.d, self.p)
        self.p += struct.calcsize("<" + fmt)
        return v if len(v) > 1 else v[0]

    def string(self) -> str:
        length, shift = 0, 0
        while True:
            b = self.d[self.p]; self.p += 1
            length |= (b & 0x7F) << shift
            shift += 7
            if not b & 0x80:
                break
        s = self.d[self.p:self.p + length].decode("utf-8", "replace")
        self.p += length
        return s


def parse(d: bytes) -> dict:
    r = Reader(d)
    out: dict = {"sections": []}
    out["version"] = r.take("B")
    out["header_unknown"] = d[1:9].hex(" ")
    r.p = 9
    out["world_size"] = list(r.take("3f"))
    hw, hh = r.take("2i")
    out["heightmap_size"] = [hw, hh]
    out["sections"].append(("header", 0, r.p))
    hstart = r.p
    r.p += hw * hh * 4
    out["sections"].append(("heightmap", hstart, r.p))
    heights = struct.unpack_from(f"<{hw*hh}f", d, hstart)
    out["height_range"] = [min(heights), max(heights)]

    sstart = r.p
    sw, sh, sx, layers = r.take("4i")
    ids = list(struct.unpack_from(f"<{layers}i", d, r.p)); r.p += 4 * layers
    out["splat"] = {"w": sw, "h": sh, "unknown_int": sx, "layers": layers, "layer_ids": ids}
    r.p += sw * sh * layers * 4
    out["sections"].append(("terrain paint", sstart, r.p))

    ustart = r.p
    n = r.take("i")
    out["unknown_block_count"] = n
    r.p += n * 48
    out["sections"].append(("unknown 48-byte block", ustart, r.p))

    ostart = r.p
    count = r.take("i")
    out["object_count"] = count
    objects = []
    for _ in range(count):
        start = r.p
        rid = r.take("i")
        path = r.string()
        pos = r.take("3f"); rot = r.take("4f"); scale = r.take("3f")
        flag = r.take("B"); has_color = r.take("B")
        if has_color > 1:
            raise ValueError(f"object at byte {start}: unexpected hasColor={has_color}")
        color = list(r.take("3f")) if has_color else None
        concrete_type = r.take("i")
        data = r.string() if r.take("B") else None  # a custom feature's ID
        objects.append({"offset": start, "id": rid, "prefab": path, "pos": list(pos), "rot": list(rot),
                        "scale": list(scale), "flag": flag, "color": color, "concrete_type": concrete_type, "data": data})
    out["trailing"] = d[r.p:].hex(" ")
    out["objects"] = objects
    out["sections"].append(("objects", ostart, len(d)))
    out["objects_found"] = len(objects)
    out["complete"] = len(d) - r.p == 4
    return out


def net_string(text: str) -> bytes:
    """A .NET string: 7-bit-encoded length, then UTF-8."""
    raw = text.encode("utf-8")
    n = len(raw); prefix = bytearray()
    while True:
        b = n & 0x7F; n >>= 7
        prefix.append(b | (0x80 if n else 0))
        if not n:
            return bytes(prefix) + raw


def write(info: dict, d: bytes) -> bytes:
    """Rebuild the file from parsed parts (terrain and unknown blocks copied as-is).
    Used to prove the object layout is fully understood: output must equal input."""
    ostart = next(s for s in info["sections"] if s[0] == "objects")[1]
    out = bytearray(d[:ostart])
    out += struct.pack("<i", len(info["objects"]))
    for o in info["objects"]:
        out += struct.pack("<i", o["id"]) + net_string(o["prefab"])
        out += struct.pack("<10f", *o["pos"], *o["rot"], *o["scale"])
        out += struct.pack("<BB", o["flag"], 1 if o["color"] is not None else 0)
        if o["color"] is not None:
            out += struct.pack("<3f", *o["color"])
        out += struct.pack("<iB", o["concrete_type"], 0 if o["data"] is None else 1)
        if o["data"] is not None:
            out += net_string(o["data"])
    out += bytes.fromhex(info["trailing"])
    return bytes(out)


# ---------- commands ----------

def cmd_summary(a):
    d, meta = load(a.capture)
    info = parse(d)
    if meta:
        print(f"Title: {meta.get('title')!r}  urlid: {meta.get('urlid')}  kind: {meta.get('kind')}  "
              f"levelType: {meta.get('levelType')}  published: {meta.get('isPublished')}")
        if meta.get("note"):
            print(f"Note: {meta['note']}")
    print(f"Bytes: {len(d):,}   format version: {info['version']}   header bytes 1-8: {info['header_unknown']}")
    print(f"World size (guess): {info['world_size']}")
    print(f"Heightmap: {info['heightmap_size']}  height range {info['height_range'][0]:.4f}..{info['height_range'][1]:.4f}")
    print(f"Terrain paint: {info['splat']}")
    print(f"Unknown 48-byte records: {info['unknown_block_count']}")
    ok = "OK" if info["complete"] else "INCOMPLETE"
    print(f"Objects: {info['object_count']} ({ok}; trailing bytes: {info['trailing']})")
    rt = "identical" if write(info, d) == d else "DIFFERENT (layout not fully understood)"
    print(f"Rewrite check: {rt}")
    for name, c in Counter(o["prefab"] for o in info["objects"]).most_common():
        print(f"  {c:6}  {name}")
    print("Colored objects:", sum(o["color"] is not None for o in info["objects"]),
          " concrete_type values:", dict(Counter(o["concrete_type"] for o in info["objects"])),
          " flag values:", dict(Counter(o["flag"] for o in info["objects"])))
    print("Sections:")
    for name, s, e in info["sections"]:
        print(f"  {name:24} {s:>10,} .. {e:>10,}  ({e-s:,} bytes)")


def cmd_objects(a):
    d, _ = load(a.capture)
    info = parse(d)
    if a.json:
        Path(a.json).write_text(json.dumps(info["objects"], indent=1), "utf-8")
        print(f"Wrote {len(info['objects'])} objects to {a.json}")
        return
    for o in info["objects"][: a.limit]:
        p = ", ".join(f"{v:.2f}" for v in o["pos"]); s = ", ".join(f"{v:.2f}" for v in o["scale"])
        ct = {0: "", 1: " type=none", 2: " type=slide", 3: " type=box", 4: " type=rail"}.get(o["concrete_type"], f" type={o['concrete_type']}")
        c = "none" if o["color"] is None else "(" + ", ".join(f"{v:.3f}" for v in o["color"]) + ")"
        print(f"{o['id']:>11} {o['prefab']:<52} pos({p}) scale({s}) color{c}{ct}")


def cmd_diff(a):
    da, ma = load(a.a); db, mb = load(a.b)
    ia, ib = parse(da), parse(db)
    print(f"A: {len(da):,} bytes, {ia['object_count']} objects  {ma.get('note','')!r}")
    print(f"B: {len(db):,} bytes, {ib['object_count']} objects  {mb.get('note','')!r}")
    for key in ["version", "header_unknown", "world_size", "heightmap_size", "splat", "unknown_block_count", "trailing"]:
        if ia[key] != ib[key]:
            print(f"  {key}: {ia[key]} -> {ib[key]}")

    # terrain sections compared directly when sizes match
    for name in ["heightmap", "terrain paint", "unknown 48-byte block"]:
        sa = next(s for s in ia["sections"] if s[0] == name); sb = next(s for s in ib["sections"] if s[0] == name)
        ca, cb = da[sa[1]:sa[2]], db[sb[1]:sb[2]]
        if ca == cb:
            continue
        if len(ca) == len(cb):
            changed = sum(1 for i in range(0, len(ca), 4) if ca[i:i+4] != cb[i:i+4])
            print(f"  {name}: {changed:,} float values changed")
        else:
            print(f"  {name}: size {len(ca):,} -> {len(cb):,}")

    oa = {o["id"]: o for o in ia["objects"]}; ob = {o["id"]: o for o in ib["objects"]}
    removed = [i for i in oa if i not in ob]; added = [i for i in ob if i not in oa]
    for i in removed[: a.limit]:
        print(f"  - removed {i} {oa[i]['prefab']}")
    for i in added[: a.limit]:
        o = ob[i]; print(f"  + added   {i} {o['prefab']} pos{[round(v,2) for v in o['pos']]} color={o['color']} int={o['concrete_type']}")
    shown = 0
    for i in oa:
        if i not in ob:
            continue
        x, y = oa[i], ob[i]
        diffs = [k for k in ["prefab", "pos", "rot", "scale", "flag", "color", "concrete_type", "data"] if x[k] != y[k]]
        if diffs and shown < a.limit:
            shown += 1
            print(f"  ~ changed {i} {x['prefab']}")
            for k in diffs:
                print(f"      {k}: {x[k]}\n   -> {k}: {y[k]}")
    if not (removed or added or shown):
        print("  objects: identical" if da == db else "  objects: same records")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("summary"); s.add_argument("capture"); s.set_defaults(fn=cmd_summary)
    o = sub.add_parser("objects"); o.add_argument("capture"); o.add_argument("--json"); o.add_argument("--limit", type=int, default=50); o.set_defaults(fn=cmd_objects)
    d = sub.add_parser("diff"); d.add_argument("a"); d.add_argument("b"); d.add_argument("--limit", type=int, default=50); d.set_defaults(fn=cmd_diff)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
