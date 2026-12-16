import { fmt, fmtSignedPercent } from "../../domain/formatters";
import { asPlainRecord } from "../../numericValue";
import { loadSafeLocalJson } from "../../safeStorage";
import { extractRawStrategyDefinitions } from "./backtestQuickTargets";

export type PortfolioBacktestStrategyContext = {
  source?: "single_strategy" | "optimized_portfolio" | string;
  strategyEngine?: string;
  strategyId?: string;
  strategyName?: string;
  strategyVersion?: string;
  strategyIds: string[];
  minimumVotes: number;
  securities?: Security[];
  universeSource?: "strategy_current_matches" | "manual";
  universeTotalCount?: number;
};

export type PortfolioBacktestViewProps = {
  active?: boolean;
  initialStrategyContext?: PortfolioBacktestStrategyContext | null;
  initialSecurities?: Security[];
  onBack?: () => void;
  backLabel?: string;
  onOpenSingle?: () => void;
  onOpenSecurity?: ((security: Security) => void) | undefined;
  onResult?: ((result: unknown) => void) | undefined;
};

export type StrategyDefinition = {
  id: string;
  name: string;
  detail: string;
  type: "base" | "composite" | string;
  featured?: boolean;
  retired?: boolean;
  publicationAccepted?: boolean;
  validationStatus?: string;
};

export type EquityPoint = {
  date: string;
  equity: number;
  drawdownPercent?: number;
};

export type ContributionRow = {
  code: string;
  name: string;
  pnl: number | null;
  contributionPercent: number | null;
  returnPercent: number | null;
  tradeCount: number | null;
  winRatePercent: number | null;
};

export type TradeRow = {
  id: string;
  code: string;
  name: string;
  signalDate: string;
  entryDate: string;
  exitDate: string;
  entryPrice: number | null;
  exitPrice: number | null;
  shares: number | null;
  pnl: number | null;
  pnlPercent: number | null;
  strategies: string[];
  exitReason: string;
};

export type SignalTimelineRow = {
  id: string;
  date: string;
  code: string;
  name: string;
  strategies: string[];
  executed: boolean;
  pending: boolean;
  statusLabel: string;
  reason: string;
  entryDate: string;
  inferred: boolean;
};

export type SignalDateGroup = {
  date: string;
  rows: SignalTimelineRow[];
};

export type BasketSource = "strategy_current_matches" | "manual";
export type UnknownRecord = Record<string, unknown>;

export type StrategyUniverseMeta = {
  generatedAt?: string;
  matchedCount?: number;
  loadedCount?: number;
  source?: string;
  validationRange?: unknown;
  warning?: string;
};

export type PortfolioHoldingRow = {
  sampleId?: string;
  code?: string;
  name?: string;
  entryDate?: string;
  shares?: number;
  markDate?: string;
  valuationComplete?: boolean;
  marketValue?: number;
  unrealizedPnl?: number;
};

export type PortfolioValidationInfo = {
  accepted?: boolean;
  status?: string;
  reason?: string;
  reasons?: unknown;
};

export type PortfolioBenchmarkInfo = {
  name?: string;
  totalReturnPercent?: unknown;
  totalReturn?: unknown;
  returnPercent?: unknown;
  cumulativeExcessReturnPercent?: unknown;
};

export type PortfolioUniverseInfo = {
  selectionMode?: string;
  usedCount?: unknown;
  processed?: unknown;
  requestedCount?: unknown;
  failedCount?: unknown;
  usableCodes?: unknown;
  requestedCodes?: unknown;
  pointInTime?: boolean;
};

export type PortfolioDataQuality = {
  loadedStocks?: unknown;
  requestedStocks?: unknown;
  failedStocks?: unknown;
  historicalDataQuality?: {
    invalidRows?: number;
    duplicateDates?: number;
    unknownStRows?: number;
  };
};

