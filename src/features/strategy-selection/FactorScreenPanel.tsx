import "../../styles/routes/factor-screen-theme.css";
import { useCallback, useEffect, useState } from "react";
import { Bookmark, BookmarkCheck, Filter, MessagesSquare, Play } from "lucide-react";
import { CockpitAddTrigger, useCockpitAdd } from "../../components/CockpitAddButton";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";
import { canOpenAgent, openAgentWithPrompt } from "../ai-agent/agentModel";
import { mutateWatchlist } from "../collections/watchlistIO";
import { inferSecid } from "../../domain/securityIdentifiers";
import { userErrorText } from "../../userErrorText";
import { CopyCodesButton } from "./CopyCodesButton";
import { FACTOR_STRATEGY_OPTIONS, funnelText, weightsText, type FactorPick, type FactorScreenResult } from "./factorScreenModel";

const QUALITY_LABEL = { observed: "观测", inferred: "推断", unknown: "缺数据" } as const;

/** 展示用（纯渲染，便于测试）。 */
export function FactorScreenView({
  result,
  onOpen,
  favoriteCodes,
  onToggleFavorite,
  plannedCodes,
  onOpenPlan,
  onAskAi
}: {
  result: FactorScreenResult;
  onOpen?: ((security: Security) => void) | undefined;
  favoriteCodes?: ReadonlySet<string> | undefined;
  onToggleFavorite?: ((security: Security) => void) | undefined;
  plannedCodes?: ReadonlySet<string> | undefined;
  onOpenPlan?: ((target: QuickPlanTarget) => void) | undefined;
  onAskAi?: ((pick: FactorPick) => void) | undefined;
}) {
  const showActions = Boolean(onToggleFavorite || onOpenPlan || onAskAi);
  return <div className="factor-screen-body">
    {result.warnings.length > 0 && <ul className="etf-rotation-warnings" role="status">{result.warnings.map((text, index) => <li key={`${text}-${index}`}>{text}</li>)}</ul>}
    <p className="factor-screen-meta">
      <b>{result.strategy.name}</b>：{result.strategy.summary}。权重 {weightsText(result.strategy.weights)}（↑ 越大越好，↓ 越小越好）。<br />
      {funnelText(result.funnel)}。报表期 {result.reportPeriod}。
    </p>
    {result.picks.length === 0 ? <p className="factor-screen-empty">这套策略现在没有选出股票。</p>
      : <div className="bond-table-wrap" role="region" aria-label="多因子选股结果" tabIndex={0}>
        <table className="bond-table factor-screen-table">
          <thead><tr><th scope="col">#</th><th scope="col">股票</th><th scope="col">综合分</th><th scope="col">现价</th><th scope="col">因子</th><th scope="col">为什么选它</th><th scope="col">为什么是现在</th>{showActions && <th scope="col">操作</th>}</tr></thead>
          <tbody>{result.picks.map(pick => <PickRow key={pick.code} pick={pick} strategyName={result.strategy.name} onOpen={onOpen} favoriteCodes={favoriteCodes} onToggleFavorite={onToggleFavorite} plannedCodes={plannedCodes} onOpenPlan={onOpenPlan} onAskAi={onAskAi} />)}</tbody>
        </table>
      </div>}
    <small className="etf-rotation-note">{result.note} 综合分是各因子在可比股票里的百分位按权重加权（0–100）。「观测」是报表、行情或日线里的实际数字。</small>
  </div>;
}

