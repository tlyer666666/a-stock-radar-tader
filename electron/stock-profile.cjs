"use strict";

/**
 * 任意股票的「体检数据」：用日线（最近约 120 根）算出 AI 打分需要的客观指标。
 * 价位（支撑/压力）全部由这里按均线和区间高低点算出，AI 只能引用、不能自己编价位。
 * 纯函数，不联网；行情由调用方传入。
 */
const { priceLimitRate } = require("./price-limit-rules.cjs");
const { macd, rsi } = require("./trend-indicators.cjs");

const finite = value => typeof value === "number" && Number.isFinite(value) ? value : (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null);
const round = (value, digits = 2) => value === null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));
const pct = (now, before) => now !== null && before !== null && before > 0 ? round((now / before - 1) * 100) : null;

function cleanRows(rows) {
  const list = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const date = String(row?.date || "").slice(0, 10);
    const close = finite(row?.close), high = finite(row?.high), low = finite(row?.low), open = finite(row?.open);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || close === null || close <= 0 || high === null || low === null) continue;
    if (list.length && list.at(-1).date >= date) continue;
    list.push({
      date, open: open ?? close, close, high, low, volume: finite(row?.volume), amount: finite(row?.amount), turnover: finite(row?.turnover),
      ...(row?.noPriceLimit === true ? { noPriceLimit: true } : {}),
      ...(typeof row?.isST === "boolean" ? { isST: row.isST } : {})
    });
  }
  return list;
}

const average = values => {
  const usable = values.filter(value => value !== null && Number.isFinite(value));
  return usable.length === values.length && usable.length ? usable.reduce((sum, value) => sum + value, 0) / usable.length : null;
};
const movingAverage = (rows, size, end = rows.length) => end >= size ? average(rows.slice(end - size, end).map(row => row.close)) : null;

/** 以涨跌幅判断涨停（复权价对涨停价的四舍五入不敏感）：收盘涨幅达到限幅且收在最高价附近。 */
function limitState(previous, row, code, name) {
  if (!previous || row?.noPriceLimit === true || /^[NC]/i.test(String(name || "").trim())) return { limitUp: false, touched: false };
  const rate = priceLimitRate(code, name, row.date, typeof row?.isST === "boolean" ? row.isST : undefined);
  const tolerance = rate >= 0.2 ? 0.004 : 0.003;
  const closeGain = row.close / previous.close - 1;
  const highGain = row.high / previous.close - 1;
  const limitUp = closeGain >= rate - tolerance && row.close >= row.high * 0.999;
  return { limitUp, touched: !limitUp && highGain >= rate - tolerance };
}

/** 将日线聚合为周线（周一至周日为一个交易周）。 */
function aggregateWeeklyBars(bars) {
  const weeks = [];
  const weekKey = dateStr => {
    const ms = Date.parse(`${dateStr}T12:00:00Z`);
    if (!Number.isFinite(ms)) return dateStr;
    const d = new Date(ms);
    const day = d.getUTCDay() || 7; // Mon=1..Sun=7
    d.setUTCDate(d.getUTCDate() - (day - 1));
    return d.toISOString().slice(0, 10);
  };
  for (const row of bars) {
    const key = weekKey(row.date);
    const current = weeks.at(-1);
    if (!current || current.weekStart !== key) {
      weeks.push({
        weekStart: key, date: row.date, open: row.open, close: row.close,
        high: row.high, low: row.low, volume: row.volume ?? 0, amount: row.amount ?? 0
      });
    } else {
      current.date = row.date;
      current.close = row.close;
      current.high = Math.max(current.high, row.high);
      current.low = Math.min(current.low, row.low);
      if (row.volume !== null) current.volume += row.volume;
      if (row.amount !== null) current.amount += row.amount;
    }
  }
  return weeks;
}

