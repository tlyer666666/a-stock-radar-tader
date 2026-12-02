import { useEffect, useState } from "react";
import { ArrowRight, FlaskConical, Search, ShieldCheck } from "lucide-react";
import type { StrategyLeaderboardReport } from "../../shared/ipc-contract";
import type { DecisionSignalList } from "../ai-agent/decisionSignalModel";

export type SelectionStep = "signals" | "decision" | "backtest";

type LeaderboardDigest = { top: Array<{ name: string; win: number | null; avg: number | null; edge: number | null }>; baselineWin: number | null; baselineAvg: number | null; horizon: number; stocks: number; strongCount: number; total: number } | null;
type SignalDigest = { total: number; active: number; completed: number; hitRatePct: number | null; avgReturnPct: number | null; enough: boolean; minSample: number } | null;

// 两份结果在多个页面之间共享，切页时先用上次缓存避免闪烁，超过 30 秒后在后台静默更新，
// 保证跑完实测榜或问过 AI 之后切回页面能看到最新数字。
const CACHE_TTL_MS = 30_000;
let leaderboardCache: { value: LeaderboardDigest; at: number } | undefined;
let signalCache: { value: SignalDigest; at: number } | undefined;

function digestLeaderboard(report: StrategyLeaderboardReport | null | undefined): LeaderboardDigest {
  if (!report || !Array.isArray(report.strategies) || !report.strategies.length) return null;
  const h = String(report.primaryHorizon ?? 5);
  const rows = report.strategies.map(row => ({ row, stat: row.horizons?.[h] }))
    .filter(x => x.stat && Number.isFinite(x.stat.dayWeightedEdge ?? NaN))
    .sort((a, b) => (b.stat!.dayWeightedEdge ?? 0) - (a.stat!.dayWeightedEdge ?? 0));
  return {
    top: rows.slice(0, 3).map(x => ({ name: x.row.name, win: x.stat!.winRate, avg: x.stat!.averageReturn, edge: x.stat!.dayWeightedEdge })),
    baselineWin: report.baseline?.[h]?.winRate ?? null,
    baselineAvg: report.baseline?.[h]?.averageReturn ?? null,
    horizon: Number(h),
    stocks: report.stockCount ?? 0,
    strongCount: report.strategies.filter(row => row.verdict?.level === "strong").length,
    total: report.strategies.length
  };
}

function digestSignals(list: DecisionSignalList | null | undefined): SignalDigest {
  if (!list) return null;
  const s = list.stats?.byDays?.["3"];
  return {
    total: list.stats?.total ?? list.signals.length,
    active: list.stats?.active ?? list.signals.filter(x => x.status === "active").length,
    completed: s?.completed ?? 0,
    hitRatePct: s?.hitRatePct ?? null,
    avgReturnPct: s?.avgReturnPct ?? null,
    enough: Boolean(s?.enough),
    minSample: s?.minSample ?? list.stats?.minSample ?? 10
  };
}

const pct = (v: number | null | undefined, signed = false) => (v === null || v === undefined || !Number.isFinite(v) ? "--" : `${signed && v > 0 ? "+" : ""}${v.toFixed(1)}%`);

/**
 * 「选股工作流」：把策略选股、决策中心、回测中心串成三步——找股票 → 记建议并事后核对 → 用历史验证策略。
 * 放在三个页面顶部，一句话说明这一步干什么，并直接给出当前最重要的结果；点卡片切换页面。
 */