export type PortfolioBacktestResult = {
  metrics?: UnknownRecord & { profitFactorInfinite?: boolean; valuationComplete?: boolean };
  settings?: UnknownRecord;
  account?: UnknownRecord;
  startingCapital?: unknown;
  uiRunSetup?: RunSetup;
  validation?: PortfolioValidationInfo;
  benchmark?: PortfolioBenchmarkInfo;
  universe?: PortfolioUniverseInfo | unknown[];
  universeSource?: string;
  dataQuality?: PortfolioDataQuality;
  strategyContext?: { strategyName?: string; minimumVotes?: number };
  strategy?: { strategyName?: string; minimumVotes?: number };
  status?: string;
  methodology?: string | UnknownRecord;
  holdings?: PortfolioHoldingRow[];
  strategyIds?: string[];
  generatedAt?: string;
  equityCurve?: unknown;
  dailyEquityCurve?: unknown;
  portfolio?: UnknownRecord;
  contributions?: unknown;
  securityContributions?: unknown;
  perSecurity?: unknown;
  trades?: unknown;
  tradeLog?: unknown;
  signalTimeline?: unknown;
  signalEvents?: unknown;
  signals?: unknown;
  strategySignals?: unknown;
  replay?: UnknownRecord;
  [key: string]: unknown;
};

export const BASKET_STORAGE_KEY = "a-stock-radar-portfolio-backtest-basket-v1";
export const SETUP_STORAGE_KEY = "a-stock-radar-portfolio-backtest-setup-v1";
export const MAX_BASKET_SIZE = 30;
export const HALF_YEAR_LOOKBACK_BARS = 120;
export const SIGNAL_DATES_PER_PAGE = 8;

export const ACCOUNT_FIELDS = {
  startingCapital: { label: "起始资金", minimum: 10_000, maximum: 100_000_000, integer: true, hint: "请输入 10,000 至 100,000,000 的整数金额" },
  maxPositions: { label: "最大同时持仓", minimum: 1, maximum: 20, integer: true, hint: "请输入 1 至 20 的整数" },
  commissionBps: { label: "佣金", minimum: 0, maximum: 60, integer: false, hint: "请输入 0 至 60 bps" },
  slippageBps: { label: "滑点", minimum: 0, maximum: 60, integer: false, hint: "请输入 0 至 60 bps" }
} as const;

export type AccountField = keyof typeof ACCOUNT_FIELDS;
export type AccountValues = Record<AccountField, number>;
export type AccountDraft = Record<AccountField, string>;
export type RunSetup = AccountValues & {
  strategyIds: string[];
  minimumVotes: number;
  universe: string[];
  universeSource: BasketSource;
  lookbackBars: number;
};

export const asRecord = asPlainRecord;

export const validateAccountField = (key: AccountField, draft: string): string => {
  const rule = ACCOUNT_FIELDS[key];
  const value = Number(draft);
  return !draft.trim() || !Number.isFinite(value) || value < rule.minimum || value > rule.maximum || (rule.integer && !Number.isInteger(value))
    ? rule.hint
    : "";
};

export const setupSignature = (setup: RunSetup): string =>
  JSON.stringify({
    startingCapital: setup.startingCapital,
    maxPositions: setup.maxPositions,
    commissionBps: setup.commissionBps,
    slippageBps: setup.slippageBps,
    strategyIds: setup.strategyIds,
    minimumVotes: setup.minimumVotes,
    universe: setup.universe,
    universeSource: setup.universeSource,
    lookbackBars: setup.lookbackBars
  });

