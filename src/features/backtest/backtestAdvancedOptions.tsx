import type { ReactElement } from "react";
import type { BacktestBenchmark, BacktestDraft } from "./backtestTypes";

export function renderBacktestAdvancedOptions({
  draft,
  setNumber,
  onBenchmarkChange
}: {
  draft: BacktestDraft;
  setNumber: (key: keyof BacktestDraft, value: number) => void;
  onBenchmarkChange: (benchmark: BacktestBenchmark) => void;
}): ReactElement {
  return (
    <details className="backtest-advanced-options">
      <summary>高级参数（成本、基准和准入条件）</summary>
      <div className="backtest-form-grid">
        <label className="field">
          <span>取值标尺（最近几次基准） <b>{draft.benchmarks}</b></span>
          <input
            type="number"
            min="1"
            max="10"
            value={draft.benchmarks}
            onChange={(event) => setNumber("benchmarks", Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span>基准指数 <b>{draft.benchmark}</b></span>
          <select
            value={draft.benchmark}
            onChange={(event) => onBenchmarkChange(event.target.value as BacktestBenchmark)}
            className="backtest-select"
          >
            <option value="all">中证全指</option>
            <option value="szzs">上证指数</option>
            <option value="hs300">沪深300</option>
          </select>
        </label>
        <label className="field">
          <span>最小样本数 <b>{draft.minSamples}</b></span>
          <input
            type="number"
            min="1"
            max="300"
            value={draft.minSamples}
            onChange={(event) => setNumber("minSamples", Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span>最小预期净收益% <b>{draft.minProjectedNetEdgePercent}</b></span>
          <input
            type="number"
            min="-2"
            max="10"
            step="0.05"
            value={draft.minProjectedNetEdgePercent}
            onChange={(event) => setNumber("minProjectedNetEdgePercent", Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span>最小期望值 <b>{draft.minExpectancyPoints}</b></span>
          <input
            type="number"
            min="-2"
            max="8"
            step="0.05"
            value={draft.minExpectancyPoints}
            onChange={(event) => setNumber("minExpectancyPoints", Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span>最小成交额(元) <b>{draft.minQuoteAmount}</b></span>
          <input
            type="number"
            min="0"
            max="8000000"
            step="100000"
            value={draft.minQuoteAmount}
            onChange={(event) => setNumber("minQuoteAmount", Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span>最小换手率(%) <b>{draft.minTurnoverPercent}</b></span>
          <input
            type="number"
            min="0"
            max="10"
            step="0.05"
            value={draft.minTurnoverPercent}
            onChange={(event) => setNumber("minTurnoverPercent", Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span>行情新鲜度上限(秒) <b>{draft.maxQuoteAgeSeconds}</b></span>
          <input
            type="number"
            min="30"
            max="1800"
            step="15"
            value={draft.maxQuoteAgeSeconds}
            onChange={(event) => setNumber("maxQuoteAgeSeconds", Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span>佣金 BPS <b>{draft.commissionBps}</b></span>
          <input
            type="number"
            min="0"
            max="60"
            step="0.1"
            value={draft.commissionBps}
            onChange={(event) => setNumber("commissionBps", Number(event.target.value))}
          />
        </label>
        <label className="field">
          <span>滑点 BPS <b>{draft.slippageBps}</b></span>
          <input
            type="number"
            min="0"
            max="60"
            step="0.1"
            value={draft.slippageBps}
            onChange={(event) => setNumber("slippageBps", Number(event.target.value))}
          />
        </label>
      </div>
    </details>
  );
}
