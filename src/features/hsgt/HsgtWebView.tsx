import "../../styles/routes/hsgt-theme.css";
import "../../styles/routes/sectors-theme.css";
import "../../styles/routes/ai-review-shared.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ExternalLink, Home, LogIn, LogOut, RefreshCw } from "lucide-react";

import { startVisibleInterval } from "../../visiblePolling";
import { useHsgtOverlayCount } from "./overlayContext";

type Bounds = { x: number; y: number; width: number; height: number };
type Action = "home" | "login" | "reload" | "back" | "external" | "logout";

export const HSGT_DOM_OVERLAY_SELECTOR =
  'dialog[open], [aria-modal="true"]:not(dialog):not([hidden]), [role="dialog"]:not(dialog):not([hidden]), .toast-stack:not(:empty), .suggestions, .copilot-popover, .notes-popup-stack, [role="menu"]:not([hidden]), details[open].limit-columns-settings, details[open].page-heading-help, .ai-framework-picker.is-open, .sector-suggestions:not(:empty), .mw-agent-drawer, [data-overlay="open"]';

/** 占位区域与可见区域（滚动容器、窗口）的交集：网页视图不会盖到导航栏或标题栏上。 */
export function visibleBounds(rect: Bounds, clips: Bounds[]): Bounds | null {
  let left = rect.x, top = rect.y, right = rect.x + rect.width, bottom = rect.y + rect.height;
  for (const clip of clips) {
    left = Math.max(left, clip.x); top = Math.max(top, clip.y);
    right = Math.min(right, clip.x + clip.width); bottom = Math.min(bottom, clip.y + clip.height);
  }
  const width = Math.floor(right - left), height = Math.floor(bottom - top);
  return width >= 50 && height >= 50 ? { x: Math.round(left), y: Math.round(top), width, height } : null;
}

function scrollClips(element: HTMLElement): Bounds[] {
  const clips: Bounds[] = [{ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }];
  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|hidden)/.test(`${style.overflow}${style.overflowY}${style.overflowX}`)) {
      const rect = node.getBoundingClientRect();
      clips.push({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
    }
  }
  return clips;
}

/**
 * 「沪深港通」：同花顺数据中心沪深港通网页原样嵌入（北向/南向资金、陆股通指数成分股资金流向、成交榜）。
 * 网页在独立会话里运行，同花顺账号由用户在网页里自己登录；登录状态保存在本机，软件不读取账号信息。
 */
