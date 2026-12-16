"use strict";

/**
 * 同花顺手机版「行情 · 沪深」热门板块与个股排行六维实时统计服务（全部免费公开接口，无需 API Key）：
 *   1. industry（行业）：同花顺全量 ~90 行业 + 同花顺 realhead/涨停池（涨停数）+ 腾讯申万行业（补涨速/量比/换手）
 *   2. concept（概念）：同花顺概念资金流 + 同花顺涨停池题材计数 + 腾讯概念榜（补涨速/量比）
 *   3. style（风格）：12 个同花顺官方风格板块 bk_8839xx（自带涨停数/涨速/量比/换手/涨跌家数），宽基风格指数兜底
 *   4. region（地域）：同花顺全国 33 省市地域 + 同花顺 bk_882xxx realhead（官方涨停数）+ 腾讯地域榜（补涨速/量比）
 *   5. index（指数）：同花顺 A 股指数前 50 + 腾讯批量行情（补量比/换手率）
 *   6. stock（个股）：同花顺 ggzjl 个股排行（涨幅/跌幅/成交额/主力净流/换手）+ 同花顺实时涨停池（连板/封单）+ 腾讯实时排行（快速涨幅/量比/北交所与兜底）
 *
 * 并发与安全：
 *   - 30 秒缓存 + 引用计数单飞（single-flight），单调用方取消不污染其他共享调用方；
 *   - 涨停池独立单飞去重，避免热门板块与股票排行冷启动同时重复请求；
 *   - 代际序号（generation）+ 中止检测防止陈旧或取消中的请求覆盖新缓存；
 *   - 所有数值解析严格保持 null，绝不把空串或 "--" 误转为 0。
 */

const { num } = require("./num-utils.cjs");

const CATEGORIES = Object.freeze(["industry", "concept", "style", "region", "index", "stock"]);
const SORTS = Object.freeze(["desc", "speed", "volumeRatio", "limitUp", "inflow", "amount", "turnoverRate", "asc"]);
const MARKETS = Object.freeze(["all", "sh", "sz", "main", "cyb", "kcb", "bj"]);
const CACHE_TTL_MS = 30_000;

const TENCENT_QUOTE_URL = "https://qt.gtimg.cn/q=";
const QQ_BOARD_RANK_URL = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank";
const QQ_STOCK_RANK_URL = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList";
const THS_LIMIT_UP_POOL_URL =
  "https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool?page=1&limit=200&field=199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004&filter=HS,GEM2STAR&order_field=330324&order_type=0";
const THS_REFERER = "https://q.10jqka.com.cn/";
const THS_FUNDS_REFERER = "https://data.10jqka.com.cn/funds/gnzjl/";
const THS_LIMIT_REFERER = "https://data.10jqka.com.cn/datacenterph/limitup/limtupInfo.html";

/** 18 个官方宽基 / 因子风格指数（腾讯行情 1 次批量拉取）。 */
const STYLE_BROAD_INDICES = Object.freeze([
  { tencent: "sz399372", code: "399372", name: "大盘成长", subGroup: "宽基风格" },
  { tencent: "sz399373", code: "399373", name: "大盘价值", subGroup: "宽基风格" },
  { tencent: "sz399374", code: "399374", name: "中盘成长", subGroup: "宽基风格" },
  { tencent: "sz399375", code: "399375", name: "中盘价值", subGroup: "宽基风格" },
  { tencent: "sz399376", code: "399376", name: "小盘成长", subGroup: "宽基风格" },
  { tencent: "sz399377", code: "399377", name: "小盘价值", subGroup: "宽基风格" },
  { tencent: "sh000922", code: "000922", name: "中证红利", subGroup: "红利因子" },
  { tencent: "sh000015", code: "000015", name: "红利指数", subGroup: "红利因子" },
  { tencent: "sz399324", code: "399324", name: "深证红利", subGroup: "红利因子" },
  { tencent: "sh000825", code: "000825", name: "央企红利", subGroup: "红利因子" },
  { tencent: "sh000918", code: "000918", name: "300成长", subGroup: "宽基风格" },
  { tencent: "sh000919", code: "000919", name: "300价值", subGroup: "宽基风格" },
  { tencent: "sh000925", code: "000925", name: "基本面50", subGroup: "价值因子" },
  { tencent: "sz399370", code: "399370", name: "国证成长", subGroup: "宽基风格" },
  { tencent: "sz399371", code: "399371", name: "国证价值", subGroup: "宽基风格" },
  { tencent: "sz399303", code: "399303", name: "国证2000", subGroup: "小微风格" },
  { tencent: "sh000852", code: "000852", name: "中证1000", subGroup: "小微风格" },
  { tencent: "sh000905", code: "000905", name: "中证500", subGroup: "中盘风格" }
]);

/** 12 个核心同花顺官方风格板块（d.10jqka.com.cn realhead/bk_8839xx，2 批 × 6 并发 ~260ms，全量自带涨停数/涨速/量比/换手/涨跌家数）。 */
const STYLE_THS_BOARDS = Object.freeze([
  { code: "883900", name: "昨日涨停表现", subGroup: "短线情绪" },
  { code: "883979", name: "昨日首板表现", subGroup: "短线情绪" },
  { code: "883910", name: "同花顺热股", subGroup: "人气风格" },
  { code: "883918", name: "昨日炸板股", subGroup: "短线情绪" },
  { code: "883906", name: "昨日高振幅", subGroup: "活跃风格" },
  { code: "883911", name: "创历史新高", subGroup: "动量风格" },
  { code: "883913", name: "龙虎榜指数", subGroup: "游资风格" },
  { code: "883917", name: "行业龙头", subGroup: "核心资产" },
  { code: "883930", name: "破净股", subGroup: "价值风格" },
  { code: "883922", name: "社保重仓", subGroup: "机构风格" },
  { code: "883969", name: "融资盘高持仓", subGroup: "杠杆资金" },
  { code: "883968", name: "近期异动", subGroup: "短线情绪" }
]);

/** 同花顺指数排行页不可用时的腾讯 20 只核心宽基 + 主题指数兜底。 */
const FALLBACK_INDICES = Object.freeze([
  { tencent: "sh000001", code: "000001", name: "上证指数", subGroup: "核心宽基" },
  { tencent: "sz399001", code: "399001", name: "深证成指", subGroup: "核心宽基" },
  { tencent: "sz399006", code: "399006", name: "创业板指", subGroup: "核心宽基" },
  { tencent: "sh000688", code: "000688", name: "科创50", subGroup: "核心宽基" },
  { tencent: "bj899050", code: "899050", name: "北证50", subGroup: "核心宽基" },
  { tencent: "sh000300", code: "000300", name: "沪深300", subGroup: "核心宽基" },
  { tencent: "sh000016", code: "000016", name: "上证50", subGroup: "核心宽基" },
  { tencent: "sh000905", code: "000905", name: "中证500", subGroup: "核心宽基" },
  { tencent: "sh000852", code: "000852", name: "中证1000", subGroup: "核心宽基" },
  { tencent: "sz399303", code: "399303", name: "国证2000", subGroup: "核心宽基" },
  { tencent: "sh000932", code: "000932", name: "中证消费", subGroup: "行业主题" },
  { tencent: "sh000933", code: "000933", name: "中证医药", subGroup: "行业主题" },
  { tencent: "sh000991", code: "000991", name: "全指医药", subGroup: "行业主题" },
  { tencent: "sz399975", code: "399975", name: "证券公司", subGroup: "行业主题" },
  { tencent: "sz399986", code: "399986", name: "中证银行", subGroup: "行业主题" },
  { tencent: "sz399967", code: "399967", name: "中证军工", subGroup: "行业主题" },
  { tencent: "sz399976", code: "399976", name: "CS新能车", subGroup: "行业主题" },
  { tencent: "sh000922", code: "000922", name: "中证红利", subGroup: "红利因子" },
  { tencent: "sz399372", code: "399372", name: "大盘成长", subGroup: "宽基风格" },
  { tencent: "sz399376", code: "399376", name: "小盘成长", subGroup: "宽基风格" }
]);

const CORE_INDEX_CODES = new Set([
  "000001", "399001", "399006", "000688", "899050", "000300", "000016", "000905", "000852", "932000", "399303"
]);

