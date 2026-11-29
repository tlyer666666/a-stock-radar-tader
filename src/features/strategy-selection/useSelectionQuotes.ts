import { useEffect, useMemo, useRef, useState } from 'react';
import { whenVisible } from '../../visiblePolling';
import { selectionQuoteFeed, type SelectionQuote } from './selectionQuoteData';
export type SelectionQuoteEntry = { quote: SelectionQuote | null; error: string };

/** Each table owns its current page; pausing polling does not detach an unfinished read. */
export function useSelectionQuotes(securities: Security[], live = true, refreshSeconds = 15) {
  const key = JSON.stringify(securities.map(({ code, secid, name, assetType }) => ({ code, secid, name, assetType })));
  const page = useMemo<Security[]>(() => JSON.parse(key), [key]);
  const liveRef = useRef(live);
  liveRef.current = live;
  const poll = useRef<() => void>(() => {});
  const [round, setRound] = useState(0);
  const [state, setState] = useState<{ key: string; entries: Record<string, SelectionQuoteEntry>; loading: boolean }>({ key, entries: {}, loading: false });
  const seconds = Math.max(15, Number.isFinite(refreshSeconds) ? refreshSeconds : 15);
  useEffect(() => {
    if (!page.length || typeof window.stockApi?.getQuoteSnapshot !== 'function') return;
    let active = true, initialized = false, pending = false;
    let runId = 0;
    let releases: Array<() => void> = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const refresh = (force = false) => {
      // A poll tick must not discard the back of an unfinished page. The next
      // round starts only once every subscribed row has an outcome.
      if (!active || document.hidden || pending) return;
      const currentRun = ++runId;
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      initialized = true;
      pending = true;
      releases.forEach(release => release()); releases = [];
      setState(previous => ({ key, entries: previous.key === key ? previous.entries : {}, loading: true }));
      let remaining = page.length;
      // 逐股回调合帧：每只一次 setState 会让整表每股重渲染一次（各行还带迷你 K 线），
      // 行情集中在 1-2 秒内到达时页面明显掉帧。ref 即时累积、250ms 合一次提交。
      const pendingEntries: Record<string, { quote: SelectionQuote | null; error: string }> = {};
      const flush = () => {
        flushTimer = null;
        if (!active || currentRun !== runId) return;
        const batch = { ...pendingEntries };
        for (const key2 of Object.keys(pendingEntries)) delete pendingEntries[key2];
        setState(previous => {
          const baseEntries = previous.key === key ? previous.entries : {};
          const merged = { ...baseEntries };
          for (const [code, entry] of Object.entries(batch)) {
            merged[code] = { quote: entry.quote || baseEntries[code]?.quote || null, error: entry.error };
          }
          return { key, loading: remaining > 0, entries: merged };
        });
      };
      const flushNow = () => {
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
        flush();
      };
      for (const security of page) {
        releases.push(selectionQuoteFeed.subscribe(security, (quote, error) => {
          if (!active || currentRun !== runId) return;
          remaining--;
          pending = remaining > 0;
          pendingEntries[security.code] = { quote, error };
          // 整轮到齐立即一次性提交（最常见的路径）；部分到达由 250ms 兜底合批，不让表格空等。
          if (remaining === 0) flushNow();
          else if (!flushTimer) flushTimer = setTimeout(flush, 250);
        }, force));
      }
    };
    poll.current = () => refresh();
    refresh(round > 0);
    const onVisible = whenVisible(() => {
      selectionQuoteFeed.resume();
      if (liveRef.current || !initialized) refresh(round > 0 && !initialized);
    });
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false; poll.current = () => {};
      document.removeEventListener('visibilitychange', onVisible);
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      releases.forEach(release => release());
    };
  }, [key, page, round]);
  useEffect(() => {
    if (!live || !page.length) return;
    const timer = window.setInterval(whenVisible(() => poll.current()), seconds * 1000);
    return () => window.clearInterval(timer);
  }, [live, seconds, page]);
  return { entries: state.key === key ? state.entries : {}, loading: state.key === key && state.loading,
    refresh: () => setRound(value => value + 1), refreshSeconds: seconds };
}
