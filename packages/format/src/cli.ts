#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { readLevel, writeLevel, validateLevel, remoteFeatures, levelToJson, levelFromJson, type Level } from "./index.js";

const USAGE = `sauce-format: read, check and convert Shredsauce level files

  sauce-format info      <level>           Summary of a level
  sauce-format validate  <level>           List problems (uses dependencies from a capture's meta.json)
  sauce-format roundtrip <level>           Check that reading and writing gives identical bytes
  sauce-format to-json   <level> <out.json>
  sauce-format from-json <in.json> <out.bin>

<level> can be a levelData.bin or a capture .zip from the capture extension.`;

interface Input { bytes: Uint8Array; meta?: Record<string, unknown> }

/** Minimal zip reader (stored or deflated entries), enough for capture zips. */
function readZip(buf: Uint8Array): Map<string, Uint8Array> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Not a valid zip file");
  const n = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < n; i++) {
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
    const dataStart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = buf.subarray(dataStart, dataStart + csize);
    if (method === 0) out.set(name, data);
    else if (method === 8) out.set(name, new Uint8Array(inflateRawSync(data)));
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

function load(path: string): Input {
  const buf = new Uint8Array(readFileSync(path));
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const files = readZip(buf);
    const levels = [...files.keys()].filter((k) => k.endsWith("levelData.bin"));
    if (levels.length !== 1) throw new Error(`${path}: expected exactly one levelData.bin inside, found ${levels.length}. Unzip "Download all" files first.`);
    const metaName = levels[0]!.replace(/levelData\.bin$/, "meta.json");
    const meta = files.has(metaName) ? JSON.parse(new TextDecoder().decode(files.get(metaName))) : undefined;
    return { bytes: files.get(levels[0]!)!, meta };
  }
  return { bytes: buf };
}

function info(level: Level, bytes: number): void {
  const counts = new Map<string, number>();
  for (const o of level.objects) counts.set(o.prefab, (counts.get(o.prefab) ?? 0) + 1);
  const colored = level.objects.filter((o) => o.color).length;
  console.log(`Format v${level.version}, ${bytes.toLocaleString()} bytes`);
  console.log(`World size: ${level.worldSize.join(" x ")}`);
  console.log(`Heightmap ${level.heightmap.width}x${level.heightmap.height}; paint ${level.paint.width}x${level.paint.height} with layers [${level.paint.layerIds.join(", ")}]`);
  console.log(`Unknown 48-byte records: ${level.unknownRecords.length}`);
  console.log(`Objects: ${level.objects.length} (${colored} tinted)`);
  for (const [k, v] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(6)}  ${k}`);
  const rf = remoteFeatures(level);
  if (rf.length) console.log(`Remote features: ${rf.length}`);
}

function main(argv: string[]): number {
  const [cmd, a, b] = argv;
  try {
    switch (cmd) {
      case "info": {
        const { bytes } = load(need(a));
        info(readLevel(bytes), bytes.length);
        return 0;
      }
      case "validate": {
        const { bytes, meta } = load(need(a));
        const deps = (meta?.dependencies as { remoteFeatures?: string[] } | undefined)?.remoteFeatures;
        const issues = validateLevel(readLevel(bytes), { dependencies: deps });
        for (const i of issues) console.log(`${i.severity.toUpperCase()}${i.object !== undefined ? ` [object ${i.object}]` : ""}: ${i.message}`);
        console.log(issues.length ? `${issues.length} issue(s)` : "No issues found");
        return issues.some((i) => i.severity === "error") ? 1 : 0;
      }
      case "roundtrip": {
        const { bytes } = load(need(a));
        const out = writeLevel(readLevel(bytes));
        const same = out.length === bytes.length && out.every((v, i) => v === bytes[i]);
        console.log(same ? "Identical: the format library fully reproduces this file." : `DIFFERENT (${bytes.length} -> ${out.length} bytes)`);
        return same ? 0 : 1;
      }
      case "to-json": {
        const { bytes } = load(need(a));
        writeFileSync(need(b), JSON.stringify(levelToJson(readLevel(bytes)), null, 1));
        console.log(`Wrote ${b}`);
        return 0;
      }
      case "from-json": {
        const j = JSON.parse(readFileSync(need(a), "utf8"));
        writeFileSync(need(b), writeLevel(levelFromJson(j)));
        console.log(`Wrote ${b}`);
        return 0;
      }
      default:
        console.log(USAGE);
        return cmd ? 2 : 0;
    }
  } catch (e) {
    console.error(`Error: ${(e as Error).message}`);
    return 1;
  }
}

function need(x: string | undefined): string {
  if (!x) { console.log(USAGE); process.exit(2); }
  return x;
}

process.exit(main(process.argv.slice(2)));
