"use strict";

const signalCombinations = require("../strategy-signal-combinations.cjs");
const selectionRules = require("../strategy-selection-rules.cjs");
const customStrategy = require("../custom-strategy.cjs");
const fieldRules = require("../strategy-field-rules.cjs");
const { finite, round } = require("./math-and-series.cjs");
const {
  VOLUME_REBOUND_HOLD,
  YOUZI,
  BOTTOM_TREND,
  STREAK_PULLBACK,
  quietSinceBottom,
  inWindow,
  bottomReasons
} = require("./features.cjs");

/**
 * 低位首板 v1.3.0（2026-10-27 按全A实测改写）：当日首板，涨停收盘距 MA20 不超过 5%，近 60 日涨幅不为正。
 * 旧版（近60日无重复涨停 + 板前20日涨幅 -25%～15% + 板前位于100日区间下方60%）实测 5 日平均 -0.85%，
 * 六年里五年为负；新版同口径 +1.0%（2021–2023）/ +2.4%（2024–2026），次日开盘一字涨停买不到的约 4%。
 * 两个阈值都需要可计算：不足 60 个交易日或缺 MA20 时不判为低位。
 */
/** 信号日必然是涨停日的策略：过热否决对它们不起作用（涨停日本身不计过热），版本号不因此变动。 */
const LIMIT_DAY_ONLY_STRATEGIES = new Set(["low_first_board", "bottom_deep_first_board", "platform_breakout", "trend_first_board", "low_volume_first_board",
  "double_limit_relay", "long_lower_shadow_limit", "first_board_quality_resonance", "n_relay_resonance",
  // 游资打法本身就是追强（反包、弱转强当天必然“过热”），按原打法不套用过热否决；版本号自带。
  "youzi_first_negative_reclaim", "youzi_broken_board_weak_to_strong", "youzi_first_to_second_board", "youzi_dragon_pullback"]);

function isLowFirstBoard(feature) {
  if (feature.lowFirstBoard) return true;
  const boards = Number(feature.consecutiveBoards);
  return (
    feature.isCurrentLimit === true &&
    Number.isFinite(boards) &&
    boards === 1 &&
    fieldRules.isLowPositionBoard(feature) &&
    feature.heldSupport !== false
  );
}