/** 多周期共振（周线趋势 + 120日位置分位 + 周日共振判定）。 */
function buildWeeklyStructure(bars, dailyAlignment = "") {
  if (!Array.isArray(bars) || bars.length < 15) return null;
  const weeks = aggregateWeeklyBars(bars);
  if (weeks.length < 5) return null;
  const lastW = weeks.at(-1);
  const wMa5 = movingAverage(weeks, 5);
  const wMa10 = movingAverage(weeks, 10);
  const wMa20 = movingAverage(weeks, 20);
  let alignment = "周线震荡";
  if (wMa5 !== null && wMa10 !== null && wMa20 !== null) {
    if (lastW.close >= wMa5 && wMa5 > wMa10 && wMa10 > wMa20) alignment = "周线多头";
    else if (lastW.close <= wMa5 && wMa5 < wMa10 && wMa10 < wMa20) alignment = "周线空头";
  } else if (wMa5 !== null && wMa10 !== null) {
    if (lastW.close >= wMa5 && wMa5 > wMa10) alignment = "周线偏多";
    else if (lastW.close <= wMa5 && wMa5 < wMa10) alignment = "周线偏空";
  }
  let macdDir = "";
  if (weeks.length >= 12) {
    const wMacd = macd(weeks.map(w => w.close));
    const hNow = wMacd.histogram[wMacd.histogram.length - 1];
    const hPrev = wMacd.histogram[wMacd.histogram.length - 2];
    if (Number.isFinite(hNow) && Number.isFinite(hPrev)) {
      if (hNow > 0) macdDir = hNow >= hPrev ? "多头放大" : "多头走弱";
      else macdDir = hNow >= hPrev ? "空头收敛" : "空头放大";
    }
  }
  const lookback = bars.slice(-Math.min(bars.length, 120));
  const hi = Math.max(...lookback.map(r => r.high));
  const lo = Math.min(...lookback.map(r => r.low));
  const pos120Pct = hi > lo ? round(((lastW.close - lo) / (hi - lo)) * 100, 1) : 50;
  const weeklyBull = alignment === "周线多头" || alignment === "周线偏多";
  const weeklyBear = alignment === "周线空头" || alignment === "周线偏空";
  const dailyBull = dailyAlignment === "多头排列" || dailyAlignment === "短期多头排列";
  const dailyBear = dailyAlignment === "空头排列" || dailyAlignment === "短期空头排列";
  let resonance = "震荡分化";
  if (weeklyBull && dailyBull) resonance = "周日多头共振";
  else if (weeklyBull && !dailyBull) resonance = "周多日调(回踩)";
  else if (weeklyBear && dailyBull) resonance = "周空日强(反弹)";
  else if (weeklyBear && dailyBear) resonance = "周日空头共振";
  return {
    bars: weeks.length,
    ma5: round(wMa5),
    ma10: round(wMa10),
    ma20: round(wMa20),
    aboveMa20: wMa20 !== null ? lastW.close >= wMa20 : null,
    alignment,
    macdDir,
    pos120Pct,
    resonance
  };
}

/** 筹码分布估算（AVWAP 成本线 + 成交密集区/筹码峰 + 获利盘比例 + 上方套牢盘厚度）。 */
function buildChipProfile(bars) {
  if (!Array.isArray(bars) || bars.length < 10) return null;
  const last = bars.at(-1);
  const vwap = count => {
    const slice = bars.slice(-count);
    if (slice.length < Math.min(5, count)) return null;
    let pv = 0, vSum = 0;
    for (const row of slice) {
      const typical = (row.high + row.low + row.close) / 3;
      const weight = row.volume && row.volume > 0
        ? row.volume
        : row.amount && row.amount > 0
          ? row.amount / Math.max(typical, 0.01)
          : 1;
      pv += typical * weight;
      vSum += weight;
    }
    return vSum > 0 ? round(pv / vSum) : null;
  };
  const avwap20 = vwap(20);
  const avwap60 = vwap(60);
  const window = bars.slice(-Math.min(bars.length, 120));
  const minPrice = Math.min(...window.map(r => r.low));
  const maxPrice = Math.max(...window.map(r => r.high));
  if (!(maxPrice > minPrice)) return null;
  const bins = 20;
  const step = (maxPrice - minPrice) / bins;
  const weights = new Array(bins).fill(0);
  const n = window.length;
  for (let i = 0; i < n; i += 1) {
    const row = window[i];
    // 近端筹码留存权重更高（0.45 → 1.0）
    const recency = 0.45 + 0.55 * (i / Math.max(1, n - 1));
    const baseWeight = (row.amount && row.amount > 0 ? row.amount / Math.max(row.close, 0.01) : row.volume && row.volume > 0 ? row.volume : 1) * recency;
    const lowIdx = Math.max(0, Math.min(bins - 1, Math.floor((row.low - minPrice) / step)));
    const highIdx = Math.max(0, Math.min(bins - 1, Math.floor((row.high - minPrice) / step)));
    const span = Math.max(1, highIdx - lowIdx + 1);
    for (let b = lowIdx; b <= highIdx; b += 1) weights[b] += baseWeight / span;
  }
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  if (!(totalWeight > 0)) return null;
  let peakIdx = 0;
  for (let b = 1; b < bins; b += 1) if (weights[b] > weights[peakIdx]) peakIdx = b;
  const peakPrice = round(minPrice + (peakIdx + 0.5) * step);
  let profitW = 0, overheadW = 0, maxOverheadIdx = -1, maxOverheadVal = 0;
  const close = last.close;
  for (let b = 0; b < bins; b += 1) {
    const center = minPrice + (b + 0.5) * step;
    if (center <= close) profitW += weights[b];
    else if (center <= close * 1.15) {
      overheadW += weights[b];
      if (weights[b] > maxOverheadVal) { maxOverheadVal = weights[b]; maxOverheadIdx = b; }
    }
  }
  const profitRatioPct = round((profitW / totalWeight) * 100, 1);
  const overheadPressurePct = round((overheadW / totalWeight) * 100, 1);
  const pressureLevel = overheadPressurePct >= 38 ? "重" : overheadPressurePct >= 18 ? "中" : "轻";
  const nearestTrappedZone = maxOverheadIdx >= 0 && overheadPressurePct >= 12
    ? [round(minPrice + maxOverheadIdx * step), round(minPrice + (maxOverheadIdx + 1) * step)]
    : null;
  return {
    avwap20,
    avwap60,
    vsAvwap20Pct: pct(close, avwap20),
    vsAvwap60Pct: pct(close, avwap60),
    peakPrice,
    profitRatioPct,
    overheadPressurePct,
    pressureLevel,
    ...(nearestTrappedZone ? { nearestTrappedZone } : {})
  };
}

