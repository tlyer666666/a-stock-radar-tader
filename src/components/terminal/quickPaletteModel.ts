export type PaletteEntry =
  | {
      id: string;
      kind: "view";
      title: string;
      subtitle: string;
      keywords: string;
      badge?: string;
      viewId: string;
    }
  | {
      id: string;
      kind: "command";
      title: string;
      subtitle: string;
      keywords: string;
      badge?: string;
      commandId: string;
    }
  | {
      id: string;
      kind: "stock";
      title: string;
      subtitle: string;
      keywords: string;
      badge?: string;
      security: Security;
    };

export type PaletteActionItem = {
  id: string;
  label: string;
  group: string;
  keywords?: string;
  shortcut?: string;
};

/** 全站工作区拼音首字母、全拼与 A 股交易员高频俗语检索词表，让 ⌘K 支持如 zb/炸板、kzz/转债、zt/做T、fp/复盘 秒跳。 */
export const WORKSPACE_PALETTE_META: Readonly<Record<string, { keywords: string; shortcut?: string }>> = {
  cockpit: { keywords: "jrjsc jiaoshicang cockpit panqian panzhong shoupan kanpan 驾驶舱 看盘 盘前 盘中", shortcut: "⌘1" },
  dashboard: { keywords: "ztjk zhangting daban lianban fengdan limitup 涨停池 打板 连板 封单", shortcut: "⌘2" },
  "t-assistant": { keywords: "ztzs zuot t0 t+0 rinei gaopaidixi 做t 日内 高抛低吸 分时做t" },
  "previous-limit-up-failed": { keywords: "zbgc zhaban duanban huifeng damian 炸板 断板 回封 大面 核按钮" },
  favorites: { keywords: "zxjk zixuan dingpan yujing 自选股 盯盘 预警 条件单", shortcut: "⌘3" },
  holdings: { keywords: "ccg chicang chengben yingkui cangwei 持仓 成本 盈亏 仓位 记账", shortcut: "⌘4" },
  watchlist: { keywords: "gcp guanchachi shiri 十日观察 股票池 涨停跟踪" },
  sectors: { keywords: "bkqd bankuai ticai gainian hangye zhuxian 板块 题材 概念 行业 主线 风口" },
  beijing: { keywords: "bjs beijiaosuo bj 30cm 920 北证 北交所" },
  bonds: { keywords: "kzz kezhuanzhai zhuanzhai yaozhai t0 转债 可转债 妖债" },
  etf: { keywords: "etf jijin kuanji kuajing t0 lundong 基金 宽基 跨境 轮动" },
  hsgt: { keywords: "hsgt hushengangtong beixiang ganggutong 北向 港股通 南向 外资" },
  news: { keywords: "zxzx zixun gonggao kuaixun xiaoxi 资讯 公告 快讯 消息 利好 利空" },
  notes: { keywords: "sxj suixinji biji beimang tixing 随心记 笔记 备忘 盘中提醒" },
  signals: { keywords: "xg clxg xuangu celue qushi 选股 策略选股 趋势雷达", shortcut: "⌘5" },
  "ai-picks": { keywords: "aixg aixuangu dafen duomoxing AI选股 多模型打分 共振" },
  factors: { keywords: "dyzxg duoyinzi yinzi caiwu jibenmian 多因子 基本面 财务选股" },
  "ai-agent": { keywords: "aiwg wengu zhengu duihua AI问股 诊股 投研助手", shortcut: "⌘6" },
  decision: { keywords: "gzhd genzong hedui yanzheng 跟踪核对 建议跟踪 轮动" },
  compare: { keywords: "dgdb duoguduibi duibi pk 多股对比 横向PK 同行对比" },
  review: { keywords: "zyfp fupan wanpan shoupanfupan 专业复盘 复盘 晚盘 市场情绪" },
  backtest: { keywords: "hcyz huice shicebang shenglv zuhehuice 回测 策略实测榜 组合回测 胜率" },
  settings: { keywords: "sjy shezhi ai token key fuyao 设置 数据源 扶摇 密钥 备份" }
};

