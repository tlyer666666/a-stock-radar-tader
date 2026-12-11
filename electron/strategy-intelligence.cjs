const { preLimitRangePosition, LOW_POSITION } = require("./strategy-selection-rules.cjs");
const { anchoredVwap } = require("./market-history-rules.cjs");
const { measuredFactorSnapshot } = require("./strategy-field-rules.cjs");
const { intervalPriceBasisIssue } = require("./quant-history-safety.cjs");
const { DEFAULT_COSTS, roundTripBps } = require("./backtest-costs.cjs");
const {
  isBseAshareCode,
  isClosingLimitDownExit,
  isLimitUpBar,
  isOpeningLimitUpEntry,
  upperLimitPrice
} = require("./price-limit-rules.cjs");

function average(values) {
  const valid = values.filter(Number.isFinite);
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : 0;
}

function median(values) {
  const valid = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!valid.length) return 0;
  const middle = Math.floor(valid.length / 2);
  return valid.length % 2 ? valid[middle] : (valid[middle - 1] + valid[middle]) / 2;
}

function formatPoolTime(value) {
  if (!Number.isFinite(Number(value)) || Number(value) <= 0) return "";
  const text = String(Math.trunc(Number(value))).padStart(6, "0");
  return `${text.slice(0, 2)}:${text.slice(2, 4)}:${text.slice(4, 6)}`;
}

function poolTimeMinutes(value) {
  const text = String(Math.trunc(Number(value) || 0)).padStart(6, "0");
  return Number(text.slice(0, 2)) * 60 + Number(text.slice(2, 4));
}

/**
 * A2-01/A2-02：缺失的盘口字段必须保持 null，不能被折算成 0。
 * 0 是一个有意义的观测值（0 次开板是最好的首板、0 封单比是最差的一档），
 * 把"没有数据"写成 0 会让首板质量按满分给分并把 dataComplete 谎报为 true。
 * 与 failed-board-history.cjs 的 nullablePoolMetric 同一口径：不可得 → null。
 */
function nullablePoolNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function decorateLimitPoolItem(raw, date = "") {
  const code = String(raw?.c || raw?.code || "");
  const market = Number(raw?.m ?? (/^(6|68)/.test(code) ? 1 : 0));
  const floatMarketCap = Number(raw?.ltsz || raw?.floatMarketCap || 0);
  const sealedAmount = Number(raw?.fund || raw?.sealedAmount || 0);
  const amount = Number(raw?.amount || 0);
  const hasFloatCap = Number.isFinite(floatMarketCap) && floatMarketCap > 0;
  return {
    code,
    name: String(raw?.n || raw?.name || code),
    secid: `${market}.${code}`,
    thscode: `${code}.${market === 1 ? "SH" : isBseAshareCode(code) ? "BJ" : "SZ"}`,
    latest: Number(raw?.p || 0) / (raw?.p ? 1000 : 1),
    changePct: Number(raw?.zdp || raw?.changePct || 0),
    turnover: Number(raw?.hs || raw?.turnover || 0),
    amount,
    floatMarketCap,
    totalMarketCap: Number(raw?.tshare || raw?.totalMarketCap || 0),
    industry: raw?.hybk || raw?.industry || "未分类",
    limitDate: date,
    consecutiveBoards: Number(raw?.lbc ?? raw?.consecutiveBoards) >= 1 ? Number(raw.lbc ?? raw.consecutiveBoards) : null,
    firstSealTime: formatPoolTime(raw?.fbt ?? raw?.firstSealRaw),
    lastSealTime: formatPoolTime(raw?.lbt ?? raw?.lastSealRaw),
    firstSealRaw: Number(raw?.fbt ?? raw?.firstSealRaw ?? 0),
    lastSealRaw: Number(raw?.lbt ?? raw?.lastSealRaw ?? 0),
    openBoardCount: nullablePoolNumber(raw?.zbc ?? raw?.openBoardCount),
    sealedAmount,
    sealFloatRatio: hasFloatCap && Number.isFinite(sealedAmount) ? sealedAmount / floatMarketCap : null,
    tradedFloatRatio: hasFloatCap && Number.isFinite(amount) ? amount / floatMarketCap : null,
    limitStats: {
      windowDays: Number(raw?.zttj?.days || raw?.limitStats?.windowDays || 0),
      count: Number(raw?.zttj?.ct || raw?.limitStats?.count || 0)
    },
    raw
  };
}