function PickRow({
  pick,
  strategyName,
  onOpen,
  favoriteCodes,
  onToggleFavorite,
  plannedCodes,
  onOpenPlan,
  onAskAi
}: {
  pick: FactorPick;
  strategyName: string;
  onOpen?: ((security: Security) => void) | undefined;
  favoriteCodes?: ReadonlySet<string> | undefined;
  onToggleFavorite?: ((security: Security) => void) | undefined;
  plannedCodes?: ReadonlySet<string> | undefined;
  onOpenPlan?: ((target: QuickPlanTarget) => void) | undefined;
  onAskAi?: ((pick: FactorPick) => void) | undefined;
}) {
  const secid = inferSecid(pick.code);
  const sec: Security = { code: pick.code, name: pick.name, secid, assetType: "stock" };
  const isFav = Boolean(favoriteCodes?.has(pick.code));
  const showActions = Boolean(onToggleFavorite || onOpenPlan || onAskAi);
  const noteReason = pick.whySelected[0]?.text || "";
  return <tr>
    <td>{pick.rank}</td>
    <td>{onOpen ? <button type="button" className="bond-identity" onClick={() => onOpen(sec)}><b>{pick.name}</b><code>{pick.code}</code></button>
      : <span className="bond-identity"><b>{pick.name}</b><code>{pick.code}</code></span>}<small>{pick.industry}{pick.marketCapYi !== null ? ` · ${pick.marketCapYi} 亿` : ""}</small></td>
    <td><b>{pick.score ?? "--"}</b>{pick.coveragePct !== null && pick.coveragePct < 100 && <small title="有因子缺数据，按其余因子计分">因子覆盖 {pick.coveragePct}%</small>}</td>
    <td>{pick.latest ?? "--"}{pick.changePct !== null && <small className={pick.changePct > 0 ? "rise" : pick.changePct < 0 ? "fall" : ""}>{pick.changePct > 0 ? "+" : ""}{pick.changePct}%</small>}</td>
    <td className="factor-screen-factors">{Object.entries(pick.factors).map(([id, factor]) => <span key={id} title={`权重 ${factor.weight}% · 百分位分 ${factor.score ?? "缺"}`}>{factor.label} <b>{factor.value ?? "--"}</b>{factor.value !== null ? factor.unit : ""}</span>)}</td>
    <td className="factor-screen-why">{pick.whySelected.map(item => <span key={item.code}>{item.text}<em className={item.quality}>{QUALITY_LABEL[item.quality]}</em></span>)}</td>
    <td className="factor-screen-why">{pick.whyNow.map(item => <span key={item.code}>{item.text}<em className={item.quality}>{QUALITY_LABEL[item.quality]}</em></span>)}</td>
    {showActions && (
      <td>
        <div className="ai-picks-quick-actions">
          {onToggleFavorite && (
            <button
              type="button"
              className={`table-action${isFav ? " active" : ""}`}
              onClick={() => onToggleFavorite(sec)}
              title={isFav ? "移出自选监控" : "加入自选监控"}
            >
              {isFav ? <BookmarkCheck size={12} /> : <Bookmark size={12} />}
              {isFav ? "已自选" : "+自选"}
            </button>
          )}
          {onOpenPlan && (
            <CockpitAddTrigger
              security={{ code: pick.code, name: pick.name, secid }}
              source={`多因子·${strategyName}`}
              referencePrice={pick.latest}
              defaultNote={`${strategyName} #${pick.rank}${pick.score !== null ? `（${pick.score}分）` : ""}${noteReason ? ` · ${noteReason}` : ""}`}
              planned={Boolean(plannedCodes?.has(pick.code))}
              onOpen={onOpenPlan}
            />
          )}
          {onAskAi && (
            <button
              type="button"
              className="table-action"
              aria-label={`向 AI 询问 ${pick.name} ${pick.code}`}
              title={`带着多因子得分与入选依据让 AI 复核 ${pick.name}`}
              onClick={() => onAskAi(pick)}
            >
              <MessagesSquare size={12} />
              问AI
            </button>
          )}
        </div>
      </td>
    )}
  </tr>;
}

/** 多因子选股面板：点按钮才计算（要读全市场报表和行情，首次约 10–30 秒）。 */
/** 选股一次要十几秒：结果留在模块里，点开个股再返回、或切走再回来时不用重跑。 */
type FactorStore = { strategyId: string; result: FactorScreenResult | null; busy: boolean; error: string; seq: number };
const factorCache: FactorStore = { strategyId: "quality_value", result: null, busy: false, error: "", seq: 0 };
const factorListeners = new Set<() => void>();
const notifyFactorListeners = () => { factorListeners.forEach(fn => fn()); };

