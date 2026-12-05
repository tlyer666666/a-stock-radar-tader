import type { StockApi } from "../shared/ipc-contract";
import { inferSecid } from "../domain/securityIdentifiers";
import type { EtfItem } from "../features/etf/etfTypes";
import type { LimitSealRecord, LimitSealTick } from "../features/dashboard/limitSealModel";
import type { BatchQuote, BatchQuoteRequest } from "../domain/batchQuoteTypes";
import {
  previewShanghaiDate,
  previewTradingDates,
  previewSecurities,
  resolveSecurity,
  previewState
} from "./shared";

export type PreviewMarketApi = Pick<
  StockApi,
  | "search"
  | "analyze"
  | "getQuoteSnapshot"
  | "getDataFederation"
  | "getMarketSourceHealth"
  | "getChart"
  | "discoverLimitUps"
  | "getLimitUpPoolSnapshot"
  | "getPreviousLimitUpFailedBoardSnapshot"
  | "discoverRecentLimitUps"
  | "getLimitUpSectorBoard"
  | "getSectorStrengthBoard"
  | "searchSectors"
  | "getConceptChain"
  | "getSectorCatalog"
  | "getSectorClassifications"
  | "getSectorDetail"
  | "cancelSectorRequest"
  | "getLimitEcology"
  | "getConvertibleBonds"
  | "getEtfMarket"
  | "getIndexBoard"
  | "getMarketAnomalies"
  | "getStockTape"
  | "getStockPeers"
  | "getDayBigTrades"
  | "getHotSectorBoards"
  | "getHotStocks"
  | "getMarketBreadth"
  | "getMarketFundFlow"
  | "subscribeIndexStream"
  | "onIndexTick"
  | "subscribeLimitSeals"
  | "onLimitSealTick"
  | "getBatchQuotes"
  | "getSectorQuotes"
  | "analyzeSector"
  | "getProfessionalReview"
>;

const previewIndexLatest = [
  ["000001", 3513.26, -0.99], ["399001", 10312.64, -1.06], ["399006", 2244.32, -1.52], ["000688", 1207.69, -3.39], ["899050", 783.12, 1.32],
  ["000300", 3926.95, -0.93], ["000016", 2750.84, 0.35], ["000905", 6038.28, -1.21], ["000852", 5751.04, -0.83], ["932000", 2447.36, 0.09]
].map(([code, latest, pct]) => ({ code: String(code), latest: Number(latest), preClose: Number(latest) / (1 + Number(pct) / 100) }));
const previewIndexListeners = new Set<(tick: { at: string; atMs: number; quotes: Array<{ code: string; latest: number; change: number; changePct: number }> }) => void>();
let previewIndexTimer: ReturnType<typeof setInterval> | null = null;

type PreviewSealState = { lots: number; limitUp: number; status: LimitSealRecord["status"]; history: NonNullable<LimitSealRecord["history"]> };
const previewSealOwners = new Map<string, string[]>();
const previewSealListeners = new Set<(tick: LimitSealTick) => void>();
const previewSealStates = new Map<string, PreviewSealState>();
let previewSealTimer: ReturnType<typeof setInterval> | null = null;
const previewSealState = (code: string): PreviewSealState => {
  let state = previewSealStates.get(code);
  if (!state) {
    const seed = Number(code.slice(-3)) || 1;
    const limitUp = Math.round((8 + (seed % 40)) * 1.1 * 100) / 100;
    const broken = previewSealStates.size === 2;
    const lots = 20000 + (seed % 9) * 15000;
    const start = Date.now() - 9 * 60_000;
    const history = Array.from({ length: 10 }, (_, index) => ({ t: start + index * 60_000, amount: Math.round(lots * (0.6 + index * 0.05)) * 100 * limitUp, status: "sealed" as const }));
    state = { lots, limitUp, status: broken ? "broken" : "sealed", history };
    previewSealStates.set(code, state);
  }
  return state;
};
const previewSealRecord = (code: string, state: PreviewSealState, { includeQuote = true } = {}): LimitSealRecord => {
  const sealed = state.status === "sealed";
  const amount = sealed ? state.lots * 100 * state.limitUp : null;
  const peak = Math.max(...state.history.map(point => point.amount ?? 0));
  const ago = state.history.at(-2)?.amount ?? null;
  return {
    code, name: previewSecurities.find(item => item.code === code)?.name || code,
    latest: includeQuote ? (sealed ? state.limitUp : Math.round(state.limitUp * 0.965 * 100) / 100) : null,
    changePct: includeQuote ? (sealed ? 10 : 6.15) : null,
    high: state.limitUp,
    limitUp: state.limitUp, limitDown: Math.round(state.limitUp / 1.1 * 0.9 * 100) / 100, floatMarketCap: 4.2e9,
    status: state.status, statusLabel: sealed ? "封死涨停" : "炸板",
    sealLots: sealed ? state.lots : null, sealAmount: amount, sealFloatRatio: amount === null ? null : amount / 4.2e9,
    peakAmount: peak || null, fromPeakPct: amount !== null && peak > 0 ? ((amount - peak) / peak) * 100 : null,
    change1mAmount: amount !== null && ago ? amount - ago : null, change1mPct: amount !== null && ago ? ((amount - ago) / ago) * 100 : null,
    bids: sealed ? [{ price: state.limitUp, volumeLots: state.lots }, { price: state.limitUp - 0.01, volumeLots: 1820 }, { price: state.limitUp - 0.02, volumeLots: 640 }, { price: state.limitUp - 0.03, volumeLots: 310 }, { price: state.limitUp - 0.04, volumeLots: 205 }]
      : [{ price: state.limitUp * 0.965 - 0.01, volumeLots: 420 }, { price: state.limitUp * 0.965 - 0.02, volumeLots: 380 }],
    asks: sealed ? [] : [{ price: state.limitUp * 0.965, volumeLots: 260 }, { price: state.limitUp * 0.965 + 0.01, volumeLots: 510 }],
    source: "预览演示（桌面版：同花顺涨停池封单 + 腾讯实时五档）",
    quoteAt: new Date().toISOString(), quoteDate: previewShanghaiDate()
  };
};