export const numberOrNull = (...values: unknown[]): number | null => {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

export const clamp = (value: unknown, minimum: number, maximum: number, fallback: number): number => {
  const parsed = numberOrNull(value);
  return parsed !== null ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
};

export const formatNumber = (value: unknown, digits = 2): string => fmt(numberOrNull(value), digits);

export const formatPercent = (value: unknown, digits = 2): string => fmtSignedPercent(numberOrNull(value), digits);

export const formatUnsignedPercent = (value: unknown, digits = 1): string => {
  const parsed = numberOrNull(value);
  return parsed === null ? "--" : `${fmt(parsed, digits)}%`;
};

const moneyLargeFmt = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", maximumFractionDigits: 0 });
const moneySmallFmt = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", maximumFractionDigits: 2 });

export const formatMoney = (value: unknown): string => {
  const number = numberOrNull(value);
  if (number === null) return "--";
  return (Math.abs(number) >= 10_000 ? moneyLargeFmt : moneySmallFmt).format(number);
};

export const toneFor = (value: unknown): string => {
  const number = numberOrNull(value);
  return number === null ? "" : number >= 0 ? "positive" : "negative";
};

export const normalizeSecurity = (input: unknown): Security | null => {
  const row = asRecord(input);
  const code = String(row.code || "").trim();
  if (!/^\d{6}$/.test(code)) return null;
  const assetType: Security["assetType"] =
    row.assetType === "etf" || row.assetType === "convertibleBond"
      ? row.assetType
      : "stock";
  return {
    code,
    name: String(row.name || code),
    secid: String(row.secid || ""),
    ...(row.thscode ? { thscode: String(row.thscode) } : {}),
    ...(row.marketName ? { marketName: String(row.marketName) } : {}),
    ...(typeof row.defaultVisible === "boolean" ? { defaultVisible: row.defaultVisible } : {}),
    assetType
  };
};

export const uniqueSecurities = (items: unknown, limit = MAX_BASKET_SIZE): Security[] => {
  const source = Array.isArray(items) ? items : [];
  const seen = new Set<string>();
  const rows: Security[] = [];
  for (const item of source) {
    const security = normalizeSecurity(item);
    if (!security || seen.has(security.code)) continue;
    if (security.assetType && security.assetType !== "stock") continue;
    seen.add(security.code);
    rows.push(security);
    if (rows.length >= limit) break;
  }
  return rows;
};

export const usableBasket = (value: unknown): boolean =>
  Array.isArray(value) && (value.length === 0 || uniqueSecurities(value).length > 0);

export const loadStoredBasket = (): Security[] =>
  uniqueSecurities(loadSafeLocalJson<unknown>(BASKET_STORAGE_KEY, [], usableBasket));

export const loadStoredSetup = (): UnknownRecord => {
  const value = loadSafeLocalJson<unknown>(SETUP_STORAGE_KEY, {});
  return asRecord(value);
};

export const strategyIdsFrom = (value: unknown): string[] => [
  ...new Set(
    (Array.isArray(value) ? value : [])
      .map((item) => String(item || "").trim())
      .filter(Boolean)
  )
];

export const strategyLabelsFrom = (value: unknown, namesById: Map<string, string>): string[] => {
  const source = Array.isArray(value) ? value : value ? [value] : [];
  return [
    ...new Set(
      source.flatMap((entry: unknown) => {
        if (typeof entry === "string" || typeof entry === "number") {
          const id = String(entry).trim();
          return id ? [namesById.get(id) || id] : [];
        }
        const item = asRecord(entry);
        const id = String(item.id || item.strategyId || "").trim();
        const name = String(item.name || item.strategyName || "").trim();
        const label = name || namesById.get(id) || id;
        return label ? [label] : [];
      })
    )
  ];
};

export const normalizeDefinitions = (input: unknown): StrategyDefinition[] => {
  const rows = extractRawStrategyDefinitions(input);
  const seen = new Set<string>();
  return rows.flatMap((item) => {
    const validation = asRecord(item.validation);
    const id = String(item.id || item.strategyId || "").trim();
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const publicationAccepted =
      typeof item.publicationAccepted === "boolean"
        ? item.publicationAccepted
        : typeof validation.accepted === "boolean"
          ? validation.accepted
          : undefined;
    return [
      {
        id,
        name: `${String(item.name || item.label || id)}${item.retired === true ? "（已下线）" : ""}`,
        detail: String(item.detail || item.description || "使用历史事件与样本外窗口复核"),
        type: String(item.type || (Array.isArray(item.components) && item.components.length ? "composite" : "base")),
        ...(item.featured === true ? { featured: true } : {}),
        ...(item.retired === true ? { retired: true } : {}),
        ...(publicationAccepted !== undefined ? { publicationAccepted } : {}),
        validationStatus: String(validation.status || item.status || "")
      }
    ];
  });
};

export const normalizeEquityCurve = (result: PortfolioBacktestResult | null): EquityPoint[] => {
  const portfolio = asRecord(result?.portfolio);
  const rows = Array.isArray(result?.equityCurve)
    ? result.equityCurve
    : Array.isArray(result?.dailyEquityCurve)
      ? result.dailyEquityCurve
      : Array.isArray(portfolio.equityCurve)
        ? portfolio.equityCurve
        : [];
  return rows.flatMap((entry: unknown, index: number) => {
    const item = asRecord(entry);
    const equity = numberOrNull(item.equity, item.capital, item.value, item.balance);
    if (equity === null) return [];
    const drawdownPercent = numberOrNull(item.drawdownPercent, item.drawdown);
    return [
      {
        date: String(item.date || item.tradeDate || item.timestamp || index + 1).slice(0, 10),
        equity,
        ...(drawdownPercent !== null ? { drawdownPercent } : {})
      }
    ];
  });
};

export const normalizeContributions = (result: PortfolioBacktestResult | null): ContributionRow[] => {
  const rows = Array.isArray(result?.contributions)
    ? result.contributions
    : Array.isArray(result?.securityContributions)
      ? result.securityContributions
      : Array.isArray(result?.perSecurity)
        ? result.perSecurity
        : [];
  return rows
    .map((entry: unknown) => {
      const item = asRecord(entry);
      const security = asRecord(item.security);
      return {
        code: String(item.code || security.code || ""),
        name: String(item.name || security.name || item.code || "--"),
        pnl: numberOrNull(item.netPnl, item.pnl, item.profit, item.realizedPnl),
        contributionPercent: numberOrNull(item.contributionPercent, item.contributionPct),
        returnPercent: numberOrNull(item.averageReturn, item.returnPercent, item.returnPct, item.totalReturnPercent),
        tradeCount: numberOrNull(item.tradeCount, item.trades),
        winRatePercent: numberOrNull(item.winRatePercent, item.winRate)
      };
    })
    .sort((left, right) => Number(right.pnl ?? Number.NEGATIVE_INFINITY) - Number(left.pnl ?? Number.NEGATIVE_INFINITY));
};

export const normalizeTrades = (result: PortfolioBacktestResult | null): TradeRow[] => {
  const rows = Array.isArray(result?.trades)
    ? result.trades
    : Array.isArray(result?.tradeLog)
      ? result.tradeLog
      : [];
  return rows.map((entry: unknown, index: number) => {
    const item = asRecord(entry);
    const security = asRecord(item.security);
    return {
      id: String(item.id || `${item.code || "trade"}-${item.entryDate || index}-${index}`),
      code: String(item.code || security.code || ""),
      name: String(item.name || security.name || item.code || "--"),
      signalDate: String(item.signalDate || item.matchedDate || item.triggerDate || "").slice(0, 10),
      entryDate: String(item.actualEntryDate || item.entryDate || item.openedAt || item.scheduledEntryDate || "").slice(0, 10),
      exitDate: String(item.actualExitDate || item.exitDate || item.closedAt || item.scheduledExitDate || "").slice(0, 10),
      entryPrice: numberOrNull(item.entryPrice, item.buyPrice),
      exitPrice: numberOrNull(item.exitPrice, item.sellPrice),
      shares: numberOrNull(item.shares, item.quantity),
      pnl: numberOrNull(item.netPnl, item.pnl, item.profit, item.realizedPnl),
      pnlPercent: numberOrNull(item.netReturnPercent, item.pnlPercent, item.returnPercent, item.returnPct),
      strategies: strategyIdsFrom(
        item.strategyNames || item.strategyIds || item.matchedStrategies || (item.strategyId ? [item.strategyId] : [])
      ),
      exitReason: String(item.exitReason || item.closeReason || item.disposition || "规则退出")
    };
  });
};

type FlattenedSignalEntry = UnknownRecord & { __groupDate?: string };

const flattenSignalEntries = (input: unknown, inheritedDate = "", output: FlattenedSignalEntry[] = []): FlattenedSignalEntry[] => {
  if (Array.isArray(input)) {
    input.forEach((item) => flattenSignalEntries(item, inheritedDate, output));
    return output;
  }
  if (!input || typeof input !== "object") return output;
  const item = input as UnknownRecord;
  const groupDate = String(item.date || item.signalDate || item.tradeDate || item.matchedDate || inheritedDate || "").slice(0, 10);
  const nestedKey = ["signals", "signalEvents", "events", "items", "stocks", "matches", "entries"].find((key) => Array.isArray(item[key]));
  const security = asRecord(item.security);
  const stock = asRecord(item.stock);
  if (nestedKey && !item.code && !security.code && !stock.code) {
    flattenSignalEntries(item[nestedKey], groupDate, output);
    return output;
  }
  if (item.byDate && typeof item.byDate === "object") {
    Object.entries(asRecord(item.byDate)).forEach(([date, rows]) => flattenSignalEntries(rows, date, output));
    return output;
  }
  if (item.code || security.code || stock.code) {
    output.push({ ...item, __groupDate: groupDate });
    return output;
  }
  const datedEntries = Object.entries(item).filter(
    ([key, value]) => /^\d{4}-\d{2}-\d{2}/.test(key) && (Array.isArray(value) || (value && typeof value === "object"))
  );
  datedEntries.forEach(([date, rows]) => flattenSignalEntries(rows, date, output));
  return output;
};

export const normalizeSignalTimeline = (
  result: PortfolioBacktestResult | null,
  trades: TradeRow[],
  definitions: StrategyDefinition[],
  basket: Security[]
): SignalTimelineRow[] => {
  const namesById = new Map(definitions.map((item) => [item.id, item.name]));
  const namesByCode = new Map(basket.map((item) => [item.code, item.name]));
  const replay = asRecord(result?.replay);
  const portfolio = asRecord(result?.portfolio);
  const sources = [
    result?.signalTimeline,
    result?.signalEvents,
    result?.signals,
    result?.strategySignals,
    replay.signalTimeline,
    replay.signals,
    portfolio.signalTimeline
  ];
  let candidates: FlattenedSignalEntry[] = [];
  for (const source of sources) {
    const flattened = flattenSignalEntries(source);
    if (flattened.length) {
      candidates = flattened;
      break;
    }
  }

  if (!candidates.length) {
    return trades.map((trade, index) => ({
      id: `inferred-${trade.id}-${index}`,
      date: trade.signalDate || trade.entryDate || "日期未知",
      code: trade.code,
      name: trade.name,
      strategies: trade.strategies,
      executed: true,
      pending: false,
      statusLabel: "已成交",
      reason: "由账户交易记录还原；当前接口未返回未成交信号",
      entryDate: trade.entryDate,
      inferred: true
    }));
  }

  type TradeItem = (typeof trades)[number];
  const tradeById = new Map<string, TradeItem>();
  const tradeBySignal = new Map<string, TradeItem>();
  const tradeByEntry = new Map<string, TradeItem>();
  for (const trade of trades) {
    if (trade.id && !tradeById.has(trade.id)) tradeById.set(trade.id, trade);
    if (trade.signalDate) {
      const k = `${trade.code}|${trade.signalDate}`;
      if (!tradeBySignal.has(k)) tradeBySignal.set(k, trade);
    }
    if (trade.entryDate) {
      const k = `${trade.code}|${trade.entryDate}`;
      if (!tradeByEntry.has(k)) tradeByEntry.set(k, trade);
    }
  }

  return candidates
    .map((item, index) => {
      const security = asRecord(item.security);
      const stock = asRecord(item.stock);
      const execution = asRecord(item.execution);
      const code = String(item.code || security.code || stock.code || "").trim();
      const date =
        String(item.signalDate || item.date || item.tradeDate || item.matchedDate || item.triggerDate || item.__groupDate || "").slice(0, 10) ||
        "日期未知";
      const rawStatus = String(item.executionStatus || execution.status || item.status || item.result || "").toLowerCase();
      const explicitExecuted = item.executed ?? item.traded ?? item.filled ?? execution.executed;
      const matchingTrade =
        (item.tradeId ? tradeById.get(String(item.tradeId)) : undefined) ||
        tradeBySignal.get(`${code}|${date}`) ||
        (item.entryDate ? tradeByEntry.get(`${code}|${String(item.entryDate).slice(0, 10)}`) : undefined);
      const executed =
        explicitExecuted === true ||
        Boolean(matchingTrade) ||
        /executed|filled|traded|entered|bought|成交|已买入/.test(rawStatus);
      const rejected =
        explicitExecuted === false ||
        /reject|skip|blocked|unfilled|untradeable|cancel|未成交|拒绝|跳过|不可交易/.test(rawStatus);
      const pending = /pending|waiting|待成交|待入场/.test(rawStatus);
      const reason = String(
        item.reasonText ||
          item.rejectionReason ||
          item.unfilledReason ||
          item.skipReason ||
          execution.reasonText ||
          execution.reason ||
          item.statusReason ||
          item.reason ||
          item.message ||
          ""
      ).trim();
      const strategies = strategyLabelsFrom(
        item.strategyNames ||
          item.matchedStrategyNames ||
          item.matchedStrategies ||
          item.matchedStrategyIds ||
          item.strategyIds ||
          item.strategyId ||
          item.components,
        namesById
      );
      return {
        id: String(item.id || item.signalId || `${date}-${code || "signal"}-${index}`),
        date,
        code,
        name: String(item.name || security.name || stock.name || namesByCode.get(code) || code || "--"),
        strategies,
        executed,
        pending,
        statusLabel: executed
          ? "已成交"
          : pending
            ? /exit|持有期/.test(`${item?.reason || ""}${reason}`)
              ? "结果待观察"
              : "等待下一交易日"
            : rejected
              ? "未成交"
              : "未成交",
        reason: executed
          ? reason || `下一交易日${String(item?.entryDate || item?.actualEntryDate || matchingTrade?.entryDate || "").slice(0, 10) || "按规则"}入场`
          : reason || (pending ? "信号位于回测窗口末端，尚无可用成交日" : "未进入账户（接口未返回具体原因）"),
        entryDate: String(item?.actualEntryDate || item?.entryDate || matchingTrade?.entryDate || "").slice(0, 10),
        inferred: false
      };
    })
    .sort((left, right) => right.date.localeCompare(left.date) || left.code.localeCompare(right.code) || left.id.localeCompare(right.id));
};

export const groupSignalTimeline = (rows: SignalTimelineRow[]): SignalDateGroup[] => {
  const groups = new Map<string, SignalTimelineRow[]>();
  for (const row of rows) {
    let bucket = groups.get(row.date);
    if (!bucket) {
      bucket = [];
      groups.set(row.date, bucket);
    }
    bucket.push(row);
  }
  return [...groups.entries()]
    .map(([date, dateRows]) => ({ date, rows: dateRows }))
    .sort((left, right) => right.date.localeCompare(left.date));
};

export function resolvePortfolioMethodologyText(methodology: string | UnknownRecord | undefined): string {
  if (typeof methodology === "string") return methodology;
  if (methodology && typeof methodology === "object") {
    if (typeof methodology.summary === "string" && methodology.summary.trim()) {
      return methodology.summary.trim();
    }
    const preferredKeys = [
      "accountMode",
      "capitalModel",
      "eventOrder",
      "signalTiming",
      "entryRule",
      "exitRule",
      "entry",
      "exit",
      "costs",
      "allocationRule",
      "positionSizing",
      "benchmark"
    ];
    const parts = preferredKeys.flatMap((key) => {
      const value = methodology[key];
      if (typeof value === "string" && value.trim()) return [value.trim()];
      if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && Boolean(item.trim()));
      return [];
    });
    if (parts.length) return [...new Set(parts)].join("；");
  }
  return "组合回测按历史当时可见数据生成信号，并在共享现金账户内顺序撮合；历史结果不代表未来收益。";
}

