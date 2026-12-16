import "../../styles/modules/stock-chart.css";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { CheckCircle2, CircleAlert, LineChart } from "lucide-react";
import { PanelTitle } from "../../components/terminal/TerminalPrimitives";
import { fmt, fmtMoney, formatLocaleCompactMoney, nullableNumber } from "../../domain/formatters";
import { formatShanghaiDateTime, shanghaiDateTag } from "../../dateUtils";
import { calculateBollingerBands, calculatePriceMovingAverages, rollingAverageSeries } from "../../priceChartSeries";
import type { ChartCandleRow } from "../../shared/ipc-contract";
import { startVisibleInterval } from "../../visiblePolling";
import { userErrorText } from "../../userErrorText";
import { inMarketStreamWindow } from "../cockpit/indexBoardModel";
import TimeShareChart, { type TimeShareBigTrade } from "./TimeShareChart";

export type ChartFrameValue = "time" | "1" | "5" | "15" | "30" | "60" | "120" | "101" | "102" | "103";
export type ChartFrameOption = {
  value: ChartFrameValue;
  label: string;
  defaultRange: string;
  ranges: Array<[string, string]>;
};
export type ChartMetaState = {
  source?: string | undefined;
  adjustment?: string | undefined;
  visibleLimit?: number | undefined;
  preClose?: number | null | undefined;
  unitsPerLot?: number | null | undefined;
  volumeUnit?: string | undefined;
  note?: string | undefined;
  [key: string]: unknown;
};

// 个股图表默认打开分时（与同花顺一致）；用户切到别的周期后，换股时沿用上次选择。
let rememberedChartFrame: ChartFrameValue = "time";
const chartFrameDefaults: Record<ChartFrameValue, string> = { time: "1d", "1": "1d", "5": "3d", "15": "10d", "30": "20d", "60": "20d", "120": "1m", "101": "3m", "102": "3y", "103": "10y" };

