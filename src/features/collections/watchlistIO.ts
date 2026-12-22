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

export const isFavoriteWatchItem = (item: WatchItem | undefined): boolean =>
  Boolean(item && (item.favorite || !item.autoAdded));

export function toggleFavoriteInWatchlist(
  list: WatchItem[],
  security: Security,
  now = new Date().toISOString()
): WatchItem[] {
  const existing = list.find(item => item.code === security.code);
  if (isFavoriteWatchItem(existing)) {
    return existing?.autoAdded
      ? list.map(item => {
          if (item.code !== security.code) return item;
          const updated = { ...item, favorite: false };
          delete updated.favoriteAddedAt;
          return updated;
        })
      : list.filter(item => item.code !== security.code);
  }
  return existing
    ? list.map(item => (item.code === security.code ? { ...item, favorite: true, favoriteAddedAt: now } : item))
    : [...list, { ...security, createdAt: now, favoriteAddedAt: now, favorite: true, autoAdded: false, note: "" }];
}

export function addFavoritesToWatchlist(
  list: WatchItem[],
  securities: Security[],
  now = new Date().toISOString()
): { next: WatchItem[]; addedCount: number } {
  let next: WatchItem[] | null = null;
  const byCode = new Map(list.map((item, idx) => [item.code, idx]));
  let addedCount = 0;
  for (const sec of securities) {
    const code = String(sec?.code || "").trim();
    if (!code) continue;
    const idx = byCode.get(code);
    const existing = idx === undefined ? undefined : (next ?? list)[idx];
    if (isFavoriteWatchItem(existing)) continue;
    if (!next) next = [...list];
    if (existing && idx !== undefined) {
      next[idx] = { ...existing, favorite: true, favoriteAddedAt: now };
    } else {
      byCode.set(code, next.length);
      next.push({
        ...sec,
        code,
        name: String(sec.name || code),
        secid: String(sec.secid || ""),
        createdAt: now,
        favoriteAddedAt: now,
        favorite: true,
        autoAdded: false,
        note: ""
      });
    }
    addedCount += 1;
  }
  return { next: next ?? list, addedCount };
}
