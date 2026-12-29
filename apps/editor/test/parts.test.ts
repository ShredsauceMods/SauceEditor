import { describe, it, expect } from "vitest";
import { partToCode, codeToPart, cleanPart, partsFile, readPartsFile, MAX_OBJECTS, type Part } from "../src/partsCodec";
import { Groups } from "../src/groups";
import type { LevelObject } from "@sauce/format";

const CUBE = "Objects/Primitives/10x10x10 cube", CON = "Objects/Primitives/1x1x1 concrete block";
const known = (p: string) => p === CUBE || p === CON || p === "Objects/PlayerStartPosition";
const obj = (i: number, o: Partial<LevelObject> = {}): LevelObject => { const a = i * 0.07; return { id: i, prefab: i % 3 ? CUBE : CON, position: [i * 1.37 - 9, Math.sin(i) * 3, i * 0.41], rotation: [Math.sin(a / 2), 0, 0, Math.cos(a / 2)], scale: [0.8, 0.05, 0.6 + i * 0.01], flag: 1, color: i % 3 ? null : [0.2, 0.4, 0.6], concreteType: i % 3 ? 0 : 4, data: null, ...o }; };
const part = (n: number): Part => ({ key: "k", name: "Down rail ✨", folder: "Rails", author: "me", objects: Array.from({ length: n }, (_, i) => obj(i)), created: 1, share: "yes" });

describe("part codes", () => {
  it("come back the same, to a millimetre", async () => {
    const p = part(60), r = await codeToPart(`here you go:\n\`\`\`${await partToCode(p)}\`\`\``, known);
    expect(r.name).toBe("Down rail ✨"); expect(r.author).toBe("me"); expect(r.objects.length).toBe(60);
    r.objects.forEach((o, i) => {
      const w = p.objects[i]!;
      o.position.forEach((v, k) => expect(Math.abs(v - w.position[k]!)).toBeLessThan(0.00051));
      o.rotation.forEach((v, k) => expect(Math.abs(v - w.rotation[k]!)).toBeLessThan(0.0001));
      o.scale.forEach((v, k) => expect(Math.abs(v - w.scale[k]!)).toBeLessThan(0.00001));
      expect([o.prefab, o.concreteType, o.flag]).toEqual([w.prefab, w.concreteType, w.flag]);
      expect(!!o.color).toBe(!!w.color);
    });
  });
  it("40 blocks fit in one chat message", async () => { expect((await partToCode(part(40))).length).toBeLessThan(2000); });
  it("a cut-off or changed code is refused", async () => {
    const c = await partToCode(part(20));
    await expect(codeToPart(c.slice(0, -10), known)).rejects.toThrow(/damaged/);
    await expect(codeToPart(c.replace(/.(.{5})$/, (m, t: string) => (m[0] === "A" ? "B" : "A") + t), known)).rejects.toThrow(/damaged/);
    await expect(codeToPart("hello", known)).rejects.toThrow(/isn't a part code/);
  });
});

describe("parts from outside", () => {
  it("broken objects are left out, missing fields get safe values", () => {
    const { concreteType: _c, data: _u, ...noType } = obj(0);
    const r = cleanPart({ name: "<b>x</b>\n", objects: [noType, obj(1, { prefab: "Objects/Nope" }), obj(2, { position: [NaN, 0, 0] }), obj(3, { scale: ["2", 1, 1] as never }), obj(4, { prefab: "Objects/PlayerStartPosition" }), null, obj(5, { rotation: [0, 0, 0, 0] })] }, known)!;
    expect(r.objects.length).toBe(1); expect(r.dropped).toBe(6);
    expect(r.objects[0]!.concreteType).toBe(1); expect(r.objects[0]!.data).toBe(null);
    expect(r.name).not.toMatch(/[<>]/);
  });
  it("reads its own files and the older ones", () => {
    expect(readPartsFile(partsFile([part(5)]), known)[0]!.objects.length).toBe(5);
    expect(readPartsFile(JSON.stringify({ sauceParts: 1, parts: [{ name: "old", objects: [obj(1)], created: 1 }] }), known)[0]!.name).toBe("old");
    expect(() => readPartsFile("{}", known)).toThrow(); expect(() => readPartsFile("nope", known)).toThrow();
  });
  it("caps the size", () => { expect(cleanPart(part(MAX_OBJECTS + 50), known)!.objects.length).toBe(MAX_OBJECTS); });
});

describe("groups", () => {
  it("copies get a group of their own, replacements join, undo restores", () => {
    const os = [1, 2, 3, 11, 12, 21].map((i) => obj(i, { id: i }));
    const g = new Groups(() => os);
    const a = g.make([1, 2], "Rail"); const snap = g.snapshot();
    g.copied([[1, 11], [2, 12]]);
    expect(g.of(11)!.name).toBe("Rail 2"); expect(g.of(11)).toBe(g.of(12)); expect(g.of(1)).toBe(a);
    g.replaced([1], [21]); expect(g.of(21)).toBe(a);
    g.restore(snap); expect(g.of(11)).toBeUndefined(); expect(g.of(2)!.name).toBe("Rail");
  });
});
