import { VPS_PROFILES, type ClientOs, type Locale, type Severity, type VpsProfileId } from "@vps-smooth/core";
import { ACTION_INPUT_NAMES, INPUT_DEFAULTS } from "./manifest.js";

export type Environment = Record<string, string | undefined>;
export type FailOn = Severity | "none";
type InputName = typeof ACTION_INPUT_NAMES[number];

export interface ActionInputs {
  files: string[];
  profile: VpsProfileId;
  clientOs: ClientOs;
  locale: Locale;
  failOn: FailOn;
  writeSummary: boolean;
  annotate: boolean;
  commentPr: boolean;
  githubToken?: string;
  workingDirectory: string;
}

export class InputError extends Error {}

export function parseInputs(env: Environment = process.env): ActionInputs {
  // The runner retains hyphens. Also accept underscores from local shells.
  function read(name: InputName) {
    const key = "INPUT_" + name.toUpperCase();
    return (env[key] ?? env[key.replaceAll("-", "_")])?.trim();
  }

  function choice<T extends string>(name: keyof typeof INPUT_DEFAULTS, choices: readonly T[]): T {
    const value = read(name)?.toLowerCase() || INPUT_DEFAULTS[name];
    const match = choices.find(option => option === value);
    if (!match) throw new InputError("Expected " + name + " to be one of " + choices.join(", "));
    return match;
  }

  const enabled = (name: "write-summary" | "annotate" | "comment-pr") =>
    choice(name, ["true", "false"]) === "true";
  const files = read("files");
  const paths = files?.split(/[\r\n,]/).map(item => item.trim()).filter(Boolean) ?? [];
  if (files && !paths.length) throw new InputError("Expected at least one file or directory");
  return {
    files: paths,
    profile: choice("profile", VPS_PROFILES.map(profile => profile.id)),
    clientOs: choice("client-os", ["linux", "macos", "windows"]),
    locale: choice("locale", ["en", "zh"]),
    failOn: choice("fail-on", ["error", "warning", "info", "none"]),
    writeSummary: enabled("write-summary"),
    annotate: enabled("annotate"),
    commentPr: enabled("comment-pr"),
    githubToken: read("github-token"),
    workingDirectory: read("working-directory") || "."
  };
}
