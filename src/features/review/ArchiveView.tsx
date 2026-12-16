import { Archive, ChevronRight, Download, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReviewRecord } from "../../reviewArchive";
import { dateTimeText, previewSaveBlockedMessage } from "./reviewFormatters";
import type { ArchiveViewProps } from "./reviewTypes";

export function ArchiveView({ records, preview, onOpen, onExport }: ArchiveViewProps) {
  const [typeFilter, setTypeFilter] = useState<"all" | "market" | "stock">("all");
  const [archiveQuery, setArchiveQuery] = useState("");
  const marketCount = useMemo(() => records.filter((r) => r.type === "market").length, [records]);
  const stockCount = useMemo(() => records.filter((r) => r.type === "stock").length, [records]);
  const filteredRecords = useMemo(() => {
    const q = archiveQuery.trim().toLowerCase();
    return records.filter((record) => {
      if (typeFilter !== "all" && record.type !== typeFilter) return false;
      if (!q) return true;
      const hay = `${record.title} ${record.date} ${record.verdict} ${record.note || ""} ${record.ai?.headline || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [records, typeFilter, archiveQuery]);
  return (
    <div className="review-content">
      <section className="review-panel review-archive-head">
        <div><span>REVIEW JOURNAL</span><h2>{preview ? "预览复盘档案" : "复盘档案"}</h2><p>{previewSaveBlockedMessage(preview)}</p></div>
        <button onClick={onExport} disabled={!records.length}><Download size={16} />导出全部复盘</button>
      </section>
      {records.length > 0 && (
        <div className="review-archive-toolbar" role="region" aria-label="复盘档案筛选">
          <div className="review-archive-type-tabs" role="group" aria-label="档案类型">
            <button type="button" className={typeFilter === "all" ? "active" : ""} aria-pressed={typeFilter === "all"} onClick={() => setTypeFilter("all")}>全部 {records.length}</button>
            <button type="button" className={typeFilter === "market" ? "active" : ""} aria-pressed={typeFilter === "market"} onClick={() => setTypeFilter("market")}>市场 {marketCount}</button>
            <button type="button" className={typeFilter === "stock" ? "active" : ""} aria-pressed={typeFilter === "stock"} onClick={() => setTypeFilter("stock")}>个股 {stockCount}</button>
          </div>
          <label className="review-archive-search">
            <Search size={14} />
            <input
              type="search"
              aria-label="检索复盘档案"
              placeholder="按股票、日期、结论或备注检索…"
              value={archiveQuery}
              onChange={(event) => setArchiveQuery(event.target.value)}
            />
            {archiveQuery && <button type="button" aria-label="清空档案检索" onClick={() => setArchiveQuery("")}><X size={13} /></button>}
          </label>
        </div>
      )}
      {records.length ? (
        filteredRecords.length ? (
          <section className="review-archive-list">
            <div className="review-archive-columns" aria-hidden="true"><span>类型</span><span>复盘 / 时间</span><span>当时备注</span><span>复盘判断</span><span>记录口径</span><span /></div>
            {filteredRecords.map((record: ReviewRecord) => (
              <button key={record.id} className="review-panel" onClick={() => onOpen(record)}>
                <span className={`type ${record.type}`}>{record.type === "market" ? "市场" : "个股"}</span>
                <div><b>{record.title}</b><small>{dateTimeText(record.createdAt)}</small></div>
                <p>{record.note || "本次复盘未填写主观备注。"}</p>
                <em>{record.verdict}{record.ai?.headline && <small className="review-archive-ai">AI：{record.ai.cycle ? `【${record.ai.cycle}】` : ""}{record.ai.headline}</small>}</em>
                <strong>{record.snapshot?.decision ? "条件记录" : `旧诊断 ${record.score}`}</strong>
                <ChevronRight size={17} />
              </button>
            ))}
          </section>
        ) : (
          <div className="review-panel review-stock-empty">
            <Search size={30} /><h2>没有匹配的复盘档案</h2>
            <p>当前筛选条件下未找到记录。</p>
            <button type="button" className="secondary-btn" onClick={() => { setTypeFilter("all"); setArchiveQuery(""); }}>清除筛选</button>
          </div>
        )
      ) : (
        <div className="review-panel review-stock-empty">
          <Archive size={36} /><h2>还没有复盘档案</h2><p>在市场或个股复盘页填写笔记并保存后，会在这里形成时间序列记录。</p>
        </div>
      )}
    </div>
  );
}
