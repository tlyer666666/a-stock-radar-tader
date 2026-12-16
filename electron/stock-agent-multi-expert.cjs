"use strict";

/**
 * 多视角并行深研 + CIO 综合研判引擎：
 *  Stage 1：按专家分工切片注入实盘与 F10 数据；
 *  Stage 2：4 位专家并行独立产出本维度证据笔记（带 1 次瞬时网络/TLS 自动重试），聚焦本维度最核心的事实与矛盾，不套死板编号模板；
 *  Stage 3：首席投资官（CIO）综合 4 席证据，围绕用户真正的问题自由组织结构、流式产出观点鲜明的深度分析；
 *  Stage 4：4 席专家原始分析作为独立可折叠档案返回，并抽取结构化交易计划供决策中心与独立风控终审。
 */

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

const clip = (value, max) => {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  return [...text].length > max ? `${[...text].slice(0, max - 1).join("")}…` : text;
};
const oneLine = (value, max) => clip(String(value ?? "").replace(/\s+/g, " "), max);

function isRetryableTransportError(error) {
  const msg = String(error?.message || error || "");
  return /OPENSSL|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|TLS|Cipher|network|fetch failed|429|502|503|504/i.test(msg);
}

function buildStockExperts(targetLabel, clock, { skillsText = "", memory = "" } = {}) {
  const sharedGuard = `分析原则：
1. 只依据下方真实数据做穿透分析，关键判断给出具体数字与单位，缺项直说“未取到”，严禁编造；
2. 紧扣用户真正问的问题和这只标的在本维度最突出的矛盾自由组织内容与小标题（可用简洁表格呈现密集数据，不要套固定编号模板或固定四选一口号）；
3. 观点鲜明、不和稀泥，直接输出纯 Markdown，不输出 JSON，不写免责声明，不给仓位比例。
当前北京时间：${clock.text}（${clock.session}）。${memory ? `\n用户背景偏好：${memory}` : ""}`;

  return [
    {
      id: "fundamental_valuation",
      name: "基本面与估值定价专家",
      title: "🔬 基本面、商业模式与估值定价专家",
      tools: ["quote", "f10_deep_profile", "fundamental_audit", "announcements", "news"],
      system: `你是 15 年买方资深「基本面与估值定价专家」。请围绕用户问题对「${targetLabel}」做约 800–1200 字本维度深度分析：
重点穿透它的主营业务与赚钱本质、近几期业绩增速是加速还是拐头、扣非/现金流/负债率/应收存货有没有“纸面利润”隐患，以及结合券商一致预期与行业中值 PE/PB 看当前估值贵不贵、最致命的基本面风险是什么。结构与是否用表由你根据数据特点自行组织。
${sharedGuard}`
    },
    {
      id: "industry_catalyst",
      name: "产业趋势与同业生态位专家",
      title: "🌊 产业趋势、催化与同业生态位专家",
      tools: ["quote", "sector", "peer_compare", "f10_deep_profile", "announcements", "news", "market", "index_overview"],
      system: `你是前公募基金经理「产业趋势与同业生态位专家」。请围绕用户问题对「${targetLabel}」做约 700–1100 字本维度深度分析：
重点看清它所处行业/题材目前在市场里的热度与阶段、它在板块里算真龙头/容量中军/弹性补涨还是弱势跟风；横向对比同业估值、成交额与相对强弱（RS），直接回答「如果看好这个方向，买它是不是同业里更有优势的选择？近期有哪些实质催化、时间节点或预期差？」。结构与表格由你自行组织。
${sharedGuard}`
    },
    {
      id: "technical_chip_flow",
      name: "量价多周期与筹码资金专家",
      title: "📡 量价技术、多周期与筹码资金专家",
      tools: ["quote", "profile", "multi_timeframe", "chip_and_rr", "shareholder_and_margin", "limit_status", "intraday", "strategies", "score"],
      system: `你是 20 年实战「量价多周期与筹码资金专家」。请围绕用户问题对「${targetLabel}」做约 700–1100 字本维度深度分析：
重点穿透周线/日线/分时多周期结构、量价乖离、AVWAP 与主筹码峰/套牢盘厚度，以及近几期股东户数变化（筹码集中还是散户化）、机构持仓、限售解禁排雷、融资净买入和大单/龙虎榜资金动向；结合工具里的真实支撑、压力与 ATR 止损位算清当前赔率（R:R）与关键观察价位。结构由你自行组织。
${sharedGuard}`
    },
    {
      id: "contrarian_risk_plan",
      name: "逆向排雷与主矛盾裁判官",
      title: "🏔️ 逆向排雷与主矛盾裁判官",
      tools: ["quote", "profile", "chip_and_rr", "f10_deep_profile", "shareholder_and_margin", "announcements", "market", "index_overview", "diagnosis", "my_portfolio", "get_my_plans_and_notes"],
      system: `你是铁面无私的「逆向排雷官与主矛盾裁判官」。请围绕用户问题替投委会做减法与排雷，对「${targetLabel}」输出约 600–1000 字：
从全部数据里揪出眼下真正主导股价走势的 1–2 个决定性主矛盾和最容易让人亏钱的硬伤/死穴，提出最尖锐的带数字反方质疑，明确表态现价该不该出手，并写清客观的止损底线或逻辑证伪条件（不要把激进/中性/保守平铺和稀泥）。结构由你自行组织。${skillsText ? `\n\n用户指定分析打法参考要点：\n${skillsText}` : ""}
${sharedGuard}`
    }
  ];
}

