"use strict";

/**
 * 全球市场与外围资讯（AI 问股「global_markets / global_news」工具的数据来源）。
 *
 * - 行情：东方财富全球指数批量接口，一次取隔夜美股、亚太、欧洲、A50 期指、美股期货、汇率、美元指数、
 *   美债收益率与商品；每条带接口时间戳，便于判断是隔夜收盘还是盘中。
 * - 资讯：东方财富 7×24 与财联社电报，按关键词挑出外围市场、海外央行与宏观、外媒与机构观点、大宗商品四类。
 *   彭博、路透等外媒原文多为付费内容，这里只能收录国内快讯对其报道的转述，标题里会写明来源。
 *
 * 所有网络请求由调用方注入的 fetchJson 完成（复用 http-client 的超时、字节上限和熔断）。
 * 缺失的数字保持 null，绝不当成 0。
 */

const { attachFlightSubscriber } = require("./shared-flight.cjs");
const { beijingDate, beijingShortTime } = require("./market-time-rules.cjs");

const EAST_ULIST = "https://push2.eastmoney.com/api/qt/ulist.np/get";
const FAST_NEWS_URL = "https://np-weblist.eastmoney.com/comm/web/getFastNewsList";
const CLS_TELEGRAPH_URL = "https://www.cls.cn/api/cache";
const QUOTE_CACHE_MS = 60_000;
const NEWS_CACHE_MS = 120_000;
const EAST_COOLDOWN_MS = 5 * 60_000;

/** 分组与证券代码（secid）。顺序就是展示与喂给模型的顺序。fallback 为东方财富断连时的腾讯/新浪备用代码。 */
const GLOBAL_INSTRUMENTS = Object.freeze([
  { group: "美股", secid: "100.DJIA", name: "道琼斯", fallback: { src: "tencent", sym: "usDJI" } },
  { group: "美股", secid: "100.SPX", name: "标普500", fallback: { src: "tencent", sym: "usINX" } },
  { group: "美股", secid: "100.NDX", name: "纳斯达克", fallback: { src: "tencent", sym: "usIXIC" } },
  { group: "美股", secid: "107.KWEB", name: "中概互联网ETF(KWEB)", fallback: { src: "tencent", sym: "usKWEB" } },
  { group: "美股期货", secid: "103.ES00Y", name: "标普期货", fallback: { src: "sina", sym: "hf_ES", kind: "hf" } },
  { group: "美股期货", secid: "103.NQ00Y", name: "纳指期货", fallback: { src: "sina", sym: "hf_NQ", kind: "hf" } },
  { group: "亚太", secid: "100.N225", name: "日经225", fallback: { src: "sina", sym: "b_NKY", kind: "b" } },
  { group: "亚太", secid: "100.KS11", name: "韩国KOSPI", fallback: { src: "sina", sym: "b_KOSPI", kind: "b" } },
  { group: "亚太", secid: "100.HSI", name: "恒生指数", fallback: { src: "tencent", sym: "hkHSI" } },
  { group: "亚太", secid: "124.HSTECH", name: "恒生科技", fallback: { src: "tencent", sym: "hkHSTECH" } },
  { group: "亚太", secid: "100.TWII", name: "台湾加权", fallback: { src: "yahoo", sym: "^TWII" } },
  { group: "亚太", secid: "100.STI", name: "新加坡海峡时报", fallback: { src: "sina", sym: "b_FSSTI", kind: "b" } },
  { group: "亚太", secid: "100.SENSEX", name: "印度SENSEX", fallback: { src: "sina", sym: "b_SENSEX", kind: "b" } },
  { group: "欧洲", secid: "100.GDAXI", name: "德国DAX", fallback: { src: "sina", sym: "b_DAX", kind: "b" } },
  { group: "欧洲", secid: "100.FTSE", name: "英国富时100", fallback: { src: "sina", sym: "b_UKX", kind: "b" } },
  { group: "欧洲", secid: "100.FCHI", name: "法国CAC40", fallback: { src: "sina", sym: "b_CAC", kind: "b" } },
  { group: "A50", secid: "104.CN00Y", name: "富时A50期指", fallback: { src: "sina", sym: "hf_CHA50CFD", kind: "hf" } },
  { group: "汇率利率", secid: "133.USDCNH", name: "美元兑离岸人民币", fallback: { src: "sina", sym: "fx_susdcnh", kind: "fx" } },
  { group: "汇率利率", secid: "100.UDI", name: "美元指数", fallback: { src: "sina", sym: "DINIW", kind: "fx" } },
  { group: "汇率利率", secid: "171.US10Y", name: "美国10年期国债收益率", fallback: { src: "yahoo", sym: "^TNX" } },
  { group: "商品", secid: "101.GC00Y", name: "COMEX黄金", fallback: { src: "sina", sym: "hf_GC", kind: "hf" } },
  { group: "商品", secid: "101.SI00Y", name: "COMEX白银", fallback: { src: "sina", sym: "hf_SI", kind: "hf" } },
  { group: "商品", secid: "102.CL00Y", name: "NYMEX原油", fallback: { src: "sina", sym: "hf_CL", kind: "hf" } }
]);

