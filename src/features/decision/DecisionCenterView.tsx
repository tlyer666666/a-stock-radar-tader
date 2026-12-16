import "../../styles/routes/decision-center-theme.css";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { PageHeading } from "../../components/terminal/TerminalPrimitives";
import { WorkspaceErrorBoundary } from "../../components/AppErrorBoundary";
import DecisionSignalsPanel from "../ai-agent/DecisionSignalsPanel";
import FeedsPanel from "../ai-agent/FeedsPanel";
import AlertRulesPanel from "../collections/AlertRulesPanel";
import EtfRotationPanel from "../etf/EtfRotationPanel";
import { DECISION_TABS, rememberedDecisionTab, rememberDecisionTab, subscribeDecisionTab, type DecisionTab } from "./decisionTabs";

/**
 * 跟踪核对（原「决策中心」）：把「记下来、到期核对、条件提醒」的工具收在一处——
 * AI 建议（可追踪、可事后验证）、指标预警、ETF 轮动，以及给 AI 用的自订资讯源。
 * 多因子选股属于找股票，已挪到「选股」页。看过的页签保持挂载，切换页签不丢正在看的结果。
 */
export default function DecisionCenterView({ onOpenStock }: { onOpenStock?: ((security: Security) => void) | undefined }) {
  const [tab, setTabState] = useState<DecisionTab>(rememberedDecisionTab);
  const [visited, setVisited] = useState<Set<DecisionTab>>(() => new Set([rememberedDecisionTab()]));
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useEffect(() => subscribeDecisionTab(next => {
    setTabState(next);
    setVisited(current => current.has(next) ? current : new Set([...current, next]));
  }), []);
  const setTab = (next: DecisionTab) => { rememberDecisionTab(next); setTabState(next); setVisited(current => current.has(next) ? current : new Set([...current, next])); };
  const active = DECISION_TABS.find(item => item.id === tab)!;
  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = DECISION_TABS.findIndex(item => item.id === tab);
    if (currentIndex < 0) return;
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % DECISION_TABS.length;
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + DECISION_TABS.length) % DECISION_TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = DECISION_TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = DECISION_TABS[nextIndex]!;
    setTab(next.id);
    tabRefs.current[nextIndex]?.focus();
  };
  const panelContent = (id: DecisionTab): ReactNode => {
    switch (id) {
      case "signals": return <DecisionSignalsPanel onOpenStock={onOpenStock} active={tab === "signals"} />;
      case "alerts": return <AlertRulesPanel active={tab === "alerts"} />;
      case "rotation": return <EtfRotationPanel onOpen={onOpenStock} active={tab === "rotation"} />;
      case "feeds": return <FeedsPanel />;
    }
  };
  return <div className="decision-center">
    <PageHeading title="跟踪核对" description="AI 给过的买卖建议都记在这里，到期自动核对对没对；指标预警和 ETF 轮动按固定规则出信号。只给信号，不下单。" />
    <div className="decision-tabs-bar">
      <div className="decision-tabs" role="tablist" aria-label="跟踪核对功能" onKeyDown={handleTabKeyDown}>
        {DECISION_TABS.map((item, index) => <button key={item.id} ref={node => { tabRefs.current[index] = node; }} type="button" role="tab" id={`decision-tab-${item.id}`} aria-selected={tab === item.id} aria-controls={`decision-panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1}
          className={tab === item.id ? "active" : ""} onClick={() => setTab(item.id)}><item.icon size={15} />{item.label}</button>)}
      </div>
      <p className="decision-tab-hint">{active.hint}</p>
    </div>
    {DECISION_TABS.map(item => <div key={item.id} id={`decision-panel-${item.id}`} role="tabpanel" aria-labelledby={`decision-tab-${item.id}`} hidden={tab !== item.id}>
      {visited.has(item.id)
        ? <WorkspaceErrorBoundary key={item.id} compact label={`跟踪核对·${item.label}`}>{panelContent(item.id)}</WorkspaceErrorBoundary>
        : null}
    </div>)}
  </div>;
}
