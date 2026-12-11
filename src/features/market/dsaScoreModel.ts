/**
 * daily_stock_analysis（ZhuLinsen，MIT）的核心打分，忠实复刻自 src/stock_analyzer.py 的 StockTrendAnalyzer：
 *   趋势 30 + 乖离 20 + 量能 15 + 支撑 10 + MACD 15 + RSI(12) 10 = 100
 *   ≥80 且多头排列 → 强烈买入；≥60 且多头 / 弱多 → 买入；40–59 观望；20–39 减仓；<20 卖出。
 * 只用日线收盘、成交量计算，不联网。仅作参考：本机全A一年回测里该分数的买入信号平均每笔为负。
 */

export type DsaRow = { date?: string | undefined; close?: number | undefined; volume?: number | null | undefined };
export type DsaPart = { label: string; score: number; max: number; note: string };
export type DsaScore = {
  score: number;
  signal: "强烈买入" | "买入" | "观望" | "减仓" | "卖出";
  tone: "up" | "flat" | "down";
  trend: string;
  parts: DsaPart[];
  ma5: number; ma10: number; ma20: number; bias5: number; volumeRatio: number; rsi12: number | null;
};

const sma = (a: number[], n: number, i: number) => {
  if (i < n - 1) return NaN;
  let s = 0;
  for (let k = i - n + 1; k <= i; k++) s += a[k]!;
  return s / n;
};
function ema(a: number[], n: number) {
  const k = 2 / (n + 1);
  const out: number[] = [];
  let e = a[0]!;
  a.forEach((v, i) => { e = i === 0 ? v : v * k + e * (1 - k); out.push(e); });
  return out;
}
function wilderRsi(c: number[], n: number) {
  const out = new Array<number>(c.length).fill(NaN);
  let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i]! - c[i - 1]!, up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) {
      g += up; l += dn;
      if (i === n) { g /= n; l /= n; out[i] = g === 0 && l === 0 ? 50 : l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    } else {
      g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n;
      out[i] = g === 0 && l === 0 ? 50 : l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
  }
  return out;
}

