import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Flame,
  MessagesSquare,
  Plus,
  RefreshCw,
  Rocket,
  TrendingDown,
  Zap
} from "lucide-react";
import type { MarketAnomalyCategory, MarketAnomalyItem, MarketAnomalySnapshot } from "../../shared/ipc-contract";
import { inferAssetType } from "../../domain/securityIdentifiers";
import { startVisibleInterval } from "../../visiblePolling";
import { inMarketStreamWindow } from "./indexBoardModel";
import { canOpenAgent, openAgentWithPrompt } from "../ai-agent/agentModel";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";

const CATEGORY_TABS: Array<{ id: MarketAnomalyCategory; label: string; hint: string }> = [
  { id: "all", label: "全部异动", hint: "极速拉升、大手笔买卖、跳水与涨跌停全部实时滚动" },
  { id: "surge", label: "极速拉升", hint: "火箭发射、快速反弹、竞价上涨" },
  { id: "big-buy", label: "大手笔买", hint: "主动大笔买入与盘口大买盘" },
  { id: "big-sell", label: "大手笔卖", hint: "主动大笔卖出与盘口大卖盘" },
  { id: "dive", label: "急速跳水", hint: "高台跳水、加速下跌、竞价下跌" },
  { id: "limit", label: "涨跌停异动", hint: "封涨停板、打开涨停、封跌停板、打开跌停" }
];

const WHALE_THRESHOLD_RMB = 10_000_000;

