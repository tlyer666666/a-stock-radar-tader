import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownRight, ArrowLeftRight, ArrowUpRight, MessagesSquare, Plus, RefreshCw } from "lucide-react";
import type {
  MarketFundFlowItem,
  MarketFundFlowScope,
  MarketFundFlowSnapshot,
  MarketFundFlowTier
} from "../../shared/ipc-contract";
import type { WorkspaceView } from "../../workspaceView";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { startVisibleInterval } from "../../visiblePolling";
import { inMarketStreamWindow } from "./indexBoardModel";
import { canOpenAgent, openAgentWithPrompt } from "../ai-agent/agentModel";
import { requestOpenSector } from "../sectors/sectorNavigation";
import { formatClock, formatCompactMoney, formatSignedPct, formatUnsignedMoney, toneOf } from "./cockpitFormatters";

const formatSignedMoney = (value: number | null | undefined) => formatCompactMoney(value, true);

const SCOPE_TABS: ReadonlyArray<{ id: MarketFundFlowScope; label: string }> = [
  { id: "industry", label: "行业资金" },
  { id: "concept", label: "概念资金" },
  { id: "stock", label: "个股资金" }
];

const COLLAPSED_ROWS = 6;
const EXPANDED_ROWS = 15;

function tierSubtext(tier: MarketFundFlowTier): string {
  if (tier.inflow !== null && tier.outflow !== null) {
    return `${formatUnsignedMoney(tier.inflow)} / ${formatUnsignedMoney(tier.outflow)}`;
  }
  if (tier.id === "medium") return "中户净流向";
  if (tier.id === "small") return "散户净流向";
  return "实时净流向";
}

function sourceBadgeLabel(source: string | undefined): string {
  if (!source) return "同花顺";
  if (source.includes("预览")) return "同花顺·预览";
  return "同花顺";
}

