import "../../styles/theme/portfolio-audit.css";
import { createServiceJobScope } from "../../serviceJobClient";
import {
  Activity,
  ArrowLeft,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Database,
  Layers3,
  LoaderCircle,
  Play,
  Search,
  ShieldAlert,
  Target,
  Trash2,
  TrendingUp,
  Users,
  WalletCards,
  X
} from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { loadSafeLocalJson, saveSafeLocalJson } from "../../safeStorage";
import { inferSecid } from "../../domain/securityIdentifiers";
import { readTrendPlans } from "../../trendWorkspace";
import { NAVIGATE_WORKSPACE_EVENT, takePendingBacktestIntent } from "../strategy-selection/selectionReportStore";
import { userErrorText } from "../../userErrorText";

type PortfolioBacktestStrategyContext = {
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
  onOpenSecurity?: (security: Security) => void;
  onResult?: (result: unknown) => void;
};

type StrategyDefinition = {
  id: string;
  name: string;
  detail: string;
  type: "base" | "composite" | string;
  featured?: boolean;
  retired?: boolean;
  publicationAccepted?: boolean;
  validationStatus?: string;
};

type EquityPoint = {
  date: string;
  equity: number;
  drawdownPercent?: number;
};

type ContributionRow = {
  code: string;
  name: string;
  pnl: number | null;
  contributionPercent: number | null;
  returnPercent: number | null;
  tradeCount: number | null;
  winRatePercent: number | null;
};