const ALLOWED_SORTS_BY_CATEGORY = Object.freeze({
  industry: ["desc", "speed", "volumeRatio", "limitUp", "inflow", "asc"],
  concept: ["desc", "speed", "volumeRatio", "limitUp", "inflow", "asc"],
  style: ["desc", "speed", "volumeRatio", "limitUp", "amount", "asc"],
  region: ["desc", "speed", "volumeRatio", "limitUp", "inflow", "asc"],
  index: ["desc", "volumeRatio", "amount", "asc"],
  stock: ["desc", "asc", "speed", "amount", "inflow", "volumeRatio", "turnoverRate", "limitUp"]
});

function normalizeCategory(value) {
  const key = String(value || "").trim().toLowerCase();
  return CATEGORIES.includes(key) ? key : "industry";
}

function normalizeSort(category, value) {
  const raw = String(value || "").trim();
  const normalized = (raw === "volumeRatio" || raw === "limitUp" || raw === "turnoverRate") ? raw : raw.toLowerCase();
  const allowed = ALLOWED_SORTS_BY_CATEGORY[category] || ALLOWED_SORTS_BY_CATEGORY.industry;
  return allowed.includes(normalized) ? normalized : "desc";
}

function normalizeMarket(value) {
  const key = String(value || "").trim().toLowerCase();
  return MARKETS.includes(key) ? key : "all";
}

const BJ_CODE_RE = /^(?:43|83|87|88|92)\d{4}$/;

function matchesMarket(code, market) {
  if (!market || market === "all") return true;
  const c = String(code || "");
  if (market === "sh") return /^(?:60|68)\d{4}$/.test(c);
  if (market === "sz") return /^(?:00|30)\d{4}$/.test(c);
  if (market === "main") return /^(?:60|00)\d{4}$/.test(c);
  if (market === "cyb") return /^30\d{4}$/.test(c);
  if (market === "kcb") return /^68\d{4}$/.test(c);
  if (market === "bj") return BJ_CODE_RE.test(c);
  return true;
}

function isStStockName(name) {
  const text = String(name || "").trim();
  return /^(?:\*?ST|SST|S\*ST)/i.test(text) || /退$/.test(text);
}

function normalizeBoardMatchName(name) {
  return String(name || "")
    .replace(/\([^)]*\)|（[^）]*）/g, "")
    .replace(/[ⅠⅡⅢIV]+$/i, "")
    .replace(/(?:概念股?|板块|指数)$/u, "")
    .replace(/\s+/g, "")
    .trim()
    .toLowerCase();
}

function decodeHtmlEntities(text) {
  return String(text || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

function round2(n) {
  return n === null ? null : Math.round(n * 100) / 100;
}

function parsePct(raw) {
  const clean = stripTags(raw).replace(/%/g, "").replace(/^\+/, "").trim();
  return round2(num(clean));
}

function parseYiToYuan(raw) {
  const n = num(stripTags(raw));
  return n === null ? null : Math.round(n * 1e8);
}

function parseWanToYuan(raw) {
  const n = num(raw);
  return n === null ? null : Math.round(n * 1e4);
}

/** 解析同花顺中文单位金额（如 "1.58亿" / "-6644.20万" / "8200"），空值或 "--" 严格返回 null。 */
function parseChineseMoney(raw) {
  const clean = stripTags(raw).replace(/,/g, "").trim();
  if (!clean || clean === "--") return null;
  if (clean.endsWith("亿")) {
    const n = num(clean.slice(0, -1));
    return n === null ? null : Math.round(n * 1e8);
  }
  if (clean.endsWith("万")) {
    const n = num(clean.slice(0, -1));
    return n === null ? null : Math.round(n * 1e4);
  }
  const n = num(clean);
  return n === null ? null : Math.round(n);
}

function parseNonNegInt(raw) {
  const n = num(stripTags(raw));
  return n !== null && n >= 0 ? Math.round(n) : null;
}

function parsePositive(raw) {
  const n = num(stripTags(raw));
  return n !== null && n > 0 ? Math.round(n * 1000) / 1000 : null;
}

function parseRatio(raw) {
  const n = num(stripTags(raw));
  return n !== null && n >= 0 ? Math.round(n * 100) / 100 : null;
}

function stripMarketPrefix(code) {
  const match = String(code || "").match(/(\d{6})$/);
  return match ? match[1] : "";
}

function tencentIndexSymbol(code) {
  const c = String(code || "");
  if (!/^\d{6}$/.test(c)) return "";
  if (c.startsWith("399")) return `sz${c}`;
  if (c.startsWith("899")) return `bj${c}`;
  return `sh${c}`;
}

function emptyBoardItem(partial) {
  return {
    code: "",
    name: "",
    changePct: null,
    speed: null,
    volumeRatio: null,
    turnoverRate: null,
    limitUpCount: null,
    limitDownCount: null,
    latest: null,
    change: null,
    amount: null,
    netInflow: null,
    rising: null,
    falling: null,
    memberCount: null,
    subGroup: "",
    tag: "",
    leaderCode: "",
    leaderName: "",
    leaderPrice: null,
    leaderChangePct: null,
    ...partial
  };
}

function extractTbodyRows(html) {
  const tbodyMatch = String(html || "").match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i);
  if (!tbodyMatch) return [];
  const rows = [];
  const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let m;
  while ((m = rowRe.exec(tbodyMatch[1])) !== null) {
    const cells = [];
    const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let c;
    while ((c = tdRe.exec(m[1])) !== null) cells.push(c[1]);
    if (cells.length) rows.push(cells);
  }
  return rows;
}

/**
 * 解析同花顺行业 / 地域排行表（q.10jqka.com.cn/{thshy,dy}/index/... 12 列 HTML）。
 */
function parseThsBoardTable(html, { detailKind = "thshy" } = {}) {
  const codePattern = new RegExp(`/${detailKind}/detail/code/(\\d{6})`, "i");
  const rows = extractTbodyRows(html);
  const out = [];
  const seen = new Set();
  for (const cells of rows) {
    if (cells.length < 12) continue;
    const nameCell = cells[1];
    const name = stripTags(nameCell);
    const codeMatch = String(nameCell).match(codePattern) || String(nameCell).match(/\/code\/(\d{6})/i);
    const code = codeMatch ? codeMatch[1] : "";
    const changePct = parsePct(cells[2]);
    if (!name || changePct === null) continue;
    const dedupKey = code || name;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const rising = parseNonNegInt(cells[6]);
    const falling = parseNonNegInt(cells[7]);
    const leaderCell = cells[9];
    const leaderName = stripTags(leaderCell);
    const leaderCodeMatch = String(leaderCell).match(/stockpage\.10jqka\.com\.cn\/(\d{6})/i);
    const leaderCode = leaderCodeMatch ? leaderCodeMatch[1] : "";

    out.push(emptyBoardItem({
      code,
      name,
      changePct,
      amount: parseYiToYuan(cells[4]),
      netInflow: parseYiToYuan(cells[5]),
      rising,
      falling,
      memberCount: rising !== null && falling !== null ? rising + falling : null,
      leaderCode,
      leaderName: leaderName && leaderName !== "--" ? leaderName : "",
      leaderPrice: parsePositive(cells[10]),
      leaderChangePct: parsePct(cells[11])
    }));
  }
  return out;
}

/**
 * 解析同花顺资金流排行表（data.10jqka.com.cn/funds/{gnzjl,hyzjl}/... 11 列 HTML）。
 */
function parseThsFundFlowBoardTable(html) {
  const rows = extractTbodyRows(html);
  const out = [];
  const seen = new Set();
  for (const cells of rows) {
    if (cells.length < 11) continue;
    const nameCell = cells[1];
    const name = stripTags(nameCell);
    const codeMatch = String(nameCell).match(/\/detail\/code\/(\d{6})/i);
    const code = codeMatch ? codeMatch[1] : "";
    const changePct = parsePct(cells[3]);
    if (!code || !name || changePct === null) continue;
    if (seen.has(code)) continue;
    seen.add(code);

    const leaderCell = cells[8];
    const leaderName = stripTags(leaderCell);
    const leaderCodeMatch = String(leaderCell).match(/stockpage\.10jqka\.com\.cn\/(\d{6})/i);
    const leaderCode = leaderCodeMatch ? leaderCodeMatch[1] : "";

    out.push(emptyBoardItem({
      code,
      name,
      changePct,
      latest: parsePositive(cells[2]),
      netInflow: parseYiToYuan(cells[6]),
      memberCount: parseNonNegInt(cells[7]),
      leaderCode,
      leaderName: leaderName && leaderName !== "--" ? leaderName : "",
      leaderPrice: parsePositive(cells[10]),
      leaderChangePct: parsePct(cells[9])
    }));
  }
  return out;
}

/**
 * 解析同花顺个股资金流排行表（data.10jqka.com.cn/funds/ggzjl/... 10 列 HTML）：
 * [0]序号 [1]代码 [2]简称 [3]最新价 [4]涨跌幅% [5]换手率% [6]流入资金 [7]流出资金 [8]净额 [9]成交额
 */
function parseThsStockFundFlowTable(html) {
  const rows = extractTbodyRows(html);
  const out = [];
  const seen = new Set();
  for (const cells of rows) {
    if (cells.length < 10) continue;
    const code = stripTags(cells[1]);
    const name = stripTags(cells[2]);
    const changePct = parsePct(cells[4]);
    if (!/^\d{6}$/.test(code) || !name || changePct === null) continue;
    if (seen.has(code)) continue;
    seen.add(code);

    const subGroup = /^68[89]\d{3}$/.test(code) ? "科创板"
      : code.startsWith("30") ? "创业板"
      : BJ_CODE_RE.test(code) ? "北交所"
      : "主板";
    const latest = parsePositive(cells[3]);

    out.push(emptyBoardItem({
      code,
      name,
      changePct,
      turnoverRate: parsePct(cells[5]),
      latest,
      netInflow: parseChineseMoney(cells[8]),
      amount: parseChineseMoney(cells[9]),
      subGroup,
      leaderCode: code,
      leaderName: name,
      leaderPrice: latest,
      leaderChangePct: changePct
    }));
  }
  return out;
}

/**
 * 解析同花顺指数排行表（q.10jqka.com.cn/zs/index/... 12 列 HTML）。
 */
function parseThsIndexTable(html) {
  const rows = extractTbodyRows(html);
  const out = [];
  const seen = new Set();
  for (const cells of rows) {
    if (cells.length < 12) continue;
    const code = stripTags(cells[1]);
    const name = stripTags(cells[2]);
    const changePct = parsePct(cells[5]);
    if (!/^\d{6}$/.test(code) || !name || changePct === null) continue;
    if (seen.has(code)) continue;
    seen.add(code);

    const subGroup = CORE_INDEX_CODES.has(code)
      ? "核心宽基"
      : code.startsWith("000") ? "上证/中证"
      : code.startsWith("399") ? "深证/国证"
      : "A股指数";

    out.push(emptyBoardItem({
      code,
      name,
      changePct,
      latest: parsePositive(cells[3]),
      change: num(stripTags(cells[4])),
      amount: parseYiToYuan(cells[11]),
      subGroup
    }));
  }
  return out;
}

/**
 * 解析腾讯手机端板块排行 JSON（proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank）。
 * 含涨跌幅(zdf)、涨速(speed)、量比(lb)、换手率(hsl)、成交额(turnover万)、主力净流(zljlr万)、涨股比(zgb)、领涨股(lzg)。
 */
function parseTencentBoardRank(json) {
  const rows = Array.isArray(json?.data?.rank_list) ? json.data.rank_list : [];
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const name = String(row?.name || "").trim();
    const changePct = round2(num(row?.zdf));
    if (!name || changePct === null) continue;
    const code = String(row?.code || name).trim();
    if (seen.has(code)) continue;
    seen.add(code);

    let rising = null;
    let falling = null;
    let memberCount = null;
    const zgbMatch = String(row?.zgb || "").match(/^(\d+)\/(\d+)$/);
    if (zgbMatch) {
      rising = Number(zgbMatch[1]);
      memberCount = Number(zgbMatch[2]);
      falling = Math.max(0, memberCount - rising);
    }

    const lzg = row?.lzg && typeof row.lzg === "object" ? row.lzg : null;
    const leaderCode = stripMarketPrefix(lzg?.code);
    const leaderName = String(lzg?.name || "").trim();

    out.push(emptyBoardItem({
      code,
      name,
      changePct,
      speed: round2(num(row?.speed)),
      volumeRatio: parseRatio(row?.lb),
      turnoverRate: parseRatio(row?.hsl),
      latest: parsePositive(row?.zxj),
      change: num(row?.zd),
      amount: parseWanToYuan(row?.turnover),
      netInflow: parseWanToYuan(row?.zljlr),
      rising,
      falling,
      memberCount,
      leaderCode,
      leaderName,
      leaderPrice: parsePositive(lzg?.zxj),
      leaderChangePct: round2(num(lzg?.zdf))
    }));
  }
  return out;
}