/** 同花顺风格「资金流向」：全 A 超大/大/中/小单主力结构 + 行业/概念/个股净流入与净流出双栏对比。 */
function MarketFundFlowCard({
  live,
  syncNonce = 0,
  holdingCodes,
  onOpenStock,
  onAddToPlan,
  onNavigate
}: {
  live: boolean;
  syncNonce?: number;
  holdingCodes: ReadonlySet<string>;
  onOpenStock: (security: Security, originLabel?: string) => void;
  onAddToPlan: (target: QuickPlanTarget) => void;
  onNavigate: (view: WorkspaceView) => void;
}) {
  const [scope, setScope] = useState<MarketFundFlowScope>("industry");
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cacheByScope, setCacheByScope] = useState<Partial<Record<MarketFundFlowScope, MarketFundFlowSnapshot>>>({});
  const seqRef = useRef(0);
  const lastFetchRef = useRef<Partial<Record<MarketFundFlowScope, number>>>({});
  const lastSyncNonceRef = useRef(syncNonce);

  const snapshot = cacheByScope[scope] ?? null;

  const load = useCallback(async (nextScope: MarketFundFlowScope, forceRefresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getMarketFundFlow !== "function") return;
    const seq = ++seqRef.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await api.getMarketFundFlow({ scope: nextScope, forceRefresh });
      if (seq !== seqRef.current) return;
      lastFetchRef.current[nextScope] = Date.now();
      setCacheByScope(prev => ({ ...prev, [nextScope]: result }));
      setFailed(false);
    } catch {
      if (seq === seqRef.current) setFailed(true);
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(scope, false);
    return () => {
      seqRef.current += 1;
    };
  }, [scope, load]);

  useEffect(() => {
    if (syncNonce !== lastSyncNonceRef.current) {
      lastSyncNonceRef.current = syncNonce;
      if (syncNonce > 0) void load(scope, true);
    }
  }, [syncNonce, scope, load]);

  useEffect(() => {
    if (!live) return undefined;
    return startVisibleInterval(() => {
      const gap = inMarketStreamWindow(Date.now()) ? 45_000 : 300_000;
      const last = lastFetchRef.current[scope] || 0;
      if (Date.now() - last >= gap) void load(scope, false);
    }, 30_000, { resumeOnVisible: true });
  }, [live, scope, load]);

  const scopeMeta = useMemo(
    () => SCOPE_TABS.find(t => t.id === scope) ?? SCOPE_TABS[0]!,
    [scope]
  );

  if (typeof window !== "undefined" && typeof window.stockApi?.getMarketFundFlow !== "function") {
    return null;
  }

  const limit = expanded ? EXPANDED_ROWS : COLLAPSED_ROWS;
  const inflows = (snapshot?.inflows ?? []).slice(0, limit);
  const outflows = (snapshot?.outflows ?? []).slice(0, limit);
  const maxIn = Math.max(1, ...inflows.map(i => Math.abs(i.netInflow)));
  const maxOut = Math.max(1, ...outflows.map(i => Math.abs(i.netInflow)));
  const canExpand = (snapshot?.inflows?.length ?? 0) > COLLAPSED_ROWS || (snapshot?.outflows?.length ?? 0) > COLLAPSED_ROWS;
  const market = snapshot?.market ?? null;
  const hasRatio = market?.mainInflowRatio !== null && market?.mainInflowRatio !== undefined && Number.isFinite(market.mainInflowRatio);
  const inflowRatio = hasRatio ? Math.max(0, Math.min(100, market!.mainInflowRatio!)) : 50;
  const outflowRatio = Math.round((100 - inflowRatio) * 10) / 10;

  const openStock = (code: string, name: string) => {
    if (!/^\d{6}$/.test(code)) return;
    onOpenStock(
      { code, name, secid: inferSecid(code), assetType: inferAssetType(code) },
      "返回今日驾驶舱"
    );
  };

  const handleItemClick = (item: MarketFundFlowItem) => {
    if (scope === "stock") {
      openStock(item.code, item.name);
      return;
    }
    requestOpenSector({
      code: item.code,
      name: item.name,
      boardType: scope,
      ...(scope === "concept" ? { conceptCid: item.code } : {}),
      changePct: item.changePct,
      netInflow: item.netInflow,
      memberCount: item.memberCount
    });
    onNavigate("sectors");
  };

  const handleAskAi = () => {
    if (!canOpenAgent() || !snapshot) return;
    const tierNet = (id: string) => market?.tiers.find(t => t.id === id)?.net;
    const marketSummary = market
      ? `同花顺全A主力净流 ${formatSignedMoney(market.mainNet)}（超大单 ${formatSignedMoney(tierNet("super"))}，大单 ${formatSignedMoney(tierNet("large"))}，中单 ${formatSignedMoney(tierNet("medium"))}，小单 ${formatSignedMoney(tierNet("small"))}，全A成交 ${formatUnsignedMoney(market.totalAmount)}）`
      : "全A资金结构待补齐";
    const inText = inflows.slice(0, 5).map((i, idx) => `${idx + 1}.${i.name} ${formatSignedMoney(i.netInflow)}(${formatSignedPct(i.changePct)})`).join("、");
    const outText = outflows.slice(0, 5).map((i, idx) => `${idx + 1}.${i.name} ${formatSignedMoney(i.netInflow)}(${formatSignedPct(i.changePct)})`).join("、");
    openAgentWithPrompt(
      { kind: "market", name: `同花顺${scopeMeta.label}流向` },
      `当前同花顺资金流向快照：${marketSummary}。${scopeMeta.label}净流入前列：${inText || "无"}；净流出前列：${outText || "无"}。请研判主力资金高低切换方向、净流入板块持续性以及大额流出方向的抛压风险。`,
      { title: `${scopeMeta.label}流向解读`, userContext: { origin: "cockpit-fund-flow", scope } }
    );
  };

  const renderFlowList = (rows: MarketFundFlowItem[], direction: "in" | "out", maxAbs: number) => {
    const isIn = direction === "in";
    return (
      <div className={`fund-flow-col is-${direction}`}>
        <div className="fund-flow-col-head">
          <span className={`fund-flow-col-title ${isIn ? "up" : "down"}`}>
            {isIn ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
            <b>{isIn ? "主力净流入" : "主力净流出"}</b>
          </span>
          <span className="fund-flow-col-hint">流入 / 流出 · 净额</span>
        </div>
        {!rows.length ? (
          <div className="fund-flow-empty">暂无{isIn ? "净流入" : "净流出"}数据</div>
        ) : (
          <ol className="fund-flow-list">
            {rows.map((item, idx) => {
              const barPct = Math.max(6, Math.min(100, Math.round((Math.abs(item.netInflow) / maxAbs) * 100)));
              const pctTone = toneOf(item.changePct);
              const netTone = toneOf(item.netInflow);
              return (
                <li key={`${direction}-${item.code}-${idx}`} className="fund-flow-row">
                  <div className="fund-flow-row-top">
                    <span className={`hot-sector-rank${idx < 3 ? ` top tone-${isIn ? "up" : "down"}` : ""}`}>
                      {idx + 1}
                    </span>
                    <button
                      type="button"
                      className="fund-flow-name"
                      title={scope === "stock" ? `打开 ${item.name}（${item.code}）分析` : `查看「${item.name}」成分股`}
                      onClick={() => handleItemClick(item)}
                    >
                      <b>{item.name}</b>
                      {scope === "stock" && <small>{item.code}</small>}
                      {scope === "stock" && holdingCodes.has(item.code) && <span className="cockpit-chip">持仓</span>}
                    </button>
                    <span className={`fund-flow-pct ${pctTone}`}>
                      {formatSignedPct(item.changePct)}
                    </span>
                    <span className="fund-flow-bar-track" aria-hidden="true">
                      <i className={netTone === "flat" ? (isIn ? "up" : "down") : netTone} style={{ width: `${barPct}%` }} />
                    </span>
                    <strong className={`fund-flow-net ${netTone}`}>
                      {formatSignedMoney(item.netInflow)}
                    </strong>
                    {scope === "stock" && (
                      <button
                        type="button"
                        className="table-action stock-rank-add"
                        aria-label={`将 ${item.name} 加入观察计划`}
                        title="加入驾驶舱观察计划"
                        onClick={() => onAddToPlan({
                          code: item.code,
                          name: item.name,
                          secid: inferSecid(item.code),
                          assetType: inferAssetType(item.code),
                          referencePrice: item.latest,
                          source: isIn ? "主力净流入榜" : "主力净流出榜",
                          defaultNote: `同花顺主力净流 ${formatSignedMoney(item.netInflow)} · 涨${formatSignedPct(item.changePct)}`
                        })}
                      >
                        <Plus size={11} />
                      </button>
                    )}
                  </div>
                  <div className="fund-flow-row-sub">
                    <span className="fund-flow-io-nums">
                      入 <em>{formatUnsignedMoney(item.inflow)}</em> · 出 <em>{formatUnsignedMoney(item.outflow)}</em>
                    </span>
                    {scope === "stock" ? (
                      <span className="fund-flow-extra">
                        {item.latest !== null ? `现价 ${item.latest.toFixed(2)}` : ""}
                        {item.turnoverRate !== null ? ` · 换 ${item.turnoverRate.toFixed(2)}%` : ""}
                      </span>
                    ) : item.leaderName && item.leaderCode ? (
                      <button
                        type="button"
                        className="fund-flow-leader-btn"
                        title={`打开领涨股 ${item.leaderName}（${item.leaderCode}）`}
                        onClick={() => openStock(item.leaderCode, item.leaderName)}
                      >
                        领涨 <b>{item.leaderName}</b> <em className={toneOf(item.leaderChangePct)}>{formatSignedPct(item.leaderChangePct)}</em>
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    );
  };

  return (
    <section className="panel cockpit-fund-flow" aria-label="同花顺资金流向">
      <header className="fund-flow-head">
        <div className="fund-flow-brand">
          <span className="fund-flow-title">
            <ArrowLeftRight size={15} />
            <h3>资金流向</h3>
            <span className="hot-sectors-source-pill" title={snapshot?.source || "同花顺数据中心"}>
              {sourceBadgeLabel(snapshot?.source)}
            </span>
          </span>
          <div className="fund-flow-tabs" role="tablist" aria-label="资金流向维度">
            {SCOPE_TABS.map(tab => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={scope === tab.id}
                className={`fund-flow-tab${scope === tab.id ? " active" : ""}`}
                onClick={() => { setScope(tab.id); setExpanded(false); }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="fund-flow-tools">
          {snapshot?.fetchedAt && (
            <span className="stock-rank-clock">{formatClock(snapshot.fetchedAt)}</span>
          )}
          <button
            type="button"
            className="table-action"
            aria-label="刷新资金流向"
            title="刷新同花顺实时资金流向"
            disabled={loading}
            onClick={() => void load(scope, true)}
          >
            <RefreshCw size={11} className={loading ? "spin" : ""} />
          </button>
          {canOpenAgent() && snapshot && (inflows.length > 0 || outflows.length > 0) && (
            <button
              type="button"
              className="table-action"
              title="让 AI 研判当前主力资金流向与高低切换"
              onClick={handleAskAi}
            >
              <MessagesSquare size={11} />问AI
            </button>
          )}
        </div>
      </header>

      {market && (
        <div className="fund-flow-overview" aria-label="全市场主力资金结构">
          <div className="fund-flow-main-kpi">
            <div className="fund-flow-main-head">
              <span className="label">全A主力净流</span>
              <strong className={`val ${toneOf(market.mainNet)}`}>{formatSignedMoney(market.mainNet)}</strong>
              {market.totalAmount !== null && (
                <small className="amt">全A成交 {formatUnsignedMoney(market.totalAmount)}</small>
              )}
            </div>
            <div className="fund-flow-ratio-wrap">
              <span className="in">
                流入 {formatUnsignedMoney(market.mainInflow)}
                {hasRatio ? ` (${inflowRatio}%)` : ""}
              </span>
              <span className="fund-flow-ratio-bar" aria-hidden="true">
                <i className="up" style={{ width: `${inflowRatio}%` }} />
                <i className="down" style={{ width: `${outflowRatio}%` }} />
              </span>
              <span className="out">
                流出 {formatUnsignedMoney(market.mainOutflow)}
                {hasRatio ? ` (${outflowRatio}%)` : ""}
              </span>
            </div>
          </div>
          <div className="fund-flow-tiers">
            {market.tiers.map(tier => (
              <div
                key={tier.id}
                className={`fund-flow-tier tone-${toneOf(tier.net)}`}
                title={
                  tier.inflow !== null && tier.outflow !== null
                    ? `${tier.label}：流入 ${formatUnsignedMoney(tier.inflow)} · 流出 ${formatUnsignedMoney(tier.outflow)}`
                    : `${tier.label}净流向：${formatSignedMoney(tier.net)}`
                }
              >
                <span>{tier.label}</span>
                <b>{formatSignedMoney(tier.net)}</b>
                <small>{tierSubtext(tier)}</small>
              </div>
            ))}
          </div>
        </div>
      )}

      {!snapshot ? (
        <div className="cockpit-empty">
          <p>{failed ? "同花顺资金流向暂时没取到，可稍后重试" : `正在读取同花顺${scopeMeta.label}…`}</p>
        </div>
      ) : (
        <div className="fund-flow-split">
          {renderFlowList(inflows, "in", maxIn)}
          {renderFlowList(outflows, "out", maxOut)}
        </div>
      )}

      {canExpand && (
        <div className="hot-sectors-footer">
          <button
            type="button"
            className="link-btn hot-sectors-expand"
            onClick={() => setExpanded(v => !v)}
          >
            {expanded ? `收起为前 ${COLLAPSED_ROWS} 名` : `展开前 ${EXPANDED_ROWS} 名净流入/净流出`}
          </button>
        </div>
      )}
    </section>
  );
}

export default memo(MarketFundFlowCard);
