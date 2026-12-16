import "../../styles/theme/notes.css";
import { Suspense, lazy, useState } from "react";
import { ArrowDownUp, BellRing, Bot, Check, Crosshair, Loader2, MessageSquareText, Star, X } from "lucide-react";
import { cnParts, cnTime, formatRemind, inTradingSession, isTradingDay, mentionedStockCodes, nextOpenPreMarketDay, type Note, type NoteCondition, type NoteStock } from "./notesModel";
import { openAgentConversation, stanceTone } from "../ai-agent/agentModel";
import { CockpitAddTrigger, useCockpitAdd } from "../../components/CockpitAddButton";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import type { NotesApi } from "./useNotes";

const LazyAgentMarkdown = lazy(() => import("../ai-agent/AnswerMarkdown").then(m => ({ default: m.AgentMarkdown })));

export const securityOf = (stock: NoteStock): Security => ({ code: stock.code, name: stock.name, secid: stock.secid, assetType: inferAssetType(stock.code) });

export function AiButton({ note, api, primary = false }: { note: Note; api: NotesApi; primary?: boolean }) {
  if (!window.stockApi?.ai?.agent) return null;
  const running = note.ai?.status === "running";
  return <button type="button" className={primary ? "secondary-btn" : "link-btn"} disabled={running} title="让 AI 读取实时行情，判断这件事现在该怎么做"
    onClick={() => void api.askAi(note.id)}>{running ? <Loader2 size={13} className="spin" /> : <Bot size={13} />}{running ? "AI 在看…" : note.ai ? "再问一次 AI" : "让 AI 看看"}</button>;
}

const AI_SETTINGS_ERROR_RE = /Key|密钥|鉴权|401|402|403|404|余额|模型|配置/i;

/** AI 的判断：结论、时间，正文默认收起一部分；可以去 AI 问股接着追问或查看个股。 */
export function AiResult({ note, api, now, compact = false, onOpenStock }: { note: Note; api: NotesApi; now: number; compact?: boolean; onOpenStock?: ((security: Security) => void) | undefined }) {
  const ai = note.ai!;
  const [open, setOpen] = useState(!compact);
  const tone = stanceTone((ai.stance || undefined) as AgentStance | undefined);
  const canContinue = ai.status !== "running" && !["pending", "none"].includes(ai.conversationId);
  const canJumpAi = typeof window !== "undefined" && typeof window.__aStockOpenSettings === "function";
  return <div className={`notes-ai ${ai.status}`} aria-label="AI 的看法">
    <div className="notes-ai-head">
      <Bot size={14} /><b>{ai.status === "running" ? "AI 正在读行情、想办法…" : ai.status === "error" ? "AI 没看成" : "AI 的看法"}</b>
      {ai.status === "done" && ai.stance && ai.stance !== "不适用" && <span className={`agent-stance ${tone}`}>{ai.stance}</span>}
      {ai.status !== "running" && <small>{ai.trigger === "auto" ? "到点自动 · " : ""}{formatRemind(ai.at, now)}</small>}
      <span className="notes-card-actions">
        {ai.status === "done" && <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "收起" : "展开"}</button>}
        {note.stock && onOpenStock && <button type="button" className="link-btn" onClick={() => onOpenStock(securityOf(note.stock!))}>看个股</button>}
        {canContinue && <button type="button" className="link-btn" onClick={() => openAgentConversation(ai.conversationId)}><MessageSquareText size={13} />去 AI 问股追问</button>}
        {ai.status !== "running" && !compact && <button type="button" className="link-btn" aria-label="清除 AI 的看法" onClick={() => api.clearAi(note.id)}><X size={13} /></button>}
      </span>
    </div>
    {ai.status === "error" && (
      <p className="notes-ai-error">
        {ai.answer}
        {canJumpAi && AI_SETTINGS_ERROR_RE.test(ai.answer) && (
          <> <button type="button" className="link-btn" onClick={() => window.__aStockOpenSettings?.("ai")}>前往 AI 设置</button></>
        )}
      </p>
    )}
    {ai.status === "done" && <div className={open ? "notes-ai-body" : "notes-ai-body clipped"}><Suspense fallback={<div>{ai.answer}</div>}><LazyAgentMarkdown text={ai.answer} /></Suspense></div>}
  </div>;
}

const stockTargetOf = (note: Note): Security | null => {
  if (note.stock) return securityOf(note.stock);
  const code = mentionedStockCodes(note.text, [])[0];
  if (!code) return null;
  const secid = inferSecid(code);
  return { code, name: code, secid, assetType: inferAssetType(code) };
};

const inLunchWindow = (ms: number): boolean => {
  const { date, minutes } = cnParts(ms);
  return isTradingDay(date) && minutes >= 11 * 60 + 30 && minutes < 13 * 60;
};

