import { useEffect, useRef, useState } from "react";
import { Bot, Check, Copy, History, LoaderCircle, MessagesSquare, RefreshCw, Sparkles, Wrench } from "lucide-react";
import { AgentMarkdown } from "../ai-agent/AnswerMarkdown";
import { markdownToPlainText } from "../ai-agent/agentMarkdown";
import { canOpenAgent, openAgentWithPrompt } from "../ai-agent/agentModel";
import { aiErrorMessage, formatAiStamp } from "../strategy-selection/aiSelectionModel";
import { useCockpitAdd } from "../../components/CockpitAddButton";
import { inferSecid } from "../../domain/securityIdentifiers";
import { readTrendPlans, saveQuickObservationPlan, TREND_PLAN_STORAGE_KEY, writeTrendPlans } from "../../trendWorkspace";

function parseWatchTarget(rawName: string): { code: string; cleanName: string } {
  const text = String(rawName || "").trim();
  const codeMatch = text.match(/(?:^|\D)(\d{6})(?:\D|$)/);
  const code = codeMatch?.[1] || "";
  const cleanName = text.replace(/[（(\s]*\d{6}[)）\s]*/g, "").trim() || text;
  return { code, cleanName };
}

const stamp = (value: AiStamp) => `${value.model} · ${formatAiStamp(value.generatedAt, "--")}${value.cached ? " · 本机已保存" : ""}`;
const VERDICT_TONE: Record<string, string> = { 兑现: "strong", 部分兑现: "good", 未兑现: "weak", 无法判断: "" };
const STANCE_TONE: Record<string, string> = { 偏多: "strong", 均衡: "good", 谨慎: "warn", 防守: "weak", 看空: "weak" };
const PRIMARY_VERDICT_TONE: Record<string, string> = { 进攻主线: "strong", 只做前排低吸: "good", 控仓观望: "warn", 全面防守: "weak" };

/**
 * 专业复盘 → 市场复盘的「AI 复盘」：用复盘页同一份数据写盘后复盘，并能回看上一次 AI 复盘的判断是否兑现。
 * 打开时只读本机已保存的结果；点按钮才调用模型（用「总结用」的那套模型）。
 */
/** AI 复盘的分析过程：每一轮的思路和调用了哪些复盘技能（默认收起）。 */
function SkillSteps({ steps, live = false }: { steps: AiSkillStep[]; live?: boolean }) {
  const calls = steps.flatMap(step => step.calls);
  return <details className="ai-skill-steps" open={live || undefined}>
    <summary><Wrench size={14} />{live ? "实时调用进展" : "分析过程"} · {steps.filter(step => step.calls.length).length} 轮，调用了 {calls.length} 次技能（{[...new Set(calls.map(call => call.name))].join("、") || "无"}）</summary>
    <ol>{steps.map((step, index) => <li key={index}>
      {step.thought && <p>{step.thought}</p>}
      {step.calls.map((call, callIndex) => <div key={callIndex} className={`ai-skill-call${call.ok ? "" : " failed"}`}>
        <b>{call.name}</b>{call.args && call.args !== "{}" && <code>{call.args}</code>}<small>{call.summary}</small></div>)}
      {!step.calls.length && !live && <small>信息足够，写出复盘结论。</small>}
    </li>)}</ol>
  </details>;
}

