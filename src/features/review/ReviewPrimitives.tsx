import { AlertTriangle, ArrowLeft, BookOpenCheck, CalendarDays, CheckCircle2, ClipboardCheck, LoaderCircle, RefreshCw, Save, Search, X } from "lucide-react";
import { useEffect, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import { nullableNumber } from "../../numericValue";
import type { ReviewDecision } from "../../reviewDecision";
import type { StockMonitorConfig } from "../../stockMonitorRules";
import { strategyName } from "../../trendStrategyConfig";
import { fmt, money, pct } from "./reviewFormatters";
import type { ReviewHoldingRef, StockReviewPlanRow, StockReviewProps, StockReviewSnapshot } from "./reviewTypes";
import type { StockReviewQuickTarget } from "./stockReviewModel";

export function DecisionReview({ decision, journal }: { decision: ReviewDecision; journal?: ReactNode }) {
  return <section className={`review-decision status-${decision.status}`} aria-label="有序证据复盘">
    <header className="review-decision-heading">
      <div><span>大盘复盘 · 看 2–6 周趋势</span><h2>{decision.headline}</h2><p>{decision.sourceNature} · 数据截至 {decision.asOf || "未取到"}</p></div>
      {/* 复盘页不展示「规则不通过」这类校验判定；这里只标注资料完备程度 */}
      <span className="review-decision-status">{decision.status === "insufficient" ? "数据不全" : decision.status === "blocked" ? "偏弱" : "可观察"}</span>
    </header>
    <div className="review-decision-workspace">
    <aside className="review-evidence-rail" aria-label="证据顺序与复盘记录">
    <ol className="review-decision-steps">{decision.steps.map((step, index) => <li key={step.id} data-step={step.id}>
      <div className="review-step-heading"><span>{index + 1}</span><h3>{step.title}</h3><em>{step.state}</em></div>
      <ul>{step.facts.map((fact, i) => <li key={i}>{fact}</li>)}</ul>
    </li>)}</ol>
    {journal}
    </aside>
    <div className="review-decision-data">
      {!!decision.metrics?.length && <section className="review-measurements" aria-label="关键数据">
      <div className="review-section-label"><h3>关键数据</h3><span>实际数值，只作参考，不是预测</span></div>
      <div className="review-observation-table-wrap"><table className="review-observation-table"><thead><tr><th>指标</th><th>数值</th><th>说明</th></tr></thead><tbody>{decision.metrics.map((metric) => <tr key={metric.id}>
        <th scope="row">{metric.label}</th><td className="review-observation-value">{metric.value === null ? "未取到" : metric.unit === "元" && metric.value >= 10000 ? money(metric.value) : `${fmt(metric.value, metric.unit === "家" || metric.unit === "根" || metric.unit === "条" || metric.unit === "板" ? 0 : 2)}${metric.unit}`}</td><td>{metric.detail}</td>
      </tr>)}</tbody></table></div>
    </section>}
      {!!decision.context?.length && <section className="review-context" aria-label="市场与板块背景"><h4>市场与板块背景</h4><div>{decision.context.map((item) => <article key={item.id}><header><b>{item.label}</b><span>{item.state}</span></header>{item.facts.map((fact, i) => <p key={i}>{fact}</p>)}</article>)}</div></section>}
      {!!decision.observedLevels?.length && <section className="review-observations" aria-label="参考价位"><h4>参考价位 <span>按日线算，只作参考，不会自动下单</span></h4><div className="review-observation-table-wrap"><table className="review-observation-table"><thead><tr><th>观察位置</th><th>价位</th><th>现价相对该位</th><th>日期 / 依据</th></tr></thead><tbody>{decision.observedLevels.map((level) => <tr key={level.id}><th scope="row"><span>{level.role}</span><b>{level.label}</b></th><td className="review-observation-value">{level.price === null ? "待补" : fmt(level.price, 2)}</td><td>{level.distancePct === null ? "待补" : pct(level.distancePct, 2)}</td><td>{level.asOf || "日期待补"} · {level.basis}</td></tr>)}</tbody></table></div></section>}
      {!!decision.evidence?.length && <section className="review-evidence" aria-label="先看风险"><h4>先看风险 <span>风险在前，没取到的数据其次，有利因素最后</span></h4>{decision.evidence.map((item) => <article key={item.id} data-tone={item.tone}><span>{item.tone === "risk" ? "风险" : item.tone === "missing" ? "缺数据" : item.tone === "support" ? "有利" : "事实"}</span><div><b>{item.title}</b><p>{item.detail}</p><small>{item.basis}</small></div></article>)}</section>}
    {decision.scenarios.length > 0 && <div className="review-decision-scenarios">{decision.scenarios.map((s) => <article key={s.name}><h3>{s.name}</h3><p>{s.condition}</p>{s.confirmation && <p className="review-scenario-condition"><b>怎么确认</b>{s.confirmation}</p>}{s.invalidation && <p className="review-scenario-condition"><b>什么情况说明判断错了</b>{s.invalidation}</p>}<small>{s.response}</small></article>)}</div>}
    <details className="review-decision-boundaries"><summary>这次复盘的局限</summary><ul>{decision.limitations.map((item) => <li key={item}>{item}</li>)}</ul></details>
    </div>
    </div>
  </section>;
}

export function ReviewTitle({ icon: Icon, title, subtitle }: { icon: ComponentType<{ size?: number | string }>; title: string; subtitle?: string | undefined }) {
  return <div className="review-title"><Icon size={18} /><div><b>{title}</b><small>{subtitle}</small></div></div>;
}

export function ReviewMetric({ label, value, tone = "" }: { label: string; value: ReactNode; tone?: string | undefined }) {
  return <div className={`review-metric ${tone}`}><span>{label}</span><b>{value ?? "--"}</b></div>;
}

export function ReviewPlanGroup({ title, items, tone }: { title: string; items: string[]; tone: string }) {
  return (
    <div className={`review-plan-group ${tone}`}>
      <b>{title}</b>
      <div>{items.map((item: string) => <p key={item}>{item}</p>)}</div>
    </div>
  );
}

export function ReviewJournal({
  title,
  note,
  onNote,
  onSave,
  placeholder,
  resetKey
}: {
  title: string;
  note: string;
  onNote: (value: string) => void;
  onSave: (noteOverride?: string) => Promise<boolean> | boolean | void;
  placeholder: string;
  resetKey?: string | undefined;
}) {
  // 草稿在本地编辑：每击键只重渲染这个小面板，不再带着整棵复盘树（证据步骤、因子卡、情景推演）刷新。
  // 失去焦点或保存时把内容上抛给父级（onNote 保持原契约：外部看到的 note 始终是已提交内容）。
  const [draft, setDraft] = useState(note);
  const dirtyRef = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onNoteRef = useRef(onNote);
  onNoteRef.current = onNote;
  const prevResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      dirtyRef.current = false;
      setDraft(note);
      return;
    }
    if (!dirtyRef.current) setDraft(note);
  }, [note, resetKey]);
  // 切 tab/切股票导致 textarea 卸载时不会触发 blur：卸载前把未提交的草稿上抛给父级，不再静默丢失。
  useEffect(() => () => {
    if (dirtyRef.current) onNoteRef.current(draftRef.current);
  }, []);
  const commit = (value: string) => { dirtyRef.current = false; onNoteRef.current(value); };
  return (
    <div className="review-panel review-journal">
      <ReviewTitle icon={ClipboardCheck} title={title} subtitle="记录当时的判断，而不是事后解释" />
      <textarea aria-label={title} value={draft} placeholder={placeholder}
        onChange={(event) => { dirtyRef.current = true; setDraft(event.target.value); }}
        onBlur={() => { if (dirtyRef.current) commit(draftRef.current); }} />
      <button onClick={() => {
        const nextNote = draftRef.current;
        if (dirtyRef.current) commit(nextNote);
        else dirtyRef.current = false;
        const saved = onSave(nextNote);
        if (saved && typeof (saved as Promise<unknown>).then === "function") {
          void (saved as Promise<unknown>).then((ok) => {
            if (ok === true && !dirtyRef.current && draftRef.current === nextNote) {
              setDraft("");
            }
          });
        } else if (saved === true && !dirtyRef.current && draftRef.current === nextNote) {
          setDraft("");
        }
      }}><Save size={16} />保存本次复盘</button>
    </div>
  );
}

