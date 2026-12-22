import "../../styles/theme/ai-agent.css";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import {
  Bot, Check, ChevronDown, CircleAlert, CircleStop, Copy, ExternalLink, LoaderCircle, MessagesSquare, PenLine, Plus, RotateCcw, Search, SendHorizontal, Settings, Trash2, Wrench, X
} from "lucide-react";
import { SkillBar, SkillTags, SkillVerdicts } from "./AgentSkills";
import { DecisionCard, isCockpitEligibleAction, quickPlanFromDecision } from "./DecisionSignalsPanel";
import { PageHeading } from "../../components/terminal/TerminalPrimitives";
import { startVisibleInterval } from "../../visiblePolling";
import { errorText } from "./aiErrorText";
import { useAgentConversation } from "./useAgentConversation";
import { AgentMarkdown } from "./AnswerMarkdown";
import { markdownToPlainText } from "./agentMarkdown";
import { MARKET_FOCUS, focusFromSecurity, focusKind, focusLabel, formatDuration, hasSecurity, questionBefore, shortTime, stanceTone, stepsSummary, tasksFor, type QuickTask } from "./agentModel";
import { loadSafeLocalJson, loadSafeLocalString, saveSafeLocalString } from "../../safeStorage";
import { NOTES_KEY, type Note } from "../notes/notesModel";

const PERSONAL_CTX_KEY = "a-stock-radar:agent-personal-ctx:v1";
const readPersonalCtxPref = () => loadSafeLocalString(PERSONAL_CTX_KEY, "true") !== "false";
const readLocalNotes = (): Note[] => {
  const parsed = loadSafeLocalJson<{ notes?: unknown }>(NOTES_KEY, { notes: [] });
  return Array.isArray(parsed.notes)
    ? parsed.notes.filter((n): n is Note => Boolean(n && typeof n === "object" && typeof (n as Note).text === "string"))
    : [];
};

import { inferSecid } from "../../domain/securityIdentifiers";
import CockpitAddButton, { useCockpitAdd } from "../../components/CockpitAddButton";
import { readTrendPlans, TREND_PLAN_STORAGE_KEY } from "../../trendWorkspace";

type QuickFocusTarget = {
  kind: "holding" | "plan";
  code: string;
  name: string;
  costPrice: number | null;
  focus: AgentFocus;
};

function readActivePlanTargets(): Array<{ code: string; name: string; assetType?: Security["assetType"] | undefined }> {
  try {
    if (typeof window === "undefined" || !window.localStorage) return [];
    return readTrendPlans(window.localStorage)
      .plans.filter(plan => !plan.archivedAt && /^\d{6}$/.test(plan.candidate.security.code))
      .map(plan => ({
        code: plan.candidate.security.code,
        name: plan.candidate.security.name,
        assetType: plan.candidate.security.assetType
      }));
  } catch {
    return [];
  }
}

const secidFor = inferSecid;
const toSecurity = (focus: AgentFocus): Security => ({ code: focus.code, name: focus.name, secid: secidFor(focus.code), assetType: focus.kind === "etf" ? "etf" : "stock" });

/**
 * AI 问股：像 OpenClaw 一样单独和 AI 对话分析个股。AI 自己决定查哪些数据（行情、日线体检、K线、分时、策略信号、
 * 框架打分、软件研判、涨停与龙虎榜、板块、公告、资讯、市场情绪），查完再写分析；可以连续追问。
 * 对话保存在本机；打开页面不会调用模型，发问题才调用。
 */