function buildMarketExperts(targetLabel, clock, { skillsText = "", memory = "" } = {}) {
  const sharedGuard = `分析原则：只依据下方实盘数据判断，带具体数字与时间，缺项直说“未取到”，严禁编造；紧扣用户问题自由组织结构，观点鲜明不骑墙，直接输出纯 Markdown。当前北京时间：${clock.text}（${clock.session}）。${memory ? `\n用户偏好：${memory}` : ""}`;
  return [
    {
      id: "macro_global",
      name: "宏观外围与政策策略师",
      title: "🌍 宏观外围与政策催化策略师",
      tools: ["global_markets", "global_news", "market_news", "index_overview"],
      system: `你是「全球宏观与政策策略师」。围绕用户问题与「${targetLabel}」做约 600–900 字分析：重点看隔夜美股/中概/A50/港股/汇率/商品变化、外媒转述（注明来源、没看到直说）以及国内政策要闻力度和映射板块。结构由你自行组织。
${sharedGuard}`
    },
    {
      id: "index_style_flow",
      name: "指数结构与风格切换专家",
      title: "📡 指数结构、量能与风格切换专家",
      tools: ["index_overview", "sector_rank", "sector_detail", "market"],
      system: `你是「指数择时与风格策略师」。围绕用户问题与「${targetLabel}」做约 600–900 字分析：重点看主要宽基指数相对 20/60 日线的位置结构、量能强弱、当前主导风格（权重/成长/小盘）及核心支撑压力点位。结构由你自行组织。
${sharedGuard}`
    },
    {
      id: "emotion_mainline",
      name: "短线情绪与主线生命周期专家",
      title: "⚡ 短线情绪周期与主线生命周期专家",
      tools: ["market", "limit_reasons", "ladder", "broken_boards", "dragon_tiger", "hot_stocks", "sector_rank", "sector_detail"],
      system: `你是「短线情绪与主线周期策略师」。围绕用户问题与「${targetLabel}」做约 600–900 字分析：用涨跌停、炸板、封板率、连板高度定性情绪所处阶段，挑出当前真正的 1–2 条主线（区分真主线与轮动噪音）及龙头/中军分层、龙虎榜资金合力与亏钱效应源头。结构由你自行组织。
${sharedGuard}`
    },
    {
      id: "risk_tactics",
      name: "逆向排雷与主矛盾裁判官",
      title: "🏔️ 逆向排雷与主矛盾裁判官",
      tools: ["index_overview", "market", "broken_boards", "ladder", "global_markets", "sector_rank", "sector_detail"],
      system: `你是「逆向排雷与主矛盾裁判官」。围绕用户问题与「${targetLabel}」做约 600–900 字分析：揪出未来 1–3 天最值得警惕的亏钱坑、最可能的演化主矛盾，以及盘面出现什么信号说明当前判断错了。结构由你自行组织。${skillsText ? `\n\n用户指定打法参考要点：\n${skillsText}` : ""}
${sharedGuard}`
    }
  ];
}