/**
 * 解析腾讯全 A 股实时排行 JSON（proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList）。
 */
function parseTencentStockRank(json) {
  const rows = Array.isArray(json?.data?.rank_list) ? json.data.rank_list : [];
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const code = stripMarketPrefix(row?.code);
    const name = String(row?.name || "").trim();
    const changePct = round2(num(row?.zdf));
    if (!code || !name || changePct === null) continue;
    if (seen.has(code)) continue;
    seen.add(code);

    const stockType = String(row?.stock_type || "");
    const subGroup = /^68[89]\d{3}$/.test(code) ? "科创板"
      : code.startsWith("30") ? "创业板"
      : BJ_CODE_RE.test(code) ? "北交所"
      : stockType.includes("CYB") ? "创业板"
      : "主板";

    out.push(emptyBoardItem({
      code,
      name,
      changePct,
      speed: round2(num(row?.speed)),
      volumeRatio: parseRatio(row?.lb),
      turnoverRate: parseRatio(row?.hsl),
      latest: parsePositive(row?.zxj),
      change: num(row?.zd),
      amount: parseWanToYuan(row?.turnover),
      netInflow: parseWanToYuan(row?.zljlr),
      subGroup,
      leaderCode: code,
      leaderName: name,
      leaderPrice: parsePositive(row?.zxj),
      leaderChangePct: changePct
    }));
  }
  return out;
}

function parseLimitBoards(highDaysLabel, highDaysValue) {
  const text = String(highDaysLabel || "").trim();
  const boardMatch = text.match(/(\d+)\s*连?板/);
  if (boardMatch) {
    const parsed = Number(boardMatch[1]);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 100) return parsed;
  }
  const raw = parseNonNegInt(highDaysValue);
  if (raw !== null && raw >= 65536) {
    const unpacked = Math.floor(raw / 65536);
    if (unpacked >= 1 && unpacked <= 100) return unpacked;
  }
  if (raw !== null && raw >= 1 && raw <= 100) return raw;
  return 1;
}

/**
 * 解析同花顺实时涨停池（data.10jqka.com.cn/dataapi/limit_up/limit_up_pool），
 * 返回：① 全市场涨停总家数；② 按题材归类的涨停计数 + 代表领涨股；③ 个股涨停池列表。
 */
function parseThsLimitUpPool(json) {
  const infos = Array.isArray(json?.data?.info) ? json.data.info : [];
  const total = parseNonNegInt(json?.data?.page?.total) ?? infos.length;
  const themeCounts = new Map();
  const themeLeaders = new Map();
  const stocks = [];

  for (const raw of infos) {
    const code = String(raw?.code || "").trim();
    const name = String(raw?.name || "").trim();
    if (!/^\d{6}$/.test(code) || !name) continue;
    const changePct = round2(num(raw?.change_rate));
    const latest = parsePositive(raw?.latest);
    const turnoverRate = parseRatio(raw?.turnover_rate);
    const orderAmount = num(raw?.order_amount);
    const highDaysLabelRaw = String(raw?.high_days || "").trim();
    const boards = parseLimitBoards(highDaysLabelRaw, raw?.high_days_value);
    const highDaysLabel = highDaysLabelRaw || (boards > 1 ? `${boards}连板` : "首板");
    const reason = String(raw?.reason_type || "").trim();

    stocks.push(emptyBoardItem({
      code,
      name,
      changePct,
      turnoverRate,
      limitUpCount: boards,
      latest,
      amount: orderAmount !== null && orderAmount >= 0 ? Math.round(orderAmount) : null,
      subGroup: reason.split("+")[0]?.trim() || "涨停板",
      tag: highDaysLabel,
      leaderCode: code,
      leaderName: name,
      leaderPrice: latest,
      leaderChangePct: changePct
    }));

    const reasons = reason.split("+").map(s => s.trim()).filter(Boolean);
    const seenTheme = new Set();
    for (const r of reasons) {
      const key = normalizeBoardMatchName(r);
      if (!key || seenTheme.has(key)) continue;
      seenTheme.add(key);
      themeCounts.set(key, (themeCounts.get(key) || 0) + 1);
      const prevLeader = themeLeaders.get(key);
      if (!prevLeader || boards > prevLeader.boards || (boards === prevLeader.boards && (changePct ?? -Infinity) > (prevLeader.changePct ?? -Infinity))) {
        themeLeaders.set(key, { name: r, code, stockName: name, latest, changePct, boards });
      }
    }
  }

  return { total, stocks, themeCounts, themeLeaders };
}

