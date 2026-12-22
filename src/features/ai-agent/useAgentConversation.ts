import { useCallback, useEffect, useRef, useState } from "react";
import { whenVisible } from "../../visiblePolling";
import { errorText } from "./aiErrorText";
import {
  QUICK_TASKS,
  consumePendingAgentConversation,
  openAgentConversation,
  takeAgentHandoff
} from "./agentModel";

export { consumePendingAgentConversation, openAgentConversation };

type AgentApi = NonNullable<NonNullable<Window["stockApi"]["ai"]>["agent"]>;
const POLL_MS = 800;
const runningRun = (runId: string, conversationId: string): AgentRun => ({ runId, conversationId, status: "running", steps: [], startedAt: "", elapsedMs: 0, model: "" });
// Route changes keep service runs alive. Reopening the selected conversation
// reads runningRunId and resumes progress polling.
let rememberedConversation: string | null = null;
let rememberedFocus: AgentFocus | null = null;
function pullPendingOrRememberedConversation(): string | null {
  const pendingId = consumePendingAgentConversation();
  if (pendingId) {
    rememberedConversation = pendingId;
    rememberedFocus = null;
  }
  return rememberedConversation;
}

// Embedded T conversations are isolated from the standalone AI page and other
// stocks. The bounded map also lets a late accepted request be resumed safely.
const tConversations = new Map<string, string>();
function rememberTConversation(code: string, id: string) {
  tConversations.delete(code); tConversations.set(code, id);
  while (tConversations.size > 50) tConversations.delete(tConversations.keys().next().value!);
}
// Unsent text stays in the renderer session, separate from persisted messages.
type Draft = { text: string; focus: AgentFocus | null };
const drafts = new Map<string, Draft>();
const draftKey = (id: string | null, stockCode?: string) => stockCode ? `t:${stockCode}` : id ? `conversation:${id}` : "new";

function rememberDraft(key: string, draft?: Draft) {
  drafts.delete(key);
  if (draft?.text) drafts.set(key, draft);
  while (drafts.size > 100) {
    const oldest = drafts.keys().next().value;
    if (oldest === undefined) break;
    drafts.delete(oldest);
  }
}

