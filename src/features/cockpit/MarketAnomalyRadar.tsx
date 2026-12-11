import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Flame,
  Layers3,
  MessagesSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  TrendingDown,
  TrendingUp,
  Volume2,
  VolumeX,
  X,
  Zap
} from "lucide-react";
import type { MarketAnomalyCategory, MarketAnomalyItem, MarketAnomalySnapshot } from "../../shared/ipc-contract";
import { inferAssetType } from "../../domain/securityIdentifiers";
import { startVisibleInterval } from "../../visiblePolling";
import { inMarketStreamWindow } from "./indexBoardModel";
import { canOpenAgent, openAgentWithPrompt } from "../ai-agent/agentModel";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";

const CATEGORY_TABS: Array<{ id: MarketAnomalyCategory; label: string; hint: string }> = [
  { id: "all", label: "全部异动", hint: "极速拉升、大手笔买卖、跳水、涨跌停与60日新高全部实时滚动" },
  { id: "surge", label: "极速拉升", hint: "火箭发射、快速反弹、竞价上涨" },
  { id: "big-buy", label: "大手笔买", hint: "主动大笔买入与盘口大买盘" },
  { id: "big-sell", label: "大手笔卖", hint: "主动大笔卖出与盘口大卖盘" },
  { id: "dive", label: "急速跳水", hint: "高台跳水、加速下跌、竞价下跌、60日新低" },
  { id: "limit", label: "涨跌停异动", hint: "封涨停板、打开涨停、封跌停板、打开跌停" },
  { id: "breakout", label: "60日新高", hint: "创60日新高与60日大幅上涨突破" }
];

const AMOUNT_TIERS: Array<{ value: number; label: string }> = [
  { value: 0, label: "全部金额" },
  { value: 5_000_000, label: "≥500万" },
  { value: 10_000_000, label: "≥1000万" },
  { value: 30_000_000, label: "≥3000万" }
];