function scoreFirstBoardQuality(record, analysis = {}) {
  if (!record) {
    return {
      available: false,
      dataComplete: false,
      partial: true,
      eligible: false,
      matched: false,
      score: 0,
      grade: "--",
      summary: "涨停专题字段暂不可用",
      factors: [],
      reasons: [],
      risks: ["缺少首次封板、炸板和封单数据"]
    };
  }

  const factors = [];
  const risks = [];
  const reasons = [];
  const hasNumber = (value) =>
    value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  const consecutiveAvailable = hasNumber(record.consecutiveBoards);
  const firstSealAvailable = hasNumber(record.firstSealRaw) && Number(record.firstSealRaw) > 0;
  const openCountAvailable = hasNumber(record.openBoardCount);
  const turnoverAvailable = hasNumber(record.turnover);
  const sealRatioAvailable = hasNumber(record.sealFloatRatio);
  const tradedRatioAvailable = hasNumber(record.tradedFloatRatio);
  const locationAvailable = hasNumber(analysis.preLimitReturn20);
  const supportAvailable = typeof analysis.heldSupport === "boolean";
  const dataComplete = consecutiveAvailable && firstSealAvailable && openCountAvailable &&
    turnoverAvailable && sealRatioAvailable && tradedRatioAvailable;
  const eligible = consecutiveAvailable && Number(record.consecutiveBoards) === 1;
  const firstMinutes = firstSealAvailable ? poolTimeMinutes(record.firstSealRaw) : 0;
  const openCount = openCountAvailable ? Number(record.openBoardCount) : null;
  const turnover = turnoverAvailable ? Number(record.turnover) : null;
  const sealRatio = sealRatioAvailable ? Number(record.sealFloatRatio) : null;
  const tradedFloatRatio = tradedRatioAvailable ? Number(record.tradedFloatRatio) : null;
  const preLimitReturn = locationAvailable ? Number(analysis.preLimitReturn20) : null;

  const add = (id, label, value, points, maxPoints, passed, threshold) => {
    factors.push({ id, label, value, points, maxPoints, passed, threshold });
    if (passed && points >= maxPoints * 0.7) reasons.push(`${label}${value}`);
    return points;
  };

  let score = 0;
  const sealTimePoints =
    !firstSealAvailable ? 0 :
      firstMinutes <= 570 ? 20 :
      firstMinutes <= 600 ? 18 :
        firstMinutes <= 660 ? 14 :
          firstMinutes <= 810 ? 8 : 4;
  score += add(
    "firstSealTime",
    "首次封板",
    firstSealAvailable ? record.firstSealTime || "--" : "--",
    sealTimePoints,
    20,
    sealTimePoints >= 14,
    "11:00前更优"
  );

  const openPoints = !openCountAvailable ? 0 : openCount === 0 ? 18 : openCount === 1 ? 13 : openCount === 2 ? 8 : openCount === 3 ? 4 : 0;
  score += add("openBoardCount", "开板次数", openCountAvailable ? `${openCount}次` : "--", openPoints, 18, openCountAvailable && openCount <= 1, "≤1次");

  const turnoverPoints =
    !turnoverAvailable ? 0 :
      turnover >= 0.5 && turnover <= 15 ? 15 :
      turnover <= 25 ? 10 :
        turnover <= 35 ? 5 : 1;
  score += add("turnover", "涨停换手", turnoverAvailable ? `${turnover.toFixed(1)}%` : "--", turnoverPoints, 15, turnoverAvailable && turnover >= 0.5 && turnover <= 25, "0.5%–25%");

  const sealPoints =
    !sealRatioAvailable ? 0 :
      sealRatio >= 0.03 ? 18 :
      sealRatio >= 0.015 ? 14 :
        sealRatio >= 0.0075 ? 10 :
          sealRatio >= 0.003 ? 6 : 2;
  score += add("sealRatio", "封单/流通市值", sealRatioAvailable ? `${(sealRatio * 100).toFixed(2)}%` : "--", sealPoints, 18, sealRatioAvailable && sealRatio >= 0.0075, "≥0.75%");

  const liquidityPoints =
    !tradedRatioAvailable ? 0 :
      tradedFloatRatio >= 0.01 && tradedFloatRatio <= 0.18 ? 12 :
      tradedFloatRatio <= 0.3 ? 7 : 3;
  score += add("liquidity", "成交额/流通市值", tradedRatioAvailable ? `${(tradedFloatRatio * 100).toFixed(1)}%` : "--", liquidityPoints, 12, tradedRatioAvailable && tradedFloatRatio >= 0.01 && tradedFloatRatio <= 0.18, "1%–18%");

  const locationPoints = !locationAvailable ? 0 : preLimitReturn <= 8 ? 10 : preLimitReturn <= 15 ? 7 : preLimitReturn <= 25 ? 3 : 0;
  score += add("location", "板前20日涨幅", locationAvailable ? `${preLimitReturn.toFixed(1)}%` : "--", locationPoints, 10, locationAvailable && preLimitReturn <= 15, "≤15%");

  const supportPoints = supportAvailable && analysis.heldSupport ? 7 : 0;
  score += add("support", "涨停低点防守", supportAvailable ? analysis.heldSupport ? "有效" : "失效" : "--", supportPoints, 7, supportAvailable && Boolean(analysis.heldSupport), "不得跌破");

  if (!consecutiveAvailable) risks.push("连板高度缺失");
  else if (!eligible) risks.push(`当前为${record.consecutiveBoards}连板，不属于首板`);
  if (!firstSealAvailable) risks.push("首次封板时间缺失");
  if (!openCountAvailable) risks.push("开板次数缺失");
  if (!sealRatioAvailable || !tradedRatioAvailable) risks.push("封单或流通市值字段缺失");
  if (openCountAvailable && openCount >= 4) risks.push("开板次数过多");
  if (turnoverAvailable && turnover > 40) risks.push("涨停日换手过热");
  if (sealRatioAvailable && sealRatio > 0 && sealRatio < 0.001) risks.push("封单占流通市值过低");
  if (!supportAvailable) risks.push("涨停低点防守数据缺失");
  else if (!analysis.heldSupport) risks.push("观察期已跌破涨停日最低价");

  score = Math.max(0, Math.min(100, Math.round(score)));
  if (!eligible) score = Math.min(score, 55);
  const matched = dataComplete && supportAvailable && eligible && score >= 70 && !risks.some((item) => /过多|过热|跌破|缺失/.test(item));
  const grade = !dataComplete ? "--" : score >= 85 ? "S" : score >= 75 ? "A" : score >= 60 ? "B" : "C";
  return {
    available: true,
    dataComplete,
    partial: !dataComplete,
    eligible,
    matched,
    score,
    grade,
    summary: !dataComplete
      ? "首板质量字段不完整 · 暂不判定"
      : eligible
        ? `首板质量 ${score}分 · ${grade}级`
        : `${record.consecutiveBoards}连板 · 不适用首板策略`,
    factors,
    reasons,
    risks,
    firstSealTime: record.firstSealTime,
    lastSealTime: record.lastSealTime,
    openBoardCount: openCount,
    turnover,
    sealFloatRatio: sealRatio,
    sealedAmount: record.sealedAmount
  };
}

function movingAverage(history, days, endIndex) {
  return average(
    history
      .slice(Math.max(0, endIndex - days + 1), endIndex + 1)
      .map((item) => Number(item.close))
  );
}

function detectLimitEvents(history, code, name) {
  const events = [];
  for (let index = 1; index < history.length; index += 1) {
    const previous = history[index - 1];
    const day = history[index];
    if (!isLimitUpBar(Number(previous.close), day, code, name)) continue;
    events.push({ ...day, index, target: upperLimitPrice(Number(previous.close), day, code, name) });
  }
  return events;
}

function clamp(value, min = 0, max = 1) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

function trueRange(history, index) {
  const item = history[index];
  const previousClose = Number(history[index - 1]?.close ?? item?.open ?? 0);
  return Math.max(
    Number(item?.high || 0) - Number(item?.low || 0),
    Math.abs(Number(item?.high || 0) - previousClose),
    Math.abs(Number(item?.low || 0) - previousClose)
  );
}

