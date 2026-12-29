/** Status bar text/tooltip and webview HTML: pure functions, unit-tested. */
import { estimatedPoolLimitCents, L, poolLabel, type EngineStatus, type WidgetSummary } from "@cursor-usage/core";

export type StatusBarMode = "auto" | "ondemand" | "included" | "both" | "hidden";
export type Level = "ok" | "warn" | "danger";

const usd = (cents: number | null | undefined, compact = false) => {
  const d = Number(cents || 0) / 100;
  if (compact && d >= 100) return `$${Math.round(d).toLocaleString("en-US")}`;
  return `$${d.toFixed(2)}`;
};

const usdInt = (cents: number) => `$${Math.round(Number(cents || 0) / 100).toLocaleString("en-US")}`;
const usdLimit = (cents: number) => (Math.round(cents) % 100 === 0 ? usdInt(cents) : usd(cents));

export function levelOf(used: number, limit: number, thresholds: number[] = [80, 95]): Level {
  if (limit <= 0) return "ok";
  const pct = (used / limit) * 100;
  const sorted = [...thresholds].sort((a, b) => a - b);
  if (pct >= (sorted[sorted.length - 1] ?? 95)) return "danger";
  if (pct >= (sorted[0] ?? 80)) return "warn";
  return "ok";
}

export interface StatusView {
  text: string;
  level: Level;
  tooltip: string;
}

export function statusView(summary: WidgetSummary | null, status: EngineStatus, mode: StatusBarMode, thresholds?: number[]): StatusView {
  if (!summary) {
    const text = status.state === "error" ? `$(warning) ${L("用量", "Usage")}` : `$(sync~spin) ${L("用量", "Usage")}`;
    return { text, level: status.state === "error" ? "warn" : "ok", tooltip: status.lastError || L("正在同步 Cursor 用量…", "Syncing Cursor usage…") };
  }
  const inc = { used: Number(summary.includedUsedCents || 0), limit: Number(summary.includedLimitCents || 0) };
  const ond = { used: summary.individualUsedCents, limit: summary.individualLimitCents };
  const pools = poolsOf(summary);
  const includedName = L("套餐内", "Included");
  const onDemandName = L("个人按需", "On-demand");
  const cursorName = poolLabel("cursor");
  const otherName = poolLabel("api");
  type StatusItem = { text: string; level: Level };
  const incRawPct = inc.limit > 0 ? (inc.used / inc.limit) * 100 : null;
  const ondRawPct = ond.limit > 0 ? (ond.used / ond.limit) * 100 : null;
  const onDemandItem: StatusItem = { text: `${onDemandName} ${ondRawPct !== null ? pct(ondRawPct) : usd(ond.used, true)}`, level: levelOf(ond.used, ond.limit, thresholds) };
  const legacyIncludedItem: StatusItem = { text: `${includedName} ${incRawPct !== null ? pct(incRawPct) : usd(inc.used, true)}`, level: levelOf(inc.used, inc.limit, thresholds) };
  const poolItems: [StatusItem, StatusItem] | null = pools
    ? [
        { text: `${cursorName} ${pct(pools.auto)}`, level: levelOf(pools.auto, 100, thresholds) },
        { text: `${otherName} ${pct(pools.api)}`, level: levelOf(pools.api, 100, thresholds) },
      ]
    : null;
  let items: StatusItem[];
  if (mode === "both") {
    items = poolItems ? [...poolItems, onDemandItem] : [legacyIncludedItem, onDemandItem];
  } else if (mode === "included") {
    items = poolItems ? [...poolItems] : [legacyIncludedItem];
  } else if (mode === "ondemand") {
    items = [onDemandItem];
  } else if (pools && poolItems) {
    const remaining: StatusItem[] = [];
    if (pools.auto < 100) remaining.push(poolItems[0]);
    if (pools.api < 100) remaining.push(poolItems[1]);
    items = remaining.length === 2 ? remaining : [...remaining, onDemandItem];
  } else {
    items = inc.limit > 0 && inc.used < inc.limit ? [legacyIncludedItem] : [onDemandItem];
  }
  const text = `$(pulse) ${items.map((item) => item.text).join(" · ")}`;
  const level = items.reduce<Level>((acc, item) => worst(acc, item.level), "ok");
  const dollarRow = (name: string, used: number, limit: number, rawPct: number | null) =>
    `| ${name} | ${rawPct !== null ? pct(rawPct) : "—"} | ${rawPct !== null ? pct(Math.max(0, 100 - rawPct)) : "—"} | ${usd(used)} | ${limit > 0 ? usdLimit(limit) : "—"} |`;
  const incRows = pools
    ? [
        `| ${includedName} · ${L(`${cursorName}（Auto）`, `${cursorName} (Auto)`)} | ${pct(pools.auto)} | ${pct(Math.max(0, 100 - pools.auto))} | ${pools.autoCostCents !== null ? usd(pools.autoCostCents) : "—"} | ${pools.autoLimitCents !== null ? `~${usdInt(pools.autoLimitCents)}` : "—"} |`,
        `| ${includedName} · ${L(`${otherName}（API）`, `${otherName} (API)`)} | ${pct(pools.api)} | ${pct(Math.max(0, 100 - pools.api))} | ${pools.apiCostCents !== null ? usd(pools.apiCostCents) : "—"} | ${pools.apiLimitCents !== null ? `~${usdInt(pools.apiLimitCents)}` : "—"} |`,
      ]
    : [dollarRow(includedName, inc.used, inc.limit, incRawPct)];
  const lines = [
    `**${L("Cursor 用量", "Cursor Usage")}**`,
    "",
    `| | ${L("已用", "Used")} | ${L("剩余", "Left")} | ${L("金额", "Amount")} | ${L("上限", "Limit")} |`,
    `|---|---:|---:|---:|---:|`,
    ...incRows,
    dollarRow(onDemandName, ond.used, ond.limit, ondRawPct),
    ...(pools ? ["", L("套餐内金额按 API 价统计，~ 为按当前比例估算的上限", "Included amounts are at API prices; ~ is an estimated limit")] : []),
    "",
    ...(summary.tokens ? [tokenLine(summary.tokens), ""] : []),
    status.state === "error"
      ? `${L("同步失败", "Sync failed")}: ${status.lastError}`
      : status.lastSuccessAt
        ? `${L("更新于", "Updated")} ${new Date(status.lastSuccessAt).toLocaleTimeString()}`
        : "",
    "",
    L("点击打开用量看板", "Click to open the usage dashboard"),
  ];
  return { text, level, tooltip: lines.join("\n") };
}

