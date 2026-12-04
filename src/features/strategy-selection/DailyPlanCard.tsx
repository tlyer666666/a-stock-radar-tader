import { useState } from "react";
import { CalendarCheck, CircleSlash, Plus, ShieldAlert, TrendingUp } from "lucide-react";
import type { DailyPlan, DailyPlanJournal, DailyPlanPick, DailyPlanResult } from "../../domain/strategySelectionReport";
import { inferSecid } from "../../domain/securityIdentifiers";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";

const price = (v: number) => v.toFixed(2);
const JOURNAL_COLLAPSED_ROWS = 10;

/**
 * 「今日操作」卡：只执行一条经全A日线实测、前后两段都赚钱的规则（深跌底部首板 · 持有5天）。
 * 每天收盘重新选股后告诉你：明天做不做、做哪几只、最高买入价、止损价、拿几天、每只多少仓位。
 */
function resultText(r: DailyPlanResult | undefined) {
  if (!r) return { text: "待核对", tone: "" };
  if (r.status === "closed") return { text: `${(r.returnPercent ?? 0) >= 0 ? "+" : ""}${(r.returnPercent ?? 0).toFixed(2)}%${r.how === "stop" ? "（止损）" : ""}`, tone: (r.returnPercent ?? 0) >= 0 ? "rise" : "fall" };
  if (r.status === "holding") return { text: `持有中 · 第 ${r.heldDays ?? 0} 天`, tone: "" };
  if (r.status === "skipped") return { text: "未成交", tone: "muted" };
  return { text: r.note || "等待开盘", tone: "muted" };
}