/** 结合当前北京时间交易时段生成浮窗延后选项，避免午休/尾盘点「1 小时后」落入休市盲区。 */
export function buildPopupSnoozeOptions(
  now = Date.now(),
  note?: Pick<Note, "sessionOnly"> | null
): Array<{ label: string; at: number }> {
  const { date, minutes } = cnParts(now);
  const tradingToday = isTradingDay(date);
  const inSessionNow = inTradingSession(now);
  const sessionOnly = Boolean(note?.sessionOnly);
  const plus10m = now + 600_000;
  const plus1h = now + 3600_000;
  const options: Array<{ label: string; at: number }> = [];

  const allowRelative = (targetMs: number) => {
    if (sessionOnly) return inTradingSession(targetMs);
    if (inSessionNow && inLunchWindow(targetMs)) return false;
    return true;
  };

  if (allowRelative(plus10m)) options.push({ label: "10 分钟后", at: plus10m });
  if (allowRelative(plus1h)) options.push({ label: "1 小时后", at: plus1h });

  const crossesIntoLunch = tradingToday && minutes < 12 * 60 + 55 && (
    minutes >= 11 * 60 + 20 || inLunchWindow(plus10m) || inLunchWindow(plus1h)
  );
  if (crossesIntoLunch) {
    options.push({ label: "午后开盘 13:00", at: cnTime(date, 13 * 60) });
  }
  if (tradingToday && minutes < 14 * 60 + 35) {
    options.push({ label: "今日尾盘 14:45", at: cnTime(date, 14 * 60 + 45) });
  }
  const preOpenDay = nextOpenPreMarketDay(now);
  options.push({
    label: preOpenDay === date ? "今日开盘前 09:15" : "下个交易日开盘前",
    at: cnTime(preOpenDay, 9 * 60 + 15)
  });
  return options;
}

/** 到点的提醒卡片：浮在右下角，在任何页面都会出现，处理完才消失。 */
export function NoteReminderStack({
  api,
  onOpenNotes,
  onOpenStock,
  onAddMonitor,
  onAddToT,
  onAddFavorite,
  favoriteCodes
}: {
  api: NotesApi;
  onOpenNotes: () => void;
  onOpenStock: (security: Security) => void;
  onAddMonitor?: ((stock: Security, condition?: NoteCondition | null) => void) | undefined;
  onAddToT?: ((stock: Security) => void) | undefined;
  onAddFavorite?: ((stock: Security) => void) | undefined;
  favoriteCodes?: ReadonlySet<string> | undefined;
}) {
  const notes = api.popupNotes;
  const cockpit = useCockpitAdd(undefined, notes.length > 0);
  if (!notes.length) return null;
  const now = Date.now();
  return <>
    <aside className="notes-popup-stack" aria-label="随心记提醒" role="alert">
      {notes.length > 1 && <div className="notes-popup-head"><BellRing size={14} />{notes.length} 条提醒<button type="button" className="link-btn" onClick={() => api.dismiss()}>全部收起</button></div>}
      {notes.map(({ note, kind }) => {
        const snoozeOptions = buildPopupSnoozeOptions(now, note);
        const byCondition = kind === "condition" && Boolean(note.conditionHit);
        const displayRemindAt = note.lastFiredAt || note.firedFor || note.remindAt;
        const targetStock = stockTargetOf(note);
        const isFav = targetStock ? Boolean(favoriteCodes?.has(targetStock.code)) : false;
        return <div key={note.id} className="notes-popup">
          <div className="notes-popup-top">{byCondition ? <Crosshair size={15} /> : <BellRing size={15} />}<b>{byCondition ? "价格条件到了" : "随心记提醒"}</b>
            <small>{byCondition ? formatRemind(note.conditionHit!.at) : displayRemindAt ? formatRemind(displayRemindAt) : ""}</small>
            <button type="button" className="icon-btn" aria-label="收起这条提醒" onClick={() => api.dismiss(note.id)}><X size={14} /></button></div>
          {byCondition && <p className="notes-popup-detail">{note.conditionHit!.detail}</p>}
          <p>{note.text}</p>
          {note.ai && <AiResult note={note} api={api} now={now} compact onOpenStock={onOpenStock} />}
          <div className="notes-popup-actions">
            {note.repeat === "none" || byCondition ? <>
              <button type="button" className="primary-btn" onClick={() => api.update(note.id, { done: true })}><Check size={14} />完成</button>
              {byCondition && (
                <button type="button" className="secondary-btn" title="重置本次触发状态，继续在盘中盯这个价格条件" onClick={() => api.rearm(note.id)}>
                  <Crosshair size={13} />重新盯
                </button>
              )}
              {snoozeOptions.map(opt => (
                <button key={opt.label} type="button" className="secondary-btn" onClick={() => api.later(note.id, opt.at)}>
                  {opt.label}
                </button>
              ))}
            </> : <button type="button" className="primary-btn" onClick={() => api.dismiss(note.id)}><Check size={14} />知道了（{note.remindAt ? `下次 ${formatRemind(note.remindAt)}` : "不再重复"}）</button>}
            {!note.ai && <AiButton note={note} api={api} primary />}
            {targetStock && (
              <>
                <CockpitAddTrigger
                  security={{ code: targetStock.code, name: targetStock.name, secid: targetStock.secid, assetType: targetStock.assetType }}
                  source="随心记提醒"
                  defaultNote={note.text.slice(0, 120)}
                  className="link-btn"
                  planned={cockpit.plannedCodes.has(targetStock.code)}
                  onOpen={cockpit.open}
                />
                {onAddMonitor && note.condition && (
                  <button type="button" className="link-btn" onClick={() => onAddMonitor(targetStock, note.condition)}>
                    <Crosshair size={13} />同步盯盘
                  </button>
                )}
                {onAddToT && (
                  <button type="button" className="link-btn" onClick={() => onAddToT(targetStock)}>
                    <ArrowDownUp size={13} />加入做T
                  </button>
                )}
                {onAddFavorite && !isFav && (
                  <button type="button" className="link-btn" onClick={() => onAddFavorite(targetStock)}>
                    <Star size={13} />加自选
                  </button>
                )}
                <button type="button" className="link-btn" onClick={() => { onOpenStock(targetStock); api.dismiss(note.id); }}>看 {targetStock.name}</button>
              </>
            )}
            <button type="button" className="link-btn" onClick={() => { onOpenNotes(); api.dismiss(note.id); }}>打开随心记</button>
          </div>
        </div>;
      })}
    </aside>
    {cockpit.modal}
  </>;
}