export function resolvePortfolioValidationReason(validation: PortfolioValidationInfo): string {
  if (typeof validation.reason === "string" && validation.reason.trim()) {
    return validation.reason.trim();
  }
  if (Array.isArray(validation.reasons)) {
    return validation.reasons
      .filter((item: unknown): item is string => typeof item === "string" && Boolean(item.trim()))
      .join("；");
  }
  return "";
}

export function mergeEffectiveStrategyDefinitions(
  definitions: StrategyDefinition[],
  selectedStrategyIds: string[],
  initialContext?: PortfolioBacktestViewProps["initialStrategyContext"]
): StrategyDefinition[] {
  const byId = new Map(definitions.map((item) => [item.id, item]));
  for (const id of selectedStrategyIds) {
    if (!byId.has(id)) {
      byId.set(id, {
        id,
        name: id === initialContext?.strategyId ? initialContext?.strategyName || id : id,
        detail: "由上游策略信号带入，等待策略定义服务补充说明",
        type: selectedStrategyIds.length > 1 ? "composite" : "base"
      });
    }
  }
  return [...byId.values()];
}

export function activePortfolioStrategyIds(definitions: StrategyDefinition[]): string[] {
  return definitions.filter((item) => !item.retired && !item.name.includes("（已下线）")).map((item) => item.id);
}