/** 解析腾讯批量 qt.gtimg.cn/q=... 文本为风格/指数条目（含量比 p[49]、换手率 p[38]）。 */
function parseTencentStyleQuotes(text, metaList) {
  const bySymbol = new Map();
  for (const meta of metaList) bySymbol.set(meta.tencent, meta);
  const out = [];
  const seen = new Set();
  const re = /v_([a-z]{2}\d{6})="([^"]*)"/g;
  let m;
  while ((m = re.exec(String(text || ""))) !== null) {
    const sym = m[1];
    const meta = bySymbol.get(sym);
    if (!meta || seen.has(meta.code)) continue;
    const p = m[2].split("~");
    if (p.length < 38) continue;
    const latest = num(p[3]);
    const changePct = num(p[32]);
    if (changePct === null) continue;
    const amountWan = num(p[37]);
    seen.add(meta.code);
    out.push(emptyBoardItem({
      code: meta.code,
      name: meta.name || String(p[1] || ""),
      changePct: Math.round(changePct * 100) / 100,
      volumeRatio: parseRatio(p[49]),
      turnoverRate: parseRatio(p[38]),
      latest: latest !== null && latest > 0 ? Math.round(latest * 100) / 100 : null,
      change: num(p[31]),
      amount: amountWan !== null && amountWan >= 0 ? Math.round(amountWan * 1e4) : null,
      subGroup: meta.subGroup || "宽基风格"
    }));
  }
  return out;
}

/** 解析腾讯批量 qt.gtimg.cn 指数补充字段（code -> { volumeRatio, turnoverRate }）。 */
function parseTencentIndexMetrics(text) {
  const map = new Map();
  const re = /v_[a-z]{2}(\d{6})="([^"]*)"/g;
  let m;
  while ((m = re.exec(String(text || ""))) !== null) {
    const code = m[1];
    const p = m[2].split("~");
    if (p.length < 50) continue;
    map.set(code, {
      volumeRatio: parseRatio(p[49]),
      turnoverRate: parseRatio(p[38])
    });
  }
  return map;
}

/**
 * 解析同花顺 d.10jqka.com.cn/v6/realhead/bk_{code}/defer/last.js JSONP：
 * 199112=涨幅%, 2942=涨速%, 1771976=量比, 1968584=换手率%, 276=涨停家数, 277=跌停家数, 38=涨家数, 39=跌家数。
 */
function parseThsStyleRealhead(text, meta) {
  const raw = String(text || "");
  const left = raw.indexOf("(");
  const right = raw.lastIndexOf(")");
  if (left < 0 || right <= left) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw.slice(left + 1, right));
  } catch {
    return null;
  }
  const items = parsed?.items;
  if (!items || typeof items !== "object") return null;
  const changePct = num(items["199112"]);
  if (changePct === null) return null;
  const latest = num(items["10"]);
  const amount = num(items["19"]);
  const rising = parseNonNegInt(items["38"]);
  const falling = parseNonNegInt(items["39"]);
  const total = parseNonNegInt(items["37"]);
  return emptyBoardItem({
    code: meta.code,
    name: String(items.name || meta.name || ""),
    changePct: Math.round(changePct * 100) / 100,
    speed: round2(num(items["2942"])),
    volumeRatio: parseRatio(items["1771976"]),
    turnoverRate: parseRatio(items["1968584"]),
    limitUpCount: parseNonNegInt(items["276"] ?? items["271"]),
    limitDownCount: parseNonNegInt(items["277"]),
    latest: latest !== null && latest > 0 ? Math.round(latest * 100) / 100 : null,
    change: num(items["264648"]),
    amount: amount !== null && amount >= 0 ? Math.round(amount) : null,
    rising,
    falling,
    memberCount: total !== null ? total : (rising !== null && falling !== null ? rising + falling : null),
    subGroup: meta.subGroup || "短线风格"
  });
}

function sortHotBoardItems(items, sort = "desc") {
  const list = Array.isArray(items) ? items.slice() : [];
  return list.sort((a, b) => {
    if (sort === "asc") {
      const av = a.changePct ?? Number.POSITIVE_INFINITY;
      const bv = b.changePct ?? Number.POSITIVE_INFINITY;
      return av - bv || a.name.localeCompare(b.name, "zh-CN");
    }
    if (sort === "speed") {
      const av = a.speed ?? Number.NEGATIVE_INFINITY;
      const bv = b.speed ?? Number.NEGATIVE_INFINITY;
      return bv - av || (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity);
    }
    if (sort === "volumeRatio") {
      const av = a.volumeRatio ?? Number.NEGATIVE_INFINITY;
      const bv = b.volumeRatio ?? Number.NEGATIVE_INFINITY;
      return bv - av || (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity);
    }
    if (sort === "limitUp") {
      const av = a.limitUpCount ?? Number.NEGATIVE_INFINITY;
      const bv = b.limitUpCount ?? Number.NEGATIVE_INFINITY;
      return bv - av || (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity);
    }
    if (sort === "inflow") {
      const av = a.netInflow ?? Number.NEGATIVE_INFINITY;
      const bv = b.netInflow ?? Number.NEGATIVE_INFINITY;
      return bv - av || (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity);
    }
    if (sort === "amount") {
      const av = a.amount ?? Number.NEGATIVE_INFINITY;
      const bv = b.amount ?? Number.NEGATIVE_INFINITY;
      return bv - av || (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity);
    }
    if (sort === "turnoverRate") {
      const av = a.turnoverRate ?? Number.NEGATIVE_INFINITY;
      const bv = b.turnoverRate ?? Number.NEGATIVE_INFINITY;
      return bv - av || (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity);
    }
    const av = a.changePct ?? Number.NEGATIVE_INFINITY;
    const bv = b.changePct ?? Number.NEGATIVE_INFINITY;
    return bv - av || a.name.localeCompare(b.name, "zh-CN");
  });
}

function summarizeHotBoard(items, { complete = false, limitUpTotal = null } = {}) {
  const list = Array.isArray(items) ? items : [];
  let rising = 0;
  let falling = 0;
  let flat = 0;
  let sumPct = 0;
  let pctCount = 0;
  let top = null;
  let bottom = null;
  let inflowSum = 0;
  let inflowCount = 0;
  let ztSum = 0;
  let ztCount = 0;

  for (const item of list) {
    const pct = item?.changePct;
    if (typeof pct === "number" && Number.isFinite(pct)) {
      pctCount += 1;
      sumPct += pct;
      if (pct > 0) rising += 1;
      else if (pct < 0) falling += 1;
      else flat += 1;
      if (!top || pct > top.changePct) top = item;
      if (!bottom || pct < bottom.changePct) bottom = item;
    }
    if (typeof item?.netInflow === "number" && Number.isFinite(item.netInflow)) {
      inflowSum += item.netInflow;
      inflowCount += 1;
    }
    if (typeof item?.limitUpCount === "number" && Number.isFinite(item.limitUpCount)) {
      ztSum += item.limitUpCount;
      ztCount += 1;
    }
  }

  return {
    total: list.length,
    rising,
    falling,
    flat,
    avgChangePct: pctCount > 0 ? Math.round((sumPct / pctCount) * 100) / 100 : null,
    topName: top ? top.name : "",
    topChangePct: top ? top.changePct : null,
    bottomName: bottom ? bottom.name : "",
    bottomChangePct: bottom ? bottom.changePct : null,
    netInflowTotal: inflowCount > 0 ? Math.round(inflowSum) : null,
    limitUpTotal: limitUpTotal !== null ? limitUpTotal : (ztCount > 0 ? ztSum : null),
    complete: Boolean(complete)
  };
}

function abortError(reason) {
  return reason instanceof Error ? reason : new DOMException("Aborted", "AbortError");
}