const { num } = require("./num-utils.cjs");

/** 接口时间戳（秒）→ 北京时间 "MM-DD HH:mm"。 */
function shanghaiStamp(seconds) {
  const s = num(seconds);
  if (s === null || s <= 0) return "";
  return beijingShortTime(s * 1000);
}

function normalizeQuote(raw, instrument) {
  const rawLatest = num(raw?.f2);
  const latest = rawLatest !== null && rawLatest > 0 ? rawLatest : null;
  const changePct = num(raw?.f3);
  return {
    group: instrument.group,
    name: instrument.name,
    code: String(raw?.f12 || instrument.secid.split(".")[1]),
    latest,
    changePct,
    change: num(raw?.f4),
    open: num(raw?.f17),
    preClose: num(raw?.f18),
    time: shanghaiStamp(raw?.f124)
  };
}

const signedPct = value => value === null ? "--" : `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;

const emptyQuote = instrument => ({ group: instrument.group, name: instrument.name, code: instrument.secid.split(".")[1], latest: null, changePct: null, change: null, open: null, preClose: null, time: "" });

/** "2026-12-01 16:50:31" / "2026/12/02 11:59:59" / ("2026-12-02","12:50:45") → "MM-DD HH:mm"。 */
function stampFromParts(date, time = "") {
  const d = String(date || "").replace(/\//g, "-").trim();
  const m = `${d} ${String(time || "").trim()}`.match(/(\d{4})-(\d{2})-(\d{2})[ T]+(\d{1,2}):(\d{2})/);
  return m ? `${m[2]}-${m[3]} ${m[4].padStart(2, "0")}:${m[5]}` : "";
}

/** 由最新价与昨收补出涨跌与涨跌幅；任一缺失保持 null。 */
function withChange(base, latest, preClose) {
  const valid = latest !== null && latest > 0;
  const pre = preClose !== null && preClose > 0 ? preClose : null;
  return {
    ...base,
    latest: valid ? latest : null,
    preClose: pre,
    change: valid && pre ? Math.round((latest - pre) * 10000) / 10000 : null,
    changePct: valid && pre ? Math.round(((latest - pre) / pre) * 10000) / 100 : null
  };
}

/** 腾讯 qt.gtimg.cn 文本 → { sym: fields[] }。 */
function parseTencentText(text) {
  const out = new Map();
  for (const line of String(text || "").split(";")) {
    const match = line.trim().match(/^v_([A-Za-z0-9_$.]+)="([^"]*)"/);
    if (match && match[2]) out.set(match[1], match[2].split("~"));
  }
  return out;
}

/** 新浪 hq.sinajs.cn 文本 → { sym: fields[] }。 */
function parseSinaText(text) {
  const out = new Map();
  for (const line of String(text || "").split("\n")) {
    const match = line.trim().match(/^var hq_str_([A-Za-z0-9_$.]+)="([^"]*)"/);
    if (match && match[2]) out.set(match[1], match[2].split(","));
  }
  return out;
}

/** Yahoo Finance chart 接口 meta → 行情（只用于东方财富、腾讯、新浪都没有可靠数据的台湾加权与美债收益率）。 */
function yahooQuote(base, json) {
  const meta = json?.chart?.result?.[0]?.meta;
  if (!meta) return base;
  const latest = num(meta.regularMarketPrice);
  const preClose = num(meta.chartPreviousClose ?? meta.previousClose);
  const at = num(meta.regularMarketTime);
  return { ...withChange(base, latest, preClose), time: at ? beijingShortTime(at * 1000) : "" };
}

function fallbackQuote(instrument, tencent, sina, yahoo = new Map()) {
  const base = emptyQuote(instrument);
  const spec = instrument.fallback;
  if (!spec) return base;
  if (spec.src === "yahoo") return yahooQuote(base, yahoo.get(spec.sym));
  if (spec.src === "tencent") {
    const p = tencent.get(spec.sym);
    if (!p) return base;
    const q = withChange(base, num(p[3]), num(p[4]));
    const pct = num(p[32]);
    return { ...q, open: num(p[5]), changePct: q.latest !== null && pct !== null ? pct : q.changePct, time: stampFromParts(p[30]) };
  }
  const p = sina.get(spec.sym);
  if (!p) return base;
  if (spec.kind === "b") {
    const latest = num(p[1]);
    const change = num(p[2]);
    const pct = num(p[3]);
    if (latest === null || latest <= 0) return base;
    return { ...base, latest, change, changePct: pct, preClose: change !== null ? Math.round((latest - change) * 10000) / 10000 : null, time: stampFromParts(p[6], p[7]) };
  }
  if (spec.kind === "hf") {
    return { ...withChange(base, num(p[0]), num(p[7])), open: num(p[8]), time: stampFromParts(p[12], p[6]) };
  }
  if (spec.kind === "fx") {
    const today = beijingDate();
    return { ...withChange(base, num(p[1]), num(p[3])), open: num(p[5]), time: stampFromParts(/^\d{4}-\d{2}-\d{2}$/.test(String(p[10] || "")) ? p[10] : today, p[0]) };
  }
  return base;
}

/** 一句话概括外围：美股、亚太、A50、人民币各给一个方向。 */
function summarizeGlobal(quotes) {
  const pick = name => quotes.find(item => item.name === name);
  const parts = [];
  const us = ["道琼斯", "标普500", "纳斯达克"].map(pick).filter(item => item && item.changePct !== null);
  if (us.length) parts.push(`美股 ${us.map(item => `${item.name}${signedPct(item.changePct)}`).join("、")}`);
  const asia = ["日经225", "韩国KOSPI", "恒生指数"].map(pick).filter(item => item && item.changePct !== null);
  if (asia.length) parts.push(`亚太 ${asia.map(item => `${item.name}${signedPct(item.changePct)}`).join("、")}`);
  const a50 = pick("富时A50期指");
  if (a50?.changePct !== null && a50) parts.push(`A50期指${signedPct(a50.changePct)}`);
  const cnh = pick("美元兑离岸人民币");
  if (cnh?.latest !== null && cnh) {
    const dir = cnh.changePct === null ? "" : `（${cnh.changePct > 0 ? "人民币走弱" : cnh.changePct < 0 ? "人民币走强" : "持平"}）`;
    parts.push(`离岸人民币 ${cnh.latest}${dir}`);
  }
  return parts.join("；");
}

/** 资讯分类关键词。命中多个类别时取第一个。 */
const NEWS_CATEGORIES = Object.freeze([
  { id: "foreignView", label: "外媒与机构观点", re: /彭博|路透|华尔街日报|金融时报|日经新闻|CNBC|高盛|摩根士丹利|大摩|摩根大通|小摩|瑞银|花旗|野村|汇丰|贝莱德|桥水|外资|北向|海外机构|国际投行|全球基金/ },
  { id: "overseasMarket", label: "外围市场", re: /美股|道指|道琼斯|纳指|纳斯达克|标普|中概股|日经|东证|韩国|KOSPI|韩股|恒指|恒生|港股|台股|欧股|欧洲股市|德国DAX|富时|A50|美股期货/ },
  { id: "macroPolicy", label: "海外央行与宏观", re: /美联储|鲍威尔|降息|加息|非农|CPI|PCE|美债|收益率|日本央行|日银|欧洲央行|英国央行|美元指数|离岸人民币|人民币汇率|日元|韩元|关税|贸易谈判|地缘/ },
  { id: "commodity", label: "大宗商品", re: /原油|布伦特|WTI|黄金|白银|铜价|伦铜|天然气|OPEC/ }
]);
/** A 股研判：标题或正文同时提到 A股/大盘 与机构、外媒或券商的看法。 */
const A_SHARE_VIEW_RE = /(A股|大盘|沪指|上证|中国股市|中国股票|中国资产|人民币资产).{0,40}(看好|看多|看空|展望|研判|策略|配置|低估|高估|上调|下调|目标位|预计|认为|风险偏好|修复|机会|乐观|谨慎|风险回报)|(看好|看多|看空|展望|研判|策略|上调|下调|风险偏好|修复|乐观|谨慎|风险回报).{0,40}(A股|中国股市|中国股票|中国资产)/;

function newsCategory(text) {
  for (const category of NEWS_CATEGORIES) if (category.re.test(text)) return category;
  return null;
}

function normalizeFast(item) {
  const title = String(item?.title || "").trim();
  const summary = String(item?.summary || "").replace(/^【[^】]+】/, "").trim();
  const published = String(item?.showTime || "");
  const ms = Date.parse(published.replace(" ", "T") + "+08:00");
  return { title, summary, publishedAt: Number.isFinite(ms) ? new Date(ms).toISOString() : "", source: "东方财富7×24", id: `fast:${item?.code || title}` };
}

function normalizeCls(item) {
  const brief = String(item?.brief || item?.content || "");
  const title = String(item?.title || brief.replace(/^【([^】]+)】.*$/s, "$1").slice(0, 80)).trim();
  const summary = String(item?.content || brief).replace(/^【[^】]+】/, "").trim();
  const ctime = num(item?.ctime);
  return { title, summary, publishedAt: ctime ? new Date(ctime * 1000).toISOString() : "", source: "财联社电报", id: `cls:${item?.id || title}` };
}

const normTitle = value => String(value || "").replace(/[\s【】「」“”"'，,。.!！？?：:]/g, "").slice(0, 40);

/**
 * 从快讯里挑出外围相关条目并分类。纯函数，便于测试。
 * @param {Array<{title:string, summary:string, publishedAt:string, source:string}>} items
 * @param {{ nowMs?: number, hours?: number, limit?: number }} options
 */
function selectGlobalNews(items, { nowMs = Date.now(), hours = 18, limit = 30 } = {}) {
  const since = nowMs - Math.max(1, hours) * 3600_000;
  const seen = new Set();
  const picked = [];
  for (const item of Array.isArray(items) ? items : []) {
    const ms = Date.parse(item?.publishedAt || "");
    if (!Number.isFinite(ms) || ms < since || ms > nowMs + 5 * 60_000) continue;
    const text = `${item.title || ""} ${item.summary || ""}`;
    const category = A_SHARE_VIEW_RE.test(text) && /彭博|路透|高盛|摩根|瑞银|花旗|野村|外资|中金|中信|华泰|国泰君安|招商证券|广发|兴业|申万|海通|券商|机构|基金|研报/.test(text)
      ? { id: "aShareView", label: "对A股的研判" }
      : newsCategory(text);
    if (!category) continue;
    const key = normTitle(item.title || item.summary);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    picked.push({ ...item, category: category.id, categoryLabel: category.label, ms });
  }
  picked.sort((left, right) => right.ms - left.ms);
  const limited = picked.slice(0, Math.max(1, limit));
  const byCategory = {};
  for (const item of limited) byCategory[item.category] = (byCategory[item.category] || 0) + 1;
  return {
    items: limited.map(({ ms, ...rest }) => ({ ...rest, time: beijingShortTime(ms) })),
    byCategory,
    windowHours: Math.max(1, hours)
  };
}

function createGlobalMarket({ fetchJson, fetchText = null, now = () => Date.now() } = {}) {
  if (typeof fetchJson !== "function") throw new TypeError("fetchJson is required");
  let quoteCache = null;
  let quotePending = null;
  let quoteGeneration = 0;
  let eastmoneyDownUntil = 0;
  let newsCache = null;
  let newsPending = null;
  let newsGeneration = 0;

  async function fetchYahoo(symbols, signal) {
    const out = new Map();
    await Promise.all(symbols.map(async sym => {
      try {
        const json = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1d`, { signal }, 6000);
        out.set(sym, json);
      } catch {
        signal?.throwIfAborted?.();
      }
    }));
    return out;
  }

  async function fetchFallbackQuotes(signal) {
    if (typeof fetchText !== "function") return null;
    const withFallback = GLOBAL_INSTRUMENTS.filter(item => item.fallback);
    const tencentSyms = withFallback.filter(item => item.fallback.src === "tencent").map(item => item.fallback.sym);
    const sinaSyms = withFallback.filter(item => item.fallback.src === "sina").map(item => item.fallback.sym);
    const yahooSyms = withFallback.filter(item => item.fallback.src === "yahoo").map(item => item.fallback.sym);
    const [tencentText, sinaText, yahoo] = await Promise.all([
      tencentSyms.length ? fetchText(`https://qt.gtimg.cn/q=${tencentSyms.join(",")}`, { signal }, 6000, "gb18030").catch(() => { signal?.throwIfAborted?.(); return ""; }) : "",
      sinaSyms.length ? fetchText(`https://hq.sinajs.cn/list=${sinaSyms.join(",")}`, { signal, headers: { Referer: "https://finance.sina.com.cn/" } }, 6000, "gb18030").catch(() => { signal?.throwIfAborted?.(); return ""; }) : "",
      yahooSyms.length ? fetchYahoo(yahooSyms, signal) : new Map()
    ]);
    signal?.throwIfAborted?.();
    const tencent = parseTencentText(tencentText);
    const sina = parseSinaText(sinaText);
    const quotes = GLOBAL_INSTRUMENTS.map(instrument => fallbackQuote(instrument, tencent, sina, yahoo));
    return quotes.some(item => item.latest !== null) ? quotes : null;
  }

  async function fetchQuotes(signal, { skipEastmoney = false } = {}) {
    const url = `${EAST_ULIST}?fltt=2&invt=2&fields=f2,f3,f4,f12,f13,f14,f17,f18,f124&secids=${GLOBAL_INSTRUMENTS.map(item => item.secid).join(",")}`;
    let quotes = null;
    let source = "东方财富全球指数";
    if (skipEastmoney && typeof fetchText === "function") {
      const fallback = await fetchFallbackQuotes(signal).catch(() => { signal?.throwIfAborted?.(); return null; });
      if (fallback) { quotes = fallback; source = "腾讯/新浪全球行情（备用通道）"; }
    }
    if (!quotes) {
      try {
        const json = await fetchJson(url, { signal, headers: { Referer: "https://quote.eastmoney.com/" } }, 10000);
        const rows = Array.isArray(json?.data?.diff) ? json.data.diff : [];
        const bySecid = new Map(rows.map(row => [`${row?.f13}.${row?.f12}`, row]));
        quotes = GLOBAL_INSTRUMENTS.map(instrument => {
          const row = bySecid.get(instrument.secid);
          return row ? normalizeQuote(row, instrument) : emptyQuote(instrument);
        });
        if (quotes.some(item => item.latest !== null)) eastmoneyDownUntil = 0;
      } catch (error) {
        signal?.throwIfAborted?.();
        const fallback = await fetchFallbackQuotes(signal);
        if (!fallback) throw error;
        eastmoneyDownUntil = now() + EAST_COOLDOWN_MS;
        quotes = fallback;
        source = "腾讯/新浪全球行情（备用通道）";
      }
      if (!quotes.some(item => item.latest !== null)) {
        const fallback = await fetchFallbackQuotes(signal).catch(() => { signal?.throwIfAborted?.(); return null; });
        if (fallback) { eastmoneyDownUntil = now() + EAST_COOLDOWN_MS; quotes = fallback; source = "腾讯/新浪全球行情（备用通道）"; }
      }
    }
    source = quotes.some((item, i) => item.latest !== null && GLOBAL_INSTRUMENTS[i].fallback?.src === "yahoo" && source.includes("备用"))
      ? "腾讯/新浪/Yahoo 全球行情（备用通道）" : source;
    const missing = quotes.filter(item => item.latest === null).map(item => item.name);
    return {
      fetchedAt: new Date(now()).toISOString(),
      summary: summarizeGlobal(quotes),
      quotes,
      source,
      ...(missing.length ? { missing } : {}),
      note: "美股、欧股为最近一个交易日收盘或盘中价；亚太在北京时间上午为当日盘中。time 是接口给出的最近成交时间（北京时间）。"
    };
  }

  async function loadMarkets({ forceRefresh = false, signal } = {}) {
    signal?.throwIfAborted?.();
    if (!forceRefresh && quoteCache && quoteCache.expiresAt > now()) return quoteCache.value;
    if (!forceRefresh && quotePending && !quotePending.controller.signal.aborted) {
      return attachFlightSubscriber(quotePending, signal, {
        onEmpty: current => { if (quotePending === current) quotePending = null; }
      });
    }
    const generation = ++quoteGeneration;
    const skipEastmoney = !forceRefresh && eastmoneyDownUntil > now();
    const controller = new AbortController();
    const flightObj = { controller, subscribers: new Set(), promise: null };
    const promise = fetchQuotes(controller.signal, { skipEastmoney }).then(value => {
      if (generation === quoteGeneration && !controller.signal.aborted && value.quotes.some(item => item.latest !== null)) {
        quoteCache = { value, expiresAt: now() + QUOTE_CACHE_MS };
      }
      return value;
    }).finally(() => {
      if (quotePending === flightObj) quotePending = null;
    });
    promise.catch(() => {});
    flightObj.promise = promise;
    quotePending = flightObj;
    return attachFlightSubscriber(flightObj, signal, {
      onEmpty: current => { if (quotePending === current) quotePending = null; }
    });
  }

  async function fetchNewsRaw(signal) {
    const fast = async (sortEnd = "") => {
      const url = `${FAST_NEWS_URL}?client=web&biz=web_724&fastColumn=102&sortEnd=${encodeURIComponent(sortEnd)}&pageSize=200&req_trace=${now()}`;
      const json = await fetchJson(url, { signal, headers: { Referer: "https://kuaixun.eastmoney.com/" } }, 8000);
      const rows = Array.isArray(json?.data?.fastNewsList) ? json.data.fastNewsList : [];
      return { rows: rows.map(normalizeFast), sortEnd: String(json?.data?.sortEnd || "") };
    };
    const cls = async () => {
      const url = `${CLS_TELEGRAPH_URL}?rn=100&lastTime=${Math.floor(now() / 1000)}&name=telegraph`;
      const json = await fetchJson(url, { signal, headers: { Referer: "https://www.cls.cn/telegraph" } }, 8000);
      return Array.isArray(json?.data?.roll_data) ? json.data.roll_data.map(normalizeCls) : [];
    };
    const [firstFast, clsRows] = await Promise.allSettled([fast(), cls()]);
    signal?.throwIfAborted?.();
    const items = [];
    const failed = [];
    if (firstFast.status === "fulfilled") {
      items.push(...firstFast.value.rows);
      // 第二页把时间窗口往前延到隔夜：美股收盘（北京时间早上 4–5 点）前后的快讯也能收到。
      if (firstFast.value.sortEnd) {
        try {
          items.push(...(await fast(firstFast.value.sortEnd)).rows);
        } catch (error) {
          signal?.throwIfAborted?.();
          if (error?.name === "AbortError") throw error;
          failed.push("东方财富7×24（第二页）");
        }
      }
    } else {
      if (firstFast.reason?.name === "AbortError") throw firstFast.reason;
      failed.push("东方财富7×24");
    }
    if (clsRows.status === "fulfilled") items.push(...clsRows.value);
    else {
      if (clsRows.reason?.name === "AbortError") throw clsRows.reason;
      failed.push("财联社电报");
    }
    signal?.throwIfAborted?.();
    if (!items.length) throw new Error("外围资讯暂时没取到（东方财富 7×24 与财联社电报均失败）");
    return { items, failed };
  }

  async function loadNews({ forceRefresh = false, signal, hours = 18, limit = 30 } = {}) {
    signal?.throwIfAborted?.();
    let raw;
    if (!forceRefresh && newsCache && newsCache.expiresAt > now()) raw = newsCache.value;
    else if (!forceRefresh && newsPending && !newsPending.controller.signal.aborted) {
      raw = await attachFlightSubscriber(newsPending, signal, {
        onEmpty: current => { if (newsPending === current) newsPending = null; }
      });
    } else {
      const generation = ++newsGeneration;
      const controller = new AbortController();
      const flightObj = { controller, subscribers: new Set(), promise: null };
      const promise = fetchNewsRaw(controller.signal).then(value => {
        if (generation === newsGeneration && !controller.signal.aborted) {
          newsCache = { value, expiresAt: now() + NEWS_CACHE_MS };
        }
        return value;
      }).finally(() => {
        if (newsPending === flightObj) newsPending = null;
      });
      promise.catch(() => {});
      flightObj.promise = promise;
      newsPending = flightObj;
      raw = await attachFlightSubscriber(flightObj, signal, {
        onEmpty: current => { if (newsPending === current) newsPending = null; }
      });
    }
    const selected = selectGlobalNews(raw.items, { nowMs: now(), hours, limit });
    return {
      fetchedAt: new Date(now()).toISOString(),
      ...selected,
      sources: ["东方财富7×24", "财联社电报"],
      ...(raw.failed.length ? { failedSources: raw.failed } : {}),
      note: "彭博、路透、华尔街日报等外媒原文多为付费内容，这里只收录国内快讯对其报道的转述；没有出现的外媒观点不代表没有。"
    };
  }

  return {
    loadMarkets,
    loadNews,
    clearCache: () => {
      quoteCache = null;
      quotePending = null;
      quoteGeneration += 1;
      eastmoneyDownUntil = 0;
      newsCache = null;
      newsPending = null;
      newsGeneration += 1;
    }
  };
}

module.exports = { createGlobalMarket, selectGlobalNews, summarizeGlobal, normalizeQuote, GLOBAL_INSTRUMENTS };