export function featuredPortfolioStrategyIds(definitions: StrategyDefinition[], activeIds: string[]): string[] {
  const explicit = definitions.filter((item) => item.featured && !item.retired).map((item) => item.id);
  if (explicit.length) return explicit;
  const accepted = definitions.filter((item) => item.publicationAccepted === true && !item.retired).map((item) => item.id);
  return accepted.length ? accepted : activeIds.slice(0, 6);
}

export function extractStrategyUniverseFromReport(
  report: unknown,
  requestedStrategyIds: string[],
  requestedMinimumVotes: number
): { securities: Security[]; meta: StrategyUniverseMeta } {
  const reportRecord = asRecord(report);
  const groups = Array.isArray(reportRecord.strategies) ? reportRecord.strategies : [];
  const selectedGroups = groups
    .map(asRecord)
    .filter((group) => requestedStrategyIds.includes(String(group.id || "")));
  const optimized = asRecord(reportRecord.optimizedPortfolio);
  const optimizedIds = Array.isArray(optimized.selectedStrategies)
    ? optimized.selectedStrategies.map((item) => String(asRecord(item).id || ""))
    : [];
  let candidates: UnknownRecord[] = [];
  let source = "策略规则本轮选股";
  if (
    requestedStrategyIds.length > 1 &&
    optimized.publicationAccepted === true &&
    optimizedIds.length === requestedStrategyIds.length &&
    requestedStrategyIds.every((id) => optimizedIds.includes(id)) &&
    Number(optimized.minimumVotes) === requestedMinimumVotes
  ) {
    candidates = Array.isArray(optimized.stocks) ? optimized.stocks.map(asRecord) : [];
    source = "稳健优选组合本轮命中";
  } else {
    const votes = new Map<string, { stock: UnknownRecord; count: number; score: number }>();
    const codesByStrategy = new Map<string, Set<string>>();
    for (const group of selectedGroups) {
      const strategyId = String(group.id);
      const countedCodes = codesByStrategy.get(strategyId) || new Set<string>();
      codesByStrategy.set(strategyId, countedCodes);
      for (const rawStock of Array.isArray(group.stocks) ? group.stocks : []) {
        const stock = asRecord(rawStock);
        const code = String(stock.code || "");
        if (!/^\d{6}$/.test(code) || countedCodes.has(code)) continue;
        countedCodes.add(code);
        const current = votes.get(code) || { stock, count: 0, score: 0 };
        current.count += 1;
        current.score = Math.max(current.score, Number(stock.signalStrength || stock.signalScore || stock.score || 0));
        votes.set(code, current);
      }
    }
    candidates = [...votes.values()]
      .filter((item) => item.count >= requestedMinimumVotes)
      .sort((left, right) => right.count - left.count || right.score - left.score)
      .map((item) => ({ ...item.stock, strategyVotes: item.count }));
  }
  const securities = uniqueSecurities(candidates, MAX_BASKET_SIZE);
  if (!securities.length) {
    const missing = requestedStrategyIds.filter(
      (id) => !selectedGroups.some((group) => String(group.id || "") === id)
    );
    throw new Error(
      missing.length
        ? `所选策略未在本轮目录中返回：${missing.join("、")}`
        : "所选策略在本轮真实候选池中没有股票达到全部条件；系统不会放宽门槛凑数"
    );
  }
  return {
    securities,
    meta: {
      generatedAt:
        typeof reportRecord.generatedAt === "string" && reportRecord.generatedAt
          ? reportRecord.generatedAt
          : new Date().toISOString(),
      matchedCount: candidates.length,
      loadedCount: securities.length,
      source,
      validationRange: reportRecord.dataRange || null,
      warning: typeof reportRecord.selectionBiasWarning === "string" ? reportRecord.selectionBiasWarning : ""
    }
  };
}

