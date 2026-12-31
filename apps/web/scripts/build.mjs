import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = new URL("../dist/", import.meta.url);
rmSync(dist, { force: true, recursive: true });
mkdirSync(dist);
await build({
  absWorkingDir: root,
  entryPoints: ["src/index.ts"],
  outfile: "dist/app.js",
  platform: "browser",
  bundle: true,
  target: "es2022",
  minify: true,
  legalComments: "none"
});
for (const name of ["index.html", "styles.css"]) {
  copyFileSync(new URL("../src/" + name, import.meta.url), new URL(name, dist));
}
writeFileSync(new URL(".nojekyll", dist), "");
