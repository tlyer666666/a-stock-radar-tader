import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Bell, Plus, Trash2, X } from "lucide-react";
import { priceDecimalsOf } from "../domain/etfTradingRule";
import { inferAssetType, inferSecid } from "../domain/securityIdentifiers";
import {
  MAX_MONITOR_CONDITIONS,
  normalizeStockMonitorConfig,
  stockMonitorFields,
  type StockMonitorConfig,
  type StockMonitorField
} from "../stockMonitorRules";
import { readTrendPlans, type SavedTrendPlan } from "../trendWorkspace";

export type StockMonitorEditorContext = {
  referencePrice?: number | null | undefined;
  changePct?: number | null | undefined;
  preClose?: number | null | undefined;
  costPrice?: number | null | undefined;
  shares?: number | null | undefined;
};

type DraftCondition = { id: string; field: StockMonitorField; operator: "gte" | "lte"; threshold: string };
const nextConditionId = (prefix = "rule") => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const freshCondition = (): DraftCondition => ({ id: nextConditionId(), field: "latest", operator: "gte", threshold: "" });

const validPos = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const validNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const roundTo = (v: number, digits: number): number => {
  const factor = digits === 3 ? 1000 : 100;
  return Math.max(digits === 3 ? 0.001 : 0.01, Math.round(v * factor) / factor);
};

function readActiveSavedPlan(code: string): SavedTrendPlan | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return readTrendPlans(window.localStorage).plans.find(p => !p.archivedAt && p.candidate.security.code === code) || null;
  } catch {
    return null;
  }
}

/** 检测「全部满足（且）」模式下同一指标是否存在互斥阈值（例如 最新价 ≤ 13.80 且 最新价 ≥ 16.50），避免配置成永不触发的死规则。 */
export function detectMonitorConflict(
  mode: "all" | "any",
  conditions: ReadonlyArray<{ field: StockMonitorField; operator: "gte" | "lte"; threshold: string }>
): string | null {
  if (mode !== "all" || conditions.length < 2) return null;
  for (const meta of stockMonitorFields) {
    let minRequired = -Infinity;
    let maxAllowed = Infinity;
    for (const c of conditions) {
      if (c.field !== meta.value || !c.threshold.trim()) continue;
      const val = Number(c.threshold);
      if (!Number.isFinite(val)) continue;
      if (c.operator === "gte" && val > minRequired) minRequired = val;
      if (c.operator === "lte" && val < maxAllowed) maxAllowed = val;
    }
    if (Number.isFinite(minRequired) && Number.isFinite(maxAllowed) && minRequired > maxAllowed) {
      return `当前为「全部满足（且）」，但「${meta.label} ≥ ${minRequired}${meta.unit}」与「≤ ${maxAllowed}${meta.unit}」互斥，永远无法同时满足。`;
    }
  }
  return null;
}

