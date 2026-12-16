import { shanghaiDateTag } from "../../dateUtils";
import { hydrateFromNativeKv, loadSafeLocalJson, mirrorToNativeKv, saveSafeLocalJson } from "../../safeStorage";
import { isReviewRecord, type ReviewRecord } from "../../reviewArchive";
import { isPreviewReviewSnapshot } from "./reviewFormatters";
import type { FuyaoArchivePayload, MarketReviewSnapshot } from "./reviewTypes";

export const REVIEW_ARCHIVE_STORAGE_KEY = "a-stock-radar-professional-review-v1";
export const PREVIEW_REVIEW_ARCHIVE_STORAGE_KEY = `${REVIEW_ARCHIVE_STORAGE_KEY}:preview`;
export const REVIEW_TAB_STORAGE_KEY = "a-stock-radar:professional-review-tab:v1";
export const REVIEW_STOCK_CODE_STORAGE_KEY = "a-stock-radar:professional-review-stock-code:v1";
export const MAX_REVIEW_RECORDS = 80;

export const isReviewArchiveList = (value: unknown): value is ReviewRecord[] =>
  Array.isArray(value) && value.every(isReviewRecord);

export function loadArchiveBucket(key = REVIEW_ARCHIVE_STORAGE_KEY): ReviewRecord[] {
  // Keep usable primary rows: an older backup must not hide newer valid data.
  // An empty array is intentional; only an unusable document needs recovery.
  const value = loadSafeLocalJson<unknown>(key, [], (input) =>
    Array.isArray(input) && (input.length === 0 || input.some(isReviewRecord))
  );
  return Array.isArray(value) ? value.filter(isReviewRecord).slice(0, MAX_REVIEW_RECORDS) : [];
}

export function readArchive(preview = false): ReviewRecord[] {
  const formal = loadArchiveBucket(REVIEW_ARCHIVE_STORAGE_KEY);
  const records = preview
    ? [...loadArchiveBucket(PREVIEW_REVIEW_ARCHIVE_STORAGE_KEY), ...formal.filter((record) => isPreviewReviewSnapshot(record.snapshot))]
    : formal.filter((record) => !isPreviewReviewSnapshot(record.snapshot));
  return records
    .filter((record, index) => records.findIndex((item) => item.id === record.id) === index)
    .slice(0, MAX_REVIEW_RECORDS);
}

export async function writeArchive(
  record: ReviewRecord,
  options: { previewMode?: boolean; onCommitted?: (records: ReviewRecord[]) => void } = {}
): Promise<boolean> {
  const previewMode = options.previewMode === true;
  const targetKey = isPreviewReviewSnapshot(record.snapshot)
    ? PREVIEW_REVIEW_ARCHIVE_STORAGE_KEY
    : REVIEW_ARCHIVE_STORAGE_KEY;
  const commit = () => {
    const safe = [record, ...loadArchiveBucket(targetKey).filter((item) => item.id !== record.id)].slice(0, MAX_REVIEW_RECORDS);
    if (saveSafeLocalJson(targetKey, safe, isReviewArchiveList)) {
      mirrorToNativeKv(targetKey, JSON.stringify(safe));
      options.onCommitted?.(readArchive(previewMode));
      return true;
    }
    return false;
  };
  const isFileProtocol = typeof window !== "undefined" && window.location?.protocol === "file:";
  if (isFileProtocol || typeof navigator === "undefined" || typeof navigator.locks?.request !== "function") {
    return commit();
  }
  return navigator.locks.request(targetKey, commit).catch(() => commit());
}

export async function hydrateReviewArchive(previewMode: boolean): Promise<{ next: ReviewRecord[]; fallbackHydrated: ReviewRecord[] } | null> {
  const archiveKey = previewMode ? PREVIEW_REVIEW_ARCHIVE_STORAGE_KEY : REVIEW_ARCHIVE_STORAGE_KEY;
  const hydrated = await hydrateFromNativeKv(archiveKey, isReviewArchiveList, undefined, {
    isEmpty: (list) => list.length === 0
  });
  if (!Array.isArray(hydrated) || hydrated.length === 0) return null;
  const existing = loadArchiveBucket(archiveKey);
  if (existing.length === 0) {
    saveSafeLocalJson(archiveKey, hydrated.slice(0, MAX_REVIEW_RECORDS), isReviewArchiveList);
  }
  const next = readArchive(previewMode);
  const fallbackHydrated = previewMode
    ? hydrated.slice(0, MAX_REVIEW_RECORDS)
    : hydrated.filter((record) => !isPreviewReviewSnapshot(record.snapshot)).slice(0, MAX_REVIEW_RECORDS);
  return { next, fallbackHydrated };
}

export function archivedFuyao(value: FuyaoArchivePayload | null | undefined): FuyaoArchivePayload | undefined {
  if (!value || !value.available) return value ?? undefined;
  const { anomalies: _anomalies, ...rest } = value;
  return {
    ...rest,
    limitUp: rest.limitUp ? { ...rest.limitUp, byCode: undefined } : rest.limitUp,
    anomalies: (value.anomalies || []).slice(0, 8)
  };
}

export function downloadReviewJson(value: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], {
    type: "application/json;charset=utf-8"
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function buildMarketReviewArchiveRecord(
  market: MarketReviewSnapshot,
  resolvedNote: string,
  aiMarket: AiMarketReview | null,
  previewMode: boolean
): ReviewRecord {
  const marketDate = market.date || shanghaiDateTag();
  return {
    id: `market-${marketDate}-${Date.now()}`,
    type: "market",
    title: `${marketDate} 市场复盘`,
    date: marketDate,
    score: typeof market.score === "number" && Number.isFinite(market.score) ? market.score : 50,
    verdict: market.decision?.headline || market.regime?.name || "市场复盘",
    note: resolvedNote,
    createdAt: new Date().toISOString(),
    ...(aiMarket && aiMarket.asOfDate === marketDate
      ? (() => {
          const { steps: _steps, ...compactAiReview } = aiMarket;
          return {
            ai: {
              headline: aiMarket.headline,
              cycle: aiMarket.cycle.phase,
              posture: aiMarket.nextDay.posture,
              focus: aiMarket.nextDay.focus.slice(0, 5),
              model: aiMarket.model,
              generatedAt: aiMarket.generatedAt
            },
            aiReview: compactAiReview
          };
        })()
      : {}),
    snapshot: {
      ...market,
      fuyao: archivedFuyao(market.fuyao),
      dataNature: previewMode || isPreviewReviewSnapshot(market) ? "preview" : "market"
    }
  };
}

export function restoreArchivedAiMarketReview(record: ReviewRecord): AiMarketReview | null {
  if (record.type !== "market") return null;
  if (record.aiReview) return record.aiReview;
  if (!record.ai) return null;
  return {
    asOfDate: record.date,
    headline: record.ai.headline,
    confidence: "中",
    softwareRegime: String((record.snapshot.regime as { name?: unknown } | undefined)?.name || ""),
    cycle: { phase: record.ai.cycle || "归档", reason: "" },
    market: "",
    mainlines: [],
    ladder: "",
    indices: "",
    nextDay: { posture: record.ai.posture || "", focus: record.ai.focus || [], avoid: [] },
    risks: [],
    model: record.ai.model || "归档",
    generatedAt: record.ai.generatedAt || record.createdAt,
    cached: true
  };
}
