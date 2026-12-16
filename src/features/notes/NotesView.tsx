import "../../styles/theme/notes.css";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AlarmClock, ArrowDownUp, BellRing, Bot, CandlestickChart, Check, CircleAlert, Clock3, Crosshair, Loader2, NotebookPen, Pencil, Repeat2, RotateCcw, Search, Sparkles, Star, Trash2, Volume2, VolumeX, X } from "lucide-react";
import {
  MAX_INTERVAL_MINUTES, REPEAT_LABELS, cnParts, inTradingSession, isIntradayText, cnTime, describeCondition, formatRemind, inspectReminder, isAwaiting, mentionedStockCodes, nextTradingDay, normalizeCondition, normalizeIntervalMinutes, parseConditions, parseNoteClock, presetTimes, repeatLabel, sortNotes,
  tradingDayOnOrAfter, type Note, type NoteCondition, type NoteRepeat, type NoteStock
} from "./notesModel";
import { aiErrorMessage } from "../strategy-selection/aiSelectionModel";
import type { NotesApi } from "./useNotes";
import { AiButton, AiResult, NoteReminderStack, buildPopupSnoozeOptions, securityOf } from "./NoteReminderStack";
import { CockpitAddTrigger, useCockpitAdd } from "../../components/CockpitAddButton";
import type { QuickPlanTarget } from "../../components/QuickPlanModal";
import { inferSecid } from "../../domain/securityIdentifiers";
import { ConfirmDialog, type ConfirmDialogRequest } from "../../components/terminal/ConfirmDialog";
import { userErrorText } from "../../userErrorText";
import { startVisibleInterval } from "../../visiblePolling";
import { STOCK_MONITOR_STORAGE_KEY, STOCK_MONITORS_UPDATED_EVENT, loadMonitors } from "../../useStockMonitors";

export { NoteReminderStack };

type Filter = "active" | "awaiting" | "scheduled" | "plain" | "done" | "all";
const FILTERS: Array<[Filter, string]> = [["active", "进行中"], ["awaiting", "到点待处理"], ["scheduled", "待提醒"], ["plain", "随手记"], ["done", "已完成"], ["all", "全部"]];
const toLocalInput = (ms: number) => { const { date, minutes } = cnParts(ms); return `${date}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`; };
const fromLocalInput = parseNoteClock;
const stateOf = (note: Note) => note.done ? "done" : isAwaiting(note) ? "awaiting" : note.remindAt || (note.condition && note.stock) ? "scheduled" : "plain";
const secidOf = inferSecid;

/** 稍后提醒的几个常用选项（与弹窗延后规则同步，自动感知盘前 09:15、午休 13:00 与尾盘 14:45）。 */
export function laterOptions(now = Date.now(), note?: Pick<Note, "sessionOnly"> | null) {
  const base = buildPopupSnoozeOptions(now, note);
  const next = nextTradingDay(cnParts(now).date);
  return [
    ...base,
    { label: "下个交易日尾盘", at: cnTime(next, 14 * 60 + 45) }
  ];
}