export default function FactorScreenPanel({ onOpen }: { onOpen?: ((security: Security) => void) | undefined }) {
  const api = typeof window === "undefined" ? undefined : window.stockApi?.screenFactors;
  const cockpit = useCockpitAdd();
  const [favoriteCodes, setFavoriteCodes] = useState<Set<string>>(() => new Set());
  const canToggleFavorite = typeof window !== "undefined" && typeof window.stockApi?.getWatchlist === "function" && typeof window.stockApi?.saveWatchlist === "function";
  useEffect(() => {
    if (!canToggleFavorite) return undefined;
    let active = true;
    void window.stockApi.getWatchlist().then(list => {
      if (active && Array.isArray(list)) {
        setFavoriteCodes(new Set(list.filter(item => item.favorite || !item.autoAdded).map(item => item.code)));
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [canToggleFavorite]);
  const toggleFavorite = useCallback((sec: Security) => {
    if (!canToggleFavorite) return;
    void mutateWatchlist(list => {
      const existing = list.find(item => item.code === sec.code);
      const isFav = Boolean(existing && (existing.favorite || !existing.autoAdded));
      const now = new Date().toISOString();
      return isFav
        ? existing?.autoAdded
          ? list.map(item => {
              if (item.code !== sec.code) return item;
              const copy = { ...item, favorite: false };
              delete copy.favoriteAddedAt;
              return copy;
            })
          : list.filter(item => item.code !== sec.code)
        : existing
          ? list.map(item => item.code === sec.code ? { ...item, favorite: true, favoriteAddedAt: now } : item)
          : [...list, { ...sec, createdAt: now, favoriteAddedAt: now, favorite: true, autoAdded: false, note: "" }];
    }, { accept: saved => setFavoriteCodes(new Set(saved.filter(item => item.favorite || !item.autoAdded).map(item => item.code))) }).catch(() => undefined);
  }, [canToggleFavorite]);
  const [, bump] = useState(0);
  useEffect(() => {
    const sync = () => bump(v => v + 1);
    factorListeners.add(sync);
    return () => { factorListeners.delete(sync); };
  }, []);
  const { strategyId, result, busy, error } = factorCache;
  const setStrategyId = (value: string) => { factorCache.strategyId = value; notifyFactorListeners(); };
  const run = useCallback(() => {
    if (typeof api !== "function") return;
    const seq = ++factorCache.seq;
    const targetStrategy = factorCache.strategyId;
    factorCache.busy = true;
    factorCache.error = "";
    notifyFactorListeners();
    void api({ strategyId: targetStrategy, top: 20 }).then(next => {
      if (seq !== factorCache.seq) return;
      factorCache.result = next;
    }).catch(reason => {
      if (seq !== factorCache.seq) return;
      factorCache.error = userErrorText(reason, "多因子选股失败");
    }).finally(() => {
      if (seq === factorCache.seq) {
        factorCache.busy = false;
        notifyFactorListeners();
      }
    });
  }, [api]);
  if (typeof api !== "function") return <section className="panel factor-screen" aria-label="多因子选股"><div className="strategy-stock-empty"><Filter size={28} /><b>多因子选股需要在桌面版使用</b></div></section>;
  const option = FACTOR_STRATEGY_OPTIONS.find(item => item.id === strategyId);
  const showingStaleStrategy = Boolean(result && result.strategy?.id && result.strategy.id !== strategyId);
  return <section className="panel factor-screen" aria-label="多因子选股">
    <header className="etf-rotation-head">
      <b><Filter size={14} /> 多因子选股</b>
      <small>用最新一期业绩、估值和近 60 日量价给全市场打分，和按形态选的「策略选股」互补。</small>
      <label>策略<select value={strategyId} disabled={busy} onChange={event => setStrategyId(event.target.value)}>{FACTOR_STRATEGY_OPTIONS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <span className="factor-screen-hint">{option?.summary}</span>
      {result && result.picks.length > 0 && <CopyCodesButton codes={result.picks.map(item => item.code)} />}
      <button type="button" className="primary-btn" disabled={busy} onClick={run}><Play size={14} />{busy ? "选股中…（首次约半分钟）" : result && !showingStaleStrategy ? "重新选股" : "开始选股"}</button>
    </header>
    {showingStaleStrategy && !busy && (
      <div className="holdings-quick-bar" role="status">
        <span>当前下方仍是「<b>{result!.strategy.name}</b>」的上次结果，点右上角「开始选股」计算「<b>{option?.name || strategyId}</b>」。</span>
      </div>
    )}
    {error && <div className="test-result fail" role="alert"><span />{error}</div>}
    {!result && !error && (
      <div className="strategy-stock-empty factor-screen-empty" role="status">
        <Filter size={28} />
        <b>{busy ? "正在给全市场打分…" : `选好策略，点「开始选股」`}</b>
        <p>{busy ? "要读全市场报表和行情，首次约半分钟；可以先去别的页面，回来结果还在。" : `当前策略「${option?.name || "--"}」：${option?.summary || ""}。每只入选股票都会写明为什么选它、为什么是现在。`}</p>
      </div>
    )}
    {result && (
      <FactorScreenView
        result={result}
        onOpen={onOpen}
        favoriteCodes={favoriteCodes}
        onToggleFavorite={canToggleFavorite ? toggleFavorite : undefined}
        plannedCodes={cockpit.plannedCodes}
        onOpenPlan={cockpit.open}
        onAskAi={canOpenAgent() ? (pick) => {
          const reasons = pick.whySelected.map(item => item.text).join("；");
          const timing = pick.whyNow.map(item => item.text).join("；");
          openAgentWithPrompt(
            { code: pick.code, name: pick.name, assetType: "stock" },
            `${pick.name}（${pick.code}）在多因子选股「${result.strategy.name}」中排第 ${pick.rank} 名（综合分 ${pick.score ?? "--"}，现价 ${pick.latest ?? "--"}）。入选依据：${reasons || "基本面与估值因子靠前"}；时点依据：${timing || "近期量价表现"}。请结合财报质量、近期公告排雷、周/日多周期趋势与筹码赔率（R:R），复核是否存在价值陷阱或买点机会，并给出具体介入与止损参考。`,
            { title: `多因子复核 · ${pick.name}` }
          );
        } : undefined}
      />
    )}
    {cockpit.modal}
  </section>;
}
