import { History, LineChart, WalletCards } from "lucide-react";
import { Fact, PanelTitle } from "../../components/terminal/TerminalPrimitives";
import { CockpitAddTrigger, type useCockpitAdd } from "../../components/CockpitAddButton";
import { fmt, fmtMoney } from "../../domain/formatters";
import { detectT0 } from "../../domain/etfTradingRule";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { paperCloseReasonLabel, type PaperClosedPosition, type PaperPosition } from "../../domain/paperSimulationTypes";
import { formatShanghaiDateTime, shanghaiDateTag } from "../../dateUtils";
import { maskSensitiveText } from "./holdingsLedger";

export type HoldingsPaperMetrics = {
  equity?: number | undefined;
  cash?: number | undefined;
  openValue?: number | undefined;
  openPnl?: number | undefined;
  openPnlPercent?: number | undefined;
  cumulativeRealizedPnl?: number | undefined;
  closedCount?: number | undefined;
  winCount?: number | undefined;
};

/**
 * Plain render helper (NO hooks inside) so shallow hook harnesses mounted on HoldingsView
 * see every element directly in harness.tree.
 */
export function renderHoldingsPaperSection({
  paperPositions,
  paperClosedPositions,
  paperMetrics,
  privacyMask,
  todayDate,
  cockpit,
  signedMoney,
  signedPercent,
  onOpenPaperStock,
  onConfirmPaperSettlement,
  onClosePaperPosition
}: {
  paperPositions: PaperPosition[] | undefined;
  paperClosedPositions: PaperClosedPosition[];
  paperMetrics: HoldingsPaperMetrics | undefined;
  privacyMask: boolean;
  todayDate: string;
  cockpit: ReturnType<typeof useCockpitAdd>;
  signedMoney: (value: number) => string;
  signedPercent: (value: number) => string;
  onOpenPaperStock?: ((security: Security) => void) | undefined;
  onConfirmPaperSettlement?: ((code: string) => void) | undefined;
  onClosePaperPosition?: ((code: string) => void) | undefined;
}) {
  return (
    <>
      <section className="panel holdings-summary-panel">
        <PanelTitle title="模拟盘总览" subtitle="独立模拟演练账户（已从今日驾驶舱移出），与个股分析纸面交易实时同步" icon={WalletCards} badge={`${paperPositions?.length ?? 0} 只`} />
        <div className="fact-grid holdings-summary-grid">
          <Fact label="模拟账户总权益" value={typeof paperMetrics?.equity === "number" ? maskSensitiveText(fmtMoney(paperMetrics.equity), privacyMask) : "--"} />
          <Fact
            label="模拟可用现金"
            value={typeof paperMetrics?.cash === "number"
              ? `${maskSensitiveText(fmtMoney(paperMetrics.cash), privacyMask)}${typeof paperMetrics?.equity === "number" && paperMetrics.equity > 0 && typeof paperMetrics?.openValue === "number" ? `（仓位 ${((paperMetrics.openValue / paperMetrics.equity) * 100).toFixed(1)}%）` : ""}`
              : "--"}
          />
          <Fact label="模拟持仓市值" value={typeof paperMetrics?.openValue === "number" ? maskSensitiveText(fmtMoney(paperMetrics.openValue), privacyMask) : "--"} />
          <Fact
            label="模拟浮动盈亏"
            value={typeof paperMetrics?.openPnl === "number" ? `${maskSensitiveText(signedMoney(paperMetrics.openPnl), privacyMask)}${typeof paperMetrics?.openPnlPercent === "number" ? `（${signedPercent(paperMetrics.openPnlPercent)}）` : ""}` : "--"}
            tone={typeof paperMetrics?.openPnl === "number" && paperMetrics.openPnl !== 0 ? (paperMetrics.openPnl > 0 ? "up" : "down") : ""}
          />
          <Fact
            label="模拟累计已实现盈亏"
            value={typeof paperMetrics?.cumulativeRealizedPnl === "number"
              ? `${maskSensitiveText(signedMoney(paperMetrics.cumulativeRealizedPnl), privacyMask)}${typeof paperMetrics?.closedCount === "number" && paperMetrics.closedCount > 0 ? `（${paperMetrics.closedCount} 笔 · 胜率 ${Math.round(((paperMetrics.winCount ?? 0) / paperMetrics.closedCount) * 100)}%）` : ""}`
              : "--"}
            tone={typeof paperMetrics?.cumulativeRealizedPnl === "number" && paperMetrics.cumulativeRealizedPnl !== 0 ? (paperMetrics.cumulativeRealizedPnl > 0 ? "up" : "down") : ""}
          />
        </div>
      </section>
      <section className="panel holdings-table-panel">
        <PanelTitle title="模拟盘持仓明细" subtitle="支持一键跳转个股深度分析、转入驾驶舱观察计划或手动平仓" icon={LineChart} />
        {paperPositions && paperPositions.length > 0 ? (
          <div className="table holdings-table paper-position-table" role="table" aria-label="模拟盘持仓明细">
            <div className="th tr" role="row">
              <span role="columnheader">股票</span>
              <span role="columnheader">股数 / 入场均价</span>
              <span role="columnheader">现价 / 止损止盈</span>
              <span role="columnheader">市值</span>
              <span role="columnheader">浮动盈亏</span>
              <span role="columnheader">操作</span>
            </div>
            {paperPositions.map(pos => {
              const validLatest = Number.isFinite(pos.latestPrice) && pos.latestPrice > 0 ? pos.latestPrice : null;
              const mktVal = validLatest !== null ? validLatest * pos.shares : null;
              const pnl = validLatest !== null ? (validLatest - pos.entryPrice) * pos.shares - pos.entryFee : NaN;
              const costBase = pos.entryPrice * pos.shares + pos.entryFee;
              const pnlPct = Number.isFinite(pnl) && costBase > 0 ? (pnl / costBase) * 100 : NaN;
              const stopGap = validLatest !== null && Number.isFinite(pos.stopPrice) && pos.stopPrice > 0
                ? ((pos.stopPrice - validLatest) / validLatest) * 100
                : null;
              const takeGap = validLatest !== null && Number.isFinite(pos.takePrice) && pos.takePrice > 0
                ? ((pos.takePrice - validLatest) / validLatest) * 100
                : null;
              const sec: Security = { code: pos.code, name: pos.name, secid: inferSecid(pos.code), assetType: inferAssetType(pos.code) };
              const isT0Paper = sec.assetType === "convertibleBond" || detectT0(pos.code, pos.name);
              const posEntryDate = pos.openedAt ? shanghaiDateTag(pos.openedAt, new Date(Number.NaN)) : "";
              const isT1Locked = !isT0Paper && /^\d{4}-\d{2}-\d{2}$/.test(posEntryDate) && posEntryDate === todayDate;
              return (
                <div className="tr" key={pos.id || pos.code} role="row">
                  <span role="rowheader" className="stock-cell">
                    <b>
                      {pos.name}
                      {isT1Locked && <em className="holdings-t1-badge" title="A股 T+1：今日新开仓位次一交易日方可平仓">T+1今日锁仓</em>}
                    </b>
                    <small>
                      {pos.code}
                      {typeof pos.holdingBars === "number" && pos.holdingBars >= 0 ? ` · 持仓 ${pos.holdingBars} 天` : ""}
                    </small>
                    <small>
                      <CockpitAddTrigger
                        security={sec}
                        source="模拟盘持仓"
                        referencePrice={validLatest ?? pos.entryPrice}
                        stopPrice={pos.stopPrice}
                        targetPrice={pos.takePrice}
                        className="link-btn holdings-inline-link"
                        planned={cockpit.plannedCodes.has(pos.code)}
                        onOpen={cockpit.open}
                      />
                    </small>
                  </span>
                  <span role="cell">{maskSensitiveText(pos.shares.toLocaleString("zh-CN"), privacyMask)} 股 <small>成本 {fmt(pos.entryPrice)} 元</small></span>
                  <span role="cell">
                    <b>{fmt(validLatest)} 元</b>
                    <small>
                      止损 {fmt(pos.stopPrice)}{stopGap !== null ? ` (${stopGap >= 0 ? "+" : ""}${stopGap.toFixed(1)}%)` : ""} · 止盈 {fmt(pos.takePrice)}{takeGap !== null ? ` (${takeGap >= 0 ? "+" : ""}${takeGap.toFixed(1)}%)` : ""}
                    </small>
                  </span>
                  <span role="cell">{maskSensitiveText(fmtMoney(mktVal), privacyMask)}</span>
                  <span role="cell" className={Number.isFinite(pnl) ? (pnl >= 0 ? "holding-pnl up" : "holding-pnl down") : ""}><b>{maskSensitiveText(signedMoney(pnl), privacyMask)}</b><small>{signedPercent(pnlPct)}</small></span>
                  <span role="cell" className="holdings-row-actions">
                    {onOpenPaperStock && <button type="button" className="table-action" onClick={() => onOpenPaperStock(sec)}>分析</button>}
                    {Boolean(pos.settlementBlockedReason) && onConfirmPaperSettlement && (
                      <button type="button" className="table-action" title={pos.settlementBlockedReason} onClick={() => onConfirmPaperSettlement(pos.code)}>确认除权基准</button>
                    )}
                    {onClosePaperPosition && <button type="button" className="table-action danger" title={isT1Locked ? "今日新开仓受 T+1 限制，次一交易日可平" : undefined} onClick={() => onClosePaperPosition(pos.code)}>平仓</button>}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="favorites-empty holdings-empty"><WalletCards size={32} /><b>当前没有模拟盘持仓</b><span>可在个股深度分析页根据信号执行纸面建仓演练。</span></div>
        )}
      </section>
      {paperClosedPositions.length > 0 && (
        <details className="panel holdings-trades-ledger-panel">
          <summary>
            <History size={16} />
            <b>模拟盘历史平仓复盘明细</b>
            <span>最近 {paperClosedPositions.length} 笔已平仓演练（自动止损 / 止盈 / 超期 / 手动）</span>
          </summary>
          <div className="holdings-trades-ledger-body">
            <table className="watch-stock-table" aria-label="模拟盘历史平仓明细">
              <thead>
                <tr>
                  <th scope="col">平仓时间</th>
                  <th scope="col">股票</th>
                  <th scope="col">原因</th>
                  <th scope="col">股数</th>
                  <th scope="col">开仓 / 平仓价</th>
                  <th scope="col">净盈亏</th>
                </tr>
              </thead>
              <tbody>
                {paperClosedPositions.map(closed => (
                  <tr key={closed.id}>
                    <td>{formatShanghaiDateTime(closed.closeTime)}</td>
                    <td><b>{closed.name}</b> <small>{closed.code}</small></td>
                    <td>{paperCloseReasonLabel(closed.closeReason)}</td>
                    <td>{maskSensitiveText(closed.shares.toLocaleString("zh-CN"), privacyMask)} 股</td>
                    <td>{fmt(closed.entryPrice)} → {fmt(closed.closePrice)}</td>
                    <td className={closed.realizedPnl > 0 ? "up" : closed.realizedPnl < 0 ? "down" : ""}>
                      {maskSensitiveText(signedMoney(closed.realizedPnl), privacyMask)}（{signedPercent(closed.realizedPnlPercent)}）
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}