export function AiMarketReviewPanel({
  asOfDate,
  onReview,
  archivedAiReview,
  readOnly = false,
  onOpenStockReview,
  onPlanSaved
}: {
  asOfDate: string;
  onReview?: ((review: AiMarketReview | null) => void) | undefined;
  archivedAiReview?: AiMarketReview | null | undefined;
  readOnly?: boolean | undefined;
  onOpenStockReview?: ((target: { code?: string | undefined; name: string }) => void) | undefined;
  onPlanSaved?: ((message: string) => void) | undefined;
}) {
  const api = typeof window === "undefined" ? undefined : window.stockApi?.ai;
  const [review, setReview] = useState<AiMarketReview | null>(null);
  const [lookback, setLookback] = useState<AiLookback | null>(null);
  const [previousDate, setPreviousDate] = useState("");
  const [busy, setBusy] = useState<"" | "review" | "lookback">("");
  const [error, setError] = useState("");
  const [configured, setConfigured] = useState(true);
  const [liveSteps, setLiveSteps] = useState<AiSkillStep[]>([]);
  const [liveText, setLiveText] = useState("");
  const [copiedDeep, setCopiedDeep] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [plannedCodes, setPlannedCodes] = useState<Set<string>>(() => {
    try {
      if (typeof window === "undefined" || !window.localStorage) return new Set();
      return new Set(readTrendPlans(window.localStorage).plans.filter(p => !p.archivedAt).map(p => p.candidate.security.code));
    } catch {
      return new Set();
    }
  });
  const [targetNotice, setTargetNotice] = useState("");
  const cockpit = useCockpitAdd(msg => {
    setTargetNotice(msg);
    onPlanSaved?.(msg);
  });
  const generation = useRef(0);
  const copiedDeepTimerRef = useRef<number | undefined>(undefined);
  const cacheRevision = useRef({ review: 0, lookback: 0 });
  const report = useRef(onReview);
  report.current = onReview;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const onReload = () => setReloadTick(value => value + 1);
    const onPlansSync = (event?: Event) => {
      if (event && "key" in event) {
        const se = event as StorageEvent;
        if (se.key !== null && se.key !== TREND_PLAN_STORAGE_KEY) return;
      }
      try {
        if (window.localStorage) {
          setPlannedCodes(new Set(readTrendPlans(window.localStorage).plans.filter(p => !p.archivedAt).map(p => p.candidate.security.code)));
        }
      } catch {
        // ignore storage restrictions
      }
    };
    window.addEventListener("a-stock-radar:master-unlocked", onReload);
    window.addEventListener("a-stock-radar:ai-config-changed", onReload);
    window.addEventListener("storage", onPlansSync);
    window.addEventListener("a-stock-radar:trend-plans-updated", onPlansSync);
    return () => {
      window.clearTimeout(copiedDeepTimerRef.current);
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("a-stock-radar:master-unlocked", onReload);
        window.removeEventListener("a-stock-radar:ai-config-changed", onReload);
        window.removeEventListener("storage", onPlansSync);
        window.removeEventListener("a-stock-radar:trend-plans-updated", onPlansSync);
      }
    };
  }, []);

  useEffect(() => {
    const current = ++generation.current;
    const cachedAt = { ...cacheRevision.current };
    const stop = () => { generation.current += 1; };
    if (readOnly) {
      const snap = archivedAiReview ?? null;
      setReview(snap);
      setLookback(null);
      setPreviousDate("");
      setBusy("");
      setError("");
      setLiveSteps([]);
      setLiveText("");
      report.current?.(snap);
      return stop;
    }
    setReview(null); setLookback(null); setPreviousDate(""); setBusy(""); setError(""); setLiveSteps([]); setLiveText(""); report.current?.(null);
    if (!api?.cachedMarketReview) return stop;
    void api.status().then(value => { if (generation.current === current) setConfigured(value.configured); }).catch(() => undefined /* optional AI status */);
    void api.cachedMarketReview(asOfDate).then(value => {
      if (generation.current !== current) return;
      setPreviousDate(value.previousDate);
      if (cacheRevision.current.review === cachedAt.review) { setReview(value.review); report.current?.(value.review); }
      if (cacheRevision.current.lookback === cachedAt.lookback) setLookback(value.lookback);
    }).catch(() => undefined /* optional AI review cache */);
    return stop;
  }, [api, asOfDate, readOnly, archivedAiReview, reloadTick]);

  useEffect(() => {
    if (readOnly || busy !== "review" || !api?.onStream) return;
    return api.onStream(event => {
      if (event.channel !== "market-review") return;
      if (event.asOfDate && asOfDate && event.asOfDate !== asOfDate) return;
      if (event.phase === "step") {
        const merged = [...(event.steps || []), ...(event.pendingStep ? [event.pendingStep] : [])];
        setLiveSteps(merged);
      } else if (event.phase === "token" && typeof event.text === "string" && event.text) {
        setLiveText(event.text);
      }
    });
  }, [api, asOfDate, busy, readOnly]);

  if (!api?.marketReview || !api.lookback) return null;
  const run = async (kind: "review" | "lookback") => {
    if (busy) return;
    const current = generation.current;
    cacheRevision.current[kind] += 1; // A fresh review and a saved lookback have independent ownership.
    setBusy(kind); setError("");
    if (kind === "review") { setLiveSteps([]); setLiveText(""); }
    try {
      if (kind === "review") { const value = await api.marketReview!({ force: Boolean(review) }); if (generation.current === current) { setReview(value); report.current?.(value); } }
      else { const value = await api.lookback!({ force: Boolean(lookback) }); if (generation.current === current) setLookback(value); }
    } catch (reason) { if (generation.current === current) setError(aiErrorMessage(reason)); }
    finally { if (generation.current === current) { setBusy(""); setLiveSteps([]); setLiveText(""); } }
  };

  const canJumpAi = typeof window !== "undefined" && typeof window.__aStockOpenSettings === "function";
  const openDeepFollowUp = () => {
    if (!review) return;
    const lines = [
      `基于 ${review.asOfDate} 盘后复盘结论继续深度推演：`,
      `当前定性：${review.headline}（情绪周期：${review.cycle.phase}）`,
      review.mainlines.length ? `主线方向：${review.mainlines.map(item => `${item.name}${item.stage ? `[${item.stage}]` : ""}`).join("、")}` : "",
      review.nextDay.posture ? `次日姿态：${review.nextDay.posture}` : "",
      "请以首席投资官（CIO）视角继续深挖：不要平铺多种情景，只押注明日最高概率的 1 条主路径，拆解明早 9:15–9:25 竞价唯一验证锚、最确定的主攻龙头/中军与唯一认错切换线。"
    ].filter(Boolean).join("\n");
    openAgentWithPrompt({ kind: "market", name: "大盘" }, lines, { title: `${review.asOfDate} 复盘深挖`, analysisMode: "roundtable" });
  };
  const addWatchTargetToCockpit = async (target: { name: string; role?: string | undefined; note?: string | undefined }) => {
    if (typeof window === "undefined" || !window.localStorage) return;
    const gen = generation.current;
    const parsed = parseWatchTarget(target.name);
    let resolvedCode = parsed.code;
    let resolvedName = parsed.cleanName;
    if (!resolvedCode && typeof window.stockApi?.search === "function") {
      try {
        const matches = await window.stockApi.search(parsed.cleanName);
        if (generation.current !== gen) return;
        const stockMatch = (Array.isArray(matches) ? matches : []).find(item => /^\d{6}$/.test(String(item?.code || "")) && (!item.assetType || item.assetType === "stock"));
        if (stockMatch) {
          resolvedCode = stockMatch.code;
          resolvedName = stockMatch.name || parsed.cleanName;
        }
      } catch {
        if (generation.current !== gen) return;
        // search unavailable
      }
    }
    if (!/^\d{6}$/.test(resolvedCode)) {
      const msg = `未能自动匹配「${parsed.cleanName}」的 6 位代码，请点“个股复盘”搜索确认`;
      setTargetNotice(msg);
      onPlanSaved?.(msg);
      return;
    }
    const secid = inferSecid(resolvedCode);
    const reason = `${target.role ? `[${target.role}] ` : ""}${target.note || "AI盘后复盘核心观察"}`.slice(0, 120);
    let referencePrice: number | null = null;
    if (typeof window.stockApi?.getQuoteSnapshot === "function") {
      try {
        const snap = await window.stockApi.getQuoteSnapshot({
          code: resolvedCode,
          name: resolvedName,
          secid,
          assetType: "stock"
        });
        if (generation.current !== gen) return;
        const latest = Number(snap?.quote?.latest ?? snap?.quote?.preClose);
        if (Number.isFinite(latest) && latest > 0) referencePrice = latest;
      } catch {
        if (generation.current !== gen) return;
        // fallback to modal when quote snapshot is unavailable
      }
    }
    if (referencePrice === null) {
      cockpit.open({
        code: resolvedCode,
        name: resolvedName,
        secid,
        asOf: review?.asOfDate || asOfDate,
        defaultNote: reason,
        source: "AI市场复盘"
      });
      return;
    }
    const res = saveQuickObservationPlan(window.localStorage, {
      code: resolvedCode,
      name: resolvedName,
      secid,
      referencePrice,
      asOf: review?.asOfDate || asOfDate,
      reason,
      source: "AI市场复盘"
    });
    if (!res.ok) {
      setTargetNotice(res.error);
      onPlanSaved?.(res.error);
      return;
    }
    if (res.created) {
      const currentPlans = readTrendPlans(window.localStorage).plans;
      writeTrendPlans(
        window.localStorage,
        currentPlans.map(item => (item.id === res.plan.id ? { ...item, note: reason } : item))
      );
    }
    setPlannedCodes(prev => new Set(prev).add(resolvedCode));
    const msg = res.created ? `已将 ${resolvedName} 加入今日驾驶舱（带次日竞价锚点）` : `${resolvedName} 已在今日驾驶舱`;
    setTargetNotice(msg);
    onPlanSaved?.(msg);
  };

  return <section className="panel ai-market-review" aria-label="AI 市场复盘">
    <header className="ai-stock-review-head">
      <div><Bot size={18} /><span><b>AI 复盘</b><small>{configured ? `CIO 高确定性深度复盘：AI 自主调用板块强度、涨停原因、连板梯队、炸板跌停、热股、龙虎榜、外围联动、政策要闻与历次复盘技能，拒绝骑墙平铺，直接给出明日最高确定性主裁决、唯一主攻口、最确定亏钱坑与深度复盘长文${previousDate ? `；可回看 ${previousDate} 的判断` : "；次日可回看兑现情况"}` : "未配置模型：到「设置 → AI 助手」添加模型配置"}</small></span></div>
      <div className="ai-selection-actions">
        {!readOnly && !configured && canJumpAi && <button type="button" className="secondary-btn" onClick={() => window.__aStockOpenSettings?.("ai")}>去配置 AI</button>}
        {review && canOpenAgent() && <button type="button" className="secondary-btn" disabled={!configured || Boolean(busy)} onClick={openDeepFollowUp} title="带着复盘结论跳转到 AI 问股专家圆桌继续追问"><MessagesSquare size={15} />转问股深挖</button>}
        {!readOnly && <button type="button" className="secondary-btn" onClick={() => void run("lookback")} disabled={!configured || Boolean(busy) || !previousDate} title={previousDate ? "" : "还没有更早的 AI 复盘"}>
          {busy === "lookback" ? <LoaderCircle size={15} className="spin" /> : <History size={15} />}{busy === "lookback" ? "回看中…" : lookback ? "重新回看" : "回看上次判断"}</button>}
        {!readOnly && <button type="button" className="primary-btn" onClick={() => void run("review")} disabled={!configured || Boolean(busy)}>
          {busy === "review" ? <LoaderCircle size={15} className="spin" /> : review ? <RefreshCw size={15} /> : <Sparkles size={15} />}{busy === "review" ? "AI 调用技能分析中…" : review ? "重新复盘" : "AI 复盘"}</button>}
      </div>
    </header>
    {error && <div className="test-result fail" role="alert"><span />{error}{canJumpAi && /Key|密钥|鉴权|401|402|403|404|余额|模型|配置/i.test(error) && <button type="button" className="link-btn" onClick={() => window.__aStockOpenSettings?.("ai")}>前往 AI 设置</button>}</div>}
    {busy === "review" && (liveSteps.length > 0 || liveText) && (
      <div className="ai-stream-preview" aria-live="polite">
        {liveSteps.length > 0 && <SkillSteps steps={liveSteps} live />}
        {liveText && (liveText.includes("###") ? <div className="ai-review-deep-markdown"><AgentMarkdown text={liveText} /></div> : <p className="ai-stream-text">{liveText}</p>)}
      </div>
    )}
    {review && <article className="ai-summary ai-market-review-body">
      <h3>{review.headline || "盘后复盘"}<small>数据日 {review.asOfDate} · {stamp(review)} · 把握：{review.confidence}</small></h3>
      {!review.deepReport && !review.primaryCall && !review.expertViews?.length && (
        <p className="ai-upgrade-hint">当前展示的是旧版简版复盘存档；点击右上角「重新复盘」即可拉取外围/政策/龙虎榜并生成新版 CIO 高确定性裁决卡与深度复盘长文。</p>
      )}
      {review.primaryCall && (
        <section className="ai-primary-call-card" aria-label="明日最高确定性裁决">
          <header className="ai-primary-call-head">
            <span className="ai-primary-call-label">明日最高确定性裁决</span>
            <em className={`ai-primary-verdict ${PRIMARY_VERDICT_TONE[review.primaryCall.verdict] || ""}`}>{review.primaryCall.verdict}</em>
            {review.primaryCall.probabilityPct !== null && (
              <span className="ai-primary-prob">主剧本概率 ~{review.primaryCall.probabilityPct}%</span>
            )}
          </header>
          {review.primaryCall.mainPath && <p className="ai-primary-mainpath">{review.primaryCall.mainPath}</p>}
          <div className="ai-primary-call-grid">
            {review.primaryCall.soleFocus && <div className="ai-primary-cell focus"><b>最确定主攻口</b><span>{review.primaryCall.soleFocus}</span></div>}
            {review.primaryCall.soleTrap && <div className="ai-primary-cell trap"><b>最确定亏钱坑</b><span>{review.primaryCall.soleTrap}</span></div>}
            {review.primaryCall.invalidation && <div className="ai-primary-cell invalid"><b>唯一认错切换线</b><span>{review.primaryCall.invalidation}</span></div>}
          </div>
        </section>
      )}
      <div className="ai-cycle"><em>{review.cycle.phase}</em><span>{review.cycle.reason}{review.softwareRegime ? `（软件判断：${review.softwareRegime}）` : ""}</span></div>
      {review.market && <p>{review.market}</p>}
      {review.globalAndMacro && <div className="ai-summary-row"><b>外围与政策催化</b><p>{review.globalAndMacro}</p></div>}
      {!!review.expertViews?.length && (
        <div className="ai-summary-row">
          <b>专家团多视角会诊</b>
          <div className="ai-expert-grid">
            {review.expertViews.map((expert, index) => (
              <div key={`${expert.role}:${index}`} className="ai-expert-card">
                <header>
                  <strong>{expert.role}</strong>
                  <em className={`ai-expert-stance ${STANCE_TONE[expert.stance] || ""}`}>{expert.stance}</em>
                </header>
                <p>{expert.view}</p>
              </div>
            ))}
          </div>
        </div>
      )}
      {!!review.mainlines.length && <div className="ai-summary-row"><b>主线方向与周期</b><ul>{review.mainlines.map(item => <li key={item.name}><em>{item.name}</em>{item.stage && <span className="ai-stage-tag">{item.stage}</span>}{item.leaders && <span className="ai-leaders-tag">核心：{item.leaders}</span>}：{item.comment}</li>)}</ul></div>}
      {review.ladder && <div className="ai-summary-row"><b>连板梯队与负反馈</b><p>{review.ladder}</p></div>}
      {review.indices && <div className="ai-summary-row"><b>指数与风格结构</b><p>{review.indices}</p></div>}
      {!!review.watchTargets?.length && (
        <div className="ai-summary-row">
          <b>核心标的分层观察</b>
          {targetNotice && <small className="review-target-notice" role="status">{targetNotice}</small>}
          <div className="ai-review-table-wrap">
            <table className="ai-review-table">
              <thead><tr><th>标的</th><th>生态位角色</th><th>次日竞价与盘中锚点</th>{(!readOnly || Boolean(onOpenStockReview)) && <th>快捷流转</th>}</tr></thead>
              <tbody>
                {review.watchTargets.map((target, index) => {
                  const parsed = parseWatchTarget(target.name);
                  const isPlanned = Boolean(parsed.code && plannedCodes.has(parsed.code));
                  return (
                    <tr key={`${target.name}:${index}`}>
                      <td>
                        {onOpenStockReview ? (
                          <button
                            type="button"
                            className="link-btn review-watch-target-link"
                            onClick={() => onOpenStockReview({ ...(parsed.code ? { code: parsed.code } : {}), name: parsed.cleanName })}
                            title={`进入 ${target.name} 个股专业复盘`}
                          >
                            <strong>{target.name}</strong>
                          </button>
                        ) : (
                          <strong>{target.name}</strong>
                        )}
                      </td>
                      <td><span className="ai-stage-tag">{target.role || "核心观察"}</span></td>
                      <td>{target.note}</td>
                      {(!readOnly || Boolean(onOpenStockReview)) && (
                        <td>
                          <div className="review-watch-target-actions">
                            {onOpenStockReview && (
                              <button
                                type="button"
                                className="table-action"
                                onClick={() => onOpenStockReview({ ...(parsed.code ? { code: parsed.code } : {}), name: parsed.cleanName })}
                              >
                                个股复盘
                              </button>
                            )}
                            {!readOnly && (
                              <button
                                type="button"
                                className={`table-action${isPlanned ? " active" : ""}`}
                                onClick={() => void addWatchTargetToCockpit(target)}
                                title="连同次日竞价锚点一键加入今日驾驶舱观察计划"
                              >
                                {isPlanned ? "已在驾驶舱" : "+驾驶舱"}
                              </button>
                            )}
                            {!readOnly && canOpenAgent() && (
                              <button
                                type="button"
                                className="table-action"
                                onClick={() => openAgentWithPrompt(
                                  parsed.code ? { code: parsed.code, name: parsed.cleanName } : { kind: "market", name: "大盘" },
                                  `盘后 AI 复盘将「${target.name}」列为「${target.role || "核心观察"}」，次日锚点：${target.note || "观察竞价承接"}。请结合该股筹码成本、分时承接与风险收益比给出明日具体应对与止损边界。`,
                                  { title: `核心观察 · ${parsed.cleanName}` }
                                )}
                              >
                                问AI
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {!!review.scenarios?.length && (
        <div className="ai-summary-row">
          <b>{review.scenarios.length <= 2 ? "明日主剧本与失效切换" : "次日情景推演"}</b>
          <div className="ai-scenario-grid">
            {review.scenarios.map((sc, index) => (
              <div key={`${sc.name}:${index}`} className={`ai-scenario-card${index === 0 && (review.scenarios!.length <= 2 || sc.name.includes("主剧本")) ? " primary" : ""}`}>
                <strong>{sc.name}</strong>
                {sc.trigger && <p><small>触发：</small>{sc.trigger}</p>}
                {sc.action && <p><small>应对：</small>{sc.action}</p>}
                {sc.invalidation && <p><small>失效：</small>{sc.invalidation}</p>}
              </div>
            ))}
          </div>
        </div>
      )}
      {!!review.keyVariables?.length && (
        <div className="ai-summary-row">
          <b>关键变量观察台</b>
          <div className="ai-review-table-wrap">
            <table className="ai-review-table">
              <thead><tr><th>监控变量（含当前值）</th><th>转折触发线与盘面含义</th></tr></thead>
              <tbody>
                {review.keyVariables.map((kv, index) => (
                  <tr key={`${kv.variable}:${index}`}><td><strong>{kv.variable}</strong></td><td>{kv.threshold}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div className="ai-summary-row"><b>次日策略</b><ul>
        {review.nextDay.posture && <li><em>{review.nextDay.posture}</em></li>}
        {review.nextDay.focus.map((item, index) => <li key={`f${index}`}>关注：{item}</li>)}
        {review.nextDay.avoid.map((item, index) => <li key={`a${index}`}>回避：{item}</li>)}</ul></div>
      {!!review.risks.length && <div className="ai-summary-row"><b>风险提示</b><ul>{review.risks.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
      {review.deepReport && (
        <section className="ai-review-deep-report" aria-label="机构级盘后深度复盘长文">
          <header className="ai-review-deep-head">
            <b>机构级盘后深度复盘长文（{[...review.deepReport].length} 字）</b>
            <button type="button" className="link-btn" onClick={() => {
              const text = markdownToPlainText(review.deepReport || "");
              if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                const copyGen = generation.current;
                void navigator.clipboard.writeText(text).then(() => {
                  if (generation.current !== copyGen) return;
                  setCopiedDeep(true);
                  window.clearTimeout(copiedDeepTimerRef.current);
                  copiedDeepTimerRef.current = window.setTimeout(() => setCopiedDeep(false), 1800);
                }).catch(() => undefined);
              }
            }}>{copiedDeep ? <><Check size={13} />已复制</> : <><Copy size={13} />复制全文</>}</button>
          </header>
          <div className="ai-review-deep-markdown"><AgentMarkdown text={review.deepReport} /></div>
        </section>
      )}
      {!!review.steps?.length && <SkillSteps steps={review.steps} />}
    </article>}
    {lookback && <article className="ai-lookback" aria-label="回看上次判断">
      <h3>回看 {lookback.previousDate} 的判断{lookback.hitRatePct !== null ? <span className="ai-hit-rate">兑现度 {lookback.hitRatePct}%（{lookback.judged} 条可验证）</span> : null}<small>{stamp(lookback)}</small></h3>
      {lookback.previousHeadline && <p className="ai-selection-note">当时结论：{lookback.previousHeadline}</p>}
      {lookback.summary && <p>{lookback.summary}</p>}
      <ul className="ai-verdicts">{lookback.verdicts.map((item, index) => <li key={index}><em className={VERDICT_TONE[item.result] || ""}>{item.result}</em><span><b>{item.claim}</b><small>{item.evidence}</small></span></li>)}</ul>
      {!!lookback.lessons.length && <div className="ai-summary-row"><b>下次注意</b><ul>{lookback.lessons.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
    </article>}
    {(review || lookback) && <p className="ai-selection-note">AI 只依据本页的公开行情统计判断，可能出错，仅供参考，不构成投资建议；保存复盘档案时会一并记下 AI 结论。</p>}
    {cockpit.modal}
  </section>;
}
