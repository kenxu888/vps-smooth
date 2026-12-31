import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("dist", { recursive: true });
writeFileSync("dist/index.html", "<!doctype html><html><body>VPS Smooth placeholder</body></html>\n", "utf8");