function sliceDataForTools(resultsByTool, toolIds, fitJson, limit = 16000) {
  const picked = [];
  for (const id of toolIds) {
    const item = resultsByTool.get(id);
    if (item) picked.push(item);
  }
  return fitJson({ toolResults: picked }, limit);
}

/**
 * 执行多专家并行深研 + CIO 高确定性终极裁决流水线。
 */
async function runMultiExpertResearch({
  ai,
  question,
  focus,
  clock,
  memory = "",
  skills = [],
  skillsText = "",
  userContext = null,
  adviceHistory = null,
  packedInitialResults = [],
  fitJson,
  steps,
  emit,
  onStream = null,
  signal,
  maxAnswer = 36000
}) {
  const isMarketOrSector = !focus || focus.kind === "market" || focus.kind === "sector";
  const targetLabel = !focus || focus.kind === "market"
    ? "A股大盘"
    : focus.kind === "sector"
      ? `${focus.name}板块`
      : `${focus.name}（${focus.code}）`;

  const resultsByTool = new Map();
  for (const item of packedInitialResults) {
    if (item?.tool) resultsByTool.set(item.tool, item);
  }

  const experts = isMarketOrSector
    ? buildMarketExperts(targetLabel, clock, { skillsText, memory })
    : buildStockExperts(targetLabel, clock, { skillsText, memory });

  // Stage 2: 并行调度 4 位专家独立整理硬证据（带 1 次瞬时 TLS/网络重试，绝不让偶发网络抖动丢席位）
  const expertStep = {
    kind: "tools",
    thought: `四席专家并行深研「${targetLabel}」硬数据证据`,
    calls: experts.map(exp => ({
      tool: `expert:${exp.id}`,
      name: exp.name,
      args: "硬数据深研中",
      status: "running",
      summary: ""
    }))
  };
  steps.push(expertStep);
  emit();

  const runExpertOnce = async (exp, userMsg) => ai.chat({
    system: exp.system,
    user: userMsg,
    json: false,
    temperature: 0.35,
    maxTokens: 2800,
    signal
  });

  const failures = [];
  const settled = await Promise.allSettled(experts.map(async (exp, idx) => {
    signal?.throwIfAborted();
    const dataPayload = sliceDataForTools(resultsByTool, exp.tools, fitJson, 18000);
    const userMsg = [
      `用户问题：${question}`,
      ...(userContext ? [`用户持仓/背景上下文：${JSON.stringify(userContext)}`] : []),
      ...(adviceHistory ? [`历史建议与事后核对参考：${JSON.stringify(adviceHistory)}`] : []),
      `专属实盘与F10数据包（JSON）：\n${dataPayload}`
    ].join("\n\n");
    try {
      let content;
      try {
        content = await runExpertOnce(exp, userMsg);
      } catch (firstErr) {
        if (signal?.aborted || firstErr?.name === "AbortError" || !isRetryableTransportError(firstErr)) throw firstErr;
        expertStep.calls[idx].args = "瞬时波动重试中";
        emit();
        content = await runExpertOnce(exp, userMsg);
      }
      const text = clip(content, 4500);
      if (!text) throw new Error("专家返回为空");
      expertStep.calls[idx].status = "ok";
      expertStep.calls[idx].args = "完成";
      expertStep.calls[idx].summary = `产出 ${[...text].length} 字证据档案`;
      emit();
      return { id: exp.id, name: exp.name, title: exp.title, ok: true, content: text };
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError") throw error;
      expertStep.calls[idx].status = "failed";
      expertStep.calls[idx].args = "未返回";
      expertStep.calls[idx].summary = oneLine(error?.message || "专家调用失败", 60);
      emit();
      failures.push(error);
      return { id: exp.id, name: exp.name, title: exp.title, ok: false, content: "", error: oneLine(error?.message || "未返回", 60) };
    }
  }));

  signal?.throwIfAborted();
  const expertReports = settled.map((res, idx) => (
    res.status === "fulfilled"
      ? res.value
      : { id: experts[idx].id, name: experts[idx].name, title: experts[idx].title, ok: false, content: "", error: oneLine(res.reason?.message || "调用失败", 60) }
  ));
  const okReports = expertReports.filter(item => item.ok && item.content);
  if (!okReports.length) {
    // 四席全失败多半是同一个原因（额度不足、令牌无效、模型不可用、冷却中、限流）：优先把具体的账户/配置/限流错误码报出去，
    // 否则界面只看到「请重试」或空返回，用户会对着欠费反复重试，「前往 AI 设置」的入口也不会出现。
    const coded = failures.find(error => typeof error?.code === "string" && /^AI_[A-Z_]+$/.test(error.code) && error.code !== "AI_EMPTY")
      || failures.find(error => typeof error?.code === "string" && /^AI_[A-Z_]+$/.test(error.code));
    if (coded) throw coded;
    throw new Error("四席专家均未返回有效分析，请重试或切换模型");
  }

  // Stage 3: 首席投资官（CIO）自由综合研判（围绕用户真正的问题抓住主矛盾，绝不套固定编号/填表模板）
  const editorStep = {
    kind: "answer",
    thought: `首席投资官正在综合 ${okReports.length}/${experts.length} 席分析，形成针对性研判…`,
    calls: []
  };
  steps.push(editorStep);
  emit();

  const cioSystem = isMarketOrSector
    ? `你是「A股雷达」首席投资官（CIO），刚刚听取了 4 位专家对「${targetLabel}」的独立分析。
请紧扣「用户原始问题」，写一份观点鲜明、数据扎实、读起来像真人投研负责人内部分享的纯 Markdown 深度研判（不输出 JSON，不写免责声明）。

核心要求：
- **绝不套固定模板**：不要按一成不变的编号章节（如 00/01/02/03）、固定四选一口号或千篇一律的大表来凑格式！请你自己抓住当前「${targetLabel}」最核心的主矛盾，自由决定文章结构、小标题、行文节奏、篇幅详略，只在数字对比密集的地方自然用简洁表格。
- **直接回应用户问题、拒绝骑墙**：不要把“涨了做多、震荡高抛低吸、跌了防守”三套废话平均摊开；直白给出你的核心判断、最值得关注的主攻方向与最该避开的坑、关键指数点位/情绪阈值，以及失效条件（盘面出现什么信号说明判断错了）。
- **去重提炼**：四席专家的原始分析已单独收纳在页面的折叠抽屉里，这里只提炼真正影响决策的主逻辑与关键实盘数据，避免堆砌重复。${skillsText ? `\n\n用户指定分析打法参考（请直接说明符合或不符合）：\n${skillsText}` : ""}
- **数据诚实**：所有数字、点位、股票名必须忠实于专家报告，缺项直说未取到，绝不编造；不给具体仓位比例；当前北京时间 ${clock.text}（${clock.session}）。`
    : `你是「A股雷达」首席投资官（CIO），刚刚听取了 4 位专家对「${targetLabel}」的独立分析。
请紧扣「用户原始问题」，写一份观点鲜明、数据扎实、读起来像真人买方投研负责人面对面讲透的纯 Markdown 深度分析（不输出 JSON，不写免责声明）。

核心要求：
- **绝不套固定模板**：不要每次都按固定编号章节（如 00/01/02/03）、固定四选一口号或强行铺满四张大表来写！请根据用户到底问了什么（如全面分析、多空辩论、深度拆解或持仓权衡）以及「${targetLabel}」眼下真正的主矛盾，完全由你自己决定文章结构、小标题、语气节奏、篇幅长短以及哪些关键数据适合用表格呈现。
- **观点鲜明、不做骑墙废话**：不要“激进派说买、保守派说不买”，也不要同时推销相互打架的两套方案。直白给出你对现阶段的态度与核心逻辑、最致命的风险/分歧在哪、未持有者与已持有者（如有用户成本价请结合成本价）分别怎么应对、关键价位与盈亏比（R:R），以及清晰的失效条件（什么价位或事实出现说明判断错了）。
- **去重提炼**：四席专家的原始分析已单独收纳在页面的折叠抽屉里，正文只需把最能支撑判断的财务、估值、同业、筹码或资金硬数据有机融进来，把最容易误读的数据陷阱讲清楚，不必机械搬运所有原始明细。${skillsText ? `\n\n用户指定分析打法参考（请结合数据直接说明符合或不符合）：\n${skillsText}` : ""}
- **数据诚实**：所有数字、价位、评级必须严格来自四席专家汇报，缺项直说“未取到”，绝不编造；不承诺收益，不给具体仓位比例；当前北京时间 ${clock.text}（${clock.session}）。`;

  const expertBundle = expertReports.map(item => (
    item.ok
      ? `### ${item.title}\n\n${item.content}`
      : `### ${item.title}\n\n> 本席位本次未能返回（${item.error || "接口超时"}），研判基于其余席位数据完成。`
  )).join("\n\n---\n\n");

  const onEditorToken = typeof onStream === "function"
    ? (_delta, acc) => {
        if (acc) onStream({ phase: "token", raw: acc, mode: "plain" });
      }
    : undefined;

  const editorSynthesis = clip(await ai.chat({
    system: cioSystem,
    user: [
      `用户原始问题：${question}`,
      ...(userContext ? [`用户背景上下文：${JSON.stringify(userContext)}`] : []),
      `以下是四位专家的独立分析笔记：\n\n${expertBundle}`
    ].join("\n\n"),
    json: false,
    temperature: 0.4,
    maxTokens: 6500,
    signal,
    ...(onEditorToken ? { onToken: onEditorToken } : {})
  }), maxAnswer);

  if (!editorSynthesis) {
    throw new Error("首席投资官未能生成综合分析，请重试");
  }

  editorStep.thought = `已综合 ${okReports.length}/${experts.length} 席分析完成研判`;
  emit();

function inferFallbackStance(synthesis = "") {
  const head = String(synthesis || "").slice(0, 320);
  if (/【现在可买】|【进攻主线】|明确偏多|值得买入|积极进攻|逢低布局|建议买入/.test(head)) return "偏多";
  if (/【坚决回避|【全面防守|坚决回避|建议回避|逢高离场|偏空|不建议碰/.test(head)) return "回避";
  return "中性";
}

function clipForStage4Extraction(text, maxChars = 6500) {
  const full = String(text || "").trim();
  if ([...full].length <= maxChars) return full;
  const chars = [...full];
  const head = chars.slice(0, 3500).join("");
  const tail = chars.slice(-2800).join("");
  return `${head}\n\n…[中间明细表格已省略，保留首尾核心结论与关键价位]…\n\n${tail}`;
}
  // Stage 4: 轻量结构化元数据提取（立场、把握、追问、交易计划、打法结论与风控自查）
  const contrarianReport = !isMarketOrSector
    ? expertReports.find(item => item.id === "contrarian_risk_plan" && item.ok && item.content)
    : null;
  const contrarianSummary = contrarianReport ? clip(contrarianReport.content, 1800) : "";
  let meta = {};
  try {
    const metaSystem = `你是结构化交易决策提取器。根据下方首席投资官（CIO）的分析正文${contrarianSummary ? "以及逆向排雷官的独立风控摘要" : ""}，忠实提取结构化 JSON（绝不改写原观点，绝不编造正文未出现过的价位）。
立场与动作映射：如果正文主张现价可买/积极看多 → stance="偏多", plan.action="buy"；如果认为方向偏多但现价不宜追高、应等回踩低吸 → stance="偏多"或"中性", plan.action="watch"（并在 entryLow/entryHigh 填入等待低吸区）；如果建议持有观望、没仓暂不碰 → stance="中性", plan.action="hold"或"watch"；如果明确看空或建议回避/离场 → stance="回避"或"偏空", plan.action="avoid"或"sell"。${contrarianSummary ? "\n风控融合：若下方附有「逆向排雷与主矛盾裁判官」独立排雷摘要，请将其指出的财务/筹码/赔率硬伤与反对理由提炼进 riskReview（无硬伤填 pass；存在明显瑕疵或需降级把握填 downgrade；存在致命硬伤或风险显著大于收益填 veto，reasons 保留带具体数字的要点）。" : ""}
只输出 JSON：{"stance":"偏多|中性|偏空|回避|不适用","confidence":"高|中|低","focus":${focus ? JSON.stringify(focus) : "null"},"followUps":["追问1(≤20字)","追问2","追问3"],"memoryCandidates":[],"plan":${focus && (!focus.kind || focus.kind === "stock" || focus.kind === "etf") ? '{"action":"buy|add|hold|reduce|sell|watch|avoid","horizon":"1d|3d|5d|10d|swing","entryLow":0,"entryHigh":0,"stopLoss":0,"targetPrice":0,"invalidation":"失效条件","watch":["监控条件"],"reason":"一句话核心依据"}' : "null"},"riskReview":{"verdict":"pass|downgrade|veto","reasons":["风险点"]}${skills.length ? `,"skillVerdicts":[{"skill":"打法名称","verdict":"符合|接近|不符合|不适用","reason":"≤50字依据"}]` : ""}}。
注意：plan 里的价格若正文未明确给出具体数字则填 null；大盘/板块时 plan 填 null。`;
    const extracted = await ai.chat({
      system: metaSystem,
      user: [
        `用户问题：${question}\n关注对象：${JSON.stringify(focus || null)}${skills.length ? `\n指定打法：${skills.map(s => s.name).join("、")}` : ""}`,
        `CIO 综合分析：\n${clipForStage4Extraction(editorSynthesis, 6500)}`,
        ...(contrarianSummary ? [`逆向排雷与主矛盾裁判官独立排雷摘要：\n${contrarianSummary}`] : [])
      ].join("\n\n"),
      json: true,
      temperature: 0.1,
      maxTokens: 900,
      signal
    });
    if (isRecord(extracted)) meta = extracted;
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw error;
  }

  let resolvedRiskReview = isRecord(meta.riskReview) ? meta.riskReview : null;
  if (contrarianSummary) {
    if (resolvedRiskReview && ["pass", "downgrade", "veto"].includes(resolvedRiskReview.verdict)) {
      resolvedRiskReview = { ...resolvedRiskReview, independent: true };
    } else if (isRecord(meta.plan) && ["buy", "add"].includes(meta.plan.action)) {
      const fallbackVerdict = /一票否决|坚决回避|严禁买入|致命硬伤/.test(contrarianSummary)
        ? "veto"
        : /不宜追高|谨防|隐患|背离|风险|压力|减持|亏损/.test(contrarianSummary)
          ? "downgrade"
          : "pass";
      const reasonLine = oneLine(contrarianSummary.replace(/^#+\s*/gm, ""), 50);
      resolvedRiskReview = {
        verdict: fallbackVerdict,
        reasons: fallbackVerdict === "pass" || !reasonLine ? [] : [reasonLine],
        independent: true
      };
    }
  }

  return {
    answer: editorSynthesis,
    expertReports: expertReports.map(item => ({
      id: item.id,
      name: item.name,
      title: item.title,
      ok: item.ok,
      ...(item.ok ? { content: clip(item.content, 4200) } : { error: item.error || "未返回" })
    })),
    stance: meta.stance || inferFallbackStance(editorSynthesis),
    confidence: meta.confidence || "中",
    focus: meta.focus || focus || null,
    followUps: Array.isArray(meta.followUps) ? meta.followUps : [],
    memoryCandidates: Array.isArray(meta.memoryCandidates) ? meta.memoryCandidates : [],
    plan: isRecord(meta.plan) ? meta.plan : null,
    riskReview: resolvedRiskReview,
    contrarianRiskReviewed: Boolean(contrarianSummary),
    skillVerdicts: Array.isArray(meta.skillVerdicts) ? meta.skillVerdicts : []
  };
}

module.exports = { runMultiExpertResearch, buildStockExperts, buildMarketExperts };