export const TrendChartPanel = memo(function TrendChartPanel({
  security,
  dailyHistory,
  eventDate,
  support,
  trendLabel,
  live = true
}: {
  security: Security;
  dailyHistory: ChartCandleRow[];
  eventDate?: string | undefined;
  support?: number | undefined;
  trendLabel?: string | undefined;
  live?: boolean | undefined;
}) {
  const securityRef = useRef(security);
  securityRef.current = security;
  const securityCode = security.code;
  const securitySecid = security.secid;
  const securityAssetType = security.assetType;
  const securityName = security.name;
  const frames: ChartFrameOption[] = [
    { value: "time", label: "分时", defaultRange: "1d", ranges: [] },
    { value: "1", label: "1分钟", defaultRange: "1d", ranges: [["1d", "1日"], ["3d", "3日"], ["5d", "5日"], ["10d", "10日"]] },
    { value: "5", label: "5分钟", defaultRange: "3d", ranges: [["1d", "1日"], ["3d", "3日"], ["5d", "5日"], ["10d", "10日"]] },
    { value: "15", label: "15分钟", defaultRange: "10d", ranges: [["5d", "5日"], ["10d", "10日"], ["20d", "20日"], ["30d", "30日"]] },
    { value: "30", label: "30分钟", defaultRange: "20d", ranges: [["10d", "10日"], ["20d", "20日"], ["1m", "1个月"]] },
    { value: "60", label: "60分钟", defaultRange: "20d", ranges: [["10d", "10日"], ["20d", "20日"], ["1m", "1个月"]] },
    { value: "120", label: "120分钟·半日", defaultRange: "1m", ranges: [["10d", "10日"], ["20d", "20日"], ["1m", "1个月"]] },
    { value: "101", label: "日线", defaultRange: "3m", ranges: [["3m", "3个月"], ["6m", "6个月"], ["1y", "1年"], ["3y", "3年"]] },
    { value: "102", label: "周线", defaultRange: "3y", ranges: [["1y", "1年"], ["3y", "3年"], ["5y", "5年"], ["10y", "10年"]] },
    { value: "103", label: "月线", defaultRange: "10y", ranges: [["3y", "3年"], ["5y", "5年"], ["10y", "10年"], ["all", "全部"]] }
  ];
  const [frame, setFrame] = useState<ChartFrameValue>(rememberedChartFrame);
  const [range, setRange] = useState(chartFrameDefaults[rememberedChartFrame] || "3m");
  const isTimeShare = frame === "time";
  // 分时图大单打点：只在分时模式下按需读取（全天逐笔扫描较重，60 秒缓存，盘中每分钟刷新）。
  const [bigTrades, setBigTrades] = useState<TimeShareBigTrade[]>([]);
  const [bigTradesDate, setBigTradesDate] = useState("");
  const [bigSummary, setBigSummary] = useState<{ buyCount: number; sellCount: number; buyAmount: number; sellAmount: number; markerThreshold: number } | null>(null);
  const [showBigTrades, setShowBigTrades] = useState(true);
  useEffect(() => {
    setBigTrades([]);
    setBigTradesDate("");
    setBigSummary(null);
    if (!isTimeShare || !showBigTrades || security.assetType === "convertibleBond" || typeof window === "undefined" || typeof window.stockApi?.getDayBigTrades !== "function") return undefined;
    let alive = true;
    let seq = 0;
    const code = security.code;
    const run = () => {
      const reqId = ++seq;
      void window.stockApi!.getDayBigTrades!({ code }).then(value => {
        if (!alive || reqId !== seq) return;
        setBigTrades(value.trades);
        setBigTradesDate(value.tradingDate || "");
        setBigSummary(value.summary ? { buyCount: value.summary.bigBuyCount, sellCount: value.summary.bigSellCount, buyAmount: value.summary.bigBuyAmount, sellAmount: value.summary.bigSellAmount, markerThreshold: value.markerThreshold ?? value.threshold } : null);
      }).catch(() => undefined);
    };
    run();
    const stop = live ? startVisibleInterval(() => { if (inMarketStreamWindow(Date.now())) run(); }, 60_000, { resumeOnVisible: true }) : undefined;
    return () => { alive = false; stop?.(); };
  }, [isTimeShare, showBigTrades, security.code, security.assetType, live]);
  const [density, setDensity] = useState("120");
  const [adjustment, setAdjustment] = useState("front");
  const [windowOffset, setWindowOffset] = useState(0);
  const chartContext = `${security.secid || security.code}|${frame}|${range}|${adjustment}`;
  // 预置的分析日线只属于“日线·3个月·前复权”这一组合；默认的分时等其他周期首帧显示加载中。
  const [chartSnapshot, setChartSnapshot] = useState<{ context: string; rows: ChartCandleRow[]; meta: ChartMetaState; readAt: string }>(() => ({
    context: `${security.secid || security.code}|101|3m|front`,
    rows: Array.isArray(dailyHistory) ? dailyHistory : [],
    meta: { source: "分析日线", adjustment: "前复权", visibleLimit: 90 },
    readAt: ""
  }));
  // A snapshot belongs to one exact security/interval/range/adjustment context.
  // A render after a context switch can never show another context's old data.
  const chartData = chartSnapshot.context === chartContext ? chartSnapshot.rows : [];
  const chartMeta: ChartMetaState = chartSnapshot.context === chartContext ? chartSnapshot.meta : {};
  const chartReadAt = chartSnapshot.context === chartContext ? chartSnapshot.readAt : "";
  const [chartLoading, setChartLoading] = useState(false);
  const [chartFailure, setChartFailure] = useState<{ context: string; message: string } | null>(null);
  const chartError = chartFailure?.context === chartContext ? chartFailure.message : "";
  const chartRequest = useRef(0);
  const chartPending = useRef<number | null>(null);
  const [indicators, setIndicators] = useState<string[]>(["MA", "VOL"]);
  const indicatorOptions = [
    { id: "MA", label: "MA均线" },
    { id: "BOLL", label: "BOLL" },
    { id: "VOL", label: "成交量" },
    { id: "MACD", label: "MACD" },
    { id: "KDJ", label: "KDJ" },
    { id: "RSI", label: "RSI" }
  ];
  const toggleIndicator = (id: string) => {
    setIndicators((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
  };

  // 切换股票时周期/区间要先复位；复位尚未生效的那一轮不发图表请求（以前会用旧区间多请求一次）。
  const pendingReset = useRef<string | null>(null);
  useEffect(() => {
    const nextFrame = rememberedChartFrame, nextRange = chartFrameDefaults[nextFrame] || "3m";
    pendingReset.current = frame !== nextFrame || range !== nextRange ? `${nextFrame}|${nextRange}` : null;
    setFrame(nextFrame);
    setRange(nextRange);
    setWindowOffset(0);
    setChartSnapshot({
      context: `${security.secid || security.code}|101|3m|front`,
      rows: Array.isArray(dailyHistory) ? dailyHistory : [],
      meta: { source: "分析日线", adjustment: "前复权", visibleLimit: 90 },
      readAt: ""
    });
  }, [security.code]);

  const selectedFrame = frames.find((item) => item.value === frame);
  const selectedRange =
    selectedFrame?.ranges?.find((item: [string, string]) => item[0] === range) ||
    selectedFrame?.ranges?.[0];
  const visibleCount =
    density === "all"
      ? Number(chartMeta.visibleLimit || chartData.length)
      : Number(density);
  const maxWindowOffset = Math.max(0, chartData.length - visibleCount);
  const safeWindowOffset = Math.min(maxWindowOffset, Math.max(0, windowOffset));
  const visibleEndIndex = Math.max(0, chartData.length - safeWindowOffset);
  const visibleStartIndex = Math.max(0, visibleEndIndex - visibleCount);

  const chooseFrame = (nextFrame: ChartFrameOption) => {
    rememberedChartFrame = nextFrame.value;
    setFrame(nextFrame.value);
    setRange(nextFrame.defaultRange);
    setWindowOffset(0);
    setChartFailure(null);
  };

  const loadChart = useCallback(async (silent = false) => {
    if (chartPending.current !== null && silent) return;
    const requestId = ++chartRequest.current;
    chartPending.current = requestId;
    if (!silent) setChartLoading(true);
    setChartFailure(null);
    try {
      // 分时：同花顺实时分时接口（后端失败时退回当日 1 分钟线），始终是最新交易日。
      const response = await window.stockApi.getChart(securityRef.current, isTimeShare ? "time" : frame, isTimeShare
        ? { forceRefresh: !silent }
        : { range, adjustment });
      const rows = Array.isArray(response) ? response : response?.rows || [];
      if (!rows.length) throw new Error(isTimeShare ? "暂无分时数据" : "该周期暂无K线数据");
      if (requestId !== chartRequest.current) return;
      setChartSnapshot({
        context: chartContext, rows,
        meta: Array.isArray(response)
          ? { source: "行情源", adjustment: adjustment === "none" ? "不复权" : "前复权", visibleLimit: rows.length }
          : response,
        readAt: new Date().toISOString()
      });
    } catch (reason) {
      if (requestId !== chartRequest.current) return;
      // Keep the last successful snapshot for this context during refresh failures.
      setChartFailure({ context: chartContext, message: userErrorText(reason) });
    } finally {
      if (chartPending.current === requestId) chartPending.current = null;
      if (requestId === chartRequest.current) setChartLoading(false);
    }
  }, [securityCode, securitySecid, securityAssetType, securityName, frame, range, adjustment, chartContext, isTimeShare]);

  useEffect(() => {
    if (pendingReset.current && pendingReset.current !== `${frame}|${range}`) return;
    pendingReset.current = null;
    void loadChart(false);
    return () => {
      chartRequest.current += 1;
      chartPending.current = null;
    };
  }, [loadChart]);

  useEffect(() => {
    if (!live) return;
    const seconds = isTimeShare || Number(frame) < 100 ? 10 : frame === "101" ? 30 : 180;
    return startVisibleInterval(() => { void loadChart(true); }, seconds * 1000);
  }, [live, frame, isTimeShare, loadChart]);

  useEffect(() => {
    setWindowOffset(0);
  }, [range, density, adjustment]);

  const dataStart = chartData[visibleStartIndex]?.date || "";
  const dataEnd = chartData[Math.max(0, visibleEndIndex - 1)]?.date || "";

  const shareDate = String(chartMeta.tradingDate || chartData[0]?.date || "").slice(0, 10);
  const todayTag = shanghaiDateTag();
  const isPreviousTimeShare = Boolean(shareDate && todayTag && todayTag !== "--" && shareDate < todayTag);
  const bigTradesAligned = !bigTradesDate || !shareDate || bigTradesDate === shareDate;
  const bigNet = bigSummary ? bigSummary.buyAmount - bigSummary.sellAmount : 0;

  return (
    <div className="panel chart-panel">
      <div className="chart-heading">
        <PanelTitle
          title={isTimeShare ? "分时走势" : "K线趋势结构"}
          subtitle={isTimeShare ? `分时 · 当日 · 不复权 · ${chartMeta.source || "行情源"}` : `${selectedFrame?.label || frame} · ${selectedRange?.[1] || range} · ${chartMeta.adjustment || "前复权"} · ${chartMeta.source || "行情源"}`}
          icon={LineChart}
          badge={trendLabel}
        />
        <div className="timeframe-tabs">
          {frames.map((item) => (
            <button
              key={item.value}
              className={frame === item.value ? "active" : ""}
              onClick={() => chooseFrame(item)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className={chartLoading ? "chart-loading" : ""}>
        {!isTimeShare && <><div className="chart-control-row">
          <div className="range-tabs">
            <span>日期范围</span>
            {(selectedFrame?.ranges || []).map((item: [string, string]) => (
              <button
                key={item[0]}
                className={range === item[0] ? "active" : ""}
                onClick={() => setRange(item[0])}
              >
                {item[1]}
              </button>
            ))}
          </div>
          <div className="chart-density">
            <span>显示K线</span>
            {["60", "90", "120", "all"].map((item) => (
              <button
                key={item}
                className={density === item ? "active" : ""}
                onClick={() => setDensity(item)}
              >
                {item === "all" ? "范围内全部" : item}
              </button>
            ))}
          </div>
          <div className="adjustment-tabs">
            <span>复权</span>
            <button className={adjustment === "front" ? "active" : ""} onClick={() => setAdjustment("front")}>前复权</button>
            <button className={adjustment === "none" ? "active" : ""} onClick={() => setAdjustment("none")}>不复权</button>
          </div>
        </div>
        <div className="indicator-selector">
          <span className="indicator-selector-label">技术指标</span>
          {indicatorOptions.map((item) => (
            <button
              key={item.id}
              className={indicators.includes(item.id) ? "active" : ""}
              aria-pressed={indicators.includes(item.id)}
              title={`${indicators.includes(item.id) ? "隐藏" : "显示"}${item.label}`}
              onClick={() => toggleIndicator(item.id)}
            >
              {indicators.includes(item.id) && <CheckCircle2 size={15} />}
              <span>{item.label}</span>
            </button>
          ))}
          <em>{dataStart ? `${dataStart} 至 ${dataEnd}` : ""}</em>
        </div>
        </>}
        {!isTimeShare && maxWindowOffset > 0 && (
          <div className="chart-window-slider">
            <span>历史窗口</span>
            <small>更早</small>
            <input
              type="range"
              min="0"
              max={maxWindowOffset}
              value={maxWindowOffset - safeWindowOffset}
              onChange={(event) =>
                setWindowOffset(maxWindowOffset - Number(event.target.value))
              }
            />
            <small>最新</small>
            <button onClick={() => setWindowOffset(0)} disabled={safeWindowOffset === 0}>
              回到最新
            </button>
          </div>
        )}
        {chartError && chartData.length > 0 && <div className="chart-refresh-warning" role="status"><CircleAlert size={16} /><span>刷新失败：{chartError}。保留上次有效数据，行情截止 {chartData[chartData.length - 1]?.date || "未提供"}{chartReadAt ? `；最近成功读取 ${formatShanghaiDateTime(chartReadAt)}` : ""}。</span><button type="button" onClick={() => loadChart(true)}>重试刷新</button></div>}
        <div className="kline-composite-chart">
          {chartError && !chartData.length ? (
            <div className="chart-error"><CircleAlert size={18} />{chartError}<button onClick={() => loadChart(false)}>重试</button></div>
          ) : isTimeShare ? (
            <>
              {isPreviousTimeShare && <div className="time-share-big-legend"><small className="cockpit-muted">当前显示上一交易日（{shareDate}）分时走势，今日 09:30 开盘后切换为当日实时分时</small></div>}
              <TimeShareChart rows={chartData} preClose={Number.isFinite(Number(chartMeta.preClose)) ? Number(chartMeta.preClose) : null}
                assetType={security.assetType} unitsPerLot={chartMeta.unitsPerLot} volumeUnit={chartMeta.volumeUnit === "lots" || chartMeta.volumeUnit === "shares" ? chartMeta.volumeUnit : undefined}
                bigTrades={showBigTrades && bigTradesAligned ? bigTrades : undefined} />
              {security.assetType !== "convertibleBond" && typeof window !== "undefined" && typeof window.stockApi?.getDayBigTrades === "function" && (
                <div className="time-share-big-legend">
                  <label><input type="checkbox" checked={showBigTrades} onChange={event => setShowBigTrades(event.target.checked)} /> 显示大单（≥100 万）</label>
                  {showBigTrades && bigSummary && bigTradesAligned && (
                    <>
                      <span><i className="dot buy" />大买 {bigSummary.buyCount} 笔 {formatLocaleCompactMoney(bigSummary.buyAmount)}</span>
                      <span><i className="dot sell" />大卖 {bigSummary.sellCount} 笔 {formatLocaleCompactMoney(bigSummary.sellAmount)}</span>
                      <b className={bigNet >= 0 ? "rise" : "fall"}>全天大单净额 {bigNet === 0 ? "+" : ""}{formatLocaleCompactMoney(bigNet, { signed: true })}</b>
                      {bigTrades.length > 0 && <small className="cockpit-muted">图上标注最大 {bigTrades.length} 笔（≥{formatLocaleCompactMoney(bigSummary.markerThreshold)}）</small>}
                    </>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <MemoizedPriceChart
                history={chartData}
                eventDate={eventDate}
                support={support}
                indicators={indicators}
                visibleCount={visibleCount}
                interval={frame}
                windowOffset={safeWindowOffset}
              />
              <div className="indicator-stack">
                {["VOL", "MACD", "KDJ", "RSI"]
                  .filter((item) => indicators.includes(item))
                  .map((item) => (
                    <IndicatorChart
                      key={item}
                      type={item}
                      history={chartData}
                      visibleCount={visibleCount}
                      windowOffset={safeWindowOffset}
                    />
                  ))}
              </div>
            </>
          )}
        </div>
      </div>
      {chartMeta.note && <div className="chart-note"><CircleAlert size={14} />{chartMeta.note}</div>}
      {isTimeShare ? <div className="chart-legend">
        <span><i className="line time-share-price-key" />价格</span>
        <span><i className="line time-share-average-key" />均价</span>
        <span><i className="line time-share-preclose-key" />昨收</span>
      </div> : <div className="chart-legend">
        <span><i className="candle rise" />上涨K</span>
        <span><i className="candle fall" />下跌K</span>
        {indicators.includes("MA") && <><span><i className="line ma5" />MA5</span><span><i className="line ma10" />MA10</span><span><i className="line ma20" />MA20</span><span><i className="line ma60" />MA60</span></>}
        {indicators.includes("BOLL") && <span><i className="line boll" />BOLL(20,2)</span>}
        <span><i className="line support" />涨停日最低 {support ? fmt(support) : "--"}</span>
      </div>}
    </div>
  );
});

function linePoints(values: number[], x: (index: number) => number, y: (value: number) => number) {
  return values
    .map((value, index) => Number.isFinite(value) ? `${x(index)},${y(value)}` : "")
    .filter(Boolean)
    .join(" ");
}

const PRICE_CHART_WIDTH = 760;
const PRICE_CHART_HEIGHT = 270;
const PRICE_CHART_PAD = 22;

type StaticPriceChartLayersProps = {
  data: ChartCandleRow[];
  rawMin: number;
  min: number;
  max: number;
  slot: number;
  candleWidth: number;
  support?: number | undefined;
  supportInScale: boolean;
  eventIndexes: number[];
  axisValues: number[];
  showBoll: boolean;
  showMa: boolean;
  bollUpper: number[];
  bollMid: number[];
  bollLower: number[];
  maValues: { ma5: number[]; ma10: number[]; ma20: number[]; ma60: number[] };
};

export const StaticPriceChartLayers = memo(function StaticPriceChartLayers({
  data,
  rawMin,
  min,
  max,
  slot,
  candleWidth,
  support,
  supportInScale,
  eventIndexes,
  axisValues,
  showBoll,
  showMa,
  bollUpper,
  bollMid,
  bollLower,
  maValues
}: StaticPriceChartLayersProps) {
  const x = (i: number) => PRICE_CHART_PAD + slot * i + slot / 2;
  const y = (value: number) =>
    PRICE_CHART_PAD + ((max - value) / Math.max(0.01, max - min)) * (PRICE_CHART_HEIGHT - PRICE_CHART_PAD * 2);
  return (
    <g className="price-chart-static-layers">
      {[0, 0.25, 0.5, 0.75, 1].map((ratio, index) => (
        <g key={ratio}>
          <line
            x1={PRICE_CHART_PAD}
            x2={PRICE_CHART_WIDTH - PRICE_CHART_PAD}
            y1={PRICE_CHART_PAD + (PRICE_CHART_HEIGHT - PRICE_CHART_PAD * 2) * ratio}
            y2={PRICE_CHART_PAD + (PRICE_CHART_HEIGHT - PRICE_CHART_PAD * 2) * ratio}
            className="grid-line"
          />
          <text
            x={PRICE_CHART_WIDTH - PRICE_CHART_PAD + 2}
            y={PRICE_CHART_PAD + (PRICE_CHART_HEIGHT - PRICE_CHART_PAD * 2) * ratio + 4}
            className="chart-axis-text"
          >
            {fmt(axisValues[index] ?? rawMin)}
          </text>
        </g>
      ))}
      {supportInScale && (
        <line
          x1={PRICE_CHART_PAD}
          x2={PRICE_CHART_WIDTH - PRICE_CHART_PAD}
          y1={y(Number(support))}
          y2={y(Number(support))}
          className="support-line"
        />
      )}
      {eventIndexes.length > 0 && eventIndexes[0] !== undefined && (
        <rect
          x={Math.max(PRICE_CHART_PAD, x(eventIndexes[0]) - slot / 2)}
          y={PRICE_CHART_PAD}
          width={Math.max(slot, x(eventIndexes.at(-1)!) - x(eventIndexes[0]) + slot)}
          height={PRICE_CHART_HEIGHT - PRICE_CHART_PAD * 2}
          className="event-zone"
        />
      )}
      {data.map((item, index: number) => {
        const openPrice = Number(item.open ?? item.close ?? 0);
        const closePrice = Number(item.close ?? openPrice);
        const highPrice = Number(item.high ?? Math.max(openPrice, closePrice));
        const lowPrice = Number(item.low ?? Math.min(openPrice, closePrice));
        const rising = closePrice >= openPrice;
        const bodyTop = y(Math.max(openPrice, closePrice));
        const bodyBottom = y(Math.min(openPrice, closePrice));
        return (
          <g key={`${item.date}-${index}`} className={rising ? "k-rise" : "k-fall"}>
            <line x1={x(index)} x2={x(index)} y1={y(highPrice)} y2={y(lowPrice)} className="wick" />
            <rect
              x={x(index) - candleWidth / 2}
              y={bodyTop}
              width={candleWidth}
              height={Math.max(1.2, bodyBottom - bodyTop)}
              className="candle-body"
            />
          </g>
        );
      })}
      {showBoll && (
        <>
          <polyline points={linePoints(bollUpper, x, y)} className="path boll-upper-path" />
          <polyline points={linePoints(bollMid, x, y)} className="path boll-mid-path" />
          <polyline points={linePoints(bollLower, x, y)} className="path boll-lower-path" />
        </>
      )}
      {showMa && (
        <>
          <polyline points={linePoints(maValues.ma60, x, y)} className="path ma60-path" />
          <polyline points={linePoints(maValues.ma20, x, y)} className="path ma20-path" />
          <polyline points={linePoints(maValues.ma10, x, y)} className="path ma10-path" />
          <polyline points={linePoints(maValues.ma5, x, y)} className="path ma5-path" />
        </>
      )}
    </g>
  );
});

export function PriceChart({
  history,
  eventDate,
  support,
  indicators = [],
  visibleCount = 120,
  interval = "101",
  windowOffset = 0
}: {
  history: ChartCandleRow[];
  eventDate?: string | undefined;
  support?: number | undefined;
  indicators?: string[] | undefined;
  visibleCount?: number | undefined;
  interval?: string | undefined;
  windowOffset?: number | undefined;
}) {
  const fullData = useMemo(() => (Array.isArray(history) ? history : []), [history]);
  const windowSize = Math.max(20, Number(visibleCount) || 120);
  const safeOffset = Math.min(
    Math.max(0, fullData.length - windowSize),
    Math.max(0, Number(windowOffset) || 0)
  );
  const endIndex = Math.max(0, fullData.length - safeOffset);
  const startIndex = Math.max(0, endIndex - windowSize);
  const data = useMemo(() => fullData.slice(startIndex, endIndex), [fullData, startIndex, endIndex]);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const chartRectRef = useRef<{ left: number; width: number } | null>(null);
  const hoverRafRef = useRef<number | null>(null);
  const pendingHoverRef = useRef<number | null>(null);
  useEffect(() => {
    chartRectRef.current = null;
    pendingHoverRef.current = null;
    if (hoverRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
    setHoverIndex(null);
  }, [data.length, interval]);
  useEffect(() => {
    const node = svgRef.current;
    const invalidateRect = () => {
      chartRectRef.current = null;
    };
    let observer: ResizeObserver | null = null;
    if (node && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        const r = node.getBoundingClientRect();
        chartRectRef.current = { left: r.left, width: r.width };
      });
      observer.observe(node);
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", invalidateRect);
      window.addEventListener("scroll", invalidateRect, true);
    }
    return () => {
      observer?.disconnect();
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("resize", invalidateRect);
        window.removeEventListener("scroll", invalidateRect, true);
      }
      if (hoverRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(hoverRafRef.current);
      }
    };
  }, [data.length]);
  const fullMaValues = useMemo(() => calculatePriceMovingAverages(fullData), [fullData]);
  const showBoll = indicators.includes("BOLL");
  const showMa = indicators.includes("MA");
  const fullBollBands = useMemo(
    () => calculateBollingerBands(fullData, fullMaValues.ma20, showBoll),
    [fullData, fullMaValues.ma20, showBoll]
  );
  const maValues = useMemo(() => ({
    ma5: fullMaValues.ma5.slice(startIndex, endIndex),
    ma10: fullMaValues.ma10.slice(startIndex, endIndex),
    ma20: fullMaValues.ma20.slice(startIndex, endIndex),
    ma60: fullMaValues.ma60.slice(startIndex, endIndex)
  }), [fullMaValues, startIndex, endIndex]);
  const bollMid = maValues.ma20;
  const bollUpper = useMemo(() => fullBollBands.upper.slice(startIndex, endIndex), [fullBollBands.upper, startIndex, endIndex]);
  const bollLower = useMemo(() => fullBollBands.lower.slice(startIndex, endIndex), [fullBollBands.lower, startIndex, endIndex]);

  const supportVal = (() => {
    const n = nullableNumber(support);
    return n !== null && n > 0 ? n : null;
  })();

  const scale = useMemo(() => {
    let rawMin = Infinity;
    let rawMax = -Infinity;
    const includeScaleValue = (value: number | null) => {
      if (value === null || !Number.isFinite(value) || value <= 0) return;
      rawMin = Math.min(rawMin, value);
      rawMax = Math.max(rawMax, value);
    };
    data.forEach((item) => { includeScaleValue(nullableNumber(item.high)); includeScaleValue(nullableNumber(item.low)); });
    if (showBoll) {
      bollUpper.forEach(includeScaleValue);
      bollLower.forEach(includeScaleValue);
    }
    if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
      rawMin = 1;
      rawMax = 1;
    }
    const supportInScale = supportVal !== null &&
      supportVal >= rawMin * 0.85 &&
      supportVal <= rawMax * 1.15;
    const min = Math.min(rawMin, supportInScale && supportVal !== null ? supportVal : Infinity) * 0.997;
    const max = Math.max(rawMax, supportInScale && supportVal !== null ? supportVal : -Infinity) * 1.003;
    const axisValues = [0, 0.25, 0.5, 0.75, 1].map((ratio) => max - (max - min) * ratio);
    return { rawMin, rawMax, supportInScale, min, max, axisValues };
  }, [data, showBoll, bollUpper, bollLower, supportVal]);

  const eventIndexes = useMemo(() => {
    const exact = data
      .map((item, index: number) =>
        String(item.date || "").slice(0, 10) === String(eventDate || "").slice(0, 10)
          ? index
          : -1
      )
      .filter((index: number) => index >= 0);
    if (exact.length || !["102", "103"].includes(String(interval)) || !eventDate) return exact;
    const targetTime = new Date(String(eventDate).slice(0, 10)).getTime();
    const fallbackIndex = data.findIndex(
      (item) => new Date(String(item.date || "").slice(0, 10)).getTime() >= targetTime
    );
    if (fallbackIndex >= 0) {
      const currentEnd = new Date(String(data[fallbackIndex]?.date || "").slice(0, 10)).getTime();
      const priorEnd = fallbackIndex > 0
        ? new Date(String(data[fallbackIndex - 1]?.date || "").slice(0, 10)).getTime()
        : currentEnd - (String(interval) === "102" ? 8 : 32) * 86400000;
      if (targetTime > priorEnd && targetTime <= currentEnd) return [fallbackIndex];
    }
    return exact;
  }, [data, eventDate, interval]);

  if (!data.length) return <div className="empty-inline">暂无K线数据</div>;
  const { rawMin, supportInScale, min, max, axisValues } = scale;
  const slot = (PRICE_CHART_WIDTH - PRICE_CHART_PAD * 2) / Math.max(1, data.length);
  const candleWidth = Math.max(1.5, Math.min(7, slot * 0.62));
  const x = (i: number) => PRICE_CHART_PAD + slot * i + slot / 2;
  const y = (value: number) => PRICE_CHART_PAD + ((max - value) / Math.max(0.01, max - min)) * (PRICE_CHART_HEIGHT - PRICE_CHART_PAD * 2);
  const shortDate = (value: string | undefined) => value && value.length > 10 ? value.slice(5, 16) : (value || "--");
  const selectedIndex = hoverIndex === null ? data.length - 1 : Math.min(hoverIndex, Math.max(0, data.length - 1));
  const selected = data[selectedIndex];
  const dateTickIndexes = [...new Set(
    [0, 0.25, 0.5, 0.75, 1].map((ratio) =>
      Math.min(data.length - 1, Math.round((data.length - 1) * ratio))
    )
  )];
  const captureChartRect = (event: MouseEvent<SVGSVGElement>) => {
    const r = event.currentTarget.getBoundingClientRect();
    chartRectRef.current = { left: r.left, width: r.width };
  };
  const handleMove = (event: MouseEvent<SVGSVGElement>) => {
    const rect = chartRectRef.current || event.currentTarget.getBoundingClientRect();
    if (!chartRectRef.current) chartRectRef.current = { left: rect.left, width: rect.width };
    if (rect.width <= 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * PRICE_CHART_WIDTH;
    const plotWidth = Math.max(1, PRICE_CHART_WIDTH - PRICE_CHART_PAD * 2);
    const ratio = Math.max(0, Math.min(0.999999, (svgX - PRICE_CHART_PAD) / plotWidth));
    const idx = Math.min(data.length - 1, Math.floor(ratio * data.length));
    pendingHoverRef.current = idx;
    if (typeof window?.requestAnimationFrame !== "function") {
      setHoverIndex(idx);
      return;
    }
    if (hoverRafRef.current !== null) return;
    hoverRafRef.current = window.requestAnimationFrame(() => {
      hoverRafRef.current = null;
      setHoverIndex(pendingHoverRef.current);
    });
  };
  const handleLeave = () => {
    pendingHoverRef.current = null;
    if (hoverRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
    setHoverIndex(null);
  };
  const selectedChangePct = (() => {
    const direct = nullableNumber(selected?.changePct);
    if (direct !== null) return direct;
    const prevClose = selectedIndex > 0 ? nullableNumber(data[selectedIndex - 1]?.close) : null;
    const curClose = nullableNumber(selected?.close);
    return prevClose !== null && prevClose > 0 && curClose !== null ? (curClose / prevClose - 1) * 100 : null;
  })();
  const selectedTurnover = nullableNumber(selected?.turnover);
  return (
    <div className="chart-wrap">
      <div className="chart-ohlc-strip">
        <b>{selected?.date || "--"}</b>
        <span>开 <em>{fmt(nullableNumber(selected?.open))}</em></span>
        <span>高 <em className="red">{fmt(nullableNumber(selected?.high))}</em></span>
        <span>低 <em className="green">{fmt(nullableNumber(selected?.low))}</em></span>
        <span>收 <em>{fmt(nullableNumber(selected?.close))}</em></span>
        <span>涨跌 {selectedChangePct !== null
          ? <em className={selectedChangePct >= 0 ? "red" : "green"}>{selectedChangePct >= 0 ? "+" : ""}{fmt(selectedChangePct)}%</em>
          : <em>--</em>}</span>
        <span>量 <em>{fmtMoney(nullableNumber(selected?.volume))}</em></span>
        <span>额 <em>{fmtMoney(nullableNumber(selected?.amount))}</em></span>
        <span>换手 <em>{selectedTurnover !== null ? `${fmt(selectedTurnover)}%` : "--"}</em></span>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${PRICE_CHART_WIDTH} ${PRICE_CHART_HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="股票K线行情"
        onMouseEnter={captureChartRect}
        onMouseMove={handleMove}
        onMouseLeave={handleLeave}
      >
        <StaticPriceChartLayers
          data={data}
          rawMin={rawMin}
          min={min}
          max={max}
          slot={slot}
          candleWidth={candleWidth}
          support={support}
          supportInScale={supportInScale}
          eventIndexes={eventIndexes}
          axisValues={axisValues}
          showBoll={showBoll}
          showMa={showMa}
          bollUpper={bollUpper}
          bollMid={bollMid}
          bollLower={bollLower}
          maValues={maValues}
        />
        <g className="chart-crosshair-layer">
          {hoverIndex !== null && selected && (
            <>
              <line x1={x(selectedIndex)} x2={x(selectedIndex)} y1={PRICE_CHART_PAD} y2={PRICE_CHART_HEIGHT - PRICE_CHART_PAD} className="chart-crosshair" />
              <line x1={PRICE_CHART_PAD} x2={PRICE_CHART_WIDTH - PRICE_CHART_PAD} y1={y(Number(selected.close))} y2={y(Number(selected.close))} className="chart-crosshair" />
              <circle cx={x(selectedIndex)} cy={y(Number(selected.close))} r="3" className="chart-crosshair-dot" />
            </>
          )}
        </g>
      </svg>
      {!supportInScale && supportVal !== null && (
        <div className={`support-offscale ${supportVal < rawMin ? "below" : "above"}`}>
          涨停支撑 {fmt(supportVal)} {supportVal < rawMin ? "↓" : "↑"}
        </div>
      )}
      <div className="chart-labels">
        {dateTickIndexes.map((index) => <span key={index}>{shortDate(data[index]?.date)}</span>)}
      </div>
    </div>
  );
}

export const MemoizedPriceChart = memo(PriceChart);

export function ema(values: number[], period: number): number[] {
  const multiplier = 2 / (period + 1);
  const out: number[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    out.push(index === 0 ? value : value * multiplier + out[index - 1]! * (1 - multiplier));
  }
  return out;
}

/** RSI：与原实现同口径（最近 period 个涨跌的简单平均），用前缀和做到 O(n)。 */
export function rsiValues(data: ChartCandleRow[], period: number): number[] {
  const gains = [0], losses = [0];
  for (let i = 1; i < data.length; i += 1) {
    const change = Number(data[i]?.close || 0) - Number(data[i - 1]?.close || 0);
    gains.push(gains[i - 1]! + (change >= 0 ? change : 0));
    losses.push(losses[i - 1]! + (change < 0 ? -change : 0));
  }
  return data.map((_, index: number) => {
    const start = Math.max(1, index - period + 1);
    if (start > index) return 100;
    const count = index - start + 1;
    const avgGain = (gains[index]! - gains[start - 1]!) / count;
    const avgLoss = (losses[index]! - losses[start - 1]!) / count;
    return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  });
}

/** KDJ(9,3,3)：九日高低点直接循环取，不再每根 K 线 slice + map 分配临时数组。 */
export function kdjValues(data: ChartCandleRow[]) {
  let k = 50;
  let d = 50;
  const result = { k: [] as number[], d: [] as number[], j: [] as number[] };
  data.forEach((item, index: number) => {
    let low = Infinity, high = -Infinity;
    for (let i = Math.max(0, index - 8); i <= index; i += 1) {
      const row = data[i];
      const rowLow = Number(row?.low ?? Infinity);
      const rowHigh = Number(row?.high ?? -Infinity);
      if (rowLow < low) low = rowLow;
      if (rowHigh > high) high = rowHigh;
    }
    const close = Number(item.close || 0);
    const rsv = high === low ? 50 : ((close - low) / (high - low)) * 100;
    k = (2 * k + rsv) / 3;
    d = (2 * d + k) / 3;
    result.k.push(k);
    result.d.push(d);
    result.j.push(3 * k - 2 * d);
  });
  return result;
}

export type IndicatorSeries = { bars: number[]; series: Array<{ name: string; values: number[]; className: string }>; fixedRange: [number, number] | null };

/** 整段历史的指标序列，只依赖（历史, 指标类型）；拖动窗口时只做切片。 */
export function fullIndicatorSeries(fullData: ChartCandleRow[], type: string): IndicatorSeries {
  if (type === "VOL") {
    return { bars: fullData.map((item) => Number(item.volume || 0)), fixedRange: null, series: [
      { name: "VOL MA5", values: rollingAverageSeries(fullData, 5, "volume"), className: "indicator-yellow" },
      { name: "VOL MA10", values: rollingAverageSeries(fullData, 10, "volume"), className: "indicator-blue" }
    ] };
  }
  if (type === "MACD") {
    const closes = fullData.map((item) => Number(item.close || 0));
    const fast = ema(closes, 12);
    const slow = ema(closes, 26);
    const dif = fast.map((value, index) => value - (slow[index] ?? value));
    const dea = ema(dif, 9);
    return { bars: dif.map((value, index) => (value - (dea[index] ?? value)) * 2), fixedRange: null, series: [
      { name: "DIF", values: dif, className: "indicator-yellow" },
      { name: "DEA", values: dea, className: "indicator-blue" }
    ] };
  }
  if (type === "KDJ") {
    const kdj = kdjValues(fullData);
    return { bars: [], fixedRange: null, series: [
      { name: "K", values: kdj.k, className: "indicator-yellow" },
      { name: "D", values: kdj.d, className: "indicator-blue" },
      { name: "J", values: kdj.j, className: "indicator-purple" }
    ] };
  }
  return { bars: [], fixedRange: [0, 100], series: [
    { name: "RSI6", values: rsiValues(fullData, 6), className: "indicator-yellow" },
    { name: "RSI12", values: rsiValues(fullData, 12), className: "indicator-blue" },
    { name: "RSI24", values: rsiValues(fullData, 24), className: "indicator-purple" }
  ] };
}

export const IndicatorChart = memo(function IndicatorChart({
  type,
  history,
  visibleCount = 120,
  windowOffset = 0
}: {
  type: string;
  history: ChartCandleRow[];
  visibleCount?: number;
  windowOffset?: number;
}) {
  const fullData = useMemo(() => (Array.isArray(history) ? history : []), [history]);
  const computed = useMemo(() => fullIndicatorSeries(fullData, type), [fullData, type]);
  const windowSize = Math.max(20, Number(visibleCount) || 120);
  const safeOffset = Math.min(
    Math.max(0, fullData.length - windowSize),
    Math.max(0, Number(windowOffset) || 0)
  );
  const endIndex = Math.max(0, fullData.length - safeOffset);
  const startIndex = Math.max(0, endIndex - windowSize);
  const data = fullData.slice(startIndex, endIndex);
  if (data.length < 2) return null;
  const width = 760;
  const height = 105;
  const pad = 22;
  const slot = (width - pad * 2) / data.length;
  const x = (index: number) => pad + slot * index + slot / 2;
  const bars = type === "VOL" ? data.map((item) => Number(item.volume || 0)) : computed.bars.slice(startIndex, endIndex);
  const series = computed.series.map((item) => ({ ...item, values: item.values.slice(startIndex, endIndex) }));
  let fixedRange = computed.fixedRange;
  if (type === "KDJ") {
    const visibleJ = series[2]?.values || [];
    fixedRange = [Math.min(-20, ...visibleJ.filter(Number.isFinite)), Math.max(120, ...visibleJ.filter(Number.isFinite))];
  }

  const allValues = [...bars, ...series.flatMap((item) => item.values)].filter(Number.isFinite);
  const rawMin = fixedRange?.[0] ?? Math.min(0, ...allValues);
  const rawMax = fixedRange?.[1] ?? Math.max(1, ...allValues);
  const range = Math.max(0.0001, rawMax - rawMin);
  const y = (value: number) => pad + ((rawMax - value) / range) * (height - pad * 2);
  const zeroY = y(Math.max(rawMin, Math.min(rawMax, 0)));
  const last = (values: number[]) => values.at(-1);

  return (
    <div className="indicator-chart">
      <div className="indicator-chart-head">
        <b>{type}</b>
        {series.map((item) => <span className={item.className} key={item.name}>{item.name} {fmt(last(item.values) || 0)}</span>)}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        <line x1={pad} x2={width - pad} y1={zeroY} y2={zeroY} className="indicator-zero" />
        {(type === "KDJ" ? [20, 80] : type === "RSI" ? [20, 50, 80] : [])
          .filter((value) => value >= rawMin && value <= rawMax)
          .map((value) => (
            <line
              key={`${type}-reference-${value}`}
              x1={pad}
              x2={width - pad}
              y1={y(value)}
              y2={y(value)}
              className="indicator-reference"
            />
          ))}
        {bars.map((value, index) => {
          const top = Math.min(y(value), zeroY);
          return (
            <rect
              key={`${type}-${index}`}
              x={x(index) - Math.max(1, slot * 0.28)}
              y={top}
              width={Math.max(1.2, slot * 0.56)}
              height={Math.max(1, Math.abs(y(value) - zeroY))}
              className={type === "VOL"
                ? Number(data[index]?.close ?? 0) >= Number(data[index]?.open ?? 0) ? "indicator-bar up" : "indicator-bar down"
                : value >= 0 ? "indicator-bar up" : "indicator-bar down"}
            />
          );
        })}
        {series.map((item) => (
          <polyline key={item.name} points={linePoints(item.values, x, y)} className={`indicator-line ${item.className}`} />
        ))}
      </svg>
    </div>
  );
});