const buildPreviewHistory = (security: Security, length = 260) => {
  const seed = Number(security.code.slice(-3)) || 519;
  const base = 30 + (seed % 120);
  return Array.from({ length }, (_, index) => {
    const drift = index * 0.045;
    const wave = Math.sin((index + seed) / 8) * 2.4 + Math.cos((index + seed) / 17) * 1.3;
    const eventBoost = index === length - 9 ? base * 0.1 : index > length - 9 ? base * 0.1 : 0;
    const close = Math.max(1, base + drift + wave + eventBoost);
    const open = close * (1 + Math.sin(index + seed) * 0.004);
    const high = Math.max(open, close) * 1.012;
    const low = Math.min(open, close) * 0.988;
    const date = new Date(2025, 7, 1 + index);
    return {
      date: date.toISOString().slice(0, 10),
      open: Number(open.toFixed(2)),
      close: Number(close.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      volume: Math.round(28_000 + Math.sin(index / 3) * 6_000 + seed * 10),
      amount: Math.round(close * 3_300_000),
      turnover: Number((1.2 + Math.abs(Math.sin(index / 5)) * 2.8).toFixed(2)),
      changePct: Number((((close / open) - 1) * 100).toFixed(2))
    };
  });
};

export const buildPreviewPayload = (input: Security | string) => {
  const security = resolveSecurity(input);
  const history = buildPreviewHistory(security, 260);
  const latestBar = history.at(-1)!;
  const previousBar = history.at(-2)!;
  const limitEvent = history.at(-9)!;
  const latest = latestBar.close;
  const change = latest - previousBar.close;
  const updatedAt = new Date().toISOString();
  const executionReadiness = {
    score: 0,
    level: "block",
    status: "BLOCK",
    summary: "预览数据不能作为真实执行依据",
    recommendation: "请在 Electron 桌面环境中使用真实行情、历史回放和纸面验证。",
    reasons: ["浏览器预览模式没有真实逐笔成交和样本外验证"],
    canExecute: false
  };
  const quote = {
    code: security.code,
    name: security.name,
    latest,
    high: latestBar.high,
    low: latestBar.low,
    open: latestBar.open,
    preClose: previousBar.close,
    change: Number(change.toFixed(2)),
    changePct: Number((change / previousBar.close * 100).toFixed(2)),
    turnover: latestBar.turnover,
    amount: latestBar.amount,
    volume: latestBar.volume,
    volumeUnit: "lots",
    volumeRatio: 0.78,
    amplitude: Number(
      (((latestBar.high - latestBar.low) / previousBar.close) * 100).toFixed(2)
    ),
    industry: security.code === "600519" ? "白酒" : security.code === "300750" ? "新能源电池" : "汽车整车",
    updatedAt
  };
  return {
    security,
    quote,
    history,
    analysis: {
      limitEvent,
      daysSince: 8,
      exactNode: null,
      nextNode: "T+9",
      heldSupport: true,
      supportDistance: 3.2,
      avwap: Number((latest * 0.975).toFixed(2)),
      ma5: Number((latest * 0.992).toFixed(2)),
      ma10: Number((latest * 0.981).toFixed(2)),
      ma20: Number((latest * 0.963).toFixed(2)),
      ma60: Number((latest * 0.92).toFixed(2)),
      maBull: true,
      slopesUp: true,
      divergence: 2.1,
      volumeRatio: 0.78,
      relativeTurnover: 0.86,
      maxDrawdown: 4.1,
      closePosition: 0.73,
      stockReturn3: 2.8,
      rsSector: 1.4,
      structureScore: 82,
      sectorScore: 76,
      infoScore: 68,
      marketScore: 64,
      nodeScore: 66,
      riskPenalty: 0,
      risks: ["预览数据不可用于真实交易"],
      mrs: 76,
      grade: "A",
      trendLabel: "多头排列",
      strategyMatched: 5,
      strategyTotal: 6,
      strategyMatchRate: 83,
      strategyQualified: false,
      alertQualified: false,
      qualification: {
        strategyMatched: false,
        scoreMatched: true,
        nodeMatched: true,
        riskVetoPassed: true,
        historicalEdgePassed: false,
        alertScore: previewState.settings.alertScore,
        exactNodesOnly: previewState.settings.exactNodesOnly,
        vetoReasons: ["缺少真实样本外验证"]
      },
      strategyResults: [
        { id: "support", label: "涨停低点防守", matched: true, detail: "预览支撑有效" },
        { id: "avwap", label: "锚定均价承接", matched: true, detail: "价格位于锚定均价上方" },
        { id: "trend", label: "均线趋势", matched: true, detail: "均线保持多头排列" },
        { id: "contraction", label: "缩量抗跌", matched: true, detail: "量能处于温和区间" },
        { id: "sector", label: "板块强度", matched: true, detail: "板块相对强度为正" },
        { id: "riskVeto", label: "风险否决", matched: true, detail: "未发现预览风险项" }
      ],
      historicalStats: {
        source: "preview",
        range: `${history[0]?.date || latestBar.date} 至 ${latestBar.date}`,
        totalEvents: 0,
        untradeableCount: 0,
        stats: [],
        nodeStats: []
      },
      historicalEdge: {
        passed: false,
        penalty: 0,
        reasons: ["预览模式不提供真实历史样本"]
      },
      tradePlan: {
        signal: "WAIT",
        positionSizePercent: 0,
        maxPositionPercent: previewState.settings.maxPositionPercent,
        stopLossPrice: Number((latest * 0.96).toFixed(2)),
        takeProfitPrice: Number((latest * 1.08).toFixed(2)),
        stopLossDistancePercent: 4,
        takeProfitDistancePercent: 8,
        riskReward: 2,
        killSwitchTriggered: true,
        killReasons: ["预览环境禁止执行"]
      },
      tradeProjection: {
        projection: {
          projectedNetEdge: 0,
          expectancyPoints: 0,
          riskReward: 2,
          expectedReturnPercent: 0,
          probabilityTakeProfit: 0,
          probabilityStopLoss: 0,
          probabilityTimeExit: 100
        }
      },
      tradeExecutionReadiness: executionReadiness,
      executionReadiness
    },
    sector: {
      code: "881273",
      name: quote.industry,
      score: 76,
      state: "相对强势",
      returns: { r1: 1.2, r3: 3.1, r5: 4.5 },
      benchmarkReturns: { r1: 0.4, r3: 1.2, r5: 1.8 },
      excess: 1.9,
      breadth: 0.68,
      limitUps: 3,
      memberCount: 22,
      amountHeat: 1.22,
      persistence: 0.72,
      history: history.slice(-15)
    },
    dataFederation: {
      status: "预览模式",
      activeCount: 1,
      configuredCount: 1,
      realtimeCount: 0,
      consensusPrice: latest,
      spreadPct: 0,
      updatedAt,
      note: "当前为浏览器预览数据，不代表实时行情。",
      sources: [
        {
          id: "preview",
          name: "本地预览生成器",
          kind: "模拟数据",
          role: "界面预览",
          ok: true,
          realtime: false,
          latest,
          latencyMs: 0,
          updatedAt
        }
      ]
    },
    announcements: [
      {
        id: "preview-announcement-1",
        art_code: "PREVIEW1",
        title: `${security.name}：浏览器预览公告`,
        category: "预览信息",
        display_time: updatedAt,
        publishedAt: updatedAt,
        score: 50,
        direction: "neutral",
        source: "preview",
        sourceUrl: "https://example.invalid/preview"
      }
    ],
    actualProvider: "preview",
    warning: "当前为浏览器预览模式，禁止据此进行真实交易。",
    updatedAt
  };
};

const buildPreviewProfessionalReview = () => {
  const generatedAt = new Date().toISOString();
  const date = generatedAt.slice(0, 10);
  return {
    generatedAt,
    date,
    session: "预览复盘",
    score: 55,
    regime: {
      name: "预览演示",
      tone: "neutral",
      posture: "仅用于检查复盘布局；桌面版会读取真实市场、涨停生态与指数历史。"
    },
    exposure: { min: 0, max: 0, label: "预览环境不输出仓位建议" },
    dimensions: {
      trend: 58,
      breadth: 52,
      emotion: 55,
      ecology: 50,
      leadership: 57,
      confirmation: 53,
      liquidity: 51,
      diffusion: 54
    },
    market: {
      available: true,
      stockCount: 5300,
      upCount: 2700,
      downCount: 2400,
      flatCount: 200,
      breadth: 2700 / 5300,
      averageReturn: 0.18
    },
    ecology: {
      limitUpCount: 46,
      limitDownCount: 8,
      failedBoards: 17,
      promotionRate: 0.34,
      maxHeight: 3,
      firstBoards: 38,
      continuationBoards: 8
    },
    evidence: [
      "浏览器预览仅验证八维市场状态卡片与证据链布局。",
      "桌面版将使用真实涨停、跌停、炸板、指数与全市场广度数据。",
      "预览数值不进入策略信号、仓位或执行判断。"
    ],
    riskSignals: [
      "当前是浏览器预览数据，不代表真实市场状态。",
      "真实复盘需要桌面版行情源完成后再作判断。"
    ],
    indices: [
      { name: "中证全指", code: "000985", date, close: 6120, returns: { r1: 0.2, r3: 0.6, r5: 1.1 }, trend: "震荡", ma5: 6120, ma20: 6088, volumeRatio: 0.96, score: 58 },
      { name: "上证指数", code: "000001", date, close: 3560, returns: { r1: 0.1, r3: 0.4, r5: 0.7 }, trend: "震荡", ma5: 3560, ma20: 3542, volumeRatio: 0.92, score: 55 },
      { name: "深证成指", code: "399001", date, close: 11120, returns: { r1: 0.3, r3: 0.8, r5: 1.4 }, trend: "偏强", ma5: 11120, ma20: 10980, volumeRatio: 1.03, score: 62 }
    ],
    focusSectors: [
      { reviewRank: 1, name: "新能源", state: "预览演示", verdict: "观察", poolLimitUps: 8, returns: { r1: 1.2, r3: 2.6, r5: 3.8 }, breadth: 0.68, amountHeat: 1.18, score: 76 },
      { reviewRank: 2, name: "汽车整车", state: "预览演示", verdict: "观察", poolLimitUps: 5, returns: { r1: 0.8, r3: 1.9, r5: 2.7 }, breadth: 0.61, amountHeat: 1.08, score: 70 }
    ],
    leaders: previewSecurities.map((security, index) => ({
      ...security,
      industry: index === 0 ? "白酒" : index === 1 ? "新能源电池" : "汽车整车",
      consecutiveBoards: index === 1 ? 2 : 1,
      reason: "点击检查详细个股复盘"
    })),
    scenarios: [
      {
        id: "attack",
        name: "进攻情景",
        tone: "positive",
        conditions: ["指数与广度同步增强", "主线板块继续扩散", "高位股分歧后回封"],
        action: "只复核主线核心的确认信号。",
        invalidation: "广度转弱或核心跌破关键支撑"
      },
      {
        id: "base",
        name: "基准情景",
        tone: "neutral",
        conditions: ["指数维持震荡", "板块快速轮动", "涨停晋级率中性"],
        action: "降低频率，等待个股结构确认。",
        invalidation: "市场进入一致性单边状态"
      },
      {
        id: "defense",
        name: "防守情景",
        tone: "risk",
        conditions: ["下跌家数明显增加", "炸板率快速上升", "主线核心失去承接"],
        action: "以防守和复核风险为主。",
        invalidation: "指数、广度与核心股同步修复"
      }
    ],
    nextPlan: {
      focus: ["复核指数、广度与主线是否同向"],
      observe: ["观察涨停晋级率和炸板率变化"],
      avoid: ["不依据浏览器预览数值作交易判断"]
    },
    sources: ["浏览器预览生成器"],
    methodology: {
      name: "八维市场状态模型（预览）",
      description: "趋势、广度、情绪、涨停生态、主线、确认、成交参与与扩散",
      note: "本页只验证界面；桌面版真实数据结果不构成投资建议。"
    }
  };
};

// 浏览器预览不连扶摇：一份标明“演示”的同结构数据，便于检查涨停生态版面。
function buildPreviewLimitEcology() {
      const demo = (code: string, name: string) => ({ code, name, thscode: `${code}.${/^6/.test(code) ? "SH" : "SZ"}` });
      return {
        available: true, source: "演示数据（浏览器预览不连接同花顺扶摇）", fetchedAt: new Date().toISOString(), sealRate: 0.68,
        limitUp: { count: 52, maxBoards: 5, boardCounts: [{ level: 1, label: "首板", count: 38 }, { level: 2, label: "2板", count: 8 }, { level: 3, label: "3板", count: 4 }, { level: 4, label: "4板", count: 1 }, { level: 5, label: "5板以上", count: 1 }],
          reasons: [{ reason: "演示题材A", count: 9, stocks: [{ ...demo("600001", "演示一"), boards: 2 }] }, { reason: "演示题材B", count: 6, stocks: [{ ...demo("000002", "演示二"), boards: 1 }] }],
          leaders: [{ ...demo("600003", "演示三"), boards: 5, boardsText: "5连板", reason: "演示题材A", sealMoney: 3.2e8, limitUpTime: "09:31" }, { ...demo("000004", "演示四"), boards: 3, boardsText: "3连板", reason: "演示题材B", sealMoney: 1.1e8, limitUpTime: "10:02" }] },
        limitBreak: { count: 24, top: [] }, limitDown: { count: 6, top: [] },
        ladder: { days: [{ date: "2026-10-22", tiers: [{ level: 5, label: "5板", stocks: [{ ...demo("600003", "演示三"), boards: 5, nextDay: null }] }, { level: 3, label: "3板", stocks: [{ ...demo("000004", "演示四"), boards: 3, nextDay: null }] }] }] },
        hot: [1, 2, 3, 4, 5, 6].map((rank) => ({ ...demo(`60000${rank}`, `热股${rank}`), rank, heat: 100 - rank, rankChange: rank % 2 ? 3 : -2 })),
        hotLists: Object.fromEntries((["hour", "day"] as const).map((period) => [period, Object.fromEntries((["hot", "skyrocket"] as const).map((kind) => [kind,
          [1, 2, 3, 4, 5, 6].map((rank) => ({ ...demo(`60000${rank}`, `${period === "hour" ? "1小时" : "24小时"}${kind === "hot" ? "热股" : "飙升"}${rank}`), rank,
            heat: (100 - rank) * 1e4, heatText: `${100 - rank}.0万`, rankChange: rank % 2 ? 3 : -2, latest: 10 + rank, changePct: rank % 2 ? 3.2 : -1.1 }))]))])),
        skyrocket: [{ ...demo("000007", "飙升一"), rank: 1, heat: 90, rankChange: 120 }],
        dragonTiger: { date: "2026-10-22", count: 58, topNet: [{ ...demo("600008", "龙虎一"), changePct: 10.01, net: 2.3e8, orgNet: 1.1e8, hotMoneyNet: 0.6e8, reason: "日涨幅偏离值达7%" }], desks: [{ name: "演示营业部", buying: 1e8, stocks: [{ ...demo("600008", "龙虎一"), net: 0.5e8 }] }],
          byCode: { "600519": { name: "贵州茅台", changePct: 0.54, net: 1.86e8, buy: 9.2e8, sell: 7.34e8, orgNet: 1.21e8, hotMoneyNet: 0.32e8, reason: "日涨幅偏离值达7%", concepts: ["白酒", "MSCI中国"], days: 1, orgBuyCount: 3, orgSellCount: 1, netRate: 0.031, desks: ["章盟主", "赵老哥"], deskDetails: [{ name: "章盟主", net: 2.1e7 }, { name: "赵老哥", net: -6.8e6 }] } } },
        anomalies: [{ ...demo("600003", "演示三"), tag: "涨停", content: "演示：公司公告与题材共振，早盘快速封板。", keywords: ["演示题材A", "公告"] }],
        warnings: []
      };
}

function buildPreviewMinutes(security: { code?: string }) {
  const seed = Number(String(security?.code || "600000").slice(-3)) || 7;
  const base = 20 + (seed % 50);
  const rows: Array<{ date: string; open: number; high: number; low: number; close: number; volume: number; volumeUnit: string; amount: number }> = [];
  const push = (date: string, minute: number, price: number, volume: number) => {
    const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    rows.push({ date: `${date} ${time}`, open: price, high: price * 1.001, low: price * 0.999, close: Number(price.toFixed(2)), volume, volumeUnit: "lots", amount: Math.round(price * volume * 100) });
  };
  for (let minute = 14 * 60 + 41; minute <= 15 * 60; minute += 1) push("2026-10-27", minute, base, 800);
  let price = base, index = 0;
  for (const [start, end] of [[9 * 60 + 30, 11 * 60 + 30], [13 * 60 + 1, 15 * 60]] as const) {
    for (let minute = start; minute <= end; minute += 1, index += 1) {
      price = base * (1 + 0.02 * Math.sin(index / 30 + seed) + 0.012 * Math.sin(index / 7));
      push("2026-10-28", minute, price, 400 + Math.round(600 * Math.abs(Math.sin(index / 5 + seed))) + (index < 10 ? 3000 : 0));
    }
  }
  return rows;
}

export function createPreviewMarketMethods(): PreviewMarketApi {
  return {
    async search(query) {
      const keyword = String(query || "").trim().toLowerCase();
      return previewSecurities.filter(
        (item) => item.code.includes(keyword) || item.name.toLowerCase().includes(keyword)
      );
    },
    async analyze(security, _options = {}) {
      return buildPreviewPayload(security);
    },
    async getQuoteSnapshot(security) {
      const payload = buildPreviewPayload(security);
      return {
        security: payload.security,
        quote: payload.quote,
        updatedAt: payload.updatedAt,
        provider: "preview"
      };
    },
    async getDataFederation(security) {
      return buildPreviewPayload(security).dataFederation;
    },
    async getMarketSourceHealth() {
      const checkedAt = new Date().toISOString();
      const entry = (id: string, name: string, kind: string): MarketSourceHealthEntry => ({
        id, name, kind, status: "ok", consecutiveFailures: 0, retryAt: null, lastOkAt: checkedAt, lastFailAt: null,
        lastError: "", lastLatencyMs: 120, successCount: 1, failureCount: 0
      });
      return {
        checkedAt,
        quotes: [entry("ths_free", "同花顺免费行情", "预览数据"), entry("eastmoney", "东方财富行情", "预览数据"), entry("tencent", "腾讯行情", "预览数据")],
        history: [entry("eastmoney_history", "东方财富日线", "预览数据"), entry("ths_free_history", "同花顺免费日线", "预览数据"), entry("tencent_history", "腾讯日线", "预览数据")]
      };
    },
    async getChart(security, interval, options = {}) {
      const requestedLimit = Number(options.limit);
      const visibleLimit = Number.isFinite(requestedLimit)
        ? Math.max(20, Math.min(3000, Math.round(requestedLimit)))
        : 260;
      const resolved = resolveSecurity(security);
      const rows = String(interval) === "1" || String(interval) === "time" ? buildPreviewMinutes(resolved) : buildPreviewHistory(resolved, visibleLimit);
      const adjustment =
        options.adjustment === "none" || Number(options.adjustment) === 0
          ? "不复权"
          : options.adjustment === "back" || Number(options.adjustment) === 2
            ? "后复权"
            : "前复权";
      return {
        rows,
        interval: String(interval),
        range: options.range || "",
        visibleLimit,
        source: "浏览器预览数据",
        sourceClass: "preview",
        dataSource: "preview",
        adjustment,
        updatedAt: new Date().toISOString(),
        availableFrom: rows[0]?.date || "",
        availableTo: rows.at(-1)?.date || "",
        isPartial: false,
        note: "预览 K 线只用于界面检查，不代表真实行情。"
      };
    },
    async discoverLimitUps(_options = {}) {
      const rows = previewSecurities.map((security, index) => ({
        ...security,
        latest: 30 + index * 45,
        changePct: security.code.startsWith("3") ? 20 : 10,
        turnover: 3.6 + index,
        amount: 1_800_000_000 + index * 500_000_000,
        industry: index === 0 ? "白酒" : index === 1 ? "新能源电池" : "汽车整车",
        isLimitUp: true
      }));
      return {
        rows,
        meta: {
          dataDate: previewShanghaiDate(),
          fetchedAt: new Date().toISOString(),
          providers: ["preview"]
        }
      };
    },
    async getLimitUpPoolSnapshot(options = {}) {
      return this.discoverLimitUps(options);
    },
    async getPreviousLimitUpFailedBoardSnapshot(_options = {}) {
      const dates = previewTradingDates(5);
      const currentDate = dates[0] || previewShanghaiDate();
      const previousDate = dates[1] || currentDate;
      const fetchedAt = new Date().toISOString();
      const source = (requestedDate: string) => ({
        providers: ["preview"],
        requestedDate,
        sourceTradingDate: requestedDate,
        sourceLatestDate: currentDate,
        fetchedAt
      });
      const failedBoardDays: FailedBoardDaySnapshot[] = dates.map((date, index) => ({
        date,
        status: "ready",
        source: {
          providers: ["preview"],
          requestedDate: date,
          sourceLatestDate: currentDate,
          fetchedAt
        },
        error: null,
        rows: [{
          code: ["600001", "000002", "300750", "688008", "430047"][index] || "600001",
          name: `炸板演示 ${date}（虚构）`,
          industry: ["示例行业", "示例制造", "示例科技", "示例医药", "示例材料"][index] || "示例行业",
          consecutiveBoards: index % 3 + 1,
          firstSealTime: "09:38:12",
          lastSealTime: "13:42:06",
          openBoardCount: index + 1,
          latest: 10 + index * 2.5,
          changePct: -1.6 + index * 1.1,
          amount: 260_000_000 + index * 90_000_000,
          turnover: 2.1 + index * 0.45
        }]
      }));
      return {
        status: "ready" as const,
        previousDate,
        currentDate,
        failedBoardDays,
        rows: [
          {
            code: "600001",
            name: "示例甲（虚构）",
            industry: "示例行业",
            previous: {
              consecutiveBoards: 1,
              firstSealTime: "09:25:00",
              lastSealTime: "09:25:00",
              openBoardCount: 0,
              boardType: "一字板",
              isOneWordBoard: true
            },
            today: {
              latest: 168.35,
              changePct: 4.12,
              amount: 3_050_000_000,
              turnover: 2.33,
              firstSealTime: "09:34:12",
              lastSealTime: "14:52:18",
              openBoardCount: 2
            }
          },
          {
            code: "000002",
            name: "示例乙（虚构）",
            industry: "示例行业",
            previous: {
              consecutiveBoards: 2,
              firstSealTime: "10:06:31",
              lastSealTime: "10:18:42",
              openBoardCount: 1,
              boardType: "换手板",
              isOneWordBoard: false
            },
            today: {
              latest: 236.8,
              changePct: 5.76,
              amount: 5_240_000_000,
              turnover: 3.18,
              firstSealTime: "13:48:05",
              lastSealTime: "14:31:22",
              openBoardCount: 3
            }
          }
        ],
        sources: {
          previousLimitUp: source(previousDate),
          todayFailed: source(currentDate)
        },
        errors: { previousLimitUp: null, todayFailed: null },
        checkedAt: fetchedAt,
        isPreview: true,
        previewLabel: "浏览器预览 · 模拟行情"
      };
    },
    async discoverRecentLimitUps(days = 10, _options = {}) {
      const { rows } = await this.discoverLimitUps();
      const createdAt = new Date().toISOString();
      return rows.map((item, index) => ({
        ...(item as unknown as Security),
        createdAt,
        limitDate: new Date(Date.now() - Math.min(days - 1, index) * 86_400_000)
          .toISOString()
          .slice(0, 10),
        tradingDaysSince: index
      }));
    },
    async getLimitUpSectorBoard() {
      const constituents = previewSecurities.map((security, index) => ({
        ...security,
        latest: 30 + index * 45,
        changePct: 3.2 - index * 1.1,
        turnover: 3.6 + index,
        amount: 1_800_000_000 + index * 500_000_000,
        mainNetInflow: 120_000_000 - index * 35_000_000,
        isLimitUp: index === 0
      }));
      return [
        { name: "新能源", score: 82, limitUps: 8, memberCount: 42, state: "强势扩散", returns: { r1: 2.1, r3: 4.6, r5: 6.2 }, benchmarkReturns: { r1: 0.4, r3: 1.1, r5: 1.8 }, allMarketReturns: { r1: 0.3, r3: 0.9, r5: 1.5 }, breadth: 0.72, memberAverageReturn: 2.4, relativeReturn: 2.1, amountHeat: 1.36, persistence: 0.8, memberAverageTurnover: 4.6, leadershipQualityScore: 81, advancingAmountShare: 0.78, positiveInflowRatio: 0.67, top5AmountShare: 0.34, medianMemberReturn: 1.86, returnDispersion: 1.42, dataCoveragePercent: 96, constituents },
        { name: "汽车整车", score: 76, limitUps: 5, memberCount: 24, state: "震荡增强", returns: { r1: 1.4, r3: 3.1, r5: 4.5 }, benchmarkReturns: { r1: 0.4, r3: 1.1, r5: 1.8 }, allMarketReturns: { r1: 0.3, r3: 0.9, r5: 1.5 }, breadth: 0.64, memberAverageReturn: 1.5, relativeReturn: 1.2, amountHeat: 1.18, persistence: 0.6, memberAverageTurnover: 4.1, leadershipQualityScore: 73, advancingAmountShare: 0.68, positiveInflowRatio: 0.58, top5AmountShare: 0.43, medianMemberReturn: 1.12, returnDispersion: 1.76, dataCoveragePercent: 94, constituents },
        { name: "大消费", score: 68, limitUps: 3, memberCount: 31, state: "温和修复", returns: { r1: 0.8, r3: 1.9, r5: 2.7 }, benchmarkReturns: { r1: 0.4, r3: 1.1, r5: 1.8 }, allMarketReturns: { r1: 0.3, r3: 0.9, r5: 1.5 }, breadth: 0.57, memberAverageReturn: 0.9, relativeReturn: 0.6, amountHeat: 1.04, persistence: 0.6, memberAverageTurnover: 3.5, leadershipQualityScore: 65, advancingAmountShare: 0.59, positiveInflowRatio: 0.52, top5AmountShare: 0.48, medianMemberReturn: 0.62, returnDispersion: 2.08, dataCoveragePercent: 91, constituents }
      ];
    },
    async getSectorStrengthBoard() {
      const industries = await this.getLimitUpSectorBoard();
      const concept = (name: string, changePct: number, netInflow: number, stocks: string[], index: number): SectorConceptRow => ({ kind: "concept", id: `ths:concept:30${index}`, code: `30${index}`, conceptCid: `30${index}`, indexCode: `8850${index}`,
        name, changePct, netInflow, memberCount: null, leaderName: "", limitUps: stocks.length, limitUpStocks: stocks.map((stockName, stockIndex) => ({ code: `60000${stockIndex}`, name: stockName, boards: 1 })) });
      return {
        fetchedAt: new Date().toISOString(),
        industries,
        concepts: [concept("固态电池", 3.1, 8.2e8, ["演示甲", "演示乙", "演示丙"], 1), concept("机器人概念", 1.8, 2.4e8, ["演示丁"], 2), concept("演示概念", -0.6, -1.1e8, [], 3)],
        themes: [{ reason: "固态电池", count: 3, stocks: [{ code: "600000", name: "演示甲", boards: 2 }, { code: "600001", name: "演示乙", boards: 1 }], concept: { name: "固态电池", code: "301", conceptCid: "301" } },
          { reason: "业绩增长", count: 2, stocks: [{ code: "600002", name: "演示丙", boards: 1 }] }],
        limitUpTotal: 48, conceptLimitUpSource: "演示数据", warnings: ["浏览器预览为演示数据。"]
      };
    },
    async searchSectors(query) {
      const keyword = String(query || "").trim();
      const rows = await this.getLimitUpSectorBoard();
      return rows.filter((item) => !keyword || item.name.includes(keyword));
    },
    async getConceptChain(query) {
      const name = typeof query === "string"
        ? query
        : String(query?.name || query?.query || "预览概念");
      return {
        name,
        query: name,
        source: "DEMO 虚构产业链演示",
        thsStatus: "预览演示",
        message: "以下为虚构细分结构，用于演示交互；请在桌面版核对真实成分。",
        stockCount: 12,
        groups: ["上游", "中游", "下游"].map((role, index) => ({ name: role, segments: [{ name: `${name}${role}`, role, description: "虚构演示细分", stockCount: 3 + index, overlapRatio: (3 + index) / 12, thsQuery: `${name}${role}` }] }))
      };
    },
    async getSectorCatalog() {
      return { status: "unavailable" as const, entries: [], fetchedAt: new Date().toISOString(), asOf: null,
        sources: [], warnings: ["浏览器预览不连接同花顺分类数据，请在桌面版读取真实目录。"],
        coverage: { loaded: 0, declared: null, excluded: 0, invalid: 0, pagesLoaded: 0, pagesTotal: null, complete: false, scope: "预览目录未连接" } };
    },
    async getSectorClassifications() { throw new Error("浏览器预览没有真实行业分类，请使用桌面版。"); },
    async getSectorDetail() { throw new Error("浏览器预览没有真实板块成分，请使用桌面版。"); },
    async cancelSectorRequest() { return { cancelled: false }; },
    async getLimitEcology() {
      return buildPreviewLimitEcology();
    },
    async getIndexBoard() {
      // 浏览器预览：固定的演示点位，分时用确定性的波动生成（上午收盘时画到一半）。
      const rows: Array<[string, string, string, boolean, number, number, number, number, number, number]> = [
        ["000001", "1.000001", "上证指数", true, 3513.26, -0.99, 3.32e11, 1226, 1071, 58],
        ["399001", "0.399001", "深证成指", true, 10312.64, -1.06, 3.92e11, 1675, 1202, 61],
        ["399006", "0.399006", "创业板指", true, 2244.32, -1.52, 1.98e11, 720, 674, 16],
        ["000688", "1.000688", "科创50", true, 1207.69, -3.39, 4.33e10, 8, 41, 1],
        ["899050", "0.899050", "北证50", false, 783.12, 1.32, 5.69e9, 266, 82, 9],
        ["000300", "1.000300", "沪深300", false, 3926.95, -0.93, 2.0e11, 84, 204, 12],
        ["000016", "1.000016", "上证50", false, 2750.84, 0.35, 5.36e10, 34, 14, 2],
        ["000905", "1.000905", "中证500", false, 6038.28, -1.21, 1.15e11, 191, 289, 20],
        ["000852", "1.000852", "中证1000", false, 5751.04, -0.83, 1.27e11, 440, 543, 16],
        ["932000", "2.932000", "中证2000", false, 2447.36, 0.09, 1.69e11, 1131, 832, 37]
      ];
      const date = previewShanghaiDate();
      const indices = rows.map(([code, secid, name, major, latest, changePct, amount, up, down, flat], seq) => {
        const preClose = latest / (1 + changePct / 100);
        const trend = Array.from({ length: 61 }, (_, i) => {
          const progress = i / 60;
          const wave = Math.sin(i / 6 + seq) * 0.0025 + Math.sin(i / 17 + seq * 2) * 0.002;
          return Math.round(preClose * (1 + (changePct / 100) * progress + wave * (1 - progress * 0.3)) * 100) / 100;
        });
        trend[trend.length - 1] = latest;
        return { code, secid, name, major, latest, change: Math.round((latest - preClose) * 100) / 100, changePct,
          open: trend[0] ?? null, high: Math.max(...trend), low: Math.min(...trend), preClose: Math.round(preClose * 100) / 100,
          amount, up, down, flat, date, time: "11:30", trend };
      });
      return { fetchedAt: new Date().toISOString(), tradingDate: date, indices,
        totals: { amount: 7.24e11, up: 2901, down: 2273, flat: 119, scope: "沪深两市（不含北交所）" }, source: "浏览器预览演示数据" };
    },
    async getMarketAnomalies(options?: { category?: "all" | "surge" | "big-buy" | "big-sell" | "dive" | "limit" | "breakout"; limit?: number }) {
      const category = options?.category || "all";
      const sample = [
        { id: "112954-300750-8193-0", time: "11:29:54", timeNum: 112954, code: "300750", secid: "0.300750", name: "宁德时代", typeCode: 8193, typeLabel: "大笔买入", category: "big-buy" as const, tone: "up" as const, price: 242.5, changePct: 4.82, shares: 245000, hands: 2450, amount: 59412500, detail: "5,941万 · 2,450手" },
        { id: "112952-603881-4-1", time: "11:29:52", timeNum: 112952, code: "603881", secid: "1.603881", name: "数据港", typeCode: 4, typeLabel: "封涨停板", category: "limit" as const, tone: "up" as const, price: 20.86, changePct: 10.02, shares: 21623975, hands: 216240, amount: 451076118, detail: "封单 4.51亿 (21.62万手)" },
        { id: "112951-603881-8201-2", time: "11:29:51", timeNum: 112951, code: "603881", secid: "1.603881", name: "数据港", typeCode: 8201, typeLabel: "火箭发射", category: "surge" as const, tone: "up" as const, price: 20.62, changePct: 8.75, shares: null, hands: null, amount: null, detail: "急速拉升至 +8.75%" },
        { id: "112948-300750-8201-3", time: "11:29:48", timeNum: 112948, code: "300750", secid: "0.300750", name: "宁德时代", typeCode: 8201, typeLabel: "火箭发射", category: "surge" as const, tone: "up" as const, price: 241.2, changePct: 4.26, shares: null, hands: null, amount: null, detail: "急速拉升至 +4.26%" },
        { id: "112946-688629-8213-4", time: "11:29:46", timeNum: 112946, code: "688629", secid: "1.688629", name: "华丰科技", typeCode: 8213, typeLabel: "60日新高", category: "breakout" as const, tone: "up" as const, price: 145.18, changePct: 10.74, shares: null, hands: null, amount: null, detail: "创60日新高 145.18" },
        { id: "112945-002594-64-5", time: "11:29:45", timeNum: 112945, code: "002594", secid: "0.002594", name: "比亚迪", typeCode: 64, typeLabel: "有大买盘", category: "big-buy" as const, tone: "up" as const, price: 298.4, changePct: 2.35, shares: 92000, hands: 920, amount: 27452800, detail: "2,745万 · 920手" },
        { id: "112940-600519-8194-6", time: "11:29:40", timeNum: 112940, code: "600519", secid: "1.600519", name: "贵州茅台", typeCode: 8194, typeLabel: "大笔卖出", category: "big-sell" as const, tone: "down" as const, price: 1512.0, changePct: -0.68, shares: 11500, hands: 115, amount: 17388000, detail: "1,739万 · 115手" },
        { id: "112936-300059-8204-7", time: "11:29:36", timeNum: 112936, code: "300059", secid: "0.300059", name: "东方财富", typeCode: 8204, typeLabel: "高台跳水", category: "dive" as const, tone: "down" as const, price: 23.15, changePct: -2.41, shares: null, hands: null, amount: null, detail: "急速下挫至 -2.41%" },
        { id: "112931-000151-16-8", time: "11:29:31", timeNum: 112931, code: "000151", secid: "0.000151", name: "中成股份", typeCode: 16, typeLabel: "打开涨停", category: "limit" as const, tone: "warn" as const, price: 9.88, changePct: 8.92, shares: null, hands: null, amount: null, detail: "涨停开板分歧" }
      ];
      const items = category === "all" ? sample : sample.filter(item => item.category === category);
      return {
        fetchedAt: new Date().toISOString(),
        category,
        items,
        counts: { total: items.length, marketTotal: 6791, surge: 2, bigBuy: 2, bigSell: 1, dive: 1, limit: 2, breakout: 1 },
        power: { bullCount: 6, bearCount: 3, bigBuyAmount: 86865300, bigSellAmount: 17388000, netBigAmount: 69477300 },
        hotStocks: [
          { code: "603881", secid: "1.603881", name: "数据港", count: 2, latestTime: "11:29:52", latestLabel: "封涨停板", changePct: 10.02, totalAmount: 451076118 },
          { code: "300750", secid: "0.300750", name: "宁德时代", count: 2, latestTime: "11:29:54", latestLabel: "大笔买入", changePct: 4.82, totalAmount: 59412500 }
        ],
        source: "浏览器预览演示数据"
      };
    },
    async getStockTape(options: { code: string }) {
      const code = String(options?.code || "600519");
      const base = code === "600519" ? 1488.99 : 25.6;
      const pre = Math.round(base / 1.006 * 100) / 100;
      const step = base > 100 ? 0.01 : 0.01;
      const ticks = Array.from({ length: 40 }, (_, i) => {
        const side = (i * 7) % 3 === 0 ? "sell" as const : "buy" as const;
        const volume = i % 6 === 0 ? 900 + i * 10 : 5 + (i % 9) * 4;
        const price = Math.round((base - (i % 4) * step) * 100) / 100;
        const amount = Math.round(price * volume * 100);
        const sec = 45 - (i % 45);
        return { seq: 3700 - i, time: `14:${String(22 - Math.floor(i / 6)).padStart(2, "0")}:${String(sec).padStart(2, "0")}`, price, change: 0, volume, amount, side, big: amount >= 1_000_000 };
      });
      return {
        code, name: code === "600519" ? "贵州茅台" : code, fetchedAt: new Date().toISOString(), time: "14:22:45",
        latest: base, preClose: pre, changePct: Math.round((base / pre - 1) * 10000) / 100,
        bids: [0, 1, 2, 3, 4].map(i => ({ price: Math.round((base - (i + 1) * step) * 100) / 100, volume: 3 + i * 7 })),
        asks: [0, 1, 2, 3, 4].map(i => ({ price: Math.round((base + i * step) * 100) / 100, volume: 2 + i * 11 })),
        outerVolume: 20083, innerVolume: 14438, commissionRatio: -58.14,
        ticks,
        tickSummary: { count: 120, buyAmount: 55438250, sellAmount: 29207406, bigBuyAmount: 42173678, bigSellAmount: 12667086, bigBuyCount: 18, bigSellCount: 9, netBigAmount: 29506592, from: "14:15:42", to: "14:22:45" },
        bigOrderThreshold: 1_000_000, source: "浏览器预览演示数据"
      };
    },
    async getStockPeers(options: { code: string; sectorCode: string; sectorName?: string }) {
      const rows: Array<[string, string, number, number]> = [["000860", "顺鑫农业", 12.08, 10.02], ["603198", "迎驾贡酒", 45.2, 4.25], ["600809", "山西汾酒", 188.5, 3.82], ["000568", "泸州老窖", 132.4, 2.9], ["000858", "五粮液", 128.7, 2.41], ["600702", "舍得酒业", 62.3, 1.85], ["603369", "今世缘", 48.1, 1.2], ["600519", "贵州茅台", 1488.99, 0.54], ["000799", "酒鬼酒", 56.2, -0.31]];
      const members = rows.map(([code, name, latest, changePct]) => ({ code, name, secid: inferSecid(code), latest, changePct, amount: 3.2e8, turnover: 1.8 }));
      const idx = members.findIndex(m => m.code === options?.code);
      return { sectorCode: options?.sectorCode || "881273", sectorName: options?.sectorName || "白酒", fetchedAt: new Date().toISOString(), members, rank: idx >= 0 ? idx + 1 : null, total: members.length, up: 8, down: 1, averageChangePct: 2.74, complete: true, source: "浏览器预览演示数据" };
    },
    async getDayBigTrades(options: { code: string }) {
      const times = ["09:31:12", "09:45:03", "10:02:41", "10:18:30", "10:47:09", "11:05:55", "13:12:20", "13:41:02", "14:05:44", "14:22:45"];
      const trades = times.map((time, i) => ({ seq: i, time, price: 1475 + i * 1.5, change: 0, volume: 900, amount: 1.2e6 + i * 4e5, side: i % 3 === 1 ? "sell" as const : "buy" as const, big: true }));
      return { code: String(options?.code || ""), fetchedAt: new Date().toISOString(), pages: 60, trades, summary: { count: 10, buyAmount: 0, sellAmount: 0, bigBuyAmount: 2.38e7, bigSellAmount: 6.9e6, bigBuyCount: 7, bigSellCount: 3, netBigAmount: 1.69e7, from: "09:31:12", to: "14:22:45" }, threshold: 1_000_000, markerThreshold: 1_000_000 };
    },
    async getHotSectorBoards(options?: {
      category?: "industry" | "concept" | "style" | "region" | "index" | "stock";
      sort?: "desc" | "speed" | "volumeRatio" | "limitUp" | "inflow" | "amount" | "turnoverRate" | "asc";
      market?: "all" | "sh" | "sz" | "main" | "cyb" | "kcb" | "bj";
      excludeSt?: boolean;
    }) {
      const validCats = ["industry", "concept", "style", "region", "index", "stock"] as const;
      const validSorts = ["desc", "speed", "volumeRatio", "limitUp", "inflow", "amount", "turnoverRate", "asc"] as const;
      const validMarkets = ["all", "sh", "sz", "main", "cyb", "kcb", "bj"] as const;
      const category = options?.category && (validCats as readonly string[]).includes(options.category) ? options.category : "industry";
      const sort = options?.sort && (validSorts as readonly string[]).includes(options.sort) ? options.sort : "desc";
      const market = options?.market && (validMarkets as readonly string[]).includes(options.market) ? options.market : "all";
      const excludeSt = options?.excludeSt === true;
      type MockHotItem = {
        code: string; name: string; changePct: number | null; speed: number | null; volumeRatio: number | null;
        turnoverRate: number | null; limitUpCount: number | null; limitDownCount: number | null;
        latest: number | null; change: number | null; amount: number | null; netInflow: number | null;
        rising: number | null; falling: number | null; memberCount: number | null; subGroup: string; tag: string;
        leaderCode: string; leaderName: string; leaderPrice: number | null; leaderChangePct: number | null;
      };
      const mk = (partial: Partial<MockHotItem> & { code: string; name: string }): MockHotItem => ({
        changePct: null, speed: null, volumeRatio: null, turnoverRate: null, limitUpCount: null, limitDownCount: null,
        latest: null, change: null, amount: null, netInflow: null, rising: null, falling: null, memberCount: null,
        subGroup: "", tag: "", leaderCode: "", leaderName: "", leaderPrice: null, leaderChangePct: null, ...partial
      });
      const fixtures: Record<(typeof validCats)[number], MockHotItem[]> = {
        industry: [
          mk({ code: "881108", name: "化学原料", changePct: 3.51, speed: 0.24, volumeRatio: 1.56, turnoverRate: 2.57, limitUpCount: 8, limitDownCount: 0, amount: 145.77e8, netInflow: 6.42e8, rising: 53, falling: 6, memberCount: 59, leaderCode: "300641", leaderName: "正丹股份", leaderPrice: 24.8, leaderChangePct: 20.04 }),
          mk({ code: "881272", name: "软件开发", changePct: 3.04, speed: 0.42, volumeRatio: 1.82, turnoverRate: 5.52, limitUpCount: 11, limitDownCount: 0, amount: 665.97e8, netInflow: 18.95e8, rising: 116, falling: 23, memberCount: 139, leaderCode: "688171", leaderName: "纬德信息", leaderPrice: 31.2, leaderChangePct: 20.02 }),
          mk({ code: "881121", name: "半导体", changePct: 2.68, speed: 0.19, volumeRatio: 1.44, turnoverRate: 4.18, limitUpCount: 6, limitDownCount: 0, amount: 812.4e8, netInflow: 24.1e8, rising: 128, falling: 31, memberCount: 159, leaderCode: "688981", leaderName: "中芯国际", leaderPrice: 92.6, leaderChangePct: 11.35 }),
          mk({ code: "881131", name: "军工电子", changePct: 2.34, speed: 0.35, volumeRatio: 1.94, turnoverRate: 4.65, limitUpCount: 5, limitDownCount: 0, amount: 241.5e8, netInflow: 5.18e8, rising: 48, falling: 12, memberCount: 60, leaderCode: "300722", leaderName: "新余国科", leaderPrice: 22.17, leaderChangePct: 12.77 }),
          mk({ code: "881124", name: "通信设备", changePct: 1.92, speed: 0.12, volumeRatio: 1.38, turnoverRate: 3.92, limitUpCount: 4, limitDownCount: 0, amount: 428.3e8, netInflow: 9.85e8, rising: 62, falling: 19, memberCount: 81, leaderCode: "300308", leaderName: "中际旭创", leaderPrice: 136.5, leaderChangePct: 8.42 }),
          mk({ code: "881118", name: "自动化设备", changePct: 1.65, speed: 0.08, volumeRatio: 1.21, turnoverRate: 3.12, limitUpCount: 3, limitDownCount: 0, amount: 318.0e8, netInflow: 3.45e8, rising: 69, falling: 21, memberCount: 90, leaderCode: "300124", leaderName: "汇川技术", leaderPrice: 68.4, leaderChangePct: 6.18 }),
          mk({ code: "881128", name: "消费电子", changePct: 1.24, speed: -0.05, volumeRatio: 1.09, turnoverRate: 2.94, limitUpCount: 2, limitDownCount: 0, amount: 506.2e8, netInflow: -2.14e8, rising: 71, falling: 26, memberCount: 97, leaderCode: "002475", leaderName: "立讯精密", leaderPrice: 41.2, leaderChangePct: 5.31 }),
          mk({ code: "881274", name: "影视院线", changePct: -2.2, speed: -0.41, volumeRatio: 0.86, turnoverRate: 2.15, limitUpCount: 0, limitDownCount: 1, amount: 91.0e8, netInflow: -7.33e8, rising: 4, falling: 16, memberCount: 20, leaderCode: "000802", leaderName: "北京文化", leaderPrice: 5.12, leaderChangePct: 2.19 })
        ],
        concept: [
          mk({ code: "308834", name: "民爆概念", changePct: 5.79, speed: 0.46, volumeRatio: 2.14, turnoverRate: 3.08, limitUpCount: 5, latest: 1562.76, netInflow: 3.84e8, memberCount: 25, leaderCode: "300722", leaderName: "新余国科", leaderPrice: 22.17, leaderChangePct: 12.77 }),
          mk({ code: "301713", name: "中船系", changePct: 5.06, speed: 0.28, volumeRatio: 1.79, turnoverRate: 2.62, limitUpCount: 3, latest: 1842.1, netInflow: 6.12e8, memberCount: 14, leaderCode: "301311", leaderName: "昆船智能", leaderPrice: 24.5, leaderChangePct: 20.0 }),
          mk({ code: "308869", name: "电子身份证", changePct: 4.82, speed: 0.31, volumeRatio: 2.46, turnoverRate: 6.97, limitUpCount: 4, latest: 1412.6, netInflow: 5.76e8, memberCount: 28, leaderCode: "301153", leaderName: "中科江南", leaderPrice: 36.4, leaderChangePct: 19.99 }),
          mk({ code: "300756", name: "网络安全", changePct: 3.94, speed: 0.52, volumeRatio: 1.92, turnoverRate: 5.67, limitUpCount: 8, latest: 2248.3, netInflow: 14.2e8, memberCount: 54, leaderCode: "688171", leaderName: "纬德信息", leaderPrice: 31.8, leaderChangePct: 20.02 }),
          mk({ code: "309090", name: "华为昇腾", changePct: 3.21, speed: 0.18, volumeRatio: 1.63, turnoverRate: 7.89, limitUpCount: 6, latest: 1924.8, netInflow: 11.6e8, memberCount: 68, leaderCode: "000158", leaderName: "常山北明", leaderPrice: 24.6, leaderChangePct: 10.01 }),
          mk({ code: "308612", name: "液冷服务器", changePct: 2.86, speed: 0.11, volumeRatio: 1.48, turnoverRate: 4.52, limitUpCount: 3, latest: 2110.5, netInflow: 8.34e8, memberCount: 41, leaderCode: "002837", leaderName: "英维克", leaderPrice: 39.2, leaderChangePct: 10.01 }),
          mk({ code: "309118", name: "AI视频", changePct: -1.05, speed: -0.22, volumeRatio: 0.91, turnoverRate: 3.14, limitUpCount: 0, latest: 2043.8, netInflow: -4.18e8, memberCount: 33, leaderCode: "300418", leaderName: "昆仑万维", leaderPrice: 38.6, leaderChangePct: 1.42 })
        ],
        style: [
          mk({ code: "883900", name: "昨日涨停表现", changePct: 1.84, speed: 0.34, volumeRatio: 1.62, turnoverRate: 13.23, limitUpCount: 14, limitDownCount: 1, latest: 6754.31, change: 122.1, amount: 1373.6e8, rising: 54, falling: 31, memberCount: 85, subGroup: "短线情绪" }),
          mk({ code: "883910", name: "同花顺热股", changePct: 1.42, speed: 0.21, volumeRatio: 1.48, turnoverRate: 9.84, limitUpCount: 9, limitDownCount: 0, latest: 3421.8, change: 47.9, amount: 2150.2e8, rising: 68, falling: 32, memberCount: 100, subGroup: "人气风格" }),
          mk({ code: "883969", name: "融资盘高持仓", changePct: 0.96, speed: 0.14, volumeRatio: 1.29, turnoverRate: 4.15, limitUpCount: 4, limitDownCount: 0, latest: 1842.6, change: 17.5, amount: 793.3e8, rising: 26, falling: 14, memberCount: 40, subGroup: "杠杆资金" }),
          mk({ code: "399376", name: "小盘成长", changePct: 0.88, speed: 0.09, volumeRatio: 1.12, turnoverRate: 1.72, latest: 4612.4, change: 40.2, amount: 2840.0e8, subGroup: "宽基风格" }),
          mk({ code: "000852", name: "中证1000", changePct: 0.64, speed: 0.05, volumeRatio: 1.04, turnoverRate: 1.56, latest: 6125.4, change: 38.9, amount: 3286.0e8, subGroup: "小微风格" }),
          mk({ code: "399372", name: "大盘成长", changePct: 0.32, speed: 0.02, volumeRatio: 0.88, turnoverRate: 0.64, latest: 5180.2, change: 16.5, amount: 1945.0e8, subGroup: "宽基风格" }),
          mk({ code: "000922", name: "中证红利", changePct: -0.45, speed: -0.06, volumeRatio: 0.72, turnoverRate: 0.26, latest: 5412.8, change: -24.5, amount: 965.4e8, subGroup: "红利因子" }),
          mk({ code: "883918", name: "昨日炸板股", changePct: -1.36, speed: -0.28, volumeRatio: 0.91, turnoverRate: 11.4, limitUpCount: 2, limitDownCount: 2, latest: 2918.5, change: -40.2, amount: 612.0e8, rising: 8, falling: 22, memberCount: 30, subGroup: "短线情绪" })
        ],
        region: [
          mk({ code: "882016", name: "吉林", changePct: 1.75, speed: 0.16, volumeRatio: 1.32, turnoverRate: 2.06, limitUpCount: 4, amount: 66.22e8, netInflow: 1.46e8, rising: 33, falling: 13, memberCount: 46, leaderCode: "003029", leaderName: "吉大正元", leaderPrice: 23.4, leaderChangePct: 9.98 }),
          mk({ code: "882030", name: "西藏", changePct: 1.65, speed: 0.22, volumeRatio: 1.44, turnoverRate: 2.48, limitUpCount: 3, amount: 43.29e8, netInflow: 1.86e8, rising: 18, falling: 4, memberCount: 22, leaderCode: "002827", leaderName: "高争民爆", leaderPrice: 32.1, leaderChangePct: 9.71 }),
          mk({ code: "882012", name: "河北", changePct: 1.57, speed: 0.11, volumeRatio: 1.18, turnoverRate: 1.85, limitUpCount: 5, amount: 257.28e8, netInflow: 3.12e8, rising: 60, falling: 19, memberCount: 79, leaderCode: "688146", leaderName: "中船特气", leaderPrice: 36.8, leaderChangePct: 20.0 }),
          mk({ code: "882002", name: "深圳", changePct: 1.28, speed: 0.19, volumeRatio: 1.24, turnoverRate: 2.65, limitUpCount: 9, amount: 1420.5e8, netInflow: 12.6e8, rising: 268, falling: 112, memberCount: 380, leaderCode: "002475", leaderName: "立讯精密", leaderPrice: 41.2, leaderChangePct: 5.31 }),
          mk({ code: "882001", name: "北京", changePct: 1.12, speed: 0.08, volumeRatio: 1.09, turnoverRate: 1.24, limitUpCount: 10, amount: 1685.2e8, netInflow: 8.42e8, rising: 312, falling: 140, memberCount: 452, leaderCode: "301153", leaderName: "中科江南", leaderPrice: 36.4, leaderChangePct: 19.99 }),
          mk({ code: "882003", name: "上海", changePct: 0.94, speed: 0.06, volumeRatio: 1.02, turnoverRate: 1.52, limitUpCount: 6, amount: 1512.8e8, netInflow: 4.15e8, rising: 274, falling: 156, memberCount: 430, leaderCode: "688981", leaderName: "中芯国际", leaderPrice: 92.6, leaderChangePct: 11.35 }),
          mk({ code: "882005", name: "浙江", changePct: 0.82, speed: 0.04, volumeRatio: 0.96, turnoverRate: 1.88, limitUpCount: 7, amount: 1890.0e8, netInflow: -2.65e8, rising: 425, falling: 230, memberCount: 655, leaderCode: "300308", leaderName: "中际旭创", leaderPrice: 136.5, leaderChangePct: 8.42 }),
          mk({ code: "882026", name: "海南", changePct: -0.68, speed: -0.14, volumeRatio: 0.82, turnoverRate: 1.12, limitUpCount: 0, amount: 52.4e8, netInflow: -1.94e8, rising: 9, falling: 18, memberCount: 27, leaderCode: "601888", leaderName: "中国中免", leaderPrice: 68.2, leaderChangePct: 1.05 })
        ],
        index: [
          mk({ code: "399805", name: "互联金融", changePct: 3.08, volumeRatio: 1.44, turnoverRate: 1.59, latest: 2691.15, change: 80.54, amount: 411.89e8, subGroup: "深证/国证" }),
          mk({ code: "399693", name: "安防产业", changePct: 2.96, volumeRatio: 1.26, turnoverRate: 5.57, latest: 4030.62, change: 115.88, amount: 382.8e8, subGroup: "深证/国证" }),
          mk({ code: "399994", name: "信息安全", changePct: 2.54, volumeRatio: 1.36, turnoverRate: 6.05, latest: 1842.3, change: 45.62, amount: 638.7e8, subGroup: "深证/国证" }),
          mk({ code: "399967", name: "中证军工", changePct: 2.18, volumeRatio: 1.18, turnoverRate: 3.42, latest: 11245.8, change: 240.1, amount: 486.5e8, subGroup: "深证/国证" }),
          mk({ code: "000688", name: "科创50", changePct: 1.64, volumeRatio: 0.94, turnoverRate: 1.25, latest: 1024.5, change: 16.53, amount: 912.4e8, subGroup: "核心宽基" }),
          mk({ code: "399006", name: "创业板指", changePct: 1.12, volumeRatio: 0.88, turnoverRate: 3.37, latest: 2269.4, change: 25.13, amount: 2480.6e8, subGroup: "核心宽基" }),
          mk({ code: "000001", name: "上证指数", changePct: 0.48, volumeRatio: 0.8, turnoverRate: 0.91, latest: 3530.12, change: 16.86, amount: 5210.4e8, subGroup: "核心宽基" }),
          mk({ code: "399248", name: "文化指数", changePct: -1.42, volumeRatio: 0.76, turnoverRate: 2.14, latest: 745.63, change: -10.74, amount: 112.4e8, subGroup: "深证/国证" })
        ],
        stock: [
          mk({ code: "920304", name: "迪尔化工", changePct: 29.9, speed: 0.85, volumeRatio: 3.49, turnoverRate: 8.94, limitUpCount: 1, latest: 10.08, change: 2.32, amount: 1.18e8, netInflow: 0.42e8, subGroup: "北交所", tag: "首板", leaderCode: "920304", leaderName: "迪尔化工", leaderPrice: 10.08, leaderChangePct: 29.9 }),
          mk({ code: "300641", name: "正丹股份", changePct: 20.04, speed: 1.42, volumeRatio: 4.16, turnoverRate: 14.8, limitUpCount: 2, latest: 24.8, change: 4.14, amount: 18.4e8, netInflow: 3.18e8, subGroup: "创业板", tag: "2连板", leaderCode: "300641", leaderName: "正丹股份", leaderPrice: 24.8, leaderChangePct: 20.04 }),
          mk({ code: "688171", name: "纬德信息", changePct: 20.02, speed: 2.66, volumeRatio: 2.38, turnoverRate: 12.1, limitUpCount: 1, latest: 31.2, change: 5.2, amount: 6.12e8, netInflow: 1.54e8, subGroup: "科创板", tag: "首板", leaderCode: "688171", leaderName: "纬德信息", leaderPrice: 31.2, leaderChangePct: 20.02 }),
          mk({ code: "000158", name: "常山北明", changePct: 10.01, speed: 0.65, volumeRatio: 8.36, turnoverRate: 18.17, limitUpCount: 6, latest: 24.6, change: 2.24, amount: 46.8e8, netInflow: 9.86e8, subGroup: "主板", tag: "6天6板", leaderCode: "000158", leaderName: "常山北明", leaderPrice: 24.6, leaderChangePct: 10.01 }),
          mk({ code: "002146", name: "荣盛发展", changePct: 4.26, speed: 3.16, volumeRatio: 1.59, turnoverRate: 6.83, latest: 1.96, change: 0.08, amount: 2.48e8, netInflow: 0.68e8, subGroup: "主板", leaderCode: "002146", leaderName: "荣盛发展", leaderPrice: 1.96, leaderChangePct: 4.26 }),
          mk({ code: "603608", name: "天创股份", changePct: 7.11, speed: 1.94, volumeRatio: 9.62, turnoverRate: 18.93, latest: 11.45, change: 0.76, amount: 16.79e8, netInflow: 2.45e8, subGroup: "主板", leaderCode: "603608", leaderName: "天创股份", leaderPrice: 11.45, leaderChangePct: 7.11 }),
          mk({ code: "600519", name: "贵州茅台", changePct: 0.54, speed: 0.11, volumeRatio: 0.75, turnoverRate: 0.24, latest: 1488.99, change: 8.0, amount: 44.04e8, netInflow: 4.12e8, subGroup: "主板", leaderCode: "600519", leaderName: "贵州茅台", leaderPrice: 1488.99, leaderChangePct: 0.54 }),
          mk({ code: "300502", name: "新易盛", changePct: -3.53, speed: 0.02, volumeRatio: 0.74, turnoverRate: 6.15, latest: 121.4, change: -4.44, amount: 167.32e8, netInflow: -5.78e8, subGroup: "创业板", leaderCode: "300502", leaderName: "新易盛", leaderPrice: 121.4, leaderChangePct: -3.53 }),
          mk({ code: "688981", name: "中芯国际", changePct: 5.12, speed: 0.74, volumeRatio: 1.92, turnoverRate: 4.82, latest: 92.6, change: 4.51, amount: 112.6e8, netInflow: 12.68e8, subGroup: "科创板", leaderCode: "688981", leaderName: "中芯国际", leaderPrice: 92.6, leaderChangePct: 5.12 }),
          mk({ code: "000802", name: "*ST京文", changePct: -4.98, speed: -0.62, volumeRatio: 1.12, turnoverRate: 3.45, latest: 3.82, change: -0.2, amount: 0.96e8, netInflow: -0.34e8, subGroup: "主板", leaderCode: "000802", leaderName: "*ST京文", leaderPrice: 3.82, leaderChangePct: -4.98 })
        ]
      };
      const matchMkt = (code: string) => {
        if (market === "all") return true;
        if (market === "sh") return /^(?:60|68)/.test(code);
        if (market === "sz") return /^(?:00|30)/.test(code);
        if (market === "main") return /^(?:60|00)/.test(code);
        if (market === "cyb") return /^30/.test(code);
        if (market === "kcb") return /^68/.test(code);
        if (market === "bj") return /^(?:43|83|87|88|92)\d{4}$/.test(code);
        return true;
      };
      const items = fixtures[category]
        .filter(item => category !== "stock" || (matchMkt(item.code) && (!excludeSt || !/^\*?ST/i.test(item.name))))
        .sort((a, b) => {
          if (sort === "asc") return (a.changePct ?? Infinity) - (b.changePct ?? Infinity);
          if (sort === "speed") return (b.speed ?? -Infinity) - (a.speed ?? -Infinity);
          if (sort === "volumeRatio") return (b.volumeRatio ?? -Infinity) - (a.volumeRatio ?? -Infinity);
          if (sort === "turnoverRate") return (b.turnoverRate ?? -Infinity) - (a.turnoverRate ?? -Infinity);
          if (sort === "limitUp") return (b.limitUpCount ?? -Infinity) - (a.limitUpCount ?? -Infinity) || (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity);
          if (sort === "inflow") return (b.netInflow ?? -Infinity) - (a.netInflow ?? -Infinity);
          if (sort === "amount") return (b.amount ?? -Infinity) - (a.amount ?? -Infinity);
          return (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity);
        });
      const rising = items.filter(i => (i.changePct ?? 0) > 0).length;
      const falling = items.filter(i => (i.changePct ?? 0) < 0).length;
      const pctItems = items.filter(i => i.changePct !== null);
      const avgChangePct = pctItems.length ? Math.round((pctItems.reduce((s, i) => s + (i.changePct || 0), 0) / pctItems.length) * 100) / 100 : null;
      const byPct = pctItems.slice().sort((a, b) => (b.changePct || 0) - (a.changePct || 0));
      const inflowItems = items.filter(i => i.netInflow !== null);
      return {
        category,
        sort,
        market,
        excludeSt,
        fetchedAt: new Date().toISOString(),
        source: "浏览器预览演示数据",
        items,
        summary: {
          total: items.length,
          rising,
          falling,
          flat: items.length - rising - falling,
          avgChangePct,
          topName: byPct[0]?.name || "",
          topChangePct: byPct[0]?.changePct ?? null,
          bottomName: byPct[byPct.length - 1]?.name || "",
          bottomChangePct: byPct[byPct.length - 1]?.changePct ?? null,
          netInflowTotal: inflowItems.length ? inflowItems.reduce((s, i) => s + (i.netInflow || 0), 0) : null,
          limitUpTotal: category === "index" ? null : 83,
          complete: category !== "concept" && category !== "index" && category !== "stock"
        }
      };
    },
    async getHotStocks(options?: { period?: "hour" | "day" }) {
      const rows: Array<[string, string, number, string, string, string[]]> = [
        ["002242", "九阳股份", -1.53, "持续上榜", "", ["净水概念", "智能家居"]],
        ["000158", "常山北明", 10.01, "5天5板", "华为昇腾+算力+词元工厂", ["算力租赁", "ERP概念"]],
        ["600410", "华胜天成", 10.0, "持续上榜", "华为算力+算力服务+此前涨幅较大", ["云计算", "网络安全"]],
        ["300750", "宁德时代", 4.82, "新进榜", "固态电池+储能订单", ["固态电池", "储能"]],
        ["603881", "数据港", 10.02, "2天2板", "算力IDC+液冷", ["东数西算", "液冷服务器"]],
        ["601318", "中国平安", 0.85, "持续上榜", "", ["保险", "MSCI中国"]]
      ];
      return {
        period: options?.period === "day" ? "day" as const : "hour" as const,
        fetchedAt: new Date().toISOString(),
        items: rows.map(([code, name, changePct, popularity, reason, concepts], i) => ({ rank: i + 1, code, name, changePct, heat: 1_600_000 - i * 120_000, rankChange: 0, reason, detail: reason, concepts, popularity })),
        source: "浏览器预览演示数据"
      };
    },
    async getMarketBreadth() {
      const buckets = [
        ["limitUp", "涨停", "up", 83], ["gt7", ">7%", "up", 115], ["5to7", "5~7%", "up", 231], ["3to5", "3~5%", "up", 585], ["0to3", "0~3%", "up", 2657],
        ["flat", "平", "flat", 154], ["0toM3", "0~-3%", "down", 1449], ["M3toM5", "-3~-5%", "down", 92], ["M5toM7", "-5~-7%", "down", 14], ["ltM7", "<-7%", "down", 4], ["limitDown", "跌停", "down", 0]
      ].map(([id, label, tone, count]) => ({ id: String(id), label: String(label), tone: tone as "up" | "down" | "flat", count: Number(count) }));
      return { date: previewShanghaiDate(), fetchedAt: new Date().toISOString(), buckets, up: 3671, down: 1559, flat: 154, total: 5384, limitUp: 83, limitDown: 0, temperature: 68, mood: "偏暖", source: "浏览器预览演示数据" };
    },
    async getMarketFundFlow(options?: { scope?: "industry" | "concept" | "stock" }) {
      const scope = options?.scope === "concept" || options?.scope === "stock" ? options.scope : "industry";
      const market = {
        name: "同花顺全A",
        updateTime: `${previewShanghaiDate()} 15:00`,
        changePct: 0.7,
        totalAmount: 16442.81e8,
        mainInflow: 4790.44e8,
        mainOutflow: 4995.76e8,
        mainNet: -205.32e8,
        mainInflowRatio: 49,
        tiers: [
          { id: "super", label: "超大单", inflow: 2324.39e8, outflow: 2406.44e8, net: -82.05e8 },
          { id: "large", label: "大单", inflow: 2466.04e8, outflow: 2589.32e8, net: -123.27e8 },
          { id: "medium", label: "中单", inflow: null, outflow: null, net: -100.56e8 },
          { id: "small", label: "小单", inflow: null, outflow: null, net: 305.83e8 }
        ]
      };
      const fixtures = {
        industry: {
          inflows: [
            { code: "881272", name: "软件开发", latest: 5621.4, changePct: 3.04, inflow: 328.4e8, outflow: 309.45e8, netInflow: 18.95e8, amount: null, turnoverRate: null, memberCount: 139, leaderCode: "688171", leaderName: "纬德信息", leaderChangePct: 20.02 },
            { code: "881169", name: "贵金属", latest: 4259.57, changePct: 2.75, inflow: 66.29e8, outflow: 53.69e8, netInflow: 12.6e8, amount: null, turnoverRate: null, memberCount: 12, leaderCode: "600547", leaderName: "山东黄金", leaderChangePct: 5.82 },
            { code: "881124", name: "通信设备", latest: 3842.1, changePct: 1.92, inflow: 218.5e8, outflow: 208.65e8, netInflow: 9.85e8, amount: null, turnoverRate: null, memberCount: 81, leaderCode: "300308", leaderName: "中际旭创", leaderChangePct: 8.42 },
            { code: "881108", name: "化学原料", latest: 2858.41, changePct: 3.51, inflow: 82.4e8, outflow: 75.98e8, netInflow: 6.42e8, amount: null, turnoverRate: null, memberCount: 59, leaderCode: "300641", leaderName: "正丹股份", leaderChangePct: 20.04 },
            { code: "881131", name: "军工电子", latest: 3190.2, changePct: 2.34, inflow: 112.0e8, outflow: 106.82e8, netInflow: 5.18e8, amount: null, turnoverRate: null, memberCount: 60, leaderCode: "300722", leaderName: "新余国科", leaderChangePct: 12.77 },
            { code: "881118", name: "自动化设备", latest: 2745.8, changePct: 1.65, inflow: 148.2e8, outflow: 144.75e8, netInflow: 3.45e8, amount: null, turnoverRate: null, memberCount: 90, leaderCode: "300124", leaderName: "汇川技术", leaderChangePct: 6.18 }
          ],
          outflows: [
            { code: "881121", name: "半导体", latest: 13570.1, changePct: -0.39, inflow: 716.27e8, outflow: 808.6e8, netInflow: -92.33e8, amount: null, turnoverRate: null, memberCount: 159, leaderCode: "688981", leaderName: "中芯国际", leaderChangePct: 5.12 },
            { code: "881128", name: "消费电子", latest: 6218.4, changePct: -0.82, inflow: 242.1e8, outflow: 284.6e8, netInflow: -42.5e8, amount: null, turnoverRate: null, memberCount: 97, leaderCode: "002475", leaderName: "立讯精密", leaderChangePct: 1.24 },
            { code: "881157", name: "证券", latest: 4120.6, changePct: -0.64, inflow: 196.4e8, outflow: 229.8e8, netInflow: -33.4e8, amount: null, turnoverRate: null, memberCount: 50, leaderCode: "300059", leaderName: "东方财富", leaderChangePct: -1.12 },
            { code: "881126", name: "汽车整车", latest: 3420.5, changePct: -0.95, inflow: 154.0e8, outflow: 179.2e8, netInflow: -25.2e8, amount: null, turnoverRate: null, memberCount: 25, leaderCode: "002594", leaderName: "比亚迪", leaderChangePct: -0.84 },
            { code: "881109", name: "化学制品", latest: 3910.2, changePct: 1.12, inflow: 185.0e8, outflow: 201.96e8, netInflow: -16.96e8, amount: null, turnoverRate: null, memberCount: 184, leaderCode: "300641", leaderName: "正丹股份", leaderChangePct: 20.04 },
            { code: "881274", name: "影视院线", latest: 1894.3, changePct: -2.2, inflow: 39.8e8, outflow: 47.13e8, netInflow: -7.33e8, amount: null, turnoverRate: null, memberCount: 20, leaderCode: "000802", leaderName: "北京文化", leaderChangePct: 2.19 }
          ]
        },
        concept: {
          inflows: [
            { code: "301577", name: "金属铜", latest: 1394.38, changePct: 1.22, inflow: 132.15e8, outflow: 117.18e8, netInflow: 14.97e8, amount: null, turnoverRate: null, memberCount: 38, leaderCode: "601899", leaderName: "紫金矿业", leaderChangePct: 3.45 },
            { code: "300756", name: "网络安全", latest: 2248.3, changePct: 3.94, inflow: 264.0e8, outflow: 249.8e8, netInflow: 14.2e8, amount: null, turnoverRate: null, memberCount: 54, leaderCode: "688171", leaderName: "纬德信息", leaderChangePct: 20.02 },
            { code: "309090", name: "华为昇腾", latest: 1924.8, changePct: 3.21, inflow: 312.4e8, outflow: 300.8e8, netInflow: 11.6e8, amount: null, turnoverRate: null, memberCount: 68, leaderCode: "000158", leaderName: "常山北明", leaderChangePct: 10.01 },
            { code: "308612", name: "液冷服务器", latest: 2110.5, changePct: 2.86, inflow: 162.5e8, outflow: 154.16e8, netInflow: 8.34e8, amount: null, turnoverRate: null, memberCount: 41, leaderCode: "002837", leaderName: "英维克", leaderChangePct: 10.01 },
            { code: "301713", name: "中船系", latest: 1842.1, changePct: 5.06, inflow: 94.2e8, outflow: 88.08e8, netInflow: 6.12e8, amount: null, turnoverRate: null, memberCount: 14, leaderCode: "301311", leaderName: "昆船智能", leaderChangePct: 20.0 },
            { code: "308869", name: "电子身份证", latest: 1412.6, changePct: 4.82, inflow: 78.4e8, outflow: 72.64e8, netInflow: 5.76e8, amount: null, turnoverRate: null, memberCount: 28, leaderCode: "301153", leaderName: "中科江南", leaderChangePct: 19.99 }
          ],
          outflows: [
            { code: "300900", name: "融资融券", latest: 1555.41, changePct: 0.59, inflow: 4464.92e8, outflow: 4872.58e8, netInflow: -407.66e8, amount: null, turnoverRate: null, memberCount: 3420, leaderCode: "601899", leaderName: "紫金矿业", leaderChangePct: 3.45 },
            { code: "308660", name: "芯片概念", latest: 2145.6, changePct: -0.42, inflow: 842.0e8, outflow: 954.2e8, netInflow: -112.2e8, amount: null, turnoverRate: null, memberCount: 310, leaderCode: "688981", leaderName: "中芯国际", leaderChangePct: 5.12 },
            { code: "308910", name: "新能源汽车", latest: 1872.3, changePct: -0.68, inflow: 624.5e8, outflow: 702.8e8, netInflow: -78.3e8, amount: null, turnoverRate: null, memberCount: 285, leaderCode: "300750", leaderName: "宁德时代", leaderChangePct: 1.85 },
            { code: "309012", name: "人工智能", latest: 2380.1, changePct: 0.24, inflow: 715.0e8, outflow: 774.4e8, netInflow: -59.4e8, amount: null, turnoverRate: null, memberCount: 260, leaderCode: "000158", leaderName: "常山北明", leaderChangePct: 10.01 },
            { code: "308745", name: "人形机器人", latest: 1945.2, changePct: -0.31, inflow: 312.6e8, outflow: 356.8e8, netInflow: -44.2e8, amount: null, turnoverRate: null, memberCount: 128, leaderCode: "300124", leaderName: "汇川技术", leaderChangePct: 6.18 },
            { code: "309118", name: "AI视频", latest: 2043.8, changePct: -1.05, inflow: 121.45e8, outflow: 152.3e8, netInflow: -30.85e8, amount: null, turnoverRate: null, memberCount: 33, leaderCode: "300418", leaderName: "昆仑万维", leaderChangePct: 1.42 }
          ]
        },
        stock: {
          inflows: [
            { code: "688981", name: "中芯国际", latest: 92.6, changePct: 5.12, inflow: 62.64e8, outflow: 49.96e8, netInflow: 12.68e8, amount: 112.6e8, turnoverRate: 4.82, memberCount: null, leaderCode: "688981", leaderName: "中芯国际", leaderChangePct: 5.12 },
            { code: "000158", name: "常山北明", latest: 24.6, changePct: 10.01, inflow: 28.33e8, outflow: 18.47e8, netInflow: 9.86e8, amount: 46.8e8, turnoverRate: 18.17, memberCount: null, leaderCode: "000158", leaderName: "常山北明", leaderChangePct: 10.01 },
            { code: "601899", name: "紫金矿业", latest: 18.42, changePct: 3.45, inflow: 26.7e8, outflow: 19.03e8, netInflow: 7.67e8, amount: 45.73e8, turnoverRate: 1.42, memberCount: null, leaderCode: "601899", leaderName: "紫金矿业", leaderChangePct: 3.45 },
            { code: "600519", name: "贵州茅台", latest: 1488.99, changePct: 0.54, inflow: 24.08e8, outflow: 19.96e8, netInflow: 4.12e8, amount: 44.04e8, turnoverRate: 0.24, memberCount: null, leaderCode: "600519", leaderName: "贵州茅台", leaderChangePct: 0.54 },
            { code: "300641", name: "正丹股份", latest: 24.8, changePct: 20.04, inflow: 10.79e8, outflow: 7.61e8, netInflow: 3.18e8, amount: 18.4e8, turnoverRate: 14.8, memberCount: null, leaderCode: "300641", leaderName: "正丹股份", leaderChangePct: 20.04 },
            { code: "603608", name: "天创股份", latest: 11.45, changePct: 7.11, inflow: 9.62e8, outflow: 7.17e8, netInflow: 2.45e8, amount: 16.79e8, turnoverRate: 18.93, memberCount: null, leaderCode: "603608", leaderName: "天创股份", leaderChangePct: 7.11 }
          ],
          outflows: [
            { code: "000034", name: "神州数码", latest: 38.42, changePct: -4.18, inflow: 24.59e8, outflow: 40.65e8, netInflow: -16.06e8, amount: 65.24e8, turnoverRate: 9.84, memberCount: null, leaderCode: "000034", leaderName: "神州数码", leaderChangePct: -4.18 },
            { code: "300502", name: "新易盛", latest: 121.4, changePct: -3.53, inflow: 80.77e8, outflow: 86.55e8, netInflow: -5.78e8, amount: 167.32e8, turnoverRate: 6.15, memberCount: null, leaderCode: "300502", leaderName: "新易盛", leaderChangePct: -3.53 },
            { code: "300059", name: "东方财富", latest: 24.18, changePct: -1.12, inflow: 42.1e8, outflow: 47.42e8, netInflow: -5.32e8, amount: 89.52e8, turnoverRate: 3.21, memberCount: null, leaderCode: "300059", leaderName: "东方财富", leaderChangePct: -1.12 },
            { code: "002594", name: "比亚迪", latest: 292.4, changePct: -0.84, inflow: 21.8e8, outflow: 26.25e8, netInflow: -4.45e8, amount: 48.05e8, turnoverRate: 0.96, memberCount: null, leaderCode: "002594", leaderName: "比亚迪", leaderChangePct: -0.84 },
            { code: "600410", name: "华胜天成", latest: 9.82, changePct: -2.45, inflow: 8.15e8, outflow: 11.4e8, netInflow: -3.25e8, amount: 19.55e8, turnoverRate: 14.2, memberCount: null, leaderCode: "600410", leaderName: "华胜天成", leaderChangePct: -2.45 },
            { code: "002242", name: "九阳股份", latest: 11.24, changePct: -1.53, inflow: 2.18e8, outflow: 3.62e8, netInflow: -1.44e8, amount: 5.8e8, turnoverRate: 2.84, memberCount: null, leaderCode: "002242", leaderName: "九阳股份", leaderChangePct: -1.53 }
          ]
        }
      };
      return {
        scope,
        fetchedAt: new Date().toISOString(),
        source: scope === "concept" ? "同花顺概念资金流（预览）" : scope === "stock" ? "同花顺个股资金流（预览）" : "同花顺行业资金流（预览）",
        market,
        inflows: fixtures[scope].inflows,
        outflows: fixtures[scope].outflows
      };
    },
    // 浏览器预览的实时推送：订阅后每 1.5 秒随机挑几个指数跳一下，用来检查跳动闪烁和推送标识。
    async subscribeIndexStream(options?: { active?: boolean }) {
      if (options?.active === false) {
        if (previewIndexTimer) { clearInterval(previewIndexTimer); previewIndexTimer = null; }
      } else if (!previewIndexTimer) {
        previewIndexTimer = setInterval(() => {
          const picked = previewIndexLatest.filter(() => Math.random() < 0.5);
          if (!picked.length) return;
          const quotes = picked.map(item => {
            item.latest = Math.round(item.latest * (1 + (Math.random() - 0.5) * 0.0008) * 100) / 100;
            const change = Math.round((item.latest - item.preClose) * 100) / 100;
            return { code: item.code, latest: item.latest, change, changePct: Math.round((change / item.preClose) * 10000) / 100 };
          });
          const tick = { at: new Date().toISOString(), atMs: Date.now(), quotes };
          previewIndexListeners.forEach(listener => listener(tick));
        }, 1500);
      }
      return { active: Boolean(previewIndexTimer), connected: previewIndexTimer ? previewIndexLatest.length : 0, total: previewIndexLatest.length, lastTickAt: "", quotes: [] };
    },
    onIndexTick(listener: (tick: { at: string; atMs: number; quotes: Array<{ code: string; latest: number; change: number; changePct: number }> }) => void) {
      previewIndexListeners.add(listener);
      return () => { previewIndexListeners.delete(listener); };
    },
    // 浏览器预览的实时封单：订阅的代码按「封死涨停」演示，封单每 1.5 秒随机增减；第 3 只演示炸板。
    async subscribeLimitSeals(input: { owner: string; codes?: string[]; active?: boolean; withHistory?: boolean }) {
      if (input.active === false) { previewSealOwners.delete(input.owner); }
      else previewSealOwners.set(input.owner, (input.codes || []).filter(code => /^\d{6}$/.test(code)));
      const codes = [...new Set([...previewSealOwners.values()].flat())];
      if (!codes.length && previewSealTimer) { clearInterval(previewSealTimer); previewSealTimer = null; }
      if (codes.length && !previewSealTimer) {
        previewSealTimer = setInterval(() => {
          const detailCodes = new Set(
            [...previewSealOwners.entries()]
              .filter(([owner]) => owner.startsWith("detail"))
              .flatMap(([, list]) => list)
          );
          const all = [...new Set([...previewSealOwners.values()].flat())];
          const items = all.filter(() => Math.random() < 0.6).map(code => {
            const state = previewSealState(code);
            state.lots = Math.max(800, Math.round(state.lots * (1 + (Math.random() - 0.55) * 0.08)));
            state.history.push({ t: Date.now(), amount: state.lots * 100 * state.limitUp, status: state.status });
            return { ...previewSealRecord(code, state, { includeQuote: detailCodes.has(code) }), point: state.history.at(-1) ?? null };
          });
          if (items.length) previewSealListeners.forEach(listener => listener({ atMs: Date.now(), at: new Date().toISOString(), items }));
        }, 1500);
      }
      const includeQuote = input.owner.startsWith("detail");
      const requested = input.active === false ? [] : (input.codes || []).filter(code => /^\d{6}$/.test(code));
      return { active: Boolean(previewSealTimer), items: requested.map(code => {
        const state = previewSealState(code);
        return { ...previewSealRecord(code, state, { includeQuote }), ...(input.withHistory ? { history: state.history.slice() } : {}) };
      }) };
    },
    onLimitSealTick(listener: (tick: LimitSealTick) => void) {
      previewSealListeners.add(listener);
      return () => { previewSealListeners.delete(listener); };
    },
    async getEtfMarket() {
      const rows: Array<[string, string, EtfItem["category"], number, number, number, number | null]> = [
        ["510300", "沪深300ETF演示", "宽基", 4.012, 0.62, 3.1e9, 4.01],
        ["588000", "科创50ETF演示", "宽基", 1.304, -1.21, 4.4e9, 1.3047],
        ["512880", "证券ETF演示", "行业主题", 1.105, 3.42, 1.2e9, 1.104],
        ["588170", "科创半导体ETF演示", "行业主题", 0.695, 2.66, 4.5e9, 0.6974],
        ["513310", "中韩半导体ETF演示", "跨境", 3.513, -2.69, 4.6e9, 3.2108],
        ["513180", "恒生科技ETF演示", "跨境", 0.721, 1.85, 2.8e9, 0.7196],
        ["518880", "黄金ETF演示", "商品", 6.88, -0.41, 2.1e9, 6.879],
        ["511260", "十年国债ETF演示", "债券", 136.08, 0.01, 4.2e8, 136.07],
        ["511880", "货币ETF演示", "货币", 100.992, 0, 5.6e9, null]
      ];
      const items: EtfItem[] = rows.map(([code, name, category, latest, changePct, amount, iopv]) => ({
        code, name, category, secid: `${code.startsWith("1") ? 0 : 1}.${code}`, latest, changePct, amount, iopv,
        t0: ["跨境", "商品", "债券", "货币"].includes(category), amplitude: category === "货币" ? 0.01 : Math.round((Math.abs(changePct) + 1.2) * 100) / 100,
        volume: Math.round(amount / latest / 100), turnover: 2.4, volumeRatio: 1.1, open: latest, preClose: latest / (1 + changePct / 100), scale: amount * 30,
        premiumPct: iopv ? Math.round((latest / iopv - 1) * 10000) / 100 : null
      }));
      const priced = items.filter(item => item.category !== "货币" && item.changePct !== null);
      return {
        fetchedAt: new Date().toISOString(), items, highPremiumPercent: 3, complete: true, warnings: ["演示数据（浏览器预览不连接东方财富）"],
        summary: { count: items.length, rising: priced.filter(item => (item.changePct ?? 0) > 0).length, falling: priced.filter(item => (item.changePct ?? 0) < 0).length, flat: priced.filter(item => item.changePct === 0).length,
          totalAmount: items.reduce((sum, item) => sum + (item.amount ?? 0), 0), highPremium: items.filter(item => (item.premiumPct ?? 0) > 3).length,
          byCategory: { 宽基: 2, 行业主题: 2, 跨境: 2, 商品: 1, 债券: 1, 货币: 1 }, t0Count: items.filter(item => item.t0).length },
        topThemes: items.filter(item => item.category === "行业主题").sort((a, b) => (b.changePct ?? 0) - (a.changePct ?? 0)).map(({ code, name, secid, changePct, amount }) => ({ code, name, secid, changePct, amount }))
      };
    },
    async getConvertibleBonds() {
      const names: [string, string, string][] = [["113052", "演示转债A", "600001"], ["123288", "演示转债B", "300101"], ["127117", "演示转债C", "002913"], ["118077", "演示转债D", "688150"], ["128136", "演示转债E", "002001"]];
      const members = names.map(([code, name, stockCode], index) => {
        const sh = code.startsWith("11");
        const latest = 108 + index * 9.7;
        return { code, name, market: (sh ? 19 : 35) as 19 | 35, stockCode, stockName: `演示正股${index + 1}`, listingDate: "2024-01-02", expireDate: `203${index}-06-30`,
          source: "discovered" as const, latest, preClose: latest / (1 + (index - 2) * 0.006), changePct: Number(((index - 2) * 0.6).toFixed(2)), amount: (index + 1) * 1.2e8,
          volume: (index + 1) * 1e6, turnover: 2 + index, amplitude: 1.1, high: latest * 1.01, low: latest * 0.99, quoteAt: new Date().toISOString(), quoteStatus: "ready" as const,
          remainingYears: 3 + index, secid: `${sh ? 1 : 0}.${code}`, thscode: `${code}.${sh ? "SH" : "SZ"}` };
      });
      return { source: "DEMO 虚构可转债，仅演示界面", fetchedAt: new Date().toISOString(), asOf: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10), members,
        upcoming: [{ code: "127120", name: "演示新券", stockCode: "002550", stockName: "演示正股", listingDate: "", expireDate: "2032-10-27" }],
        summary: { count: 5, quoted: 5, rising: 2, falling: 2, flat: 1, medianChangePct: 0, amount: 1.8e9 },
        quoteCoverage: { loaded: 5, total: 5, pending: false, complete: true },
        roster: { discoveredAt: new Date().toISOString(), feedCount: 0, discoveredCount: 5, discovering: null },
        warnings: ["浏览器预览不连接同花顺，以下为虚构数据。"] };
    },
    async getBatchQuotes(securities: BatchQuoteRequest[]) {
      const quotes: Record<string, BatchQuote> = {};
      const missing: string[] = [];
      for (const item of Array.isArray(securities) ? securities : []) {
        const code = String(item?.code || "");
        if (!/^\d{6}$/.test(code)) continue;
        const quote = buildPreviewPayload(code).quote;
        quotes[code] = {
          code, name: quote.name, latest: quote.latest, preClose: quote.preClose, open: quote.open,
          high: quote.high, low: quote.low, change: quote.change, changePct: quote.changePct,
          volumeLots: quote.volume, amount: quote.amount, turnover: quote.turnover, amplitude: quote.amplitude,
          floatMarketCap: null, totalMarketCap: null, limitUp: null, limitDown: null,
          quoteAt: quote.updatedAt, quoteDate: quote.updatedAt.slice(0, 10), tradeStatus: "trading", source: "预览数据"
        };
      }
      return { quotes, missing, source: "预览数据", fetchedAt: new Date().toISOString() };
    },
    async getSectorQuotes() {
      return { status: "unavailable" as const, fetchedAt: new Date().toISOString(), quotes: {}, sources: [],
        warnings: ["浏览器预览不连接同花顺板块行情。"] };
    },
    async analyzeSector(sector) {
      const sectorObj = typeof sector === "string" ? { name: sector } : (sector || {});
      if (sectorObj.code === "THS:BJ" || sectorObj.name === "北交所") {
        return { name: "北交所", code: "THS:BJ", boardType: "exchange", source: "preview", members: [], constituents: [],
          memberCount: null, memberCoverage: { loaded: 0, total: null, complete: false },
          warning: "浏览器预览不连接真实北交所行情，请在桌面版读取同花顺数据。", returns: { r1: null, r3: null, r5: null } };
      }
      return {
        ...sectorObj,
        source: "preview",
        score: Number(sectorObj.score || 72),
        members: previewSecurities,
        history: buildPreviewHistory(previewSecurities[0] || resolveSecurity("600519"), 90)
      };
    },
    async getProfessionalReview() {
      return {
        ...buildPreviewProfessionalReview(),
        fuyao: buildPreviewLimitEcology()
      };
    },
  };
}