function formatClock(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

function formatCompactMoney(amount: number): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? "-" : "";
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${sign}${Math.round(abs / 1e4).toLocaleString("zh-CN")}万`;
  return `${sign}${Math.round(abs)}元`;
}

function isStName(name: string): boolean {
  return /(?:^|\*)ST|退$/i.test(String(name || "").trim());
}

function isMainBoardCode(code: string): boolean {
  return /^(?:600|601|603|605|000|001|002|003)/.test(code);
}

export interface MarketAnomalyRadarProps {
  live: boolean;
  holdingCodes: Set<string>;
  favoriteCodes: Set<string>;
  planCodes: Set<string>;
  onOpenStock: (security: Security, originLabel?: string, queue?: Security[]) => void;
  onAddToPlan: (target: QuickPlanTarget) => void;
}

export default function MarketAnomalyRadar({
  live,
  holdingCodes,
  favoriteCodes,
  planCodes,
  onOpenStock,
  onAddToPlan
}: MarketAnomalyRadarProps) {
  const [category, setCategory] = useState<MarketAnomalyCategory>("all");
  const [onlyMyStocks, setOnlyMyStocks] = useState(false);
  const [minAmount, setMinAmount] = useState<number>(0);
  const [excludeSt, setExcludeSt] = useState(true);
  const [mainBoardOnly, setMainBoardOnly] = useState(false);
  const [selectedSector, setSelectedSector] = useState("");
  const [keyword, setKeyword] = useState("");
  const [paused, setPaused] = useState(false);
  const [voiceAlert, setVoiceAlert] = useState(false);
  const [snapshot, setSnapshot] = useState<MarketAnomalySnapshot | null>(null);
  const [industries, setIndustries] = useState<Record<string, string>>({});
  const [freshIds, setFreshIds] = useState<Set<string>>(() => new Set());
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [manualLoading, setManualLoading] = useState(false);

  const seqRef = useRef(0);
  const lastTryRef = useRef(0);
  const categoryRef = useRef<MarketAnomalyCategory>(category);
  categoryRef.current = category;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const voiceRef = useRef(voiceAlert);
  voiceRef.current = voiceAlert;
  const seenIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const resolvedCodesRef = useRef<Set<string>>(new Set());
  const myStockCodesRef = useRef<Set<string>>(new Set());

  const myStockCodes = useMemo(() => {
    const set = new Set<string>();
    holdingCodes.forEach(c => set.add(c));
    favoriteCodes.forEach(c => set.add(c));
    planCodes.forEach(c => set.add(c));
    return set;
  }, [holdingCodes, favoriteCodes, planCodes]);
  myStockCodesRef.current = myStockCodes;

  const speakMyAnomalies = useCallback((freshItems: MarketAnomalyItem[]) => {
    if (!voiceRef.current || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const mine = freshItems.filter(item => myStockCodesRef.current.has(item.code)).slice(0, 2);
    if (!mine.length) return;
    try {
      const text = mine.map(item => `${item.name}，${item.typeLabel}`).join("；");
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "zh-CN";
      utter.rate = 1.1;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore speech synthesis restrictions
    }
  }, []);

  const resolveIndustries = useCallback((items: MarketAnomalyItem[]) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getStockIndustries !== "function") return;
    const pending: string[] = [];
    for (const item of items) {
      if (/^\d{6}$/.test(item.code) && !resolvedCodesRef.current.has(item.code)) {
        pending.push(item.code);
        if (pending.length >= 80) break;
      }
    }
    if (!pending.length) return;
    pending.forEach(c => resolvedCodesRef.current.add(c));
    void Promise.resolve(api.getStockIndustries(pending))
      .then(map => {
        const resolved = new Set<string>();
        const entries = map && typeof map === "object"
          ? Object.entries(map).filter(([code, name]) => {
              const ok = typeof name === "string" && Boolean(name.trim());
              if (ok) resolved.add(code);
              return ok;
            })
          : [];
        pending.forEach(c => { if (!resolved.has(c)) resolvedCodesRef.current.delete(c); });
        if (entries.length) {
          setIndustries(prev => {
            const merged = { ...prev, ...Object.fromEntries(entries) };
            const keys = Object.keys(merged);
            if (keys.length <= 600) return merged;
            return Object.fromEntries(keys.slice(keys.length - 600).map(k => [k, merged[k]!]));
          });
        }
      })
      .catch(() => {
        pending.forEach(c => resolvedCodesRef.current.delete(c));
      });
  }, []);

  const loadAnomalies = useCallback(async (nextCategory: MarketAnomalyCategory, forceRefresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getMarketAnomalies !== "function") {
      setState(prev => (prev === "ready" ? prev : "idle"));
      return;
    }
    const seq = ++seqRef.current;
    lastTryRef.current = Date.now();
    if (forceRefresh) setManualLoading(true);
    setState(prev => (prev === "ready" ? prev : "loading"));
    try {
      const data = await api.getMarketAnomalies({
        category: nextCategory,
        limit: 80,
        forceRefresh
      });
      if (seqRef.current !== seq || (pausedRef.current && !forceRefresh)) return;
      if (data && Array.isArray(data.items)) {
        const nextFresh = new Set<string>();
        const freshItems: MarketAnomalyItem[] = [];
        if (initializedRef.current) {
          for (const item of data.items) {
            const sig = `${item.timeNum}-${item.code}-${item.typeCode}`;
            if (!seenIdsRef.current.has(sig)) {
              nextFresh.add(item.id);
              freshItems.push(item);
            }
          }
        }
        initializedRef.current = true;
        seenIdsRef.current = new Set(data.items.map(item => `${item.timeNum}-${item.code}-${item.typeCode}`));
        setSnapshot(prev => {
          if (
            prev &&
            !forceRefresh &&
            !nextFresh.size &&
            prev.items.length === data.items.length &&
            prev.counts?.marketTotal === data.counts?.marketTotal &&
            prev.items[0]?.id === data.items[0]?.id &&
            prev.items.at(-1)?.id === data.items.at(-1)?.id
          ) {
            return prev;
          }
          return data;
        });
        if (nextFresh.size) setFreshIds(nextFresh);
        setState("ready");
        resolveIndustries(data.items);
        if (freshItems.length) speakMyAnomalies(freshItems);
      } else {
        setState(prev => (prev === "ready" ? prev : "error"));
      }
    } catch {
      if (seqRef.current === seq) {
        setState(prev => (prev === "ready" ? prev : "error"));
      }
    } finally {
      if (seqRef.current === seq) setManualLoading(false);
    }
  }, [resolveIndustries, speakMyAnomalies]);

  useEffect(() => () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis?.cancel();
    }
  }, []);

  useEffect(() => {
    if (!freshIds.size || typeof window === "undefined") return undefined;
    const timer = window.setTimeout(() => setFreshIds(new Set()), 2200);
    return () => window.clearTimeout(timer);
  }, [freshIds]);

  useEffect(() => {
    initializedRef.current = false;
    setSelectedSector("");
    void loadAnomalies(category, false);
    return () => {
      seqRef.current += 1;
    };
  }, [category, loadAnomalies]);

  useEffect(() => {
    if (!live) return;
    return startVisibleInterval(() => {
      if (pausedRef.current) return;
      const now = Date.now();
      const inSession = inMarketStreamWindow(now);
      const minGap = inSession ? 5_000 : 180_000;
      if (now - lastTryRef.current < minGap) return;
      void loadAnomalies(categoryRef.current, false);
    }, 5_000, { resumeOnVisible: true });
  }, [live, loadAnomalies]);

  const codeHitCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of snapshot?.items || []) {
      map.set(item.code, (map.get(item.code) || 0) + 1);
    }
    return map;
  }, [snapshot]);

  const hotSectors = useMemo(() => {
    const map = new Map<string, { name: string; count: number; codes: Set<string>; bullCount: number }>();
    for (const item of snapshot?.items || []) {
      if (excludeSt && isStName(item.name)) continue;
      const sector = industries[item.code];
      if (!sector) continue;
      const rec = map.get(sector) || { name: sector, count: 0, codes: new Set<string>(), bullCount: 0 };
      rec.count += 1;
      rec.codes.add(item.code);
      if (item.tone === "up") rec.bullCount += 1;
      map.set(sector, rec);
    }
    return [...map.values()]
      .filter(s => s.bullCount >= 1)
      .sort((a, b) => b.bullCount - a.bullCount || b.codes.size - a.codes.size || b.count - a.count)
      .slice(0, 6);
  }, [snapshot, industries, excludeSt]);

  const filteredItems = useMemo(() => {
    const items = snapshot?.items || [];
    const q = keyword.trim().toLowerCase();
    return items.filter(item => {
      if (excludeSt && isStName(item.name)) return false;
      if (mainBoardOnly && !isMainBoardCode(item.code)) return false;
      if (onlyMyStocks && !myStockCodes.has(item.code)) return false;
      if (minAmount > 0 && !(typeof item.amount === "number" && item.amount >= minAmount)) return false;
      if (selectedSector && industries[item.code] !== selectedSector) return false;
      if (q) {
        const sector = (industries[item.code] || "").toLowerCase();
        if (!item.code.includes(q) && !item.name.toLowerCase().includes(q) && !sector.includes(q) && !item.typeLabel.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [snapshot, excludeSt, mainBoardOnly, onlyMyStocks, minAmount, selectedSector, keyword, myStockCodes, industries]);

  const anomalyQueue = useMemo<Security[]>(() => {
    const seen = new Set<string>();
    const out: Security[] = [];
    for (const item of filteredItems) {
      if (!/^\d{6}$/.test(item.code) || seen.has(item.code)) continue;
      seen.add(item.code);
      out.push({ code: item.code, name: item.name, secid: item.secid, assetType: inferAssetType(item.code) });
    }
    return out;
  }, [filteredItems]);

  const hotStocksQueue = useMemo<Security[]>(
    () => (snapshot?.hotStocks || []).slice(0, 6).map(stock => ({
      code: stock.code,
      name: stock.name,
      secid: stock.secid,
      assetType: inferAssetType(stock.code)
    })),
    [snapshot]
  );

  const power = useMemo(() => {
    if (snapshot?.power) return snapshot.power;
    const items = snapshot?.items || [];
    let bullCount = 0;
    let bearCount = 0;
    let bigBuyAmount = 0;
    let bigSellAmount = 0;
    for (const item of items) {
      if (item.tone === "up") bullCount += 1;
      else bearCount += 1;
      if (item.category === "big-buy" && item.amount) bigBuyAmount += item.amount;
      if (item.category === "big-sell" && item.amount) bigSellAmount += item.amount;
    }
    return { bullCount, bearCount, bigBuyAmount, bigSellAmount, netBigAmount: bigBuyAmount - bigSellAmount };
  }, [snapshot]);

  const powerTotal = power.bullCount + power.bearCount;
  const bullPct = powerTotal > 0 ? Math.round((power.bullCount / powerTotal) * 100) : 50;

  const myHitCount = useMemo(
    () => (snapshot?.items || []).filter(item => myStockCodes.has(item.code)).length,
    [snapshot, myStockCodes]
  );

  const askAiForAnomaly = useCallback((item: MarketAnomalyItem) => {
    const sector = industries[item.code];
    const priceText = item.price !== null ? `现价 ${item.price.toFixed(2)}` : "";
    const pctText = item.changePct !== null ? `涨跌幅 ${item.changePct >= 0 ? "+" : ""}${item.changePct.toFixed(2)}%` : "";
    const prompt = `${item.name}（${item.code}${sector ? `，${sector}` : ""}）在 ${item.time} 触发盘口异动「${item.typeLabel}」（${[priceText, pctText, item.detail].filter(Boolean).join("，")}）。请结合当下分时承接、量能、板块联动与上方压力位，判断这是主力真拉升/真出货还是脉冲诱多，并给出盘中应对策略。`;
    openAgentWithPrompt(
      { code: item.code, name: item.name, assetType: inferAssetType(item.code) },
      prompt,
      {
        title: `异动诊断 · ${item.name}`,
        userContext: { origin: "cockpit-anomaly", typeCode: item.typeCode, typeLabel: item.typeLabel, ...(sector ? { industry: sector } : {}) }
      }
    );
  }, [industries]);

  const inSession = live && !paused && inMarketStreamWindow(Date.now());
  const updatedTime = snapshot?.fetchedAt ? formatClock(snapshot.fetchedAt) : "";

  return (
    <section className="panel cockpit-anomaly-radar" aria-label="盘口异动雷达">
      <header className="cockpit-anomaly-head">
        <div className="cockpit-anomaly-title">
          <span className={`cockpit-live-dot${inSession ? " is-live" : ""}`} aria-hidden="true" />
          <Zap size={16} />
          <h3>短线异动雷达</h3>
          <span className="cockpit-chip muted">极速拉升 · 大手笔买卖 · 板块联动</span>
          {snapshot?.counts?.marketTotal ? (
            <small className="cockpit-muted">
              全市场今日 {snapshot.counts.marketTotal.toLocaleString("zh-CN")} 条
              {updatedTime ? ` · ${updatedTime} 同步` : ""}
              {paused ? " · 已暂停滚动" : inSession ? " · 5秒刷新" : ""}
            </small>
          ) : null}
        </div>
        <div className="cockpit-anomaly-tools">
          <label className="cockpit-anomaly-search">
            <Search size={12} />
            <input
              type="search"
              value={keyword}
              onChange={e => setKeyword(e.target.value)}
              placeholder="搜股票/板块…"
              aria-label="按股票或板块筛选盘口异动"
            />
          </label>
          <button
            type="button"
            className={`table-action${paused ? " active" : ""}`}
            aria-pressed={paused}
            onClick={() => setPaused(v => {
              const next = !v;
              if (next && typeof window !== "undefined") window.speechSynthesis?.cancel();
              return next;
            })}
            title={paused ? "恢复 5 秒自动滚动刷新" : "暂停自动滚动，方便盯看当前异动"}
          >
            {paused ? <Play size={11} /> : <Pause size={11} />}
            {paused ? "继续" : "暂停"}
          </button>
          <button
            type="button"
            className={`table-action${voiceAlert ? " active" : ""}`}
            aria-pressed={voiceAlert}
            onClick={() => setVoiceAlert(v => {
              const next = !v;
              if (!next && typeof window !== "undefined") window.speechSynthesis?.cancel();
              return next;
            })}
            title="开启后，持仓/自选/观察股触发新盘口异动时自动语音轻声播报"
          >
            {voiceAlert ? <Volume2 size={12} /> : <VolumeX size={12} />}
            播报
          </button>
          <button
            type="button"
            className="table-action"
            disabled={manualLoading}
            onClick={() => void loadAnomalies(category, true)}
            title="立即刷新全市场盘口异动"
          >
            <RefreshCw size={12} className={manualLoading ? "spin" : ""} />
            刷新
          </button>
        </div>
      </header>

      {powerTotal > 0 && (
        <div className="cockpit-anomaly-power" aria-label="盘口异动多空力量对比">
          <div className="cockpit-anomaly-power-side up">
            <b>进攻 {power.bullCount} 条 ({bullPct}%)</b>
            {power.bigBuyAmount > 0 && <small>大买 {formatCompactMoney(power.bigBuyAmount)}</small>}
          </div>
          <div className="cockpit-anomaly-power-center">
            <div className="cockpit-anomaly-power-bar" role="img" aria-label={`进攻异动 ${bullPct}%，抛压异动 ${100 - bullPct}%`}>
              <i className="up" style={{ width: `${bullPct}%` }} />
              <i className="down" style={{ width: `${100 - bullPct}%` }} />
            </div>
            {(power.bigBuyAmount > 0 || power.bigSellAmount > 0) && (
              <small className={power.netBigAmount >= 0 ? "tone-up" : "tone-down"}>
                大单净差 {power.netBigAmount >= 0 ? "+" : ""}{formatCompactMoney(power.netBigAmount)}
              </small>
            )}
          </div>
          <div className="cockpit-anomaly-power-side down">
            <b>抛压 {power.bearCount} 条 ({100 - bullPct}%)</b>
            {power.bigSellAmount > 0 && <small>大卖 {formatCompactMoney(power.bigSellAmount)}</small>}
          </div>
        </div>
      )}

      <div className="cockpit-anomaly-controls-row">
        <div className="cockpit-anomaly-tabs" role="tablist" aria-label="盘口异动分类">
          {CATEGORY_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={category === tab.id}
              className={`cockpit-anomaly-tab${category === tab.id ? " active" : ""}`}
              title={tab.hint}
              onClick={() => setCategory(tab.id)}
            >
              {tab.id === "surge" && <Rocket size={12} />}
              {tab.id === "dive" && <TrendingDown size={12} />}
              {tab.id === "limit" && <Flame size={12} />}
              {tab.id === "breakout" && <TrendingUp size={12} />}
              {tab.id === "all" && <Activity size={12} />}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        <div className="cockpit-anomaly-filters" aria-label="异动过滤条件">
          <div className="cockpit-tier-group" role="group" aria-label="大单金额门槛">
            {AMOUNT_TIERS.map(tier => (
              <button
                key={tier.value}
                type="button"
                className={`table-action${minAmount === tier.value ? " active" : ""}`}
                aria-pressed={minAmount === tier.value}
                onClick={() => setMinAmount(tier.value)}
              >
                {tier.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`table-action${onlyMyStocks ? " active" : ""}`}
            aria-pressed={onlyMyStocks}
            onClick={() => setOnlyMyStocks(v => !v)}
            title="只看持仓、自选与观察计划中触发的盘口异动"
          >
            只看我的股{myHitCount > 0 ? ` (${myHitCount})` : ""}
          </button>
          <button
            type="button"
            className={`table-action${excludeSt ? " active" : ""}`}
            aria-pressed={excludeSt}
            onClick={() => setExcludeSt(v => !v)}
            title="自动隐藏 ST / *ST / 退市风险股异动"
          >
            去ST
          </button>
          <button
            type="button"
            className={`table-action${mainBoardOnly ? " active" : ""}`}
            aria-pressed={mainBoardOnly}
            onClick={() => setMainBoardOnly(v => !v)}
            title="仅显示沪深主板标的（排除创业板、科创板、北交所）"
          >
            仅主板
          </button>
        </div>
      </div>

      {((hotSectors.length > 0) || (snapshot && snapshot.hotStocks.length > 0 && !onlyMyStocks)) && (
        <div className="cockpit-anomaly-ribbons">
          {hotSectors.length > 0 && (
            <div className="cockpit-anomaly-hot" aria-label="异动领涨板块联动">
              <span className="cockpit-anomaly-hot-label is-sector"><Layers3 size={13} />异动板块</span>
              <div className="cockpit-anomaly-hot-chips">
                {hotSectors.map(sec => (
                  <button
                    key={sec.name}
                    type="button"
                    className={`cockpit-limitup-chip${selectedSector === sec.name ? " is-selected" : ""}`}
                    title={`点击只看「${sec.name}」板块的盘口异动（${sec.codes.size} 只标的，正向异动 ${sec.bullCount} 次）`}
                    onClick={() => setSelectedSector(cur => (cur === sec.name ? "" : sec.name))}
                  >
                    <b>{sec.name}</b>
                    <small>{sec.bullCount}次</small>
                  </button>
                ))}
                {selectedSector && (
                  <button type="button" className="table-action" onClick={() => setSelectedSector("")}>
                    <X size={11} />清除板块
                  </button>
                )}
              </div>
            </div>
          )}
          {snapshot && snapshot.hotStocks.length > 0 && !onlyMyStocks && (
            <div className="cockpit-anomaly-hot" aria-label="连续异动聚焦">
              <span className="cockpit-anomaly-hot-label"><Flame size={13} />连续扫货</span>
              <div className="cockpit-anomaly-hot-chips">
                {snapshot.hotStocks.slice(0, 6).map(stock => (
                  <button
                    key={stock.code}
                    type="button"
                    className="cockpit-limitup-chip"
                    title={`${stock.code} · 最近 ${stock.latestTime} ${stock.latestLabel}`}
                    onClick={() => onOpenStock({ code: stock.code, name: stock.name, secid: stock.secid, assetType: inferAssetType(stock.code) }, "返回今日驾驶舱", hotStocksQueue)}
                  >
                    <b>{stock.name}</b>
                    <small>{stock.count}次{stock.changePct !== null ? ` ${stock.changePct >= 0 ? "+" : ""}${stock.changePct.toFixed(1)}%` : ""}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {state === "loading" && !snapshot ? (
        <div className="cockpit-empty"><p>正在连接全市场盘口异动流…</p></div>
      ) : state === "error" && !snapshot ? (
        <div className="cockpit-empty">
          <p>盘口异动流暂时未取到，请稍后重试。</p>
          <button type="button" className="table-action" onClick={() => void loadAnomalies(category, true)}><RefreshCw size={12} />重试</button>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="cockpit-empty">
          <p>
            {onlyMyStocks
              ? "当前最新异动窗口里暂无持仓/自选/观察股触发，可取消「只看我的股」查看全市场实时异动。"
              : selectedSector
                ? `「${selectedSector}」板块在当前筛选条件下暂无异动，点击「清除板块」可看全部。`
                : minAmount > 0
                  ? `当前分类暂无 ${formatCompactMoney(minAmount)} 以上的大单异动，可切到「大手笔买」「大手笔卖」或调低门槛。`
                  : "当前暂无符合筛选条件的盘口异动，开盘后将自动实时滚动。"}
          </p>
        </div>
      ) : (
        <div className="cockpit-anomaly-table-wrap">
          <table className="cockpit-table cockpit-anomaly-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>标的</th>
                <th>板块</th>
                <th>异动类型</th>
                <th>现价 / 涨跌</th>
                <th>大手笔 / 异动详情</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map(item => {
                const isHolding = holdingCodes.has(item.code);
                const isFav = favoriteCodes.has(item.code);
                const isPlan = planCodes.has(item.code);
                const isMine = isHolding || isFav || isPlan;
                const isWhale = typeof item.amount === "number" && item.amount >= 10_000_000;
                const isFresh = freshIds.has(item.id);
                const hitCount = codeHitCounts.get(item.code) || 1;
                const sector = industries[item.code] || "";
                return (
                  <tr
                    key={item.id}
                    className={[isMine ? "cockpit-anomaly-mine" : "", isFresh ? "is-fresh" : ""].filter(Boolean).join(" ") || undefined}
                  >
                    <td className="cockpit-anomaly-time">{item.time}</td>
                    <td>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => onOpenStock({ code: item.code, name: item.name, secid: item.secid, assetType: inferAssetType(item.code) }, "返回今日驾驶舱", anomalyQueue)}
                      >
                        <b>{item.name}</b> <small>{item.code}</small>
                      </button>{" "}
                      {hitCount >= 2 && <span className="cockpit-anomaly-repeat" title={`当前窗口内累计触发 ${hitCount} 次异动`}>×{hitCount}</span>}
                      {isHolding && <span className="cockpit-chip">持仓</span>}
                      {!isHolding && isPlan && <span className="cockpit-chip good">观察</span>}
                      {!isHolding && !isPlan && isFav && <span className="cockpit-chip muted">自选</span>}
                    </td>
                    <td>
                      {sector ? (
                        <button
                          type="button"
                          className={`cockpit-anomaly-sector-btn${selectedSector === sector ? " active" : ""}`}
                          title={`点击筛选「${sector}」板块异动`}
                          onClick={() => setSelectedSector(cur => (cur === sector ? "" : sector))}
                        >
                          {sector}
                        </button>
                      ) : (
                        <span className="cockpit-muted">--</span>
                      )}
                    </td>
                    <td>
                      <span className={`cockpit-anomaly-badge tone-${item.tone}`}>
                        {item.typeLabel}
                      </span>
                    </td>
                    <td className={item.changePct === null ? "" : item.changePct >= 0 ? "tone-up" : "tone-down"}>
                      {item.price !== null ? item.price.toFixed(2) : "--"}{" "}
                      <small>{item.changePct !== null ? `${item.changePct >= 0 ? "+" : ""}${item.changePct.toFixed(2)}%` : ""}</small>
                    </td>
                    <td className={isWhale ? `cockpit-anomaly-whale tone-${item.tone === "warn" ? "up" : item.tone}` : "cockpit-anomaly-detail"}>
                      {item.detail}
                    </td>
                    <td>
                      <span className="cockpit-plan-actions">
                        <button
                          type="button"
                          className="table-action"
                          onClick={() => onAddToPlan({
                            code: item.code,
                            name: item.name,
                            secid: item.secid,
                            assetType: inferAssetType(item.code),
                            referencePrice: item.price,
                            defaultNote: `盘口异动 ${item.time} ${item.typeLabel}（${item.detail}）`,
                            source: "异动雷达"
                          })}
                          title="按当前异动价设定买点与止损加入驾驶舱观察"
                        >
                          <Plus size={11} />观察
                        </button>
                        {canOpenAgent() && (
                          <button
                            type="button"
                            className="table-action"
                            onClick={() => askAiForAnomaly(item)}
                            title="带本次盘口异动数据问 AI 评估主力意图"
                          >
                            <MessagesSquare size={11} />问AI
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export const MemoMarketAnomalyRadar = memo(MarketAnomalyRadar);
