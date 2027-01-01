import { describe, expect, it, vi } from "vitest";
import {
  normalizeLocalKeyPath, pickLocalKeyFile, type CommandRunner, type PickKeyFileOptions, type PickKeyFileResult
} from "../src/index.js";

describe("local SSH key paths", () => {
  it.each([
    ['  "F:\\Example Folder\\client.key"  ', "F:\\Example Folder\\client.key"],
    [" '/example/ssh keys/id_test' ", "/example/ssh keys/id_test"],
    ["  /example/two  spaces  ", "/example/two  spaces"],
    ["id_example", "id_example"],
    ["'mismatched\"", "'mismatched\""],
    ["'quoted' part", "'quoted' part"],
    ['""', ""]
  ])("normalizes %j without resolving the file", (input, expected) => {
    expect(normalizeLocalKeyPath(input)).toBe(expected);
  });
});

describe("native key file picker", () => {
  it("requests the Windows dialog in an STA and returns only its UTF-8 filename", async () => {
    const runner = vi.fn<CommandRunner>(async () => ({ stdout: '"F:\\示例 路径\\client.ppk"\r\n' }));
    const options: PickKeyFileOptions = { platform: "win32", locale: "zh", homeDir: "F:\\O'Brien", runner };
    const result: PickKeyFileResult = await pickLocalKeyFile(options);
    expect(result).toEqual({ canceled: false, path: "F:\\示例 路径\\client.ppk" });
    expect(runner).toHaveBeenCalledExactlyOnceWith("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-STA", "-Command", expect.any(String)
    ], { shell: false, timeout: expect.any(Number) });
    const script = runner.mock.calls[0]![1].at(-1)!;
    for (const part of [
      "System.Windows.Forms.OpenFileDialog", "ShowDialog()", "UTF8Encoding", "私钥", "*.key;*.pem;*.ppk;id_*",
      "All Files (*.*)", "InitialDirectory", "Test-Path -LiteralPath", "F:\\O''Brien", ".ssh", "Downloads", ".FileName"
    ]) expect(script).toContain(part);
    expect(script).not.toMatch(/Get-Content|ReadAll|OpenRead|OpenFile\(/i);
  });

  it("selects a POSIX filename on macOS and respects AppleScript cancellation", async () => {
    const runner = vi.fn<CommandRunner>()
      .mockResolvedValueOnce({ stdout: "/example/a b.pem\n" })
      .mockResolvedValueOnce({ code: 1, stdout: "", stderr: "User canceled. (-128)" })
      .mockRejectedValueOnce(new Error("User canceled. (-128)"));
    const options = { platform: "darwin", title: "Pick file", runner } as const;
    expect(await pickLocalKeyFile(options)).toEqual({ canceled: false, path: "/example/a b.pem" });
    expect(runner).toHaveBeenCalledWith("osascript", ["-e", 'POSIX path of (choose file with prompt "Pick file")'],
      { shell: false, timeout: expect.any(Number) });
    expect(await pickLocalKeyFile(options)).toEqual({ canceled: true });
    expect(await pickLocalKeyFile(options)).toEqual({ canceled: true });
  });

  it("uses Zenity first and never prompts again on cancellation", async () => {
    const runner = vi.fn<CommandRunner>()
      .mockResolvedValueOnce({ stdout: " '/example/id_test' \n" })
      .mockResolvedValueOnce({ code: 1, stdout: "ignored" })
      .mockResolvedValueOnce({ stdout: "" });
    const options = { platform: "linux", title: "Select file", runner } as const;
    expect(await pickLocalKeyFile(options)).toEqual({ canceled: false, path: "/example/id_test" });
    expect(await pickLocalKeyFile(options)).toEqual({ canceled: true });
    expect(await pickLocalKeyFile(options)).toEqual({ canceled: true });
    expect(runner).toHaveBeenCalledTimes(3);
    for (const call of runner.mock.calls) {
      expect(call).toEqual(["zenity", ["--file-selection", "--title=Select file"],
        { shell: false, timeout: expect.any(Number) }]);
    }
  });

  it("falls back to KDialog on a missing or unavailable Zenity", async () => {
    const runner = vi.fn<CommandRunner>()
      .mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "ENOENT" }))
      .mockResolvedValueOnce({ stdout: "/example/client.key\n" })
      .mockResolvedValueOnce({ code: 127, stdout: "" })
      .mockResolvedValueOnce({ code: 1, stdout: "" });
    const options = { platform: "linux", runner, homeDir: "/example" } as const;
    expect(await pickLocalKeyFile(options)).toEqual({ canceled: false, path: "/example/client.key" });
    expect(await pickLocalKeyFile(options)).toEqual({ canceled: true });
    expect(runner.mock.calls.map(([file]) => file)).toEqual(["zenity", "kdialog", "zenity", "kdialog"]);
    expect(runner.mock.calls[1]).toEqual(["kdialog", ["--getopenfilename", "/example", "*", "--title", expect.any(String)],
      { shell: false, timeout: expect.any(Number) }]);
  });

  it.each(["win32", "darwin", "linux"] as const)("keeps the %s prompt literal and single-line", async platform => {
    const runner = vi.fn<CommandRunner>(async () => ({ stdout: "" }));
    const title = "Select '“file”’\";\r\n\\\u0001\u2028$(extra) & " + String.fromCharCode(96) + "end";
    expect(await pickLocalKeyFile({ platform, title, runner })).toEqual({ canceled: true });
    const args = runner.mock.calls[0]![1];
    const text = args.at(-1)!;
    const prompt = platform === "win32" ? text.match(/\$dialog\.Title = '([^']+)'/)?.[1] :
      platform === "darwin" ? text.match(/prompt "([^"]+)"/)?.[1] : text.slice("--title=".length);
    expect(prompt).toContain("Select");
    expect(prompt).toContain("end");
    expect(prompt).not.toMatch(/["'“”’\p{Cc}\u2028\\;$&\x60]/u);
    expect(text).not.toContain("$(extra)");
  });

  it.each(["", " \r\n", "''", "a\0b", "a\nb\n", "a\rb", "a\n\n"])("rejects invalid output %#", async stdout => {
    const runner: CommandRunner = async () => ({ stdout });
    expect(await pickLocalKeyFile({ platform: "win32", runner })).toStrictEqual({ canceled: true });
  });
});