function computePatternStrategies(history, eventIndex, evaluationIndex) {
  const event = history[eventIndex];
  const latest = history[evaluationIndex];
  if (!event || !latest || evaluationIndex <= eventIndex) {
    return {
      originBreakout: false,
      vcpCompression: false,
      chipLock: false
    };
  }
  const node = evaluationIndex - eventIndex;
  const pre20 = history.slice(Math.max(0, eventIndex - 20), eventIndex);
  const pre5 = history.slice(Math.max(0, eventIndex - 5), eventIndex);
  const boxHigh = pre20.length ? Math.max(...pre20.map((item) => Number(item.high))) : 0;
  const boxLow = pre20.length ? Math.min(...pre20.map((item) => Number(item.low))) : 0;
  const boxWidth = boxLow ? ((boxHigh / boxLow) - 1) * 100 : 0;
  const breakoutPct = boxHigh ? ((Number(event.close) / boxHigh) - 1) * 100 : 0;
  const preVolumeAverage = average(pre5.map((item) => Number(item.volume || 0)));
  const limitVolumeRatio = preVolumeAverage
    ? Number(event.volume || 0) / preVolumeAverage
    : 0;
  const eventRange = Number(event.high) - Number(event.low);
  const eventBodyRatio = eventRange
    ? (Number(event.close) - Number(event.open)) / eventRange
    : 1;
  const recentCloses = history
    .slice(Math.max(eventIndex + 1, evaluationIndex - 1), evaluationIndex + 1)
    .map((item) => Number(item.close));
  const twoDayBoxFailure =
    recentCloses.length >= 2 &&
    recentCloses.every((close) => boxHigh && close < boxHigh * 0.98);
  const originLocalVeto =
    twoDayBoxFailure || (limitVolumeRatio > 4 && eventBodyRatio < 0.45);
  const originBreakout =
    Boolean(boxHigh && boxLow) &&
    Number(event.close) >= boxHigh &&
    boxWidth <= 18 &&
    breakoutPct >= 0 &&
    breakoutPct <= 12 &&
    limitVolumeRatio >= 1.2 &&
    limitVolumeRatio <= 3.5 &&
    eventBodyRatio >= 0.55 &&
    Number(latest.close) >= boxHigh * 0.98 &&
    !originLocalVeto;

  const post = history.slice(eventIndex + 1, evaluationIndex + 1);
  const eventTr = trueRange(history, eventIndex);
  const postTrs = post.map((_, offset) => trueRange(history, eventIndex + 1 + offset));
  const compressionRatio = eventTr ? average(postTrs) / eventTr : 0;
  const postHigh = post.length ? Math.max(...post.map((item) => Number(item.high))) : 0;
  const postLow = post.length ? Math.min(...post.map((item) => Number(item.low))) : 0;
  const vcpPlatformWidth = Number(event.close)
    ? ((postHigh - postLow) / Number(event.close)) * 100
    : 0;
  const earlyTr = average(postTrs.slice(0, 3));
  const lateTr = average(postTrs.slice(-3));
  const lateEarlyRatio = earlyTr ? lateTr / earlyTr : 0;
  const thresholds =
    node <= 3 ? { compression: 0.7, width: 8, late: Infinity } :
      node <= 5 ? { compression: 0.65, width: 10, late: 0.9 } :
        node <= 7 ? { compression: 0.6, width: 11, late: 0.85 } :
          { compression: 0.55, width: 12, late: 0.8 };
  const platformMid = postLow + (postHigh - postLow) / 2;
  const latestTr = trueRange(history, evaluationIndex);
  const latestClosePosition =
    Number(latest.high) === Number(latest.low)
      ? 1
      : (Number(latest.close) - Number(latest.low)) /
        (Number(latest.high) - Number(latest.low));
  const vcpLocalVeto =
    (eventTr && latestTr > eventTr * 1.2 && latestClosePosition < 0.3) ||
    (
      postTrs.length >= 3 &&
      postTrs.at(-1) > postTrs.at(-2) &&
      postTrs.at(-2) > postTrs.at(-3) &&
      Number(latest.close) < Number(latest.open)
    );
  const vcpCompression =
    post.length >= 3 &&
    compressionRatio <= thresholds.compression &&
    vcpPlatformWidth <= thresholds.width &&
    lateEarlyRatio <= thresholds.late &&
    Number(latest.close) >= platformMid &&
    !vcpLocalVeto;

  const eventTurnover = Number(event.turnover || 0);
  const postTurns = post.map((item) => Number(item.turnover || 0)).filter((value) => value > 0);
  const turnoverDecay = eventTurnover && postTurns.length
    ? median(postTurns) / eventTurnover
    : Number(event.volume)
      ? median(post.map((item) => Number(item.volume || 0))) / Number(event.volume)
      : 0;
  const downDays = post.filter((item, offset) => {
    const prior = history[eventIndex + offset];
    return Number(item.close) < Number(prior?.close || item.open);
  });
  const postVolume = post.reduce((sum, item) => sum + Number(item.volume || 0), 0);
  const downVolume = downDays.reduce((sum, item) => sum + Number(item.volume || 0), 0);
  const downVolumeShare = postVolume ? downVolume / postVolume : 0;
  const downCloseWeighted = downVolume
    ? downDays.reduce((sum, item) => {
        const position =
          Number(item.high) === Number(item.low)
            ? 1
            : (Number(item.close) - Number(item.low)) /
              (Number(item.high) - Number(item.low));
        return sum + position * Number(item.volume || 0);
      }, 0) / downVolume
    : 1;
  const chipLockScore = Math.round(
    45 * clamp((1.2 - turnoverDecay) / 0.7) +
    35 * (1 - clamp(downVolumeShare)) +
    20 * clamp(downCloseWeighted)
  );
  const lastTwo = post.slice(-2);
  const consecutiveDistribution =
    lastTwo.length === 2 &&
    lastTwo.every((item, offset) => {
      const index = evaluationIndex - 1 + offset;
      const prior5 = history
        .slice(Math.max(0, index - 5), index)
        .map((row) => Number(row.volume || 0));
      return Number(item.close) < Number(item.open) &&
        Number(item.volume || 0) > average(prior5) * 1.25;
    });
  const chipLocalVeto =
    (turnoverDecay > 1.3 && downVolumeShare > 0.65) || consecutiveDistribution;
  const chipLock =
    post.length >= 2 &&
    chipLockScore >= 60 &&
    turnoverDecay <= 0.8 &&
    downVolumeShare <= 0.55 &&
    !chipLocalVeto;

  return {
    originBreakout,
    boxHigh,
    boxLow,
    boxWidth,
    breakoutPct,
    limitVolumeRatio,
    eventBodyRatio,
    originLocalVeto,
    vcpCompression,
    compressionRatio,
    vcpPlatformWidth,
    lateEarlyRatio,
    vcpThresholds: thresholds,
    vcpLocalVeto,
    chipLock,
    chipLockScore,
    turnoverDecay,
    downVolumeShare,
    downCloseWeighted,
    chipUsesTurnover: Boolean(eventTurnover && postTurns.length),
    chipLocalVeto
  };
}