export default function AiAgentView({ onOpenStock, onOpenSettings, onOpenSignals, embeddedFocus, embeddedMode = "t-analysis", userContext, holdings }: {
  onOpenStock?: ((security: Security) => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
  /** 打开「跟踪核对 → AI 建议」。 */
  onOpenSignals?: (() => void) | undefined;
  embeddedFocus?: AgentFocus;
  embeddedMode?: "t-analysis" | "stock-drawer";
  userContext?: Record<string, unknown> | undefined;
  holdings?: HoldingItem[] | undefined;
}) {
  const api = typeof window === "undefined" ? undefined : window.stockApi?.ai?.agent;
  const [allowPersonalContext, setAllowPersonalContext] = useState<boolean>(readPersonalCtxPref);
  const togglePersonalContext = (next: boolean) => {
    setAllowPersonalContext(next);
    saveSafeLocalString(PERSONAL_CTX_KEY, next ? "true" : "false");
  };
  const { state, setState, loadError, refreshState, activeId, thread, focus, setFocus, draft, setDraft, hasDraft, run, error, setError, sending, saving,
    persistenceError, retryPersistence, confirmDelete, skillIds, setSkillIds, analysisMode, chooseAnalysisMode, openConversation, send, stop, remove, running } = useAgentConversation(api, embeddedFocus, userContext, allowPersonalContext, embeddedMode);
  const decisionCockpit = useCockpitAdd();
  const buildContextForFocus = useCallback((targetFocus: { code: string; name: string } | null | undefined) => {
    const holding = targetFocus && holdings?.length ? holdings.find(item => item.code === targetFocus.code) : undefined;
    const merged: Record<string, unknown> = {
      ...(userContext || {}),
      ...(holding ? {
        isHolding: true,
        ...(holding.costPrice > 0 ? { costPrice: holding.costPrice } : {}),
        ...(holding.note ? { holdingNote: holding.note } : {})
      } : {})
    };
    const entries = Object.entries(merged).filter(([, value]) => value !== undefined && value !== null && value !== "");
    return entries.length ? Object.fromEntries(entries) : undefined;
  }, [holdings, userContext]);
  const matchedHolding = focus && holdings?.length ? holdings.find(item => item.code === focus.code) : undefined;
  const [plannedTargets, setPlannedTargets] = useState(readActivePlanTargets);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const syncPlans = (event?: Event) => {
      if (event && "key" in event) {
        const storageEvent = event as StorageEvent;
        if (storageEvent.key !== null && storageEvent.key !== TREND_PLAN_STORAGE_KEY) return;
      }
      setPlannedTargets(readActivePlanTargets());
    };
    window.addEventListener("storage", syncPlans);
    window.addEventListener("a-stock-radar:trend-plans-updated", syncPlans);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("storage", syncPlans);
        window.removeEventListener("a-stock-radar:trend-plans-updated", syncPlans);
      }
    };
  }, []);
  const quickTargets = useMemo<QuickFocusTarget[]>(() => {
    if (embeddedFocus) return [];
    const items: QuickFocusTarget[] = [];
    const seen = new Set<string>();
    for (const holding of (holdings || []).slice(0, 6)) {
      if (!holding?.code || seen.has(holding.code)) continue;
      seen.add(holding.code);
      items.push({
        kind: "holding",
        code: holding.code,
        name: holding.name || holding.code,
        costPrice: typeof holding.costPrice === "number" && holding.costPrice > 0 ? holding.costPrice : null,
        focus: focusFromSecurity({ code: holding.code, name: holding.name || holding.code }) || { code: holding.code, name: holding.name || holding.code }
      });
    }
    for (const plan of plannedTargets) {
      if (!plan.code || seen.has(plan.code) || items.length >= 10) continue;
      seen.add(plan.code);
      items.push({
        kind: "plan",
        code: plan.code,
        name: plan.name || plan.code,
        costPrice: null,
        focus: focusFromSecurity({ code: plan.code, name: plan.name || plan.code, assetType: plan.assetType }) || { code: plan.code, name: plan.name || plan.code }
      });
    }
    return items;
  }, [embeddedFocus, holdings, plannedTargets]);
  const effectiveContext = useMemo(() => buildContextForFocus(focus), [buildContextForFocus, focus]);
  const contextLabel = useMemo(() => {
    if (!effectiveContext) return "";
    const parts: string[] = [];
    if (typeof effectiveContext.suitability === "string") parts.push(effectiveContext.suitability);
    if (typeof effectiveContext.costPrice === "number" && effectiveContext.costPrice > 0) parts.push(`持仓成本 ${effectiveContext.costPrice}`);
    if (typeof effectiveContext.origin === "string" && effectiveContext.origin === "market_workspace") parts.push("来自个股研判");
    return parts.join(" · ");
  }, [effectiveContext]);
  const streamRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(true);
  const settingsSeqRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [threadQuery, setThreadQuery] = useState("");
  const hasThreadQuery = Boolean(threadQuery.trim());
  const localNotes = useMemo(
    () => (hasThreadQuery ? readLocalNotes() : []),
    [hasThreadQuery, state?.conversations.length]
  );
  const filteredConversations = useMemo(() => {
    const q = threadQuery.trim().toLowerCase();
    const list = state?.conversations || [];
    if (!q) return list;
    return list.filter(item =>
      item.title.toLowerCase().includes(q)
      || String(item.focus?.name || "").toLowerCase().includes(q)
      || String(item.focus?.code || "").toLowerCase().includes(q)
      || String(item.stance || "").toLowerCase().includes(q)
      || String(item.preview || "").toLowerCase().includes(q)
    );
  }, [state?.conversations, threadQuery]);
  const matchedNotes = useMemo(() => {
    const q = threadQuery.trim().toLowerCase();
    if (!q) return [];
    return localNotes
      .filter(note =>
        note.text.toLowerCase().includes(q)
        || String(note.stock?.name || "").toLowerCase().includes(q)
        || String(note.stock?.code || "").toLowerCase().includes(q)
      )
      .slice(0, 5);
  }, [localNotes, threadQuery]);
  const saveMemoryCandidate = async (candidate: string) => {
    const clean = candidate.trim();
    if (!clean || !state || !api) return false;
    const existingLines = state.memory.split(/\n+/).map(line => line.trim()).filter(Boolean);
    if (existingLines.some(line => line === clean || line.includes(clean))) return true;
    const nextMemory = [...existingLines, clean].join("\n").slice(0, 800);
    try {
      setState(await api.settings({ memory: nextMemory }));
      return true;
    } catch (reason) {
      setError(errorText(reason));
      return false;
    }
  };

  // 分析进行中跟着进度滚到底部；新回答出来时滚到这次提问的位置，从回答开头读。
  const stepCount = run?.steps.reduce((sum, step) => sum + step.calls.length + 1, 0) || 0;
  const messageCount = thread?.messages.length || 0;
  const lastRole = thread?.messages[messageCount - 1]?.role;
  useEffect(() => {
    const node = streamRef.current;
    if (!node) return;
    if (lastRole === "assistant" && !running) {
      const questions = node.querySelectorAll<HTMLElement>(".ai-agent-msg.user");
      const question = questions[questions.length - 1];
      if (question) { node.scrollTop = Math.max(0, node.scrollTop + question.getBoundingClientRect().top - node.getBoundingClientRect().top - 12); return; }
    }
    node.scrollTop = node.scrollHeight;
  }, [messageCount, lastRole, stepCount, running]);

  const chooseSkills = (ids: string[]) => {
    setSkillIds(ids);
    if (!api) return;
    const seq = ++settingsSeqRef.current;
    void api.settings({ skillIds: ids }).then(value => {
      if (mountedRef.current && settingsSeqRef.current === seq) setState(value);
    }).catch(reason => {
      if (mountedRef.current && settingsSeqRef.current === seq) setError(errorText(reason));
    });
  };
  const chooseProfile = async (profileId: string) => {
    if (!api) return;
    const seq = ++settingsSeqRef.current;
    try {
      const value = await api.settings({ profileId });
      if (mountedRef.current && settingsSeqRef.current === seq) setState(value);
    } catch (reason) {
      if (mountedRef.current && settingsSeqRef.current === seq) setError(errorText(reason));
    }
  };
  const useTask = (task: QuickTask) => {
    const costPrice = matchedHolding?.costPrice ?? (typeof effectiveContext?.costPrice === "number" ? effectiveContext.costPrice : null);
    const text = task.prompt(focus, { costPrice });
    if (task.send) { void send(text, { title: task.label, ...(task.mode ? { analysisMode: task.mode } : {}), ...(effectiveContext ? { userContext: effectiveContext } : {}) }); return; }
    setDraft(text);
    window.requestAnimationFrame(() => {
      const node = composerRef.current;
      if (!node) return;
      node.focus();
      const caret = text.indexOf(" 元");
      if (caret > 0) node.setSelectionRange(caret, caret);
    });
  };

  if (!api) return <div className="ai-agent-view"><PageHeading title="AI 问股" />
    <div className="panel strategy-stock-empty"><Bot size={28} /><b>浏览器预览不调用 AI</b><p>请在桌面版「数据源设置 → AI 助手」添加模型配置后使用。</p></div></div>;

  const openAiSettings = onOpenSettings || (typeof window !== "undefined" && typeof window.__aStockOpenSettings === "function" ? () => window.__aStockOpenSettings?.("ai") : undefined);
  const messages = thread?.messages || [];
  const lastAnswer = [...messages].reverse().find(item => item.role === "assistant");

  const modeSwitch = <div className="ai-mode-switch" role="group" aria-label="分析深度">
    <button type="button" aria-pressed={analysisMode === "roundtable"} className={analysisMode === "roundtable" ? "active" : ""} disabled={running || sending} title="专家圆桌：全面分析时启用四视角并行深研再由 CIO 综合；问短线、做T、单点问题时仍会直接对症快答" onClick={() => void chooseAnalysisMode("roundtable")}>专家圆桌</button>
    <button type="button" aria-pressed={analysisMode === "deep"} className={analysisMode === "deep" ? "active" : ""} disabled={running || sending} title="深度投研：按提问意图自动拉取对应实盘与 F10 数据，由 AI 模型自主组织结构深度分析" onClick={() => void chooseAnalysisMode("deep")}>深度投研</button>
    <button type="button" aria-pressed={analysisMode === "quick"} className={analysisMode === "quick" ? "active" : ""} disabled={running || sending} title="简洁快评：更快给出核心判断、关键依据与观察价位" onClick={() => void chooseAnalysisMode("quick")}>简洁快评</button>
  </div>;

  return <div className={`ai-agent-view${embeddedFocus ? " ai-agent-embedded" : ""}`}>
    {embeddedFocus ? <div className="ai-agent-chat-head"><b>{embeddedFocus.name} · {embeddedMode === "stock-drawer" ? "AI问股" : "AI做T分析"}</b>{allowPersonalContext && contextLabel && <span className="ai-agent-ctx-badge">{contextLabel}</span>}{modeSwitch}<label className="ai-agent-ctx-toggle" title="关闭后仅传公开行情与你的提问，不读取持仓、做T、计划与随心记工具"><input type="checkbox" checked={allowPersonalContext} disabled={running || sending} onChange={event => togglePersonalContext(event.target.checked)} />读取持仓/计划/随心记</label>{state && <ModelPicker state={state} onChoose={chooseProfile} onOpenSettings={openAiSettings} />}</div> : <PageHeading title="AI 问股" description="按提问按需取数的 AI 投研对话：支持「专家圆桌 / 深度投研 / 简洁快评」三档深度，自动按问题拉取实盘行情、分时、筹码、同业、F10 财务与市场情绪，由 AI 模型自主思考并自由组织针对性回答。"
      actions={<div className="ai-agent-head-actions">{modeSwitch}{state && <ModelPicker state={state} onChoose={chooseProfile} onOpenSettings={openAiSettings} />}</div>} />}
    {loadError && <div className="warning-banner" role="alert"><CircleAlert size={17} />{loadError}<button type="button" className="secondary-btn" onClick={() => void refreshState()}>重试</button></div>}
    {persistenceError && <div className="warning-banner" role="alert"><CircleAlert size={17} /><span>{persistenceError}。回答仍在本次运行中，关闭软件前请重试保存。</span>
      <button type="button" className="secondary-btn" disabled={saving} onClick={() => void retryPersistence()}>{saving ? "保存中…" : "重试保存"}</button></div>}
    {state && !state.configured && <div className="warning-banner" role="alert"><CircleAlert size={17} /><span>还没有可用的 AI 模型配置：请先在「数据源设置 → AI 助手」填写接口地址、模型名和 API Key。</span>
      {openAiSettings && <button type="button" className="secondary-btn" onClick={openAiSettings}><Settings size={15} />去设置</button>}</div>}

    <div className="ai-agent-layout">
      {!embeddedFocus && <aside className="panel ai-agent-sidebar" aria-label="对话列表">
        <button type="button" className="primary-btn ai-agent-new" onClick={() => void openConversation(null)}><Plus size={16} />新对话</button>
        {((state?.conversations.length || 0) > 0 || localNotes.length > 0) && (
          <div className="ai-agent-thread-search">
            <Search size={13} />
            <input
              type="search"
              value={threadQuery}
              placeholder="检索历史对话 / 随心记…"
              aria-label="检索历史对话与随心记"
              onChange={event => setThreadQuery(event.target.value)}
            />
            {threadQuery && <button type="button" aria-label="清空搜索" onClick={() => setThreadQuery("")}><X size={12} /></button>}
          </div>
        )}
        <div className="ai-agent-threads" role="list">
          {!state?.conversations.length && matchedNotes.length === 0 && <p className="ai-agent-muted">还没有对话。选一只股票，点下面的快捷问题或直接提问。</p>}
          {Boolean(threadQuery.trim()) && filteredConversations.length === 0 && matchedNotes.length === 0 && <p className="ai-agent-muted">没有匹配“{threadQuery}”的历史对话或随心记。</p>}
          {filteredConversations.map(item => <div role="listitem" key={item.id} className={`ai-agent-thread ${item.id === activeId ? "active" : ""}`}>
            <button type="button" className="ai-agent-thread-open" aria-current={item.id === activeId ? "true" : undefined} onClick={() => void openConversation(item.id)} title={item.title}>
              <span className="ai-agent-thread-title">{item.running && <LoaderCircle size={13} className="spin" aria-label="分析中" />}{item.title}</span>
              <small>{item.focus ? `${item.focus.code || focusLabel(item.focus)} · ` : ""}{item.turns} 问 · {shortTime(item.updatedAt)}{hasDraft(item.id) && " · 有草稿"}{item.stance && item.stance !== "不适用" && <em className={`agent-stance-dot ${stanceTone(item.stance)}`}>{item.stance}</em>}</small>
            </button>
            <button type="button" className={`ai-agent-thread-delete ${confirmDelete === item.id ? "confirm" : ""}`} aria-label={confirmDelete === item.id ? `确认删除「${item.title}」` : `删除「${item.title}」`}
              title={confirmDelete === item.id ? "再点一次确认删除" : "删除对话"} onClick={() => void remove(item.id)}>{confirmDelete === item.id ? "确认" : <Trash2 size={14} />}</button>
          </div>)}
          {matchedNotes.length > 0 && (
            <div className="ai-agent-note-matches" aria-label="匹配的随心记">
              <b>匹配的随心记 ({matchedNotes.length})</b>
              {matchedNotes.map(note => (
                <button
                  type="button"
                  key={note.id}
                  className="ai-agent-note-match"
                  onClick={() => {
                    if (note.stock) setFocus(focusFromSecurity({ code: note.stock.code, name: note.stock.name }) || { code: note.stock.code, name: note.stock.name });
                    setDraft(note.stock ? `结合我的随心记分析 ${note.stock.name}(${note.stock.code})：${note.text}` : `结合我的随心记帮我分析：${note.text}`);
                    composerRef.current?.focus();
                  }}
                >
                  <span>{note.stock ? `${note.stock.name}(${note.stock.code})` : "随心记"}</span>
                  <small>{note.text.slice(0, 48)}</small>
                </button>
              ))}
            </div>
          )}
        </div>
        {state && <MemoryEditor value={state.memory} onSave={async memory => { try { setState(await api.settings({ memory })); return true; } catch (reason) { setError(errorText(reason)); return false; } }} />}
      </aside>}

      <section className="panel ai-agent-chat" aria-label="AI 问股对话">
        {!embeddedFocus && <div className="ai-agent-chat-head">
          <StockPicker focus={focus} onChange={setFocus} disabled={running || sending} />
          {allowPersonalContext && contextLabel && <span className="ai-agent-ctx-badge">{contextLabel}</span>}
          <label className="ai-agent-ctx-toggle" title="开启后允许 AI 按需读取持仓、做T、交易计划与随心记；关闭后只查公开市场数据">
            <input type="checkbox" checked={allowPersonalContext} disabled={running || sending} onChange={event => togglePersonalContext(event.target.checked)} />
            读取持仓/计划/随心记
          </label>
          {focus && hasSecurity(focus) && onOpenStock && <button type="button" className="link-btn ai-agent-open-stock" onClick={() => onOpenStock(toSecurity(focus))}><ExternalLink size={14} />{focus.kind === "etf" ? "看 ETF 详情" : "看个股详情"}</button>}
          {focus && hasSecurity(focus) && <CockpitAddButton security={toSecurity(focus)} source="AI 问股" />}
        </div>}

        {state?.skills && <SkillBar catalog={state.skills} tools={state.tools} selected={skillIds || []} disabled={running} onChange={chooseSkills}
          onSave={api.saveSkill ? async input => { const value = await api.saveSkill!(input); setState(value); return value.savedSkillId || ""; } : undefined}
          onRemove={api.removeSkill ? async id => { const value = await api.removeSkill!(id); setState(value); setSkillIds(current => (current || []).filter(item => item !== id)); } : undefined} />}

        <div className="ai-agent-stream" ref={streamRef} aria-live="polite">
          {!messages.length && !running && <Welcome focus={focus} tools={state?.tools || []} disabled={!state?.configured || sending} onTask={useTask}
            quickTargets={quickTargets}
            onSelectFocus={setFocus}
            matchedHoldingCost={matchedHolding && matchedHolding.costPrice > 0 ? matchedHolding.costPrice : null}
            onQuickDiagnoseHolding={matchedHolding && matchedHolding.costPrice > 0 ? () => {
              const holdingTask = tasksFor(focus).find(item => item.id === "holding");
              if (!holdingTask) return;
              const text = holdingTask.prompt(focus, { costPrice: matchedHolding.costPrice });
              void send(text, { title: holdingTask.label, ...(effectiveContext ? { userContext: effectiveContext } : {}) });
            } : undefined}
            skills={(skillIds || []).map(id => state?.skills?.skills.find(skill => skill.id === id)?.name).filter((name): name is string => Boolean(name))} />}
          {messages.map(message => message.role === "user"
            ? <div className="ai-agent-msg user" key={message.id}><div className="ai-agent-bubble">{message.content}</div>
              <small>{[message.focus ? focusLabel(message.focus) : "", message.skills?.length ? `打法：${message.skills.map(skill => skill.name).join("、")}` : ""].filter(Boolean).join(" · ")}</small></div>
            : (() => {
              const msgFocus = message.focus || focus;
              const canAddDecision = Boolean(message.decision && isCockpitEligibleAction(message.decision.action) && hasSecurity(msgFocus));
              return <AnswerCard key={message.id} message={message} latest={message.id === lastAnswer?.id && !running} disabled={running || sending || !state?.configured}
              savedMemory={state?.memory || ""} onSaveMemory={saveMemoryCandidate}
              onOpenSignals={!embeddedFocus ? onOpenSignals : undefined}
              decisionPlanned={Boolean(canAddDecision && msgFocus?.code && decisionCockpit.plannedCodes.has(msgFocus.code))}
              onAddDecisionToCockpit={canAddDecision && msgFocus && message.decision ? () => decisionCockpit.open(quickPlanFromDecision({
                code: msgFocus.code,
                name: msgFocus.name,
                assetType: msgFocus.kind === "etf" ? "etf" : "stock",
                decision: message.decision!,
                source: "AI 问股"
              })) : undefined}
              onFollowUp={text => void send(text, effectiveContext ? { userContext: effectiveContext } : undefined)}
              onRetry={() => {
                const question = questionBefore(messages, message.id);
                if (!question) return;
                const retryFocus = question.focus || focus;
                const retryCtx = buildContextForFocus(retryFocus);
                void send(question.content, { focus: retryFocus, ...(retryCtx ? { userContext: retryCtx } : {}) });
              }} />;
            })())}
          {running && run && <RunCard run={run} onStop={() => void stop()} />}
        </div>

        {error && <div className="warning-banner ai-agent-error" role="alert"><CircleAlert size={16} /><span>{error}</span>{openAiSettings && /Key|密钥|鉴权|401|402|403|404|余额|模型|配置/i.test(error) && <button type="button" className="secondary-btn" onClick={openAiSettings}><Settings size={14} />前往 AI 设置</button>}<button type="button" className="link-btn" onClick={() => setError("")}>关闭</button></div>}
        {messages.length > 0 && !running && <div className="ai-agent-quick" aria-label="快捷问题">
          {tasksFor(focus).filter(task => task.id !== "full" || !lastAnswer || lastAnswer.focus?.code !== focus?.code).slice(0, 6).map(task => <button type="button" key={task.id} className="ai-agent-chip"
            disabled={!state?.configured || sending} title={task.hint} onClick={() => useTask(task)}>{task.label}</button>)}
        </div>}
        <Composer refEl={composerRef} value={draft} onChange={setDraft} focus={focus} running={running} sending={sending} disabled={!state?.configured}
          onSend={() => void send(draft, { fromDraft: true, ...(effectiveContext ? { userContext: effectiveContext } : {}) })} onStop={() => void stop()} />
      </section>
    </div>
    {decisionCockpit.modal}
  </div>;
}