/** 波动率 ATR(14) 与精确盈亏比 R:R 测算。 */
function buildRiskReward(bars, support = [], resistance = []) {
  if (!Array.isArray(bars) || bars.length < 5) return null;
  const last = bars.at(-1);
  const close = last.close;
  const trList = [];
  for (let i = Math.max(1, bars.length - 14); i < bars.length; i += 1) {
    const cur = bars[i], prev = bars[i - 1];
    trList.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
  }
  const atr14 = trList.length ? round(trList.reduce((s, v) => s + v, 0) / trList.length, 3) : null;
  const atrPct = atr14 !== null && close > 0 ? round((atr14 / close) * 100, 2) : null;

  // 近 20 日最大回撤与长上影抛压次数
  const recent20 = bars.slice(-20);
  let peak = recent20[0].high, maxDd = 0, upperShadowDays = 0;
  for (const row of recent20) {
    if (row.high > peak) peak = row.high;
    if (peak > 0) maxDd = Math.min(maxDd, ((row.low - peak) / peak) * 100);
    const bodyTop = Math.max(row.open, row.close);
    if (row.close > 0 && (row.high - bodyTop) / row.close >= 0.03) upperShadowDays += 1;
  }

  // 有效止损位：在支撑位里找离现价 1.5%~12% 的最近位，否则用 1.5×ATR 止损（ATR=0 时按 5% 兜底）
  const hasAtr = atr14 !== null && atr14 > 0;
  const validStop = support.find(item => item.price < close * 0.985 && item.price >= close * 0.88);
  const atrStop = hasAtr ? round(Math.max(close * 0.88, Math.min(close * 0.985, close - 1.5 * atr14))) : round(close * 0.95);
  const stopPrice = validStop ? validStop.price : atrStop;
  const stopLabel = validStop ? validStop.label : hasAtr ? "1.5×ATR止损" : "5%参考止损";
  const stopDistancePct = stopPrice && stopPrice < close && close > 0 ? round(((close - stopPrice) / close) * 100, 2) : null;

  // 第一/第二目标位：优先取上方 ≥2% 的真实压力位，若处于突破/无压力区则按 ATR 推算扩展空间，保证 target2 > target1
  const validTargets = resistance.filter(item => item.price >= close * 1.02);
  const target1 = validTargets[0] || (hasAtr ? { label: "2.5×ATR扩展", price: round(close + 2.5 * atr14) } : null);
  const rawTarget2 = validTargets[1] || (hasAtr ? { label: "4×ATR扩展", price: round(close + 4 * atr14) } : null);
  const target2 = rawTarget2 && (!target1 || rawTarget2.price > target1.price) ? rawTarget2 : null;
  const upside1Pct = target1 && target1.price > close && close > 0 ? round(((target1.price - close) / close) * 100, 2) : null;
  const rrRatio = upside1Pct !== null && stopDistancePct !== null && stopDistancePct > 0.2
    ? round(upside1Pct / stopDistancePct, 2)
    : null;
  const rrGrade = rrRatio === null ? "" : rrRatio >= 2.5 ? "高赔率" : rrRatio >= 1.5 ? "合格" : "偏低";
  return {
    atr14: round(atr14, 2),
    atrPct,
    maxDrawdown20Pct: round(maxDd, 1),
    upperShadowDays20: upperShadowDays,
    entryRef: round(close),
    stopPrice,
    stopLabel,
    stopDistancePct,
    target1Price: target1?.price ?? null,
    target1Label: target1?.label || "",
    target2Price: target2?.price ?? null,
    target2Label: target2?.label || "",
    upside1Pct,
    rrRatio,
    rrGrade
  };
}