export default function NotesView({
  api,
  onOpenStock,
  holdings = [],
  watchlist = [],
  onAddMonitor,
  onAddToT,
  onAddFavorite,
  favoriteCodes
}: {
  api: NotesApi;
  onOpenStock: (security: Security) => void;
  holdings?: readonly Pick<NoteStock, "code" | "name">[];
  watchlist?: readonly Pick<NoteStock, "code" | "name">[];
  onAddMonitor?: ((stock: Security, condition?: NoteCondition | null) => void) | undefined;
  onAddToT?: ((stock: Security) => void) | undefined;
  onAddFavorite?: ((stock: Security) => void) | undefined;
  favoriteCodes?: ReadonlySet<string> | undefined;
}) {
  const { store } = api;
  const cockpit = useCockpitAdd();
  const [filter, setFilter] = useState<Filter>("active");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [tick, setTick] = useState(Date.now());
  const [monitoredCodes, setMonitoredCodes] = useState<Set<string>>(() => {
    try {
      const configs = loadMonitors().configs || {};
      return new Set(Object.entries(configs).filter(([, cfg]) => cfg?.enabled).map(([c]) => c));
    } catch {
      return new Set();
    }
  });
  const [confirm, setConfirm] = useState<{ request: ConfirmDialogRequest; run: () => void } | null>(null);
  const ask = (request: ConfirmDialogRequest, run: () => void) => setConfirm({ request, run });
  useEffect(() => startVisibleInterval(() => setTick(Date.now()), 30_000, { resumeOnVisible: true }), []);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const syncMonitors = (event?: Event) => {
      if (event && "key" in event && (event as StorageEvent).key !== null && (event as StorageEvent).key !== STOCK_MONITOR_STORAGE_KEY) return;
      try {
        const configs = loadMonitors().configs || {};
        setMonitoredCodes(new Set(Object.entries(configs).filter(([, cfg]) => cfg?.enabled).map(([c]) => c)));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("storage", syncMonitors);
    window.addEventListener(STOCK_MONITORS_UPDATED_EVENT, syncMonitors);
    return () => {
      window.removeEventListener("storage", syncMonitors);
      window.removeEventListener(STOCK_MONITORS_UPDATED_EVENT, syncMonitors);
    };
  }, []);

  const counts = useMemo(() => {
    const result: Record<Filter, number> = { active: 0, awaiting: 0, scheduled: 0, plain: 0, done: 0, all: store.notes.length };
    for (const note of store.notes) { const state = stateOf(note); result[state] += 1; if (state !== "done") result.active += 1; }
    return result;
  }, [store.notes]);
  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    return sortNotes(store.notes).filter(note => {
      const state = stateOf(note);
      if (filter === "active" ? state === "done" : filter !== "all" && state !== filter) return false;
      return !text || note.text.toLowerCase().includes(text) || Boolean(note.stock && (note.stock.code.includes(text) || note.stock.name.toLowerCase().includes(text)));
    });
  }, [store.notes, filter, query]);

  return <div className="notes-view">
    <header className="panel notes-head">
      <div className="notes-title">
        <h2><NotebookPen size={18} />随心记</h2>
        <p>写一句话，自动识别提醒时间、重复和价格条件。保存前可核对，复杂内容可用 AI 整理。笔记保存在本机。</p>
        <WatchStatus api={api} />
      </div>
      <div className="notes-actions">
        <button type="button" className="secondary-btn" aria-pressed={store.voice} onClick={() => api.setVoice(!store.voice)}>{store.voice ? <Volume2 size={15} /> : <VolumeX size={15} />}{store.voice ? "语音播报开" : "语音播报关"}</button>
        <button type="button" className="secondary-btn" aria-pressed={store.systemNotify} onClick={() => api.setSystemNotify(!store.systemNotify)}><BellRing size={15} />{store.systemNotify ? "系统通知开" : "系统通知关"}</button>
        <button type="button" className="secondary-btn" aria-pressed={store.aiAuto} title="关联了股票的提醒到点（或价格条件触发）时，自动让 AI 结合实时行情先看一遍；会消耗 AI 额度"
          onClick={() => api.setAiAuto(!store.aiAuto)}><Bot size={15} />{store.aiAuto ? "到点自动让 AI 先看：开" : "到点自动让 AI 先看：关"}</button>
      </div>
      {api.saveError && <p className="notes-warn" role="alert"><CircleAlert size={14} />本地保存失败，刚才的修改可能没存上</p>}
    </header>

    <Composer
      api={api}
      now={tick}
      holdings={holdings}
      onAddMonitor={onAddMonitor}
      knownStocks={[...holdings, ...watchlist, ...store.notes.flatMap(note => note.stock ? [note.stock] : [])]}
    />

    <section className="panel notes-list-panel" aria-label="随心记列表">
      <div className="notes-toolbar">
        <div className="notes-filters" role="tablist" aria-label="筛选">
          {FILTERS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? "active" : ""} onClick={() => setFilter(id)}>
            {label}<em>{counts[id]}</em>
          </button>)}
        </div>
        <label className="notes-search"><Search size={14} /><input value={query} placeholder="搜索内容或股票" aria-label="搜索随心记" onChange={event => setQuery(event.target.value)} /></label>
        {counts.awaiting > 0 && filter === "awaiting" && (
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              for (const item of store.notes) {
                if (stateOf(item) === "awaiting") api.update(item.id, { done: true });
              }
            }}
          >
            <Check size={13} />全部标为已完成
          </button>
        )}
        {counts.done > 0 && filter === "done" && <button type="button" className="link-btn danger" onClick={() => ask({ title: `删除全部 ${counts.done} 条已完成的记录？`, message: "删除后不能恢复。", confirmLabel: "删除", tone: "danger" }, api.clearDone)}>清空已完成</button>}
      </div>
      {!visible.length ? <div className="notes-empty">
        <NotebookPen size={26} />
        <b>{store.notes.length ? "这里没有记录" : "还没有记录"}</b>
        <p>{store.notes.length ? "换个筛选看看。" : "在上面输入框写下你的想法，回车或点「记下来」。"}</p>
      </div> : <ul className="notes-list">
        {visible.map(note => editing === note.id
          ? <li key={note.id}><NoteEditor note={note} now={tick} knownStocks={[...holdings, ...watchlist]} onCancel={() => setEditing(null)} onSave={patch => { api.update(note.id, patch); setEditing(null); }} /></li>
          : <li key={note.id}><NoteCard note={note} now={tick} api={api} knownStocks={[...holdings, ...watchlist]} onEdit={() => setEditing(note.id)} onOpenStock={onOpenStock}
            onAddMonitor={onAddMonitor} onAddToT={onAddToT} onAddFavorite={onAddFavorite} favoriteCodes={favoriteCodes}
            monitoredCodes={monitoredCodes}
            plannedCodes={cockpit.plannedCodes} onOpenPlan={cockpit.open}
            onDelete={() => ask({ title: "删除这条记录？", message: note.text.slice(0, 80), confirmLabel: "删除", tone: "danger" }, () => api.remove(note.id))} /></li>)}
      </ul>}
    </section>
    {cockpit.modal}
    <ConfirmDialog request={confirm?.request || null} onResolve={confirmed => { const run = confirm?.run; setConfirm(null); if (confirmed) run?.(); }} />
  </div>;
}