function attachSignal(promise, signal, onCancel) {
  if (!signal) return promise;
  if (signal.aborted) {
    onCancel?.();
    return Promise.reject(abortError(signal.reason));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      onCancel?.();
      reject(abortError(signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); }
    );
  });
}

async function runBatched(items, batchSize, worker, signal = null) {
  const results = [];
  for (let i = 0; i < items.length; i += batchSize) {
    if (signal?.aborted) break;
    const chunk = items.slice(i, i + batchSize);
    const settled = await Promise.allSettled(chunk.map(worker));
    results.push(...settled);
  }
  return results;
}

function createHotSectorBoards({
  fetchText,
  fetchJson = null,
  getHexinToken = () => "",
  resolveStockIndustries = null,
  now = () => Date.now()
}) {
  const cache = new Map();
  const inflight = new Map();
  const generations = new Map();
  let limitUpCache = null;
  let limitUpInflight = null;
  let limitUpInflightAt = 0;
  let limitUpGeneration = 0;

  const readJson = async (url, options = {}, timeoutMs = 6000) => {
    if (typeof fetchJson === "function") return fetchJson(url, options, timeoutMs);
    const text = await fetchText(url, options, timeoutMs, "utf-8");
    return JSON.parse(text);
  };

  const thsHeaders = (referer = THS_REFERER, withToken = false) => {
    const headers = { Referer: referer };
    if (withToken) {
      const token = String(getHexinToken() || "");
      if (token) {
        headers.Cookie = `v=${token}`;
        headers["hexin-v"] = token;
      }
    }
    return headers;
  };

  async function fetchLimitUpPool(signal, forceRefresh = false) {
    if (signal?.aborted) throw abortError(signal.reason);
    if (!forceRefresh && limitUpCache && now() - limitUpCache.at < CACHE_TTL_MS) {
      return limitUpCache.value;
    }
    if (limitUpInflight && (!forceRefresh || now() - limitUpInflightAt < 5_000)) {
      return attachSignal(limitUpInflight, signal);
    }
    const gen = ++limitUpGeneration;
    limitUpInflightAt = now();
    const job = (async () => {
      try {
        const json = await readJson(THS_LIMIT_UP_POOL_URL, { headers: thsHeaders(THS_LIMIT_REFERER, true) }, 6000);
        let parsed = parseThsLimitUpPool(json);
        if (!parsed?.stocks?.length) {
          const cn = new Date(now() + 8 * 3600000);
          const minute = cn.getUTCHours() * 60 + cn.getUTCMinutes();
          if (minute < 9 * 60 + 30) {
            const { createTradingCalendar } = require("./trend-trading-calendar.cjs");
            const prevSession = createTradingCalendar().previousSession(cn.toISOString().slice(0, 10), false);
            if (prevSession) {
              const prevJson = await readJson(`${THS_LIMIT_UP_POOL_URL}&date=${prevSession.replace(/-/g, "")}`, { headers: thsHeaders(THS_LIMIT_REFERER, true) }, 6000).catch(() => null);
              const prevParsed = parseThsLimitUpPool(prevJson);
              if (prevParsed?.stocks?.length) parsed = prevParsed;
            }
          }
        }
        if (gen === limitUpGeneration) {
          limitUpCache = { at: now(), value: parsed };
        }
        return parsed;
      } catch {
        return limitUpCache && now() - limitUpCache.at <= 30 * 60_000 ? limitUpCache.value : null;
      }
    })().finally(() => {
      if (limitUpInflight === job) limitUpInflight = null;
    });
    limitUpInflight = job;
    try {
      return await attachSignal(job, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      return limitUpCache && now() - limitUpCache.at <= 30 * 60_000 ? limitUpCache.value : null;
    }
  }

  /** 对候选板块做分批（6 并发）同花顺 bk_{code} realhead 补充：获取官方涨停数(276)、涨速(2942)、量比(1771976)、换手(1968584)。 */
  async function enrichWithThsRealhead(items, codesToEnrich, signal) {
    const uniqueCodes = [...new Set(codesToEnrich)].filter(c => /^88\d{4}$/.test(c));
    if (!uniqueCodes.length || signal?.aborted) return;
    const byCode = new Map(items.map(it => [it.code, it]));
    const settled = await runBatched(uniqueCodes, 6, async code => {
      const text = await fetchText(
        `https://d.10jqka.com.cn/v6/realhead/bk_${code}/last.js`,
        { signal, headers: thsHeaders(THS_REFERER) },
        4500,
        "utf-8"
      );
      return parseThsStyleRealhead(text, { code, name: byCode.get(code)?.name || "" });
    }, signal);
    for (const res of settled) {
      if (res.status !== "fulfilled" || !res.value) continue;
      const rh = res.value;
      const target = byCode.get(rh.code);
      if (!target) continue;
      if (rh.limitUpCount !== null) target.limitUpCount = rh.limitUpCount;
      if (rh.limitDownCount !== null) target.limitDownCount = rh.limitDownCount;
      if (target.volumeRatio === null && rh.volumeRatio !== null) target.volumeRatio = rh.volumeRatio;
      if (target.turnoverRate === null && rh.turnoverRate !== null) target.turnoverRate = rh.turnoverRate;
      if (target.speed === null && rh.speed !== null) target.speed = rh.speed;
      if (target.latest === null && rh.latest !== null) target.latest = rh.latest;
    }
  }

  function mergeTencentBoardMetrics(items, qqRows) {
    const byNorm = new Map();
    for (const row of qqRows) {
      const key = normalizeBoardMatchName(row.name);
      if (key && !byNorm.has(key)) byNorm.set(key, row);
    }
    for (const item of items) {
      const match = byNorm.get(normalizeBoardMatchName(item.name));
      if (!match) continue;
      if (item.speed === null && match.speed !== null) item.speed = match.speed;
      if (item.volumeRatio === null && match.volumeRatio !== null) item.volumeRatio = match.volumeRatio;
      if (item.turnoverRate === null && match.turnoverRate !== null) item.turnoverRate = match.turnoverRate;
      if (item.rising === null && match.rising !== null) item.rising = match.rising;
      if (item.falling === null && match.falling !== null) item.falling = match.falling;
      if (item.memberCount === null && match.memberCount !== null) item.memberCount = match.memberCount;
      if (item.amount === null && match.amount !== null) item.amount = match.amount;
      if (item.netInflow === null && match.netInflow !== null) item.netInflow = match.netInflow;
    }
  }

  async function fetchIndustry(signal, forceRefresh) {
    const [p1Res, p2Res, qqHy2Res, qqHyRes, lpRes] = await Promise.allSettled([
      fetchText("https://q.10jqka.com.cn/thshy/index/field/199112/order/desc/page/1/", { signal, headers: thsHeaders(THS_REFERER) }, 7000, "gb18030"),
      fetchText("https://q.10jqka.com.cn/thshy/index/field/199112/order/desc/page/2/", { signal, headers: thsHeaders(THS_REFERER) }, 7000, "gb18030"),
      readJson(`${QQ_BOARD_RANK_URL}?board_type=hy2&sort_type=priceRatio&direct=down&offset=0&count=150`, { signal }, 5500),
      readJson(`${QQ_BOARD_RANK_URL}?board_type=hy&sort_type=priceRatio&direct=down&offset=0&count=50`, { signal }, 5500),
      fetchLimitUpPool(signal, forceRefresh)
    ]);

    const merged = [];
    const seen = new Set();
    for (const res of [p1Res, p2Res]) {
      if (res.status !== "fulfilled") continue;
      for (const item of parseThsBoardTable(res.value, { detailKind: "thshy" })) {
        const key = item.code || item.name;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
    }

    const qqRows = [
      ...(qqHy2Res.status === "fulfilled" ? parseTencentBoardRank(qqHy2Res.value) : []),
      ...(qqHyRes.status === "fulfilled" ? parseTencentBoardRank(qqHyRes.value) : [])
    ];
    const limitPool = lpRes.status === "fulfilled" ? lpRes.value : null;

    let items = merged;
    let complete = merged.length >= 20;
    let source = "同花顺行业板块";

    if (items.length < 20) {
      if (qqRows.length >= 20) {
        items = qqRows;
        complete = true;
        source = "申万行业（兜底）";
      } else {
        const fallbackHtml = await fetchText(
          "https://data.10jqka.com.cn/funds/hyzjl/field/tradezdf/order/desc/page/1/ajax/1/free/1/",
          { signal, headers: thsHeaders("https://data.10jqka.com.cn/funds/hyzjl/", true) },
          7000,
          "gb18030"
        );
        items = parseThsFundFlowBoardTable(fallbackHtml);
        complete = false;
        source = "同花顺行业资金流";
      }
    } else if (qqRows.length) {
      mergeTencentBoardMetrics(items, qqRows);
    }

    if (!items.length) throw new Error("行业板块数据暂时没取到");

    // 1) 通过本地股票-行业映射把涨停池归类到行业（全量 ~90 个行业毫秒级得涨停数）
    if (limitPool?.stocks?.length && typeof resolveStockIndustries === "function") {
      try {
        const codes = limitPool.stocks.map(s => s.code);
        const indMap = await resolveStockIndustries(codes);
        if (indMap && indMap.size > 0) {
          const counts = new Map();
          for (const [, industry] of indMap) {
            if (!industry || industry === "未分类") continue;
            const key = normalizeBoardMatchName(industry);
            counts.set(key, (counts.get(key) || 0) + 1);
          }
          for (const item of items) {
            const c = counts.get(normalizeBoardMatchName(item.name));
            if (c !== undefined) item.limitUpCount = c;
          }
        }
      } catch { /* fallback to realhead below */ }
    }

    // 2) 对涨幅靠前 + 缺量比/涨停数的最多 12 个热门行业拉取官方同花顺 bk_881xxx realhead（~250ms）
    const topByPct = sortHotBoardItems(items, "desc").slice(0, 10).map(i => i.code);
    const missingMetrics = items.filter(i => i.volumeRatio === null && /^881\d{3}$/.test(i.code)).slice(0, 6).map(i => i.code);
    await enrichWithThsRealhead(items, [...new Set([...topByPct, ...missingMetrics])].slice(0, 12), signal);

    return { items, complete, source, limitUpTotal: limitPool?.total ?? null };
  }

  async function fetchConcept(sort, signal, forceRefresh) {
    const limitPoolPromise = fetchLimitUpPool(signal, forceRefresh);

    // 涨速 / 量比直接走腾讯概念官方实时排行（原生服务端排序，含涨速/量比/换手/净流/领涨股）
    if (sort === "speed" || sort === "volumeRatio") {
      const [qqRes, lpRes] = await Promise.allSettled([
        readJson(`${QQ_BOARD_RANK_URL}?board_type=gn&sort_type=${sort}&direct=down&offset=0&count=50`, { signal }, 6000),
        limitPoolPromise
      ]);
      const items = qqRes.status === "fulfilled" ? parseTencentBoardRank(qqRes.value) : [];
      if (!items.length) throw new Error("概念板块数据暂时没取到");
      const limitPool = lpRes.status === "fulfilled" ? lpRes.value : null;
      if (limitPool?.themeCounts?.size) {
        for (const item of items) {
          const c = limitPool.themeCounts.get(normalizeBoardMatchName(item.name));
          if (c !== undefined) item.limitUpCount = c;
        }
      }
      return { items, complete: false, source: "腾讯概念实时排行", limitUpTotal: limitPool?.total ?? null };
    }

    // 涨幅 / 跌幅 / 主力净流 / 涨停数：并行同花顺概念资金流 + 腾讯概念榜（补涨速/量比/换手）+ 同花顺涨停池（补涨停数）
    const field = sort === "inflow" ? "je" : "tradezdf";
    const order = sort === "asc" ? "asc" : "desc";
    const gnUrl = `https://data.10jqka.com.cn/funds/gnzjl/field/${field}/order/${order}/page/1/ajax/1/free/1/`;
    const qqDirect = sort === "asc" ? "up" : "down";
    const qqCount = sort === "limitUp" ? 120 : 80;

    const [thsRes, qqRes, lpRes] = await Promise.allSettled([
      fetchText(gnUrl, { signal, headers: thsHeaders(THS_FUNDS_REFERER, true) }, 7000, "gb18030"),
      readJson(`${QQ_BOARD_RANK_URL}?board_type=gn&sort_type=priceRatio&direct=${qqDirect}&offset=0&count=${qqCount}`, { signal }, 6000),
      limitPoolPromise
    ]);

    const thsItems = thsRes.status === "fulfilled" ? parseThsFundFlowBoardTable(thsRes.value) : [];
    const qqItems = qqRes.status === "fulfilled" ? parseTencentBoardRank(qqRes.value) : [];
    const limitPool = lpRes.status === "fulfilled" ? lpRes.value : null;

    let items = thsItems.length ? thsItems : qqItems;
    let source = thsItems.length ? "同花顺概念板块" : "概念实时排行";

    if (thsItems.length && qqItems.length) {
      mergeTencentBoardMetrics(items, qqItems);
    }

    // 涨停数排序模式：合并腾讯概念榜中带涨停数的热门题材，避免遗漏高涨停主线
    if (sort === "limitUp" && limitPool?.themeCounts?.size) {
      const seenNorm = new Set(items.map(i => normalizeBoardMatchName(i.name)));
      for (const q of qqItems) {
        const key = normalizeBoardMatchName(q.name);
        if (!seenNorm.has(key) && limitPool.themeCounts.has(key)) {
          seenNorm.add(key);
          items.push(q);
        }
      }
      // 对仍未命中的高涨停题材（>=2 家涨停），用同花顺涨停池里的龙头补全（板块涨幅未知保持 null，绝不拿龙头涨幅冒充板块涨幅）
      for (const [key, count] of limitPool.themeCounts) {
        if (count < 2 || seenNorm.has(key)) continue;
        const leader = limitPool.themeLeaders.get(key);
        if (!leader) continue;
        seenNorm.add(key);
        items.push(emptyBoardItem({
          code: `theme:${leader.name}`,
          name: leader.name,
          changePct: null,
          limitUpCount: count,
          subGroup: "涨停主线",
          leaderCode: leader.code,
          leaderName: leader.stockName,
          leaderPrice: leader.latest,
          leaderChangePct: leader.changePct
        }));
      }
    }

    if (limitPool?.themeCounts?.size) {
      for (const item of items) {
        const c = limitPool.themeCounts.get(normalizeBoardMatchName(item.name));
        if (c !== undefined) item.limitUpCount = c;
      }
    }

    if (!items.length) throw new Error("概念板块数据暂时没取到");
    return { items, complete: false, source, limitUpTotal: limitPool?.total ?? null };
  }

  async function fetchRegion(signal, forceRefresh) {
    const [thsRes, qqRes, lpRes] = await Promise.allSettled([
      fetchText("https://q.10jqka.com.cn/dy/index/field/199112/order/desc/page/1/", { signal, headers: thsHeaders(THS_REFERER) }, 7000, "gb18030"),
      readJson(`${QQ_BOARD_RANK_URL}?board_type=dy&sort_type=priceRatio&direct=down&offset=0&count=50`, { signal }, 5500),
      fetchLimitUpPool(signal, forceRefresh)
    ]);

    const thsItems = thsRes.status === "fulfilled" ? parseThsBoardTable(thsRes.value, { detailKind: "dy" }) : [];
    const qqItems = qqRes.status === "fulfilled" ? parseTencentBoardRank(qqRes.value) : [];
    const limitPool = lpRes.status === "fulfilled" ? lpRes.value : null;

    const items = thsItems.length ? thsItems : qqItems;
    if (!items.length) throw new Error("地域板块数据暂时没取到");
    if (thsItems.length && qqItems.length) {
      mergeTencentBoardMetrics(items, qqItems);
    }

    // 补充涨幅前 12 个省市的同花顺官方 bk_882xxx realhead（精确涨停家数、量比、涨速）
    const topCodes = sortHotBoardItems(items, "desc").slice(0, 12).map(i => i.code);
    await enrichWithThsRealhead(items, topCodes, signal);

    const source = thsItems.length ? "同花顺地域板块" : "地域实时排行";
    return { items, complete: true, source, limitUpTotal: limitPool?.total ?? null };
  }

  async function fetchStyle(signal) {
    // 全部优先同花顺官方 12 个核心风格板块（bk_8839xx，2 批 × 6 并发 ~260ms，自带官方涨停数/涨速/量比/换手/涨跌家数）
    const thsResults = await runBatched(STYLE_THS_BOARDS, 6, meta =>
      fetchText(
        `https://d.10jqka.com.cn/v6/realhead/bk_${meta.code}/last.js`,
        { signal, headers: thsHeaders(THS_REFERER) },
        5000,
        "utf-8"
      ).then(text => parseThsStyleRealhead(text, meta))
    , signal);
    const items = [];
    for (const res of thsResults) {
      if (res.status === "fulfilled" && res.value) items.push(res.value);
    }
    if (items.length >= 6) {
      return { items, complete: true, source: "同花顺风格板块", limitUpTotal: null };
    }
    // 同花顺风格接口异常时的兜底通道
    const tencentUrl = `${TENCENT_QUOTE_URL}${STYLE_BROAD_INDICES.map(item => item.tencent).join(",")}`;
    const text = await fetchText(tencentUrl, { signal, headers: { Referer: "https://gu.qq.com/" } }, 6000, "gb18030");
    const broad = parseTencentStyleQuotes(text, STYLE_BROAD_INDICES);
    items.push(...broad);
    if (!items.length) throw new Error("风格板块数据暂时没取到");
    return { items, complete: broad.length > 0, source: "风格指数（兜底）", limitUpTotal: null };
  }

  async function fetchIndex(sort, signal) {
    const field = sort === "amount" ? "cje" : "zdf";
    const order = sort === "asc" ? "asc" : "desc";
    let items = [];
    let source = "同花顺指数排行";
    let complete = false;

    try {
      const html = await fetchText(
        `https://q.10jqka.com.cn/zs/index/field/${field}/order/${order}/page/1/`,
        { signal, headers: thsHeaders(THS_REFERER) },
        7000,
        "gb18030"
      );
      items = parseThsIndexTable(html);
    } catch (error) {
      if (signal?.aborted) throw error;
    }

    if (items.length >= 10) {
      // 一次腾讯批量请求补齐前 24 只指数的量比与换手率（~50ms）
      const symbols = items.slice(0, 24).map(it => tencentIndexSymbol(it.code)).filter(Boolean);
      if (symbols.length) {
        try {
          const qtText = await fetchText(
            `${TENCENT_QUOTE_URL}${symbols.join(",")}`,
            { signal, headers: { Referer: "https://gu.qq.com/" } },
            4500,
            "gb18030"
          );
          const metrics = parseTencentIndexMetrics(qtText);
          for (const item of items) {
            const extra = metrics.get(item.code);
            if (!extra) continue;
            if (extra.volumeRatio !== null) item.volumeRatio = extra.volumeRatio;
            if (extra.turnoverRate !== null) item.turnoverRate = extra.turnoverRate;
          }
        } catch { /* non-fatal */ }
      }
      return { items, complete, source, limitUpTotal: null };
    }

    const tencentUrl = `${TENCENT_QUOTE_URL}${FALLBACK_INDICES.map(item => item.tencent).join(",")}`;
    const text = await fetchText(tencentUrl, { signal, headers: { Referer: "https://gu.qq.com/" } }, 6000, "gb18030");
    items = parseTencentStyleQuotes(text, FALLBACK_INDICES);
    if (!items.length) throw new Error("指数排行数据暂时没取到");
    return { items, complete: true, source: "腾讯核心指数（兜底）", limitUpTotal: null };
  }

  async function enrichStockBatchMetrics(items, signal) {
    if (signal?.aborted) return;
    const symbols = items.slice(0, 24).map(s => {
      const c = s.code;
      if (BJ_CODE_RE.test(c)) return `bj${c}`;
      if (/^(?:60|68)/.test(c)) return `sh${c}`;
      return `sz${c}`;
    });
    if (!symbols.length) return;
    try {
      const qtText = await fetchText(
        `${TENCENT_QUOTE_URL}${symbols.join(",")}`,
        { signal, headers: { Referer: "https://gu.qq.com/" } },
        4500,
        "gb18030"
      );
      const metrics = parseTencentIndexMetrics(qtText);
      for (const item of items) {
        const extra = metrics.get(item.code);
        if (!extra) continue;
        if (item.volumeRatio === null && extra.volumeRatio !== null) item.volumeRatio = extra.volumeRatio;
        if (item.turnoverRate === null && extra.turnoverRate !== null) item.turnoverRate = extra.turnoverRate;
      }
    } catch { /* non-fatal */ }
  }

  async function fetchStock(sort, market, signal, forceRefresh) {
    if (sort === "limitUp") {
      if (market === "bj") {
        // 同花顺 limit_up_pool 的 filter=HS,GEM2STAR 不含北交所：从北交所涨幅榜筛出 30cm 涨停股（≥29.5%）补齐。
        const qqJson = await readJson(
          `${QQ_STOCK_RANK_URL}?_appver=11.17.0&board_code=bjs&sort_type=priceRatio&direct=down&offset=0&count=60`,
          { signal },
          6000
        );
        const bjRows = parseTencentStockRank(qqJson);
        const bjLimitUps = bjRows
          .filter(item => item.changePct !== null && item.changePct >= 29.5)
          .map(item => ({
            ...item,
            limitUpCount: 1,
            tag: "30cm涨停",
            netInflow: item.netInflow === 0 ? null : item.netInflow
          }));
        return {
          items: bjLimitUps,
          complete: true,
          source: "北交所30cm涨停榜",
          limitUpTotal: bjLimitUps.length
        };
      }
      const pool = await fetchLimitUpPool(signal, forceRefresh);
      if (!pool) throw new Error("涨停池数据暂时没取到");
      if (!pool.stocks.length) {
        return {
          items: [],
          complete: true,
          source: "同花顺实时涨停池",
          limitUpTotal: 0
        };
      }
      const items = pool.stocks.map(s => ({ ...s }));
      await enrichStockBatchMetrics(sortHotBoardItems(items, "limitUp"), signal);
      return {
        items,
        complete: true,
        source: "同花顺实时涨停池",
        limitUpTotal: pool.total
      };
    }

    const limitPoolPromise = fetchLimitUpPool(signal, forceRefresh);

    // 优先同花顺官方个股资金流排行（data.10jqka.com.cn/funds/ggzjl）：全部A / 沪市 / 深市 / 主板的涨幅榜 / 跌幅榜 / 成交额 / 主力净流 / 换手；
    // 创业板(cyb) / 科创板(kcb) / 北交所(bj) 若只截取全 A 前 100 只会被严重截断，改走板块原生排行（每板完整 60 只）并联动同花顺涨停池。
    const thsFieldMap = {
      desc: { field: "zdf", order: "desc" },
      asc: { field: "zdf", order: "asc" },
      amount: { field: "money", order: "desc" },
      inflow: { field: "zjjlr", order: "desc" },
      turnoverRate: { field: "hsl", order: "desc" }
    };
    const isDedicatedSubBoard = market === "bj" || market === "kcb" || market === "cyb";
    const thsSpec = !isDedicatedSubBoard ? thsFieldMap[sort] : null;
    if (thsSpec) {
      const pages = [1, 2];
      const [pageResults, lpRes] = await Promise.all([
        Promise.allSettled(pages.map(page =>
          fetchText(
            `https://data.10jqka.com.cn/funds/ggzjl/field/${thsSpec.field}/order/${thsSpec.order}/page/${page}/ajax/1/free/1/`,
            { signal, headers: thsHeaders("https://data.10jqka.com.cn/funds/ggzjl/", true) },
            6500,
            "gb18030"
          )
        )),
        limitPoolPromise.then(value => ({ status: "fulfilled", value })).catch(reason => ({ status: "rejected", reason }))
      ]);
      const items = [];
      const seen = new Set();
      for (const res of pageResults) {
        if (res.status !== "fulfilled") continue;
        for (const row of parseThsStockFundFlowTable(res.value)) {
          if (seen.has(row.code)) continue;
          seen.add(row.code);
          items.push(row);
        }
      }
      if (items.length >= 10) {
        const limitPool = lpRes.status === "fulfilled" ? lpRes.value : null;
        if (limitPool?.stocks?.length) {
          const lpByCode = new Map(limitPool.stocks.map(s => [s.code, s]));
          for (const item of items) {
            const hit = lpByCode.get(item.code);
            if (hit) {
              item.limitUpCount = hit.limitUpCount;
              item.tag = hit.tag;
            }
          }
        }
        await enrichStockBatchMetrics(items, signal);
        return {
          items,
          complete: false,
          source: "同花顺个股排行",
          limitUpTotal: limitPool?.total ?? null
        };
      }
    }

    // 快速涨幅(speed) / 量比(volumeRatio) / 创业板(cyb) / 科创板(kcb) / 北交所(bj) 及同花顺不可用时的实时通道
    const sortTypeMap = {
      desc: "priceRatio",
      asc: "priceRatio",
      speed: "speed",
      volumeRatio: "volumeRatio",
      amount: "turnover",
      inflow: "turnover",
      turnoverRate: "exchange"
    };
    const sortType = sortTypeMap[sort] || "priceRatio";
    const direct = sort === "asc" ? "up" : "down";
    const boardCode = market === "cyb" ? "cyb" : market === "kcb" ? "kcb" : market === "bj" ? "bjs" : "aStock";
    const fetchCount = boardCode === "aStock" ? 200 : 60;
    const [qqRes, lpRes] = await Promise.allSettled([
      readJson(`${QQ_STOCK_RANK_URL}?_appver=11.17.0&board_code=${boardCode}&sort_type=${sortType}&direct=${direct}&offset=0&count=${fetchCount}`, { signal }, 6000),
      limitPoolPromise
    ]);
    const items = qqRes.status === "fulfilled" ? parseTencentStockRank(qqRes.value) : [];
    if (!items.length) throw new Error("个股排行数据暂时没取到");
    // 腾讯北交所排行接口不提供主力净流（全量返回 0.00），保持 null 绝不显示虚假 0
    if (boardCode === "bjs" && items.every(it => it.netInflow === 0 || it.netInflow === null)) {
      for (const it of items) it.netInflow = null;
    }
    const limitPool = lpRes.status === "fulfilled" ? lpRes.value : null;
    if (limitPool?.stocks?.length) {
      const lpByCode = new Map(limitPool.stocks.map(s => [s.code, s]));
      for (const item of items) {
        const hit = lpByCode.get(item.code);
        if (hit) {
          item.limitUpCount = hit.limitUpCount;
          item.tag = hit.tag;
        }
      }
    }
    return { items, complete: false, source: "实时行情（同花顺联动）", limitUpTotal: limitPool?.total ?? null };
  }

  function resolveFilteredLimitUpTotal(entry, sort, market, excludeSt) {
    if (sort === "limitUp") return null;
    if (market === "bj") return null;
    const poolStocks = limitUpCache?.value?.stocks;
    if (Array.isArray(poolStocks)) {
      return poolStocks.filter(s => matchesMarket(s.code, market) && (!excludeSt || !isStStockName(s.name))).length;
    }
    return market === "all" && !excludeSt ? entry.summary.limitUpTotal : null;
  }

  function formatResponse(category, sort, entry, { market = "all", excludeSt = false } = {}) {
    let items = entry.items;
    let summary = entry.summary;
    if (category === "stock" && (market !== "all" || excludeSt)) {
      items = items.filter(item => matchesMarket(item.code, market) && (!excludeSt || !isStStockName(item.name)));
      summary = summarizeHotBoard(items, {
        complete: entry.summary.complete,
        limitUpTotal: sort === "limitUp" ? items.length : resolveFilteredLimitUpTotal(entry, sort, market, excludeSt)
      });
    }
    return {
      category,
      sort,
      market,
      excludeSt: Boolean(excludeSt),
      fetchedAt: entry.fetchedAt,
      source: entry.source,
      items: sortHotBoardItems(items, sort),
      summary
    };
  }

  async function load({
    category: rawCategory = "industry",
    sort: rawSort = "desc",
    market: rawMarket = "all",
    excludeSt = false,
    forceRefresh = false,
    signal
  } = {}) {
    if (signal?.aborted) throw abortError(signal.reason);
    const category = normalizeCategory(rawCategory);
    const sort = normalizeSort(category, rawSort);
    const market = category === "stock" ? normalizeMarket(rawMarket) : "all";
    const filterOpts = { market, excludeSt: Boolean(excludeSt) };
    // 行业 / 地域 / 风格一次性拿到全量；个股按数据源分组分键缓存（全部A/沪/深/主板共享同花顺通道，创业板/科创板/北交所走独立完整板块通道）。
    const usesThsGgzjl = !["bj", "kcb", "cyb"].includes(market) && ["desc", "asc", "amount", "inflow", "turnoverRate"].includes(sort);
    const stockGroup = sort === "limitUp"
      ? (market === "bj" ? "bj-limitUp" : "limitUp")
      : usesThsGgzjl
        ? "ths"
        : (market === "cyb" || market === "kcb" || market === "bj") ? market : "aStock";
    const cacheKey = category === "stock"
      ? `stock:${stockGroup}:${sort}`
      : (category === "concept" || category === "index")
        ? `${category}:${sort}`
        : category;

    const cached = cache.get(cacheKey);
    if (!forceRefresh && cached && now() - cached.at < CACHE_TTL_MS) {
      return formatResponse(category, sort, cached, filterOpts);
    }

    // 最后一位订阅者走掉时这次请求已被中止，但要等网络层回报才会离开表：这段时间里新来的调用方不能搭上它，否则拿到的是别人的「已取消」。
    let flight = inflight.get(cacheKey) || null;
    if (flight?.controller.signal.aborted) flight = null;
    if (flight && forceRefresh && now() - flight.startedAt >= 5_000) flight = null;
    if (!flight) {
      const generation = (generations.get(cacheKey) || 0) + 1;
      generations.delete(cacheKey);
      generations.set(cacheKey, generation);
      if (generations.size > 64) {
        for (const oldKey of generations.keys()) {
          if (!inflight.has(oldKey)) {
            generations.delete(oldKey);
            if (generations.size <= 64) break;
          }
        }
      }
      const controller = new AbortController();
      const promise = (async () => {
        let fetched;
        if (category === "industry") fetched = await fetchIndustry(controller.signal, forceRefresh);
        else if (category === "concept") fetched = await fetchConcept(sort, controller.signal, forceRefresh);
        else if (category === "region") fetched = await fetchRegion(controller.signal, forceRefresh);
        else if (category === "style") fetched = await fetchStyle(controller.signal);
        else if (category === "stock") fetched = await fetchStock(sort, market, controller.signal, forceRefresh);
        else fetched = await fetchIndex(sort, controller.signal);

        const entry = {
          at: now(),
          fetchedAt: new Date(now()).toISOString(),
          source: fetched.source,
          items: fetched.items,
          summary: summarizeHotBoard(fetched.items, {
            complete: fetched.complete,
            limitUpTotal: fetched.limitUpTotal ?? null
          })
        };
        if (!controller.signal.aborted && generations.get(cacheKey) === generation) {
          cache.delete(cacheKey);
          cache.set(cacheKey, entry);
          if (cache.size > 32) cache.delete(cache.keys().next().value);
        }
        return entry;
      })().finally(() => {
        if (inflight.get(cacheKey)?.generation === generation) {
          inflight.delete(cacheKey);
        }
      });
      flight = { promise, controller, waiters: 0, generation, startedAt: now() };
      inflight.set(cacheKey, flight);
    }

    flight.waiters += 1;
    let released = false;
    const release = (abortIfEmpty) => {
      if (released) return;
      released = true;
      flight.waiters -= 1;
      if (abortIfEmpty && flight.waiters <= 0) {
        flight.controller.abort();
      }
    };

    try {
      const entry = await attachSignal(flight.promise, signal, () => release(true));
      release(false);
      return formatResponse(category, sort, entry, filterOpts);
    } catch (error) {
      release(false);
      if (signal?.aborted) throw error;
      if (cached && now() - cached.at <= 30 * 60_000) return formatResponse(category, sort, cached, filterOpts);
      throw error;
    }
  }

  return {
    load,
    clearCache: () => {
      cache.clear();
      limitUpCache = null;
      limitUpInflight = null;
      limitUpGeneration += 1;
    }
  };
}

module.exports = {
  CATEGORIES,
  SORTS,
  MARKETS,
  STYLE_BROAD_INDICES,
  STYLE_THS_BOARDS,
  FALLBACK_INDICES,
  normalizeCategory,
  normalizeSort,
  normalizeMarket,
  matchesMarket,
  isStStockName,
  normalizeBoardMatchName,
  parseThsBoardTable,
  parseThsFundFlowBoardTable,
  parseThsStockFundFlowTable,
  parseChineseMoney,
  parseThsIndexTable,
  parseTencentBoardRank,
  parseTencentStockRank,
  parseThsLimitUpPool,
  parseTencentStyleQuotes,
  parseTencentIndexMetrics,
  parseThsStyleRealhead,
  sortHotBoardItems,
  summarizeHotBoard,
  createHotSectorBoards
};
