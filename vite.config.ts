import { existsSync, readFileSync } from "node:fs";
import { defineConfig } from "vite";

const buildFile = new URL(".build-number", import.meta.url);
const buildNumber = existsSync(buildFile) ? readFileSync(buildFile, "utf8").trim() : "0";

export default defineConfig({
  define: { __BUILD_NUMBER__: JSON.stringify(buildNumber) },
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: { target: "chrome110", outDir: "dist", emptyOutDir: true },
});
