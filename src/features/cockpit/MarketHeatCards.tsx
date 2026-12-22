import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Flame, MessagesSquare, Plus, RefreshCw, Thermometer } from "lucide-react";
import type { HotStockList, MarketBreadthSnapshot } from "../../shared/ipc-contract";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { startVisibleInterval } from "../../visiblePolling";
import { shanghaiDateTag } from "../../dateUtils";
import { inMarketStreamWindow } from "./indexBoardModel";
import { canOpenAgent, openAgentWithPrompt } from "../ai-agent/agentModel";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";

/** 同花顺「市场温度」：全市场涨跌分布柱状图 + 赚钱效应。 */
export const MarketBreadthCard = memo(function MarketBreadthCard({ live }: { live: boolean }) {
  const [data, setData] = useState<MarketBreadthSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const lastRef = useRef(0);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const load = useCallback(async (forceRefresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getMarketBreadth !== "function") return;
    const seq = ++seqRef.current;
    lastRef.current = Date.now();
    try {
      const next = await api.getMarketBreadth({ forceRefresh });
      if (!mountedRef.current || seq !== seqRef.current) return;
      setData(next);
      setFailed(false);
    } catch {
      if (mountedRef.current && seq === seqRef.current) setFailed(true);
    }
  }, []);
  useEffect(() => { void load(false); }, [load]);
  useEffect(() => {
    if (!live) return undefined;
    return startVisibleInterval(() => {
      const gap = inMarketStreamWindow(Date.now()) ? 15_000 : 300_000;
      if (Date.now() - lastRef.current >= gap) void load(false);
    }, 15_000, { resumeOnVisible: true });
  }, [live, load]);

  if (typeof window !== "undefined" && typeof window.stockApi?.getMarketBreadth !== "function") return null;
  if (!data) {
    return (
      <section className="panel cockpit-breadth" aria-label="市场温度">
        <div className="cockpit-empty"><p>{failed ? "涨跌分布暂时没取到" : "正在读取全市场涨跌分布…"}</p></div>
      </section>
    );
  }
  const max = Math.max(1, ...data.buckets.map(b => b.count));
  const temp = data.temperature;
  const pending = data.preOpenPending === true || temp === null;
  const tone = pending || temp === null ? "flat" : temp >= 55 ? "up" : temp < 45 ? "down" : "flat";
  const today = shanghaiDateTag();
  const isPreviousSession = Boolean(data.date && today && today !== "--" && data.date < today);
  return (
    <section className="panel cockpit-breadth" aria-label="市场温度">
      <header className="cockpit-breadth-head">
        <div className="cockpit-breadth-title">
          <Thermometer size={15} />
          <h3>市场温度</h3>
          <span className={`cockpit-breadth-temp tone-${tone}`} title="上涨家数占全部 A 股的比例">{pending ? "待开盘" : `${data.temperature}° · ${data.mood}`}</span>
          {isPreviousSession && <small className="cockpit-muted">上日 {data.date} 收盘</small>}
        </div>
        <div className="cockpit-breadth-stats">
          <span className="rise">涨 <b>{data.up}</b></span>
          <span className="flat">平 <b>{data.flat}</b></span>
          <span className="fall">跌 <b>{data.down}</b></span>
          <span className="rise">涨停 <b>{data.limitUp}</b></span>
          <span className="fall">跌停 <b>{data.limitDown}</b></span>
        </div>
      </header>
      <div className="cockpit-breadth-bars" role="img" aria-label={`涨跌分布：${data.buckets.map(b => `${b.label} ${b.count} 家`).join("，")}`}>
        {data.buckets.map(bucket => (
          <div className={`cockpit-breadth-col tone-${bucket.tone}`} key={bucket.id} title={`${bucket.label}：${bucket.count} 家`}>
            <small className="n">{bucket.count}</small>
            <i style={{ height: `${Math.max(2, (bucket.count / max) * 100)}%` }} />
            <small className="l">{bucket.label}</small>
          </div>
        ))}
      </div>
    </section>
  );
});