export function ReviewLoading({ text }: { text: string }) {
  return <div className="review-panel review-loading" role="status" aria-live="polite"><LoaderCircle className="review-spin" size={27} /><b>正在生成专业复盘</b><p>{text}</p></div>;
}

export function ReviewError({ text }: { text: string }) {
  return <div className="review-panel review-error" role="alert"><AlertTriangle size={27} /><b>复盘生成失败</b><p>{text}</p></div>;
}

export function StockReviewSearchToolbar({
  hasData,
  query,
  suggestions,
  searching,
  quickTargets,
  stockCode,
  onBack,
  onQuery,
  onSubmit,
  onSelect
}: {
  hasData: boolean;
  query: string;
  suggestions: Security[];
  searching: boolean;
  quickTargets: StockReviewQuickTarget[];
  stockCode: string;
  onBack: () => void;
  onQuery: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  onSelect: (security: Security) => void;
}) {
  const composing = useRef(false);
  return (
    <>
      <div className="review-stock-toolbar">
        {hasData && <button className="review-back" onClick={onBack}><ArrowLeft size={16} />返回市场复盘</button>}
        <form onSubmit={(event) => { if (composing.current) event.preventDefault(); else onSubmit(event); }}>
          <Search size={18} />
          <input
            value={query}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (composing.current || event.nativeEvent.isComposing || event.keyCode === 229)) {
                event.preventDefault();
              }
            }}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="搜索 A股、ETF、可转债（代码或名称）"
          />
          {query && <button type="button" aria-label="清空搜索" onClick={() => onQuery("")}><X size={15} /></button>}
          <button type="submit">{searching ? <LoaderCircle className="review-spin" size={17} /> : "开始复盘"}</button>
          {suggestions.length > 0 && (
            <div className="review-suggestions">
              {suggestions.map((item: Security) => (
                <button type="button" key={item.secid || item.code} onClick={() => onSelect(item)}>
                  <span><b>{item.name}</b><small>{item.code}</small></span><em>{item.marketName}</em>
                </button>
              ))}
            </div>
          )}
        </form>
      </div>
      {quickTargets.length > 0 && (
        <div className="review-quick-targets" role="region" aria-label="待复盘快捷标的">
          <span className="review-quick-targets-label">一键切股复盘：</span>
          {quickTargets.map(({ security: sec, tag, tone }) => (
            <button
              key={sec.code}
              type="button"
              className={`review-quick-target-pill tone-${tone}${stockCode === sec.code ? " active" : ""}`}
              aria-pressed={stockCode === sec.code}
              onClick={() => onSelect(sec)}
              title={`切换复盘 ${sec.name}（${sec.code}）`}
            >
              <b>{sec.name}</b>
              <small>{tag}</small>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function StockReviewHero({ data, priceDigits }: { data: StockReviewSnapshot; priceDigits: number }) {
  const validPx = nullableNumber(data.quote?.latest) !== null && Number(data.quote?.latest) > 0;
  const chg = validPx ? nullableNumber(data.quote?.changePct) : null;
  return (
    <section className="review-stock-hero">
      <div>
        <span>{data.analysis?.assetLabel || data.quote?.industry || "A股"} · {data.analysis?.isSearchOnlyAsset ? "搜索专属行情" : data.analysis?.exactNode || data.analysis?.nextNode || "结构复盘"}</span>
        <h2>{data.quote?.name || data.security?.name}<small>{data.security?.code}</small></h2>
        <p>{data.decision?.stage || "原始详情可查，阶段待重新计算"}</p>
      </div>
      <div className="review-stock-price">
        <span>最新价</span><b>{validPx ? fmt(data.quote?.latest, priceDigits) : "--"}</b>
        <em className={chg === null || chg === 0 ? "" : chg > 0 ? "review-up" : "review-down"}>{validPx ? pct(data.quote?.changePct) : "--"}</em>
      </div>
      <div className="review-horizon"><strong>2–6 周</strong><span>趋势观察</span></div>
    </section>
  );
}

export function StockReviewPlanCompare({
  planRows,
  matchedHolding,
  holdingCost,
  holdingPnlPct,
  priceDigits
}: {
  planRows: StockReviewPlanRow[];
  matchedHolding: ReviewHoldingRef | null;
  holdingCost: number;
  holdingPnlPct: number | null;
  priceDigits: number;
}) {
  if (planRows.length === 0 && !matchedHolding) return null;
  const planTone = (status: string) =>
    status === "stop-hit" ? "down" : status === "in-band" ? "up" : status === "above-band" ? "warn" : "flat";
  return (
    <section className="review-panel review-plan-compare" aria-label="冻结计划与持仓对照">
      <div className="review-plan-compare-head">
        <b>冻结计划与持仓对照</b>
        <small>与趋势工作台冻结计划及本地持仓实时核对，不自动修改原冻结止损</small>
      </div>
      <div className="review-plan-compare-list">
        {matchedHolding && (
          <div className="review-plan-compare-row">
            <span>本地持仓</span>
            <b>{matchedHolding.shares} 股 · 成本 {fmt(holdingCost, priceDigits)}</b>
            <em className={holdingPnlPct != null && holdingPnlPct >= 0 ? "review-up" : "review-down"}>
              {holdingPnlPct == null ? "成本待核" : `浮盈亏 ${pct(holdingPnlPct)}`}
            </em>
          </div>
        )}
        {planRows.map((row: StockReviewPlanRow) => (
          <div key={row.plan.id} className="review-plan-compare-row">
            <span>{row.plan.candidate?.setup?.label || (row.plan.candidate?.strategy ? strategyName(row.plan.candidate.strategy) : "趋势冻结计划")}</span>
            <b>{row.planBaseline ? `基准 ${fmt(row.planBaseline, priceDigits)}` : "--"}{row.plan.candidate?.plan?.stop ? ` · 止损 ${fmt(row.plan.candidate.plan.stop, priceDigits)}` : ""}</b>
            <em className={`tone-${planTone(row.status)}`}>{row.statusLabel}</em>
            <small>{row.detail}</small>
          </div>
        ))}
      </div>
    </section>
  );
}

export function renderReviewToolbarHeading({
  dateText,
  canOpenWindow,
  recalculateDisabled,
  spinning,
  onOpenWindow,
  onRecalculate
}: {
  dateText: string;
  canOpenWindow: boolean;
  recalculateDisabled: boolean;
  spinning: boolean;
  onOpenWindow: () => void;
  onRecalculate: () => void;
}) {
  return (
    <header className="review-heading">
      <div>
        <span className="review-eyebrow"><BookOpenCheck size={15} /> PROFESSIONAL REVIEW</span>
        <h1>专业复盘</h1>
        <p>用事实还原市场，用条件管理明天：覆盖大盘、主线、涨停生态与个股交易结构。</p>
      </div>
      <div className="review-heading-actions">
        <span><CalendarDays size={15} /> {dateText}</span>
        <button
          type="button"
          disabled={!canOpenWindow}
          title={canOpenWindow ? "在新窗口打开只读复盘" : "当前环境不支持独立窗口"}
          onClick={onOpenWindow}
        >
          独立窗口
        </button>
        <button onClick={onRecalculate} disabled={recalculateDisabled}>
          <RefreshCw size={16} className={spinning ? "review-spin" : ""} />
          重新计算
        </button>
      </div>
    </header>
  );
}

export function renderReviewToast(toast: string) {
  if (!toast) return null;
  const isErr = /失败|错误|异常/.test(toast);
  return (
    <div className="review-toast" role={isErr ? "alert" : "status"} aria-live={isErr ? "assertive" : "polite"}>
      {isErr ? <AlertTriangle size={17} /> : <CheckCircle2 size={17} />}
      {toast}
    </div>
  );
}

export function renderStockClosedLoopBar({
  stockSecurity,
  stockCode,
  stockName,
  assetType,
  planRows,
  monitorConfigs,
  canQuickPlan,
  canCustomMonitor,
  canAskAgent,
  holdingCost,
  onOpenStock,
  onOpenQuickPlan,
  onToggleMonitor,
  onAddToT,
  onOpenBacktest,
  onAskAgent
}: {
  stockSecurity: { code: string; name: string; secid: string; assetType?: Security["assetType"] | undefined } | null;
  stockCode: string;
  stockName: string;
  assetType: Security["assetType"] | undefined;
  planRows: StockReviewPlanRow[];
  monitorConfigs: Record<string, StockMonitorConfig>;
  canQuickPlan: boolean;
  canCustomMonitor: boolean;
  canAskAgent: boolean;
  holdingCost: number;
  onOpenStock: StockReviewProps["onOpenStock"];
  onOpenQuickPlan: () => void;
  onToggleMonitor: () => void;
  onAddToT: StockReviewProps["onAddToT"];
  onOpenBacktest: StockReviewProps["onOpenBacktest"];
  onAskAgent: StockReviewProps["onAskAgent"];
}) {
  if (!stockSecurity || !(onOpenStock || onAddToT || canQuickPlan || canCustomMonitor || onOpenBacktest || onAskAgent)) {
    return null;
  }
  return (
    <div className="review-closed-loop-bar" aria-label="个股复盘闭环操作">
      {onOpenStock && (
        <button type="button" className="review-link-btn primary" onClick={() => onOpenStock(stockSecurity)}>
          打开个股深度分析
        </button>
      )}
      {canQuickPlan && (
        <button type="button" className="review-link-btn" onClick={onOpenQuickPlan}>
          {planRows.some((r: StockReviewPlanRow) => !r.plan.archivedAt) ? "已在驾驶舱" : "+驾驶舱"}
        </button>
      )}
      {canCustomMonitor && (
        <button type="button" className="review-link-btn" onClick={onToggleMonitor}>
          {monitorConfigs[stockCode]?.enabled ? "自定义盯盘（已开）" : "自定义盯盘"}
        </button>
      )}
      {onAddToT && /^\d{6}$/.test(stockCode) && assetType !== "convertibleBond" && !/^(?:11[0138]|12[35678]|900|200)\d{3}$/.test(stockCode) && (
        <button type="button" className="review-link-btn" onClick={() => onAddToT(stockSecurity)}>
          加入做T助手
        </button>
      )}
      {onOpenBacktest && (
        <button type="button" className="review-link-btn" onClick={() => onOpenBacktest(stockSecurity)}>
          带入历史回测
        </button>
      )}
      {onAskAgent && canAskAgent && (
        <button type="button" className="review-link-btn" onClick={() => onAskAgent({ code: stockCode, name: stockName, assetType }, holdingCost)}>
          AI 问股深入复盘
        </button>
      )}
    </div>
  );
}
