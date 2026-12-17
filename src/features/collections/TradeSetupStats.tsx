import { useMemo } from "react";
import { fmtMoney } from "../../domain/formatters";
import { maskSensitiveText, type HoldingTradeRecord } from "./holdingsLedger";
import { hasAnyTradeSetup, summarizeTradeSetups } from "./tradeSetups";

type TradeSetupStatsProps = {
  records: readonly HoldingTradeRecord[];
  masked?: boolean | undefined;
};

const signed = (value: number) => `${value >= 0 ? "+" : ""}${fmtMoney(value)}`;
const tone = (value: number) => (value > 0 ? "up" : value < 0 ? "down" : "");

/** 打法战绩：仅当至少一笔流水带打法标签时渲染。 */
export default function TradeSetupStats({ records, masked = false }: TradeSetupStatsProps) {
  const tagged = useMemo(() => hasAnyTradeSetup(records), [records]);
  const rows = useMemo(() => (tagged ? summarizeTradeSetups(records) : []), [records, tagged]);
  if (!tagged) return null;
  return (
    <div className="setup-stats" aria-label="打法战绩">
      <div className="setup-stats-title">
        <b>打法战绩</b>
        <small>按已结算卖出统计；卖出未标注时沿用同代码最近一笔已标注买入的打法</small>
      </div>
      {rows.length ? (
        <table className="watch-stock-table setup-stats-table">
          <thead>
            <tr>
              <th scope="col">打法</th>
              <th scope="col">卖出笔数</th>
              <th scope="col">胜率</th>
              <th scope="col">累计已实现</th>
              <th scope="col">平均每笔</th>
              <th scope="col">盈亏比</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.setup}>
                <td><span className="setup-tag-badge">{row.setup}</span></td>
                <td>{row.sells}</td>
                <td>{row.winRate.toFixed(1)}%</td>
                <td className={tone(row.realized)}>{maskSensitiveText(signed(row.realized), masked)}</td>
                <td className={tone(row.avgPerTrade)}>{maskSensitiveText(signed(row.avgPerTrade), masked)}</td>
                <td>{row.payoff === null ? "—" : row.payoff.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="setup-stats-empty">已标注打法，暂无已结算的卖出记录。</p>
      )}
    </div>
  );
}
