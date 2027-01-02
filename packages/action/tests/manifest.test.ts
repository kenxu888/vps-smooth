import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  ACTION_INPUT_NAMES, ACTION_MANIFEST, ACTION_OUTPUT_NAMES, ACTION_VERSION, INPUT_DEFAULTS,
  PACKAGE_VERSION, parseInputs
} from "../src/index.js";

const yaml = readFileSync(new URL("../../../action.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");

it("exports the action package version under both public names", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  expect(ACTION_VERSION).toBe("1.0.2");
  expect(PACKAGE_VERSION).toBe(ACTION_VERSION);
  expect(pkg.version).toBe(ACTION_VERSION);
});

it("keeps the runner and Marketplace metadata in sync", () => {
  expect(ACTION_MANIFEST.name).toBe("VPS Smooth");
  expect(ACTION_MANIFEST.description).toContain("OpenWrt");
  expect(ACTION_MANIFEST.description.length).toBeLessThanOrEqual(125);
  expect(ACTION_MANIFEST.using).toBe("node20");
  expect(ACTION_MANIFEST.main).toBe("packages/action/dist/action.cjs");
  expect(yaml).toContain("name: " + ACTION_MANIFEST.name + "\ndescription: " + ACTION_MANIFEST.description + "\n");
  expect(yaml).toContain("runs:\n  using: " + ACTION_MANIFEST.using + "\n  main: " + ACTION_MANIFEST.main + "\n");
});

it("declares every input, default and output", () => {
  const inputs = yaml.split("\ninputs:\n")[1]!.split("\noutputs:\n")[0]!;
  const outputs = yaml.split("\noutputs:\n")[1]!.split("\nruns:\n")[0]!;
  const names = (section: string) => Array.from(section.matchAll(/^  ([\w-]+):$/gm), m => m[1]);
  expect(names(inputs)).toEqual(ACTION_INPUT_NAMES);
  expect(names(outputs)).toEqual(ACTION_OUTPUT_NAMES);
  const defaults = Object.fromEntries(inputs.split(/^  (?=\w)/m).flatMap(block => {
    const value = block.match(/default: '([^']+)'/);
    return value ? [[block.split(":")[0], value[1]]] : [];
  }));
  expect(defaults).toEqual(INPUT_DEFAULTS);
  expect(Object.keys(defaults)).toHaveLength(7);
  expect(parseInputs({})).toMatchObject({
    files: [], profile: "oci-amd-micro", clientOs: "linux", locale: "en", failOn: "error",
    annotate: true, writeSummary: true, commentPr: false, workingDirectory: "."
  });
});