/** 相对强弱（RS）：个股相对基准指数（如沪深300）按起止交易日严格对齐的 5/20/60 日超额收益（百分点）。 */
function buildRelativeStrength(bars, benchmarkRows, benchName = "沪深300") {
  const bench = cleanRows(benchmarkRows);
  if (!Array.isArray(bars) || bars.length < 6 || bench.length < 6) return null;
  const benchByDate = new Map(bench.map((row, idx) => [row.date, idx]));
  const findBenchAtOrBefore = targetDate => {
    const exact = benchByDate.get(targetDate);
    if (exact !== undefined) return exact;
    for (let i = bench.length - 1; i >= 0; i -= 1) {
      if (bench[i].date <= targetDate) return i;
    }
    return undefined;
  };
  const lastDate = bars.at(-1).date;
  const endBenchIdx = findBenchAtOrBefore(lastDate);
  if (endBenchIdx === undefined || endBenchIdx < 5) return null;
  const excess = days => {
    if (bars.length <= days) return null;
    const startBar = bars.at(-1 - days);
    const startBenchIdx = findBenchAtOrBefore(startBar.date);
    if (startBenchIdx === undefined || startBenchIdx >= endBenchIdx) return null;
    const stockRet = pct(bars.at(-1).close, startBar.close);
    const benchRet = pct(bench[endBenchIdx].close, bench[startBenchIdx].close);
    return stockRet !== null && benchRet !== null ? round(stockRet - benchRet, 2) : null;
  };
  const rs5 = excess(5), rs20 = excess(20), rs60 = excess(60);
  if (rs5 === null && rs20 === null) return null;
  const ref = rs20 ?? rs5;
  const rsTrend = ref >= 8 ? "显著跑赢" : ref >= 2 ? "温和跑赢" : ref <= -8 ? "显著跑输" : ref <= -2 ? "弱于大盘" : "与大盘同步";
  return { benchName, rs5, rs20, rs60, rsTrend };
}