export function useAgentConversation(
  api: AgentApi | undefined,
  embeddedFocus?: AgentFocus,
  userContext?: Record<string, unknown>,
  allowPersonalContext = true,
  embeddedMode: "t-analysis" | "stock-drawer" = "t-analysis"
) {
  const embeddedCode = embeddedFocus?.code
    ? (embeddedMode === "stock-drawer" ? `drawer:${embeddedFocus.code}` : embeddedFocus.code)
    : undefined;
  const [state, setStateValue] = useState<AgentState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [activeId, setActiveId] = useState<string | null>(() => (
    embeddedCode ? tConversations.get(embeddedCode) || null : pullPendingOrRememberedConversation()
  ));
  const [thread, setThread] = useState<AgentConversation | null>(null);
  const initialDraft = drafts.get(draftKey(activeId, embeddedCode));
  const [focus, setFocusValue] = useState<AgentFocus | null>(embeddedFocus || (initialDraft ? initialDraft.focus : rememberedFocus));
  const [draft, setDraftValue] = useState(initialDraft?.text ?? "");
  const [run, setRunValue] = useState<AgentRun | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [skillIds, setSkillIds] = useState<string[] | null>(null);
  const [analysisMode, setAnalysisMode] = useState<AgentAnalysisMode>("deep");
  const generation = useRef(0);
  const transcriptRevision = useRef(0);
  const mounted = useRef(true);
  const active = useRef(activeId);
  const focusRef = useRef(focus);
  const currentRun = useRef<AgentRun | null>(null);
  const sendOwner = useRef<symbol | null>(null);
  const stateRequest = useRef(0);
  const handoffDone = useRef(false);
  const handoffContextRef = useRef<Record<string, unknown> | undefined>(undefined);
  const userContextRef = useRef(userContext);
  userContextRef.current = userContext;
  const allowPersonalContextRef = useRef(allowPersonalContext);
  allowPersonalContextRef.current = allowPersonalContext;

  const isCurrent = useCallback((owner: number) => mounted.current && generation.current === owner, []);
  const setRun = useCallback((value: AgentRun | null) => { currentRun.current = value; setRunValue(value); }, []);
  const applyFocus = useCallback((value: AgentFocus | null) => {
    focusRef.current = value;
    setFocusValue(value);
  }, []);
  const setDraft = useCallback((text: string) => {
    rememberDraft(draftKey(active.current, embeddedCode), { text, focus: focusRef.current });
    setDraftValue(text);
  }, [embeddedCode]);
  const setFocus = useCallback((value: AgentFocus | null) => {
    handoffContextRef.current = undefined;
    applyFocus(value);
    const key = draftKey(active.current, embeddedCode);
    const current = drafts.get(key);
    if (current) rememberDraft(key, { ...current, focus: value });
  }, [applyFocus, embeddedCode]);
  const setState = useCallback((value: AgentState) => { if (mounted.current) { stateRequest.current += 1; setStateValue(value); } }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; sendOwner.current = null; };
  }, []);
  useEffect(() => { if (!embeddedFocus) rememberedConversation = activeId; }, [activeId, embeddedFocus]);
  useEffect(() => { if (!embeddedFocus) rememberedFocus = focus; }, [focus, embeddedFocus]);

  const refreshState = useCallback(async () => {
    if (!api || !mounted.current) return null;
    const request = ++stateRequest.current;
    try {
      const value = await api.state();
      if (!mounted.current || request !== stateRequest.current) return null;
      setStateValue(value); setSkillIds(current => current ?? value.skillIds ?? []);
      if (value.analysisMode === "roundtable" || value.analysisMode === "deep" || value.analysisMode === "quick") setAnalysisMode(value.analysisMode);
      setLoadError("");
      return value;
    } catch (reason) { if (mounted.current && request === stateRequest.current) setLoadError(errorText(reason)); return null; }
  }, [api]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const onMasterUnlocked = () => { void refreshState(); };
    window.addEventListener("a-stock-radar:master-unlocked", onMasterUnlocked);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("a-stock-radar:master-unlocked", onMasterUnlocked);
      }
    };
  }, [refreshState]);

  const openConversation = useCallback(async (id: string | null) => {
    handoffContextRef.current = undefined;
    const owner = ++generation.current;
    const loading = api && id ? Symbol("history") : null;
    sendOwner.current = loading;
    const key = draftKey(id, embeddedCode);
    const saved = drafts.get(key);
    active.current = id;
    setDraftValue(saved?.text ?? "");
    if (!embeddedCode) {
      if (saved) applyFocus(saved.focus);
      else if (id) applyFocus(null);
    }
    setActiveId(id); setThread(null); setRun(null); setSending(Boolean(loading)); setSaving(false); setConfirmDelete(null); setError("");
    if (!api || !id) return;
    try {
      const value = await api.conversation(id);
      if (!isCurrent(owner)) return;
      // 对话已被删（例如另一个窗口删了）：同时刷新左侧列表，别留下点不开的条目。
      if (!value || value.id !== id) {
        if (!embeddedCode) rememberDraft(key);
        void openConversation(null);
        void refreshState();
        return;
      }
      setThread(value);
      if (!embeddedCode) {
        const current = drafts.get(key);
        if (current && saved) applyFocus(current.focus);
        else {
          applyFocus(value.focus);
          if (current) rememberDraft(key, { ...current, focus: value.focus });
        }
      }
      setRun(value.runningRunId ? runningRun(value.runningRunId, value.id) : null);
    } catch (reason) { if (isCurrent(owner)) { setError(errorText(reason)); void refreshState(); } }
    finally { if (isCurrent(owner) && sendOwner.current === loading) { sendOwner.current = null; setSending(false); } }
  }, [api, applyFocus, embeddedCode, isCurrent, setRun, refreshState]);

  const send = useCallback(async (text: string, options: { focus?: AgentFocus | null; conversationId?: string | null; title?: string; fromDraft?: boolean; analysisMode?: AgentAnalysisMode | undefined; userContext?: Record<string, unknown>; allowPersonalContext?: boolean } = {}) => {
    const message = text.trim();
    if (!api || !mounted.current || !message || sendOwner.current || currentRun.current?.status === "running") return;
    const owner = ++generation.current;
    const token = Symbol("send");
    sendOwner.current = token;
    const ownsSend = () => isCurrent(owner) && sendOwner.current === token;
    const target = options.conversationId === undefined ? active.current : options.conversationId;
    const stock = options.focus === undefined ? focusRef.current : options.focus;
    const usePersonal = options.allowPersonalContext ?? allowPersonalContextRef.current;
    const effectiveMode = options.analysisMode || analysisMode;
    const mergedContext = { ...(handoffContextRef.current || {}), ...(userContextRef.current || {}), ...(options.userContext || {}) };
    handoffContextRef.current = undefined;
    const cleanEntries = Object.entries(mergedContext).filter(([, value]) => value !== undefined && value !== null && value !== "");
    const activeContext = usePersonal && cleanEntries.length ? Object.fromEntries(cleanEntries) : undefined;
    const sourceKey = draftKey(active.current, embeddedCode);
    const candidate = options.fromDraft ? drafts.get(sourceKey) : undefined;
    const submitted = candidate?.text.trim() === message ? candidate : undefined;
    setSending(true); setSaving(false); setError("");
    try {
      const started = await api.start({
        message,
        ...(target ? { conversationId: target } : {}),
        focus: stock,
        ...(options.title ? { title: options.title } : {}),
        ...(skillIds ? { skillIds } : {}),
        analysisMode: effectiveMode,
        ...(activeContext ? { userContext: activeContext } : {}),
        allowPersonalContext: usePersonal
      });
      if (embeddedCode) rememberTConversation(embeddedCode, started.conversationId);
      if (submitted && drafts.get(sourceKey) === submitted) {
        rememberDraft(sourceKey);
        if (mounted.current && draftKey(active.current, embeddedCode) === sourceKey) setDraftValue("");
      }
      // The service may have accepted A after the user selected B. Keep A in the
      // sidebar, but never adopt its ID, draft, history or send lock in B.
      if (mounted.current) void refreshState();
      if (!ownsSend()) return;
      active.current = started.conversationId;
      const destinationKey = draftKey(started.conversationId, embeddedCode);
      const remaining = drafts.get(sourceKey);
      if (options.conversationId === undefined && sourceKey !== destinationKey && remaining) {
        rememberDraft(destinationKey, remaining);
        rememberDraft(sourceKey);
      }
      setActiveId(started.conversationId);
      setDraftValue(drafts.get(destinationKey)?.text ?? "");
      setRun(runningRun(started.runId, started.conversationId));
      const at = new Date().toISOString();
      const question: AgentMessage = { id: `pending-${started.runId}`, role: "user", content: message, at, ...(stock ? { focus: stock } : {}) };
      setThread(current => ({ ...(current?.id === started.conversationId ? current : { id: started.conversationId, title: options.title || message.slice(0, 18), focus: stock, createdAt: at, updatedAt: at, messages: [] }),
        messages: [...(current?.id === started.conversationId ? current.messages : []), question] }));
      const value = await api.conversation(started.conversationId);
      if (ownsSend() && value?.id === started.conversationId) setThread(value);
    } catch (reason) { if (ownsSend()) setError(errorText(reason)); }
    finally { if (ownsSend()) { sendOwner.current = null; setSending(false); } }
  }, [api, analysisMode, embeddedCode, isCurrent, refreshState, setRun, skillIds]);

  useEffect(() => {
    if (!api) return;
    const owner = generation.current;
    let cancelled = false;
    void (async () => {
      const value = await refreshState();
      if (cancelled || !isCurrent(owner)) return;
      if (embeddedFocus) {
        if (embeddedMode === "stock-drawer") {
          const id = (embeddedCode ? tConversations.get(embeddedCode) : undefined)
            || value?.conversations.find(item => item.focus?.code === embeddedFocus.code && !item.title.endsWith(`做T · ${embeddedFocus.code}`))?.id;
          if (id && value?.conversations.some(item => item.id === id)) { void openConversation(id); }
          return;
        }
        const id = tConversations.get(embeddedFocus.code) || value?.conversations.find(item => item.focus?.code === embeddedFocus.code && item.title.endsWith(`做T · ${embeddedFocus.code}`))?.id;
        if (id && value?.conversations.some(item => item.id === id)) { void openConversation(id); return; }
        if (value?.configured && !handoffDone.current) {
          handoffDone.current = true;
          const task = QUICK_TASKS.find(item => item.id === 'intraday')!;
          void send(`${task.prompt(embeddedFocus)} 同时结合历史日K与可获取的分钟K线，检查支撑压力、量能和动能；注明数据日期与周期，历史或缺失数据不得当作当前盘中信号。`, { focus: embeddedFocus, conversationId: null, title: `做T · ${embeddedFocus.code}` });
        }
        return;
      }
      const handoff = handoffDone.current ? null : takeAgentHandoff();
      handoffDone.current = true;
      if (handoff) {
        handoffContextRef.current = handoff.userContext;
        applyFocus(handoff.focus);
        const task = QUICK_TASKS.find(item => item.id === handoff.task) || QUICK_TASKS[0]!;
        const costPrice = typeof handoff.userContext?.costPrice === "number" && handoff.userContext.costPrice > 0
          ? handoff.userContext.costPrice
          : null;
        const customPrompt = typeof handoff.prompt === "string" ? handoff.prompt.trim() : "";
        const promptText = customPrompt || task.prompt(handoff.focus, { costPrice });
        const titleText = handoff.title || (customPrompt ? customPrompt.slice(0, 18) : task.label);
        const shouldAutoSend = Boolean(customPrompt || task.send || costPrice !== null);
        const handoffMode = handoff.analysisMode || task.mode;
        if (value?.configured && shouldAutoSend) {
          void send(promptText, { focus: handoff.focus, conversationId: null, title: titleText, ...(handoffMode ? { analysisMode: handoffMode } : {}), ...(handoff.userContext ? { userContext: handoff.userContext } : {}) });
        } else {
          await openConversation(null);
          setFocus(handoff.focus);
          if (customPrompt || !task.send) setDraft(promptText);
        }
      } else {
        const remembered = pullPendingOrRememberedConversation();
        if (remembered && value?.conversations.some(item => item.id === remembered)) void openConversation(remembered);
      }
    })();
    return () => { cancelled = true; };
    // Entry initialization uses the handlers from this mount. Later selections
    // invalidate it through the same generation used by send and polling.
  }, [api]);

  useEffect(() => {
    if (embeddedFocus || typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    let handoffSeq = 0;
    const onNavigate = () => {
      const handoff = takeAgentHandoff();
      if (handoff) {
        const seq = ++handoffSeq;
        handoffContextRef.current = handoff.userContext;
        applyFocus(handoff.focus);
        const task = QUICK_TASKS.find(item => item.id === handoff.task) || QUICK_TASKS[0]!;
        const costPrice = typeof handoff.userContext?.costPrice === "number" && handoff.userContext.costPrice > 0
          ? handoff.userContext.costPrice
          : null;
        const customPrompt = typeof handoff.prompt === "string" ? handoff.prompt.trim() : "";
        const promptText = customPrompt || task.prompt(handoff.focus, { costPrice });
        const titleText = handoff.title || (customPrompt ? customPrompt.slice(0, 18) : task.label);
        const shouldAutoSend = Boolean(customPrompt || task.send || costPrice !== null);
        const handoffMode = handoff.analysisMode || task.mode;
        if (state?.configured && shouldAutoSend) {
          void send(promptText, { focus: handoff.focus, conversationId: null, title: titleText, ...(handoffMode ? { analysisMode: handoffMode } : {}), ...(handoff.userContext ? { userContext: handoff.userContext } : {}) });
        } else {
          void openConversation(null).then(() => {
            if (!mounted.current || handoffSeq !== seq) return;
            setFocus(handoff.focus);
            handoffContextRef.current = handoff.userContext;
            if (customPrompt || !task.send) setDraft(promptText);
          });
        }
        return;
      }
      handoffSeq += 1;
      const remembered = pullPendingOrRememberedConversation();
      if (remembered && remembered !== active.current) {
        void openConversation(remembered);
      }
    };
    window.addEventListener("a-stock-radar:agent-navigate", onNavigate);
    return () => {
      handoffSeq += 1;
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("a-stock-radar:agent-navigate", onNavigate);
      }
    };
  }, [applyFocus, embeddedFocus, openConversation, send, setDraft, setFocus, state?.configured]);

  useEffect(() => {
    if (!api || !run || run.status !== "running" || sending) return;
    const owner = generation.current;
    const { runId, conversationId } = run;
    const deliverTerminal = (conversation: AgentConversation | null, value: AgentRun) => {
      transcriptRevision.current += 1;
      setThread(current => {
        const at = value.message?.at || value.startedAt;
        const base = conversation?.id === conversationId ? conversation : current?.id === conversationId ? current
          : { id: conversationId, title: conversationId, focus: value.message?.focus || null, createdAt: at, updatedAt: at, messages: [] };
        const message = value.message;
        return { ...base, runningRunId: undefined, ...(value.persistenceError ? { persistenceError: value.persistenceError } : {}),
          messages: message && !base.messages.some(item => item.id === message.id) ? [...base.messages, message] : base.messages };
      });
    };
    let stopped = false, inFlight = false, finished = false, consecutiveErrors = 0;
    let timer = 0;
    const ownsRun = () => !stopped && isCurrent(owner) && active.current === conversationId && currentRun.current?.runId === runId;
    const tick = whenVisible(async () => {
      if (!ownsRun() || inFlight || finished) return;
      inFlight = true;
      let terminal: AgentRun | null = null;
      try {
        const value = await api.poll(runId);
        if (!ownsRun()) return;
        consecutiveErrors = 0;
        if (value.status === "running") {
          const liveText = pendingTokenText ?? currentRun.current?.streamText ?? "";
          const polledText = value.streamText ?? "";
          const mergedStreamText = liveText.length > polledText.length && liveText.startsWith(polledText)
            ? liveText
            : polledText;
          setRun({ ...value, streamText: mergedStreamText });
          return;
        }
        terminal = value; finished = true;
        // Keep the effect alive until its final IPC read is delivered. Updating
        // run.status first would clean up this very request on the next render.
        const conversation = await api.conversation(conversationId);
        if (!ownsRun()) return;
        deliverTerminal(conversation, value);
        setRun(null); void refreshState();
      } catch (reason) {
        if (!ownsRun()) return;
        const gone = /已结束或已过期|AGENT_RUN_GONE/.test(String(reason));
        consecutiveErrors += 1;
        setError(gone ? "上次的对话运行已中断或已过期，请重新发送" : errorText(reason));
        if (terminal) {
          deliverTerminal(null, terminal);
          setRun(null); void refreshState();
        } else if (gone || consecutiveErrors >= 3) {
          finished = true;
          stopped = true;
          window.clearInterval(timer);
          setRun(null);
          void refreshState();
        }
      } finally { inFlight = false; }
    });
    let rafId: number | null = null;
    let pendingTokenText: string | null = null;
    const flushToken = () => {
      rafId = null;
      if (stopped || pendingTokenText === null) return;
      const text = pendingTokenText;
      pendingTokenText = null;
      const prev = currentRun.current;
      if (!prev || prev.runId !== runId || prev.status !== "running") return;
      if (prev.streamText !== text) setRun({ ...prev, streamText: text });
    };
    const cancelPendingToken = () => {
      if (rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      rafId = null;
      pendingTokenText = null;
    };
    const unsubscribeStream = typeof window !== "undefined" && window.stockApi?.ai?.onStream
      ? window.stockApi.ai.onStream(event => {
          if (!ownsRun() || event.channel !== "agent" || event.runId !== runId) return;
          const prev = currentRun.current;
          if (!prev || prev.runId !== runId || prev.status !== "running") return;
          if (event.phase === "step" && Array.isArray(event.steps)) {
            if (pendingTokenText !== null) {
              const latestText = pendingTokenText;
              cancelPendingToken();
              setRun({ ...prev, streamText: latestText, steps: event.steps });
            } else {
              setRun({ ...prev, steps: event.steps });
            }
          } else if (event.phase === "token" && typeof event.text === "string" && event.text) {
            pendingTokenText = event.text;
            if (rafId === null) {
              if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
                rafId = window.requestAnimationFrame(flushToken);
              } else {
                flushToken();
              }
            }
          }
        })
      : undefined;
    // Active AI run progress continues polling briefly while minimized so completed replies are ready on return.
    timer = window.setInterval(() => { void tick(); }, POLL_MS);
    void tick();
    return () => { stopped = true; cancelPendingToken(); window.clearInterval(timer); unsubscribeStream?.(); };
    // run's progress fields may change without replacing the polling owner.
  }, [api, run?.runId, run?.status, sending, isCurrent, refreshState, setRun]);

  const stop = async () => {
    const value = currentRun.current, owner = generation.current;
    if (!api || !value) return;
    try { await api.cancel(value.runId); }
    catch (reason) { if (isCurrent(owner) && currentRun.current?.runId === value.runId) setError(errorText(reason)); }
  };
  const remove = async (id: string) => {
    if (!api) return;
    if (confirmDelete !== id) { setConfirmDelete(id); return; }
    const owner = generation.current;
    try {
      const value = await api.remove(id);
      rememberDraft(draftKey(id));
      if (!mounted.current) return;
      setState(value);
      if (active.current === id) void openConversation(null);
      else if (isCurrent(owner)) setConfirmDelete(null);
    } catch (reason) { if (isCurrent(owner)) setError(errorText(reason)); }
  };
  const retryPersistence = async () => {
    if (!api || saving) return;
    const owner = generation.current, id = active.current;
    setSaving(true); setError("");
    try {
      const value = await api.settings({});
      if (!mounted.current) return;
      if (!isCurrent(owner)) { void refreshState(); return; }
      setState(value);
      if (id) {
        const revision = transcriptRevision.current;
        const conversation = await api.conversation(id);
        if (isCurrent(owner) && revision === transcriptRevision.current && conversation?.id === id) setThread(conversation);
      }
    } catch (reason) { if (isCurrent(owner)) setError(errorText(reason)); }
    finally { if (isCurrent(owner)) setSaving(false); }
  };
  const persistenceError = thread?.persistenceError || thread?.messages.find(message => message.persistenceError)?.persistenceError || run?.persistenceError || state?.persistenceError;

  const hasDraft = (id: string) => Boolean(drafts.get(draftKey(id))?.text.trim());

  const chooseAnalysisMode = useCallback(async (mode: AgentAnalysisMode) => {
    const previous = analysisMode;
    const request = ++stateRequest.current;
    setAnalysisMode(mode);
    if (!api) return;
    try {
      const value = await api.settings({ analysisMode: mode });
      if (!mounted.current || request !== stateRequest.current) return;
      setStateValue(value);
      if (value.analysisMode === "roundtable" || value.analysisMode === "deep" || value.analysisMode === "quick") setAnalysisMode(value.analysisMode);
    } catch (reason) {
      if (!mounted.current || request !== stateRequest.current) return;
      setAnalysisMode(previous);
      setError(errorText(reason));
    }
  }, [analysisMode, api]);

  return { state, setState, loadError, refreshState, activeId, thread, focus, setFocus, draft, setDraft, hasDraft, run, error, setError, sending, saving, persistenceError, retryPersistence,
    confirmDelete, skillIds, setSkillIds, analysisMode, chooseAnalysisMode, openConversation, send, stop, remove, running: run?.status === "running" };
}
