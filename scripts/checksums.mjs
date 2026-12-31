import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function writeChecksums(directory) {
  const archives = readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(zip|tar\.gz)$/.test(entry.name))
    .map(entry => entry.name)
    .sort();
  const lines = archives.map(name => {
    if (/[\r\n\\]/.test(name)) throw new Error("Invalid checksum filename");
    const hash = createHash("sha256").update(readFileSync(join(directory, name))).digest("hex");
    return hash + "  " + name + "\n";
  });
  const output = join(directory, "SHA256SUMS.txt");
  writeFileSync(output, lines.join(""));
  return output;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  console.log(writeChecksums(resolve(process.argv[2] ?? join(import.meta.dirname, "../dist/release"))));
}