/** 基本面与估值排雷摘要（纯函数，复用 fundamentals.cjs 输出）。 */
function summarizeFundamentals(raw, latestPrice = null, announcements = []) {
  const reports = Array.isArray(raw?.reports) ? raw.reports : [];
  if (!reports.length) return null;
  const latest = reports[0];
  const prev = reports[1] || null;
  const price = finite(latestPrice);
  const ttmEps = finite(raw?.ttmEps);
  const peTtm = price !== null && price > 0 && ttmEps !== null && ttmEps > 0 ? round(price / ttmEps, 1) : null;
  const pb = price !== null && price > 0 && finite(latest.bps) !== null && finite(latest.bps) > 0 ? round(price / finite(latest.bps), 2) : null;
  const revYoy = finite(latest.revenueYoyPct);
  const profYoy = finite(latest.netProfitYoyPct);
  const prevProfYoy = finite(prev?.netProfitYoyPct);
  const roePct = finite(latest.roePct);
  const periodStr = String(latest.period || "");
  const roeAnnualFactor = periodStr.endsWith("-03-31") ? 4
    : periodStr.endsWith("-06-30") ? 2
      : periodStr.endsWith("-09-30") ? (4 / 3)
        : 1;
  const annualizedRoePct = roePct !== null ? roePct * roeAnnualFactor : null;
  const grossMarginPct = finite(latest.grossMarginPct);
  const prevMargin = finite(prev?.grossMarginPct);
  const eps = finite(latest.eps);
  const opCash = finite(latest.opCashPerShare);
  const cashflowRatio = eps !== null && eps > 0 && opCash !== null ? round(opCash / eps, 2) : null;
  const peg = peTtm !== null && profYoy !== null && profYoy > 5 ? round(peTtm / profYoy, 2) : null;

  let profitAccel = "平稳";
  if ((ttmEps !== null && ttmEps <= 0) || (finite(latest.netProfitYi) !== null && finite(latest.netProfitYi) < 0)) profitAccel = "亏损";
  else if (profYoy !== null && profYoy <= -15) profitAccel = "下滑";
  else if (profYoy !== null && prevProfYoy !== null) {
    if (profYoy > 0 && profYoy - prevProfYoy >= 8) profitAccel = "加速";
    else if (profYoy - prevProfYoy <= -10) profitAccel = "放缓";
  } else if (profYoy !== null && profYoy >= 20) profitAccel = "高增";

  const marginTrend = grossMarginPct !== null && prevMargin !== null
    ? (grossMarginPct - prevMargin >= 1 ? "改善" : grossMarginPct - prevMargin <= -1 ? "承压" : "稳定")
    : "";
  const cashflowQuality = cashflowRatio === null
    ? (opCash !== null && opCash < 0 ? "现金流为负" : "")
    : cashflowRatio >= 0.8 ? "优质" : cashflowRatio >= 0.4 ? "一般" : cashflowRatio >= 0 ? "偏弱" : "背离";

  const redFlags = [];
  if (ttmEps !== null && ttmEps <= 0) redFlags.push("滚动亏损(TTM EPS≤0)");
  else if (ttmEps === null && finite(latest.netProfitYi) !== null && finite(latest.netProfitYi) < 0) redFlags.push("最新报告期亏损");
  if (profYoy !== null && profYoy <= -30) redFlags.push(`净利润同比大降(${profYoy}%)`);
  if (revYoy !== null && revYoy <= -20) redFlags.push(`营收显著萎缩(${revYoy}%)`);
  if (cashflowRatio !== null && cashflowRatio < 0) redFlags.push("经营现金流为负且与盈利背离");
  if (peTtm !== null && peTtm > 90 && (profYoy === null || profYoy < 50)) redFlags.push(`高估值透支(PE ${peTtm})`);
  const riskNotices = (Array.isArray(announcements) ? announcements : []).filter(item => (item?.risk ?? 0) >= 3);
  if (riskNotices.length) redFlags.push(`近期重大风险公告(${riskNotices.length}条)`);

  let qualityGrade = "中";
  if (riskNotices.length > 0 || redFlags.length >= 2 || (ttmEps !== null && ttmEps <= 0 && (profYoy ?? 0) <= -30)) qualityGrade = "风险";
  else if (redFlags.length === 1) qualityGrade = "弱";
  else if ((annualizedRoePct ?? 0) >= 12 && (profYoy ?? 0) >= 15 && (revYoy ?? 0) >= 10 && (cashflowRatio === null || cashflowRatio >= 0.6)) qualityGrade = "优";
  else if ((annualizedRoePct ?? 0) >= 6 && (profYoy ?? -99) >= 0) qualityGrade = "良";

  return {
    period: latest.period,
    label: latest.label,
    peTtm,
    pb,
    peg,
    roePct,
    grossMarginPct,
    marginTrend,
    revenueYi: latest.revenueYi ?? null,
    revenueYoyPct: revYoy,
    netProfitYi: latest.netProfitYi ?? null,
    netProfitYoyPct: profYoy,
    profitAccel,
    cashflowRatio,
    cashflowQuality,
    qualityGrade,
    redFlags
  };
}

/** 结合板块排名、龙虎榜、连板与成交额，标注个股在市场中的生态位角色。 */
function classifyStockRole(profile, sectorInfo = null, dragonTiger = null) {
  const boards = profile?.consecutiveBoards || 0;
  const avgAmt = profile?.avgAmount20Yi ?? profile?.amountYi ?? 0;
  const rs20 = profile?.relativeStrength?.rs20 ?? null;
  const bull = profile?.alignment === "多头排列" || profile?.alignment === "短期多头排列";
  const bear = profile?.alignment === "空头排列";
  const rankIdx = sectorInfo?.rankInSector ? finite(String(sectorInfo.rankInSector).split("/")[0]) : null;
  const indRank = finite(sectorInfo?.industryRankIndex);
  const secChange = finite(sectorInfo?.changePct);
  const secLimits = finite(sectorInfo?.limitUps);
  const inStrongSector = Boolean(sectorInfo && (
    (indRank !== null && indRank >= 1 && indRank <= 10)
    || (secChange !== null && secChange >= 2)
    || (secLimits !== null && secLimits >= 3)
  ));
  if (boards >= 3) return "空间龙头";
  if (boards >= 1 && inStrongSector) return "主线领涨";
  if (bull && avgAmt >= 8 && (rs20 === null || rs20 >= 3)) return "趋势中军";
  if (inStrongSector && rankIdx !== null && rankIdx <= 5) return "板块前排";
  if (boards === 1) return "首板异动";
  if (dragonTiger && finite(dragonTiger.orgNetYi) > 0.3 && bull) return "机构趋势";
  if (inStrongSector && rankIdx !== null && rankIdx > 15) return "跟风后排";
  if (bear && (rs20 === null || rs20 < -5)) return "弱势阴跌";
  return "独立震荡";
}

/**
 * @param {{ code: string, name?: string, industry?: string, rows: Array<object>, benchmarkRows?: Array<object>, benchName?: string, fundamentals?: object, sectorInfo?: object, dragonTiger?: object }} input
 * @returns 体检数据；日线不足 2 根时返回 null。
 */