function featureSnapshot(history, event, evaluationIndex, events) {
  const latest = history[evaluationIndex];
  const previousDay = history[evaluationIndex - 1];
  const since = history.slice(event.index, evaluationIndex + 1);
  const postEventBars = history.slice(event.index + 1, evaluationIndex + 1);
  const postMinLow = postEventBars.length ? Math.min(...postEventBars.map((item) => Number(item.low))) : null;
  const heldSupport = postMinLow === null || postMinLow >= Number(event.low) - 0.001;
  const avwap = anchoredVwap(since);
  const ma5 = movingAverage(history, 5, evaluationIndex);
  const ma10 = movingAverage(history, 10, evaluationIndex);
  const ma20 = movingAverage(history, 20, evaluationIndex);
  const priorMa5 = movingAverage(history, 5, evaluationIndex - 1);
  const priorMa10 = movingAverage(history, 10, evaluationIndex - 1);
  const priorMa20 = movingAverage(history, 20, evaluationIndex - 1);
  const priorVolumes = history
    .slice(Math.max(0, evaluationIndex - 5), evaluationIndex)
    .map((item) => Number(item.volume || 0));
  const priorTurns = history
    .slice(Math.max(0, evaluationIndex - 20), evaluationIndex)
    .map((item) => Number(item.turnover))
    .filter((value) => Number.isFinite(value) && value > 0);
  const latestTurn = Number(latest.turnover);
  const volumeRatio = average(priorVolumes) ? Number(latest.volume || 0) / average(priorVolumes) : 0;
  const relativeTurnover =
    priorTurns.length && Number.isFinite(latestTurn) && latestTurn >= 0 && average(priorTurns) > 0
      ? latestTurn / average(priorTurns)
      : null;
  const closePosition =
    Number(latest.high) === Number(latest.low)
      ? 1
      : (Number(latest.close) - Number(latest.low)) / (Number(latest.high) - Number(latest.low));
  const maxDrawdown = postMinLow !== null && Number(event.close) > 0
    ? Math.max(0, ((Number(event.close) - postMinLow) / Number(event.close)) * 100)
    : 0;
  const consolidation = history.slice(event.index + 1, evaluationIndex);
  const platformHigh = consolidation.length
    ? Math.max(...consolidation.map((item) => Number(item.high)))
    : 0;
  const platformLow = consolidation.length
    ? Math.min(...consolidation.map((item) => Number(item.low)))
    : 0;
  const platformRange = platformLow ? ((platformHigh - platformLow) / platformLow) * 100 : 0;
  const recentEventCount = events.filter(
    (item) => item.index <= event.index && item.index >= event.index - 59
  ).length;
  const start20 = Math.max(0, event.index - 20);
  const preLimitReturn20 = Number(history[start20]?.close)
    ? ((Number(history[event.index - 1]?.close) / Number(history[start20].close)) - 1) * 100
    : 0;
  const preLimitPosition = preLimitRangePosition(history, event.index);
  const reclaimedSupport = Number(latest.low) < Number(event.low) && Number(latest.close) >= Number(event.low);
  const lowOpenRecovery = Boolean(
    previousDay &&
      Number(latest.open) < Number(previousDay.close) &&
      Number(latest.close) > Number(previousDay.close) &&
      closePosition >= 0.7
  );
  const patternStrategies = computePatternStrategies(
    history,
    event.index,
    evaluationIndex
  );
  // 实测因子与实时分析共用 strategy-field-rules 的同一实现。
  const measured = measuredFactorSnapshot({
    history,
    eventIndex: event.index,
    evaluationIndex,
    limitIndices: (Array.isArray(events) ? events : []).map((item) => item.index),
    closePosition,
    volumeRatio,
    heldSupport
  });
  return {
    notOverheated: measured.notOverheated,
    lowPositionBoard: measured.lowPositionBoard,
    deepBase: measured.deepBase,
    heldSupport,
    aboveAvwap: Boolean(avwap && Number(latest.close) >= avwap),
    maBull: ma5 > ma10 && ma10 > ma20,
    slopesUp: ma5 > priorMa5 && ma10 > priorMa10 && ma20 > priorMa20,
    volumeRatio,
    relativeTurnover,
    closePosition,
    maxDrawdown,
    platformHigh,
    platformRange,
    secondBreakout:
      consolidation.length >= 2 &&
      platformRange <= 12 &&
      Number(latest.close) > platformHigh &&
      volumeRatio >= 1.1 &&
      volumeRatio <= 2.2 &&
      heldSupport,
    // Same "低位" definition as the strategy-signal rule (shared helper, v1.2.0).
    lowFirstBoard: recentEventCount === 1 && preLimitReturn20 >= -25 && preLimitReturn20 <= 15 && heldSupport &&
      (preLimitPosition === null || preLimitPosition <= LOW_POSITION.maxPosition),
    weakToStrong: (reclaimedSupport || lowOpenRecovery) && closePosition >= 0.7 && volumeRatio <= 1.8,
    ...patternStrategies,
    riskVeto:
      heldSupport &&
      volumeRatio <= 2 &&
      !(avwap && Number(latest.close) < avwap && volumeRatio > 1.3) &&
      !(closePosition < 0.25 && volumeRatio > 1.5)
  };
}

const STAT_LABELS = {
  support: "涨停低点防守",
  avwap: "锚定均价承接",
  trend: "均线多头发散",
  contraction: "缩量抗跌",
  volatility: "波动收敛",
  exactNode: "精确观察节点",
  lowFirstBoard: "低位首板",
  originBreakout: "平台突破首板",
  vcpCompression: "波动压缩平台",
  chipLock: "筹码锁定",
  secondBreakout: "平台二次突破",
  weakToStrong: "弱转强",
  riskVeto: "风险否决",
  firstBoardQuality: "首板质量",
  sector: "强板块共振",
  sectorLeader: "板块龙头",
  sectorLadder: "板块梯队",
  information: "资讯确认",
  marketEmotion: "市场情绪过滤",
  notOverheated: "不过热",
  lowPositionBoard: "低位涨停",
  deepBase: "深跌底部"
};

function strategyMatched(id, feature) {
  switch (id) {
    case "support": return feature.heldSupport;
    case "avwap": return feature.aboveAvwap;
    case "trend": return feature.maBull && feature.slopesUp;
    case "contraction": return feature.volumeRatio > 0 && feature.volumeRatio < 1 && feature.relativeTurnover !== null && feature.relativeTurnover < 1.5;
    case "volatility": return feature.maxDrawdown < 10 && feature.closePosition > 0.55;
    case "exactNode": return true;
    case "lowFirstBoard": return feature.lowFirstBoard;
    case "originBreakout": return feature.originBreakout;
    case "vcpCompression": return feature.vcpCompression;
    case "chipLock": return feature.chipLock;
    case "secondBreakout": return feature.secondBreakout;
    case "weakToStrong": return feature.weakToStrong;
    case "riskVeto": return feature.riskVeto;
    case "notOverheated": return feature.notOverheated;
    case "lowPositionBoard": return feature.lowPositionBoard;
    case "deepBase": return feature.deepBase;
    default: return null;
  }
}

/** Settings factor ids replayable from daily bars alone, and those that need sector/news/emotion/seal data. */
const LEGACY_DAILY_FACTORS = Object.freeze(["support", "avwap", "trend", "contraction", "volatility", "exactNode", "lowFirstBoard",
  "originBreakout", "vcpCompression", "chipLock", "secondBreakout", "weakToStrong", "riskVeto",
  "notOverheated", "lowPositionBoard", "deepBase"]);
const limitEventsByHistory = new WeakMap();

/**
 * The 个股分析 daily factors for one evaluation day, computed with the same
 * featureSnapshot/strategyMatched used by the per-stock replay. Like the live
 * analysis, the event is the latest limit-up in the last 60 sessions; only
 * bars up to evaluationIndex are used.
 */
function legacyFactorSnapshot(history, evaluationIndex, code, name) {
  if (!Array.isArray(history) || !Number.isInteger(evaluationIndex) || evaluationIndex < 1 || evaluationIndex >= history.length) return null;
  let events = limitEventsByHistory.get(history);
  if (!events) { events = detectLimitEvents(history, code, name); limitEventsByHistory.set(history, events); }
  const visible = events.filter((item) => item.index <= evaluationIndex);
  const event = visible.filter((item) => item.index >= evaluationIndex - 59).at(-1);
  if (!event) {
    return { hasEvent: false, daysSinceLimit: null, eventDate: "", factors: Object.fromEntries(LEGACY_DAILY_FACTORS.map((id) => [id, false])) };
  }
  const feature = featureSnapshot(history, event, evaluationIndex, visible);
  const daysSinceLimit = evaluationIndex - event.index;
  const factors = Object.fromEntries(LEGACY_DAILY_FACTORS.map((id) => [id,
    id === "exactNode" ? [3, 5, 7, 9].includes(daysSinceLimit) : strategyMatched(id, feature) === true]));
  return { hasEvent: true, daysSinceLimit, eventDate: event.date || "", factors };
}

