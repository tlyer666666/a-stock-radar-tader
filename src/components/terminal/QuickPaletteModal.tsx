import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Command, Compass, Search, TrendingUp, X, Zap } from "lucide-react";
import { buildPaletteEntries, type PaletteActionItem, type PaletteEntry } from "./quickPaletteModel";
import { inferAssetType, inferSecid } from "../../domain/securityIdentifiers";
import { canOpenAgent, openAgentFor } from "../../features/ai-agent/agentModel";

type QuickPaletteProps = {
  open: boolean;
  onClose: () => void;
  views: PaletteActionItem[];
  commands: PaletteActionItem[];
  holdings: HoldingItem[];
  favorites: WatchItem[];
  watchlist: WatchItem[];
  recentStocks?: Security[] | undefined;
  privacyMask?: boolean | undefined;
  onNavigateView: (viewId: string) => void;
  onOpenStock: (security: Security) => void;
  onRunCommand: (commandId: string) => void;
};

export default function QuickPaletteModal({
  open,
  onClose,
  views,
  commands,
  holdings,
  favorites,
  watchlist,
  recentStocks,
  privacyMask,
  onNavigateView,
  onOpenStock,
  onRunCommand
}: QuickPaletteProps) {
  const [query, setQuery] = useState("");
  const [remoteStocks, setRemoteStocks] = useState<Security[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const searchGeneration = useRef(0);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setRemoteStocks([]);
      setActiveIndex(0);
      return;
    }
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }
    const dialog = dialogRef.current;
    if (dialog && !dialog.open && typeof dialog.showModal === "function") {
      try {
        dialog.showModal();
      } catch {
        // fallback for environments without native showModal support
      }
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(timer);
      if (dialog?.open) dialog.close();
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === "function" && prev.isConnected !== false) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed || !window.stockApi?.search) {
      setRemoteStocks([]);
      return;
    }
    const reqId = ++searchGeneration.current;
    const timer = window.setTimeout(() => {
      void window.stockApi
        .search(trimmed)
        .then(res => {
          if (searchGeneration.current !== reqId) return;
          setRemoteStocks(Array.isArray(res) ? res.slice(0, 8) : []);
        })
        .catch(() => {
          if (searchGeneration.current === reqId) setRemoteStocks([]);
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, query]);

  const entries = useMemo(
    () =>
      buildPaletteEntries({
        query,
        views,
        commands,
        holdings,
        favorites,
        watchlist,
        ...(recentStocks ? { recentStocks } : {}),
        remoteStocks,
        privacyMask
      }),
    [query, views, commands, holdings, favorites, watchlist, recentStocks, remoteStocks, privacyMask]
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query, entries.length]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const node = document.getElementById(`quick-palette-opt-${activeIndex}`);
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeIndex]);

  const executeEntry = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    onClose();
    if (entry.kind === "stock") onOpenStock(entry.security);
    else if (entry.kind === "view") onNavigateView(entry.viewId);
    else onRunCommand(entry.commandId);
  };

  if (!open) return null;

  const activeOptionId = entries[activeIndex] ? `quick-palette-opt-${activeIndex}` : undefined;

  return (
    <dialog
      ref={dialogRef}
      className="quick-palette-backdrop quick-palette-native-dialog"
      aria-label="全局快速跳转"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape" || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="quick-palette-dialog"
        aria-label="全局快速跳转"
      >
        <div className="quick-palette-head">
          <Search size={16} />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded={entries.length > 0}
            aria-controls="quick-palette-listbox"
            aria-activedescendant={activeOptionId}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape" || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")) {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex(i => (entries.length ? (i + 1) % entries.length : 0));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex(i => (entries.length ? (i - 1 + entries.length) % entries.length : 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (event.shiftKey && canOpenAgent()) {
                  const chosen = entries[activeIndex];
                  if (chosen?.kind === "stock") {
                    onClose();
                    openAgentFor({ code: chosen.security.code, name: chosen.security.name, assetType: chosen.security.assetType }, "full");
                    return;
                  }
                  if (/^\d{6}$/.test(query.trim())) {
                    const code = query.trim();
                    onClose();
                    openAgentFor({ code, name: code, assetType: inferAssetType(code) }, "full");
                    return;
                  }
                }
                if (entries[activeIndex]) executeEntry(entries[activeIndex]);
                else if (/^\d{6}$/.test(query.trim())) {
                  const code = query.trim();
                  onClose();
                  onOpenStock({ code, name: code, secid: inferSecid(code), assetType: inferAssetType(code) });
                }
              }
            }}
            placeholder="搜股票代码/名称、最近浏览，或拼音速跳（如 zb 炸板 / kzz 转债 / fp 复盘 / zt 做T）…"
            aria-label="搜索跳转目标"
          />
          <kbd className="quick-palette-kbd">ESC</kbd>
          <button type="button" className="quick-palette-close" onClick={onClose} aria-label="关闭快速跳转">
            <X size={15} />
          </button>
        </div>

        <div id="quick-palette-listbox" className="quick-palette-list" role="listbox" aria-label="跳转结果">
          {entries.length === 0 ? (
            <div className="quick-palette-empty">
              未匹配到相关工作区或证券，可直接输入 6 位股票代码按 Enter 打开个股页。
            </div>
          ) : (
            entries.map((entry, idx) => (
              <button
                id={`quick-palette-opt-${idx}`}
                key={entry.id}
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                className={`quick-palette-item${idx === activeIndex ? " active" : ""}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => executeEntry(entry)}
              >
                <span className="quick-palette-icon">
                  {entry.kind === "stock" ? <TrendingUp size={15} /> : entry.kind === "command" ? <Zap size={15} /> : <Compass size={15} />}
                </span>
                <span className="quick-palette-main">
                  <b>{entry.title}</b>
                  <small>{entry.subtitle}</small>
                </span>
                {entry.badge && <em className="quick-palette-badge">{entry.badge}</em>}
                <ArrowRight size={14} className="quick-palette-go" />
              </button>
            ))
          )}
        </div>

        <footer className="quick-palette-foot">
          <span><Command size={12} />K / Ctrl+K 打开</span>
          <span>↑↓ 选择 · Enter 打开{canOpenAgent() ? " · Shift+Enter 问AI" : ""} · Esc 关闭</span>
        </footer>
      </section>
    </dialog>
  );
}
