"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createF10Research, toEmSecCode } = require("./f10-research.cjs");

test("toEmSecCode maps SH, SZ, and BJ A-share codes accurately", () => {
  assert.equal(toEmSecCode("600519"), "SH600519");
  assert.equal(toEmSecCode("000657"), "SZ000657");
  assert.equal(toEmSecCode("300750"), "SZ300750");
  assert.equal(toEmSecCode("920001"), "BJ920001");
  assert.equal(toEmSecCode("832566"), "BJ832566");
  assert.equal(toEmSecCode("510300"), "", "ETF codes must be rejected");
  assert.equal(toEmSecCode("159915"), "", "SZ ETF codes must be rejected");
  assert.equal(toEmSecCode("bad"), "");
});

test("createF10Research normalizes all 7 F10 institutional endpoints, flags risks, caches and degrades cleanly", async () => {
  const calls = [];
  const api = createF10Research({
    now: () => Date.parse("2026-12-03T11:00:00Z"),
    fetchJson: async (url) => {
      calls.push(url);
      if (url.includes("CompanySurvey")) {
        return { jbzl: [{ SECURITY_NAME_ABBR: "中钨高新", ORG_NAME: "中钨高新材料股份有限公司", EM2016: "有色金属-稀有金属-钨", SECURITY_TYPE: "深交所主板A股", CHAIRMAN: "沈慧明" }] };
      }
      if (url.includes("BusinessAnalysis")) {
        return {
          zygcfx: [
            { REPORT_DATE: "2026-06-30 00:00:00", MAINOP_TYPE: "2", ITEM_NAME: "硬质合金及钨产品", MAIN_BUSINESS_INCOME: 163.85e8, MBI_RATIO: 1, GROSS_RPOFIT_RATIO: 0.304 },
            { REPORT_DATE: "2025-06-30 00:00:00", MAINOP_TYPE: "2", ITEM_NAME: "精矿及粉末产品", MAIN_BUSINESS_INCOME: 27.27e8, MBI_RATIO: 0.347, GROSS_RPOFIT_RATIO: 0.251 },
            { REPORT_DATE: "2025-06-30 00:00:00", MAINOP_TYPE: "2", ITEM_NAME: "切削刀具及工具", MAIN_BUSINESS_INCOME: 17.01e8, MBI_RATIO: 0.217, GROSS_RPOFIT_RATIO: 0.327 }
          ],
          jyps: [{ REPORT_DATE: "2026-06-30 00:00:00", BUSINESS_REVIEW: "公司覆盖采选、冶炼与硬质合金精深加工全产业链。" }]
        };
      }
      if (url.includes("NewFinanceAnalysis")) {
        return {
          data: [
            { REPORT_DATE: "2026-09-30 00:00:00", REPORT_DATE_NAME: "2026三季报", TOTALOPERATEREVE: 236.99e8, TOTALOPERATEREVETZ: 85.6, PARENTNETPROFIT: 29.79e8, PARENTNETPROFITTZ: 227.9, KCFJCXSYJLR: 29.66e8, KCFJCXSYJLRTZ: 279.9, XSMLL: 31.0, XSJLL: 12.6, ROEJQ: 26.4, ZCFZL: 52.3, LD: 1.45, MGJYXJJE: -0.25, EPSJB: 1.31 },
            { REPORT_DATE: "2026-06-30 00:00:00", REPORT_DATE_NAME: "2026中报", TOTALOPERATEREVE: 163.85e8, TOTALOPERATEREVETZ: 109.0, PARENTNETPROFIT: 20.1e8, PARENTNETPROFITTZ: 280.0, KCFJCXSYJLR: 19.9e8, KCFJCXSYJLRTZ: 290.0, MGJYXJJE: -0.55, EPSJB: 0.88 }
          ]
        };
      }
      if (url.includes("ShareholderResearch")) {
        return {
          sjkzr: [{ HOLDER_NAME: "中国五矿集团有限公司" }],
          gdrs: [
            { END_DATE: "2026-09-30 00:00:00", HOLDER_TOTAL_NUM: 287502, TOTAL_NUM_RATIO: 10.7, AVG_FREE_SHARES: 5055, HOLD_FOCUS: "非常分散", HOLD_RATIO_TOTAL: 68.8 },
            { END_DATE: "2025-12-31 00:00:00", HOLDER_TOTAL_NUM: 114984, TOTAL_NUM_RATIO: 11.5, AVG_FREE_SHARES: 12563, HOLD_FOCUS: "非常分散", HOLD_RATIO_TOTAL: 68.6 }
          ],
          sdltgd: [
            { HOLDER_NAME: "中国五矿股份有限公司", FREE_HOLDNUM_RATIO: 38.44, HOLDER_TYPE: "其它" },
            { HOLDER_NAME: "全国社保基金五零二组合", FREE_HOLDNUM_RATIO: 0.47, HOLDER_TYPE: "全国社保基金" },
            { HOLDER_NAME: "香港中央结算有限公司", FREE_HOLDNUM_RATIO: 3.55, HOLDER_TYPE: "其它" }
          ],
          xsjj: [{ LIFT_DATE: "2027-02-01 00:00:00", LIFT_TYPE: "定向增发机构配售股份", TOTAL_SHARES_RATIO: 12.5, UNLIMITED_A_SHARES_RATIO: 18.2 }]
        };
      }
      if (url.includes("CoreConception")) {
        return { hxtc: [{ KEY_CLASSIF: "主营业务", MAINPOINT_CONTENT: "钨精矿与硬质合金一体化龙头。" }] };
      }
      if (url.includes("ProfitForecast")) {
        return {
          pjtj: [{ DATE_TYPE: "6月内", COMPRE_RATING: "买入", RATING_ORG_NUM: 13, RATING_BUY_NUM: 10, RATING_ADD_NUM: 3 }],
          yctj_list: [{ YEAR: 2026, YEAR_MARK: "E", TOTAL_OPERATE_INCOME: 335.44e8, PARENT_NETPROFIT: 43.28e8, EPS: 1.9, ROE: 34.5, EPS_COUNT: 12 }],
          ycmx: [{ PUBLISH_DATE: "2026-10-29", ORG_NAME_ABBR: "渤海证券", RATING: "增持", YEAR2: 2026, EPS2: 1.76, PARENT_NETPROFIT2: 40.19e8 }]
        };
      }
      if (url.includes("IndustryAnalysis")) {
        return {
          gzbj: [
            { CORRE_SECURITY_NAME: "行业中值", PE_TTM: 24.8, PE_1Y: 20.65, PB_MRQ: 3.76, PEG: 0.15 },
            { CORRE_SECURITY_CODE: "000657", CORRE_SECURITY_NAME: "中钨高新", PE_TTM: 26.6, PE_1Y: 20.7, PB_MRQ: 7.3, PEG: 0.12 },
            { CORRE_SECURITY_CODE: "002378", CORRE_SECURITY_NAME: "章源钨业", PE_TTM: 24.0, PE_1Y: 17.8, PB_MRQ: 6.76, PEG: 0.08 }
          ],
          dbfxbj: [
            { CORRE_SECURITY_NAME: "行业中值", ROEPJ_L1: 9.56, XSJLL_L1: 6.72 },
            { CORRE_SECURITY_CODE: "000657", CORRE_SECURITY_NAME: "中钨高新", ROEPJ_L1: 26.4, XSJLL_L1: 12.6 }
          ]
        };
      }
      if (url.includes("RPTA_WEB_RZRQ_GGMX")) {
        return { result: { data: [{ DATE: "2026-12-02 00:00:00", RZYE: 25.68e8, RZYEZB: 4.5, RZJME: 1.56e8, RZJME3D: 3.44e8, RZJME5D: 2.98e8, RZJME10D: 1.63e8, RQYE: 983e4 }] } };
      }
      throw new Error("unexpected url");
    }
  });

  const data = await api.load("000657");
  assert.equal(data.company.name, "中钨高新");
  assert.equal(data.business.byProduct.length, 3, "falls back to include detailed product lines alongside aggregated latest row");
  assert.equal(data.finance.series[0].deductedProfitYi, 29.66);
  assert.ok(data.finance.flags.some(flag => /每股经营现金流为负/.test(flag)));
  assert.equal(data.forecast.years[0].eps, 1.9);
  assert.equal(data.industryCompare.valuationBenchmark.medianPeTtm, 24.8);
  assert.equal(data.industryCompare.peers[0].isSelf, true);
  assert.match(data.shareholders.chipDispersionSummary, /筹码显著向散户发散/);
  assert.ok(data.shareholders.institutionTags.includes("社保基金"));
  assert.ok(data.shareholders.institutionTags.includes("北向陆股通"));
  assert.equal(data.shareholders.nearTermUnlockRisk, true);
  assert.equal(data.margin.balanceYi, 25.68);
  assert.equal(data.margin.netBuy3dYi, 3.44);

  // Cache hit avoids redundant fetches
  const countBefore = calls.length;
  await api.load("000657");
  assert.equal(calls.length, countBefore);
});

test("createF10Research deduplicates concurrent in-flight loads and isolates single caller abort", async () => {
  let fetchCount = 0;
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  const api = createF10Research({
    fetchJson: async (url, { signal }) => {
      fetchCount += 1;
      await gate;
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (url.includes("CompanySurvey")) return { jbzl: [{ SECURITY_NAME_ABBR: "贵州茅台", ORG_NAME: "贵州茅台酒股份有限公司" }] };
      if (url.includes("RPTA_WEB_RZRQ_GGMX")) return { result: { data: [{ DATE: "2026-12-03", RZYE: 180e8 }] } };
      return {};
    }
  });

  const acA = new AbortController();
  const acB = new AbortController();
  const pA = api.load("600519", { signal: acA.signal });
  const pB = api.load("600519", { signal: acB.signal });
  // 7 core F10 endpoints + 1 margin endpoint = 8 total (NOT 16!)
  assert.equal(fetchCount, 8);

  acA.abort();
  await assert.rejects(pA, { name: "AbortError" });
  releaseGate();
  const resB = await pB;
  assert.equal(resB.company.name, "贵州茅台");
  assert.equal(resB.margin.balanceYi, 180);
});