function confidenceFor(sampleCount) {
  if (sampleCount >= 100) return { level: "较高", note: "已结算样本达到100次，仍需结合全市场验证" };
  if (sampleCount >= 30) return { level: "中等", note: "样本达到30次，结论仍仅适用于当前股票" };
  if (sampleCount >= 10) return { level: "偏低", note: "已结算样本少于30次，胜率仅作参考" };
  return { level: "不足", note: "已结算样本少于10次，不形成统计结论" };
}

function wilsonInterval(wins, total, z = 1.96) {
  if (!total) return null;
  const p = wins / total;
  const denominator = 1 + (z * z) / total;
  const center = (p + (z * z) / (2 * total)) / denominator;
  const margin =
    (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) /
    denominator;
  return [
    Math.max(0, (center - margin) * 100),
    Math.min(100, (center + margin) * 100)
  ];
}

function countIndependentSamples(samples) {
  if (!Array.isArray(samples) || !samples.length) return 0;
  const sorted = [...samples].sort((left, right) =>
    String(left?.entryDate || left?.date || "").localeCompare(String(right?.entryDate || right?.date || "")) ||
    (Number(left?.node) || 0) - (Number(right?.node) || 0)
  );
  const usedEvents = new Set();
  let lastExitDate = "";
  let count = 0;
  for (const item of sorted) {
    const eventKey = item?.eventDate
      ? String(item.eventDate).slice(0, 10)
      : Number.isInteger(item?.eventIndex)
        ? `idx:${item.eventIndex}`
        : "";
    const entryDate = String(item?.entryDate || item?.date || "").slice(0, 10);
    const exitDate = String(item?.exitDate || entryDate).slice(0, 10);
    if (eventKey && usedEvents.has(eventKey)) continue;
    if (lastExitDate && entryDate && entryDate <= lastExitDate) continue;
    if (eventKey) usedEvents.add(eventKey);
    if (exitDate) lastExitDate = exitDate;
    count += 1;
  }
  return count;
}

function isTradableExitBar(history, index, code, name) {
  if (!Array.isArray(history) || index < 1 || index >= history.length) return false;
  const bar = history[index];
  const previous = history[index - 1];
  if (!bar || !previous) return false;
  if (bar.volume === null || bar.volume === undefined || bar.volume === "") return false;
  const volume = Number(bar.volume);
  if (!Number.isFinite(volume) || volume <= 0) return false;
  const close = Number(bar.close);
  if (!Number.isFinite(close) || close <= 0) return false;
  if (isClosingLimitDownExit(Number(previous.close), bar, code, name)) return false;
  return true;
}

function findTradableExitIndex(history, entryIndex, targetIndex, warmupStart, code, name) {
  const startIndex = Math.max(entryIndex + 1, targetIndex);
  for (let idx = startIndex; idx < history.length; idx += 1) {
    if (!isTradableExitBar(history, idx, code, name)) continue;
    if (intervalPriceBasisIssue(history, warmupStart, idx, code, name)) return -1;
    return idx;
  }
  return -1;
}

function summarizeSamples(id, samples) {
  const returns = (days) => samples.map((item) => item[`r${days}`]).filter(Number.isFinite);
  const r1 = returns(1);
  const r3 = returns(3);
  const r5 = returns(5);
  const settled5 = samples.filter((item) => Number.isFinite(item?.r5));
  const independentEventCount = countIndependentSamples(samples);
  const independentN5 = countIndependentSamples(settled5);
  const excess5 = samples.map((item) => item.excess5).filter(Number.isFinite);
  const wins5 = r5.filter((value) => value > 0).length;
  const confidence = confidenceFor(independentN5);
  return {
    id,
    label: STAT_LABELS[id] || id,
    sampleCount: samples.length,
    independentEventCount,
    independentN5,
    n1: r1.length,
    n3: r3.length,
    n5: r5.length,
    winRate1: r1.length ? (r1.filter((value) => value > 0).length / r1.length) * 100 : null,
    winRate3: r3.length ? (r3.filter((value) => value > 0).length / r3.length) * 100 : null,
    winRate5: r5.length ? (wins5 / r5.length) * 100 : null,
    winRate5Interval: wilsonInterval(wins5, r5.length),
    nExcess5: excess5.length,
    winRateExcess5: excess5.length
      ? (excess5.filter((value) => value > 0).length / excess5.length) * 100
      : null,
    average1: r1.length ? average(r1) : null,
    average3: r3.length ? average(r3) : null,
    average5: r5.length ? average(r5) : null,
    averageExcess5: excess5.length ? average(excess5) : null,
    median5: r5.length ? median(r5) : null,
    worstMdd5: samples.some((item) => Number.isFinite(item.mdd5))
      ? Math.min(...samples.map((item) => item.mdd5).filter(Number.isFinite))
      : null,
    confidence: confidence.level,
    confidenceNote: confidence.note,
    available: r1.length > 0,
    unavailableReason:
      r1.length > 0
        ? ""
        : ["sector", "sectorLeader", "sectorLadder", "information", "marketEmotion", "firstBoardQuality"].includes(id)
          ? "该条件需要板块、资讯或封板快照，等待实盘信号积累"
          : "回放区间内没有已结算样本"
  };
}