export function buildPaletteEntries(input: {
  query: string;
  views: PaletteActionItem[];
  commands: PaletteActionItem[];
  holdings: HoldingItem[];
  favorites: WatchItem[];
  watchlist: WatchItem[];
  recentStocks?: Security[];
  remoteStocks?: Security[];
  privacyMask?: boolean | undefined;
}): PaletteEntry[] {
  const q = String(input.query || "").trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const entries: PaletteEntry[] = [];
  const seenCodes = new Set<string>();

  const pushStock = (sec: Security, role: string, badge?: string) => {
    if (!sec?.code || seenCodes.has(sec.code)) return;
    seenCodes.add(sec.code);
    const title = `${sec.name || sec.code} (${sec.code})`;
    entries.push({
      id: `stock-${sec.code}`,
      kind: "stock",
      title,
      subtitle: role,
      keywords: `${sec.code} ${sec.name || ""} ${sec.marketName || ""} ${role}`.toLowerCase(),
      ...(badge ? { badge } : {}),
      security: sec
    });
  };

  // Prioritize holdings -> favorites -> watchlist -> recent viewed -> remote search hits -> views -> commands.
  for (const h of input.holdings) {
    pushStock(h, `持仓 · 成本 ${input.privacyMask ? "****" : h.costPrice.toFixed(2)}`, "持仓");
  }
  for (const f of input.favorites) {
    pushStock(f, "自选股", "自选");
  }
  for (const w of input.watchlist) {
    pushStock(w, `观察池${w.observationNode ? ` · ${w.observationNode}` : ""}`, "观察");
  }
  for (const rec of input.recentStocks || []) {
    pushStock(rec, rec.marketName ? `最近浏览 · ${rec.marketName}` : "最近浏览个股", "最近");
  }
  for (const r of input.remoteStocks || []) {
    pushStock(r, r.marketName || "全市场搜索", "个股");
  }

  for (const view of input.views) {
    const meta = WORKSPACE_PALETTE_META[view.id];
    const shortcut = view.shortcut || meta?.shortcut;
    entries.push({
      id: `view-${view.id}`,
      kind: "view",
      title: view.label,
      subtitle: `${view.group} · 切换工作区`,
      keywords: `${view.id} ${view.label} ${view.group} ${view.keywords || ""} ${meta?.keywords || ""}`.toLowerCase(),
      ...(shortcut ? { badge: shortcut } : {}),
      viewId: view.id
    });
  }

  for (const cmd of input.commands) {
    entries.push({
      id: `cmd-${cmd.id}`,
      kind: "command",
      title: cmd.label,
      subtitle: cmd.group,
      keywords: `${cmd.id} ${cmd.label} ${cmd.group} ${cmd.keywords || ""}`.toLowerCase(),
      badge: cmd.shortcut || "快捷",
      commandId: cmd.id
    });
  }

  if (!q) {
    // Empty query highlights recent/personal stocks first (up to 8) + top workspaces & commands.
    const stocks = entries.filter(e => e.kind === "stock").slice(0, 8);
    const commandsTop = entries.filter(e => e.kind === "command" && e.commandId === "resume-analysis");
    const others = entries.filter(e => e.kind !== "stock" && !(e.kind === "command" && e.commandId === "resume-analysis"));
    return [...commandsTop, ...stocks, ...others].slice(0, 26);
  }

  const scored = entries
    .map(entry => {
      const titleLower = entry.title.toLowerCase();
      let score = 0;
      if (entry.kind === "stock" && entry.security.code === q) score = 100;
      else if (titleLower === q) score = 95;
      else if (titleLower.startsWith(q)) score = 80;
      else if (titleLower.includes(q)) score = 60;
      else if (entry.keywords.includes(q)) score = 45;
      else if (tokens.length > 1 && tokens.every(tok => titleLower.includes(tok) || entry.keywords.includes(tok))) {
        score = 40;
      }
      if (score > 0 && entry.kind === "stock" && (entry.badge === "持仓" || entry.badge === "最近")) {
        score += 3;
      }
      return score > 0 ? { entry, score } : null;
    })
    .filter((item): item is { entry: PaletteEntry; score: number } => Boolean(item))
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, 20).map(item => item.entry);
}
