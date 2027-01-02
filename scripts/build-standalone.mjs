import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";

export const projectRoot = resolve(import.meta.dirname, "..");
const packages = ["core", "probe", "generator", "cli"];

function readAssets(directory) {
  const assets = {};
  for (const name of ["index.html", "app.js", "styles.css"]) {
    const file = join(directory, name);
    if (!existsSync(file)) {
      // The initial workspace has an HTML-only build. Never drop one of a
      // referenced or partially built pair of CSS and JS assets.
      if (name === "app.js" && !/(?:app\.js|styles\.css)/.test(assets["index.html"]) &&
          !existsSync(join(directory, "styles.css"))) break;
      throw new Error(`Missing web asset ${file}. Run npm run build first.`);
    }
    assets[name] = readFileSync(file, "utf8");
  }
  return assets;
}

function modulePath(root, id) {
  const [pkg, ...parts] = id.split("/");
  if (!packages.includes(pkg)) throw new Error("Invalid workspace module: " + id);
  return join(root, "packages", pkg, "dist", ...parts);
}

function resolveModule(root, id, request) {
  const pkg = request.replace(/^@vps-smooth\//, "");
  if (request === "@vps-smooth/" + pkg && packages.includes(pkg)) return pkg + "/index.js";
  if (/^\.\.?\//.test(request) && !request.includes("\\")) {
    const base = posix.join(posix.dirname(id), request);
    if (base.startsWith(id.split("/")[0] + "/")) {
      for (const path of [base, base + ".js", base + "/index.js"]) {
        if (/\.[cm]?js$/.test(path) && existsSync(modulePath(root, path))) return path;
      }
    }
  }
  throw new Error(`Unresolved import ${request} in ${id}`);
}

function bindings(list) {
  return list.slice(1, -1).split(",").map(part => part.trim()).filter(Boolean).map(part => {
    const [name, alias = name] = part.split(/\s+as\s+/);
    return [name, alias];
  });
}

// Match tsc's NodeNext declarations in a single pass so that comments, strings
// and the generator's multiline script templates are copied verbatim.
const syntax = new RegExp([
  /\/\/[^\n]*|\/\*[\s\S]*?\*\//,
  // A regex character class may itself contain a quote or backtick.
  /(?<=[(=,:!&|?]\s*|\breturn\s+)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^\\/\[\n])+\/[dgimsuvy]*/,
  /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/,
  /(?<![\w$.])(?<call>require|import)\s*\(\s*(?:["'](?<request>[^"']+)["']\s*\))?/,
  /(?<![\w$.])import\s+(?:(?<names>\{[^}]*\}|\*\s+as\s+[\w$]+|[\w$]+)\s+from\s+)?["'](?<from>[^"']+)["'][ \t]*;?/,
  /(?<![\w$.])export\s+(?<list>\*|\{[^}]*\})(?:\s+from\s+["'](?<via>[^"']+)["'])?[ \t]*;?/,
  /(?<![\w$.])export\s+(?<kind>(?:async\s+)?function\*?|class|const|let|var)\s+(?<name>[\w$]+)/,
  /(?<![\w$.])(?<defaultExport>export\s+default\s+)/
].map(pattern => pattern.source).join("|"), "g");

function link(id, source, load) {
  const exports = [];
  const imports = [];
  const code = source.replace(/^#![^\n]*\n/, "").replace(syntax, (match, ...args) => {
    const { call, request, names, from, list, via, kind, name, defaultExport } = args.at(-1);
    if (call) {
      if (!request) throw new Error(`Non-literal ${call} in ${id} cannot be bundled`);
      const dependency = load(request);
      return call === "import" ? `Promise.resolve().then(() => ${dependency})` : dependency;
    }
    if (from) {
      const dependency = load(from);
      if (!names) imports.push(dependency + ";");
      else if (names.startsWith("{")) {
        const fields = bindings(names).map(([key, alias]) => key + ": " + alias);
        imports.push(`const { ${fields.join(", ")} } = ${dependency};`);
      } else if (names.startsWith("*")) {
        imports.push(`const ${names.split(/\s+/)[2]} = ${dependency};`);
      } else {
        imports.push(`const ${names} = ${dependency}${from.startsWith("node:") ? "" : ".default"};`);
      }
      return "";
    }
    if (list) {
      const dependency = via && load(via);
      if (list === "*") {
        imports.push(`Object.assign(exports, ${dependency});`);
      } else {
        for (const [key, alias] of bindings(list)) {
          exports.push(`exports.${alias} = ${dependency ? dependency + "." : ""}${key};`);
        }
      }
      return "";
    }
    if (kind) {
      exports.push(`exports.${name} = ${name};`);
      return kind + " " + name;
    }
    if (defaultExport) return "exports.default = ";
    return match.startsWith("//# sourceMappingURL=") ? "" : match;
  });
  return [...imports, code.trim(), ...exports].join("\n");
}

function bundleModules(root, entry) {
  const modules = new Map();
  function visit(id) {
    if (modules.has(id)) return;
    const path = modulePath(root, id);
    if (!existsSync(path)) throw new Error(`Missing ${path}. Run npm run build first.`);
    modules.set(id, null);
    const body = link(id, readFileSync(path, "utf8").replace(/\r\n?/g, "\n"), request => {
      if (request.startsWith("node:")) return `require(${JSON.stringify(request)})`;
      const target = resolveModule(root, id, request);
      visit(target);
      return `__load(${JSON.stringify(target)})`;
    });
    const prefix = id === entry ? "async " : "";
    modules.set(id, `${prefix}${JSON.stringify(id)}(module, exports) {\n${body}\n}`);
  }
  visit(entry);
  return [...modules.values()].join(",\n");
}

export function buildStandalone({
  root = projectRoot,
  outDir = join(root, "dist", "standalone"),
  webDistDir = join(root, "apps", "web", "dist")
} = {}) {
  const assets = readAssets(webDistDir);
  const bin = existsSync(modulePath(root, "cli/bin.js"));
  const entry = bin ? "cli/bin.js" : "cli/index.js";
  const modules = bundleModules(root, entry);
  const fallback = bin ? "" : `
  const cli = module.exports;
  const args = process.argv.slice(2);
  if (typeof cli.runCli === "function") {
    const status = await cli.runCli(args);
    if (typeof status === "number") process.exitCode = status;
  } else if (cli.PACKAGE_VERSION || cli.CLI_VERSION) {
    if (!["--version", "-v"].includes(args[0])) throw new Error("CLI implementation is not built yet.");
    console.log(cli.CLI_VERSION ?? cli.PACKAGE_VERSION);
  }`;
  const output = `"use strict";
if (process.env.VPS_SMOOTH_ASKPASS_MODE === "1" && typeof process.env.VPS_SMOOTH_SSH_SECRET === "string") {
  process.stdout.write(process.env.VPS_SMOOTH_SSH_SECRET + "\\n");
  process.exit(0);
}
globalThis.__VPS_SMOOTH_WEB_ASSETS__ = ${JSON.stringify(assets)};
const __modules = {
${modules}
};
const __cache = new Map();
function __load(id) {
  if (__cache.has(id)) return __cache.get(id).exports;
  const module = { exports: {} };
  __cache.set(id, module);
  __modules[id](module, module.exports);
  return module.exports;
}
async function __main() {
  const module = { exports: {} };
  await __modules[${JSON.stringify(entry)}](module, module.exports);${fallback}
}
__main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
`;
  const bundlePath = resolve(outDir, "vps-smooth.cjs");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(bundlePath, output.replace(/\r\n?/g, "\n"));
  return { bundlePath };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  console.log(buildStandalone().bundlePath);
}
