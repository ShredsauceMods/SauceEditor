import { defineConfig, type Plugin } from "vite";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildZip } from "../../capture-extension/src/lib/zip.js";

/** Puts the helper extension next to the web version, so people can download it from the page. */
function helperDownload(): Plugin {
  const NAME = "SauceEditor-extension.zip";
  const dir = fileURLToPath(new URL("../../capture-extension", import.meta.url));
  const zip = () => buildZip(readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && !f.name.startsWith("."))
    .map((f) => { const p = join(f.parentPath, f.name); return { name: relative(dir, p).split(sep).join("/"), data: new Uint8Array(readFileSync(p)) }; }));
  return {
    name: "helper-download",
    configureServer(server) {
      server.middlewares.use(`/${NAME}`, (_req, res) => { res.setHeader("content-type", "application/zip"); res.end(zip()); });
    },
    generateBundle() {
      if (!process.env.TAURI_ENV_PLATFORM) this.emitFile({ type: "asset", fileName: NAME, source: zip() }); // (the desktop app doesn't need it)
    },
  };
}

export default defineConfig({
  base: "./",
  clearScreen: false,
  plugins: [helperDownload()],
  resolve: {
    alias: { "@sauce/format": fileURLToPath(new URL("../../packages/format/src/index.ts", import.meta.url)) },
  },
  server: { port: 5173, strictPort: true },
  build: { target: "es2022", outDir: "dist", chunkSizeWarningLimit: 2000 },
});