function ModelPicker({ state, onChoose, onOpenSettings }: { state: AgentState; onChoose: (id: string) => void; onOpenSettings?: (() => void) | undefined }) {
  if (!state.profiles.length) return onOpenSettings ? <button type="button" className="secondary-btn" onClick={onOpenSettings}><Settings size={15} />配置模型</button> : null;
  const selected = state.profileId || state.activeProfileId;
  return <label className="ai-history-select ai-agent-model"><Bot size={15} /><span>模型</span>
    <select aria-label="AI 问股使用的模型" value={selected} onChange={event => onChoose(event.target.value === state.activeProfileId ? "" : event.target.value)}>
      {state.profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}{profile.model && profile.model !== profile.name ? `（${profile.model}）` : ""}{profile.id === state.activeProfileId ? " · 默认" : ""}</option>)}
    </select></label>;
}

function Welcome({ focus, tools, disabled, onTask, skills, quickTargets = [], onSelectFocus, matchedHoldingCost, onQuickDiagnoseHolding }: {
  focus: AgentFocus | null;
  tools: { id: string; name: string }[];
  disabled: boolean;
  onTask: (task: QuickTask) => void;
  skills: string[];
  quickTargets?: QuickFocusTarget[] | undefined;
  onSelectFocus?: ((focus: AgentFocus) => void) | undefined;
  matchedHoldingCost?: number | null | undefined;
  onQuickDiagnoseHolding?: (() => void) | undefined;
}) {
  return <div className="ai-agent-welcome">
    <div className="ai-agent-welcome-head"><MessagesSquare size={26} /><div><h2>{focus ? `想了解${focusKind(focus) === "market" ? "大盘" : ` ${focusKind(focus) === "sector" ? focusLabel(focus) : focus.name} `}的什么？` : "选一个对象，或直接问"}</h2>
      <p>{focus ? "点一个快捷问题，或在下面输入你自己的问题。" : "在上方输入股票、ETF 或板块名称，或点「问大盘」；也可以直接问「今天市场怎么样」「半导体 ETF 哪只好」。"}
        {skills.length ? ` 这次按${skills.map(name => `「${name}」`).join("")}的打法分析。` : " 想按某种打法分析，在上方「分析打法」里选。"}</p></div></div>
    {quickTargets.length > 0 && onSelectFocus && (
      <div className="ai-agent-my-stocks" role="group" aria-label="快速问持仓与计划">
        <span className="ai-agent-my-stocks-label">快速问我的股：</span>
        {quickTargets.map(item => (
          <button
            type="button"
            key={`${item.kind}:${item.code}`}
            className={`ai-agent-chip${focus?.code === item.code ? " active" : ""}`}
            disabled={disabled}
            title={item.kind === "holding" ? `切换分析持仓股 ${item.name}（${item.code}）` : `切换分析驾驶舱计划股 ${item.name}（${item.code}）`}
            onClick={() => onSelectFocus(item.focus)}
          >
            {item.kind === "holding" ? "持仓" : "计划"} · {item.name}{item.costPrice ? ` ¥${item.costPrice}` : ""}
          </button>
        ))}
        {focus && matchedHoldingCost && onQuickDiagnoseHolding && (
          <button
            type="button"
            className="ai-agent-chip accent"
            disabled={disabled}
            title="带入已登记的持仓成本直接发送持仓诊断"
            onClick={onQuickDiagnoseHolding}
          >
            一键诊持仓（成本 {matchedHoldingCost} 元）
          </button>
        )}
      </div>
    )}
    <div className="ai-agent-tasks">
      {tasksFor(focus).map(task => <button type="button" key={task.id} className="ai-agent-task" disabled={disabled} onClick={() => onTask(task)}>
        <b>{task.label}{!task.send && <PenLine size={13} aria-label="填入输入框" />}</b><small>{task.hint}</small></button>)}
    </div>
    {tools.length > 0 && <p className="ai-agent-tools"><Wrench size={13} />AI 能查的数据：{tools.map(tool => tool.name).join("、")}</p>}
  </div>;
}