function buildHistoricalStrategyStats(
  history,
  code,
  name,
  selectedIds = [],
  benchmarkHistory = [],
  options = {}
) {
  const gateIds = new Set(["riskVeto", "exactNode"]);
  const externalIds = new Set([
    "sector",
    "sectorLeader",
    "sectorLadder",
    "information",
    "marketEmotion",
    "firstBoardQuality"
  ]);
  const statisticIds = selectedIds.filter((id) => !gateIds.has(id));
  const replayableIds = statisticIds.filter((id) => !externalIds.has(id));
  const customCostBps =
    options?.roundTripCostBps !== null &&
    options?.roundTripCostBps !== undefined &&
    options?.roundTripCostBps !== "" &&
    Number.isFinite(Number(options.roundTripCostBps)) &&
    Number(options.roundTripCostBps) >= 0
      ? Number(options.roundTripCostBps)
      : roundTripBps(DEFAULT_COSTS);
  const roundTripCostPercent = customCostBps / 100;
  const costsIncluded = customCostBps > 0;
  if (!Array.isArray(history) || history.length < 40) {
    return {
      source: "个股不复权日线回放",
      range: "",
      totalEvents: 0,
      entryRule: "T+N收盘产生信号，下一交易日开盘模拟买入（T+1卖出，扣双边交易成本）",
      costsIncluded,
      roundTripCostBps: customCostBps,
      roundTripCostPercent,
      stats: statisticIds.map((id) => summarizeSamples(id, [])),
      nodeStats: [],
      untradeableCount: 0,
      ...(options.includeSamples ? { combinationSamples: [] } : {})
    };
  }
  const rawEvents = detectLimitEvents(history, code, name);
  const events = rawEvents.filter(
    (event, index) => index === 0 || event.index > rawEvents[index - 1].index + 1
  );
  const nodes = [3, 5, 7, 9];
  const samplesByStrategy = new Map(statisticIds.map((id) => [id, []]));
  const nodeSamples = new Map(nodes.map((node) => [node, []]));
  const combinationSamples = [];
  const benchmarkByDate = new Map(
    (Array.isArray(benchmarkHistory) ? benchmarkHistory : [])
      .filter((item) => item?.date)
      .map((item) => [String(item.date).slice(0, 10), item])
  );
  const sortedBenchmarkDates = [...benchmarkByDate.keys()].sort();
  const nextMarketDateByDate = new Map(
    sortedBenchmarkDates.map((d, idx) => [d, sortedBenchmarkDates[idx + 1] || ""])
  );
  let untradeableCount = 0;

  for (const event of events) {
    let rawCursor = 0;
    const visibleRawEvents = [];
    for (const node of nodes) {
      const evaluationIndex = event.index + node;
      const entryIndex = evaluationIndex + 1;
      if (entryIndex >= history.length) continue;
      while (rawCursor < rawEvents.length && rawEvents[rawCursor].index <= evaluationIndex) {
        visibleRawEvents.push(rawEvents[rawCursor]);
        rawCursor += 1;
      }
      const evaluation = history[evaluationIndex];
      const feature = featureSnapshot(history, event, evaluationIndex, visibleRawEvents);
      const entry = history[entryIndex];
      const evalDate = String(evaluation.date || "").slice(0, 10);
      const entryDateText = String(entry.date || "").slice(0, 10);
      if (nextMarketDateByDate.has(evalDate)) {
        const expectedNextDate = nextMarketDateByDate.get(evalDate);
        if (!expectedNextDate || entryDateText !== expectedNextDate) {
          untradeableCount += 1;
          continue;
        }
      }
      const entryPrice = Number(entry.open);
      if (!Number.isFinite(entryPrice) || entryPrice <= 0) continue;
      const openingLimitUp = isOpeningLimitUpEntry(Number(evaluation.close), entry, code, name);
      const warmupStart = Math.max(0, event.index - 20);
      if (
        openingLimitUp ||
        entry.volume === null ||
        entry.volume === undefined ||
        entry.volume === "" ||
        !Number.isFinite(Number(entry.volume)) ||
        Number(entry.volume) <= 0 ||
        intervalPriceBasisIssue(history, warmupStart, Math.min(history.length - 1, entryIndex + 4), code, name)
      ) {
        untradeableCount += 1;
        continue;
      }
      const outcome = {
        node,
        eventIndex: event.index,
        eventDate: String(event.date || "").slice(0, 10),
        date: evaluation.date,
        entryDate: entry.date,
        entryPrice
      };
      let exitIndex5 = -1;
      for (const days of [1, 3, 5]) {
        // A-share T+1: earliest legal exit after buying at entryIndex open is entryIndex + 1 close.
        const targetIndex = entryIndex + (days === 1 ? 1 : days - 1);
        const futureIndex = targetIndex < history.length
          ? findTradableExitIndex(history, entryIndex, targetIndex, warmupStart, code, name)
          : -1;
        if (futureIndex >= 0) {
          const future = history[futureIndex];
          const grossReturn = ((Number(future.close) / entryPrice) - 1) * 100;
          outcome[`r${days}`] = grossReturn - roundTripCostPercent;
          if (days === 5) {
            exitIndex5 = futureIndex;
            outcome.exitDate = String(future.date || "").slice(0, 10);
          }
          const benchmarkEntry = benchmarkByDate.get(String(entry.date).slice(0, 10));
          const benchmarkFuture = benchmarkByDate.get(String(future.date).slice(0, 10));
          const benchmarkEntryPrice = Number(benchmarkEntry?.open);
          const benchmarkFuturePrice = Number(benchmarkFuture?.close);
          outcome[`benchmarkR${days}`] =
            benchmarkEntryPrice && benchmarkFuturePrice
              ? ((benchmarkFuturePrice / benchmarkEntryPrice) - 1) * 100
              : null;
          outcome[`excess${days}`] =
            Number.isFinite(outcome[`benchmarkR${days}`])
              ? outcome[`r${days}`] - outcome[`benchmarkR${days}`]
              : null;
        } else {
          outcome[`r${days}`] = null;
          outcome[`benchmarkR${days}`] = null;
          outcome[`excess${days}`] = null;
        }
      }
      const forward = exitIndex5 >= 0 ? history.slice(entryIndex, exitIndex5 + 1) : [];
      outcome.mdd5 = exitIndex5 >= 0
        ? Math.min(...forward.map((item) => ((Number(item.low) / entryPrice) - 1) * 100))
        : null;
      nodeSamples.get(node).push(outcome);
      const extSnap = options.externalSnapshots && typeof options.externalSnapshots === "object"
        ? options.externalSnapshots[String(evaluation.date || "").slice(0, 10)] || null
        : null;
      const matchedReplayable = [];
      for (const id of statisticIds) {
        let matched = strategyMatched(id, feature);
        if (matched === null && extSnap) {
          if (id === "marketEmotion" && Number.isFinite(extSnap.emotionScore)) {
            matched = extSnap.emotionScore >= 52 && (!Number.isFinite(extSnap.breakRate) || extSnap.breakRate <= 0.38);
          } else if (id === "sectorLadder" && (Number.isFinite(extSnap.promotionRate) || Number.isFinite(extSnap.maxHeight))) {
            matched = (Number.isFinite(extSnap.promotionRate) && extSnap.promotionRate >= 0.2)
              || (Number.isFinite(extSnap.maxHeight) && extSnap.maxHeight >= 3);
          }
        }
        if (matched === true) {
          samplesByStrategy.get(id).push(outcome);
          if (replayableIds.includes(id)) matchedReplayable.push(id);
        }
      }
      const combinationRate = replayableIds.length
        ? (matchedReplayable.length / replayableIds.length) * 100
        : 0;
      if (replayableIds.length && combinationRate >= 70 && feature.riskVeto) {
        combinationSamples.push(outcome);
      }
    }
  }

  const combination = summarizeSamples("currentCombination", combinationSamples);
  combination.label = "当前可回放组合";
  combination.coverage = statisticIds.length
    ? replayableIds.length / statisticIds.length
    : 0;
  combination.confidenceNote =
    `${combination.confidenceNote}；覆盖 ${replayableIds.length}/${statisticIds.length} 个可回放条件`;

  const externalArchiveDays = options.externalSnapshots && typeof options.externalSnapshots === "object"
    ? Object.keys(options.externalSnapshots).length
    : 0;
  const stats = [
    combination,
    ...statisticIds.map((id) => {
      const entry = summarizeSamples(id, samplesByStrategy.get(id) || []);
      if (externalArchiveDays > 0 && (id === "marketEmotion" || id === "sectorLadder") && entry.sampleCount === 0) {
        entry.confidenceNote = `已归档 ${externalArchiveDays} 个交易日外生快照，该股历史涨停窗口暂未重叠，继续积累中`;
      }
      return entry;
    })
  ];

  return {
    source: "个股不复权日线回放",
    range: `${history[0]?.date || ""} 至 ${history.at(-1)?.date || ""}`,
    totalEvents: events.length,
    rawEventCount: rawEvents.length,
    entryRule: "T+N收盘产生信号，下一交易日开盘模拟买入，最早T+1收盘卖出；开盘涨停、无成交或跌停封死不可成交，并扣除双边交易成本",
    costsIncluded,
    roundTripCostBps: customCostBps,
    roundTripCostPercent,
    benchmarkAvailable: Array.isArray(benchmarkHistory) && benchmarkHistory.length > 0,
    untradeableCount,
    externalArchiveDays,
    stats,
    nodeStats: nodes.map((node) => {
      const samples = nodeSamples.get(node) || [];
      const r5 = samples.map((item) => item.r5).filter(Number.isFinite);
      const excess5 = samples.map((item) => item.excess5).filter(Number.isFinite);
      const confidence = confidenceFor(r5.length);
      return {
        node: `T+${node}`,
        sampleCount: samples.length,
        n5: r5.length,
        winRate5: r5.length ? (r5.filter((value) => value > 0).length / r5.length) * 100 : null,
        average5: r5.length ? average(r5) : null,
        nExcess5: excess5.length,
        averageExcess5: excess5.length ? average(excess5) : null,
        confidence: confidence.level
      };
    }),
    ...(options.includeSamples ? { combinationSamples } : {})
  };
}