export default function StockMonitorEditor({ stock, config, context, onSave, onCancel }: {
  stock: { code: string; name: string; secid?: string | undefined; assetType?: Security["assetType"] | undefined };
  config?: StockMonitorConfig | undefined;
  context?: StockMonitorEditorContext | undefined;
  onSave: (config: StockMonitorConfig) => boolean | Promise<boolean>;
  onCancel: () => void;
}) {
  const digits = priceDecimalsOf(stock.code);
  const [conditions, setConditions] = useState<DraftCondition[]>(() =>
    config?.conditions.map(condition => ({
      id: condition.id,
      field: condition.field,
      operator: condition.operator,
      threshold: String(condition.value / (condition.field === "amount" ? 10000 : 1))
    })) || [freshCondition()]
  );
  const [mode, setMode] = useState<"all" | "any">(config?.mode || "all");
  const [enabled, setEnabled] = useState(config?.enabled ?? true);
  const [cooldown, setCooldown] = useState(String(config?.cooldownMinutes ?? 5));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [fetchedQuote, setFetchedQuote] = useState<{ latest: number | null; changePct: number | null; preClose: number | null }>({
    latest: null,
    changePct: null,
    preClose: null
  });
  const [savedPlan] = useState(() => readActiveSavedPlan(stock.code));
  const firstInput = useRef<HTMLInputElement>(null);
  useEffect(() => { firstInput.current?.focus(); }, []);

  const propRef = validPos(context?.referencePrice) ? context.referencePrice : null;
  useEffect(() => {
    if (propRef !== null) return undefined;
    if (typeof window === "undefined" || typeof window.stockApi?.getQuoteSnapshot !== "function") return undefined;
    let alive = true;
    void Promise.resolve(window.stockApi.getQuoteSnapshot({
      code: stock.code,
      name: stock.name,
      secid: stock.secid || inferSecid(stock.code),
      assetType: stock.assetType || inferAssetType(stock.code)
    })).then(snap => {
      if (!alive) return;
      const q = (snap?.quote || {}) as Record<string, unknown>;
      const latest = Number(q.latest ?? q.price);
      const changePct = Number(q.changePct ?? q.changePercent);
      const preClose = Number(q.preClose);
      setFetchedQuote({
        latest: validPos(latest) ? latest : null,
        changePct: validNum(changePct) ? changePct : null,
        preClose: validPos(preClose) ? preClose : null
      });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [propRef, stock.assetType, stock.code, stock.name, stock.secid]);

  const refPrice = propRef ?? fetchedQuote.latest;
  const refChange = validNum(context?.changePct) ? context.changePct : fetchedQuote.changePct;
  const refPreClose = validPos(context?.preClose)
    ? context.preClose
    : fetchedQuote.preClose ?? (refPrice !== null && refChange !== null && refChange > -99 ? refPrice / (1 + refChange / 100) : null);
  const costPrice = validPos(context?.costPrice) ? context.costPrice : null;
  const shares = validPos(context?.shares) ? Math.floor(context.shares) : null;

  const planLevels = useMemo(() => {
    const p = savedPlan?.candidate?.plan;
    if (!p) return null;
    const rawTarget = Number(savedPlan?.reviewDraft?.fields?.targetPrice);
    return {
      low: validPos(p.minEntry) ? p.minEntry : null,
      high: validPos(p.maxEntry) ? p.maxEntry : null,
      stop: validPos(p.stop) ? p.stop : null,
      target: validPos(rawTarget) ? rawTarget : null
    };
  }, [savedPlan]);

  const applyPreset = (nextMode: "all" | "any", items: Array<{ field: StockMonitorField; operator: "gte" | "lte"; value: number }>) => {
    setError("");
    setMode(nextMode);
    setEnabled(true);
    setConditions(items.slice(0, MAX_MONITOR_CONDITIONS).map((item, idx) => ({
      id: nextConditionId(`preset-${idx}`),
      field: item.field,
      operator: item.operator,
      threshold: item.field === "latest" ? item.value.toFixed(digits) : String(item.value)
    })));
  };

  const conflictWarning = useMemo(() => detectMonitorConflict(mode, conditions), [mode, conditions]);

  const describeConditionFeedback = (condition: DraftCondition): { text: string; tone: "" | "up" | "down" } | null => {
    const raw = condition.threshold.trim();
    if (!raw) return null;
    const val = Number(raw);
    if (!Number.isFinite(val)) return null;
    if (condition.field === "latest" && val > 0) {
      const parts: string[] = [];
      let tone: "" | "up" | "down" = "";
      if (refPrice !== null) {
        const diffPct = ((val - refPrice) / refPrice) * 100;
        parts.push(`距现价 ${diffPct >= 0 ? "+" : ""}${diffPct.toFixed(2)}%`);
        tone = diffPct > 0 ? "up" : diffPct < 0 ? "down" : "";
      }
      if (costPrice !== null) {
        const costPct = ((val - costPrice) / costPrice) * 100;
        parts.push(`距成本 ${costPct >= 0 ? "+" : ""}${costPct.toFixed(2)}%`);
        if (shares !== null) {
          const pnl = Math.round((val - costPrice) * shares);
          parts.push(`触达盈亏 ${pnl >= 0 ? "+" : "-"}¥${Math.abs(pnl).toLocaleString("zh-CN")}`);
          tone = pnl > 0 ? "up" : pnl < 0 ? "down" : tone;
        }
      }
      return parts.length ? { text: parts.join(" · "), tone } : null;
    }
    if (condition.field === "changePct" && refPreClose !== null && val >= -100) {
      const estPrice = roundTo(refPreClose * (1 + val / 100), digits);
      const parts = [`约折合 ¥${estPrice.toFixed(digits)}`];
      let tone: "" | "up" | "down" = val > 0 ? "up" : val < 0 ? "down" : "";
      if (costPrice !== null && shares !== null) {
        const pnl = Math.round((estPrice - costPrice) * shares);
        parts.push(`触达盈亏 ${pnl >= 0 ? "+" : "-"}¥${Math.abs(pnl).toLocaleString("zh-CN")}`);
        tone = pnl > 0 ? "up" : pnl < 0 ? "down" : tone;
      }
      return { text: parts.join(" · "), tone };
    }
    return null;
  };

  const updateCondition = (id: string, update: Partial<DraftCondition>) =>
    setConditions(current => current.map(condition => (condition.id === id ? { ...condition, ...update } : condition)));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setError("");
    if (conditions.some(condition => !condition.threshold.trim()) || !cooldown.trim()) {
      setError("请填写每条条件的阈值和提醒间隔。");
      return;
    }
    const normalized = normalizeStockMonitorConfig({
      enabled,
      mode,
      cooldownMinutes: Number(cooldown),
      conditions: conditions.map(condition => ({
        id: condition.id,
        field: condition.field,
        operator: condition.operator,
        value: Number(condition.threshold) * (condition.field === "amount" ? 10000 : 1)
      }))
    });
    if (!normalized) {
      setError("请输入有效数值：价格、成交额须大于 0；换手率为 0–100%；涨跌幅不低于 -100%；提醒间隔为 1–1440 分钟。");
      return;
    }
    setSaving(true);
    try {
      if (!await onSave(normalized)) setError("保存失败，原条件已保留，请重试。");
    } catch {
      setError("保存失败，原条件已保留，请重试。");
    } finally {
      setSaving(false);
    }
  };

  return <section className="stock-monitor-editor" aria-labelledby={`stock-monitor-title-${stock.code}`}>
    <header className="stock-monitor-editor-heading">
      <div><Bell size={18} /><h3 id={`stock-monitor-title-${stock.code}`}>{stock.name} <small>{stock.code}</small> · 自定义监控</h3></div>
      <button type="button" className="stock-monitor-close" onClick={onCancel} aria-label="关闭条件编辑"><X size={18} /></button>
    </header>
    {(refPrice !== null || costPrice !== null || planLevels !== null) && (
      <div className="stock-monitor-context" aria-label="盯盘参考价位">
        {refPrice !== null && (
          <span>
            参考现价 <b className={refChange === null ? "" : refChange > 0 ? "up" : refChange < 0 ? "down" : ""}>¥{refPrice.toFixed(digits)}</b>
            {refChange !== null && <em className={refChange > 0 ? "up" : refChange < 0 ? "down" : ""}> ({refChange > 0 ? "+" : ""}{refChange.toFixed(2)}%)</em>}
          </span>
        )}
        {costPrice !== null && (
          <span>
            持仓成本 <b>¥{costPrice.toFixed(digits)}</b>
            {shares !== null ? `（${shares.toLocaleString("zh-CN")} 股）` : ""}
          </span>
        )}
        {planLevels !== null && (
          <span>
            次日计划{" "}
            {planLevels.low !== null && planLevels.high !== null ? `区间 ${planLevels.low.toFixed(digits)}~${planLevels.high.toFixed(digits)} · ` : ""}
            {planLevels.stop !== null ? `止损 ${planLevels.stop.toFixed(digits)}` : ""}
            {planLevels.target !== null ? ` · 目标 ${planLevels.target.toFixed(digits)}` : ""}
          </span>
        )}
      </div>
    )}
    <div className="stock-monitor-presets" role="group" aria-label="快捷盯盘模板">
      <span className="stock-monitor-presets-label">快捷设价：</span>
      {costPrice !== null && (
        <>
          <button
            type="button"
            className="stock-monitor-preset-chip"
            onClick={() => applyPreset("any", [{ field: "latest", operator: "lte", value: roundTo(costPrice, digits) }])}
          >
            保本价 ¥{roundTo(costPrice, digits).toFixed(digits)}
          </button>
          <button
            type="button"
            className="stock-monitor-preset-chip"
            onClick={() => applyPreset("any", [{ field: "latest", operator: "lte", value: roundTo(costPrice * 0.95, digits) }])}
          >
            成本 -5% 止损
          </button>
          <button
            type="button"
            className="stock-monitor-preset-chip"
            onClick={() => applyPreset("any", [
              { field: "latest", operator: "lte", value: roundTo(costPrice * 0.95, digits) },
              { field: "latest", operator: "gte", value: roundTo(costPrice * 1.1, digits) }
            ])}
          >
            成本 -5% / +10% 攻守双线
          </button>
        </>
      )}
      {planLevels !== null && (planLevels.stop !== null || planLevels.high !== null || planLevels.target !== null) && (
        <button
          type="button"
          className="stock-monitor-preset-chip"
          onClick={() => {
            const rules: Array<{ field: StockMonitorField; operator: "gte" | "lte"; value: number }> = [];
            const entryAnchor = planLevels.low ?? planLevels.high;
            if (entryAnchor !== null && (refPrice === null || refPrice > entryAnchor)) {
              rules.push({ field: "latest", operator: "lte", value: roundTo(planLevels.high ?? entryAnchor, digits) });
            } else if (planLevels.high !== null) {
              rules.push({ field: "latest", operator: "gte", value: roundTo(planLevels.high, digits) });
            }
            if (planLevels.stop !== null) {
              rules.push({ field: "latest", operator: "lte", value: roundTo(planLevels.stop, digits) });
            }
            if (planLevels.target !== null) {
              rules.push({ field: "latest", operator: "gte", value: roundTo(planLevels.target, digits) });
            }
            if (rules.length) applyPreset("any", rules);
          }}
        >
          同步次日计划价位
        </button>
      )}
      {refPrice !== null && (
        <>
          <button
            type="button"
            className="stock-monitor-preset-chip"
            onClick={() => applyPreset("any", [{ field: "latest", operator: "lte", value: roundTo(refPrice * 0.97, digits) }])}
          >
            现价 -3% 防守
          </button>
          <button
            type="button"
            className="stock-monitor-preset-chip"
            onClick={() => applyPreset("any", [{ field: "latest", operator: "gte", value: roundTo(refPrice * 1.03, digits) }])}
          >
            现价 +3% 突破
          </button>
        </>
      )}
      <button
        type="button"
        className="stock-monitor-preset-chip"
        onClick={() => applyPreset("any", [
          { field: "changePct", operator: "gte", value: 3 },
          { field: "changePct", operator: "lte", value: -3 }
        ])}
      >
        ±3% 盘中异动
      </button>
    </div>
    <form onSubmit={save} noValidate>
      <div className="stock-monitor-options">
        <label>组合方式<select aria-label="条件组合方式" value={mode} onChange={event => setMode(event.target.value as "all" | "any")}><option value="all">全部满足（且）</option><option value="any">任意满足（或）</option></select></label>
        <label>提醒间隔（分钟）<input aria-label="提醒间隔（分钟）" type="number" min="1" max="1440" step="1" value={cooldown} onChange={event => setCooldown(event.target.value)} /></label>
        <label className="stock-monitor-enable"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />启用该股条件监控</label>
      </div>
      <div className="stock-monitor-condition-list">
        {conditions.map((condition, index) => {
          const field = stockMonitorFields.find(entry => entry.value === condition.field)!;
          const feedback = describeConditionFeedback(condition);
          return <div className="stock-monitor-condition-wrap" key={condition.id}>
            <div className="stock-monitor-condition">
              <span className="stock-monitor-index">{index + 1}</span>
              <label><span>指标</span><select aria-label={`条件 ${index + 1} 指标`} value={condition.field} onChange={event => updateCondition(condition.id, { field: event.target.value as StockMonitorField, threshold: "" })}>{stockMonitorFields.map(entry => <option key={entry.value} value={entry.value}>{entry.label}</option>)}</select></label>
              <label><span>比较</span><select aria-label={`条件 ${index + 1} 比较`} value={condition.operator} onChange={event => updateCondition(condition.id, { operator: event.target.value as "gte" | "lte" })}><option value="gte">≥ 大于等于</option><option value="lte">≤ 小于等于</option></select></label>
              <label className="stock-monitor-threshold"><span>阈值（{field.unit}）</span><input ref={index === 0 ? firstInput : undefined} aria-label={`条件 ${index + 1} 阈值（${field.unit}）`} type="number" step="any" value={condition.threshold} onChange={event => updateCondition(condition.id, { threshold: event.target.value })} placeholder={condition.field === "changePct" ? "如 -3 或 5" : condition.field === "latest" && refPrice !== null ? `如 ${refPrice.toFixed(digits)}` : "输入阈值"} /></label>
              <button type="button" className="stock-monitor-delete" aria-label={`删除条件 ${index + 1}`} disabled={conditions.length === 1} onClick={() => setConditions(current => current.filter(entry => entry.id !== condition.id))}><Trash2 size={16} /></button>
            </div>
            {feedback && (
              <p className="stock-monitor-live-hint">
                <span className={feedback.tone}>{feedback.text}</span>
              </p>
            )}
          </div>;
        })}
      </div>
      {conflictWarning && (
        <div className="stock-monitor-conflict" role="status">
          <span>{conflictWarning}</span>
          <button type="button" className="link-btn" onClick={() => setMode("any")}>改为「任意满足（或）」</button>
        </div>
      )}
      <button type="button" className="secondary-btn stock-monitor-add" disabled={conditions.length >= MAX_MONITOR_CONDITIONS} onClick={() => setConditions(current => [...current, freshCondition()])}><Plus size={15} />添加条件 <small>{conditions.length}/{MAX_MONITOR_CONDITIONS}</small></button>
      <p className="stock-monitor-help">首次获取、修改条件或恢复实时刷新时仅建立基线；之后由未满足变为满足才提醒。持续满足不重复提醒，冷却期内再次触发也不补发。所有已选指标须有效，过期行情不触发。</p>
      <p className="stock-monitor-help">成交额以万元填写。监控在应用打开且“实时刷新”开启时运行，切换页面仍继续；暂停实时刷新会暂停全部个股监控。</p>
      {error && <div className="stock-monitor-error" role="alert">{error}</div>}
      <footer className="stock-monitor-editor-actions"><button type="button" className="secondary-btn" onClick={onCancel}>取消</button><button type="submit" className="primary-btn" disabled={saving}>{saving ? "正在保存…" : "保存条件"}</button></footer>
    </form>
  </section>;
}
