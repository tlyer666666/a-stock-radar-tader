import { useCallback, useEffect, useRef, useState } from "react";
import { Layers3, RefreshCw } from "lucide-react";
import type { StockPeersSnapshot } from "../../shared/ipc-contract";
import { inferAssetType } from "../../domain/securityIdentifiers";
import { startVisibleInterval } from "../../visiblePolling";
import { inMarketStreamWindow } from "../cockpit/indexBoardModel";

const pct = (v: number | null) => (v === null ? "--" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);
const tone = (v: number | null) => (v === null || v === 0 ? "" : v > 0 ? "rise" : "fall");
const money = (v: number | null) => (v === null ? "--" : v >= 1e8 ? `${(v / 1e8).toFixed(1)}亿` : `${Math.round(v / 1e4)}万`);

/** 同花顺个股页「所属行业」排行：同行业成分按涨幅排序，高亮当前股票并给出板块内名次。 */
export default function StockPeersPanel({ code, sectorCode, sectorName, live = true, onOpen }: {
  code: string; sectorCode: string; sectorName?: string | undefined; live?: boolean;
  onOpen: (security: Security) => void;
}) {
  const [data, setData] = useState<StockPeersSnapshot | null>(null);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const seqRef = useRef(0);
  const load = useCallback(async (forceRefresh = false) => {
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getStockPeers !== "function" || !/^\d{6}$/.test(code) || !/^\d{6}$/.test(sectorCode)) return;
    const seq = ++seqRef.current;
    try {
      const value = await api.getStockPeers({ code, sectorCode, ...(sectorName ? { sectorName } : {}), forceRefresh });
      if (seq !== seqRef.current) return;
      setData(value);
      setError("");
    } catch {
      if (seq === seqRef.current) setError("同行业成分暂时没取到");
    }
  }, [code, sectorCode, sectorName]);
  useEffect(() => { setData(null); setError(""); setExpanded(false); void load(false); return () => { seqRef.current += 1; }; }, [load]);
  useEffect(() => {
    if (!live) return undefined;
    return startVisibleInterval(() => { if (inMarketStreamWindow(Date.now())) void load(false); }, 60_000, { resumeOnVisible: true });
  }, [live, load]);

  if (typeof window !== "undefined" && typeof window.stockApi?.getStockPeers !== "function") return null;
  if (!/^\d{6}$/.test(sectorCode)) return null;

  const members = data?.members || [];
  const selfIndex = members.findIndex(m => m.code === code);
  const visibleLimit = expanded ? 40 : 10;
  const head = members.slice(0, visibleLimit);
  const showSelfRow = selfIndex >= visibleLimit;
  const self = selfIndex >= 0 ? members[selfIndex] : null;
  const beat = data && self ? Math.round((data.members.filter(m => m.changePct < self.changePct).length / Math.max(1, data.total - 1)) * 100) : null;

  return (
    <section className="panel stock-peers-panel" aria-label="同行业涨幅排行">
      <header className="stock-peers-head">
        <div className="stock-peers-title">
          <Layers3 size={15} />
          <h3>同行业排行 · {data?.sectorName || sectorName || sectorCode}</h3>
          {data && (
            <small className="cockpit-muted">
              {data.rank ? <>本股第 <b className="stock-peers-rank">{data.rank}</b> / {data.total}{beat !== null ? `，跑赢 ${beat}% 同行` : ""}</> : `成分 ${data.total} 只`}
              {" · "}涨 <span className="rise">{data.up}</span> 跌 <span className="fall">{data.down}</span>
              {" · "}均涨 <span className={tone(data.averageChangePct)}>{pct(data.averageChangePct)}</span>
              {!data.complete ? " · 仅前 100 只样本（配置扶摇 Key 可补全）" : data.source.includes("扶摇") ? " · 完整成分" : ""}
            </small>
          )}
        </div>
        <button type="button" className="table-action" aria-label="刷新同行业排行" onClick={() => void load(true)}><RefreshCw size={11} /></button>
      </header>
      {!data ? (
        <div className="cockpit-empty"><p>{error || "正在读取同行业成分…"}</p></div>
      ) : (
        <>
          <table className="cockpit-table stock-peers-table">
            <thead><tr><th>#</th><th>股票</th><th>现价</th><th>涨跌幅</th><th>成交额</th><th>换手</th></tr></thead>
            <tbody>
              {head.map((m, i) => <PeerRow key={m.code} index={i} peer={m} self={m.code === code} onOpen={onOpen} />)}
              {showSelfRow && self && (
                <>
                  <tr className="stock-peers-gap" aria-hidden="true"><td colSpan={6}>⋯</td></tr>
                  <PeerRow index={selfIndex} peer={self} self onOpen={onOpen} />
                </>
              )}
            </tbody>
          </table>
          {members.length > 10 && (
            <button type="button" className="link-btn stock-peers-more" onClick={() => setExpanded(v => !v)}>
              {expanded ? "收起" : `展开前 ${Math.min(40, members.length)} 名`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function PeerRow({ index, peer, self, onOpen }: { index: number; peer: StockPeersSnapshot["members"][number]; self: boolean; onOpen: (s: Security) => void }) {
  return (
    <tr className={self ? "is-self" : undefined}>
      <td className="stock-peers-idx">{index + 1}</td>
      <td>
        {self ? <b>{peer.name} <small>{peer.code}</small></b> : (
          <button type="button" className="link-btn" onClick={() => onOpen({ code: peer.code, name: peer.name, secid: peer.secid, assetType: inferAssetType(peer.code) })}>
            {peer.name} <small>{peer.code}</small>
          </button>
        )}
      </td>
      <td>{peer.latest === null ? "--" : peer.latest.toFixed(2)}</td>
      <td className={tone(peer.changePct)}>{pct(peer.changePct)}</td>
      <td>{money(peer.amount)}</td>
      <td>{peer.turnover === null ? "--" : `${peer.turnover.toFixed(2)}%`}</td>
    </tr>
  );
}
