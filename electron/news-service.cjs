const { shanghaiDateTime } = require("./market-time-rules.cjs");
const THS_BASE = "https://quantapi.51ifind.com/api/v1";
const FAST_NEWS_URL = "https://np-weblist.eastmoney.com/comm/web/getFastNewsList";
const ANNOUNCEMENT_URL = "https://np-anotice-stock.eastmoney.com/api/security/ann";
const CLS_TELEGRAPH_URL = "https://www.cls.cn/api/cache";
const { fetchJsonWithPolicy } = require("./http-client.cjs");
const newsController = new AbortController();
const newsRequests = new Set();
const { createServiceRuntime } = require("./service-runtime.cjs");
const { producerContext } = require("./service-context.cjs");
const newsRuntime = createServiceRuntime({ controller: newsController, cacheJobOptions: { maxActive: 8, maxQueued: 0 } });
const {
  thsProviderError,
  withThsAccessToken
} = require("./ths-token-manager.cjs");

const sourceCaches = {
  fast: { value: null, expiresAt: 0, fetchedAt: "", key: "" },
  cls: { value: null, expiresAt: 0, fetchedAt: "", key: "" },
  announcement: { value: null, expiresAt: 0, fetchedAt: "", key: "" },
  ths: { value: null, expiresAt: 0, fetchedAt: "", key: "" }
};
const { BoundedCache, credentialFingerprint } = require("./bounded-cache.cjs");
const sourceWork = new BoundedCache({ maxEntries: 8, maxBytes: 8 * 1024 * 1024, now: () => Date.now() });
const firstSeen = new BoundedCache({ maxEntries: 5000, maxBytes: 512 * 1024, now: () => Date.now() });
let cacheGeneration = 0;

const SECTOR_TERMS = {
  CPO: ["cpo", "光模块", "光通信", "800g", "1.6t", "硅光"],
  算力: ["算力", "智算", "数据中心", "服务器", "gpu", "ai芯片", "超节点"],
  机器人: ["机器人", "具身智能", "减速器", "灵巧手", "人形"],
  半导体: ["半导体", "芯片", "晶圆", "光刻", "存储"],
  液冷: ["液冷", "冷却液", "散热", "cdu"],
  脑机接口: ["脑机接口", "神经接口", "意图解码"],
  低空经济: ["低空经济", "无人机", "eVTOL", "通航"],
  新能源车: ["新能源汽车", "新能源车", "智能驾驶", "自动驾驶"],
  电池: ["电池", "锂电", "固态电池", "储能"],
  军工: ["军工", "航天", "航空发动机", "卫星"],
  医药: ["创新药", "医药", "医疗器械", "临床试验"],
  消费电子: ["消费电子", "手机", "折叠屏", "可穿戴"],
  并购重组: ["并购", "重组", "收购", "资产注入"]
};

const POSITIVE_TERMS = [
  "中标", "订单", "预增", "增持", "回购", "获批", "签订", "突破", "扩产",
  "涨价", "扭亏", "合作", "投产", "超预期", "创新高", "首次覆盖"
];
const NEGATIVE_TERMS = [
  "减持", "问询", "立案", "处罚", "亏损", "风险提示", "终止", "下修",
  "退市", "违规", "冻结", "诉讼", "暴跌", "澄清", "不及预期"
];
const MATERIAL_TERMS = [
  "业绩", "中标", "订单", "并购", "重组", "回购", "增持", "减持", "立案",
  "处罚", "政策", "国务院", "证监会", "工信部", "发改委", "获批", "涨价"
];

async function fetchJson(url, options = {}, timeoutMs = 12000) {
  const signal = newsRuntime.signal(options.signal);
  signal.throwIfAborted();
  const method = String(options?.method || "GET").toUpperCase();
  const request = newsRuntime.track(() => fetchJsonWithPolicy(url, { ...options, signal }, {
    timeoutMs,
    retries: method === "GET" || method === "HEAD" ? 1 : 0,
    minimumGapMs: /eastmoney\.com/i.test(String(url)) ? 160 : 80,
    headers: {
      "User-Agent": "Mozilla/5.0 AStockRadar/0.9"
    }
  }));
  const owned = request.drained || request;
  newsRequests.add(owned);
  owned.then(() => newsRequests.delete(owned), () => newsRequests.delete(owned));
  return request;
}

function normalizeTitle(value = "") {
  return String(value)
    .replace(/[【】[\]（）()：:\s]/g, "")
    .replace(/关于|公告|股份有限公司/g, "")
    .toLowerCase();
}

function parseTime(value) {
  let normalized = String(value || "").trim().replace(/:(\d{3})$/, ".$1");
  if (!normalized) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    normalized = `${normalized}T00:00:00+08:00`;
  } else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(normalized)) {
    normalized = `${normalized.replace(" ", "T")}+08:00`;
  }
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseTimeMs(value) {
  const parsed = parseTime(value);
  return parsed ? parsed.getTime() : null;
}

function ageMinutes(value) {
  const ms = parseTimeMs(value);
  return ms === null ? undefined : Math.max(0, Math.round((Date.now() - ms) / 60000));
}

