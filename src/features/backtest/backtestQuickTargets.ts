import { inferSecid } from "../../domain/securityIdentifiers";
import { asPlainRecord } from "../../numericValue";
import type { StrategyDefinitionItem } from "../../shared/ipc-contract";
import { readTrendPlans } from "../../trendWorkspace";

export type BacktestImportKind = "holdings" | "favorites" | "plans";

export function extractRawStrategyDefinitions(input: unknown): Record<string, unknown>[] {
  const inputRecord = asPlainRecord(input);
  const rows = Array.isArray(input)
    ? input
    : Array.isArray(inputRecord.strategies)
      ? inputRecord.strategies
      : Array.isArray(inputRecord.definitions)
        ? inputRecord.definitions
        : [];
  return rows.map(asPlainRecord);
}

export function normalizeVerifiedStrategyDefinitions(input: unknown): StrategyDefinitionItem[] {
  const rows = extractRawStrategyDefinitions(input);
  const seen = new Set<string>();
  const out: StrategyDefinitionItem[] = [];
  for (const item of rows) {
    const id = String(item.id || "").trim();
    const rawName = String(item.name || "").trim();
    if (!id || !rawName || seen.has(id)) continue;
    seen.add(id);
    const retired = item.retired === true;
    const typed = item as unknown as StrategyDefinitionItem;
    out.push(retired ? { ...typed, id, name: `${rawName}（已下线）` } : { ...typed, id, name: rawName });
  }
  return out;
}

export function normalizeQuickBacktestSecurity(input: unknown): Security | null {
  const row = asPlainRecord(input);
  const code = String(row.code || "").trim();
  if (!/^\d{6}$/.test(code)) return null;
  const assetType: Security["assetType"] =
    row.assetType === "etf" || row.assetType === "convertibleBond"
      ? row.assetType
      : "stock";
  if (assetType !== "stock") return null;
  return {
    code,
    name: String(row.name || code),
    secid: String(row.secid || inferSecid(code)),
    ...(row.thscode ? { thscode: String(row.thscode) } : {}),
    ...(row.marketName ? { marketName: String(row.marketName) } : {}),
    ...(typeof row.defaultVisible === "boolean" ? { defaultVisible: row.defaultVisible } : {}),
    assetType: "stock"
  };
}

export function readActiveCockpitPlanSecurities(): Security[] {
  if (typeof window === "undefined" || !window.localStorage) return [];
  try {
    return readTrendPlans(window.localStorage)
      .plans.filter((plan) => !plan.archivedAt)
      .flatMap((plan) => {
        const normalized = normalizeQuickBacktestSecurity({
          code: plan.candidate.security.code,
          name: plan.candidate.security.name,
          secid: plan.candidate.security.secid || inferSecid(plan.candidate.security.code),
          assetType: plan.candidate.security.assetType || "stock"
        });
        return normalized ? [normalized] : [];
      });
  } catch {
    return [];
  }
}

export async function collectBacktestTargetItems(
  kind: BacktestImportKind,
  limit = 30
): Promise<{ label: string; items: Security[] }> {
  let rawItems: unknown[] = [];
  let label = "";
  if (kind === "holdings") {
    label = "持仓";
    const rows =
      typeof window !== "undefined" && typeof window.stockApi?.getHoldings === "function"
        ? await window.stockApi.getHoldings()
        : [];
    rawItems = (Array.isArray(rows) ? rows : []).filter(
      (item) => item?.shares === undefined || Number(item?.shares) > 0
    );
  } else if (kind === "favorites") {
    label = "自选监控";
    const watch =
      typeof window !== "undefined" && typeof window.stockApi?.getWatchlist === "function"
        ? await window.stockApi.getWatchlist()
        : [];
    rawItems = (Array.isArray(watch) ? watch : []).filter((item) => item?.favorite || !item?.autoAdded);
  } else {
    label = "驾驶舱计划";
    rawItems = readActiveCockpitPlanSecurities();
  }

  const seen = new Set<string>();
  const items: Security[] = [];
  for (const raw of rawItems) {
    const security = normalizeQuickBacktestSecurity(raw);
    if (!security || seen.has(security.code)) continue;
    seen.add(security.code);
    items.push(security);
    if (items.length >= limit) break;
  }
  return { label, items };
}

export async function collectQuickBacktestStocks(limit = 6): Promise<Array<{ security: Security; tag: string }>> {
  const seen = new Set<string>();
  const collected: Array<{ security: Security; tag: string }> = [];
  const pushAll = (items: Security[], tag: string) => {
    for (const security of items) {
      if (seen.has(security.code) || collected.length >= limit) continue;
      seen.add(security.code);
      collected.push({ security, tag });
    }
  };
  try {
    const holdings = await collectBacktestTargetItems("holdings", limit);
    pushAll(holdings.items, "持仓");
  } catch {
    // Ignore unavailable holdings in test/preview environments
  }
  pushAll(readActiveCockpitPlanSecurities(), "驾驶舱");
  return collected;
}
