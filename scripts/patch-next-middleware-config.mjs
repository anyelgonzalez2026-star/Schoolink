/**
 * Next 16.5 moved functions-config-manifest loading into getMiddlewareConfig().
 * OpenNext 1.20.12 does not patch that method, so workerd throws on every request.
 * This project has no Next middleware; make the unused method return early.
 * The patch is idempotent and is applied after install and before every build.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const file = "node_modules/next/dist/server/next-server.js";
const marker = "Schoolink worker compatibility: no Next middleware";

if (!existsSync(file)) process.exit(0);
let source = readFileSync(file, "utf8");
if (source.includes(marker)) {
  console.log("Next middleware-config patch already applied.");
  process.exit(0);
}

const pattern = /getMiddlewareConfig\(\) \{\n(\s*)if \(process\.env\.NEXT_MINIMAL\) return;/;
if (!pattern.test(source)) {
  console.warn("Next middleware-config patch target not found; leaving Next unchanged.");
  process.exit(0);
}

source = source.replace(
  pattern,
  `getMiddlewareConfig() {\n$1return; // ${marker}; Next runs no edge middleware`
);
writeFileSync(file, source);
console.log("Applied Next middleware-config compatibility patch.");