const StepList = memo(function StepList({ steps, live }: { steps: AgentStep[]; live: boolean }) {
  return <ol className="ai-agent-steps">{steps.map((step, index) => <li key={index}>
    {step.thought && <p className="ai-agent-thought">{step.kind === "prefetch" ? "软件先读：" : step.kind === "answer" ? "结论：" : step.kind === "risk" ? "" : "思路："}{step.thought}</p>}
    {step.calls.length > 0 && <ul>{step.calls.map((call, row) => <li key={row} className={`ai-agent-call ${call.status}`}>
      {call.status === "running" ? <LoaderCircle size={13} className={live ? "spin" : ""} aria-label="查询中" /> : call.status === "ok" ? <Check size={13} aria-label="已取到" /> : <X size={13} aria-label="没取到" />}
      <b>{call.name || call.tool}</b>{call.args && <code>{call.args}</code>}{call.summary && <span>{call.summary}</span>}
    </li>)}</ul>}
  </li>)}</ol>;
});

function RunCard({ run, onStop }: { run: AgentRun; onStop: () => void }) {
  const calls = run.steps.flatMap(step => step.calls);
  const runningExperts = calls.filter(call => call.status === "running" && String(call.tool || "").startsWith("expert:"));
  const isRoundtableRun = calls.some(call => String(call.tool || "").startsWith("expert:"));
  const intentTag = run.intentLabel ? `「${run.intentLabel}」` : "";
  const phase = run.streamText
    ? (isRoundtableRun ? "首席投资官正在实时输出综合分析…" : "正在实时生成分析…")
    : !run.steps.length
      ? `正在准备${intentTag || "所需"}数据…`
      : runningExperts.length > 0
        ? `四席专家并行深研中（剩余 ${runningExperts.length} 席）…`
        : calls.some(call => call.status === "running")
          ? `正在并行采集${intentTag || "所需"}实盘数据…`
          : (isRoundtableRun ? "首席投资官正在综合四席分析…" : "AI 正在结合数据思考回答…");
  return <article className="ai-agent-msg assistant running" aria-busy="true">
    <header><span className="ai-agent-running"><LoaderCircle size={15} className="spin" />{phase}</span><small>{[run.model, formatDuration(run.elapsedMs)].filter(Boolean).join(" · ")}</small>
      <button type="button" className="secondary-btn" onClick={onStop}><CircleStop size={14} />停止</button></header>
    {run.steps.length > 0 && <StepList steps={run.steps} live />}
    {run.streamText && <div className="ai-agent-stream-preview"><AgentMarkdown text={run.streamText} /></div>}
  </article>;
}

