import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { annotationCommand, PR_COMMENT_MARKER, updatePullRequestComment } from "../src/index.js";
import { auditSysctlText } from "@vps-smooth/core";
import { workspace } from "./support.js";

it("escapes workflow command delimiters and embedded line breaks", () => {
  const [finding] = auditSysctlText("iptables -F", "oci-amd-micro");
  const line = annotationCommand({ ...finding!, file: "a,:\n%0A.conf", line: 3 }, "en");
  expect(line).toContain("::error file=a%2C%3A%0A%250A.conf,line=3,");
  expect(line).not.toContain("\n");
});

it("creates one marked PR comment and updates it on subsequent runs, including later pages", async () => {
  const { write } = workspace();
  const env = {
    GITHUB_REPOSITORY: "example/project",
    GITHUB_EVENT_PATH: write("event.json", JSON.stringify({ pull_request: { number: 42 } })),
    GITHUB_EVENT_NAME: "pull_request"
  };
  const calls: string[] = [];
  let body: string | undefined;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init!.method!;
    calls.push(method + " " + url.pathname);
    if (method === "GET") {
      if (url.searchParams.get("page") === "1") return Response.json(Array(100).fill({ id: 1, body: "Other" }));
      return Response.json(body ? [{ id: 51, body }] : []);
    }
    body = JSON.parse(String(init!.body)).body;
    return Response.json({ id: 51 });
  };
  const credential = randomUUID();
  await updatePullRequestComment("First", credential, env, request);
  expect(body).toBe(PR_COMMENT_MARKER + "\nFirst");
  await updatePullRequestComment("Next", credential, env, request);
  await updatePullRequestComment("Next", credential, env, request);
  expect(body).toBe(PR_COMMENT_MARKER + "\nNext");
  expect(calls.filter(s => !s.startsWith("GET"))).toEqual([
    "POST /repos/example/project/issues/42/comments",
    "PATCH /repos/example/project/issues/comments/51"
  ]);
});

it("skips non-PR events and avoids printing API error bodies", async () => {
  const request = vi.fn(async () => new Response("private response", { status: 403 }));
  const env = { GITHUB_REPOSITORY: "example/project", GITHUB_REF: "refs/pull/3/merge" };
  expect(await updatePullRequestComment("", undefined, { ...env, GITHUB_EVENT_NAME: "push" }, request)).toBe(false);
  expect(request).not.toHaveBeenCalled();
  await expect(updatePullRequestComment("", randomUUID(), env, request))
    .rejects.toThrow(/^GitHub comment request failed \(HTTP 403\)$/);
});