export default function HsgtWebView({ onOpenStock }: { onOpenStock?: ((code: string) => void) | undefined } = {}) {
  const api = typeof window === "undefined" ? undefined : window.stockApi?.thsWeb;
  const frame = useRef<HTMLDivElement | null>(null);
  const shown = useRef(false);
  const lastBounds = useRef("");
  const lastRetryAt = useRef(0);
  const lastFailedAction = useRef<"show" | "bounds" | "hide" | null>(null);
  const revision = useRef(0);
  const [state, setState] = useState<ThsWebState | null>(null);
  const [busy, setBusy] = useState(false);
  const overlayCount = useHsgtOverlayCount();
  const overlayCountRef = useRef(overlayCount);
  overlayCountRef.current = overlayCount;

  const measure = useCallback((): Bounds | null => {
    const element = frame.current;
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return visibleBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height }, scrollClips(element));
  }, []);

  const sync = useCallback(() => {
    if (!api) return;
    // Native child surfaces sit above HTML regardless of their CSS z-index.
    const domOverlay = document.querySelector(HSGT_DOM_OVERLAY_SELECTOR);
    const overlay = overlayCountRef.current > 0 || Boolean(domOverlay);
    const bounds = document.hidden || overlay ? null : measure();
    const key = bounds ? JSON.stringify(bounds) : "";
    if (lastBounds.current === key && shown.current === Boolean(bounds)) return;
    const wasShown = shown.current;
    const actionKind: "show" | "bounds" | "hide" = !bounds ? "hide" : wasShown ? "bounds" : "show";
    // IPC 失败后的重试退避仅限制同一失败动作的重复重试；当页面已展示且需要立刻隐藏（弹层/切后台）时永不阻断。
    const urgentHide = !bounds && wasShown && lastFailedAction.current !== "hide";
    if (
      !urgentHide &&
      lastBounds.current === "retry" &&
      lastFailedAction.current === actionKind &&
      Date.now() - lastRetryAt.current < 1500
    ) {
      return;
    }
    shown.current = Boolean(bounds);
    lastBounds.current = key;
    const ticket = ++revision.current;
    const action = !bounds ? api.hide() : wasShown ? api.setBounds({bounds}) : api.show({bounds});
    void action.then(next => {
      if (revision.current !== ticket) return;
      shown.current = next.open;
      if (bounds && !next.open) {
        lastBounds.current = "retry";
        lastFailedAction.current = actionKind;
        lastRetryAt.current = Date.now();
      } else {
        lastFailedAction.current = null;
        lastRetryAt.current = 0;
      }
      setState(prev => (
        prev &&
        prev.open === next.open &&
        prev.canGoBack === next.canGoBack &&
        prev.loading === next.loading &&
        prev.error === next.error &&
        prev.detectedStockCode === next.detectedStockCode &&
        prev.url === next.url
          ? prev
          : next
      ));
    }).catch(() => {
      if (revision.current !== ticket) return;
      // Keep a failed hide eligible for retry too.
      shown.current = wasShown;
      lastBounds.current = "retry";
      lastFailedAction.current = actionKind;
      lastRetryAt.current = Date.now();
    });
  }, [api, measure]);

  useLayoutEffect(() => {
    if (!api) return;
    let frameRequest = 0;
    const schedule = () => {
      if (!frameRequest) frameRequest = requestAnimationFrame(() => { frameRequest = 0; sync(); });
    };
    sync();
    const observer = new ResizeObserver(schedule);
    const observed = new Set<Element>();
    const observeTarget = (el: Element | null | undefined) => {
      if (!el || observed.has(el)) return;
      observed.add(el);
      observer.observe(el);
    };
    const frameEl = frame.current;
    observeTarget(frameEl);
    observeTarget(frameEl?.parentElement);
    observeTarget(typeof frameEl?.closest === "function" ? frameEl.closest(".page") : null);
    observeTarget(typeof document !== "undefined" ? document.documentElement : null);
    const overlays = new MutationObserver(schedule);
    overlays.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "hidden", "aria-modal", "data-overlay", "class"] });
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      cancelAnimationFrame(frameRequest);
      observer.disconnect();
      overlays.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      revision.current++;
      shown.current = false;
      lastBounds.current = "";
      lastFailedAction.current = null;
      lastRetryAt.current = 0;
      void api.hide().catch(() => {});
    };
  }, [api, sync]);

  useLayoutEffect(() => {
    if (!api) return;
    sync();
  }, [api, overlayCount, sync]);

  useEffect(() => {
    if (!api) return;
    let pending = false, mounted = true;
    const stop = startVisibleInterval(async () => {
      if (pending) return;
      sync();
      if (!shown.current) return;
      const ticket = revision.current;
      pending = true;
      try {
        const current = await api.state();
        if (mounted && ticket === revision.current) {
          setState(current);
          if (!current.open) { shown.current = false; lastBounds.current = ""; lastFailedAction.current = null; }
        }
      } catch { /* Retry on the next visible poll. */ }
      finally { pending = false; }
    }, 5000);
    return () => { mounted = false; stop(); };
  }, [api, sync]);

  const run = async (action: Action) => {
    if (!api || busy) return;
    setBusy(true);
    try { setState(await api.command({ action })); } catch { /* 网页操作失败时保留当前页面 */ } finally { setBusy(false); }
  };

  if (!api) return <div className="hsgt-workspace">
    <div className="page-heading"><div className="page-heading-identity"><h1>沪深港通</h1></div></div>
    <p className="empty-inline">沪深港通网页只在桌面版里打开（浏览器预览不嵌入同花顺网页）。</p>
  </div>;

  const detectedStockCode = state?.detectedStockCode || "";

  return <div className="hsgt-workspace">
    <div className="page-heading">
      <div className="page-heading-identity"><h1>沪深港通</h1></div>
      <div className="heading-actions hsgt-actions">
        {detectedStockCode && (
          <button
            type="button"
            className="primary-btn"
            onClick={() => onOpenStock?.(detectedStockCode)}
          >
            在本软件打开 {detectedStockCode} 深度分析
          </button>
        )}
        <button type="button" className="secondary-btn" onClick={() => void run("back")} disabled={busy || !state?.canGoBack}><ArrowLeft size={15} />后退</button>
        <button type="button" className="secondary-btn" onClick={() => void run("home")} disabled={busy}><Home size={15} />沪深港通首页</button>
        <button type="button" className="secondary-btn" onClick={() => void run("reload")} disabled={busy}><RefreshCw size={15} className={state?.loading ? "spin" : ""} />刷新</button>
        <button type="button" className="secondary-btn" onClick={() => void run("login")} disabled={busy}><LogIn size={15} />登录同花顺</button>
        <button type="button" className="secondary-btn" onClick={() => void run("external")} disabled={busy}><ExternalLink size={15} />在浏览器打开</button>
        <button type="button" className="secondary-btn" onClick={() => void run("logout")} disabled={busy} title="清除这个网页里的同花顺登录状态"><LogOut size={15} />退出登录</button>
      </div>
    </div>
    <p className="hsgt-note">同花顺数据中心原网页：北向/南向资金、陆股通指数成分股资金流向、个股成交榜；资金流向曲线如果空白，请先点「登录同花顺」登录账号。账号在网页里自己登录，登录状态只保存在本机。{state?.error ? <b className="hsgt-error"> 页面加载失败：{state.error}，可点「刷新」重试。</b> : null}</p>
    <div ref={frame} className="hsgt-web-frame" aria-label="同花顺沪深港通网页">
      {!state?.open && <span className="empty-inline">正在打开同花顺沪深港通网页…</span>}
    </div>
  </div>;
}
