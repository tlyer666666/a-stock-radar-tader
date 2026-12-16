import { BarChart3 } from "lucide-react";
import { memo, useEffect, useId, useMemo, useState } from "react";
import { formatMoney, formatPercent, type EquityPoint } from "./portfolioBacktestModel";

export function EquityCurve({ points, startingCapital }: { points: EquityPoint[]; startingCapital: number | null }) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  useEffect(() => setHoverIndex(null), [points]);
  // useId 必须在提前返回之前：同一个图表从「无曲线」变成「有曲线」时，hook 数量不一致会直接白屏。
  const chartId = useId().replace(/:/g, "");
  const width = 1000;
  const height = 280;
  const bounds = { left: 68, right: 18, top: 24, bottom: 42 };
  const plotWidth = width - bounds.left - bounds.right;
  const plotHeight = height - bounds.top - bounds.bottom;
  const geometry = useMemo(() => {
    if (!points.length) return null;
    let rawMinimum = startingCapital === null ? Infinity : startingCapital;
    let rawMaximum = startingCapital === null ? -Infinity : startingCapital;
    for (const item of points) {
      if (item.equity < rawMinimum) rawMinimum = item.equity;
      if (item.equity > rawMaximum) rawMaximum = item.equity;
    }
    const padding = Math.max((rawMaximum - rawMinimum) * 0.12, rawMaximum * 0.008, 1);
    const minimum = rawMinimum - padding;
    const maximum = rawMaximum + padding;
    const range = Math.max(1, maximum - minimum);
    const xAt = (index: number) => bounds.left + (points.length === 1 ? plotWidth / 2 : (index / (points.length - 1)) * plotWidth);
    const yAt = (value: number) => bounds.top + ((maximum - value) / range) * plotHeight;
    const linePath = points.map((item, index) => `${index ? "L" : "M"}${xAt(index).toFixed(2)},${yAt(item.equity).toFixed(2)}`).join(" ");
    const areaPath = `${linePath} L${xAt(points.length - 1)},${bounds.top + plotHeight} L${xAt(0)},${bounds.top + plotHeight} Z`;
    const start = points[0]?.equity ?? startingCapital ?? 0;
    const finish = points.at(-1)?.equity ?? start;
    const dateLabelIndexes = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
    return { minimum, maximum, range, linePath, areaPath, rising: finish >= start, dateLabelIndexes };
  }, [points, startingCapital, bounds.left, bounds.top, plotWidth, plotHeight]);
  if (!points.length || !geometry) {
    return <div className="pbt-empty-chart"><BarChart3 size={28} /><span>接口未返回权益曲线</span></div>;
  }
  const { maximum, range, linePath, areaPath, rising, dateLabelIndexes } = geometry;
  const xAt = (index: number) => bounds.left + (points.length === 1 ? plotWidth / 2 : (index / (points.length - 1)) * plotWidth);
  const yAt = (value: number) => bounds.top + ((maximum - value) / range) * plotHeight;
  const areaGradientId = `pbt-equity-area-${chartId}`;
  const active = Math.min(points.length - 1, Math.max(0, hoverIndex ?? points.length - 1));
  const hover = points[active] || points[points.length - 1];
  if (!hover) return null;

  return (
    <div className="pbt-equity-chart-wrap">
      <div className="pbt-equity-tooltip">
        <span>{hover.date}</span>
        <b>{formatMoney(hover.equity)}</b>
        {hover.drawdownPercent !== undefined && <em>回撤 {formatPercent(hover.drawdownPercent)}</em>}
      </div>
      <label className="pbt-equity-date-selector">
        <span>查询日期（左右键逐日，Home / End 跳至首尾）</span>
        <input
          type="range"
          min={0}
          max={points.length - 1}
          step={1}
          value={active}
          aria-label="权益曲线查询日期"
          aria-valuetext={`${hover.date}，权益 ${formatMoney(hover.equity)}，回撤 ${hover.drawdownPercent === undefined ? "未提供" : formatPercent(hover.drawdownPercent)}`}
          onChange={(event) => setHoverIndex(Number(event.target.value))}
          onKeyDown={(event) => {
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? points.length - 1
                  : event.key === "ArrowLeft"
                    ? active - 1
                    : event.key === "ArrowRight"
                      ? active + 1
                      : null;
            if (next === null) return;
            event.preventDefault();
            setHoverIndex(Math.min(points.length - 1, Math.max(0, next)));
          }}
        />
        <output>{hover.date} · 权益 {formatMoney(hover.equity)} · 回撤 {hover.drawdownPercent === undefined ? "未提供" : formatPercent(hover.drawdownPercent)}</output>
      </label>
      <svg
        className="pbt-equity-chart"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="共享资金账户权益曲线"
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const localX = ((event.clientX - rect.left) / Math.max(1, rect.width)) * width;
          const ratio = Math.min(1, Math.max(0, (localX - bounds.left) / plotWidth));
          const nextIdx = Math.round(ratio * Math.max(0, points.length - 1));
          setHoverIndex((prev) => (prev === nextIdx ? prev : nextIdx));
        }}
      >
        <defs>
          <linearGradient id={areaGradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={rising ? "var(--up)" : "var(--down)"} stopOpacity="0.32" />
            <stop offset="100%" stopColor={rising ? "var(--up)" : "var(--down)"} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
          const y = bounds.top + ratio * plotHeight;
          const value = maximum - ratio * range;
          return (
            <g key={ratio}>
              <line x1={bounds.left} x2={width - bounds.right} y1={y} y2={y} className="pbt-chart-grid" />
              <text x={bounds.left - 10} y={y + 4} textAnchor="end" className="pbt-chart-axis">{Math.round(value / 1000)}k</text>
            </g>
          );
        })}
        {startingCapital !== null && (
          <line
            x1={bounds.left}
            x2={width - bounds.right}
            y1={yAt(startingCapital)}
            y2={yAt(startingCapital)}
            className="pbt-chart-start-line"
          />
        )}
        <path d={areaPath} fill={`url(#${areaGradientId})`} />
        <path d={linePath} className={rising ? "pbt-equity-line rising" : "pbt-equity-line falling"} />
        {dateLabelIndexes.map((index) => (
          <text
            key={index}
            x={xAt(index)}
            y={height - 13}
            textAnchor={index === 0 ? "start" : index === points.length - 1 ? "end" : "middle"}
            className="pbt-chart-axis"
          >
            {points[index]?.date || "--"}
          </text>
        ))}
        <line x1={xAt(active)} x2={xAt(active)} y1={bounds.top} y2={bounds.top + plotHeight} className="pbt-chart-hover-line" />
        <circle cx={xAt(active)} cy={yAt(hover.equity)} r="5" className={rising ? "pbt-chart-point rising" : "pbt-chart-point falling"} />
      </svg>
      <EquityDailyTable points={points} />
    </div>
  );
}

export const EquityDailyTable = memo(function EquityDailyTable({ points }: { points: EquityPoint[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="pbt-equity-daily-data" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>查看逐日权益与回撤（{points.length} 个日期）</summary>
      {open && (
        <div className="pbt-semantic-table-scroll" tabIndex={0} role="region" aria-label="逐日权益明细，可滚动">
          <table className="pbt-semantic-table">
            <caption>共享资金账户逐日权益与回撤</caption>
            <thead><tr><th scope="col">日期</th><th scope="col">权益</th><th scope="col">回撤</th></tr></thead>
            <tbody>{points.map((point, index) => <tr key={`${point.date}-${index}`}><th scope="row">{point.date}</th><td>{formatMoney(point.equity)}</td><td>{point.drawdownPercent === undefined ? "未提供" : formatPercent(point.drawdownPercent)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </details>
  );
});

export function ResultMetric({ label, value, detail, tone = "" }: { label: string; value: string; detail?: string | undefined; tone?: string }) {
  return (
    <div className={`pbt-result-metric ${tone}`}>
      <span>{label}</span>
      <b>{value}</b>
      {detail && <small>{detail}</small>}
    </div>
  );
}