const RAW_STRATEGY_DEFINITIONS = Object.freeze([
  {
    id: "low_first_board",
    name: "低位首板",
    version: "1.3.0",
    detail: "下跌或横盘之后的第一个涨停：涨停收盘距20日均线不超过5%，近60日涨幅不为正。",
    conditions: ["当日首板", `涨停收盘不高于MA20的${100 + fieldRules.LOW_FIRST_BOARD.maxMa20ExtensionPercent}%`, "近60个交易日涨幅不为正"],
    risk: "超跌后的首板也可能只是一日反抽；次日高开过多时不追，跌破涨停日最低价即视为失败。",
    parameters: fieldRules.LOW_FIRST_BOARD,
    adaptationNote: "v1.3.0（2026-10-27）：“低位”改为按涨停收盘相对MA20的位置和近60日涨幅判断，取代旧版的板前20日涨幅与100日区间位置。",
    matches: (feature) => isLowFirstBoard(feature) && feature.riskVeto !== false,
    reasons: (feature) => [
      "下跌或横盘后的首个涨停",
      finite(feature.ma20ExtensionPercent) ? `涨停收盘距MA20 ${round(feature.ma20ExtensionPercent, 1)}%` : "",
      finite(feature.return60Percent) ? `近60日涨幅 ${round(feature.return60Percent, 1)}%` : ""
    ].filter(Boolean)
  },
  {
    id: "bottom_deep_first_board",
    name: "深跌底部首板",
    version: "1.0.0",
    detail: "低位首板里跌得最深的一类：涨停当天收盘仍低于60日均线15%以上。",
    conditions: ["当日首板", "符合低位首板：涨停收盘不高于MA20的105%，近60日涨幅不为正", `涨停收盘低于MA60至少${-BOTTOM_TREND.deepMa60GapPercent}%`],
    risk: "深跌股的首板常在大盘见底时成批出现，单只的持续性取决于后续能否企稳；次日高开过多不追，跌破涨停日最低价视为失败。",
    parameters: { deepMa60GapPercent: BOTTOM_TREND.deepMa60GapPercent },
    adaptationNote: "v1.0.0（2026-11-03）：全A实测，底部首板离60日线越远，之后20日相对同日涨停股池越强，两段年份一致。",
    matches: (feature) => isLowFirstBoard(feature) && feature.bottomBoardDays === 0 && finite(feature.ma60GapPercent) && feature.ma60GapPercent <= BOTTOM_TREND.deepMa60GapPercent,
    reasons: (feature) => ["深跌后的首个涨停", ...bottomReasons(feature).slice(1)]
  },
  {
    id: "bottom_board_pullback",
    name: "深跌首板后缩量回踩",
    version: "1.0.0",
    detail: "深跌后出现底部首板，1至10天内缩量回落到10日线下方，仍在60日线下方15%以外；等回踩低吸，不追高。",
    conditions: ["1至10个交易日前出现底部首板，之后没有再涨停", "收盘不高于MA10", `量比不超过${BOTTOM_TREND.pullbackMaxVolumeRatio}`, `收盘低于MA60至少${-BOTTOM_TREND.deepMa60GapPercent}%`],
    risk: "回踩可能演变成继续下跌；跌破底部首板最低价后要降低预期，反弹需重新放量确认。",
    parameters: { window: BOTTOM_TREND.pullbackWindow, maxVolumeRatio: BOTTOM_TREND.pullbackMaxVolumeRatio, deepMa60GapPercent: BOTTOM_TREND.deepMa60GapPercent },
    adaptationNote: "v1.0.0（2026-11-03）：全A实测，深跌底部首板之后缩量回到10日线下方的，20日相对同日涨停股池平均高4.9个百分点，六年均为正。",
    matches: (feature) => inWindow(feature.bottomBoardDays, BOTTOM_TREND.pullbackWindow) && quietSinceBottom(feature) &&
      finite(feature.ma10GapPercent) && feature.ma10GapPercent <= 0 && finite(feature.bottomVolumeRatio) && feature.bottomVolumeRatio <= BOTTOM_TREND.pullbackMaxVolumeRatio &&
      finite(feature.ma60GapPercent) && feature.ma60GapPercent <= BOTTOM_TREND.deepMa60GapPercent,
    reasons: (feature) => ["底部首板后缩量回踩10日线", ...bottomReasons(feature), finite(feature.bottomVolumeRatio) ? `量比 ${round(feature.bottomVolumeRatio, 2)}` : ""].filter(Boolean)
  },
  {
    id: "bottom_quiet_board_follow",
    name: "底部温和首板后承接",
    version: "1.0.0",
    detail: "底部首板当天没有放出巨量（量比不超过1.2），1至10天内股价仍在60日线下方15%以外，等承接跟进。",
    conditions: ["1至10个交易日前出现底部首板，之后没有再涨停", `底部首板当天量比不超过${BOTTOM_TREND.quietBoardVolumeRatio}`, `收盘低于MA60至少${-BOTTOM_TREND.deepMa60GapPercent}%`],
    risk: "温和放量说明抛压不重，但也可能只是成交清淡；流动性差的股票进出要控制仓位。",
    parameters: { window: BOTTOM_TREND.pullbackWindow, quietBoardVolumeRatio: BOTTOM_TREND.quietBoardVolumeRatio, deepMa60GapPercent: BOTTOM_TREND.deepMa60GapPercent },
    adaptationNote: "v1.0.0（2026-11-03）：全A实测，底部首板量比越小后续越强；按信号日等权计算也为正，六年均为正。",
    matches: (feature) => inWindow(feature.bottomBoardDays, BOTTOM_TREND.pullbackWindow) && quietSinceBottom(feature) &&
      finite(feature.bottomBoardVolumeRatio) && feature.bottomBoardVolumeRatio <= BOTTOM_TREND.quietBoardVolumeRatio &&
      finite(feature.ma60GapPercent) && feature.ma60GapPercent <= BOTTOM_TREND.deepMa60GapPercent,
    reasons: (feature) => ["底部温和放量首板后承接", ...bottomReasons(feature), finite(feature.bottomBoardVolumeRatio) ? `首板量比 ${round(feature.bottomBoardVolumeRatio, 2)}` : ""].filter(Boolean)
  },
  {
    id: "bottom_ma10_reclaim",
    name: "深跌首板后收复10日线",
    version: "1.0.0",
    detail: "底部首板后3至15天，股价由10日线下方重新站上10日线，离60日线仍有10%以上空间：趋势重新启动的位置。",
    conditions: ["3至15个交易日前出现底部首板，之后没有再涨停", "前一日收盘在MA10下方，当日收盘站上MA10", `收盘低于MA60至少${-BOTTOM_TREND.reclaimMa60GapPercent}%`],
    risk: "收复10日线后若很快再跌破，说明反弹乏力；跌破底部首板最低价视为失败。",
    parameters: { window: BOTTOM_TREND.reclaimWindow, ma60GapPercent: BOTTOM_TREND.reclaimMa60GapPercent },
    adaptationNote: "v1.0.0（2026-11-03）：全A实测，底部首板后重新站上10日线的，20日相对同日涨停股池平均高3.5个百分点，六年均为正。",
    matches: (feature) => inWindow(feature.bottomBoardDays, BOTTOM_TREND.reclaimWindow) && quietSinceBottom(feature) && feature.bottomMa10Reclaim === true &&
      finite(feature.ma60GapPercent) && feature.ma60GapPercent <= BOTTOM_TREND.reclaimMa60GapPercent,
    reasons: (feature) => ["底部首板后重新站上10日线", ...bottomReasons(feature)]
  },
  {
    id: "board_streak_quiet_pullback",
    name: "连板后缩量回调",
    version: "1.0.0",
    detail: "2板及以上的连板结束后3至10天，成交明显缩小（日均量不到涨停日的60%），且始终守住涨停日最低价：强势股缩量洗盘、等承接。",
    conditions: [`最近一次涨停为${STREAK_PULLBACK.minBoards}连板及以上，${STREAK_PULLBACK.window[0]}至${STREAK_PULLBACK.window[1]}个交易日前，之后没有再涨停`,
      `涨停后日均成交量不到涨停日的${Math.round(STREAK_PULLBACK.maxPostVolumeRatio * 100)}%`, "涨停后最低价始终不低于涨停日最低价"],
    risk: "缩量也可能是资金离场；放量跌破涨停日最低价视为失败。缩量越明显，实测越好。",
    parameters: { windowStart: STREAK_PULLBACK.window[0], windowEnd: STREAK_PULLBACK.window[1], minBoards: STREAK_PULLBACK.minBoards, maxPostVolumeRatio: STREAK_PULLBACK.maxPostVolumeRatio },
    adaptationNote: "v1.0.0（2026-11-05）：全A日线回放（次日开盘买入），相对同期近15日涨停股基线，5/10/20日在2021–2023与2024–2026两段都更好；阈值附近（2–8/3–12天、量比0.5–0.7）同样成立。",
    matches: (feature) => feature.isCurrentLimit !== true && inWindow(feature.daysSinceLimit, STREAK_PULLBACK.window) &&
      Number(feature.consecutiveBoards) >= STREAK_PULLBACK.minBoards && feature.heldSupport === true &&
      finite(feature.postVolumeRatio) && feature.postVolumeRatio < STREAK_PULLBACK.maxPostVolumeRatio && feature.riskVeto !== false,
    reasons: (feature) => [
      `${feature.consecutiveBoards}连板后第${feature.daysSinceLimit}天缩量回调`,
      finite(feature.postVolumeRatio) ? `日均量为涨停日的${Math.round(feature.postVolumeRatio * 100)}%` : "",
      "守住涨停日最低价"
    ].filter(Boolean)
  },
  {
    id: "platform_breakout",
    name: "平台突破首板",
    detail: "窄幅平台上沿被首板突破，同时约束板前位置与涨停日放量。",
    conditions: ["板前平台宽度不超过18%", "涨停突破平台上沿", "涨停日量比0.9至3.5"],
    risk: "平台可能是假突破；次日若跌回平台上沿下方，突破逻辑即失效。",
    matches: (feature) => feature.originBreakout === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "涨停突破板前平台上沿",
      finite(feature.boxWidth)
        ? `平台宽度 ${round(feature.boxWidth, 1)}%`
        : "平台结构已确认"
    ]
  },
  {
    id: "vcp_compression",
    name: "涨停后量价收缩",
    detail: "涨停后3至12日波动和成交同步收缩，且始终守住涨停日低点。",
    conditions: ["涨停后3至12日", "量能缩至涨停日的78%以内", "波动收缩且支撑有效"],
    risk: "缩量也可能代表资金撤离；跌破涨停日低点时必须视为形态失败。",
    matches: (feature) => feature.vcpCompression === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "涨停后量价同步压缩",
      finite(feature.postVolumeRatio)
        ? `整理期量能/涨停日 ${round(feature.postVolumeRatio, 2)}x`
        : "缩量结构已确认"
    ]
  },
  {
    id: "second_breakout",
    name: "涨停后二次突破",
    detail: "涨停后3至15日突破整理高点，量比适中且支撑未失效。",
    conditions: ["涨停后3至15日", "收盘突破此前整理高点", "当日量比1.05至2.5"],
    risk: "二次突破容易出现冲高回落，过度放量或尾盘回落会削弱有效性。",
    matches: (feature) => feature.secondBreakout === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "放量突破涨停后整理高点",
      finite(feature.volumeRatio)
        ? `当日量比 ${round(feature.volumeRatio, 2)}x`
        : "突破量价结构已确认"
    ]
  },
  {
    id: "weak_to_strong",
    name: "弱转强修复",
    detail: "近期涨停股低开回收或重新站回涨停收盘价，收盘位置强且量能不过热。",
    conditions: ["近期存在涨停事件", "低开回收或重回涨停收盘价", "收盘位于日内上部"],
    risk: "修复信号对次日情绪依赖较强，若竞价再次转弱，容易形成二次下杀。",
    matches: (feature) => feature.weakToStrong === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "弱势开盘后强势回收",
      finite(feature.closePosition)
        ? `收盘位于日内区间 ${round(feature.closePosition * 100, 0)}%`
        : "修复形态已确认"
    ]
  },
  {
    id: "trend_first_board",
    name: "多头趋势首板",
    detail: "均线多头排列且MA5继续上行时出现首板，限制板前涨幅和涨停日量能。",
    conditions: ["当日首板", "MA5高于MA10且MA10高于MA20", "涨停日量比0.8至2.8"],
    risk: "趋势末端也可能满足均线条件；板前涨幅接近上限时追高风险明显增加。",
    matches: (feature) => feature.trendFirstBoard === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "多头均线上的趋势首板",
      finite(feature.eventVolumeRatio)
        ? `涨停日量比 ${round(feature.eventVolumeRatio, 2)}x`
        : "量能处于温和区间"
    ]
  },
  {
    id: "low_volume_first_board",
    name: "低量首板",
    detail: "首板成交量不高于近5日均量约1.08倍，同时收盘位于MA20之上。",
    conditions: ["当日首板", "涨停日量比0.50至1.08", "收盘高于MA20"],
    risk: "缩量封板可能来自流动性不足；次日放量开板时承接能力难以确认。",
    matches: (feature) => feature.lowVolumeFirstBoard === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "低量能完成首板",
      finite(feature.eventVolumeRatio)
        ? `涨停日量比 ${round(feature.eventVolumeRatio, 2)}x`
        : "缩量特征已确认"
    ]
  },
  {
    id: "limit_gap_hold",
    name: "涨停高开支撑守卫",
    detail: "涨停日高开至少1%，之后1至8日最低价始终高于涨停前收盘价且量能不过热。",
    conditions: ["涨停日高开至少1%", "涨停后1至8日不回落至涨停前收盘价", "守住涨停日支撑"],
    risk: "跌回涨停前收盘支撑会破坏短期强势假设；高开本身不代表形成未回补价格缺口。",
    matches: (feature) => feature.limitGapHold === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "涨停高开的前收盘支撑保持有效",
      finite(feature.eventGapPercent)
        ? `涨停日高开 ${round(feature.eventGapPercent, 1)}%`
        : "缺口支撑已确认"
    ]
  },
  {
    id: "limit_ma10_pullback",
    name: "涨停后MA10回踩",
    detail: "涨停后2至15日缩量回踩MA10附近，当日收回均线上方且支撑未破。",
    conditions: ["涨停后2至15日", "最低价触及MA10附近", "收盘重回MA10且日内位置偏强"],
    risk: "均线支撑具有滞后性；若MA10转为下行，回踩可能演变为趋势破位。",
    matches: (feature) => feature.limitMa10Pullback === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "涨停后回踩MA10并收回",
      finite(feature.volumeRatio)
        ? `回踩日量比 ${round(feature.volumeRatio, 2)}x`
        : "回踩量能未过热"
    ]
  },
  {
    id: "volume_dryup_rebound",
    name: "涨停后缩量阳线修复",
    detail: "涨停后2至12日平均量能显著收缩，随后出现收盘靠近日内高位的阳线修复。",
    conditions: ["整理量不高于涨停日的68%", "当日阳线且收盘位置不低于65%", "涨停日支撑有效"],
    risk: "地量反弹的持续性依赖后续增量资金；没有放量确认时可能仅是弱反抽。",
    matches: (feature) => feature.volumeDryupRebound === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "地量整理后阳线修复",
      finite(feature.postVolumeRatio)
        ? `整理均量/涨停日 ${round(feature.postVolumeRatio, 2)}x`
        : "地量结构已确认"
    ]
  },
  {
    id: "volume_rebound_hold",
    version: "1.2.0",
    name: "下跌后放量大阳·次日平量",
    detail: "一段下跌后出现放量大阳反弹，次日成交量与大阳日相近，股价微涨或微跌，承接住大阳的成果。",
    conditions: [
      "大阳前处于下跌：前一日收盘较此前20日最高收盘回落至少10%",
      "大阳日涨幅≥5%、收阳且实体≥3%，成交量≥此前5日均量1.8倍",
      "信号日成交量为大阳日的0.8至1.25倍，涨跌幅在±2%以内，最低价不破大阳日最低价"
    ],
    risk: "下跌后的放量反弹可能只是超跌反抽；次日平量不涨说明分歧仍在，跌破大阳最低价即视为反弹失败。",
    parameters: VOLUME_REBOUND_HOLD,
    adaptationNote: "按用户描述的形态写成的固定规则（2026-10-23 新增）；阈值为事先指定的工程假设，未证明收益更优。“量和前天差不多”按“与大阳日相近”实现。",
    // 不用通用的涨停日支撑否决（大阳前的下跌必然破掉更早的涨停低点）；承接由“不破大阳最低价”判断。
    matches: (feature) => feature.volumeReboundHold === true,
    reasons: (feature) => {
      const detail = feature.volumeReboundHoldDetail;
      return detail ? [
        `${detail.bigYangDate} 放量大阳 ${round(detail.bigYangChangePercent, 2)}%，量为前5日均量 ${round(detail.bigYangVolumeRatio, 2)}x`,
        `此前回落 ${round(detail.declinePercent, 1)}%；信号日量为大阳日 ${round(detail.holdVolumeRatio, 2)}x，涨跌 ${round(detail.holdChangePercent, 2)}%`
      ] : ["下跌后放量大阳，次日平量微涨微跌"];
    }
  },
  {
    id: "youzi_first_negative_reclaim",
    version: "1.0.0",
    name: "首阴反包",
    detail: "游资经典打法：连续涨停至少2板后出现第一根阴线（首阴），次日阳线反包，收盘收复首阴开盘价。",
    conditions: ["此前连续涨停至少2板", "前一日为连板后的第一根阴线（未涨停、收盘低于开盘）", "当日阳线、收盘不低于首阴开盘价，涨幅至少5%"],
    risk: "反包失败会形成双阴破位；高位多次反包后的筹码松动风险大，次日不能继续走强时应离场。",
    parameters: { minStreak: YOUZI.minStreak, reclaimMinReturnPercent: YOUZI.reclaimMinReturnPercent },
    adaptationNote: "按游资通用口径写成的固定规则（2026-10-29 新增）；属主动追强打法，不套用过热否决。",
    matches: feature => feature.firstNegativeReclaim === true,
    reasons: feature => {
      const detail = feature.youziDetail?.firstNegativeReclaim;
      return detail ? [`此前${detail.streak}连板，${detail.negativeDate} 首阴`, `今日反包涨 ${round(detail.todayReturn, 2)}%`] : ["连板后首阴，次日反包"];
    }
  },
  {
    id: "youzi_broken_board_weak_to_strong",
    version: "1.0.0",
    name: "断板弱转强",
    detail: "游资经典打法：连续涨停至少2板后断板，次日竞价高开、收盘站上断板日最高价，资金重新转强。",
    conditions: ["此前连续涨停至少2板", "前一日断板（未涨停）", "当日高开，收盘不低于断板日最高价且收在日内上部70%以上"],
    risk: "断板后的转强需要板块情绪配合；高开低走跌回断板日区间即视为转强失败。",
    parameters: { minStreak: YOUZI.minStreak, minClosePosition: YOUZI.w2sMinClosePosition },
    adaptationNote: "按游资通用口径写成的固定规则（2026-10-29 新增）；属主动追强打法，不套用过热否决。",
    matches: feature => feature.brokenBoardWeakToStrong === true,
    reasons: feature => {
      const detail = feature.youziDetail?.brokenBoardWeakToStrong;
      return detail ? [`此前${detail.streak}连板，${detail.brokenDate} 断板`, `今日高开 ${round(detail.gapPercent, 2)}% 并站上断板日高点`] : ["断板后次日弱转强"];
    }
  },
  {
    id: "youzi_first_to_second_board",
    version: "1.0.0",
    name: "一进二接力",
    detail: "游资经典打法：前一日首板，今日再次封板成为2连板；两天都是换手板（非一字板），筹码有交换。",
    conditions: ["前一日首板（再前一日未涨停）", "当日涨停成为2连板", "两日都不是一字板"],
    risk: "2板是分歧最大的位置，次日不能晋级3板时回撤较快；一字加速后的接力不在此列。",
    parameters: {},
    adaptationNote: "按游资通用口径写成的固定规则（2026-10-29 新增）；信号日即涨停日。",
    matches: feature => feature.firstToSecondBoard === true,
    reasons: feature => [`${feature.youziDetail?.firstToSecondBoard?.firstBoardDate || "前一日"} 首板，今日换手晋级2板`]
  },
  {
    id: "youzi_dragon_pullback",
    version: "1.0.0",
    name: "龙回头",
    detail: "游资经典打法：近20日内出现至少3连板的龙头，从高点回调15%–40%后出现缩量阳线企稳，且回调未跌破首板启动价（只看最近一段连板；回调中每个满足条件的企稳日都会选出）。",
    conditions: ["3–20个交易日前出现至少3连板", "从连板后高点回调15%–40%，最低未跌破首板前收盘（启动价）", "当日缩量阳线（量比≤1.2）、收盘高于前一日，收在日内上部60%以上"],
    risk: "龙头回调后可能是退潮的开始；再次放量跌破回调低点时，龙回头逻辑失效。",
    parameters: { minStreak: YOUZI.dragonMinStreak, minPullbackPercent: YOUZI.dragonMinPullback, maxPullbackPercent: YOUZI.dragonMaxPullback, maxVolumeRatio: YOUZI.dragonMaxVolumeRatio },
    adaptationNote: "按游资通用口径写成的固定规则（2026-10-29 新增）；回调股会跌破涨停日低点，所以不套用涨停日支撑否决，承接改由“不破启动价”判断。",
    matches: feature => feature.dragonPullback === true,
    reasons: feature => {
      const detail = feature.youziDetail?.dragonPullback;
      return detail ? [`${detail.peakDate} 结束${detail.streak}连板，回调 ${round(detail.pullbackPercent, 1)}%`, `今日缩量阳线企稳，量比 ${round(detail.volumeRatio, 2)}`] : ["龙头回调后缩量企稳"];
    }
  },
  {
    id: "double_limit_relay",
    name: "双涨停N形接力",
    detail: "两次非连续涨停间隔3至20日，第二次涨停站上前板且未破前板主要支撑。",
    conditions: ["两次涨停间隔3至20日", "第二次为非连板涨停", "第二板收盘高于第一板"],
    risk: "二次涨停可能是高位诱多；前一涨停低点附近失守时，N形结构不再成立。",
    matches: (feature) => feature.doubleLimitRelay === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "两次涨停构成N形接力",
      finite(feature.daysBetweenLimits)
        ? `两板间隔 ${round(feature.daysBetweenLimits, 0)} 个交易日`
        : "双板间隔符合约束"
    ]
  },
  {
    id: "high_tight_flag",
    name: "涨停后高位窄幅整理",
    detail: "涨停后2至12日保持高位窄幅整理，区间宽度不超过8%且成交显著收缩。",
    conditions: ["涨停后2至12日", "整理区间宽度不超过8%", "整理均量不高于涨停日的85%"],
    risk: "高位窄幅也可能是派发；放量跌破旗形下沿时应立即否定该信号。",
    matches: (feature) => feature.highTightFlag === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "涨停后高位窄幅缩量",
      finite(feature.postRangePercent)
        ? `整理区间宽度 ${round(feature.postRangePercent, 1)}%`
        : "窄旗结构已确认"
    ]
  },
  {
    id: "ma_reclaim_after_limit",
    name: "涨停后MA10收复修复",
    detail: "涨停后2至15日一度收于MA10下方，随后阳线重新站回MA10并收在日内上部。",
    conditions: ["近期涨停后回落", "前收盘低于MA10", "当日重新站上MA10"],
    risk: "单日站回均线可能是假修复；次日重新跌回MA10下方时反转信号失效。",
    matches: (feature) => feature.maReclaimAfterLimit === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "阳线重新站回MA10",
      finite(feature.closePosition)
        ? `收盘位于日内区间 ${round(feature.closePosition * 100, 0)}%`
        : "均线反转已确认"
    ]
  },
  {
    id: "long_lower_shadow_limit",
    name: "长下影涨停封板",
    detail: "涨停日盘中曾明显下探但最终收于日内高位，且成交放大处于可控范围。",
    conditions: ["当日涨停", "下影占日内振幅至少25%", "涨停日量比1.1至3.0"],
    risk: "长下影意味着盘中分歧较大；次日若低开且不能迅速修复，抛压可能延续。",
    matches: (feature) => feature.longLowerShadowLimit === true && feature.riskVeto !== false,
    reasons: (feature) => [
      "分歧下探后收于涨停",
      finite(feature.eventLowerShadowRatio)
        ? `下影占振幅 ${round(feature.eventLowerShadowRatio * 100, 0)}%`
        : "长下影结构已确认"
    ]
  },
  {
    id: "first_board_quality_resonance",
    type: "composite",
    version: "1.3.0",
    name: "首板质量共振",
    detail: "低位首板为必要条件，并由平台突破、趋势多头或低量首板中的至少一项再次确认。",
    components: [
      "low_first_board",
      "platform_breakout",
      "trend_first_board",
      "low_volume_first_board"
    ],
    voteRule: "低位首板必须成立，另3个质量组件至少1票，总计至少2个组件同时成立",
    conditions: ["低位首板为必要票", "平台/趋势/低量首板至少一票", "所有条件使用同一信号日快照"],
    risk: "多条件共振仍无法消除次日情绪退潮风险，竞价明显转弱时不应机械追入。",
    matches: (feature) =>
      feature.riskVeto !== false &&
      isLowFirstBoard(feature) &&
      [
        feature.originBreakout,
        feature.trendFirstBoard,
        feature.lowVolumeFirstBoard
      ].filter(Boolean).length >= 1,
    reasons: (feature) => [
      "低位首板与质量因子共振",
      `辅助组件 ${
        [
          feature.originBreakout && "平台",
          feature.trendFirstBoard && "趋势",
          feature.lowVolumeFirstBoard && "缩量"
        ].filter(Boolean).join("、")
      }`
    ]
  },
  {
    id: "post_limit_contraction_resonance",
    type: "composite",
    name: "涨停后缩量共振",
    detail: "涨停后量价收缩为必要条件，并由高位窄幅整理或缩量阳线修复再次确认。",
    components: [
      "vcp_compression",
      "high_tight_flag",
      "volume_dryup_rebound"
    ],
    voteRule: "量价收缩必须成立，窄幅整理/缩量阳线修复至少1票，总计至少2个组件同时成立",
    conditions: ["量价收缩为必要票", "窄幅整理或缩量阳线修复至少一票", "涨停日支撑必须有效"],
    risk: "缩量共振可能来自参与资金减少；若整理末端未出现增量承接，突破容易失败。",
    matches: (feature) =>
      feature.riskVeto !== false &&
      feature.vcpCompression === true &&
      [feature.highTightFlag, feature.volumeDryupRebound].filter(Boolean).length >= 1,
    reasons: (feature) => [
      "涨停后波动与成交收缩条件同时成立",
      feature.highTightFlag ? "高位窄旗确认" : "地量阳线修复确认"
    ]
  },
  {
    id: "breakout_repair_resonance",
    type: "composite",
    name: "突破修复共振",
    detail: "涨停后二次突破为必要条件，同时出现弱转强或MA10反转修复。",
    components: [
      "second_breakout",
      "weak_to_strong",
      "ma_reclaim_after_limit"
    ],
    voteRule: "二次突破必须成立，弱转强/MA10反转至少1票，总计至少2个组件同时成立",
    conditions: ["二次突破为必要票", "弱转强或MA10反转至少一票", "量能不得触发风险否决"],
    risk: "突破和修复发生在同日时波动通常较高，尾盘回落会显著增加假突破概率。",
    matches: (feature) =>
      feature.riskVeto !== false &&
      feature.secondBreakout === true &&
      [feature.weakToStrong, feature.maReclaimAfterLimit].filter(Boolean).length >= 1,
    reasons: (feature) => [
      "二次突破与修复信号共振",
      feature.weakToStrong ? "弱转强确认" : "MA10反转确认"
    ]
  },
  {
    id: "n_relay_resonance",
    type: "composite",
    name: "N形接力共振",
    detail: "双涨停N形接力为必要条件，并由平台、趋势或长下影封板质量中的至少一项确认。",
    components: [
      "double_limit_relay",
      "platform_breakout",
      "trend_first_board",
      "long_lower_shadow_limit"
    ],
    voteRule: "双涨停N形必须成立，另3个封板质量组件至少1票，总计至少2个组件同时成立",
    conditions: ["双涨停N形为必要票", "平台/趋势/长下影至少一票", "第二板必须站上第一板"],
    risk: "二次接力处于更高价格区间，筹码松动或板块降温会放大高位回撤。",
    matches: (feature) =>
      feature.riskVeto !== false &&
      feature.doubleLimitRelay === true &&
      [
        feature.originBreakout,
        feature.trendFirstBoard,
        feature.longLowerShadowLimit
      ].filter(Boolean).length >= 1,
    reasons: (feature) => [
      "双涨停N形与封板质量共振",
      `质量组件 ${
        [
          feature.originBreakout && "平台",
          feature.trendFirstBoard && "趋势",
          feature.longLowerShadowLimit && "长下影"
        ].filter(Boolean).join("、")
      }`
    ]
  },
  ...signalCombinations.definitions,
  selectionRules.relativeDefinition
].map(definition => {
  const family = definition.id === "board_streak_quiet_pullback" ? "pullback" : /^youzi_/.test(definition.id) ? "youzi"
    : /^bottom_/.test(definition.id) ? "bottom_trend"
    : /first_board|platform_breakout|long_lower_shadow/.test(definition.id) ? "first_board"
    : /relay/.test(definition.id) ? "relay"
      : /breakout/.test(definition.id) ? "breakout"
        : /pullback|reclaim|gap/.test(definition.id) ? "pullback"
          : /compression|contraction|tight_flag/.test(definition.id) ? "contraction" : "repair";
  // 版本：1.6.21 加入过热否决的策略升到 1.2.0（自带版本号的在各自定义处升级）；只在涨停日出信号的不变。
  const merged = { version: LIMIT_DAY_ONLY_STRATEGIES.has(definition.id) ? "1.1.0" : "1.2.0", family, parameters: {}, sources: [], componentNames: [],
    dataRequirements: ["必要完整股票窗口及正有限成交量/额", "以独立交易日历确认已完成收盘日"],
    scope: "全市场A股（剔除ST、*ST与退市整理，含北交所）逐只按不复权日线识别涨停与形态；上市不足120个交易日或近期停牌的股票不参与",
    evidenceLevel: "自定义技术规则候选，排序分不是收益概率",
    adaptationNote: "固定规则仅用于筛选技术候选，不能证明可成交收益或收益优越性。", ...definition };
  // 过热否决（2026-10-27 实测）：信号日不是涨停日时，6项过热指标满足2项及以上不选。
  // 只在涨停日出信号的策略不受影响，版本号不变。
  const limitDayOnly = LIMIT_DAY_ONLY_STRATEGIES.has(merged.id);
  const ownMatches = merged.matches;
  return {
    ...merged,
    overheatGate: !limitDayOnly,
    ...(limitDayOnly ? {} : { conditions: [...(merged.conditions || []), `过热指标（收盘高位/当日涨超${fieldRules.OVERHEAT.maxDayReturnPercent}%/高于MA20超${fieldRules.OVERHEAT.maxMa20ExtensionPercent}%/量比超${fieldRules.OVERHEAT.maxVolumeRatio}/近60日涨停≥3次/近60日涨超${fieldRules.OVERHEAT.maxReturn60Percent}%）不超过1项`] }),
    matches: limitDayOnly ? ownMatches : (feature) => feature?.overheatVeto !== true && ownMatches(feature)
  };
}));