function AnswerCard({ message, latest, disabled, savedMemory, onSaveMemory, onOpenSignals, onAddDecisionToCockpit, decisionPlanned, onFollowUp, onRetry }: {
  message: AgentMessage;
  latest: boolean;
  disabled: boolean;
  savedMemory: string;
  onSaveMemory: (candidate: string) => Promise<boolean>;
  onOpenSignals?: (() => void) | undefined;
  onAddDecisionToCockpit?: (() => void) | undefined;
  decisionPlanned?: boolean | undefined;
  onFollowUp: (text: string) => void;
  onRetry: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current); }, []);
  const [savingCandidate, setSavingCandidate] = useState<string | null>(null);
  const [locallySaved, setLocallySaved] = useState<Record<string, boolean>>({});
  const steps = message.steps || [];
  const summary = stepsSummary(steps);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdownToPlainText(message.content));
      setCopied(true);
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => { copyTimerRef.current = undefined; setCopied(false); }, 1600);
    } catch { /* 剪贴板不可用 */ }
  };
  if (message.error) return <article className="ai-agent-msg assistant failed">
    <header><span className="ai-agent-failed"><CircleAlert size={15} />{message.cancelled ? "已停止" : "这次没有完成"}</span><small>{message.model}</small></header>
    {!message.cancelled && <p>{message.content}</p>}
    {steps.length > 0 && <details className="ai-agent-steps-box"><summary>{summary}</summary><StepList steps={steps} live={false} /></details>}
    {latest && <button type="button" className="secondary-btn" disabled={disabled} onClick={onRetry}><RotateCcw size={14} />重试</button>}
  </article>;
  const tone = stanceTone(message.stance);
  return <article className="ai-agent-msg assistant">
    <header>
      {message.stance && message.stance !== "不适用" && <span className={`agent-stance ${tone}`}>{message.stance}</span>}
      {message.confidence && message.stance !== "不适用" && <span className="agent-confidence">把握{message.confidence}</span>}
      {message.intentLabel && <span className="ai-role-tag">{message.intentLabel}</span>}
      {message.analysisMode === "roundtable" && message.expertReports?.length ? <span className="ai-role-tag">专家圆桌</span> : !message.intentLabel && message.analysisMode === "roundtable" ? <span className="ai-role-tag">专家圆桌</span> : !message.intentLabel && message.analysisMode === "deep" ? <span className="ai-role-tag">深度投研</span> : null}
      <small>{[message.focus ? focusLabel(message.focus) : "", message.model, formatDuration(message.durationMs) ? `用时 ${formatDuration(message.durationMs)}` : "", shortTime(message.at)].filter(Boolean).join(" · ")}</small>
      <button type="button" className="link-btn ai-agent-copy" onClick={() => void copy()} aria-label="复制回答">{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? "已复制" : "复制"}</button>
    </header>
    {summary && <details className="ai-agent-steps-box"><summary><Wrench size={13} />{summary}<ChevronDown size={13} /></summary><StepList steps={steps} live={false} /></details>}
    {message.skillVerdicts?.length ? <SkillVerdicts verdicts={message.skillVerdicts} /> : message.skills?.length ? <SkillTags skills={message.skills} /> : null}
    <AgentMarkdown text={message.content} />
    {!!message.expertReports?.length && (
      <details className="ai-expert-drawer">
        <summary>
          <Wrench size={13} />
          <span>查看 {message.expertReports.filter(item => item.ok).length}/{message.expertReports.length} 席专家原始分析笔记（展开深查）</span>
          <ChevronDown size={13} />
        </summary>
        <div className="ai-expert-drawer-list">
          {message.expertReports.map(expert => (
            <details key={expert.id} className={`ai-expert-drawer-item${expert.ok ? "" : " failed"}`}>
              <summary>
                <b>{expert.title || expert.name}</b>
                <span>{expert.ok ? `${(expert.content || "").length} 字笔记` : `未返回：${expert.error || "接口超时"}`}</span>
              </summary>
              {expert.ok && expert.content
                ? <div className="ai-expert-drawer-body"><AgentMarkdown text={expert.content} /></div>
                : <p className="ai-agent-muted">本席位本次未能返回（{expert.error || "接口超时"}），综合研判已基于其余席位数据完成。</p>}
            </details>
          ))}
        </div>
      </details>
    )}
    {message.riskReview && message.riskReview.verdict !== "pass" && <p className={`agent-risk-review ${message.riskReview.verdict}`} role="note">
      <b>{message.riskReview.independent ? "独立风控复核" : "风险复核"}：{message.riskReview.verdict === "veto" ? "否决" : "降级"}</b>{message.riskReview.reasons.join("；") || "风险大于收益"}</p>}
    {message.decision && <DecisionCard decision={message.decision} onOpen={onOpenSignals} onAddToCockpit={onAddDecisionToCockpit} planned={decisionPlanned} />}
    {message.fallback && <p className="ai-agent-muted">模型没有按约定格式回答，这段是用已查到的数据直接写的。</p>}
    {(message.memoryCandidates?.length || 0) > 0 && (
      <div className="ai-agent-memory-candidates" aria-label="可沉淀的长期偏好">
        <span>提炼长期偏好</span>
        {message.memoryCandidates!.map(candidate => {
          const exists = Boolean(locallySaved[candidate] || savedMemory.includes(candidate.trim()));
          return (
            <button
              key={candidate}
              type="button"
              className={`ai-agent-memory-pill ${exists ? "saved" : ""}`}
              disabled={exists || savingCandidate === candidate}
              onClick={() => {
                setSavingCandidate(candidate);
                void onSaveMemory(candidate).then(ok => {
                  if (ok) setLocallySaved(prev => ({ ...prev, [candidate]: true }));
                }).finally(() => setSavingCandidate(null));
              }}
            >
              {exists ? <Check size={12} /> : <Plus size={12} />}
              <span>{candidate}</span>
              <small>{exists ? "已存入偏好" : savingCandidate === candidate ? "保存中…" : "存入长期记忆"}</small>
            </button>
          );
        })}
      </div>
    )}
    {latest && (message.followUps?.length || 0) > 0 && <div className="ai-agent-followups" aria-label="接着问">
      {message.followUps!.map(text => <button type="button" key={text} className="ai-agent-chip" disabled={disabled} onClick={() => onFollowUp(text)}>{text}</button>)}
    </div>}
    <p className="ai-agent-disclaimer">AI 根据软件取到的数据生成，仅供研究参考，不构成投资建议。</p>
  </article>;
}

