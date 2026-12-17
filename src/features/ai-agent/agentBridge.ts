import { inferAssetType } from "../../domain/securityIdentifiers";

export const MARKET_FOCUS: AgentFocus = { kind: "market", code: "", name: "大盘" };

/** 识别 6 位代码 A 股、场内基金（ETF/LOF/REITs）与可转债。 */
export function focusFromSecurity(security: { code?: string; name?: string; assetType?: string | undefined } | null | undefined): AgentFocus | null {
  const code = String(security?.code || "");
  if (!/^\d{6}$/.test(code)) return null;
  if (security?.assetType && security.assetType !== "stock" && security.assetType !== "etf" && security.assetType !== "convertibleBond") return null;
  const isEtf = security?.assetType === "etf" || (!security?.assetType && /^(?:5\d{5}|15\d{4}|16\d{4}|18[04]\d{3})$/.test(code));
  const name = String(security?.name || code).replace(/\s+/g, "").slice(0, 12) || code;
  return isEtf ? { kind: "etf", code, name } : { code, name };
}

// 从个股页「AI 问股深入分析」带股票过来：App 注册打开方法，个股页只在有打开方法时显示按钮。
export type AgentHandoff = {
  focus: AgentFocus;
  task: string;
  prompt?: string | undefined;
  title?: string | undefined;
  analysisMode?: AgentAnalysisMode | undefined;
  userContext?: Record<string, unknown> | undefined;
};
let pending: AgentHandoff | null = null;
let opener: (() => void) | null = null;
export function registerAgentOpener(open: (() => void) | null) { opener = open; }
export function canOpenAgent() { return Boolean(opener); }
function notifyAgentNavigate() {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
    try { window.dispatchEvent(new CustomEvent("a-stock-radar:agent-navigate")); } catch { /* ignore */ }
  }
}
/** 只切到 AI 问股页（要打开哪段对话由调用方事先记好）。 */
export function openAgentPage() { if (!opener) return false; opener(); notifyAgentNavigate(); return true; }

let pendingConversationId: string | null = null;
/** 从别的页面（如随心记）打开 AI 问股里的某段对话接着追问。 */
export function openAgentConversation(id: string) {
  pendingConversationId = id;
  return openAgentPage();
}
export function consumePendingAgentConversation(): string | null {
  const id = pendingConversationId;
  pendingConversationId = null;
  return id;
}
export function openAgentFor(security: { code: string; name: string; assetType?: string | undefined }, task = "full", userContext?: Record<string, unknown>) {
  // ETF 详情页带过来的要保留 etf 类型，走 etf_quote 预读和 ETF 快捷问题；其余按个股处理。
  const effectiveAssetType = security.assetType ?? inferAssetType(security.code);
  const focus = focusFromSecurity({ code: security.code, name: security.name, assetType: effectiveAssetType === "etf" ? "etf" : "stock" });
  if (!focus || !opener) return false;
  pending = { focus, task, ...(userContext && Object.keys(userContext).length ? { userContext } : {}) };
  opener();
  notifyAgentNavigate();
  return true;
}
/** 带着具体场景定制问题跳转到 AI 问股（如多股同列横向对比、炸板分歧诊断、多因子选股复核、大盘快讯解读）。 */
export function openAgentWithPrompt(
  target: { code: string; name: string; assetType?: string | undefined } | { kind: "market"; name?: string | undefined },
  prompt: string,
  options?: { title?: string | undefined; analysisMode?: AgentAnalysisMode | undefined; userContext?: Record<string, unknown> | undefined }
) {
  const focus: AgentFocus | null = "kind" in target
    ? MARKET_FOCUS
    : focusFromSecurity({ code: target.code, name: target.name, assetType: target.assetType === "etf" ? "etf" : "stock" });
  const cleanPrompt = String(prompt || "").trim().slice(0, 2000);
  const cleanTitle = String(options?.title || "").trim().slice(0, 32);
  if (!focus || !cleanPrompt || !opener) return false;
  pending = {
    focus,
    task: "custom",
    prompt: cleanPrompt,
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(options?.analysisMode ? { analysisMode: options.analysisMode } : {}),
    ...(options?.userContext && Object.keys(options.userContext).length ? { userContext: options.userContext } : {})
  };
  opener();
  notifyAgentNavigate();
  return true;
}
export function openAgentForMarket(task = "market_regime") {
  if (!opener) return false;
  pending = { focus: MARKET_FOCUS, task };
  opener();
  notifyAgentNavigate();
  return true;
}
export function openAgentForSector(name: string, task = "sector_view") {
  const clean = String(name || "").replace(/\s+/g, "").slice(0, 12);
  if (!clean || !opener) return false;
  pending = { focus: { kind: "sector", code: "", name: clean }, task };
  opener();
  notifyAgentNavigate();
  return true;
}
export function takeAgentHandoff(): AgentHandoff | null {
  const value = pending;
  pending = null;
  return value;
}