/**
 * 留强去弱（2026-11-05 全A日线回放，次日开盘买入，按信号日等权、相对同期近15日涨停股基线，
 * 分 2021–2023 / 2024–2026 两段看 5/10/20 日）：
 * - 精选：六个格子里至少五个跑赢基线、平均优势明显，排在策略库最前面；
 * - 下线：几乎所有格子都跑输基线，或六年可成交信号不足 100 次。下线的策略不再参与选股、不在策略库显示，
 *   但「我的策略」里已经引用它们作条件的仍可继续使用。
 */
const FEATURED_STRATEGY_IDS = new Set(["bottom_quiet_board_follow", "bottom_ma10_reclaim", "bottom_deep_first_board", "bottom_board_pullback",
  "board_streak_quiet_pullback", "volume_rebound_hold", "limit_gap_hold"]);
const RETIRED_STRATEGY_IDS = new Set(["low_first_board", "platform_breakout", "second_breakout", "trend_first_board", "low_volume_first_board",
  "limit_ma10_pullback", "youzi_first_negative_reclaim", "youzi_broken_board_weak_to_strong", "youzi_first_to_second_board", "youzi_dragon_pullback",
  "double_limit_relay", "long_lower_shadow_limit", "breakout_repair_resonance", "n_relay_resonance", "limit_macd_pullback_resonance",
  "limit_boll_breakout_resonance", "limit_obv_breakout_resonance", "limit_dmi_reclaim_resonance", "limit_kdj_dryup_resonance",
  "limit_rsi_pullback_resonance", "limit_cci_breakout_resonance", "limit_mfi_pullback_resonance", "limit_cci_roc_resonance", "relative_strength_pullback"]);