function buildSectorLadder({ currentPool = [], previousPool = [], failedPool = null, memberCodes = [], previousDate = "", currentDate = "" } = {}) {
  const members = new Set(memberCodes.map(String));
  const inSector = (item) => !members.size || members.has(String(item.code));
  const current = (Array.isArray(currentPool) ? currentPool : []).filter(inSector);
  const previous = (Array.isArray(previousPool) ? previousPool : []).filter(inSector);
  const failedPoolAvailable = Array.isArray(failedPool);
  const failed = failedPoolAvailable ? failedPool.filter(inSector) : [];
  const previousCodes = new Set(previous.map((item) => String(item.code)));
  const promoted = current.filter((item) => previousCodes.has(String(item.code)));
  const known = current.filter(item => item.consecutiveBoards != null && Number(item.consecutiveBoards) >= 1);
  const maxHeight = known.length ? Math.max(...known.map(item => Number(item.consecutiveBoards))) : current.length ? null : 0;
  const previousAvailable = previous.length > 0 || Boolean(previousDate && previousDate !== currentDate);
  const levels = [...new Set(known.map((item) => Number(item.consecutiveBoards)))]
    .sort((a, b) => b - a)
    .map((height) => ({
      height,
      label: height === 1 ? "首板" : `${height}连板`,
      stocks: known
        .filter((item) => Number(item.consecutiveBoards) === height)
        .sort((a, b) => Number(a.firstSealRaw || 999999) - Number(b.firstSealRaw || 999999))
        .map((item) => ({
          code: item.code,
          name: item.name,
          firstSealTime: item.firstSealTime,
          openBoardCount: item.openBoardCount,
          turnover: item.turnover
        }))
    }));
  const promotionRate = previousAvailable ? previous.length ? promoted.length / previous.length : 0 : null;
  const breakRate = failedPoolAvailable
    ? current.length + failed.length
      ? failed.length / (current.length + failed.length)
      : 0
    : null;
  const ladderScore = failedPoolAvailable && previousAvailable && known.length === current.length
    ? Math.round(
        Math.max(
          0,
          Math.min(
            100,
            35 +
              Math.min(25, maxHeight * 5) +
              Math.min(20, current.length * 2) +
              promotionRate * 25 -
              breakRate * 25
          )
        )
      )
    : null;
  return {
    currentLimitUps: current.length,
    previousLimitUps: previous.length,
    firstBoards: known.filter((item) => Number(item.consecutiveBoards) === 1).length,
    continuationBoards: known.filter((item) => Number(item.consecutiveBoards) > 1).length,
    failedBoards: failedPoolAvailable ? failed.length : null,
    failedPoolAvailable,
    promotedCount: promoted.length,
    promotionRate,
    breakRate,
    maxHeight,
    levels,
    leaders: levels.flatMap((level) => level.stocks).slice(0, 8),
    score: ladderScore,
    state: !failedPoolAvailable
      ? "炸板数据缺失"
      : ladderScore === null ? "梯队资料待确认" : ladderScore >= 80 ? "梯队完整" :
        ladderScore >= 65 ? "梯队增强" :
          ladderScore >= 50 ? "首板扩散" :
            ladderScore >= 35 ? "梯队分化" : "梯队退潮"
  };
}

/**
 * C2-03：ST/退市风险名称的统一判定，供选股报告、策略信号与趋势扫描共用。
 * 原三处口径不一致：选股报告 /ST|退/i、策略信号 /ST|\*ST/i、趋势扫描 /\*?ST|退市|退$/i。
 * 差异实例：「XX退」（退市整理期）会被策略信号放行，而「退市XX」在趋势扫描被剔除。
 * 统一取三者并集，与 services.cjs 的 isRiskStockName 同口径：名称含 ST 或含「退」即风险证券。
 */
function isRiskSecurityName(name = "") {
  const normalized = String(name).replace(/\s+/g, "").toUpperCase();
  return normalized.includes("ST") || normalized.includes("退");
}

const EXTERNAL_FACTOR_MAX_DAYS = 180;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const finiteOrNull = (value, digits = 3) => (
  typeof value === "number" && Number.isFinite(value) ? Number(value.toFixed(digits)) : null
);

function shanghaiTodayDate() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

function compactExternalSnapshot({ review = null, sectorBoard = null } = {}) {
  const emotion = review?.emotion || null;
  const ladder = review?.ladder || null;
  const ecology = review?.ecology || null;
  const breadth = review?.breadth || null;
  const boardRows = Array.isArray(sectorBoard)
    ? sectorBoard
    : (Array.isArray(sectorBoard?.industries) ? sectorBoard.industries : []);
  const rawDate = String(review?.date || emotion?.date || ladder?.date || "").slice(0, 10);
  const date = DATE_RE.test(rawDate) ? rawDate : (boardRows.length ? shanghaiTodayDate() : "");
  if (!date) return null;

  const reviewSectorList = Array.isArray(review?.focusSectors) && review.focusSectors.length
    ? review.focusSectors
    : (Array.isArray(review?.sectors) ? review.sectors : []);
  const sectorNames = boardRows.length
    ? boardRows.slice(0, 8).map(item => String(item?.name || "").trim()).filter(Boolean)
    : reviewSectorList.slice(0, 8).map(item => String(item?.name || "").trim()).filter(Boolean);

  const up = finiteOrNull(breadth?.up ?? review?.market?.upCount ?? review?.market?.up, 0);
  const total = finiteOrNull(breadth?.total ?? review?.market?.stockCount ?? review?.market?.total, 0);
  const directBreadth = finiteOrNull(breadth?.advanceRatio ?? review?.market?.breadth, 3);
  const advanceRatio = directBreadth !== null
    ? directBreadth
    : (up !== null && total && total > 0 ? Number((up / total).toFixed(3)) : null);

  return {
    date,
    emotionScore: finiteOrNull(emotion?.score ?? review?.score, 1),
    emotionState: String(emotion?.state || review?.regime?.name || review?.regime?.label || "").slice(0, 24),
    promotionRate: finiteOrNull(ladder?.promotionRate ?? ecology?.promotionRate, 3),
    breakRate: finiteOrNull(ladder?.breakRate ?? ecology?.failedRate, 3),
    maxHeight: finiteOrNull(ladder?.maxHeight ?? ecology?.maxHeight ?? ecology?.thsMaxBoards, 0),
    limitUpCount: finiteOrNull(emotion?.limitUpCount ?? ecology?.limitUpCount ?? ladder?.currentLimitUps, 0),
    limitDownCount: finiteOrNull(emotion?.limitDownCount ?? ecology?.limitDownCount, 0),
    advanceRatio,
    topSectors: sectorNames.slice(0, 8),
    updatedAt: new Date().toISOString()
  };
}

