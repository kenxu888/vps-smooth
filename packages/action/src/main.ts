import { runAction } from "./action.js";
import { InputError } from "./inputs.js";

runAction().then(({ outputs }) => {
  if (!outputs.passed) process.exitCode = 1;
}).catch(error => {
  // Native filesystem and network errors can contain untrusted paths or request data.
  const message = error instanceof InputError ? error.message : "Unable to complete the audit";
  console.error("VPS Smooth: " + message);
  process.exitCode = 1;
});
