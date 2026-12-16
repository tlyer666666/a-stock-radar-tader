import "../../styles/routes/ai-review-shared.css";
import { useEffect, useRef, useState } from "react";
import { Bot, LoaderCircle, MessagesSquare, RefreshCw, Sparkles } from "lucide-react";
import { canOpenAgent, openAgentWithPrompt } from "../ai-agent/agentModel";
import { aiErrorMessage, formatAiStamp } from "../strategy-selection/aiSelectionModel";

const INTERPRET_VERDICT_TONE: Record<string, string> = {
  进攻接力: "strong",
  只做前排低吸: "good",
  去弱留强控手: "warn",
  退潮防守: "weak"
};

/**
 * 页面上的「AI 解读」（涨停生态、炸板观察、板块强度）：把本页已有的数据交给 AI 写要点、风险和观察点。
 * 打开时只读本机已保存的解读；点按钮才调用模型。
 */
export function AiInterpretPanel({ kind, asOfDate, getData, compact = false, disabled = false }: {
  kind: AiInterpretKind; asOfDate?: string | undefined; getData: () => unknown; compact?: boolean;
  /** 页面数据还没加载好时按钮不可用（面板照常占位，避免数据到达时页面跳动）。 */
  disabled?: boolean;
}) {
  const api = typeof window === "undefined" ? undefined : window.stockApi?.ai;
  const [value, setValue] = useState<AiInterpretation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [configured, setConfigured] = useState(true);
  const [liveText, setLiveText] = useState("");
  const generation = useRef(0);
  const cacheRevision = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    const cachedAt = cacheRevision.current;
    const stop = () => { generation.current += 1; };
    setValue(null); setBusy(false); setError(""); setLiveText("");
    if (!api?.cachedInterpret) return stop;
    void api.status().then(status => { if (generation.current === current) setConfigured(status.configured); }).catch(() => undefined /* optional AI status */);
    void api.cachedInterpret({ kind, ...(asOfDate ? { asOfDate } : {}) }).then(result => { if (generation.current === current && cacheRevision.current === cachedAt) setValue(result); }).catch(() => undefined /* optional AI interpret cache */);
    return stop;
  }, [api, kind, asOfDate]);

  useEffect(() => {
    if (!api?.status || typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const onMasterUnlocked = () => {
      const current = generation.current;
      void api.status().then(status => {
        if (generation.current === current) setConfigured(status.configured);
      }).catch(() => undefined /* optional AI status */);
    };
    window.addEventListener("a-stock-radar:master-unlocked", onMasterUnlocked);
    return () => {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("a-stock-radar:master-unlocked", onMasterUnlocked);
      }
    };
  }, [api]);

  useEffect(() => {
    if (!busy || !api?.onStream) return;
    return api.onStream(event => {
      if (event.channel === "interpret" && event.kind === kind && event.phase === "token" && typeof event.text === "string" && event.text) {
        setLiveText(event.text);
      }
    });
  }, [api, busy, kind]);

  if (!api?.interpret) return null;
  const run = async () => {
    if (busy || !api.interpret) return;
    const current = generation.current;
    cacheRevision.current += 1; // An initial cache read must not overwrite this explicit request.
    setBusy(true); setError(""); setLiveText("");
    try {
      const result = await api.interpret({ kind, data: getData(), ...(asOfDate ? { asOfDate } : {}), force: Boolean(value) });
      if (generation.current === current) setValue(result);
    } catch (reason) { if (generation.current === current) setError(aiErrorMessage(reason)); }
    finally { if (generation.current === current) { setBusy(false); setLiveText(""); } }
  };

  const canJumpAi = typeof window !== "undefined" && typeof window.__aStockOpenSettings === "function";
  const jumpToAgent = () => {
    if (!value) return;
    const prompt = [
      `结合「${value.title}」最新 AI 解读继续做 CIO 高确定性深挖：`,
      value.verdict ? `当前硬裁决：${value.verdict}` : "",
      `核心结论：${value.headline}`,
      value.soleFocus ? `最确定主攻口：${value.soleFocus}` : "",
      value.soleTrap ? `最大亏钱坑：${value.soleTrap}` : "",
      "请拒绝骑墙，直接拆解明日最值得盯的 2–3 只前排锚点标的和唯一认错线。"
    ].filter(Boolean).join("\n");
    openAgentWithPrompt({ kind: "market", name: "大盘" }, prompt, { title: `${value.title}深挖`, analysisMode: "roundtable" });
  };
  return <section className={`panel ai-interpret ${compact ? "compact" : ""}`} aria-label="AI 解读">
    <header className="ai-stock-review-head">
      <div><Bot size={17} /><span><b>AI 解读</b><small>{!configured ? "未配置模型：到「设置 → AI 助手」添加模型配置" : disabled ? "本页数据加载后可用" : "基于本页实盘统计给出唯一高确定性裁决、主攻口与亏钱坑"}</small></span></div>
      <div className="ai-selection-actions">
        {!configured && canJumpAi && <button type="button" className="secondary-btn" onClick={() => window.__aStockOpenSettings?.("ai")}>去配置 AI</button>}
        {value && canOpenAgent() && <button type="button" className="secondary-btn" disabled={!configured || busy} onClick={jumpToAgent}><MessagesSquare size={14} />转问股深挖</button>}
        <button type="button" className="secondary-btn" onClick={() => void run()} disabled={!configured || busy || disabled}>
          {busy ? <LoaderCircle size={15} className="spin" /> : value ? <RefreshCw size={15} /> : <Sparkles size={15} />}{busy ? "解读中…" : value ? "重新解读" : "AI 解读"}</button>
      </div>
    </header>
    {error && <div className="test-result fail" role="alert"><span />{error}{canJumpAi && /Key|密钥|鉴权|401|402|403|404|余额|模型|配置/i.test(error) && <button type="button" className="link-btn" onClick={() => window.__aStockOpenSettings?.("ai")}>前往 AI 设置</button>}</div>}
    {busy && liveText && <div className="ai-stream-preview" aria-live="polite"><p className="ai-stream-text">{liveText}</p></div>}
    {value && <article className="ai-summary">
      <h3>
        {value.verdict && <em className={`ai-primary-verdict ${INTERPRET_VERDICT_TONE[value.verdict] || ""}`}>{value.verdict}</em>}
        {value.headline || `${value.title}解读`}
        {kind !== "sectors" && <small>{value.asOfDate ? `数据日 ${value.asOfDate} · ` : ""}{value.model} · {formatAiStamp(value.generatedAt, "--")}{value.cached ? " · 本机已保存" : ""}</small>}
      </h3>
      {(value.soleFocus || value.soleTrap) && (
        <div className="ai-primary-call-grid">
          {value.soleFocus && <div className="ai-primary-cell focus"><b>最确定主攻口</b><span>{value.soleFocus}</span></div>}
          {value.soleTrap && <div className="ai-primary-cell trap"><b>最确定亏钱坑</b><span>{value.soleTrap}</span></div>}
        </div>
      )}
      {value.summary && <p>{value.summary}</p>}
      {!!value.points.length && <div className="ai-summary-row"><b>要点</b><ul>{value.points.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
      {!!value.risks.length && <div className="ai-summary-row"><b>风险</b><ul>{value.risks.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
      {!!value.watch.length && <div className="ai-summary-row"><b>接下来看</b><ul>{value.watch.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
      <p className="ai-selection-note">AI 只依据本页数据判断，可能出错，仅供参考，不构成投资建议。</p>
    </article>}
  </section>;
}
