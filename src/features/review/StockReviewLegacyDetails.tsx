import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ClipboardCheck,
  Gauge,
  ShieldAlert,
  Sparkles,
  Target,
  TrendingDown
} from "lucide-react";
import { nullableNumber } from "../../numericValue";
import {
  changeTone,
  clamp,
  dateTimeText,
  factorStateLabel,
  fmt,
  money,
  number,
  pct,
  tradeSignalLabel,
  unit
} from "./reviewFormatters";
import { ReviewMetric, ReviewTitle } from "./ReviewPrimitives";
import type { StockReviewFactor, StockReviewKeyLevel, StockReviewScenario, StockReviewSnapshot } from "./reviewTypes";
import { FACTOR_GROUPS } from "./stockReviewModel";

export function StockReviewLegacyDetails({ data }: { data: StockReviewSnapshot }) {
  return (
    <details className="review-legacy-details">
      <summary>展开原 20 因子与行情诊断详情</summary>
      <p className="review-legacy-note">原评分、5 日历史样本与相关指标用于诊断核对，不是 2–6 周胜率，也不能补造风险价格或执行条件。</p>
      <section className="review-panel review-factor-overview">
        <div className="review-factor-overview-copy">
          <span><Sparkles size={16} /> INTELLIGENT FACTOR REVIEW</span>
          <b>{data.factorEngine.total} 因子专业复盘</b>
          <p>{data.factorEngine.note}</p>
        </div>
        <div className="review-factor-overview-metrics">
          <div><span>诊断加权分</span><b>{data.factorEngine.weightedScore}</b></div>
          <div><span>数据覆盖</span><b>{data.factorEngine.available}/{data.factorEngine.total}</b><small>{data.factorEngine.coverage}%</small></div>
          <div className="strong"><span>强项</span><b>{data.factorEngine.strong}</b></div>
          <div className="risk"><span>风险项</span><b>{data.factorEngine.risk}</b></div>
          <div className="certainty"><span>证据确定性</span><b>{data.certainty?.score ?? "--"}</b><small>{data.certainty?.label || "待复核"}</small></div>
        </div>
        <div className={`review-provider-state ${data.factorEngine.thsActive ? "active" : ""}`}>
          <span>{data.factorEngine.thsActive ? <CheckCircle2 size={15} /> : <Gauge size={15} />}</span>
          <div><b>{data.factorEngine.providerLabel}</b><small>行情、财务、资金、分钟指标与问财数据均按实际可用性降级，不伪造缺失值</small></div>
        </div>
      </section>

      {data.legacyDetailUnavailable && (
        <div className="review-inline-warning">
          <AlertTriangle size={16} />
          这是旧版复盘档案，未保存原始日线与新版详细证据；多周期诊断、关键价位和三情景不作事后回填。
        </div>
      )}

      <div className="terminal-stock-grid">
        <div className="terminal-stock-main">
          {!data.legacyDetailUnavailable && data.diagnostics && (
            <section className="review-panel review-stock-diagnostics">
              <ReviewTitle
                icon={BarChart3}
                title="多周期走势与波动复核"
                subtitle="指标由返回日线计算；合成 / 预览资料不等于实盘验证，历史不足时显示为待补"
              />
              <div className="review-diagnostic-grid">
                <ReviewMetric label="1日涨跌" value={pct(data.diagnostics.return1)} tone={changeTone(data.diagnostics.return1)} />
                <ReviewMetric label="3日涨跌" value={pct(data.diagnostics.return3)} tone={changeTone(data.diagnostics.return3)} />
                <ReviewMetric label="5日涨跌" value={pct(data.diagnostics.return5)} tone={changeTone(data.diagnostics.return5)} />
                <ReviewMetric label="10日涨跌" value={pct(data.diagnostics.return10)} tone={changeTone(data.diagnostics.return10)} />
                <ReviewMetric label="ATR14" value={unit(data.diagnostics.atrPercent, 2, "%")} />
                <ReviewMetric label="近3日振幅" value={unit(data.diagnostics.recentAmplitude, 2, "%")} />
                <ReviewMetric label="波动收敛比" value={unit(data.diagnostics.compressionRatio, 2, "x")} />
                <ReviewMetric label="20日位置" value={unit(data.diagnostics.rangePosition20, 0, "%")} />
                <ReviewMetric
                  label={data.diagnostics.maxDrawdownLabel || "最大回撤"}
                  value={unit(data.diagnostics.maxDrawdown, 2, "%")}
                  tone="down"
                />
                <ReviewMetric label="收盘位置" value={unit(data.diagnostics.closePosition, 0, "%")} />
                <ReviewMetric label="量能倍数" value={unit(data.diagnostics.volumeRatio, 2, "x")} />
                <ReviewMetric label="相对换手" value={unit(data.diagnostics.relativeTurnover, 2, "x")} />
              </div>
            </section>
          )}

          {FACTOR_GROUPS.map((group) => {
            const groupFactors = group.factors
              .map((id) => data.factors.find((item: StockReviewFactor) => item.id === id))
              .filter((item): item is StockReviewFactor => Boolean(item));
            return (
              <section className="review-factor-group" key={group.id}>
                <header className="review-factor-group-title">
                  <div><i /><b>{group.label}</b><span>{group.description}</span></div>
                  <span>{groupFactors.filter((item) => item.available).length}/{groupFactors.length} 可用</span>
                </header>
                <div className="review-factor-grid">
                  {groupFactors.map((item) => (
                    <div className={`review-panel review-factor ${item.status}`} key={item.id}>
                      <div className="review-factor-head">
                        <span>
                          {!item.available
                            ? <Gauge size={16} />
                            : item.passed
                              ? <CheckCircle2 size={16} />
                              : <AlertTriangle size={16} />}
                          {item.name}
                        </span>
                        <em>{item.available ? item.source : "待增强"}</em>
                      </div>
                      <b>{item.available ? Math.round(item.score) : "--"}<small>{item.available ? "/100" : ""}</small></b>
                      <i><em style={{ width: `${clamp(item.score)}%` }} /></i>
                      <p>{item.detail}</p>
                      <footer>
                        <span>权重 {item.weight}%</span>
                        <span>{factorStateLabel(item)}</span>
                      </footer>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}

          <section className="review-two-column">
            <div className="review-panel">
              <ReviewTitle icon={Activity} title="事实证据" subtitle="结论必须能追溯到行情与结构" />
              <div className="review-evidence-list">
                {(data.evidence || []).map((item: string, index: number) => (
                  <div key={item}><span>{index + 1}</span><p>{item}</p></div>
                ))}
              </div>
              <div className="review-stock-metrics">
                <ReviewMetric label="成交额" value={money(data.quote?.amount)} />
                <ReviewMetric label="换手率" value={unit(data.quote?.turnover, 1, "%")} />
                <ReviewMetric label="量比" value={unit(data.quote?.volumeRatio, 2, "x")} />
                <ReviewMetric label="振幅" value={unit(data.quote?.amplitude, 1, "%")} />
              </div>
            </div>
            <div className="review-panel review-trade-plan">
              <ReviewTitle icon={Target} title="原上游计划资料（未冻结）" subtitle={`旧系统信号：${tradeSignalLabel(data.plan?.signal)}`} />
              <div className="review-plan-price-grid">
                <ReviewMetric label="确认价" value={fmt(data.plan?.trigger, 2)} tone="up" />
                <ReviewMetric label="失效价" value={fmt(data.plan?.stop, 2)} tone="down" />
                <ReviewMetric label="目标参考" value={fmt(data.plan?.target, 2)} />
                <ReviewMetric label="风险收益比" value={unit(data.plan?.riskReward, 2, "x")} />
              </div>
              <b>结构失效条件</b>
              <ul>{(data.plan?.invalidations || []).map((item: string) => <li key={item}>{item}</li>)}</ul>
              <small>仅保留上游返回值，缺失不补。该资料不代表已通过新版趋势计划的价格口径、市场、限价与风险检查。</small>
            </div>
          </section>
        </div>

        <aside className="terminal-stock-side">
          {!data.legacyDetailUnavailable && (
            <>
              <section className="review-two-column review-detail-map">
                <div className="review-panel">
                  <ReviewTitle icon={Target} title="关键价位地图" subtitle="确认、成本、支撑与失效边界分开呈现" />
                  <div className="review-key-level-grid">
                    {(data.keyLevels || []).map((item: StockReviewKeyLevel) => (
                      <div className={item.tone || ""} key={item.id}>
                        <span>{item.label}</span>
                        <b>{number(item.value) > 0 ? fmt(item.value, 2) : "--"}</b>
                        <small>{item.source}</small>
                      </div>
                    ))}
                  </div>
                  <div className={`review-range-map ${nullableNumber(data.diagnostics?.rangePosition20) === null ? "pending" : ""}`}>
                    <span>20日区间</span>
                    <div>
                      {nullableNumber(data.diagnostics?.rangePosition20) !== null && (
                        <i style={{ width: `${clamp(number(data.diagnostics?.rangePosition20))}%` }} />
                      )}
                    </div>
                    <small>
                      {fmt(data.diagnostics?.low20, 2)} · 当前 {fmt(data.quote?.latest, 2)} · {fmt(data.diagnostics?.high20, 2)}
                    </small>
                  </div>
                </div>
                <div className="review-panel review-checklist-panel">
                  <ReviewTitle icon={ClipboardCheck} title="复核清单" subtitle="已确认、风险与待补证据不混在一起" />
                  <div className="review-checklist-columns">
                    <div className="confirmed">
                      <b>已确认 {data.factorLeaders?.strong.length ?? 0}</b>
                      {(data.checklist?.confirmed || []).map((item: string) => <p key={item}>{item}</p>)}
                      {!data.checklist?.confirmed?.length && <p>暂无达到强项阈值的因子</p>}
                    </div>
                    <div className="risks">
                      <b>未通过/风险 {data.factorLeaders?.risk.length ?? 0}</b>
                      {(data.checklist?.risks || []).map((item: string) => <p key={item}>{item}</p>)}
                      {!data.checklist?.risks?.length && <p>当前无未通过因子</p>}
                    </div>
                    <div className="pending">
                      <b>待补 {data.factorLeaders?.pending.length ?? 0}</b>
                      {(data.checklist?.pending || []).map((item: string) => <p key={item}>{item}</p>)}
                      {!data.checklist?.pending?.length && <p>当前因子覆盖完整</p>}
                    </div>
                  </div>
                </div>
              </section>

              <section className="review-panel review-scenario-panel">
                <ReviewTitle icon={Sparkles} title="次日三情景推演" subtitle="每个情景均给出触发条件、观察动作与失效标准" />
                <div className="review-scenario-grid">
                  {(data.scenarios || []).map((scenario: StockReviewScenario) => (
                    <article className={scenario.id} key={scenario.id}>
                      <header><b>{scenario.name}</b><span>{scenario.probability}</span></header>
                      <div><span>触发</span><p>{scenario.condition}</p></div>
                      <div><span>复核动作</span><p>{scenario.action}</p></div>
                      <div><span>失效</span><p>{scenario.invalidation}</p></div>
                    </article>
                  ))}
                </div>
                <small className="review-scenario-note">情景推演用于盘后研究和条件复核，不构成收益承诺或自动交易指令。</small>
              </section>
            </>
          )}
          <section className="review-two-column">
            <div className="review-panel">
              <ReviewTitle icon={ShieldAlert} title="风险与反证" subtitle="先寻找自己可能错在哪里" />
              <div className="review-counter-evidence">
                {data.risks?.length
                  ? data.risks.map((item: string) => <p key={item}><TrendingDown size={15} />{item}</p>)
                  : <p className="safe"><CheckCircle2 size={15} />当前模型未发现硬否决；这不代表没有风险。</p>}
                <p><AlertTriangle size={15} />如果板块强度退潮，即使个股暂时抗跌也要降低预期。</p>
                <p><AlertTriangle size={15} />若放量跌破锚定均价，说明涨停后的平均持仓成本开始松动。</p>
              </div>
            </div>
          </section>
        </aside>
      </div>
      <footer className="review-method-note">
        <span>个股 {data.factorEngine.total} 因子复盘</span>
        <p>在结构、量价、板块、市场、历史、流动性、执行与风险否决之外，新增关键数据完整度、多源行情一致性、独立证据共振和失效边界清晰度。确定性分只表示证据可靠程度，不等同于未来收益概率。</p>
        <small>最后更新 {dateTimeText(data.updatedAt)}</small>
      </footer>
    </details>
  );
}
