// Uygulamayı paketler ve Worker için dist/assets.mjs üretir; Obsidian eklentisini de aynı çekirdekten derler.
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, "app");
mkdirSync(resolve(here, "dist"), { recursive: true });
mkdirSync(resolve(app, "dist"), { recursive: true });

const common = { bundle: true, minify: true, target: "es2020", legalComments: "eof", logLevel: "warning", nodePaths: [resolve(here, "node_modules")] };
await build({ ...common, entryPoints: [resolve(app, "src/main.js")], outfile: resolve(app, "dist/app.js"), format: "iife", platform: "browser" });

const files = { "/": ["index.html", "text/html; charset=utf-8"], "/app.js": ["dist/app.js", "text/javascript; charset=utf-8"], "/sw.js": ["sw.js", "text/javascript; charset=utf-8"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"], "/icon.svg": ["icon.svg", "image/svg+xml"] };
const assets = Object.fromEntries(Object.entries(files).map(([url, [file, type]]) => [url, { type, body: readFileSync(resolve(app, file), "utf8") }]));
writeFileSync(resolve(here, "dist/assets.mjs"), "export default " + JSON.stringify(assets) + ";\n");
const kb = (n) => (n / 1024).toFixed(0) + " KB";
console.log("app.js", kb(assets["/app.js"].body.length));

if (process.argv.includes("--obsidian")) {
  await build({ ...common, entryPoints: [resolve(here, "obsidian/src/main.js")], outfile: resolve(here, "obsidian/main.js"), format: "cjs", platform: "browser", external: ["obsidian"] });
  console.log("obsidian/main.js", kb(readFileSync(resolve(here, "obsidian/main.js")).length));
}