function Composer({ refEl, value, onChange, focus, running, sending, disabled, onSend, onStop }: {
  refEl: RefObject<HTMLTextAreaElement | null>; value: string; onChange: (text: string) => void; focus: AgentFocus | null;
  running: boolean; sending: boolean; disabled: boolean; onSend: () => void; onStop: () => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!running) onSend(); }
  };
  const rows = Math.min(6, Math.max(2, value.split("\n").length));
  return <div className="ai-agent-composer">
    <textarea ref={refEl} rows={rows} value={value} maxLength={2000} disabled={disabled} aria-label="向 AI 提问"
      placeholder={disabled ? "先在设置里添加 AI 模型配置" : focus ? `问问 ${focus.name}…（Enter 发送，Shift+Enter 换行）` : "输入问题，例如：宁德时代现在能买吗？（Enter 发送，Shift+Enter 换行）"}
      onChange={event => onChange(event.target.value)} onKeyDown={onKeyDown} />
    {running
      ? <button type="button" className="secondary-btn ai-agent-send" onClick={onStop}><CircleStop size={16} />停止</button>
      : <button type="button" className="primary-btn ai-agent-send" disabled={disabled || sending || !value.trim()} onClick={onSend}>{sending ? <LoaderCircle size={16} className="spin" /> : <SendHorizontal size={16} />}发送</button>}
  </div>;
}