function buildStockProfile({ code, name = "", industry = "", rows, benchmarkRows = null, benchName = "沪深300", fundamentals = null, announcements = null, sectorInfo = null, dragonTiger = null, nowMs = null } = {}) {
  const bars = cleanRows(rows);
  if (nowMs !== null && Number.isFinite(Number(nowMs)) && bars.length > 2) {
    const cn = new Date(Number(nowMs) + 8 * 3600_000);
    const todayCn = cn.toISOString().slice(0, 10);
    const minute = cn.getUTCHours() * 60 + cn.getUTCMinutes();
    if (minute < 9 * 60 + 30 && bars.at(-1).date === todayCn) bars.pop();
  }
  if (!/^\d{6}$/.test(String(code || "")) || bars.length < 2) return null;
  const last = bars.at(-1);
  const previous = bars.at(-2);
  let intradayElapsedMinutes = null;
  if (nowMs !== null && Number.isFinite(Number(nowMs))) {
    const cn = new Date(Number(nowMs) + 8 * 3600_000);
    const todayCn = cn.toISOString().slice(0, 10);
    const minute = cn.getUTCHours() * 60 + cn.getUTCMinutes();
    if (last.date === todayCn && minute >= 9 * 60 + 30 && minute < 15 * 60) {
      intradayElapsedMinutes = Math.max(0, Math.min(120, minute - 570)) + Math.max(0, Math.min(120, minute - 780));
    }
  }
  const closeAgo = days => bars.length > days ? bars.at(-1 - days).close : null;
  const ma = { ma5: movingAverage(bars, 5), ma10: movingAverage(bars, 10), ma20: movingAverage(bars, 20), ma60: movingAverage(bars, 60) };
  const above = Object.fromEntries(Object.entries(ma).map(([key, value]) => [key, value === null ? null : last.close >= value]));
  const recent = (count) => bars.slice(-count);
  const high20 = Math.max(...recent(20).map(row => row.high));
  const low20 = Math.min(...recent(20).map(row => row.low));
  const high60 = Math.max(...recent(60).map(row => row.high));
  const low60 = Math.min(...recent(60).map(row => row.low));
  const prevVolumes = bars.slice(-6, -1).map(row => row.volume);
  const volumeScale = intradayElapsedMinutes !== null
    ? (intradayElapsedMinutes >= 15 ? 240 / intradayElapsedMinutes : null)
    : 1;
  const volumeRatio = volumeScale !== null && last.volume !== null && prevVolumes.length === 5 && average(prevVolumes) > 0
    ? round((last.volume * volumeScale) / average(prevVolumes))
    : null;
  const amountWindow = intradayElapsedMinutes !== null && bars.length > 2 ? bars.slice(-21, -1) : recent(20);
  const amounts20 = amountWindow.map(row => row.amount).filter(value => value !== null);

  // 涨停记录：近 20 根内涨停次数、炸板（摸到涨停没封住）次数、最近一次涨停、当前连板。
  const states = bars.map((row, index) => limitState(bars[index - 1], row, code, name));
  const window = states.slice(-20);
  const limitUps20 = window.filter(item => item.limitUp).length;
  const broken20 = window.filter(item => item.touched).length;
  let lastLimitIndex = -1;
  for (let index = states.length - 1; index >= 0; index -= 1) if (states[index].limitUp) { lastLimitIndex = index; break; }
  let boards = 0;
  for (let index = states.length - 1; index >= 0 && states[index].limitUp; index -= 1) boards += 1;

  // 支撑/压力：均线和区间高低点里，低于现价的取最近的 3 个做支撑，高于现价的取最近的 3 个做压力。
  const candidates = [
    { label: "5日线", price: ma.ma5 }, { label: "10日线", price: ma.ma10 }, { label: "20日线", price: ma.ma20 }, { label: "60日线", price: ma.ma60 },
    { label: "近20日最低", price: low20 }, { label: "近60日最低", price: low60 }, { label: "近20日最高", price: high20 }, { label: "近60日最高", price: high60 },
    ...(lastLimitIndex >= 0 ? [{ label: "最近涨停日最低", price: bars[lastLimitIndex].low }] : [])
  ].filter(item => item.price !== null && Number.isFinite(item.price)).map(item => ({ label: item.label, price: round(item.price) }));
  const unique = list => list.filter((item, index) => list.findIndex(other => Math.abs(other.price - item.price) < 0.005) === index);
  const support = unique(candidates.filter(item => item.price < last.close).sort((a, b) => b.price - a.price)).slice(0, 3);
  const resistance = unique(candidates.filter(item => item.price > last.close).sort((a, b) => a.price - b.price)).slice(0, 3);

  // 技术指标：MACD(12,26,9)、RSI(6/14)、5日线乖离、均线排列、近 20 根内未回补的跳空缺口。
  const closes = bars.map(row => row.close);
  const macdLines = bars.length >= 26 ? macd(closes) : { dif: [], dea: [], histogram: [] };
  const at = (series, back = 0) => { const value = series[series.length - 1 - back]; return Number.isFinite(value) ? value : null; };
  const dif = at(macdLines.dif), dea = at(macdLines.dea), hist = at(macdLines.histogram), histPrev = at(macdLines.histogram, 1);
  let crossDays = null, cross = "";
  for (let back = 0; back < Math.min(5, bars.length - 1); back += 1) {
    const difNow = at(macdLines.dif, back), deaNow = at(macdLines.dea, back);
    const difBefore = at(macdLines.dif, back + 1), deaBefore = at(macdLines.dea, back + 1);
    if (difNow === null || deaNow === null || difBefore === null || deaBefore === null) break;
    const nowDiff = difNow - deaNow;
    const beforeDiff = difBefore - deaBefore;
    if (beforeDiff <= 0 && nowDiff > 0) { cross = "金叉"; crossDays = back; break; }
    if (beforeDiff >= 0 && nowDiff < 0) { cross = "死叉"; crossDays = back; break; }
  }
  const rsi14 = at(rsi(closes, 14)), rsi6 = at(rsi(closes, 6));
  const bias5 = ma.ma5 ? round((last.close / ma.ma5 - 1) * 100) : null;
  const alignment = [ma.ma5, ma.ma10, ma.ma20, ma.ma60].some(value => value === null) ? (ma.ma5 !== null && ma.ma10 !== null && ma.ma20 !== null
    ? (ma.ma5 > ma.ma10 && ma.ma10 > ma.ma20 ? "短期多头排列" : ma.ma5 < ma.ma10 && ma.ma10 < ma.ma20 ? "短期空头排列" : "均线交织") : "")
    : ma.ma5 > ma.ma10 && ma.ma10 > ma.ma20 && ma.ma20 > ma.ma60 ? "多头排列" : ma.ma5 < ma.ma10 && ma.ma10 < ma.ma20 && ma.ma20 < ma.ma60 ? "空头排列" : "均线交织";
  const gaps = [];
  for (let index = Math.max(1, bars.length - 20); index < bars.length; index += 1) {
    const before = bars[index - 1], row = bars[index], after = bars.slice(index + 1);
    if (row.low > before.high && after.every(next => next.low > before.high)) gaps.push({ type: "向上缺口", date: row.date, top: round(row.low), bottom: round(before.high) });
    if (row.high < before.low && after.every(next => next.high < before.low)) gaps.push({ type: "向下缺口", date: row.date, top: round(before.low), bottom: round(row.high) });
  }
  const recentGaps = gaps.slice(-3);
  for (const gap of recentGaps) {
    if (gap.type === "向上缺口") candidates.push({ label: "向上缺口上沿", price: gap.top }, { label: "向上缺口下沿", price: gap.bottom });
    else candidates.push({ label: "向下缺口下沿", price: gap.bottom }, { label: "向下缺口上沿", price: gap.top });
  }
  const levelPool = unique(candidates);
  support.splice(0, support.length, ...unique(levelPool.filter(item => item.price < last.close).sort((a, b) => b.price - a.price)).slice(0, 3));
  resistance.splice(0, resistance.length, ...unique(levelPool.filter(item => item.price > last.close).sort((a, b) => a.price - b.price)).slice(0, 3));

  // 专业扩展维度：多周期周线共振、筹码/AVWAP、ATR与盈亏比 R:R、相对强弱 RS、基本面与估值排雷、生态位角色。
  const weekly = buildWeeklyStructure(bars, alignment);
  const chip = buildChipProfile(bars);
  const riskReward = buildRiskReward(bars, support, resistance);
  const relativeStrength = benchmarkRows ? buildRelativeStrength(bars, benchmarkRows, benchName) : null;
  const normalizedNotices = Array.isArray(announcements)
    ? (announcements.every(a => a && typeof a.risk === "number") ? announcements : summarizeAnnouncements(announcements, last.date))
    : [];
  const fundamentalSummary = fundamentals ? summarizeFundamentals(fundamentals, last.close, normalizedNotices) : null;

  const baseProfile = {
    code: String(code), name: String(name || code).slice(0, 12), industry: String(industry || "").slice(0, 12),
    asOfDate: last.date, bars: bars.length,
    latest: round(last.close), changePct: pct(last.close, previous.close),
    turnover: round(last.turnover), amountYi: last.amount === null ? null : round(last.amount / 1e8),
    avgAmount20Yi: amounts20.length ? round(amounts20.reduce((sum, value) => sum + value, 0) / amounts20.length / 1e8) : null,
    volumeRatio,
    return5: pct(last.close, closeAgo(5)), return20: pct(last.close, closeAgo(20)), return60: pct(last.close, closeAgo(60)),
    ma: Object.fromEntries(Object.entries(ma).map(([key, value]) => [key, round(value)])), above,
    high20: round(high20), low20: round(low20), high60: round(high60), low60: round(low60),
    fromHigh20Pct: pct(last.close, high20), fromLow20Pct: pct(last.close, low20),
    limitUps20, broken20, consecutiveBoards: boards,
    lastLimitDate: lastLimitIndex >= 0 ? bars[lastLimitIndex].date : "",
    daysSinceLimit: lastLimitIndex >= 0 ? bars.length - 1 - lastLimitIndex : null,
    macd: { dif: round(dif, 3), dea: round(dea, 3), hist: round(hist, 3), histTrend: hist === null || histPrev === null ? "" : Math.abs(hist) > Math.abs(histPrev) ? "放大" : "缩小", cross, crossDays },
    rsi6: round(rsi6, 1), rsi14: round(rsi14, 1), bias5, alignment, gaps: recentGaps,
    support, resistance,
    ...(weekly ? { weekly } : {}),
    ...(chip ? { chip } : {}),
    ...(riskReward ? { riskReward } : {}),
    ...(relativeStrength ? { relativeStrength } : {}),
    ...(fundamentalSummary ? { fundamentals: fundamentalSummary } : {}),
    ...(sectorInfo ? { sectorInfo } : {}),
    ...(dragonTiger ? { dragonTiger } : {})
  };
  const ecologicalRole = classifyStockRole(baseProfile, sectorInfo, dragonTiger);
  return { ...baseProfile, ecologicalRole };
}