function formatClock(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

export interface MarketAnomalyRadarProps {
  live: boolean;
  holdingCodes: Set<string>;
  favoriteCodes: Set<string>;
  planCodes: Set<string>;
  onOpenStock: (security: Security, originLabel?: string) => void;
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
  const [onlyWhaleOrders, setOnlyWhaleOrders] = useState(false);
  const [snapshot, setSnapshot] = useState<MarketAnomalySnapshot | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [manualLoading, setManualLoading] = useState(false);
  const seqRef = useRef(0);
  const lastOkRef = useRef(0);
  const lastTryRef = useRef(0);
  const categoryRef = useRef<MarketAnomalyCategory>(category);
  categoryRef.current = category;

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
      if (seqRef.current !== seq) return;
      if (data && Array.isArray(data.items)) {
        setSnapshot(data);
        lastOkRef.current = Date.now();
        setState("ready");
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
  }, []);

  useEffect(() => {
    void loadAnomalies(category, false);
    return () => {
      seqRef.current += 1;
    };
  }, [category, loadAnomalies]);

  useEffect(() => {
    if (!live) return;
    return startVisibleInterval(() => {
      const now = Date.now();
      const inSession = inMarketStreamWindow(now);
      const minGap = inSession ? 5_000 : 180_000;
      if (now - lastTryRef.current < minGap) return;
      void loadAnomalies(categoryRef.current, false);
    }, 5_000, { resumeOnVisible: true });
  }, [live, loadAnomalies]);

  const myStockCodes = useMemo(() => {
    const set = new Set<string>();
    holdingCodes.forEach(c => set.add(c));
    favoriteCodes.forEach(c => set.add(c));
    planCodes.forEach(c => set.add(c));
    return set;
  }, [holdingCodes, favoriteCodes, planCodes]);

  const filteredItems = useMemo(() => {
    const items = snapshot?.items || [];
    return items.filter(item => {
      if (onlyMyStocks && !myStockCodes.has(item.code)) return false;
      if (onlyWhaleOrders && !(typeof item.amount === "number" && item.amount >= WHALE_THRESHOLD_RMB)) return false;
      return true;
    });
  }, [snapshot, onlyMyStocks, onlyWhaleOrders, myStockCodes]);

  const myHitCount = useMemo(
    () => (snapshot?.items || []).filter(item => myStockCodes.has(item.code)).length,
    [snapshot, myStockCodes]
  );

  const whaleHitCount = useMemo(
    () => (snapshot?.items || []).filter(item => typeof item.amount === "number" && item.amount >= WHALE_THRESHOLD_RMB).length,
    [snapshot]
  );

  const askAiForAnomaly = useCallback((item: MarketAnomalyItem) => {
    const priceText = item.price !== null ? `现价 ${item.price.toFixed(2)}` : "";
    const pctText = item.changePct !== null ? `涨跌幅 ${item.changePct >= 0 ? "+" : ""}${item.changePct.toFixed(2)}%` : "";
    const prompt = `${item.name}（${item.code}）在 ${item.time} 触发盘口异动「${item.typeLabel}」（${[priceText, pctText, item.detail].filter(Boolean).join("，")}）。请结合当下分时承接、量能、板块联动与上方压力位，判断这是主力真拉升/真出货还是脉冲诱多，并给出盘中应对策略。`;
    openAgentWithPrompt(
      { code: item.code, name: item.name, assetType: inferAssetType(item.code) },
      prompt,
      {
        title: `异动诊断 · ${item.name}`,
        userContext: { origin: "cockpit-anomaly", typeCode: item.typeCode, typeLabel: item.typeLabel }
      }
    );
  }, []);

  const inSession = live && inMarketStreamWindow(Date.now());
  const updatedTime = snapshot?.fetchedAt ? formatClock(snapshot.fetchedAt) : "";

  return (
    <section className="panel cockpit-anomaly-radar" aria-label="盘口异动雷达">
      <header className="cockpit-anomaly-head">
        <div className="cockpit-anomaly-title">
          <span className={`cockpit-live-dot${inSession ? " is-live" : ""}`} aria-hidden="true" />
          <Zap size={16} />
          <h3>盘口异动雷达</h3>
          <span className="cockpit-chip muted">极速拉升 · 大手笔买卖</span>
          {snapshot?.counts?.marketTotal ? (
            <small className="cockpit-muted">
              全市场今日 {snapshot.counts.marketTotal.toLocaleString("zh-CN")} 条
              {updatedTime ? ` · ${updatedTime} 同步` : ""}
              {inSession ? " · 5秒自动刷新" : ""}
            </small>
          ) : null}
        </div>
        <div className="cockpit-anomaly-tools">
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
            className={`table-action${onlyWhaleOrders ? " active" : ""}`}
            aria-pressed={onlyWhaleOrders}
            onClick={() => setOnlyWhaleOrders(v => !v)}
            title="仅显示单笔或盘口金额 ≥ 1,000 万元的大手笔异动"
          >
            大单 ≥1000万{whaleHitCount > 0 ? ` (${whaleHitCount})` : ""}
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
            {tab.id === "all" && <Activity size={12} />}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {snapshot && snapshot.hotStocks.length > 0 && !onlyMyStocks && (
        <div className="cockpit-anomaly-hot" aria-label="连续异动聚焦">
          <span className="cockpit-anomaly-hot-label"><Flame size={13} />连续放量聚焦</span>
          <div className="cockpit-anomaly-hot-chips">
            {snapshot.hotStocks.map(stock => (
              <button
                key={stock.code}
                type="button"
                className="cockpit-limitup-chip"
                title={`${stock.code} · 最近 ${stock.latestTime} ${stock.latestLabel}`}
                onClick={() => onOpenStock({ code: stock.code, name: stock.name, secid: stock.secid, assetType: inferAssetType(stock.code) }, "返回今日驾驶舱")}
              >
                <b>{stock.name}</b>
                <small>{stock.count}次{stock.changePct !== null ? ` ${stock.changePct >= 0 ? "+" : ""}${stock.changePct.toFixed(1)}%` : ""}</small>
              </button>
            ))}
          </div>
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
              : onlyWhaleOrders
                ? "当前分类暂无 ≥1000万 的大单异动，可切到「大手笔买」「大手笔卖」或关闭大单过滤。"
                : "当前暂无盘口异动数据，开盘后将自动实时滚动。"}
          </p>
        </div>
      ) : (
        <div className="cockpit-anomaly-table-wrap">
          <table className="cockpit-table cockpit-anomaly-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>标的</th>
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
                const isWhale = typeof item.amount === "number" && item.amount >= WHALE_THRESHOLD_RMB;
                return (
                  <tr key={item.id} className={isMine ? "cockpit-anomaly-mine" : undefined}>
                    <td className="cockpit-anomaly-time">{item.time}</td>
                    <td>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => onOpenStock({ code: item.code, name: item.name, secid: item.secid, assetType: inferAssetType(item.code) }, "返回今日驾驶舱")}
                      >
                        <b>{item.name}</b> <small>{item.code}</small>
                      </button>{" "}
                      {isHolding && <span className="cockpit-chip">持仓</span>}
                      {!isHolding && isPlan && <span className="cockpit-chip good">观察</span>}
                      {!isHolding && !isPlan && isFav && <span className="cockpit-chip muted">自选</span>}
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