export default function SelectionWorkflowBar({ active, onNavigate, onOpenLeaderboard }: {
  active: SelectionStep;
  onNavigate: (step: SelectionStep) => void;
  onOpenLeaderboard?: (() => void) | undefined;
}) {
  const [board, setBoard] = useState<LeaderboardDigest | undefined>(leaderboardCache?.value);
  const [signals, setSignals] = useState<SignalDigest | undefined>(signalCache?.value);

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    let alive = true;
    const now = Date.now();
    const boardStale = !leaderboardCache || !leaderboardCache.value || now - leaderboardCache.at > CACHE_TTL_MS;
    if (boardStale && typeof api?.getStrategyLeaderboard === "function") {
      // cachedOnly 只读主进程内存或磁盘已有榜单，没有就返回 null，绝不启动几分钟的全市场回放。
      void api.getStrategyLeaderboard({ cachedOnly: true })
        .then(value => (value && !value.statusOnly ? value : null))
        .then(value => {
          const d = digestLeaderboard(value);
          leaderboardCache = d ? { value: d, at: Date.now() } : undefined;
          if (alive) setBoard(d);
        })
        .catch(() => { if (alive && !leaderboardCache) setBoard(null); });
    }
    const signalStale = !signalCache || active === "decision" || now - signalCache.at > CACHE_TTL_MS;
    if (signalStale && typeof api?.ai?.agent?.signals === "function") {
      void api.ai.agent.signals({ evaluate: false })
        .then(value => {
          const d = digestSignals(value as DecisionSignalList);
          signalCache = { value: d, at: Date.now() };
          if (alive) setSignals(d);
        })
        .catch(() => { if (alive && !signalCache) setSignals(null); });
    }
    return () => { alive = false; };
  }, [active]);

  const steps: Array<{ id: SelectionStep; n: number; icon: typeof Search; title: string; what: string; result: React.ReactNode }> = [
    {
      id: "signals", n: 1, icon: Search, title: "策略选股",
      what: "用固定规则从全市场挑出今天符合形态的股票（如「深跌底部首板」）",
      result: board && board.top.length
        ? <>当前最有效：<b>{board.top[0]!.name}</b> · 胜率 {pct(board.top[0]!.win)}</>
        : <>每天收盘后点「重新选股」，得到候选清单</>
    },
    {
      id: "decision", n: 2, icon: ShieldCheck, title: "决策中心",
      what: "记下 AI 给出的每条买卖建议，到期自动核对对错；另有指标预警、多因子、ETF 轮动",
      result: signals
        ? signals.enough
          ? <>AI 建议 3 日命中率 <b>{pct(signals.hitRatePct)}</b> · 平均 {pct(signals.avgReturnPct, true)}（{signals.completed} 条已评）</>
          : <>已记 {signals.total} 条建议，{signals.completed} 条已到期核对（满 {signals.minSample} 条才给命中率）</>
        : <>在 AI 问股里问一只股票，建议会自动记到这里</>
    },
    {
      id: "backtest", n: 3, icon: FlaskConical, title: "回测中心",
      what: "用过去一年多的真实日线，检验每个策略「买了之后到底赚不赚」",
      result: board
        ? <>{board.stocks.toLocaleString("zh-CN")} 只股票回放 · <b>{board.strongCount}</b> / {board.total} 个策略稳定跑赢基线</>
        : <>点「策略实测榜」算一次（约 3 分钟），之后自动复用</>
    }
  ];

  return (
    <section className="panel selection-workflow" aria-label="选股工作流">
      <div className="selection-workflow-steps" role="tablist" aria-label="选股三步">
        {steps.map((step, index) => (
          <div key={step.id} className="selection-workflow-cell">
            <button
              type="button"
              role="tab"
              aria-selected={active === step.id}
              className={`selection-workflow-step${active === step.id ? " active" : ""}`}
              onClick={() => onNavigate(step.id)}
            >
              <span className="selection-workflow-head">
                <i className="n" aria-hidden="true">{step.n}</i>
                <step.icon size={15} aria-hidden="true" />
                <b>{step.title}</b>
              </span>
              <small className="what">{step.what}</small>
              <span className="result">{step.result}</span>
            </button>
            {index < steps.length - 1 && <ArrowRight size={16} className="selection-workflow-arrow" aria-hidden="true" />}
          </div>
        ))}
      </div>
      {board && board.top.length > 0 && (
        <div className="selection-workflow-proof">
          <span className="label">回测结论（持有 {board.horizon} 天）</span>
          {board.top.map((row, i) => (
            <span key={row.name} className="item">
              <b>{i + 1}. {row.name}</b> 胜率 {pct(row.win)} · 平均 <em className={(row.avg ?? 0) >= 0 ? "rise" : "fall"}>{pct(row.avg, true)}</em>
            </span>
          ))}
          <span className="baseline">对照：随便买涨停股 胜率 {pct(board.baselineWin)} · 平均 <em className={(board.baselineAvg ?? 0) >= 0 ? "rise" : "fall"}>{pct(board.baselineAvg, true)}</em></span>
          {onOpenLeaderboard && <button type="button" className="link-btn" onClick={onOpenLeaderboard}>看全部策略 <ArrowRight size={12} /></button>}
        </div>
      )}
    </section>
  );
}

/** 测试用：清掉模块级缓存。 */
export function resetSelectionWorkflowCache() { leaderboardCache = undefined; signalCache = undefined; }
