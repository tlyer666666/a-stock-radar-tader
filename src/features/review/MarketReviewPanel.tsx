import {
  Activity,
  AlertTriangle,
  ChevronRight,
  ClipboardCheck,
  Gauge,
  Layers3,
  ShieldAlert,
  Sparkles,
  TrendingUp
} from "lucide-react";
import type { CSSProperties } from "react";
import { nullableNumber } from "../../numericValue";
import { legacyReviewDecision } from "../../reviewDecision";
import { clamp, dateTimeText, fmt, number, pct, unit } from "./reviewFormatters";
import {
  DecisionReview,
  ReviewError,
  ReviewJournal,
  ReviewLoading,
  ReviewMetric,
  ReviewPlanGroup,
  ReviewTitle
} from "./ReviewPrimitives";
import type {
  MarketReviewIndexRow,
  MarketReviewLeaderRow,
  MarketReviewProps,
  MarketReviewScenario,
  MarketReviewSectorRow
} from "./reviewTypes";

export function MarketReview({
  data,
  loading,
  error,
  note,
  journalTarget,
  onNote,
  onSave,
  onOpenStock,
  onOpenBacktest,
  onNavigate,
  onAskAgent
}: MarketReviewProps) {
  if (loading && !data) return <ReviewLoading text="正在汇总指数、市场广度、涨停生态和主线板块…" />;
  if (error && !data) return <ReviewError text={error} />;
  if (!data) return null;
  const marketBreadth = data.market?.available ? data.market : null;
  const dimensionLabels: Record<string, string> = {
    trend: "指数趋势",
    breadth: "市场广度",
    emotion: "情绪温度",
    ecology: "涨停生态",
    leadership: "主线领导力",
    confirmation: "趋势确认",
    liquidity: "成交参与",
    diffusion: "主线扩散"
  };
  return (
    <div className="review-content">
      {error && <div className="review-inline-warning"><AlertTriangle size={16} />{error}</div>}
      {(onNavigate || onOpenBacktest || onAskAgent) && (
        <div className="review-closed-loop-bar" aria-label="市场复盘闭环操作">
          {onNavigate && <button type="button" className="review-link-btn" onClick={() => onNavigate("cockpit")}>前往今日驾驶舱</button>}
          {onNavigate && <button type="button" className="review-link-btn" onClick={() => onNavigate("ai-picks")}>查看 AI 每日选股</button>}
          {onOpenBacktest && <button type="button" className="review-link-btn" onClick={() => onOpenBacktest()}>策略回测验证</button>}
          {onAskAgent && <button type="button" className="review-link-btn" onClick={() => onAskAgent()}>AI 问股推演</button>}
        </div>
      )}
      {Boolean(data.focusSectors?.length || data.leaders?.length) && (
        <section className="review-panel review-market-spotlight" aria-label="今日主线与涨停核心梯队直达">
          {!!data.focusSectors?.length && (
            <div className="review-spotlight-group">
              <span className="review-spotlight-label"><Layers3 size={14} />今日主线前排</span>
              <div className="review-spotlight-chips">
                {data.focusSectors.slice(0, 5).map((sector: MarketReviewSectorRow) => {
                  const limitCount = sector.poolLimitUps ?? sector.limitUps;
                  return (
                    <span key={`${sector.name}-${sector.reviewRank}`} className="review-spotlight-sector">
                      <b>#{sector.reviewRank} {sector.name}</b>
                      {limitCount != null && <em>{fmt(limitCount, 0)}只涨停</em>}
                      {sector.verdict && <small>{sector.verdict}</small>}
                    </span>
                  );
                })}
              </div>
            </div>
          )}
          {!!data.leaders?.length && (
            <div className="review-spotlight-group">
              <span className="review-spotlight-label"><Sparkles size={14} />涨停梯队直达个股复盘</span>
              <div className="review-spotlight-chips">
                {data.leaders.slice(0, 8).map((leader: MarketReviewLeaderRow) => (
                  <button
                    key={leader.code}
                    type="button"
                    className="review-spotlight-leader"
                    onClick={() => onOpenStock(leader)}
                    title={`${leader.name}（${leader.code}）· ${leader.industry || "A股"} · 点击直接进入个股复盘`}
                  >
                    <em>{number(leader.consecutiveBoards) > 1 ? `${leader.consecutiveBoards}连板` : "首板"}</em>
                    <b>{leader.name}</b>
                    <small>{leader.code}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
      <DecisionReview
        decision={data.decision || legacyReviewDecision("市场", data.date)}
        journal={
          <ReviewJournal
            title="记录你的条件判断"
            note={note}
            resetKey={journalTarget || `market:${data.date || ""}`}
            onNote={onNote}
            onSave={onSave}
            placeholder="记录支持证据、主要反证、明天需满足的条件，以及本次哪些数据尚未齐备。"
          />
        }
      />
      <details className="review-legacy-details">
        <summary>展开原 8 维市场资料与诊断详情</summary>
        <p className="review-legacy-note">保留旧诊断口径用于核对：分数含相关指标与缺数中性值，不代表胜算，也不用于仓位或入场结论。</p>
        <div className="terminal-market-grid">
          <div className="terminal-market-main">
            <section className={`review-regime-card tone-${data.regime?.tone || "neutral"}`}>
              <div className="review-score-ring" style={{ "--score": data.score } as CSSProperties}>
                <strong>{data.score}</strong><span>/100</span>
              </div>
              <div className="review-regime-main">
                <span>{data.session} · {data.date}</span>
                <h2>{data.regime?.name}</h2>
                <p>{data.regime?.posture}</p>
              </div>
              <div className="review-exposure">
                <span>诊断分不推导仓位</span>
                <small>账户风险与冻结计划另行约束</small>
              </div>
            </section>

            <section className="review-two-column">
              <div className="review-panel">
                <ReviewTitle icon={Activity} title="市场广度与情绪" subtitle="先看赚钱效应，再看指数涨跌" />
                <div className="review-breadth">
                  <div>
                    <span>上涨 <b className="review-up">{marketBreadth ? marketBreadth.upCount : "--"}</b></span>
                    <span>平盘 <b>{marketBreadth ? marketBreadth.flatCount : "--"}</b></span>
                    <span>下跌 <b className="review-down">{marketBreadth ? marketBreadth.downCount : "--"}</b></span>
                  </div>
                  <i>
                    <em className="up" style={{ width: `${marketBreadth ? number(marketBreadth.breadth) * 100 : 50}%` }} />
                    <em className="flat" style={{ width: `${marketBreadth && number(marketBreadth.stockCount) ? number(marketBreadth.flatCount) / number(marketBreadth.stockCount) * 100 : 0}%` }} />
                  </i>
                  <small>
                    {marketBreadth
                      ? `上涨广度 ${(number(marketBreadth.breadth) * 100).toFixed(1)}% · 全市场代理涨幅 ${pct(marketBreadth.averageReturn)}`
                      : "涨跌家数接口暂时降级 · 广度维度按中性处理"}
                  </small>
                </div>
                <div className="review-metric-grid">
                  <ReviewMetric label="涨停" value={data.ecology?.limitUpCount} tone="up" />
                  <ReviewMetric label="跌停" value={data.ecology?.limitDownCount} tone="down" />
                  <ReviewMetric label="炸板" value={data.ecology?.failedBoards} tone="warn" />
                  <ReviewMetric label="晋级率" value={data.ecology?.promotionRate == null ? "--" : `${fmt(data.ecology.promotionRate * 100)}%`} />
                  <ReviewMetric label="最高板" value={data.ecology?.maxHeight == null ? "--" : `${data.ecology.maxHeight}板`} tone="up" />
                  {data.ecology?.sealRate != null && <ReviewMetric label="封板率" value={`${fmt(data.ecology.sealRate * 100)}%`} />}
                  <ReviewMetric label="首板/连板" value={`${data.ecology?.firstBoards ?? "--"}/${data.ecology?.continuationBoards ?? "--"}`} />
                </div>
              </div>
              <div className="review-panel">
                <ReviewTitle icon={Gauge} title="复盘结论的证据链" subtitle={data.methodology?.description} />
                <div className="review-evidence-list">
                  {(data.evidence || []).map((item: string, index: number) => (
                    <div key={item}><span>{index + 1}</span><p>{item}</p></div>
                  ))}
                </div>
                <div className="review-risk-box">
                  <b><ShieldAlert size={16} /> 风险检查</b>
                  {(data.riskSignals || []).map((item: string) => <p key={item}>{item}</p>)}
                </div>
              </div>
            </section>

            <section className="review-panel">
              <ReviewTitle icon={TrendingUp} title="核心指数结构" subtitle="1/3/5日收益、均线位置与量能同步比较" />
              <div className="review-index-table">
                <div className="review-index-row head">
                  <span>指数</span><span>1日</span><span>3日</span><span>5日</span><span>MA结构</span><span>量能</span><span>评分</span>
                </div>
                {(data.indices || []).map((item: MarketReviewIndexRow) => {
                  const r1 = nullableNumber(item.returns?.r1);
                  const r3 = nullableNumber(item.returns?.r3);
                  const r5 = nullableNumber(item.returns?.r5);
                  return (
                    <div className="review-index-row" key={item.code}>
                      <span><b>{item.name}</b><small>{item.date}</small></span>
                      <span className={r1 === null || r1 === 0 ? "" : r1 > 0 ? "review-up" : "review-down"}>{pct(item.returns?.r1)}</span>
                      <span className={r3 === null || r3 === 0 ? "" : r3 > 0 ? "review-up" : "review-down"}>{pct(item.returns?.r3)}</span>
                      <span className={r5 === null || r5 === 0 ? "" : r5 > 0 ? "review-up" : "review-down"}>{pct(item.returns?.r5)}</span>
                      <span><b>{item.trend}</b><small>MA5 {fmt(item.ma5, 0)} / MA20 {fmt(item.ma20, 0)}</small></span>
                      <span>{unit(item.volumeRatio, 2, "x")}</span>
                      <span><strong>{item.score}</strong></span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="review-panel">
              <ReviewTitle icon={Layers3} title="主线板块复盘" subtitle="板块强度、涨停扩散、相对市场和梯队持续性综合排序" />
              <div className="review-sector-table">
                <div className="review-sector-row head">
                  <span>排名/板块</span><span>结论</span><span>涨停</span><span>1/3/5日</span><span>上涨广度</span><span>成交热度</span><span>强度</span>
                </div>
                {(data.focusSectors || []).map((item: MarketReviewSectorRow) => (
                  <div className="review-sector-row" key={`${item.name}-${item.reviewRank}`}>
                    <span><b>#{item.reviewRank} {item.name}</b><small>{item.state || "板块跟踪"}</small></span>
                    <span><em>{item.verdict}</em></span>
                    <span>{unit(item.poolLimitUps ?? item.limitUps, 0, "只")}</span>
                    <span>{fmt(item.returns?.r1)} / {fmt(item.returns?.r3)} / {fmt(item.returns?.r5)}</span>
                    <span>{nullableNumber(item.breadth) === null ? "--" : unit(Number(item.breadth) * 100, 0, "%")}</span>
                    <span>{unit(item.amountHeat, 2, "x")}</span>
                    <span><strong>{fmt(item.score, 0)}</strong></span>
                  </div>
                ))}
              </div>
            </section>

            <section className="review-panel">
              <ReviewTitle icon={Sparkles} title="涨停核心梯队" subtitle="点击股票直接进入该股专业复盘" />
              <div className="review-leader-grid">
                {(data.leaders || []).map((item: MarketReviewLeaderRow) => (
                  <button key={item.code} onClick={() => onOpenStock(item)}>
                    <span>{number(item.consecutiveBoards) > 1 ? `${item.consecutiveBoards}连板` : "首板"}</span>
                    <b>{item.name}</b>
                    <small>{item.code} · {item.industry || "未分类"}</small>
                    <em>{item.thsReason || item.reason}<ChevronRight size={14} /></em>
                  </button>
                ))}
                {!data.leaders?.length && <p className="review-empty-inline">当前无可展示的涨停梯队。</p>}
              </div>
            </section>
          </div>
          <aside className="terminal-market-side">
            <section className="review-dimension-grid">
              {Object.entries(data.dimensions || {}).map(([key, raw]) => {
                const value = number(raw);
                return (
                  <div className="review-panel review-dimension" key={key}>
                    <span>{dimensionLabels[key] || key}</span>
                    <b>{Math.round(value)}</b>
                    <i><em style={{ width: `${clamp(value)}%` }} /></i>
                    <small>{value >= 70 ? "强" : value >= 55 ? "中性偏强" : value >= 40 ? "中性偏弱" : "弱"}</small>
                  </div>
                );
              })}
            </section>

            <section className="review-scenario-grid">
              {(data.scenarios || []).map((scenario: MarketReviewScenario) => (
                <div className={`review-panel review-scenario tone-${scenario.tone}`} key={scenario.id}>
                  <span>{scenario.name}</span>
                  <ul>{(scenario.conditions || []).map((item: string) => <li key={item}>{item}</li>)}</ul>
                  <b>应对</b><p>{scenario.action}</p>
                  <small>失效条件：{scenario.invalidation}</small>
                </div>
              ))}
            </section>

            <section className="review-two-column">
              <div className="review-panel">
                <ReviewTitle icon={ClipboardCheck} title="次日执行清单" subtitle="只在条件满足时行动" />
                <ReviewPlanGroup title="重点" items={data.nextPlan?.focus || []} tone="up" />
                <ReviewPlanGroup title="观察" items={data.nextPlan?.observe || []} tone="warn" />
                <ReviewPlanGroup title="回避" items={data.nextPlan?.avoid || []} tone="down" />
              </div>
            </section>
          </aside>
        </div>
        <footer className="review-method-note">
          <span>{data.methodology?.name}</span>
          <p>{data.methodology?.note}</p>
          <small>数据源：{(data.sources || []).join(" · ")} · 生成时间 {dateTimeText(data.generatedAt)}</small>
        </footer>
      </details>
    </div>
  );
}