type TradeRow = {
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

type SignalTimelineRow = {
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

type SignalDateGroup = {
  date: string;
  rows: SignalTimelineRow[];
};

type BasketSource = "strategy_current_matches" | "manual";
type UnknownRecord = Record<string, unknown>;
type StrategyUniverseMeta = {
  generatedAt?: string;
  matchedCount?: number;
  loadedCount?: number;
  source?: string;
  validationRange?: unknown;
  warning?: string;
};
type PortfolioHoldingRow = {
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
type PortfolioValidationInfo = {
  accepted?: boolean;
  status?: string;
  reason?: string;
  reasons?: unknown;
};
type PortfolioBenchmarkInfo = {
  name?: string;
  totalReturnPercent?: unknown;
  totalReturn?: unknown;
  returnPercent?: unknown;
  cumulativeExcessReturnPercent?: unknown;
};
type PortfolioUniverseInfo = {
  selectionMode?: string;
  usedCount?: unknown;
  processed?: unknown;
  requestedCount?: unknown;
  failedCount?: unknown;
  usableCodes?: unknown;
  requestedCodes?: unknown;
  pointInTime?: boolean;
};
type PortfolioDataQuality = {
  loadedStocks?: unknown;
  requestedStocks?: unknown;
  failedStocks?: unknown;
  historicalDataQuality?: {
    invalidRows?: number;
    duplicateDates?: number;
    unknownStRows?: number;
  };
};
type PortfolioBacktestResult = {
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

const asRecord = (value: unknown): UnknownRecord =>
  value && typeof value === "object" ? (value as UnknownRecord) : {};

const BASKET_STORAGE_KEY = "a-stock-radar-portfolio-backtest-basket-v1";
const SETUP_STORAGE_KEY = "a-stock-radar-portfolio-backtest-setup-v1";
const MAX_BASKET_SIZE = 30;
const HALF_YEAR_LOOKBACK_BARS = 120;
const SIGNAL_DATES_PER_PAGE = 8;

const ACCOUNT_FIELDS = {
  startingCapital: { label: "起始资金", minimum: 10_000, maximum: 100_000_000, integer: true, hint: "请输入 10,000 至 100,000,000 的整数金额" },
  maxPositions: { label: "最大同时持仓", minimum: 1, maximum: 20, integer: true, hint: "请输入 1 至 20 的整数" },
  commissionBps: { label: "佣金", minimum: 0, maximum: 60, integer: false, hint: "请输入 0 至 60 bps" },
  slippageBps: { label: "滑点", minimum: 0, maximum: 60, integer: false, hint: "请输入 0 至 60 bps" }
} as const;
type AccountField = keyof typeof ACCOUNT_FIELDS;
type AccountValues = Record<AccountField, number>;
type AccountDraft = Record<AccountField, string>;
type RunSetup = AccountValues & {
  strategyIds: string[];
  minimumVotes: number;
  universe: string[];
  universeSource: BasketSource;
  lookbackBars: number;
};

const validateAccountField = (key: AccountField, draft: string): string => {
  const rule = ACCOUNT_FIELDS[key];
  const value = Number(draft);
  return !draft.trim() || !Number.isFinite(value) || value < rule.minimum || value > rule.maximum || (rule.integer && !Number.isInteger(value))
    ? rule.hint
    : "";
};

const setupSignature = (setup: RunSetup) => JSON.stringify({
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

const numberOrNull = (...values: unknown[]) => {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

const clamp = (value: unknown, minimum: number, maximum: number, fallback: number) => {
  const parsed = numberOrNull(value);
  return parsed !== null
    ? Math.min(maximum, Math.max(minimum, parsed))
    : fallback;
};

const formatUnsignedPercent = (value: unknown, digits = 1) => {
  const parsed = numberOrNull(value);
  return parsed === null ? "--" : `${parsed.toFixed(digits)}%`;
};

const normalizeSecurity = (input: unknown): Security | null => {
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

const uniqueSecurities = (items: unknown, limit = MAX_BASKET_SIZE) => {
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

const usableBasket = (value: unknown): boolean => Array.isArray(value)
  && (value.length === 0 || uniqueSecurities(value).length > 0);

const loadStoredBasket = () => uniqueSecurities(loadSafeLocalJson<unknown>(BASKET_STORAGE_KEY, [], usableBasket));

const loadStoredSetup = (): UnknownRecord => {
  const value = loadSafeLocalJson<unknown>(SETUP_STORAGE_KEY, {});
  return asRecord(value);
};

const strategyIdsFrom = (value: unknown) => [
  ...new Set(
    (Array.isArray(value) ? value : [])
      .map((item) => String(item || "").trim())
      .filter(Boolean)
  )
];

const strategyLabelsFrom = (value: unknown, namesById: Map<string, string>) => {
  const source = Array.isArray(value) ? value : value ? [value] : [];
  return [...new Set(source.flatMap((entry: unknown) => {
    if (typeof entry === "string" || typeof entry === "number") {
      const id = String(entry).trim();
      return id ? [namesById.get(id) || id] : [];
    }
    const item = asRecord(entry);
    const id = String(item.id || item.strategyId || "").trim();
    const name = String(item.name || item.strategyName || "").trim();
    const label = name || namesById.get(id) || id;
    return label ? [label] : [];
  }))];
};

const normalizeDefinitions = (input: unknown): StrategyDefinition[] => {
  const inputRecord = asRecord(input);
  const rows = Array.isArray(input)
    ? input
    : Array.isArray(inputRecord.strategies)
      ? inputRecord.strategies
      : Array.isArray(inputRecord.definitions)
        ? inputRecord.definitions
        : [];
  const seen = new Set<string>();
  return rows.flatMap((entry: unknown) => {
    const item = asRecord(entry);
    const validation = asRecord(item.validation);
    const id = String(item.id || item.strategyId || "").trim();
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const publicationAccepted = typeof item.publicationAccepted === "boolean"
      ? item.publicationAccepted
      : typeof validation.accepted === "boolean"
        ? validation.accepted
        : undefined;
    return [{
      id,
      // 2026-11-05 起已从策略选股下线的策略仍可在回测中心复核，名称后标注。
      name: `${String(item.name || item.label || id)}${item.retired === true ? "（已下线）" : ""}`,
      detail: String(item.detail || item.description || "使用历史事件与样本外窗口复核"),
      type: String(item.type || (Array.isArray(item.components) && item.components.length ? "composite" : "base")),
      ...(item.featured === true ? { featured: true } : {}),
      ...(item.retired === true ? { retired: true } : {}),
      ...(publicationAccepted !== undefined ? { publicationAccepted } : {}),
      validationStatus: String(validation.status || item.status || "")
    }];
  });
};

const normalizeEquityCurve = (result: PortfolioBacktestResult | null): EquityPoint[] => {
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
    return [{
      date: String(item.date || item.tradeDate || item.timestamp || index + 1).slice(0, 10),
      equity,
      ...(drawdownPercent !== null ? { drawdownPercent } : {})
    }];
  });
};

const normalizeContributions = (result: PortfolioBacktestResult | null): ContributionRow[] => {
  const rows = Array.isArray(result?.contributions)
    ? result.contributions
    : Array.isArray(result?.securityContributions)
      ? result.securityContributions
      : Array.isArray(result?.perSecurity)
        ? result.perSecurity
        : [];
  return rows.map((entry: unknown) => {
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
  }).sort((left: ContributionRow, right: ContributionRow) =>
    Number(right.pnl ?? Number.NEGATIVE_INFINITY) - Number(left.pnl ?? Number.NEGATIVE_INFINITY)
  );
};

const normalizeTrades = (result: PortfolioBacktestResult | null): TradeRow[] => {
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
      strategies: strategyIdsFrom(item.strategyNames || item.strategyIds || item.matchedStrategies || (item.strategyId ? [item.strategyId] : [])),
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
  const datedEntries = Object.entries(item).filter(([key, value]) =>
    /^\d{4}-\d{2}-\d{2}/.test(key) && (Array.isArray(value) || (value && typeof value === "object"))
  );
  datedEntries.forEach(([date, rows]) => flattenSignalEntries(rows, date, output));
  return output;
};

const normalizeSignalTimeline = (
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

  return candidates.map((item, index) => {
    const security = asRecord(item.security);
    const stock = asRecord(item.stock);
    const execution = asRecord(item.execution);
    const code = String(item.code || security.code || stock.code || "").trim();
    const date = String(item.signalDate || item.date || item.tradeDate || item.matchedDate || item.triggerDate || item.__groupDate || "").slice(0, 10) || "日期未知";
    const rawStatus = String(item.executionStatus || execution.status || item.status || item.result || "").toLowerCase();
    const explicitExecuted = item.executed ?? item.traded ?? item.filled ?? execution.executed;
    const matchingTrade =
      (item.tradeId ? tradeById.get(String(item.tradeId)) : undefined) ||
      tradeBySignal.get(`${code}|${date}`) ||
      (item.entryDate ? tradeByEntry.get(`${code}|${String(item.entryDate).slice(0, 10)}`) : undefined);
    const executed = explicitExecuted === true ||
      Boolean(matchingTrade) ||
      /executed|filled|traded|entered|bought|成交|已买入/.test(rawStatus);
    const rejected = explicitExecuted === false ||
      /reject|skip|blocked|unfilled|untradeable|cancel|未成交|拒绝|跳过|不可交易/.test(rawStatus);
    const pending = /pending|waiting|待成交|待入场/.test(rawStatus);
    const reason = String(
      item.reasonText || item.rejectionReason || item.unfilledReason || item.skipReason ||
      execution.reasonText || execution.reason || item.statusReason || item.reason || item.message || ""
    ).trim();
    const strategies = strategyLabelsFrom(
      item.strategyNames || item.matchedStrategyNames || item.matchedStrategies ||
      item.matchedStrategyIds || item.strategyIds || item.strategyId || item.components,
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
  }).sort((left, right) =>
    right.date.localeCompare(left.date) || left.code.localeCompare(right.code) || left.id.localeCompare(right.id)
  );
};

const groupSignalTimeline = (rows: SignalTimelineRow[]): SignalDateGroup[] => {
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

const formatNumber = (value: unknown, digits = 2) => {
  const number = numberOrNull(value);
  return number === null ? "--" : number.toFixed(digits);
};

const formatPercent = (value: unknown, digits = 2) => {
  const number = numberOrNull(value);
  return number === null ? "--" : `${number > 0 ? "+" : ""}${number.toFixed(digits)}%`;
};

const moneyLargeFmt = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", maximumFractionDigits: 0 });
const moneySmallFmt = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", maximumFractionDigits: 2 });
const formatMoney = (value: unknown) => {
  const number = numberOrNull(value);
  if (number === null) return "--";
  return (Math.abs(number) >= 10_000 ? moneyLargeFmt : moneySmallFmt).format(number);
};

const toneFor = (value: unknown) => {
  const number = numberOrNull(value);
  return number === null ? "" : number >= 0 ? "positive" : "negative";
};

function EquityCurve({ points, startingCapital }: { points: EquityPoint[]; startingCapital: number | null }) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  useEffect(() => setHoverIndex(null), [points]);
  // useId 必须在提前返回之前：同一个图表从「无曲线」变成「有曲线」时，hook 数量不一致会直接白屏。
  const chartId = useId().replace(/:/g, "");
  const width = 1000;
  const height = 280;
  const bounds = { left: 68, right: 18, top: 24, bottom: 42 };
  const plotWidth = width - bounds.left - bounds.right;
  const plotHeight = height - bounds.top - bounds.bottom;
  const geometry = useMemo(() => {
    if (!points.length) return null;
    let rawMinimum = startingCapital === null ? Infinity : startingCapital;
    let rawMaximum = startingCapital === null ? -Infinity : startingCapital;
    for (const item of points) {
      if (item.equity < rawMinimum) rawMinimum = item.equity;
      if (item.equity > rawMaximum) rawMaximum = item.equity;
    }
    const padding = Math.max((rawMaximum - rawMinimum) * 0.12, rawMaximum * 0.008, 1);
    const minimum = rawMinimum - padding;
    const maximum = rawMaximum + padding;
    const range = Math.max(1, maximum - minimum);
    const xAt = (index: number) => bounds.left + (points.length === 1 ? plotWidth / 2 : index / (points.length - 1) * plotWidth);
    const yAt = (value: number) => bounds.top + (maximum - value) / range * plotHeight;
    const linePath = points.map((item, index) => `${index ? "L" : "M"}${xAt(index).toFixed(2)},${yAt(item.equity).toFixed(2)}`).join(" ");
    const areaPath = `${linePath} L${xAt(points.length - 1)},${bounds.top + plotHeight} L${xAt(0)},${bounds.top + plotHeight} Z`;
    const start = points[0]?.equity ?? startingCapital ?? 0;
    const finish = points.at(-1)?.equity ?? start;
    const dateLabelIndexes = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
    return { minimum, maximum, range, linePath, areaPath, rising: finish >= start, dateLabelIndexes };
  }, [points, startingCapital, bounds.left, bounds.top, plotWidth, plotHeight]);
  if (!points.length || !geometry) {
    return <div className="pbt-empty-chart"><BarChart3 size={28} /><span>接口未返回权益曲线</span></div>;
  }
  const { maximum, range, linePath, areaPath, rising, dateLabelIndexes } = geometry;
  const xAt = (index: number) => bounds.left + (points.length === 1 ? plotWidth / 2 : index / (points.length - 1) * plotWidth);
  const yAt = (value: number) => bounds.top + (maximum - value) / range * plotHeight;
  const areaGradientId = `pbt-equity-area-${chartId}`;
  const active = Math.min(points.length - 1, Math.max(0, hoverIndex ?? points.length - 1));
  const hover = points[active] || points[points.length - 1];
  if (!hover) return null;

  return (
    <div className="pbt-equity-chart-wrap">
      <div className="pbt-equity-tooltip">
        <span>{hover.date}</span>
        <b>{formatMoney(hover.equity)}</b>
        {hover.drawdownPercent !== undefined && <em>回撤 {formatPercent(hover.drawdownPercent)}</em>}
      </div>
      <label className="pbt-equity-date-selector">
        <span>查询日期（左右键逐日，Home / End 跳至首尾）</span>
        <input
          type="range"
          min={0}
          max={points.length - 1}
          step={1}
          value={active}
          aria-label="权益曲线查询日期"
          aria-valuetext={`${hover.date}，权益 ${formatMoney(hover.equity)}，回撤 ${hover.drawdownPercent === undefined ? "未提供" : formatPercent(hover.drawdownPercent)}`}
          onChange={(event) => setHoverIndex(Number(event.target.value))}
          onKeyDown={(event) => {
            const next = event.key === "Home" ? 0 : event.key === "End" ? points.length - 1 : event.key === "ArrowLeft" ? active - 1 : event.key === "ArrowRight" ? active + 1 : null;
            if (next === null) return;
            event.preventDefault();
            setHoverIndex(Math.min(points.length - 1, Math.max(0, next)));
          }}
        />
        <output>{hover.date} · 权益 {formatMoney(hover.equity)} · 回撤 {hover.drawdownPercent === undefined ? "未提供" : formatPercent(hover.drawdownPercent)}</output>
      </label>
      <svg
        className="pbt-equity-chart"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="共享资金账户权益曲线"
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const localX = (event.clientX - rect.left) / Math.max(1, rect.width) * width;
          const ratio = Math.min(1, Math.max(0, (localX - bounds.left) / plotWidth));
          const nextIdx = Math.round(ratio * Math.max(0, points.length - 1));
          setHoverIndex(prev => prev === nextIdx ? prev : nextIdx);
        }}
      >
        <defs>
          <linearGradient id={areaGradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={rising ? "var(--up)" : "var(--down)"} stopOpacity="0.32" />
            <stop offset="100%" stopColor={rising ? "var(--up)" : "var(--down)"} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
          const y = bounds.top + ratio * plotHeight;
          const value = maximum - ratio * range;
          return (
            <g key={ratio}>
              <line x1={bounds.left} x2={width - bounds.right} y1={y} y2={y} className="pbt-chart-grid" />
              <text x={bounds.left - 10} y={y + 4} textAnchor="end" className="pbt-chart-axis">{Math.round(value / 1000)}k</text>
            </g>
          );
        })}
        {startingCapital !== null && <line
          x1={bounds.left}
          x2={width - bounds.right}
          y1={yAt(startingCapital)}
          y2={yAt(startingCapital)}
          className="pbt-chart-start-line"
        />}
        <path d={areaPath} fill={`url(#${areaGradientId})`} />
        <path d={linePath} className={rising ? "pbt-equity-line rising" : "pbt-equity-line falling"} />
        {dateLabelIndexes.map((index) => (
          <text key={index} x={xAt(index)} y={height - 13} textAnchor={index === 0 ? "start" : index === points.length - 1 ? "end" : "middle"} className="pbt-chart-axis">
            {points[index]?.date || "--"}
          </text>
        ))}
        <line x1={xAt(active)} x2={xAt(active)} y1={bounds.top} y2={bounds.top + plotHeight} className="pbt-chart-hover-line" />
        <circle cx={xAt(active)} cy={yAt(hover.equity)} r="5" className={rising ? "pbt-chart-point rising" : "pbt-chart-point falling"} />
      </svg>
      <EquityDailyTable points={points} />
    </div>
  );
}

const EquityDailyTable = memo(function EquityDailyTable({ points }: { points: EquityPoint[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="pbt-equity-daily-data" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>查看逐日权益与回撤（{points.length} 个日期）</summary>
      {open && (
        <div className="pbt-semantic-table-scroll" tabIndex={0} role="region" aria-label="逐日权益明细，可滚动">
          <table className="pbt-semantic-table">
            <caption>共享资金账户逐日权益与回撤</caption>
            <thead><tr><th scope="col">日期</th><th scope="col">权益</th><th scope="col">回撤</th></tr></thead>
            <tbody>{points.map((point, index) => <tr key={`${point.date}-${index}`}><th scope="row">{point.date}</th><td>{formatMoney(point.equity)}</td><td>{point.drawdownPercent === undefined ? "未提供" : formatPercent(point.drawdownPercent)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </details>
  );
});

function ResultMetric({ label, value, detail, tone = "" }: { label: string; value: string; detail?: string | undefined; tone?: string }) {
  return (
    <div className={`pbt-result-metric ${tone}`}>
      <span>{label}</span>
      <b>{value}</b>
      {detail && <small>{detail}</small>}
    </div>
  );
}

export default function PortfolioBacktestView({
  active = true,
  initialStrategyContext,
  initialSecurities = [],
  onBack,
  backLabel = "返回",
  onOpenSecurity,
  onResult
}: PortfolioBacktestViewProps) {
  const storedSetup = useMemo(loadStoredSetup, []);
  const storedBasket = useMemo(loadStoredBasket, []);
  const contextStrategyIds = strategyIdsFrom(initialStrategyContext?.strategyIds);
  const [basket, setBasket] = useState<Security[]>(() =>
    initialStrategyContext?.universeSource === "strategy_current_matches" && initialSecurities.length
      ? uniqueSecurities(initialSecurities)
      : uniqueSecurities([...initialSecurities, ...storedBasket])
  );
  const [basketSource, setBasketSource] = useState<BasketSource>(() =>
    initialStrategyContext?.universeSource === "strategy_current_matches" && initialSecurities.length
      ? "strategy_current_matches"
      : "manual"
  );
  const [strategyUniverseLoading, setStrategyUniverseLoading] = useState(false);
  const [strategyUniverseError, setStrategyUniverseError] = useState("");
  const [strategyUniverseMeta, setStrategyUniverseMeta] = useState<StrategyUniverseMeta | null>(null);
  const [definitions, setDefinitions] = useState<StrategyDefinition[]>([]);
  const [definitionLoading, setDefinitionLoading] = useState(true);
  const [definitionError, setDefinitionError] = useState("");
  const [selectedStrategyIds, setSelectedStrategyIds] = useState<string[]>(() =>
    contextStrategyIds.length
      ? contextStrategyIds
      : strategyIdsFrom(storedSetup.strategyIds)
  );
  const [minimumVotes, setMinimumVotes] = useState(() =>
    Math.round(clamp(initialStrategyContext?.minimumVotes ?? storedSetup.minimumVotes, 1, 30, 1))
  );
  const [accountDraft, setAccountDraft] = useState<AccountDraft>(() => ({
    startingCapital: String(Math.round(clamp(storedSetup.startingCapital, 10_000, 100_000_000, 500_000))),
    maxPositions: String(Math.round(clamp(storedSetup.maxPositions, 1, 20, 5))),
    commissionBps: String(clamp(storedSetup.commissionBps, 0, 60, 7)),
    slippageBps: String(clamp(storedSetup.slippageBps, 0, 60, 2))
  }));
  const [accountErrors, setAccountErrors] = useState<Partial<Record<AccountField, string>>>({});
  const accountPanelRef = useRef<HTMLDetailsElement>(null);
  const accountValues: AccountValues = {
    startingCapital: Number(accountDraft.startingCapital),
    maxPositions: Number(accountDraft.maxPositions),
    commissionBps: Number(accountDraft.commissionBps),
    slippageBps: Number(accountDraft.slippageBps)
  };
  const { startingCapital, maxPositions, commissionBps, slippageBps } = accountValues;
  const lookbackBars = HALF_YEAR_LOOKBACK_BARS;
  const [searchText, setSearchText] = useState("");
  const [searching, setSearching] = useState(false);
  const [rawSuggestions, setRawSuggestions] = useState<Security[]>([]);
  const [suggestionQuery, setSuggestionQuery] = useState("");
  const basketCodeSet = useMemo(() => new Set(basket.map((item) => item.code)), [basket]);
  const suggestions = useMemo(
    () => rawSuggestions.filter((item) => !basketCodeSet.has(item.code)).slice(0, 8),
    [rawSuggestions, basketCodeSet]
  );
  const [searchComposing, setSearchComposing] = useState(false);
  const searchGeneration = useRef(0);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [basketImportNotice, setBasketImportNotice] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<PortfolioBacktestResult | null>(null);
  const [signalTimelineExpanded, setSignalTimelineExpanded] = useState(true);
  const [signalTimelinePage, setSignalTimelinePage] = useState(1);
  const [contributionPage, setContributionPage] = useState(1);
  const [tradePage, setTradePage] = useState(1);
  useEffect(() => {
    setSignalTimelinePage(1);
    setContributionPage(1);
    setTradePage(1);
  }, [result]);
  const backtestJobs = useRef(createServiceJobScope());
  const universeJobs = useRef(createServiceJobScope());
  const requestId = useRef(0);
  const strategyUniverseRequestId = useRef(0);

  const initialSecuritySignature = initialSecurities.map((item) => item.code).join(",");
  const contextSignature = contextStrategyIds.join(",");

  useEffect(() => {
    if (!initialSecurities.length) return;
    requestId.current += 1; void backtestJobs.current.cancelAll();
    setRunning(false);
    strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    setStrategyUniverseError("");
    if (initialStrategyContext?.universeSource === "strategy_current_matches") {
      setBasket(uniqueSecurities(initialSecurities));
      setBasketSource("strategy_current_matches");
      setStrategyUniverseMeta({
        generatedAt: new Date().toISOString(),
        matchedCount: Math.max(initialSecurities.length, Number(initialStrategyContext.universeTotalCount || 0)),
        loadedCount: initialSecurities.length,
        source: "策略选股页本轮命中"
      });
    } else {
      setBasket((current) => uniqueSecurities([...initialSecurities, ...current]));
    }
  }, [initialSecuritySignature]);

  useEffect(() => {
    if (!contextStrategyIds.length) return;
    requestId.current += 1; void backtestJobs.current.cancelAll();
    setRunning(false);
    strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    if (!(initialSecurities.length > 0 && initialStrategyContext?.universeSource === "strategy_current_matches")) {
      setStrategyUniverseMeta(null);
    }
    setSelectedStrategyIds(contextStrategyIds);
    setMinimumVotes(Math.min(contextStrategyIds.length, Math.max(1, initialStrategyContext?.minimumVotes || 1)));
  }, [contextSignature, initialStrategyContext?.minimumVotes, initialStrategyContext?.universeSource, initialSecuritySignature]);

  useEffect(() => {
    let active = true;
    setDefinitionLoading(true);
    window.stockApi.getStrategyDefinitions()
      .then((response) => {
        if (!active) return;
        const next = normalizeDefinitions(response);
        setDefinitions(next);
        setDefinitionError(next.length ? "" : "策略服务未返回可选策略");
      })
      .catch((reason) => {
        if (active) setDefinitionError(userErrorText(reason, "策略定义加载失败"));
      })
      .finally(() => {
        if (active) setDefinitionLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const savedBasketSignature = useRef<string | undefined>(undefined);
  savedBasketSignature.current ??= JSON.stringify(storedBasket);
  useEffect(() => {
    const signature = JSON.stringify(basket);
    if (signature === savedBasketSignature.current) return;
    if (saveSafeLocalJson(BASKET_STORAGE_KEY, basket, usableBasket)) savedBasketSignature.current = signature;
  }, [basket]);

  useEffect(() => {
    if ((Object.keys(ACCOUNT_FIELDS) as AccountField[]).some((key) => validateAccountField(key, accountDraft[key]))) return;
    if (!saveSafeLocalJson(SETUP_STORAGE_KEY, {
      strategyIds: selectedStrategyIds,
      minimumVotes,
      startingCapital,
      maxPositions,
      lookbackBars,
      commissionBps,
      slippageBps
    })) {
      // 本地存储不可用时仍允许本次回测。
    }
  }, [selectedStrategyIds, minimumVotes, accountDraft, lookbackBars]);

  useEffect(() => {
    setMinimumVotes((current) => Math.min(Math.max(1, current), Math.max(1, selectedStrategyIds.length)));
  }, [selectedStrategyIds.length]);

  useEffect(() => {
    const generation = ++searchGeneration.current;
    if (!active || searchComposing) {
      setSearching(false);
      setSuggestionsOpen(false);
      setRawSuggestions([]);
      return;
    }
    const keyword = searchText.trim();
    if (keyword.length < 2) {
      setRawSuggestions([]);
      setSearching(false);
      return;
    }
    let current = true;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const rows = uniqueSecurities(await window.stockApi.search(keyword));
        if (!current || generation !== searchGeneration.current) return;
        setRawSuggestions(rows);
        setSuggestionQuery(keyword);
        setSuggestionsOpen(true);
        setSearchError("");
      } catch {
        if (current && generation === searchGeneration.current) {
          setRawSuggestions([]);
          setSearchError("股票搜索暂不可用，请稍后重试");
        }
      } finally {
        if (current && generation === searchGeneration.current) setSearching(false);
      }
    }, 220);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [active, searchText, searchComposing]);

  useEffect(() => () => {
    requestId.current += 1; void backtestJobs.current.cancelAll();
    strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll();
  }, []);

  useEffect(() => {
    if (!active) return;
    const consumePending = () => {
      const pending = takePendingBacktestIntent("portfolio");
      if (!pending) return;
      requestId.current += 1; void backtestJobs.current.cancelAll();
      setRunning(false);
      strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll();
      setStrategyUniverseLoading(false);
      if (pending.strategyIds?.length) {
        setSelectedStrategyIds(pending.strategyIds);
        setMinimumVotes(1);
      }
      if (pending.securities?.length) {
        const nextBasket = uniqueSecurities(pending.securities);
        setBasket(nextBasket);
        setBasketSource(pending.universeSource || "manual");
        setBasketImportNotice(`已带入 ${nextBasket.length} 只候选股票`);
      } else if (pending.strategyIds?.length) {
        setBasketSource("manual");
        setStrategyUniverseMeta(null);
      }
    };
    consumePending();
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ view?: string; backtestMode?: string }>).detail;
      if (detail?.view === "backtest" && (!detail.backtestMode || detail.backtestMode === "portfolio")) {
        consumePending();
      }
    };
    window.addEventListener(NAVIGATE_WORKSPACE_EVENT, onNavigate);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener(NAVIGATE_WORKSPACE_EVENT, onNavigate);
      }
    };
  }, [active]);

  useEffect(() => {
    if (active) return;
    strategyUniverseRequestId.current += 1;
    void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
  }, [active]);

  useEffect(() => {
    setSignalTimelinePage(1);
    setSignalTimelineExpanded(true);
  }, [result]);

  const effectiveDefinitions = useMemo(() => {
    const byId = new Map(definitions.map((item) => [item.id, item]));
    for (const id of selectedStrategyIds) {
      if (!byId.has(id)) {
        byId.set(id, {
          id,
          name: id === initialStrategyContext?.strategyId
            ? initialStrategyContext?.strategyName || id
            : id,
          detail: "由上游策略信号带入，等待策略定义服务补充说明",
          type: selectedStrategyIds.length > 1 ? "composite" : "base"
        });
      }
    }
    return [...byId.values()];
  }, [definitions, selectedStrategyIds, initialStrategyContext?.strategyId, initialStrategyContext?.strategyName]);

  const addSecurity = (security: Security) => {
    if (basket.some((item) => item.code === security.code)) {
      setSearchError("该股票已在篮子中");
      return;
    }
    if (basket.length >= MAX_BASKET_SIZE) {
      setSearchError(`股票篮子最多 ${MAX_BASKET_SIZE} 只`);
      return;
    }
    strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    setBasket((current) => [...current, security]);
    setBasketSource("manual");
    setStrategyUniverseMeta(null);
    setSearchText("");
    setRawSuggestions([]);
    setSuggestionsOpen(false);
    setSearchError("");
  };

  const activeStrategyIds = useMemo(
    () => effectiveDefinitions.filter(item => !item.retired && !item.name.includes("（已下线）")).map(item => item.id),
    [effectiveDefinitions]
  );
  const featuredStrategyIds = useMemo(() => {
    const explicit = effectiveDefinitions.filter(item => item.featured && !item.retired).map(item => item.id);
    if (explicit.length) return explicit;
    const accepted = effectiveDefinitions.filter(item => item.publicationAccepted === true && !item.retired).map(item => item.id);
    return accepted.length ? accepted : activeStrategyIds.slice(0, 6);
  }, [effectiveDefinitions, activeStrategyIds]);

  const applyQuickStrategies = (ids: string[]) => {
    strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    setSelectedStrategyIds(ids);
    setMinimumVotes(1);
    setBasketSource("manual");
    setStrategyUniverseMeta(null);
    setStrategyUniverseError("");
  };

  const importBasketFrom = async (kind: "holdings" | "favorites" | "plans") => {
    setSearchError("");
    setBasketImportNotice("");
    try {
      let rawItems: unknown[] = [];
      let label = "";
      if (kind === "holdings") {
        label = "持仓";
        rawItems = typeof window !== "undefined" && typeof window.stockApi?.getHoldings === "function"
          ? await window.stockApi.getHoldings()
          : [];
      } else if (kind === "favorites") {
        label = "自选监控";
        const watch = typeof window !== "undefined" && typeof window.stockApi?.getWatchlist === "function"
          ? await window.stockApi.getWatchlist()
          : [];
        rawItems = (Array.isArray(watch) ? watch : []).filter(item => item?.favorite || !item?.autoAdded);
      } else {
        label = "驾驶舱计划";
        rawItems = typeof window !== "undefined" && window.localStorage
          ? readTrendPlans(window.localStorage).plans.filter(p => !p.archivedAt).map(p => ({
              code: p.candidate.security.code,
              name: p.candidate.security.name,
              secid: p.candidate.security.secid || inferSecid(p.candidate.security.code),
              assetType: p.candidate.security.assetType || "stock"
            }))
          : [];
      }
      const incoming = uniqueSecurities(rawItems, MAX_BASKET_SIZE);
      if (!incoming.length) {
        setBasketImportNotice(`${label}暂无可回测的 A 股标的`);
        return;
      }
      strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll();
      setStrategyUniverseLoading(false);
      setBasket(current => {
        const merged = uniqueSecurities([...current, ...incoming], MAX_BASKET_SIZE);
        const added = merged.length - current.length;
        setBasketImportNotice(
          added > 0
            ? `已从${label}导入 ${added} 只股票（共 ${merged.length} 只）`
            : `${label}中的 ${incoming.length} 只股票均已在篮子中`
        );
        return merged;
      });
      setBasketSource("manual");
      setStrategyUniverseMeta(null);
    } catch (reason) {
      setSearchError(userErrorText(reason, "导入股票篮子失败"));
    }
  };

  const toggleStrategy = (id: string) => {
    strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll();
    setStrategyUniverseLoading(false);
    setSelectedStrategyIds((current) => current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id]
    );
    setBasketSource("manual");
    setStrategyUniverseMeta(null);
    setStrategyUniverseError("");
  };

  const loadStrategyUniverse = async () => {
    if (strategyUniverseLoading || !selectedStrategyIds.length) return;
    const currentRequest = ++strategyUniverseRequestId.current;
    const requestedStrategyIds = [...selectedStrategyIds];
    const requestedMinimumVotes = Math.min(
      requestedStrategyIds.length,
      Math.max(1, minimumVotes)
    );
    setStrategyUniverseLoading(true);
    setStrategyUniverseError("");
    try {
      const report = await universeJobs.current.run(requestId => window.stockApi.scanStrategySignals({
        requestId,
        strategyIds: [],
        historyBars: 720,
        maxUniverse: 300,
        maxStocksPerStrategy: 200,
        minSamples: 120,
        minOutOfSampleSamples: 36,
        minIndependentSignalDays: 60,
        minWalkForwardFoldSamples: 10,
        walkForwardFolds: 4,
        refresh: false
      }));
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
        const missing = requestedStrategyIds.filter((id) =>
          !selectedGroups.some((group) => String(group.id || "") === id)
        );
        throw new Error(
          missing.length
            ? `所选策略未在本轮目录中返回：${missing.join("、")}`
            : "所选策略在本轮真实候选池中没有股票达到全部条件；系统不会放宽门槛凑数"
        );
      }
      if (currentRequest !== strategyUniverseRequestId.current) return;
      setBasket(securities);
      setBasketSource("strategy_current_matches");
      setStrategyUniverseMeta({
        generatedAt: typeof reportRecord.generatedAt === "string" && reportRecord.generatedAt ? reportRecord.generatedAt : new Date().toISOString(),
        matchedCount: candidates.length,
        loadedCount: securities.length,
        source,
        validationRange: reportRecord.dataRange || null,
        warning: typeof reportRecord.selectionBiasWarning === "string" ? reportRecord.selectionBiasWarning : ""
      });
      setSearchError("");
    } catch (reason) {
      if (currentRequest === strategyUniverseRequestId.current) {
        setStrategyUniverseError(userErrorText(reason));
      }
    } finally {
      if (currentRequest === strategyUniverseRequestId.current) {
        setStrategyUniverseLoading(false);
      }
    }
  };

  const execute = async () => {
    if (running) return;
    const fieldErrors = Object.fromEntries((Object.keys(ACCOUNT_FIELDS) as AccountField[]).map((key) => [key, validateAccountField(key, accountDraft[key])])) as Record<AccountField, string>;
    setAccountErrors(fieldErrors);
    const invalidField = (Object.keys(ACCOUNT_FIELDS) as AccountField[]).find((key) => fieldErrors[key]);
    if (invalidField) {
      setError(`请修正账户与执行假设：${ACCOUNT_FIELDS[invalidField].label}，${fieldErrors[invalidField]}`);
      if (accountPanelRef.current) {
        accountPanelRef.current.open = true;
        accountPanelRef.current.querySelector<HTMLInputElement>(`[name="${invalidField}"]`)?.focus();
      }
      return;
    }
    if (basket.length < 1) {
      setError("请至少添加 1 只股票后再回测");
      return;
    }
    if (!selectedStrategyIds.length) {
      setError("请至少选择 1 套策略");
      return;
    }
    const safeVotes = Math.min(selectedStrategyIds.length, Math.max(1, minimumVotes));
    const primaryStrategyId = selectedStrategyIds[0];
    if (!primaryStrategyId) {
      setError("请选择有效策略后再运行回测");
      return;
    }
    const currentRequest = ++requestId.current;
    const requestedSetup: RunSetup = {
      ...accountValues,
      strategyIds: [...selectedStrategyIds],
      minimumVotes: safeVotes,
      universe: basket.map((item) => item.code),
      universeSource: basketSource,
      lookbackBars
    };
    setRunning(true);
    setError("");
    try {
      const sameInitialStrategies = Array.isArray(initialStrategyContext?.strategyIds)
        && initialStrategyContext.strategyIds.length === selectedStrategyIds.length
        && initialStrategyContext.strategyIds.every(id => selectedStrategyIds.includes(id));
      const strategyContext = {
        source: (sameInitialStrategies ? initialStrategyContext?.source : undefined) || (selectedStrategyIds.length > 1 ? "optimized_portfolio" : "single_strategy"),
        strategyEngine: initialStrategyContext?.strategyEngine || "verified-signal-v2",
        strategyId: (sameInitialStrategies ? initialStrategyContext?.strategyId : undefined) || (selectedStrategyIds.length > 1 ? "custom_portfolio_vote" : primaryStrategyId),
        strategyName: (sameInitialStrategies ? initialStrategyContext?.strategyName : undefined) || (selectedStrategyIds.length > 1 ? "自定义多策略投票" : effectiveDefinitions.find((item) => item.id === primaryStrategyId)?.name || primaryStrategyId),
        ...(sameInitialStrategies && initialStrategyContext?.strategyVersion
          ? { strategyVersion: initialStrategyContext.strategyVersion }
          : {}),
        strategyIds: selectedStrategyIds,
        minimumVotes: safeVotes
      };
      const next = await backtestJobs.current.run(requestId => window.stockApi.runPortfolioBacktest({
        requestId,
        securities: basket,
        universe: basket.map((item) => item.code),
        strategyIds: selectedStrategyIds,
        minimumVotes: safeVotes,
        strategyContext,
        universeSource: basketSource,
        startingCapital,
        maxPositions: Math.min(maxPositions, basket.length),
        lookbackBars,
        commissionBps,
        slippageBps,
        benchmark: "000985",
        accountMode: "shared_cash",
        lotSize: 100
      }));
      if (requestId.current !== currentRequest) return;
      const completedResult = { ...next, uiRunSetup: requestedSetup };
      setResult(completedResult);
      onResult?.(completedResult);
    } catch (reason) {
      if (requestId.current === currentRequest) {
        setError(userErrorText(reason));
      }
    } finally {
      if (requestId.current === currentRequest) setRunning(false);
    }
  };

  const metrics = result?.metrics || {};
  const equityCurve = useMemo(() => normalizeEquityCurve(result), [result]);
  // Older results contain the actual capital in settings/metrics but have no UI snapshot.
  // Never use the editable draft as a fallback for a completed result.
  const resultStartingCapital = numberOrNull(
    result?.settings?.startingCapital,
    result?.account?.startingCapital,
    result?.metrics?.startingCapital,
    result?.startingCapital,
    result?.uiRunSetup?.startingCapital
  );
  const currentSetup: RunSetup = {
    ...accountValues,
    strategyIds: selectedStrategyIds,
    minimumVotes,
    universe: basket.map((item) => item.code),
    universeSource: basketSource,
    lookbackBars
  };
  const accountDraftInvalid = (Object.keys(ACCOUNT_FIELDS) as AccountField[]).some((key) => validateAccountField(key, accountDraft[key]));
  const uiRunSetup = result?.uiRunSetup;
  const resultSetupChanged = Boolean(uiRunSetup) && (accountDraftInvalid || (uiRunSetup ? setupSignature(currentSetup) !== setupSignature(uiRunSetup) : false));
  const contributions = useMemo(() => normalizeContributions(result), [result]);
  const trades = useMemo(() => normalizeTrades(result), [result]);
  const signalTimeline = useMemo(
    () => normalizeSignalTimeline(result, trades, effectiveDefinitions, basket),
    [result, trades, effectiveDefinitions, basket]
  );
  const signalDateGroups = useMemo(() => groupSignalTimeline(signalTimeline), [signalTimeline]);
  // keep-alive 隐藏的页面不渲染：交易明细表（无虚拟化，可达数百行）不随后台行情 tick 重建；
  // 组件实例和全部 state 都保留，切回来原样恢复。
  if (!active) return null;
  const signalTimelinePages = Math.max(1, Math.ceil(signalDateGroups.length / SIGNAL_DATES_PER_PAGE));
  const safeSignalTimelinePage = Math.min(signalTimelinePage, signalTimelinePages);
  const visibleSignalDateGroups = signalDateGroups.slice(
    (safeSignalTimelinePage - 1) * SIGNAL_DATES_PER_PAGE,
    safeSignalTimelinePage * SIGNAL_DATES_PER_PAGE
  );
  const validation = result?.validation || {};
  const benchmark = result?.benchmark || {};
  const rawUniverse = result?.universe;
  const universeList = Array.isArray(rawUniverse) ? rawUniverse : null;
  const universe: PortfolioUniverseInfo = Array.isArray(rawUniverse) ? {} : (rawUniverse || {});
  const resultUniverseSource = String(
    universe.selectionMode || result?.universeSource || result?.uiRunSetup?.universeSource || "manual"
  );
  const dataQuality = result?.dataQuality || {};
  const resultStrategyContext = result?.strategyContext || result?.strategy || {};
  const totalReturn = numberOrNull(metrics.totalReturnPercent, metrics.totalReturn);
  const annualizedReturn = numberOrNull(metrics.cagrPercent, metrics.annualizedReturnPercent, metrics.annualizedReturn);
  const maxDrawdown = numberOrNull(metrics.maxDrawdownPercent, metrics.maxDrawdown);
  const sharpe = numberOrNull(metrics.sharpeRatio, metrics.sharpe);
  const winRate = numberOrNull(metrics.winRatePercent, metrics.winRate);
  const tradeCount = numberOrNull(metrics.completedTrades, metrics.tradeCount, metrics.trades, trades.length);
  const benchmarkReturn = numberOrNull(
    metrics.benchmarkReturnPercent,
    benchmark.totalReturnPercent,
    benchmark.totalReturn,
    benchmark.returnPercent
  );
  const excessReturn = numberOrNull(
    metrics.excessReturnPercent,
    metrics.excessReturn,
    metrics.benchmarkExcessPercent,
    benchmark.cumulativeExcessReturnPercent,
    totalReturn !== null && benchmarkReturn !== null ? totalReturn - benchmarkReturn : null
  );
  const profitFactor = numberOrNull(metrics.profitFactor, metrics.payoffFactor);
  const endingCapital = numberOrNull(result?.account?.endingEquity, metrics.endingCapital, metrics.finalEquity, equityCurve.at(-1)?.equity);
  const usedSecurityCount = numberOrNull(
    universe.usedCount,
    universe.processed,
    metrics.securityCount,
    dataQuality.loadedStocks,
    Array.isArray(universe.usableCodes) ? universe.usableCodes.length : null,
    universeList ? universeList.length : null,
    contributions.length
  );
  const requestedSecurityCount = numberOrNull(
    universe.requestedCount,
    dataQuality.requestedStocks,
    Array.isArray(universe.requestedCodes) ? universe.requestedCodes.length : null,
    result?.uiRunSetup?.universe?.length
  );
  const failedSecurityCount = numberOrNull(
    universe.failedCount,
    Array.isArray(dataQuality.failedStocks) ? dataQuality.failedStocks.length : null
  );
  const rawResultStatus = String(result?.status || validation.status || "").toUpperCase();
  const insufficient = rawResultStatus.includes("INSUFFICIENT") ||
    String(validation.reason || "").includes("样本不足");
  const diagnosticPrefix = (requestedSecurityCount ?? basket.length) === 1 ? "单股诊断" : "组合诊断";
  const diagnosticLabel = validation.accepted === true
    ? `${diagnosticPrefix} · 样本外通过`
    : insufficient
      ? `${diagnosticPrefix} · 样本不足`
      : `${diagnosticPrefix} · 待复核`;
  const methodologyText = (() => {
    const methodology = result?.methodology;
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
  })();
  const validationReasonText = typeof validation.reason === "string" && validation.reason.trim()
    ? validation.reason.trim()
    : Array.isArray(validation.reasons)
      ? validation.reasons.filter((item: unknown): item is string => typeof item === "string" && Boolean(item.trim())).join("；")
      : "";

  const renderAccountField = (key: AccountField, hint: string, label: string = ACCOUNT_FIELDS[key].label) => (
    <label>
      <span>{label}</span>
      <input
        name={key}
        type="text"
        inputMode={ACCOUNT_FIELDS[key].integer ? "numeric" : "decimal"}
        value={accountDraft[key]}
        aria-invalid={Boolean(accountErrors[key])}
        aria-describedby={`pbt-${key}-hint${accountErrors[key] ? ` pbt-${key}-error` : ""}`}
        onChange={(event) => {
          const value = event.target.value;
          setAccountDraft((current) => ({ ...current, [key]: value }));
          setAccountErrors((current) => ({ ...current, [key]: "" }));
        }}
        onBlur={() => setAccountErrors((current) => ({ ...current, [key]: validateAccountField(key, accountDraft[key]) }))}
      />
      <small id={`pbt-${key}-hint`}>{hint}</small>
      {accountErrors[key] && <small id={`pbt-${key}-error`} className="pbt-field-error" role="alert">{accountErrors[key]}</small>}
    </label>
  );

  return (
    <div className="portfolio-backtest-view">
      <header className="hub-toolbar pbt-page-head">
        <p>先选策略生成股票池，再选单只、部分或全部股票，共用一笔资金回放最近半年的信号、成交和收益。</p>
        <div className="hub-toolbar-actions pbt-head-actions">
          {onBack && <button className="secondary-btn" onClick={onBack}><ArrowLeft size={16} />{backLabel}</button>}
          {running && <button className="secondary-btn" onClick={() => { requestId.current += 1; void backtestJobs.current.cancelAll(); setRunning(false); }}>取消回测</button>}
          <button className="primary-btn" disabled={running} onClick={execute}>
            {running ? <LoaderCircle className="spin" size={17} /> : <Play size={17} />}
            {running ? "策略回放中" : "执行策略回测"}
          </button>
        </div>
      </header>

      <details className="pbt-workspace-method">
        <summary>回测口径与流程<span>共享资金账户 · 最近半年 · {basket.length} 只股票</span></summary>
      <div className="pbt-account-disclosure">
        <WalletCards size={20} />
        <div>
          <b>共享资金账户口径</b>
          <p>股票共用起始资金。佣金按实际成交额逐边收取（每笔最低 5 元），滑点逐边计入。模型按固定情景计入卖出印花税 5 bps、双边过户费各 0.1 bps。</p>
        </div>
      </div>

      <div className="pbt-flow-strip" aria-label="回测流程">
        <span className="active"><b>1</b>选择策略逻辑</span>
        <i>→</i>
        <span className={basketSource === "strategy_current_matches" ? "active" : ""}><b>2</b>生成策略股票池</span>
        <i>→</i>
        <span><b>3</b>单只 / 部分 / 全部</span>
        <i>→</i>
        <span><b>4</b>最近半年逐日回放</span>
      </div>
      </details>

      <div className="pbt-workspace">
      <aside className="pbt-workspace-config" aria-label="回测配置">
      <section className="pbt-setup-grid">
        <div className="panel pbt-config-panel">
          <div className="pbt-panel-title">
            <Layers3 size={18} />
            <div><b>策略投票</b><small>多选策略，并设置同股同日最低命中票数</small></div>
            <em>{selectedStrategyIds.length} 已选</em>
          </div>
          {initialStrategyContext?.strategyName && (
            <div className="pbt-upstream-context">
              <CheckCircle2 size={16} />
              <span><b>已预载：{initialStrategyContext.strategyName}</b><small>{initialStrategyContext.strategyVersion || "verified-signal-v2"}</small></span>
            </div>
          )}
          {definitionLoading && <div className="pbt-inline-state"><LoaderCircle className="spin" size={17} />加载策略定义</div>}
          {definitionError && <div className="pbt-inline-state warning"><CircleAlert size={17} />{definitionError}</div>}
          {effectiveDefinitions.length > 0 && (
            <div className="pbt-quick-pills" role="group" aria-label="策略快捷选择">
              {featuredStrategyIds.length > 0 && (
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={strategyUniverseLoading || (featuredStrategyIds.length === selectedStrategyIds.length && featuredStrategyIds.every(id => selectedStrategyIds.includes(id)))}
                  onClick={() => applyQuickStrategies(featuredStrategyIds)}
                >
                  精选 {featuredStrategyIds.length} 套
                </button>
              )}
              {activeStrategyIds.length > 0 && (
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={strategyUniverseLoading || (activeStrategyIds.length === selectedStrategyIds.length && activeStrategyIds.every(id => selectedStrategyIds.includes(id)))}
                  onClick={() => applyQuickStrategies(activeStrategyIds)}
                >
                  全选在用 ({activeStrategyIds.length})
                </button>
              )}
              <button
                type="button"
                className="secondary-btn"
                disabled={strategyUniverseLoading || selectedStrategyIds.length === 0}
                onClick={() => applyQuickStrategies([])}
              >
                清空重选
              </button>
            </div>
          )}
          <div className="pbt-strategy-grid">
            {effectiveDefinitions.map((strategy) => {
              const selected = selectedStrategyIds.includes(strategy.id);
              return (
                <button key={strategy.id} className={selected ? "selected" : ""} disabled={strategyUniverseLoading} onClick={() => toggleStrategy(strategy.id)}>
                  <span>{selected ? "✓" : "+"}</span>
                  <div><b>{strategy.name}</b><small>{strategy.detail}</small></div>
                  <em className={strategy.publicationAccepted === true ? "passed" : strategy.publicationAccepted === false ? "review" : ""}>
                    {strategy.type === "composite" ? "组合" : "基础"}
                  </em>
                </button>
              );
            })}
          </div>
          <label className="pbt-vote-setting">
            <span>最低同时命中 <b>{minimumVotes} / {Math.max(1, selectedStrategyIds.length)} 票</b></span>
            <input
              type="range"
              min="1"
              max={Math.max(1, selectedStrategyIds.length)}
              value={Math.min(minimumVotes, Math.max(1, selectedStrategyIds.length))}
              onChange={(event) => {
                strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll();
                setStrategyUniverseLoading(false);
                setMinimumVotes(Number(event.target.value));
                setBasketSource("manual");
                setStrategyUniverseMeta(null);
              }}
              disabled={!selectedStrategyIds.length || strategyUniverseLoading}
            />
            <small>票数越高，信号更少且更严格；组合回测不会自动放宽门槛凑交易。</small>
          </label>
          <div className="pbt-strategy-universe-action">
            {strategyUniverseLoading && <button className="secondary-btn" onClick={() => { strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll(); setStrategyUniverseLoading(false); }}>取消选股</button>}
            <button
              className="primary-btn"
              disabled={!selectedStrategyIds.length || strategyUniverseLoading}
              onClick={loadStrategyUniverse}
            >
              {strategyUniverseLoading ? <LoaderCircle className="spin" size={16} /> : <Target size={16} />}
              {strategyUniverseLoading ? "正在复核策略股票池" : "按所选策略生成股票池"}
            </button>
            <small>只采用策略选股页已经通过发布复核且本轮真实命中的股票；不会为了产生回测交易而降低门槛。</small>
          </div>
          {strategyUniverseError && (
            <div className="pbt-inline-state warning"><CircleAlert size={17} />{strategyUniverseError}</div>
          )}
        </div>

        <div className="panel pbt-basket-panel">
          <div className="pbt-panel-title">
            <Users size={18} />
            <div>
              <b>{basketSource === "strategy_current_matches" ? "策略对应股票" : "自定义验证股票"}</b>
              <small>策略池可保留单只、部分或全部；手工搜索仅作补充验证，最多 {MAX_BASKET_SIZE} 只</small>
            </div>
            <em>{basket.length} / {MAX_BASKET_SIZE}</em>
          </div>
          {strategyUniverseMeta && (
            <div className="pbt-universe-evidence">
              <CheckCircle2 size={16} />
              <div>
                <b>{strategyUniverseMeta.source} · 命中 {strategyUniverseMeta.matchedCount || basket.length} 只，已带入 {strategyUniverseMeta.loadedCount || basket.length} 只</b>
                {strategyUniverseMeta.generatedAt && <small>
                  生成于 {new Date(strategyUniverseMeta.generatedAt).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })}；执行后按历史信号日重新判断，不用今天的分数代替历史分数。
                </small>}
              </div>
            </div>
          )}
          <div className="pbt-quick-pills" role="group" aria-label="一键导入股票篮子">
            <button type="button" className="secondary-btn" onClick={() => void importBasketFrom("holdings")}>导入持仓</button>
            <button type="button" className="secondary-btn" onClick={() => void importBasketFrom("favorites")}>导入自选监控</button>
            <button type="button" className="secondary-btn" onClick={() => void importBasketFrom("plans")}>导入驾驶舱计划</button>
          </div>
          {basketImportNotice && <small className="pbt-import-notice" role="status">{basketImportNotice}</small>}
          <div className={`pbt-stock-search ${searchError ? "invalid" : ""}`}>
            <Search size={16} />
            <input
              value={searchText}
              onChange={(event) => {
                searchGeneration.current += 1;
                setRawSuggestions([]);
                setSearching(false);
                setSearchText(event.target.value);
                setSearchError("");
                setSuggestionsOpen(true);
              }}
              onCompositionStart={() => { searchGeneration.current += 1; setSearchComposing(true); setRawSuggestions([]); setSuggestionsOpen(false); setSearching(false); }}
              onCompositionEnd={() => setSearchComposing(false)}
              onKeyDown={(event) => { if (event.key === "Enter" && (searchComposing || event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }}
              onFocus={() => setSuggestionsOpen(Boolean(suggestions.length))}
              onBlur={() => window.setTimeout(() => setSuggestionsOpen(false), 150)}
              placeholder="输入股票名称或6位代码添加"
              autoComplete="off"
            />
            {searching && <LoaderCircle className="spin" size={15} />}
            {suggestionsOpen && !searchComposing && suggestionQuery === searchText.trim() && suggestions.length > 0 && (
              <div className="pbt-stock-suggestions">
                {suggestions.map((item) => (
                  <button type="button" key={`${item.code}-${item.secid}`} onMouseDown={(event) => event.preventDefault()} onClick={() => addSecurity(item)}>
                    <span><b>{item.name}</b><small>{item.code}</small></span>
                    <em>{item.marketName || item.thscode?.split(".")[1] || "A股"}</em>
                  </button>
                ))}
              </div>
            )}
          </div>
          {searchError && <small className="pbt-field-error">{searchError}</small>}
          <div className="pbt-basket-actions">
            <span>当前篮子</span>
            <button disabled={!basket.length} onClick={() => { strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll(); setStrategyUniverseLoading(false); setBasket([]); setBasketSource("manual"); setStrategyUniverseMeta(null); }}><Trash2 size={14} />清空</button>
          </div>
          <div className="pbt-basket-chips">
            {basket.map((item) => (
              <span key={item.code}>
                <b>{item.name}</b><small>{item.code}</small>
                <button aria-label={`删除${item.name}`} onClick={() => { strategyUniverseRequestId.current += 1; void universeJobs.current.cancelAll(); setStrategyUniverseLoading(false); setBasketSource("manual"); setStrategyUniverseMeta(null); setBasket((current) => current.filter((row) => row.code !== item.code)); }}><X size={13} /></button>
              </span>
            ))}
            {!basket.length && <div className="pbt-empty-basket"><Database size={23} /><span>先选择策略并生成对应股票池，也可以手工添加单只股票作补充验证</span></div>}
          </div>
        </div>
      </section>

      <details className="panel pbt-account-panel" ref={accountPanelRef}>
        <summary className="pbt-panel-title">
          <WalletCards size={18} />
          <div><b>账户与执行假设</b><small>参数会保存在本机，下次继续沿用</small></div>
        </summary>
        <div className="pbt-account-fields">
          {renderAccountField("startingCapital", validateAccountField("startingCapital", accountDraft.startingCapital) ? ACCOUNT_FIELDS.startingCapital.hint : formatMoney(startingCapital))}
          <div className="pbt-capital-presets" role="group" aria-label="起始资金快捷档位">
            {([
              ["100000", "10万"],
              ["300000", "30万"],
              ["500000", "50万"],
              ["1000000", "100万"]
            ] as const).map(([amount, label]) => (
              <button
                key={amount}
                type="button"
                className={`secondary-btn${accountDraft.startingCapital === amount ? " active" : ""}`}
                aria-pressed={accountDraft.startingCapital === amount}
                onClick={() => {
                  setAccountDraft(current => ({ ...current, startingCapital: amount }));
                  setAccountErrors(current => ({ ...current, startingCapital: "" }));
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {renderAccountField("maxPositions", "1 至 20 只；实际不超过篮子股票数")}
          <label><span>历史窗口（日线）</span><input type="number" value={lookbackBars} readOnly aria-label="固定最近半年120个交易日" /><small>固定 120 根，约半年</small></label>
          {renderAccountField("commissionBps", "0 至 60 bps，每边最低佣金 5 元", "佣金（bps/边）")}
          {renderAccountField("slippageBps", "0 至 60 bps；与佣金分别计算", "滑点（bps/边）")}
        </div>
      </details>
      </aside>

      <section className="pbt-workspace-result" aria-label="回测结果">
      {error && <div className="pbt-error-state"><ShieldAlert size={20} /><div><b>策略回测未完成</b><p>{error}</p></div><button onClick={execute}>重试</button></div>}
      {running && (
        <div className="panel pbt-running-state">
          <LoaderCircle className="spin" size={30} />
          <div><b>正在回放最近半年策略信号</b><p>历史数据、策略信号和逐日资金撮合在后台运行；可正常切换其他页面，返回后查看结果。</p></div>
        </div>
      )}

      {!result && !running && !error && (
        <div className="panel pbt-ready-state">
          <BarChart3 size={30} />
          <div><b>配置完成后执行策略回测</b><p>结果将展示账户权益、每个信号日期命中的股票、成交状态和交易明细。</p></div>
        </div>
      )}

      {result && !running && (
        <section className="pbt-results">
          <div className="pbt-result-head">
            <div>
              <span>PORTFOLIO RESULT</span>
              <h2>共享账户回测结果</h2>
              <p>
                {resultStrategyContext.strategyName || `${result?.uiRunSetup?.strategyIds?.length ?? result?.strategyIds?.length ?? "--"} 策略投票`}
                {resultStrategyContext.minimumVotes || result?.uiRunSetup?.minimumVotes ? ` · 至少 ${resultStrategyContext.minimumVotes || result?.uiRunSetup?.minimumVotes} 票` : ""}
                {result?.generatedAt ? ` · ${new Date(result.generatedAt).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })}` : ""}
              </p>
            </div>
            <span className={`pbt-validation-badge ${validation.accepted === false ? "blocked" : "neutral"}`}>
              {diagnosticLabel}
            </span>
          </div>

          {universe?.pointInTime !== true && <div className="pbt-configuration-changed" role="note">历史股票池按当前篮子构建，存在幸存者偏差。历史 ST 身份缺失时标记未知。本页收益仅描述选定样本。</div>}
          {dataQuality.historicalDataQuality && <div className="pbt-configuration-changed" role="note">回放日线质量 · 无效 {dataQuality.historicalDataQuality.invalidRows ?? 0} 行 · 重复日期 {dataQuality.historicalDataQuality.duplicateDates ?? 0} 行 · 历史 ST 身份未知 {dataQuality.historicalDataQuality.unknownStRows ?? 0} 行。</div>}
          {resultSetupChanged && <div className="pbt-configuration-changed" role="status">配置已变更，需重新回测。以下结果仍对应上次运行参数，起始资金 {formatMoney(resultStartingCapital)}。</div>}
          {!result.uiRunSetup && <div className="pbt-configuration-changed" role="status">此旧结果未保存完整运行配置；调整配置后需重新回测。权益曲线沿用结果中保存的资金信息。</div>}

          {Array.isArray(result.holdings) && result.holdings.length > 0 && <div className="pbt-configuration-changed" role="status">期末仍有 {result.holdings.length} 只未退出持仓，已占用资金和席位并计入权益；完成交易与胜率仅统计已退出部分。未实现盈亏未扣未来卖出成本。</div>}
          {metrics.valuationComplete === false && <div className="pbt-configuration-changed" role="alert">部分持仓行情或价格基准待核，已冻结最后可靠估值；当前权益证据不完整。</div>}
          <div className="pbt-result-metrics">
            <ResultMetric label="账户总收益" value={formatPercent(totalReturn)} tone={toneFor(totalReturn)} detail={endingCapital === null ? undefined : `期末 ${formatMoney(endingCapital)}`} />
            <ResultMetric label="年化收益" value={formatPercent(annualizedReturn)} tone={toneFor(annualizedReturn)} />
            <ResultMetric label="最大回撤" value={formatPercent(maxDrawdown)} tone={maxDrawdown !== null && maxDrawdown < -15 ? "warning" : ""} />
            <ResultMetric label="Sharpe" value={formatNumber(sharpe)} detail="账户日收益年化" />
            <ResultMetric label="交易胜率" value={formatUnsignedPercent(winRate, 1)} />
            <ResultMetric label="完成交易" value={tradeCount === null ? "--" : `${Math.round(tradeCount)} 笔`} />
            <ResultMetric label="基准超额" value={formatPercent(excessReturn)} tone={toneFor(excessReturn)} detail={benchmark.name || "中证全指"} />
            <ResultMetric
              label="Profit Factor"
              value={metrics?.profitFactorInfinite === true ? "∞" : formatNumber(profitFactor)}
              detail={metrics?.profitFactorInfinite === true ? "总盈利 / 总亏损（无亏损交易）" : "总盈利 / 总亏损"}
            />
            <ResultMetric label="实际股票覆盖" value={`${usedSecurityCount ?? "--"} / ${requestedSecurityCount ?? basket.length}`} detail={failedSecurityCount ? `失败 ${failedSecurityCount}` : undefined} />
          </div>

          {validationReasonText && (
            <div className={`pbt-validation-note ${validation.accepted === false ? "blocked" : ""}`}>
              {validation.accepted === false ? <ShieldAlert size={18} /> : <CheckCircle2 size={18} />}
              <div><b>组合诊断结论</b><p>{validationReasonText}</p></div>
            </div>
          )}

          {Array.isArray(result.holdings) && result.holdings.length > 0 && <div className="panel pbt-table-panel"><h3>期末未退出持仓</h3><div className="pbt-table-scroll"><table><thead><tr><th scope="col">股票</th><th scope="col">入场日</th><th scope="col">股数</th><th scope="col">估值日期</th><th scope="col">市值</th><th scope="col">未实现盈亏</th></tr></thead><tbody>{result.holdings.map((holding: PortfolioHoldingRow) => <tr key={holding.sampleId}><th scope="row">{holding.name} {holding.code}</th><td>{holding.entryDate}</td><td>{holding.shares}</td><td>{holding.markDate}{holding.valuationComplete === false ? "（待核）" : ""}</td><td>{formatMoney(holding.marketValue)}</td><td>{formatMoney(holding.unrealizedPnl)}</td></tr>)}</tbody></table></div></div>}
          <div className="panel pbt-equity-panel">
            <div className="pbt-panel-title">
              <TrendingUp size={18} />
              <div><b>账户权益曲线</b><small>本次运行起始资金 {formatMoney(resultStartingCapital)} · 包含空仓现金、并发持仓、整手约束和逐笔成本</small></div>
            </div>
            {resultStartingCapital === null && <p className="pbt-configuration-changed">旧结果未保存起始资金，曲线仅显示实际权益；重新回测后可恢复资金基准线。</p>}
            <EquityCurve points={equityCurve} startingCapital={resultStartingCapital} />
          </div>

          <div className="panel pbt-table-panel pbt-signal-panel">
            <div className="pbt-panel-title">
              <CalendarDays size={18} />
              <div>
                <b>策略信号时间表</b>
                <small>列出测试范围内、在各历史信号日命中所选策略的股票，以及次日是否实际成交</small>
              </div>
              <em>{signalDateGroups.length} 个日期 · {signalTimeline.length} 条信号</em>
              <button
                className="pbt-signal-toggle"
                onClick={() => setSignalTimelineExpanded((current) => !current)}
                aria-expanded={signalTimelineExpanded}
                aria-label={signalTimelineExpanded ? "收起策略信号时间表" : "展开策略信号时间表"}
              >
                {signalTimelineExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                {signalTimelineExpanded ? "收起" : "展开"}
              </button>
            </div>
            {signalTimelineExpanded && (
              <div className="pbt-signal-timeline">
                {signalTimeline.some((row) => row.inferred) && (
                  <div className="pbt-signal-fallback-note">
                    <CircleAlert size={15} />
                    <span>当前结果只提供了成交记录，时间表已还原已成交信号；升级后的接口会同时列出全部未成交信号及原因。</span>
                  </div>
                )}
                {visibleSignalDateGroups.map((group) => {
                  const executedCount = group.rows.filter((row) => row.executed).length;
                  const pendingCount = group.rows.filter((row) => row.pending).length;
                  return (
                    <section className="pbt-signal-day" key={group.date}>
                      <header>
                        <time dateTime={group.date}>{group.date}</time>
                        <span>{group.rows.length} 条命中 · {executedCount} 条成交{pendingCount ? ` · ${pendingCount} 条待观察` : ""}</span>
                      </header>
                      <div className="pbt-signal-rows">
                        {group.rows.map((row, index) => (
                          <div className="pbt-signal-row" key={`${group.date}-${row.code}-${row.id}-${index}`}>
                            <span className="pbt-signal-stock">
                              <b>{row.name}</b>
                              <small>{row.code || "--"}</small>
                            </span>
                            <span className="pbt-signal-strategies" title={row.strategies.join(" / ")}>
                              <b>{row.strategies.slice(0, 3).join(" / ") || "策略投票"}</b>
                              <small>{row.strategies.length > 3 ? `另有 ${row.strategies.length - 3} 项策略命中` : "当日收盘产生信号"}</small>
                            </span>
                            <span className={`pbt-signal-status ${row.executed ? "executed" : row.pending ? "pending" : "rejected"}`}>
                              <b>{row.statusLabel}</b>
                              <small>{row.entryDate && (row.executed || row.pending) ? `实际入场 ${row.entryDate} · ${row.reason}` : row.reason}</small>
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  );
                })}
                {!signalTimeline.length && (
                  <div className="pbt-table-empty">最近半年内没有股票命中当前策略组合</div>
                )}
                {signalDateGroups.length > SIGNAL_DATES_PER_PAGE && (
                  <nav className="pbt-signal-pagination" aria-label="策略信号日期分页">
                    <button
                      onClick={() => setSignalTimelinePage(Math.max(1, safeSignalTimelinePage - 1))}
                      disabled={safeSignalTimelinePage <= 1}
                      aria-label="上一页信号日期"
                    ><ChevronLeft size={15} />上一页</button>
                    <span>第 {safeSignalTimelinePage} / {signalTimelinePages} 页，每页 {SIGNAL_DATES_PER_PAGE} 个日期</span>
                    <button
                      onClick={() => setSignalTimelinePage(Math.min(signalTimelinePages, safeSignalTimelinePage + 1))}
                      disabled={safeSignalTimelinePage >= signalTimelinePages}
                      aria-label="下一页信号日期"
                    >下一页<ChevronRight size={15} /></button>
                  </nav>
                )}
              </div>
            )}
          </div>

          <div className="panel pbt-table-panel">
            <div className="pbt-panel-title">
              <Users size={18} />
              <div><b>每股账户贡献</b><small>贡献是该股票已结算盈亏占起始资金比例，不是单股独立回测收益</small></div>
              <em>{contributions.length} 只</em>
            </div>
            {(() => {
              const pageSize = 100;
              const totalPages = Math.max(1, Math.ceil(contributions.length / pageSize));
              const safePage = Math.min(contributionPage, totalPages);
              const visibleContributions = contributions.slice((safePage - 1) * pageSize, safePage * pageSize);
              return (
                <>
                  <div className="pbt-semantic-table-scroll" tabIndex={0} role="region" aria-label="每股账户贡献，可横向滚动">
                    <table className="pbt-data-table pbt-contribution-table pbt-semantic-table">
                      <caption>每股账户贡献：已结算盈亏及其占本次起始资金比例</caption>
                      <thead><tr className="pbt-tr pbt-th"><th scope="col">股票</th><th scope="col">账户盈亏</th><th scope="col">贡献</th><th scope="col">自身收益</th><th scope="col">交易数</th><th scope="col">胜率</th></tr></thead>
                      <tbody>
                        {visibleContributions.map((row) => (
                          <tr className="pbt-tr" key={row.code}>
                            <th scope="row"><button className="pbt-security-action" onClick={() => onOpenSecurity?.({ code: row.code, name: row.name, secid: "" })} disabled={!onOpenSecurity} aria-label={`查看${row.name}（${row.code}）`}><b>{row.name}</b><small>{row.code}</small></button></th>
                            <td className={toneFor(row.pnl)}>{formatMoney(row.pnl)}</td>
                            <td className={toneFor(row.contributionPercent)}>{formatPercent(row.contributionPercent)}</td>
                            <td className={toneFor(row.returnPercent)}>{formatPercent(row.returnPercent)}</td>
                            <td>{row.tradeCount === null ? "--" : Math.round(row.tradeCount)}</td>
                            <td>{formatUnsignedPercent(row.winRatePercent, 1)}</td>
                          </tr>
                        ))}
                        {!contributions.length && <tr><td colSpan={6} className="pbt-table-empty">接口未返回每股贡献明细</td></tr>}
                      </tbody>
                    </table>
                  </div>
                  {totalPages > 1 && (
                    <nav className="pbt-signal-pager" aria-label="每股账户贡献分页">
                      <button
                        type="button"
                        onClick={() => setContributionPage(Math.max(1, safePage - 1))}
                        disabled={safePage <= 1}
                        aria-label="上一页每股贡献"
                      ><ChevronLeft size={15} />上一页</button>
                      <span>第 {safePage} / {totalPages} 页，每页 {pageSize} 只</span>
                      <button
                        type="button"
                        onClick={() => setContributionPage(Math.min(totalPages, safePage + 1))}
                        disabled={safePage >= totalPages}
                        aria-label="下一页每股贡献"
                      >下一页<ChevronRight size={15} /></button>
                    </nav>
                  )}
                </>
              );
            })()}
          </div>

          <div className="panel pbt-table-panel">
            <div className="pbt-panel-title">
              <Activity size={18} />
              <div><b>账户交易明细</b><small>按实际入场顺序记录；同时信号会受可用现金和最大持仓数限制</small></div>
              <em>{trades.length} 笔</em>
            </div>
            {(() => {
              const pageSize = 100;
              const totalPages = Math.max(1, Math.ceil(trades.length / pageSize));
              const safePage = Math.min(tradePage, totalPages);
              const visibleTrades = trades.slice((safePage - 1) * pageSize, safePage * pageSize);
              return (
                <>
                  <div className="pbt-trade-scroll" tabIndex={0} role="region" aria-label="账户交易明细，可横向滚动">
                    <table className="pbt-data-table pbt-trade-table pbt-semantic-table">
                      <caption>账户交易明细：实际入场与退出、价格、数量、盈亏及原因</caption>
                      <thead><tr className="pbt-tr pbt-th"><th scope="col">股票</th><th scope="col">入场 / 退出</th><th scope="col">入场 / 退出价格</th><th scope="col">股数</th><th scope="col">盈亏 / 收益率</th><th scope="col">策略 / 原因</th></tr></thead>
                      <tbody>
                        {visibleTrades.map((trade) => (
                          <tr className="pbt-tr" key={trade.id}>
                            <th scope="row"><b>{trade.name}</b><small>{trade.code}</small></th>
                            <td><b>{trade.entryDate || "--"}</b><small>{trade.exitDate || "--"}</small></td>
                            <td><b>{formatNumber(trade.entryPrice)}</b><small>→ {formatNumber(trade.exitPrice)}</small></td>
                            <td>{trade.shares === null ? "--" : Math.round(trade.shares)}</td>
                            <td className={toneFor(trade.pnl)}><b>{formatMoney(trade.pnl)}</b><small>{formatPercent(trade.pnlPercent)}</small></td>
                            <td><b>{trade.strategies.slice(0, 2).join(" / ") || "策略投票"}</b><small>{trade.exitReason}</small></td>
                          </tr>
                        ))}
                        {!trades.length && <tr><td colSpan={6} className="pbt-table-empty">没有满足资金、票数与可成交条件的交易</td></tr>}
                      </tbody>
                    </table>
                  </div>
                  {totalPages > 1 && (
                    <nav className="pbt-signal-pager" aria-label="账户交易明细分页">
                      <button
                        type="button"
                        onClick={() => setTradePage(Math.max(1, safePage - 1))}
                        disabled={safePage <= 1}
                        aria-label="上一页交易明细"
                      ><ChevronLeft size={15} />上一页</button>
                      <span>第 {safePage} / {totalPages} 页，每页 {pageSize} 笔</span>
                      <button
                        type="button"
                        onClick={() => setTradePage(Math.min(totalPages, safePage + 1))}
                        disabled={safePage >= totalPages}
                        aria-label="下一页交易明细"
                      >下一页<ChevronRight size={15} /></button>
                    </nav>
                  )}
                </>
              );
            })()}
          </div>

          <div className="pbt-method-note">
            <CircleAlert size={16} />
            <span>
              {resultUniverseSource === "strategy_current_matches"
                ? "股票范围由所选策略本轮命中生成，不是手工先选股；但当前命中池仍不是完整的历史时点全市场成分，因此保留幸存者偏差提示。"
                : "手选股票篮子存在选择与幸存者偏差，本页结果只用于组合诊断，不能证明策略对全市场有效。"}
              {methodologyText}
            </span>
          </div>
        </section>
      )}
      </section>
      </div>
    </div>
  );
}
