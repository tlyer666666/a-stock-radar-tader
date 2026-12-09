import { useEffect, useState } from "react";
import { Landmark } from "lucide-react";
import { shanghaiDateTag } from "../../dateUtils";

type DeskDetail = { name: string; net: number | null };
type DragonEntry = {
  name: string; changePct: number | null; net: number | null; buy: number | null; sell: number | null;
  orgNet: number | null; hotMoneyNet: number | null; reason: string; concepts: string[]; days: number | null;
  orgBuyCount?: number | null; orgSellCount?: number | null; netRate?: number | null;
  desks?: string[]; deskDetails?: DeskDetail[];
};
type EcologyLike = { available?: boolean; dragonTiger?: { date: string; byCode?: Record<string, DragonEntry> } | null };

const money = (v: number | null | undefined) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "--";
  const abs = Math.abs(v);
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return abs >= 1e8 ? `${sign}${(abs / 1e8).toFixed(2)}亿` : `${sign}${Math.round(abs / 1e4).toLocaleString("zh-CN")}万`;
};
const plain = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "--" : money(v).replace(/^\+/, ""));
const tone = (v: number | null | undefined) => (v === null || v === undefined || v === 0 ? "" : v > 0 ? "rise" : "fall");
const formatDragonDate = (raw: string) => {
  const normalized = String(raw || "").trim().replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  if (!normalized) return "最近交易日";
  const today = shanghaiDateTag();
  return today && today !== "--" && normalized < today ? `${normalized}（上一交易日）` : normalized;
};

/**
 * 个股页「龙虎榜」：当日（最近交易日）上榜时显示买卖总额、机构 / 游资净额、机构买卖席位数，
 * 以及上榜的知名游资席位与各自净买卖。数据来自同花顺扶摇（需在数据源设置里配置 Key）；不上榜不占位置。
 */
export default function StockDragonTigerPanel({ code }: { code: string }) {
  const [entry, setEntry] = useState<DragonEntry | null>(null);
  const [date, setDate] = useState("");
  useEffect(() => {
    setEntry(null);
    const api = typeof window !== "undefined" ? window.stockApi : undefined;
    if (typeof api?.getLimitEcology !== "function" || !/^\d{6}$/.test(code)) return undefined;
    let alive = true;
    void Promise.resolve(api.getLimitEcology({}))
      .then(raw => {
        if (!alive) return;
        const value = raw as unknown as EcologyLike;
        const hit = value?.dragonTiger?.byCode?.[code];
        if (hit) { setEntry(hit); setDate(value.dragonTiger?.date || ""); }
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [code]);

  if (!entry) return null;
  const desks = Array.isArray(entry.deskDetails) && entry.deskDetails.length
    ? entry.deskDetails
    : (entry.desks || []).map(name => ({ name, net: null }));
  const otherNet = entry.net !== null && entry.orgNet !== null && entry.hotMoneyNet !== null ? entry.net - entry.orgNet - entry.hotMoneyNet : null;

  return (
    <section className="panel stock-dragon-panel" aria-label="龙虎榜">
      <header className="stock-dragon-head">
        <div className="stock-dragon-title">
          <Landmark size={15} />
          <h3>龙虎榜</h3>
          <small className="cockpit-muted">{formatDragonDate(date)}{entry.days ? ` · ${entry.days} 日榜` : ""}{entry.reason ? ` · ${entry.reason}` : ""}</small>
        </div>
        {entry.concepts.length > 0 && <div className="stock-dragon-tags">{entry.concepts.slice(0, 4).map(c => <span key={c} className="cockpit-chip muted">{c}</span>)}</div>}
      </header>
      <div className="stock-dragon-facts">
        <div><span>买入</span><b className="rise">{plain(entry.buy)}</b></div>
        <div><span>卖出</span><b className="fall">{plain(entry.sell)}</b></div>
        <div><span>净买入</span><b className={tone(entry.net)}>{money(entry.net)}</b>{entry.netRate !== null && entry.netRate !== undefined && <small>占成交 {(entry.netRate * 100).toFixed(2)}%</small>}</div>
        <div>
          <span>机构</span><b className={tone(entry.orgNet)}>{money(entry.orgNet)}</b>
          {(entry.orgBuyCount != null || entry.orgSellCount != null) && <small>买 {entry.orgBuyCount ?? 0} 席 · 卖 {entry.orgSellCount ?? 0} 席</small>}
        </div>
        <div><span>游资</span><b className={tone(entry.hotMoneyNet)}>{money(entry.hotMoneyNet)}</b></div>
        {otherNet !== null && <div><span>其他席位</span><b className={tone(otherNet)}>{money(otherNet)}</b></div>}
      </div>
      {desks.length > 0 && (
        <div className="stock-dragon-desks">
          <span className="stock-dragon-desks-label">知名游资</span>
          {desks.map(desk => (
            <span key={desk.name} className={`stock-dragon-desk ${tone(desk.net)}`} title={desk.net === null ? desk.name : `${desk.name} 净${desk.net >= 0 ? "买" : "卖"} ${plain(Math.abs(desk.net))}`}>
              <b>{desk.name}</b>{desk.net !== null && <small>{money(desk.net)}</small>}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