function freshnessFields(publishedAt, isAnnouncement = false) {
  const minutes = ageMinutes(publishedAt);
  if (minutes === undefined) {
    return {
      freshnessScore: isAnnouncement ? 35 : 30,
      ageMinutes: undefined,
      isOld: true
    };
  }
  const freshnessScore = isAnnouncement
    ? (minutes <= 30 ? 100 : minutes <= 180 ? 90 : minutes <= 720 ? 75 : minutes <= 1440 ? 60 : 35)
    : (minutes <= 10 ? 100 : minutes <= 30 ? 90 : minutes <= 120 ? 75 : minutes <= 720 ? 55 : 30);
  return {
    freshnessScore,
    ageMinutes: minutes,
    isOld: minutes > (isAnnouncement ? 2880 : 1440)
  };
}

function secidForNewsCode(code, rawHint = "") {
  if (!/^\d{6}$/.test(code)) return "";
  if (/\.SH$/i.test(rawHint) || /^sh/i.test(rawHint)) return `1.${code}`;
  if (/\.(?:SZ|BJ)$/i.test(rawHint) || /^(?:sz|bj)/i.test(rawHint)) return `0.${code}`;
  return `${/^(?:5|6|900|11[0138])/.test(code) ? 1 : 0}.${code}`;
}

function refreshFreshnessFields(item) {
  return {
    ...item,
    ...freshnessFields(item.publishedAt, item.type === "announcement")
  };
}

function matchTerms(text, terms) {
  const normalized = String(text || "").toLowerCase();
  return terms.filter((term) => normalized.includes(term.toLowerCase()));
}

function relatedSectorsFor(text, stockList = []) {
  const sectors = [];
  for (const [sector, terms] of Object.entries(SECTOR_TERMS)) {
    if (matchTerms(text, terms).length) sectors.push(sector);
  }
  for (const code of stockList) {
    if (String(code).startsWith("90.BK")) sectors.push(String(code).slice(3));
  }
  return [...new Set(sectors)];
}

function classifyEvent(title, summary, sourceLevel) {
  const text = `${title} ${summary}`;
  const positiveHits = matchTerms(text, POSITIVE_TERMS);
  const negativeHits = matchTerms(text, NEGATIVE_TERMS);
  const materialHits = matchTerms(text, MATERIAL_TERMS);
  const direction =
    positiveHits.length && negativeHits.length ? "mixed" :
      negativeHits.length ? "negative" :
        positiveHits.length ? "positive" : "neutral";
  const riskSeverity =
    negativeHits.some((term) => ["立案", "处罚", "退市", "违规", "冻结"].includes(term)) ? 3 :
      negativeHits.length >= 2 ? 2 :
        negativeHits.length ? 1 : 0;
  const importanceScore = Math.max(
    20,
    Math.min(100, 38 + materialHits.length * 12 + Math.max(positiveHits.length, negativeHits.length) * 8)
  );
  const credibilityScore = sourceLevel === "A" ? 96 : sourceLevel === "B" ? 76 : 55;
  return {
    direction,
    riskSeverity,
    importanceScore,
    credibilityScore,
    reasons: [
      materialHits.length ? `命中重要事件：${materialHits.slice(0, 3).join("、")}` : "未命中重大事件词",
      positiveHits.length ? `正向词：${positiveHits.slice(0, 3).join("、")}` : "",
      negativeHits.length ? `风险词：${negativeHits.slice(0, 3).join("、")}` : ""
    ].filter(Boolean)
  };
}

function eventTypeFor(text, sourceType) {
  if (sourceType === "announcement") {
    if (/业绩|预增|预亏|年报|季报/.test(text)) return "业绩";
    if (/回购|增持|减持|权益变动/.test(text)) return "股东行为";
    if (/并购|重组|收购|资产/.test(text)) return "并购重组";
    if (/问询|立案|处罚|风险/.test(text)) return "监管风险";
    if (/中标|订单|合同/.test(text)) return "经营订单";
    return "公司公告";
  }
  if (/国务院|证监会|工信部|发改委|政策/.test(text)) return "政策";
  if (/涨|跌|指数|期货|汇率/.test(text)) return "市场";
  if (/产业|技术|产品|发布/.test(text)) return "产业";
  return "快讯";
}

function horizonFor(type) {
  if (["政策", "并购重组", "经营订单"].includes(type)) return "1–10日";
  if (["市场", "快讯"].includes(type)) return "盘中–1日";
  if (["业绩", "股东行为", "监管风险"].includes(type)) return "1–5日";
  return "1–3日";
}

