import "../../styles/theme/t-assistant.css";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ArrowDownUp, CircleAlert, Eye, EyeOff, MessagesSquare, Plus, RefreshCw, Search, Trash2, Volume2, VolumeX, WalletCards, X } from "lucide-react";
import { fmt, fmtMoney } from "../../domain/formatters";
import { formatShanghaiTime } from "../../dateUtils";
import { loadSafeLocalJson, saveSafeLocalJson } from "../../safeStorage";
import { userErrorText } from "../../userErrorText";
import { TIME_SHARE_SLOTS, timeShareSlot, type TimeShare } from "../market/timeShareModel";
import { paperRoundShares } from "../paper-simulation/paperTradingRules";
import { inferAssetType } from "../../domain/securityIdentifiers";
import { priceDecimalsOf, resolveT0, type TradingRuleSetting } from "../../domain/etfTradingRule";
import { MAX_ROUNDS, STYLE_LABELS, actionSide, calibrateTAdvice, isActionable, replayT, tBuyFee, tSellFee, type TAnalysis, type TConfig, type TMarker, type TStyle, type TTrade } from "./tEngine";
import { MAX_T_ITEMS, configBeforeRolledTradesForDate, inTradingSession, secidForCode, shanghaiClock, shanghaiDay, type TItem } from "./tStore";
import { nextTradingDay } from "../notes/notesModel";
import type { TAssistantApi, TRuntime } from "./useTAssistant";

import TToolbox, { type TToolboxDisplay } from "./TToolbox";
import { DEFAULT_CHART_PREFERENCES, isTChartPreferences } from "./tToolboxModel";
import { clampHoldingCostPrice, maskSensitiveText, type HoldingItemWithSellable } from "../collections/holdingsLedger";

const CHART_PREFERENCES_KEY = "a-stock-radar:t-toolbox-display:v1";
const COST_SYNC_STORAGE_KEY = "a-stock-radar:t-cost-synced:v1";
const MAX_COST_SYNC_ENTRIES = 40;
const InlineAiAgent = lazy(() => import("../ai-agent/AiAgentView"));

export type TCostSyncRecord = {
  tradeKey: string;
  baseCost: number;
  syncedCost: number;
  syncedShares: number;
};

type TCostSyncMap = Record<string, TCostSyncRecord>;

const isCostSyncMap = (value: unknown): value is TCostSyncMap =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function buildTTradeSyncKey(trades: ReadonlyArray<Pick<TTrade, "id" | "side" | "price" | "shares" | "time">>): string {
  return trades
    .filter(t => t.price > 0 && t.shares > 0)
    .map(t => `${t.id}:${t.side}:${t.price}:${t.shares}:${t.time}`)
    .join(",");
}

export function isTTradeSetAlreadySynced(
  record: TCostSyncRecord | undefined,
  tradeKey: string,
  currentCostPrice: number
): boolean {
  if (!record || !tradeKey || record.tradeKey !== tradeKey) return false;
  return (
    Math.abs(currentCostPrice - record.baseCost) < 0.0015 ||
    Math.abs(currentCostPrice - record.syncedCost) < 0.0015
  );
}

type Props = {
  api: TAssistantApi;
  holdings: HoldingItem[];
  live: boolean;
  privacyMask?: boolean | undefined;
  onOpenStock: (security: Security) => void;
  onToast: (message: string) => void;
  onSyncCostToHolding?: ((code: string, shares: number, newCost: number, name?: string, remainingSellable?: number) => Promise<boolean> | boolean | void) | undefined;
};

type TradeDraft = { day: string; side: "buy" | "sell"; price: string; shares: string; time: string };

