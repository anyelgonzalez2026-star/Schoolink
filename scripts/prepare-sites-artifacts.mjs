import fs from "node:fs";
import path from "node:path";

const buildDir = "freebuff-sites-build";
const buildId = fs.readFileSync(".open-next/assets/BUILD_ID", "utf8").trim();

let previewModeId = "";
for (const file of [".next/prerender-manifest.json", ".next/cache/.previewinfo"]) {
  try {
    const match = fs.readFileSync(file, "utf8").match(/"previewModeId"\s*:\s*"([^"]+)"/);
    if (match) {
      previewModeId = match[1];
      break;
    }
  } catch {
    // try the next metadata source
  }
}
if (!previewModeId) throw new Error("Could not find previewModeId in .next");

const files = [];
function walk(dir, base = "") {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = path.posix.join(base, entry.name);
    if (entry.isDirectory()) walk(path.join(dir, entry.name), relative);
    else files.push(relative);
  }
}
walk(".open-next/assets");
const assets = files.map((file) => `/${file}`).sort();

const metadata = JSON.stringify({ buildId, previewModeId });

function fill(template, withSelfReference) {
  let source = template
    .replace(/const assets = new Set\(\[[\s\S]*?\]\);/, `const assets = new Set(${JSON.stringify(assets)});`)
    .replace(/const nextMetadata=\{[^}]*\};/, `const nextMetadata=${metadata};`);
  if (!withSelfReference) source = source.replace(/target\.WORKER_SELF_REFERENCE\s*=\s*ctx\.exports\.default;/, "");
  return source;
}

const deployTemplate = fs.readFileSync(path.join(buildDir, "deploy-entry.js"), "utf8");
const entryTemplate = fs.readFileSync(path.join(buildDir, "entry.js"), "utf8");
fs.writeFileSync(path.join(buildDir, "deploy-entry.js"), fill(deployTemplate, false));
fs.writeFileSync(path.join(buildDir, "entry.js"), fill(entryTemplate, true));

const headers = fs.readFileSync(path.join(buildDir, "assets", "_headers"), "utf8");
fs.rmSync(path.join(buildDir, "assets"), { recursive: true, force: true });
fs.cpSync(".open-next/assets", path.join(buildDir, "assets"), { recursive: true });
fs.writeFileSync(path.join(buildDir, "assets", "_headers"), headers);

const manifestPath = path.join(buildDir, "manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.cache = [];
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
fs.rmSync(path.join(buildDir, "cache"), { recursive: true, force: true });

console.log(JSON.stringify({ buildId, previewModeId, assetCount: assets.length }));
