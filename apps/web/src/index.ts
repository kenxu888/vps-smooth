import {
  formatPlanJson, formatPlanMarkdown, formatTuningComparisonMarkdown,
  type ClientOs, type RouterProfileId, type TuningMode, type VpsProfileId
} from "@vps-smooth/core";
import { auditResults, findingResults } from "./audit.js";
import { artifact, highlight, viewer } from "./config.js";
import { modeText, render } from "./render.js";
import { devices, simulateTuning } from "./plans.js";
import { runTuning, type Passwords } from "./tuning.js";
import { parseBootstrap, readReports } from "./reports.js";
import {
  ApiError, chooseRank, connecting, createState, currentPlan, loadReports, runLocal, selectNode, selectPreset,
  resetConnection, setProfile, simulate, stripSurroundingQuotes,
  type AuthMode, type Device, type Operation, type Tab, type TuningAction, type View
} from "./state.js";
import { deliveryWarning, translate } from "./ui.js";
import { connectionActions, loginError, routerAudit } from "./workbench.js";

export { WEB_VERSION } from "./render.js";

function download(filename: string, content: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function mount(root: HTMLElement) {
  const local = parseBootstrap(document.getElementById("vps-smooth-bootstrap")?.textContent);
  const s = createState(local);
  const passwords: Passwords = {};
  let opener = "";
  function clearPasswordField(device: Device, keep?: HTMLInputElement) {
    const input = root.querySelector<HTMLInputElement>(`[data-password="${device}"]`);
    if (input && input !== keep) input.value = input.placeholder = "";
  }
  function clearPasswordFields(keep?: HTMLInputElement) {
    clearPasswordField("vps", keep);
    clearPasswordField("router", keep);
  }
  function clearPassword(device: Device) {
    delete passwords[device];
    clearPasswordField(device);
  }
  function clearPasswords() {
    clearPassword("vps");
    clearPassword("router");
  }
  if (local) window.addEventListener("pagehide", clearPasswords);
  let timer: number;
  function notify(zh: string, en = zh) {
    const notice = document.getElementById("dialog-notice") ?? document.getElementById("notice")!;
    clearTimeout(timer);
    notice.textContent = translate(s.locale)(zh, en);
    timer = window.setTimeout(() => { notice.textContent = ""; }, 4000);
  }

  function draw(focus?: string, completed?: Device) {
    document.documentElement.lang = s.locale;
    document.documentElement.dataset.theme = s.theme;
    document.getElementById("mode")!.textContent = modeText(s);
    // An asynchronous login may finish while the other card is still being edited.
    const editing = completed && document.activeElement instanceof HTMLInputElement ? document.activeElement : undefined;
    const owner = editing?.closest<HTMLElement>("[data-device]")?.dataset.device;
    const keep = owner && owner !== completed ? editing : undefined;
    clearPasswordFields(keep);
    root.innerHTML = render(s);
    for (const device of ["vps", "router"] as const) {
      const input = root.querySelector<HTMLInputElement>(`[data-password="${device}"]`);
      if (input && passwords[device]) input.placeholder = translate(s.locale)("已输入，重新输入可替换", "Entered · type to replace");
    }
    const sheet = root.querySelector<HTMLDialogElement>("dialog");
    if (sheet) {
      sheet.showModal();
      sheet.addEventListener("cancel", event => {
        event.preventDefault();
        closeDialog();
      });
      root.querySelector<HTMLElement>("#sheet-title")?.focus();
    } else if (keep) {
      const selector = keep.type === "password" ? `[data-password="${owner}"]` : `[data-device="${owner}"] input[name="${keep.name}"]`;
      root.querySelector(selector)?.replaceWith(keep);
      keep.focus({ preventScroll: true });
    } else if (focus) root.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  }

  function closeDialog() {
    s.preview = undefined;
    s.showResult = false;
    s.showHelp = false;
    draw(opener);
  }

  root.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing && !event.repeat && !s.busy && event.target instanceof HTMLInputElement) {
      const device = event.target.closest<HTMLElement>("[data-device]")?.dataset.device;
      if (device === "vps" || device === "router") {
        event.preventDefault();
        return tune(`connect-${device}`);
      }
    }
    if (event.key === "Escape" && (s.preview || s.showResult || s.showHelp)) {
      event.preventDefault();
      closeDialog();
    }
  });

  root.addEventListener("scroll", event => {
    const editor = event.target;
    if (!(editor instanceof HTMLTextAreaElement) || editor.name !== "editor") return;
    const pre = root.querySelector("pre")!;
    pre.scrollTop = editor.scrollTop;
    pre.scrollLeft = editor.scrollLeft;
  }, true);

  async function importFile(file: File, destination: string) {
    try {
      const reports = readReports(JSON.parse((await file.text()).replace(/^\uFEFF/, "")));
      if (s.busy || s.preview || s.showResult || s.showHelp) return;
      if (destination === "before" || destination === "after") s[destination] = reports[0]!;
      else {
        clearPassword("vps");
        loadReports(s, reports, "import");
      }
      draw();
      notify("报告已导入", "Report imported");
    } catch {
      notify("无法读取，请选择有效的 probe.json", "Choose a valid probe.json file");
    }
  }

  async function execute(op: Operation) {
    if (connecting(s)) return notify("请等待设备登录完成。", "Wait for the device login to finish.");
    const invalid = root.querySelector<HTMLInputElement>("input:invalid");
    if (invalid) return invalid.reportValidity();
    if (op === "probe-many") clearPassword("vps");
    try {
      const task = runLocal(s, op);
      draw();
      await task;
      notify(op === "inspect" ? "只读校准已完成" : "实测完成", op === "inspect" ? "Calibration complete" : "Probe complete");
    } catch {
      if (op === "inspect") notify("请检查 user@host 与当前主机是否一致，以及 SSH 连接。", "Check user@host against the active host and verify SSH access.");
      else notify("实测失败，请检查目标与本地服务。", "Probe failed. Check the targets and local service.");
    } finally {
      draw();
    }
  }

  async function tune(action: TuningAction) {
    const t = translate(s.locale);
    if (!s.local) {
      if (action === "rollback") {
        s.showResult = false;
        s.result = undefined;
        draw(opener);
        notify("演练已撤销，未修改任何设备。", "Simulation undone. No devices changed.");
      }
      return;
    }
    const picking = action === "pick-key-vps" || action === "pick-key-router";
    const device = action === "connect-vps" ? "vps" : action === "connect-router" ? "router" : undefined;
    const resetDevice = action === "reset-host-key-vps" ? "vps" : action === "reset-host-key-router" ? "router" : undefined;
    const target = device ?? resetDevice;
    if (resetDevice && s.connStatus[resetDevice].errorCode !== "host-key-changed") return;
    if (device && s.connStatus[device].state === "connecting") return;
    if (!device && connecting(s)) return notify("请等待设备登录完成。", "Wait for the device login to finish.");
    const invalid = !picking && root.querySelector<HTMLInputElement>(
      target ? `[data-device="${target}"] input:invalid` : "input:invalid"
    );
    if (invalid) return invalid.reportValidity();
    if (action === "preview") opener = '[data-action="preview"]';
    try {
      const task = runTuning(s, action, passwords);
      draw();
      await task;
      if (resetDevice) {
        if (s.connStatus[resetDevice].state === "connected") {
          notify("旧指纹已清理，连接成功", "Host key updated and connected");
        } else if (s.connStatus[resetDevice].state === "error") {
          notify("旧指纹已清理，重连失败，请查看设备提示。", "Host key cleared. Reconnection failed. See the device card.");
        }
        return;
      }
      if (action === "rollback") {
        for (const d of devices(s.mode)) clearPassword(d);
      }
      const messages: Partial<Record<TuningAction, string>> = {
        measure: t("实测完成", "Probe complete"),
        "apply-ssh-config": t("已写入本机 ~/.ssh/config", "Updated ~/.ssh/config"),
        "remove-ssh-config": t("已撤销 SSH 配置写入", "SSH config removed"),
        rollback: t("已回滚，请重新实测。", "Rolled back. Probe again to refresh.")
      };
      const message = messages[action];
      if (message) notify(message);
    } catch (err) {
      if (resetDevice) {
        notify("旧指纹清理失败，请检查本机 CLI 版本及 known_hosts 文件权限。",
          "Could not reset the host key. Check the local CLI version and known_hosts permissions.");
      } else if (picking) {
        notify("无法打开文件选择器，请手动填写本机私钥完整路径。", "File picker unavailable. Enter the full local key path.");
      } else if (err instanceof Error && err.message === "Missing password") {
        notify("密码未输入或已清空，请在设备卡片重新输入密码后再试。",
          "Password missing. Enter the password in the device card and try again.");
      } else if (err instanceof Error && err.message === "Missing key path") {
        notify("请先填写或点击「浏览…」选择本机私钥完整路径。",
          "Enter or browse for a local private key path first.");
      } else if (err instanceof TypeError && err.message.startsWith("Invalid SSH ")) {
        notify("请先填写有效的 IP / 主机名和用户名。",
          "Enter a valid IP / hostname and username first.");
      } else if (err instanceof ApiError && err.errorCode) {
        notify(loginError(t, err.errorCode));
      } else if (err instanceof TypeError) {
        notify("无法连接本机工作台服务，请确认启动终端窗口未关闭。",
          "Cannot reach the local workbench service. Keep the launcher terminal open.");
      } else if (action === "confirm" || action === "rollback") {
        notify("未能确认操作结果，请检查远端状态并重新实测。", "Could not verify completion. Check the devices and probe again.");
      } else notify("操作未完成，请检查连接、端口和本机 CLI 版本。", "Operation incomplete. Check connection details, ports and the local CLI version.");
    } finally {
      if (!device || (s.connStatus[device].state !== "idle" && s.connStatus[device].state !== "connecting")) {
        const focus = resetDevice && s.connStatus[resetDevice].errorCode !== "host-key-changed" ? `connect-${resetDevice}` : action;
        draw(action === "confirm" ? opener : `[data-action="${focus}"]`, device);
      }
    }
  }

  root.addEventListener("click", async event => {
    const button = (event.target as Element).closest("button");
    if (!button || button.disabled || s.busy) return;
    const { view, os, profile, tab, action, mode, routerProfile, auth } = button.dataset;
    if (mode && mode !== s.mode) {
      s.mode = mode as TuningMode;
      s.tab = mode === "router-only" ? "routerApplyScript" : "applyScript";
    }
    if (auth) {
      const device = button.closest<HTMLElement>("[data-device]")!.dataset.device as Device;
      const conn = device === "vps" ? s : s.router;
      if (conn.authMode === auth) return;
      delete passwords[device];
      resetConnection(s, device);
      conn.authMode = auth as AuthMode;
      return draw(`[data-device="${device}"] [data-auth="${auth}"]`);
    }
    if (routerProfile) s.routerProfile = routerProfile as RouterProfileId;
    if (view) s.view = view as View;
    if (profile) setProfile(s, profile as VpsProfileId);
    if (tab) s.tab = tab as Tab;
    if (os) {
      s.os = os as ClientOs;
      s.draft = undefined;
    }
    switch (action) {
      case "help":
        opener = '[data-action="help"]';
        s.showHelp = true;
        break;
      case "theme": s.theme = s.theme === "light" ? "dark" : "light"; break;
      case "locale": s.locale = s.locale === "zh" ? "en" : "zh"; break;
      case "reset": clearPassword("vps"); selectPreset(s, s.preset || createState().preset); break;
      case "reset-diff": {
        const defaults = createState();
        s.result = undefined;
        s.before = defaults.before;
        s.after = defaults.after;
        break;
      }
      case "restore": s.draft = undefined; break;
      case "connect-vps": case "connect-router": case "pick-key-vps": case "pick-key-router":
      case "reset-host-key-vps": case "reset-host-key-router":
      case "measure": case "preview": case "confirm": case "rollback":
      case "apply-ssh-config": case "remove-ssh-config": return tune(action);
      case "simulate":
        if (s.local) return;
        opener = '[data-action="simulate"]';
        try { simulateTuning(s); } catch {
          return notify("请检查端口设置。", "Check port settings.");
        }
        break;
      case "close-dialog": return closeDialog();
      case "full-comparison":
        s.showResult = false;
        s.view = "diff";
        draw('[data-view="diff"]');
        window.scrollTo(0, 0);
        return;
      case "copy-summary": case "export-report": {
        if (!s.result) return;
        let markdown = formatTuningComparisonMarkdown(s.result, s.locale);
        const warning = deliveryWarning(s.result, translate(s.locale));
        if (warning) markdown = markdown.replace(/^> \*\*.*\*\*$/m, `> **${warning}**`);
        if (action === "export-report") return download("vps-smooth-report.md", markdown);
        try {
          await navigator.clipboard.writeText(markdown);
          notify("已复制完整报告", "Full report copied");
        } catch {
          notify("无法访问剪贴板。", "Clipboard unavailable.");
        }
        return;
      }
      case "probe": case "probe-many": case "inspect": return execute(action);
      case "markdown": return download("plan.md", formatPlanMarkdown(currentPlan(s), s.locale));
      case "json": return download("plan.json", formatPlanJson(currentPlan(s)));
      case "copy": case "download": {
        const file = artifact(s);
        if (file.safety && !file.safety.passed) return;
        if (action === "download") return download(file.name, file.content);
        try {
          await navigator.clipboard.writeText(file.content);
          notify("已复制到剪贴板", "Copied to clipboard");
        } catch {
          notify("无法访问剪贴板，请手动复制。", "Clipboard unavailable. Select and copy manually.");
        }
        return;
      }
      default:
        if (action?.startsWith("choose-")) {
          clearPassword("vps");
          chooseRank(s, Number(action.slice(7)));
        }
    }
    draw(mode ? `[data-mode="${mode}"]` : undefined);
    if (view || action?.startsWith("choose-")) window.scrollTo(0, 0);
  });

  function editConnection(input: HTMLInputElement, device: Device, commit: boolean) {
    const { name, value } = input;
    const conn = device === "vps" ? s : s.router;
    if (input.type === "password") {
      passwords[device] = value;
      input.placeholder = "";
    } else if (name === "keyPath") {
      conn.keyPath = stripSurroundingQuotes(value);
      // Preserve spaces while typing a multi-word path. Clean pasted quotes immediately.
      if (commit || conn.keyPath !== value.trim()) input.value = conn.keyPath;
    } else if (name === "host" || name === "user" || name === "port") {
      delete passwords[device];
      const password = root.querySelector<HTMLInputElement>(`[data-password="${device}"]`);
      if (password) password.value = password.placeholder = "";
      if (device === "vps") s.draft = undefined;
      if (name === "port") {
        if (input.validity.valid) conn.port = Number(value);
      } else conn[name] = value;
    } else return;

    const redraw = s.connStatus[device].state !== "idle" || (device === "router" && s.snapshot);
    resetConnection(s, device);
    if (!redraw) return;
    // Updating the whole workbench would discard the caret and clear the password field.
    const card = root.querySelector<HTMLElement>(`[data-device="${device}"]`);
    const actions = card?.querySelector(".connectionActions");
    if (actions) actions.innerHTML = connectionActions(s, device, translate(s.locale));
    card?.querySelector(".deviceSpecs, .connError")?.remove();
    if (device === "router") {
      const audit = root.querySelector("[data-router-audit]");
      if (audit) audit.outerHTML = routerAudit(s, translate(s.locale));
    }
  }

  root.addEventListener("change", event => {
    if (s.busy) return;
    const input = event.target;
    if (input instanceof HTMLSelectElement) {
      switch (input.name) {
        case "preset": clearPassword("vps"); selectPreset(s, input.value); break;
        case "routerProfile": s.routerProfile = input.value as RouterProfileId; break;
        case "profile": setProfile(s, input.value as VpsProfileId); break;
        case "node": clearPassword("vps"); selectNode(s, Number(input.value)); break;
        case "severity": s.severity = input.value; break;
      }
      draw();
    }
    if (!(input instanceof HTMLInputElement)) return;
    const device = input.closest<HTMLElement>("[data-device]")?.dataset.device as Device | undefined;
    if (device) editConnection(input, device, true);
    if (input.files?.[0]) {
      void importFile(input.files[0], input.name);
      input.value = "";
    }
    if (input.type === "checkbox") {
      if (input.name === "hardenSsh" || input.name === "applyFirewall" || input.name === "includePmtu") {
        s[input.name] = input.checked;
        draw();
      }
    }
    if (input.type === "number" && !input.validity.valid) {
      notify("数值超出范围，已恢复上一次有效值。", "Out of range. Restored the last valid value.");
      draw();
    }
  });

  root.addEventListener("input", event => {
    if (s.busy) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;
    const { name, value } = input;
    const device = input.closest<HTMLElement>("[data-device]")?.dataset.device as Device | undefined;
    if (device && input instanceof HTMLInputElement) return editConnection(input, device, false);
    if (!input.validity.valid) return;
    switch (name) {
      case "query":
        s.query = value;
        root.querySelector("#findings")!.innerHTML = findingResults(s);
        return;
      case "targets": case "inspectTarget": s[name] = value; return;
      case "count": s.count = Number(value); return;
      case "editor":
        s.draft = value;
        root.querySelector("pre code")!.innerHTML = highlight(value) + "\n";
        return;
      case "alias": case "user": case "proxyJump": case "ports":
        s[name] = value;
        break;
      case "sshPort": s.sshPort = Number(value); break;
      case "rtt": case "rtt6": case "jitter": case "loss": case "mtu": case "bandwidth":
        if (name === "bandwidth") {
          s.bandwidth = Number(value);
          s.customBandwidth = true;
          s.draft = undefined;
        } else simulate(s, name, value === "" ? undefined : Number(value));
        root.querySelector("#audit-results")!.innerHTML = auditResults(s);
        return;
      default: return;
    }
    if (s.view === "ssh") {
      s.draft = undefined;
      if (name === "user") {
        delete passwords.vps;
        resetConnection(s, "vps");
      }
    }
    root.querySelector("#viewer")!.innerHTML = viewer(s);
  });

  for (const type of ["dragover", "dragleave", "drop"]) {
    root.addEventListener(type, event => {
      if (s.busy) return;
      const drop = (event.target as Element).closest<HTMLElement>("[data-drop]");
      if (!drop) return;
      event.preventDefault();
      drop.classList.toggle("over", type === "dragover");
      const file = (event as DragEvent).dataTransfer?.files[0];
      if (file && type === "drop") void importFile(file, drop.dataset.drop!);
    });
  }
  draw();
}

if (typeof document !== "undefined") mount(document.getElementById("app")!);
