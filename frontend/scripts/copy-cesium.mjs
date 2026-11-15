// Cesium loads its web workers, textures and widget images at runtime from CESIUM_BASE_URL.
// Copy them from the npm package into public/cesium so Vite serves them (and the Android app ships them).
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "cesium", "Build", "Cesium");
const to = join(root, "public", "cesium");

if (!existsSync(from)) {
  console.warn("copy-cesium: node_modules/cesium is not installed; run npm install first");
  process.exit(0);
}
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
for (const dir of ["Workers", "ThirdParty", "Assets", "Widgets"]) {
  cpSync(join(from, dir), join(to, dir), { recursive: true });
}
console.log("copy-cesium: copied Workers, ThirdParty, Assets, Widgets to public/cesium");