function normalizeExternalFactorStore(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) && raw.snapshots && typeof raw.snapshots === "object"
    ? raw.snapshots
    : {};
  const dates = Object.keys(source).filter(key => DATE_RE.test(key) && source[key] && typeof source[key] === "object").sort().reverse().slice(0, EXTERNAL_FACTOR_MAX_DAYS);
  const snapshots = {};
  for (const date of dates) {
    const item = source[date];
    snapshots[date] = {
      date,
      emotionScore: finiteOrNull(item.emotionScore, 1),
      emotionState: String(item.emotionState || "").slice(0, 24),
      promotionRate: finiteOrNull(item.promotionRate, 3),
      breakRate: finiteOrNull(item.breakRate, 3),
      maxHeight: finiteOrNull(item.maxHeight, 0),
      limitUpCount: finiteOrNull(item.limitUpCount, 0),
      limitDownCount: finiteOrNull(item.limitDownCount, 0),
      advanceRatio: finiteOrNull(item.advanceRatio, 3),
      topSectors: Array.isArray(item.topSectors) ? item.topSectors.slice(0, 8).map(v => String(v || "").trim()).filter(Boolean) : [],
      updatedAt: String(item.updatedAt || "")
    };
  }
  return { version: 1, snapshots };
}

function mergeExternalFactorSnapshot(store, incoming) {
  const normalized = normalizeExternalFactorStore(store);
  if (!incoming || !DATE_RE.test(String(incoming.date || ""))) return normalized;
  const prev = normalized.snapshots[incoming.date] || {};
  const merged = {
    date: incoming.date,
    emotionScore: incoming.emotionScore ?? prev.emotionScore ?? null,
    emotionState: incoming.emotionState || prev.emotionState || "",
    promotionRate: incoming.promotionRate ?? prev.promotionRate ?? null,
    breakRate: incoming.breakRate ?? prev.breakRate ?? null,
    maxHeight: incoming.maxHeight ?? prev.maxHeight ?? null,
    limitUpCount: incoming.limitUpCount ?? prev.limitUpCount ?? null,
    limitDownCount: incoming.limitDownCount ?? prev.limitDownCount ?? null,
    advanceRatio: incoming.advanceRatio ?? prev.advanceRatio ?? null,
    topSectors: Array.isArray(incoming.topSectors) && incoming.topSectors.length ? incoming.topSectors : (prev.topSectors || []),
    updatedAt: incoming.updatedAt || new Date().toISOString()
  };
  return normalizeExternalFactorStore({
    version: 1,
    snapshots: { ...normalized.snapshots, [incoming.date]: merged }
  });
}

function computeRegimeWeightProfile(snapshot = null) {
  const numOrNull = (val) => (val !== null && val !== undefined && val !== "" && Number.isFinite(Number(val)) ? Number(val) : null);
  const score = numOrNull(snapshot?.emotionScore);
  const breakRate = numOrNull(snapshot?.breakRate);
  const promoRate = numOrNull(snapshot?.promotionRate);
  const limitUps = numOrNull(snapshot?.limitUpCount);

  if ((score !== null && score < 42) || (breakRate !== null && breakRate > 0.38)) {
    return {
      regimeId: "ice",
      regimeLabel: "退潮/冰点防御周期",
      summary: "炸板偏多或情绪低迷，提高防守缩量权重并抬高回测净收益门槛。",
      factorWeights: { trend: 15, volume: 15, emotion: 25, sector: 15, defensive: 30 },
      backtestPreset: {
        label: "冰点防守回测参数",
        lookbackBars: 240,
        minProjectedNetEdgePercent: 2.0,
        minExpectancyPoints: 1.5,
        minTurnoverPercent: 3.0,
        note: "拉长至240日样本并提高正期望门槛"
      }
    };
  }
  if (score !== null && score >= 80 && limitUps !== null && limitUps >= 85) {
    return {
      regimeId: "climax",
      regimeLabel: "高潮防分歧周期",
      summary: "情绪高潮防次日分歧踩踏，适度平衡动量权重与换手流动性门槛。",
      factorWeights: { trend: 25, volume: 20, emotion: 20, sector: 20, defensive: 15 },
      backtestPreset: {
        label: "高潮防分歧回测参数",
        lookbackBars: 180,
        minProjectedNetEdgePercent: 1.5,
        minExpectancyPoints: 1.0,
        minTurnoverPercent: 4.0,
        note: "过滤低换手杂毛，保留净收益保护"
      }
    };
  }
  if (score !== null && score >= 62 && (promoRate === null || promoRate >= 0.2)) {
    return {
      regimeId: "ferment",
      regimeLabel: "主升发酵进攻周期",
      summary: "情绪顺风且晋级流畅，优先放大趋势与强板块动量权重。",
      factorWeights: { trend: 30, volume: 25, emotion: 15, sector: 25, defensive: 5 },
      backtestPreset: {
        label: "发酵进攻回测参数",
        lookbackBars: 160,
        minProjectedNetEdgePercent: 0.8,
        minExpectancyPoints: 0.4,
        minTurnoverPercent: 2.5,
        note: "顺势周期适度放宽净边缘门槛捕捉主升"
      }
    };
  }
  return {
    regimeId: "rotation",
    regimeLabel: "结构轮动震荡周期",
    summary: "主线轮动切换阶段，均衡趋势支撑、量能承接与板块共振权重。",
    factorWeights: { trend: 25, volume: 25, emotion: 15, sector: 20, defensive: 15 },
    backtestPreset: {
      label: "结构轮动回测参数",
      lookbackBars: 200,
      minProjectedNetEdgePercent: 1.2,
      minExpectancyPoints: 0.8,
      minTurnoverPercent: 2.8,
      note: "均衡过滤假突破与流动性衰减样本"
    }
  };
}

module.exports = {
  LEGACY_DAILY_FACTORS,
  legacyFactorSnapshot,
  decorateLimitPoolItem,
  isRiskSecurityName,
  scoreFirstBoardQuality,
  computePatternStrategies,
  buildHistoricalStrategyStats,
  buildSectorLadder,
  compactExternalSnapshot,
  normalizeExternalFactorStore,
  mergeExternalFactorSnapshot,
  computeRegimeWeightProfile
};
