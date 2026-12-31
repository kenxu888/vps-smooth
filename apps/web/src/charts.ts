import type { LinkSummary, NodeRankingEntry, StackStats } from "@vps-smooth/core";
import { escape, num, type T } from "./ui.js";

export function ring(t: T, { score, grade }: LinkSummary) {
  const description = {
    A: t("优秀", "Excellent"), B: t("良好", "Good"), C: t("一般", "Fair"),
    D: t("较弱", "Weak"), F: t("待优化", "Needs work")
  };
  const arc = `cx="100" cy="100" r="81" pathLength="100" transform="rotate(-90 100 100)"
    stroke-dasharray="${score} 100" stroke-linecap="${score ? "round" : "butt"}"`;
  return `<div class="ring" aria-label="${score}/100 · Grade ${grade}">
    <svg viewBox="0 0 200 200" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="spectrum" gradientUnits="userSpaceOnUse" x1="45" y1="18" x2="165" y2="185">
          <stop stop-color="#9564fc"/><stop offset=".34" stop-color="#495dfc"/>
          <stop offset=".65" stop-color="#0c9bff"/><stop offset="1" stop-color="#11e0bd"/>
        </linearGradient>
        <linearGradient id="specular" gradientUnits="userSpaceOnUse" x1="7" y1="26" x2="175" y2="155">
          <stop stop-color="#fff" stop-opacity=".95"/><stop offset=".4" stop-color="#fff" stop-opacity=".05"/>
          <stop offset=".75" stop-color="#def6ff" stop-opacity=".66"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <circle cx="100" cy="100" r="96" stroke="currentColor" stroke-opacity=".34" stroke-width="4" stroke-dasharray="1 5.032"/>
      <circle cx="100" cy="100" r="81" stroke="var(--track)" stroke-width="18"/>
      <circle ${arc} stroke="url(#spectrum)" stroke-width="17" class="glow"/>
      <circle ${arc} stroke="url(#specular)" stroke-width="4"/>
      <circle cx="100" cy="100" r="87" stroke="white" stroke-opacity=".55"/>
      <circle cx="100" cy="100" r="72" stroke="white" stroke-opacity=".7"/>
    </svg>
    <div><strong>${score}</strong><span class="badge">${grade} · ${description[grade]}</span></div>
  </div>`;
}

export function meter(value: number, max = 100) {
  return `<svg class="meter" viewBox="0 0 300 8" preserveAspectRatio="none" aria-hidden="true">
    <rect width="300" height="8" rx="4" fill="var(--track)"/>
    <rect width="${Math.max(0, Math.min(300, 300 * value / max))}" height="8" rx="4" fill="currentColor"/>
  </svg>`;
}

export function latency(t: T, stack?: StackStats) {
  const samples = stack?.samples.slice(-24) ?? [];
  const times = samples.map(sample => sample.ok ? sample.rttMs : undefined);
  const measured = times.filter(v => v !== undefined);
  if (!stack || !measured.length) return `<p class="empty">${t("暂无有效 RTT 样本", "No timed RTT samples")}</p>`;
  const peak = Math.max(...measured, stack.p95Ms ?? 0);
  const floor = Math.min(...measured, stack.p50Ms ?? Infinity);
  const pad = Math.max(1, (peak - floor) * .32);
  const min = Math.max(0, floor - pad), max = peak + pad;
  const x = (i: number) => times.length === 1 ? 248 : 38 + i * 426 / (times.length - 1);
  const y = (v: number) => 130 - 115 * (v - min) / (max - min);
  const levels = [max, (min + max) / 2, min];
  let traces = "";
  let dots = "";
  let line = "";
  let start = 0;
  times.forEach((v, i) => {
    if (v === undefined) {
      dots += `<circle cx="${x(i)}" cy="130" r="3" fill="var(--red)"><title>#${samples[i]!.seq} · ${t("丢包", "Loss")}</title></circle>`;
      return;
    }
    if (!line) {
      start = x(i);
      line = `M${x(i)} ${y(v)}`;
    } else {
      const middle = (x(i - 1) + x(i)) / 2;
      line += ` C${middle} ${y(times[i - 1]!)} ${middle} ${y(v)} ${x(i)} ${y(v)}`;
    }
    if (times[i + 1] === undefined) {
      traces += `<path d="${line} V130 H${start} Z" fill="url(#sea)"/>
        <path d="${line}" fill="none" stroke="url(#flow)" stroke-width="2.6" stroke-linecap="round"/>`;
      line = "";
    }
    dots += `<circle cx="${x(i)}" cy="${y(v)}" r="3.3" stroke="var(--blue)" stroke-width="1.7" fill="var(--paper)">
      <title>#${samples[i]!.seq} · ${num(v, " ms")}</title></circle>`;
  });
  return `<svg class="latency" viewBox="0 0 480 158" role="img" aria-label="RTT · P50 ${num(stack.p50Ms, " ms")} · P95 ${num(stack.p95Ms, " ms")}">
    <defs>
      <linearGradient id="flow" gradientUnits="userSpaceOnUse" x1="38" x2="464" y1="0" y2="0">
        <stop stop-color="#04bbda"/><stop offset=".52" stop-color="#207afa"/><stop offset="1" stop-color="#8861ff"/>
      </linearGradient>
      <linearGradient id="sea" gradientUnits="userSpaceOnUse" x1="0" y1="18" x2="0" y2="132">
        <stop stop-color="#469aff" stop-opacity=".35"/><stop offset="1" stop-color="#46afff" stop-opacity=".02"/>
      </linearGradient>
    </defs>
    ${levels.map(v => `<path d="M38 ${y(v)}H464" stroke="var(--line)"/><text x="30" y="${y(v)+4}" text-anchor="end">${Math.round(v)}</text>`).join("")}
    ${samples.map((sample, i) => i % Math.ceil(samples.length / 6) === 0 ?
      `<text x="${x(i)}" y="151" text-anchor="middle">#${sample.seq}</text>` : "").join("")}
    ${traces}
    ${[stack.p50Ms, stack.p95Ms].map((v, i) => v === undefined ? "" :
      `<path d="M38 ${y(v)}H464" stroke="var(${i ? "--purple" : "--teal"})" stroke-width="1.5" stroke-dasharray="5 4"/>`).join("")}
    ${dots}
  </svg>`;
}

export function compareChart(rankings: NodeRankingEntry[]) {
  const max = Math.max(1, ...rankings.map(n => n.summary.p95RttMs ?? n.summary.effectiveRttMs ?? 0));
  return rankings.map(({ host, label, summary }) => `<div class="chartRow">
    <b>${escape(label || host)}</b>
    <div><div class="blue">${meter(summary.effectiveRttMs ?? 0, max)}<span>${num(summary.effectiveRttMs, " ms")}</span></div>
    <div class="purple">${meter(summary.p95RttMs ?? 0, max)}<span>${num(summary.p95RttMs, " ms")}</span></div></div>
  </div>`).join("");
}
