import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Pause, Play, RefreshCw } from "lucide-react";
import type { StockTapeSnapshot } from "../../shared/ipc-contract";
import { startVisibleInterval } from "../../visiblePolling";
import { inMarketStreamWindow } from "../cockpit/indexBoardModel";

const priceText = (value: number | null | undefined, digits = 2) => (value === null || value === undefined ? "--" : value.toFixed(digits));
const toneOf = (price: number | null | undefined, preClose: number | null | undefined) =>
  price === null || price === undefined || !preClose ? "" : price > preClose ? "rise" : price < preClose ? "fall" : "";
const money = (value: number) => {
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${sign}${Math.round(abs / 1e4).toLocaleString("zh-CN")}万`;
  return `${sign}${Math.round(abs)}`;
};
const hands = (value: number | null) => (value === null ? "--" : value >= 10_000 ? `${(value / 10_000).toFixed(2)}万` : Math.round(value).toLocaleString("zh-CN"));

/**
 * 同花顺个股页右侧的「五档盘口 + 逐笔成交」：盘中每 3 秒刷新，统计最近约 120 笔里的大单（≥100 万）买卖与净额。
 */
export default function StockTapePanel({ code, live = true, digits = 2 }: { code: string; live?: boolean; digits?: number }) {
  const [tape, setTape] = useState<StockTapeSnapshot | null>(null);
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(false);
  const [bigOnly, setBigOnly] = useState(false);
  const seqRef = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const load = useCallback(async (forceRefresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getStockTape !== "function" || !/^\d{6}$/.test(code)) return;
    const seq = ++seqRef.current;
    try {
      const value = await api.getStockTape({ code, forceRefresh });
      if (seqRef.current !== seq) return;
      setTape(value);
      setError("");
    } catch {
      if (seqRef.current === seq) setError("盘口数据暂时没取到，稍后自动重试");
    }
  }, [code]);

  useEffect(() => {
    setTape(null);
    setError("");
    void load(false);
    return () => { seqRef.current += 1; };
  }, [load]);

  useEffect(() => {
    if (!live) return undefined;
    return startVisibleInterval(() => {
      if (pausedRef.current || !inMarketStreamWindow(Date.now())) return;
      void load(false);
    }, 3_000, { resumeOnVisible: true });
  }, [live, load]);

  if (typeof window !== "undefined" && typeof window.stockApi?.getStockTape !== "function") return null;

  const pre = tape?.preClose ?? null;
  const asks = [...(tape?.asks || [])].slice(0, 5);
  const bids = (tape?.bids || []).slice(0, 5);
  const maxVol = Math.max(1, ...asks.map(l => l.volume || 0), ...bids.map(l => l.volume || 0));
  const outer = tape?.outerVolume ?? null;
  const inner = tape?.innerVolume ?? null;
  const outerPct = outer !== null && inner !== null && outer + inner > 0 ? Math.round((outer / (outer + inner)) * 100) : null;
  const summary = tape?.tickSummary;
  const ticks = (tape?.ticks || []).filter(t => !bigOnly || t.big).slice(0, 40);

  return (
    <section className="panel stock-tape-panel" aria-label="五档盘口与逐笔成交">
      <header className="stock-tape-head">
        <div className="stock-tape-title">
          <ArrowLeftRight size={15} />
          <h3>盘口 · 逐笔</h3>
          {tape?.time && <small className="cockpit-muted">{tape.time}</small>}
        </div>
        <div className="stock-tape-tools">
          <button type="button" className={`table-action${bigOnly ? " active" : ""}`} aria-pressed={bigOnly} onClick={() => setBigOnly(v => !v)} title="只看单笔成交额 ≥100 万元的大单">
            只看大单
          </button>
          <button type="button" className={`table-action${paused ? " active" : ""}`} aria-pressed={paused} onClick={() => setPaused(v => !v)} title={paused ? "恢复 3 秒自动刷新" : "暂停刷新，方便看清逐笔"}>
            {paused ? <Play size={11} /> : <Pause size={11} />}{paused ? "继续" : "暂停"}
          </button>
          <button type="button" className="table-action" onClick={() => void load(true)} aria-label="刷新盘口"><RefreshCw size={11} /></button>
        </div>
      </header>

      {!tape ? (
        <div className="cockpit-empty"><p>{error || "正在读取五档盘口与逐笔成交…"}</p></div>
      ) : (
        <div className="stock-tape-body">
          <div className="stock-tape-book" role="table" aria-label="五档买卖盘">
            {[4, 3, 2, 1, 0].map(slotIdx => {
              const level = asks[slotIdx] ?? null;
              return (
                <div className="stock-tape-level ask" role="row" key={`a${slotIdx}`}>
                  <span className="lvl">卖{slotIdx + 1}</span>
                  <span className={`px ${level ? toneOf(level.price, pre) : ""}`}>{level ? priceText(level.price, digits) : "--"}</span>
                  <span className="vol">{level ? hands(level.volume) : "--"}</span>
                  <i className="bar" style={{ width: `${level ? ((level.volume || 0) / maxVol) * 100 : 0}%` }} aria-hidden="true" />
                </div>
              );
            })}
            <div className="stock-tape-mid">
              <b className={toneOf(tape.latest, pre)}>{priceText(tape.latest, digits)}</b>
              <small className={tape.changePct === null ? "" : tape.changePct >= 0 ? "rise" : "fall"}>
                {tape.changePct === null ? "" : `${tape.changePct >= 0 ? "+" : ""}${tape.changePct.toFixed(2)}%`}
              </small>
              {tape.commissionRatio !== null && (
                <small className={tape.commissionRatio >= 0 ? "rise" : "fall"} title="委比 =（委买 − 委卖）÷（委买 + 委卖）">委比 {tape.commissionRatio >= 0 ? "+" : ""}{tape.commissionRatio.toFixed(2)}%</small>
              )}
            </div>
            {[0, 1, 2, 3, 4].map(slotIdx => {
              const level = bids[slotIdx] ?? null;
              return (
                <div className="stock-tape-level bid" role="row" key={`b${slotIdx}`}>
                  <span className="lvl">买{slotIdx + 1}</span>
                  <span className={`px ${level ? toneOf(level.price, pre) : ""}`}>{level ? priceText(level.price, digits) : "--"}</span>
                  <span className="vol">{level ? hands(level.volume) : "--"}</span>
                  <i className="bar" style={{ width: `${level ? ((level.volume || 0) / maxVol) * 100 : 0}%` }} aria-hidden="true" />
                </div>
              );
            })}
            {outerPct !== null && (
              <div className="stock-tape-io" title="外盘：主动买入成交量；内盘：主动卖出成交量（单位：手）">
                <span className="rise">外盘 {hands(outer)}</span>
                <i className="bar"><i className="up" style={{ width: `${outerPct}%` }} /><i className="down" style={{ width: `${100 - outerPct}%` }} /></i>
                <span className="fall">内盘 {hands(inner)}</span>
              </div>
            )}
          </div>

          <div className="stock-tape-ticks">
            {summary && summary.count > 0 && (
              <div className="stock-tape-summary" title={`统计 ${summary.from}~${summary.to} 共 ${summary.count} 笔；大单 = 单笔 ≥100 万元`}>
                <span className="rise">大买 {summary.bigBuyCount}笔 {money(summary.bigBuyAmount)}</span>
                <span className="fall">大卖 {summary.bigSellCount}笔 {money(summary.bigSellAmount)}</span>
                <b className={summary.netBigAmount >= 0 ? "rise" : "fall"}>净 {summary.netBigAmount >= 0 ? "+" : ""}{money(summary.netBigAmount)}</b>
              </div>
            )}
            <div className="stock-tape-tick-list" role="table" aria-label="逐笔成交">
              {ticks.length === 0 ? (
                <p className="cockpit-muted">{bigOnly ? "最近没有 ≥100 万元的大单成交" : tape.phase === "call_auction" ? "集合竞价申报中（09:25 撮合后生成首笔成交）" : "暂无逐笔成交（开盘后显示）"}</p>
              ) : ticks.map(t => (
                <div className={`stock-tape-tick${t.big ? " big" : ""}`} role="row" key={`${t.time}-${t.seq}`}>
                  <span className="t">{t.time}</span>
                  <span className={`px ${toneOf(t.price, pre)}`}>{priceText(t.price, digits)}</span>
                  <span className="vol">{hands(t.volume)}</span>
                  <span className={`side ${t.side}`}>{t.side === "buy" ? "B" : t.side === "sell" ? "S" : "-"}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
