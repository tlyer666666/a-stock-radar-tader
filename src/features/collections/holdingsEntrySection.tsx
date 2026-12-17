import type { ChangeEvent, FormEvent, MutableRefObject } from "react";
import { BookmarkCheck, ClipboardPaste, LoaderCircle, PlusCircle, Upload } from "lucide-react";
import { PanelTitle } from "../../components/terminal/TerminalPrimitives";
import { fmt, fmtMoney } from "../../domain/formatters";
import {
  maskSensitiveText,
  type computeHoldingTradeSharePresets,
  type HoldingItemWithSellable,
  type HoldingTradeResult,
  type HoldingTradeSide,
  type parseHoldingsPaste
} from "./holdingsLedger";
import type { HoldingQuoteEntry } from "./useHoldingsQuotes";
import { TRADE_SETUP_PRESETS } from "./tradeSetups";

type HoldingTradeOutcome = HoldingTradeResult;
type HoldingTradeSharePreset = ReturnType<typeof computeHoldingTradeSharePresets>[number];

/**
 * Plain render helper (NO hooks inside) for single-holding entry, trade entry, and paste-batch import
 * so shallow hook harnesses mounted on HoldingsView see every form, input, and button in harness.tree.
 */
export function renderHoldingsEntrySection({
  entryMode,
  setEntryMode,
  setFormError,
  items,
  quotes,
  privacyMask,
  submitting,
  formError,
  batchMessage,
  holdingEditRevision,
  availableSharesTouched,
  code,
  setCode,
  shares,
  setShares,
  availableSharesInput,
  setAvailableSharesInput,
  costPrice,
  setCostPrice,
  note,
  setNote,
  singleExistingHolding,
  singleEntryPreview,
  saveHolding,
  prefillQuickTrade,
  tradeSide,
  setTradeSide,
  tradeCode,
  setTradeCode,
  tradeShares,
  setTradeShares,
  tradePrice,
  setTradePrice,
  tradeDiluteCost,
  setTradeDiluteCost,
  tradeNote,
  setTradeNote,
  tradeSetup,
  setTradeSetup,
  selectedTradeHolding,
  tradeSharePresets,
  tradePreview,
  submitTradeLedger,
  pasteText,
  setPasteText,
  pasteParsed,
  handlePasteFileChange,
  submitPasteImport
}: {
  entryMode: "single" | "trade" | "paste";
  setEntryMode: (next: "single" | "trade" | "paste") => void;
  setFormError: (msg: string) => void;
  items: HoldingItem[];
  quotes: Record<string, HoldingQuoteEntry>;
  privacyMask: boolean;
  submitting: boolean;
  formError: string;
  batchMessage: string;
  holdingEditRevision: MutableRefObject<number>;
  availableSharesTouched: MutableRefObject<boolean>;
  code: string;
  setCode: (val: string) => void;
  shares: string;
  setShares: (val: string) => void;
  availableSharesInput: string;
  setAvailableSharesInput: (val: string) => void;
  costPrice: string;
  setCostPrice: (val: string) => void;
  note: string;
  setNote: (val: string) => void;
  singleExistingHolding: HoldingItem | undefined;
  singleEntryPreview: { estCostValue: number; weightPct: number } | null;
  saveHolding: (event: FormEvent) => Promise<void>;
  prefillQuickTrade: (item: HoldingItemWithSellable, defaultSide: HoldingTradeSide) => void;
  tradeSide: HoldingTradeSide;
  setTradeSide: (side: HoldingTradeSide) => void;
  tradeCode: string;
  setTradeCode: (val: string) => void;
  tradeShares: string;
  setTradeShares: (val: string) => void;
  tradePrice: string;
  setTradePrice: (val: string) => void;
  tradeDiluteCost: boolean;
  setTradeDiluteCost: (val: boolean) => void;
  tradeNote: string;
  setTradeNote: (val: string) => void;
  tradeSetup: string;
  setTradeSetup: (val: string) => void;
  selectedTradeHolding: HoldingItemWithSellable | undefined;
  tradeSharePresets: HoldingTradeSharePreset[];
  tradePreview: HoldingTradeOutcome | null;
  submitTradeLedger: (event: FormEvent) => Promise<void>;
  pasteText: string;
  setPasteText: (val: string) => void;
  pasteParsed: ReturnType<typeof parseHoldingsPaste>;
  handlePasteFileChange: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  submitPasteImport: (event: FormEvent) => Promise<void>;
}) {
  return (
    <section className="panel holdings-entry-panel">
      <PanelTitle title="录入或更新持仓" subtitle="支持单笔覆盖保存、按买卖成交自动重算摊薄成本，或直接从券商/表格粘贴批量导入。" icon={BookmarkCheck} />
      <div className="holdings-mode-tabs" role="tablist" aria-label="持仓录入方式">
        <button type="button" role="tab" aria-selected={entryMode === "single"} className={entryMode === "single" ? "active" : ""} onClick={() => { setEntryMode("single"); setFormError(""); }}>
          <BookmarkCheck size={14} />录入/更新
        </button>
        <button type="button" role="tab" aria-selected={entryMode === "trade"} className={entryMode === "trade" ? "active" : ""} onClick={() => { setEntryMode("trade"); setFormError(""); }}>
          <PlusCircle size={14} />加减仓记账
        </button>
        <button type="button" role="tab" aria-selected={entryMode === "paste"} className={entryMode === "paste" ? "active" : ""} onClick={() => { setEntryMode("paste"); setFormError(""); }}>
          <ClipboardPaste size={14} />粘贴批量导入
        </button>
      </div>

      {entryMode === "single" && (
        <form className="holdings-entry-form" onSubmit={saveHolding}>
          <input aria-label="证券代码" value={code} onChange={(event) => { holdingEditRevision.current += 1; setCode(event.target.value.replace(/\D/g, "").slice(0, 6)); }} placeholder="证券代码，如 600519" inputMode="numeric" />
          {singleExistingHolding && (
            <div className="holdings-entry-hint">
              已持仓 <b>{singleExistingHolding.name}</b>（{maskSensitiveText(`${singleExistingHolding.shares.toLocaleString("zh-CN")} 股`, privacyMask)} @ ¥{fmt(singleExistingHolding.costPrice)}，保存将直接覆盖）
              {" · "}
              <button type="button" className="link-btn" onClick={() => prefillQuickTrade(singleExistingHolding as HoldingItemWithSellable, "buy")}>改用加减仓记账</button>
            </div>
          )}
          <input aria-label="持仓数量" value={shares} onChange={(event) => { holdingEditRevision.current += 1; setShares(event.target.value); }} placeholder="持仓数量（股）" inputMode="numeric" />
          <div className="holdings-lot-pills" role="group" aria-label="快捷股数">
            <span className="holdings-lot-pills-label">整手速填：</span>
            {[100, 200, 500, 1000, 2000].map(qty => (
              <button
                key={qty}
                type="button"
                className={`holdings-lot-pill${shares.trim() === String(qty) ? " active" : ""}`}
                onClick={() => { holdingEditRevision.current += 1; setShares(String(qty)); }}
              >
                {qty}股
              </button>
            ))}
          </div>
          <input aria-label="可用股数" value={availableSharesInput} onChange={(event) => { holdingEditRevision.current += 1; availableSharesTouched.current = true; setAvailableSharesInput(event.target.value); }} placeholder="可用股数（选填，T+1 自动解锁）" inputMode="numeric" />
          <input aria-label="成本价" value={costPrice} onChange={(event) => { holdingEditRevision.current += 1; setCostPrice(event.target.value); }} placeholder="成本价" inputMode="decimal" />
          <input aria-label="持仓备注" value={note} onChange={(event) => { holdingEditRevision.current += 1; setNote(event.target.value); }} placeholder="备注（可选）" maxLength={160} />
          {singleEntryPreview && (
            <div className="holdings-entry-hint">
              本笔总成本 <b>{maskSensitiveText(`¥${fmtMoney(singleEntryPreview.estCostValue)}`, privacyMask)}</b> · 预计占总持仓成本 <b>{singleEntryPreview.weightPct.toFixed(1)}%</b>
            </div>
          )}
          <button className="primary-btn" type="submit" disabled={submitting}>{submitting ? <LoaderCircle className="spin" size={16} /> : <BookmarkCheck size={16} />}保存持仓</button>
        </form>
      )}

      {entryMode === "trade" && (
        <form className="holdings-entry-form holdings-trade-form" onSubmit={e => void submitTradeLedger(e)}>
          <div className="holdings-trade-side-tabs" role="group" aria-label="交易方向">
            <button type="button" className={tradeSide === "buy" ? "active buy" : ""} onClick={() => setTradeSide("buy")}>+ 买入/加仓</button>
            <button type="button" className={tradeSide === "sell" ? "active sell" : ""} onClick={() => setTradeSide("sell")}>- 卖出/减仓</button>
          </div>
          {items.length > 0 && (
            <select
              aria-label="快捷选择已有持仓"
              value={items.some(i => i.code === tradeCode) ? tradeCode : ""}
              onChange={e => {
                const selected = items.find(i => i.code === e.target.value);
                if (!selected) return;
                setTradeCode(selected.code);
                const livePrice = Number(quotes[selected.code]?.quote?.latest);
                setTradePrice(Number.isFinite(livePrice) && livePrice > 0 ? livePrice.toFixed(2) : String(selected.costPrice));
              }}
            >
              <option value="">选择已有持仓（或直接输代码）</option>
              {items.map(item => <option key={item.code} value={item.code}>{item.name} ({item.code}) · {maskSensitiveText(`${item.shares}股`, privacyMask)} @ {fmt(item.costPrice)}</option>)}
            </select>
          )}
          <input aria-label="交易证券代码" value={tradeCode} onChange={e => setTradeCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6 位股票代码" inputMode="numeric" />
          {selectedTradeHolding && (
            <div className="holdings-entry-hint">
              当前持有 <b>{selectedTradeHolding.name}</b> {maskSensitiveText(`${selectedTradeHolding.shares.toLocaleString("zh-CN")} 股`, privacyMask)}
              {typeof selectedTradeHolding.sellableShares === "number" && (
                <> · 今日可卖 <b>{maskSensitiveText(`${selectedTradeHolding.sellableShares.toLocaleString("zh-CN")} 股`, privacyMask)}</b></>
              )}
              {" · "}成本 <b>¥{fmt(selectedTradeHolding.costPrice)}</b>
            </div>
          )}
          <input aria-label="交易股数" value={tradeShares} onChange={e => setTradeShares(e.target.value)} placeholder="成交股数，如 100" inputMode="numeric" />
          {tradeSharePresets.length > 0 && (
            <div className="holdings-lot-pills" role="group" aria-label="交易股数快捷档位">
              <span className="holdings-lot-pills-label">{tradeSide === "sell" ? "快捷减仓：" : "快捷加仓："}</span>
              {tradeSharePresets.map(preset => (
                <button
                  key={`${preset.label}-${preset.shares}`}
                  type="button"
                  className={`holdings-lot-pill${tradeShares.trim() === String(preset.shares) ? " active" : ""}`}
                  onClick={() => setTradeShares(String(preset.shares))}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}
          <input aria-label="成交均价" value={tradePrice} onChange={e => setTradePrice(e.target.value)} placeholder="成交均价" inputMode="decimal" />
          {selectedTradeHolding && (() => {
            const livePrice = Number(quotes[selectedTradeHolding.code]?.quote?.latest);
            const hasLive = Number.isFinite(livePrice) && livePrice > 0;
            return (
              <div className="holdings-lot-pills">
                <span className="holdings-lot-pills-label">快捷填价：</span>
                {hasLive && (
                  <button type="button" className="holdings-lot-pill" onClick={() => setTradePrice(livePrice.toFixed(2))}>
                    现价 ¥{livePrice.toFixed(2)}
                  </button>
                )}
                <button type="button" className="holdings-lot-pill" onClick={() => setTradePrice(String(selectedTradeHolding.costPrice))}>
                  成本价 ¥{fmt(selectedTradeHolding.costPrice)}
                </button>
              </div>
            );
          })()}
          <div className="holdings-lot-pills setup-tag-row" role="group" aria-label="打法">
            <span className="holdings-lot-pills-label">打法：</span>
            {TRADE_SETUP_PRESETS.map(tag => (
              <button key={tag} type="button" aria-pressed={tradeSetup === tag} className={`holdings-lot-pill${tradeSetup === tag ? " active" : ""}`} onClick={() => setTradeSetup(tradeSetup === tag ? "" : tag)}>
                {tag}
              </button>
            ))}
          </div>
          <input aria-label="交易备注" value={tradeNote} onChange={e => setTradeNote(e.target.value)} placeholder="交易原因/计划备注（可选）" maxLength={160} />
          {tradeSide === "sell" && (
            <label className="holdings-dilute-check">
              <input type="checkbox" checked={tradeDiluteCost} onChange={e => setTradeDiluteCost(e.target.checked)} />
              <span>按卖出盈亏摊薄剩余持仓成本</span>
            </label>
          )}
          {tradePreview && (
            <div className={`holdings-trade-preview ${tradePreview.ok ? "ok" : "warn"}`} role="status">
              {tradePreview.ok ? tradePreview.summary : tradePreview.error}
            </div>
          )}
          {tradePreview && tradePreview.ok && tradePreview.t1Warning && (
            <div className="holdings-t1-warning">{tradePreview.t1Warning}</div>
          )}
          <button className="primary-btn" type="submit" disabled={submitting}>
            {submitting ? <LoaderCircle className="spin" size={16} /> : <PlusCircle size={16} />}
            {tradeSide === "buy" ? "确认加仓并重算成本" : "确认减仓并结算"}
          </button>
        </form>
      )}

      {entryMode === "paste" && (
        <form className="holdings-paste-form" onSubmit={e => void submitPasteImport(e)}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
            <label className="secondary-btn" style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
              <Upload size={14} />
              导入 .csv / .tsv / .txt 文件
              <input
                type="file"
                accept=".csv,.tsv,.txt"
                aria-label="选择持仓文件导入"
                style={{ display: "none" }}
                onChange={e => void handlePasteFileChange(e)}
              />
            </label>
            <small style={{ opacity: 0.72 }}>支持券商导出的 CSV/TSV/TXT 持仓表或直接粘贴</small>
          </div>
          <textarea
            rows={5}
            aria-label="粘贴持仓明细"
            value={pasteText}
            onChange={e => setPasteText(e.target.value)}
            placeholder={"直接从券商持仓页或表格复制粘贴，每行一只：\n600519 贵州茅台 200 1480.5 底仓\n000001 平安银行 1000 1000 14.85 15.20\n300059,500,21.8"}
          />
          {(pasteParsed.entries.length > 0 || pasteParsed.errors.length > 0) && (
            <div className="holdings-paste-preview">
              <small>
                识别有效记录 <b>{pasteParsed.entries.length}</b> 条
                {pasteParsed.entries.some(row => row.availableShares !== undefined) ? "（已自动识别券商多列持仓/可用/成本）" : ""}
                {pasteParsed.errors.length > 0 ? ` · 待修正 ${pasteParsed.errors.length} 行` : ""}
              </small>
              {pasteParsed.entries.length > 0 && (
                <div style={{ maxHeight: 220, overflowY: "auto", marginTop: 8 }}>
                  <table className="watch-stock-table" aria-label="持仓导入预览确认表">
                    <thead>
                      <tr>
                        <th scope="col">代码</th>
                        <th scope="col">名称</th>
                        <th scope="col">持仓股数</th>
                        <th scope="col">可用股数</th>
                        <th scope="col">成本价</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pasteParsed.entries.map(row => (
                        <tr key={row.code}>
                          <td>{row.code}</td>
                          <td>{row.name}</td>
                          <td>{maskSensitiveText(row.shares.toLocaleString("zh-CN"), privacyMask)}</td>
                          <td>{row.availableShares !== undefined ? maskSensitiveText(row.availableShares.toLocaleString("zh-CN"), privacyMask) : "—"}</td>
                          <td>{fmt(row.costPrice)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {pasteParsed.errors.slice(0, 3).map((err, i) => <p key={i} className="holdings-form-error">{err}</p>)}
            </div>
          )}
          <button className="primary-btn" type="submit" disabled={submitting || !pasteParsed.entries.length}>
            {submitting ? <LoaderCircle className="spin" size={16} /> : <ClipboardPaste size={16} />}
            确认导入或更新 ({pasteParsed.entries.length} 只)
          </button>
        </form>
      )}

      {formError && <div className="holdings-form-error" role="alert">{formError}</div>}
      {batchMessage && <div className="holdings-batch-notice" role="status">{batchMessage}</div>}
    </section>
  );
}
