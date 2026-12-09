/** 涨停观察池：最近 10 个交易日涨停过的股票自动加入，用户自选的保留。 */
import { shanghaiDateTag } from "./dateUtils";
import { isTradingDay } from "./features/notes/notesModel";

const OBSERVATION_FIELDS = [
  "code", "name", "secid", "thscode", "marketName", "assetType",
  "limitDate", "tradingDaysSince", "consecutiveBoards"
] as const;

function countTradingDaysAfter(fromDate: string, toDate: string): number {
  const fromMs = Date.parse(`${fromDate}T00:00:00Z`);
  const toMs = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return 0;
  const maxSpan = Math.min(180, Math.round((toMs - fromMs) / 86_400_000));
  let count = 0;
  for (let offset = 1; offset <= maxSpan; offset += 1) {
    const dayIso = new Date(fromMs + offset * 86_400_000).toISOString().slice(0, 10);
    if (isTradingDay(dayIso)) count += 1;
  }
  return count;
}

/**
 * 按当前上海日期本地推进十日观察池 `T+N` 节点（避免离线、接口延迟或跨日未重启时停留旧的 `T+1`）。
 * 超过 `T+10` 的纯自动观察项自动退役；兼为自选的保留自选身份。
 */
export function refreshObservationDays(
  items: WatchItem[],
  today = shanghaiDateTag()
): { items: WatchItem[]; changed: boolean } {
  if (!Array.isArray(items) || !items.length || !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
    return { items, changed: false };
  }
  const next: WatchItem[] = [];
  for (const item of items) {
    if (!item?.autoAdded || typeof item.limitDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item.limitDate)) {
      next.push(item);
      continue;
    }
    if (item.limitDate >= today) {
      next.push(item);
      continue;
    }
    const daysSince = countTradingDaysAfter(item.limitDate, today);
    if (daysSince > 10) {
      if (item.favorite) {
        const cleanNote = typeof item.note === "string" && /^涨停后第\s*\d+\s*个交易日/.test(item.note.trim())
          ? ""
          : (item.note || "");
        const kept: WatchItem = { ...item, autoAdded: false, note: cleanNote };
        delete kept.tradingDaysSince;
        delete kept.observationNode;
        next.push(kept);
      }
      continue;
    }
    if (daysSince >= 1) {
      const node = `T+${daysSince}`;
      const rawNote = typeof item.note === "string" ? item.note.trim() : "";
      const autoNote = !rawNote || /^涨停后第\s*\d+\s*个交易日/.test(rawNote)
        ? `涨停后第 ${daysSince} 个交易日 · ${item.limitDate}`
        : item.note;
      next.push({
        ...item,
        tradingDaysSince: daysSince,
        observationNode: node,
        ...(autoNote !== undefined ? { note: autoNote } : {})
      });
      continue;
    }
    next.push(item);
  }
  const changed = !sameWatchlist(items, next);
  return { items: changed ? next : items, changed };
}

export function mergeObservationPool(current: WatchItem[], recentLimitUps: WatchItem[]) {
  // 用户自己加的自选（含 ST/退市股）一律保留；ST/退 只在自动加入的涨停观察里排除。
  const favoriteItems = current.filter((item) => item.favorite || !item.autoAdded);
  const merged = new Map<string, WatchItem>();
  for (const item of recentLimitUps.filter(
    (entry) => Number(entry.tradingDaysSince) >= 1 && Number(entry.tradingDaysSince) <= 10 && !/ST|退/i.test(String(entry.name || ""))
  )) {
    const entry: Record<string, unknown> = {};
    for (const key of OBSERVATION_FIELDS) {
      const value = (item as Record<string, unknown>)[key];
      if (value !== undefined) entry[key] = value;
    }
    merged.set(item.code, {
      ...(entry as WatchItem),
      createdAt: item.limitDate || new Date().toISOString(),
      observationNode: `T+${item.tradingDaysSince}`,
      note: `涨停后第 ${item.tradingDaysSince} 个交易日 · ${item.limitDate || ""}`,
      autoAdded: true
    });
  }
  for (const item of favoriteItems) {
    const observation = merged.get(item.code);
    if (observation) {
      const userNote = typeof item.note === "string" ? item.note.trim() : "";
      const keepUserNote = Boolean(userNote && !/^涨停后第\s*\d+\s*个交易日/.test(userNote));
      merged.set(item.code, {
        ...observation,
        ...(keepUserNote ? { note: item.note } : {}),
        favorite: true,
        favoriteAddedAt: item.favoriteAddedAt || item.createdAt
      });
    } else {
      merged.set(item.code, {
        ...item,
        favorite: true,
        autoAdded: false
      });
    }
  }
  return [...merged.values()];
}

export function sameWatchlist(a: WatchItem[], b: WatchItem[]): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index];
    const y = b[index];
    if (String(x?.code ?? "") !== String(y?.code ?? "")) return false;
    if (String(x?.name ?? "") !== String(y?.name ?? "")) return false;
    if ((x?.assetType ?? "stock") !== (y?.assetType ?? "stock")) return false;
    if (String(x?.createdAt ?? "") !== String(y?.createdAt ?? "")) return false;
    if (String(x?.note ?? "").trim() !== String(y?.note ?? "").trim()) return false;
    if (String(x?.limitDate ?? "") !== String(y?.limitDate ?? "")) return false;
    if ((x?.tradingDaysSince ?? null) !== (y?.tradingDaysSince ?? null)) return false;
    if (String(x?.observationNode ?? "") !== String(y?.observationNode ?? "")) return false;
    if ((x?.consecutiveBoards ?? null) !== (y?.consecutiveBoards ?? null)) return false;
    if ((x?.autoAdded === true) !== (y?.autoAdded === true)) return false;
    if ((x?.favorite === true) !== (y?.favorite === true)) return false;
    if (String(x?.favoriteAddedAt ?? "") !== String(y?.favoriteAddedAt ?? "")) return false;
  }
  return true;
}