function rememberFirstSeen(id) {
  const cached = firstSeen.get(id);
  if (cached) return cached.value;
  const value = new Date().toISOString();
  firstSeen.set(id, { value, expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
  return value;
}

function normalizeFastNews(item) {
  const id = `east-fast-${item.code || item.realSort}`;
  const title = String(item.title || item.summary || "财经快讯");
  const summary = String(item.summary || "");
  const stockList = Array.isArray(item.stockList) ? item.stockList.map(String) : [];
  const relatedStocks = stockList
    .filter((code) => /^[01]\.\d{6}$/.test(code))
    .map((code) => ({ code: code.split(".")[1], name: "", secid: code }));
  const classification = classifyEvent(title, summary, "B");
  const type = eventTypeFor(`${title} ${summary}`, "flash");
  const publishedAt = String(item.showTime || "");
  return {
    id,
    dedupeKey: `fast:${item.code || normalizeTitle(title)}`,
    type: "flash",
    eventType: type,
    title,
    summary,
    source: "东方财富7×24",
    sourceLevel: "B",
    sourceUrl: item.code ? `https://finance.eastmoney.com/a/${item.code}.html` : "https://kuaixun.eastmoney.com/",
    publishedAt,
    firstSeenAt: rememberFirstSeen(id),
    fetchedAt: new Date().toISOString(),
    relatedStocks,
    relatedSectors: relatedSectorsFor(`${title} ${summary}`, stockList),
    ...freshnessFields(publishedAt, false),
    impactHorizon: horizonFor(type),
    marketConfirmed: false,
    marketConfirmation: "待行情确认",
    status: "active",
    ...classification
  };
}

function normalizeClsTelegraph(item) {
  const idValue = item.id || item.ctime || normalizeTitle(item.title || item.brief);
  const id = `cls-${idValue}`;
  const brief = String(item.brief || item.content || "");
  const title = String(item.title || brief.replace(/^【([^】]+)】/, "$1").slice(0, 80) || "财联社电报");
  const summary = String(item.content || brief || "").replace(/^【[^】]+】/, "").trim();
  const publishedAt = Number(item.ctime) > 0
    ? new Date(Number(item.ctime) * 1000).toISOString()
    : "";
  const stockRows = Array.isArray(item.stock_list) ? item.stock_list : [];
  const relatedStocks = stockRows
    .map((row) => {
      const rawCode = String(row.stock_code || row.code || row.StockID || "");
      const code = rawCode.match(/\d{6}/)?.[0] || "";
      return {
        code,
        name: String(row.stock_name || row.name || row.StockName || ""),
        secid: secidForNewsCode(code, rawCode)
      };
    })
    .filter((row) => row.code);
  const subjectNames = (Array.isArray(item.subjects) ? item.subjects : [])
    .map((subject) => String(subject.subject_name || subject.name || "").trim())
    .filter(Boolean);
  const type = eventTypeFor(`${title} ${summary}`, "flash");
  return {
    id,
    dedupeKey: `cls:${idValue}`,
    type: "flash",
    eventType: type,
    title,
    summary,
    source: "财联社电报",
    sourceLevel: "B",
    sourceUrl: item.id ? `https://www.cls.cn/detail/${item.id}` : "https://www.cls.cn/telegraph",
    publishedAt,
    firstSeenAt: rememberFirstSeen(id),
    fetchedAt: new Date().toISOString(),
    relatedStocks,
    relatedSectors: [...new Set([
      ...subjectNames,
      ...relatedSectorsFor(`${title} ${summary}`)
    ])],
    ...freshnessFields(publishedAt, false),
    impactHorizon: horizonFor(type),
    marketConfirmed: false,
    marketConfirmation: "待行情确认",
    status: "active",
    ...classifyEvent(title, summary, "B")
  };
}

function normalizeEastAnnouncement(item) {
  const codeRows = Array.isArray(item.codes) ? item.codes : [];
  const code = codeRows[0]?.stock_code || "";
  const id = `east-ann-${item.art_code}`;
  const title = String(item.title || item.title_ch || "公司公告");
  const summary = "";
  const type = eventTypeFor(title, "announcement");
  const classification = classifyEvent(title, summary, "B");
  const publishedAt = String(item.display_time || item.notice_date || "");
  return {
    id,
    dedupeKey: `ann:${item.art_code || normalizeTitle(title)}`,
    type: "announcement",
    eventType: type,
    title,
    summary,
    source: "东方财富公告聚合",
    sourceLevel: "B",
    transportProvider: "东方财富公开网页",
    originAuthority: "待原始披露平台核验",
    sourceUrl: code && item.art_code
      ? `https://data.eastmoney.com/notices/detail/${code}/${item.art_code}.html`
      : "https://www.cninfo.com.cn/new/index",
    publishedAt,
    firstSeenAt: rememberFirstSeen(id),
    fetchedAt: new Date().toISOString(),
    relatedStocks: codeRows.map((row) => ({
      code: String(row.stock_code || ""),
      name: String(row.short_name || ""),
      secid: `${row.market_code || "0"}.${row.stock_code || ""}`
    })),
    relatedSectors: relatedSectorsFor(title),
    category: item.columns?.[0]?.column_name || "公司公告",
    ...freshnessFields(publishedAt, true),
    impactHorizon: horizonFor(type),
    marketConfirmed: false,
    marketConfirmation: "待行情确认",
    status: /更正|修订/.test(title) ? "corrected" : "active",
    ...classification
  };
}

function thsRows(json) {
  if (Array.isArray(json?.tables)) {
    const envelope = json.tables[0];
    if (Array.isArray(envelope)) return envelope;
    if (envelope && typeof envelope === "object") {
      const table = envelope.table && typeof envelope.table === "object"
        ? envelope.table
        : envelope;
      const keys = Object.keys(table);
      const metadata = Object.fromEntries(
        Object.entries(envelope).filter(([key]) => key !== "table")
      );
      const length = Math.max(0, ...keys.map((key) => Array.isArray(table[key]) ? table[key].length : 0));
      return Array.from({ length }, (_, index) =>
        ({
          ...metadata,
          ...Object.fromEntries(
            keys.map((key) => [key, Array.isArray(table[key]) ? table[key][index] : table[key]])
          )
        })
      );
    }
  }
  if (Array.isArray(json?.data)) return json.data;
  if (Array.isArray(json?.tables?.data)) return json.tables.data;
  return [];
}

function normalizeThsReport(row) {
  const idValue = row.seq || row.SEQ || row.pdfURL || row.reportTitle;
  const id = `ths-ann-${idValue}`;
  const title = String(row.reportTitle || row.REPORTTITLE || row.title || "公司公告");
  const rawThsCode = String(row.thscode || row.THSCODE || "");
  const code = rawThsCode.slice(0, 6);
  const name = String(row.secName || row.SECNAME || "");
  const publishedAt = String(row.ctime || row.CTIME || row.reportDate || "");
  const sourceUrl = String(row.pdfURL || row.PDFURL || "https://www.cninfo.com.cn/new/index");
  const originalOfficial = /(?:cninfo\.com\.cn|sse\.com\.cn|szse\.cn|bse\.cn)/i.test(sourceUrl);
  const type = eventTypeFor(title, "announcement");
  return {
    id,
    dedupeKey: `ths:${normalizeTitle(title)}:${code}`,
    type: "announcement",
    eventType: type,
    title,
    summary: "",
    source: "同花顺公告接口",
    sourceLevel: originalOfficial ? "A" : "B",
    transportProvider: "同花顺 QuantAPI",
    originAuthority: originalOfficial ? "官方披露原文" : "待原始披露平台核验",
    sourceUrl,
    publishedAt,
    firstSeenAt: rememberFirstSeen(id),
    fetchedAt: new Date().toISOString(),
    relatedStocks: /^\d{6}$/.test(code) ? [{ code, name, secid: secidForNewsCode(code, rawThsCode) }] : [],
    relatedSectors: relatedSectorsFor(title),
    category: "公司公告",
    ...freshnessFields(publishedAt, true),
    impactHorizon: horizonFor(type),
    marketConfirmed: false,
    marketConfirmation: "待行情确认",
    status: /更正|修订/.test(title) ? "corrected" : "active",
    ...classifyEvent(title, "", originalOfficial ? "A" : "B")
  };
}

async function fetchThsReports(settings) {
  if (!settings?.refreshToken || settings.provider !== "ths") return [];
  const now = new Date();
  const since = new Date(now.getTime() - 36 * 60 * 60 * 1000);
  const dateText = shanghaiDateTime;
  const json = await withThsAccessToken(settings.refreshToken, fetchJson, (token) =>
    fetchJson(`${THS_BASE}/report_query`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", access_token: token },
      body: JSON.stringify({
        codes: "",
        functionpara: { mode: "allAStock" },
        begincTime: dateText(since),
        endcTime: dateText(now),
        outputpara: "reportDate:Y,thscode:Y,secName:Y,ctime:Y,reportTitle:Y,pdfURL:Y,seq:Y"
      })
    }, 6000).then((result) => {
      if (Number(result?.errorcode || 0) !== 0) {
        throw thsProviderError(result, `同花顺错误 ${result?.errorcode}`);
      }
      return result;
    }), {
      baseUrl: THS_BASE,
      cacheKey: "ths-quant-api",
      failureMessage: "同花顺资讯授权失败"
    });
  return thsRows(json).map(normalizeThsReport);
}

/**
 * E-04：反爬页 / 错误页通常是 HTTP 200 + 空壳 JSON（`{}`、`{"data":null}`、字段改名）。
 * 旧实现写的是 `json?.data?.xxx || []`，于是「源挂了」被折叠成「0 条资讯成功」并写进缓存，
 * 上层再也分不清「今天没有快讯」与「这个源不可用」。这里把「结构不存在」与「真正的空列表」
 * 分开：只有当字段确实是数组时才接受（空数组是合法的 0 条）；结构不符直接抛错，
 * 交给 cachedSource 现有的「保留旧值 + stale:true + warning」分支。
 */
function requireFeedRows(json, field, label) {
  const rows = json?.data?.[field];
  if (!Array.isArray(rows)) {
    throw new Error(`${label}响应结构异常（缺少 data.${field} 数组），已按该源失败处理`);
  }
  return rows;
}

async function cachedSource(id, ttlMs, factory, key = "") {
  const generation = cacheGeneration;
  const jobKey = `${id}:${key}:${generation}`;
  const previous = sourceWork.get(jobKey);
  const fromCache = previous && Object.hasOwn(previous, "value") && previous.expiresAt > Date.now();
  const value = await newsRuntime.cached(sourceWork, jobKey, ttlMs, async () => {
    const cache = sourceCaches[id];
    const entry = { ...(cache?.key === key ? cache : {}), key, generation };
    sourceCaches[id] = entry;
    try {
      const items = await newsRuntime.track(factory);
      newsRuntime.checkpoint();
      const fetchedAt = new Date().toISOString();
      if (sourceCaches[id] === entry && generation === cacheGeneration) {
        sourceCaches[id] = { value: items, expiresAt: Date.now() + ttlMs, fetchedAt, key, generation };
      }
      return { items, fetchedAt, fromCache: false, stale: false };
    } catch (error) {
      newsRuntime.checkpoint();
      if (cache?.value && (!key || cache.key === key) && Date.now() - Date.parse(cache.fetchedAt || "") <= 2 * 60 * 60 * 1000) {
        return { items: cache.value, fetchedAt: cache.fetchedAt, fromCache: true, stale: true, warning: String(error?.message || error) };
      }
      throw error;
    }
  }, { shouldCache: result => !result.stale });
  return fromCache ? { ...value, fromCache: true } : value;
}

async function fetchPublicFeed(settings) {
  const fastUrl = new URL(FAST_NEWS_URL);
  fastUrl.searchParams.set("client", "web");
  fastUrl.searchParams.set("biz", "web_724");
  fastUrl.searchParams.set("fastColumn", "102");
  fastUrl.searchParams.set("sortEnd", "");
  fastUrl.searchParams.set("pageSize", "80");
  fastUrl.searchParams.set("req_trace", String(Date.now()));
  const announcementUrl = new URL(ANNOUNCEMENT_URL);
  announcementUrl.searchParams.set("sr", "-1");
  announcementUrl.searchParams.set("page_size", "80");
  announcementUrl.searchParams.set("page_index", "1");
  announcementUrl.searchParams.set("ann_type", "A");
  announcementUrl.searchParams.set("client_source", "web");
  const clsUrl = new URL(CLS_TELEGRAPH_URL);
  clsUrl.searchParams.set("rn", "60");
  clsUrl.searchParams.set("lastTime", String(Math.floor(Date.now() / 1000)));
  clsUrl.searchParams.set("name", "telegraph");

  const thsEnabled = Boolean(settings?.refreshToken && settings?.provider === "ths");
  const results = await Promise.allSettled([
    cachedSource(
      "fast",
      6000,
      async () => {
        const json = await fetchJson(
          fastUrl.toString(),
          { headers: { Referer: "https://kuaixun.eastmoney.com/" } },
          5000
        );
        return requireFeedRows(json, "fastNewsList", "7×24财经快讯").map(normalizeFastNews);
      }
    ),
    cachedSource(
      "cls",
      6000,
      async () => {
        const json = await fetchJson(
          clsUrl.toString(),
          { headers: { Referer: "https://www.cls.cn/telegraph" } },
          5000
        );
        return requireFeedRows(json, "roll_data", "财联社电报").map(normalizeClsTelegraph);
      }
    ),
    cachedSource(
      "announcement",
      15000,
      async () => {
        const json = await fetchJson(announcementUrl.toString(), {}, 7000);
        return requireFeedRows(json, "list", "公司公告聚合").map(normalizeEastAnnouncement);
      }
    ),
    thsEnabled
      ? cachedSource(
          "ths",
          30000,
          () => fetchThsReports(settings),
          credentialFingerprint(settings.refreshToken)
        )
      : Promise.resolve({
          items: [],
          fetchedAt: "",
          fromCache: false,
          stale: false,
          disabled: true
        })
  ]);
  const fastResult = results[0].status === "fulfilled" ? results[0].value : null;
  const clsResult = results[1].status === "fulfilled" ? results[1].value : null;
  const announcementResult = results[2].status === "fulfilled" ? results[2].value : null;
  const thsResult = results[3].status === "fulfilled" ? results[3].value : null;
  const fast = fastResult?.items || [];
  const clsTelegraphs = clsResult?.items || [];
  const announcements = announcementResult?.items || [];
  const thsReports = thsResult?.items || [];
  const status = [
    {
      id: "fast",
      name: "7×24财经快讯",
      ok: results[0].status === "fulfilled",
      level: "B",
      message: results[0].status === "fulfilled"
        ? `${fast.length}条${fastResult?.stale ? " · 使用缓存" : ""}`
        : results[0].reason?.message,
      fetchedAt: fastResult?.fetchedAt || "",
      pollSeconds: 6,
      stale: Boolean(fastResult?.stale)
    },
    {
      id: "cls",
      name: "财联社电报",
      ok: results[1].status === "fulfilled",
      level: "B",
      message: results[1].status === "fulfilled"
        ? `${clsTelegraphs.length}条${clsResult?.stale ? " · 使用缓存" : ""}`
        : results[1].reason?.message,
      fetchedAt: clsResult?.fetchedAt || "",
      pollSeconds: 6,
      stale: Boolean(clsResult?.stale)
    },
    {
      id: "announcement",
      name: "公司公告聚合",
      ok: results[2].status === "fulfilled",
      level: "B",
      message: results[2].status === "fulfilled"
        ? `${announcements.length}条${announcementResult?.stale ? " · 使用缓存" : ""}`
        : results[2].reason?.message,
      fetchedAt: announcementResult?.fetchedAt || "",
      pollSeconds: 15,
      stale: Boolean(announcementResult?.stale)
    },
    {
      id: "ths",
      name: "同花顺公告",
      ok: thsEnabled ? results[3].status === "fulfilled" : null,
      level: "A/B",
      message: thsEnabled
        ? results[3].status === "fulfilled"
          ? `${thsReports.length}条${thsResult?.stale ? " · 使用缓存" : ""}`
          : results[3].reason?.message
        : "未启用",
      fetchedAt: thsResult?.fetchedAt || "",
      pollSeconds: 30,
      stale: Boolean(thsResult?.stale)
    }
  ];
  if (!fast.length && !clsTelegraphs.length && !announcements.length && !thsReports.length) {
    throw new Error("实时资讯源暂时不可用");
  }
  return { items: [...thsReports, ...announcements, ...clsTelegraphs, ...fast], status };
}

function itemStockCodesSignature(item) {
  if (!Array.isArray(item?.relatedStocks) || !item.relatedStocks.length) return "";
  return [...new Set(item.relatedStocks.map(stock => String(stock?.code || "")).filter(Boolean))].sort().join(",");
}

function dedupeItems(items) {
  const seenIds = new Set();
  const titleWindow = new Map();
  const result = [];
  for (const item of items.map(item => ({ ...item })).sort((a, b) => (parseTimeMs(b.publishedAt) ?? -Infinity) - (parseTimeMs(a.publishedAt) ?? -Infinity))) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    const baseTitleKey = normalizeTitle(item.title);
    const stockSig = itemStockCodesSignature(item);
    // 个股专属公告（如不同公司同日发布「第三季度报告」「股东增持计划公告」）不可跨代码合并吞掉。
    const titleKey = (item.category === "announcement" && stockSig) ? `${baseTitleKey}::${stockSig}` : baseTitleKey;
    let prior = titleWindow.get(titleKey);
    if (prior && stockSig) {
      const priorSig = itemStockCodesSignature(prior);
      if (priorSig && priorSig !== stockSig) prior = undefined;
    }
    const priorMs = prior ? parseTimeMs(prior.publishedAt) : null;
    const itemMs = parseTimeMs(item.publishedAt);
    const withinWindow = prior && (
      (priorMs === null && itemMs === null) ||
      (priorMs !== null && itemMs !== null && Math.abs(priorMs - itemMs) < 12 * 60 * 60 * 1000)
    );
    if (withinWindow) {
      prior.duplicateCount = (prior.duplicateCount || 1) + 1;
      prior.sourceRefs = [...new Set([...(prior.sourceRefs || [prior.source]), item.source])];
      if (item.sourceLevel === "A" && prior.sourceLevel !== "A") {
        Object.assign(prior, { ...item, duplicateCount: prior.duplicateCount, sourceRefs: prior.sourceRefs });
      }
      continue;
    }
    item.duplicateCount = 1;
    item.sourceRefs = [item.source];
    titleWindow.set(titleKey, item);
    result.push(item);
  }
  return result;
}