const DIRECTION_LABEL = { positive: "利好", negative: "利空", mixed: "多空交织", neutral: "中性" };
/**
 * 公告整理成 AI 用的消息面：只取数据日前 30 天内的，最多 5 条（风险高的优先，其次按时间新旧）。
 * 方向和风险等级沿用公告分类规则（关键词判断，不是 AI 判断）。
 */
function summarizeAnnouncements(list, asOfDate, days = 30) {
  const end = Date.parse(`${/^\d{4}-\d{2}-\d{2}$/.test(String(asOfDate || "")) ? asOfDate : new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)}T23:59:59+08:00`);
  const start = end - days * 86400000;
  const rows = [];
  for (const item of Array.isArray(list) ? list : []) {
    // 优先用带时分秒的 display_time；纯日期（YYYY-MM-DD）补成当天 0 点，否则 Date.parse 会得到 NaN、公告被漏掉。
    const raw = String(item?.display_time || item?.notice_date || "").trim().replace(" ", "T").slice(0, 19);
    const time = Date.parse(`${/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00` : raw}+08:00`);
    const title = String(item?.title || "").replace(/\s+/g, " ").trim();
    if (!title || !Number.isFinite(time) || time < start || time > end + 86400000) continue;
    const risk = Number.isInteger(item?.riskSeverity) ? Math.max(0, Math.min(3, item.riskSeverity)) : 0;
    rows.push({ date: new Date(time + 8 * 3600000).toISOString().slice(0, 10), title: [...title].length > 40 ? `${[...title].slice(0, 39).join("")}…` : title,
      direction: DIRECTION_LABEL[item?.direction] || "中性", risk, time });
  }
  return rows.sort((a, b) => b.risk - a.risk || b.time - a.time).slice(0, 5).map(({ time: _time, ...row }) => row);
}

/** 均线位置的一句话描述（给界面和 AI 都用）。 */
function trendText(profile) {
  if (!profile?.above) return "";
  const labels = { ma5: "5日", ma10: "10日", ma20: "20日", ma60: "60日" };
  const over = Object.entries(profile.above).filter(([, value]) => value === true).map(([key]) => labels[key]);
  const under = Object.entries(profile.above).filter(([, value]) => value === false).map(([key]) => labels[key]);
  if (!over.length && !under.length) return "";
  if (!under.length) return "站上全部均线";
  if (!over.length) return "跌破全部均线";
  return `站上${over.join("/")}线，${under.join("/")}线下方`;
}

module.exports = {
  buildStockProfile,
  buildWeeklyStructure,
  buildChipProfile,
  buildRiskReward,
  buildRelativeStrength,
  summarizeFundamentals,
  classifyStockRole,
  trendText,
  cleanRows,
  summarizeAnnouncements
};
