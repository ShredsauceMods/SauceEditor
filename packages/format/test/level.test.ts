import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  readLevel, writeLevel, validateLevel, remoteFeatures, newObjectId,
  levelToJson, levelFromJson, readTree, writeTree, FormatError, type Level,
} from "../src/index.js";

/** A tiny level built in code, so tests run without anyone's private level files. */
function tinyLevel(): Level {
  return {
    version: 5,
    headerUnknown: new Uint8Array([1, 0, 0, 0, 1, 1, 0, 0]),
    worldSize: [2048, 1024, 2048],
    heightmap: { width: 3, height: 2, heights: new Float32Array([0, 0.1, 0.2, 0.3, 0.4, 0.5]) },
    paint: { width: 2, height: 1, unknownInt: 2, layerIds: [0, 4], weights: new Float32Array([1, 0, 0.25, 0.75]) },
    trees: [new Uint8Array(48).fill(7)],
    objects: [
      { id: 2147483647, prefab: "Objects/PlayerStartPosition", position: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [1, 1, 1], flag: 1, color: null, concreteType: 0, data: null },
      { id: 211523456, prefab: "assets/features/{version}/{platform}/bigcylinder", position: [-5.5, 0.25, 9], rotation: [0, 0.7071068, 0, 0.7071068], scale: [100, 100, 100], flag: 1, color: [1, 0.5, 0], concreteType: 2, data: null },
      { id: 7, prefab: "Objects/Primitives/Ünïcödé name that is longer than one hundred and twenty-seven bytes so the length prefix needs two bytes ............", position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], flag: 1, color: null, concreteType: 0, data: null },
    ],
    trailing: new Uint8Array(4),
  };
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

describe("synthetic level", () => {
  it("round-trips through binary", () => {
    const bytes = writeLevel(tinyLevel());
    const back = readLevel(bytes);
    expect(back.objects).toEqual(tinyLevel().objects.map((o) => ({
      ...o,
      position: o.position.map(Math.fround), rotation: o.rotation.map(Math.fround), scale: o.scale.map(Math.fround),
      color: o.color && o.color.map(Math.fround),
    })));
    expect(same(writeLevel(back), bytes)).toBe(true);
  });

  it("round-trips through JSON", () => {
    const bytes = writeLevel(tinyLevel());
    const viaJson = writeLevel(levelFromJson(JSON.parse(JSON.stringify(levelToJson(readLevel(bytes))))));
    expect(same(viaJson, bytes)).toBe(true);
  });

  it("keeps a custom feature's ID", () => {
    const lvl = tinyLevel();
    lvl.objects.splice(1, 0, { ...lvl.objects[0]!, id: 9, prefab: "Objects/Primitives/Custom feature", data: "CMwsdK" });
    const bytes = writeLevel(lvl), back = readLevel(bytes);
    expect(back.objects[1]!.data).toBe("CMwsdK");
    expect(back.objects.map((o) => o.prefab)).toEqual(lvl.objects.map((o) => o.prefab)); // what follows is still read from the right place
    expect(same(writeLevel(back), bytes)).toBe(true);
    expect(same(writeLevel(levelFromJson(JSON.parse(JSON.stringify(levelToJson(back))))), bytes)).toBe(true);
  });

  it("reads and writes trees", () => {
    const t = { prototype: 0, color: [1, 1, 1], lightmapColor: [1, 1, 1], heightScale: 1.25, widthScale: 0.75, position: [0.5, 0.25, 0.125] } as const;
    const b = writeTree(t as never);
    expect(b.length).toBe(48);
    expect(readTree(b)).toEqual(t);
    const odd = new Uint8Array(48).map((_, i) => (i * 5) % 60);
    expect(same(writeTree(readTree(odd)), odd)).toBe(true);
  });

  it("lists remote features in first-use order", () => {
    expect(remoteFeatures(tinyLevel())).toEqual(["assets/features/{version}/{platform}/bigcylinder"]);
  });

  it("makes new ids that don't collide", () => {
    const lvl = tinyLevel();
    expect(newObjectId(lvl)).toBe(2147483646); // max id is 2^31-1, so it falls back downward
    lvl.objects[0]!.id = 213172145;
    expect(newObjectId(lvl)).toBe(213172146);
  });

  it("flags problems", () => {
    const lvl = tinyLevel();
    lvl.objects.push({ ...lvl.objects[0]!, scale: [0, 1, 1] });
    const msgs = validateLevel(lvl, { dependencies: [] }).map((i) => i.message);
    expect(msgs.some((m) => m.includes("Duplicate object id"))).toBe(true);
    expect(msgs.some((m) => m.includes("zero scale"))).toBe(true);
    expect(msgs.some((m) => m.includes("not listed in dependencies"))).toBe(true);
    expect(msgs.some((m) => m.includes("2 player start positions"))).toBe(true);
  });

  it("rejects truncated and unknown-version files with a byte offset", () => {
    const bytes = writeLevel(tinyLevel());
    expect(() => readLevel(bytes.subarray(0, bytes.length - 30))).toThrow(FormatError);
    const v9 = bytes.slice(); v9[0] = 9;
    expect(() => readLevel(v9)).toThrow(/version 9/);
  });

  it("refuses to write inconsistent data", () => {
    const lvl = tinyLevel();
    lvl.heightmap.width = 4;
    expect(() => writeLevel(lvl)).toThrow(/heightmap/);
  });
});

// Real levels: put levelData.bin files (or capture folders) in SAUCE_FIXTURES or ../../test-fixtures.
// They are git-ignored because levels belong to their authors.
const fixtureDir = process.env.SAUCE_FIXTURES ?? join(__dirname, "../../../test-fixtures");
const fixtures: string[] = [];
const walk = (d: string) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith(".bin")) fixtures.push(p);
  }
};
if (existsSync(fixtureDir)) walk(fixtureDir);

describe.skipIf(fixtures.length === 0)("real levels", () => {
  for (const f of fixtures) {
    it(`reproduces ${f.slice(fixtureDir.length + 1)} byte for byte`, () => {
      const bytes = new Uint8Array(readFileSync(f));
      const level = readLevel(bytes);
      expect(same(writeLevel(level), bytes)).toBe(true);
      expect(validateLevel(level).filter((i) => i.severity === "error")).toEqual([]);
    });
    const metaPath = join(f, "..", "meta.json");
    if (existsSync(metaPath)) {
      it(`lists every dependency the game sent, in its order, for ${f.slice(fixtureDir.length + 1)}`, () => {
        // The game sometimes leaves a remote catalog rail out (seen once, right after placing it),
        // so ours may be longer; it must never miss one, and the shared ones must keep the game's order.
        const theirs: string[] = JSON.parse(readFileSync(metaPath, "utf8")).dependencies.remoteFeatures;
        const ours = remoteFeatures(readLevel(new Uint8Array(readFileSync(f))));
        expect(ours.filter((p) => theirs.includes(p))).toEqual(theirs);
      });
    }
  }
});