export function buildPortfolioRunStrategyContext(
  initialStrategyContext: PortfolioBacktestViewProps["initialStrategyContext"],
  selectedStrategyIds: string[],
  safeVotes: number,
  effectiveDefinitions: StrategyDefinition[]
) {
  const primaryStrategyId = selectedStrategyIds[0] || "";
  const sameInitialStrategies =
    Array.isArray(initialStrategyContext?.strategyIds) &&
    initialStrategyContext.strategyIds.length === selectedStrategyIds.length &&
    initialStrategyContext.strategyIds.every((id) => selectedStrategyIds.includes(id));
  return {
    source:
      (sameInitialStrategies ? initialStrategyContext?.source : undefined) ||
      (selectedStrategyIds.length > 1 ? "optimized_portfolio" : "single_strategy"),
    strategyEngine: initialStrategyContext?.strategyEngine || "verified-signal-v2",
    strategyId:
      (sameInitialStrategies ? initialStrategyContext?.strategyId : undefined) ||
      (selectedStrategyIds.length > 1 ? "custom_portfolio_vote" : primaryStrategyId),
    strategyName:
      (sameInitialStrategies ? initialStrategyContext?.strategyName : undefined) ||
      (selectedStrategyIds.length > 1
        ? "自定义多策略投票"
        : effectiveDefinitions.find((item) => item.id === primaryStrategyId)?.name || primaryStrategyId),
    ...(sameInitialStrategies && initialStrategyContext?.strategyVersion
      ? { strategyVersion: initialStrategyContext.strategyVersion }
      : {}),
    strategyIds: selectedStrategyIds,
    minimumVotes: safeVotes
  };
}
