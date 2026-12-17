import { normalizePaperExecutionReadiness } from "./executionReadiness";
import { computeExecutionProjection, type RawAnalysisProjection } from "./executionProjection";
import { normalizeSettings } from "./settings";
import type { AnalysisPayload } from "../features/market/analysisTypes";

// 服务端原始的交易计划/执行字段。快速刷新行情时要用它重新合并，而不是用上次合并后的结果（否则按旧价算的计划会被冻结）。
type ServerExecutionParts = {
  tradePlan: RawAnalysisProjection["tradePlan"];
  tradeProjection: RawAnalysisProjection["tradeProjection"];
  executionPolicy: RawAnalysisProjection["executionPolicy"];
};
const serverExecutionParts = new WeakMap<object, ServerExecutionParts>();

export const enrichAnalysisWithExecution = (payload: AnalysisPayload, settings: Settings): AnalysisPayload => {
  const enriched = (payload?.analysis || {}) as RawAnalysisProjection;
  if (!enriched || typeof enriched !== "object") return payload;
  const raw = serverExecutionParts.get(enriched) || { tradePlan: enriched.tradePlan, tradeProjection: enriched.tradeProjection, executionPolicy: enriched.executionPolicy };
  const analysis: RawAnalysisProjection = { ...enriched, tradePlan: raw.tradePlan, tradeProjection: raw.tradeProjection, executionPolicy: raw.executionPolicy };
  const safeSettings = normalizeSettings(settings);
  const {
    qualityIndex,
    historicalEdge,
    historicalEdgePassed,
    marketCapPassed,
    marketCap,
    tradePlan,
    tradeProjection,
    executionPolicy
  } = computeExecutionProjection(analysis, payload.quote, safeSettings);
  const tradeExecutionReadiness = normalizePaperExecutionReadiness(analysis.tradeExecutionReadiness) ||
    normalizePaperExecutionReadiness(analysis.executionReadiness);
  const next: AnalysisPayload = {
    ...payload,
    analysis: {
      ...payload.analysis,
      qualityIndex,
      historicalEdge,
      historicalEdgePassed,
      marketCapPassed,
      marketCap,
      tradePlan: {
        ...tradePlan,
        ...(analysis.tradePlan || {})
      },
      tradeProjection: {
        ...tradeProjection,
        ...analysis.tradeProjection,
        projection: {
          ...tradeProjection,
          ...(analysis.tradeProjection?.projection || {})
        }
      },
      executionPolicy: {
        ...executionPolicy,
        ...(analysis.executionPolicy || {})
      },
      tradeExecutionReadiness: tradeExecutionReadiness
    }
  };
  serverExecutionParts.set(next.analysis, raw);
  return next;
};
