import { writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  entryPoints: ["dist/main.js"],
  outfile: "dist/action.cjs",
  platform: "node",
  target: "node20",
  format: "cjs",
  bundle: true,
  legalComments: "none",
  charset: "utf8",
  metafile: true,
  write: false
});

for (const output of Object.values(metafile.outputs)) {
  for (const dep of output.imports) {
    if (!isBuiltin(dep.path)) throw new Error("Unexpected runtime dependency " + dep.path);
  }
}
const [bundle] = outputFiles;
writeFileSync(bundle.path, bundle.text.replace(/\r\n?/g, "\n"));