function useStockLookup(code: string | null, knownName?: string) {
  const [stock, setStock] = useState<NoteStock | null>(null);
  useEffect(() => {
    if (!code) { setStock(null); return; }
    if (knownName && knownName !== code) {
      setStock({ code, name: knownName, secid: secidOf(code) });
      return;
    }
    let cancelled = false;
    setStock({ code, name: code, secid: secidOf(code) });
    void window.stockApi?.search?.(code).then(rows => {
      const hit = (rows || []).find(row => row.code === code);
      if (!cancelled && hit) setStock({ code, name: hit.name || code, secid: hit.secid || secidOf(code) });
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [code, knownName]);
  if (!code) return null;
  if (knownName && knownName !== code) return { code, name: knownName, secid: secidOf(code) };
  return stock?.code === code ? stock : { code, name: code, secid: secidOf(code) };
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
/** 发给「AI 整理」的当前时间和接下来的交易日。 */
function aiClock(now: number) {
  const { date, minutes, weekday } = cnParts(now);
  const days: string[] = [];
  let day = tradingDayOnOrAfter(date);
  for (let i = 0; i < 10; i += 1) { days.push(day); day = nextTradingDay(day); }
  return { now: `${date} ${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")} ${WEEKDAYS[weekday]}`, tradingDays: days };
}
const errorText = (reason: unknown) => aiErrorMessage(reason).replace(/^\[[A-Z_]+\]\s*/, "").replace(/（可重试）$/, "");
const AI_SETTINGS_ERROR_RE = /Key|密钥|鉴权|401|402|403|404|余额|模型|配置/i;

function RepeatFields({ repeat, interval, onRepeat, onInterval }: {
  repeat: NoteRepeat;
  interval: string;
  onRepeat: (value: NoteRepeat) => void;
  onInterval: (value: string) => void;
}) {
  return <>
    <label className="notes-repeat"><Repeat2 size={14} />
      <select value={repeat} aria-label="重复" onChange={event => onRepeat(event.target.value as NoteRepeat)}>
        {(Object.keys(REPEAT_LABELS) as NoteRepeat[]).map(key => <option key={key} value={key}>{REPEAT_LABELS[key]}</option>)}
      </select>
    </label>
    {repeat === "interval" && <label className="notes-repeat">
      <input type="number" min="1" max={MAX_INTERVAL_MINUTES} step="1" value={interval} aria-label="重复间隔（分钟）"
        onChange={event => onInterval(event.target.value)} />分钟
    </label>}
  </>;
}

/** 「只在盘中提醒」开关：交易日 9:30–11:30、13:00–15:00 以外到点的提醒顺延到下一个盘中时点。 */
function SessionOnlyToggle({ checked, auto, onChange }: { checked: boolean; auto?: boolean; onChange: (value: boolean) => void }) {
  return <label className="notes-repeat notes-session-toggle" title="交易日 9:30–11:30、13:00–15:00 以外到点的提醒不弹窗、不出声，顺延到下一个盘中时点；按分钟重复的在休市和午休时自动暂停">
    <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
    <CandlestickChart size={13} />只在盘中提醒{auto && checked ? <small>（识别到盘中相关的词）</small> : null}
  </label>;
}

/** 确认当前草稿推导出的提醒，手选时间和重复规则优先。 */
function Composer({ api, now, holdings = [], onAddMonitor, knownStocks }: {
  api: NotesApi;
  now: number;
  holdings?: readonly Pick<NoteStock, "code" | "name">[];
  onAddMonitor?: ((stock: Security, condition?: NoteCondition | null) => void) | undefined;
  knownStocks: readonly Pick<NoteStock, "code" | "name">[];
}) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState("auto");
  const [custom, setCustom] = useState("");
  const [preset, setPreset] = useState<ReturnType<typeof presetTimes>[number] | null>(null);
  const [repeatOverride, setRepeatOverride] = useState<NoteRepeat | null>(null);
  const [intervalOverride, setIntervalOverride] = useState<string | null>(null);
  const [stockChoice, setStockChoice] = useState<string | null>(null);
  const [conditionChoice, setConditionChoice] = useState<number | null>(null);
  const [sessionOverride, setSessionOverride] = useState<{ value: boolean; source: "user" | "ai" } | null>(null);
  const [alsoSyncMonitor, setAlsoSyncMonitor] = useState(false);
  const [message, setMessage] = useState("");
  const [ai, setAi] = useState<{
    code: string | null; condition: NoteCondition | null; note: string; undo: () => void;
    intervalMinutes?: number | undefined;
  } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const draftRevision = useRef(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const interpreted = useMemo(() => inspectReminder(text, now), [text, now]);
  const parsed = interpreted && "at" in interpreted ? interpreted : null;
  const timeProblem = mode === "auto" && interpreted && "problem" in interpreted ? interpreted.problem : "";
  const presets = useMemo(() => presetTimes(now), [now]);
  const codes = ai ? ai.code ? [ai.code] : [] : mentionedStockCodes(text, knownStocks);
  const code = stockChoice ?? (codes.length === 1 ? codes[0]! : "");
  const knownName = knownStocks.find(item => item.code === code && item.name !== code)?.name;
  const linkedStock = useStockLookup(code || null, knownName);
  const localConditions = useMemo(() => parseConditions(text), [text]);
  const conditions = ai ? ai.condition ? [ai.condition] : [] : localConditions;
  const condition = linkedStock ? conditions[conditionChoice ?? (conditions.length === 1 ? 0 : -1)] ?? null : null;
  const stockUnclear = codes.length > 1 && stockChoice === null;
  const conditionUnclear = Boolean(linkedStock && conditions.length > 1 && conditionChoice === null);
  const canAi = Boolean(window.stockApi?.ai?.parseNote);

  const detectedInterval = ai?.intervalMinutes ?? parsed?.intervalMinutes;
  const repeat = repeatOverride ?? (mode === "auto" ? detectedInterval ? "interval" : parsed?.repeat : null) ?? "none";
  const interval = intervalOverride ?? String(detectedInterval ?? 15);
  const intervalMinutes = repeat === "interval" ? normalizeIntervalMinutes(Number(interval)) : null;
  const badInterval = repeat === "interval" && intervalMinutes === null;
  const autoAt = detectedInterval ? now + (intervalMinutes ?? detectedInterval) * 60_000 : parsed?.at ?? null;
  const remindAt = mode === "auto" ? autoAt : mode === "custom" ? fromLocalInput(custom) : preset?.at ?? null;
  const past = remindAt !== null && remindAt <= Date.now();
  const autoSession = isIntradayText(text) && !(repeat !== "interval" && remindAt !== null && !inTradingSession(remindAt));
  const sessionOnly = sessionOverride?.value ?? autoSession;
  const plan = [
    remindAt === null ? "" : `${formatRemind(new Date(remindAt).toISOString(), now)}${repeat !== "none" ? `（${repeatLabel(repeat, intervalMinutes)}）` : ""} 提醒${sessionOnly ? "（只在盘中）" : ""}`,
    condition ? `盘中${describeCondition(condition)}时提醒` : ""
  ].filter(Boolean);
  const changeDraft = () => { draftRevision.current += 1; setMessage(""); };
  const save = () => {
    if (!text.trim()) return;
    if (timeProblem || past || (mode === "custom" && remindAt === null) || (remindAt !== null && badInterval)) {
      setMessage(timeProblem || (badInterval ? "请填写有效的重复间隔" : past ? "提醒时间已经过了，换一个时间" : "请填写有效的自选提醒时间"));
      return;
    }
    if (stockUnclear || conditionUnclear) {
      setMessage(stockUnclear ? "请先选这条记录关联的股票" : "请先选这条记录要盯的价格条件");
      return;
    }
    const firstAt = mode === "auto" && detectedInterval
      ? Date.now() + (intervalMinutes ?? detectedInterval) * 60_000
      : remindAt;
    const error = api.add({ text, remindAt: firstAt, repeat: firstAt ? repeat : "none", intervalMinutes, stock: linkedStock, condition, sessionOnly });
    if (error) { setMessage(error); return; }
    if (alsoSyncMonitor && onAddMonitor && linkedStock && condition) {
      onAddMonitor(securityOf(linkedStock), condition);
    }
    changeDraft();
    setText(""); setMode("auto"); setCustom(""); setPreset(null); setRepeatOverride(null); setIntervalOverride(null);
    setStockChoice(null); setConditionChoice(null); setAi(null); setSessionOverride(null); setAlsoSyncMonitor(false);
    const savedPlan = firstAt === null ? plan : [
      `${formatRemind(new Date(firstAt).toISOString(), now)}${repeat !== "none" ? `（${repeatLabel(repeat, intervalMinutes)}）` : ""} 提醒${sessionOnly ? "（只在盘中）" : ""}`,
      ...plan.slice(1)
    ];
    setMessage(savedPlan.length ? `已记下，将${savedPlan.join("；")}` : "已记下");
    inputRef.current?.focus();
  };
  const tidy = async () => {
    const parse = window.stockApi?.ai?.parseNote;
    if (!parse || !text.trim() || aiBusy) return;
    if (codes.length > 1 || localConditions.length > 1) {
      setMessage("这段话含多个股票或条件，建议拆成多条记录，或直接选择本条要盯的对象");
      return;
    }
    const revision = draftRevision.current;
    const undo = ai?.undo ?? (() => {
      setText(text); setMode(mode); setCustom(custom); setPreset(preset); setRepeatOverride(repeatOverride); setIntervalOverride(intervalOverride);
      setStockChoice(stockChoice); setConditionChoice(conditionChoice); setSessionOverride(sessionOverride);
    });
    setAiBusy(true); setMessage("");
    try {
      const result = await parse({ text, ...aiClock(Date.now()) });
      if (draftRevision.current !== revision) return;
      // AI 可以整理文字或识别股票，用户已经选定的时间和分钟循环沿用本地规则。
      if (result.text && !timeProblem) setText(result.text);
      const keepSchedule = mode !== "auto" || Boolean(detectedInterval) || Boolean(timeProblem);
      const at = !keepSchedule && result.when ? parseNoteClock(result.when) : null;
      if (!keepSchedule && result.when) {
        setMode("custom");
        setCustom(at === null ? "" : toLocalInput(at));
        setRepeatOverride(result.repeat);
      }
      setStockChoice(null); setConditionChoice(null);
      if (typeof result.sessionOnly === "boolean") setSessionOverride({ value: result.sessionOnly, source: "ai" });
      setAi({ code: result.code, condition: normalizeCondition(result.condition), note: result.note, undo, intervalMinutes: detectedInterval });
      setMessage(!keepSchedule && result.when && (at === null || at <= Date.now())
        ? "AI 建议的时间无效或已过，请核对提醒时间"
        : "AI 整理好了，确认没问题再点「记下来」");
    } catch (reason) {
      if (draftRevision.current === revision) setMessage(`AI 整理失败：${errorText(reason)}`);
    } finally { setAiBusy(false); }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      save();
    }
  };
  useEffect(() => { if (!message) return; const timer = window.setTimeout(() => setMessage(""), 6000); return () => window.clearTimeout(timer); }, [message]);

  const insertQuickSnippet = (snippet: string) => {
    changeDraft();
    if (ai) setAi(null);
    setText(prev => {
      const trimmed = prev.trim();
      if (!trimmed) return snippet;
      if (trimmed.includes(snippet.trim())) return prev;
      return `${trimmed} ${snippet}`.trim();
    });
    inputRef.current?.focus();
  };

  return <section className="panel notes-composer" aria-label="记一条">
    <div className="notes-quick-picks" aria-label="随心记快捷点选">
      {holdings.length > 0 && (
        <>
          <span className="notes-quick-picks-label">持仓速关联：</span>
          {holdings.slice(0, 8).map(h => (
            <button
              key={h.code}
              type="button"
              className={`notes-quick-pill${code === h.code ? " active" : ""}`}
              onClick={() => insertQuickSnippet(`${h.name && h.name !== h.code ? `${h.name} ` : ""}${h.code} `)}
            >
              {h.name || h.code}
            </button>
          ))}
        </>
      )}
      <span className="notes-quick-picks-label">常用模板：</span>
      <button type="button" className="notes-quick-pill" onClick={() => insertQuickSnippet("下个交易日集合竞价核对承接与量比")}>明日竞价核对</button>
      <button type="button" className="notes-quick-pill" onClick={() => insertQuickSnippet("今天 14:45 尾盘核对去留与仓位")}>尾盘 14:45 决断</button>
      <button type="button" className="notes-quick-pill" onClick={() => insertQuickSnippet("今天收盘后复盘交易得失与次日计划")}>盘后复盘总结</button>
    </div>
    <textarea ref={inputRef} value={text} rows={3} maxLength={2000} aria-label="随心记内容"
      placeholder="例如：每个交易日开盘前半小时看 600519，或 002594 跌破 280 时提醒我（回车保存，Shift+回车换行）"
      onChange={event => {
        const nextText = event.target.value;
        changeDraft();
        if (ai) setAi(null);
        setText(nextText);
        setSessionOverride(current => current?.source === "ai" ? null : current);
        setStockChoice(current => current && mentionedStockCodes(nextText, knownStocks).includes(current) ? current : null);
        setConditionChoice(null);
      }} onKeyDown={onKeyDown} />
    <div className="notes-remind-row">
      <span className="notes-remind-label"><AlarmClock size={14} />提醒</span>
      <div className="notes-chips" role="radiogroup" aria-label="提醒时间">
        <button type="button" role="radio" aria-checked={mode === "auto"} className={mode === "auto" ? "active" : ""} onClick={() => { changeDraft(); setMode("auto"); setPreset(null); setRepeatOverride(null); setIntervalOverride(null); }}>
          {autoAt !== null ? `识别到：${formatRemind(new Date(autoAt).toISOString(), now)}` : "自动识别"}
        </button>
        <button type="button" role="radio" aria-checked={mode === "none"} className={mode === "none" ? "active" : ""} onClick={() => { changeDraft(); setMode("none"); setPreset(null); }}>不按时间提醒</button>
        {(preset && !presets.some(item => item.id === preset.id) ? [...presets, preset] : presets).map(item => <button key={item.id} type="button" role="radio" aria-checked={mode === item.id} className={mode === item.id ? "active" : ""} onClick={() => { changeDraft(); setMode(item.id); setPreset(item); }}>{item.label}</button>)}
        <button type="button" role="radio" aria-checked={mode === "custom"} className={mode === "custom" ? "active" : ""} onClick={() => { changeDraft(); setPreset(null); setMode("custom"); if (!custom) setCustom(toLocalInput(Date.now() + 3600_000)); }}>自选时间</button>
        {mode === "custom" && <input type="datetime-local" value={custom} aria-label="自选提醒时间（北京时间）" onChange={event => { changeDraft(); setCustom(event.target.value); }} />}
      </div>
    </div>
    <div className="notes-composer-foot">
      {remindAt !== null && <RepeatFields repeat={repeat} interval={interval}
        onRepeat={value => { changeDraft(); setRepeatOverride(value); }}
        onInterval={value => { changeDraft(); setIntervalOverride(value); }} />}
      {remindAt !== null && badInterval && <span className="notes-warn">重复间隔须为 1 至 {MAX_INTERVAL_MINUTES} 分钟</span>}
      {remindAt !== null && <SessionOnlyToggle checked={sessionOnly} auto={sessionOverride === null && autoSession} onChange={value => { changeDraft(); setSessionOverride({ value, source: "user" }); }} />}
      {codes.length > 1 ? <label className="notes-repeat">关联股票
        <select aria-label="关联股票" value={stockChoice ?? "choose"} onChange={event => { changeDraft(); setStockChoice(event.target.value === "choose" ? null : event.target.value); setConditionChoice(null); }}>
          <option value="choose">请选择股票</option>
          {codes.map(item => <option key={item} value={item}>{knownStocks.find(stock => stock.code === item && stock.name !== item)?.name || ""} {item}</option>)}
          <option value="">不关联</option>
        </select>
      </label> : linkedStock && <span className="notes-stock-chip">关联 {linkedStock.name}{linkedStock.name !== linkedStock.code ? ` ${linkedStock.code}` : ""}
        <button type="button" aria-label="不关联这只股票" onClick={() => { changeDraft(); setStockChoice(""); }}><X size={12} /></button></span>}
      {linkedStock && conditions.length > 1 ? <label className="notes-repeat">盯盘条件
        <select aria-label="盯盘条件" value={conditionChoice ?? -1} onChange={event => { changeDraft(); setConditionChoice(Number(event.target.value) === -1 ? null : Number(event.target.value)); }}>
          <option value={-1}>请选择一项</option>
          {conditions.map((item, index) => <option key={describeCondition(item)} value={index}>{describeCondition(item)}</option>)}
          <option value={-2}>不盯盘</option>
        </select>
      </label> : condition && <>
        <span className="notes-stock-chip notes-condition-chip"><Crosshair size={12} />盯盘：{describeCondition(condition)}
          <button type="button" aria-label="不盯这个价格条件" onClick={() => { changeDraft(); setConditionChoice(-2); }}><X size={12} /></button></span>
        {onAddMonitor && linkedStock && (
          <label className="notes-repeat" title="除随心记一次性价格提醒外，同时写入个股条件盯盘持续巡检">
            <input type="checkbox" checked={alsoSyncMonitor} onChange={e => setAlsoSyncMonitor(e.target.checked)} />
            同步到个股盯盘
          </label>
        )}
      </>}
      {!linkedStock && conditions.length > 0 && stockChoice === null && !stockUnclear && <span className="notes-hint">关联股票后才能盯价格</span>}
      {Boolean(timeProblem || past || stockUnclear || conditionUnclear || (mode === "custom" && remindAt === null)) && <span className="notes-warn"><CircleAlert size={13} />
        {timeProblem || (past ? "这个时间已经过了" : stockUnclear ? "识别到多只股票，请选择一只" : conditionUnclear ? "识别到多个价格条件，请选择一项" : "请填写有效的自选提醒时间")}</span>}
      <span className="notes-hint" role="status">{message ? `${message}${ai && plan.length ? `｜将${plan.join("；")}` : ""}` : plan.length ? `将${plan.join("；")}` : timeProblem || stockUnclear || conditionUnclear ? "提醒设置待确认" : "只记录，不提醒"}{!message && ai?.note ? `｜AI：${ai.note}` : ""}</span>
      {message && AI_SETTINGS_ERROR_RE.test(message) && typeof window !== "undefined" && typeof window.__aStockOpenSettings === "function" && (
        <button type="button" className="link-btn" onClick={() => window.__aStockOpenSettings?.("ai")}>前往 AI 设置</button>
      )}
      {ai && <button type="button" className="link-btn" onClick={() => { changeDraft(); ai.undo(); setAi(null); setMessage("已恢复原文和提醒设置"); }}>撤销 AI 整理</button>}
      {canAi && <button type="button" className="secondary-btn" disabled={!text.trim() || aiBusy} title="让 AI 识别时间、股票和价格条件，并整理成一句待办" onClick={() => void tidy()}>
        {aiBusy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}{aiBusy ? "AI 整理中…" : "AI 整理"}</button>}
      <button type="button" className="primary-btn" disabled={!text.trim() || Boolean(timeProblem || past || stockUnclear || conditionUnclear || (mode === "custom" && remindAt === null) || (remindAt !== null && badInterval))} onClick={save}>记下来</button>
    </div>
  </section>;
}

/** 价格条件在主进程盯：显示在盯几个、现在是不是交易时段。 */
function WatchStatus({ api }: { api: NotesApi }) {
  const count = api.store.notes.filter(note => !note.done && note.condition && note.stock && !note.conditionHit).length;
  if (!count) return null;
  const activeCount = Math.min(30, count);
  const capHint = count > 30 ? `（共 ${count} 个，主进程优先盯前 30 个）` : "";
  return <p className="notes-watch-status" role="status"><Crosshair size={13} />
    {api.watch.session ? `盘中盯着 ${activeCount} 个价格条件${capHint}，每 15 秒看一次报价` : `${activeCount} 个价格条件${capHint}：现在不是交易时段，开盘后（9:30–11:30、13:00–15:00）自动盯`}
    {api.watch.error && <span className="notes-warn">报价暂时取不到：{userErrorText(api.watch.error, "行情连接异常")}</span>}</p>;
}

function NoteCard({
  note,
  now,
  api,
  knownStocks,
  onEdit,
  onDelete,
  onOpenStock,
  onAddMonitor,
  onAddToT,
  onAddFavorite,
  favoriteCodes,
  monitoredCodes,
  plannedCodes,
  onOpenPlan
}: {
  note: Note;
  now: number;
  api: NotesApi;
  knownStocks: readonly Pick<NoteStock, "code" | "name">[];
  onEdit: () => void;
  onDelete: () => void;
  onOpenStock: (security: Security) => void;
  onAddMonitor?: ((stock: Security, condition?: NoteCondition | null) => void) | undefined;
  onAddToT?: ((stock: Security) => void) | undefined;
  onAddFavorite?: ((stock: Security) => void) | undefined;
  favoriteCodes?: ReadonlySet<string> | undefined;
  monitoredCodes?: ReadonlySet<string> | undefined;
  plannedCodes?: ReadonlySet<string> | undefined;
  onOpenPlan?: ((target: QuickPlanTarget) => void) | undefined;
}) {
  const state = stateOf(note);
  const [later, setLater] = useState(false);
  const laterRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!later || typeof document === "undefined" || typeof document.addEventListener !== "function") return undefined;
    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      if (laterRef.current && event.target instanceof Node && !laterRef.current.contains(event.target)) {
        setLater(false);
      }
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setLater(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [later]);
  const timeFired = Boolean(note.remindAt && note.firedFor === note.remindAt);
  const mentionedCode = !note.stock ? mentionedStockCodes(note.text, knownStocks)[0] : undefined;
  const known = mentionedCode ? knownStocks.find(item => item.code === mentionedCode) : undefined;
  const actionStock: Security | null = note.stock
    ? securityOf(note.stock)
    : mentionedCode
      ? { code: mentionedCode, name: known?.name || mentionedCode, secid: secidOf(mentionedCode), assetType: /^(?:5\d{5}|15\d{4}|16\d{4}|18[04]\d{3})$/.test(mentionedCode) ? "etf" : /^(?:11[0138]|12[35678])\d{3}$/.test(mentionedCode) ? "convertibleBond" : "stock" }
      : null;
  const isFav = actionStock ? Boolean(favoriteCodes?.has(actionStock.code)) : false;
  const isMonitored = actionStock ? Boolean(monitoredCodes?.has(actionStock.code)) : false;
  return <article className={`notes-card ${state}`}>
    <p className="notes-text">{note.text}</p>
    <div className="notes-meta">
      {note.remindAt && <span className={`notes-badge ${timeFired ? "awaiting" : state === "done" ? "done" : "scheduled"}`}>{timeFired ? <BellRing size={12} /> : <Clock3 size={12} />}
        {timeFired ? `${formatRemind(note.remindAt, now)} 已提醒` : `${formatRemind(note.remindAt, now)} 提醒`}
        {note.repeat !== "none" && ` · ${repeatLabel(note.repeat, note.intervalMinutes)}`}
        {note.sessionOnly && " · 只在盘中"}</span>}
      {note.repeat === "interval" && note.lastFiredAt && <small>上次提醒 {formatRemind(note.lastFiredAt, now)}</small>}
      {note.condition && note.stock && <span className={`notes-badge ${note.conditionHit ? "awaiting" : state === "done" ? "done" : "scheduled"}`}><Crosshair size={12} />
        {note.conditionHit ? `条件已触发：${note.conditionHit.detail}` : `盯盘：${describeCondition(note.condition)}`}</span>}
      {isMonitored && <span className="notes-badge synced">实时盯盘中</span>}
      {note.stock && <button type="button" className="notes-stock-link" onClick={() => onOpenStock(securityOf(note.stock!))}>{note.stock.name} {note.stock.code}</button>}
      <small>记于 {formatRemind(note.createdAt, now)}</small>
      <span className="notes-card-actions">
        {!note.done && <AiButton note={note} api={api} />}
        {actionStock && (
          <>
            {onAddMonitor && (note.condition || note.stock) && (
              <button type="button" className="link-btn" title="同步到个股实时盯盘规则" onClick={() => onAddMonitor(actionStock, note.condition)}>
                <Crosshair size={13} />{note.condition ? "同步盯盘" : "设为盯盘"}
              </button>
            )}
            {onAddToT && (
              <button type="button" className="link-btn" title="一键加入做T助手实时跟踪" onClick={() => onAddToT(actionStock)}>
                <ArrowDownUp size={13} />加入做T
              </button>
            )}
            {onAddFavorite && !isFav && (
              <button type="button" className="link-btn" title="一键加入自选监控" onClick={() => onAddFavorite(actionStock)}>
                <Star size={13} />加自选
              </button>
            )}
            {onOpenPlan && (
              <CockpitAddTrigger
                security={{ code: actionStock.code, name: actionStock.name, secid: actionStock.secid }}
                source="随心记"
                defaultNote={note.text.slice(0, 120)}
                className="link-btn"
                planned={Boolean(plannedCodes?.has(actionStock.code))}
                onOpen={onOpenPlan}
              />
            )}
            {!note.stock && (
              <button type="button" className="link-btn" onClick={() => onOpenStock(actionStock)}>看 {actionStock.name}</button>
            )}
          </>
        )}
        {!note.done && note.conditionHit && <button type="button" className="link-btn" title="价格条件重新开始盯" onClick={() => api.rearm(note.id)}><Crosshair size={13} />重新盯</button>}
        {!note.done && (note.remindAt || note.conditionHit) && note.repeat === "none" && <span ref={laterRef} className="notes-later">
          <button type="button" className="link-btn" aria-expanded={later} onClick={() => setLater(value => !value)}><AlarmClock size={13} />稍后提醒</button>
          {later && <span className="notes-later-menu">{laterOptions(now, note).map(option => <button key={option.label} type="button" onClick={() => { api.later(note.id, option.at); setLater(false); }}>{option.label}</button>)}</span>}
        </span>}
        {!note.done && note.remindAt && !(note.repeat === "none" && timeFired) && <button type="button" className="link-btn" title={note.sessionOnly ? "改为任何时间到点都提醒" : "非交易时段（含午休、收盘后、周末）不提醒，顺延到下一个盘中时点"}
          onClick={() => api.update(note.id, { sessionOnly: !note.sessionOnly })}><CandlestickChart size={13} />{note.sessionOnly ? "改为随时提醒" : "只在盘中提醒"}</button>}
        {note.done
          ? <button type="button" className="link-btn" onClick={() => api.update(note.id, { done: false })}><RotateCcw size={13} />恢复</button>
          : <button type="button" className="link-btn" onClick={() => api.update(note.id, { done: true })}><Check size={13} />完成</button>}
        <button type="button" className="link-btn" onClick={onEdit}><Pencil size={13} />编辑</button>
        <button type="button" className="link-btn danger" aria-label="删除这条" onClick={onDelete}><Trash2 size={13} /></button>
      </span>
    </div>
    {note.ai && <AiResult note={note} api={api} now={now} onOpenStock={onOpenStock} />}
  </article>;
}

function NoteEditor({
  note,
  now,
  knownStocks,
  onSave,
  onCancel
}: {
  note: Note;
  now: number;
  knownStocks: readonly Pick<NoteStock, "code" | "name">[];
  onSave: (patch: Partial<Note>) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(note.text);
  const [time, setTime] = useState(note.remindAt ? toLocalInput(Date.parse(note.remindAt)) : "");
  const [repeat, setRepeat] = useState<NoteRepeat>(note.repeat);
  const [interval, setInterval] = useState(String(note.intervalMinutes ?? 15));
  const [sessionOnly, setSessionOnly] = useState(note.sessionOnly);
  const [field, setField] = useState<NoteCondition["field"]>(note.condition?.field || "latest");
  const [op, setOp] = useState<NoteCondition["op"]>(note.condition?.op || "lte");
  const [value, setValue] = useState(note.condition ? String(note.condition.field === "changePct" ? Math.abs(note.condition.value) : note.condition.value) : "");
  const [initialTime] = useState(time);
  const originalTime = note.remindAt ? Date.parse(note.remindAt) : null;
  const changedTime = time !== initialTime;
  const at = changedTime ? (time ? fromLocalInput(time) : null) : originalTime;
  const intervalMinutes = repeat === "interval" ? normalizeIntervalMinutes(Number(interval)) : null;
  const badInterval = at !== null && repeat === "interval" && intervalMinutes === null;
  const past = at !== null && changedTime && at <= Date.now();
  const number = Number(value);
  const condition = value.trim() && Number.isFinite(number) ? normalizeCondition({ field, op, value: field === "changePct" ? (op === "gte" ? Math.abs(number) : -Math.abs(number)) : number }) : null;
  const badCondition = Boolean(value.trim()) && !condition;
  const sameCondition = JSON.stringify(condition) === JSON.stringify(note.condition);
  const mentionedCodes = useMemo(() => mentionedStockCodes(text.trim(), knownStocks), [text, knownStocks]);
  const updatedStock = useMemo(() => {
    if (text.trim() === note.text.trim() || mentionedCodes.length !== 1) return undefined;
    const nextCode = mentionedCodes[0]!;
    if (nextCode === note.stock?.code) return undefined;
    const known = knownStocks.find(item => item.code === nextCode && item.name && item.name !== nextCode);
    return { code: nextCode, name: known?.name || nextCode, secid: secidOf(nextCode) };
  }, [text, note.text, note.stock?.code, mentionedCodes, knownStocks]);
  const activeStock = updatedStock ?? note.stock;
  return <form className="notes-card editing" onSubmit={event => {
    event.preventDefault();
    if (!text.trim() || past || badCondition || badInterval) return;
    onSave({
      text: text.trim(),
      ...(updatedStock ? { stock: updatedStock } : {}),
      ...(changedTime ? { remindAt: at ? new Date(at).toISOString() : null } : {}),
      repeat: at ? repeat : "none",
      intervalMinutes,
      sessionOnly,
      ...(sameCondition ? {} : { condition })
    });
  }}>
    <textarea value={text} rows={3} maxLength={2000} aria-label="编辑内容" onChange={event => setText(event.target.value)} />
    <div className="notes-meta">
      <label className="notes-repeat"><AlarmClock size={14} /><input type="datetime-local" value={time} aria-label="提醒时间（北京时间）" onChange={event => setTime(event.target.value)} /></label>
      {time && <button type="button" className="link-btn" onClick={() => setTime("")}>不按时间提醒</button>}
      {at !== null && <RepeatFields repeat={repeat} interval={interval} onRepeat={setRepeat} onInterval={setInterval} />}
      {at !== null && <SessionOnlyToggle checked={sessionOnly} onChange={setSessionOnly} />}
      {badInterval && <span className="notes-warn">重复间隔须为 1 至 {MAX_INTERVAL_MINUTES} 分钟</span>}
      {past && <span className="notes-warn"><CircleAlert size={13} />这个时间已经过了</span>}
      {at !== null && !past && <small>{formatRemind(new Date(at).toISOString(), now)} 提醒</small>}
    </div>
    {activeStock && <div className="notes-meta notes-condition-edit">
      <span className="notes-remind-label"><Crosshair size={14} />盯盘 {activeStock.name}</span>
      <select value={field} aria-label="条件类型" onChange={event => setField(event.target.value as NoteCondition["field"])}><option value="latest">价格</option><option value="changePct">涨跌幅</option></select>
      <select value={op} aria-label="条件方向" onChange={event => setOp(event.target.value as NoteCondition["op"])}>
        {field === "latest" ? <><option value="lte">跌到（≤）</option><option value="gte">涨到（≥）</option></> : <><option value="gte">涨超（%）</option><option value="lte">跌超（%）</option></>}
      </select>
      <input type="number" step="any" min="0" value={value} aria-label="条件数值" placeholder={field === "latest" ? "价格，留空不盯" : "百分比，留空不盯"} onChange={event => setValue(event.target.value)} />
      {badCondition && <span className="notes-warn"><CircleAlert size={13} />数值不对</span>}
      {condition && !sameCondition && <small>保存后重新开始盯：{describeCondition(condition)}</small>}
    </div>}
    <div className="notes-meta">
      <span className="notes-card-actions">
        <button type="submit" className="primary-btn" disabled={!text.trim() || past || badCondition || badInterval}>保存</button>
        <button type="button" className="secondary-btn" onClick={onCancel}>取消</button>
      </span>
    </div>
  </form>;
}
