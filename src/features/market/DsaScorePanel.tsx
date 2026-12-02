import { useMemo } from "react";
import { Gauge } from "lucide-react";
import { DSA_BACKTEST, dsaScore, type DsaRow } from "./dsaScoreModel";

/** 个股页「daily_stock_analysis 评分」：6 项拆分 + 总分 + 信号，明确标注仅供参考与回测结果。 */
export default function DsaScorePanel({ history }: { history: DsaRow[] }) {
  const result = useMemo(() => dsaScore(Array.isArray(history) ? history : []), [history]);
  if (!result) return null;
  return (
    <section className="panel dsa-score-panel" aria-label="daily_stock_analysis 评分">
      <header className="dsa-score-head">
        <div className="dsa-score-title">
          <Gauge size={15} aria-hidden="true" />
          <h3>技术面评分</h3>
          <small className="cockpit-muted">daily_stock_analysis 同款算法 · 仅供参考</small>
        </div>
        <div className={`dsa-score-total tone-${result.tone}`}>
          <b>{result.score}</b><small>/100</small>
          <span>{result.signal}</span>
        </div>
      </header>
      <div className="dsa-score-parts">
        {result.parts.map(part => (
          <div key={part.label} className="dsa-score-part" title={part.note}>
            <span className="label">{part.label}</span>
            <i className="bar" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, (part.score / part.max) * 100))}%` }} /></i>
            <span className="val">{part.score}<small>/{part.max}</small></span>
            <small className="note">{part.note}</small>
          </div>
        ))}
      </div>
      <p className="dsa-score-caveat">
        实测提醒：本机全A {DSA_BACKTEST.window} 回测，按这个分数「买入」持有 5 天平均每笔 {DSA_BACKTEST.buy5.averageReturn}%（{DSA_BACKTEST.buy5.trades.toLocaleString("zh-CN")} 次），
        「强烈买入」平均 {DSA_BACKTEST.strongBuy5.averageReturn}%（胜率 {DSA_BACKTEST.strongBuy5.winRate}%）。适合看技术面状态，不要单独据此买卖；
        选股请以「策略选股 → 今日操作」为准。
      </p>
    </section>
  );
}
