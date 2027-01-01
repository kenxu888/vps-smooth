import { evaluateConnectivityVerification, type ConnectivityScope } from "@vps-smooth/core";

export function verification(failed?: ConnectivityScope, detail?: string) {
  return evaluateConnectivityVerification([
    {
      id: "ssh", scope: "intranet", target: "device", label: "SSH access", labelZh: "SSH 连接",
      passed: failed !== "intranet", latencyMs: 0, detail
    },
    {
      id: "outbound", scope: "internet", target: "local", label: "Public endpoint", labelZh: "公网端点",
      passed: failed !== "internet", latencyMs: 12.5, detailZh: detail
    }
  ], { checkedAt: "2026-05-01T00:00:00.000Z" });
}
