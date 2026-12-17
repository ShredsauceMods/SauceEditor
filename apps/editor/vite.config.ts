import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  base: "./",
  clearScreen: false,
  resolve: {
    alias: { "@sauce/format": fileURLToPath(new URL("../../packages/format/src/index.ts", import.meta.url)) },
  },
  server: { port: 5173, strictPort: true },
  build: { target: "es2022", outDir: "dist", chunkSizeWarningLimit: 2000 },
});
