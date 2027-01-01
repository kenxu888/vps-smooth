import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyLocalSshConfig, removeLocalSshConfig } from "../src/index.js";

describe("managed local SSH configuration", () => {
  let root: string, configPath: string, backupPath: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "vps-smooth-config-"));
    configPath = join(root, ".ssh", "config");
    backupPath = configPath + ".vps-smooth.bak";
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  const first = "Host edge.1\n    HostName 127.0.0.1\n    Port 2222\n";
  const second = "# managed entry\nHost edge-1\n    HostName ::1\n    User root\n";
  const apply = (blockContent = first, alias = "edge.1") => applyLocalSshConfig({ alias, configPath, blockContent });
  const remove = (alias = "edge.1") => removeLocalSshConfig({ alias, configPath });
  const current = () => readFile(configPath, "utf8");
  const backup = () => readFile(backupPath, "utf8");

  it("creates a private directory and a single block, with no backup until there is an original", async () => {
    expect((await remove()).action).toBe("unchanged");
    await expect(stat(dirname(configPath))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await apply()).toEqual({ ok: true, action: "created", alias: "edge.1", configPath, backupPath });
    const installed = await current();
    expect(installed).toBe("# >>> vps-smooth:edge.1 >>>\n" + first + "# <<< vps-smooth:edge.1 <<<\n");
    expect(await readdir(dirname(configPath))).toEqual(["config"]);
    if (process.platform !== "win32") {
      expect((await stat(dirname(configPath))).mode & 0o777).toBe(0o700);
      expect((await stat(configPath)).mode & 0o777).toBe(0o600);
    }
    expect((await remove()).action).toBe("removed");
    expect(await current()).toBe("");
    expect(await backup()).toBe(installed);
    if (process.platform !== "win32") expect((await stat(backupPath)).mode & 0o777).toBe(0o600);
  });

  it("preserves global options, unrelated hosts, BOM, CRLF and missing final LF across two aliases", async () => {
    const global = "\uFEFF# 配置\r\nServerAliveInterval 15\r\n\r\n";
    const hosts = "Host personal\r\n\tHostName 127.0.0.1  \r\n\r\nHost *\r\n  TCPKeepAlive yes";
    const original = global + hosts;
    await mkdir(dirname(configPath));
    await writeFile(configPath, original);
    await writeFile(backupPath, "older backup\n");
    expect((await apply()).action).toBe("created");
    const installed = await current();
    expect(await backup()).toBe(original);
    expect(installed.startsWith(global)).toBe(true);
    expect(installed.endsWith(hosts)).toBe(true);
    expect(installed).not.toMatch(/(?<!\r)\n/);

    expect((await apply()).action).toBe("updated");
    expect(await current()).toBe(installed);
    expect(await backup()).toBe(original);
    const changed = first.replace("2222", "2200");
    expect((await apply(changed)).action).toBe("updated");
    const updated = await current();
    expect(updated).toBe(installed.replace("2222", "2200"));
    expect(await backup()).toBe(installed);

    expect((await apply(second, "edge-1")).action).toBe("created");
    expect(await backup()).toBe(updated);
    const both = await current();
    expect(both).toContain("# >>> vps-smooth:edge-1 >>>\r\n");
    expect(both).toContain("# >>> vps-smooth:edge.1 >>>\r\n");
    expect((await remove()).action).toBe("removed");
    expect(await backup()).toBe(both);
    const remaining = await current();
    expect(remaining).toContain(second.replaceAll("\n", "\r\n"));
    expect(remaining).not.toContain("vps-smooth:edge.1");
    expect((await remove()).action).toBe("unchanged");
    expect(await backup()).toBe(both);
    expect((await remove("edge-1")).action).toBe("removed");
    expect(await current()).toBe(original);
    expect(await backup()).toBe(remaining);
    expect((await readdir(dirname(configPath))).sort()).toEqual(["config", "config.vps-smooth.bak"]);
  });

  it("keeps both aliases when callers install concurrently", async () => {
    await Promise.all([apply(), apply(second, "edge-1")]);
    const both = await current();
    expect(both).toContain(first);
    expect(both).toContain(second);
    await Promise.all([remove(), remove("edge-1")]);
    expect(await current()).toBe("");
  });

  it("edits a managed block in place even between user-owned entries for the same alias", async () => {
    const before = first + "\n";
    const after = "Host edgeX1\n  Port 2200\n";
    const block = "# >>> vps-smooth:edge.1 >>>\nHost edge.1\n# <<< vps-smooth:edge.1 <<<\n";
    await mkdir(dirname(configPath));
    await writeFile(configPath, before + block + after);
    await apply();
    expect(await current()).toBe(before + block.replace("Host edge.1\n", first) + after);
    await remove();
    expect(await current()).toBe(before + after);
  });

  it("rejects aliases, smuggled markers and directives that could escape the intended Host scope", async () => {
    for (const alias of ["", "*", "-o", "a b", "a\nb", "x:1", "edge.*"]) {
      await expect(apply(first, alias)).rejects.toThrow();
      await expect(remove(alias)).rejects.toThrow();
    }
    for (const body of [
      "", "Host *", "Host other", "User root", first + "# <<< vps-smooth:edge.1 <<<",
      first + "Host *", first + "Match all", first + "Include another", first + "ProxyCommand=anything",
      first + "LocalCommand anything", first + "\0", first + "\rHost *"
    ]) await expect(apply(body)).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });

  it("leaves malformed, nested and duplicate blocks and their previous backups untouched", async () => {
    await mkdir(dirname(configPath));
    await writeFile(backupPath, "unchanged");
    const start = "# >>> vps-smooth:edge.1 >>>\n";
    const end = "# <<< vps-smooth:edge.1 <<<\n";
    for (const original of [
      start + first, first + end, start + start + first + end + end,
      start + first + end.replace("edge.1", "other"), (start + first + end).repeat(2)
    ]) {
      await writeFile(configPath, original);
      await expect(apply()).rejects.toThrow();
      await expect(remove()).rejects.toThrow();
      expect(await current()).toBe(original);
      expect(await backup()).toBe("unchanged");
    }
  });

  it("preserves the original if replacing the backup fails and removes temporary siblings", async () => {
    await mkdir(backupPath, { recursive: true });
    await writeFile(configPath, second);
    await expect(apply()).rejects.toThrow();
    expect(await current()).toBe(second);
    expect((await readdir(dirname(configPath))).sort()).toEqual(["config", "config.vps-smooth.bak"]);
  });
});
