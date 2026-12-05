import { BellRing, Repeat, Rss, Target, type LucideIcon } from "lucide-react";

// 「多因子选股」是找股票的工具，已挪到「选股」页的页签里；这里只留「跟踪、核对、提醒」类的工具。
export type DecisionTab = "signals" | "alerts" | "rotation" | "feeds";

export const DECISION_TABS: Array<{ id: DecisionTab; label: string; hint: string; icon: LucideIcon }> = [
  { id: "signals", label: "AI 建议", hint: "AI 给过的每条买卖建议，到期自动核对对错", icon: Target },
  { id: "alerts", label: "指标预警", hint: "均线、MACD、KDJ、RSI、CCI 条件触发就提醒", icon: BellRing },
  { id: "rotation", label: "ETF 轮动", hint: "双动量规则的最新信号与回测", icon: Repeat },
  { id: "feeds", label: "资讯源", hint: "给 AI 问股添加 RSS 资讯", icon: Rss }
];

// 记住上次停在哪个页签：从这里点开个股再返回，或从 AI 问股跳过来时，不用重新找。
let remembered: DecisionTab = "signals";
const listeners = new Set<(tab: DecisionTab) => void>();
export const rememberedDecisionTab = (): DecisionTab => remembered;
export function rememberDecisionTab(tab: DecisionTab) { remembered = tab; }
/** 其他页面跳到跟踪核对前调用，指定要打开的页签。 */
export function openDecisionTab(tab: DecisionTab) {
  remembered = tab;
  listeners.forEach(fn => fn(tab));
}
export function subscribeDecisionTab(listener: (tab: DecisionTab) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