const RETIRED_STRATEGY_DEFINITIONS = Object.freeze(RAW_STRATEGY_DEFINITIONS.filter(definition => RETIRED_STRATEGY_IDS.has(definition.id)).map(definition => ({ ...definition, retired: true })));
/** 策略选股用的在用策略：精选排在前面，其余保持原顺序。 */
const STRATEGY_DEFINITIONS = Object.freeze(RAW_STRATEGY_DEFINITIONS.filter(definition => !RETIRED_STRATEGY_IDS.has(definition.id))
  .map(definition => FEATURED_STRATEGY_IDS.has(definition.id) ? { ...definition, featured: true } : definition)
  .sort((a, b) => Number(b.featured === true) - Number(a.featured === true)));
/** 完整策略库（回测中心、历史回放、我的策略的条件）：在用的在前，已下线的标 retired 排在后面。 */
const ALL_STRATEGY_DEFINITIONS = Object.freeze([...STRATEGY_DEFINITIONS, ...RETIRED_STRATEGY_DEFINITIONS]);

const STRATEGY_DEFINITION_BY_ID = new Map(
  ALL_STRATEGY_DEFINITIONS.map((definition) => [definition.id, definition])
);

/**
 * Compile the user's saved strategies for this universe. A strategy that no
 * longer validates is reported with its error instead of failing the run.
 */