/** 实盘记录：之前每天的计划，按真实日线自动核对。 */
function JournalBlock({ journal, onOpenStock }: { journal: DailyPlanJournal; onOpenStock: (security: Security) => void }) {
  const [expanded, setExpanded] = useState(false);
  const s = journal.summary;
  const rows = journal.plans.flatMap(plan => plan.picks.map(pick => ({ plan, pick })));
  const visible = expanded ? rows.slice(0, 40) : rows.slice(0, JOURNAL_COLLAPSED_ROWS);
  return (
    <div className="daily-plan-journal">
      <div className="daily-plan-journal-head">
        <b>实盘记录</b>
        <small className="cockpit-muted">
          {s.since ? `自 ${s.since} 起 · ` : ""}共 {s.planDays} 天，出手 {s.tradeDays} 天、空仓 {s.waitDays} 天
        </small>
        <span className="daily-plan-journal-stats">
          已结束 <b>{s.closed}</b> 笔
          {s.winRate !== null && <> · 胜率 <b>{s.winRate}%</b></>}
          {s.averageReturn !== null && <> · 平均 <b className={s.averageReturn >= 0 ? "rise" : "fall"}>{s.averageReturn >= 0 ? "+" : ""}{s.averageReturn}%</b></>}
          {s.holding > 0 && <> · 持有中 {s.holding}</>}
          {s.skipped > 0 && <> · 未成交 {s.skipped}</>}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="cockpit-muted daily-plan-journal-empty">还没有出手记录。每天收盘选股后会自动记下当天计划，之后按真实行情核对结果，可直接和上面的回测数字对照。</p>
      ) : (
        <>
          <table className="cockpit-table daily-plan-journal-table">
            <thead><tr><th>信号日</th><th>股票</th><th>买入</th><th>卖出</th><th>结果</th></tr></thead>
            <tbody>
              {visible.map(({ plan, pick }) => {
                const r = pick.result; const t = resultText(r);
                return (
                  <tr key={`${plan.asOfDate}-${pick.code}`}>
                    <td>{plan.asOfDate.slice(5)}</td>
                    <td>
                      <button type="button" className="link-btn" onClick={() => onOpenStock({ code: pick.code, name: pick.name, secid: inferSecid(pick.code) })}>
                        {pick.name} <small>{pick.code}</small>
                      </button>
                    </td>
                    <td>{r?.entryPrice ? `${r.entryDate?.slice(5) ?? ""} ${r.entryPrice.toFixed(2)}` : "--"}</td>
                    <td>{r?.exitPrice ? `${r.exitDate?.slice(5) ?? ""} ${r.exitPrice.toFixed(2)}` : "--"}</td>
                    <td className={t.tone} title={r?.reason || r?.note || ""}>{t.text}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length > JOURNAL_COLLAPSED_ROWS && (
            <button type="button" className="link-btn daily-plan-journal-more" onClick={() => setExpanded(v => !v)}>
              {expanded ? "收起记录" : `展开更多（共 ${Math.min(rows.length, 40)} 笔）`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export default function DailyPlanCard({ plan, journal, onOpenStock, onAddPlan }: {
  plan: DailyPlan | null | undefined;
  journal?: DailyPlanJournal | null | undefined;
  onOpenStock: (security: Security) => void;
  onAddPlan?: ((target: QuickPlanTarget) => void) | undefined;
}) {
  if (!plan) {
    return (
      <section className="panel daily-plan-card is-empty" aria-label="今日操作">
        <header className="daily-plan-head"><CalendarCheck size={16} /><h2>今日操作</h2></header>
        <p className="daily-plan-reason">收盘后点「重新选股」，这里会直接告诉你明天做不做、做哪几只。</p>
      </section>
    );
  }
  const list = plan.canTrade ? plan.picks : [];
  return (
    <section className={`panel daily-plan-card ${plan.canTrade ? "is-go" : "is-wait"}`} aria-label="今日操作">
      <header className="daily-plan-head">
        <CalendarCheck size={16} />
        <h2>今日操作</h2>
        <span className={`daily-plan-verdict ${plan.canTrade ? "go" : "wait"}`}>
          {plan.canTrade ? <><TrendingUp size={13} />明天可做 {list.length} 只</> : <><CircleSlash size={13} />明天空仓</>}
        </span>
        <small className="cockpit-muted">{plan.asOfDate} 收盘 · {plan.rule.name}</small>
      </header>
      <p className="daily-plan-reason">{plan.reason}</p>

      {list.length > 0 && (
        <table className="cockpit-table daily-plan-table">
          <thead><tr><th>股票</th><th>今日收盘</th><th>明天最高买到</th><th>止损（收盘跌破）</th><th>仓位</th><th>卖出</th><th /></tr></thead>
          <tbody>
            {list.map((pick: DailyPlanPick) => (
              <tr key={pick.code}>
                <td>
                  <button type="button" className="link-btn" onClick={() => onOpenStock({ code: pick.code, name: pick.name, secid: pick.secid })}>
                    <b>{pick.name}</b> <small>{pick.code}</small>
                  </button>
                  {pick.ma60GapPercent !== null && <small className="cockpit-muted"> {pick.ma60GapPercent <= 0 ? "低于" : "高于"}60日线 {Math.abs(pick.ma60GapPercent)}%</small>}
                </td>
                <td>{price(pick.close)}</td>
                <td className="daily-plan-buy">≤ {price(pick.maxBuyPrice)}</td>
                <td className="daily-plan-stop">{price(pick.stopPrice)}</td>
                <td>{pick.positionPercent}%</td>
                <td>第 {plan.rule.holdDays} 天收盘</td>
                <td>
                  {onAddPlan && (
                    <button type="button" className="table-action" title="加入驾驶舱跟踪，自动带上买入上限和止损价"
                      onClick={() => onAddPlan({ code: pick.code, name: pick.name, secid: pick.secid, referencePrice: pick.close, initialBuyLow: pick.close, initialBuyHigh: pick.maxBuyPrice, initialStopPrice: pick.stopPrice, planSourceLabel: "今日操作",
                        source: "今日操作", defaultNote: `深跌底部首板 · 明天开盘买，最高 ${price(pick.maxBuyPrice)}，止损 ${price(pick.stopPrice)}，持有 ${plan.rule.holdDays} 天` })}>
                      <Plus size={11} />跟踪
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {!plan.canTrade && plan.watch.length > 0 && (
        <p className="daily-plan-watch">
          今天有形态但大盘不配合，不做：
          {plan.watch.map((p, index) => (
            <span key={p.code}>
              {index > 0 ? "、" : ""}
              <button type="button" className="link-btn" onClick={() => onOpenStock({ code: p.code, name: p.name, secid: p.secid })}>
                {p.name}({p.code})
              </button>
            </span>
          ))}
        </p>
      )}

      {/* 规则、历史回放和实盘记录默认收起：先看「明天做哪几只」，想核对依据再展开。 */}
      <details className="daily-plan-more">
        <summary>
          <span>规则、历史回放{journal ? "和实盘记录" : ""}</span>
          <small className="cockpit-muted">
            历史 {plan.evidence.trades} 笔 · 胜率 {plan.evidence.winRate}% · 平均每笔 {plan.evidence.averageReturn > 0 ? `+${plan.evidence.averageReturn}` : plan.evidence.averageReturn}%
            {journal && journal.summary.closed > 0 && journal.summary.winRate !== null ? ` · 实盘已结束 ${journal.summary.closed} 笔，胜率 ${journal.summary.winRate}%` : ""}
          </small>
        </summary>
        <div className="daily-plan-rules">
          <ol>{plan.rule.steps.map(step => <li key={step}>{step}</li>)}</ol>
          <p className="daily-plan-evidence">
            <ShieldAlert size={12} aria-hidden="true" />
            历史回放（{plan.evidence.window}，全A）：{plan.evidence.trades} 笔，胜率 {plan.evidence.winRate}%，平均每笔 {plan.evidence.averageReturn > 0 ? `+${plan.evidence.averageReturn}` : plan.evidence.averageReturn}%，最大回撤 {plan.evidence.maxDrawdown}%。
            样本不多，一年只有几十次机会；回撤 20% 以上会发生，只用愿意承受这个波动的资金。
          </p>
        </div>
        {journal && <JournalBlock journal={journal} onOpenStock={onOpenStock} />}
      </details>
    </section>
  );
}
