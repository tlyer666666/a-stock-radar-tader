import { sameWatchlist } from "../../observationPool";

/**
 * 自选列表的唯一写入通道（模块级串行队列）。
 *
 * 为什么必须有它：自选数据是整文档读-改-写。主工作区（useWorkspaceCollections）、
 * 策略选股的快速加自选/批量加自选、可转债页的加自选原来各写各的内存快照，
 * 和「观察池每分钟自动合并」在毫秒级重叠时互相用旧快照覆盖，刚加的自选或刚合并的观察股静默丢失。
 * 现在所有写入都走这一个队列：每次写前从磁盘读最新值、串行执行、内容没变不落盘。
 * 多个消费方（不同 hook 实例）通过 accept 回调各自同步自己的 React 状态。
 */
let tail: Promise<unknown> = Promise.resolve();

export function mutateWatchlist(
  update: (items: WatchItem[]) => WatchItem[],
  { accept }: { accept?: ((saved: WatchItem[]) => void) | undefined } = {}
): Promise<WatchItem[]> {
  const pending = tail.then(async () => {
    const currentRaw = await window.stockApi.getWatchlist();
    const current = Array.isArray(currentRaw) ? currentRaw : [];
    const next = update(current);
    if (next === current || sameWatchlist(next, current)) return current;
    const saved = await window.stockApi.saveWatchlist(next);
    accept?.(saved);
    return saved;
  });
  tail = pending.catch(() => undefined);
  return pending;
}
