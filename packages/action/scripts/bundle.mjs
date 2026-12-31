import { writeFileSync, mkdirSync } from "node:fs";
mkdirSync("dist", { recursive: true });
writeFileSync("dist/action.cjs", "// placeholder until Wave 3 action build\n", "utf8");
