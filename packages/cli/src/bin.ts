#!/usr/bin/env node
if (process.env.VPS_SMOOTH_ASKPASS_MODE === "1" && typeof process.env.VPS_SMOOTH_SSH_SECRET === "string") {
  process.stdout.write(process.env.VPS_SMOOTH_SSH_SECRET + "\n");
  process.exit(0);
}
import { runCli } from "./cli.js";

void runCli(process.argv.slice(2)).then(code => { process.exitCode = code; });
