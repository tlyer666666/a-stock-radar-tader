import type { ReactNode } from "react";

type AiComment = {
  fallback?: boolean | undefined;
  role?: string | undefined;
  highlights?: string | undefined;
  risks?: string | undefined;
  bullCase?: string | undefined;
  bearCase?: string | undefined;
  falsification?: string | undefined;
  tradePlan?: AiTradePlan | undefined;
  nextDay?: string | undefined;
  reason?: string | undefined;
  disagreement?: boolean | undefined;
  disagreementDetail?: AiDisagreementDetail | undefined;
  outcome?: AiStockOutcome | undefined;
} | null | undefined;

const fmtPrice = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value.toFixed(2) : null);

const signedOutcome = (label: string, value: number | null) =>
  typeof value !== "number" || !Number.isFinite(value) ? "" : `${label} ${value > 0 ? "+" : ""}${value.toFixed(1)}%`;

/**
 * AI 点评整行展示（1.6.47）：看点 / 风险 / 次日关注 / 多空对抗与证伪 / 多空分歧 / 后验收益放在股票行下面、横跨整张表，
 * 不再挤成三列被横向滚动截掉。
 */
export function AiCommentRow({ ai, colSpan, extra, selected, onOpen }: { ai: AiComment; colSpan: number; extra?: { label: string; text: ReactNode } | undefined; selected?: boolean; onOpen?: (() => void) | undefined }) {
  const blocks: Array<{ key: string; label: string; text: ReactNode; note?: string | undefined; tone?: string | undefined; wide?: boolean | undefined; isBlock?: boolean | undefined }> = [];
  if (extra) blocks.push({ key: "extra", label: extra.label, text: extra.text, tone: "muted" });
  if (ai?.fallback) blocks.push({ key: "pending", label: "AI 待补", text: "模型尚未返回点评", tone: "muted" });
  else if (ai) {
    const stopText = fmtPrice(ai.tradePlan?.stopPrice);
    const targetText = fmtPrice(ai.tradePlan?.targetPrice);
    const planParts = ai.tradePlan ? [
      ai.tradePlan.entryZone ? `关注 ${ai.tradePlan.entryZone}` : "",
      stopText ? `止损 ${stopText}` : "",
      targetText ? `目标 ${targetText}` : "",
      ai.tradePlan.rrText ? `赔率 ${ai.tradePlan.rrText}` : ""
    ].filter(Boolean) : [];
    blocks.push({
      key: "highlights",
      label: ai.role ? `看点 · ${ai.role}` : "看点",
      text: ai.highlights || "--",
      note: ai.reason ? `AI 调分：${ai.reason}` : undefined
    });
    blocks.push({ key: "risks", label: "风险", text: ai.risks || "--", tone: "risk" });
    blocks.push({
      key: "nextDay",
      label: "次日关注",
      text: ai.nextDay || "--",
      note: planParts.length ? `计划：${planParts.join(" · ")}` : undefined
    });
    if (ai.bullCase || ai.bearCase || ai.falsification) {
      blocks.push({
        key: "thesis",
        label: "多空对抗与证伪",
        wide: true,
        isBlock: true,
        text: (
          <div className="ai-debate-panel">
            <div className="ai-debate-sides">
              {ai.bullCase && <div className="ai-debate-side bull"><b>看多逻辑</b><span>{ai.bullCase}</span></div>}
              {ai.bearCase && <div className="ai-debate-side bear"><b>反方质疑</b><span>{ai.bearCase}</span></div>}
            </div>
            {ai.falsification && <div className="ai-debate-trigger">证伪条件：{ai.falsification}</div>}
          </div>
        )
      });
    }
    if (ai.disagreement && ai.disagreementDetail?.summary) {
      const detail = ai.disagreementDetail;
      const hasSides = Boolean(detail.highest?.model && detail.lowest?.model);
      blocks.push({
        key: "disagreement",
        label: `多空分歧（差${detail.spread}分）`,
        tone: "risk",
        wide: hasSides,
        isBlock: hasSides,
        text: hasSides ? (
          <div className="ai-debate-panel">
            <div className="ai-debate-sides">
              <div className="ai-debate-side bull">
                <b>看多 · {detail.highest.model} ({detail.highest.score}分{detail.highest.rating ? `/${detail.highest.rating}` : ""})</b>
                <span>{detail.highest.thesis || detail.highest.highlights}</span>
              </div>
              <div className="ai-debate-side bear">
                <b>谨慎 · {detail.lowest.model} ({detail.lowest.score}分{detail.lowest.rating ? `/${detail.lowest.rating}` : ""})</b>
                <span>{detail.lowest.thesis || detail.lowest.risks}</span>
              </div>
            </div>
            {detail.verificationPoint && <div className="ai-debate-trigger">{detail.verificationPoint}</div>}
          </div>
        ) : detail.summary
      });
    }
    if (ai.outcome) {
      const parts = [
        signedOutcome("T+1", ai.outcome.t1),
        signedOutcome("T+3", ai.outcome.t3),
        signedOutcome("T+5", ai.outcome.t5),
        typeof ai.outcome.maxDrawdownPct === "number" && Number.isFinite(ai.outcome.maxDrawdownPct)
          ? `5日最大回撤 ${ai.outcome.maxDrawdownPct.toFixed(1)}%${ai.outcome.stopHit ? "(触-7%止损)" : ""}`
          : ""
      ].filter(Boolean);
      if (parts.length) {
        blocks.push({ key: "outcome", label: "后验走势", text: parts.join(" · "), ...(ai.outcome.latestDate ? { note: `截至 ${ai.outcome.latestDate}` } : {}) });
      }
    }
  }
  if (!blocks.length) return null;
  return <tr className={`ai-comment-row${onOpen ? " clickable" : ""}${selected ? " selected" : ""}`} onClick={onOpen}>
    <td colSpan={colSpan}>
      <div className="ai-comment-grid">
        {blocks.map(block => <div key={block.key} className={`ai-comment-block${block.tone ? ` ${block.tone}` : ""}${block.wide ? " wide" : ""}`}>
          <b>{block.label}</b>
          {block.isBlock ? <div className="ai-comment-text">{block.text}</div> : <p>{block.text}</p>}
          {block.note && <small className="ai-reason">{block.note}</small>}
        </div>)}
      </div>
    </td>
  </tr>;
}