function findMatchedEntry(item, collection = []) {
  const entries = (Array.isArray(collection) ? collection : [])
    .map((entry) => (typeof entry === "string" ? { name: entry, industry: entry } : entry))
    .filter((entry) => entry && typeof entry === "object");
  if (!entries.length) return null;
  const relatedStocks = Array.isArray(item?.relatedStocks) ? item.relatedStocks : [];
  const relatedSectors = Array.isArray(item?.relatedSectors) ? item.relatedSectors : [];
  const text = `${item?.title || ""} ${item?.summary || ""}`;
  return entries.find((entry) => {
    const code = String(entry.code || "");
    const name = String(entry.name || "");
    const industry = String(entry.industry || "");
    return (code && relatedStocks.some((stock) => String(stock?.code || "") === code)) ||
      (name && text.includes(name)) ||
      (industry && (relatedSectors.includes(industry) || text.includes(industry)));
  }) || null;
}

function matchesCollection(item, collection = []) {
  return Boolean(findMatchedEntry(item, collection));
}

function confirmDirectionFromChange(item, label, chg, isCurrentStock = false) {
  if (!Number.isFinite(chg)) return null;
  const pctText = `${chg >= 0 ? "+" : ""}${chg.toFixed(1)}%`;
  const weakSubject = isCurrentStock ? "股价" : label;
  if (item.direction === "positive" && chg >= 2) {
    return { confirmed: true, text: `${label}走强(${pctText})已确认` };
  }
  if (item.direction === "negative" && chg <= -2) {
    return { confirmed: true, text: `${label}承压(${pctText})已确认` };
  }
  if (item.direction === "positive" && chg <= -2) {
    return { confirmed: false, text: `利好但${weakSubject}偏弱(${pctText})` };
  }
  if (item.direction === "negative" && chg >= 2) {
    return { confirmed: false, text: isCurrentStock ? `利空但抗跌(${pctText})` : `利空但${label}抗跌(${pctText})` };
  }
  return null;
}

