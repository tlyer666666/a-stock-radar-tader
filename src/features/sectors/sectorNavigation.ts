export type OpenSectorDetail = {
  code: string;
  name: string;
  boardType: "industry" | "concept";
  conceptCid?: string;
  changePct?: number | null;
  netInflow?: number | null;
  memberCount?: number | null;
  at: number;
};

export const OPEN_SECTOR_EVENT = "a-stock-radar:open-sector";
const PENDING_TTL_MS = 15_000;

let pendingSector: OpenSectorDetail | null = null;

/** 从驾驶舱等入口跳转「板块强度」并直接展开对应行业/概念成分明细。 */
export function requestOpenSector(detail: Omit<OpenSectorDetail, "at">) {
  const payload: OpenSectorDetail = { ...detail, at: Date.now() };
  pendingSector = payload;
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
    window.dispatchEvent(new CustomEvent<OpenSectorDetail>(OPEN_SECTOR_EVENT, { detail: payload }));
  }
}

export function consumePendingSector(now = Date.now()): OpenSectorDetail | null {
  const current = pendingSector;
  pendingSector = null;
  if (!current || now - current.at > PENDING_TTL_MS) return null;
  return current;
}