function compileCustomDefinitions(list, universe) {
  // 已下线的策略不参与选股，但「我的策略」里引用它们作条件的仍可判断。
  const patternMatchers = new Map(ALL_STRATEGY_DEFINITIONS.map(definition => [definition.id, definition.matches]));
  const patternNames = new Map(ALL_STRATEGY_DEFINITIONS.map(definition => [definition.id, definition.name]));
  const patternIds = new Set(patternMatchers.keys());
  const definitions = [], errors = [];
  for (const raw of Array.isArray(list) ? list : []) {
    try {
      const strategy = customStrategy.normalizeCustomStrategy(raw, { patternIds });
      if (!strategy.id) throw new Error("策略缺少编号，请重新保存");
      if (strategy.universe !== universe) continue;
      definitions.push(customStrategy.compileCustomStrategy(strategy, { patternMatchers, patternNames }));
    } catch (error) {
      if (raw && typeof raw === "object" && raw.universe && raw.universe !== universe) continue;
      errors.push({ id: String(raw?.id || "custom-invalid"), name: String(raw?.name || "自定义策略"), type: "custom", custom: true, family: "custom",
        version: "", detail: "", conditions: [], stocks: [], error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { definitions, errors };
}

module.exports = {
  LIMIT_DAY_ONLY_STRATEGIES,
  isLowFirstBoard,
  RAW_STRATEGY_DEFINITIONS,
  FEATURED_STRATEGY_IDS,
  RETIRED_STRATEGY_IDS,
  RETIRED_STRATEGY_DEFINITIONS,
  STRATEGY_DEFINITIONS,
  ALL_STRATEGY_DEFINITIONS,
  STRATEGY_DEFINITION_BY_ID,
  compileCustomDefinitions
};