const signed = (value: number, digits = 2) => `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;
const toneOf = (value: number | null | undefined) => !value ? "" : value > 0 ? "up" : "down";
const sideTone = (side: "buy" | "sell" | null) => side === "buy" ? "buy" : side === "sell" ? "sell" : "";
const clockOf = (ms: number | null) => (ms ? formatShanghaiTime(ms) : "--");

export default function TAssistantView({ api, holdings, live, privacyMask = false, onOpenStock, onToast, onSyncCostToHolding }: Props) {
  const { store, runtimes } = api;
  // Display settings are shared across stocks; the keyed detail still isolates drawings and trade drafts.
  const [preferences, setPreferences] = useState(() =>
    loadSafeLocalJson(CHART_PREFERENCES_KEY, DEFAULT_CHART_PREFERENCES, isTChartPreferences)
  );
  useEffect(() => {
    saveSafeLocalJson(CHART_PREFERENCES_KEY, preferences, isTChartPreferences);
  }, [preferences]);
  const [selected, setSelected] = useState<string>(() => store.items[0]?.code || "");
  useEffect(() => {
    if (!store.items.some(item => item.code === selected)) setSelected(store.items[0]?.code || "");
  }, [store.items, selected]);
  const item = store.items.find(entry => entry.code === selected) || null;
  const runtime = item ? runtimes[item.code] : undefined;
  const session = inTradingSession();

  const resolveHoldingBaseline = (holding: HoldingItemWithSellable, fallbackSellable = holding.sellableShares ?? 0) => {
    const existingItem = store.items.find(it => it.code === holding.code);
    const todayKey = `${shanghaiDay()}:${holding.code}`;
    const persisted = loadSafeLocalJson<TCostSyncMap>(COST_SYNC_STORAGE_KEY, {}, isCostSyncMap);
    const synced = persisted[todayKey];
    if (synced && Math.abs(holding.costPrice - synced.syncedCost) < 0.002 && holding.shares === synced.syncedShares) {
      return {
        baseShares: existingItem?.config.baseShares ?? holding.shares,
        sellableShares: existingItem?.config.sellableShares ?? fallbackSellable,
        costPrice: synced.baseCost
      };
    }
    return {
      baseShares: holding.shares,
      sellableShares: existingItem?.config.sellableShares ?? fallbackSellable,
      costPrice: holding.costPrice
    };
  };

  const add = (security: Security) => {
    const holding = holdings.find(entry => entry.code === security.code) as HoldingItemWithSellable | undefined;
    const defaultSellable = holding ? (holding.sellableShares ?? 0) : 0;
    // A股 T+1 安全约束：持仓未显式填写可卖股数时，不能假定当日买入份额可卖；当日已同步过做T成本时保留日初底仓基准成本。
    const message = api.addStock(security, holding ? resolveHoldingBaseline(holding, defaultSellable) : undefined);
    if (message) onToast(message);
    else setSelected(security.code);
  };
  const importHoldings = () => {
    const candidates = holdings.filter(entry => /^\d{6}$/.test(entry.code) && entry.shares > 0 && (!entry.assetType || entry.assetType === "stock" || entry.assetType === "etf")) as HoldingItemWithSellable[];
    if (!candidates.length) { onToast("持仓股里还没有填了股数的 A 股或 ETF"); return; }
    let added = 0;
    let updated = 0;
    let missingSellable = 0;
    const existingCodes = new Set(store.items.map(itemEntry => itemEntry.code));
    for (const entry of candidates) {
      const isNew = !existingCodes.has(entry.code);
      if (isNew && existingCodes.size >= MAX_T_ITEMS) continue;
      if (entry.sellableShares === undefined) missingSellable += 1;
      const defaultSellable = entry.sellableShares ?? 0;
      const message = api.addStock(entry, resolveHoldingBaseline(entry, defaultSellable));
      if (!message) {
        if (isNew) {
          existingCodes.add(entry.code);
          added += 1;
        } else {
          updated += 1;
        }
      }
    }
    const sellableTip = missingSellable > 0
      ? "底仓和成本已按持仓股填写（为遵守 T+1，未填可卖股数的标的未自动填「今日可卖」，核对后可手动填写或点「按底仓同步可卖」）"
      : "底仓、可卖和成本已按持仓股填写（若含今日新买请按券商核对今日开盘可卖股数）";
    onToast(`已从持仓导入 ${added} 只${updated > 0 ? `，更新 ${updated} 只` : ""}，${sellableTip}`);
    if (!selected && candidates[0]) setSelected(candidates[0].code);
  };

  return <div className="t-assistant-view">
    <header className="panel t-assistant-head">
      <div className="t-assistant-title">
        <h2><ArrowDownUp size={18} />做T助手</h2>
        <p>结合历史K线、画线、量能动能与当日分时分析底仓股，跟踪高抛低吸及未完成的T。只给提示，不会下单。</p>
      </div>
      <div className="t-assistant-actions">
        <StockAdder onAdd={add} />
        <button type="button" className="secondary-btn" onClick={importHoldings}><WalletCards size={15} />从持仓导入</button>
        <button type="button" className="secondary-btn" aria-pressed={store.voice} onClick={() => api.setVoice(!store.voice)}>{store.voice ? <Volume2 size={15} /> : <VolumeX size={15} />}{store.voice ? "语音提醒开" : "语音提醒关"}</button>
        <button type="button" className="secondary-btn" disabled={!store.items.length} onClick={() => void api.refresh()}><RefreshCw size={15} />刷新</button>
      </div>
      <div className="t-assistant-status" role="status">
        {!live ? "已暂停实时刷新（顶部「实时」开关）" : session ? "盘中：每 10 秒刷新分时，出现新信号会弹出提示" : "非交易时段：显示最近一个交易日的分时，可用来复盘参数"}
        {api.saveError && <span className="t-assistant-warn"><CircleAlert size={14} />本地保存失败，刚才的修改可能没存上</span>}
      </div>
    </header>

    {!store.items.length ? <div className="panel t-assistant-empty">
      <ArrowDownUp size={30} />
      <b>还没有跟踪的股票</b>
      <p>在上方搜索添加股票或 ETF，或点「从持仓导入」。A 股 T+1，做T需要已有底仓（当天买的当天不能卖）；跨境、商品、债券、货币 ETF 是 T+0，当天买入当天可卖。</p>
    </div> : <div className="t-assistant-layout">
      <aside className="panel t-assistant-list" aria-label="跟踪的股票">
        {store.items.map(entry => <StockRow key={entry.code} item={entry} runtime={runtimes[entry.code]} active={entry.code === selected} onSelect={() => setSelected(entry.code)} />)}
      </aside>
      {item && runtime && <StockDetail key={item.code} item={item} runtime={runtime} matchedHolding={holdings.find(h => h.code === item.code) as HoldingItemWithSellable | undefined} api={api} live={live} privacyMask={privacyMask} showReplay={store.showReplay} onOpenStock={onOpenStock} onToast={onToast} onSyncCostToHolding={onSyncCostToHolding} display={{ preferences, setPreferences }} />}
    </div>}
  </div>;
}

function StockRow({ item, runtime, active, onSelect }: { item: TItem; runtime: TRuntime | undefined; active: boolean; onSelect: () => void }) {
  const analysis = runtime?.analysis;
  const signal = analysis?.signal;
  const side = signal && isActionable(signal) ? actionSide(signal.action) : null;
  const open = analysis?.open;
  return <button type="button" className={`t-assistant-row${active ? " active" : ""}`} onClick={onSelect} aria-current={active}>
    <span className="t-assistant-row-name"><b>{item.name}</b><small>{item.code}{resolveT0(item.code, item.name, item.config.tradingRule) && <span className="t-assistant-t0-tag">T+0</span>}</small></span>
    <span className="t-assistant-row-price">
      {analysis ? <><em className={toneOf(analysis.changePct)}>{fmt(analysis.price, priceDecimalsOf(item.code))}</em><small className={toneOf(analysis.changePct)}>{signed(analysis.changePct)}%</small></> : <small>{runtime?.error ? "读取失败" : "读取中…"}</small>}
    </span>
    <span className="t-assistant-row-state">
      {signal && <span className={`t-assistant-badge ${side ? sideTone(side) : signal.strength === "normal" ? "watch" : "idle"}`}>{signal.title}</span>}
      {open && <small>{open.kind === "reverse" ? `倒T待接回 ${open.shares}` : `正T待卖出 ${open.shares}`}</small>}
    </span>
  </button>;
}

function StockDetail({ item, runtime, matchedHolding, api, live, privacyMask = false, showReplay, onOpenStock, onToast, onSyncCostToHolding, display }: { item: TItem; runtime: TRuntime; matchedHolding?: HoldingItemWithSellable | undefined; api: TAssistantApi; live: boolean; privacyMask?: boolean | undefined; showReplay: boolean; onOpenStock: (security: Security) => void; onToast: (message: string) => void; onSyncCostToHolding?: ((code: string, shares: number, newCost: number, name?: string, remainingSellable?: number) => Promise<boolean> | boolean | void) | undefined; display: TToolboxDisplay }) {
  const { analysis, share } = runtime;
  const day = share?.date || "";
  const trades = useMemo(() => (day ? api.store.trades[day]?.[item.code] || [] : []), [api.store.trades, day, item.code]);
  const effectiveConfig = useMemo(() => configBeforeRolledTradesForDate(item, trades, day), [item, trades, day]);
  const replay = useMemo(
    () => (showReplay && share ? replayT(share, { code: item.code, name: item.name }, effectiveConfig) : runtime.replay ?? null),
    [showReplay, share, item.code, item.name, effectiveConfig, runtime.replay]
  );
  const [draft, setDraft] = useState<TradeDraft | null>(null);
  const security: Security = { code: item.code, name: item.name, secid: item.secid || secidForCode(item.code), assetType: inferAssetType(item.code) === "etf" ? "etf" : "stock" };
  const digits = priceDecimalsOf(item.code);
  const t0 = resolveT0(item.code, item.name, item.config.tradingRule);
  const calibration = useMemo(() => calibrateTAdvice(share ?? null, item, analysis ?? null), [share, item, analysis]);
  const needsApply = Boolean(analysis) && (Math.abs(calibration.recommendedMinSpreadPct - item.config.minSpreadPct) >= 0.2 || calibration.recommendedStyle !== item.config.style);
  const agentContext = useMemo(() => ({
    origin: "individual_t_assistant",
    ...(item.config.costPrice > 0 ? { costPrice: item.config.costPrice } : {}),
    ...(item.config.baseShares > 0 ? { sellableRatioPct: Math.round((item.config.sellableShares / item.config.baseShares) * 100) } : {}),
    style: item.config.style,
    minSpreadPct: item.config.minSpreadPct,
    suitability: calibration.suitability,
    ...(analysis ? {
      regime: analysis.regime,
      vwap: analysis.vwap,
      sigmaPct: analysis.sigmaPct,
      hasOpenT: Boolean(analysis.open),
      settledRounds: analysis.stats.rounds,
      realizedProfit: analysis.stats.realized
    } : {})
  }), [item.config.costPrice, item.config.baseShares, item.config.sellableShares, item.config.style, item.config.minSpreadPct, calibration.suitability, analysis]);

  const [aiOpened, setAiOpened] = useState(false), [aiVisible, setAiVisible] = useState(false);
  const [toolboxCollapsed, setToolboxCollapsed] = useState(false);
  const stale = runtime.signalNote;
  const [tradeError, setTradeError] = useState("");
  const [syncedCostMap, setSyncedCostMap] = useState<TCostSyncMap>(() =>
    loadSafeLocalJson<TCostSyncMap>(COST_SYNC_STORAGE_KEY, {}, isCostSyncMap)
  );
  const [syncingCost, setSyncingCost] = useState(false);
  const syncingCostRef = useRef(false);
  const detailMountedRef = useRef(true);
  useEffect(() => {
    detailMountedRef.current = true;
    return () => { detailMountedRef.current = false; };
  }, []);

  const startDraft = (fromSignal: boolean) => {
    if (!day) return;
    const signal = analysis?.signal;
    const side = fromSignal && signal ? actionSide(signal.action) : null;
    const open = analysis?.open;
    const defaultSide = side || (open?.kind === "reverse" ? "buy" : open?.kind === "forward" ? "sell" : "sell");
    const shares = fromSignal && signal?.shares ? signal.shares : open?.shares || item.config.tShares;
    setDraft({
      day,
      side: defaultSide,
      price: analysis ? analysis.price.toFixed(digits) : "",
      shares: String(shares || ""),
      time: day === shanghaiDay() && inTradingSession() ? shanghaiClock() : analysis?.time || "10:00"
    });
  };
  const submitDraft = () => {
    if (!draft) return;
    const price = Number(draft.price), shares = Math.floor(Number(draft.shares));
    if (!(price > 0) || !(shares > 0) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time)) return;
    const error = api.addTrade(draft.day, item.code, { side: draft.side, price, shares, time: draft.time });
    setTradeError(error);
    if (!error) setDraft(null);
  };

  return <section className="t-assistant-main" aria-label={`${item.name} 做T`}>
    <div className="panel t-assistant-stock-head">
      <div>
        <h3>{item.name} <small>{item.code}</small> <span className={`t-assistant-rule-tag${t0 ? " t0" : ""}`} title={t0 ? "T+0：当天买入当天可卖，可日内回转" : "T+1：当天买入次日才能卖"}>{t0 ? "T+0" : "T+1"}</span></h3>
        {analysis && <p>
          <b className={toneOf(analysis.changePct)}>{fmt(analysis.price, digits)}</b>
          <span className={toneOf(analysis.changePct)}>{signed(analysis.changePct)}%</span>
          <span>均价 {fmt(analysis.levels.vwap, digits)}</span>
          <span>{day} {analysis.time}</span>
          <span className={`t-assistant-regime ${analysis.regime}`}>{analysis.regime === "up" ? "单边上涨" : analysis.regime === "down" ? "单边下跌" : analysis.slot < 19 ? "方向未定" : "震荡"}</span>
        </p>}
      </div>
      <div className="t-assistant-stock-actions">
        <small>更新于 {clockOf(runtime.updatedAt)}{runtime.source ? ` · ${runtime.source}` : ""}</small>
        <button type="button" className="link-btn" onClick={() => void api.refresh(item.code)} disabled={runtime.loading}><RefreshCw size={14} />刷新</button>
        <button type="button" className="link-btn" aria-expanded={!toolboxCollapsed} onClick={() => setToolboxCollapsed(v => !v)}>{toolboxCollapsed ? "展开K线工具箱" : "收起K线工具箱"}</button>
        <button type="button" className="link-btn" onClick={() => onOpenStock(security)}>个股详情</button>
        <button type="button" className="link-btn" aria-expanded={aiVisible} onClick={() => { setAiOpened(true); setAiVisible(true); }}><MessagesSquare size={14} />问 AI 做T思路</button>
        <button type="button" className="link-btn danger" onClick={() => api.removeStock(item.code)}><X size={14} />不再跟踪</button>
      </div>
    </div>

    {aiOpened && <section className="panel t-inline-ai" aria-label="做T AI分析" hidden={!aiVisible}>
      <div className="t-inline-ai-actions"><button type="button" className="link-btn" onClick={() => setAiVisible(false)}>收起AI分析</button></div>
      <Suspense fallback={<p role="status">正在打开AI分析…</p>}><InlineAiAgent embeddedFocus={{ code: item.code, name: item.name }} userContext={agentContext} /></Suspense>
    </section>}

    {runtime.previousOpenNote && <div className="warning-banner" role="alert"><CircleAlert size={17} />{runtime.previousOpenNote}</div>}
    {stale && <div className="warning-banner" role="alert"><CircleAlert size={17} />{stale}</div>}
    {runtime.error && <div className="warning-banner" role="alert"><CircleAlert size={17} />分时读取失败：{runtime.error}{share ? "（显示上次成功读取的数据）" : ""}</div>}
    {!analysis ? <div className="panel t-assistant-loading">{runtime.loading ? "正在读取分时…" : "暂无分时数据"}</div> : <>
      <div className="panel t-assistant-diagnosis" aria-label="智能做T诊断">
        <div className="t-assistant-diagnosis-info">
          <span className={`t-assistant-diagnosis-badge ${calibration.suitability === "适宜正T" ? "buy" : calibration.suitability === "适宜反T" ? "sell" : "warn"}`}>{calibration.suitability}</span>
          {typeof calibration.dailyVolatilityPct === "number" && <small className="t-assistant-winrate">10日均振幅 {calibration.dailyVolatilityPct.toFixed(1)}%</small>}
          {calibration.historicalWinRatePct !== null && <small className="t-assistant-winrate">累计{calibration.totalRounds ? ` ${calibration.totalRounds} 轮` : ""}胜率 {calibration.historicalWinRatePct}%</small>}
          <p>{calibration.reason}</p>
        </div>
        {needsApply && <button type="button" className="secondary-btn" onClick={() => api.updateConfig(item.code, { style: calibration.recommendedStyle, minSpreadPct: calibration.recommendedMinSpreadPct })}>一键套用建议参数（{STYLE_LABELS[calibration.recommendedStyle]} · {calibration.recommendedMinSpreadPct.toFixed(1)}%）</button>}
      </div>
      <div className="t-assistant-grid">
        <SignalCard
          analysis={analysis}
          item={item}
          t0={t0}
          referenceNote={runtime.signalNote}
          onUnlockSellable={nextSellable => {
            api.updateConfig(item.code, { sellableShares: nextSellable });
            onToast(`已将 ${item.name} 今日可卖更新为 ${nextSellable} 股`);
          }}
          onRecord={() => startDraft(true)}
        />
        {(() => {
          const validTrades = trades.filter(t => t.price > 0 && t.shares > 0);
          const netDelta = validTrades.reduce((acc, t) => acc + (t.side === "buy" ? t.shares : -t.shares), 0);
          const postTShares = Math.max(0, effectiveConfig.baseShares + netDelta);
          const syncSlotKey = day ? `${day}:${item.code}` : "";
          const tradeKey = buildTTradeSyncKey(validTrades);
          const costSynced = Boolean(syncSlotKey && isTTradeSetAlreadySynced(syncedCostMap[syncSlotKey], tradeKey, effectiveConfig.costPrice));
          const canComputeCost = Boolean(
            onSyncCostToHolding &&
            validTrades.length > 0 &&
            effectiveConfig.costPrice > 0 &&
            postTShares > 0 &&
            (netDelta !== 0 || (analysis.stats.newCost !== null && Number.isFinite(analysis.stats.newCost)))
          );
          const handleSyncCost = canComputeCost && onSyncCostToHolding
            ? () => {
                if (syncingCostRef.current) return;
                if (costSynced) {
                  onToast("当前成交记录已同步到持仓，无需重复同步");
                  return;
                }
                let rawPostTCost: number;
                if (netDelta === 0 && analysis.stats.newCost !== null && Number.isFinite(analysis.stats.newCost)) {
                  rawPostTCost = analysis.stats.newCost;
                } else {
                  let buyCashOutflow = 0;
                  let sellCashInflow = 0;
                  for (const t of validTrades) {
                    const gross = t.price * t.shares;
                    if (t.side === "buy") {
                      buyCashOutflow += gross + tBuyFee(gross, effectiveConfig.commissionPercent, item.code);
                    } else {
                      sellCashInflow += gross - tSellFee(gross, effectiveConfig.commissionPercent, item.code);
                    }
                  }
                  rawPostTCost = (effectiveConfig.baseShares * effectiveConfig.costPrice + buyCashOutflow - sellCashInflow) / postTShares;
                }
                const clampedNewCost = clampHoldingCostPrice(rawPostTCost);
                const t0 = resolveT0(item.code, item.name, effectiveConfig.tradingRule);
                const t1Unlocked = Boolean(day && /^\d{4}-\d{2}-\d{2}$/.test(day) && nextTradingDay(day) <= shanghaiDay());
                const remainingSellable = t0 || t1Unlocked
                  ? postTShares
                  : Math.max(0, Math.min(postTShares, effectiveConfig.sellableShares - analysis.stats.soldShares));
                syncingCostRef.current = true;
                setSyncingCost(true);
                void Promise.resolve(onSyncCostToHolding(item.code, postTShares, clampedNewCost, item.name, remainingSellable))
                  .then(result => {
                    if (result === false || !syncSlotKey) return;
                    const persisted = loadSafeLocalJson<TCostSyncMap>(COST_SYNC_STORAGE_KEY, {}, isCostSyncMap);
                    const entries = Object.entries({
                      ...persisted,
                      [syncSlotKey]: {
                        tradeKey,
                        baseCost: effectiveConfig.costPrice,
                        syncedCost: clampedNewCost,
                        syncedShares: postTShares
                      }
                    }).slice(-MAX_COST_SYNC_ENTRIES);
                    const nextMap = Object.fromEntries(entries);
                    saveSafeLocalJson(COST_SYNC_STORAGE_KEY, nextMap, isCostSyncMap);
                    if (detailMountedRef.current) setSyncedCostMap(nextMap);
                  })
                  .catch(error => {
                    onToast(userErrorText(error, "成本同步到持仓失败"));
                  })
                  .finally(() => {
                    syncingCostRef.current = false;
                    if (detailMountedRef.current) setSyncingCost(false);
                  });
              }
            : undefined;
          return (
            <LevelsCard
              analysis={analysis}
              privacyMask={privacyMask}
              onSyncCost={handleSyncCost}
              canSyncCost={canComputeCost}
              costSynced={costSynced}
              syncingCost={syncingCost}
            />
          );
        })()}
      </div>
      <div className="panel t-assistant-chart-panel">
        <div className="t-assistant-chart-head">
          <b>分时与做T区间</b>
          <span className="t-assistant-legend"><i className="price" />价格<i className="vwap" />均价<i className="band" />上下轨<i className="trade" />我的成交{showReplay && <><i className="virtual" />信号回放</>}</span>
          <button type="button" className="link-btn" onClick={() => api.setShowReplay(!showReplay)}>{showReplay ? <EyeOff size={14} /> : <Eye size={14} />}{showReplay ? "隐藏回放" : "显示回放"}</button>
        </div>
        {share && <TChart share={share} analysis={analysis} trades={trades} markers={showReplay ? replay?.markers || [] : []} />}
        {showReplay && replay && (item.config.sellableShares > 0 || (t0 && item.config.tShares > 0)) && <p className="t-assistant-note">信号回放：如果今天从开盘起完全按提示做（每次 {item.config.tShares} 股），共完成 {replay.rounds} 次T，模拟盈亏 <b className={toneOf(replay.realized)}>{signed(replay.realized, 0)} 元</b>（已扣模型手续费，未计滑点和排队）{replay.open ? `，还有${replay.open.kind === "reverse" ? "倒T未接回" : "正T未卖出"} ${replay.open.shares} 股` : ""}。回放按分钟报价假设成交，仅核对规则，不是收益预测；未完成T的浮动盈亏未计入。</p>}
      </div>
      {tradeError && <p className="warning-banner" role="alert">{tradeError}</p>}
      <div className="t-assistant-grid">
        <TradesCard analysis={analysis} trades={trades} day={day} item={item} draft={draft} setDraft={setDraft} startDraft={() => startDraft(false)} submitDraft={submitDraft} onRemove={id => api.removeTrade(day, item.code, id)} />
        <ConfigCard
          item={item}
          matchedHolding={matchedHolding}
          onChange={patch => api.updateConfig(item.code, patch)}
          onResyncHolding={holding => {
            api.updateConfig(item.code, {
              baseShares: holding.shares,
              ...(holding.costPrice > 0 ? { costPrice: holding.costPrice } : {}),
              ...(typeof holding.sellableShares === "number" ? { sellableShares: holding.sellableShares } : {})
            });
            onToast(`已从实盘持仓刷新 ${item.name} 底仓与成本`);
          }}
        />
      </div>
    </>}
    <div className="t-toolbox-host" hidden={toolboxCollapsed}>
      <TToolbox security={security} live={live} analysis={analysis} display={display} />
    </div>
    <p className="t-assistant-disclaimer">做T提示由分时均价线、波动带、量能和当日格局按固定规则算出，会有误判；单边行情里做T容易卖飞或越买越跌。软件不会下单，成交请在券商软件里自行完成后回来登记。</p>
  </section>;
}

function SignalCard({ analysis, item, t0, referenceNote, onUnlockSellable, onRecord }: {
  analysis: TAnalysis;
  item: TItem;
  t0: boolean;
  referenceNote: string;
  onUnlockSellable: (shares: number) => void;
  onRecord: () => void;
}) {
  const { signal } = analysis;
  const actionable = !referenceNote && isActionable(signal);
  const side = actionable ? actionSide(signal.action) : null;
  const zeroSellableTrap = !t0 && item.config.baseShares > 0 && item.config.sellableShares === 0;
  const halfSellable = zeroSellableTrap ? paperRoundShares(item.code, item.config.baseShares / 2) : 0;
  return <div className={`panel t-assistant-signal ${sideTone(side)} ${signal.strength}`} aria-live="polite">
    <div className="t-assistant-signal-top">
      <span className="t-assistant-signal-kicker">{referenceNote ? "历史参考 / 待核对" : actionable ? (signal.strength === "strong" ? "强提示" : "提示") : signal.strength === "normal" ? "留意" : "当前"}</span>
      <h3>{signal.title}</h3>
      {actionable && <p className="t-assistant-signal-order">{side === "sell" ? "卖出" : "买入"} <b>{signal.shares}</b> 股 · 参考价 <b>{fmt(signal.price, analysis.priceDigits ?? 2)}</b></p>}
    </div>
    <ul>{signal.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
    {zeroSellableTrap && (
      <div className="t-assistant-unlock-bar">
        <span>当前「今日可卖」为 0 股（T+1 默认不假定新仓可卖，已暂停高抛反T提示）：</span>
        <button type="button" className="t-assistant-pill" onClick={() => onUnlockSellable(item.config.baseShares)}>
          非今日新买 · 按底仓全解锁（{item.config.baseShares} 股）
        </button>
        {halfSellable > 0 && halfSellable < item.config.baseShares && (
          <button type="button" className="t-assistant-pill" onClick={() => onUnlockSellable(halfSellable)}>
            半仓可卖（{halfSellable} 股）
          </button>
        )}
      </div>
    )}
    {actionable && <button type="button" className="primary-btn" onClick={onRecord}><Plus size={15} />我已成交，登记一笔</button>}
  </div>;
}

function LevelsCard({ analysis, privacyMask = false, onSyncCost, canSyncCost = false, costSynced = false, syncingCost = false }: { analysis: TAnalysis; privacyMask?: boolean | undefined; onSyncCost?: (() => void) | undefined; canSyncCost?: boolean; costSynced?: boolean; syncingCost?: boolean }) {
  const { levels, open, stats } = analysis;
  const d = analysis.priceDigits ?? 2;
  const rows: Array<[string, number | null, string]> = [
    ["上轨（高抛区）", levels.upper, "sell"], ["均价线", levels.vwap, ""], ["下轨（低吸区）", levels.lower, "buy"],
    ...(open ? [[open.kind === "reverse" ? "接回价" : "卖出价", open.kind === "reverse" ? levels.buyTarget : levels.sellTarget, open.kind === "reverse" ? "buy" : "sell"], ["止损价", levels.stop, ""]] as Array<[string, number | null, string]> : [])
  ];
  return <div className="panel t-assistant-levels">
    <h4>关键价位</h4>
    <dl>
      {rows.filter(([, value]) => value !== null).map(([label, value, tone]) => <div key={label}><dt>{label}</dt><dd className={tone}>{fmt(value, d)}</dd></div>)}
      <div><dt>今日最高 / 最低</dt><dd>{fmt(levels.high, d)} / {fmt(levels.low, d)}</dd></div>
      {levels.limitUp !== null && <div><dt>涨停 / 跌停</dt><dd>{fmt(levels.limitUp, d)} / {fmt(levels.limitDown, d)}</dd></div>}
      <div><dt>波动带宽</dt><dd>±{analysis.bandPct.toFixed(2)}%</dd></div>
      <div><dt>近 5 分钟量能</dt><dd>{analysis.volumeRatio.toFixed(1)} 倍</dd></div>
    </dl>
    <h4>今日做T</h4>
    <dl>
      <div><dt>完成次数</dt><dd>{stats.rounds} 次</dd></div>
      <div><dt>{open ? "已完成做T盈亏（扣费）" : "做T盈亏（扣费）"}</dt><dd className={toneOf(stats.realized)}>{maskSensitiveText(`${signed(stats.realized, 2)} 元`, privacyMask)}</dd></div>
      <div><dt>手续费</dt><dd>{maskSensitiveText(`${fmt(stats.fees)} 元`, privacyMask)}</dd></div>
      <div><dt>每股成本降低</dt><dd className={toneOf(stats.costReduction)}>{signed(stats.costReduction, 3)}</dd></div>
      {stats.newCost !== null && <div><dt>做T后成本</dt><dd>{fmt(stats.newCost, 3)}</dd></div>}
    </dl>
    {canSyncCost && onSyncCost && (
      <div className="t-assistant-config-sync">
        <button
          type="button"
          className="secondary-btn"
          disabled={costSynced || syncingCost}
          title={costSynced ? "当前成交已同步至持仓；新增或调整成交后可再次同步" : undefined}
          onClick={onSyncCost}
        >
          <WalletCards size={14} />{costSynced ? "当前成交已同步到持仓" : syncingCost ? "正在同步…" : "同步新成本到持仓"}
        </button>
      </div>
    )}
  </div>;
}

function TradesCard({ analysis, trades, day, item, draft, setDraft, startDraft, submitDraft, onRemove }: {
  analysis: TAnalysis; trades: TTrade[]; day: string; item: TItem;
  draft: TradeDraft | null;
  setDraft: (draft: TradeDraft | null) => void;
  startDraft: () => void; submitDraft: () => void; onRemove: (id: string) => void;
}) {
  const sorted = [...trades].sort((a, b) => a.time.localeCompare(b.time));
  const open = analysis.open;
  const d = priceDecimalsOf(item.code);
  const validPrice = Boolean(draft && Number(draft.price) > 0);
  const validShares = Boolean(draft && Math.floor(Number(draft.shares)) > 0);
  const validTime = Boolean(draft && /^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time));
  const valid = Boolean(draft && validPrice && validShares && validTime);
  const pricePresets = useMemo(() => {
    const list: Array<{ label: string; value: string }> = [];
    const push = (label: string, val: number | null) => {
      if (typeof val === "number" && Number.isFinite(val) && val > 0) {
        list.push({ label, value: val.toFixed(d) });
      }
    };
    push("现价", analysis.price);
    push("均价", analysis.levels.vwap);
    push("上轨", analysis.levels.upper);
    push("下轨", analysis.levels.lower);
    if (open) push(open.kind === "reverse" ? "接回目标" : "卖出目标", open.kind === "reverse" ? analysis.levels.buyTarget : analysis.levels.sellTarget);
    return list;
  }, [analysis.levels.buyTarget, analysis.levels.lower, analysis.levels.sellTarget, analysis.levels.upper, analysis.levels.vwap, analysis.price, d, open]);

  const sharePresets = useMemo(() => {
    const seen = new Set<number>();
    const list: Array<{ label: string; shares: number }> = [];
    const push = (label: string, qty: number) => {
      const n = Math.floor(qty);
      if (n > 0 && !seen.has(n)) {
        seen.add(n);
        list.push({ label, shares: n });
      }
    };
    if (open?.shares) push(open.kind === "reverse" ? `接回未完T(${open.shares})` : `平正T(${open.shares})`, open.shares);
    if (item.config.tShares > 0) push(`单次T(${item.config.tShares})`, item.config.tShares);
    if (item.config.baseShares > 0) {
      push("1/3底仓", paperRoundShares(item.code, item.config.baseShares / 3));
      push("半仓", paperRoundShares(item.code, item.config.baseShares / 2));
    }
    const remSellable = Math.max(0, item.config.sellableShares - analysis.stats.soldShares);
    if (remSellable > 0) push(`剩余可卖(${remSellable})`, remSellable);
    return list;
  }, [analysis.stats.soldShares, item.code, item.config.baseShares, item.config.sellableShares, item.config.tShares, open]);

  return <div className="panel t-assistant-trades">
    <div className="t-assistant-card-head">
      <h4>{day} 成交登记</h4>
      {!draft && <button type="button" className="secondary-btn" onClick={startDraft}><Plus size={14} />登记成交</button>}
    </div>
    {open && <p className="t-assistant-open">{open.kind === "reverse" ? `倒T进行中：${open.time} 卖出 ${open.shares} 股，均价 ${fmt(open.price, d)}，等回落接回` : `正T进行中：${open.time} 买入 ${open.shares} 股，均价 ${fmt(open.price, d)}，${analysis.t0 ? "等反弹卖出（T+0 当天可卖）" : "等反弹卖出等量底仓"}`}</p>}
    {draft && <form className="t-assistant-form" onSubmit={event => { event.preventDefault(); submitDraft(); }}>
      <p className="t-assistant-muted">成交日期 {draft.day}</p>
      <div className="t-assistant-side" role="radiogroup" aria-label="买卖方向">
        <button type="button" role="radio" aria-checked={draft.side === "sell"} className={draft.side === "sell" ? "active sell" : ""} onClick={() => setDraft({ ...draft, side: "sell" })}>卖出</button>
        <button type="button" role="radio" aria-checked={draft.side === "buy"} className={draft.side === "buy" ? "active buy" : ""} onClick={() => setDraft({ ...draft, side: "buy" })}>买入</button>
      </div>
      <label>价格<input inputMode="decimal" value={draft.price} onChange={event => setDraft({ ...draft, price: event.target.value })} /></label>
      <label>股数<input inputMode="numeric" value={draft.shares} onChange={event => setDraft({ ...draft, shares: event.target.value })} /></label>
      <label>时间<input value={draft.time} placeholder="10:05" maxLength={5} onChange={event => setDraft({ ...draft, time: event.target.value })} /></label>
      <button type="submit" className="primary-btn" disabled={!valid}>保存</button>
      <button type="button" className="secondary-btn" onClick={() => setDraft(null)}>取消</button>
      <div className="t-assistant-draft-helpers">
        {pricePresets.length > 0 && (
          <div className="t-assistant-pill-row">
            <span className="t-assistant-pill-label">快捷填价：</span>
            {pricePresets.map(p => (
              <button key={p.label} type="button" className={`t-assistant-pill${draft.price === p.value ? " active" : ""}`} onClick={() => setDraft({ ...draft, price: p.value })}>
                {p.label} {p.value}
              </button>
            ))}
          </div>
        )}
        {sharePresets.length > 0 && (
          <div className="t-assistant-pill-row">
            <span className="t-assistant-pill-label">快捷股数：</span>
            {sharePresets.map(s => (
              <button key={s.label} type="button" className={`t-assistant-pill${draft.shares === String(s.shares) ? " active" : ""}`} onClick={() => setDraft({ ...draft, shares: String(s.shares) })}>
                {s.label}
              </button>
            ))}
          </div>
        )}
        {!valid ? (
          <p className="t-assistant-draft-hint warn">
            {!validPrice ? "请填写大于 0 的成交价格" : !validShares ? "请填写大于 0 的成交股数" : "时间请按 HH:MM 格式填写（如 10:05）"}
          </p>
        ) : (
          <p className="t-assistant-draft-hint">
            本笔金额 ¥{fmtMoney(Number(draft.price) * Math.floor(Number(draft.shares)))} · 预估单边费用 ¥{fmt(
              draft.side === "buy"
                ? tBuyFee(Number(draft.price) * Math.floor(Number(draft.shares)), item.config.commissionPercent, item.code)
                : tSellFee(Number(draft.price) * Math.floor(Number(draft.shares)), item.config.commissionPercent, item.code)
            )}
          </p>
        )}
      </div>
    </form>}
    {sorted.length ? <table className="t-assistant-table">
      <thead><tr><th>时间</th><th>方向</th><th>价格</th><th>股数</th><th>金额</th><th aria-label="操作" /></tr></thead>
      <tbody>{sorted.map(trade => <tr key={trade.id}>
        <td>{trade.time}</td>
        <td className={trade.side}>{trade.side === "sell" ? "卖出" : "买入"}</td>
        <td>{fmt(trade.price, d)}</td>
        <td>{trade.shares}</td>
        <td>{fmtMoney(trade.price * trade.shares)}</td>
        <td><button type="button" className="icon-btn" aria-label={`删除 ${trade.time} 的成交`} onClick={() => onRemove(trade.id)}><Trash2 size={14} /></button></td>
      </tr>)}</tbody>
    </table> : !draft && <p className="t-assistant-muted">今天还没有登记成交。在券商软件里成交后，回来登记价格和股数，助手会跟踪这笔T什么时候该接回或卖出，并算出降低了多少成本。</p>}
    <p className="t-assistant-muted">每天最多提示 {MAX_ROUNDS[item.config.style]} 次T（{STYLE_LABELS[item.config.style]}）；14:45 以后只提示收尾，不再开新T。</p>
  </div>;
}

function ConfigCard({ item, matchedHolding, onChange, onResyncHolding }: {
  item: TItem;
  matchedHolding?: HoldingItemWithSellable | undefined;
  onChange: (patch: Partial<TConfig>) => void;
  onResyncHolding?: ((holding: HoldingItemWithSellable) => void) | undefined;
}) {
  const { config } = item;
  const [text, setText] = useState(() => toText(config));
  useEffect(() => { setText(toText(config)); }, [config]);
  const commit = (key: keyof ReturnType<typeof toText>) => {
    const value = Number(text[key]);
    if (!Number.isFinite(value) || value < 0) { setText(toText(config)); return; }
    onChange({ [key]: value } as Partial<TConfig>);
  };
  const field = (key: keyof ReturnType<typeof toText>, label: string, hint: string) => <label>
    <span>{label}</span>
    <input inputMode="decimal" value={text[key]} onChange={event => setText({ ...text, [key]: event.target.value })} onBlur={() => commit(key)}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => { if (event.key === "Enter") (event.target as HTMLInputElement).blur(); }} />
    <small>{hint}</small>
  </label>;
  const suggest = paperRoundShares(item.code, config.baseShares / 3);
  const detected = resolveT0(item.code, item.name, "auto");
  const t0 = resolveT0(item.code, item.name, config.tradingRule);
  const holdingDrifted = Boolean(
    matchedHolding &&
    matchedHolding.shares > 0 &&
    (matchedHolding.shares !== config.baseShares || Math.abs(matchedHolding.costPrice - config.costPrice) >= 0.002)
  );
  return <div className="panel t-assistant-config">
    <h4>持仓与参数</h4>
    <div className="t-assistant-fields">
      {field("baseShares", "底仓股数", "现在持有的总股数")}
      {field("sellableShares", "今日可卖", t0 ? "填今日开盘可卖股数；T+0 下登记的买入当天就能卖，会自动加回" : "填今日开盘可卖股数，登记的卖出会自动扣除；当天买入不可卖")}
      {field("costPrice", "成本价", "用来算做T后的新成本，可不填")}
      {field("tShares", "每次做T股数", suggest > 0 ? `建议底仓的三分之一左右，约 ${suggest} 股` : t0 ? "T+0 没有底仓也能先买后卖，填每次买入的股数" : "一般取底仓的三分之一")}
      {field("minSpreadPct", "最小净价差 %", "扣双边费用后的目标；最低佣金按每笔5元计算，未计滑点")}
      <label>
        <span>风格</span>
        <select value={config.style} onChange={event => onChange({ style: event.target.value as TStyle })}>
          {(Object.keys(STYLE_LABELS) as TStyle[]).map(style => <option key={style} value={style}>{STYLE_LABELS[style]}</option>)}
        </select>
        <small>{config.style === "steady" ? "波动带更宽、信号更少，每天最多 2 次" : config.style === "active" ? "波动带更窄、信号更多，每天最多 4 次" : "默认，每天最多 3 次"}</small>
      </label>
      <label>
        <span>交易规则</span>
        <select value={config.tradingRule} onChange={event => onChange({ tradingRule: event.target.value as TradingRuleSetting })}>
          <option value="auto">自动识别（{detected ? "T+0" : "T+1"}）</option>
          <option value="t0">按 T+0</option>
          <option value="t1">按 T+1</option>
        </select>
        <small>{t0 ? "T+0：当天买入当天可卖；跨境、商品、债券、货币 ETF 适用" : "T+1：当天买入次日才能卖；股票和 A 股股票型 ETF 适用"}。自动识别按代码和名称判断，与券商不符时手动改。</small>
      </label>
    </div>
    {(holdingDrifted || (config.baseShares > 0 && config.sellableShares !== config.baseShares)) && <div className="t-assistant-config-sync">
      {holdingDrifted && matchedHolding && onResyncHolding && (
        <button type="button" className="link-btn" onClick={() => onResyncHolding(matchedHolding)}>
          从实盘持仓同步底仓与成本（{matchedHolding.shares} 股 @ ¥{fmt(matchedHolding.costPrice)}）
        </button>
      )}
      {config.baseShares > 0 && config.sellableShares !== config.baseShares && (
        <button type="button" className="link-btn" onClick={() => onChange({ sellableShares: config.baseShares })}>按底仓同步可卖（{config.baseShares} 股）</button>
      )}
    </div>}
    <p className="t-assistant-muted">开盘15分钟不新开T；回到均价的空间须覆盖费用与净价差，连续两次价格转向才确认。止损按价格风险触发，不保证成交；请每日核对可卖底仓。{t0 ? "场内基金免印花税和过户费，价格按 0.001 元计。" : ""}</p>
  </div>;
}

function toText(config: TConfig) {
  return {
    baseShares: String(config.baseShares || ""), sellableShares: String(config.sellableShares || ""), costPrice: config.costPrice ? String(config.costPrice) : "",
    tShares: String(config.tShares || ""), minSpreadPct: String(config.minSpreadPct)
  };
}

const W = 760, H = 280, PX = 46, PY = 14;
const TICKS: Array<[number, string]> = [[0, "09:30"], [60, "10:30"], [120, "11:30/13:00"], [180, "14:00"], [240, "15:00"]];

/** 分时 + 均价线 + 当前上下轨与目标价 + 成交标记。 */
function TChart({ share, analysis, trades, markers }: { share: TimeShare; analysis: TAnalysis; trades: TTrade[]; markers: TMarker[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const rectRef = useRef<{ left: number; width: number } | null>(null);
  const hoverRafRef = useRef<number | null>(null);
  const pendingSlotRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (hoverRafRef.current !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(hoverRafRef.current);
    }
  }, []);
  const { points, preClose } = share;
  const { levels } = analysis;
  const d = analysis.priceDigits ?? 2;
  const { min, max, priceLine, averageLine, lastSlot, ticks } = useMemo(() => {
    const lines = [levels.upper, levels.lower, levels.sellTarget, levels.buyTarget, levels.stop].filter((value): value is number => typeof value === "number" && value > 0);
    let minRaw = preClose;
    let maxRaw = preClose;
    for (const v of lines) {
      if (v < minRaw) minRaw = v;
      if (v > maxRaw) maxRaw = v;
    }
    for (const p of points) {
      if (p.price < minRaw) minRaw = p.price;
      if (p.price > maxRaw) maxRaw = p.price;
      if (p.average < minRaw) minRaw = p.average;
      if (p.average > maxRaw) maxRaw = p.average;
    }
    const pad = Math.max((maxRaw - minRaw) * 0.08, preClose * 0.002);
    const lo = minRaw - pad, hi = maxRaw + pad;
    const xAt = (slot: number) => PX + (slot / (TIME_SHARE_SLOTS - 1)) * (W - PX * 2);
    const yAt = (price: number) => PY + ((hi - price) / Math.max(1e-9, hi - lo)) * (H - PY * 2);
    return {
      min: lo,
      max: hi,
      priceLine: points.map(point => `${xAt(point.slot).toFixed(1)},${yAt(point.price).toFixed(1)}`).join(" "),
      averageLine: points.map(point => `${xAt(point.slot).toFixed(1)},${yAt(point.average).toFixed(1)}`).join(" "),
      lastSlot: points.at(-1)!.slot,
      ticks: Array.from({ length: 5 }, (_, index) => lo + ((hi - lo) * index) / 4)
    };
  }, [points, preClose, levels.upper, levels.lower, levels.sellTarget, levels.buyTarget, levels.stop]);
  const x = (slot: number) => PX + (slot / (TIME_SHARE_SLOTS - 1)) * (W - PX * 2);
  const y = (price: number) => PY + ((max - price) / Math.max(1e-9, max - min)) * (H - PY * 2);
  const selected = hover === null ? null : points.reduce((best, point) => Math.abs(point.slot - hover) < Math.abs(best.slot - hover) ? point : best, points[0]!);
  const cacheRect = (event: MouseEvent<SVGSVGElement>) => {
    const r = event.currentTarget.getBoundingClientRect();
    rectRef.current = { left: r.left, width: r.width };
    return rectRef.current;
  };
  const move = (event: MouseEvent<SVGSVGElement>) => {
    const rect = rectRef.current && rectRef.current.width > 0 ? rectRef.current : cacheRect(event);
    if (rect.width <= 0) return;
    const slot = Math.round((((event.clientX - rect.left) / rect.width) * W - PX) / (W - PX * 2) * (TIME_SHARE_SLOTS - 1));
    pendingSlotRef.current = Math.max(0, Math.min(lastSlot, slot));
    if (hoverRafRef.current === null) {
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        hoverRafRef.current = window.requestAnimationFrame(() => {
          hoverRafRef.current = null;
          setHover(pendingSlotRef.current);
        });
      } else {
        setHover(pendingSlotRef.current);
      }
    }
  };
  const leave = () => {
    rectRef.current = null;
    pendingSlotRef.current = null;
    if (hoverRafRef.current !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
    setHover(null);
  };
  const userMarks = useMemo(
    () => trades.map(trade => ({ trade, slot: timeShareSlot(trade.time) })).filter((entry): entry is { trade: TTrade; slot: number } => entry.slot !== null),
    [trades]
  );
  const level = (value: number | null, className: string, label: string) => value && value > 0 ? <g className={`t-chart-level ${className}`}>
    <line x1={PX} x2={W - PX} y1={y(value)} y2={y(value)} />
    <text x={W - PX + 4} y={y(value) + 4}>{label}</text>
  </g> : null;
  return <div className="t-chart">
    <div className="t-chart-strip">
      {selected ? <>
        <b>{selected.time}</b><span>价格 <em className={toneOf(selected.price - preClose)}>{fmt(selected.price, d)}</em></span>
        <span>均价 <em>{fmt(selected.average, d)}</em></span><span>偏离 <em>{signed((selected.price / selected.average - 1) * 100)}%</em></span><span>量 <em>{fmtMoney(selected.volume)}手</em></span>
      </> : <><b>{analysis.time}</b><span>现价 <em className={toneOf(analysis.changePct)}>{fmt(analysis.price, d)}</em></span><span>偏离均价 <em>{signed(analysis.deviationPct)}%</em></span><span>昨收 <em>{fmt(preClose, d)}</em></span></>}
    </div>
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="分时走势与做T区间" onMouseEnter={cacheRect} onMouseMove={move} onMouseLeave={leave}>
      <rect x={PX} y={y(levels.upper)} width={W - PX * 2} height={Math.max(0, y(levels.lower) - y(levels.upper))} className="t-chart-band" />
      {ticks.map((value, index) => <g key={index}>
        <line x1={PX} x2={W - PX} y1={y(value)} y2={y(value)} className="t-chart-grid" />
        <text x={PX - 4} y={y(value) + 4} textAnchor="end" className={`chart-axis-text ${toneOf(value - preClose)}`}>{fmt(value, d)}</text>
      </g>)}
      {TICKS.slice(1, -1).map(([slot]) => <line key={slot} x1={x(slot)} x2={x(slot)} y1={PY} y2={H - PY} className="t-chart-grid" />)}
      <line x1={PX} x2={W - PX} y1={y(preClose)} y2={y(preClose)} className="t-chart-preclose" />
      {level(levels.upper, "upper", "上轨")}
      {level(levels.lower, "lower", "下轨")}
      {analysis.open && level(analysis.open.kind === "reverse" ? levels.buyTarget : levels.sellTarget, analysis.open.kind === "reverse" ? "target-buy" : "target-sell", analysis.open.kind === "reverse" ? "接回" : "卖出")}
      {analysis.open && level(levels.stop, "stop", "止损")}
      <polyline points={averageLine} className="t-chart-vwap" />
      <polyline points={priceLine} className="t-chart-price" />
      {markers.map(marker => <circle key={`v${marker.slot}`} cx={x(marker.slot)} cy={y(marker.price)} r="4" className={`t-chart-virtual ${marker.side}`}><title>{`${marker.time} 回放：${marker.label} ${fmt(marker.price, d)}`}</title></circle>)}
      {userMarks.map(({ trade, slot }) => {
        const cx = x(slot), cy = y(trade.price);
        const path = trade.side === "buy" ? `M${cx},${cy + 2} l-6,10 h12 z` : `M${cx},${cy - 2} l-6,-10 h12 z`;
        return <g key={trade.id} className={`t-chart-trade ${trade.side}`}>
          <path d={path} /><text x={cx} y={trade.side === "buy" ? cy + 23 : cy - 15} textAnchor="middle">{trade.side === "buy" ? "B" : "S"}</text>
          <title>{`${trade.time} ${trade.side === "buy" ? "买入" : "卖出"} ${trade.shares} 股 @ ${fmt(trade.price, d)}`}</title>
        </g>;
      })}
      <circle cx={x(lastSlot)} cy={y(analysis.price)} r="3.5" className="t-chart-now" />
      {selected && <line x1={x(selected.slot)} x2={x(selected.slot)} y1={PY} y2={H - PY} className="chart-crosshair" />}
    </svg>
    <div className="t-chart-labels">{TICKS.map(([slot, label]) => <span key={slot} style={{ left: `${(x(slot) / W) * 100}%` }}>{label}</span>)}</div>
  </div>;
}

/** 搜索添加：代码 / 名称 / 拼音，只列 A 股。 */
function StockAdder({ onAdd }: { onAdd: (security: Security) => void }) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Security[]>([]);
  const [suggestionQuery, setSuggestionQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const searchSeq = useRef(0);
  const queryRef = useRef(query);
  queryRef.current = query;
  const composingRef = useRef(false);
  const blurTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (blurTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  }, []);
  const search = typeof window === "undefined" ? undefined : window.stockApi?.search;
  useEffect(() => {
    const text = query.trim();
    const current = ++searchSeq.current;
    setOptions([]);
    setSuggestionQuery("");
    if (!text || !search) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void search(text).then(rows => {
        if (cancelled || searchSeq.current !== current || queryRef.current.trim() !== text) return;
        setOptions((rows || []).filter(row => /^\d{6}$/.test(row.code) && (!row.assetType || row.assetType === "stock" || row.assetType === "etf")).slice(0, 8));
        setSuggestionQuery(text);
        setActive(0);
      }).catch(() => {
        if (!cancelled && searchSeq.current === current) {
          setOptions([]);
          setSuggestionQuery("");
        }
      });
    }, 220);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query, search]);
  const visibleOptions = suggestionQuery === query.trim() ? options : [];
  const choose = (security: Security | undefined) => {
    if (!security) return;
    onAdd(security); setQuery(""); setOptions([]); setSuggestionQuery(""); setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive(index => Math.min(Math.max(0, visibleOptions.length - 1), index + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(index => Math.max(0, index - 1)); }
    else if (event.key === "Enter") {
      if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (suggestionQuery === query.trim()) choose(visibleOptions[active] || visibleOptions[0]);
    }
    else if (event.key === "Escape") setOpen(false);
  };
  return <div className="t-assistant-search" role="combobox" aria-expanded={open && visibleOptions.length > 0} aria-haspopup="listbox">
    <Search size={15} />
    <input value={query} aria-label="添加做T股票" placeholder="添加股票：代码 / 名称 / 拼音"
      onChange={event => { searchSeq.current += 1; setQuery(event.target.value); setOptions([]); setSuggestionQuery(""); setOpen(true); }}
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={() => { composingRef.current = false; }}
      onFocus={() => {
        if (blurTimerRef.current !== null && typeof window !== "undefined") {
          window.clearTimeout(blurTimerRef.current);
          blurTimerRef.current = null;
        }
        setOpen(true);
      }}
      onBlur={() => {
        if (blurTimerRef.current !== null && typeof window !== "undefined") window.clearTimeout(blurTimerRef.current);
        if (typeof window !== "undefined") {
          blurTimerRef.current = window.setTimeout(() => { blurTimerRef.current = null; setOpen(false); }, 150);
        }
      }}
      onKeyDown={onKeyDown} />
    {open && visibleOptions.length > 0 && <ul role="listbox" className="t-assistant-options">{visibleOptions.map((option, index) => <li key={option.code} role="option" aria-selected={index === active}>
      <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}><b>{option.name}</b><small>{option.code}{option.marketName ? ` · ${option.marketName}` : ""}</small></button>
    </li>)}</ul>}
  </div>;
}