function findMatchedQuote(item, liveQuotes) {
  if (!liveQuotes || !Array.isArray(item?.relatedStocks) || !item.relatedStocks.length) return null;
  const rows = Array.isArray(liveQuotes) ? liveQuotes : Object.values(liveQuotes);
  for (const stock of item.relatedStocks) {
    const code = String(stock?.code || "");
    if (!code) continue;
    const direct = !Array.isArray(liveQuotes) ? liveQuotes[code] : null;
    const found = direct || rows.find(row => String(row?.code || "") === code);
    if (found && found.changePct !== null && found.changePct !== undefined && found.changePct !== "" && Number.isFinite(Number(found.changePct))) return found;
  }
  return null;
}

function findMatchedSectorStrength(item, sectorStrength) {
  if (!Array.isArray(sectorStrength) || !sectorStrength.length) return null;
  const sectors = Array.isArray(item?.relatedSectors) ? item.relatedSectors : [];
  const text = `${item?.title || ""} ${item?.summary || ""}`;
  return sectorStrength.find(sec => {
    const name = String(sec?.name || "").trim();
    return name && (sectors.some(s => s === name || s.includes(name) || name.includes(s)) || text.includes(name));
  }) || null;
}

function finiteField(value) {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function confirmWithMarket(item, input = {}) {
  let marketConfirmed = item.marketConfirmed === true;
  let marketConfirmation = String(item.marketConfirmation || "待行情确认");
  let confirmedStockChangePct = null;
  const stock = input.currentStock && matchesCollection(item, [input.currentStock]) ? input.currentStock : null;
  const stockChg = stock ? finiteField(stock.changePct) : null;
  if (stock && stockChg !== null) {
    const verdict = confirmDirectionFromChange(item, "个股", stockChg, true);
    if (verdict) {
      marketConfirmed = verdict.confirmed;
      marketConfirmation = verdict.text;
      confirmedStockChangePct = stockChg;
    }
  } else {
    const quoted = findMatchedQuote(item, input.liveQuotes);
    if (quoted) {
      const chg = finiteField(quoted.changePct);
      const label = String(quoted.name || quoted.code || "关联股").slice(0, 6);
      const verdict = chg !== null ? confirmDirectionFromChange(item, label, chg) : null;
      if (verdict) {
        marketConfirmed = verdict.confirmed;
        marketConfirmation = verdict.text;
        confirmedStockChangePct = chg;
      } else if (chg !== null) {
        marketConfirmation = `${label}(${chg >= 0 ? "+" : ""}${chg.toFixed(1)}%)观望`;
        confirmedStockChangePct = chg;
      }
    }
  }
  const limitMatch = findMatchedEntry(item, input.limitUps);
  if (!marketConfirmed && limitMatch) {
    marketConfirmed = true;
    const label = limitMatch.name || limitMatch.code || "涨停标的";
    marketConfirmation = item.direction === "negative" ? `涨停遇利空分歧(${label})` : `涨停梯队已印证(${label})`;
  }
  const matchedSector = findMatchedSectorStrength(item, input.sectorStrength);
  let matchedSectorStrength = null;
  if (matchedSector) {
    const secChg = finiteField(matchedSector.changePct);
    const secScore = finiteField(matchedSector.strengthScore ?? matchedSector.score);
    const secName = String(matchedSector.name || "").slice(0, 8);
    matchedSectorStrength = {
      name: secName,
      changePct: secChg !== null ? Number(secChg.toFixed(2)) : null,
      score: secScore !== null ? Math.round(secScore) : null
    };
    if (!marketConfirmed && secChg !== null) {
      const secPct = `${secChg >= 0 ? "+" : ""}${secChg.toFixed(1)}%`;
      if ((item.direction === "positive" && secChg >= 1.2) || (secScore !== null && secScore >= 70)) {
        marketConfirmed = true;
        marketConfirmation = `板块共振(${secName} ${secPct})`;
      } else if (marketConfirmation === "待行情确认") {
        marketConfirmation = `板块(${secName} ${secPct})`;
      }
    }
  }
  const holdingMatch = findMatchedEntry(item, input.holdings);
  const watchlistMatch = !holdingMatch ? findMatchedEntry(item, input.watchlist) : null;
  const favoriteMatch = !holdingMatch && !watchlistMatch ? findMatchedEntry(item, input.favorites) : null;
  const portfolioImpact = holdingMatch ? "holding" : watchlistMatch ? "watchlist" : favoriteMatch ? "favorite" : limitMatch ? "limitUp" : null;
  return {
    ...item,
    marketConfirmed,
    marketConfirmation,
    portfolioImpact,
    ...(confirmedStockChangePct !== null ? { confirmedStockChangePct } : {}),
    ...(matchedSectorStrength ? { matchedSectorStrength } : {})
  };
}

function buildNewsImpactPromptInput(item = {}, input = {}) {
  const safeMatched = collection => (Array.isArray(collection) ? collection : [])
    .filter(entry => entry && typeof entry === "object" && matchesCollection(item, [entry]))
    .slice(0, 6)
    .map(entry => ({
      code: String(entry.code || "").slice(0, 6),
      name: String(entry.name || "").slice(0, 12),
      industry: String(entry.industry || "").slice(0, 16)
    }));
  return {
    title: String(item.title || "").slice(0, 120),
    summary: String(item.summary || "").slice(0, 420),
    type: String(item.type || "flash"),
    eventType: String(item.eventType || ""),
    direction: String(item.direction || "neutral"),
    impactHorizon: String(item.impactHorizon || ""),
    marketConfirmation: String(item.marketConfirmation || ""),
    relatedSectors: (Array.isArray(item.relatedSectors) ? item.relatedSectors : []).slice(0, 6),
    relatedStocks: (Array.isArray(item.relatedStocks) ? item.relatedStocks : []).slice(0, 8).map(s => ({ code: String(s.code || ""), name: String(s.name || "") })),
    holdingsMatched: safeMatched(input.holdings),
    watchlistMatched: safeMatched(input.watchlist),
    favoritesMatched: (Array.isArray(input.favorites) ? input.favorites : [])
      .map(entry => (typeof entry === "string" ? entry : String(entry?.name || entry?.industry || "")))
      .filter(Boolean)
      .filter(name => `${item.title || ""} ${item.summary || ""}`.includes(name) || (item.relatedSectors || []).some(s => s.includes(name)))
      .slice(0, 6),
    sectorStrength: (Array.isArray(input.sectorStrength) ? input.sectorStrength : []).slice(0, 5).map(sec => ({
      name: String(sec?.name || "").slice(0, 12),
      changePct: sec?.changePct !== null && sec?.changePct !== undefined && sec?.changePct !== "" && Number.isFinite(Number(sec.changePct))
        ? Number(Number(sec.changePct).toFixed(2))
        : null,
      score: (sec?.strengthScore ?? sec?.score) !== null && (sec?.strengthScore ?? sec?.score) !== undefined && (sec?.strengthScore ?? sec?.score) !== "" && Number.isFinite(Number(sec.strengthScore ?? sec.score))
        ? Math.round(Number(sec.strengthScore ?? sec.score))
        : null
    }))
  };
}

function filterItems(items, input) {
  const scope = input?.scope || "all";
  const query = String(input?.query || "").trim().toLowerCase();
  const direction = String(input?.direction || "all");
  const contentType = String(input?.contentType || "all");
  return items.filter((item) => {
    const text = [
      item.title,
      item.summary,
      item.source,
      item.eventType,
      ...item.relatedSectors,
      ...item.relatedStocks.flatMap((stock) => [stock.code, stock.name])
    ].join(" ").toLowerCase();
    if (contentType !== "all" && item.type !== contentType) return false;
    if (query && !text.includes(query)) return false;
    if (direction !== "all" && item.direction !== direction) return false;
    if (scope === "limitUp" && !matchesCollection(item, input.limitUps)) return false;
    if (scope === "watchlist" && !matchesCollection(item, input.watchlist)) return false;
    if (scope === "favorites" && !matchesCollection(item, input.favorites)) return false;
    if (scope === "holdings" && !matchesCollection(item, input.holdings)) return false;
    if (scope === "stock") {
      const stock = input.currentStock;
      if (!stock || !matchesCollection(item, [stock])) return false;
    }
    if (scope === "sector") {
      const sector = String(input.currentSector || "").trim();
      if (!sector || (!text.includes(sector.toLowerCase()) && !item.relatedSectors.some((name) => name.toLowerCase().includes(sector.toLowerCase())))) {
        return false;
      }
    }
    return true;
  });
}

function isBroadcastWorthy(item) {
  const importance = Number(item?.importanceScore || 0);
  const risk = Number(item?.riskSeverity || 0);
  return risk >= 2 ||
    importance >= 85 ||
    (item?.sourceLevel === "A" && importance >= 75);
}

async function getNewsFeed(input = {}, settings = {}, runtime = {}) {
  const callerSignal = runtime?.signal;
  const signal = newsRuntime.signal(callerSignal);
  signal.throwIfAborted();
  const parent = producerContext.getStore();
  const scope = {
    signal,
    throwIfAborted: () => signal.throwIfAborted(),
    track: factory => parent ? parent.track(factory) : (typeof factory === "function" ? factory() : factory)
  };
  const feed = await (callerSignal ? producerContext.run(scope, () => fetchPublicFeed(settings)) : fetchPublicFeed(settings));
  const deduped = dedupeItems(feed.items);
  const filtered = filterItems(deduped, input);
  const limit = Math.max(10, Math.min(200, Number(input.limit) || 100));
  return {
    items: filtered.slice(0, limit).map((rawItem) => {
      const item = refreshFreshnessFields(rawItem);
      return {
        ...confirmWithMarket(item, input),
        autoBroadcast: isBroadcastWorthy(item)
      };
    }),
    total: filtered.length,
    unfilteredTotal: deduped.length,
    updatedAt: new Date().toISOString(),
    refreshAfterSeconds: Math.max(
      5,
      Math.min(30, Number(settings.newsRefreshSeconds) || 6)
    ),
    mode: "极速准实时",
    collectionPolicy: "财联社6秒 · 快讯6秒 · 公告15秒 · 同花顺增强30秒",
    sourceStatus: feed.status
  };
}

function resetNewsCache() {
  cacheGeneration += 1;
  sourceWork.clear();
  for (const cache of Object.values(sourceCaches)) {
    cache.expiresAt = 0;
    delete cache.promise;
  }
}

function shutdownNewsService() {
  newsController.abort(new DOMException("应用正在退出，资讯请求已取消", "AbortError"));
  resetNewsCache();
  return Promise.allSettled([...newsRequests, newsRuntime.shutdown(newsController.signal.reason)]).then(() => undefined);
}

module.exports = {
  getNewsFeed,
  resetNewsCache,
  shutdownNewsService,
  normalizeClsTelegraph,
  normalizeEastAnnouncement,
  thsRows,
  dedupeItems,
  filterItems,
  confirmWithMarket,
  buildNewsImpactPromptInput,
  classifyEvent,
  isBroadcastWorthy
};