export function dsaScore(rows: DsaRow[]): DsaScore | null {
  const clean = rows.filter(r => {
    const close = Number(r?.close);
    return Number.isFinite(close) && close > 0;
  });
  if (clean.length < 30) return null;
  const C = clean.map(r => Number(r.close));
  const V = clean.map(r => (r.volume === null || r.volume === undefined || String(r.volume).trim() === "" ? NaN : Number(r.volume)));
  const i = C.length - 1;
  const ma5 = sma(C, 5, i), ma10 = sma(C, 10, i), ma20 = sma(C, 20, i);
  const p5 = sma(C, 5, i - 1), p20 = sma(C, 20, i - 1);
  if (![ma5, ma10, ma20, p5, p20].every(v => Number.isFinite(v) && v > 0)) return null;
  const price = C[i]!;
  const parts: DsaPart[] = [];

  // 趋势（30）
  let trendKey = "CONSOLIDATION", trend = "震荡整理";
  if (ma5 > ma10 && ma10 > ma20) {
    const prev = (p5 - p20) / p20 * 100, curr = (ma5 - ma20) / ma20 * 100;
    if (curr > prev && curr > 5) { trendKey = "STRONG_BULL"; trend = "强势多头"; } else { trendKey = "BULL"; trend = "多头排列"; }
  } else if (ma5 > ma10 && ma10 <= ma20) { trendKey = "WEAK_BULL"; trend = "弱势多头"; }
  else if (ma5 < ma10 && ma10 < ma20) {
    const prev = (p20 - p5) / p5 * 100, curr = (ma20 - ma5) / ma5 * 100;
    if (curr > prev && curr > 5) { trendKey = "STRONG_BEAR"; trend = "强势空头"; } else { trendKey = "BEAR"; trend = "空头排列"; }
  } else if (ma5 < ma10 && ma10 >= ma20) { trendKey = "WEAK_BEAR"; trend = "弱势空头"; }
  const trendScore = ({ STRONG_BULL: 30, BULL: 26, WEAK_BULL: 18, CONSOLIDATION: 12, WEAK_BEAR: 8, BEAR: 4, STRONG_BEAR: 0 } as Record<string, number>)[trendKey] ?? 12;
  parts.push({ label: "趋势", score: trendScore, max: 30, note: `${trend}（MA5 ${ma5.toFixed(2)} / MA10 ${ma10.toFixed(2)} / MA20 ${ma20.toFixed(2)}）` });

  // 乖离（20）：阈值 5%
  const bias5 = (price - ma5) / ma5 * 100;
  const biasScore = bias5 < 0 ? (bias5 > -3 ? 20 : bias5 > -5 ? 16 : 8) : bias5 < 2 ? 18 : bias5 < 5 ? 14 : 4;
  const biasNote = bias5 < 0 ? (bias5 > -3 ? "略低于 MA5，回踩买点" : bias5 > -5 ? "回踩 MA5，观察支撑" : "跌离 MA5 过多，可能破位")
    : bias5 < 2 ? "贴近 MA5，介入好时机" : bias5 < 5 ? "略高于 MA5，可小仓" : "乖离过高，严禁追高";
  parts.push({ label: "乖离", score: biasScore, max: 20, note: `离 MA5 ${bias5 >= 0 ? "+" : ""}${bias5.toFixed(2)}%：${biasNote}` });

  // 量能（15）：当日量 / 前 5 日均量（缺失成交量或盘前/停牌 0 成交量时按中性 10 分处理，不误判为缩量回调）
  const prevVols = [V[i - 1]!, V[i - 2]!, V[i - 3]!, V[i - 4]!, V[i - 5]!];
  const validPrevVols = prevVols.filter(v => Number.isFinite(v) && v > 0);
  const curVol = V[i]!;
  const hasVol = Number.isFinite(curVol) && curVol >= 0 && prevVols.every(v => Number.isFinite(v) && v >= 0);
  const v5 = hasVol && validPrevVols.length > 0 ? validPrevVols.reduce((s, v) => s + v, 0) / validPrevVols.length : 0;
  const volumeRatio = hasVol && curVol > 0 && v5 > 0 ? curVol / v5 : 1;
  const chg = C[i - 1]! > 0 ? (price - C[i - 1]!) / C[i - 1]! : 0;
  const [volScore, volNote] = !hasVol || v5 <= 0 ? [10, "量能数据缺失，按中性计"]
    : curVol === 0 ? [10, "当日无成交，按中性计"]
    : volumeRatio >= 1.5 ? (chg > 0 ? [12, "放量上涨"] : [0, "放量下跌"])
    : volumeRatio <= 0.7 ? (chg > 0 ? [6, "缩量上涨，动能不足"] : [15, "缩量回调，洗盘特征"]) : [10, "量能正常"];
  parts.push({ label: "量能", score: volScore as number, max: 15, note: `量比 ${volumeRatio.toFixed(2)}：${volNote}` });

  // 支撑（10）：在 MA5 / MA10 上方 2% 以内
  const s5 = Math.abs(price - ma5) / ma5 <= 0.02 && price >= ma5;
  const s10 = Math.abs(price - ma10) / ma10 <= 0.02 && price >= ma10;
  parts.push({ label: "支撑", score: (s5 ? 5 : 0) + (s10 ? 5 : 0), max: 10, note: [s5 ? "MA5 支撑有效" : "", s10 ? "MA10 支撑有效" : ""].filter(Boolean).join("、") || "未贴近均线支撑" });

  // MACD（15）
  const e12 = ema(C, 12), e26 = ema(C, 26);
  const dif = e12.map((v, k) => v - e26[k]!), dea = ema(dif, 9);
  const pd = dif[i - 1]! - dea[i - 1]!, cd = dif[i]! - dea[i]!;
  const golden = pd <= 0 && cd > 0, death = pd >= 0 && cd < 0, zeroUp = dif[i - 1]! <= 0 && dif[i]! > 0, zeroDown = dif[i - 1]! >= 0 && dif[i]! < 0;
  const [macdScore, macdNote] = golden && dif[i]! > 0 ? [15, "零轴上金叉"] : zeroUp ? [10, "DIF 上穿零轴"] : golden ? [12, "金叉"]
    : death ? [0, "死叉"] : zeroDown ? [0, "DIF 下穿零轴"] : dif[i]! > 0 && dea[i]! > 0 ? [8, "多头区域"] : dif[i]! < 0 && dea[i]! < 0 ? [2, "空头区域"] : [8, "中性"];
  parts.push({ label: "MACD", score: macdScore as number, max: 15, note: macdNote as string });

  // RSI(12)（10）
  const r = wilderRsi(C, 12)[i]!;
  const rsi12 = Number.isFinite(r) ? r : null;
  const [rsiScore, rsiNote] = rsi12 === null ? [5, "数据不足"] : rsi12 > 70 ? [0, "超买"] : rsi12 > 60 ? [8, "强势"] : rsi12 >= 40 ? [5, "中性"] : rsi12 >= 30 ? [3, "弱势"] : [10, "超卖"];
  parts.push({ label: "RSI", score: rsiScore as number, max: 10, note: rsi12 === null ? (rsiNote as string) : `RSI12 ${rsi12.toFixed(1)}：${rsiNote}` });

  const score = parts.reduce((s, p) => s + p.score, 0);
  const bull = trendKey === "STRONG_BULL" || trendKey === "BULL";
  const signal: DsaScore["signal"] = score >= 80 && bull ? "强烈买入"
    : score >= 60 && (bull || trendKey === "WEAK_BULL") ? "买入"
    : score >= 40 ? "观望" : score >= 20 ? "减仓" : "卖出";
  return {
    score, signal, tone: signal === "强烈买入" || signal === "买入" ? "up" : signal === "观望" ? "flat" : "down",
    trend, parts, ma5, ma10, ma20, bias5, volumeRatio, rsi12
  };
}

/** 本机全A（5,068 只、2025-08 至 2026-11）按「次日开盘买、扣 0.25% 成本」回测该分数信号的结果，用于界面如实标注。 */
export const DSA_BACKTEST = Object.freeze({
  window: "2025-08 至 2026-11",
  strongBuy5: { trades: 4016, averageReturn: -0.58, winRate: 43.2 },
  buy5: { trades: 92821, averageReturn: -0.22, winRate: 44.5 }
});
