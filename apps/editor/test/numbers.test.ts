import { describe, expect, it } from "vitest";
import { readNumber } from "../src/numbers";

describe("typed numbers", () => {
  it("reads plain numbers", () => {
    expect(readNumber("12.5")).toBe(12.5);
    expect(readNumber(" -3 ")).toBe(-3);
    expect(readNumber("1,5")).toBe(1.5);
    expect(readNumber("15°")).toBe(15);
    expect(readNumber("2e3")).toBe(2000);
  });
  it("works out sums", () => {
    expect(readNumber("2*3+1")).toBe(7);
    expect(readNumber("(2+1)*-4")).toBe(-12);
    expect(readNumber("10/4-1")).toBe(1.5);
  });
  it("turns down anything else", () => {
    for (const bad of ["", "abc", "2+", "(3", "1 2x", "4/0", "--"]) expect(readNumber(bad)).toBeNull();
  });
});
