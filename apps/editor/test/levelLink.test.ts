import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { levelId, readReply } from "../src/levelLink";

const reply = (entry: object, asString = false) => {
  const json = JSON.stringify([entry]);
  return gzipSync(asString ? JSON.stringify(json) : json).toString("base64");
};
const entry = { urlid: "S7zAss", title: "Rock A Rail", createdBy: "Cube", levelData: btoa("\x05abc") };

describe("level links", () => {
  it("finds the ID in links people paste", () => {
    for (const t of ["https://shredsauce.com/level/S7zAss/rock-a-rail", "http://www.shredsauce.com/level/S7zAss", " shredsauce.com/level/S7zAss/?x=1 ", "S7zAss"]) expect(levelId(t)).toBe("S7zAss");
  });
  it("refuses anything else", () => {
    for (const t of ["", "hello there", "https://evil.example/level/S7zAss", "https://shredsauce.com.evil.example/level/S7zAss", "https://shredsauce.com/controls"]) expect(levelId(t)).toBeNull();
  });
  it("reads the game's reply", async () => {
    for (const text of [reply(entry), reply(entry, true), JSON.stringify([entry])]) {
      const f = await readReply(text, "S7zAss");
      expect([...f.bytes]).toEqual([5, 97, 98, 99]);
      expect(f.meta).toMatchObject({ title: "Rock A Rail", createdBy: "Cube", urlid: "S7zAss" });
    }
  });
  it("says so when there's no level", async () => {
    await expect(readReply(reply({ levelData: null }), "S7zAss")).rejects.toThrow("No level at that link");
    await expect(readReply("<html>", "S7zAss")).rejects.toThrow("unexpected");
  });
});