const pct = (v: number) => `${Math.round(v)}%`;

export function tokenCount(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function tokenLine(t: NonNullable<WidgetSummary["tokens"]>): string {
  const parts = [
    [L("输入", "input"), t.inputTokens],
    [L("输出", "output"), t.outputTokens],
    [L("缓存读取", "cache read"), t.cacheReadTokens],
    [L("缓存写入", "cache write"), t.cacheWriteTokens],
  ]
    .map(([k, v]) => `${k} ${tokenCount(Number(v))}`)
    .join(" · ");
  return L(`本周期 Token：${tokenCount(t.total)}（${parts}）`, `Tokens this cycle: ${tokenCount(t.total)} (${parts})`);
}

function poolCostSuffix(costCents: number | null | undefined, limitCents: number | null | undefined): string {
  if (costCents == null || !Number.isFinite(Number(costCents))) return "";
  const range = limitCents != null && Number.isFinite(Number(limitCents)) ? `${usd(costCents)} / ~${usdInt(limitCents)}` : usd(costCents);
  return L(`（API 价 ${range}）`, ` (${range} API)`);
}

/** Included pools in percent (and optional API-price cost / estimated limit), or null when the plan reports a single dollar amount. */
function poolsOf(summary: WidgetSummary): {
  auto: number;
  api: number;
  autoCostCents: number | null;
  apiCostCents: number | null;
  autoLimitCents: number | null;
  apiLimitCents: number | null;
} | null {
  if (summary.autoPercentUsed == null && summary.apiPercentUsed == null) return null;
  const num = (v: number | null | undefined) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  const auto = Number(summary.autoPercentUsed || 0);
  const api = Number(summary.apiPercentUsed || 0);
  const autoCostCents = num(summary.autoCostCents);
  const apiCostCents = num(summary.apiCostCents);
  return {
    auto,
    api,
    autoCostCents,
    apiCostCents,
    autoLimitCents: num(summary.autoLimitCents) ?? estimatedPoolLimitCents(autoCostCents, auto),
    apiLimitCents: num(summary.apiLimitCents) ?? estimatedPoolLimitCents(apiCostCents, api),
  };
}

function worst(a: Level, b: Level): Level {
  const rank = { ok: 0, warn: 1, danger: 2 } as const;
  return rank[a] >= rank[b] ? a : b;
}

export function summaryText(summary: WidgetSummary | null): string {
  if (!summary) return L("Cursor 用量：尚未同步", "Cursor usage: not synced yet");
  const pools = poolsOf(summary);
  const title = L("Cursor 用量", "Cursor usage");
  const incUsed = Number(summary.includedUsedCents || 0);
  const incLimit = Number(summary.includedLimitCents || 0);
  const incPct = incLimit > 0 ? pct((incUsed / incLimit) * 100) : null;
  const ondPct = summary.individualLimitCents > 0 ? pct((summary.individualUsedCents / summary.individualLimitCents) * 100) : null;
  return [
    summary.planName ? L(`${title}（${summary.planName}）`, `${title} (${summary.planName})`) : title,
    ...(pools
      ? [
          L(
            `套餐内 · ${poolLabel("cursor")}（Auto）：已用 ${pct(pools.auto)}${poolCostSuffix(pools.autoCostCents, pools.autoLimitCents)}`,
            `Included · ${poolLabel("cursor")} (Auto): ${pct(pools.auto)} used${poolCostSuffix(pools.autoCostCents, pools.autoLimitCents)}`,
          ),
          L(
            `套餐内 · ${poolLabel("api")}（API）：已用 ${pct(pools.api)}${poolCostSuffix(pools.apiCostCents, pools.apiLimitCents)}`,
            `Included · ${poolLabel("api")} (API): ${pct(pools.api)} used${poolCostSuffix(pools.apiCostCents, pools.apiLimitCents)}`,
          ),
        ]
      : [
          incPct
            ? L(`套餐内：已用 ${incPct}（${usd(incUsed)} / ${usdLimit(incLimit)}）`, `Included: ${incPct} used (${usd(incUsed)} / ${usdLimit(incLimit)})`)
            : L(`套餐内：${usd(incUsed)}`, `Included: ${usd(incUsed)}`),
        ]),
    ondPct
      ? L(
          `个人按需：已用 ${ondPct}（${usd(summary.individualUsedCents)} / ${usdLimit(summary.individualLimitCents)}，剩余 ${usd(summary.individualRemainingCents)}）`,
          `On-demand: ${ondPct} used (${usd(summary.individualUsedCents)} / ${usdLimit(summary.individualLimitCents)}, ${usd(summary.individualRemainingCents)} left)`,
        )
      : L(`个人按需：${usd(summary.individualUsedCents)}`, `On-demand: ${usd(summary.individualUsedCents)}`),
    ...(summary.tokens ? [tokenLine(summary.tokens)] : []),
  ].join("\n");
}

/**
 * Inject a strict CSP, a nonce, and the editor's display language (used when
 * the language setting is "auto") into the single-file dashboard.
 */
export function dashboardHtml(raw: string, nonce: string, cspSource: string, locale = ""): string {
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    // Inline style attributes (Preact style props) need 'unsafe-inline'.
    `style-src ${cspSource} 'unsafe-inline'`,
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
  ].join("; ");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  const localeScript = `<script>window.__cursorUsageLocale=${JSON.stringify(String(locale)).replace(/</g, "\\u003c")};</script>`;
  const withMeta = raw.replace(/<head>/i, `<head>\n    ${meta}\n    ${localeScript}`);
  return withMeta.replace(/<script(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`);
}