function MemoryEditor({ value, onSave }: { value: string; onSave: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState(value);
  const [saved, setSaved] = useState(false);
  useEffect(() => { setText(value); }, [value]);
  const dirty = text.trim() !== value.trim();
  return <details className="ai-agent-memory">
    <summary>我的分析偏好{value ? " · 已设置" : ""}</summary>
    <p className="ai-agent-muted">写下你的风格和习惯，AI 每次分析都会参考，例如：做短线打板、单笔止损 5%、只看主板。</p>
    <textarea rows={4} maxLength={800} value={text} aria-label="我的分析偏好" placeholder="例如：我做短线，偏好低吸，持股 1–5 天，单笔亏损 5% 止损。" onChange={event => { setText(event.target.value); setSaved(false); }} />
    <button type="button" className="secondary-btn" disabled={!dirty} onClick={() => void onSave(text).then(ok => setSaved(ok))}>{saved && !dirty ? <><Check size={14} />已保存</> : "保存偏好"}</button>
  </details>;
}

/** 选股票：输入代码、名称或拼音，从下拉里选；只列 A 股。 */
type PickerOption = { focus: AgentFocus; label: string; sub: string };

function StockPicker({ focus, onChange, disabled }: { focus: AgentFocus | null; onChange: (focus: AgentFocus | null) => void; disabled: boolean }) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<PickerOption[]>([]);
  const [suggestionQuery, setSuggestionQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [quote, setQuote] = useState<{ latest: number | null; changePct: number | null } | null>(null);
  const searchSeq = useRef(0);
  const queryRef = useRef(query);
  queryRef.current = query;
  const composingRef = useRef(false);
  const search = typeof window === "undefined" ? undefined : window.stockApi?.search;
  const searchSectors = typeof window === "undefined" ? undefined : window.stockApi?.searchSectors;
  const quoteApi = typeof window === "undefined" ? undefined : window.stockApi?.getQuoteSnapshot;

  useEffect(() => {
    const text = query.trim();
    const current = ++searchSeq.current;
    setOptions([]);
    setSuggestionQuery("");
    if (!text || !search) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const live = () => !cancelled && searchSeq.current === current && queryRef.current.trim() === text;
      let securities: PickerOption[] = [];
      let sectorOptions: PickerOption[] = [];
      const publish = () => { setOptions([...securities, ...sectorOptions]); setSuggestionQuery(text); };
      void search(text).catch(() => [] as Security[]).then(rows => {
        if (!live()) return;
        securities = (rows || []).map(row => ({ row, focus: focusFromSecurity(row) })).filter((item): item is { row: Security; focus: AgentFocus } => Boolean(item.focus)).slice(0, 7)
          .map(({ row, focus: next }) => ({ focus: next, label: next.name, sub: `${next.code}${next.kind === "etf" ? " · ETF" : row.marketName ? ` · ${row.marketName}` : ""}` }));
        publish();
        setActive(0);
      });
      if (typeof searchSectors === "function") void searchSectors(text).catch(() => []).then(sectors => {
        if (!live()) return;
        sectorOptions = (Array.isArray(sectors) ? sectors : []).map(item => String(item?.name || "").trim()).filter(Boolean).slice(0, 3)
          .map(name => ({ focus: { kind: "sector" as const, code: "", name: name.slice(0, 12) }, label: name, sub: "板块" }));
        publish();
      });
    }, 220);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query, search, searchSectors]);

  useEffect(() => {
    setQuote(null);
    if (!focus || !hasSecurity(focus) || !quoteApi) return;
    let cancelled = false;
    const stop = startVisibleInterval(() => {
      void quoteApi(toSecurity(focus)).then(value => {
        const rawLatest: unknown = value?.quote?.latest;
        const rawPct: unknown = value?.quote?.changePct;
        const latest = typeof rawLatest === "number"
          ? rawLatest
          : (typeof rawLatest === "string" && rawLatest.trim() !== "" ? Number(rawLatest) : Number.NaN);
        const changePct = typeof rawPct === "number"
          ? rawPct
          : (typeof rawPct === "string" && rawPct.trim() !== "" ? Number(rawPct) : Number.NaN);
        if (!cancelled) setQuote({ latest: Number.isFinite(latest) && latest > 0 ? latest : null, changePct: Number.isFinite(changePct) ? changePct : null });
      }).catch(() => { /* Optional preview quote; panel stays functional without quote header. */ });
    }, 30_000, { immediate: true });
    return () => { cancelled = true; stop(); };
  }, [focus, quoteApi]);

  const blurTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (blurTimerRef.current !== undefined) window.clearTimeout(blurTimerRef.current); }, []);
  const visibleOptions = suggestionQuery === query.trim() ? options : [];
  const choose = (option: PickerOption | undefined) => {
    if (!option) return;
    onChange(option.focus); setQuery(""); setOptions([]); setSuggestionQuery(""); setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive(index => Math.min(Math.max(0, visibleOptions.length - 1), index + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(index => Math.max(0, index - 1)); }
    else if (event.key === "Enter") {
      if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (suggestionQuery === query.trim()) choose(visibleOptions[active] || visibleOptions[0]);
    }
    else if (event.key === "Escape") { setOpen(false); }
  };
  const tone = quote?.changePct === null || quote?.changePct === undefined || quote.changePct === 0 ? "" : quote.changePct > 0 ? "up" : "down";
  return <div className="ai-agent-picker">
    {focus && <span className="ai-agent-focus" aria-label={`当前分析对象 ${focusLabel(focus)}`}>
      <b>{focus.name}</b>{focus.code ? <small>{focus.code}</small> : <small>{focusKind(focus) === "sector" ? "板块" : "指数与情绪"}</small>}
      {quote?.latest != null && <em className={tone}>{quote.latest.toFixed(focus.kind === "etf" ? 3 : 2)}{quote.changePct != null ? ` ${quote.changePct > 0 ? "+" : ""}${quote.changePct.toFixed(2)}%` : ""}</em>}
      <button type="button" aria-label="不针对具体对象" disabled={disabled} onClick={() => onChange(null)}><X size={13} /></button>
    </span>}
    {focusKind(focus) !== "market" && <button type="button" className="secondary-btn ai-agent-market-btn" disabled={disabled} onClick={() => onChange(MARKET_FOCUS)}>问大盘</button>}
    <div className="ai-agent-search" role="combobox" aria-expanded={open && visibleOptions.length > 0} aria-haspopup="listbox">
      <Search size={15} />
      <input value={query} disabled={disabled} aria-label="选择要分析的股票、ETF 或板块" placeholder={focus ? "换一个：股票 / ETF / 板块" : "选择股票、ETF 或板块：代码 / 名称 / 拼音"}
        onChange={event => { searchSeq.current += 1; setQuery(event.target.value); setOptions([]); setSuggestionQuery(""); setOpen(true); }}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; }}
        onFocus={() => {
          if (blurTimerRef.current !== undefined) { window.clearTimeout(blurTimerRef.current); blurTimerRef.current = undefined; }
          setOpen(true);
        }}
        onBlur={() => {
          if (blurTimerRef.current !== undefined) window.clearTimeout(blurTimerRef.current);
          blurTimerRef.current = window.setTimeout(() => { blurTimerRef.current = undefined; setOpen(false); }, 150);
        }}
        onKeyDown={onKeyDown} />
      {open && visibleOptions.length > 0 && <ul role="listbox" className="ai-agent-options">{visibleOptions.map((option, index) => <li key={`${option.focus.kind || "stock"}:${option.focus.code || option.focus.name}`} role="option" aria-selected={index === active}>
        <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}><b>{option.label}</b><small>{option.sub}</small></button>
      </li>)}</ul>}
    </div>
  </div>;
}