/** 同花顺 App「热榜」：1 小时 / 24 小时人气榜，带上榜原因与连板标签。 */
export const HotStocksCard = memo(function HotStocksCard({ live, onOpenStock, onAddToPlan, holdingCodes }: {
  live: boolean;
  onOpenStock: (security: Security, originLabel?: string, queue?: Security[]) => void;
  onAddToPlan: (target: QuickPlanTarget) => void;
  holdingCodes: Set<string>;
}) {
  const [period, setPeriod] = useState<"hour" | "day">("hour");
  const [data, setData] = useState<HotStockList | null>(null);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const seqRef = useRef(0);
  const load = useCallback(async (p: "hour" | "day", forceRefresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getHotStocks !== "function") return;
    const seq = ++seqRef.current;
    try {
      const value = await api.getHotStocks({ period: p, forceRefresh });
      if (seq !== seqRef.current) return;
      setData(value);
      setFailed(false);
    } catch {
      if (seq === seqRef.current) setFailed(true);
    }
  }, []);
  useEffect(() => { void load(period, false); }, [period, load]);
  useEffect(() => {
    if (!live) return undefined;
    return startVisibleInterval(() => { if (inMarketStreamWindow(Date.now())) void load(period, false); }, 60_000, { resumeOnVisible: true });
  }, [live, period, load]);

  const items = useMemo(
    () => (data?.period === period ? data.items : []).slice(0, expanded ? 30 : 10),
    [data, period, expanded]
  );
  const hotQueue = useMemo<Security[]>(
    () => items.map(item => ({ code: item.code, name: item.name, secid: inferSecid(item.code), assetType: inferAssetType(item.code) })),
    [items]
  );
  if (typeof window !== "undefined" && typeof window.stockApi?.getHotStocks !== "function") return null;
  return (
    <section className="panel cockpit-hot" aria-label="同花顺热股榜">
      <header className="cockpit-hot-head">
        <div className="cockpit-hot-title">
          <Flame size={15} />
          <h3>热股榜</h3>
          <small className="cockpit-muted">同花顺人气 · 带上榜原因</small>
        </div>
        <div className="cockpit-hot-tools">
          <div className="cockpit-tier-group" role="tablist" aria-label="热榜周期">
            {(["hour", "day"] as const).map(p => (
              <button key={p} type="button" role="tab" aria-selected={period === p} className={`table-action${period === p ? " active" : ""}`} onClick={() => setPeriod(p)}>
                {p === "hour" ? "1小时" : "24小时"}
              </button>
            ))}
          </div>
          <button type="button" className="table-action" aria-label="刷新热股榜" onClick={() => void load(period, true)}><RefreshCw size={11} /></button>
        </div>
      </header>
      {!items.length ? (
        <div className="cockpit-empty"><p>{failed ? "同花顺热股榜暂时没取到" : "正在读取热股榜…"}</p></div>
      ) : (
        <ol className="cockpit-hot-list">
          {items.map(item => (
            <li key={item.code} className="cockpit-hot-row">
              <span className={`cockpit-hot-rank${item.rank <= 3 ? " top" : ""}`}>{item.rank}</span>
              <div className="cockpit-hot-main">
                <div className="cockpit-hot-line">
                  <button
                    type="button"
                    className="link-btn"
                    title={item.detail || item.reason || item.code}
                    onClick={() => onOpenStock({ code: item.code, name: item.name, secid: inferSecid(item.code), assetType: inferAssetType(item.code) }, "返回今日驾驶舱", hotQueue)}
                  >
                    <b>{item.name}</b> <small>{item.code}</small>
                  </button>
                  {holdingCodes.has(item.code) && <span className="cockpit-chip">持仓</span>}
                  {item.popularity && <span className={`cockpit-chip ${/板/.test(item.popularity) ? "danger" : "muted"}`}>{item.popularity}</span>}
                  <span className={`cockpit-hot-pct ${item.changePct === null ? "" : item.changePct >= 0 ? "rise" : "fall"}`}>
                    {item.changePct === null ? "--" : `${item.changePct >= 0 ? "+" : ""}${item.changePct.toFixed(2)}%`}
                  </span>
                </div>
                <small className="cockpit-hot-reason">{item.reason || item.concepts.join(" · ") || "—"}</small>
              </div>
              <span className="cockpit-plan-actions">
                <button
                  type="button"
                  className="table-action"
                  title="设定买点与止损加入驾驶舱观察"
                  onClick={() => onAddToPlan({ code: item.code, name: item.name, secid: inferSecid(item.code), assetType: inferAssetType(item.code), referencePrice: null, source: "热股榜", defaultNote: `同花顺热榜第${item.rank} · ${item.reason || item.concepts.join("、")}` })}
                >
                  <Plus size={11} />观察
                </button>
                {canOpenAgent() && (
                  <button
                    type="button"
                    className="table-action"
                    title="问 AI：热度能否持续、追高风险"
                    onClick={() => openAgentWithPrompt(
                      { code: item.code, name: item.name, assetType: inferAssetType(item.code) },
                      `${item.name}（${item.code}）当前位列同花顺${period === "hour" ? "1小时" : "24小时"}热股榜第 ${item.rank} 名${item.popularity ? `（${item.popularity}）` : ""}，上榜原因：${item.reason || item.concepts.join("、") || "未注明"}。请判断这波热度是题材主升还是一日游，评估追高风险，并给出明日竞价与盘中的应对要点。`,
                      { title: `热榜诊断 · ${item.name}`, userContext: { origin: "cockpit-hot", rank: item.rank } }
                    )}
                  >
                    <MessagesSquare size={11} />问AI
                  </button>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
      {data && data.items.length > 10 && (
        <button type="button" className="link-btn cockpit-hot-more" onClick={() => setExpanded(v => !v)}>
          {expanded ? "收起" : `展开前 30 名`}
        </button>
      )}
    </section>
  );
});
