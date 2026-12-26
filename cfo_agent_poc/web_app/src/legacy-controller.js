// 图标表由 main.jsx 挂到 window 上：这个文件不能加 import（原因见 ownerMeta 上面的注释）。
const PHOSPHOR_ICONS = window.cfoPhosphorIcons || {};

/** Phosphor 图标（regular 字重）。图形在 phosphor-icons.js，线宽和填充在 styles.css 的 svg.ph 段。 */
function ph(name, className = "") {
  return `<svg class="ph${className ? ` ${className}` : ""}" viewBox="0 0 256 256" aria-hidden="true" focusable="false">${PHOSPHOR_ICONS[name] || PHOSPHOR_ICONS["dots-three-circle"]}</svg>`;
}

const currency = new Intl.NumberFormat("zh-CN", {
  style: "currency",
  currency: "CNY",
  maximumFractionDigits: 2,
});

const compactCurrency = new Intl.NumberFormat("zh-CN", {
  style: "currency",
  currency: "CNY",
  maximumFractionDigits: 0,
});

/**
 * 账本时区：账单截图上的时间是北京时间，统计口径也按它算，与浏览器所在时区无关。
 * 实际值以服务端快照的 ledger_timezone（CFO_LEDGER_TZ）为准，这里只是兜底。
 */
const DEFAULT_LEDGER_TIME_ZONE = "Asia/Shanghai";

const paymentAppNames = {
  wechat: "微信",
  alipay: "支付宝",
};

const chatAvatarAssets = {
  user: new URL("../assets/avatar-user.png", import.meta.url).href,
  agent: new URL("../assets/avatar-cfo.png", import.meta.url).href,
};

// 类别色板只服务于数据编码（构成条、权重条、流水色点），不参与界面配色。
// 同一个分类在所有视图里必须是同一个颜色，切换周期也不能变色，所以按 key 定色。
const CATEGORY_PALETTE = [
  "var(--cat-1)",
  "var(--cat-2)",
  "var(--cat-3)",
  "var(--cat-4)",
  "var(--cat-5)",
  "var(--cat-6)",
  "var(--cat-7)",
];

// 取色顺序，不是随便排的：构成条只画金额最高的 6 类，所以把「通常占比靠前」的
// 分类排在最前面，它们就必然落在不同色槽上。
//
// 这里原先用 key 的哈希取色，26 个分类砸进 7 个槽，分布还极不均匀——
// 实测账本里 top6 只拿到 3 个颜色（外卖和数字服务同色，演出票务、网购、
// 通信充值三个同色）。哈希的「稳定」只保证同一分类不变色，
// 完全不保证同屏的几个分类不撞色。
const CATEGORY_COLOR_ORDER = [
  "food_delivery",
  "entertainment",
  "ecommerce",
  "digital_services",
  "car_charging",
  "telecom",
  "groceries",
  "books",
  "parking",
  "utilities",
  "lottery",
  "personal_transfer",
  "leisure_travel",
  "coffee_tea",
  "fruit",
  "education",
  "healthcare",
  "general_shopping",
  "transport",
  "bakery",
  "property",
  "stationery",
  "auto",
  "credit_repayment",
  "investment",
];

const CATEGORY_COLOR_INDEX = new Map(CATEGORY_COLOR_ORDER.map((key, index) => [key, index]));

function categoryColor(key) {
  const configured = state.categories.find((item) => item.id === key)?.color_token;
  if (configured) return `var(--${configured})`;
  const value = String(key || "uncategorized");
  // 「未分类」和「其他」共用中性灰：它们是兜底桶，不该抢真实分类的颜色。
  if (value === "uncategorized") return "var(--cat-8)";

  const index = CATEGORY_COLOR_INDEX.get(value);
  if (index !== undefined) return CATEGORY_PALETTE[index % CATEGORY_PALETTE.length];

  // 新分类还没进上面的顺序表时的兜底，保证至少是稳定的。
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return CATEGORY_PALETTE[hash % CATEGORY_PALETTE.length];
}

function leastUsedCategoryColor() {
  const options = state.categoryAllowedColors;
  if (!options || !options.length) return "cat-1";
  const counts = new Map(options.map((color) => [color, 0]));
  state.categories.forEach((item) => {
    if (counts.has(item.color_token)) counts.set(item.color_token, counts.get(item.color_token) + 1);
  });
  return options.reduce((best, color) => (counts.get(color) < counts.get(best) ? color : best), options[0]);
}

const ledgerPageSize = 10;
const budgetStorageKey = "ericCfoBudgets";
const defaultBudgets = {
  day: 100,
  week: 700,
  month: 3000,
};

const ICONS = {
  empty: ph("tray"),
  filter: ph("funnel"),
  spark: ph("chart-line-up"),
  mail: ph("envelope-simple"),
  alert: ph("warning-circle"),
};

function normalizeBudgets(saved = {}) {
  return {
    day: Number(saved.day) > 0 ? Number(saved.day) : defaultBudgets.day,
    week: Number(saved.week) > 0 ? Number(saved.week) : defaultBudgets.week,
    month: Number(saved.month) > 0 ? Number(saved.month) : defaultBudgets.month,
  };
}

function readLocalBudgets() {
  try {
    const raw = localStorage.getItem(budgetStorageKey);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** 账户的预算存在服务端；本地缓存只在演示模式和服务端读回来之前兜底。 */
function loadBudgetConfig() {
  return normalizeBudgets(readLocalBudgets() || {});
}

let state = {
  transactions: [],
  categories: [],
  categoryVersion: 0,
  categoryPrimaryLimit: 5,
  categoryAllowedIcons: [],
  categoryAllowedColors: [],
  categorySelectedId: null,
  categoryDraftNew: false,
  categorySearch: "",
  categorySaving: false,
  categoryStatus: "",
  categoryStatusKind: "",
  categoryConfirm: null,
  generatedAt: null,
  ledgerTimeZone: DEFAULT_LEDGER_TIME_ZONE,
  period: "month",
  // 自然周期（周 / 月 / 年）相对于当期的步进偏移：0 = 当期进行中，负数 = 往过去回退 N 期。
  periodOffset: 0,
  // 自定义区间 { start, end }，两端都是当天零点，end 为闭区间的最后一天。
  // period === "custom" 时它就是全站唯一的时间尺度。
  customRange: null,
  // 从自定义切回去时落到哪一档及对应偏移。
  lastPresetPeriod: "month",
  lastPresetOffset: 0,
  // 区间选择面板的视图模式（ym = 按年月 / custom = 自定义）与年份游标。
  rangeModalTab: "ym",
  rangeJumpYear: null,
  rangeDraft: null,
  rangeCursor: null,
  rangeHoverKey: null,
  rangeFocusKey: null,
  filter: "all",
  merchantFocus: "",
  categoryStackExpanded: false,
  ledgerFilterExpanded: false,
  ledgerFilterSearch: "",
  // 分类是从筛选栏以外选中的（支出去向、分析卡片、更多分类弹层）时，把它的胶囊临时提到「全部」后面：
  // 窄屏上筛选栏横向滚动，排在后面的胶囊会落在屏幕外，用户既看不到选中了谁，也没法再点一下取消。
  ledgerFilterPromoted: false,
  ledgerPage: 1,
  ledgerAmountSort: "date",
  chatHistory: [],
  chatBusy: false,
  starterBatchIndex: 0,
  billDrafts: new Map(),
  voiceActive: false,
  voiceTranscribing: false,
  voiceBackendStatus: null,
  captureBusy: false,
  capturePollTimer: 0,
  freshUploadToken: null,
  snapshotLoadedAt: 0,
  budgets: loadBudgetConfig(),
  trendMode: "month",
  activeTrendSeries: [],
  trendSelected: null,
  // 图表窗口的终点。null = 到今天为止；下钻区翻页翻出窗口时才会被挪到过去。
  trendWindowEnd: null,
  // 周 / 月下钻里选中的那一天（dateKey），年下钻里选中的那一个月（YYYY-MM），右栏明细跟着它走。
  trendDayKey: null,
  trendMonthKey: null,
  classificationPendingCount: 0,
  activeEvidenceUid: null,
  evidencePayload: null,
  evidenceEditing: false,
  evidenceDraftCategory: null,
  evidenceDraftFields: null,
  evidenceCategoryPickerOpen: false,
  evidenceSaving: false,
  evidenceDeleteConfirm: false,
  evidenceDeleting: false,
  evidenceOrigin: null,
  returnFocusElement: null,
  chatExpanded: false,
  chatReturnFocusElement: null,
  chatReturnScrollPosition: null,
  chatTransitionCancel: null,
  profileReport: null,
  profileReportStale: false,
  profileReportBusy: false,
  profileReportIndex: 0,
  profileReportPageCount: 0,
  profileReportStageTimer: null,
  profileReportScrollFrame: null,
  // 「试试问」当前抽中的模板 id。文案不存这里：切时段时要用新作用域现场重算。
  promptPicks: [],
  // 这批是在哪个时段下抽的：切了时段才允许插队问题顶掉原来的
  promptPicksScope: null,
  // 快捷提问的三档：guess=猜你想问 / preset=常用 / mine=我的。
  // promptTab 是用户选的那一档（会记住），promptTabActive 是这次渲染真正显示的那一档
  // ——两者只在「选的那档暂时抽不出东西」时不一致。
  promptTab: loadPromptTab(),
  promptTabActive: loadPromptTab(),
  // 上一次渲染时轨道说的是哪一段。只有它变了才放重调动效——后台补分类的轮询
  // 每隔几秒就重渲染一次，跟着放就成了没来由的闪烁。
  promptRailScope: null,
  // 「换一批」「切档」这类用户主动换内容的一次性标记，用完即清。
  promptRailPulse: false,
  // 排序动效进行中：期间不重画分类列表，否则正在滑动的行会被换成新节点。
  categoryReorderAnimating: false,
  categoryReorderTimer: null,
  customPrompts: [],
  customPromptLimit: 12,
  // 管理弹窗里正在编辑的那条 id；null 表示表单处于「新建」状态。
  promptEditing: null,
  promptConfirm: null,
  // 上一次渲染「我的」用的是哪个时段。切时段那一下要让跟随类胶囊动一次。
  promptStatus: "",
  promptStatusKind: "success",
  hasLoaded: false,
};

function $(id) {
  return document.getElementById(id);
}

const reducedMotionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
const transitionWatchers = new WeakMap();

function prefersReducedMotion() {
  return Boolean(reducedMotionQuery?.matches);
}

/**
 * 以真实的 transitionend 作为状态清理时机；fallback 只防止节点被替换、
 * 浏览器丢失事件等异常路径，不再承担视觉节奏。
 */
function afterTransition(element, callback, options = {}) {
  if (!element) {
    callback();
    return () => {};
  }

  transitionWatchers.get(element)?.();
  let settled = false;
  let fallbackTimer = 0;
  const property = options.property || "transform";
  const finish = () => {
    if (settled) return;
    settled = true;
    window.clearTimeout(fallbackTimer);
    element.removeEventListener("transitionend", handleEnd);
    transitionWatchers.delete(element);
    callback();
  };
  const cancel = () => {
    if (settled) return;
    settled = true;
    window.clearTimeout(fallbackTimer);
    element.removeEventListener("transitionend", handleEnd);
    transitionWatchers.delete(element);
  };
  const handleEnd = (event) => {
    if (event.target === element && (!property || event.propertyName === property)) finish();
  };

  transitionWatchers.set(element, cancel);
  if (prefersReducedMotion()) {
    requestAnimationFrame(finish);
    return cancel;
  }

  element.addEventListener("transitionend", handleEnd);
  fallbackTimer = window.setTimeout(finish, options.fallback ?? 480);
  return cancel;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => {
    const map = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return map[char];
  });
}

function recoveryMessage(error, action) {
  const message = String(error?.message || "").trim();
  if (error instanceof TypeError || /Failed to fetch|NetworkError|fetch/i.test(message)) {
    return `${action}失败，请确认本地服务仍在运行后重试。`;
  }
  return message || `${action}失败，请稍后重试。`;
}

function renderInlineMarkdown(value) {
  const codeSpans = [];
  let html = escapeHtml(value).replace(/`([^`]+)`/g, (_, code) => {
    const token = `@@CODE_SPAN_${codeSpans.length}@@`;
    codeSpans.push(`<code>${escapeHtml(code)}</code>`);
    return token;
  });

  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => {
    return `<a href="${href}" target="_blank" rel="noreferrer">${label}</a>`;
  });
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  html = html.replace(/(^|[^\*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  codeSpans.forEach((code, index) => {
    html = html.replace(`@@CODE_SPAN_${index}@@`, code);
  });
  return html;
}

function isMarkdownTableSeparator(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitMarkdownTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function renderMarkdownTable(lines) {
  const headers = splitMarkdownTableRow(lines[0]);
  const rows = lines.slice(2).map(splitMarkdownTableRow);
  return `
    <div class="markdown-table-wrap">
      <table>
        <thead>
          <tr>${headers.map((cell) => `<th>${renderInlineMarkdown(cell)}</th>`).join("")}</tr>
        </thead>
        <tbody>
          ${rows.map((row) => `<tr>${row.map((cell) => `<td>${renderInlineMarkdown(cell)}</td>`).join("")}</tr>`).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderMarkdown(text) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = line.match(/^```(\w+)?\s*$/);
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }

    if (line.includes("|") && index + 1 < lines.length && isMarkdownTableSeparator(lines[index + 1])) {
      const tableLines = [line, lines[index + 1]];
      index += 2;
      while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
        tableLines.push(lines[index]);
        index += 1;
      }
      blocks.push(renderMarkdownTable(tableLines));
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const level = Math.min(heading[1].length + 3, 6);
      blocks.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      blocks.push(`<blockquote>${quoteLines.map(renderInlineMarkdown).join("<br>")}</blockquote>`);
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*]\s+/, ""));
        index += 1;
      }
      blocks.push(`<ul>${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+\.\s+/, ""));
        index += 1;
      }
      blocks.push(`<ol>${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join("")}</ol>`);
      continue;
    }

    const paragraph = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^```/.test(lines[index]) &&
      !/^(#{1,3})\s+/.test(lines[index]) &&
      !/^\s*>\s?/.test(lines[index]) &&
      !/^\s*[-*]\s+/.test(lines[index]) &&
      !/^\s*\d+\.\s+/.test(lines[index]) &&
      !(lines[index].includes("|") && index + 1 < lines.length && isMarkdownTableSeparator(lines[index + 1]))
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    blocks.push(`<p>${paragraph.map(renderInlineMarkdown).join("<br>")}</p>`);
  }

  return blocks.join("");
}

/**
 * 回答完成后只确认一次“结果已到达”，不再拆字等待。
 * Markdown、表格和长段落保持完整排版，避免逐字动画拖慢阅读。
 */
function animateSplitText(node) {
  if (!node || prefersReducedMotion()) return;
  node.classList.remove("answer-result-in");
  requestAnimationFrame(() => {
    node.classList.add("answer-result-in");
    node.addEventListener("animationend", () => node.classList.remove("answer-result-in"), { once: true });
  });
}

function setMessageContent(node, role, text, options = {}) {
  if (role === "agent") {
    node.classList.add("markdown-message");
    node.classList.remove("answer-result-in");
    node.innerHTML = renderMarkdown(text);
    if (options.split) animateSplitText(node);
    return;
  }
  node.classList.remove("answer-result-in");
  node.textContent = text;
  if (options.split) animateSplitText(node);
}

function parseDate(value) {
  return value ? new Date(value) : new Date(NaN);
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function sameDay(a, b) {
  return dateKey(a) === dateKey(b);
}

function startOfWeek(date) {
  const start = new Date(date);
  const day = start.getDay() || 7;
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - day + 1);
  return start;
}

const LEDGER_CLOCK_OPTIONS = {
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
};
let ledgerClock = { zone: null, formatter: null };

/** 账本时区的时钟格式化器：按时区缓存复用，时区变了才重建。 */
function ledgerClockFormatter() {
  const zone = state.ledgerTimeZone || DEFAULT_LEDGER_TIME_ZONE;
  if (ledgerClock.zone === zone) return ledgerClock.formatter;
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-US", { ...LEDGER_CLOCK_OPTIONS, timeZone: zone });
  } catch {
    formatter = new Intl.DateTimeFormat("en-US", { ...LEDGER_CLOCK_OPTIONS, timeZone: DEFAULT_LEDGER_TIME_ZONE });
  }
  ledgerClock = { zone, formatter };
  return formatter;
}

function getAnchorDate() {
  // 统计口径以「账本时区」的当前时间为准（默认北京时间，和支付宝/微信截图一致），
  // 不能停在最后一笔交易或快照时间，这样跨过 00:00 后，今日会自然切换到新的一天。
  // 也不能直接用 new Date()：paid_at 是不带时区的北京墙上时间，海外浏览器会把刚发生的
  // 账单当成"未来交易"过滤掉。返回值和 parseDate(paid_at) 一样，用本地字段承载账本墙上时间。
  const parts = {};
  for (const { type, value } of ledgerClockFormatter().formatToParts(new Date())) parts[type] = Number(value);
  return new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function startOfDay(date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function addMonths(date, months) {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

function daysInYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365;
}

function normalizeAmount(tx) {
  const amount = Math.abs(Number(tx.amount || 0));
  return tx.direction === "inflow" ? -amount : amount;
}

function positiveSpend(tx) {
  return Math.max(normalizeAmount(tx), 0);
}

const CORRECTION_FIELD_LABELS = {
  amount: "金额",
  paid_at: "交易时间",
  merchant: "商户",
};

/** 付出去又全额退回的单子：解析按净额记成 0，金额是对的，不是没识别出来 */
function isFullyRefunded(tx) {
  return tx?.status === "refunded" && tx?.direction !== "inflow" && Number(tx?.amount) === 0;
}

function transactionCorrectionFields(tx) {
  if (Array.isArray(tx?.correction_fields)) return tx.correction_fields;
  const missing = [];
  if (!(Number(tx?.amount) > 0) && !isFullyRefunded(tx)) missing.push("amount");
  if (Number.isNaN(parseDate(tx?.paid_at).getTime())) missing.push("paid_at");
  if (!String(tx?.merchant || "").trim()) missing.push("merchant");
  return missing;
}

function needsCorrection(tx) {
  return tx?.analysis_eligible === false || transactionCorrectionFields(tx).length > 0;
}

function correctionTransactions() {
  return state.transactions
    .filter(needsCorrection)
    .sort((a, b) => {
      const aTime = parseDate(a.captured_at || a.created_at).getTime() || 0;
      const bTime = parseDate(b.captured_at || b.created_at).getTime() || 0;
      return bTime - aTime;
    });
}

function analysisTransactions() {
  return state.transactions.filter((tx) => !needsCorrection(tx));
}

function sum(transactions) {
  return transactions.reduce((total, tx) => total + normalizeAmount(tx), 0);
}

function clamp(value, min, max) {
  const safeMax = Math.max(min, max);
  return Math.min(Math.max(value, min), safeMax);
}

/**
 * 自定义区间的半开边界 [start, end)。state.customRange.end 存的是闭区间末日，
 * 查询时统一 +1 天，和后端 compute_period_date_range 的口径保持一致。
 */
function customBounds(range = state.customRange) {
  if (!range?.start || !range?.end) return null;
  return { start: startOfDay(range.start), end: addDays(startOfDay(range.end), 1) };
}

/**
 * 统一计算当前时间尺度的半开边界 [start, end)。
 * 自然周期（周 / 月 / 年）支持负向步进 offset（0 = 当期进行中，< 0 = 历史已完结期）。
 */
function activePeriodBounds(period = state.period, offset = state.periodOffset) {
  const today = startOfDay(getAnchorDate());
  if (period === "custom") {
    const bounds = customBounds();
    return bounds
      ? { ...bounds, ongoing: bounds.start <= today && today < bounds.end, unit: "custom", offset: 0 }
      : null;
  }
  if (period === "week") {
    const start = addDays(startOfWeek(today), offset * 7);
    const end = addDays(start, 7);
    return { start, end, ongoing: offset === 0, unit: "week", offset };
  }
  if (period === "month") {
    const start = new Date(today.getFullYear(), today.getMonth() + offset, 1);
    const end = addMonths(start, 1);
    return { start, end, ongoing: offset === 0, unit: "month", offset };
  }
  if (period === "year") {
    const start = new Date(today.getFullYear() + offset, 0, 1);
    const end = new Date(start.getFullYear() + 1, 0, 1);
    return { start, end, ongoing: offset === 0, unit: "year", offset };
  }
  return null;
}

function periodFloorYear() {
  const today = startOfDay(getAnchorDate());
  const earliest = earliestTrendDate();
  return earliest ? Math.min(earliest.getFullYear(), today.getFullYear() - 1) : today.getFullYear() - 1;
}

function canStepPeriod(step, period = state.period, offset = state.periodOffset) {
  if (!["week", "month", "year"].includes(period)) return false;
  const nextOffset = offset + step;
  if (step > 0) return nextOffset <= 0;
  const target = activePeriodBounds(period, nextOffset);
  if (!target) return false;
  const floor = new Date(periodFloorYear(), 0, 1);
  return target.end > floor;
}

function scopedTransactions(period = state.period, offset = state.periodOffset) {
  const anchor = getAnchorDate();
  if (period === "all") {
    return analysisTransactions().filter((tx) => {
      const paidAt = parseDate(tx.paid_at);
      return !Number.isNaN(paidAt.getTime()) && paidAt <= anchor;
    });
  }
  const bounds = activePeriodBounds(period, offset);
  return bounds ? transactionsBetween(bounds.start, bounds.end) : [];
}

function transactionsBetween(start, end) {
  const anchor = getAnchorDate();
  return analysisTransactions().filter((tx) => {
    const paidAt = parseDate(tx.paid_at);
    return !Number.isNaN(paidAt.getTime()) && paidAt >= start && paidAt < end && paidAt <= anchor;
  });
}

function sumBetween(start, end) {
  return sum(transactionsBetween(start, end));
}

function groupByCategory(transactions) {
  return transactions.reduce((acc, tx) => {
    const key = tx.category || "uncategorized";
    if (!acc[key]) acc[key] = { amount: 0, count: 0 };
    acc[key].amount += positiveSpend(tx);
    acc[key].count += 1;
    return acc;
  }, {});
}

function topCategory(transactions) {
  return Object.entries(groupByCategory(transactions)).sort((a, b) => b[1].amount - a[1].amount)[0] || null;
}

function largest(transactions) {
  return [...transactions].sort((a, b) => positiveSpend(b) - positiveSpend(a))[0] || null;
}

/** 商户名做归并键：商户缺失时退回商品名，都没有就当作无法归并。 */
function merchantKey(tx) {
  return (tx.merchant || tx.product || "").trim();
}

/** 按商户聚合，只保留能归并的交易。 */
function groupByMerchant(transactions) {
  return transactions.reduce((acc, tx) => {
    const key = merchantKey(tx);
    if (!key) return acc;
    if (!acc[key]) acc[key] = { amount: 0, count: 0, latest: null, category: tx.category || "uncategorized" };
    acc[key].amount += positiveSpend(tx);
    acc[key].count += 1;
    const paidAt = parseDate(tx.paid_at);
    if (!Number.isNaN(paidAt.getTime()) && (!acc[key].latest || paidAt > acc[key].latest)) acc[key].latest = paidAt;
    return acc;
  }, {});
}

/** 按自然日聚合支出，用于找出周期内花得最狠的一天。 */
function groupByDay(transactions) {
  return transactions.reduce((acc, tx) => {
    const paidAt = parseDate(tx.paid_at);
    if (Number.isNaN(paidAt.getTime())) return acc;
    const key = dateKey(paidAt);
    if (!acc[key]) acc[key] = { amount: 0, count: 0, date: startOfDay(paidAt) };
    acc[key].amount += positiveSpend(tx);
    acc[key].count += 1;
    return acc;
  }, {});
}

function formatMoney(value) {
  return currency.format(Number(value || 0));
}

function formatMoneyShort(value) {
  const amount = Number(value || 0);
  if (Math.abs(amount) >= 10000) return `${(amount / 10000).toFixed(1)}万`;
  return compactCurrency.format(amount);
}

function displayDate(value) {
  const d = parseDate(value);
  if (Number.isNaN(d.getTime())) return "--";
  const prefix = d.getFullYear() !== getAnchorDate().getFullYear() ? `${d.getFullYear()}年` : "";
  return `${prefix}${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function displayDateTime(value) {
  const d = parseDate(value);
  if (Number.isNaN(d.getTime())) return "--";
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatContextualDate(date, { short = false, forceYear = false } = {}) {
  const showYear = forceYear || date.getFullYear() !== getAnchorDate().getFullYear();
  if (short) {
    return showYear
      ? `${String(date.getFullYear()).slice(-2)}/${date.getMonth() + 1}/${date.getDate()}`
      : formatShortDate(date);
  }
  return showYear
    ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
    : shortChineseDate(date);
}

/**
 * 自定义区间的读法。short 用于顶栏分段和句子里的时间状语，
 * 完整式用于面板与提问文案。跨年或非本年自动补齐年份前缀，避免跨年日期歧义。
 */
function customRangeLabel(range = state.customRange, { short = false } = {}) {
  if (!range?.start || !range?.end) return "自定义";
  const anchorYear = getAnchorDate().getFullYear();
  const startYear = range.start.getFullYear();
  const endYear = range.end.getFullYear();
  const crossYear = startYear !== endYear;
  const nonCurrent = startYear !== anchorYear || endYear !== anchorYear;
  if (sameDay(range.start, range.end)) {
    return formatContextualDate(range.start, { short, forceYear: nonCurrent });
  }
  if (crossYear) {
    return `${formatContextualDate(range.start, { short, forceYear: true })}–${formatContextualDate(range.end, { short, forceYear: true })}`;
  }
  if (nonCurrent) {
    const startPart = formatContextualDate(range.start, { short, forceYear: true });
    const endPart = short ? formatShortDate(range.end) : shortChineseDate(range.end);
    return `${startPart}–${endPart}`;
  }
  const format = short ? formatShortDate : shortChineseDate;
  return `${format(range.start)}–${format(range.end)}`;
}

/**
 * 自然周期（周 / 月 / 年 + 偏移）在顶栏、首屏、分析卡、快捷提问与服务端上下文中的统一读法。
 */
function naturalPeriodText(period = state.period, offset = state.periodOffset) {
  const anchorYear = getAnchorDate().getFullYear();
  if (period === "week") {
    const bounds = activePeriodBounds("week", offset);
    const last = addDays(bounds.end, -1);
    const spanShort = customRangeLabel({ start: bounds.start, end: last }, { short: true });
    const spanCompact =
      bounds.start.getFullYear() === last.getFullYear() && bounds.start.getMonth() === last.getMonth()
        ? `${bounds.start.getMonth() + 1}/${bounds.start.getDate()}–${last.getDate()}`
        : spanShort;
    const spanLong = customRangeLabel({ start: bounds.start, end: last }, { short: false });
    if (offset === 0) {
      return {
        label: "本周",
        title: "本周累计支出",
        analysis: "本周消费分析",
        stepperMain: spanShort,
        stepperShort: spanCompact,
        resetLabel: "回到本周",
        when: "我本周",
        span: "这周",
        chip: "本周",
        serverLabel: "本周",
      };
    }
    if (offset === -1) {
      return {
        label: `上周 (${spanShort})`,
        title: "上周累计支出",
        analysis: "上周消费分析",
        stepperMain: spanShort,
        stepperShort: spanCompact,
        resetLabel: "回到本周",
        when: `上周（${spanLong}）我`,
        span: `上周（${spanLong}）`,
        chip: "上周",
        serverLabel: `上周（${spanLong}）`,
      };
    }
    return {
      label: spanShort,
      title: `${spanShort} 周累计支出`,
      analysis: `${spanShort} 周消费分析`,
      stepperMain: spanShort,
      stepperShort: spanCompact,
      resetLabel: "回到本周",
      when: `${spanLong} 我`,
      span: spanLong,
      chip: spanShort,
      serverLabel: spanLong,
    };
  }
  if (period === "month") {
    const bounds = activePeriodBounds("month", offset);
    const y = bounds.start.getFullYear();
    const m = bounds.start.getMonth() + 1;
    const ymFull = `${y}年${m}月`;
    const ymShort = `${String(y).slice(-2)}.${String(m).padStart(2, "0")}`;
    const chipText = y === anchorYear ? `${m}月` : `${String(y).slice(-2)}年${m}月`;
    if (offset === 0) {
      return {
        label: "本月",
        title: "本月累计支出",
        analysis: "本月消费分析",
        stepperMain: ymFull,
        stepperShort: ymShort,
        resetLabel: "回到本月",
        when: "我本月",
        span: "这个月",
        chip: "本月",
        serverLabel: "本月",
      };
    }
    return {
      label: ymFull,
      title: `${ymFull}累计支出`,
      analysis: `${ymFull}消费分析`,
      stepperMain: ymFull,
      stepperShort: ymShort,
      resetLabel: "回到本月",
      when: `${ymFull}我`,
      span: ymFull,
      chip: chipText,
      serverLabel: ymFull,
    };
  }
  if (period === "year") {
    const bounds = activePeriodBounds("year", offset);
    const y = bounds.start.getFullYear();
    const yFull = `${y}年`;
    if (offset === 0) {
      return {
        label: "今年",
        title: `${yFull}累计支出`,
        analysis: `${yFull}消费分析`,
        stepperMain: yFull,
        stepperShort: yFull,
        resetLabel: "回到今年",
        when: "我今年",
        span: "今年",
        chip: "今年",
        serverLabel: "今年",
      };
    }
    return {
      label: yFull,
      title: `${yFull}全年支出`,
      analysis: `${yFull}消费分析`,
      stepperMain: yFull,
      stepperShort: yFull,
      resetLabel: "回到今年",
      when: `${yFull}我`,
      span: yFull,
      chip: yFull,
      serverLabel: yFull,
    };
  }
  return {
    label: "全部",
    title: "全部记录支出",
    analysis: "整体消费分析",
    stepperMain: "全部记录",
    stepperShort: "全部",
    resetLabel: "回到本月",
    when: "这份账本里，我",
    span: "记账以来",
    chip: "全部",
    serverLabel: "全部",
  };
}

function periodName(period = state.period, offset = state.periodOffset) {
  if (period === "custom") return `${customRangeLabel(state.customRange, { short: true })} 累计支出`;
  return naturalPeriodText(period, offset).title;
}

function periodLabel(period = state.period, offset = state.periodOffset) {
  if (period === "custom") return customRangeLabel(state.customRange, { short: true });
  return naturalPeriodText(period, offset).label;
}

function consumptionAnalysisTitle(period = state.period, offset = state.periodOffset) {
  if (period === "custom") return `${customRangeLabel(state.customRange, { short: true })} 消费分析`;
  return naturalPeriodText(period, offset).analysis;
}

// 快捷提问模板：文字随顶部选中的时段变化，避免提问时间词与所选时段语义不匹配。
const QUICK_PROMPT_TEMPLATES = {
  spend: {
    label: { week: "本周支出", month: "本月支出", year: "今年支出", all: "全部支出" },
    question: {
      week: "我本周花了多少钱？",
      month: "我本月花了多少钱？",
      year: "我今年花了多少钱？",
      all: "我一共花了多少钱？",
    },
  },
  largest: {
    question: {
      week: "本周最大的支出是什么？",
      month: "本月最大的支出是什么？",
      year: "今年最大的一笔支出是什么？",
      all: "目前最大的一笔支出是什么？",
    },
  },
  analysis: {
    question: {
      week: "分析下我本周的消费情况",
      month: "分析下我本月的消费情况",
      year: "分析下我今年的消费情况",
      all: "分析下我目前整体的消费情况",
    },
  },
  takeout: {
    question: {
      week: "我本周外卖点得多吗？",
      month: "我本月外卖点得多吗？",
      year: "我今年外卖点得多吗？",
      all: "我最近外卖点得多吗？",
    },
  },
  budget: {
    question: {
      week: "本周预算使用率是多少？",
      month: "本月预算使用率是多少？",
      year: "今年预算使用率是多少？",
      all: "预算使用率是多少？",
    },
  },
};

// 自定义区间或步进后的历史自然周期没法预先建死表，按当前时段读法现拼。
function customQuickPrompts() {
  if (state.period !== "custom" && state.periodOffset < 0) {
    const info = naturalPeriodText(state.period, state.periodOffset);
    const label = info.serverLabel;
    return {
      spend: { label: "当期支出", question: `${label}我花了多少钱？` },
      largest: { question: `${label}最大的支出是什么？` },
      analysis: { question: `分析下我${label}的消费情况` },
      takeout: { question: `${label}我外卖点得多吗？` },
      budget: { question: `${label}的预算执行情况怎么样？` },
    };
  }
  const label = customRangeLabel(state.customRange);
  return {
    spend: { label: "区间支出", question: `${label} 我花了多少钱？` },
    largest: { question: `${label} 最大的支出是什么？` },
    analysis: { question: `分析下我 ${label} 的消费情况` },
    takeout: { question: `${label} 我外卖点得多吗？` },
    // 这段时间没有对应的预算档，问日均比问使用率诚实。
    budget: { question: `${label} 的日均支出是多少？和我的日预算比怎么样？` },
  };
}

function updateQuickPrompts(period = state.period) {
  if ((period === "custom" && state.customRange) || (["week", "month", "year"].includes(period) && state.periodOffset < 0)) {
    const templates = customQuickPrompts();
    document.querySelectorAll(".quick-prompts button").forEach((button) => {
      const template = templates[button.dataset.promptKey];
      if (!template) return;
      button.dataset.question = template.question;
      if (template.label) button.textContent = template.label;
    });
    return;
  }
  const key = ["week", "month", "year"].includes(period) ? period : "all";
  document.querySelectorAll(".quick-prompts button").forEach((button) => {
    const template = QUICK_PROMPT_TEMPLATES[button.dataset.promptKey];
    if (!template) return;
    if (template.question[key]) button.dataset.question = template.question[key];
    if (template.label && template.label[key]) button.textContent = template.label[key];
  });
}


/* ------------------------------ 「猜你想问」问题库 ------------------------------ */

/*
 * 旧版问的是「花了多少、最大一笔、哪类最多」——这些答案看板上本来就有，点开没有惊喜，
 * 使用率很低。现在只收四类看板给不了答案的问题：
 *   forecast 预测型：照这个节奏，周期末会停在哪、每天还能花多少；
 *   whatif   假设型：换一种花法，一年能差出多少；
 *   creep    悄悄变化型：自己最难察觉的慢变化，要拿最近和过去比；
 *   review   画像与复盘型：给这段日子下个判断、挑出值与不值。
 * 仍是本地模板库：零 token、零后端，用当前账本数据决定「这条现在该不该出现」。
 *
 * 两种作用域（scope）：
 * - period：问的就是顶栏选中的那段，必须带 ctx.when / ctx.span，服务端预注入的
 *   当期权威汇总才对得上，Agent 不必一轮轮查工具；
 * - free：问题自己说清楚了时间窗（「最近一个月」「下个月」），不跟顶栏走——
 *   发出去按「全部」注入整本账，气泡也不贴时段标签。
 *
 * 时机（needs / urgent）：
 * - needs 决定能不能出现：样本不够、时段不对就不出，宁缺毋滥。预测只在周/月进行中出现，
 *   悄悄变化要攒够两个月以上的账，复盘要有足够的笔数；
 * - urgent 决定要不要插队：预算节奏告急、月末该复盘、该看下个月了，这类问题优先上，
 *   切换时段时也会顶掉同类的普通问题。
 */

const PROMPT_PICK_COUNT = 3;

// 写法沿用验证过的三条：第一人称（要被直接填进输入框）、问题里不出现金额笔数占比
// （数字是答案的活）、只描述行为不评判人。假设型的「两次」「一成」是前提不是答案，用汉字写。
const PROMPT_LIBRARY = [
  /* ---- 预测型 ---- */
  {
    id: "landing",
    family: "forecast",
    label: (ctx) => (ctx.period === "week" ? "到周日花多少" : ctx.period === "year" ? "年底会花多少" : "月底会花多少"),
    hook: "照这个速度走下去，会停在哪",
    needs: (ctx) => ctx.inProgress && ctx.elapsedDays >= ctx.minElapsed && ctx.remainingDays >= 2 && ctx.count >= 3,
    // 照这个速度会超、但眼下还没超：这正是最该提前看一眼的时候
    urgent: (ctx) => ctx.budget > 0 && ctx.spent < ctx.budget && ctx.projected > ctx.budget,
    question: (ctx) => `按现在的节奏，${ctx.when}到${ctx.periodEnd}会花到多少？`,
  },
  {
    id: "allowance",
    family: "forecast",
    label: "每天还能花多少",
    hook: "把剩下的预算摊到每一天",
    needs: (ctx) => ctx.inProgress && ctx.budget > 0 && ctx.spent < ctx.budget && ctx.remainingDays >= 2,
    // 花钱的进度跑在时间进度前面
    urgent: (ctx) => ctx.spent / ctx.budget > ctx.elapsedDays / ctx.totalDays,
    question: (ctx) => `想让${ctx.span}不超预算，接下来每天最多还能花多少？`,
  },
  {
    id: "overrun",
    family: "forecast",
    label: "超了怎么收",
    hook: "超了之后，怎么及时止损",
    needs: (ctx) => ctx.inProgress && ctx.budget > 0 && ctx.spent >= ctx.budget && ctx.remainingDays >= 2,
    urgent: () => true,
    question: (ctx) => `${ctx.span}已经超预算了，剩下几天怎么收才不会越超越多？`,
  },
  {
    id: "next_month",
    family: "forecast",
    scope: "free",
    label: "下月会花多少",
    hook: "月底了，提前看看下个月",
    needs: (ctx) => ctx.historyDays >= 45 && ctx.recent60Count >= 15 && (ctx.period === "all" || ctx.monthDaysLeft <= 5),
    urgent: (ctx) => ctx.monthDaysLeft <= 5,
    question: () => `按最近两个月的节奏，我下个月大概会花多少？`,
  },

  /* ---- 假设型 ---- */
  {
    id: "cut_takeout",
    family: "whatif",
    label: "外卖少点两次",
    hook: "小改变，按年算才看得出分量",
    needs: (ctx) => ctx.spanDays >= 7 && ctx.takeoutCount >= 4,
    question: (ctx) => `按${ctx.span}的外卖频率，每周少点两次的话，一年能省多少？`,
  },
  {
    id: "cut_drinks",
    family: "whatif",
    label: "奶茶咖啡减半",
    hook: "每天一杯，一年就是一笔",
    needs: (ctx) => ctx.spanDays >= 7 && ctx.drinkCount >= 3,
    question: (ctx) => `按${ctx.span}的频率，奶茶咖啡减半的话，一年能省多少？`,
  },
  {
    id: "trim_flex",
    family: "whatif",
    // 栏目名就用分类名本身，比「某某类」更像一个具体的动作
    label: (ctx) => `${ctx.topFlex}少两成`,
    hook: "从花得最多的地方下手最有效",
    needs: (ctx) => ctx.spanDays >= 7 && Boolean(ctx.topFlex) && ctx.topFlexShare >= 0.2,
    question: (ctx) => `${ctx.span}在${ctx.topFlex}上，如果少花两成，一年能多留下多少？`,
  },
  {
    id: "trim_ten",
    family: "whatif",
    scope: "free",
    label: "每月少花一成",
    hook: "省钱要挑不疼的地方",
    needs: (ctx) => ctx.historyDays >= 30 && ctx.flexCategoryCount >= 3,
    question: () => `如果每月要少花一成，从哪几类下手最不痛？`,
  },

  /* ---- 悄悄变化型：全部拿「最近一个月」和「之前两个月」比，所以不跟顶栏 ---- */
  {
    id: "creeping_category",
    family: "creep",
    scope: "free",
    label: "哪类在悄悄变多",
    hook: "慢慢变多的，最难察觉",
    needs: (ctx) => ctx.hasHistory && ctx.categoryCountAll >= 3,
    question: () => `和之前比，最近一个月哪类消费在不知不觉变多了？`,
  },
  {
    id: "takeout_ticket",
    family: "creep",
    scope: "free",
    label: "外卖变贵了吗",
    hook: "一单贵几块，一年下来不少",
    needs: (ctx) => ctx.hasHistory && ctx.recentTakeout >= 3 && ctx.priorTakeout >= 3,
    question: () => `和前两个月比，我最近一个月点外卖的单价涨了吗？`,
  },
  {
    id: "new_regulars",
    family: "creep",
    scope: "free",
    label: "新冒出的开销",
    hook: "新冒出来的习惯，常常是订阅",
    needs: (ctx) => ctx.hasHistory && ctx.recentCount >= 10,
    question: () => `最近一个月，多了哪些以前没有、反复出现的开销？`,
  },
  {
    id: "pace_shift",
    family: "creep",
    scope: "free",
    label: "花钱变密了吗",
    hook: "笔数变密，往往先于金额变大",
    needs: (ctx) => ctx.hasHistory,
    question: () => `和之前比，我最近一个月买东西的频率变密了吗？`,
  },

  /* ---- 画像与复盘型 ---- */
  {
    id: "persona",
    family: "review",
    label: "我是哪种消费者",
    hook: "让账本替你画一张像",
    needs: (ctx) => ctx.count >= 15 && ctx.activeDays >= 7,
    urgent: (ctx) => ctx.closing,
    question: (ctx) => `用三句话说说，${ctx.span}的我是个什么样的消费者？`,
  },
  {
    id: "period_title",
    family: "review",
    label: "起个标题",
    hook: "用一句话记住这段日子",
    needs: (ctx) => ctx.count >= 8 && ctx.activeDays >= 3,
    urgent: (ctx) => ctx.closing,
    question: (ctx) => `如果给${ctx.span}的消费起个标题，会是什么？`,
  },
  {
    id: "worst_buy",
    family: "review",
    label: "最可以不花的",
    hook: "复盘不是后悔，是下次更准",
    needs: (ctx) => ctx.count >= 3,
    question: (ctx) => `回头看，${ctx.span}哪几笔最可以不花？`,
  },
  {
    id: "best_buy",
    family: "review",
    label: "花得最值的",
    hook: "也看看钱花得值的地方",
    needs: (ctx) => ctx.count >= 3,
    question: (ctx) => `${ctx.span}哪笔钱花得最值？`,
  },
  {
    id: "one_advice",
    family: "review",
    label: "只给一条建议",
    hook: "千头万绪，先做最要紧的一件",
    needs: (ctx) => ctx.count >= 3,
    question: (ctx) => `看完${ctx.span}的账，如果只给我一条建议，会是什么？`,
  },
];

// 房租水电、保险还款、转账这类压不下来的开销，不拿来当「少花两成」的对象。
const FIXED_CATEGORY_IDS = new Set([
  "property", "utilities", "insurance", "credit_repayment", "investment", "personal_transfer",
  "red_packet", "social_gifts", "charity", "telecom", "healthcare", "education",
  "transport", "parking", "car_charging", "income", "refund", "uncategorized",
]);

/** 模板里的时间状语（带主语）。「我的常问」的跟随时段也用它，两处口径一致。 */
function promptWhen(period = state.period, offset = state.periodOffset) {
  if (period === "custom" && state.customRange) return `${customRangeLabel(state.customRange)} `;
  return naturalPeriodText(period, offset).when;
}

/** 不带主语的时段名词，能放进句子中间：「按这个月的外卖频率」「这周哪笔钱花得最值」。 */
function promptSpan(period = state.period, offset = state.periodOffset) {
  if (period === "custom" && state.customRange) return customRangeLabel(state.customRange);
  return naturalPeriodText(period, offset).span;
}

function countCategory(transactions, id) {
  return transactions.reduce((n, tx) => n + (tx.category === id ? 1 : 0), 0);
}

/*
 * 填空数据必须和问题说的时间来自同一个作用域；free 类问题的门槛则看整本账的历史。
 * 两组数据分开算，免得「今天没消费」把「最近一个月哪类在变多」也一起拦掉。
 */
function promptContext(period = state.period) {
  const selected = scopedTransactions(period);
  const categories = groupByCategory(selected);
  const spent = Math.max(sum(selected), 0);
  const flexEntries = Object.entries(categories)
    .filter(([id]) => !FIXED_CATEGORY_IDS.has(id))
    .sort((a, b) => b[1].amount - a[1].amount);
  const scopedTotal = Object.values(categories).reduce((total, item) => total + item.amount, 0);

  // 周 / 月 / 年且停在当期（offset === 0）还没过完，才谈得上「照这个节奏到期末」。
  const inProgress = state.periodOffset === 0 && ["week", "month", "year"].includes(period);
  const elapsedDays = elapsedDaysInPeriod(period);
  const totalDays = periodTotalDays(period);
  const remainingDays = inProgress ? Math.max(totalDays - elapsedDays, 0) : 0;
  const budgetKey = budgetKeyForPeriod(period);
  const budget = inProgress && budgetKey ? budgetAmountForMode(budgetKey) : 0;

  // 整本账的历史：最近一个月对比之前两个月，用于悄悄变化和下月预测。
  const anchor = getAnchorDate();
  const dayEnd = addDays(startOfDay(anchor), 1);
  const recentStart = addDays(dayEnd, -30);
  const priorStart = addDays(dayEnd, -90);
  const recent = transactionsBetween(recentStart, dayEnd);
  const prior = transactionsBetween(priorStart, recentStart);
  const all = analysisTransactions().filter((tx) => {
    const paidAt = parseDate(tx.paid_at);
    return !Number.isNaN(paidAt.getTime()) && paidAt <= anchor;
  });
  const earliest = all.reduce((min, tx) => {
    const paidAt = parseDate(tx.paid_at);
    return !min || paidAt < min ? paidAt : min;
  }, null);
  const historyDays = earliest ? Math.round((dayEnd - startOfDay(earliest)) / 86400000) : 0;
  const allCategories = Object.keys(groupByCategory(all));
  const monthEnd = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
  const monthDaysLeft = monthEnd - anchor.getDate();

  return {
    period,
    when: promptWhen(period),
    span: promptSpan(period),
    periodEnd: period === "week" ? "周日" : period === "year" ? "年底" : "月底",
    count: selected.length,
    activeDays: Object.keys(groupByDay(selected)).length,
    spanDays: elapsedDays,
    takeoutCount: countCategory(selected, "food_delivery"),
    drinkCount: countCategory(selected, "coffee_tea"),
    topFlex: flexEntries.length ? categoryLabel(flexEntries[0][0]) : "",
    topFlexShare: flexEntries.length && scopedTotal > 0 ? flexEntries[0][1].amount / scopedTotal : 0,

    inProgress,
    elapsedDays,
    totalDays,
    remainingDays,
    // 刚开头几天的日均太飘，外推出来的数没有参考价值
    minElapsed: period === "week" ? 3 : period === "year" ? 20 : 5,
    spent,
    budget,
    projected: elapsedDays > 0 ? (spent / elapsedDays) * totalDays : 0,
    // 周期快结束了：该复盘的时候
    closing:
      (period === "month" && remainingDays <= 3)
      || (period === "week" && remainingDays <= 1)
      || (period === "year" && remainingDays <= 20),

    historyDays,
    hasHistory: historyDays >= 60 && recent.length >= 5 && prior.length >= 8,
    recentCount: recent.length,
    recent60Count: transactionsBetween(addDays(dayEnd, -60), dayEnd).length,
    recentTakeout: countCategory(recent, "food_delivery"),
    priorTakeout: countCategory(prior, "food_delivery"),
    categoryCountAll: allCategories.length,
    flexCategoryCount: allCategories.filter((id) => !FIXED_CATEGORY_IDS.has(id)).length,
    monthDaysLeft,
  };
}

function eligiblePrompts(ctx) {
  return PROMPT_LIBRARY.filter((item) => item.needs(ctx));
}

function isUrgentPrompt(item, ctx) {
  return typeof item.urgent === "function" && Boolean(item.urgent(ctx));
}

/** 打乱后把该插队的排到前面：时机对的问题先上，其余随机。 */
function urgentFirst(list, ctx) {
  const items = shuffled(list);
  return [...items.filter((item) => isUrgentPrompt(item, ctx)), ...items.filter((item) => !isUrgentPrompt(item, ctx))];
}

/** 往 picks 里补到满，同一批里 family 不重复——两枚都在问预测，等于只问了一个问题。 */
function fillPrompts(picks, sources, ctx) {
  const families = new Set(picks.map((item) => item.family));
  sources.forEach((source) => {
    urgentFirst(source, ctx).forEach((item) => {
      if (picks.length >= PROMPT_PICK_COUNT) return;
      if (families.has(item.family) || picks.some((p) => p.id === item.id)) return;
      picks.push(item);
      families.add(item.family);
    });
  });
  return picks;
}

/** 随机抽一批。「换一批」时先排除上一批，池子不够再放回来，保证不会把整组换空。 */
function rollPrompts({ exclude = [] } = {}) {
  const ctx = promptContext();
  const pool = eligiblePrompts(ctx);
  const fresh = pool.filter((item) => !exclude.includes(item.id));
  const picks = fillPrompts([], [fresh, pool], ctx);
  state.promptPicks = picks.map((item) => item.id);
  state.promptPicksScope = promptScopeSignature();
  return state.promptPicks;
}

/*
 * 切了时段，原来那批里还成立的照旧保留（整组乱跳会让人以为点错了），
 * 但新时段里有该插队的问题（比如切到本月发现预算告急），就顶掉同一类、或末尾一枚普通的。
 */
function promoteUrgentPrompts(kept, ctx) {
  const missing = urgentFirst(eligiblePrompts(ctx), ctx)
    .filter((item) => isUrgentPrompt(item, ctx) && !kept.some((k) => k.id === item.id));
  missing.forEach((item) => {
    const sameFamily = kept.findIndex((k) => k.family === item.family);
    if (sameFamily >= 0) {
      if (!isUrgentPrompt(kept[sameFamily], ctx)) kept[sameFamily] = item;
      return;
    }
    if (kept.length < PROMPT_PICK_COUNT) {
      kept.push(item);
      return;
    }
    const plain = kept.map((k) => isUrgentPrompt(k, ctx)).lastIndexOf(false);
    if (plain >= 0) kept[plain] = item;
  });
  return kept;
}

function shuffled(list) {
  const items = [...list];
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/* ---------------------------- 快捷提问：三档轨道 ---------------------------- */

/*
 * 三档的分工：guess=模板库现抽的灵感，preset=写死的常用五问，mine=用户自己写的。
 * 三档共用一条轨道、同时只显示一档——.hero-chat 是定高 grid 且 overflow:hidden，
 * 这排每长一行都直接从消息区扣，所以宁可点一下切换，也不并排铺开。
 */

const PROMPT_TABS = ["guess", "preset", "mine"];
const promptTabStorageKey = "cfoPromptTab";

function loadPromptTab() {
  try {
    const saved = localStorage.getItem(promptTabStorageKey);
    return PROMPT_TABS.includes(saved) ? saved : "guess";
  } catch (error) {
    return "guess";
  }
}

/*
 * 没有骨架屏：模板是本地的，渲染是同步的，没有任何可等的东西。
 * 抽不出胶囊（比如空账本）时返回 0，由 renderPromptRail 把这一档整个收起来。
 */
function renderGuessPrompts() {
  const list = $("aiPromptList");
  if (!list) return 0;

  const ctx = promptContext();
  // 切时段后某条可能失效（比如切到今天，「月底会花多少」就不成立了），只补掉失效的那条，
  // 其余保持不动——整组跟着时段乱跳会让人以为点错了。
  let kept = state.promptPicks
    .map((id) => PROMPT_LIBRARY.find((item) => item.id === id))
    .filter((item) => item && item.needs(ctx));
  const scope = promptScopeSignature();
  if (state.promptPicksScope !== scope) {
    kept = promoteUrgentPrompts(kept, ctx);
    state.promptPicksScope = scope;
  }
  fillPrompts(kept, [eligiblePrompts(ctx)], ctx);
  state.promptPicks = kept.map((item) => item.id);

  list.replaceChildren();
  kept.forEach((item) => {
    const question = item.question(ctx);
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.question = question;
    // 自带时间窗的问题不吃顶栏时段：按「全部」发，气泡也不贴时段标签。
    if (item.scope === "free") button.dataset.questionScope = "free";
    button.textContent = typeof item.label === "function" ? item.label(ctx) : item.label;
    // 悬停看完整的问题——问题本身才是让人想点的地方，栏目名只是个引子。
    button.title = item.hook ? `${question}\n${item.hook}` : question;
    // 读屏时念完整的问题，而不是胶囊上那 4-6 个字的栏目名。
    button.setAttribute("aria-label", question);
    // setChatBusy 只会禁用调用当时已存在的节点，这里补上重新渲染的情况。
    button.disabled = state.chatBusy;
    list.append(button);
  });
  return kept.length;
}

/*
 * 胶囊上那枚时段前缀。用短词而不是 periodLabel：自定义区间的读法是「5/30–8/10」，
 * 塞进一枚 28px 的胶囊会把整条轨道撑开，完整区间留在 title 和 aria-label 里。
 */
function promptChipScope(period = state.period, offset = state.periodOffset) {
  if (period === "custom") return "区间";
  return naturalPeriodText(period, offset).chip;
}

/** 「我的常问」发出去的整句。跟随时段的那些要带上时间状语，才吃得到服务端预注入的汇总。 */
function composeCustomQuestion(item, period = state.period) {
  return item.follow_period ? `${promptWhen(period)}${item.question}` : item.question;
}

function renderMyPrompts() {
  const track = $("promptTrackMine");
  if (!track) return;
  track.replaceChildren();

  if (!state.customPrompts.length) {
    // 空态不留白：一枚虚线胶囊本身就是入口，省掉一句「还没有内容」的说明文字。
    const ghost = document.createElement("button");
    ghost.type = "button";
    ghost.className = "prompt-ghost";
    ghost.dataset.openModal = "promptModal";
    ghost.textContent = state.demo ? "演示模式不能自定义" : "＋ 添加我的常问";
    ghost.disabled = Boolean(state.demo);
    track.append(ghost);
    return;
  }

  state.customPrompts.forEach((item) => {
    const question = composeCustomQuestion(item);
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.question = question;
    // 跟随时段的挂一枚时段前缀——它会跟着顶栏一起变，这正是这类问题和另一类的
    // 全部区别；不跟随的就是光标签，没有时间，也就没有会变的东西。
    if (item.follow_period) {
      const scope = document.createElement("span");
      scope.className = "chip-scope";
      scope.textContent = promptChipScope();
      button.append(scope);
    } else {
      // 没勾「跟随顶栏时段」的，问的就是问题字面本身：既不打时段标签，
      // 也不把顶栏时段发给服务端，免得注入的是「本周」、答的却是全账本。
      button.dataset.questionScope = "free";
    }
    button.append(document.createTextNode(item.label));
    button.title = question;
    button.setAttribute("aria-label", question);
    button.disabled = state.chatBusy;
    track.append(button);
  });
}

/** 自定义区间与历史步进偏移要一起算进签名，不然「往回翻了一期」看着像没变。 */
function promptScopeSignature() {
  if (state.period === "custom" && state.customRange) {
    return `custom:${dateKey(state.customRange.start)}~${dateKey(state.customRange.end)}`;
  }
  return `${state.period}:${state.periodOffset}`;
}

/*
 * 传送带上货：重启一次 CSS 动画。类名要先摘掉、强制回流、再挂上，
 * 否则连着两次切换只有第一次动。收尾用定时器而不是 animationend——
 * 后者在第一枚结束时就会触发，会把还在跑的后几枚掐掉。
 */
function playTrackFeed(track) {
  if (!track || prefersReducedMotion()) return;
  track.classList.remove("is-feeding");
  void track.offsetWidth;
  track.classList.add("is-feeding");
  window.clearTimeout(Number(track.dataset.feedTimer));
  track.dataset.feedTimer = window.setTimeout(() => track.classList.remove("is-feeding"), 460);
}

/*
 * 框随货走：从换之前那条轨道的实测宽度，过渡到新内容的实测宽度。
 * 这里必须动真的 width——轨道右边紧跟着「换一批 / 管理」那枚按钮，只有布局真的
 * 变了，它才会跟着一起阔出去或收回来，整条框才是一个整体在呼吸。参与节点就这一个，
 * 子元素不超过六枚，这点布局开销买得起。
 */
function flipTrackWidth(track, fromWidth) {
  if (!track || prefersReducedMotion() || !fromWidth) return;
  const toWidth = track.getBoundingClientRect().width;
  // 宽度没怎么变就不要做假动作：那会变成一次没有信息量的抖动。
  if (Math.abs(toWidth - fromWidth) < 2) return;

  const restore = () => {
    window.clearTimeout(Number(track.dataset.widthTimer));
    track.style.transition = "";
    track.style.width = "";
    // 过渡期间轨道比最终窄，渐隐提示可能算错，落定后再量一次。
    syncTrackOverflow();
  };
  restore();
  track.style.transition = "none";
  track.style.width = `${fromWidth}px`;
  void track.offsetWidth;
  track.style.transition = `width var(--dur-3) var(--ease-out)`;
  track.style.width = `${toWidth}px`;
  // transitionend 可能因为打断而不来，留个兜底把内联样式清干净。
  track.addEventListener("transitionend", restore, { once: true });
  track.dataset.widthTimer = window.setTimeout(restore, 520);
}

/*
 * 分段控件里那一格的出场与退场。「猜你想问」会因为账本里抽不出问题而整档消失，
 * 直接 hidden 是「啪」地闪现：控件宽度一跳，旁边两档也跟着弹。
 * 改成把这一格的宽度和内边距一起从 0 长出来——它自己把邻居推开，退场时反过来被挤没。
 * 进 300ms、出 220ms：退场比入场快，这是一贯的取法。
 */
function squeezeTab(tab, visible, { animate = true } = {}) {
  if (!tab) return;
  const squeezing = tab.dataset.squeeze;
  const shown = !tab.hidden && squeezing !== "out";
  if (shown === visible && !squeezing) return;
  if (!animate || prefersReducedMotion()) {
    delete tab.dataset.squeeze;
    tab.style.cssText = "";
    tab.hidden = !visible;
    return;
  }

  window.clearTimeout(Number(tab.dataset.squeezeTimer));
  const settle = () => {
    window.clearTimeout(Number(tab.dataset.squeezeTimer));
    delete tab.dataset.squeeze;
    tab.style.cssText = "";
    tab.hidden = !visible;
  };

  // 先摘掉 hidden 与上一次的内联样式，才量得到这一格真正的宽度
  tab.hidden = false;
  tab.style.cssText = "";
  const padding = getComputedStyle(tab).paddingLeft;
  const natural = tab.getBoundingClientRect().width;
  if (!natural) return settle();

  tab.dataset.squeeze = visible ? "in" : "out";
  tab.style.overflow = "hidden";
  tab.style.whiteSpace = "nowrap";
  tab.style.transition = "none";
  tab.style.width = visible ? "0px" : `${natural}px`;
  tab.style.paddingLeft = visible ? "0px" : padding;
  tab.style.paddingRight = visible ? "0px" : padding;
  tab.style.opacity = visible ? "0" : "1";
  void tab.offsetWidth;

  const duration = visible ? 300 : 220;
  tab.style.transition = `width ${duration}ms var(--ease-out), padding ${duration}ms var(--ease-out), opacity ${Math.round(duration * 0.7)}ms var(--ease-out)`;
  tab.style.width = visible ? `${natural}px` : "0px";
  tab.style.paddingLeft = visible ? padding : "0px";
  tab.style.paddingRight = visible ? padding : "0px";
  tab.style.opacity = visible ? "1" : "0";
  tab.addEventListener("transitionend", settle, { once: true });
  // transitionend 会因为打断而不来，留个兜底
  tab.dataset.squeezeTimer = window.setTimeout(settle, duration + 120);
}

function renderPromptRail() {
  // 换内容之前先量：这就是框「阔/收」的起点，切档时它是上一档那条轨道。
  const previousTrack = document.querySelector(".prompt-track:not([hidden])");
  const previousWidth = previousTrack ? previousTrack.getBoundingClientRect().width : 0;
  const previousText = previousTrack ? previousTrack.textContent : "";
  const previousThumb = capturePromptThumb();
  const scope = promptScopeSignature();
  // 首次渲染不算「变了」：那是入场，不是改口径。
  const firstRender = state.promptRailScope === null;
  const retune = !firstRender && state.promptRailScope !== scope;
  state.promptRailScope = scope;
  const guessCount = renderGuessPrompts();
  renderMyPrompts();

  // 抽不出灵感问题时（今日还没有消费很常见），这一档整个隐藏而不是留条空轨道。
  const usable = { guess: guessCount > 0, preset: true, mine: true };
  // 回落只改这一次渲染，不改用户选的那一档：不然「今日无消费 → 落到常用」之后，
  // 切到本月明明又有得抽了，也再回不到「猜你想问」。
  const active = usable[state.promptTab] ? state.promptTab : "preset";
  state.promptTabActive = active;

  document.querySelectorAll("[data-prompt-tab]").forEach((tab) => {
    const key = tab.dataset.promptTab;
    const isActive = key === active;
    squeezeTab(tab, usable[key], { animate: !firstRender });
    tab.classList.toggle("is-active", isActive);
    tab.setAttribute("aria-selected", String(isActive));
    // tablist 的规矩：只有选中那一枚进 Tab 序列，组内靠左右方向键走。
    tab.tabIndex = isActive ? 0 : -1;
  });
  document.querySelectorAll(".prompt-track").forEach((track) => {
    track.hidden = track.dataset.track !== active;
  });

  const reroll = $("rerollPrompts");
  if (reroll) reroll.hidden = active !== "guess";
  const manage = $("managePrompts");
  if (manage) manage.hidden = active !== "mine" || Boolean(state.demo);

  movePromptThumb({ from: firstRender ? null : previousThumb });
  syncTrackOverflow();

  /*
   * 动效只服务于真的换了内容的那一档。切时段时：
   * - 「常用」和「我的」都是固定板块——那几枚问题是定死的，跟着时段改的只是说法
   *   （今日支出 → 本月支出、本月｜奶茶账 → 全部｜奶茶账），在眼里仍是同一块，
   *   为一次改口整排抖一下是没有信息量的；
   * - 只有「猜你想问」是现抽的，切时段后抽出来的可能真的换了几枚，那才值得走一趟
   *   传送带；抽中的还是原来那几枚就照样不动。
   * 用户主动换内容（换一批、切档）则一律要动——那是对操作的回应，不是数据的变化。
   */
  const track = document.querySelector(`.prompt-track[data-track="${active}"]`);
  const contentChanged =
    active === "guess" && track && track === previousTrack && previousText !== track.textContent;
  if (state.promptRailPulse || (retune && contentChanged)) {
    state.promptRailPulse = false;
    flipTrackWidth(track, previousWidth);
    playTrackFeed(track);
  }
}

/*
 * 右侧渐隐只在真的溢出时挂上。无条件挂的话，胶囊刚好铺满时最后一枚会被擦掉半边，
 * 看着像渲染错了——而那正是最常见的宽度。
 */
function syncTrackOverflow() {
  const track = document.querySelector(`.prompt-track[data-track="${state.promptTabActive}"]`);
  if (!track) return;
  track.classList.toggle("is-scrollable", track.scrollWidth - track.clientWidth > 4);
}

/*
 * 分段滑块：和账本分类筛选的 moveFilterThumb 同一套——位置、宽度一起补间，时长与曲线共用
 * FILTER_MOTION_*，两处的「水滴」手感才是一个。tab 本身不会被重建，所以只需要在切档前
 * 记下滑块当前的视觉位置（含正在进行的位移，连点时能从半路接着滑）。
 */
function capturePromptThumb() {
  const tabs = document.querySelector(".prompt-tabs");
  const thumb = tabs?.querySelector(".prompt-thumb");
  if (!tabs || !thumb) return null;
  const rect = thumb.getBoundingClientRect();
  if (!rect.width) return null;
  return { x: rect.left - tabs.getBoundingClientRect().left - tabs.clientLeft, width: rect.width };
}

/** 把滑块放到选中的那档下面；传入 from 时从那个位置补间过去。 */
function movePromptThumb({ from = null } = {}) {
  const tabs = document.querySelector(".prompt-tabs");
  const thumb = tabs?.querySelector(".prompt-thumb");
  const active = tabs?.querySelector(".prompt-tab.is-active");
  if (!thumb) return;
  thumb.hidden = !active || active.hidden;
  if (thumb.hidden) return;
  // 滑块静态位置是 left:0，offsetLeft 已经是相对 .prompt-tabs 内边距盒的，直接用。
  const x = active.offsetLeft;
  const width = active.offsetWidth;
  thumb.style.width = `${width}px`;
  thumb.style.transform = `translateX(${x}px)`;
  // 某一档正在长出 / 收起时（squeezeTab），布局每帧都在变，补间会追着一个移动的目标；
  // 这时交给 ResizeObserver 逐帧跟随，不另起动画。
  if (!from || prefersReducedMotion() || tabs.querySelector("[data-squeeze]")) return;
  if (Math.abs(from.x - x) < 0.5 && Math.abs(from.width - width) < 0.5) return;
  thumb.animate(
    [
      { transform: `translateX(${from.x}px)`, width: `${from.width}px` },
      { transform: `translateX(${x}px)`, width: `${width}px` },
    ],
    { duration: FILTER_MOTION_MS, easing: FILTER_MOTION_EASE },
  );
}

function selectPromptTab(tab, { focus = false } = {}) {
  if (!PROMPT_TABS.includes(tab) || tab === state.promptTab) return;
  state.promptTab = tab;
  try {
    localStorage.setItem(promptTabStorageKey, tab);
  } catch (error) {
    // 隐私模式下写不进去，记不住也不影响这次使用。
  }
  state.promptRailPulse = true;
  renderPromptRail();
  if (focus) document.querySelector(`[data-prompt-tab="${tab}"]`)?.focus({ preventScroll: true });
}

/* --------------------------- 「我的常问」的增删改 --------------------------- */

async function loadCustomPrompts() {
  try {
    const response = await fetch("./api/custom-prompts", { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.answer || "我的常问加载失败。");
    state.customPrompts = payload.prompts || [];
    state.customPromptLimit = payload.limit || 12;
  } catch (error) {
    // 这一档是锦上添花，读不到就当空的——不该把整个对话面板拖住。
    state.customPrompts = [];
  }
}

async function reloadCustomPrompts() {
  await loadCustomPrompts();
  renderPromptRail();
  if (!$("promptModal")?.hidden) renderPromptManager();
}

function setPromptStatus(message = "", kind = "success") {
  state.promptStatus = message;
  state.promptStatusKind = kind;
  const node = $("promptSaveStatus");
  if (node) {
    node.textContent = message;
    node.className = `prompt-save-status is-${kind}`;
    node.hidden = !message;
  }
}

function promptById(id) {
  return state.customPrompts.find((item) => item.id === id) || null;
}

function renderPromptRow(item, index) {
  const confirming = state.promptConfirm === item.id;
  const editing = state.promptEditing === item.id;
  const readonly = state.demo ? " disabled" : "";
  return `
    <div class="prompt-row${editing ? " is-editing" : ""}" data-prompt-row="${escapeHtml(item.id)}">
      <div class="prompt-row-copy">
        <strong>${escapeHtml(item.label)}${item.follow_period ? `<em class="prompt-row-flag">跟随时段</em>` : ""}</strong>
        <span>${escapeHtml(composeCustomQuestion(item))}</span>
      </div>
      ${confirming ? `
        <div class="prompt-row-confirm" role="group" aria-label="确认删除${escapeHtml(item.label)}">
          <span>删掉？</span>
          <button type="button" class="prompt-row-danger" data-prompt-delete="${escapeHtml(item.id)}">删除</button>
          <button type="button" data-prompt-cancel-delete>取消</button>
        </div>
      ` : `
        <div class="prompt-row-actions">
          <button type="button" data-prompt-move="up" data-prompt-id="${escapeHtml(item.id)}" aria-label="上移${escapeHtml(item.label)}"${index === 0 ? " disabled" : readonly}>
            ${ph("arrow-up")}
          </button>
          <button type="button" data-prompt-move="down" data-prompt-id="${escapeHtml(item.id)}" aria-label="下移${escapeHtml(item.label)}"${index === state.customPrompts.length - 1 ? " disabled" : readonly}>
            ${ph("arrow-down")}
          </button>
          <button type="button" data-prompt-edit="${escapeHtml(item.id)}" aria-label="编辑${escapeHtml(item.label)}"${readonly}>
            ${ph("pencil-simple")}
          </button>
          <button type="button" data-prompt-confirm-delete="${escapeHtml(item.id)}" aria-label="删除${escapeHtml(item.label)}"${readonly}>
            ${ph("trash")}
          </button>
        </div>
      `}
    </div>
  `;
}

function renderPromptManager() {
  const container = $("promptManager");
  if (!container) return;

  const editing = state.promptEditing ? promptById(state.promptEditing) : null;
  const full = state.customPrompts.length >= state.customPromptLimit && !editing;
  const draft = editing || { label: "", question: "", follow_period: true };

  $("promptModalMeta").textContent = `${state.customPrompts.length}/${state.customPromptLimit} 条 · 点胶囊直接提问`;

  container.innerHTML = `
    ${state.demo ? `<p class="prompt-demo-notice">演示模式可以查看常问，但不能新增、编辑或删除。</p>` : ""}
    <div class="prompt-manager-list">
      ${state.customPrompts.length
        ? state.customPrompts.map((item, index) => renderPromptRow(item, index)).join("")
        : `<p class="prompt-list-empty">还没有常问。写一句你天天想问的话，它就会出现在「我的」那一档里。</p>`}
    </div>
    ${state.demo ? "" : `
      <form class="prompt-form" data-prompt-form novalidate>
        <h3>${editing ? "编辑常问" : "新建常问"}</h3>
        <div class="prompt-form-grid">
          <label>
            <span>标签</span>
            <input name="label" type="text" maxlength="6" value="${escapeHtml(draft.label)}" placeholder="奶茶账" ${full ? "disabled" : ""} />
            <small>最多 6 个字</small>
          </label>
          <label>
            <span>问题</span>
            <input name="question" type="text" maxlength="60" value="${escapeHtml(draft.question)}" placeholder="${draft.follow_period ? "在奶茶上花了多少？" : "最近三个月哪类开销涨得最快？"}" ${full ? "disabled" : ""} />
            <small data-prompt-question-hint>${promptQuestionHintText(draft.follow_period)}</small>
          </label>
        </div>
        <div class="prompt-scope">
          <label class="prompt-check">
            <input type="checkbox" name="follow_period" ${draft.follow_period ? "checked" : ""} ${full ? "disabled" : ""} />
            <span>跟随顶栏时段</span>
          </label>
          <p class="prompt-preview" data-prompt-preview>${promptPreviewHtml(draft)}</p>
        </div>
        <div class="prompt-form-actions">
          <span id="promptSaveStatus" class="prompt-save-status is-${state.promptStatusKind}" ${state.promptStatus ? "" : "hidden"}>${escapeHtml(state.promptStatus)}</span>
          ${editing ? `<button type="button" class="btn btn-quiet btn-sm" data-prompt-cancel-edit>取消</button>` : ""}
          <button type="submit" class="btn btn-primary btn-sm" ${full ? "disabled" : ""}>${editing ? "保存修改" : "添加"}</button>
        </div>
        ${full ? `<p class="prompt-form-note">已经存满 ${state.customPromptLimit} 条，先删掉一条再加。</p>` : ""}
      </form>
    `}
  `;
}

function promptQuestionHintText(followPeriod) {
  return followPeriod
    ? "接在时间后面的半句，例如「在奶茶上花了多少？」"
    : "直接写完整问题，例如「最近三个月哪类开销涨得最快？」";
}

/** 预览把「跟随时段」这层机制拆成两层：上方列出顶栏时段并点亮当前项，下方直接给出带虚线下划线前缀的实发整句。 */
function promptPreviewHtml(draft) {
  const raw = String(draft.question || "").trim();
  const hasQuestion = Boolean(raw);
  const body = hasQuestion
    ? `<em class="prompt-preview-body">${escapeHtml(raw)}</em>`
    : `<em class="prompt-preview-body is-placeholder">${draft.follow_period ? "在奶茶上花了多少？" : "输入你想固定发送的完整问题"}</em>`;
  if (!draft.follow_period) {
    return `
      <span class="prompt-preview-sentence is-fixed">
        <span class="prompt-preview-tag">发送时会问</span>
        <span class="prompt-preview-text">${body}</span>
        <span class="prompt-preview-fixed-note">固定文案</span>
      </span>
    `;
  }
  const activePeriod = state.period;
  const activeKey = activePeriod === "custom"
    ? "custom"
    : state.periodOffset < 0
      ? "history"
      : activePeriod;
  const chips = [
    { key: "week", label: "本周" },
    { key: "month", label: "本月" },
    { key: "year", label: "今年" },
    { key: "all", label: "全部" },
  ];
  if (activeKey === "history") {
    chips.push({ key: "history", label: periodLabel() });
  } else if (activePeriod === "custom" && state.customRange) {
    chips.push({ key: "custom", label: customRangeLabel(state.customRange, { short: true }) });
  }
  const actualPrefix = promptWhen();
  return `
    <span class="prompt-preview-head">
      <span class="prompt-preview-kicker">自动带入当前顶栏时段</span>
      <span class="prompt-preview-chips" aria-hidden="true">
        ${chips.map((chip) => `<span class="prompt-preview-chip${chip.key === activeKey ? " is-active" : ""}">${escapeHtml(chip.label)}</span>`).join("")}
      </span>
    </span>
    <span class="prompt-preview-sentence">
      <span class="prompt-preview-tag">发送时会问</span>
      <span class="prompt-preview-text"><span class="prompt-preview-prefix">${escapeHtml(actualPrefix)}</span>${body}</span>
    </span>
  `;
}

function syncPromptPreview(form) {
  const follow = form.elements.follow_period.checked;
  const node = form.querySelector("[data-prompt-preview]");
  if (node) {
    node.innerHTML = promptPreviewHtml({
      question: form.elements.question.value,
      follow_period: follow,
    });
  }
  const hint = form.querySelector("[data-prompt-question-hint]");
  if (hint) hint.textContent = promptQuestionHintText(follow);
  if (form.elements.question) {
    form.elements.question.placeholder = follow ? "在奶茶上花了多少？" : "最近三个月哪类开销涨得最快？";
  }
}

async function submitPromptForm(form) {
  const payload = {
    label: form.elements.label.value,
    question: form.elements.question.value,
    follow_period: form.elements.follow_period.checked,
  };
  const editingId = state.promptEditing;
  try {
    setPromptStatus("正在保存…", "pending");
    if (editingId) {
      await categoryRequest(`./api/custom-prompts/${encodeURIComponent(editingId)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
    } else {
      await categoryRequest("./api/custom-prompts", { method: "POST", body: JSON.stringify(payload) });
    }
    state.promptEditing = null;
    state.promptConfirm = null;
    await reloadCustomPrompts();
    setPromptStatus(editingId ? "已保存" : "已添加", "success");
  } catch (error) {
    setPromptStatus(recoveryMessage(error, "保存常问"), "error");
  }
}

async function deleteCustomPrompt(id) {
  try {
    setPromptStatus("正在删除…", "pending");
    await categoryRequest(`./api/custom-prompts/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (state.promptEditing === id) state.promptEditing = null;
    state.promptConfirm = null;
    await reloadCustomPrompts();
    setPromptStatus("已删除", "success");
  } catch (error) {
    state.promptConfirm = null;
    renderPromptManager();
    setPromptStatus(recoveryMessage(error, "删除常问"), "error");
  }
}

async function moveCustomPrompt(id, direction) {
  const ids = state.customPrompts.map((item) => item.id);
  const index = ids.indexOf(id);
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= ids.length) return;
  [ids[index], ids[target]] = [ids[target], ids[index]];
  // 先本地换位再落库：↑/↓ 要立刻有反应，失败了下面那次 reload 会把顺序拉回来。
  state.customPrompts = ids.map((value) => promptById(value)).filter(Boolean);
  renderPromptManager();
  renderPromptRail();
  try {
    setPromptStatus("正在保存顺序…", "pending");
    await categoryRequest("./api/custom-prompts/order", {
      method: "PUT",
      body: JSON.stringify({ prompt_ids: ids }),
    });
    setPromptStatus("顺序已保存", "success");
  } catch (error) {
    await reloadCustomPrompts();
    setPromptStatus(recoveryMessage(error, "保存顺序"), "error");
  }
}

function categoryLabel(category) {
  return state.categories.find((item) => item.id === category)?.display_name || category || "未分类";
}

function categoryById(category) {
  return state.categories.find((item) => item.id === category) || null;
}

/**
 * 分类筛选的一段：图标 + 名称。--chip-color 是这个分类的颜色，选中时图标和滑块都染这个色；
 * --i 只在弹层瓷砖上用，控制依次入场的先后。
 */
function filterButton(category, options = {}) {
  const isAll = category === "all";
  const label = isAll ? "全部" : categoryLabel(category);
  const active = state.filter === category;
  const classes = ["ledger-filter-chip"];
  if (active) classes.push("active");
  if (options.current) classes.push("current-extra");
  const icon = isAll ? ph("list-bullets", "category-symbol") : categoryIcon(categoryById(category)?.icon_key);
  const style = `--chip-color:${isAll ? "var(--text-strong)" : categoryColor(category)}${options.index === undefined ? "" : `;--i:${options.index}`}`;
  return `<button class="${classes.join(" ")}" data-filter="${escapeHtml(category)}" type="button" aria-pressed="${active}" style="${style}"><span class="chip-icon">${icon}</span><span class="chip-label">${escapeHtml(label)}</span></button>`;
}

function paymentLabel(app) {
  return paymentAppNames[app] || app || "未知渠道";
}

function channelSummary(tx) {
  if (tx.source === "voice_chat") {
    return tx.payment_app ? `${paymentLabel(tx.payment_app)} · 口述记账` : "口述记账";
  }
  if (tx.source === "chat_manual") {
    return tx.payment_app ? `${paymentLabel(tx.payment_app)} · 对话记账` : "对话记账";
  }
  const method = tx.payment_method || "未知支付方式";
  return `${paymentLabel(tx.payment_app)} · ${method}`;
}

function evidenceSourceLabel(value) {
  const labels = {
    rule: "规则分类",
    local_rule: "规则分类",
    local_industry: "行业规则",
    platform_category: "账单分类",
    merchant_memory: "商户记忆",
    llm: "Agent 分类",
    deepseek: "Agent 分类",
    deepseek_low: "Agent 分类（低置信）",
    manual: "手动修正",
    manual_override: "手动修正",
    oral_confirmed: "人工确认",
    unresolved: "待确认",
    legacy: "历史字段",
    none: "尚未分类",
  };
  return labels[value] || value || "未记录";
}

function correctionMark(edited) {
  return edited ? '<em class="evidence-edited">已校正</em>' : "";
}

function receiptSummary(tx, edited = []) {
  const marks = new Set(edited);
  const refund = isFullyRefunded(tx) && tx.amount != null && tx.amount !== "";
  const inflow = tx.direction === "inflow";
  const amount = Number(tx.amount);
  const hasAmount = Number.isFinite(amount) && amount > 0;
  const stamp = toLocalInputValue(tx.paid_at);
  const [date, clock] = stamp.split("T");
  let figure = refund ? formatMoney(0) : "金额待补";
  if (hasAmount) {
    const digits = formatMoney(amount).replace(/^[¥￥]/, "");
    figure = `<span class="visually-hidden">${inflow ? "收入" : "支出"}</span><span class="receipt-currency"><span aria-hidden="true">${inflow ? "+" : "−"}</span>¥</span>${escapeHtml(digits)}`;
  }
  return `
    <div class="receipt-merchant">${escapeHtml(tx.merchant || tx.product || "未知商户")}${correctionMark(marks.has("merchant"))}</div>
    <div class="receipt-value${inflow ? " is-inflow" : ""}${!hasAmount && !refund ? " is-missing" : ""}">
      ${figure}
      ${refund ? '<small>已全额退款</small>' : ""}${correctionMark(marks.has("amount") || marks.has("direction"))}
    </div>
    <div class="receipt-time${stamp ? "" : " is-missing"}">
      ${ph("calendar-dots")}
      ${stamp ? `<time datetime="${stamp}"><span>${date}</span><span>${clock}</span></time>` : "<span>交易时间待补</span>"}
      ${correctionMark(marks.has("paid_at"))}
    </div>`;
}

function receiptRow(label, value, { edited = false, icon = "", action = "", numeric = false, code = false } = {}) {
  const missing = value == null || value === "";
  const classes = [
    missing ? "is-missing" : "",
    numeric ? "is-numeric" : "",
    code ? "is-code" : "",
  ].filter(Boolean).join(" ");
  return `<div class="receipt-row"><dt>${label}</dt><dd${classes ? ` class="${classes}"` : ""}>${icon}<span>${missing ? "未识别" : escapeHtml(value)}</span>${correctionMark(edited)}${action}</dd></div>`;
}

/* --------------------- 解析字段的人工兜底编辑 --------------------- */

/** 与后端 EDITABLE_FIELDS 一一对应；改这里必须同步改 server.py。 */
const EVIDENCE_EDIT_FIELDS = [
  { name: "amount", label: "金额", type: "number", attrs: 'step="0.01" min="0.01" inputmode="decimal" required' },
  // 收支方向不单独占一格，嵌在金额那一格里（amountDirectionControl）；留在这张表里是为了随表单一起提交、存草稿。
  { name: "direction", label: "收支方向", type: "direction", embedded: true },
  { name: "merchant", label: "商户", type: "text", attrs: 'maxlength="60" placeholder="未识别"' },
  // step=1 保留秒：不带秒的话，光打开再保存就会把秒抹成 00，被记成一次「校正」。
  { name: "paid_at", label: "交易时间", type: "datetime-local", attrs: 'step="1" required' },
  { name: "category", label: "分类", type: "select" },
  { name: "thing", label: "消费内容", type: "text", attrs: 'maxlength="40" placeholder="未识别"' },
  { name: "payment_app", label: "支付渠道", type: "select" },
  { name: "payment_method", label: "支付方式", type: "text", attrs: 'maxlength="30" placeholder="未识别"' },
  { name: "card_last4", label: "卡片尾号", type: "text", attrs: 'maxlength="4" inputmode="numeric" placeholder="4 位数字"', numeric: true },
];

/** 按业务语义分层：交易核心（与顶部摘要联动）→ 消费归属 → 支付信息。 */
const EVIDENCE_EDIT_GROUPS = [
  { title: "交易核心", fields: ["amount", "merchant", "paid_at"] },
  { title: "消费归属", fields: ["category", "thing"] },
  { title: "支付信息", fields: ["payment_app", "payment_method", "card_last4"] },
];

/** datetime-local 只认 `YYYY-MM-DDTHH:mm`，且必须是本地时间，不能直接塞 ISO 串。 */
function toLocalInputValue(value) {
  const date = parseDate(value);
  if (!date || Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 分类网格开合会重绘整段表单，draftFields 兜住其它字段这时候已经敲进去的值，不然一开分类网格就白打了。 */
function evidenceFieldDraftValue(field, tx) {
  const draft = state.evidenceDraftFields;
  if (draft && field.name in draft) return draft[field.name];
  if (field.name === "direction") return tx.direction === "inflow" ? "inflow" : "outflow";
  return field.name === "paid_at" ? toLocalInputValue(tx.paid_at) : (tx[field.name] ?? "");
}

function evidenceEditControl(field, tx) {
  const id = `evidenceEdit_${field.name}`;
  if (field.type === "select") {
    const current = evidenceFieldDraftValue(field, tx);
    const channels = { ...paymentAppNames };
    if (current && !(current in channels)) channels[current] = current;
    const list = Object.entries(channels)
      .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === current ? " selected" : ""}>${escapeHtml(label)}</option>`)
      .join("");
    return `<div class="receipt-select">
      <select id="${id}" name="${field.name}"><option value="">未识别</option>${list}</select>
      ${ph("caret-down", "receipt-field-icon")}
    </div>`;
  }
  const value = evidenceFieldDraftValue(field, tx);
  if (field.type === "datetime-local") {
    return `<div class="receipt-datetime">
      <input id="${id}" name="${field.name}" type="datetime-local" value="${escapeHtml(String(value))}" ${field.attrs || ""} />
      ${ph("calendar-dots", "receipt-field-icon")}
    </div>`;
  }
  const classAttr = field.numeric ? ' class="is-numeric"' : "";
  return `<input id="${id}" name="${field.name}" type="${field.type}"${classAttr} value="${escapeHtml(String(value))}" ${field.attrs || ""} />`;
}

const DIRECTION_LABELS = { outflow: "支出", inflow: "收入" };

/**
 * 金额格：左侧带符号前缀的金额与其它字段严格左对齐，右侧紧凑「支出/收入」分段与其它尾部控件对齐。
 * 符号 −¥ / +¥ 由 CSS 按选中的 radio 切换，不用另写监听。
 */
function amountDirectionControl(tx) {
  const amountField = EVIDENCE_EDIT_FIELDS.find((field) => field.name === "amount");
  const directionField = EVIDENCE_EDIT_FIELDS.find((field) => field.name === "direction");
  const direction = evidenceFieldDraftValue(directionField, tx);
  return `
    <span class="amount-field">
      <span class="amount-input">
        <span class="amount-sign" aria-hidden="true"></span>
        ${evidenceEditControl({ ...amountField, attrs: `${amountField.attrs} aria-label="金额"` }, tx)}
      </span>
      <span class="amount-direction" role="radiogroup" aria-label="收支方向">
        ${Object.entries(DIRECTION_LABELS).map(([value, label]) => `
          <label class="amount-direction-option">
            <input type="radio" name="direction" value="${value}"${value === direction ? " checked" : ""} />
            <span>${label}</span>
          </label>
        `).join("")}
      </span>
    </span>
  `;
}

/** 切进/切出分类网格前调用，把表单里已经敲的值存住，回来时不至于被重绘冲掉。 */
function captureEvidenceDraftFields() {
  const form = $("evidenceDrawer")?.querySelector("[data-evidence-form]");
  if (!form) return;
  const data = new FormData(form);
  const fields = {};
  for (const { name } of EVIDENCE_EDIT_FIELDS) {
    if (name === "category") continue;
    fields[name] = String(data.get(name) ?? "");
  }
  state.evidenceDraftFields = fields;
}

/** 分类字段用图标网格挑选，而不是原生 select：31 个类目靠文字列表滚半天不如认图标快。 */
function categoryPickerTrigger(currentId) {
  const cat = categoryById(currentId);
  const label = cat ? `${cat.display_name}${cat.is_enabled ? "" : "（已停用）"}` : "未分类";
  return `
    <input type="hidden" name="category" value="${escapeHtml(currentId || "uncategorized")}" />
    <button type="button" id="evidenceEdit_category" class="category-picker-trigger" data-evidence-category-trigger>
      <i class="receipt-category" style="--category-color:${categoryColor(currentId)}">${categoryIcon(cat?.icon_key)}</i>
      <span class="category-picker-trigger-label">${escapeHtml(label)}</span>
      ${ph("caret-down", "receipt-field-icon")}
    </button>
  `;
}

function categoryPickerGrid(currentId) {
  const items = state.categories
    .filter((item) => item.is_enabled || item.id === currentId)
    .slice()
    .sort((a, b) => {
      // 未分类是兜底分类，语义上排在所有人为挑选的分类之后，不参与常用/字母排序。
      const aUncategorized = a.id === "uncategorized";
      const bUncategorized = b.id === "uncategorized";
      if (aUncategorized !== bUncategorized) return aUncategorized ? 1 : -1;
      if (a.is_primary !== b.is_primary) return a.is_primary ? -1 : 1;
      if (a.is_primary && b.is_primary) return a.primary_order - b.primary_order;
      return a.display_name.localeCompare(b.display_name, "zh-Hans-CN");
    });
  return `
    <div class="category-picker-grid">
      ${items.map((item) => `
        <button type="button" class="category-picker-card${item.id === currentId ? " is-selected" : ""}"
            data-evidence-category-pick="${escapeHtml(item.id)}" aria-pressed="${item.id === currentId}"
            style="--category-color:${categoryColor(item.id)}">
          <span class="category-picker-card-icon">${categoryIcon(item.icon_key)}</span>
          <span class="category-picker-card-name">${escapeHtml(item.display_name)}</span>
          <span class="category-picker-card-sub">${item.transaction_count ?? 0} 笔</span>
        </button>
      `).join("")}
    </div>
  `;
}

function parsedFieldsSection(payload, editing) {
  const tx = payload.transaction || {};
  const edited = new Set(payload.edited_fields || []);
  if (!editing) {
    const category = categoryById(tx.category);
    const icon = `<i class="receipt-category" style="--category-color:${categoryColor(tx.category)}">${categoryIcon(category?.icon_key)}</i>`;
    return `
      <div class="receipt-sections">
        <section class="receipt-section" aria-label="消费归属">
          <h3 class="receipt-section-title">消费归属</h3>
          <dl class="receipt-attributes">
            ${receiptRow("分类", categoryLabel(tx.category), { icon, edited: edited.has("category") })}
            ${receiptRow("消费内容", tx.thing || tx.product, { edited: edited.has("thing") })}
          </dl>
        </section>
        <section class="receipt-section" aria-label="支付信息">
          <h3 class="receipt-section-title">支付信息</h3>
          <dl class="receipt-attributes">
            ${receiptRow("支付渠道", tx.payment_app && paymentLabel(tx.payment_app), { edited: edited.has("payment_app") })}
            ${receiptRow("支付方式", tx.payment_method, { edited: edited.has("payment_method") })}
            ${receiptRow("卡片尾号", tx.card_last4 && `•••• ${tx.card_last4}`, { edited: edited.has("card_last4"), numeric: true })}
          </dl>
        </section>
      </div>`;
  }

  const draftCategory = state.evidenceDraftCategory ?? tx.category ?? "uncategorized";

  if (state.evidenceCategoryPickerOpen) {
    return categoryPickerGrid(draftCategory);
  }

  return `
    <form id="evidenceForm" class="evidence-edit-form" data-evidence-form novalidate>
      <div class="evidence-grid is-editing receipt-sections">
        ${EVIDENCE_EDIT_GROUPS.map((group) => `
          <section class="receipt-section" aria-label="${escapeHtml(group.title)}">
            <h3 class="receipt-section-title">${escapeHtml(group.title)}</h3>
            <div class="receipt-edit-card">
              ${group.fields.map((fieldName) => {
                const field = EVIDENCE_EDIT_FIELDS.find((item) => item.name === fieldName);
                if (field.name === "amount") {
                  // 金额格里还套着「支出/收入」两个 label，外层不能再是 label（label 不能嵌套），改用 div
                  return `
                    <div class="evidence-field is-amount">
                      <span class="evidence-field-label">${escapeHtml(field.label)}</span>
                      ${amountDirectionControl(tx)}
                    </div>
                  `;
                }
                return `
                  <div class="evidence-field">
                    <label class="evidence-field-label" for="evidenceEdit_${field.name}">${escapeHtml(field.label)}</label>
                    ${field.name === "category" ? categoryPickerTrigger(draftCategory) : evidenceEditControl(field, tx)}
                  </div>
                `;
              }).join("")}
            </div>
          </section>
        `).join("")}
      </div>
      <p class="evidence-edit-error" data-evidence-error role="alert" hidden></p>
    </form>
  `;
}

function categorySummary(transactions) {
  const top = topCategory(transactions);
  if (!top) return "暂无场景";
  return `${categoryLabel(top[0])} ${formatMoney(top[1].amount)}`;
}

function emptyState({ icon = "empty", title, hint = "", action = "" }) {
  return `
    <div class="empty-state">
      <span class="empty-state-icon" aria-hidden="true">${ICONS[icon] || ICONS.empty}</span>
      <strong>${escapeHtml(title)}</strong>
      ${hint ? `<span>${escapeHtml(hint)}</span>` : ""}
      ${action}
    </div>
  `;
}

function annualBudgetAmount(budgets = state.budgets) {
  const monthBudget = Number(budgets?.month) || 0;
  return monthBudget > 0 ? monthBudget * 12 : 0;
}

function budgetAmountForMode(mode = state.trendMode) {
  if (mode === "year") return annualBudgetAmount();
  return Number(state.budgets?.[mode]) || 0;
}

function budgetLabel(mode = state.trendMode) {
  if (mode === "day") return "日预算";
  if (mode === "week") return "周预算";
  if (mode === "year") return "年预算参考";
  return "月预算";
}

/** 顶部周期 → 预算口径。「全部」与「自定义」没有对应自然周期预算。 */
function budgetKeyForPeriod(period = state.period) {
  if (period === "week") return "week";
  if (period === "month") return "month";
  if (period === "year") return "year";
  return null;
}

/** 顶部周期 → 趋势刻度。「全部」是历史累计，跨年时看月度或年度最直观。 */
function trendModeForPeriod(period = state.period) {
  // 自定义区间没有天然刻度，按跨度挑一个不会把柱子压成一片的粒度。
  if (period === "custom") {
    const bounds = customBounds();
    if (!bounds) return "month";
    const days = Math.round((bounds.end - bounds.start) / 86400000);
    return days <= 14 ? "day" : days <= 120 ? "week" : days <= 400 ? "month" : "year";
  }
  return budgetKeyForPeriod(period) || "month";
}

/** 图表的读法跟着窗口走：翻到过去时「近 7 天」「近 12 个月」就不成立了。 */
function trendModeTitle(mode = state.trendMode, series = state.activeTrendSeries) {
  const first = series[0];
  const last = series[series.length - 1];
  if (!first || !last) return "现金流趋势";
  if (mode === "day") {
    return `${formatContextualDate(first.start, { short: true })}–${formatContextualDate(last.start, { short: true })} 每日支出`;
  }
  if (mode === "week") {
    return `${formatContextualDate(first.start, { short: true })}–${formatContextualDate(addDays(last.end, -1), { short: true })} 周度支出`;
  }
  if (mode === "year") {
    return first.start.getFullYear() === last.start.getFullYear()
      ? `${first.start.getFullYear()}年年度支出`
      : `${first.start.getFullYear()}年–${last.start.getFullYear()}年 年度支出`;
  }
  if (first.start.getFullYear() === last.start.getFullYear()) {
    return `${first.start.getFullYear()}年月度支出`;
  }
  return `${first.start.getFullYear()}年${first.start.getMonth() + 1}月–${last.start.getFullYear()}年${last.start.getMonth() + 1}月 月度支出`;
}

function formatShortDate(date) {
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function weekEndFor(cursor) {
  const day = cursor.getDay() || 7;
  return addDays(cursor, 7 - day);
}

function trendWindowAnchor() {
  return startOfDay(state.trendWindowEnd || getAnchorDate());
}

/**
 * 窗口规则不变（日：连续 7 天；周：上月 1 号所在周起；月：当年 1 月起），
 * 只是终点从「今天」换成 trendWindowEnd。current 只标真正包含今天的那一期——
 * 窗口翻到过去时序列里就没有当前期。
 */
function trendSeries(mode = state.trendMode) {
  const anchor = trendWindowAnchor();
  const today = startOfDay(getAnchorDate());

  if (mode === "day") {
    return Array.from({ length: 7 }, (_, index) => {
      const start = addDays(anchor, index - 6);
      const end = addDays(start, 1);
      return {
        label: formatShortDate(start),
        title: formatContextualDate(start),
        amount: sumBetween(start, end),
        // 起止随序列一起带出去，明细格的「查看这段交易」要用它筛账本
        start,
        end,
        current: sameDay(start, today),
      };
    });
  }

  if (mode === "week") {
    const previousMonthStart = new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1);
    const series = [];
    // 从「上月 1 号所在自然周的周一」一路展示到当前周。
    // 起止都遵循周一至周日的完整自然周口径，避免首周被月界硬切后，
    // 用不足 7 天的数据和完整周预算比较。
    let cursor = startOfWeek(previousMonthStart);

    while (cursor <= anchor) {
      const endDate = weekEndFor(cursor);
      const end = addDays(startOfDay(endDate), 1);
      series.push({
        // 跨了两个月，「第 N 周」是「哪个月的第 N 周」说不清，改用周起始日。
        // 完整区间在下方明细格和 tooltip 里给（title 字段），轴上只要能对上号。
        label: formatShortDate(cursor),
        title: customRangeLabel({ start: cursor, end: endDate }, { short: true }),
        amount: sumBetween(cursor, end),
        start: cursor,
        end,
        current: cursor <= today && today < end,
      });
      cursor = end;
    }
    return series;
  }

  if (mode === "year") {
    const endYear = anchor.getFullYear();
    const startYear = Math.min(periodFloorYear(), endYear - 3);
    const series = [];
    for (let y = startYear; y <= endYear; y += 1) {
      const start = new Date(y, 0, 1);
      const end = new Date(y + 1, 0, 1);
      series.push({
        label: `${y}年`,
        title: `${y}年`,
        amount: sumBetween(start, end),
        start,
        end,
        current: start <= today && today < end,
      });
    }
    return series;
  }

  // 月度趋势采用滚动近 12 个月窗口，避免跨年到 1 月份时图上只剩孤零零一根柱子。
  const endMonth = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const startMonth = addMonths(endMonth, -11);
  const crossesYear = startMonth.getFullYear() !== endMonth.getFullYear();
  const series = [];
  for (let index = 0; index < 12; index += 1) {
    const cursor = addMonths(startMonth, index);
    const end = addMonths(cursor, 1);
    const showYear = crossesYear && (index === 0 || cursor.getMonth() === 0);
    series.push({
      label: showYear ? `${String(cursor.getFullYear()).slice(-2)}/${cursor.getMonth() + 1}月` : `${cursor.getMonth() + 1}月`,
      title: `${cursor.getFullYear()}年${cursor.getMonth() + 1}月`,
      amount: sumBetween(cursor, end),
      start: cursor,
      end,
      current: cursor <= today && today < end,
    });
  }
  return series;
}

function currentBudgetSpend(mode = state.trendMode) {
  const anchor = startOfDay(getAnchorDate());
  if (mode === "day") return sumBetween(anchor, addDays(anchor, 1));
  if (mode === "week") {
    const start = startOfWeek(anchor);
    return sumBetween(start, addDays(start, 7));
  }
  if (mode === "year") {
    const start = new Date(anchor.getFullYear(), 0, 1);
    return sumBetween(start, new Date(anchor.getFullYear() + 1, 0, 1));
  }
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  return sumBetween(start, addMonths(start, 1));
}

function remainingBudgetDays(mode = state.trendMode) {
  const anchor = startOfDay(getAnchorDate());
  if (mode === "day") return 1;
  if (mode === "week") {
    const end = addDays(startOfWeek(anchor), 7);
    return Math.max(1, Math.ceil((end - anchor) / 86400000));
  }
  if (mode === "year") {
    const end = new Date(anchor.getFullYear() + 1, 0, 1);
    return Math.max(1, Math.ceil((end - anchor) / 86400000));
  }
  const end = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1);
  return Math.max(1, Math.ceil((end - anchor) / 86400000));
}

/** 当前周期已过去的天数（历史已完结期即为该期完整天数），用于「日均支出」。 */
function elapsedDaysInPeriod(period = state.period, offset = state.periodOffset) {
  const anchor = startOfDay(getAnchorDate());
  if (["custom", "week", "month", "year"].includes(period)) {
    const bounds = activePeriodBounds(period, offset);
    if (!bounds) return 1;
    const end = Math.min(bounds.end.getTime(), addDays(anchor, 1).getTime());
    return Math.max(1, Math.round((end - bounds.start.getTime()) / 86400000));
  }
  const dates = analysisTransactions()
    .map((tx) => parseDate(tx.paid_at))
    .filter((date) => !Number.isNaN(date.getTime()));
  if (!dates.length) return 1;
  const earliest = startOfDay(new Date(Math.min(...dates)));
  return Math.max(1, Math.round((anchor - earliest) / 86400000) + 1);
}

/**
 * 环比基准。当期（offset === 0）尚未结束时比较上一周期的同期区间；
 * 步进到已完结历史周期（offset < 0）时，直接与紧邻的上一个完整自然周期对比。
 */
function comparisonBaseline(period = state.period, offset = state.periodOffset) {
  if (period === "custom") {
    // 自定义区间没有「上一个自然周期」，就和紧挨着的等长一段比，口径对等。
    const bounds = customBounds();
    if (!bounds) return null;
    const days = elapsedDaysInPeriod("custom");
    return {
      label: `较前 ${days} 天`,
      value: sumBetween(addDays(bounds.start, -days), bounds.start),
    };
  }
  if (period === "week") {
    const bounds = activePeriodBounds("week", offset);
    if (!bounds) return null;
    const previousStart = addDays(bounds.start, -7);
    if (offset === 0) {
      const elapsedDays = elapsedDaysInPeriod("week", 0);
      return {
        label: "较上周同期",
        value: sumBetween(previousStart, addDays(previousStart, elapsedDays)),
      };
    }
    return {
      label: "较前一周",
      value: sumBetween(previousStart, bounds.start),
    };
  }
  if (period === "month") {
    const bounds = activePeriodBounds("month", offset);
    if (!bounds) return null;
    const previousStart = addMonths(bounds.start, -1);
    if (offset === 0) {
      const elapsedDays = elapsedDaysInPeriod("month", 0);
      const previousMonthDays = new Date(
        previousStart.getFullYear(),
        previousStart.getMonth() + 1,
        0,
      ).getDate();
      const comparableDays = Math.min(elapsedDays, previousMonthDays);
      return {
        label: "较上月同期",
        value: sumBetween(previousStart, addDays(previousStart, comparableDays)),
      };
    }
    const prevLabel = previousStart.getFullYear() === bounds.start.getFullYear()
      ? `${previousStart.getMonth() + 1}月`
      : `${previousStart.getFullYear()}年${previousStart.getMonth() + 1}月`;
    return {
      label: `较${prevLabel}`,
      value: sumBetween(previousStart, bounds.start),
    };
  }
  if (period === "year") {
    const bounds = activePeriodBounds("year", offset);
    if (!bounds) return null;
    const prevYear = bounds.start.getFullYear() - 1;
    const previousStart = new Date(prevYear, 0, 1);
    if (offset === 0) {
      const elapsedDays = elapsedDaysInPeriod("year", 0);
      const comparableDays = Math.min(elapsedDays, daysInYear(prevYear));
      return {
        label: "较去年同期",
        value: sumBetween(previousStart, addDays(previousStart, comparableDays)),
      };
    }
    return {
      label: `较${prevYear}年`,
      value: sumBetween(previousStart, bounds.start),
    };
  }
  return null;
}

/**
 * 副标题只讲三件事：柱子覆盖哪段时间、红柱是什么意思、点一下会看到什么。
 * 虚线旁边已经写着预算额，这里不再复述。翻到过去时「近 7 天」「近 12 个月」不成立了，改报实际日期。
 */
function trendSpanText(mode = state.trendMode, series = state.activeTrendSeries) {
  const first = series[0];
  const last = series[series.length - 1];
  if (mode === "year") {
    if (!first || !last) return "历年账本";
    return first.start.getFullYear() === last.start.getFullYear()
      ? `${first.start.getFullYear()} 年`
      : `${first.start.getFullYear()} 年 – ${last.start.getFullYear()} 年`;
  }
  if (!state.trendWindowEnd || !first || !last) {
    if (mode === "day") return "近 7 天";
    if (mode === "week") return "上月初到本周";
    return "近 12 个月";
  }
  if (mode === "day") return `${formatContextualDate(first.start, { short: true })} – ${formatContextualDate(last.start, { short: true })}`;
  if (mode === "week") return `${formatContextualDate(first.start, { short: true })} – ${formatContextualDate(addDays(last.end, -1), { short: true })}`;
  return `${first.start.getFullYear()}年${first.start.getMonth() + 1}月 – ${last.start.getFullYear()}年${last.start.getMonth() + 1}月`;
}

function trendSubtitle(mode = state.trendMode) {
  const span = trendSpanText(mode);
  if (mode === "day") return `${span}，每天花了多少，超日预算的标红。点击柱子看明细。`;
  if (mode === "week") return `${span}，每周花了多少，超周预算的标红。点击柱子看明细。`;
  if (mode === "year") return `${span}，每年花了多少，超年预算参考的标红。点击柱子看年度月历。`;
  return `${span}，每月花了多少，超月预算的标红。点击柱子看明细。`;
}

function annotateTrendSeries(series, mode = state.trendMode) {
  const budget = budgetAmountForMode(mode);
  const label = budgetLabel(mode);
  return series.map((item) => {
    const overBy = budget > 0 ? item.amount - budget : 0;
    return {
      ...item,
      budget,
      budgetLabel: label,
      overBudget: overBy > 0,
      overBy: Math.max(overBy, 0),
    };
  });
}

/** 把坐标轴上界收敛到 1/2/2.5/5 × 10ⁿ，避免出现 437 这种刻度。 */
function niceCeil(value) {
  if (!(value > 0)) return 1;
  const exponent = Math.floor(Math.log10(value));
  const base = 10 ** exponent;
  const normalized = value / base;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
  return step * base;
}

function trendChartSvg(series, mode) {
  const width = 760;
  // 下面多了一整块下钻区，图表让出一点高度，弹窗里不用滚就能看到两者。
  const height = 250;
  // 右侧留一条槽放预算标签：放在图里的话，最右那根（通常就是当前期）的柱顶金额会和它叠在一起。
  const padding = { top: 26, right: 68, bottom: 34, left: 56 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const budget = budgetAmountForMode(mode);
  const rawMax = Math.max(...series.map((item) => item.amount), budget, 1);
  // 留出柱顶金额标签的位置
  const topValue = niceCeil(rawMax * 1.15);
  const band = chartWidth / Math.max(series.length, 1);
  const colWidth = Math.min(band * 0.5, 30);
  const xFor = (index) => padding.left + band * index + band / 2;
  const yFor = (value) => padding.top + chartHeight - (clamp(value, 0, topValue) / topValue) * chartHeight;
  const baseY = padding.top + chartHeight;

  const grid = Array.from({ length: 5 }, (_, index) => {
    const value = (topValue / 4) * index;
    const y = yFor(value);
    return `
      <line class="${index === 0 ? "trend-baseline" : "trend-grid-line"}" x1="${padding.left}" x2="${width - padding.right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"></line>
      <text class="trend-axis-value" x="${padding.left - 10}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${formatMoneyShort(value)}</text>
    `;
  }).join("");

  const budgetY = yFor(budget);
  const budgetGuide = budget > 0
    ? `
      <line class="trend-budget-line" x1="${padding.left}" x2="${width - padding.right}" y1="${budgetY.toFixed(1)}" y2="${budgetY.toFixed(1)}"></line>
      <text class="trend-budget-text" x="${width - padding.right + 8}" y="${clamp(budgetY - 3, padding.top + 9, baseY - 16).toFixed(1)}">
        <tspan>${escapeHtml(budgetLabel(mode))}</tspan>
        <tspan x="${width - padding.right + 8}" dy="14">${escapeHtml(formatMoneyShort(budget))}</tspan>
      </text>
    `
    : "";

  const columns = series
    .map((point, index) => {
      const x = xFor(index);
      const y = yFor(point.amount);
      const barHeight = Math.max(baseY - y, point.amount > 0 ? 3 : 1);
      const classes = ["trend-col"];
      if (point.overBudget) classes.push("over-budget");
      if (point.current) classes.push("is-current");
      const description = `${point.title}，${formatMoney(point.amount)}${point.overBudget ? `，超出${point.budgetLabel}${formatMoney(point.overBy)}` : ""}`;
      // 零支出那一期不标数：一排「¥0」只会把真正有数的那几根淹掉。
      const value = point.amount > 0
        ? `<text class="trend-bar-value${point.overBudget ? " is-over" : ""}" data-trend-index="${index}" x="${x.toFixed(1)}" y="${(baseY - barHeight - 6).toFixed(1)}" text-anchor="middle" aria-hidden="true">${escapeHtml(formatMoneyShort(point.amount))}</text>`
        : "";
      return `
        <g class="trend-slot" data-trend-index="${index}" tabindex="0" role="button" aria-pressed="false" aria-label="${escapeHtml(description)}">
          <rect class="trend-hit-zone" data-trend-index="${index}" x="${(x - band / 2).toFixed(1)}" y="${padding.top}" width="${band.toFixed(1)}" height="${chartHeight}"></rect>
          <rect class="${classes.join(" ")}" data-trend-index="${index}" x="${(x - colWidth / 2).toFixed(1)}" y="${(baseY - barHeight).toFixed(1)}" width="${colWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="3"></rect>
        </g>
        ${value}
        <text class="trend-axis-label${point.current ? " is-current" : ""}" data-trend-index="${index}" x="${x.toFixed(1)}" y="${height - 12}" text-anchor="middle">${escapeHtml(point.label)}</text>
      `;
    })
    .join("");

  return `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(trendModeTitle(mode, series))}">
      ${grid}
      ${budgetGuide}
      ${columns}
    </svg>
  `;
}

/** 当前那一期在序列里的下标。窗口翻到过去时序列里没有当前期，返回 null。 */
function currentTrendIndex() {
  const index = state.activeTrendSeries.findIndex((item) => item.current);
  return index >= 0 ? index : null;
}

/** 默认停在当前期；窗口里没有当前期（翻到了过去）就停在最右那一期。 */
function defaultTrendIndex() {
  const current = currentTrendIndex();
  if (current !== null) return current;
  return state.activeTrendSeries.length ? state.activeTrendSeries.length - 1 : null;
}

function trendIndexOf(start) {
  return state.activeTrendSeries.findIndex((item) => item.start.getTime() === start.getTime());
}

function selectedTrendItem() {
  return state.trendSelected === null ? null : state.activeTrendSeries[state.trendSelected] || null;
}

/**
 * 点选联动：柱子、下钻区、右栏是同一期数据的三种画法，选中一处其余跟着换。
 * 这是点击态，不是悬停态——鼠标扫过时依旧什么都不发生（上次去掉悬停联动的结论）。
 *
 * 总有一根柱子是选中的：取消（再点同一根 / 点空白处 / 传 null）一律落回默认那一期，
 * 而不是回到「什么都没选」——下钻区和右栏永远在讲某一期，图上就该有对应的高亮。
 *
 * 压暗其余柱子只在「看的不是默认那一期」时才开：那时才需要一眼定位点的是哪一根；
 * 默认态图表保持全亮，趋势本身才读得出来。
 *
 * keepDay：数据刷新后回到同一期时，下钻区里选中的那一天也保留。
 */
function setTrendSelection(index, { keepDay = false } = {}) {
  const fallback = defaultTrendIndex();
  const toggled = index === null || index === state.trendSelected ? null : index;
  const next = toggled === null ? fallback : toggled;
  state.trendSelected = next;
  if (!keepDay) {
    state.trendDayKey = null;
    state.trendMonthKey = null;
  }

  const atDefault = next === null || next === fallback;
  const chart = $("trendChart");
  chart.classList.toggle("has-selection", !atDefault);
  chart.querySelectorAll("[data-trend-index]").forEach((node) => {
    const active = Number(node.dataset.trendIndex) === next;
    node.classList.toggle("is-selected", active);
    if (node.classList.contains("trend-slot")) node.setAttribute("aria-pressed", active ? "true" : "false");
  });

  renderTrendBudgetPanel();
  renderTrendDrilldown();
}

/* ---- 翻页：‹ › 一次挪一期，挪出图表窗口时窗口跟着平移 ---- */

/** 某一天所在的那一期，半开区间。 */
function trendPeriodOf(date, mode = state.trendMode) {
  const day = startOfDay(date);
  if (mode === "day") return { start: day, end: addDays(day, 1) };
  if (mode === "week") {
    const start = startOfWeek(day);
    return { start, end: addDays(start, 7) };
  }
  if (mode === "year") {
    const start = new Date(day.getFullYear(), 0, 1);
    return { start, end: new Date(day.getFullYear() + 1, 0, 1) };
  }
  const start = new Date(day.getFullYear(), day.getMonth(), 1);
  return { start, end: addMonths(start, 1) };
}

function shiftTrendStart(start, mode, step) {
  if (mode === "day") return addDays(start, step);
  if (mode === "week") return addDays(start, 7 * step);
  if (mode === "year") return new Date(start.getFullYear() + step, 0, 1);
  return addMonths(start, step);
}

/** 最早一笔有效交易的那天。往回翻不能翻进一片空白里。 */
function earliestTrendDate() {
  let earliest = null;
  analysisTransactions().forEach((tx) => {
    const paidAt = parseDate(tx.paid_at);
    if (Number.isNaN(paidAt.getTime())) return;
    if (!earliest || paidAt < earliest) earliest = paidAt;
  });
  return earliest ? startOfDay(earliest) : null;
}

/** 上界是当前期（未来没有账），下界是最早一笔交易所在年（至少允许回看上一年）。 */
function trendCanShift(item, step, mode = state.trendMode) {
  const target = shiftTrendStart(item.start, mode, step);
  if (step > 0) return target <= startOfDay(getAnchorDate());
  const floor = new Date(periodFloorYear(), 0, 1);
  return trendPeriodOf(target, mode).end > floor;
}

function rebuildTrendSeries() {
  const mode = state.trendMode;
  const series = annotateTrendSeries(trendSeries(mode), mode);
  state.activeTrendSeries = series;
  $("trendSubtitle").textContent = trendSubtitle(mode);
  $("trendChart").innerHTML = trendChartSvg(series, mode);
}

function shiftTrendPeriod(step) {
  const mode = state.trendMode;
  const item = selectedTrendItem();
  if (!item || !trendCanShift(item, step, mode)) return;
  const target = shiftTrendStart(item.start, mode, step);
  let index = trendIndexOf(target);
  if (index < 0) {
    // 往回翻：目标那期落在窗口最右，它前面整段都看得见；
    // 往后翻：整窗前移一页，碰到今天就回到默认窗口。
    const today = startOfDay(getAnchorDate());
    const targetLastDay = addDays(trendPeriodOf(target, mode).end, -1);
    let end;
    if (step < 0) end = targetLastDay;
    else if (mode === "month") end = addDays(addMonths(target, 12), -1);
    else if (mode === "year") end = new Date(target.getFullYear() + 3, 11, 31);
    else end = mode === "day" ? addDays(target, 6) : addDays(targetLastDay, 28);
    state.trendWindowEnd = end >= today ? null : end;
    rebuildTrendSeries();
    index = trendIndexOf(target);
    // 序列整个换了，旧下标指的是别的期，不能让 setTrendSelection 当成「再点一次」去取消。
    state.trendSelected = null;
  }
  if (index >= 0) setTrendSelection(index);
}

/** 「回到本周 / 本月 / 今天」：窗口和选中一起复位。 */
function resetTrendToCurrent() {
  state.trendWindowEnd = null;
  renderTrendModal();
}

/* ---- 下钻区：年 → 12 个月，月 → 消费日历，周 → 七天，日 → 当天流水 ---- */

const TREND_WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];
const TREND_DETAIL_TITLE = { day: "当日交易", week: "一周消费", month: "消费日历", year: "年度月历" };
const TREND_RESET_LABEL = { day: "回到今天", week: "回到本周", month: "回到本月", year: "回到今年" };
const TREND_PREV_LABEL = { day: "前一天", week: "上一周", month: "上个月", year: "上一年" };
const TREND_NEXT_LABEL = { day: "后一天", week: "下一周", month: "下个月", year: "下一年" };
const TREND_CHEVRON_LEFT = ph("caret-left");
const TREND_CHEVRON_RIGHT = ph("caret-right");
const TREND_ARROW_RIGHT = ph("arrow-right");

function yearPrefix(date) {
  return date.getFullYear() !== getAnchorDate().getFullYear() ? `${date.getFullYear()}年` : "";
}

function trendDayTitle(date) {
  return `${yearPrefix(date)}${date.getMonth() + 1}月${date.getDate()}日 · 星期${TREND_WEEKDAY_NAMES[date.getDay()]}`;
}

function trendPeriodName(item, mode = state.trendMode) {
  if (mode === "day") return trendDayTitle(item.start);
  if (mode === "week") {
    const last = addDays(item.end, -1);
    return customRangeLabel({ start: item.start, end: last });
  }
  if (mode === "year") return `${item.start.getFullYear()}年`;
  return `${item.start.getFullYear()}年${item.start.getMonth() + 1}月`;
}

function dayInTrendItem(key, item) {
  if (!key || !item) return false;
  const day = dateFromKey(key);
  return day >= item.start && day < item.end;
}

/**
 * 一期里的有效交易和按天汇总。走 transactionsBetween，待订正的交易自然不在里面；
 * 金额一律净额（退款冲减），和柱子是同一个口径，下钻区的合计才对得上柱顶的数。
 */
function trendPeriodStats(item) {
  const transactions = transactionsBetween(item.start, item.end);
  const days = new Map();
  transactions.forEach((tx) => {
    const key = dateKey(parseDate(tx.paid_at));
    const entry = days.get(key) || { amount: 0, count: 0 };
    entry.amount += normalizeAmount(tx);
    entry.count += 1;
    days.set(key, entry);
  });
  // 日均只除以已经过完的天数，进行中的那一期不能拿整月去摊。
  const today = startOfDay(getAnchorDate());
  const elapsedEnd = Math.min(item.end.getTime(), addDays(today, 1).getTime());
  const elapsedDays = Math.max(1, Math.round((elapsedEnd - item.start.getTime()) / 86400000));
  const total = sum(transactions);
  return { transactions, days, total, count: transactions.length, elapsedDays, average: total / elapsedDays };
}

/** 今天在这期里就是今天；否则停在这期最后一个有账的日子；都没有就是最后一天。 */
function defaultTrendDayKey(item, stats) {
  const today = startOfDay(getAnchorDate());
  if (today >= item.start && today < item.end) return dateKey(today);
  const keys = [...stats.days.keys()].sort();
  return keys.length ? keys[keys.length - 1] : dateKey(addDays(item.end, -1));
}

function byPaidAtDesc(a, b) {
  return parseDate(b.paid_at) - parseDate(a.paid_at);
}

function clockTime(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 弹窗里的一笔交易。点开就是交易证据抽屉，抽屉盖在弹窗上面，看完关掉还在原处。 */
function trendTransactionRow(tx, { showTime = false } = {}) {
  const title = tx.merchant || tx.product || "未知商户";
  const pending = tx.classification_status === "pending";
  const category = tx.category || "uncategorized";
  const categoryText = pending ? "识别中" : categoryLabel(category);
  const isInflow = tx.direction === "inflow";
  const time = clockTime(parseDate(tx.paid_at));
  const thing = tx.thing && tx.thing !== title ? tx.thing : "";
  const meta = showTime ? [categoryText, thing].filter(Boolean).join(" · ") : `${categoryText} · ${time}`;
  const amount = `${isInflow ? "+" : ""}${formatMoney(tx.amount)}`;
  const uid = tx.transaction_uid || "";
  return `
    <li>
      <button
        class="trend-txn${showTime ? " has-time" : ""}"
        type="button"
        ${uid ? `data-transaction-uid="${escapeHtml(uid)}"` : "disabled"}
        aria-label="${escapeHtml(`${time} ${title} ${amount}，查看原始账单`)}"
      >
        ${showTime ? `<span class="trend-txn-time">${escapeHtml(time)}</span>` : ""}
        <span class="trend-txn-icon" style="color:${pending ? "var(--amber-8)" : categoryColor(category)}">${categoryIcon(pending ? "dots-three-circle" : categoryById(category)?.icon_key)}</span>
        <span class="trend-txn-main">
          <strong title="${escapeHtml(title)}">${escapeHtml(title)}</strong>
          <small title="${escapeHtml(meta)}">${escapeHtml(meta)}</small>
        </span>
        <span class="trend-txn-amount${isInflow ? " is-inflow" : ""}">${escapeHtml(amount)}</span>
        <span class="trend-txn-chevron">${TREND_CHEVRON_RIGHT}</span>
      </button>
    </li>
  `;
}

function trendPagerHtml(item, mode) {
  return `
    <div class="trend-pager" role="group" aria-label="切换查看的时段">
      <button class="trend-pager-step" type="button" data-trend-shift="-1" aria-label="${TREND_PREV_LABEL[mode]}" title="${TREND_PREV_LABEL[mode]}" ${trendCanShift(item, -1, mode) ? "" : "disabled"}>${TREND_CHEVRON_LEFT}</button>
      <span class="trend-pager-label" aria-live="polite">${escapeHtml(trendPeriodName(item, mode))}</span>
      <button class="trend-pager-step" type="button" data-trend-shift="1" aria-label="${TREND_NEXT_LABEL[mode]}" title="${TREND_NEXT_LABEL[mode]}" ${trendCanShift(item, 1, mode) ? "" : "disabled"}>${TREND_CHEVRON_RIGHT}</button>
      ${item.current ? "" : `<button class="trend-pager-reset" type="button" data-trend-reset>${TREND_RESET_LABEL[mode]}</button>`}
    </div>
  `;
}

function trendKpisHtml(stats, mode) {
  const spendTitle = mode === "week" ? "当周净支出" : mode === "year" ? "全年净支出" : "当月净支出";
  return `
    <dl class="trend-kpis">
      <div><dt>${spendTitle}</dt><dd>${escapeHtml(formatMoney(stats.total))}</dd></div>
      <div><dt>日均净支出</dt><dd>${escapeHtml(formatMoney(stats.average))}</dd></div>
      <div><dt>交易记录</dt><dd>${stats.count}<small> 笔</small></dd></div>
    </dl>
  `;
}

/**
 * 和上一期比。进行中的那一期只和上一期的同期比（口径同 comparisonBaseline），
 * 上一期压根没有记录时不给结论——「比上月少花 ¥3,000」在账本还没开始记的月份是句假话。
 */
function trendComparisonHtml(item, stats, mode) {
  if (mode === "day") return "";
  const previousStart = shiftTrendStart(item.start, mode, -1);
  let previousEnd = item.start;
  if (item.current) previousEnd = new Date(Math.min(previousEnd.getTime(), addDays(previousStart, stats.elapsedDays).getTime()));
  const previous = transactionsBetween(previousStart, previousEnd);
  if (!previous.length) return "";
  const prevUnitName = mode === "week"
    ? "上一周"
    : mode === "year"
      ? `${previousStart.getFullYear()}年`
      : previousStart.getFullYear() === item.start.getFullYear()
        ? `${previousStart.getMonth() + 1}月`
        : `${previousStart.getFullYear()}年${previousStart.getMonth() + 1}月`;
  const label = `较${prevUnitName}${item.current ? "同期" : ""}`;
  const diff = stats.total - sum(previous);
  if (Math.abs(diff) < 0.005) return `<p class="trend-compare is-flat">${label}持平</p>`;
  const less = diff < 0;
  return `
    <p class="trend-compare ${less ? "is-down" : "is-up"}">
      ${ph(less ? "trend-down" : "trend-up")}
      ${label}${less ? "少" : "多"}支出 <strong>${escapeHtml(formatMoney(Math.abs(diff)))}</strong>
    </p>
  `;
}

/** 日历格的颜色跟日预算走，和柱子「超预算变红」是同一套语义；改了预算颜色跟着变。 */
function trendDayLevel(entry) {
  if (!entry) return "none";
  const budget = state.budgets.day || 0;
  if (budget > 0 && entry.amount > budget) return "over";
  if (budget > 0 && entry.amount > budget / 2) return "mid";
  return "low";
}

function trendDayAriaLabel(day, entry) {
  return `${day.getMonth() + 1}月${day.getDate()}日，${entry ? `${formatMoney(entry.amount)}，${entry.count} 笔` : "没有记录"}`;
}

function trendMonthCalendarHtml(item, stats) {
  const today = startOfDay(getAnchorDate());
  const first = startOfWeek(item.start);
  const lastDay = addDays(item.end, -1);
  const weeks = Math.round((startOfWeek(lastDay) - first) / (7 * 86400000)) + 1;
  let peakKey = null;
  stats.days.forEach((entry, key) => {
    if (entry.amount > 0 && (!peakKey || entry.amount > stats.days.get(peakKey).amount)) peakKey = key;
  });

  const cells = [];
  for (let index = 0; index < weeks * 7; index += 1) {
    const day = addDays(first, index);
    // 邻月只留个淡色日期：看得出月份从周几开始，又不会被误当成本月的数。
    if (day < item.start || day >= item.end) {
      cells.push(`<span class="trend-cal-day is-outside" aria-hidden="true"><span class="trend-cal-date">${formatShortDate(day)}</span></span>`);
      continue;
    }
    const key = dateKey(day);
    const entry = stats.days.get(key);
    const selected = key === state.trendDayKey;
    const classes = ["trend-cal-day"];
    if (selected) classes.push("is-selected");
    if (sameDay(day, today)) classes.push("is-today");
    cells.push(`
      <button
        class="${classes.join(" ")}"
        type="button"
        data-trend-day="${key}"
        data-level="${trendDayLevel(entry)}"
        aria-pressed="${selected ? "true" : "false"}"
        tabindex="${selected ? 0 : -1}"
        aria-label="${escapeHtml(trendDayAriaLabel(day, entry))}${key === peakKey ? "，本月最高" : ""}"
        ${day > today ? "disabled" : ""}
      >
        <span class="trend-cal-date">${day.getDate()}</span>
        ${key === peakKey ? `<em class="trend-cal-peak">最高</em>` : ""}
        <span class="trend-cal-amount">
          ${entry
            ? `<span class="is-full">${escapeHtml(formatMoney(entry.amount))}</span><span class="is-short">${escapeHtml(formatMoneyShort(entry.amount))}</span>`
            : `<span class="is-none">–</span>`}
        </span>
      </button>
    `);
  }

  // 图例里预算额单独成一格放在最前：写成「超日预算 ¥500」会被读成「超了 ¥500」。
  // 后面几档只讲金额区间，和这个预算额的关系一眼能对上。
  const budget = state.budgets.day || 0;
  const half = formatMoneyShort(budget / 2);
  return `
    <div class="trend-calendar">
      <div class="trend-cal-weekdays" aria-hidden="true">${RANGE_WEEKDAYS.map((name) => `<span>${name}</span>`).join("")}</div>
      <div class="trend-cal-grid" role="group" aria-label="${escapeHtml(trendPeriodName(item, "month"))}每日支出，方向键切换日期">${cells.join("")}</div>
      <div class="trend-cal-legend">
        <span class="trend-cal-budget">日预算 <strong>${escapeHtml(formatMoneyShort(budget))}</strong></span>
        <span data-level="none"><i aria-hidden="true"></i>无记录</span>
        <span data-level="low"><i aria-hidden="true"></i>≤ ${escapeHtml(half)}</span>
        <span data-level="mid"><i aria-hidden="true"></i>${escapeHtml(half)} – ${escapeHtml(formatMoneyShort(budget))}</span>
        <span data-level="over"><i aria-hidden="true"></i>&gt; ${escapeHtml(formatMoneyShort(budget))} 超预算</span>
        <span class="trend-cal-hint">点日期看当日明细</span>
      </div>
    </div>
  `;
}

function trendWeekStripHtml(item, stats) {
  const today = startOfDay(getAnchorDate());
  const budget = state.budgets.day || 0;
  const days = Array.from({ length: 7 }, (_, index) => addDays(item.start, index));
  const peak = Math.max(0, ...days.map((day) => stats.days.get(dateKey(day))?.amount || 0));
  const budgetText = formatMoneyShort(budget);
  return `
    <div class="trend-week">
      <div class="trend-week-strip" role="group" aria-label="${escapeHtml(trendPeriodName(item, "week"))}每日支出，方向键切换日期">
        ${days.map((day) => {
          const key = dateKey(day);
          const entry = stats.days.get(key);
          const amount = entry?.amount || 0;
          const selected = key === state.trendDayKey;
          const classes = ["trend-week-day"];
          if (selected) classes.push("is-selected");
          if (sameDay(day, today)) classes.push("is-today");
          if (budget > 0 && amount > budget) classes.push("is-over");
          const ratio = peak > 0 ? clamp(amount / peak, 0, 1) : 0;
          return `
            <button
              class="${classes.join(" ")}"
              type="button"
              data-trend-day="${key}"
              aria-pressed="${selected ? "true" : "false"}"
              tabindex="${selected ? 0 : -1}"
              aria-label="${escapeHtml(`星期${TREND_WEEKDAY_NAMES[day.getDay()]}，${trendDayAriaLabel(day, entry)}`)}"
              ${day > today ? "disabled" : ""}
            >
              <span class="trend-week-name">周${TREND_WEEKDAY_NAMES[day.getDay()]}</span>
              <span class="trend-week-date">${formatShortDate(day)}</span>
              <span class="trend-week-bar" aria-hidden="true"><span style="--bar-ratio:${ratio.toFixed(4)}"></span></span>
              <strong class="trend-week-amount">${entry ? escapeHtml(formatMoney(amount)) : "–"}</strong>
              <small class="trend-week-count">${entry ? `${entry.count} 笔` : "无记录"}</small>
            </button>
          `;
        }).join("")}
      </div>
      <div class="trend-cal-legend trend-week-legend">
        ${budget > 0 ? `
          <span class="trend-cal-budget">日预算 <strong>${escapeHtml(budgetText)}</strong></span>
          <span class="is-week-ok"><i aria-hidden="true"></i>≤ ${escapeHtml(budgetText)} 预算内</span>
          <span class="is-week-over"><i aria-hidden="true"></i>&gt; ${escapeHtml(budgetText)} 超预算</span>
        ` : ""}
        <span class="trend-cal-hint">点日期看当日明细</span>
      </div>
    </div>
  `;
}

function monthKeyFromParts(year, monthIndex) {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
}

function monthInTrendYear(monthKey, item) {
  if (!monthKey || !item) return false;
  const [y, m] = String(monthKey).split("-").map(Number);
  return y === item.start.getFullYear() && m >= 1 && m <= 12;
}

function trendYearMonthMap(item, stats) {
  const year = item.start.getFullYear();
  const months = new Map();
  stats.transactions.forEach((tx) => {
    const d = parseDate(tx.paid_at);
    if (Number.isNaN(d.getTime()) || d.getFullYear() !== year) return;
    const key = monthKeyFromParts(year, d.getMonth());
    const entry = months.get(key) || { amount: 0, count: 0, monthIndex: d.getMonth() };
    entry.amount += normalizeAmount(tx);
    entry.count += 1;
    months.set(key, entry);
  });
  return months;
}

function defaultTrendMonthKey(item, stats) {
  const today = startOfDay(getAnchorDate());
  const year = item.start.getFullYear();
  if (today.getFullYear() === year) return monthKeyFromParts(year, today.getMonth());
  const monthMap = trendYearMonthMap(item, stats);
  const keys = [...monthMap.keys()].sort();
  return keys.length ? keys[keys.length - 1] : monthKeyFromParts(year, 11);
}

function trendMonthLevel(entry) {
  if (!entry || !(entry.count > 0)) return "none";
  const budget = Number(state.budgets?.month) || 0;
  if (budget > 0 && entry.amount > budget) return "over";
  if (budget > 0 && entry.amount > budget * 0.6) return "mid";
  return "low";
}

function trendYearMonthsHtml(item, stats) {
  const today = startOfDay(getAnchorDate());
  const thisMonthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const year = item.start.getFullYear();
  const monthMap = trendYearMonthMap(item, stats);
  let peakKey = null;
  monthMap.forEach((entry, key) => {
    if (entry.amount > 0 && (!peakKey || entry.amount > monthMap.get(peakKey).amount)) peakKey = key;
  });

  const cells = Array.from({ length: 12 }, (_, monthIndex) => {
    const monthStart = new Date(year, monthIndex, 1);
    const key = monthKeyFromParts(year, monthIndex);
    const entry = monthMap.get(key);
    const selected = key === state.trendMonthKey;
    const isCurrentMonth = monthStart.getTime() === thisMonthStart.getTime();
    const isFuture = monthStart > thisMonthStart;
    const classes = ["trend-year-month"];
    if (selected) classes.push("is-selected");
    if (isCurrentMonth) classes.push("is-current");
    const label = `${year}年${monthIndex + 1}月，${entry ? `${formatMoney(entry.amount)}，${entry.count} 笔` : "没有记录"}`;
    return `
      <button
        class="${classes.join(" ")}"
        type="button"
        data-trend-month="${key}"
        data-level="${trendMonthLevel(entry)}"
        aria-pressed="${selected ? "true" : "false"}"
        tabindex="${selected ? 0 : -1}"
        aria-label="${escapeHtml(label)}${key === peakKey ? "，全年最高" : ""}"
        ${isFuture ? "disabled" : ""}
      >
        <span class="trend-year-month-head">
          <span class="trend-year-month-name">${monthIndex + 1}月</span>
          ${key === peakKey ? `<em class="trend-cal-peak">最高</em>` : ""}
        </span>
        <strong class="trend-year-month-amount num">${entry ? escapeHtml(formatMoneyShort(entry.amount)) : "–"}</strong>
        <small class="trend-year-month-count">${entry ? `${entry.count} 笔` : "无记录"}</small>
      </button>
    `;
  }).join("");

  const monthBudget = Number(state.budgets?.month) || 0;
  return `
    <div class="trend-year">
      <div class="trend-year-grid" role="group" aria-label="${year}年各月支出，方向键切换月份">${cells}</div>
      <div class="trend-cal-legend">
        ${monthBudget > 0 ? `
          <span class="trend-cal-budget">月预算 <strong>${escapeHtml(formatMoneyShort(monthBudget))}</strong></span>
          <span data-level="none"><i aria-hidden="true"></i>无记录</span>
          <span data-level="low"><i aria-hidden="true"></i>预算内</span>
          <span data-level="over"><i aria-hidden="true"></i>&gt; ${escapeHtml(formatMoneyShort(monthBudget))} 超预算</span>
        ` : `<span data-level="none"><i aria-hidden="true"></i>无记录</span>`}
        <span class="trend-cal-hint">点月份看当月去向</span>
      </div>
    </div>
  `;
}

function trendMonthSideDetailHtml(item, stats) {
  const [year, monthNum] = String(state.trendMonthKey || `${item.start.getFullYear()}-01`).split("-").map(Number);
  const monthStart = new Date(year, monthNum - 1, 1);
  const monthEnd = addMonths(monthStart, 1);
  const monthTxs = stats.transactions.filter((tx) => {
    const d = parseDate(tx.paid_at);
    return !Number.isNaN(d.getTime()) && d >= monthStart && d < monthEnd;
  });
  const monthTotal = sum(monthTxs);
  const spending = monthTxs.filter((tx) => tx.direction !== "inflow");
  const entries = Object.entries(groupByCategory(spending)).sort((a, b) => b[1].amount - a[1].amount);
  const categoryTotal = entries.reduce((acc, [, value]) => acc + value.amount, 0);
  const share = monthTotal > 0 && stats.total > 0 ? (monthTotal / stats.total) * 100 : null;
  const top = largest(spending);

  return `
    <header class="trend-side-head">
      <h3>当月明细</h3>
      ${monthTxs.length ? `<span>${monthTxs.length} 笔</span>` : ""}
    </header>
    <p class="trend-side-date">${year}年${monthNum}月</p>
    <div class="trend-side-figure">
      <strong>${escapeHtml(formatMoney(monthTotal))}</strong>
      <small>当月净支出</small>
    </div>
    ${entries.length && categoryTotal > 0 ? `
      <ul class="trend-category-list">
        ${entries.slice(0, 5).map(([category, value]) => {
          const catShare = (value.amount / categoryTotal) * 100;
          const color = categoryColor(category);
          return `
            <li class="trend-category-row">
              <span class="trend-category-name"><span class="legend-dot" style="--seg-color:${color}" aria-hidden="true"></span>${escapeHtml(categoryLabel(category))}</span>
              <strong>${escapeHtml(formatMoney(value.amount))}</strong>
              <small>${value.count} 笔 · ${catShare.toFixed(1)}%</small>
              <div class="category-track" aria-hidden="true"><span style="--category-ratio:${(clamp(catShare, 0, 100) / 100).toFixed(4)};--seg-color:${color}"></span></div>
            </li>
          `;
        }).join("")}
      </ul>
    ` : `<p class="trend-side-empty">这个月没有支出记录。</p>`}
    ${share === null ? "" : `
      <p class="trend-side-share">
        <span>占全年支出</span>
        <strong>${share.toFixed(1)}%</strong>
      </p>
    `}
    ${top && positiveSpend(top) > 0 ? `
      <button class="trend-side-largest" type="button" ${top.transaction_uid ? `data-transaction-uid="${escapeHtml(top.transaction_uid)}"` : "disabled"}>
        <span>最大单笔</span>
        <small>${escapeHtml(top.merchant || top.product || "未知商户")}</small>
        <strong>${escapeHtml(formatMoney(top.amount))}</strong>
      </button>
    ` : ""}
    ${monthTxs.length ? `
      <button class="trend-detail-jump is-compact" type="button" data-trend-jump="month">到账本里看这个月${TREND_ARROW_RIGHT}</button>
    ` : ""}
  `;
}

function trendDayListHtml(stats) {
  const transactions = stats.transactions.slice().sort(byPaidAtDesc);
  if (!transactions.length) {
    return emptyState({ icon: "empty", title: "这一天没有消费记录", hint: "翻到别的日子看看，或者点上面的柱子。" });
  }
  return `<ol class="trend-txn-list is-timeline">${transactions.map((tx) => trendTransactionRow(tx, { showTime: true })).join("")}</ol>`;
}

function trendDetailHtml(item, stats) {
  const mode = state.trendMode;
  let body = "";
  if (mode === "day") {
    body = `
      <p class="trend-day-summary">
        <span>${stats.count} 笔</span>
        <span aria-hidden="true">·</span>
        <strong>${escapeHtml(formatMoney(stats.total))}</strong>
      </p>
      ${trendDayListHtml(stats)}
    `;
  } else if (mode === "year") {
    body = `${trendKpisHtml(stats, mode)}${trendYearMonthsHtml(item, stats)}`;
  } else {
    body = `${trendKpisHtml(stats, mode)}${mode === "month" ? trendMonthCalendarHtml(item, stats) : trendWeekStripHtml(item, stats)}`;
  }
  const jumpText = mode === "day"
    ? "到账本里看这一天"
    : `查看这${mode === "week" ? "一周" : mode === "year" ? "一年" : "个月"}全部 ${stats.count} 笔交易`;
  return `
    <header class="trend-detail-head">
      <h3 class="trend-detail-title">${TREND_DETAIL_TITLE[mode]}</h3>
      ${trendPagerHtml(item, mode)}
    </header>
    ${body}
    <footer class="trend-detail-foot">
      ${trendComparisonHtml(item, stats, mode)}
      ${stats.count ? `<button class="trend-detail-jump" type="button" data-trend-jump="period">${jumpText}${TREND_ARROW_RIGHT}</button>` : ""}
      <p class="trend-detail-note">按有效账本记录统计，待订正的交易不计入。</p>
    </footer>
  `;
}

/** 周 / 月：右栏是下钻区里选中那一天的流水。 */
function trendDayDetailHtml(stats, mode) {
  const key = state.trendDayKey;
  const day = dateFromKey(key);
  const entry = stats.days.get(key);
  const transactions = stats.transactions.filter((tx) => dateKey(parseDate(tx.paid_at)) === key).sort(byPaidAtDesc);
  const share = entry && entry.amount > 0 && stats.total > 0 ? (entry.amount / stats.total) * 100 : null;
  return `
    <header class="trend-side-head">
      <h3>当日明细</h3>
      ${entry ? `<span>${entry.count} 笔</span>` : ""}
    </header>
    <p class="trend-side-date">${escapeHtml(trendDayTitle(day))}</p>
    <div class="trend-side-figure">
      <strong>${escapeHtml(formatMoney(entry?.amount || 0))}</strong>
      <small>当日净支出</small>
    </div>
    ${transactions.length
      ? `<ol class="trend-txn-list">${transactions.map((tx) => trendTransactionRow(tx)).join("")}</ol>`
      : `<p class="trend-side-empty">这一天没有消费记录。</p>`}
    ${share === null ? "" : `
      <p class="trend-side-share">
        <span>占${mode === "week" ? "当周" : "当月"}支出</span>
        <strong>${share.toFixed(1)}%</strong>
      </p>
    `}
    ${transactions.length ? `
      <button class="trend-detail-jump is-compact" type="button" data-trend-jump="day">到账本里看这一天${TREND_ARROW_RIGHT}</button>
      <p class="trend-side-hint">点交易可追溯原始账单</p>
    ` : ""}
  `;
}

/** 日：右栏是这一天的钱流向了哪些分类。退款不算「去向」，先滤掉。 */
function trendCategoryBreakdownHtml(stats) {
  const spending = stats.transactions.filter((tx) => tx.direction !== "inflow");
  const entries = Object.entries(groupByCategory(spending)).sort((a, b) => b[1].amount - a[1].amount);
  const total = entries.reduce((acc, [, value]) => acc + value.amount, 0);
  const head = `
    <header class="trend-side-head">
      <h3>当日支出去向</h3>
      <span>按消费分类</span>
    </header>
  `;
  if (!entries.length || total <= 0) return `${head}<p class="trend-side-empty">这一天没有支出。</p>`;
  const top = largest(spending);
  return `
    ${head}
    <ul class="trend-category-list">
      ${entries.map(([category, value]) => {
        const share = (value.amount / total) * 100;
        const color = categoryColor(category);
        return `
          <li class="trend-category-row">
            <span class="trend-category-name"><span class="legend-dot" style="--seg-color:${color}" aria-hidden="true"></span>${escapeHtml(categoryLabel(category))}</span>
            <strong>${escapeHtml(formatMoney(value.amount))}</strong>
            <small>${value.count} 笔 · ${share.toFixed(1)}%</small>
            <div class="category-track" aria-hidden="true"><span style="--category-ratio:${(clamp(share, 0, 100) / 100).toFixed(4)};--seg-color:${color}"></span></div>
          </li>
        `;
      }).join("")}
    </ul>
    ${top && positiveSpend(top) > 0 ? `
      <button class="trend-side-largest" type="button" ${top.transaction_uid ? `data-transaction-uid="${escapeHtml(top.transaction_uid)}"` : "disabled"}>
        <span>最大单笔</span>
        <small>${escapeHtml(top.merchant || top.product || "未知商户")}</small>
        <strong>${escapeHtml(formatMoney(top.amount))}</strong>
      </button>
    ` : ""}
  `;
}

function renderTrendDrilldown() {
  const item = selectedTrendItem();
  const detail = $("trendDetail");
  const side = $("trendSidePanel");
  if (!item) {
    detail.innerHTML = "";
    side.innerHTML = "";
    return;
  }
  const stats = trendPeriodStats(item);
  const mode = state.trendMode;
  if (mode === "year") {
    if (!monthInTrendYear(state.trendMonthKey, item)) state.trendMonthKey = defaultTrendMonthKey(item, stats);
  } else if (mode !== "day" && !dayInTrendItem(state.trendDayKey, item)) {
    state.trendDayKey = defaultTrendDayKey(item, stats);
  }
  detail.innerHTML = trendDetailHtml(item, stats);
  if (mode === "day") side.innerHTML = trendCategoryBreakdownHtml(stats);
  else if (mode === "year") side.innerHTML = trendMonthSideDetailHtml(item, stats);
  else side.innerHTML = trendDayDetailHtml(stats, mode);
}

/** 选日只换右栏，下钻区就地改选中态——整块重画会把键盘焦点弄丢。 */
function selectTrendDay(key) {
  const item = selectedTrendItem();
  if (!item || state.trendMode === "day" || state.trendMode === "year" || !dayInTrendItem(key, item)) return;
  if (dateFromKey(key) > startOfDay(getAnchorDate())) return;
  state.trendDayKey = key;
  $("trendDetail").querySelectorAll("[data-trend-day]").forEach((node) => {
    const active = node.dataset.trendDay === key;
    node.classList.toggle("is-selected", active);
    node.setAttribute("aria-pressed", active ? "true" : "false");
    node.tabIndex = active ? 0 : -1;
  });
  $("trendSidePanel").innerHTML = trendDayDetailHtml(trendPeriodStats(item), state.trendMode);
}

function selectTrendMonth(monthKey) {
  const item = selectedTrendItem();
  if (!item || state.trendMode !== "year" || !monthInTrendYear(monthKey, item)) return;
  const [y, m] = String(monthKey).split("-").map(Number);
  const today = startOfDay(getAnchorDate());
  if (new Date(y, m - 1, 1) > new Date(today.getFullYear(), today.getMonth(), 1)) return;
  state.trendMonthKey = monthKey;
  $("trendDetail").querySelectorAll("[data-trend-month]").forEach((node) => {
    const active = node.dataset.trendMonth === monthKey;
    node.classList.toggle("is-selected", active);
    node.setAttribute("aria-pressed", active ? "true" : "false");
    node.tabIndex = active ? 0 : -1;
  });
  $("trendSidePanel").innerHTML = trendMonthSideDetailHtml(item, trendPeriodStats(item));
}

/**
 * 窄屏下右栏被挤到下钻区后面，点了日期却看不到明细。
 * 只在它整块落在视口外时才滚，且用 nearest —— 已经看得见就不要动画面。
 */
function revealTrendSidePanel() {
  const panel = $("trendSidePanel");
  if (!panel) return;
  const rect = panel.getBoundingClientRect();
  if (rect.top < window.innerHeight - 72 && rect.bottom > 0) return;
  panel.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "nearest" });
}

/** 下钻区和右栏里的「去账本」：period = 选中的这一期，day = 右栏那一天，month = 年度右栏那一个月。 */
function jumpFromTrend(kind) {
  const item = selectedTrendItem();
  if (!item) return;
  if (kind === "day" && state.trendMode !== "day" && state.trendMode !== "year" && state.trendDayKey) {
    const start = dateFromKey(state.trendDayKey);
    jumpToTrendPeriod({ start, end: addDays(start, 1) });
    return;
  }
  if (kind === "month" && state.trendMode === "year" && state.trendMonthKey) {
    const [y, m] = String(state.trendMonthKey).split("-").map(Number);
    const start = new Date(y, m - 1, 1);
    jumpToTrendPeriod({ start, end: addMonths(start, 1) });
    return;
  }
  jumpToTrendPeriod(item);
}

/** 数值换了才动一下，同一个值反复写不该闪。 */
function swapText(node, text) {
  if (!node) return;
  const next = String(text);
  if (node.textContent === next) return;
  node.textContent = next;
  if (prefersReducedMotion()) return;
  node.animate?.(
    [
      { opacity: 0, transform: "translateY(4px)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: 200, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
  );
}

function trendSpendLabel(mode = state.trendMode) {
  if (mode === "day") return "当日支出";
  if (mode === "week") return "当周支出";
  if (mode === "year") return "全年支出";
  return "当月支出";
}

function trendScopeText(mode = state.trendMode) {
  if (mode === "day") return "今日";
  if (mode === "week") return "本周";
  if (mode === "year") return "今年";
  return "本月";
}

/**
 * 预算区跟着选中的柱子走，数字一律取那根柱子的值——右栏和图上被高亮的那一期
 * 必须是同一个数（周刻度跨月时，序列里的当周和 currentBudgetSpend 本来就可能不等，
 * 以图表为准）。停在当前那一期是默认态，翻看别的一期才算「查看中」：
 * 玉色边框、「回到当前」按钮、底部那行换成实际支出，都用这个判据。
 *
 * 结余那一格的标题先判超支：超了一律「超出预算」，不分时态；没超再看时态，
 * 还在进行中的说「还能花」（用户此刻真正要问的是还能花多少），
 * 已经过去的那一期是既成事实，叫「结余」。时态本身由上方口径行的胶囊承担。
 * 底部那行也从「日均可用」换成那一期的实际支出——对已完成的区间来说，
 * 日均可用没有意义。
 */
function renderTrendBudgetPanel() {
  const mode = state.trendMode;
  const budget = budgetAmountForMode(mode);
  const index = state.trendSelected;
  const item = index === null ? null : state.activeTrendSeries[index] || null;
  // 停在当前那一期 = 默认态，它同时也是唯一还在进行中的那一期；
  // 翻看别的一期 = 查看中，那一期已经走完。
  const ongoing = item ? Boolean(item.current) : true;
  const inspecting = Boolean(item) && !ongoing;
  const spend = item ? Math.max(item.amount, 0) : currentBudgetSpend(mode);
  const hasBudget = budget > 0;
  const usage = hasBudget ? Math.round((spend / budget) * 100) : null;
  const remaining = budget - spend;
  const average = remaining / remainingBudgetDays(mode);

  $("trendBudgetPanel").classList.toggle("is-inspecting", inspecting);
  swapText($("trendBudgetScopeText"), inspecting ? item.title : trendScopeText(mode));
  swapText($("trendBudgetScopeState"), ongoing ? "进行中" : "已完成");
  $("trendBudgetReset").hidden = !inspecting;

  swapText($("trendBudgetLabel"), budgetLabel(mode));
  swapText($("trendBudgetValue"), formatMoney(budget));
  swapText($("trendBudgetPercent"), hasBudget ? `${usage}%` : "--");
  // 「结余 -¥265」是句病句：超了就直说超了多少，符号和标签不该互相打架。
  const over = hasBudget && remaining < 0;
  const restLabel = over ? "超出预算" : ongoing ? "还能花" : "结余";
  swapText($("trendBudgetRestLabel"), restLabel);
  swapText($("trendBudgetRemaining"), hasBudget ? formatMoney(Math.abs(remaining)) : "--");

  if (inspecting) {
    swapText($("trendBudgetAverageLabel"), trendSpendLabel(mode));
    swapText($("trendBudgetAverage"), formatMoney(spend));
  } else {
    swapText($("trendBudgetAverageLabel"), mode === "day" ? "计算口径" : "日均可用");
    swapText($("trendBudgetAverage"), mode === "day" ? "按今日消费计算" : formatMoney(average));
  }

  const progress = $("trendBudgetProgress");
  progress.style.setProperty("--meter-ratio", String(clamp(usage || 0, 0, 100) / 100));
  const meter = progress.closest(".meter");
  if (meter) meter.dataset.level = !hasBudget ? "ok" : usage > 100 ? "over" : usage >= 80 ? "warn" : "ok";
  $("trendBudgetRemaining").closest(".budget-rest")?.classList.toggle("is-negative", over);
}

/**
 * 打开弹窗、切刻度：窗口和选中一起回到当前期——换口径后同一个序号指的是另一段时间。
 * 数据刷新（证据抽屉里改了一笔、同步完成）走 preserveSelection：在弹窗里校正完一笔交易，
 * 人还该停在刚才看的那一期、那一天，而不是被弹回本月。
 */
function renderTrendModal({ preserveSelection = false, keepWindow = false, targetStart = null } = {}) {
  const mode = state.trendMode;
  const previous = preserveSelection ? selectedTrendItem() : null;
  if (!preserveSelection && !keepWindow) state.trendWindowEnd = null;
  rebuildTrendSeries();

  const index = previous
    ? trendIndexOf(previous.start)
    : targetStart
      ? trendIndexOf(targetStart)
      : -1;
  state.trendSelected = null;
  setTrendSelection(index >= 0 ? index : null, { keepDay: Boolean(previous) && index >= 0 });

  document.querySelectorAll("[data-trend-mode]").forEach((button) => {
    const active = button.dataset.trendMode === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", active ? "true" : "false");
    button.tabIndex = active ? 0 : -1;
  });
}

function renderBudgetForm() {
  $("dayBudgetInput").value = state.budgets.day;
  $("weekBudgetInput").value = state.budgets.week;
  $("monthBudgetInput").value = state.budgets.month;
  clearBudgetError();
}

function clearBudgetError() {
  const error = $("budgetError");
  error.hidden = true;
  error.textContent = "";
  document.querySelectorAll("#budgetForm .field-control").forEach((node) => node.classList.remove("has-error"));
}

function saveBudgets(budgets) {
  state.budgets = budgets;
  if (!$("trendModal").hidden) renderTrendModal({ preserveSelection: true });
  renderHeroBudget();
  if (state.demo) {
    try {
      localStorage.setItem(budgetStorageKey, JSON.stringify(budgets));
    } catch {
      /* 隐私模式下写不进去也不影响本次使用 */
    }
    return Promise.resolve();
  }
  return putServerBudgets(budgets).catch((error) => {
    showToast(`预算没能保存到账户：${error.message}`, "error");
  });
}

function putServerBudgets(budgets) {
  return categoryRequest("./api/v1/settings/budgets", { method: "PUT", body: JSON.stringify({ budgets }) });
}

async function loadServerBudgets() {
  if (state.demo) return;
  const payload = await categoryRequest("./api/v1/settings/budgets", { cache: "no-store" });
  if (payload.budgets) {
    state.budgets = normalizeBudgets(payload.budgets);
    return;
  }
  // 账户里还没有预算：把这台浏览器以前存的搬上去一次，之后以账户为准
  const local = readLocalBudgets();
  if (!local) return;
  state.budgets = normalizeBudgets(local);
  await putServerBudgets(state.budgets);
  try {
    localStorage.removeItem(budgetStorageKey);
  } catch {
    /* 清不掉也无妨，账户里已经有了 */
  }
}

/* ---------------------------- 账户 ---------------------------- */

async function loadAccount() {
  const response = await fetch("./api/v1/me", { cache: "no-store" });
  if (!response.ok) return;
  const payload = await response.json();
  state.account = payload.user || null;
  if (payload.demo) state.demo = true;
}

function setFormError(id, message) {
  const node = $(id);
  node.textContent = message || "";
  node.hidden = !message;
}

function renderAccountModal() {
  const account = state.account || {};
  const demo = Boolean(state.demo);
  $("accountDemoNotice").hidden = !demo;
  $("accountEmailValue").textContent = account.email || (demo ? "演示模式" : "");
  $("accountDisplayNameInput").value = account.display_name || "";
  $("accountCurrentPassword").value = "";
  $("accountNewPassword").value = "";
  setFormError("accountProfileError", "");
  setFormError("accountPasswordError", "");
  document
    .querySelectorAll("#accountProfileForm input, #accountProfileForm button, #accountPasswordForm input, #accountPasswordForm button")
    .forEach((node) => {
      node.disabled = demo;
    });
  $("accountLogoutForm").hidden = demo;
  $("accountAdminSection").hidden = !account.is_admin;
  if (account.is_admin) loadInvites();
}

function formatInviteTime(value) {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function renderInvites(invites) {
  $("accountInviteList").innerHTML = invites
    .slice(0, 6)
    .map((invite) => {
      const spent = invite.used || invite.expired;
      let meta = `${formatInviteTime(invite.expires_at)} 前有效`;
      if (invite.used) meta = `已被 ${invite.used_by_email || "用户"} 使用`;
      else if (invite.expired) meta = "已过期";
      return `<li class="invite-item${spent ? " is-spent" : ""}">
        <span class="invite-code">${escapeHtml(invite.code)}</span>
        <span class="invite-meta">${escapeHtml(meta)}</span>
      </li>`;
    })
    .join("");
}

async function loadInvites() {
  try {
    const payload = await categoryRequest("./api/v1/invites", { cache: "no-store" });
    renderInvites(payload.invites || []);
  } catch (error) {
    showToast(`邀请码读取失败：${error.message}`, "error");
  }
}

async function copyText(text) {
  // navigator.clipboard 只在 HTTPS 和 localhost 下才有；用局域网 IP 打开（手机调试）时是 undefined，
  // Safari 里请求返回后再复制也会被拒。两种情况都退回到「选中隐藏文本框再执行复制」。
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return legacyCopyText(text);
  }
}

function legacyCopyText(text) {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  // 字号不小于 16px，iOS 才不会在选中时放大页面
  textarea.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px;";
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length); // iOS 只认这个
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

// 服务端返回首页时把当前账户的称呼写进 <meta name="cfo-owner">（App.jsx 的开场页读同一处）。
// 注意：这个文件不能加 import——一旦变成带 import 的模块，打包会改用另一种方式包裹
// vendor/gsap.min.js，浏览器里直接报错白屏。
function ownerMeta() {
  return document.querySelector('meta[name="cfo-owner"]');
}

function ownerName() {
  return ownerMeta()?.content.trim() || "";
}

function wireAccount() {
  $("openAccountModal").addEventListener("click", () => openModal("accountModal"));

  $("accountProfileForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    setFormError("accountProfileError", "");
    try {
      const payload = await categoryRequest("./api/v1/me", {
        method: "PATCH",
        body: JSON.stringify({ display_name: $("accountDisplayNameInput").value }),
      });
      state.account = payload.user;
      if (ownerMeta()) ownerMeta().content = payload.user.display_name || "";
      showToast("称呼已更新");
    } catch (error) {
      setFormError("accountProfileError", error.message);
    }
  });

  $("accountPasswordForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    setFormError("accountPasswordError", "");
    try {
      await categoryRequest("./api/v1/me/password", {
        method: "POST",
        body: JSON.stringify({
          current_password: $("accountCurrentPassword").value,
          new_password: $("accountNewPassword").value,
        }),
      });
      $("accountCurrentPassword").value = "";
      $("accountNewPassword").value = "";
      showToast("密码已修改，其他设备需要重新登录");
    } catch (error) {
      setFormError("accountPasswordError", error.message);
    }
  });

  $("createInviteButton").addEventListener("click", async () => {
    try {
      const payload = await categoryRequest("./api/v1/invites", { method: "POST" });
      const code = payload.invite.code;
      await loadInvites();
      showToast((await copyText(code)) ? `邀请码 ${code} 已复制` : `邀请码 ${code}`);
    } catch (error) {
      showToast(`生成邀请码失败：${error.message}`, "error");
    }
  });
}

/* ---------------------------- 分类目录维护 ---------------------------- */

/** 分类图标的中文名，给图标选择器做提示和读屏用。键和后端 ALLOWED_ICON_KEYS 一一对应。 */
const CATEGORY_ICON_LABELS = {
  coffee: "咖啡", "fork-knife": "餐饮", cake: "蛋糕", cherries: "水果", basket: "购物篮", tote: "手提袋",
  package: "包裹", "t-shirt": "服饰", scissors: "理发", couch: "沙发", buildings: "楼宇", drop: "水滴",
  phone: "电话", cloud: "云服务", devices: "数码", subway: "地铁", car: "汽车", "letter-circle-p": "停车",
  "charging-station": "充电桩", island: "海岛", tent: "帐篷", heartbeat: "健康", "baby-carriage": "婴儿车",
  "paw-print": "宠物", student: "学生", "book-open": "书", "pencil-simple": "铅笔", ticket: "门票",
  clover: "四叶草", club: "扑克", "chart-line-up": "上涨", "credit-card": "信用卡", "money-wavy": "纸币",
  "arrow-u-up-left": "退回", "arrows-left-right": "转账", handshake: "握手", "hand-heart": "公益",
  "shield-plus": "保障", "dots-three-circle": "其他", "beer-stein": "啤酒", "game-controller": "游戏",
  "film-strip": "电影", headphones: "耳机", camera: "相机", "dice-six": "骰子", tooth: "牙科", broom: "保洁",
  dog: "狗", cat: "猫", bone: "骨头",
};

function categoryIcon(iconKey) {
  return ph(iconKey in PHOSPHOR_ICONS ? iconKey : "dots-three-circle", "category-symbol");
}

function setCategoryStatus(message = "", kind = "success") {
  state.categoryStatus = message;
  state.categoryStatusKind = kind;
  const node = $("categorySaveStatus");
  if (node) {
    node.textContent = message;
    node.className = `category-save-status is-${kind}`;
    node.hidden = !message;
  }
}

/*
 * 排序箭头是「动作」，不是「分类」。原来借 categoryIcon("transfer") 那枚双向箭头，
 * 再靠 CSS 旋转 ±90° 凑方向——旋转一个双向符号得到的还是双向符号，两枚长得一模一样，
 * 每次都得先猜哪个是上、哪个是下。这里给它单独的单向箭头，和「我的常问」那组同款，
 * 全站的排序控件说同一种话。
 */
const ORDER_ARROWS = {
  up: "arrow-up",
  down: "arrow-down",
  // 未激活态：两个方向都还没选，用上下双箭头，别跟上面两个单向箭头撞脸。
  neutral: "caret-up-down",
};

/** 金额表头的三态排序：date（默认，按时间）→ desc（金额从大到小）→ asc（从小到大）→ date。 */
const AMOUNT_SORT_CYCLE = { date: "desc", desc: "asc", asc: "date" };
const AMOUNT_SORT_ICON = { date: "neutral", desc: "down", asc: "up" };
const AMOUNT_SORT_NEXT_LABEL = {
  date: "按金额从大到小排序",
  desc: "按金额从小到大排序",
  asc: "取消金额排序，恢复按时间排序",
};

function orderArrow(direction) {
  return ph(ORDER_ARROWS[direction]);
}

function renderCategoryRow(item, { primary = false, index = 0, total = 1 } = {}) {
  const selected = state.categorySelectedId === item.id && !state.categoryDraftNew;
  const readonly = state.demo ? " disabled" : "";
  // 头尾的那一端本来就没得可去。先禁用再说，而不是让人点一下才发现没反应；
  // 一亮一灰摆在一起，顺带也把「哪个是上、哪个是下」讲清楚了。
  const noUp = readonly || index === 0 ? " disabled" : "";
  const noDown = readonly || index === total - 1 ? " disabled" : "";
  return `
    <div class="category-list-row${selected ? " is-selected" : ""}${item.is_enabled ? "" : " is-disabled"}" data-category-row="${escapeHtml(item.id)}"${primary && !state.demo ? ' draggable="true"' : ""}>
      <button class="category-row-main" type="button" data-category-select="${escapeHtml(item.id)}" aria-pressed="${selected}">
        <span class="category-glyph" style="--category-color:${categoryColor(item.id)}">${categoryIcon(item.icon_key)}</span>
        <span class="category-row-copy">
          <strong>${escapeHtml(item.display_name)}</strong>
          <small>${item.transaction_count} 笔历史交易 · ${item.is_system ? "系统" : "自定义"}</small>
        </span>
        ${item.is_enabled ? "" : `<em>已停用</em>`}
      </button>
      ${primary ? `
        <div class="category-row-order" aria-label="调整${escapeHtml(item.display_name)}顺序">
          <button type="button" data-category-move="up" data-category-id="${escapeHtml(item.id)}" aria-label="把${escapeHtml(item.display_name)}上移一位"${noUp}>${orderArrow("up")}</button>
          <button type="button" data-category-move="down" data-category-id="${escapeHtml(item.id)}" aria-label="把${escapeHtml(item.display_name)}下移一位"${noDown}>${orderArrow("down")}</button>
        </div>
      ` : ""}
    </div>
  `;
}

const CATEGORY_REORDER_MS = 260;

/*
 * 换位动效用 FLIP：重画之前记下每行的位置，重画之后把它们按位移量先倒推回原处，
 * 再放着过渡到 0——两行于是擦身而过，而不是「啪」地互换。列表是整段重画的，
 * 没有别的办法把新旧节点接上。
 */
function captureCategoryRowTops() {
  const tops = new Map();
  document.querySelectorAll("#categoryList [data-category-row]").forEach((row) => {
    tops.set(row.dataset.categoryRow, row.getBoundingClientRect().top);
  });
  return tops;
}

function playCategoryReorder(previousTops) {
  if (prefersReducedMotion() || !previousTops?.size) return;
  const rows = [...document.querySelectorAll("#categoryList [data-category-row]")];
  const shifted = [];
  rows.forEach((row) => {
    const before = previousTops.get(row.dataset.categoryRow);
    if (before === undefined) return;
    const delta = before - row.getBoundingClientRect().top;
    if (!delta) return;
    row.style.transition = "none";
    row.style.transform = `translateY(${delta}px)`;
    shifted.push(row);
  });
  if (!shifted.length) return;

  state.categoryReorderAnimating = true;
  /*
   * 必须在这里强制一次回流。倒推和归零如果落在同一帧，浏览器只看到「值没变」，
   * 过渡根本不会启动——行直接就位，等于没做动效。用 rAF 也救不了：rAF 回调仍在
   * 同一帧的样式计算之前。
   */
  void document.getElementById("categoryList")?.offsetHeight;
  shifted.forEach((row) => {
    row.style.transition = `transform ${CATEGORY_REORDER_MS}ms var(--ease-out)`;
    row.style.transform = "";
  });
  window.clearTimeout(state.categoryReorderTimer);
  state.categoryReorderTimer = window.setTimeout(() => {
    state.categoryReorderAnimating = false;
    shifted.forEach((row) => {
      row.style.transition = "";
      row.style.transform = "";
    });
    // 动效期间跳过的那次重画在这里补上：保存失败回滚过顺序的话，以这次为准。
    renderCategoryList();
  }, CATEGORY_REORDER_MS + 60);
}

function renderCategoryList() {
  const query = state.categorySearch.trim().toLowerCase();
  const matches = (item) => !query || item.display_name.toLowerCase().includes(query);

  const primaryAll = state.categories.filter((item) => item.is_enabled && item.is_primary).sort((a, b) => a.primary_order - b.primary_order);
  const otherAll = state.categories.filter((item) => item.is_enabled && !item.is_primary);
  const disabledAll = state.categories.filter((item) => !item.is_enabled);
  const primary = primaryAll.filter(matches);
  const other = otherAll.filter(matches);
  const disabled = disabledAll.filter(matches);

  // index/total 必须来自筛选前的完整数组：上下移按钮的启禁用状态认的是真实顺序，
  // 搜索只决定「显示哪几行」，不能顺带把常用分类的真实排名也筛没了。
  const section = (title, items, allItems, options = {}) => `
    <section class="category-list-section">
      <div class="category-list-title"><h3>${title}</h3><span>${items.length}</span></div>
      ${items.length
        ? items.map((item) => renderCategoryRow(item, { ...options, index: allItems.indexOf(item), total: allItems.length })).join("")
        : `<p class="category-list-empty">${query ? `没有匹配「${escapeHtml(state.categorySearch.trim())}」的分类` : "这里还没有分类"}</p>`}
    </section>
  `;
  $("categoryList").innerHTML = `
    ${section("常用分类", primary, primaryAll, { primary: true })}
    ${section("其他分类", other, otherAll)}
    ${section("已停用", disabled, disabledAll)}
  `;
}

function categoryAppearanceFields(item, disabled) {
  return `
    <fieldset class="category-fieldset"${disabled ? " disabled" : ""}>
      <legend>图标</legend>
      <div class="category-icon-options">
        ${state.categoryAllowedIcons.map((icon) => `
          <label title="${escapeHtml(CATEGORY_ICON_LABELS[icon] || icon)}">
            <input type="radio" name="icon_key" value="${escapeHtml(icon)}" aria-label="${escapeHtml(CATEGORY_ICON_LABELS[icon] || icon)}"${item.icon_key === icon ? " checked" : ""} />
            <span>${categoryIcon(icon)}</span>
          </label>
        `).join("")}
      </div>
    </fieldset>
    <fieldset class="category-fieldset"${disabled ? " disabled" : ""}>
      <legend>颜色</legend>
      <div class="category-color-options">
        ${state.categoryAllowedColors.map((color) => `
          <label title="${escapeHtml(color)}">
            <input type="radio" name="color_token" value="${escapeHtml(color)}"${item.color_token === color ? " checked" : ""} />
            <span style="--swatch:var(--${escapeHtml(color)})"></span>
          </label>
        `).join("")}
      </div>
      <p>颜色会同步用于构成图、图例与交易色点。</p>
    </fieldset>
  `;
}

function renderCategoryEditor() {
  const current = state.categoryDraftNew ? null : categoryById(state.categorySelectedId);
  if (!current && !state.categoryDraftNew) {
    $("categoryEditor").innerHTML = `
      <div class="category-editor-empty">
        <span>${categoryIcon("dots-three-circle")}</span>
        <h3>选择一个分类</h3>
        <p>查看引用情况，或修改名称、图标与颜色。</p>
      </div>
    `;
    return;
  }

  const item = current || {
    id: "",
    display_name: "",
    icon_key: state.categoryAllowedIcons[0] || "dots-three-circle",
    color_token: leastUsedCategoryColor(),
    is_enabled: true,
    is_primary: false,
    is_system: false,
    is_reserved: false,
    transaction_count: 0,
    merchant_memory_count: 0,
    can_delete: true,
  };
  const readonly = Boolean(state.demo || item.is_reserved);
  const actionDisabled = state.demo ? " disabled" : "";
  const deleteReason = item.can_delete
    ? "没有交易或商户记忆引用，可以安全删除。"
    : `仍有 ${item.transaction_count} 笔交易、${item.merchant_memory_count} 条商户记忆引用，只能停用。`;
  const confirm = state.categoryConfirm;
  $("categoryEditor").innerHTML = `
    <form class="category-edit-form" data-category-form data-mode="${state.categoryDraftNew ? "create" : "edit"}" novalidate>
      <div class="category-editor-head">
        <div>
          <span>${state.categoryDraftNew ? "自定义分类" : item.is_system ? "系统分类" : "自定义分类"}</span>
          <h3>${state.categoryDraftNew ? "新建分类" : escapeHtml(item.display_name)}</h3>
        </div>
        <span id="categorySaveStatus" class="category-save-status is-${escapeHtml(state.categoryStatusKind || "success")}"${state.categoryStatus ? "" : " hidden"}>${escapeHtml(state.categoryStatus)}</span>
      </div>
      <label class="category-name-field" for="categoryNameInput">
        <span>显示名称</span>
        <input id="categoryNameInput" name="display_name" value="${escapeHtml(item.display_name)}" maxlength="20" required${readonly ? " disabled" : ""} />
        <small>改名只影响显示，稳定分类 ID 与历史证据不会改变。</small>
      </label>
      ${categoryAppearanceFields(item, readonly || state.demo)}
      ${state.categoryDraftNew ? "" : `
        <div class="category-toggle-row">
          <span><strong>设为常用</strong><small>在账本筛选栏固定展示，最多 ${state.categoryPrimaryLimit} 个。</small></span>
          <label class="category-switch">
            <input type="checkbox" data-category-primary${item.is_primary ? " checked" : ""}${readonly ? " disabled" : ""} />
            <span aria-hidden="true"></span>
          </label>
        </div>
      `}
      <p class="category-form-error" data-category-error role="alert" hidden></p>
      <div class="category-form-actions">
        <button class="btn btn-primary" type="submit"${readonly ? " disabled" : ""}>${state.categoryDraftNew ? "创建分类" : "保存更改"}</button>
      </div>
      ${state.categoryDraftNew ? "" : `
        <div class="category-danger-zone">
          <div>
            <strong>${item.is_enabled ? "停用分类" : "恢复分类"}</strong>
            <p>${item.is_enabled ? "停用后不再用于新交易，历史交易与统计仍会保留。" : "恢复后可重新用于新交易和常用筛选。"}</p>
          </div>
          <button class="btn btn-quiet" type="button" data-category-toggle-enabled${item.is_reserved ? " disabled" : actionDisabled}>${item.is_enabled ? "停用" : "恢复"}</button>
          ${item.is_system ? "" : `
            <div>
              <strong>删除分类</strong>
              <p>${escapeHtml(deleteReason)}</p>
            </div>
            <button class="btn btn-danger" type="button" data-category-delete${item.can_delete ? "" : " disabled"}${actionDisabled}>删除</button>
          `}
        </div>
      `}
      ${confirm ? `
        <div class="category-confirm" role="alertdialog" aria-labelledby="categoryConfirmTitle">
          <h4 id="categoryConfirmTitle">${confirm === "delete" ? "确认删除这个分类？" : item.is_enabled ? "确认停用这个分类？" : "确认恢复这个分类？"}</h4>
          <p>${confirm === "delete" ? "删除后无法恢复。稳定分类 ID 将不再出现在目录中。" : item.is_enabled ? "它会从常用栏与新交易选择器移除；历史交易、统计和证据仍可查看。" : "它会重新出现在新交易分类选择器中。"}</p>
          <div><button class="btn btn-quiet" type="button" data-category-confirm-cancel>取消</button><button class="btn ${confirm === "delete" ? "btn-danger" : "btn-primary"}" type="button" data-category-confirm-action="${confirm}">确认${confirm === "delete" ? "删除" : item.is_enabled ? "停用" : "恢复"}</button></div>
        </div>
      ` : ""}
    </form>
  `;
}

function renderCategoryManager() {
  const primaryCount = state.categories.filter((item) => item.is_primary).length;
  const enabledCount = state.categories.filter((item) => item.is_enabled).length;
  $("categoryModalMeta").textContent = `常用 ${primaryCount}/${state.categoryPrimaryLimit} · 启用 ${enabledCount} 类`;
  $("categoryDemoNotice").hidden = !state.demo;
  $("newCategoryButton").hidden = Boolean(state.demo);
  // 正在滑动时重画会把行换成新节点，动画断在半路，看着还是瞬间跳位。
  if (!state.categoryReorderAnimating) renderCategoryList();
  renderCategoryEditor();
}

async function categoryRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok) {
    const error = new Error(payload.answer || `请求失败：HTTP ${response.status}`);
    error.code = payload.code;
    throw error;
  }
  return payload;
}

async function reloadCategories({ preserveSelection = true } = {}) {
  const selected = preserveSelection ? state.categorySelectedId : null;
  const response = await fetch("./api/categories", { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok || !payload.ok) throw new Error(payload.answer || "分类目录加载失败。");
  state.categories = payload.categories || [];
  state.categoryVersion = payload.version || 0;
  state.categoryPrimaryLimit = payload.primary_limit || 5;
  state.categoryAllowedIcons = payload.allowed_icons || [];
  state.categoryAllowedColors = payload.allowed_colors || [];
  state.demo = Boolean(payload.demo || state.demo);
  state.categorySelectedId = selected && categoryById(selected) ? selected : null;
  if (!$("categoryModal")?.hidden) renderCategoryManager();
}

async function savePrimaryOrder(ids, previousIds) {
  try {
    setCategoryStatus("正在保存…", "pending");
    await categoryRequest("./api/categories/primary-order", { method: "PUT", body: JSON.stringify({ category_ids: ids }) });
    await reloadCategories();
    setCategoryStatus("已保存", "success");
    renderFilters();
  } catch (error) {
    state.categories.forEach((item) => { item.primary_order = previousIds.includes(item.id) ? previousIds.indexOf(item.id) : null; item.is_primary = previousIds.includes(item.id); });
    renderCategoryManager();
    setCategoryStatus(recoveryMessage(error, "保存顺序"), "error");
  }
}

async function patchSelectedCategory(fields, action = "保存分类") {
  const id = state.categorySelectedId;
  if (!id || state.categorySaving) return false;
  state.categorySaving = true;
  setCategoryStatus("正在保存…", "pending");
  try {
    await categoryRequest(`./api/categories/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(fields) });
    state.categoryConfirm = null;
    await reloadCategories();
    setCategoryStatus("已保存", "success");
    renderAll();
    if (state.evidencePayload) {
      if (state.evidenceEditing) captureEvidenceDraftFields();
      renderEvidence(state.evidencePayload, { editing: state.evidenceEditing });
      updateReceiptSummary();
    }
    return true;
  } catch (error) {
    setCategoryStatus(recoveryMessage(error, action), "error");
    // 主状态条在面板顶部，勾"设为常用"时人盯着的是底部的开关，够不着顶部那行字。
    // 留一手原始错误，方便调用点针对具体的 code（比如常用超限）在触发点本地再提醒一次。
    state.categoryLastError = error;
    return false;
  } finally {
    state.categorySaving = false;
  }
}

/* ------------------------------- 弹窗 ------------------------------- */

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
const modalReturnFocus = new Map();

function syncModalPageLock() {
  const hasOpenLayer = ["profileReportModal", "categoryModal", "promptModal", "trendModal", "budgetModal", "captureModal", "accountModal", "evidenceDrawer"]
    .map($)
    .some((layer) => layer && !layer.hidden);
  document.body.classList.toggle("modal-open", hasOpenLayer);
}

function focusableIn(modal) {
  return Array.from(modal.querySelectorAll(FOCUSABLE)).filter((node) => node.offsetParent !== null || node === document.activeElement);
}

function setCaptureModalMode(mode = "full") {
  const modal = $("captureModal");
  if (!modal) return;
  const quick = mode === "quick";
  state.captureModalMode = quick ? "quick" : "full";
  modal.classList.toggle("is-quick-upload", quick);
  const title = $("captureTitle");
  if (title) title.textContent = quick ? "上传账单截图" : "记一笔";
  const subtitle = $("captureSubtitle");
  if (subtitle) {
    subtitle.textContent = quick
      ? "选择支付账单截图，自动识别并入账。"
      : "支付后在 iPhone 上点一下快捷指令，账单截图直接传进你的账本。";
  }
  const switchFull = $("captureSwitchFull");
  if (switchFull) switchFull.hidden = !quick;
  const body = modal.querySelector(".sync-body");
  if (body) body.scrollTop = 0;
}

function openModal(id, options = {}) {
  const modal = $(id);
  if (!modal || modal.classList.contains("modal-visible")) return;
  const shell = modal.querySelector(".modal-shell");
  transitionWatchers.get(shell)?.();
  modalReturnFocus.set(id, document.activeElement);
  if (id === "captureModal") {
    setCaptureModalMode(options.captureMode === "quick" ? "quick" : "full");
  }
  modal.hidden = false;
  fitOverlayViewport();
  syncModalPageLock();
  if (id === "trendModal") {
    renderTrendModal({
      keepWindow: Boolean(options.keepTrendWindow),
      targetStart: options.trendTargetStart || null,
    });
  }
  if (id === "budgetModal") renderBudgetForm();
  if (id === "accountModal") renderAccountModal();
  if (id === "captureModal") loadCaptureModal();
  if (id === "profileReportModal") loadProfileReportForModal();
  if (id === "promptModal") {
    state.promptEditing = null;
    state.promptConfirm = null;
    state.promptStatus = "";
    renderPromptManager();
  }
  if (id === "categoryModal") {
    state.categoryDraftNew = false;
    state.categoryConfirm = null;
    state.categoryStatus = "";
    state.categorySearch = "";
    const searchInput = $("categorySearchInput");
    if (searchInput) searchInput.value = "";
    renderCategoryManager();
  }
  requestAnimationFrame(() => {
    modal.classList.add("modal-visible");
    // 常问管理的第一枚可聚焦元素是「下移」，落在那儿既没用又容易误触；
    // 和人格报告一样把焦点交给外壳，Tab 从头走。
    if (id === "profileReportModal" || id === "promptModal") {
      shell?.focus({ preventScroll: true });
    } else {
      const first = focusableIn(modal).find((node) => !node.classList.contains("modal-close")) || modal.querySelector(".modal-close");
      first?.focus({ preventScroll: true });
    }
  });
}

function closeModal(id) {
  if (id === "rangeModal") $("customPeriodBtn")?.setAttribute("aria-expanded", "false");
  const modal = $(id);
  if (!modal || modal.hidden) return;
  const shell = modal.querySelector(".modal-shell");
  afterTransition(shell, () => {
    if (modal.classList.contains("modal-visible")) return;
    modal.hidden = true;
    modal.style.removeProperty("--modal-view-height");
    modal.style.removeProperty("--modal-view-top");
    syncModalPageLock();
  }, { fallback: 300 });
  modal.classList.remove("modal-visible");
  $("trendTooltip").hidden = true;

  const trigger = modalReturnFocus.get(id);
  modalReturnFocus.delete(id);
  if (trigger && document.contains(trigger)) {
    trigger.focus({ preventScroll: true });
  } else if (id === "categoryModal") {
    state.ledgerFilterExpanded = false;
    renderFilters();
    document.querySelector("[data-category-manage]")?.focus({ preventScroll: true });
  }
}

function topmostOpenModal() {
  return ["rangeModal", "profileReportModal", "categoryModal", "promptModal", "budgetModal", "captureModal", "accountModal", "trendModal"].map($).find((modal) => modal && !modal.hidden) || null;
}

function topmostOpenLayer() {
  return [
    $("evidenceDrawer"),
    topmostOpenModal(),
    state.chatExpanded ? $("heroChat") : null,
  ].find((layer) => layer && !layer.hidden) || null;
}

function trapFocus(event) {
  if (event.key !== "Tab") return;
  const modal = topmostOpenLayer();
  if (!modal) return;
  const nodes = focusableIn(modal);
  if (!nodes.length) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === modal.querySelector('[role="dialog"]'))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  } else if (!modal.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  }
}

const PARSE_WARNING_LABELS = {
  missing_amount: "截图中没有识别到金额",
  missing_status: "截图中没有识别到支付状态",
  missing_paid_at: "截图中没有识别到交易时间",
  invalid_paid_at: "截图里的交易时间格式无法解析",
  missing_merchant: "截图中没有识别到商户",
  missing_transaction_id: "截图中没有识别到交易单号",
  invalid_transaction_id: "截图里的交易单号格式无法解析",
  invalid_merchant_order_id: "截图里的商户单号格式无法解析",
};

function parseWarningLabel(warning) {
  if (PARSE_WARNING_LABELS[warning]) return PARSE_WARNING_LABELS[warning];
  if (String(warning).startsWith("rejected_generic_merchant_candidate:")) {
    return "识别到的是页面标题，不足以作为商户名称";
  }
  return "截图中还有字段需要人工核对";
}

function evidenceDeleteSection(payload) {
  if (payload.editable === false) return "";
  if (!state.evidenceDeleteConfirm) {
    return `
      <button class="receipt-delete" type="button" data-evidence-delete>${ph("trash")}删除这笔记录</button>`;
  }
  return `
    <section class="evidence-delete-confirm" role="alertdialog" aria-labelledby="deleteTransactionConfirmTitle" aria-describedby="deleteTransactionConfirmCopy">
      <div>
        <h3 id="deleteTransactionConfirmTitle">确认永久删除？</h3>
        <p id="deleteTransactionConfirmCopy">交易及其无其他引用的本地截图、OCR 将一并删除，无法恢复。</p>
      </div>
      <p class="evidence-edit-error" data-evidence-delete-error role="alert" hidden></p>
      <div>
        <button class="btn btn-quiet btn-sm" type="button" data-evidence-delete-cancel>取消</button>
        <button class="btn btn-danger btn-sm" type="button" data-evidence-delete-confirm>永久删除</button>
      </div>
    </section>
  `;
}

function evidenceDiagnosticsSection(payload, editing) {
  const tx = payload.transaction || {};
  const warnings = Array.isArray(payload.parse_warnings) ? payload.parse_warnings : [];
  const uniqueWarnings = [...new Set(warnings.map(parseWarningLabel))];
  const confidence = (value) => value != null && value !== "" && Number.isFinite(Number(value))
    ? `${Math.round(Number(value) * 100)}%` : "未提供";
  const ocrText = payload.ocr_text || "";
  const ocrLines = ocrText.trim().split(/\r?\n/).filter(Boolean).length;
  const isOral = tx.source === "voice_chat" || tx.source === "chat_manual";
  const rawLabel = isOral ? "原始口述" : "OCR 原文";
  const copy = (key, label) => `<button type="button" class="receipt-copy" data-evidence-copy="${key}" aria-label="${label}" title="${label}">${ph("copy")}</button>`;
  return `
    <details class="receipt-disclosure" data-evidence-diagnostics${editing ? " hidden" : ""}>
      <summary>
        ${ph("file-text")}<span>识别依据</span>
        ${uniqueWarnings.length ? `<small class="receipt-alert">${ph("warning-circle")}${uniqueWarnings.length} 条提醒</small>` : ""}
        ${ph("caret-down", "receipt-caret")}
      </summary>
      <div class="receipt-diagnostics">
        <dl>
          ${receiptRow(isOral ? "录入核验" : "OCR 解析可信度", isOral ? "二次确认入账" : confidence(tx.confidence), { numeric: !isOral })}
          ${receiptRow("分类来源", evidenceSourceLabel(tx.classification_source))}
          ${receiptRow("分类可信度", Number(tx.classification_confidence) > 0 ? confidence(tx.classification_confidence) : "未提供", { numeric: true })}
          ${receiptRow("交易编号", tx.transaction_uid, { action: tx.transaction_uid ? copy("uid", "复制交易编号") : "", code: true })}
        </dl>
        ${uniqueWarnings.length ? `
          <div class="receipt-warnings">
            <strong>解析提醒</strong>
            <ul>${uniqueWarnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join("")}</ul>
          </div>` : ""}
        <details class="receipt-disclosure receipt-ocr">
          <summary><span>${rawLabel}</span>${ocrLines ? `<small>${ocrLines} 行</small>` : ""}${ph("caret-down", "receipt-caret")}</summary>
          ${ocrText ? `
            <div class="receipt-ocr-content">
              ${copy("ocr", `复制${rawLabel}`)}
              <pre class="ocr-text" tabindex="0" aria-label="${rawLabel}">${escapeHtml(ocrText)}</pre>
            </div>` : `<p class="evidence-hint">没有保存${rawLabel}。</p>`}
        </details>
      </div>
    </details>`;
}

function receiptSource(payload, { classificationPending, editing }) {
  const tx = payload.transaction;
  const isVoice = tx.source === "voice_chat";
  const isChatManual = tx.source === "chat_manual";
  const status = classificationPending ? '<small class="receipt-status">等待分类</small>' : "";
  const title = `<span class="receipt-source-title">${isVoice ? "口述记账" : isChatManual ? "对话记账" : "原始账单"}</span>${status}`;
  const url = escapeHtml(payload.image_url || "");
  const image = `<img src="${url}" alt="${escapeHtml(tx.merchant || "交易")}的原始账单截图" />`;
  const aside = url ? `<aside class="receipt-source"><div class="receipt-source-head">${title}</div>
    <button type="button" data-receipt-open aria-label="查看原始账单大图">${image}<span>${ph("corners-out")}查看原图</span></button></aside>` : "";
  const entrySub = classificationPending
    ? '<small class="receipt-status">等待分类</small>'
    : '<small class="receipt-source-sub">点击查看原图核对</small>';
  const entry = url ? `<button type="button" class="receipt-source-entry" data-receipt-open>${image}<span class="receipt-source-meta"><span class="receipt-source-title">原始账单</span>${entrySub}</span>${ph("caret-right", "receipt-entry-caret")}</button>` : "";
  const ocrHint = payload.ocr_text
    ? `<span data-evidence-ocr-hint${editing ? " hidden" : ""}>，可展开识别依据查看 OCR 原文</span>`
    : "";
  const empty = (isVoice || isChatManual) && !url
    ? `<div class="receipt-no-image">${ph(isVoice ? "microphone" : "chat-circle-dots")}<div>${title}<p>${payload.ocr_text ? `原话：「${escapeHtml(payload.ocr_text)}」` : "经对话卡片人工确认入账。"}</p></div></div>`
    : `<div class="receipt-no-image"${url ? " hidden" : ""}>${ph("receipt")}<div>${title}<p>没有可用截图${ocrHint}。</p></div></div>`;
  return { aside, entry, empty };
}

function updateReceiptBar() {
  const drawer = $("evidenceDrawer");
  const editing = state.evidenceEditing;
  const picking = editing && state.evidenceCategoryPickerOpen;
  $("evidenceTitle").textContent = picking ? "选择分类" : editing ? "校正交易" : "交易详情";
  drawer.querySelector("[data-drawer-close]").hidden = editing;
  drawer.querySelector("[data-evidence-cancel]").hidden = !editing;
  drawer.querySelector("[data-evidence-cancel]").textContent = picking ? "返回" : "取消";
  drawer.querySelector("[data-evidence-edit]").hidden = editing || !state.evidencePayload || state.evidencePayload.editable === false;
  $("evidenceSave").hidden = !editing || picking;
}

function renderEvidence(payload, { editing = false } = {}) {
  state.evidencePayload = payload;
  state.evidenceEditing = editing;
  const tx = payload.transaction;
  const missing = transactionCorrectionFields(tx);
  const source = receiptSource(payload, {
    classificationPending: !missing.length && tx.classification_status === "pending",
    editing,
  });
  const content = $("evidenceContent");
  content.classList.toggle("has-receipt", Boolean(source.aside));
  content.innerHTML = `${source.aside}
    <div class="receipt-scroll${editing ? " is-editing" : ""}" data-lenis-prevent>
      <section class="receipt-summary" aria-label="交易摘要">${receiptSummary(tx, payload.edited_fields)}</section>
      ${missing.length ? `<div class="evidence-correction-note" role="status"><strong>待订正 · 暂未计入消费统计</strong><span>请补全${escapeHtml(missing.map((field) => CORRECTION_FIELD_LABELS[field] || field).join("、"))}。</span></div>` : ""}
      <div class="receipt-source-slot" data-source-slot>${editing ? source.entry : ""}</div>
      <section data-parsed-host aria-label="交易字段">${parsedFieldsSection(payload, editing)}</section>
      <section class="receipt-section receipt-evidence-section" data-evidence-trace${editing ? " hidden" : ""} aria-label="凭证与溯源">
        <h3 class="receipt-section-title">凭证与溯源</h3>
        <div class="receipt-trace-card">
          ${editing ? "" : source.entry}${source.empty}${evidenceDiagnosticsSection(payload, editing)}
        </div>
      </section>
      <div class="receipt-danger-zone"${editing || payload.editable === false ? " hidden" : ""}>${evidenceDeleteSection(payload)}</div>
    </div>`;
  updateReceiptBar();
}

function updateReceiptSummary() {
  const payload = state.evidencePayload;
  const draft = state.evidenceEditing ? state.evidenceDraftFields : null;
  $("evidenceContent").querySelector(".receipt-summary").innerHTML = receiptSummary(
    { ...payload.transaction, ...draft }, payload.edited_fields);
}

function setEvidenceEditing(editing) {
  if (!state.evidencePayload || state.evidencePayload.editable === false) return;
  state.evidenceEditing = editing;
  state.evidenceCategoryPickerOpen = false;
  state.evidenceDraftCategory = editing ? state.evidencePayload.transaction.category ?? "uncategorized" : null;
  state.evidenceDraftFields = null;
  const content = $("evidenceContent");
  const scroll = content.querySelector(".receipt-scroll");
  scroll.classList.toggle("is-editing", editing);
  scroll.classList.remove("is-picking");
  const entry = content.querySelector(".receipt-source-entry");
  if (entry) {
    if (editing) content.querySelector("[data-source-slot]")?.append(entry);
    else content.querySelector(".receipt-trace-card")?.prepend(entry);
  }
  const trace = content.querySelector("[data-evidence-trace]");
  if (trace) trace.hidden = editing;
  const diagnostics = content.querySelector("[data-evidence-diagnostics]");
  if (diagnostics) diagnostics.hidden = editing;
  const ocrHint = content.querySelector("[data-evidence-ocr-hint]");
  if (ocrHint) ocrHint.hidden = editing;
  content.querySelector(".receipt-danger-zone").hidden = editing;
  setDeleteConfirmation(false);
  content.querySelector("[data-parsed-host]").innerHTML = parsedFieldsSection(state.evidencePayload, editing);
  updateReceiptBar();
  updateReceiptSummary();
  scroll.scrollTop = 0;
  $("evidenceDrawer").querySelector(editing ? "[data-evidence-cancel]" : "[data-evidence-edit]").focus({ preventScroll: true });
}

function rerenderEvidenceEditView() {
  const content = $("evidenceContent");
  const scroll = content.querySelector(".receipt-scroll");
  scroll?.classList.toggle("is-picking", Boolean(state.evidenceCategoryPickerOpen));
  content.querySelector("[data-parsed-host]").innerHTML = parsedFieldsSection(state.evidencePayload, true);
  updateReceiptBar();
}

function setDeleteConfirmation(confirm) {
  state.evidenceDeleteConfirm = confirm;
  $("evidenceContent").querySelector(".receipt-danger-zone").innerHTML = evidenceDeleteSection(state.evidencePayload);
}

function leaveCategoryPicker() {
  state.evidenceCategoryPickerOpen = false;
  rerenderEvidenceEditView();
  $("evidenceContent").querySelector("[data-evidence-category-trigger]")?.focus();
}

function backFromEvidence() {
  if (state.evidenceSaving || state.evidenceDeleting) return;
  if (state.evidenceCategoryPickerOpen) leaveCategoryPicker();
  else if (state.evidenceEditing) setEvidenceEditing(false);
  else if (state.evidenceDeleteConfirm) {
    setDeleteConfirmation(false);
    $("evidenceContent").querySelector("[data-evidence-delete]")?.focus();
  } else closeEvidence();
}

async function refreshTransactionViews() {
  try {
    await Promise.all([loadSnapshot(), reloadCategories()]);
    renderAll();
    syncSettledBillCards();
    if (!$("trendModal").hidden) renderTrendModal({ preserveSelection: true });
    window.refreshCfoMotion?.();
  } catch (error) {
    showToast(recoveryMessage(error, "刷新账本显示"), "error");
  }
}

async function saveEvidenceEdits(form) {
  if (state.evidenceSaving) return;
  const uid = state.activeEvidenceUid;
  if (!uid) return;

  const data = new FormData(form);
  const fields = {};
  for (const { name } of EVIDENCE_EDIT_FIELDS) fields[name] = String(data.get(name) ?? "").trim();

  // 历史渠道值可能已不在选项表里，只改别的字段时仍然保留。
  if (fields.payment_app && fields.payment_app === state.evidencePayload.transaction.payment_app && !(fields.payment_app in paymentAppNames)) delete fields.payment_app;
  const errorNode = form.querySelector("[data-evidence-error]");
  const submit = $("evidenceSave");
  const fail = (message) => {
    if (!errorNode) return;
    errorNode.textContent = message;
    errorNode.hidden = false;
    errorNode.scrollIntoView({ block: "nearest" });
  };
  if (errorNode) errorNode.hidden = true;

  // 服务端会再校验一遍，这里只是让明显的错误不用等一个来回。
  // 全额退款的零净额是有效历史值，跳过金额即可用现有接口完成核对。
  if (isFullyRefunded(state.evidencePayload.transaction) && fields.amount !== "" && Number(fields.amount) === 0 && fields.direction === "outflow") delete fields.amount;
  if ("amount" in fields && !(Number(fields.amount) > 0)) return fail("金额要填一个大于 0 的数字。");
  if (!fields.paid_at) return fail("交易时间不能为空。");

  state.evidenceSaving = true;
  form.inert = true;
  if (submit) {
    submit.disabled = true;
    submit.textContent = "保存中…";
  }
  try {
    const response = await fetch("./api/transaction-edit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid, fields }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.answer || `保存失败：HTTP ${response.status}`);
    if (state.activeEvidenceUid !== uid) return;

    state.evidenceDeleteConfirm = false;
    renderEvidence(payload);
    $("evidenceDrawer").querySelector("[data-evidence-edit]")?.focus({ preventScroll: true });

    await refreshTransactionViews();
    showToast(payload.saved_fields?.length ? "已保存" : "已核对这笔交易");
  } catch (error) {
    fail(recoveryMessage(error, "保存交易改动"));
  } finally {
    state.evidenceSaving = false;
    form.inert = false;
    if (submit && submit.isConnected) {
      submit.disabled = false;
      submit.textContent = "保存";
    }
  }
}

async function deleteActiveTransaction() {
  if (state.evidenceDeleting || !state.activeEvidenceUid) return;
  const uid = state.activeEvidenceUid;
  const errorNode = $("evidenceContent")?.querySelector("[data-evidence-delete-error]");
  const submit = $("evidenceContent")?.querySelector("[data-evidence-delete-confirm]");
  if (errorNode) errorNode.hidden = true;
  state.evidenceDeleting = true;
  if (submit) {
    submit.disabled = true;
    submit.textContent = "删除中…";
  }
  try {
    const response = await fetch("./api/transaction-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.answer || `删除失败：HTTP ${response.status}`);
    await refreshTransactionViews();
    if (uid === state.activeEvidenceUid) closeEvidence();
    showToast("交易及本地证据已删除");
  } catch (error) {
    if (errorNode && errorNode.isConnected) {
      errorNode.textContent = recoveryMessage(error, "删除这笔交易");
      errorNode.hidden = false;
    } else {
      showToast(recoveryMessage(error, "删除这笔交易"), "error");
    }
  } finally {
    state.evidenceDeleting = false;
    if (submit && submit.isConnected) {
      submit.disabled = false;
      submit.textContent = "永久删除";
    }
  }
}

function fitOverlayViewport() {
  const viewport = window.visualViewport;
  if (!viewport || Math.abs(viewport.scale - 1) > 0.01) return;
  const height = `${viewport.height}px`;
  const top = `${viewport.offsetTop}px`;

  const drawer = $("evidenceDrawer");
  if (drawer && !drawer.hidden) {
    drawer.style.setProperty("--receipt-view-height", height);
    drawer.style.setProperty("--receipt-view-top", top);
  }

  const modal = topmostOpenModal();
  if (modal && !modal.hidden) {
    modal.style.setProperty("--modal-view-height", height);
    modal.style.setProperty("--modal-view-top", top);
    const active = document.activeElement;
    if (active && modal.contains(active) && active.matches?.("input, textarea, select")) {
      active.scrollIntoView({ block: "nearest" });
    }
  }
}

async function openEvidence(transactionUid, opener = document.activeElement) {
  if (!transactionUid) return;
  state.activeEvidenceUid = transactionUid;
  state.evidencePayload = null;
  state.evidenceEditing = false;
  state.evidenceDeleteConfirm = false;
  state.returnFocusElement = opener;
  state.evidenceOrigin = opener?.parentElement?.closest("[id]") || null;
  const drawer = $("evidenceDrawer");
  transitionWatchers.get(drawer.querySelector(".evidence-drawer"))?.();
  state.evidenceDraftFields = null;
  state.evidenceDraftCategory = null;
  state.evidenceCategoryPickerOpen = false;
  updateReceiptBar();
  $("evidenceContent").classList.remove("has-receipt");
  $("evidenceContent").innerHTML = '<div class="evidence-loading" role="status">正在读取交易详情…</div>';
  drawer.hidden = false;
  fitOverlayViewport();
  syncModalPageLock();
  requestAnimationFrame(() => {
    drawer.classList.add("drawer-visible");
    drawer.querySelector('[role="dialog"]')?.focus({ preventScroll: true });
  });

  try {
    const response = await fetch(`./api/transaction-evidence?uid=${encodeURIComponent(transactionUid)}`, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.answer || `读取失败：HTTP ${response.status}`);
    if (state.activeEvidenceUid === transactionUid) renderEvidence(payload);
  } catch (error) {
    if (state.activeEvidenceUid !== transactionUid) return;
    $("evidenceContent").innerHTML = `<div class="evidence-error" role="alert"><strong>无法读取这笔交易的证据</strong><span>${escapeHtml(recoveryMessage(error, "读取交易证据"))}</span></div>`;
  }
}

function closeEvidence() {
  const drawer = $("evidenceDrawer");
  if (!drawer || drawer.hidden) return;
  const panel = drawer.querySelector(".evidence-drawer");
  const uid = state.activeEvidenceUid;
  state.activeEvidenceUid = null;
  state.evidencePayload = null;
  state.evidenceEditing = false;
  state.evidenceDeleteConfirm = false;
  if ($("receiptViewer").open) $("receiptViewer").close();
  $("receiptViewer").querySelector(".receipt-canvas").replaceChildren();
  afterTransition(panel, () => {
    if (drawer.classList.contains("drawer-visible")) return;
    drawer.hidden = true;
    syncModalPageLock();
  }, { fallback: 300 });
  drawer.classList.remove("drawer-visible");
  // 在抽屉里改过交易后，底下的列表已经重画，原来那个按钮不在文档里了：
  // 找同一笔交易的新按钮接住焦点，键盘用户不会被扔回页首。
  const back = state.returnFocusElement;
  if (back instanceof HTMLElement) {
    const scope = $(state.evidenceOrigin?.id) || topmostOpenModal() || $("transactionList");
    const selector = `[data-transaction-uid="${CSS.escape(uid || "")}"]`;
    const target = back.isConnected ? back : scope?.querySelector(selector)
      || scope?.querySelector("[data-transaction-uid], button:not(:disabled)")
      || topmostOpenModal()?.querySelector("[data-modal-close]") || $("ledgerTitle");
    if (target && !target.matches(FOCUSABLE)) target.tabIndex = -1;
    target?.focus({ preventScroll: true });
  }
}

/* ------------------------------- 轻提示 ------------------------------- */

function showToast(message, tone = "info") {
  const region = $("toastRegion");
  if (!region) return;
  const node = document.createElement("div");
  node.className = "toast";
  node.dataset.tone = tone;
  node.textContent = message;
  node.setAttribute("role", "button");
  node.setAttribute("tabindex", "0");
  node.setAttribute("aria-label", `${message}，点击关闭提示`);
  let autoDismissTimer = 0;
  const dismiss = ({ instant = false } = {}) => {
    window.clearTimeout(autoDismissTimer);
    if (instant || prefersReducedMotion()) {
      node.remove();
      return;
    }
    node.classList.add("is-leaving");
    afterTransition(node, () => node.remove(), { property: "opacity", fallback: 220 });
  };
  node.addEventListener("click", () => dismiss({ instant: true }));
  node.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    dismiss({ instant: true });
  });
  region.appendChild(node);
  autoDismissTimer = window.setTimeout(() => dismiss(), 4200);
}

function acknowledgeAgentStatus() {
  const dot = document.querySelector(".pulse-dot");
  if (!dot || prefersReducedMotion()) return;
  dot.classList.remove("is-acknowledging");
  requestAnimationFrame(() => {
    dot.classList.add("is-acknowledging");
    dot.addEventListener("animationend", () => dot.classList.remove("is-acknowledging"), { once: true });
  });
}

/** 「这个操作被挡住了」的通用抖动反馈——常用分类超限时用在开关那一行。 */
function shakeElement(element) {
  if (!element || prefersReducedMotion()) return;
  element.classList.remove("is-shake");
  requestAnimationFrame(() => {
    element.classList.add("is-shake");
    element.addEventListener("animationend", () => element.classList.remove("is-shake"), { once: true });
  });
}

/* ------------------------------- 渲染 ------------------------------- */

function renderHeader() {
  const latest = state.transactions[0];
  const summaryEl = $("headerSummary");
  const summaryValue = $("headerSummaryValue");
  if (summaryEl && summaryValue) {
    summaryEl.classList.remove("is-loading");
    if (latest) {
      const count = state.transactions.length;
      summaryValue.textContent = String(count);
      summaryEl.title = `大脑已录入 · ${count} 笔记录`;
      summaryEl.classList.remove("is-empty");
    } else {
      summaryValue.textContent = "待录入";
      summaryEl.title = "大脑还没有消费记录，点右上角「记一笔」或语音记下第一笔。";
      summaryEl.classList.add("is-empty");
    }
  }

  const eyebrow = document.querySelector(".agent-eyebrow");
  if (state.demo && eyebrow && !eyebrow.querySelector(".demo-badge")) {
    const badge = document.createElement("span");
    badge.className = "demo-badge";
    badge.textContent = "演示数据";
    eyebrow.appendChild(badge);
  }

  const generated = $("footerGenerated");
  if (generated) {
    generated.textContent = state.generatedAt ? `快照时间 ${displayDateTime(state.generatedAt)}` : "快照时间 --";
  }
}

function renderMetrics() {
  const selected = scopedTransactions(state.period);
  const selectedSpend = sum(selected);
  const maxTx = largest(selected);
  const groupedCategories = groupByCategory(selected);
  const categoryEntries = Object.entries(groupedCategories).sort((a, b) => b[1].amount - a[1].amount);
  const selectedCategories = Object.keys(groupedCategories);

  $("periodLabel").textContent = periodName();
  $("analysisTitle").textContent = consumptionAnalysisTitle();
  $("coreAmount").textContent = formatMoney(selectedSpend);
  $("primaryMeta").textContent = selected.length
    ? `${selected.length} 笔消费 · ${selectedCategories.length} 个场景 · 最高 ${categorySummary(selected)}`
    : "这个周期还没有记录到消费。";

  renderDelta(selectedSpend);

  // #coreNarrative 归 renderDecisionFeed 管：它要念出实际选中的那几条结论。
  // 自定义只选 1 天时，日均就等于头图总金额，换成笔均避免同一个数出现两次。
  const perTransaction =
    state.period === "custom" && Boolean(state.customRange && sameDay(state.customRange.start, state.customRange.end));
  $("avgSpendLabel").textContent = perTransaction ? "笔均支出" : "日均支出";
  $("avgDailySpend").textContent = selected.length
    ? formatMoney(perTransaction ? selectedSpend / selected.length : selectedSpend / elapsedDaysInPeriod())
    : "--";
  $("txnCount").textContent = `${selected.length} 笔`;
  $("largestSpend").textContent = maxTx ? formatMoney(maxTx.amount) : "--";

  // 与下方「支出去向」保持完全同一口径（正向消费分类金额总和作分母），避免两处占比打架。
  const categoryTotal = categoryEntries.reduce((acc, [, value]) => acc + value.amount, 0);
  const topEntry = categoryEntries[0] && categoryEntries[0][1].amount > 0 ? categoryEntries[0] : null;
  const topCategoryStat = $("topCategoryStat");
  const topCategoryDot = $("topCategoryDot");
  const topCategoryLabelText = $("topCategoryLabelText");
  const topCategoryShare = $("topCategoryShare");
  if (topEntry && categoryTotal > 0) {
    const [topKey, topInfo] = topEntry;
    const topName = categoryLabel(topKey);
    const share = Math.round((topInfo.amount / categoryTotal) * 100);
    topCategoryDot.hidden = false;
    topCategoryDot.style.setProperty("--seg-color", categoryColor(topKey));
    topCategoryLabelText.textContent = `最大支出 · ${topName}`;
    topCategoryShare.textContent = `${share}%`;
    if (topCategoryStat) {
      topCategoryStat.title = `${topName} · ${topInfo.count} 笔共 ${formatMoney(topInfo.amount)}（占当期支出 ${share}%）`;
    }
  } else {
    topCategoryDot.hidden = true;
    topCategoryDot.style.removeProperty("--seg-color");
    topCategoryLabelText.textContent = "最大支出";
    topCategoryShare.textContent = "--";
    if (topCategoryStat) topCategoryStat.removeAttribute("title");
  }
  $("signalMeta").textContent = `${periodLabel()} · ${selected.length} 笔样本`;

  const stateChip = $("analysisState");
  stateChip.textContent = selected.length ? "Active" : "Learning";
  stateChip.dataset.state = selected.length ? "active" : "idle";
}

function renderDelta(currentSpend) {
  const node = $("coreDelta");
  const baseline = comparisonBaseline();
  if (!baseline || !(baseline.value > 0)) {
    node.textContent = "";
    node.removeAttribute("data-trend");
    node.hidden = true;
    return;
  }
  const ratio = (currentSpend - baseline.value) / baseline.value;
  const percent = Math.round(Math.abs(ratio) * 100);
  const trend = percent < 2 ? "flat" : ratio > 0 ? "up" : "down";
  node.hidden = false;
  node.dataset.trend = trend;
  node.textContent = trend === "flat" ? `${baseline.label}持平` : `${baseline.label} ${ratio > 0 ? "+" : "−"}${percent}%`;
}

function renderHeroBudget() {
  const key = budgetKeyForPeriod();
  const label = $("heroBudgetLabel");
  const value = $("heroBudgetValue");
  const fill = $("heroBudgetFill");
  const meter = $("heroBudgetMeter");
  const foot = $("heroBudgetFoot");

  if (!key) {
    label.textContent = "预算口径";
    value.textContent = "不适用";
    fill.style.setProperty("--meter-ratio", "0");
    meter.setAttribute("aria-valuenow", "0");
    meter.dataset.level = "ok";
    foot.textContent = state.period === "custom"
      ? "自定义区间没有对应的预算周期，切回周／月／年可查看预算进度。"
      : "「全部」是历史累计，没有对应的预算周期。";
    return;
  }

  const isYear = key === "year";
  const ongoing = state.periodOffset === 0;
  const budget = budgetAmountForMode(key);
  const spend = sum(scopedTransactions(state.period));
  const usage = budget > 0 ? Math.round((spend / budget) * 100) : 0;
  const remaining = budget - spend;

  label.textContent = budgetLabel(key);
  value.textContent = budget > 0 ? `${formatMoney(spend)} / ${formatMoney(budget)}` : "--";
  fill.style.setProperty("--meter-ratio", String(clamp(usage, 0, 100) / 100));
  meter.setAttribute("aria-valuenow", String(clamp(usage, 0, 100)));
  meter.setAttribute("aria-valuetext", `已用 ${usage}%`);
  meter.dataset.level = usage > 100 ? "over" : usage >= 80 ? "warn" : "ok";

  const yearNote = isYear ? "（按月预算 × 12 折算）" : "";
  foot.innerHTML = budget > 0
    ? remaining >= 0
      ? `已用 <b>${usage}%</b>，${ongoing ? "还剩" : "结余"} <b>${escapeHtml(formatMoney(remaining))}</b>${yearNote}。`
      : `已超 <b>${escapeHtml(formatMoney(Math.abs(remaining)))}</b>，占${isYear ? "年参考" : ""}预算 <b>${usage}%</b>。`
    : isYear
      ? "设置月预算后，这里会自动按 × 12 折算年度预算参考。"
      : "还没设预算，去「预算」里填一个数就能看到进度。";
}

function renderHeroSpark() {
  const isProfile = state.period === "all";
  const trendContent = $("heroTrendContent");
  const profileContent = $("heroProfileContent");
  const button = $("heroSpark");
  trendContent.hidden = isProfile;
  profileContent.hidden = !isProfile;
  button.classList.toggle("is-profile", isProfile);
  // 画像卡比迷你趋势矮一大截，末行得改成弹性高度把剩下的空间吃掉，
  // 否则 space-between 会在预算块和画像卡之间留一片没有边界的空白。
  button.closest(".hero-figure")?.classList.toggle("has-profile", isProfile);

  if (isProfile) {
    const count = scopedTransactions("all").filter((tx) => positiveSpend(tx) > 0).length;
    $("heroProfileMeta").textContent = count
      ? `基于 ${count} 笔消费，生成专属账单画像`
      : "记下消费后，就能生成专属画像";
    $("heroProfileActionLabel").textContent = state.profileReport ? "查看画像" : "生成画像";
    button.setAttribute("aria-label", state.profileReport ? "查看账单人格报告" : "生成账单人格报告");
    return;
  }

  // 走势徽标是 App.jsx 里的静态图形，不吃数据，这里只负责说清这个按钮是干什么的。
  button.setAttribute("aria-label", "查看现金流趋势");
}

/* ------------------------------- 账单人格报告 ------------------------------- */

function clearProfileReportStageTimer() {
  if (state.profileReportStageTimer) window.clearInterval(state.profileReportStageTimer);
  state.profileReportStageTimer = null;
}

function setProfileReportBusy(busy) {
  state.profileReportBusy = busy;
  [$("refreshProfileReport"), $("updateProfileReport")].forEach((button) => {
    if (button) button.disabled = busy;
  });
}

function renderProfileReportLoading() {
  clearProfileReportStageTimer();
  $("profileReportNavigation").hidden = true;
  $("profileReportStale").hidden = true;
  $("refreshProfileReport").hidden = true;
  $("profileReportProgress").textContent = "正在生成";
  $("profileReportPages").innerHTML = `
    <section class="profile-report-state profile-report-loading" aria-label="正在生成账单人格报告">
      <span class="profile-loading-orbit" aria-hidden="true"><i></i><i></i><i></i></span>
      <h3>正在读懂你的消费轨迹</h3>
      <p>这次不只算钱，还要找出藏在账单里的生活节奏。</p>
      <ol class="profile-loading-stages">
        <li class="is-active">整理消费足迹</li>
        <li>提炼长期习惯</li>
        <li>命名消费人格</li>
      </ol>
    </section>
  `;
  let stage = 0;
  state.profileReportStageTimer = window.setInterval(() => {
    stage = Math.min(stage + 1, 2);
    document.querySelectorAll(".profile-loading-stages li").forEach((item, index) => {
      item.classList.toggle("is-active", index === stage);
      item.classList.toggle("is-done", index < stage);
    });
    if (stage === 2) clearProfileReportStageTimer();
  }, 1150);
}

function renderProfileReportError(message) {
  clearProfileReportStageTimer();
  $("profileReportNavigation").hidden = true;
  $("profileReportStale").hidden = true;
  $("refreshProfileReport").hidden = true;
  $("profileReportProgress").textContent = "生成未完成";
  $("profileReportPages").innerHTML = `
    <section class="profile-report-state profile-report-error" role="alert">
      <span class="profile-error-mark" aria-hidden="true">
        ${ph("warning-circle")}
      </span>
      <h3>这次画像没有整理好</h3>
      <p>${escapeHtml(message || "生成过程中遇到问题，请稍后再试。")}</p>
      <button class="btn btn-primary" type="button" data-profile-retry>重新生成</button>
    </section>
  `;
}

function profileCoverageLabel(coverage = {}) {
  const formatDateOnly = (value, fallback) => {
    const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match ? `${match[1]}年${Number(match[2])}月${Number(match[3])}日` : fallback;
  };
  const start = formatDateOnly(coverage.start_date, "最早记录");
  const end = formatDateOnly(coverage.end_date, "现在");
  return `${start} — ${end}`;
}

function renderProfileReport(report) {
  if (!report) return;
  clearProfileReportStageTimer();
  state.profileReport = report;
  state.profileReportIndex = 0;
  const coverage = report.coverage || {};
  const traits = Array.isArray(report.persona?.traits) ? report.persona.traits : [];
  const tags = Array.isArray(report.tags) ? report.tags : [];
  const highlights = Array.isArray(report.highlights) ? report.highlights : [];
  const moments = Array.isArray(report.moments) ? report.moments : [];
  const wellbeing = report.wellbeing && typeof report.wellbeing === "object" ? report.wellbeing : null;
  const wellbeingSignals = Array.isArray(wellbeing?.signals) ? wellbeing.signals : [];
  const takeaways = Array.isArray(report.cfo?.takeaways) ? report.cfo.takeaways : [];
  const suggestions = Array.isArray(report.cfo?.suggestions) ? report.cfo.suggestions : [];
  const pages = [
    `
      <section class="profile-report-page profile-report-cover" data-profile-page="0" aria-label="报告封面">
        <div class="profile-cover-image" aria-hidden="true"></div>
        <div class="profile-cover-content">
          <span class="profile-cover-rule" aria-hidden="true"></span>
          <h3>你的消费人格<br>已经被账本写出来了</h3>
          <p>${escapeHtml(profileCoverageLabel(coverage))}</p>
          <div class="profile-cover-stats">
            <span><b>${escapeHtml(String(coverage.transaction_count || 0))}</b> 笔消费</span>
            <span><b>${escapeHtml(formatMoney(coverage.total_outflow_cny || 0))}</b> 累计支出</span>
            <span><b>${escapeHtml(String(coverage.active_days || 0))}</b> 个活跃日</span>
          </div>
        </div>
      </section>
    `,
    `
      <section class="profile-report-page profile-persona-page" data-profile-page="1" aria-label="消费人格">
        <div class="profile-persona-seal" aria-hidden="true"><span></span><i></i></div>
        <div class="profile-persona-copy">
          <p>如果消费习惯是一种生活流派，你属于</p>
          <h3>${escapeHtml(report.persona?.title || "待命名的生活玩家")}</h3>
          <strong>${escapeHtml(report.persona?.subtitle || "")}</strong>
          <p class="profile-persona-intro">${escapeHtml(report.persona?.intro || report.persona?.summary || "")}</p>
          <ul class="profile-persona-points">
            ${traits.map((trait) => `
              <li>
                <span aria-hidden="true">${escapeHtml(trait.emoji)}</span>
                <div><b>${escapeHtml(trait.label)}</b><p>${escapeHtml(trait.text)}</p></div>
                <small>${escapeHtml(trait.evidence)}</small>
              </li>
            `).join("")}
          </ul>
        </div>
      </section>
    `,
    `
      <section class="profile-report-page profile-tags-page" data-profile-page="2" aria-label="人格标签">
        <div class="profile-page-heading">
          <h3>账单给你的生活贴了这些标签</h3>
          <p>不是印象判断，每一条都能在流水里找到来处。</p>
        </div>
        <div class="profile-tag-list">
          ${tags.map((tag, index) => `
            <article class="profile-tag-row">
              <span aria-hidden="true">${escapeHtml(tag.emoji || String(index + 1).padStart(2, "0"))}</span>
              <div><h4>${escapeHtml(tag.label)}</h4><p>${escapeHtml(tag.reason)}</p></div>
              <small>${escapeHtml(tag.evidence)}</small>
            </article>
          `).join("")}
        </div>
      </section>
    `,
    `
      <section class="profile-report-page profile-highlights-page" data-profile-page="3" aria-label="关键数字">
        <div class="profile-page-heading">
          <h3>三个数字，拼出你的消费节奏</h3>
          <p>总额之外，更能说明习惯的往往是频次、偏好与反复出现的选择。</p>
        </div>
        <div class="profile-highlight-list">
          ${highlights.map((item) => `
            <article class="profile-highlight-item">
              <span class="profile-highlight-emoji" aria-hidden="true">${escapeHtml(item.emoji || "")}</span>
              <strong>${escapeHtml(item.value)}</strong>
              <h4>${escapeHtml(item.label)}</h4>
              <p>${escapeHtml(item.context)}</p>
            </article>
          `).join("")}
        </div>
      </section>
    `,
    `
      <section class="profile-report-page profile-moments-page" data-profile-page="4" aria-label="账单名场面">
        <div class="profile-page-heading">
          <h3>账单里的几个名场面</h3>
          <p>某些选择只出现一次，某些习惯却一直在提醒你：这很像你。</p>
        </div>
        <div class="profile-moment-list">
          ${moments.map((moment) => `
            <article class="profile-moment-row">
              <div>
                <h4><span aria-hidden="true">${escapeHtml(moment.emoji || "")}</span>${escapeHtml(moment.title)}</h4>
                <ul>${(moment.lines || (moment.detail ? [moment.detail] : [])).map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>
              </div>
              <small>${escapeHtml(moment.evidence)}</small>
            </article>
          `).join("")}
        </div>
      </section>
    `,
    wellbeing ? `
      <section class="profile-report-page profile-wellbeing-page" data-profile-page="5" aria-label="生活健康画像">
        <div class="profile-page-heading">
          <h3>消费时间里，藏着怎样的生活节奏</h3>
          <p>把餐饮付款时段和食物类型放在一起看，试着还原你的作息与饮食习惯。</p>
        </div>
        <div class="profile-wellbeing-layout">
          <div class="profile-wellbeing-overview">
            <span class="profile-wellbeing-confidence" data-confidence="${escapeHtml(wellbeing.confidence || "低")}">
              推测可信度 ${escapeHtml(wellbeing.confidence || "低")}
            </span>
            <h4>${escapeHtml(wellbeing.headline || "账单正在积累生活线索")}</h4>
            <p>${escapeHtml(wellbeing.summary || "目前的付款记录还不足以形成稳定判断。")}</p>
            <div class="profile-wellbeing-reminder">
              ${ph("heart")}
              <div><strong>生活提醒</strong><p>${escapeHtml(wellbeing.reminder || "继续记录，等生活节奏更清晰后再判断。")}</p></div>
            </div>
          </div>
          <ol class="profile-wellbeing-signals">
            ${wellbeingSignals.map((signal) => `
              <li>
                <div class="profile-wellbeing-signal-head">
                  <h4>${escapeHtml(signal.label)}</h4>
                  <span>可信度 ${escapeHtml(signal.confidence || "低")}</span>
                </div>
                <p>${escapeHtml(signal.inference)}</p>
                <small>${escapeHtml(signal.evidence)}</small>
              </li>
            `).join("")}
          </ol>
        </div>
        <p class="profile-wellbeing-disclaimer">${escapeHtml(wellbeing.disclaimer || "付款记录只能提供生活线索，不能替代真实饮食和作息记录。")}</p>
      </section>
    ` : "",
    `
      <section class="profile-report-page profile-cfo-page" data-profile-page="6" aria-label="CFO 总结">
        <div class="profile-cfo-mark" aria-hidden="true"><span>CFO</span></div>
        <div class="profile-cfo-copy">
          <h3>最后，让 CFO 说句实在话</h3>
          <p class="profile-cfo-headline">${escapeHtml(report.cfo?.headline || report.cfo?.verdict || "")}</p>
          <div class="profile-cfo-takeaways">
            ${takeaways.map((item) => `
              <article>
                <span aria-hidden="true">${escapeHtml(item.emoji || "")}</span>
                <div><b>${escapeHtml(item.label)}</b><p>${escapeHtml(item.text)}</p></div>
              </article>
            `).join("")}
          </div>
          <div class="profile-cfo-next">
            <strong>接下来，可以这样做</strong>
            <ul>${suggestions.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
          </div>
          <button class="profile-cfo-ask" type="button" data-profile-ask>
            让 CFO 继续解读
            ${ph("arrow-right")}
          </button>
        </div>
      </section>
    `,
  ].filter(Boolean);

  state.profileReportPageCount = pages.length;
  $("profileReportPages").innerHTML = pages.join("");
  $("profileReportDots").innerHTML = pages.map((_, index) => `
    <button type="button" role="tab" data-profile-index="${index}" aria-label="查看报告第 ${index + 1} 页" aria-selected="${index === 0 ? "true" : "false"}"></button>
  `).join("");
  $("profileReportNavigation").hidden = false;
  $("refreshProfileReport").hidden = false;
  $("profileReportStale").hidden = !state.profileReportStale;
  renderHeroSpark();
  requestAnimationFrame(() => setProfileReportIndex(0, "auto"));
}

function setProfileReportIndex(index, behavior = "smooth") {
  const viewport = $("profileReportViewport");
  const count = state.profileReportPageCount;
  if (!viewport || !count) return;
  const next = clamp(Number(index) || 0, 0, count - 1);
  state.profileReportIndex = next;
  viewport.scrollTo({ left: viewport.clientWidth * next, top: 0, behavior: prefersReducedMotion() ? "auto" : behavior });
  $("profileReportProgress").textContent = `${next + 1} / ${count}`;
  $("profileReportPrev").disabled = next === 0;
  $("profileReportNext").disabled = next === count - 1;
  $("profileReportDots").querySelectorAll("button").forEach((button, buttonIndex) => {
    const active = buttonIndex === next;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });
}

async function fetchProfileReportMetadata() {
  const response = await fetch("./api/profile-report", { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok || !payload.ok) throw new Error(payload.answer || `画像读取失败：HTTP ${response.status}`);
  state.profileReport = payload.has_report ? payload.report : null;
  state.profileReportStale = Boolean(payload.stale);
  if (state.period === "all") renderHeroSpark();
  return payload;
}

async function generateProfileReport(force = false) {
  if (state.profileReportBusy) return;
  setProfileReportBusy(true);
  renderProfileReportLoading();
  try {
    const response = await fetch("./api/profile-report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.answer || `生成失败：HTTP ${response.status}`);
    state.profileReport = payload.report;
    state.profileReportStale = false;
    renderProfileReport(payload.report);
  } catch (error) {
    if (state.profileReport) {
      renderProfileReport(state.profileReport);
      showToast(`画像更新失败：${error.message}`, "error");
    } else {
      renderProfileReportError(error.message);
    }
  } finally {
    setProfileReportBusy(false);
  }
}

async function loadProfileReportForModal() {
  if (state.profileReportBusy) return;
  if (state.profileReport) renderProfileReport(state.profileReport);
  try {
    const payload = await fetchProfileReportMetadata();
    if (payload.has_report) {
      renderProfileReport(payload.report);
      return;
    }
    await generateProfileReport(false);
  } catch (error) {
    if (!state.profileReport) renderProfileReportError(error.message);
  }
}

function askFromProfileReport() {
  if (!state.profileReport || state.chatBusy) {
    if (state.chatBusy) showToast("上一个问题还在回答，等它结束再继续。", "info");
    return;
  }
  const report = state.profileReport;
  const labels = (report.tags || []).map((tag) => tag.label).join("、");
  const wellbeing = report.wellbeing?.headline ? `生活健康画像提示“${report.wellbeing.headline}”。` : "";
  const question = `请继续解读我的账单人格报告：消费人格是“${report.persona?.title || ""}”，标签包括${labels}。${wellbeing}结合全部账本，告诉我最值得肯定、最值得调整的消费习惯，并简短补充一条生活健康提醒。`;
  closeModal("profileReportModal");
  window.setTimeout(() => {
    openChatExpanded();
    submitQuestion(question);
  }, prefersReducedMotion() ? 20 : 280);
}

// 构成条只画前几名，其余并成一段；分类列表悬停时要按同一规则找到自己落在哪一段。
const COMPOSITION_TOP_COUNT = 6;
const COMPOSITION_REST_KEY = "__rest";

function renderComposition() {
  const selected = scopedTransactions(state.period);
  const grouped = groupByCategory(selected);
  const entries = Object.entries(grouped).sort((a, b) => b[1].amount - a[1].amount);
  const total = entries.reduce((acc, [, value]) => acc + value.amount, 0);

  $("categoryCount").textContent = entries.length ? `${entries.length} 类 · 按金额` : "--";

  if (!entries.length || total <= 0) {
    $("coreNodes").classList.remove("has-data");
    $("coreNodes").innerHTML = emptyState({
      icon: "spark",
      title: "还没有可拆解的消费",
      hint: "记几笔账或换一个周期，场景权重会自动出现。",
    });
    return;
  }
  $("coreNodes").classList.add("has-data");

  const top = entries.slice(0, COMPOSITION_TOP_COUNT);
  const rest = entries.slice(COMPOSITION_TOP_COUNT);
  const restAmount = rest.reduce((acc, [, value]) => acc + value.amount, 0);
  const segments = top.map(([key, value]) => ({
    key,
    label: categoryLabel(key),
    amount: value.amount,
    color: categoryColor(key),
  }));
  // 长尾合计叫「其余 N 类」而不是「其他」：「未分类」可以被改名成「其他」，同色又同名就分不清了。
  if (restAmount > 0) segments.push({ key: COMPOSITION_REST_KEY, label: `其余 ${rest.length} 类`, amount: restAmount, color: "var(--cat-8)" });

  $("coreNodes").innerHTML = `
    <div class="composition-bar" role="img" aria-label="${escapeHtml(segments.map((seg) => `${seg.label} ${Math.round((seg.amount / total) * 100)}%`).join("，"))}">
      ${segments
        .map(
          (seg) =>
            `<span class="composition-seg" data-seg-key="${escapeHtml(seg.key)}" style="--segment-weight:${seg.amount.toFixed(2)};--seg-color:${seg.color}"></span>`,
        )
        .join("")}
    </div>
    <ul class="composition-legend">
      ${segments
        .map(
          (seg) => `
            <li data-seg-key="${escapeHtml(seg.key)}">
              <span class="legend-dot" style="--seg-color:${seg.color}" aria-hidden="true"></span>
              ${escapeHtml(seg.label)}
              <b>${Math.round((seg.amount / total) * 100)}%</b>
            </li>
          `,
        )
        .join("")}
    </ul>
  `;
}

/** 周期的完整天数，用于把「已花的钱」按节奏推到周期末。 */
function periodTotalDays(period = state.period, offset = state.periodOffset) {
  if (["custom", "week", "month", "year"].includes(period)) {
    const bounds = activePeriodBounds(period, offset);
    return bounds ? Math.max(1, Math.round((bounds.end - bounds.start) / 86400000)) : 1;
  }
  return elapsedDaysInPeriod(period, offset);
}

function shortChineseDate(date) {
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/**
 * 「全部」这个周期词直接塞进句子里不通顺（"全部出现了 12 次"、"占了全部的 24%"），
 * 所以按用途分两套说法：when 用于时间状语，scope 用于「占某某支出」。
 */
function periodPhrase(kind, period = state.period, offset = state.periodOffset) {
  if (period === "custom") {
    const label = customRangeLabel(state.customRange, { short: true });
    return kind === "scope" ? `${label} 支出` : label;
  }
  const isAll = !["week", "month", "year"].includes(period);
  if (kind === "scope") return isAll ? "全部支出" : `${periodLabel(period, offset)}支出`;
  return isAll ? "累计" : periodLabel(period, offset);
}

/**
 * 分析卡片的候选池。一条结论要进池子，必须同时满足：
 *   1. 说的是别处没说过的事——首屏已经给了总额、环比、预算进度和最大单笔金额，
 *      这里再复述一遍就是浪费一整块面积；
 *   2. 带一个能被核对的数字；
 *   3. 至少有一条去处：能筛出对应明细、能打开原始证据，或者能直接把问题甩给 Agent。
 * 最后按 weight 取前三条。之前是固定三格，样本不够时只能填「继续观察即可」这种
 * 没有信息量的占位话；现在宁可换一条真有内容的结论上来。
 */
function buildDecisionCandidates() {
  const selected = scopedTransactions(state.period);
  const selectedSpend = sum(selected);
  const label = periodLabel();
  const candidates = [];
  const corrections = correctionTransactions();

  if (corrections.length) {
    candidates.push({
      weight: 1000,
      type: "待订正",
      tone: "warn",
      title: `${corrections.length} 笔截图信息不完整`,
      copy: "这些记录已经保留在账本，但暂不计入消费统计。请对照原始截图补全金额、交易时间或商户。",
      actions: [
        { kind: "evidence", text: "逐笔订正", uid: corrections[0].transaction_uid || "" },
      ],
    });
  }

  // — 支出集中：占比之外，还给出和第二名的差额，才知道「集中」到什么程度 —
  const categoryEntries = Object.entries(groupByCategory(selected)).sort((a, b) => b[1].amount - a[1].amount);
  const [top, second] = categoryEntries;
  if (top && selectedSpend > 0) {
    const share = Math.round((top[1].amount / selectedSpend) * 100);
    candidates.push({
      weight: share >= 55 ? 82 : share >= 40 ? 66 : share >= 30 ? 52 : 34,
      type: "支出集中",
      tone: share >= 55 ? "warn" : "normal",
      title: `${categoryLabel(top[0])}占了${periodPhrase("scope")}的 ${share}%`,
      copy: second
        ? `${top[1].count} 笔合计 ${formatMoney(top[1].amount)}，比第二位的${categoryLabel(second[0])}多 ${formatMoney(top[1].amount - second[1].amount)}。`
        : `${top[1].count} 笔合计 ${formatMoney(top[1].amount)}，目前所有消费都落在这一类。`,
      actions: [
        { kind: "ledger", text: `看这 ${top[1].count} 笔`, category: top[0] },
        {
          kind: "ask",
          text: "让 Agent 拆开",
          // 气泡左侧已经有一枚周期标签，问题开头再写一遍「本月」会读成结巴。
          question: `${categoryLabel(top[0])}${periodPhrase("when")}一共 ${top[1].count} 笔、合计 ${formatMoney(top[1].amount)}。帮我逐笔拆一下都花在哪，并指出其中哪几笔属于可以砍掉的开销。`,
        },
      ],
    });
  }

  // — 重复商户：全站只有这里看得到「同一家店来了几次」 —
  const repeat = Object.entries(groupByMerchant(selected))
    .filter(([, info]) => info.count >= 2)
    .sort((a, b) => b[1].count - a[1].count || b[1].amount - a[1].amount)[0];
  if (repeat) {
    const [name, info] = repeat;
    candidates.push({
      weight: info.count >= 4 ? 76 : info.count === 3 ? 62 : 48,
      type: "重复消费",
      tone: info.count >= 4 ? "warn" : "normal",
      title: `${name}${periodPhrase("when")}出现了 ${info.count} 次`,
      copy: `合计 ${formatMoney(info.amount)}，平均每次 ${formatMoney(info.amount / info.count)}${info.latest ? `，最近一次 ${shortChineseDate(info.latest)}` : ""}。`,
      actions: [
        { kind: "ledger", text: `看这 ${info.count} 笔`, category: info.category, merchant: name },
        {
          kind: "ask",
          text: "问问值不值",
          question: `我在「${name}」${periodPhrase("when")}消费了 ${info.count} 次、合计 ${formatMoney(info.amount)}。这个频率算高吗？按这个节奏一个月大概要花多少，有没有更省的替代方案？`,
        },
      ],
    });
  }

  // — 预算推演：只对正在进行中的当期（offset === 0）做期末推演，已完结历史期不推演 —
  const budgetKey = budgetKeyForPeriod();
  const budget = budgetKey ? budgetAmountForMode(budgetKey) : 0;
  const elapsedForForecast = elapsedDaysInPeriod();
  const canForecastPeriod =
    state.periodOffset === 0
    && (["week", "month"].includes(state.period) || (state.period === "year" && elapsedForForecast >= 20));
  if (budget > 0 && selectedSpend > 0 && canForecastPeriod) {
    const elapsed = elapsedForForecast;
    const totalDays = periodTotalDays();
    const daily = selectedSpend / elapsed;
    const projected = daily * totalDays;
    const overBy = projected - budget;
    const remainingDays = Math.max(totalDays - elapsed, 0);
    const safeDaily = remainingDays > 0 ? Math.max(budget - selectedSpend, 0) / remainingDays : 0;
    candidates.push({
      weight: overBy > 0 ? 88 : 44,
      type: "预算推演",
      tone: overBy > 0 ? "warn" : "good",
      title: overBy > 0 ? `照这个节奏，${label}会超预算 ${formatMoney(overBy)}` : `照这个节奏，${label}能守住预算`,
      copy: `前 ${elapsed} 天日均 ${formatMoney(daily)}，推到${label}末约 ${formatMoney(projected)}，预算 ${formatMoney(budget)}。${
        remainingDays > 0
          ? overBy > 0
            ? `剩下 ${remainingDays} 天要压到日均 ${formatMoney(safeDaily)} 以内才守得住。`
            : `剩下 ${remainingDays} 天日均还有 ${formatMoney(safeDaily)} 的空间。`
          : ""
      }`,
      actions: [
        { kind: "trend", text: "打开趋势图", mode: budgetKey },
        {
          kind: "ask",
          text: "问怎么收",
          question: `我${label}已经花了 ${formatMoney(selectedSpend)}，预算是 ${formatMoney(budget)}，还剩 ${remainingDays} 天。帮我判断会不会超支，如果要守住预算，具体该从哪几类消费里省。`,
        },
      ],
    });
  }

  // — 单日峰值：哪天花得反常，只有按天聚合才看得出来 —
  const days = Object.values(groupByDay(selected)).sort((a, b) => b.amount - a.amount);
  const peak = days[0];
  // 均值只按「有消费的天」算，否则周末不花钱会把基准压低，天天都成峰值。
  const activeAverage = days.length ? selectedSpend / days.length : 0;
  if (days.length >= 3 && peak && peak.amount > 0 && peak.amount >= activeAverage * 1.8) {
    const peakDateText = formatContextualDate(peak.date);
    candidates.push({
      weight: 64,
      type: "单日峰值",
      tone: "normal",
      title: `${peakDateText}一天就花了 ${formatMoney(peak.amount)}`,
      copy: `当天 ${peak.count} 笔，是有消费那几天平均值的 ${(peak.amount / activeAverage).toFixed(1)} 倍。`,
      actions: [
        { kind: "trend", text: "打开趋势图", mode: "day" },
        {
          kind: "ask",
          text: "问那天怎么了",
          question: `${peakDateText}这一天我花了 ${formatMoney(peak.amount)}、共 ${peak.count} 笔，明显高于平时。帮我看看那天的钱具体花在哪，是一次性支出还是有异常。`,
        },
      ],
    });
  }

  // — 待核实：解析不确定的账，越早核对越省事 —
  // 除了 OCR 解析置信低，分类环节「勉强给了个答案」的也算：
  // deepseek_low 是模型低分命中，local_industry 是靠行业词猜的，
  // unresolved 是重试到上限也没结论。这些都比「识别中」强，但值得人扫一眼。
  const WEAK_CLASSIFICATION = new Set(["deepseek_low", "local_industry", "unresolved"]);
  // 人工在证据面板核对过就不再提示：解析置信低只说明机器没把握，
  // 人对着截图确认过之后，这笔的不确定性就已经消掉了。
  const unsure = selected
    .filter(
      (tx) =>
        !tx.reviewed_at &&
        (tx.classification_status === "pending" ||
          Number(tx.confidence || 0) < 0.6 ||
          WEAK_CLASSIFICATION.has(tx.classification_source)),
    )
    .sort((a, b) => positiveSpend(b) - positiveSpend(a));
  if (unsure.length) {
    const unsureSpend = unsure.reduce((total, tx) => total + positiveSpend(tx), 0);
    candidates.push({
      weight: 70 + Math.min(unsure.length, 8),
      type: "待核实",
      tone: "warn",
      title: `${unsure.length} 笔的解析结果还不确定`,
      copy: `合计 ${formatMoney(unsureSpend)}，分类或金额可能不准，建议对着原始截图核一遍。`,
      actions: [
        { kind: "evidence", text: "去核对", uid: unsure[0].transaction_uid || "" },
        {
          kind: "ask",
          text: "让 Agent 复核",
          question: `账本里有 ${unsure.length} 笔消费的解析置信度偏低、合计 ${formatMoney(unsureSpend)}。帮我把这几笔列出来，说明每一笔的分类依据，并指出最可能分错的是哪一笔。`,
        },
      ],
    });
  }

  // — 最大单笔：兜底项，同时也是最直接的一条追溯入口 —
  const maxTx = largest(selected);
  if (maxTx) {
    const name = merchantKey(maxTx) || "未知商户";
    const share = selectedSpend > 0 ? Math.round((positiveSpend(maxTx) / selectedSpend) * 100) : 0;
    candidates.push({
      weight: share >= 40 ? 72 : share >= 25 ? 56 : 30,
      type: "最大单笔",
      tone: "normal",
      title: `${name} · ${formatMoney(maxTx.amount)}`,
      copy: `${share > 0 ? `占${periodPhrase("scope")} ${share}%，` : ""}${paymentLabel(maxTx.payment_app)}支付于 ${displayDate(maxTx.paid_at)}。`,
      actions: [
        { kind: "evidence", text: "看原始证据", uid: maxTx.transaction_uid || "" },
        {
          kind: "ask",
          text: "这笔正常吗",
          question: `「${name}」这笔 ${formatMoney(maxTx.amount)} 是${periodPhrase("scope")}里最大的一笔。帮我核对它的分类和消费内容对不对，并判断这类支出多久出现一次算正常。`,
        },
      ],
    });
  }

  // — 兜底：候选不足三条时，至少留一个明确的追问入口，而不是空着半块面板 —
  candidates.push({
    weight: 5,
    type: "样本太少",
    tone: "normal",
    title: `${periodPhrase("when")}记录了 ${selected.length} 笔消费`,
    copy: "样本还不算多，可以让 Agent 直接把这些消费按金额排一遍，先建立一个基线。",
    actions: [
      { kind: "ledger", text: "看全部明细", category: "all" },
      {
        kind: "ask",
        text: "让 Agent 排个序",
        question: `把这个周期里的每一笔消费按金额从高到低列出来，标注商户、分类和支付渠道，最后告诉我哪几笔最值得关注。`,
      },
    ],
  });

  return candidates;
}

function buildDecisionItems() {
  return buildDecisionCandidates()
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3);
}

const DECISION_ACTION_ICONS = {
  ledger: ph("list-bullets"),
  evidence: ph("file-text"),
  trend: ph("chart-line-up"),
  ask: ph("chat-circle-dots"),
};

function decisionActionButton(action) {
  const attributes = [
    `type="button"`,
    `class="decision-action${action.kind === "ask" ? " is-ask" : ""}"`,
    `data-decision-action="${escapeHtml(action.kind)}"`,
  ];
  if (action.category) attributes.push(`data-category="${escapeHtml(action.category)}"`);
  if (action.merchant) attributes.push(`data-merchant="${escapeHtml(action.merchant)}"`);
  if (action.uid) attributes.push(`data-uid="${escapeHtml(action.uid)}"`);
  if (action.mode) attributes.push(`data-mode="${escapeHtml(action.mode)}"`);
  if (action.question) attributes.push(`data-question="${escapeHtml(action.question)}"`);
  return `<button ${attributes.join(" ")}>${DECISION_ACTION_ICONS[action.kind] || ""}<span>${escapeHtml(action.text)}</span></button>`;
}

/**
 * 「关键观察」的导语。它得念出这一屏真正算出了什么——
 * 读了多少笔、落在几个场景、最后挑中的是哪三条结论。
 * 写死一句「下面是最值得处理的三条」等于没说：换周期、换数据它都不动，
 * 而下面那三张卡是会变的。
 */
function renderSectionNarrative(items) {
  const node = $("coreNarrative");
  const selected = scopedTransactions(state.period);
  const correctionCount = correctionTransactions().length;

  if (!selected.length) {
    node.textContent = correctionCount
      ? `账本已保留 ${correctionCount} 笔待订正记录，补全后才会进入消费分析。`
      : `${periodLabel()}还没有消费记录，换个周期，或者用「记一笔」上传账单截图。`;
    return;
  }

  const scenes = Object.keys(groupByCategory(selected)).length;
  const types = items.map((item) => item.type);
  // 量词跟着下面那块面板的名字走：面板叫「…消费分析」（consumptionAnalysisTitle），
  // 这里就说「N 条消费分析」，指向明确。用「类」会和右侧「支出去向 13 类」撞词义。
  node.textContent = `${periodPhrase("when")} ${selected.length} 笔消费散在 ${scenes} 个场景里，优先处理 ${types.length} 条消费分析：${types.join(" · ")}。`;
}

function renderDecisionFeed() {
  const selected = scopedTransactions(state.period);
  const corrections = correctionTransactions();
  if (!selected.length && !corrections.length) {
    renderSectionNarrative([]);
    $("decisionFeed").innerHTML = emptyState({
      icon: "alert",
      title: `${periodLabel()}还没有消费记录`,
      hint: "换一个周期，或者用「记一笔」上传账单截图，Agent 就会开始给结论。",
    });
    return;
  }

  const items = !selected.length
    ? buildDecisionItems().filter((item) => item.type === "待订正")
    : buildDecisionItems();
  renderSectionNarrative(items);

  $("decisionFeed").innerHTML = items
    .map(
      (item) => `
      <div class="decision-item${item.tone === "warn" ? " warn" : item.tone === "good" ? " good" : ""}">
        <span class="decision-type">${escapeHtml(item.type)}</span>
        <div class="decision-copy">
          <strong>${escapeHtml(item.title)}</strong>
          <span>${escapeHtml(item.copy)}</span>
          ${
            item.actions?.length
              ? `<div class="decision-actions">${item.actions.filter((action) => action.kind !== "evidence" || action.uid).map(decisionActionButton).join("")}</div>`
              : ""
          }
        </div>
      </div>
    `,
    )
    .join("");
}

/**
 * 从分析卡片跳到账本：按分类（可再叠加商户）筛好再滚过去，
 * 让「看这 4 笔」真的只剩那 4 笔，而不是把人扔到一张全量表前面。
 */
function focusLedger({ category = "all", merchant = "" } = {}) {
  state.filter = category || "all";
  state.ledgerFilterPromoted = true;
  state.merchantFocus = merchant || "";
  state.ledgerFilterExpanded = false;
  state.ledgerPage = 1;
  renderFilters();
  renderTransactions();
  // 先让滚动揭示动画把新行的位移清掉，再滚过去：反过来的话滚动落点会被随后的
  // 布局变化带偏，人到了账本却停在半空。
  window.refreshCfoMotion?.({ scope: "ledger" });
  requestAnimationFrame(() => {
    document.getElementById("ledger")?.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "start",
    });
  });
}

/**
 * 从趋势下钻区去账本：用户点的是「这段时间」，那就让整个大脑都改看这段时间，
 * 而不是只把账本筛一遍、首屏还写着「本月」。range.end 是半开右界，
 * 退一天转成 customRange 的闭区间末日。
 */
function jumpToTrendPeriod(range) {
  if (!range?.start || !range?.end) return;
  closeModal("trendModal");
  const start = startOfDay(range.start);
  const end = startOfDay(range.end);
  const today = startOfDay(getAnchorDate());

  // 若恰是完整的自然年、自然月或自然周，直接切回对应自然周期与步进偏移，保留预算与环比语义。
  if (
    start.getMonth() === 0
    && start.getDate() === 1
    && end.getMonth() === 0
    && end.getDate() === 1
    && end.getFullYear() === start.getFullYear() + 1
  ) {
    jumpToNaturalPeriod("year", start.getFullYear() - today.getFullYear(), { scrollToLedger: true });
    return;
  }
  if (start.getDate() === 1 && end.getTime() === addMonths(start, 1).getTime()) {
    const offset = (start.getFullYear() - today.getFullYear()) * 12 + (start.getMonth() - today.getMonth());
    jumpToNaturalPeriod("month", offset, { scrollToLedger: true });
    return;
  }
  if (
    start.getTime() === startOfWeek(start).getTime()
    && Math.round((end - start) / 86400000) === 7
  ) {
    const offset = Math.round((start - startOfWeek(today)) / (7 * 86400000));
    jumpToNaturalPeriod("week", offset, { scrollToLedger: true });
    return;
  }
  applyCustomRange({ start, end: addDays(end, -1) }, { scrollToLedger: true });
}

/** 从分析卡片直接追问：先把对话滚进视野，再把问题发出去。 */
function askFromInsight(question) {
  if (!question) return;
  document.getElementById("heroChat")?.scrollIntoView({
    behavior: prefersReducedMotion() ? "auto" : "smooth",
    block: "center",
  });
  if (state.chatBusy) {
    showToast("上一个问题还在回答，等它结束再追问。", "info");
    return;
  }
  submitQuestion(question);
}

const CATEGORY_STACK_MOBILE_LIMIT = 10;

function renderCategoryRowHtml(category, value, index, total) {
  const share = total > 0 ? (value.amount / total) * 100 : 0;
  const label = categoryLabel(category);
  const selected = state.filter === category;
  const segKey = index < COMPOSITION_TOP_COUNT ? category : COMPOSITION_REST_KEY;
  return `
    <button class="category-row${selected ? " is-selected" : ""}" type="button" data-category-jump="${escapeHtml(category)}" data-seg-key="${escapeHtml(segKey)}" aria-pressed="${selected}" aria-label="${escapeHtml(`${label}，${value.count} 笔，${formatMoney(value.amount)}`)}">
      <span class="category-name">
        <span class="legend-dot" style="--seg-color:${categoryColor(category)}" aria-hidden="true"></span>
        <strong>${escapeHtml(label)}</strong>
      </span>
      <span class="category-value">${escapeHtml(formatMoney(value.amount))}</span>
      <span class="category-track" aria-hidden="true"><span style="--category-ratio:${(clamp(share, 0, 100) / 100).toFixed(4)};--seg-color:${categoryColor(category)}"></span></span>
      <span class="category-sub">${value.count} 笔 · 占 ${Math.round(share)}%</span>
      <span class="category-jump" aria-hidden="true">
        <span class="category-jump-copy is-go">看这 ${value.count} 笔</span>
        <span class="category-jump-copy is-cancel">取消筛选</span>
        <span class="category-jump-chevron">›</span>
      </span>
    </button>
  `;
}

function syncCategoryStackOverflowState() {
  const overflow = document.querySelector("#categoryStack .category-stack-overflow");
  if (!overflow) return;
  const expanded = Boolean(state.categoryStackExpanded);
  const toggle = overflow.querySelector(".category-stack-toggle");
  const selectedInOverflow = Array.from(overflow.querySelectorAll("#categoryStackOverflow [data-category-jump]"))
    .find((row) => state.filter === row.dataset.categoryJump);
  const hasSelected = Boolean(selectedInOverflow);
  overflow.classList.toggle("is-expanded", expanded);
  overflow.classList.toggle("has-selected-filter", hasSelected);
  if (!toggle) return;
  toggle.setAttribute("aria-expanded", String(expanded));
  const restCount = toggle.dataset.restCount || "";
  const labelEl = toggle.querySelector(".category-stack-toggle-label");
  if (labelEl) {
    labelEl.textContent = expanded ? `收起其余 ${restCount} 项` : `其余 ${restCount} 项分类`;
  }
  const metaEl = toggle.querySelector(".category-stack-toggle-meta");
  if (metaEl) {
    const selectedLabel = hasSelected ? categoryLabel(selectedInOverflow.dataset.categoryJump) : "";
    metaEl.textContent = hasSelected && !expanded
      ? `已选·${selectedLabel}`
      : (toggle.dataset.restMeta || "");
  }
}

function renderCategoryStack() {
  const selected = scopedTransactions(state.period);
  const grouped = groupByCategory(selected);
  const entries = Object.entries(grouped).sort((a, b) => b[1].amount - a[1].amount);
  // 分类只统计正向消费，因此占比总额也必须使用分类金额总和，不能混用净支出。
  const total = entries.reduce((acc, [, value]) => acc + value.amount, 0);

  if (!entries.length) {
    $("categoryStack").innerHTML = ""; // 空态已经由上方的构成条给出，这里不再重复一遍
    return;
  }

  const primaryEntries = entries.slice(0, CATEGORY_STACK_MOBILE_LIMIT);
  const overflowEntries = entries.slice(CATEGORY_STACK_MOBILE_LIMIT);
  const primaryHtml = primaryEntries
    .map(([category, value], index) => renderCategoryRowHtml(category, value, index, total))
    .join("");

  if (!overflowEntries.length) {
    $("categoryStack").innerHTML = primaryHtml;
    return;
  }

  const restCount = overflowEntries.length;
  const restAmount = overflowEntries.reduce((acc, [, value]) => acc + value.amount, 0);
  const restShare = total > 0 ? (restAmount / total) * 100 : 0;
  const restMeta = `${formatMoney(restAmount)} · 占 ${Math.round(restShare)}%`;
  const expanded = Boolean(state.categoryStackExpanded);
  const selectedOverflow = overflowEntries.find(([category]) => state.filter === category);
  const overflowHtml = overflowEntries
    .map(([category, value], index) => renderCategoryRowHtml(category, value, CATEGORY_STACK_MOBILE_LIMIT + index, total))
    .join("");
  const footerHtml = restCount > 6
    ? `
      <button class="category-stack-collapse-foot" type="button" data-category-stack-toggle="foot">
        <span>收起其余 ${restCount} 项分类</span>
        ${ph("caret-down", "category-stack-toggle-caret")}
      </button>
    `
    : "";

  $("categoryStack").innerHTML = `
    ${primaryHtml}
    <div class="category-stack-overflow${expanded ? " is-expanded" : ""}${selectedOverflow ? " has-selected-filter" : ""}">
      <button class="category-stack-toggle" type="button" data-category-stack-toggle="head" data-rest-count="${restCount}" data-rest-meta="${escapeHtml(restMeta)}" aria-expanded="${expanded ? "true" : "false"}" aria-controls="categoryStackOverflow">
        <span class="category-stack-toggle-main">
          <span class="legend-dot category-stack-toggle-dot" aria-hidden="true"></span>
          <span class="category-stack-toggle-label">${expanded ? `收起其余 ${restCount} 项` : `其余 ${restCount} 项分类`}</span>
        </span>
        <span class="category-stack-toggle-side">
          <span class="category-stack-toggle-meta">${escapeHtml(selectedOverflow && !expanded ? `已选·${categoryLabel(selectedOverflow[0])}` : restMeta)}</span>
          ${ph("caret-down", "category-stack-toggle-caret")}
        </span>
      </button>
      <div class="category-stack-drawer" id="categoryStackOverflow">
        <div class="category-stack-drawer-inner">
          ${overflowHtml}
          ${footerHtml}
        </div>
      </div>
    </div>
  `;
}

/** 支出去向的选中态不单独存：它就是账本当前的分类筛选，账本那边一改这里跟着变。 */
function syncCategoryStackSelection() {
  let selectedSegKey = "";
  document.querySelectorAll("#categoryStack [data-category-jump]").forEach((row) => {
    const selected = state.filter === row.dataset.categoryJump;
    row.classList.toggle("is-selected", selected);
    row.setAttribute("aria-pressed", String(selected));
    if (selected) selectedSegKey = row.dataset.segKey;
  });
  syncCategoryStackOverflowState();
  // 选中的分类在构成条上那一段常亮，和悬停的临时提亮分开记，鼠标移走也不丢。
  document.querySelectorAll("#coreNodes [data-seg-key]").forEach((node) => {
    node.classList.toggle("is-selected", Boolean(selectedSegKey) && node.dataset.segKey === selectedSegKey);
  });
}

/** 悬停或聚焦某个分类时，点亮构成条上它所在的那一段（长尾分类点亮「其余 N 类」）。 */
function highlightCompositionSegment(segKey = "") {
  document.querySelectorAll("#coreNodes [data-seg-key]").forEach((node) => {
    node.classList.toggle("is-linked", Boolean(segKey) && node.dataset.segKey === segKey);
  });
}

function ledgerFilterCategoryGroups() {
  const referenced = new Set(state.transactions.map((tx) => tx.category || "uncategorized"));
  const primaryCategories = state.categories
    .filter((item) => item.is_enabled && item.is_primary)
    .sort((a, b) => a.primary_order - b.primary_order)
    .map((item) => item.id);
  const otherCategories = state.categories
    .filter((item) => !item.is_primary && (item.is_enabled || referenced.has(item.id)))
    .map((item) => item.id)
    // 未分类是兜底分类，永远排在「更多分类」列表最后一项。
    .sort((a, b) => (a === "uncategorized") - (b === "uncategorized"));
  const disabledCategories = otherCategories.filter((category) => !categoryById(category)?.is_enabled);
  const enabledOtherCategories = otherCategories.filter((category) => categoryById(category)?.is_enabled);
  return { primaryCategories, otherCategories, enabledOtherCategories, disabledCategories };
}

function filterPopoverBodyHtml(groups, rawQuery = "") {
  const query = String(rawQuery || "").trim().toLowerCase();
  const matches = (categoryId) => {
    if (!query) return true;
    const label = categoryLabel(categoryId).toLowerCase();
    return label.includes(query) || String(categoryId).toLowerCase().includes(query);
  };
  const primary = groups.primaryCategories.filter(matches);
  const other = groups.enabledOtherCategories.filter(matches);
  const disabled = groups.disabledCategories.filter(matches);
  const total = primary.length + other.length + disabled.length;

  // 弹层瓷砖跨分组连续编号，依次入场才是一条连贯的波浪。
  let tileIndex = 0;
  const tiles = (categories) => categories.map((category) => filterButton(category, { index: tileIndex++ })).join("");

  if (query) {
    if (!total) {
      return {
        total: 0,
        html: `
          <div class="filter-popover-no-match">
            <span>没有匹配「${escapeHtml(rawQuery.trim())}」的分类</span>
            <button type="button" class="filter-popover-reset" data-filter-search-clear>清空搜索</button>
          </div>
        `,
      };
    }
    const sections = [];
    if (primary.length) {
      sections.push(`
        <div class="filter-popover-section">
          <div class="filter-popover-title">常用分类<span>${primary.length}</span></div>
          <div class="filter-popover-grid">${tiles(primary)}</div>
        </div>
      `);
    }
    if (other.length) {
      sections.push(`
        <div class="filter-popover-section">
          <div class="filter-popover-title">其他分类<span>${other.length}</span></div>
          <div class="filter-popover-grid">${tiles(other)}</div>
        </div>
      `);
    }
    if (disabled.length) {
      sections.push(`
        <div class="filter-popover-section">
          <div class="filter-popover-title">历史分类<span>${disabled.length}</span></div>
          <div class="filter-popover-grid is-disabled-categories">${tiles(disabled)}</div>
        </div>
      `);
    }
    return { total, html: sections.join("") };
  }

  return {
    total,
    html: `
      <div class="filter-popover-section">
        <div class="filter-popover-title">常用分类</div>
        <div class="filter-popover-grid">
          ${tiles(primary)}
          ${primary.length ? "" : `<span class="filter-popover-empty">尚未设置常用分类</span>`}
        </div>
      </div>
      <div class="filter-popover-section">
        <div class="filter-popover-title">其他分类</div>
        <div class="filter-popover-grid">
          ${tiles(other)}
          ${other.length ? "" : `<span class="filter-popover-empty">没有其他启用分类</span>`}
        </div>
      </div>
      ${disabled.length ? `
        <div class="filter-popover-section">
          <div class="filter-popover-title">历史分类</div>
          <div class="filter-popover-grid is-disabled-categories">
            ${tiles(disabled)}
          </div>
        </div>
      ` : ""}
    `,
  };
}

function updateFilterPopoverBody() {
  const popover = $("filterBar")?.querySelector(".filter-popover");
  if (!popover) return;
  const body = popover.querySelector("[data-filter-popover-body]");
  if (!body) return;
  const query = state.ledgerFilterSearch;
  const hasQuery = Boolean(query.trim());
  const { total, html } = filterPopoverBodyHtml(ledgerFilterCategoryGroups(), query);
  popover.classList.toggle("is-searching", hasQuery);
  body.innerHTML = html;
  const count = popover.querySelector("[data-filter-search-count]");
  if (count) {
    count.textContent = `${total} 个`;
    count.hidden = !hasQuery;
  }
  const clear = popover.querySelector("[data-filter-search-clear]");
  if (clear) clear.hidden = !query;
}

function renderFilters() {
  const groups = ledgerFilterCategoryGroups();
  const { primaryCategories, otherCategories } = groups;
  const selectedIsExtra = state.filter !== "all" && otherCategories.includes(state.filter);
  const promoted = state.ledgerFilterPromoted && state.filter !== "all" ? state.filter : "";

  const previous = captureFilterLayout();
  // 弹层先按「重建前」的开合状态画出来，再切到目标状态，收起 / 展开的过渡才播得出来。
  const shownOpen = previous ? previous.open : state.ledgerFilterExpanded;
  if (!state.ledgerFilterExpanded) state.ledgerFilterSearch = "";
  const query = state.ledgerFilterSearch;
  const hasQuery = Boolean(query.trim());
  const { total, html: popoverBodyHtml } = filterPopoverBodyHtml(groups, query);
  const moreCount = `+${otherCategories.length}`;

  $("filterBar").innerHTML = `
    <div class="filter-strip">
      ${state.merchantFocus ? `
        <button class="ledger-filter-chip is-merchant" data-clear-merchant type="button" aria-label="取消按商户「${escapeHtml(state.merchantFocus)}」筛选">
          ${escapeHtml(state.merchantFocus)} <span aria-hidden="true">×</span>
        </button>
      ` : ""}
      <div class="filter-track">
        <span class="filter-thumb" aria-hidden="true"></span>
        ${filterButton("all")}
        ${promoted ? filterButton(promoted, { current: selectedIsExtra }) : ""}
        ${primaryCategories.filter((category) => category !== promoted).map((category) => filterButton(category)).join("")}
        ${selectedIsExtra && !promoted ? filterButton(state.filter, { current: true }) : ""}
        <span class="filter-track-divider" aria-hidden="true"></span>
        <button class="ledger-filter-more${shownOpen ? " active" : ""}" data-filter-action="toggle-more" type="button" aria-expanded="${shownOpen ? "true" : "false"}">
          <span class="chip-label">更多分类</span>
          <span class="filter-more-count" data-count="${moreCount}" aria-hidden="true">${shownOpen ? "收起" : moreCount}</span>
          ${ph("caret-down", "filter-more-caret")}
        </button>
      </div>
      <button class="ledger-category-settings" type="button" data-category-manage aria-label="分类管理：新增、改名、图标与常用排序" title="分类管理：新增、改名、图标与常用排序">
        ${ph("gear-six")}
        <span class="ledger-settings-tip" role="tooltip">分类管理 · 名称、图标与排序</span>
      </button>
    </div>
      <div class="filter-popover${shownOpen ? " open" : ""}${hasQuery ? " is-searching" : ""}">
        <div class="filter-popover-search">
          ${ph("magnifying-glass")}
          <input
            type="search"
            data-filter-search
            value="${escapeHtml(query)}"
            placeholder="搜索分类名称…"
            aria-label="搜索分类"
            autocomplete="off"
          />
          <span class="filter-popover-search-count" data-filter-search-count${hasQuery ? "" : " hidden"}>${total} 个</span>
          <button
            type="button"
            class="filter-popover-search-clear"
            data-filter-search-clear
            aria-label="清空分类搜索"
            ${query ? "" : "hidden"}
          >${ph("x")}</button>
        </div>
        <div class="filter-popover-body" data-filter-popover-body>
          ${popoverBodyHtml}
        </div>
      </div>
  `;
  replayFilterLayout(previous);
  if (shownOpen !== state.ledgerFilterExpanded) {
    // 先让浏览器把「旧状态」算一遍样式，再切换，过渡才有起点。
    void $("filterBar").querySelector(".filter-popover")?.offsetWidth;
    setFilterPopoverOpen(state.ledgerFilterExpanded);
  }
  syncCategoryStackSelection();
}

/* ---------------------- 分类筛选：滑块与 FLIP 过渡 ---------------------- */
// renderFilters() 每次都整段重建，CSS 过渡没有可以延续的元素：重建前记下滑块和每一段的位置，
// 重建后从旧位置补间到新位置。位置都用「底槽内容坐标」（含横向滚动），所以底槽滚到哪都对得上。
const FILTER_MOTION_MS = 360;
const FILTER_MOTION_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
// 捕获阶段点空白收起弹层时记下这次点击，冒泡阶段的「点空白撤销分类」认出它就跳过。
let filterPopoverDismissClick = null;

/** 元素在底槽内容坐标里的左边界：用视觉位置（含正在进行的位移），连点时能从半路接着滑。 */
function trackContentLeft(track, element) {
  return element.getBoundingClientRect().left - track.getBoundingClientRect().left - track.clientLeft + track.scrollLeft;
}

function captureFilterLayout() {
  const bar = $("filterBar");
  const track = bar?.querySelector(".filter-track");
  if (!track) return null;
  const segments = new Map();
  track.querySelectorAll("[data-filter], [data-filter-action]").forEach((node) => {
    segments.set(node.dataset.filter ?? node.dataset.filterAction, trackContentLeft(track, node));
  });
  const thumb = track.querySelector(".filter-thumb");
  const thumbStyle = thumb ? getComputedStyle(thumb) : null;
  return {
    open: Boolean(bar.querySelector(".filter-popover.open")),
    scrollLeft: track.scrollLeft,
    segments,
    thumb: thumb && thumbStyle ? {
      x: trackContentLeft(track, thumb),
      width: thumb.getBoundingClientRect().width,
      background: thumbStyle.backgroundColor,
      border: thumbStyle.borderColor,
    } : null,
  };
}

function replayFilterLayout(previous) {
  const track = $("filterBar")?.querySelector(".filter-track");
  if (!track) return;
  if (previous) track.scrollLeft = previous.scrollLeft;
  const animate = Boolean(previous) && !prefersReducedMotion();
  if (animate) {
    track.querySelectorAll("[data-filter], [data-filter-action]").forEach((node) => {
      const before = previous.segments.get(node.dataset.filter ?? node.dataset.filterAction);
      if (before === undefined) {
        // 从弹层提到前面的那一段：原地长出来，旁边的段同时让位。
        node.animate(
          [{ opacity: 0, transform: "scale(0.92)" }, { opacity: 1, transform: "none" }],
          { duration: FILTER_MOTION_MS, easing: FILTER_MOTION_EASE },
        );
        return;
      }
      const dx = before - node.offsetLeft;
      if (Math.abs(dx) < 0.5) return;
      node.animate(
        [{ transform: `translateX(${dx}px)` }, { transform: "none" }],
        { duration: FILTER_MOTION_MS, easing: FILTER_MOTION_EASE },
      );
    });
  }
  moveFilterThumb({ from: animate ? previous.thumb : null });
  scrollSegmentIntoView(track, track.querySelector(".ledger-filter-chip.active"), { onlyIfHidden: true });
}

/** 把滑块放到选中段下面；传入 from 时从那个位置、宽度和颜色补间过去。 */
function moveFilterThumb({ from = null } = {}) {
  const track = $("filterBar")?.querySelector(".filter-track");
  const thumb = track?.querySelector(".filter-thumb");
  const active = track?.querySelector(".ledger-filter-chip.active");
  if (!thumb) return;
  thumb.hidden = !active;
  if (!active) return;
  // 滑块的静态位置是 left:0，offsetLeft 已经是相对底槽内边距盒的，直接用。
  const x = active.offsetLeft;
  const width = active.offsetWidth;
  thumb.style.setProperty("--thumb-color", active.style.getPropertyValue("--chip-color"));
  thumb.classList.toggle("is-neutral", active.dataset.filter === "all");
  thumb.style.width = `${width}px`;
  thumb.style.transform = `translateX(${x}px)`;
  if (!from) return;
  const now = getComputedStyle(thumb);
  if (Math.abs(from.x - x) < 0.5 && Math.abs(from.width - width) < 0.5 && from.background === now.backgroundColor) return;
  thumb.animate(
    [
      { transform: `translateX(${from.x}px)`, width: `${from.width}px`, backgroundColor: from.background, borderColor: from.border },
      { transform: `translateX(${x}px)`, width: `${width}px`, backgroundColor: now.backgroundColor, borderColor: now.borderColor },
    ],
    { duration: FILTER_MOTION_MS, easing: FILTER_MOTION_EASE },
  );
}

/** 「更多分类」弹层的开合只切状态、不重建，CSS 过渡和瓷砖依次入场才播得出来。 */
function setFilterPopoverOpen(open) {
  state.ledgerFilterExpanded = open;
  const bar = $("filterBar");
  const popover = bar?.querySelector(".filter-popover");
  popover?.classList.toggle("open", open);
  const searchInput = popover?.querySelector("[data-filter-search]");
  if (!open) {
    if (state.ledgerFilterSearch) {
      state.ledgerFilterSearch = "";
      if (searchInput) searchInput.value = "";
      updateFilterPopoverBody();
    }
  } else if (searchInput && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) {
    // 桌面端展开后可直接键入搜索；触屏设备不自动抢焦点，避免弹起软键盘遮挡分类网格。
    requestAnimationFrame(() => searchInput.focus({ preventScroll: true }));
  }
  const more = bar?.querySelector('[data-filter-action="toggle-more"]');
  if (!more) return;
  more.classList.toggle("active", open);
  more.setAttribute("aria-expanded", String(open));
  const count = more.querySelector(".filter-more-count");
  if (count) count.textContent = open ? "收起" : count.dataset.count;
}

function renderCorrectionQueue() {
  const host = $("correctionQueue");
  if (!host) return;
  const transactions = correctionTransactions();
  host.hidden = transactions.length === 0;
  if (!transactions.length) {
    host.replaceChildren();
    return;
  }

  host.innerHTML = `
    <div class="correction-queue-head">
      <div>
        <span class="correction-queue-mark" aria-hidden="true">${ICONS.alert}</span>
        <div>
          <strong>${transactions.length} 笔交易待订正</strong>
          <p>它们已被保留，但补全核心信息前不会计入消费统计。</p>
        </div>
      </div>
      <small>所有周期固定显示</small>
    </div>
    <div class="correction-list">
      ${transactions.map((tx) => {
        const missing = transactionCorrectionFields(tx);
        const title = tx.merchant || tx.product || tx.thing || "未识别商户";
        const captured = tx.captured_at || tx.created_at;
        return `
          <button
            class="correction-item"
            type="button"
            data-transaction-uid="${escapeHtml(tx.transaction_uid || "")}"
            aria-label="订正 ${escapeHtml(title)}，缺少${escapeHtml(missing.map((field) => CORRECTION_FIELD_LABELS[field] || field).join("、"))}"
          >
            <span class="correction-item-main">
              <strong>${escapeHtml(title)}</strong>
              <small>${captured ? `记录于 ${escapeHtml(displayDateTime(captured))}` : "记录时间未知"}</small>
            </span>
            <span class="correction-fields" aria-label="待补字段">
              ${missing.map((field) => `<em>${escapeHtml(CORRECTION_FIELD_LABELS[field] || field)}待补</em>`).join("")}
            </span>
            <span class="correction-item-amount">${Number(tx.amount) > 0 ? escapeHtml(formatMoney(tx.amount)) : "金额待补"}</span>
            <span class="correction-item-action">打开订正</span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

function renderTransactions() {
  renderCorrectionQueue();
  // 时间尺度只有顶栏这一个来源（含自定义区间），账本这里不再叠第二套区间。
  let transactions = scopedTransactions(state.period);
  if (state.filter !== "all") transactions = transactions.filter((tx) => (tx.category || "uncategorized") === state.filter);
  // 商户维度只由分析卡片的「看这 N 笔」写入，筛选栏里以一枚可关闭的胶囊呈现。
  if (state.merchantFocus) transactions = transactions.filter((tx) => merchantKey(tx) === state.merchantFocus);
  if (state.ledgerAmountSort === "desc") transactions = transactions.slice().sort((a, b) => Number(b.amount) - Number(a.amount));
  else if (state.ledgerAmountSort === "asc") transactions = transactions.slice().sort((a, b) => Number(a.amount) - Number(b.amount));

  const amountSortButton = $("ledgerAmountSort");
  if (amountSortButton) {
    const sortState = state.ledgerAmountSort;
    amountSortButton.dataset.sortState = sortState;
    amountSortButton.classList.toggle("is-active", sortState !== "date");
    amountSortButton.setAttribute("aria-pressed", sortState !== "date" ? "true" : "false");
    amountSortButton.setAttribute("aria-label", AMOUNT_SORT_NEXT_LABEL[sortState]);
    const icon = amountSortButton.querySelector("svg");
    if (icon) icon.innerHTML = PHOSPHOR_ICONS[ORDER_ARROWS[AMOUNT_SORT_ICON[sortState]]];
  }

  const totalPages = Math.max(1, Math.ceil(transactions.length / ledgerPageSize));
  state.ledgerPage = Math.min(Math.max(state.ledgerPage, 1), totalPages);
  const start = (state.ledgerPage - 1) * ledgerPageSize;
  const pageTransactions = transactions.slice(start, start + ledgerPageSize);

  if (!transactions.length) {
    const isFiltered = state.filter !== "all" || Boolean(state.merchantFocus);
    const scopeName = state.merchantFocus || (state.filter !== "all" ? categoryLabel(state.filter) : "");
    const rangeName = periodLabel();
    const body = state.transactions.length
      ? emptyState({
          icon: isFiltered ? "filter" : "empty",
          title: isFiltered ? `${scopeName}在${rangeName}没有记录` : `${periodLabel()}还没有交易`,
          hint: isFiltered ? "换个分类，或者清掉筛选看全部。" : "支付后用快捷指令「记一笔」上传截图，就会出现在这里。",
          action: isFiltered
            ? `<button class="btn btn-quiet" type="button" data-filter="all">清掉筛选</button>`
            : "",
        })
      : emptyState({
          icon: "mail",
          title: "账本还是空的",
          hint: "连接 iPhone 后，支付完点一下快捷指令「记一笔」，Agent 会自动识别并分类。",
          action: `<button class="btn btn-primary" type="button" data-open-modal="captureModal">记第一笔</button>`,
        });
    $("transactionList").innerHTML = `<tr><td colspan="5">${body}</td></tr>`;
    $("ledgerPagination").innerHTML = "";
    return;
  }

  $("transactionList").innerHTML = pageTransactions
    .map((tx) => {
      const title = tx.merchant || tx.product || "未知商户";
      const thing = tx.thing || tx.product || "未识别消费内容";
      const source = channelSummary(tx);
      const pending = tx.classification_status === "pending";
      const category = tx.category || "uncategorized";
      const isInflow = tx.direction === "inflow";
      return `
        <tr
          class="txn-row"
          role="row"
          data-motion-row
          data-transaction-uid="${escapeHtml(tx.transaction_uid || "")}"
          tabindex="0"
          aria-label="查看 ${escapeHtml(title)} ${escapeHtml(formatMoney(tx.amount))} 的交易详情"
        >
          <td role="cell" class="td-time">${escapeHtml(displayDate(tx.paid_at))}</td>
          <td role="cell" class="td-main">
            <div class="txn-title" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
            <div class="txn-meta" title="${escapeHtml(thing)}">${escapeHtml(thing)}</div>
          </td>
          <td role="cell" class="td-category">
            <span class="txn-chip${pending ? " is-pending" : ""}">
              <span class="txn-category-icon" style="color:${pending ? "var(--amber-8)" : categoryColor(category)}">${categoryIcon(pending ? "dots-three-circle" : categoryById(category)?.icon_key)}</span>
              <span>${escapeHtml(pending ? "识别中" : categoryLabel(category))}</span>
            </span>
          </td>
          <td role="cell" class="td-source">${escapeHtml(source)}</td>
          <td role="cell" class="td-amount${isInflow ? " is-inflow" : ""}">${escapeHtml(`${isInflow ? "+" : ""}${formatMoney(tx.amount)}`)}</td>
        </tr>
      `;
    })
    .join("");

  $("ledgerPagination").innerHTML = transactions.length > ledgerPageSize
    ? `
      <div class="pagination-summary">共 ${transactions.length} 条 · 第 ${state.ledgerPage} / ${totalPages} 页</div>
      <form class="pagination-jump" data-page-jump-form>
        <label for="ledgerPageJump">跳至</label>
        <input
          id="ledgerPageJump"
          type="number"
          inputmode="numeric"
          min="1"
          max="${totalPages}"
          value="${state.ledgerPage}"
          aria-label="输入页码跳转"
        />
        <span>页</span>
        <button type="submit">跳转</button>
      </form>
      <div class="pagination-actions">
        <button type="button" data-page-action="prev" ${state.ledgerPage <= 1 ? "disabled" : ""}>上一页</button>
        <button type="button" data-page-action="next" ${state.ledgerPage >= totalPages ? "disabled" : ""}>下一页</button>
      </div>
    `
    : "";
}

/* ------------------------------- 对话 ------------------------------- */

function setChatPageLock(locked) {
  const body = document.body;
  if (locked) {
    const scrollbarWidth = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
    body.style.setProperty("--chat-scrollbar-compensation", `${scrollbarWidth}px`);
    body.classList.add("chat-expanded-open");
    return;
  }
  body.classList.remove("chat-expanded-open");
  body.style.removeProperty("--chat-scrollbar-compensation");
}

function restoreChatScrollPosition(position) {
  if (!position) return;
  const root = document.documentElement;
  const previousScrollBehavior = root.style.scrollBehavior;
  root.style.scrollBehavior = "auto";
  window.scrollTo(position.left, position.top);
  root.style.scrollBehavior = previousScrollBehavior;
}

function chatIsAtLatest() {
  const messages = $("chatMessages");
  if (!messages) return true;
  return messages.scrollHeight - messages.scrollTop - messages.clientHeight < 28;
}

function updateChatLatestButton() {
  const button = $("chatLatestButton");
  if (!button) return;
  button.hidden = !state.chatExpanded || chatIsAtLatest();
}

/*
 * 新消息到场时跟到底部。原来是 scrollTop = scrollHeight 的硬跳：气泡还没升起来，
 * 视口已经到位了，看着像画面闪了一下。改成平滑跟随，和气泡的入场同时发生，
 * 两者合起来才是「这句话被送进去了」。连着两次（提问 + 思考气泡）由浏览器自己接管，
 * 后一次会平滑接管前一次。
 */
function followChatToLatest() {
  const messages = $("chatMessages");
  if (!messages) return;
  if (prefersReducedMotion()) {
    messages.scrollTop = messages.scrollHeight;
    return;
  }
  messages.scrollTo({ top: messages.scrollHeight, behavior: "smooth" });
}

function scrollChatToLatest() {
  const messages = $("chatMessages");
  if (!messages) return;
  messages.scrollTo({ top: messages.scrollHeight, behavior: "smooth" });
  window.setTimeout(updateChatLatestButton, 340);
}

function latestAgentAnswer() {
  return [...state.chatHistory].reverse().find((item) => item.role === "assistant")?.content || "";
}

async function copyLastAnswer() {
  const answer = latestAgentAnswer();
  if (!answer) {
    showToast("还没有可以复制的 CFO 回答", "error");
    return;
  }

  if (await copyText(answer)) {
    showToast("最近一条 CFO 回答已复制");
  } else {
    showToast("复制失败，请手动选择回答内容", "error");
  }
}

function prepareChatCollapsePreview(chat, placeholder) {
  const preview = chat.cloneNode(true);
  preview.removeAttribute("id");
  preview.classList.remove("is-expanded", "is-expanded-active", "is-collapsing");
  preview.classList.add("chat-collapse-preview");
  preview.setAttribute("aria-hidden", "true");
  preview.style.removeProperty("transition");
  preview.style.removeProperty("transform");
  preview.style.removeProperty("transform-origin");
  preview.style.removeProperty("opacity");
  preview.querySelector("#copyLastAnswerButton")?.setAttribute("hidden", "");
  preview.querySelector("#closeChatExpandButton")?.setAttribute("hidden", "");
  preview.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  placeholder.replaceChildren(preview);
  return preview;
}

function openChatExpanded() {
  if (state.chatExpanded) return;
  const chat = $("heroChat");
  const backdrop = $("chatExpandBackdrop");
  const placeholder = $("chatExpandPlaceholder");
  const expandButton = $("expandChatButton");
  const copyButton = $("copyLastAnswerButton");
  const closeButton = $("closeChatExpandButton");
  if (!chat || !backdrop || !placeholder || !copyButton || !closeButton) return;

  state.chatTransitionCancel?.();
  state.chatTransitionCancel = null;
  placeholder.replaceChildren();
  const originRect = chat.getBoundingClientRect();
  state.chatExpanded = true;
  state.chatReturnFocusElement = document.activeElement;
  state.chatReturnScrollPosition = { left: window.scrollX, top: window.scrollY };
  setChatPageLock(true);
  backdrop.hidden = false;
  placeholder.hidden = false;
  placeholder.classList.add("is-visible");
  copyButton.hidden = false;
  closeButton.hidden = false;
  chat.classList.remove("is-collapsing");
  chat.classList.add("is-expanded");
  chat.style.transition = "none";
  chat.style.transformOrigin = "top left";
  chat.style.opacity = "1";
  chat.style.transform = "none";
  chat.style.willChange = "transform, opacity";
  const targetRect = chat.getBoundingClientRect();
  const startScaleX = targetRect.width ? originRect.width / targetRect.width : 1;
  const startScaleY = targetRect.height ? originRect.height / targetRect.height : 1;
  chat.style.transform = `translate3d(${originRect.left - targetRect.left}px, ${originRect.top - targetRect.top}px, 0) scale(${startScaleX}, ${startScaleY})`;
  expandButton?.setAttribute("aria-expanded", "true");
  updateChatLatestButton();

  requestAnimationFrame(() => {
    backdrop.classList.add("is-visible");
    chat.classList.add("is-expanded-active");
    chat.style.transition = "transform var(--motion-chat-enter) var(--ease-out), opacity var(--motion-overlay-enter) var(--ease-out)";
    chat.style.transform = "none";
    closeButton.focus({ preventScroll: true });
  });

  state.chatTransitionCancel = afterTransition(chat, () => {
    if (!state.chatExpanded) return;
    chat.style.transition = "";
    chat.style.transform = "";
    chat.style.transformOrigin = "";
    chat.style.opacity = "";
    chat.style.willChange = "";
    state.chatTransitionCancel = null;
  }, { fallback: 540 });
}

function closeChatExpanded() {
  if (!state.chatExpanded) return;
  const chat = $("heroChat");
  const backdrop = $("chatExpandBackdrop");
  const placeholder = $("chatExpandPlaceholder");
  const expandButton = $("expandChatButton");
  const copyButton = $("copyLastAnswerButton");
  const closeButton = $("closeChatExpandButton");
  if (!chat || !backdrop || !placeholder || !copyButton || !closeButton) return;

  state.chatTransitionCancel?.();
  state.chatTransitionCancel = null;
  placeholder.hidden = false;
  placeholder.classList.add("is-visible");
  const preview = prepareChatCollapsePreview(chat, placeholder);
  const renderedOpacity = getComputedStyle(chat).opacity;
  chat.style.transition = "none";
  chat.style.transform = "none";
  chat.style.opacity = renderedOpacity;
  chat.style.transformOrigin = "";
  chat.style.willChange = "opacity";
  state.chatExpanded = false;
  chat.classList.add("is-collapsing");
  backdrop.classList.remove("is-visible");
  expandButton?.setAttribute("aria-expanded", "false");

  requestAnimationFrame(() => {
    preview.classList.add("is-preview-visible");
    chat.style.transition = "opacity var(--motion-chat-exit) var(--ease-out)";
    chat.style.opacity = "0";
  });

  state.chatTransitionCancel = afterTransition(chat, () => {
    if (state.chatExpanded) return;
    chat.classList.remove("is-expanded", "is-expanded-active", "is-collapsing");
    copyButton.hidden = true;
    closeButton.hidden = true;
    placeholder.replaceChildren();
    placeholder.classList.remove("is-visible");
    placeholder.hidden = true;
    backdrop.hidden = true;
    setChatPageLock(false);
    chat.style.transition = "";
    chat.style.transform = "";
    chat.style.transformOrigin = "";
    chat.style.opacity = "";
    chat.style.willChange = "";
    if (state.chatReturnFocusElement instanceof HTMLElement) {
      state.chatReturnFocusElement.focus({ preventScroll: true });
    } else {
      expandButton?.focus({ preventScroll: true });
    }
    const returnScrollPosition = state.chatReturnScrollPosition;
    if (returnScrollPosition) {
      restoreChatScrollPosition(returnScrollPosition);
      requestAnimationFrame(() => {
        restoreChatScrollPosition(returnScrollPosition);
      });
    }
    state.chatReturnFocusElement = null;
    state.chatReturnScrollPosition = null;
    state.chatTransitionCancel = null;
  }, { property: "opacity", fallback: 360 });
}

function messageUsesDocumentLayout(text) {
  const content = String(text || "");
  return (
    content.length > 180 ||
    /(^|\n)\s*(#{1,3}\s|[-*]\s|\d+\.\s|>\s)/.test(content) ||
    /\|.+\|/.test(content)
  );
}

function addMessage(role, text, options = {}) {
  const shouldSave = options.save !== false;
  const container = $("chatMessages");
  const node = document.createElement("div");
  node.className = `message ${role}`;
  if (options.reset) node.classList.add("reset-message");
  if (role === "agent" && !options.thinking && messageUsesDocumentLayout(text)) {
    node.classList.add("document-message");
  }
  node.setAttribute("aria-label", role === "user" ? "提问者消息" : "CFO Agent 回答");

  const avatar = document.createElement("img");
  avatar.className = "message-avatar";
  avatar.src = role === "user" ? chatAvatarAssets.user : chatAvatarAssets.agent;
  avatar.alt = role === "user" ? "提问者像素头像" : "CFO Agent 像素头像";
  avatar.width = 36;
  avatar.height = 36;
  avatar.loading = "lazy";
  avatar.decoding = "async";

  const bubble = document.createElement("div");
  bubble.className = "message-bubble";
  if (options.thinking) {
    node.classList.add("thinking-message");
    bubble.innerHTML = `<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${escapeHtml(text)}</span>`;
  } else {
    if (options.periodTag) {
      const chip = document.createElement("span");
      chip.className = "period-chip";
      chip.textContent = options.periodTag;
      bubble.appendChild(chip);
    }
    const body = document.createElement("div");
    body.className = "message-body";
    setMessageContent(body, role, text, options);
    bubble.appendChild(body);
  }
  node.append(avatar, bubble);
  container.appendChild(node);
  followChatToLatest();
  updateChatLatestButton();
  if (shouldSave && (role === "user" || role === "agent")) {
    state.chatHistory.push({
      role: role === "agent" ? "assistant" : "user",
      content: text,
    });
    state.chatHistory = state.chatHistory.slice(-12);
  }
  return node;
}

function setChatBusy(busy) {
  state.chatBusy = busy;
  const button = document.querySelector(".chat-send");
  const voiceButton = $("voiceRecordBtn");
  const captureButton = $("chatCaptureBtn");
  const clearButton = $("clearChatButton");
  const input = $("chatInput");
  if (button) {
    button.disabled = busy;
    const text = button.querySelector(".chat-send-text");
    if (text) text.textContent = busy ? button.dataset.labelBusy : button.dataset.labelIdle;
  }
  if (voiceButton) voiceButton.disabled = busy;
  if (captureButton) captureButton.disabled = busy;
  if (input) input.setAttribute("aria-busy", busy ? "true" : "false");
  if (clearButton) clearButton.disabled = busy;
  document.querySelectorAll(".quick-prompts button").forEach((node) => {
    node.disabled = busy;
  });
  document.querySelectorAll("[data-starter-card], [data-starter-reroll]").forEach((node) => {
    node.disabled = busy;
  });
  document.querySelectorAll("[data-card-followup]").forEach((node) => {
    node.disabled = busy;
  });
}

/* --------------------- 欢迎语对话框内快捷提问引导 --------------------- */

const STARTER_CARD_LIMIT = 3;

const STARTER_FAMILY_ICON = {
  forecast: "chart-line-up",
  whatif: "scissors",
  creep: "trend-up",
  review: "sparkle",
};

function hasConfiguredBudget() {
  const b = state.budgets || {};
  return Number(b.day) > 0 || Number(b.week) > 0 || Number(b.month) > 0;
}

function hasActiveChatConversation() {
  if (state.chatHistory.some((item) => item.role === "user")) return true;
  if (state.billDrafts.size > 0) return true;
  return Boolean(
    document.querySelector(
      "#chatMessages .message.user, #chatMessages .message.bill-card-message, #chatMessages .message.thinking-message",
    ),
  );
}

function starterShortPeriodLabel(period = state.period, offset = state.periodOffset) {
  if (period === "custom") return "这段时间";
  if (period === "all") return "一共";
  return naturalPeriodText(period, offset).chip;
}

function starterScopeBadgeText(period = state.period, offset = state.periodOffset) {
  if (period === "custom" && state.customRange) return customRangeLabel(state.customRange, { short: true });
  return naturalPeriodText(period, offset).chip;
}

function syncInitialWelcomeCopy(isEmptyLedger) {
  const welcomeNode = document.querySelector('#chatMessages [data-welcome-message="initial"]');
  if (!welcomeNode) return;
  const body = welcomeNode.querySelector(".message-body");
  if (!body) return;
  const owner = ownerName();
  const nextText = isEmptyLedger
    ? `${owner ? `${owner}，` : ""}账本还是空的，先记第一笔，或点下面试试看 👋`
    : `${owner ? `${owner}，` : ""}账本已经准备好了，你可以来咨询任何一笔消费，尽管来问吧🤗`;
  if (body.textContent.trim() !== nextText) {
    setMessageContent(body, "agent", nextText);
  }
}

function buildStarterOverflowPool(ctx, shortLabel, excludedIds) {
  const pool = [];
  const pushIfUnique = (item) => {
    if (!item || excludedIds.has(item.id) || pool.some((entry) => entry.id === item.id)) return;
    pool.push(item);
  };

  pushIfUnique({
    id: "starter_overview",
    icon: "list-bullets",
    title: `${shortLabel}钱都花哪了？`,
    hook: "按分类看清主要去向",
    question: `${ctx.when}的消费情况怎么样？帮我拆解一下钱主要花在哪几类？`,
    scoped: true,
  });
  pushIfUnique({
    id: "starter_largest",
    icon: "money-wavy",
    title: `${shortLabel}最贵的是哪几笔？`,
    hook: "快速拉出大额支出排行",
    question: `${ctx.when}最大的几笔支出是什么？`,
    scoped: true,
  });
  if (ctx.count >= 6) {
    pushIfUnique({
      id: "starter_rhythm",
      icon: "heartbeat",
      title: "消费作息健康吗？",
      hook: "从下单时段看生活节奏",
      question: `分析一下我${ctx.span}的消费习惯和作息时段，有没有熬夜或夜间消费偏多的情况？`,
      scoped: true,
    });
  }

  eligiblePrompts(ctx).forEach((item) => {
    const label = typeof item.label === "function" ? item.label(ctx) : item.label;
    const title = /[？?]$/.test(label) ? label : `${label}？`;
    pushIfUnique({
      id: `lib_${item.id}`,
      icon: STARTER_FAMILY_ICON[item.family] || "sparkle",
      title,
      hook: item.hook || "基于你的账本直接给出判断",
      question: item.question(ctx),
      scoped: item.scope !== "free",
    });
  });

  return pool;
}

function buildChatStarterModel() {
  const allAnalysis = analysisTransactions();
  const scopeBadge = starterScopeBadgeText();
  const anyBudget = hasConfiguredBudget();

  // Tier C：零账单新用户（3 枚：语音记一笔 + 调整/配置预算 + 开始记一笔）
  if (!allAnalysis.length) {
    const cards = [];
    if (!state.demo) {
      cards.push({
        id: "onboard_voice",
        kind: "action",
        action: "voice",
        accent: true,
        icon: "microphone",
        title: "语音记一笔",
        hook: "像聊天一样说「午饭花了 32」",
      });
    }
    cards.push({
      id: "onboard_budget",
      kind: "action",
      action: "budget",
      accent: Boolean(state.demo),
      icon: "sliders-horizontal",
      title: anyBudget ? "调整消费预算" : "配置消费预算",
      hook: anyBudget ? "查看或调整日、周、月预算" : "设置日、周、月预算额度",
    });
    if (!state.demo) {
      cards.push({
        id: "onboard_capture_full",
        kind: "action",
        action: "capture-full",
        icon: "plus-circle",
        title: "开始记一笔",
        hook: "展开记一笔，配置或上传账单",
      });
    } else {
      cards.push({
        id: "onboard_capabilities",
        kind: "question",
        icon: "sparkle",
        title: "你能帮我做什么？",
        hook: "看看支持哪些查账与分析",
        question: "作为我的私人 CFO，你都能帮我做哪些记账和财务分析？",
        scoped: false,
      });
    }
    return {
      tier: "empty-ledger",
      lead: "你可以先试试：",
      canReroll: false,
      cards,
    };
  }

  const scoped = scopedTransactions(state.period);

  // Tier B：当前周期还未记录到消费（3 枚：语音记一笔 + 调整预算 + 我是什么样的消费者）
  if (!scoped.length) {
    const ctx = promptContext(state.period);
    const cards = [];
    if (!state.demo) {
      cards.push({
        id: "empty_period_voice",
        kind: "action",
        action: "voice",
        accent: true,
        icon: "microphone",
        title: "语音记一笔",
        hook: "像聊天一样说「午饭花了 32」",
      });
    }
    cards.push({
      id: "empty_period_budget",
      kind: "action",
      action: "budget",
      accent: Boolean(state.demo),
      icon: "sliders-horizontal",
      title: ctx.inProgress && ctx.budget > 0 ? `调整${scopeBadge}预算` : (anyBudget ? "调整消费预算" : "配置消费预算"),
      hook: (ctx.inProgress && ctx.budget > 0) || anyBudget ? "查看或调整日、周、月预算" : "设置日、周、月预算额度",
    });
    cards.push({
      id: "empty_period_persona",
      kind: "question",
      icon: "sparkle",
      title: "我是什么样的消费者？",
      hook: "按历史账单，画张消费画像",
      question: "用三句话说说，从整本账单来看我是个什么样的消费者？",
      scoped: false,
    });
    return {
      tier: "empty-period",
      lead: `${scopeBadge}暂无消费，可以试试：`,
      canReroll: false,
      cards,
    };
  }

  // Tier A：常规有账态（精选 3 枚互补高价值提问，支持每批 3 枚换一批）
  const ctx = promptContext(state.period);
  const shortLabel = starterShortPeriodLabel();
  const prevScoped =
    ["week", "month", "year"].includes(state.period) && state.periodOffset === 0
      ? scopedTransactions(state.period, state.periodOffset - 1)
      : [];
  const prevLabel = state.period === "week" ? "上周" : state.period === "year" ? "去年" : "上月";

  const slot1 =
    ctx.inProgress && ctx.budget > 0
      ? ctx.spent >= ctx.budget
        ? {
            id: "starter_budget_over",
            kind: "question",
            icon: "warning-circle",
            title: `${shortLabel}超预算怎么收？`,
            hook: "看看剩下几天怎么收住",
            question: `${ctx.span}已经超预算了，目前预算使用率是多少？剩下几天怎么收住？`,
            scoped: true,
          }
        : {
            id: "starter_budget_pace",
            kind: "question",
            icon: "chart-line-up",
            title: `${shortLabel}预算还稳吗？`,
            hook: "算算每天还能花多少",
            question: `${ctx.span}预算使用率是多少？按现在节奏月底会超吗，每天还能花多少？`,
            scoped: true,
          }
      : {
          id: "starter_overview",
          kind: "question",
          icon: "list-bullets",
          title: `${shortLabel}钱都花哪了？`,
          hook: "按分类看清主要去向",
          question: `${ctx.when}的消费情况怎么样？帮我拆解一下钱主要花在哪几类？`,
          scoped: true,
        };

  const slot2 =
    prevScoped.length > 0
      ? {
          id: "starter_compare",
          kind: "question",
          icon: "arrows-left-right",
          title: `比${prevLabel}花多了吗？`,
          hook: "对比增减，揪出涨价项",
          question: `${ctx.span}和${prevLabel}比消费变化怎么样？哪几类变多了？`,
          scoped: true,
        }
      : {
          id: "starter_largest",
          kind: "question",
          icon: "money-wavy",
          title: `${shortLabel}最贵的是哪几笔？`,
          hook: "快速拉出大额支出排行",
          question: `${ctx.when}最大的几笔支出是什么？`,
          scoped: true,
        };

  const slot3 =
    ctx.topFlex && ctx.topFlexShare >= 0.18 && ctx.count >= 4
      ? {
          id: "starter_trim_flex",
          kind: "question",
          icon: "scissors",
          title: `${ctx.topFlex}怎么省？`,
          hook: "看看高频支出能省多少",
          question: `${ctx.span}在${ctx.topFlex}上花了不少，帮我看看明细，如果少花两成一年能省多少？`,
          scoped: true,
        }
      : ctx.count >= 6
        ? {
            id: "starter_rhythm",
            kind: "question",
            icon: "heartbeat",
            title: "消费作息健康吗？",
            hook: "从下单时段看生活节奏",
            question: `分析一下我${ctx.span}的消费习惯和作息时段，有没有熬夜或夜间消费偏多的情况？`,
            scoped: true,
          }
        : {
            id: "starter_best_buy",
            kind: "question",
            icon: "hand-heart",
            title: "哪笔花得最值？",
            hook: "简短复盘这几笔值不值",
            question: `回头看，${ctx.span}这几笔消费里哪笔花得最值，哪笔最可以不花？`,
            scoped: true,
          };

  const primaryCards = [slot1, slot2, slot3];
  const primaryIds = new Set(primaryCards.map((item) => item.id));
  const altPool = buildStarterOverflowPool(ctx, shortLabel, primaryIds);
  const allBatches = [primaryCards];
  for (let i = 0; i < altPool.length; i += STARTER_CARD_LIMIT) {
    const slice = altPool.slice(i, i + STARTER_CARD_LIMIT);
    if (slice.length < STARTER_CARD_LIMIT) {
      for (const fallback of primaryCards) {
        if (slice.length >= STARTER_CARD_LIMIT) break;
        if (!slice.some((item) => item.id === fallback.id)) slice.push(fallback);
      }
    }
    allBatches.push(slice.map((item) => ({ kind: "question", ...item })));
  }

  const batchIndex = allBatches.length ? ((state.starterBatchIndex % allBatches.length) + allBatches.length) % allBatches.length : 0;
  return {
    tier: "active",
    lead: "你可以这么问：",
    canReroll: allBatches.length > 1,
    cards: allBatches[batchIndex],
  };
}

function dismissChatStarterCards({ immediate = false } = {}) {
  const dock = $("chatStarterDock");
  if (!dock) return;
  const hostMessage = dock.closest(".message");
  const cleanup = () => {
    dock.remove();
    hostMessage?.classList.remove("has-starter-guide");
  };
  if (immediate || prefersReducedMotion()) {
    cleanup();
    return;
  }
  if (dock.classList.contains("is-exiting")) return;
  dock.classList.add("is-exiting");
  window.setTimeout(cleanup, 160);
}

function renderChatStarterCards({ animate = false } = {}) {
  const container = $("chatMessages");
  if (!container || !state.hasLoaded) return;
  if (hasActiveChatConversation()) {
    dismissChatStarterCards({ immediate: true });
    return;
  }

  const hostMessage = container.querySelector("[data-welcome-message]");
  const hostBubble = hostMessage?.querySelector(".message-bubble");
  if (!hostMessage || !hostBubble) return;

  const isEmptyLedger = analysisTransactions().length === 0;
  syncInitialWelcomeCopy(isEmptyLedger);

  const model = buildChatStarterModel();
  if (!model.cards.length) {
    dismissChatStarterCards({ immediate: true });
    return;
  }

  const existing = $("chatStarterDock");
  const dock = document.createElement("div");
  dock.id = "chatStarterDock";
  dock.className = `chat-starter-dock is-tier-${model.tier}${animate ? " is-entering" : ""}`;
  dock.setAttribute("role", "group");
  dock.setAttribute("aria-label", "你可以这么问");

  const rerollHtml = model.canReroll
    ? `<button class="chat-starter-reroll" type="button" data-starter-reroll aria-label="换一批问题" title="换一批"${state.chatBusy ? " disabled" : ""}>${ph("arrows-clockwise")}<span>换一批</span></button>`
    : "";

  const itemsHtml = model.cards
    .map((card, index) => {
      const attrs =
        card.kind === "action"
          ? `data-starter-action="${escapeHtml(card.action)}"`
          : `data-starter-question="${escapeHtml(card.question)}" data-starter-scoped="${card.scoped ? "1" : "0"}"`;
      const ariaLabel = card.kind === "action" ? `${card.title}，${card.hook}` : card.question;
      return `
        <button
          class="chat-starter-bubble${card.accent ? " is-accent" : ""}"
          type="button"
          data-starter-card="${escapeHtml(card.id)}"
          ${attrs}
          style="--starter-i:${index}"
          aria-label="${escapeHtml(ariaLabel)}"
          ${state.chatBusy ? "disabled" : ""}
        >
          <span class="chat-starter-bubble-icon" aria-hidden="true">${ph(card.icon || "sparkle")}</span>
          <strong class="chat-starter-bubble-title">${escapeHtml(card.title)}</strong>
          <span class="chat-starter-bubble-hook">${escapeHtml(card.hook)}</span>
          <span class="chat-starter-bubble-arrow" aria-hidden="true">${ph("caret-right")}</span>
        </button>
      `;
    })
    .join("");

  dock.innerHTML = `
    <div class="chat-starter-lead">
      <span class="chat-starter-lead-text">${escapeHtml(model.lead)}</span>
      ${rerollHtml}
    </div>
    <div class="chat-starter-bubbles" data-card-count="${model.cards.length}">
      ${itemsHtml}
    </div>
  `;

  hostMessage.classList.add("has-starter-guide");
  if (existing && hostBubble.contains(existing)) {
    existing.replaceWith(dock);
  } else {
    existing?.remove();
    hostBubble.appendChild(dock);
  }
  updateChatLatestButton();
}

function syncChatInputHeight(input = $("chatInput")) {
  if (!input) return;
  const row = $("chatInputRow");
  if (row) row.classList.toggle("has-text", Boolean(input.value.trim()));
  input.style.height = "";
  if (!input.value) return;
  const computed = window.getComputedStyle(input);
  const maxHeight = Number.parseFloat(computed.maxHeight) || 112;
  const minHeight = Number.parseFloat(computed.minHeight) || 0;
  const nextHeight = Math.min(maxHeight, Math.max(minHeight, input.scrollHeight));
  input.style.height = `${nextHeight}px`;
}

function clearChatSession() {
  if (state.chatBusy) return;
  if (state.voiceActive) cancelVoiceRecording();
  state.chatHistory = [];
  state.billDrafts.clear();
  state.starterBatchIndex = 0;
  $("chatMessages").innerHTML = "";
  const resetMessage = addMessage(
    "agent",
    "会话面板已清空，我们再来聊点什么呢。",
    { save: false, reset: true },
  );
  resetMessage.dataset.welcomeMessage = "reset";
  resetMessage.setAttribute("aria-label", "CFO Agent 会话状态提示");
  renderChatStarterCards({ animate: true });
  const chatInput = $("chatInput");
  chatInput.value = "";
  syncChatInputHeight(chatInput);
  updateChatLatestButton();
  chatInput.focus();
  showToast("会话已清空，随时可以继续提问");
}

/* --------------------- CFO 对话结构化金融卡片渲染 --------------------- */

function formatCardMetricHtml(metric) {
  if (!metric) return "--";
  if (metric.format === "currency") {
    return escapeHtml(formatMoney(metric.value));
  }
  if (metric.format === "count") {
    const unit = metric.unit ? `<span class="cfo-kpi-unit">${escapeHtml(metric.unit)}</span>` : "";
    return `${escapeHtml(String(metric.value ?? 0))}${unit}`;
  }
  return escapeHtml(String(metric.value ?? "--"));
}

function formatCardTxTime(isoValue) {
  if (!isoValue) return "";
  const parts = formatDraftTimeParts(isoValue);
  return [parts.dayLabel, parts.clock].filter(Boolean).join(" ");
}

function renderSpendingOverviewCardHtml(card) {
  const metrics = Array.isArray(card.metrics) ? card.metrics : [];
  const bars = Array.isArray(card.bars) ? card.bars : [];
  const budget = card.budget && card.budget.limit_cny > 0 ? card.budget : null;
  const maxBarAmount = Math.max(...bars.map((item) => Number(item.amount_cny) || 0), 0);

  const metricsHtml = metrics
    .map(
      (m) => `
        <div class="cfo-kpi-item is-tone-${escapeHtml(m.tone || "default")}">
          <span class="cfo-kpi-label">${escapeHtml(m.label || "")}</span>
          <strong class="cfo-kpi-value num">${formatCardMetricHtml(m)}</strong>
        </div>`,
    )
    .join("");

  const budgetHtml = budget
    ? (() => {
        const status = budget.status || "healthy";
        const ratio = clamp((Number(budget.usage_pct) || 0) / 100, 0, 1);
        const tailText =
          budget.remaining_cny < 0
            ? `超支 ${formatMoney(Math.abs(budget.remaining_cny))}`
            : `剩 ${formatMoney(budget.remaining_cny)}`;
        return `
          <div class="cfo-mini-budget is-${escapeHtml(status)}">
            <div class="cfo-mini-budget-row">
              <span>${escapeHtml(budget.label || "预算")} · <strong class="num">${escapeHtml(String(budget.usage_pct))}%</strong></span>
              <span class="num">${escapeHtml(tailText)}</span>
            </div>
            <div class="cfo-mini-budget-track" aria-hidden="true">
              <span class="cfo-mini-budget-fill" style="--ratio:${ratio.toFixed(4)}"></span>
            </div>
          </div>`;
      })()
    : "";

  const barsHtml = bars.length
    ? `<div class="cfo-bar-list">${bars
        .map((bar, idx) => {
          const isCategory = bar.kind === "category" && bar.id;
          const cat = isCategory ? categoryById(bar.id) : null;
          const barColor = isCategory ? categoryColor(bar.id) : "var(--jade-7)";
          const ratio = maxBarAmount > 0 ? clamp((Number(bar.amount_cny) || 0) / maxBarAmount, 0.04, 1) : 0;
          const countBadge = bar.count ? `<span class="cfo-bar-count num">${escapeHtml(String(bar.count))} 笔</span>` : "";
          const iconHtml = isCategory
            ? `<span class="cfo-bar-icon" style="--bar-color:${barColor}">${categoryIcon(cat?.icon_key)}</span>`
            : `<span class="cfo-bar-dot" style="--bar-color:${barColor}" aria-hidden="true"></span>`;
          const followup = bar.followup_question ? `data-card-followup="${escapeHtml(bar.followup_question)}"` : "disabled";
          return `
            <button class="cfo-bar-row" type="button" ${followup} style="--bar-color:${barColor};--bar-index:${idx}">
              <span class="cfo-bar-meta">
                <span class="cfo-bar-left">
                  ${iconHtml}
                  <span class="cfo-bar-name">${escapeHtml(bar.label || "未分类")}</span>
                  ${countBadge}
                </span>
                <span class="cfo-bar-right num">
                  <strong>${escapeHtml(formatMoney(bar.amount_cny))}</strong>
                  <span class="cfo-bar-share">${escapeHtml(String(bar.share_pct ?? 0))}%</span>
                </span>
              </span>
              <span class="cfo-bar-track" aria-hidden="true">
                <span class="cfo-bar-fill" style="--ratio:${ratio.toFixed(4)}"></span>
              </span>
            </button>`;
        })
        .join("")}</div>`
    : "";

  const footnoteHtml = card.footnote ? `<p class="cfo-card-foot">${escapeHtml(card.footnote)}</p>` : "";

  return `
    <section class="cfo-card cfo-card-overview" aria-label="${escapeHtml(card.title || "消费概况")}">
      <header class="cfo-card-head">
        <h3>${escapeHtml(card.title || "消费概况")}</h3>
        ${card.period_label ? `<span class="cfo-card-pill">${escapeHtml(card.period_label)}</span>` : ""}
      </header>
      <div class="cfo-kpi-grid" data-cols="${Math.min(Math.max(metrics.length, 1), 3)}">${metricsHtml}</div>
      ${budgetHtml}
      ${barsHtml}
      ${footnoteHtml}
    </section>`;
}

function renderBudgetPaceCardHtml(card) {
  if (!card.configured) {
    const action = card.action || {};
    return `
      <section class="cfo-card cfo-card-budget is-unconfigured" aria-label="${escapeHtml(card.title || "预算状态")}">
        <header class="cfo-card-head">
          <h3>${escapeHtml(card.title || "预算状态")}</h3>
          ${card.period_label ? `<span class="cfo-card-pill">${escapeHtml(card.period_label)}</span>` : ""}
        </header>
        <div class="cfo-budget-empty">
          <div class="cfo-budget-empty-copy">
            <span class="cfo-kpi-label">${escapeHtml(card.period_label || "本期")}已支出</span>
            <strong class="cfo-kpi-value num">${escapeHtml(formatMoney(card.spent_cny || 0))}</strong>
          </div>
          ${
            action.target
              ? `<button class="btn btn-primary btn-sm cfo-card-cta" type="button" data-open-modal="${escapeHtml(action.target)}">${ph("sliders-horizontal")}<span>${escapeHtml(action.label || "去设置预算")}</span></button>`
              : ""
          }
        </div>
        ${card.footnote ? `<p class="cfo-card-foot">${escapeHtml(card.footnote)}</p>` : ""}
      </section>`;
  }

  const status = card.status || "healthy";
  const statusLabel = { healthy: "节奏健康", warning: "接近上限", over: "已超预算" }[status] || "追踪中";
  const ratio = clamp((Number(card.usage_pct) || 0) / 100, 0, 1);
  const metrics = Array.isArray(card.metrics) ? card.metrics : [];
  const drivers = Array.isArray(card.drivers) ? card.drivers : [];

  const metricsHtml = metrics
    .map(
      (m) => `
        <div class="cfo-kpi-item is-tone-${escapeHtml(m.tone || "default")}">
          <span class="cfo-kpi-label">${escapeHtml(m.label || "")}</span>
          <strong class="cfo-kpi-value num">${formatCardMetricHtml(m)}</strong>
        </div>`,
    )
    .join("");

  const driversHtml = drivers.length
    ? `<div class="cfo-driver-row">
        <span class="cfo-driver-title">主要消耗</span>
        <div class="cfo-driver-chips">${drivers
          .map((d) => {
            const color = categoryColor(d.id);
            const followup = d.followup_question ? `data-card-followup="${escapeHtml(d.followup_question)}"` : "disabled";
            return `
              <button class="cfo-driver-chip" type="button" ${followup} style="--bar-color:${color}">
                <span class="cfo-bar-dot" style="--bar-color:${color}" aria-hidden="true"></span>
                <span>${escapeHtml(d.label)}</span>
                <strong class="num">${escapeHtml(formatMoney(d.amount_cny))}</strong>
              </button>`;
          })
          .join("")}</div>
      </div>`
    : "";

  return `
    <section class="cfo-card cfo-card-budget is-${escapeHtml(status)}" aria-label="${escapeHtml(card.title || "预算进度")}">
      <header class="cfo-card-head">
        <h3>${escapeHtml(card.title || "预算进度")}</h3>
        <span class="cfo-status-badge is-${escapeHtml(status)}">${escapeHtml(statusLabel)}</span>
      </header>
      <div class="cfo-budget-hero">
        <div class="cfo-budget-hero-nums">
          <strong class="cfo-budget-pct num">${escapeHtml(String(card.usage_pct ?? 0))}%</strong>
          <span class="cfo-budget-cap num">/ ${escapeHtml(formatMoney(card.limit_cny || 0))}</span>
        </div>
        <div class="cfo-budget-track" aria-hidden="true">
          <span class="cfo-budget-fill" style="--ratio:${ratio.toFixed(4)}"></span>
          <span class="cfo-budget-tick" title="80% 预警线"></span>
        </div>
      </div>
      <div class="cfo-kpi-grid" data-cols="${Math.min(Math.max(metrics.length, 1), 3)}">${metricsHtml}</div>
      ${driversHtml}
      ${card.footnote ? `<p class="cfo-card-foot">${escapeHtml(card.footnote)}</p>` : ""}
    </section>`;
}

function renderTransactionSpotlightCardHtml(card) {
  const summary = card.summary || {};
  const txs = Array.isArray(card.transactions) ? card.transactions : [];
  const summaryParts = [
    `合计 <strong class="num">${escapeHtml(formatMoney(summary.total_cny || 0))}</strong>`,
    `均价 <strong class="num">${escapeHtml(formatMoney(summary.avg_cny || 0))}</strong>`,
  ];
  if (summary.share_pct !== null && summary.share_pct !== undefined && summary.share_pct > 0) {
    summaryParts.push(`占本期 <strong class="num">${escapeHtml(String(summary.share_pct))}%</strong>`);
  }

  const rowsHtml = txs
    .map((tx) => {
      const cat = categoryById(tx.category);
      const color = categoryColor(tx.category);
      const uid = tx.transaction_uid || "";
      const timeText = formatCardTxTime(tx.paid_at);
      const subParts = [
        tx.thing && tx.thing !== tx.merchant ? tx.thing : tx.category_name,
        timeText,
      ].filter(Boolean);
      return `
        <button
          class="cfo-tx-row ${tx.is_top ? "is-top" : ""}"
          type="button"
          ${uid ? `data-open-tx-evidence="${escapeHtml(uid)}"` : "disabled"}
        >
          <span class="cfo-tx-icon" style="--category-color:${color}">${categoryIcon(cat?.icon_key)}</span>
          <span class="cfo-tx-copy">
            <span class="cfo-tx-title-line">
              <span class="cfo-tx-merchant">${escapeHtml(tx.merchant || "未识别商户")}</span>
              ${tx.is_top ? '<span class="cfo-tx-top-tag">最高</span>' : ""}
            </span>
            <span class="cfo-tx-sub">${escapeHtml(subParts.join(" · "))}</span>
          </span>
          <span class="cfo-tx-right">
            <strong class="cfo-tx-amount num">-${escapeHtml(formatMoney(tx.amount_cny || 0))}</strong>
            ${uid ? `<span class="cfo-tx-caret" aria-hidden="true">${ph("caret-right")}</span>` : ""}
          </span>
        </button>`;
    })
    .join("");

  return `
    <section class="cfo-card cfo-card-transactions" aria-label="${escapeHtml(card.title || "账单明细")}">
      <header class="cfo-card-head">
        <h3>${escapeHtml(card.title || "账单明细")}</h3>
        <span class="cfo-card-pill num">${escapeHtml(card.period_label && card.period_label.startsWith("Top ") ? card.period_label : `${summary.count || txs.length} 笔`)}</span>
      </header>
      <div class="cfo-tx-summary">${summaryParts.join('<span class="cfo-dot-sep" aria-hidden="true">·</span>')}</div>
      <div class="cfo-tx-list">${rowsHtml}</div>
      ${card.footnote ? `<p class="cfo-card-foot">${escapeHtml(card.footnote)}</p>` : ""}
    </section>`;
}

function renderPeriodComparisonCardHtml(card) {
  const trend = card.trend || "flat";
  const deltaPctText =
    card.delta_pct !== null && card.delta_pct !== undefined
      ? `${card.delta_pct > 0 ? "+" : ""}${card.delta_pct}%`
      : trend === "up"
        ? "新增支出"
        : trend === "down"
          ? "清零"
          : "持平";
  const trendIcon = trend === "up" ? ph("trend-up") : trend === "down" ? ph("trend-down") : "";
  const cur = card.current || {};
  const prev = card.previous || {};
  const movers = Array.isArray(card.movers) ? card.movers : [];

  const moversHtml = movers.length
    ? `<div class="cfo-cmp-list">
        <div class="cfo-cmp-legend">
          <span>变动最大分类</span>
          <span class="cfo-cmp-legend-keys">
            <i><b class="is-cur"></b>${escapeHtml(cur.label || "本期")}</i>
            <i><b class="is-prev"></b>${escapeHtml(prev.label || "上期")}</i>
          </span>
        </div>
        ${movers
          .map((m) => {
            const color = categoryColor(m.id);
            const delta = Number(m.delta_cny) || 0;
            const deltaTone = delta > 0.01 ? "up" : delta < -0.01 ? "down" : "flat";
            const deltaSign = delta > 0 ? "+" : delta < 0 ? "-" : "";
            const curRatio = clamp(Number(m.current_ratio) || 0, m.current_cny > 0 ? 0.04 : 0, 1);
            const prevRatio = clamp(Number(m.previous_ratio) || 0, m.previous_cny > 0 ? 0.04 : 0, 1);
            return `
              <div class="cfo-cmp-item" style="--bar-color:${color}">
                <div class="cfo-cmp-item-head">
                  <span class="cfo-cmp-name">
                    <span class="cfo-bar-dot" style="--bar-color:${color}" aria-hidden="true"></span>
                    <span>${escapeHtml(m.label || "未分类")}</span>
                  </span>
                  <span class="cfo-cmp-delta is-${deltaTone} num">${deltaSign}${escapeHtml(formatMoney(Math.abs(delta)))}</span>
                </div>
                <div class="cfo-cmp-bars">
                  <div class="cfo-cmp-bar-row">
                    <span class="cfo-cmp-track"><span class="cfo-cmp-fill is-cur" style="--ratio:${curRatio.toFixed(4)}"></span></span>
                    <span class="cfo-cmp-val num">${escapeHtml(formatMoney(m.current_cny || 0))}</span>
                  </div>
                  <div class="cfo-cmp-bar-row">
                    <span class="cfo-cmp-track"><span class="cfo-cmp-fill is-prev" style="--ratio:${prevRatio.toFixed(4)}"></span></span>
                    <span class="cfo-cmp-val is-prev num">${escapeHtml(formatMoney(m.previous_cny || 0))}</span>
                  </div>
                </div>
              </div>`;
          })
          .join("")}
      </div>`
    : "";

  return `
    <section class="cfo-card cfo-card-comparison" aria-label="${escapeHtml(card.title || "跨期对比")}">
      <header class="cfo-card-head">
        <h3>${escapeHtml(card.title || "跨期对比")}</h3>
        <span class="cfo-delta-badge is-${escapeHtml(trend)} num">${trendIcon}<span>${escapeHtml(deltaPctText)}</span></span>
      </header>
      <div class="cfo-cmp-hero">
        <div class="cfo-cmp-col is-current">
          <span class="cfo-kpi-label">${escapeHtml(cur.label || "本期")}</span>
          <strong class="cfo-kpi-value num">${escapeHtml(formatMoney(cur.total_cny || 0))}</strong>
          <small class="num">${escapeHtml(String(cur.count || 0))} 笔</small>
        </div>
        <div class="cfo-cmp-col is-previous">
          <span class="cfo-kpi-label">${escapeHtml(prev.label || "对比期")}</span>
          <strong class="cfo-kpi-value num">${escapeHtml(formatMoney(prev.total_cny || 0))}</strong>
          <small class="num">${escapeHtml(String(prev.count || 0))} 笔</small>
        </div>
      </div>
      ${moversHtml}
      ${card.footnote ? `<p class="cfo-card-foot">${escapeHtml(card.footnote)}</p>` : ""}
    </section>`;
}

function renderRhythmSignalsCardHtml(card) {
  const slots = Array.isArray(card.slots) ? card.slots : [];
  const signals = Array.isArray(card.signals) ? card.signals : [];
  const late = card.late_night || {};

  const slotsHtml = slots.length
    ? `<div class="cfo-slot-chart" style="--slot-count:${slots.length}">${slots
        .map((s) => {
          const ratio = clamp(Number(s.bar_ratio) || 0, s.count > 0 ? 0.12 : 0.04, 1);
          const isLateActive = Boolean(s.is_late && s.count > 0);
          return `
            <div class="cfo-slot-col ${isLateActive ? "is-late" : ""} ${s.count === 0 ? "is-empty" : ""}">
              <span class="cfo-slot-count num">${escapeHtml(String(s.count || 0))}笔</span>
              <span class="cfo-slot-bar-wrap" aria-hidden="true">
                <span class="cfo-slot-bar" style="--ratio:${ratio.toFixed(4)}"></span>
              </span>
              <span class="cfo-slot-label">${escapeHtml(s.short_label || "")}</span>
              <span class="cfo-slot-amt num">${s.amount_cny > 0 ? escapeHtml(formatMoneyShort(s.amount_cny)) : "--"}</span>
            </div>`;
        })
        .join("")}</div>`
    : "";

  const lateBanner =
    late.count > 0
      ? `<div class="cfo-rhythm-callout">
          <span class="cfo-rhythm-dot" aria-hidden="true"></span>
          <span>夜间餐饮/饮品 <strong class="num">${escapeHtml(String(late.count))} 笔</strong>（<strong class="num">${escapeHtml(formatMoney(late.amount_cny || 0))}</strong>，占饮食 <span class="num">${escapeHtml(String(late.share_pct || 0))}%</span>）</span>
        </div>`
      : "";

  const signalsHtml = signals.length
    ? `<div class="cfo-signal-tags">${signals
        .map(
          (sig) =>
            `<span class="cfo-signal-tag">${escapeHtml(sig.label)} <strong class="num">${escapeHtml(String(sig.count))} 笔</strong></span>`,
        )
        .join("")}</div>`
    : "";

  return `
    <section class="cfo-card cfo-card-rhythm" aria-label="${escapeHtml(card.title || "消费节奏")}">
      <header class="cfo-card-head">
        <h3>${escapeHtml(card.title || "消费时段与节奏")}</h3>
        ${card.period_label ? `<span class="cfo-card-pill">${escapeHtml(card.period_label)}</span>` : ""}
      </header>
      ${slotsHtml}
      ${lateBanner}
      ${signalsHtml}
      ${card.footnote ? `<p class="cfo-card-foot">${escapeHtml(card.footnote)}</p>` : ""}
    </section>`;
}

function renderCfoCardHtml(card) {
  if (!card || typeof card !== "object") return "";
  switch (card.type) {
    case "spending_overview":
      return renderSpendingOverviewCardHtml(card);
    case "budget_pace":
      return renderBudgetPaceCardHtml(card);
    case "transaction_spotlight":
      return renderTransactionSpotlightCardHtml(card);
    case "period_comparison":
      return renderPeriodComparisonCardHtml(card);
    case "rhythm_signals":
      return renderRhythmSignalsCardHtml(card);
    default:
      return "";
  }
}

function mountCfoCards(messageNode, cards) {
  const validHtml = (cards || []).map(renderCfoCardHtml).filter(Boolean);
  if (!validHtml.length) return false;
  const bubble = messageNode.querySelector(".message-bubble");
  if (!bubble) return false;

  messageNode.classList.add("has-cfo-cards");
  bubble.hidden = false;
  const cardStack = document.createElement("div");
  cardStack.className = "cfo-card-stack";
  cardStack.innerHTML = validHtml.join("");
  bubble.appendChild(cardStack);
  return true;
}

async function askCfoAgent(question, history, { scoped = true, voiceEntry = false } = {}) {
  // 不跟随顶栏时段时按「全部」发：服务端注入的就是整本账的汇总，
  // 时间范围完全交给问题文字，模型不会再被一个没人要求的「本周」带偏。
  const period = scoped ? state.period : "all";
  const isHistoricalNatural =
    scoped && ["week", "month", "year"].includes(period) && state.periodOffset < 0;
  const requestPeriod = isHistoricalNatural ? "custom" : period;
  let rangePayload = {};
  if (period === "custom" && state.customRange) {
    rangePayload = {
      start_date: dateKey(state.customRange.start),
      end_date: dateKey(state.customRange.end),
    };
  } else if (isHistoricalNatural) {
    const bounds = activePeriodBounds(period, state.periodOffset);
    const info = naturalPeriodText(period, state.periodOffset);
    if (bounds) {
      rangePayload = {
        start_date: dateKey(bounds.start),
        end_date: dateKey(addDays(bounds.end, -1)),
        period_label: info.serverLabel,
      };
    }
  }
  const response = await fetch("./api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: question,
      period: requestPeriod,
      ...rangePayload,
      history,
      budgets: state.budgets,
      voice_entry: voiceEntry,
    }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.answer || `请求失败：HTTP ${response.status}`);
  const drafts = Array.isArray(data.drafts) ? data.drafts : [];
  const cards = Array.isArray(data.cards) ? data.cards : [];
  return {
    answer: String(data.answer || "").trim(),
    drafts,
    cards,
  };
}

/*
 * scoped=false 的提问不吃顶栏时段：问题文字自己说了要问哪一段（或者压根不限时段），
 * 再给气泡贴一个「本周」既没依据也会误导——上面那句话和下面那段回答会对不上。
 */
async function submitQuestion(question, { scoped = true, voiceEntry = false } = {}) {
  if (state.chatBusy) return;
  dismissChatStarterCards({ immediate: true });
  setChatBusy(true);
  const priorHistory = [...state.chatHistory];
  const tagOptions = voiceEntry ? { periodTag: "语音" } : (scoped ? { periodTag: periodLabel(state.period) } : {});
  addMessage("user", question, tagOptions);
  const thinkingNode = addMessage(
    "agent",
    voiceEntry ? "正在整理账单草稿" : "正在读取账本并生成回答",
    { save: false, thinking: true },
  );
  let renderedCards = false;
  try {
    const { answer, drafts, cards } = await askCfoAgent(question, priorHistory, { scoped, voiceEntry });
    if (drafts.length && !answer && !cards.length) {
      mountBillDraftNode(thinkingNode, drafts[0]);
      for (const extraDraft of drafts.slice(1)) {
        addBillDraftMessage(extraDraft);
      }
      const summaryLine = drafts
        .map((d) => `${d.merchant || d.thing || "账单"} ${d.amount ? formatMoney(d.amount) : "待补金额"}`)
        .join("、");
      state.chatHistory.push({ role: "assistant", content: `[已生成待确认账单草稿：${summaryLine}]` });
      state.chatHistory = state.chatHistory.slice(-12);
    } else {
      const displayAnswer = answer || (cards.length ? "" : "模型没有返回可展示的内容，请再问一次。");
      thinkingNode.classList.remove("thinking-message");
      thinkingNode.classList.toggle("document-message", messageUsesDocumentLayout(displayAnswer));
      const bubble = thinkingNode.querySelector(".message-bubble");
      bubble.hidden = false;
      bubble.innerHTML = "";
      if (displayAnswer) {
        const body = document.createElement("div");
        body.className = "message-body";
        bubble.appendChild(body);
        setMessageContent(body, "agent", displayAnswer, { split: true });
      }
      if (cards.length) {
        renderedCards = mountCfoCards(thinkingNode, cards);
      }
      const historySummary =
        displayAnswer ||
        cards.map((c) => `[${c.title || "财务卡片"}]`).join(" ");
      if (historySummary) {
        state.chatHistory.push({ role: "assistant", content: historySummary });
        state.chatHistory = state.chatHistory.slice(-12);
      }
      for (const draft of drafts) {
        addBillDraftMessage(draft);
      }
    }
  } catch (error) {
    const fallback = `没能拿到回答：${error.message}`;
    thinkingNode.classList.remove("thinking-message");
    thinkingNode.classList.remove("document-message");
    thinkingNode.classList.add("error-message");
    const bubble = thinkingNode.querySelector(".message-bubble");
    bubble.innerHTML = "";
    const body = document.createElement("div");
    body.className = "message-body";
    bubble.appendChild(body);
    setMessageContent(body, "agent", fallback);
    state.chatHistory.push({ role: "assistant", content: fallback });
    state.chatHistory = state.chatHistory.slice(-12);
  } finally {
    setChatBusy(false);
    if (renderedCards) {
      const list = $("chatMessages");
      if (list) {
        requestAnimationFrame(() => {
          list.scrollTop = Math.max(0, thinkingNode.offsetTop - 12);
          updateChatLatestButton();
        });
      }
    } else {
      followChatToLatest();
      updateChatLatestButton();
    }
  }
}

/* --------------------- 语音输入（16kHz WAV + 离线识别）与账单确认卡片 --------------------- */

function toMinuteLocalInputValue(value) {
  const full = toLocalInputValue(value);
  return full ? full.slice(0, 16) : "";
}

function formatDraftTimeParts(isoValue) {
  const stamp = toMinuteLocalInputValue(isoValue);
  if (!stamp) return { dayLabel: "时间待定", clock: "" };
  const [dayPart, clockPart] = stamp.split("T");
  const nowStamp = toMinuteLocalInputValue(new Date().toISOString());
  const todayPart = nowStamp ? nowStamp.split("T")[0] : "";
  if (dayPart === todayPart) return { dayLabel: "今日", clock: clockPart };
  const yesterday = new Date(Date.now() - 86400000);
  const yPart = toMinuteLocalInputValue(yesterday.toISOString()).split("T")[0];
  if (dayPart === yPart) return { dayLabel: "昨日", clock: clockPart };
  return { dayLabel: dayPart.slice(5), clock: clockPart };
}

function formatDraftTimeHtml(isoValue) {
  const { dayLabel, clock } = formatDraftTimeParts(isoValue);
  if (!clock) return `<span class="bill-meta-day" data-draft-hero-day>${escapeHtml(dayLabel)}</span>`;
  const dayIsNumeric = /^\d/.test(dayLabel);
  return `<span class="bill-meta-time-group"><span class="bill-meta-day${dayIsNumeric ? " is-numeric" : ""}" data-draft-hero-day>${escapeHtml(dayLabel)}</span><time class="bill-meta-clock" data-draft-hero-clock>${escapeHtml(clock)}</time></span>`;
}

function formatDraftAmountFigure(amount, direction) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return "补填金额";
  const digits = formatMoney(num).replace(/^[¥￥]/, "");
  return `${direction === "inflow" ? "+" : "−"}¥${digits}`;
}

function formatDraftAmountHtml(amount, direction) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return '<span class="bill-amount-empty">补填金额</span>';
  const digits = formatMoney(num).replace(/^[¥￥]/, "");
  const sign = direction === "inflow" ? "+" : "−";
  return `<span class="bill-currency" aria-hidden="true"><span class="bill-sign">${sign}</span>¥</span><span class="bill-digits">${escapeHtml(digits)}</span>`;
}

function sortedDraftCategories(currentId) {
  return state.categories
    .filter((item) => item.is_enabled || item.id === currentId)
    .slice()
    .sort((a, b) => {
      if ((a.id === "uncategorized") !== (b.id === "uncategorized")) return a.id === "uncategorized" ? 1 : -1;
      if (a.is_primary !== b.is_primary) return a.is_primary ? -1 : 1;
      if (a.is_primary && b.is_primary) return a.primary_order - b.primary_order;
      return (b.transaction_count || 0) - (a.transaction_count || 0);
    });
}

function createDraftState(raw) {
  const draftId = String(raw.draft_id || `draft_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  const amountNum = Number(raw.amount);
  const hasAmount = Number.isFinite(amountNum) && amountNum > 0;
  const record = {
    draftId,
    source: raw.source === "chat_manual" ? "chat_manual" : "voice_chat",
    raw_text: String(raw.raw_text || ""),
    amount: hasAmount ? String(amountNum) : "",
    direction: raw.direction === "inflow" ? "inflow" : "outflow",
    merchant: String(raw.merchant || ""),
    thing: String(raw.thing || ""),
    category: String(raw.category || "uncategorized"),
    paid_at: toMinuteLocalInputValue(raw.paid_at) || toMinuteLocalInputValue(new Date().toISOString()),
    payment_app: raw.payment_app && raw.payment_app in paymentAppNames ? raw.payment_app : "",
    editing: !hasAmount,
    categoryOpen: false,
    status: "pending", // pending | confirmed | cancelled | deleted
    saving: false,
    error: "",
    confirmedUid: "",
    demoPreview: false,
  };
  state.billDrafts.set(draftId, record);
  return record;
}

function billDraftHeroInnerHtml(draft) {
  const cat = categoryById(draft.category);
  const catColor = categoryColor(draft.category);
  const catName = categoryLabel(draft.category);
  const titleMain = draft.merchant.trim() || draft.thing.trim() || "未命名消费";
  const titleThing = draft.thing.trim() && draft.thing.trim() !== titleMain ? draft.thing.trim() : "";
  const amountNum = Number(draft.amount);
  const hasAmount = Number.isFinite(amountNum) && amountNum > 0;
  const inflow = draft.direction === "inflow";
  const appLabel = draft.payment_app ? paymentLabel(draft.payment_app) : "";

  return `
    <div class="bill-card-identity">
      <button
        type="button"
        class="bill-cat-emblem"
        style="--category-color:${catColor}"
        data-draft-focus-field="category"
        data-draft-id="${escapeHtml(draft.draftId)}"
        aria-label="修改分类（当前：${escapeHtml(catName)}）"
        title="点击切换分类"
      >
        ${categoryIcon(cat?.icon_key)}
      </button>
      <div class="bill-card-copy">
        <button
          type="button"
          class="bill-card-title-btn"
          data-draft-focus-field="merchant"
          data-draft-id="${escapeHtml(draft.draftId)}"
          title="点击微调商户或内容"
        >
          <span class="bill-card-title-main" data-draft-hero-merchant>${escapeHtml(titleMain)}</span>
          <span class="bill-title-sep" data-draft-hero-thing-sep aria-hidden="true"${titleThing ? "" : " hidden"}>·</span>
          <span class="bill-card-title-thing" data-draft-hero-thing${titleThing ? "" : " hidden"}>${escapeHtml(titleThing)}</span>
        </button>
        <div class="bill-card-sub">
          <span data-draft-hero-cat>${escapeHtml(catName)}</span>
          <span class="bill-meta-sep" aria-hidden="true">·</span>
          <span data-draft-hero-time>${formatDraftTimeHtml(draft.paid_at)}</span>
          <span class="bill-meta-sep" data-draft-hero-app-sep aria-hidden="true"${appLabel ? "" : " hidden"}>·</span>
          <span data-draft-hero-app${appLabel ? "" : " hidden"}>${escapeHtml(appLabel)}</span>
        </div>
      </div>
    </div>
    <button
      type="button"
      class="bill-amount-btn${inflow ? " is-inflow" : ""}${hasAmount ? "" : " is-missing"}"
      data-draft-focus-field="amount"
      data-draft-id="${escapeHtml(draft.draftId)}"
      data-draft-hero-amount
      aria-label="金额 ${escapeHtml(formatDraftAmountFigure(draft.amount, draft.direction))}，点击修改"
      title="点击修改金额"
    >
      ${formatDraftAmountHtml(draft.amount, draft.direction)}
    </button>
  `;
}

function renderBillDraftHtml(draft) {
  const cat = categoryById(draft.category);
  const catColor = categoryColor(draft.category);
  const catName = categoryLabel(draft.category);
  const inflow = draft.direction === "inflow";

  if (draft.status === "cancelled") {
    const summaryName = draft.merchant.trim() || draft.thing.trim() || catName;
    const fig = Number(draft.amount) > 0 ? ` · ${formatDraftAmountFigure(draft.amount, draft.direction)}` : "";
    return `
      <div class="bill-draft-card is-cancelled" data-bill-card="${escapeHtml(draft.draftId)}">
        <div class="bill-cancelled-row">
          <span class="bill-cancelled-text">已取消待入账草稿：${escapeHtml(summaryName)}${escapeHtml(fig)}</span>
          <button type="button" class="bill-undo-btn" data-draft-undo="${escapeHtml(draft.draftId)}">恢复</button>
        </div>
      </div>
    `;
  }

  if (draft.status === "deleted") {
    const summaryName = draft.merchant.trim() || draft.thing.trim() || catName;
    return `
      <div class="bill-draft-card is-cancelled" data-bill-card="${escapeHtml(draft.draftId)}">
        <div class="bill-cancelled-row">
          <span class="bill-cancelled-text">这笔交易已从账本删除（${escapeHtml(summaryName)}）</span>
        </div>
      </div>
    `;
  }

  if (draft.status === "confirmed") {
    const titleMain = draft.merchant.trim() || draft.thing.trim() || catName;
    const tagLabel = draft.demoPreview ? "已预览" : "已入账";
    return `
      <div
        class="bill-draft-card is-confirmed"
        data-bill-card="${escapeHtml(draft.draftId)}"
        ${draft.confirmedUid ? `data-settled-uid="${escapeHtml(draft.confirmedUid)}"` : ""}
      >
        <div class="bill-settled-row">
          <span class="bill-settled-icon" style="--category-color:${catColor}">
            ${categoryIcon(cat?.icon_key)}
          </span>
          <div class="bill-settled-main">
            <div class="bill-settled-title">
              <span class="bill-settled-merchant">${escapeHtml(titleMain)}</span>
              <span class="bill-settled-tag">${ph("check")}${escapeHtml(tagLabel)}</span>
            </div>
            <div class="bill-settled-meta">
              <span>${escapeHtml(catName)}</span>
              <span class="bill-meta-sep" aria-hidden="true">·</span>
              ${formatDraftTimeHtml(draft.paid_at)}
            </div>
          </div>
          <div class="bill-settled-tail">
            <span class="bill-settled-amount${inflow ? " is-inflow" : ""}">
              ${formatDraftAmountHtml(draft.amount, draft.direction)}
            </span>
            ${
              !draft.demoPreview && draft.confirmedUid
                ? `<button type="button" class="bill-settled-open" data-open-tx-evidence="${escapeHtml(draft.confirmedUid)}" aria-label="查看或修改这笔已入账交易"><span>详情</span>${ph("caret-right")}</button>`
                : ""
            }
          </div>
        </div>
      </div>
    `;
  }

  const idPrefix = `draftField_${draft.draftId}`;
  const categories = sortedDraftCategories(draft.category);
  return `
    <div class="bill-draft-card${draft.editing ? " is-editing" : ""}" data-bill-card="${escapeHtml(draft.draftId)}">
      <div class="bill-card-head">
        <span class="bill-status-badge">
          <i class="bill-status-dot" aria-hidden="true"></i>
          <span>待确认入账</span>
        </span>
        <button type="button" class="bill-dismiss-btn" data-draft-cancel="${escapeHtml(draft.draftId)}" ${draft.saving ? "disabled" : ""}>
          取消
        </button>
      </div>

      <div class="bill-card-hero" data-draft-hero>
        ${billDraftHeroInnerHtml(draft)}
      </div>

      <div class="bill-card-editor"${draft.editing ? "" : " hidden"}>
        <div class="bill-editor-grid">
          <div class="bill-field">
            <label class="bill-field-label" for="${escapeHtml(idPrefix)}_amount">金额与收支</label>
            <div class="bill-control-box bill-amount-row">
              <span class="bill-amount-prefix${inflow ? " is-inflow" : ""}" data-draft-prefix>${inflow ? "+¥" : "−¥"}</span>
              <input
                id="${escapeHtml(idPrefix)}_amount"
                class="is-numeric"
                type="number"
                step="0.01"
                min="0.01"
                inputmode="decimal"
                placeholder="0.00"
                data-draft-input="amount"
                data-draft-id="${escapeHtml(draft.draftId)}"
                value="${escapeHtml(draft.amount)}"
              />
              <div class="bill-dir-switch" role="group" aria-label="收支方向">
                <button
                  type="button"
                  class="bill-dir-btn${!inflow ? " is-active" : ""}"
                  data-draft-dir="outflow"
                  data-draft-id="${escapeHtml(draft.draftId)}"
                  aria-pressed="${!inflow}"
                >
                  支出
                </button>
                <button
                  type="button"
                  class="bill-dir-btn${inflow ? " is-active" : ""}"
                  data-draft-dir="inflow"
                  data-draft-id="${escapeHtml(draft.draftId)}"
                  aria-pressed="${inflow}"
                >
                  收入
                </button>
              </div>
            </div>
          </div>

          <div class="bill-field">
            <span class="bill-field-label">分类</span>
            <button
              type="button"
              class="bill-cat-trigger"
              data-draft-cat-toggle="${escapeHtml(draft.draftId)}"
              aria-expanded="${draft.categoryOpen}"
            >
              <span class="bill-cat-trigger-main">
                <i class="bill-cat-trigger-dot" style="--category-color:${catColor}">${categoryIcon(cat?.icon_key)}</i>
                <span class="bill-cat-trigger-name">${escapeHtml(catName)}</span>
              </span>
              ${ph("caret-down", "bill-cat-trigger-caret")}
            </button>
          </div>

          <div class="bill-field is-span-2"${draft.categoryOpen ? "" : " hidden"}>
            <div class="bill-cat-drawer">
              <div class="bill-cat-grid">
                ${categories
                  .map(
                    (item) => `
                  <button
                    type="button"
                    class="bill-cat-option${item.id === draft.category ? " is-selected" : ""}"
                    style="--category-color:${categoryColor(item.id)}"
                    data-draft-cat-pick="${escapeHtml(item.id)}"
                    data-draft-id="${escapeHtml(draft.draftId)}"
                  >
                    <span class="bill-cat-option-icon">${categoryIcon(item.icon_key)}</span>
                    <span class="bill-cat-option-label">${escapeHtml(item.display_name)}</span>
                  </button>
                `,
                  )
                  .join("")}
              </div>
            </div>
          </div>

          <div class="bill-field">
            <label class="bill-field-label" for="${escapeHtml(idPrefix)}_merchant">商户</label>
            <div class="bill-control-box">
              <input
                id="${escapeHtml(idPrefix)}_merchant"
                type="text"
                maxlength="60"
                placeholder="例如：肯德基"
                data-draft-input="merchant"
                data-draft-id="${escapeHtml(draft.draftId)}"
                value="${escapeHtml(draft.merchant)}"
              />
            </div>
          </div>

          <div class="bill-field">
            <label class="bill-field-label" for="${escapeHtml(idPrefix)}_thing">消费内容</label>
            <div class="bill-control-box">
              <input
                id="${escapeHtml(idPrefix)}_thing"
                type="text"
                maxlength="40"
                placeholder="例如：工作餐"
                data-draft-input="thing"
                data-draft-id="${escapeHtml(draft.draftId)}"
                value="${escapeHtml(draft.thing)}"
              />
            </div>
          </div>

          <div class="bill-field">
            <label class="bill-field-label" for="${escapeHtml(idPrefix)}_paid_at">时间</label>
            <div class="bill-control-box">
              <input
                id="${escapeHtml(idPrefix)}_paid_at"
                type="datetime-local"
                data-draft-input="paid_at"
                data-draft-id="${escapeHtml(draft.draftId)}"
                value="${escapeHtml(draft.paid_at)}"
              />
            </div>
          </div>

          <div class="bill-field">
            <label class="bill-field-label" for="${escapeHtml(idPrefix)}_payment_app">渠道</label>
            <div class="bill-control-box is-select">
              <select
                id="${escapeHtml(idPrefix)}_payment_app"
                data-draft-input="payment_app"
                data-draft-id="${escapeHtml(draft.draftId)}"
              >
                <option value=""${!draft.payment_app ? " selected" : ""}>未指定</option>
                ${Object.entries(paymentAppNames)
                  .map(
                    ([val, label]) =>
                      `<option value="${escapeHtml(val)}"${val === draft.payment_app ? " selected" : ""}>${escapeHtml(label)}</option>`,
                  )
                  .join("")}
              </select>
              ${ph("caret-down", "bill-control-icon")}
            </div>
          </div>
        </div>
      </div>

      <p class="bill-card-error" data-draft-error role="alert"${draft.error ? "" : " hidden"}>${escapeHtml(draft.error)}</p>

      <div class="bill-card-actions">
        <button
          type="button"
          class="btn btn-quiet btn-sm bill-edit-toggle"
          data-draft-toggle-edit="${escapeHtml(draft.draftId)}"
          ${draft.saving ? "disabled" : ""}
        >
          ${ph("pencil-simple")}
          <span>${draft.editing ? "收起" : "微调"}</span>
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm bill-confirm-btn"
          data-draft-confirm="${escapeHtml(draft.draftId)}"
          ${draft.saving ? "disabled" : ""}
        >
          ${ph("check")}
          <span>${draft.saving ? "入账中…" : "确认入账"}</span>
        </button>
      </div>
    </div>
  `;
}

function ensureDraftCardVisible(host) {
  const scroller = $("chatMessages");
  const msgNode = host?.closest(".message");
  if (!scroller || !msgNode) return;
  const scrollerRect = scroller.getBoundingClientRect();
  const msgRect = msgNode.getBoundingClientRect();
  const overflowBottom = msgRect.bottom - scrollerRect.bottom + 20;
  if (overflowBottom > 0) {
    scroller.scrollBy({
      top: overflowBottom,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
    window.setTimeout(updateChatLatestButton, 340);
  }
}

function mountBillDraftNode(messageNode, rawDraft) {
  const draft = createDraftState(rawDraft);
  messageNode.classList.remove("thinking-message", "document-message");
  messageNode.classList.add("bill-card-message");
  messageNode.setAttribute("aria-label", "待确认账单卡片");
  const oldBubble = messageNode.querySelector(".message-bubble, [data-bill-host]");
  const host = document.createElement("div");
  host.dataset.billHost = draft.draftId;
  host.classList.toggle("is-editing", Boolean(draft.editing));
  host.innerHTML = renderBillDraftHtml(draft);
  if (oldBubble) oldBubble.replaceWith(host);
  else messageNode.appendChild(host);
  requestAnimationFrame(() => {
    if (draft.editing) {
      host.querySelector('[data-draft-input="amount"]')?.focus({ preventScroll: true });
    }
    ensureDraftCardVisible(host);
  });
  return draft;
}

function addBillDraftMessage(rawDraft) {
  dismissChatStarterCards({ immediate: true });
  const placeholder = addMessage("agent", "正在准备账单卡片", { save: false, thinking: true });
  const draft = mountBillDraftNode(placeholder, rawDraft);
  followChatToLatest();
  updateChatLatestButton();
  return draft;
}

function rerenderBillDraftCard(draftId, { focusField = "", scrollIntoView = false } = {}) {
  const draft = state.billDrafts.get(draftId);
  const host = $("chatMessages")?.querySelector(`[data-bill-host="${CSS.escape(draftId)}"]`);
  if (!draft || !host) return;
  host.classList.toggle("is-editing", Boolean(draft.editing && draft.status === "pending"));
  host.innerHTML = renderBillDraftHtml(draft);
  requestAnimationFrame(() => {
    if (focusField) {
      const input = host.querySelector(`[data-draft-input="${CSS.escape(focusField)}"]`);
      if (input) {
        input.focus({ preventScroll: true });
        input.select?.();
      }
    }
    if (scrollIntoView || draft.editing) {
      ensureDraftCardVisible(host);
    }
  });
}

function syncDraftHeroPreview(draftId) {
  const draft = state.billDrafts.get(draftId);
  const host = $("chatMessages")?.querySelector(`[data-bill-host="${CSS.escape(draftId)}"]`);
  if (!draft || !host) return;
  const titleMain = draft.merchant.trim() || draft.thing.trim() || "未命名消费";
  const titleThing = draft.thing.trim() && draft.thing.trim() !== titleMain ? draft.thing.trim() : "";
  const appLabel = draft.payment_app ? paymentLabel(draft.payment_app) : "";
  const amountNum = Number(draft.amount);
  const hasAmount = Number.isFinite(amountNum) && amountNum > 0;
  const inflow = draft.direction === "inflow";

  const merchantEl = host.querySelector("[data-draft-hero-merchant]");
  if (merchantEl) merchantEl.textContent = titleMain;
  const thingSepEl = host.querySelector("[data-draft-hero-thing-sep]");
  if (thingSepEl) thingSepEl.hidden = !titleThing;
  const thingEl = host.querySelector("[data-draft-hero-thing]");
  if (thingEl) {
    thingEl.textContent = titleThing;
    thingEl.hidden = !titleThing;
  }
  const timeEl = host.querySelector("[data-draft-hero-time]");
  if (timeEl) timeEl.innerHTML = formatDraftTimeHtml(draft.paid_at);
  const appEl = host.querySelector("[data-draft-hero-app]");
  const appSep = host.querySelector("[data-draft-hero-app-sep]");
  if (appEl) {
    appEl.textContent = appLabel;
    appEl.hidden = !appLabel;
  }
  if (appSep) appSep.hidden = !appLabel;

  const amountBtn = host.querySelector("[data-draft-hero-amount]");
  if (amountBtn) {
    amountBtn.innerHTML = formatDraftAmountHtml(draft.amount, draft.direction);
    amountBtn.setAttribute(
      "aria-label",
      `金额 ${formatDraftAmountFigure(draft.amount, draft.direction)}，点击修改`,
    );
    amountBtn.classList.toggle("is-inflow", inflow);
    amountBtn.classList.toggle("is-missing", !hasAmount);
  }
  const errEl = host.querySelector("[data-draft-error]");
  if (errEl && draft.error) {
    draft.error = "";
    errEl.hidden = true;
  }
}

function syncSettledBillCards() {
  for (const draft of state.billDrafts.values()) {
    if (draft.status !== "confirmed" || !draft.confirmedUid || draft.demoPreview) continue;
    const match = state.transactions.find((tx) => tx.transaction_uid === draft.confirmedUid);
    if (!match) {
      draft.status = "deleted";
      rerenderBillDraftCard(draft.draftId);
      continue;
    }
    draft.amount = String(match.amount ?? draft.amount);
    draft.direction = match.direction === "inflow" ? "inflow" : "outflow";
    draft.merchant = String(match.merchant || "");
    draft.thing = String(match.thing || "");
    draft.category = String(match.category || "uncategorized");
    draft.paid_at = toMinuteLocalInputValue(match.paid_at) || draft.paid_at;
    draft.payment_app = match.payment_app || "";
    rerenderBillDraftCard(draft.draftId);
  }
}

async function appendPostEntryComment(tx) {
  const thinking = addMessage("agent", "正在核对最新账本节奏", { save: false, thinking: true });
  try {
    const response = await fetch("./api/transaction-comment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transaction: tx, budgets: state.budgets }),
    });
    const payload = await response.json();
    const comment = String(payload.comment || "").trim();
    if (!response.ok || !payload.ok || !comment) {
      thinking.remove();
      return;
    }
    thinking.classList.remove("thinking-message");
    const bubble = thinking.querySelector(".message-bubble");
    bubble.innerHTML = "";
    const body = document.createElement("div");
    body.className = "message-body";
    bubble.appendChild(body);
    setMessageContent(body, "agent", comment, { split: true });
    state.chatHistory.push({ role: "assistant", content: comment });
    state.chatHistory = state.chatHistory.slice(-12);
    acknowledgeAgentStatus();
  } catch {
    thinking.remove();
  } finally {
    followChatToLatest();
    updateChatLatestButton();
  }
}

async function confirmBillDraft(draftId) {
  const draft = state.billDrafts.get(draftId);
  if (!draft || draft.saving || draft.status !== "pending") return;

  const amountNum = Number(draft.amount);
  if (!Number.isFinite(amountNum) || amountNum <= 0) {
    draft.editing = true;
    draft.error = "请先填写大于 0 的金额。";
    rerenderBillDraftCard(draftId, { focusField: "amount" });
    return;
  }
  const cleanMerchant = draft.merchant.trim() || draft.thing.trim();
  if (!cleanMerchant) {
    draft.editing = true;
    draft.error = "请补充商户或消费内容。";
    rerenderBillDraftCard(draftId, { focusField: "merchant" });
    return;
  }
  if (!draft.paid_at) {
    draft.editing = true;
    draft.error = "请选择交易时间。";
    rerenderBillDraftCard(draftId, { focusField: "paid_at" });
    return;
  }

  const normalizedPaidAt = draft.paid_at.length === 16 ? `${draft.paid_at}:00` : draft.paid_at;
  const cleanThing = draft.thing.trim() || cleanMerchant.slice(0, 40);

  if (state.demo) {
    const previewTx = {
      transaction_uid: `demo_oral_${draft.draftId}`,
      source: draft.source,
      payment_app: draft.payment_app || null,
      amount: Math.round(amountNum * 100) / 100,
      direction: draft.direction,
      status: draft.direction === "inflow" ? "已收款" : "支付成功",
      paid_at: normalizedPaidAt,
      merchant: cleanMerchant,
      thing: cleanThing,
      product: cleanThing,
      category: draft.category || "uncategorized",
      confidence: 1.0,
      classification_source: "manual_override",
      classification_confidence: 1.0,
      classification_status: "resolved",
      parse_warnings: [],
      correction_fields: [],
      analysis_eligible: true,
      created_at: new Date().toISOString(),
    };
    draft.merchant = cleanMerchant;
    draft.thing = cleanThing;
    draft.amount = String(previewTx.amount);
    draft.status = "confirmed";
    draft.demoPreview = true;
    draft.confirmedUid = previewTx.transaction_uid;
    state.transactions = [previewTx, ...state.transactions];
    rerenderBillDraftCard(draftId);
    renderAll();
    showToast("演示模式：已在当前页面预览入账效果");
    appendPostEntryComment(previewTx);
    return;
  }

  draft.saving = true;
  draft.error = "";
  rerenderBillDraftCard(draftId);

  try {
    const response = await fetch("./api/transaction-create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        draft_id: draft.draftId,
        source: draft.source,
        raw_text: draft.raw_text,
        fields: {
          amount: Math.round(amountNum * 100) / 100,
          direction: draft.direction,
          paid_at: normalizedPaidAt,
          merchant: cleanMerchant,
          thing: cleanThing,
          category: draft.category || "uncategorized",
          payment_app: draft.payment_app || "",
        },
      }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      throw new Error(payload.answer || `入账失败：HTTP ${response.status}`);
    }
    const savedTx = payload.transaction || {};
    draft.saving = false;
    draft.status = "confirmed";
    draft.confirmedUid = savedTx.transaction_uid || "";
    draft.merchant = savedTx.merchant || cleanMerchant;
    draft.thing = savedTx.thing || cleanThing;
    draft.amount = String(savedTx.amount ?? amountNum);
    draft.category = savedTx.category || draft.category;
    rerenderBillDraftCard(draftId);

    await refreshTransactionViews();
    showToast(`已入账 ${formatDraftAmountFigure(draft.amount, draft.direction)} · ${draft.merchant}`);
    appendPostEntryComment(savedTx);
  } catch (error) {
    draft.saving = false;
    draft.error = recoveryMessage(error, "确认入账");
    rerenderBillDraftCard(draftId);
  }
}

function wireBillDraftInteractions() {
  const container = $("chatMessages");
  if (!container) return;

  container.addEventListener("click", (event) => {
    const rerollBtn = event.target.closest("[data-starter-reroll]");
    if (rerollBtn) {
      if (state.chatBusy) return;
      state.starterBatchIndex += 1;
      renderChatStarterCards({ animate: true });
      return;
    }

    const starterCard = event.target.closest("[data-starter-card]");
    if (starterCard) {
      if (state.chatBusy) return;
      const action = starterCard.dataset.starterAction;
      if (action === "voice") {
        startVoiceRecording();
        return;
      }
      if (action === "capture-full") {
        openModal("captureModal", { captureMode: "full" });
        return;
      }
      if (action === "capture") {
        openModal("captureModal", { captureMode: "quick" });
        return;
      }
      if (action === "budget") {
        openModal("budgetModal");
        return;
      }
      const starterQuestion = starterCard.dataset.starterQuestion;
      if (starterQuestion) {
        const scoped = starterCard.dataset.starterScoped !== "0";
        submitQuestion(starterQuestion, { scoped });
      }
      return;
    }

    const evidenceTrigger = event.target.closest("[data-open-tx-evidence]");
    if (evidenceTrigger) {
      openEvidence(evidenceTrigger.dataset.openTxEvidence, evidenceTrigger);
      return;
    }

    const followupTrigger = event.target.closest("[data-card-followup]");
    if (followupTrigger) {
      const nextQuestion = followupTrigger.dataset.cardFollowup;
      if (nextQuestion && !state.chatBusy) {
        submitQuestion(nextQuestion, { scoped: true });
      }
      return;
    }

    const focusBtn = event.target.closest("[data-draft-focus-field]");
    if (focusBtn) {
      const draftId = focusBtn.dataset.draftId;
      const field = focusBtn.dataset.draftFocusField;
      const draft = state.billDrafts.get(draftId);
      if (!draft || draft.status !== "pending" || draft.saving) return;
      draft.editing = true;
      if (field === "category") {
        draft.categoryOpen = true;
        rerenderBillDraftCard(draftId);
      } else {
        rerenderBillDraftCard(draftId, { focusField: field });
      }
      followChatToLatest();
      return;
    }

    const toggleEdit = event.target.closest("[data-draft-toggle-edit]");
    if (toggleEdit) {
      const draftId = toggleEdit.dataset.draftToggleEdit;
      const draft = state.billDrafts.get(draftId);
      if (!draft || draft.saving) return;
      draft.editing = !draft.editing;
      if (!draft.editing) draft.categoryOpen = false;
      rerenderBillDraftCard(draftId, { focusField: draft.editing ? "merchant" : "" });
      return;
    }

    const dirBtn = event.target.closest("[data-draft-dir]");
    if (dirBtn) {
      const draftId = dirBtn.dataset.draftId;
      const draft = state.billDrafts.get(draftId);
      if (!draft || draft.saving) return;
      draft.direction = dirBtn.dataset.draftDir === "inflow" ? "inflow" : "outflow";
      rerenderBillDraftCard(draftId);
      return;
    }

    const catToggle = event.target.closest("[data-draft-cat-toggle]");
    if (catToggle) {
      const draftId = catToggle.dataset.draftCatToggle;
      const draft = state.billDrafts.get(draftId);
      if (!draft || draft.saving) return;
      draft.categoryOpen = !draft.categoryOpen;
      rerenderBillDraftCard(draftId);
      return;
    }

    const catPick = event.target.closest("[data-draft-cat-pick]");
    if (catPick) {
      const draftId = catPick.dataset.draftId;
      const draft = state.billDrafts.get(draftId);
      if (!draft || draft.saving) return;
      draft.category = catPick.dataset.draftCatPick;
      draft.categoryOpen = false;
      rerenderBillDraftCard(draftId);
      return;
    }

    const cancelBtn = event.target.closest("[data-draft-cancel]");
    if (cancelBtn) {
      const draftId = cancelBtn.dataset.draftCancel;
      const draft = state.billDrafts.get(draftId);
      if (!draft || draft.saving) return;
      draft.status = "cancelled";
      rerenderBillDraftCard(draftId);
      return;
    }

    const undoBtn = event.target.closest("[data-draft-undo]");
    if (undoBtn) {
      const draftId = undoBtn.dataset.draftUndo;
      const draft = state.billDrafts.get(draftId);
      if (!draft) return;
      draft.status = "pending";
      rerenderBillDraftCard(draftId);
      return;
    }

    const confirmBtn = event.target.closest("[data-draft-confirm]");
    if (confirmBtn) {
      confirmBillDraft(confirmBtn.dataset.draftConfirm);
    }
  });

  const handleDraftFieldInput = (event) => {
    const input = event.target.closest("[data-draft-input]");
    if (!input) return;
    const draft = state.billDrafts.get(input.dataset.draftId);
    if (!draft) return;
    draft[input.dataset.draftInput] = input.value;
    syncDraftHeroPreview(draft.draftId);
  };
  container.addEventListener("input", handleDraftFieldInput);
  container.addEventListener("change", handleDraftFieldInput);

  container.addEventListener(
    "wheel",
    (event) => {
      const numInput = event.target.closest('input[type="number"][data-draft-input]');
      if (numInput && document.activeElement === numInput) {
        numInput.blur();
      }
    },
    { passive: true },
  );

  container.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    const input = event.target.closest("[data-draft-input]");
    if (!input) return;
    event.preventDefault();
    confirmBillDraft(input.dataset.draftId);
  });
}

/* --------------------- 原位语音采集器（16kHz 单声道 PCM WAV + Web Speech 兜底） --------------------- */

const VOICE_TARGET_SAMPLE_RATE = 16000;
const VOICE_MAX_SECONDS = 60;
let activeVoiceSession = null;

function encodeWav16kMono(floatChunks, inputSampleRate) {
  const totalInput = floatChunks.reduce((acc, chunk) => acc + chunk.length, 0);
  if (!totalInput) return new Blob([], { type: "audio/wav" });

  const merged = new Float32Array(totalInput);
  let offset = 0;
  for (const chunk of floatChunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  let pcmData = merged;
  let outRate = inputSampleRate;
  if (inputSampleRate > VOICE_TARGET_SAMPLE_RATE) {
    const ratio = inputSampleRate / VOICE_TARGET_SAMPLE_RATE;
    const outLength = Math.max(1, Math.round(merged.length / ratio));
    const downsampled = new Float32Array(outLength);
    let inIndex = 0;
    for (let i = 0; i < outLength; i += 1) {
      const nextInIndex = Math.min(merged.length, Math.round((i + 1) * ratio));
      let sumVal = 0;
      let count = 0;
      for (let j = inIndex; j < nextInIndex; j += 1) {
        sumVal += merged[j];
        count += 1;
      }
      downsampled[i] = count > 0 ? sumVal / count : merged[Math.min(inIndex, merged.length - 1)];
      inIndex = nextInIndex;
    }
    pcmData = downsampled;
    outRate = VOICE_TARGET_SAMPLE_RATE;
  }

  const buffer = new ArrayBuffer(44 + pcmData.length * 2);
  const view = new DataView(buffer);
  const writeAscii = (pos, str) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(pos + i, str.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + pcmData.length * 2, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, outRate, true);
  view.setUint32(28, outRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, pcmData.length * 2, true);

  let bytePos = 44;
  for (let i = 0; i < pcmData.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, pcmData[i]));
    view.setInt16(bytePos, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    bytePos += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

async function fetchVoiceBackendStatus() {
  if (state.voiceBackendStatus) return state.voiceBackendStatus;
  try {
    const response = await fetch("./api/voice/status", { cache: "no-store" });
    if (response.ok) {
      state.voiceBackendStatus = await response.json();
      return state.voiceBackendStatus;
    }
  } catch {
    // 忽略探测异常，继续按前端能力兜底
  }
  return { ok: false, ready: false };
}

function setVoiceStageUi({ active, recording = false, transcribing = false, fallback = false, statusText = "" }) {
  state.voiceActive = active;
  state.voiceTranscribing = transcribing;
  const row = $("chatInputRow");
  const stage = $("chatVoiceStage");
  const finishBtn = $("voiceFinishBtn");
  const finishText = finishBtn?.querySelector(".voice-finish-text");
  const statusEl = $("voiceStatusText");
  if (!row || !stage) return;

  row.classList.toggle("is-voice-active", active);
  row.classList.toggle("is-voice-recording", active && recording);
  row.classList.toggle("is-voice-transcribing", active && transcribing);
  row.classList.toggle("is-voice-fallback", active && fallback);
  stage.hidden = !active;

  if (finishBtn) {
    finishBtn.disabled = transcribing;
    if (finishText) {
      finishText.textContent = transcribing ? finishBtn.dataset.labelTranscribing : finishBtn.dataset.labelRecording;
    }
  }
  if (statusEl && statusText) {
    statusEl.textContent = statusText;
    statusEl.classList.remove("is-interim");
  }
  if (!active) {
    document.querySelectorAll("#voiceWave .voice-wave-bar").forEach((bar) => {
      bar.style.setProperty("--level", "0.22");
    });
  }
}

function formatVoiceSeconds(elapsedSeconds) {
  const sec = Math.max(0, Math.floor(elapsedSeconds));
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function cleanupActiveVoiceResources() {
  if (!activeVoiceSession) return;
  const session = activeVoiceSession;
  activeVoiceSession = null;
  window.clearInterval(session.timerId);
  if (session.rafId) window.cancelAnimationFrame(session.rafId);
  try {
    session.processor?.disconnect();
    session.sourceNode?.disconnect();
    session.muteGain?.disconnect();
  } catch {}
  try {
    session.stream?.getTracks().forEach((track) => track.stop());
  } catch {}
  try {
    if (session.audioCtx && session.audioCtx.state !== "closed") {
      session.audioCtx.close().catch(() => {});
    }
  } catch {}
  try {
    if (session.speechRec) {
      session.speechRec.onresult = null;
      session.speechRec.onerror = null;
      session.speechRec.onend = null;
      session.speechRec.abort();
    }
  } catch {}
}

function cancelVoiceRecording() {
  cleanupActiveVoiceResources();
  setVoiceStageUi({ active: false });
  $("chatInput")?.focus();
}

async function startBrowserSpeechFallback() {
  const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognitionCtor) {
    showToast("当前环境未就绪离线语音引擎，且浏览器不支持原生听写", "error");
    return;
  }

  const speechRec = new SpeechRecognitionCtor();
  speechRec.lang = "zh-CN";
  speechRec.interimResults = true;
  speechRec.continuous = true;

  const startedAt = Date.now();
  const session = {
    mode: "browser",
    speechRec,
    finalText: "",
    interimText: "",
    finishing: false,
    timerId: 0,
  };
  activeVoiceSession = session;

  $("voiceTimer").textContent = "0:00";
  setVoiceStageUi({
    active: true,
    recording: true,
    fallback: true,
    statusText: "正在聆听，请说出账单…",
  });
  $("voiceFinishBtn")?.focus();

  session.timerId = window.setInterval(() => {
    const sec = (Date.now() - startedAt) / 1000;
    $("voiceTimer").textContent = formatVoiceSeconds(sec);
    if (sec >= VOICE_MAX_SECONDS) finishVoiceRecording();
  }, 250);

  speechRec.onresult = (event) => {
    let finalBuf = "";
    let interimBuf = "";
    for (let i = 0; i < event.results.length; i += 1) {
      const transcript = event.results[i][0]?.transcript || "";
      if (event.results[i].isFinal) finalBuf += transcript;
      else interimBuf += transcript;
    }
    session.finalText = finalBuf.trim();
    session.interimText = interimBuf.trim();
    const preview = `${session.finalText}${session.interimText}`.trim();
    const statusEl = $("voiceStatusText");
    if (preview && statusEl) {
      statusEl.textContent = preview;
      statusEl.classList.add("is-interim");
    }
  };

  speechRec.onerror = (event) => {
    if (session.finishing) return;
    const err = event.error;
    cleanupActiveVoiceResources();
    setVoiceStageUi({ active: false });
    if (err === "not-allowed" || err === "service-not-allowed") {
      showToast("未获得麦克风权限，请在浏览器地址栏允许麦克风访问", "error");
    } else if (err !== "aborted") {
      showToast("浏览器语音听写暂时不可用，可直接输入文字记账", "error");
    }
  };

  speechRec.onend = () => {
    if (!session.finishing && activeVoiceSession === session) {
      finishVoiceRecording();
    }
  };

  try {
    speechRec.start();
  } catch {
    cleanupActiveVoiceResources();
    setVoiceStageUi({ active: false });
    showToast("无法启动语音听写，请刷新重试", "error");
  }
}

async function startVoiceRecording() {
  if (state.chatBusy || state.voiceActive) return;

  const backend = await fetchVoiceBackendStatus();
  const hasSpeechApi = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  if (!backend.ready && hasSpeechApi) {
    await startBrowserSpeechFallback();
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    if (hasSpeechApi) {
      await startBrowserSpeechFallback();
      return;
    }
    showToast(
      window.isSecureContext
        ? "当前浏览器不支持麦克风录音"
        : "语音记账需要通过 HTTPS 或 localhost 访问",
      "error",
    );
    return;
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  } catch (error) {
    const denied = error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError";
    showToast(
      denied
        ? "浏览器未获得麦克风权限，请在地址栏左侧开启权限后重试"
        : "没有检测到可用麦克风，请检查输入设备",
      "error",
    );
    return;
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === "suspended") {
    await audioCtx.resume().catch(() => {});
  }
  const sourceNode = audioCtx.createMediaStreamSource(stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 128;
  analyser.smoothingTimeConstant = 0.72;
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const muteGain = audioCtx.createGain();
  muteGain.gain.value = 0;

  const chunks = [];
  processor.onaudioprocess = (audioEvent) => {
    if (!activeVoiceSession || activeVoiceSession.finishing) return;
    const channelData = audioEvent.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(channelData));
  };

  sourceNode.connect(analyser);
  sourceNode.connect(processor);
  processor.connect(muteGain);
  muteGain.connect(audioCtx.destination);

  const startedAt = Date.now();
  const bars = Array.from(document.querySelectorAll("#voiceWave .voice-wave-bar"));
  const freqBins = new Uint8Array(analyser.frequencyBinCount);

  const session = {
    mode: "wav",
    stream,
    audioCtx,
    sourceNode,
    analyser,
    processor,
    muteGain,
    chunks,
    sampleRate: audioCtx.sampleRate || 48000,
    finishing: false,
    timerId: 0,
    rafId: 0,
  };
  activeVoiceSession = session;

  $("voiceTimer").textContent = "0:00";
  setVoiceStageUi({
    active: true,
    recording: true,
    statusText: "正在聆听，说完点完成",
  });
  $("voiceFinishBtn")?.focus();

  const renderWave = () => {
    if (activeVoiceSession !== session || session.finishing) return;
    analyser.getByteFrequencyData(freqBins);
    const barCount = bars.length;
    for (let i = 0; i < barCount; i += 1) {
      const binIndex = Math.min(freqBins.length - 1, 1 + Math.floor((i / barCount) * 24));
      const norm = freqBins[binIndex] / 255;
      const envelope = 0.65 + 0.35 * Math.sin(((i + 0.5) / barCount) * Math.PI);
      const level = Math.max(0.18, Math.min(1, 0.18 + norm * 0.96 * envelope));
      bars[i].style.setProperty("--level", level.toFixed(3));
    }
    session.rafId = window.requestAnimationFrame(renderWave);
  };
  session.rafId = window.requestAnimationFrame(renderWave);

  session.timerId = window.setInterval(() => {
    const sec = (Date.now() - startedAt) / 1000;
    $("voiceTimer").textContent = formatVoiceSeconds(sec);
    if (sec >= VOICE_MAX_SECONDS) finishVoiceRecording();
  }, 250);
}

async function finishVoiceRecording() {
  const session = activeVoiceSession;
  if (!session || session.finishing) return;
  session.finishing = true;

  if (session.mode === "browser") {
    try {
      session.speechRec.stop();
    } catch {}
    await new Promise((resolve) => window.setTimeout(resolve, 160));
    const spoken = `${session.finalText} ${session.interimText}`.trim();
    cleanupActiveVoiceResources();
    setVoiceStageUi({ active: false });
    if (!spoken) {
      showToast("没有听清内容，请再说一次", "error");
      $("voiceRecordBtn")?.focus();
      return;
    }
    submitQuestion(spoken, { scoped: true, voiceEntry: true });
    return;
  }

  const wavBlob = encodeWav16kMono(session.chunks, session.sampleRate);
  cleanupActiveVoiceResources();
  setVoiceStageUi({
    active: true,
    transcribing: true,
    statusText: "正在识别语音…",
  });

  try {
    const response = await fetch("./api/voice/transcribe", {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: wavBlob,
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      if (response.status === 503) {
        state.voiceBackendStatus = { ok: true, ready: false, reason: payload.code };
      }
      throw new Error(payload.answer || `识别失败：HTTP ${response.status}`);
    }
    const text = String(payload.text || "").trim();
    setVoiceStageUi({ active: false });
    if (!text) {
      showToast("没有识别到清晰语音，请再说一次", "error");
      $("voiceRecordBtn")?.focus();
      return;
    }
    submitQuestion(text, { scoped: true, voiceEntry: true });
  } catch (error) {
    setVoiceStageUi({ active: false });
    showToast(error.message || "语音识别失败，请稍后重试", "error");
    $("voiceRecordBtn")?.focus();
  }
}

function wireVoiceInput() {
  const recordBtn = $("voiceRecordBtn");
  const cancelBtn = $("voiceCancelBtn");
  const finishBtn = $("voiceFinishBtn");
  const stage = $("chatVoiceStage");
  if (!recordBtn || !cancelBtn || !finishBtn || !stage) return;

  recordBtn.addEventListener("click", () => {
    startVoiceRecording();
  });
  cancelBtn.addEventListener("click", () => {
    cancelVoiceRecording();
  });
  finishBtn.addEventListener("click", () => {
    finishVoiceRecording();
  });
  stage.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !state.voiceTranscribing && event.target !== cancelBtn) {
      event.preventDefault();
      finishVoiceRecording();
    }
  });
}

/* ------------------------------- 记一笔（截图直传） ------------------------------- */

const CAPTURE_SOURCE_LABELS = { shortcut_upload: "快捷指令", web_upload: "网页上传" };

/**
 * 连接 iPhone 的 4 步引导。能从服务端看出来的进度只有两件：密钥有没有生成、有没有收到过截图，
 * 对应第 1 步和第 4 步打勾；主按钮（实心那个）始终落在「下一件该做的事」上。
 */
function renderPhoneLink(settings) {
  const card = $("phoneLinkCard");
  const status = settings?.token_status || {};
  const active = Boolean(status.active);
  const token = settings?.token || "";
  const last = settings?.last_capture;
  card.className = `sync-state-card phone-link-card ${active ? "success" : ""}`.trim();

  // 只生成了密钥还不算连上：收到第一张截图，才说明手机那头真的通了
  $("phoneLinkTitle").textContent = !active ? "还没有连接 iPhone" : last ? "iPhone 已连接" : "密钥已生成，接着装快捷指令";
  $("phoneLinkMeta").textContent = !active
    ? "按下面 4 步，几分钟就能连上手机，开始记账。"
    : last
      ? `最近一次上传：${displayDateTime(last.created_at)} · ${last.message}`
      : "装好后付完款触发一下，收到第一张截图就算连上了。";

  // 第 1 步：生成密钥
  $("phoneStepKey").classList.toggle("is-done", active);
  $("phoneLinkSecret").hidden = !token;
  $("phoneLinkToken").textContent = token;
  $("phoneStepKeyHint").textContent = token
    ? "已经帮你复制好了，下一步装快捷指令时粘贴它。"
    : active
      ? `已生成（尾号 ${status.last4}）。换了手机或者忘了密钥，重新生成一个，再到快捷指令里换上新的。`
      : "它是手机往你账本里传账单的凭证，只属于你。生成后会自动复制，下一步要用。";
  const rotate = $("rotateUploadToken");
  rotate.classList.toggle("btn-primary", !active);
  rotate.classList.toggle("btn-quiet", active);
  setButtonLabel("rotateUploadToken", active ? "重新生成" : "生成密钥");
  $("revokeUploadToken").hidden = !active;

  // 第 2 步：安装快捷指令；密钥有了之后它就是下一步，按钮升为主按钮
  const install = $("installShortcutLink");
  const shortcutUrl = settings?.shortcut_url || "";
  install.hidden = !shortcutUrl;
  if (shortcutUrl) install.href = shortcutUrl;
  install.classList.toggle("btn-primary", active && !last);
  install.classList.toggle("btn-quiet", !(active && !last));
  $("installShortcutMissing").hidden = Boolean(shortcutUrl) || !settings;

  // 第 4 步：收到过截图就算记下了第一笔
  $("phoneStepFirst").classList.toggle("is-done", Boolean(last));
}

/** 按钮里带图标时只改文字那一段，直接改 textContent 会把图标一起抹掉。 */
function setButtonLabel(id, text) {
  const button = $(id);
  const label = button?.querySelector("[data-button-label]");
  if (label) label.textContent = text;
  else if (button) button.textContent = text;
}

/** 最近上传每一行的状态图标：完整入账、待订正、识别失败、识别中。 */
const CAPTURE_STATUS_ICONS = {
  done: "check-circle",
  review: "warning-circle",
  failed: "x-circle",
  pending: "hourglass",
};

function captureItemHtml(capture) {
  const done = capture.status === "done";
  const amount = Number(capture.amount) > 0 ? formatMoney(capture.amount) : "";
  const title = done ? capture.merchant || "商户待补" : capture.message;
  const statusText = {
    done: capture.needs_correction ? "待订正 · 打开处理" : "完整入账",
    failed: "识别失败",
  }[capture.status] || "识别中…";
  const statusKind = capture.status === "failed" ? "failed" : !done ? "pending" : capture.needs_correction ? "review" : "done";
  const meta = [displayDateTime(capture.created_at), CAPTURE_SOURCE_LABELS[capture.source] || ""].filter(Boolean).join(" · ");
  const classes = ["sync-item"];
  if (capture.needs_correction || capture.status === "failed") classes.push("needs-correction");
  const uid = done && capture.transaction_uid ? capture.transaction_uid : "";
  return `
    <button class="${classes.join(" ")}" type="button" data-transaction-uid="${escapeHtml(uid)}" ${uid ? "" : "disabled"}>
      <div>
        <div class="sync-item-title">${escapeHtml(title)}</div>
        <div class="sync-item-meta">${escapeHtml(meta)}</div>
      </div>
      <div>
        <div class="sync-item-amount">${escapeHtml(done ? amount || "金额待补" : "")}</div>
        <div class="sync-item-category is-${statusKind}">${ph(CAPTURE_STATUS_ICONS[statusKind])}${escapeHtml(statusText)}</div>
      </div>
    </button>
  `;
}

function renderCaptureItems(captures) {
  const quick = state.captureModalMode === "quick";
  $("captureListMeta").textContent = captures.length ? `最近 ${captures.length} 张` : "还没有";
  $("captureItemList").innerHTML = captures.length
    ? captures.map(captureItemHtml).join("")
    : emptyState({
        icon: "empty",
        title: "还没有上传过截图",
        hint: quick
          ? "点下方「上传截图」选择支付账单图片，识别后自动入账。"
          : "连接 iPhone 后，支付完点一下「记一笔」，结果会出现在这里。",
      });
}

function setCaptureControlsDisabled(disabled) {
  ["rotateUploadToken", "revokeUploadToken", "pickCaptureFiles"].forEach((id) => {
    $(id).disabled = disabled;
  });
}

async function loadCaptureModal() {
  window.clearTimeout(state.capturePollTimer);
  const quick = state.captureModalMode === "quick";
  $("captureDemoNotice").hidden = !state.demo;
  if (state.demo) {
    setCaptureControlsDisabled(true);
    if (!quick) {
      renderPhoneLink(null);
      $("phoneLinkTitle").textContent = "演示模式";
    }
    renderCaptureItems([]);
    return;
  }
  setCaptureControlsDisabled(state.captureBusy);
  try {
    const requests = [categoryRequest("./api/v1/captures", { cache: "no-store" })];
    if (!quick) requests.push(categoryRequest("./api/v1/upload-token", { cache: "no-store" }));
    const [recent, settings] = await Promise.all(requests);
    // 刚生成的密钥只在生成那次的响应里，重新拉状态时别把它冲掉
    if (!quick && settings) {
      renderPhoneLink({ ...settings, token: state.freshUploadToken || null });
    }
    renderCaptureItems(recent.captures || []);
    const pending = (recent.captures || []).some((item) => item.status === "queued" || item.status === "processing");
    if (pending && !$("captureModal").hidden) {
      state.capturePollTimer = window.setTimeout(async () => {
        await loadCaptureModal();
        await reloadLedger();
      }, 3000);
    }
  } catch (error) {
    if (!quick) {
      $("phoneLinkTitle").textContent = "连接状态读取失败";
      $("phoneLinkMeta").textContent = error.message;
    } else {
      showToast(`最近上传读取失败：${error.message}`, "error");
    }
  }
}

async function reloadLedger() {
  await Promise.all([loadSnapshot(), reloadCategories()]);
  renderAll();
  if (!$("trendModal").hidden) renderTrendModal({ preserveSelection: true });
  window.refreshCfoMotion?.();
  acknowledgeAgentStatus();
}

async function rotateUploadToken() {
  const active = !$("revokeUploadToken").hidden;
  if (active && !window.confirm("重新生成后，手机上正在用的快捷指令会立刻失效，需要粘贴新密钥。继续吗？")) return;
  try {
    const settings = await categoryRequest("./api/v1/upload-token", { method: "POST" });
    state.freshUploadToken = settings.token;
    renderPhoneLink(settings);
    showToast((await copyText(settings.token)) ? "新密钥已复制，去 iPhone 上粘贴吧" : "新密钥已生成，请手动复制");
  } catch (error) {
    showToast(`生成密钥失败：${error.message}`, "error");
  }
}

async function revokeUploadToken() {
  if (!window.confirm("停用后，手机上的快捷指令就传不上来了。确定停用吗？")) return;
  try {
    const settings = await categoryRequest("./api/v1/upload-token", { method: "DELETE" });
    state.freshUploadToken = null;
    renderPhoneLink(settings);
    showToast("上传密钥已停用");
  } catch (error) {
    showToast(`停用失败：${error.message}`, "error");
  }
}

async function uploadCaptureFiles(files) {
  if (!files.length || state.captureBusy) return;
  state.captureBusy = true;
  setCaptureControlsDisabled(true);
  setButtonLabel("pickCaptureFiles", `上传中 0/${files.length}`);
  const tally = { done: 0, correction: 0, failed: 0, pending: 0 };
  try {
    for (const [index, file] of files.entries()) {
      try {
        const response = await fetch("./api/v1/captures", {
          method: "POST",
          headers: { "Content-Type": file.type || "application/octet-stream" },
          body: file,
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok && response.status !== 202) throw new Error(payload.message || `HTTP ${response.status}`);
        if (payload.status === "done") tally[payload.needs_correction ? "correction" : "done"] += 1;
        else tally.pending += 1;
      } catch (error) {
        tally.failed += 1;
        showToast(`${file.name}：${error.message}`, "error");
      }
      setButtonLabel("pickCaptureFiles", `上传中 ${index + 1}/${files.length}`);
    }
    const parts = [];
    if (tally.done) parts.push(`入账 ${tally.done} 笔`);
    if (tally.correction) parts.push(`${tally.correction} 笔待订正`);
    if (tally.pending) parts.push(`${tally.pending} 张识别中`);
    if (parts.length) showToast(parts.join("，"));
    await reloadLedger();
    refreshPendingClassifications();
  } finally {
    state.captureBusy = false;
    setButtonLabel("pickCaptureFiles", "上传截图");
    setCaptureControlsDisabled(false);
    await loadCaptureModal();
  }
}

function wireCapture() {
  $("openCaptureModal").addEventListener("click", () => openModal("captureModal", { captureMode: "full" }));
  $("captureSwitchFull")?.addEventListener("click", () => {
    setCaptureModalMode("full");
    loadCaptureModal();
  });
  $("rotateUploadToken").addEventListener("click", rotateUploadToken);
  $("revokeUploadToken").addEventListener("click", revokeUploadToken);
  $("copyUploadToken").addEventListener("click", async () => {
    showToast((await copyText($("phoneLinkToken").textContent)) ? "密钥已复制" : "复制失败，请长按选中后手动复制", "info");
  });
  $("jumpShortcutTriggers").addEventListener("click", () => {
    $("shortcutTriggers")?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
  });
  $("pickCaptureFiles").addEventListener("click", () => $("captureFileInput").click());
  $("captureFileInput").addEventListener("change", (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    uploadCaptureFiles(files);
  });
  $("captureItemList").addEventListener("click", (event) => {
    const transaction = event.target.closest("[data-transaction-uid]");
    if (transaction?.dataset.transactionUid) openEvidence(transaction.dataset.transactionUid, transaction);
  });

  // 在手机上记完一笔、切回电脑上的网页时，顺手把账本刷新一下
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !state.hasLoaded) return;
    if (Date.now() - (state.snapshotLoadedAt || 0) < 15000) return;
    reloadLedger().catch(() => {});
  });
}

async function refreshPendingClassifications(maxAttempts = 10) {
  for (let attempt = 0; attempt < maxAttempts && state.classificationPendingCount > 0; attempt += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 1500));
    await Promise.all([loadSnapshot(), reloadCategories()]);
    renderAll();
    if (!$("trendModal").hidden) renderTrendModal({ preserveSelection: true });
  }
}

function renderAll() {
  syncPeriodButtons();
  // 快捷提问的文案吃当前作用域：「试试问」要按新数据重抽，「我的」里跟随时段的那些
  // 也要换时间状语。（旧的 AI 推荐挂在 boot 上，同步完邮件不刷新页面就不会更新。）
  renderPromptRail();
  renderChatStarterCards();
  renderHeader();
  renderMetrics();
  renderHeroBudget();
  renderHeroSpark();
  renderComposition();
  renderDecisionFeed();
  renderCategoryStack();
  renderFilters();
  renderTransactions();
}

/* ------------------------------- 导航 ------------------------------- */

function setActiveNav(sectionId) {
  document.querySelectorAll("[data-nav-section]").forEach((item) => {
    const active = item.dataset.navSection === sectionId;
    item.classList.toggle("is-active", active);
    item.classList.toggle("active", active);
    if (active) {
      item.setAttribute("aria-current", "location");
    } else {
      item.removeAttribute("aria-current");
    }
  });
}

function syncNavWithScroll() {
  const sections = ["chat", "signals", "ledger"]
    .map((id) => ({ id, element: $(id) }))
    .filter((item) => item.element);
  if (!sections.length) return;

  const railHeight = document.querySelector(".rail")?.getBoundingClientRect().height || 0;
  const anchorY = railHeight + Math.min(window.innerHeight * 0.42, 360);
  let current = sections[0];

  for (const section of sections) {
    if (section.element.getBoundingClientRect().top <= anchorY) {
      current = section;
    }
  }

  setActiveNav(current.id);
}

function wireScrollSpy() {
  let ticking = false;
  const update = () => {
    ticking = false;
    syncNavWithScroll();
    document.body.classList.toggle("is-scrolled", window.scrollY > 8);
  };
  const requestUpdate = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(update);
  };

  window.addEventListener("scroll", requestUpdate, { passive: true });
  window.addEventListener("resize", requestUpdate);
  requestUpdate();
}

/* ------------------------------- 周期控件（静框动核时间舱） ------------------------------- */

function periodButtons() {
  return Array.from(document.querySelectorAll(".period-units .period-btn"));
}

function isCompactTimeRail() {
  return Boolean(window.matchMedia?.("(max-width: 720px)").matches);
}

/** 滑块只在左舱 4 格定宽轨道内短距平滑移动，随「周/月/年/全部」精确适配宽度。 */
function movePeriodThumb() {
  const units = document.querySelector(".period-units");
  const thumb = units?.querySelector(".period-thumb");
  const active = units?.querySelector(".period-btn.active");
  if (!units || !thumb || !active) return;
  thumb.style.width = `${active.offsetWidth}px`;
  thumb.style.transform = `translateX(${active.offsetLeft}px)`;
}

/**
 * 分段控件放不下时会横向滚动，别让选中的那段停在视野外：滚到让它居中。
 * onlyIfHidden：已经整段可见就不动，免得人刚点完，脚下的控件就滑走了。
 */
function scrollSegmentIntoView(control, active, { onlyIfHidden = false } = {}) {
  if (!control || !active) return;
  const overflow = control.scrollWidth - control.clientWidth;
  if (overflow <= 0) return;
  const visible = active.offsetLeft >= control.scrollLeft
    && active.offsetLeft + active.offsetWidth <= control.scrollLeft + control.clientWidth;
  if (onlyIfHidden && visible) return;
  const target = active.offsetLeft - (control.clientWidth - active.offsetWidth) / 2;
  control.scrollTo({
    left: clamp(target, 0, overflow),
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

/**
 * 右舱定宽遮罩视窗内的双层文字过渡：
 * - 步进翻期（direction !== 0）：旧文字向反方向轻退 12px 淡出，新文字从对应方向轻滑 12px 进入；
 * - 切换周/月/年/全（direction === 0）：极克制原地淡入淡出，整条顶栏 0px 位移。
 */
function updatePeriodSlotLabel(nextText, direction = 0) {
  const stage = $("periodSlot");
  const label = $("customPeriodLabel");
  if (!stage || !label) return;
  const prevText = label.textContent || "";
  if (prevText === nextText) return;
  if (prefersReducedMotion() || !stage.animate || !prevText) {
    label.textContent = nextText;
    return;
  }

  stage.querySelectorAll(".is-ghost").forEach((node) => node.remove());
  const ghost = document.createElement("span");
  ghost.className = "period-btn-label num is-ghost";
  ghost.setAttribute("aria-hidden", "true");
  ghost.textContent = prevText;
  stage.append(ghost);

  label.textContent = nextText;
  label.getAnimations().forEach((anim) => anim.cancel());

  if (direction !== 0) {
    const exitX = direction < 0 ? "12px" : "-12px";
    const enterX = direction < 0 ? "-12px" : "12px";
    const ghostAnim = ghost.animate(
      [
        { opacity: 1, transform: "translateX(0)" },
        { opacity: 0, transform: `translateX(${exitX})` },
      ],
      { duration: 170, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" },
    );
    ghostAnim.onfinish = () => ghost.remove();
    label.animate(
      [
        { opacity: 0, transform: `translateX(${enterX})` },
        { opacity: 1, transform: "translateX(0)" },
      ],
      { duration: 170, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  } else {
    const ghostAnim = ghost.animate(
      [{ opacity: 1 }, { opacity: 0 }],
      { duration: 120, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" },
    );
    ghostAnim.onfinish = () => ghost.remove();
    label.animate(
      [{ opacity: 0 }, { opacity: 1 }],
      { duration: 150, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  }
}

/** 把 state.period + state.periodOffset 画到定宽时间舱上（全状态 0px 伸缩）。 */
function syncPeriodButtons({ animateSlot = 0 } = {}) {
  const control = $("periodControl") || document.querySelector(".period-control");
  const buttons = periodButtons();
  if (!control || !buttons.length) return;

  const isCustom = state.period === "custom";
  const isAll = state.period === "all";
  const isNaturalSteppable = ["week", "month", "year"].includes(state.period);
  const isInspecting = isNaturalSteppable && state.periodOffset < 0;
  const compact = isCompactTimeRail();

  control.classList.toggle("is-all", isAll);
  control.classList.toggle("is-custom-active", isCustom);
  control.classList.toggle("is-inspecting", isInspecting);

  buttons.forEach((item) => {
    const active = item.dataset.period === state.period;
    item.classList.toggle("active", active);
    item.setAttribute("aria-checked", active ? "true" : "false");
    item.tabIndex = active ? 0 : -1;
  });
  if (!buttons.some((item) => item.tabIndex === 0)) buttons[0].tabIndex = 0;

  const prevBtn = $("periodStepPrev");
  const nextBtn = $("periodStepNext");
  const customMark = $("periodCustomMark");
  const clear = $("periodClear");
  if (prevBtn) {
    prevBtn.hidden = isCustom;
    prevBtn.disabled = isAll || !canStepPeriod(-1);
    const prevTitle = state.period === "week" ? "上一周" : state.period === "year" ? "上一年" : "上个月";
    prevBtn.setAttribute("aria-label", prevTitle);
    prevBtn.title = isAll ? "" : prevTitle;
  }
  if (nextBtn) {
    nextBtn.hidden = isCustom;
    nextBtn.disabled = isAll || !canStepPeriod(1);
    const nextTitle = state.period === "week" ? "下一周" : state.period === "year" ? "下一年" : "下个月";
    nextBtn.setAttribute("aria-label", nextTitle);
    nextBtn.title = isAll ? "" : nextTitle;
  }
  if (customMark) customMark.hidden = !isCustom;
  if (clear) clear.hidden = !isCustom;

  const custom = $("customPeriodBtn");
  if (custom) {
    custom.classList.toggle("active", isCustom);
    custom.classList.toggle("has-range", isCustom);
    let nextText = "";
    if (isCustom) {
      nextText = customRangeLabel(state.customRange, { short: true });
    } else {
      const info = naturalPeriodText(state.period, state.periodOffset);
      nextText = compact ? info.stepperShort : info.stepperMain;
    }
    updatePeriodSlotLabel(nextText, animateSlot);
  }

  movePeriodThumb();
}

function jumpToNaturalPeriod(unit, offset = 0, options = {}) {
  if (!["week", "month", "year", "all"].includes(unit)) return;
  const safeOffset = unit === "all" ? 0 : Math.min(0, Math.trunc(Number(offset) || 0));
  const prevUnit = state.period;
  const prevOffset = state.periodOffset;
  state.period = unit;
  state.periodOffset = safeOffset;
  state.lastPresetPeriod = unit;
  state.lastPresetOffset = safeOffset;
  state.merchantFocus = "";
  state.categoryStackExpanded = false;
  state.starterBatchIndex = 0;
  state.ledgerPage = 1;
  const slotDir =
    options.animateSlot !== undefined
      ? options.animateSlot
      : prevUnit === unit && safeOffset !== prevOffset
        ? Math.sign(safeOffset - prevOffset)
        : 0;
  syncPeriodButtons({ animateSlot: slotDir });
  updateQuickPrompts();
  renderAll();
  window.refreshCfoMotion?.({ scope: "global" });
  if (options.scrollToLedger) {
    requestAnimationFrame(() => {
      document.getElementById("ledger")?.scrollIntoView({
        behavior: prefersReducedMotion() ? "auto" : "smooth",
        block: "start",
      });
    });
  }
}

function stepPeriod(step) {
  if (!canStepPeriod(step)) return;
  jumpToNaturalPeriod(state.period, state.periodOffset + step, { animateSlot: step });
}

function resetPeriodOffset(options = {}) {
  const unit = ["week", "month", "year"].includes(state.period) ? state.period : "month";
  jumpToNaturalPeriod(unit, 0, { animateSlot: 1 });
  if (options.focus) $("customPeriodBtn")?.focus();
}

function selectPeriod(button, options = {}) {
  if (!button) return;
  if (button.dataset.period === "custom") {
    openRangePicker();
    return;
  }
  // 切换维度或再点一次当前维度时一律回到当期（offset = 0）：顺手充当零成本归位动作。
  jumpToNaturalPeriod(button.dataset.period, 0, { animateSlot: 0 });
  if (options.focus) button.focus();
}

/** 落定一个自定义区间：它和自然周期档一样，是全站唯一的时间尺度。 */
function applyCustomRange(range, options = {}) {
  const start = startOfDay(range?.start);
  const end = startOfDay(range?.end ?? range?.start);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
  state.customRange = end < start ? { start: end, end: start } : { start, end };
  state.period = "custom";
  state.merchantFocus = "";
  state.categoryStackExpanded = false;
  state.starterBatchIndex = 0;
  state.ledgerPage = 1;
  syncPeriodButtons();
  updateQuickPrompts();
  renderAll();
  window.refreshCfoMotion?.({ scope: "global" });
  if (!options.scrollToLedger) return;
  requestAnimationFrame(() => {
    document.getElementById("ledger")?.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "start",
    });
  });
}

/** 清掉自定义区间，回到上一次用过的自然周期与步进位置。 */
function clearCustomRange(options = {}) {
  const fallback = state.lastPresetPeriod || "month";
  const fallbackOffset = state.lastPresetOffset || 0;
  jumpToNaturalPeriod(fallback, fallbackOffset);
  if (options.focus) {
    const target = periodButtons().find((item) => item.dataset.period === fallback);
    (target || periodButtons()[0])?.focus();
  }
}

/* --------------------------- 扁平单舞台时间选择面板 --------------------------- */

const RANGE_PRESETS = [
  { id: "last7", label: "近7天" },
  { id: "last30", label: "近30天" },
  { id: "this_quarter", label: "本季" },
  { id: "last365", label: "近1年" },
];

const RANGE_WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

/** 预设区间一律返回闭区间 { start, end }。 */
function presetRange(id) {
  const today = startOfDay(getAnchorDate());
  if (id === "last7") return { start: addDays(today, -6), end: today };
  if (id === "last30") return { start: addDays(today, -29), end: today };
  if (id === "this_quarter") {
    const qMonth = Math.floor(today.getMonth() / 3) * 3;
    return { start: new Date(today.getFullYear(), qMonth, 1), end: today };
  }
  if (id === "last365") return { start: addDays(today, -364), end: today };
  return null;
}

/** 标记哪些月份存在有效消费，供 4×3 月份格展示极简数据点。 */
function transactionYearMonthHasData(year) {
  const hasData = Array(12).fill(false);
  const anchor = getAnchorDate();
  analysisTransactions().forEach((tx) => {
    const paidAt = parseDate(tx.paid_at);
    if (Number.isNaN(paidAt.getTime()) || paidAt > anchor || paidAt.getFullYear() !== year) return;
    hasData[paidAt.getMonth()] = true;
  });
  return hasData;
}

let rangeMorphCleanup = null;

function setRangeModalTab(tab, { focus = false, animate = false } = {}) {
  const next = tab === "custom" ? "custom" : "ym";
  const prev = state.rangeModalTab;
  const modal = $("rangeModal");
  const shell = modal?.querySelector(".modal-shell");
  const shouldMorph = Boolean(
    animate && !prefersReducedMotion() && shell && modal && !modal.hidden && prev !== next,
  );

  // 清除上一次未结束的高度伸缩态，确保连点切换依然丝滑连贯。
  if (rangeMorphCleanup) {
    rangeMorphCleanup();
    rangeMorphCleanup = null;
  }
  const startHeight = shouldMorph ? shell.getBoundingClientRect().height : 0;

  state.rangeModalTab = next;
  const tabsHost = $("rangeTabs");
  if (tabsHost) tabsHost.dataset.activeTab = next;

  const ymBtn = $("rangeTabBtnYm");
  const customBtn = $("rangeTabBtnCustom");
  const ymPane = $("rangePaneYm");
  const customPane = $("rangePaneCustom");
  const footer = $("rangeFooter");
  if (ymBtn) {
    const active = next === "ym";
    ymBtn.classList.toggle("is-active", active);
    ymBtn.setAttribute("aria-selected", active ? "true" : "false");
    ymBtn.tabIndex = active ? 0 : -1;
    if (focus && active) ymBtn.focus();
  }
  if (customBtn) {
    const active = next === "custom";
    customBtn.classList.toggle("is-active", active);
    customBtn.setAttribute("aria-selected", active ? "true" : "false");
    customBtn.tabIndex = active ? 0 : -1;
    if (focus && active) customBtn.focus();
  }
  if (ymPane) ymPane.hidden = next !== "ym";
  if (customPane) customPane.hidden = next !== "custom";
  if (footer) footer.hidden = next !== "custom";

  if (!shouldMorph) return;

  const endHeight = shell.getBoundingClientRect().height;
  const enteringPane = next === "custom" ? customPane : ymPane;
  if (enteringPane?.animate) {
    enteringPane.getAnimations().forEach((anim) => anim.cancel());
    enteringPane.animate(
      [
        { opacity: 0, transform: "translateY(4px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 190, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  }
  if (next === "custom" && footer?.animate) {
    footer.getAnimations().forEach((anim) => anim.cancel());
    footer.animate(
      [{ opacity: 0 }, { opacity: 1 }],
      { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  }

  if (!(startHeight > 0) || Math.abs(endHeight - startHeight) <= 1) return;

  shell.style.height = `${startHeight}px`;
  shell.style.overflow = "hidden";
  void shell.offsetHeight;
  shell.style.transition = "height 240ms cubic-bezier(0.2, 0.8, 0.2, 1)";
  shell.style.height = `${endHeight}px`;

  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    window.clearTimeout(timer);
    shell.removeEventListener("transitionend", onEnd);
    shell.style.removeProperty("height");
    shell.style.removeProperty("overflow");
    shell.style.removeProperty("transition");
    if (rangeMorphCleanup === finish) rangeMorphCleanup = null;
  };
  const onEnd = (event) => {
    if (event.target === shell && event.propertyName === "height") finish();
  };
  const timer = window.setTimeout(finish, 290);
  shell.addEventListener("transitionend", onEnd);
  rangeMorphCleanup = finish;
}

function renderRangeQuickJump() {
  const titleNode = $("rangeJumpYearTitle");
  const prevYearBtn = $("rangePrevYear");
  const nextYearBtn = $("rangeNextYear");
  const pickYearBtn = $("rangePickFullYear");
  const pickYearLabel = $("rangePickFullYearLabel");
  const matrixHost = $("rangeMonthMatrix");
  const resetBtn = $("rangeResetCurrent");
  if (!titleNode || !matrixHost) return;

  const today = startOfDay(getAnchorDate());
  const currentYear = today.getFullYear();
  const floorYear = periodFloorYear();
  const jumpYear = clamp(state.rangeJumpYear || currentYear, floorYear, currentYear);
  state.rangeJumpYear = jumpYear;

  titleNode.textContent = `${jumpYear}年`;
  if (prevYearBtn) prevYearBtn.disabled = jumpYear <= floorYear;
  if (nextYearBtn) nextYearBtn.disabled = jumpYear >= currentYear;

  const hasDataByMonth = transactionYearMonthHasData(jumpYear);
  const activeBounds = activePeriodBounds();
  const isYearSelected =
    state.period === "year" && activeBounds && activeBounds.start.getFullYear() === jumpYear;

  if (pickYearBtn && pickYearLabel) {
    pickYearBtn.classList.toggle("is-active", Boolean(isYearSelected));
    pickYearLabel.textContent = "选择全年";
  }

  const thisMonthStart = new Date(currentYear, today.getMonth(), 1);
  matrixHost.innerHTML = hasDataByMonth
    .map((hasData, monthIndex) => {
      const monthStart = new Date(jumpYear, monthIndex, 1);
      const isFuture = monthStart > thisMonthStart;
      const isCurrent = monthStart.getTime() === thisMonthStart.getTime();
      const isSelected =
        state.period === "month"
        && activeBounds
        && activeBounds.start.getFullYear() === jumpYear
        && activeBounds.start.getMonth() === monthIndex;
      const classes = ["range-month-cell"];
      if (hasData) classes.push("has-data");
      if (isCurrent) classes.push("is-current");
      if (isSelected) classes.push("is-active");
      return `
        <button
          class="${classes.join(" ")}"
          type="button"
          data-jump-month="${monthIndex}"
          aria-pressed="${isSelected ? "true" : "false"}"
          ${isFuture ? "disabled" : ""}
        >${monthIndex + 1}月</button>
      `;
    })
    .join("");

  if (resetBtn) {
    const unit = ["week", "month", "year"].includes(state.period) ? state.period : "month";
    const needsReset = state.period === "custom" || state.period === "all" || state.periodOffset < 0;
    resetBtn.textContent = unit === "week" ? "回到本周" : unit === "year" ? "回到今年" : "回到本月";
    resetBtn.classList.toggle("is-needed", needsReset);
    resetBtn.disabled = !needsReset;
  }
}

function shiftRangeJumpYear(delta) {
  const currentYear = getAnchorDate().getFullYear();
  const floorYear = periodFloorYear();
  const nextYear = clamp((state.rangeJumpYear || currentYear) + delta, floorYear, currentYear);
  if (nextYear === state.rangeJumpYear) return;
  state.rangeJumpYear = nextYear;
  renderRangeQuickJump();
}

function dateFromKey(key) {
  const [year, month, day] = String(key).split("-").map(Number);
  return new Date(year, month - 1, day);
}

/** 统一采用极简紧凑单月扁平日历，桌面与移动端体验一致且不遮挡主界面。 */
function isDualMonthView() {
  return false;
}

/** 哪天有交易——日期格下面那个点就靠它，选区间时不用盲猜哪段有数据。 */
function transactionDayMap() {
  const counts = new Map();
  analysisTransactions().forEach((tx) => {
    const paidAt = parseDate(tx.paid_at);
    if (Number.isNaN(paidAt.getTime())) return;
    const key = dateKey(paidAt);
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return counts;
}

/** 草稿态可能只点了起点，或者终点在起点之前，这里统一成规规矩矩的闭区间。 */
/*
 * 两份草稿必须分开：
 * - committed（默认）是「点出来」的那份，按下应用落地的就是它；
 * - preview 才把悬停那天算进去，只用来画日历和给个预读数。
 * 混成一份的后果是预览会变成应用值：预览一消失（手指移开、指针离开网格），
 * 按下去的区间就缩回起点那一天。
 */
function normalizedDraft({ preview = false } = {}) {
  const draft = state.rangeDraft;
  if (!draft?.start) return null;
  const hovered = preview && state.rangeHoverKey ? dateFromKey(state.rangeHoverKey) : null;
  const end = draft.end || hovered || draft.start;
  return end < draft.start ? { start: end, end: draft.start } : { start: draft.start, end };
}

/** 可见的月份不能越过当月：未来没有账可看。 */
function clampRangeCursor() {
  const today = startOfDay(getAnchorDate());
  const thisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const lastVisible = isDualMonthView() ? addMonths(state.rangeCursor, 1) : state.rangeCursor;
  if (lastVisible > thisMonth) {
    state.rangeCursor = isDualMonthView() ? addMonths(thisMonth, -1) : thisMonth;
  }
}

function renderMonthGrid(monthStart, dayCounts) {
  const today = startOfDay(getAnchorDate());
  const monthEnd = addMonths(monthStart, 1);
  const first = startOfWeek(monthStart);
  const weeks = Math.round((startOfWeek(addDays(monthEnd, -1)) - first) / (7 * 86400000)) + 1;

  const cells = [];
  for (let index = 0; index < weeks * 7; index += 1) {
    const day = addDays(first, index);
    // 邻月的日子留白而不是灰着显示：两个月的网格能对齐，也不会让人误点到隔壁月份。
    if (day < monthStart || day >= monthEnd) {
      cells.push(`<span class="range-day is-outside" aria-hidden="true"></span>`);
      continue;
    }
    const key = dateKey(day);
    const count = dayCounts.get(key) || 0;
    const classes = ["range-day"];
    if (count) classes.push("has-data");
    if (sameDay(day, today)) classes.push("is-today");
    cells.push(`
      <button
        class="${classes.join(" ")}"
        type="button"
        data-range-day="${key}"
        tabindex="-1"
        ${day > today ? "disabled" : ""}
        aria-label="${day.getFullYear()}年${day.getMonth() + 1}月${day.getDate()}日${count ? `，${count} 笔消费` : "，没有消费"}"
      >${day.getDate()}</button>
    `);
  }

  return `
    <div class="range-month">
      <div class="range-weekdays" aria-hidden="true">${RANGE_WEEKDAYS.map((day) => `<span>${day}</span>`).join("")}</div>
      <div class="range-grid">${cells.join("")}</div>
    </div>
  `;
}

function renderRangeMonths() {
  const host = $("rangeMonths");
  const titles = $("rangeMonthTitles");
  if (!host || !titles) return;
  const months = isDualMonthView() ? [state.rangeCursor, addMonths(state.rangeCursor, 1)] : [state.rangeCursor];
  const dayCounts = transactionDayMap();
  titles.innerHTML = months
    .map((month) => `<span>${month.getFullYear()}年${month.getMonth() + 1}月</span>`)
    .join("");
  host.innerHTML = months.map((month) => renderMonthGrid(month, dayCounts)).join("");
}

/** 选区只改 class，不重建网格——鼠标划过预览时才不会闪。 */
function paintRangeSelection() {
  const draft = normalizedDraft({ preview: true });
  const cells = Array.from(document.querySelectorAll("#rangeMonths [data-range-day]"));
  if (!draft) {
    // 取消选中之后得把上一次的高亮抹掉，否则日历上还留着一段「选中的样子」。
    cells.forEach((cell) => {
      cell.classList.remove("is-in-range", "is-start", "is-end", "is-single", "is-preview");
      cell.tabIndex = -1;
    });
    const first = cells.find((cell) => !cell.disabled);
    if (first) first.tabIndex = 0;
    return;
  }
  const pending = !state.rangeDraft.end;
  let hasTabStop = false;
  cells.forEach((cell) => {
    const day = dateFromKey(cell.dataset.rangeDay);
    const inRange = day >= draft.start && day <= draft.end;
    cell.classList.toggle("is-in-range", inRange);
    cell.classList.toggle("is-start", sameDay(day, draft.start));
    cell.classList.toggle("is-end", sameDay(day, draft.end));
    cell.classList.toggle("is-single", inRange && sameDay(draft.start, draft.end));
    cell.classList.toggle("is-preview", inRange && pending);
    const focused = cell.dataset.rangeDay === state.rangeFocusKey && !cell.disabled;
    cell.tabIndex = focused ? 0 : -1;
    if (focused) hasTabStop = true;
  });
  // 焦点日不在当前显示的月份里时，别让整块网格 Tab 不进来。
  if (!hasTabStop) {
    const fallback = cells.find((cell) => !cell.disabled);
    if (fallback) fallback.tabIndex = 0;
  }
}

/*
 * 「应用」这枚按钮必须自己说清楚这一下会应用什么。原来它永远只写「应用」：
 * 只点了起点（第二下没点上、或者又点回同一天）时，按下去会静默变成一天的区间——
 * 人以为选的是 9/1–9/4，结果只看到 9/1。现在按钮上写的就是实际会生效的那段。
 */
function formatSlashDate(date) {
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
}

function renderRangeSummary() {
  const node = $("rangeSummary");
  const apply = $("rangeApply");
  const startOut = $("rangeStartReadout");
  const endOut = $("rangeEndReadout");
  const committed = normalizedDraft();
  const draft = normalizedDraft({ preview: true });
  if (!node) return;

  if (!draft) {
    if (startOut) startOut.textContent = "未选择";
    if (endOut) endOut.textContent = "未选择";
    node.innerHTML = `<span>请点选起止日期</span>`;
    if (apply) {
      apply.disabled = true;
      apply.textContent = "确定";
    }
    return;
  }

  if (startOut) startOut.textContent = formatSlashDate(draft.start);
  if (endOut) endOut.textContent = state.rangeDraft.end || state.rangeHoverKey ? formatSlashDate(draft.end) : "选择终点";

  const bounds = { start: draft.start, end: addDays(draft.end, 1) };
  const days = Math.max(1, Math.round((bounds.end - bounds.start) / 86400000));

  // 按钮说的是 committed：悬停预览再长，按下去也只会落地已经点出来的那段。
  if (apply) {
    const committedDays = Math.max(
      1,
      Math.round((addDays(committed.end, 1) - committed.start) / 86400000),
    );
    apply.disabled = false;
    apply.textContent = committedDays === 1 ? "只应用这一天" : `应用这 ${committedDays} 天`;
  }

  if (!state.rangeDraft.end) {
    node.innerHTML = `<span>${state.rangeHoverKey ? `预览 ${days} 天 · 再点定终点` : "再点一天，或直接应用这一天"}</span>`;
    return;
  }
  node.innerHTML = `<b>已选 ${days} 天</b>`;
}

function renderRangePresets() {
  const host = $("rangePresets");
  if (!host) return;
  const draft = state.rangeDraft?.end ? normalizedDraft() : null;
  host.innerHTML = RANGE_PRESETS.map((preset) => {
    const range = presetRange(preset.id);
    const active = Boolean(draft && range && sameDay(draft.start, range.start) && sameDay(draft.end, range.end));
    return `
      <button class="range-preset${active ? " active" : ""}" type="button" data-range-preset="${preset.id}" aria-pressed="${active}">
        ${escapeHtml(preset.label)}
      </button>
    `;
  }).join("");
}

function updateRangeNavState() {
  const today = startOfDay(getAnchorDate());
  const thisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const lastVisible = isDualMonthView() ? addMonths(state.rangeCursor, 1) : state.rangeCursor;
  const next = $("rangeNextMonth");
  if (next) next.disabled = lastVisible >= thisMonth;
}

/*
 * 面板锚在 rail 底边下方。rail 在 1080px 以下会变成两行，
 * 用写死的 --rail-h 会被它盖住，所以每次渲染都按实测高度写一遍。
 */
function syncRangeAnchor() {
  const rail = document.querySelector(".rail");
  if (!rail) return;
  const bottom = Math.round(rail.getBoundingClientRect().bottom + 8);
  document.documentElement.style.setProperty("--range-anchor-top", `${bottom}px`);
  const control = $("periodControl");
  if (control && window.innerWidth > 720) {
    const rect = control.getBoundingClientRect();
    const width = Math.min(336, window.innerWidth - 32);
    const left = clamp(Math.round(rect.right - width), 16, Math.max(16, window.innerWidth - width - 16));
    document.documentElement.style.setProperty("--range-anchor-left", `${left}px`);
    document.documentElement.style.setProperty("--range-anchor-right", "auto");
  } else {
    document.documentElement.style.removeProperty("--range-anchor-left");
    document.documentElement.style.removeProperty("--range-anchor-right");
  }
}

function renderRangePicker() {
  syncRangeAnchor();
  setRangeModalTab(state.rangeModalTab);
  clampRangeCursor();
  renderRangeQuickJump();
  renderRangePresets();
  renderRangeMonths();
  paintRangeSelection();
  renderRangeSummary();
  updateRangeNavState();
}

/*
 * 日历该从哪个月排起。统一采用单月清爽网格，始终从靠近今天的那一头排起，
 * 避免点开「近30天」时把人扔在上个月，找不到当月日期。
 */
function rangeAnchorMonth(range) {
  const anchor = (isDualMonthView() ? range.start : range.end || range.start) || range.start;
  return new Date(anchor.getFullYear(), anchor.getMonth(), 1);
}

function openRangePicker() {
  const activeBounds = activePeriodBounds();
  const defaultDraft =
    state.customRange
    || (activeBounds ? { start: activeBounds.start, end: addDays(activeBounds.end, -1) } : null)
    || presetRange("last30");
  const today = startOfDay(getAnchorDate());
  const clampedEnd = defaultDraft.end > today ? today : defaultDraft.end;
  const base = { start: defaultDraft.start, end: clampedEnd < defaultDraft.start ? defaultDraft.start : clampedEnd };
  state.rangeModalTab = state.period === "month" || state.period === "year" ? "ym" : "custom";
  state.rangeJumpYear = activeBounds ? activeBounds.start.getFullYear() : today.getFullYear();
  state.rangeDraft = { start: base.start, end: base.end };
  state.rangeHoverKey = null;
  state.rangeFocusKey = dateKey(base.start);
  state.rangeCursor = rangeAnchorMonth(base);
  $("customPeriodBtn")?.setAttribute("aria-expanded", "true");
  renderRangePicker();
  openModal("rangeModal");
}

function pickRangeDay(key) {
  const day = dateFromKey(key);
  const draft = state.rangeDraft;
  state.rangeFocusKey = key;
  state.rangeHoverKey = null;
  // 已经有完整区间了就重开一轮；否则这一下补的是终点。
  if (!draft?.start || draft.end) state.rangeDraft = { start: day, end: null };
  else if (day < draft.start) state.rangeDraft = { start: day, end: draft.start };
  else state.rangeDraft = { start: draft.start, end: day };
  renderRangePresets();
  paintRangeSelection();
  renderRangeSummary();
}

function shiftRangeCursor(months) {
  state.rangeCursor = addMonths(state.rangeCursor, months);
  renderRangePicker();
}

function focusRangeDay(key) {
  const cell = document.querySelector(`#rangeMonths [data-range-day="${key}"]`);
  if (cell && !cell.disabled) cell.focus();
}

/** 让某一天所在的月份进入视野，方向键才能一路走出当前显示的月份。 */
function ensureRangeDayVisible(day) {
  const monthStart = new Date(day.getFullYear(), day.getMonth(), 1);
  const lastVisible = isDualMonthView() ? addMonths(state.rangeCursor, 1) : state.rangeCursor;
  if (monthStart < state.rangeCursor) state.rangeCursor = monthStart;
  else if (monthStart > lastVisible) {
    state.rangeCursor = isDualMonthView() ? addMonths(monthStart, -1) : monthStart;
  }
}

function moveRangeFocus(step, { unit = "day" } = {}) {
  const today = startOfDay(getAnchorDate());
  const current = state.rangeFocusKey ? dateFromKey(state.rangeFocusKey) : normalizedDraft()?.start;
  if (!current) return;
  let next =
    unit === "month"
      ? new Date(current.getFullYear(), current.getMonth() + step, current.getDate())
      : addDays(current, step);
  if (next > today) next = today;
  state.rangeFocusKey = dateKey(next);
  ensureRangeDayVisible(next);
  renderRangePicker();
  focusRangeDay(state.rangeFocusKey);
}

function handleRangeGridKeydown(event) {
  const moves = {
    ArrowLeft: [-1, "day"],
    ArrowRight: [1, "day"],
    ArrowUp: [-7, "day"],
    ArrowDown: [7, "day"],
    PageUp: [-1, "month"],
    PageDown: [1, "month"],
  };
  const move = moves[event.key];
  if (move) {
    event.preventDefault();
    moveRangeFocus(move[0], { unit: move[1] });
    return;
  }
  if (event.key === "Home" || event.key === "End") {
    const current = state.rangeFocusKey ? dateFromKey(state.rangeFocusKey) : null;
    if (!current) return;
    event.preventDefault();
    const weekStart = startOfWeek(current);
    moveRangeFocus(
      Math.round(((event.key === "Home" ? weekStart : addDays(weekStart, 6)) - current) / 86400000),
    );
  }
}

/* ------------------------------- 事件 ------------------------------- */

function wireInteractions() {
  window.addEventListener("cfo:open-evidence", (event) => {
    if (event.detail?.uid) openEvidence(event.detail.uid);
  });

  // 顶栏已经表达过关注哪个时间尺度与哪段历史，弹窗直接承接这个锚点，不强制弹回今天。
  const openTrendForPeriod = () => {
    const mode = trendModeForPeriod();
    state.trendMode = mode;
    const today = startOfDay(getAnchorDate());
    const bounds = activePeriodBounds();
    let keepTrendWindow = false;
    let trendTargetStart = null;
    if (bounds && (state.periodOffset < 0 || state.period === "custom")) {
      const targetPeriod = trendPeriodOf(bounds.start, mode);
      const targetLastDay = addDays(targetPeriod.end, -1);
      state.trendWindowEnd = targetLastDay >= today ? null : targetLastDay;
      keepTrendWindow = true;
      trendTargetStart = targetPeriod.start;
    } else {
      state.trendWindowEnd = null;
    }
    openModal("trendModal", { keepTrendWindow, trendTargetStart });
  };
  $("openTrendModal").addEventListener("click", openTrendForPeriod);
  $("heroSpark").addEventListener("click", () => {
    if (state.period === "all") {
      openModal("profileReportModal");
      return;
    }
    openTrendForPeriod();
  });
  $("openBudgetSettings").addEventListener("click", () => openModal("budgetModal"));
  wireAccount();

  wireCapture();
  $("clearChatButton").addEventListener("click", clearChatSession);
  $("expandChatButton").addEventListener("click", openChatExpanded);
  $("closeChatExpandButton").addEventListener("click", closeChatExpanded);
  $("copyLastAnswerButton").addEventListener("click", copyLastAnswer);
  $("chatLatestButton").addEventListener("click", scrollChatToLatest);
  $("backToTopButton").addEventListener("click", (event) => {
    event.preventDefault();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  $("chatMessages").addEventListener("scroll", updateChatLatestButton, { passive: true });

  $("chatExpandBackdrop").addEventListener("click", closeChatExpanded);

  $("refreshProfileReport").addEventListener("click", () => generateProfileReport(true));
  $("updateProfileReport").addEventListener("click", () => generateProfileReport(true));
  $("profileReportPrev").addEventListener("click", () => setProfileReportIndex(state.profileReportIndex - 1));
  $("profileReportNext").addEventListener("click", () => setProfileReportIndex(state.profileReportIndex + 1));
  $("profileReportDots").addEventListener("click", (event) => {
    const button = event.target.closest("[data-profile-index]");
    if (button) setProfileReportIndex(Number(button.dataset.profileIndex));
  });
  $("profileReportPages").addEventListener("click", (event) => {
    if (event.target.closest("[data-profile-retry]")) generateProfileReport(true);
    if (event.target.closest("[data-profile-ask]")) askFromProfileReport();
  });
  $("profileReportViewport").addEventListener("scroll", () => {
    if (state.profileReportScrollFrame) return;
    state.profileReportScrollFrame = requestAnimationFrame(() => {
      state.profileReportScrollFrame = null;
      const viewport = $("profileReportViewport");
      if (!viewport.clientWidth || !state.profileReportPageCount) return;
      const index = clamp(Math.round(viewport.scrollLeft / viewport.clientWidth), 0, state.profileReportPageCount - 1);
      if (index !== state.profileReportIndex) {
        state.profileReportIndex = index;
        $("profileReportProgress").textContent = `${index + 1} / ${state.profileReportPageCount}`;
        $("profileReportPrev").disabled = index === 0;
        $("profileReportNext").disabled = index === state.profileReportPageCount - 1;
        $("profileReportDots").querySelectorAll("button").forEach((button, buttonIndex) => {
          const active = buttonIndex === index;
          button.classList.toggle("is-active", active);
          button.setAttribute("aria-selected", active ? "true" : "false");
        });
      }
    });
  }, { passive: true });

  document.querySelectorAll("[data-modal-close]").forEach((button) => {
    button.addEventListener("click", () => closeModal(button.dataset.modalClose));
  });

  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) closeModal(backdrop.id);
    });
  });

  const evidenceDrawer = $("evidenceDrawer");
  window.visualViewport?.addEventListener("resize", fitOverlayViewport);
  window.visualViewport?.addEventListener("scroll", fitOverlayViewport);
  const viewer = $("receiptViewer");
  evidenceDrawer.addEventListener("error", (event) => {
    if (!event.target.matches?.("[data-receipt-open] img")) return;
    const content = $("evidenceContent");
    content.classList.remove("has-receipt");
    content.querySelector(".receipt-source")?.remove();
    content.querySelector(".receipt-source-entry")?.remove();
    content.querySelector(".receipt-no-image").hidden = false;
  }, true);
  evidenceDrawer.addEventListener("input", (event) => {
    if (!event.target.closest("[data-evidence-form]")) return;
    captureEvidenceDraftFields();
    if (["direction", "amount", "merchant", "paid_at"].includes(event.target.name)) updateReceiptSummary();
  });
  evidenceDrawer.addEventListener("click", async (event) => {
    const receipt = event.target.closest("[data-receipt-open]");
    if (receipt) {
      // 复用已加载的图片资源，浏览原图时保留表单和滚动位置。
      viewer.querySelector(".receipt-canvas").replaceChildren(receipt.querySelector("img").cloneNode());
      viewer.showModal();
      viewer.querySelector(".receipt-canvas").scrollTo(0, 0);
      return;
    }
    if (event.target.closest("[data-receipt-back]") || event.target === viewer) {
      viewer.close();
      return;
    }
    const copy = event.target.closest("[data-evidence-copy]");
    if (copy) {
      const value = copy.dataset.evidenceCopy === "uid" ? state.evidencePayload.transaction.transaction_uid : state.evidencePayload.ocr_text;
      showToast(await copyText(value) ? "已复制" : "复制失败，可选中文字手动复制");
      return;
    }
    if (state.evidenceSaving || state.evidenceDeleting) return;
    if (event.target.closest("[data-evidence-edit]")) {
      setEvidenceEditing(true);
      return;
    }
    if (event.target.closest("[data-evidence-cancel]")) {
      backFromEvidence();
      return;
    }
    if (event.target.closest("[data-evidence-category-trigger]")) {
      captureEvidenceDraftFields();
      state.evidenceCategoryPickerOpen = true;
      rerenderEvidenceEditView();
      const grid = $("evidenceContent").querySelector(".category-picker-grid");
      (grid.querySelector(".is-selected") || grid.querySelector("button"))?.focus();
      return;
    }
    const categoryPick = event.target.closest("[data-evidence-category-pick]");
    if (categoryPick) {
      state.evidenceDraftCategory = categoryPick.dataset.evidenceCategoryPick;
      leaveCategoryPicker();
      return;
    }
    if (event.target.closest("[data-evidence-delete]")) {
      setDeleteConfirmation(true);
      $("evidenceContent").querySelector("[data-evidence-delete-cancel]")?.focus();
      return;
    }
    if (event.target.closest("[data-evidence-delete-cancel]")) {
      backFromEvidence();
      return;
    }
    if (event.target.closest("[data-evidence-delete-confirm]")) {
      deleteActiveTransaction();
      return;
    }
    if (event.target === $("evidenceDrawer") || event.target.closest("[data-drawer-close]")) backFromEvidence();
  });

  // 表单是 innerHTML 重绘出来的，只能在抽屉上做事件委托。
  $("evidenceDrawer").addEventListener("submit", (event) => {
    const form = event.target.closest("[data-evidence-form]");
    if (!form) return;
    event.preventDefault();
    saveEvidenceEdits(form);
  });


  $("newCategoryButton").addEventListener("click", () => {
    state.categoryDraftNew = true;
    state.categorySelectedId = null;
    state.categoryConfirm = null;
    state.categoryStatus = "";
    $("categoryModal").classList.add("is-mobile-editing");
    renderCategoryManager();
    $("categoryNameInput")?.focus();
  });

  $("categorySearchInput").addEventListener("input", (event) => {
    state.categorySearch = event.target.value;
    renderCategoryList();
  });

  $("categoryModal").addEventListener("click", async (event) => {
    const select = event.target.closest("[data-category-select]");
    if (select) {
      state.categoryDraftNew = false;
      state.categorySelectedId = select.dataset.categorySelect;
      state.categoryConfirm = null;
      state.categoryStatus = "";
      $("categoryModal").classList.add("is-mobile-editing");
      renderCategoryManager();
      return;
    }
    if (event.target.closest("[data-category-back]")) {
      $("categoryModal").classList.remove("is-mobile-editing");
      return;
    }
    const move = event.target.closest("[data-category-move]");
    if (move && !move.disabled) {
      const previous = state.categories.filter((item) => item.is_primary).sort((a, b) => a.primary_order - b.primary_order).map((item) => item.id);
      const index = previous.indexOf(move.dataset.categoryId);
      const target = move.dataset.categoryMove === "up" ? index - 1 : index + 1;
      if (index < 0 || target < 0 || target >= previous.length) return;
      const next = [...previous];
      [next[index], next[target]] = [next[target], next[index]];
      state.categories.forEach((item) => { if (next.includes(item.id)) item.primary_order = next.indexOf(item.id); });
      const tops = captureCategoryRowTops();
      renderCategoryList();
      playCategoryReorder(tops);
      await savePrimaryOrder(next, previous);
      // 移到头之后同方向那枚会变禁用，焦点不能就这么掉在地上，交给反方向那枚。
      const moved = (direction) =>
        document.querySelector(`[data-category-id="${CSS.escape(move.dataset.categoryId)}"][data-category-move="${direction}"]`);
      const same = moved(move.dataset.categoryMove);
      (same && !same.disabled ? same : moved(move.dataset.categoryMove === "up" ? "down" : "up"))?.focus();
      return;
    }
    if (event.target.closest("[data-category-toggle-enabled]")) {
      state.categoryConfirm = "enabled";
      renderCategoryEditor();
      return;
    }
    if (event.target.closest("[data-category-delete]")) {
      state.categoryConfirm = "delete";
      renderCategoryEditor();
      return;
    }
    if (event.target.closest("[data-category-confirm-cancel]")) {
      state.categoryConfirm = null;
      renderCategoryEditor();
      return;
    }
    const confirm = event.target.closest("[data-category-confirm-action]");
    if (confirm) {
      if (confirm.dataset.categoryConfirmAction === "delete") {
        try {
          setCategoryStatus("正在删除…", "pending");
          await categoryRequest(`./api/categories/${encodeURIComponent(state.categorySelectedId)}`, { method: "DELETE" });
          state.categorySelectedId = null;
          state.categoryConfirm = null;
          await reloadCategories();
          state.categoryStatus = "";
          renderAll();
        } catch (error) {
          setCategoryStatus(recoveryMessage(error, "删除分类"), "error");
        }
      } else {
        const item = categoryById(state.categorySelectedId);
        await patchSelectedCategory({ is_enabled: !item.is_enabled }, item.is_enabled ? "停用分类" : "恢复分类");
      }
    }
  });

  $("categoryModal").addEventListener("change", async (event) => {
    if (!event.target.matches("[data-category-primary]")) return;
    const checkbox = event.target;
    const requested = checkbox.checked;
    const row = checkbox.closest(".category-toggle-row");
    checkbox.disabled = true;
    const saved = await patchSelectedCategory({ is_primary: requested }, "更新常用分类");
    if (!saved && document.contains(checkbox)) {
      checkbox.checked = !requested;
      checkbox.disabled = false;
      // 顶部状态条离这个开关太远，勾选时人不会往上看。超限是唯一"点了却像没反应"的情形，
      // 在原地再提醒一次：轻提示 + 抖一下，眼睛不用挪地方。
      if (state.categoryLastError?.code === "primary_limit") {
        showToast(state.categoryLastError.message, "error");
        shakeElement(row);
      }
    }
  });

  $("categoryModal").addEventListener("dragstart", (event) => {
    const row = event.target.closest('[draggable="true"][data-category-row]');
    if (!row) return;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", row.dataset.categoryRow);
    row.classList.add("is-dragging");
  });

  $("categoryModal").addEventListener("dragend", (event) => {
    event.target.closest("[data-category-row]")?.classList.remove("is-dragging");
  });

  $("categoryModal").addEventListener("dragover", (event) => {
    if (event.target.closest('[draggable="true"][data-category-row]')) event.preventDefault();
  });

  $("categoryModal").addEventListener("drop", async (event) => {
    const target = event.target.closest('[draggable="true"][data-category-row]');
    if (!target) return;
    event.preventDefault();
    const sourceId = event.dataTransfer.getData("text/plain");
    const targetId = target.dataset.categoryRow;
    if (!sourceId || sourceId === targetId) return;
    const previous = state.categories.filter((item) => item.is_primary).sort((a, b) => a.primary_order - b.primary_order).map((item) => item.id);
    const next = previous.filter((id) => id !== sourceId);
    next.splice(next.indexOf(targetId), 0, sourceId);
    state.categories.forEach((item) => { if (next.includes(item.id)) item.primary_order = next.indexOf(item.id); });
    renderCategoryList();
    await savePrimaryOrder(next, previous);
  });

  $("categoryModal").addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-category-form]");
    if (!form) return;
    event.preventDefault();
    const errorNode = form.querySelector("[data-category-error]");
    const values = Object.fromEntries(new FormData(form).entries());
    values.display_name = String(values.display_name || "").trim();
    if (!values.display_name) {
      errorNode.textContent = "请填写分类名称。";
      errorNode.hidden = false;
      $("categoryNameInput")?.focus();
      return;
    }
    errorNode.hidden = true;
    if (form.dataset.mode === "create") {
      try {
        setCategoryStatus("正在创建…", "pending");
        const payload = await categoryRequest("./api/categories", { method: "POST", body: JSON.stringify(values) });
        state.categoryDraftNew = false;
        state.categorySelectedId = payload.category.id;
        await reloadCategories();
        setCategoryStatus("已创建", "success");
        renderAll();
      } catch (error) {
        errorNode.textContent = recoveryMessage(error, "创建分类");
        errorNode.hidden = false;
      }
    } else {
      await patchSelectedCategory(values);
    }
  });

  // 弹窗内、空态里出现的「打开某个弹窗」按钮
  document.addEventListener("click", (event) => {
    const trigger = event.target.closest("[data-open-modal]");
    if (!trigger) return;
    const target = trigger.dataset.openModal;
    const current = trigger.closest(".modal-backdrop");
    if (current && current.id !== target) closeModal(current.id);
    openModal(target, { captureMode: trigger.dataset.captureMode });
  });

  $("trendModeControl").addEventListener("click", (event) => {
    const button = event.target.closest("[data-trend-mode]");
    if (!button) return;
    state.trendMode = button.dataset.trendMode;
    renderTrendModal();
  });

  $("trendModeControl").addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    const buttons = Array.from($("trendModeControl").querySelectorAll("[data-trend-mode]"));
    const index = buttons.findIndex((node) => node.dataset.trendMode === state.trendMode);
    const next = buttons[(index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length];
    event.preventDefault();
    state.trendMode = next.dataset.trendMode;
    renderTrendModal();
    $("trendModeControl").querySelector(`[data-trend-mode="${next.dataset.trendMode}"]`)?.focus();
  });

  const showTrendTooltip = (index, anchorRect) => {
    const item = state.activeTrendSeries[index];
    const tooltip = $("trendTooltip");
    if (!item) return;
    const rect = $("trendChart").getBoundingClientRect();
    tooltip.innerHTML = `
      <strong>${escapeHtml(item.title)}</strong>
      <span>${escapeHtml(formatMoney(item.amount))}</span>
      ${item.overBudget ? `<small class="trend-tooltip-warning">超出${escapeHtml(item.budgetLabel)} ${escapeHtml(formatMoney(item.overBy))}</small>` : ""}
    `;
    tooltip.hidden = false;
    tooltip.style.visibility = "hidden";

    const tooltipRect = tooltip.getBoundingClientRect();
    const gap = 16;
    const margin = 8;
    const pointerX = anchorRect.x - rect.left;
    const pointerY = anchorRect.y - rect.top;
    let left = pointerX + gap;
    let top = pointerY - tooltipRect.height - gap;

    if (left + tooltipRect.width > rect.width - margin) left = pointerX - tooltipRect.width - gap;
    if (top < margin) top = pointerY + gap;

    tooltip.style.left = `${clamp(left, margin, rect.width - tooltipRect.width - margin)}px`;
    tooltip.style.top = `${clamp(top, margin, rect.height - tooltipRect.height - margin)}px`;
    tooltip.style.visibility = "visible";
  };

  $("trendChart").addEventListener("pointermove", (event) => {
    const target = event.target.closest("[data-trend-index]");
    if (!target) {
      $("trendTooltip").hidden = true;
      return;
    }
    showTrendTooltip(Number(target.dataset.trendIndex), { x: event.clientX, y: event.clientY });
  });

  $("trendChart").addEventListener("pointerleave", () => {
    $("trendTooltip").hidden = true;
  });

  // 点柱子选中那一期，下钻区和右栏跟着换；点图表空白处回到默认那一期。
  $("trendChart").addEventListener("click", (event) => {
    const slot = event.target.closest(".trend-slot");
    setTrendSelection(slot ? Number(slot.dataset.trendIndex) : null);
  });

  // <g role="button"> 不像原生按钮那样把回车翻译成 click，得自己接。
  $("trendChart").addEventListener("keydown", (event) => {
    if (!["Enter", " "].includes(event.key)) return;
    const slot = event.target.closest(".trend-slot");
    if (!slot) return;
    event.preventDefault();
    setTrendSelection(Number(slot.dataset.trendIndex));
  });

  // 下钻区和右栏的按钮都是每次重画的，统一在外层容器上委托。
  const handleTrendDrilldownClick = (event) => {
    const shift = event.target.closest("[data-trend-shift]");
    if (shift) {
      const step = Number(shift.dataset.trendShift);
      shiftTrendPeriod(step);
      // 整块重画过，按钮换了新节点；焦点接回同方向的翻页键，到头了就交给另一侧。
      const pager = $("trendDetail");
      (pager.querySelector(`[data-trend-shift="${step}"]:not([disabled])`) || pager.querySelector("[data-trend-shift]:not([disabled])"))
        ?.focus({ preventScroll: true });
      return;
    }
    if (event.target.closest("[data-trend-reset]")) {
      resetTrendToCurrent();
      $("trendDetail").querySelector("[data-trend-shift]:not([disabled])")?.focus({ preventScroll: true });
      return;
    }
    const jump = event.target.closest("[data-trend-jump]");
    if (jump) {
      jumpFromTrend(jump.dataset.trendJump);
      return;
    }
    const day = event.target.closest("[data-trend-day]");
    if (day) {
      selectTrendDay(day.dataset.trendDay);
      revealTrendSidePanel();
      return;
    }
    const monthBtn = event.target.closest("[data-trend-month]");
    if (monthBtn) {
      selectTrendMonth(monthBtn.dataset.trendMonth);
      revealTrendSidePanel();
      return;
    }
    const transaction = event.target.closest("[data-transaction-uid]");
    if (transaction) openEvidence(transaction.dataset.transactionUid, transaction);
  };
  $("trendDetail").addEventListener("click", handleTrendDrilldownClick);
  $("trendSidePanel").addEventListener("click", handleTrendDrilldownClick);

  // 年度月历 / 月日历 / 七天卡是一组：Tab 进来一次，方向键在格子之间走，走到哪选到哪。
  $("trendDetail").addEventListener("keydown", (event) => {
    const monthCell = event.target.closest("[data-trend-month]");
    if (monthCell && state.trendMode === "year") {
      const [y, m] = String(monthCell.dataset.trendMonth).split("-").map(Number);
      const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 }[event.key];
      if (!delta) return;
      const nextIndex = m - 1 + delta;
      if (nextIndex < 0 || nextIndex > 11) return;
      event.preventDefault();
      const nextKey = monthKeyFromParts(y, nextIndex);
      const target = $("trendDetail").querySelector(`[data-trend-month="${nextKey}"]:not([disabled])`);
      if (!target) return;
      selectTrendMonth(nextKey);
      target.focus();
      return;
    }
    const cell = event.target.closest("[data-trend-day]");
    if (!cell) return;
    const rowStep = state.trendMode === "month" ? 7 : 0;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -rowStep, ArrowDown: rowStep }[event.key];
    if (!step) return;
    event.preventDefault();
    const key = dateKey(addDays(dateFromKey(cell.dataset.trendDay), step));
    const target = $("trendDetail").querySelector(`[data-trend-day="${key}"]:not([disabled])`);
    if (!target) return;
    selectTrendDay(key);
    target.focus();
  });

  // 回到当前：窗口翻到过去时也一起拉回来。
  $("trendBudgetReset").addEventListener("click", resetTrendToCurrent);

  // 键盘用户也能读到每根柱子的数值
  $("trendChart").addEventListener(
    "focusin",
    (event) => {
      const slot = event.target.closest(".trend-slot");
      if (!slot) return;
      const box = slot.querySelector(".trend-col").getBoundingClientRect();
      showTrendTooltip(Number(slot.dataset.trendIndex), { x: box.left + box.width / 2, y: box.top });
    },
    true,
  );

  $("trendChart").addEventListener(
    "focusout",
    () => {
      $("trendTooltip").hidden = true;
    },
    true,
  );

  $("budgetForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const inputs = [
      { id: "dayBudgetInput", name: "日预算" },
      { id: "weekBudgetInput", name: "周预算" },
      { id: "monthBudgetInput", name: "月预算" },
    ];
    clearBudgetError();

    const invalid = inputs.find(({ id }) => {
      const raw = $(id).value.trim();
      return raw !== "" && !(Number(raw) >= 0);
    });
    if (invalid) {
      const error = $("budgetError");
      error.textContent = `${invalid.name}需要是 0 或更大的数字。`;
      error.hidden = false;
      $(invalid.id).closest(".field-control").classList.add("has-error");
      $(invalid.id).focus();
      return;
    }

    saveBudgets({
      day: Math.max(0, Number($("dayBudgetInput").value || 0)),
      week: Math.max(0, Number($("weekBudgetInput").value || 0)),
      month: Math.max(0, Number($("monthBudgetInput").value || 0)),
    });
    closeModal("budgetModal");
    showToast("预算已更新");
  });

  $("budgetForm").addEventListener("input", clearBudgetError);

  $("resetBudgetButton").addEventListener("click", () => {
    saveBudgets({ ...defaultBudgets });
    renderBudgetForm();
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      const overlay = document.querySelector(".opening-overlay");
      if (overlay && document.body.classList.contains("motion-running")) {
        window.skipCfoOpening?.();
        return;
      }
      if (!$("evidenceDrawer").hidden) {
        if ($("receiptViewer").open) return;
        const disclosure = document.activeElement?.closest(".receipt-disclosure[open]");
        if (disclosure) {
          disclosure.open = false;
          disclosure.querySelector("summary").focus();
        } else backFromEvidence();
        return;
      }
      if (state.voiceActive) {
        cancelVoiceRecording();
        return;
      }
      const modal = topmostOpenModal();
      if (modal) {
        closeModal(modal.id);
        return;
      }
      if (state.chatExpanded) {
        closeChatExpanded();
        return;
      }
      return;
    }

    if ($("receiptViewer").open) return;
    const profileOpen = $("evidenceDrawer").hidden && !$("profileReportModal").hidden;
    const tag = document.activeElement?.tagName;
    if (profileOpen && tag !== "INPUT" && tag !== "TEXTAREA" && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      setProfileReportIndex(state.profileReportIndex + (event.key === "ArrowRight" ? 1 : -1));
      return;
    }

    trapFocus(event);

    // "/" 聚焦提问框；输入态里不劫持
    if (event.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && !state.voiceActive) {
      event.preventDefault();
      $("chatInput").focus();
    }
  });

  document.querySelector(".period-units")?.addEventListener("click", (event) => {
    const button = event.target.closest(".period-btn");
    if (button) selectPeriod(button);
  });

  document.querySelector(".period-units")?.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const buttons = periodButtons();
    const index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? buttons[0]
        : event.key === "End"
          ? buttons[buttons.length - 1]
          : buttons[(index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length];
    selectPeriod(next, { focus: true });
  });

  $("periodStepPrev")?.addEventListener("click", () => stepPeriod(-1));
  $("periodStepNext")?.addEventListener("click", () => stepPeriod(1));
  $("customPeriodBtn")?.addEventListener("click", () => openRangePicker());
  $("periodClear").addEventListener("click", () => clearCustomRange({ focus: true }));

  $("rangeTabs")?.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-range-tab]");
    if (!tab) return;
    setRangeModalTab(tab.dataset.rangeTab, { animate: true });
  });

  $("rangeTabs")?.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    setRangeModalTab(state.rangeModalTab === "ym" ? "custom" : "ym", { focus: true, animate: true });
  });

  $("rangeResetCurrent")?.addEventListener("click", () => {
    closeModal("rangeModal");
    resetPeriodOffset();
  });

  $("rangePrevYear")?.addEventListener("click", () => shiftRangeJumpYear(-1));
  $("rangeNextYear")?.addEventListener("click", () => shiftRangeJumpYear(1));
  $("rangePickFullYear")?.addEventListener("click", () => {
    const anchorYear = getAnchorDate().getFullYear();
    const targetYear = state.rangeJumpYear || anchorYear;
    closeModal("rangeModal");
    jumpToNaturalPeriod("year", targetYear - anchorYear);
  });
  $("rangeMonthMatrix")?.addEventListener("click", (event) => {
    const cell = event.target.closest("[data-jump-month]");
    if (!cell || cell.disabled) return;
    const today = startOfDay(getAnchorDate());
    const targetYear = state.rangeJumpYear || today.getFullYear();
    const targetMonth = Number(cell.dataset.jumpMonth);
    const offset = (targetYear - today.getFullYear()) * 12 + (targetMonth - today.getMonth());
    closeModal("rangeModal");
    jumpToNaturalPeriod("month", offset);
  });

  $("rangePresets").addEventListener("click", (event) => {
    const button = event.target.closest("[data-range-preset]");
    if (!button) return;
    // 再点一次选中的那枚就是取消选中：之前点了没反应，看着像卡住了。
    if (button.getAttribute("aria-pressed") === "true") {
      state.rangeDraft = null;
      state.rangeHoverKey = null;
      renderRangePicker();
      return;
    }
    const range = presetRange(button.dataset.rangePreset);
    if (!range) return;
    state.rangeDraft = { start: range.start, end: range.end };
    state.rangeHoverKey = null;
    state.rangeFocusKey = dateKey(range.start);
    state.rangeCursor = rangeAnchorMonth(range);
    renderRangePicker();
  });

  $("rangePrevMonth").addEventListener("click", () => shiftRangeCursor(-1));
  $("rangeNextMonth").addEventListener("click", () => shiftRangeCursor(1));

  const rangeMonths = $("rangeMonths");
  rangeMonths.addEventListener("click", (event) => {
    const cell = event.target.closest("[data-range-day]");
    if (cell && !cell.disabled) pickRangeDay(cell.dataset.rangeDay);
  });

  /*
   * 只点了起点时，划过哪天就预览到哪天——但这套只接给真有指针的设备。
   * 触摸屏上 iOS 会在点按时先发 mouseover：第二下的 click 一旦被吞掉，
   * 草稿里其实还没有终点，小结却已经被这条预览撑成了一整段；等手指移向「应用」，
   * 网格的 mouseleave 把预览清掉，按下去落地的就只剩起点那一天。
   */
  if (window.matchMedia?.("(hover: hover)").matches) {
    rangeMonths.addEventListener("mouseover", (event) => {
      if (state.rangeDraft?.end) return;
      const cell = event.target.closest("[data-range-day]");
      if (!cell || cell.disabled || state.rangeHoverKey === cell.dataset.rangeDay) return;
      state.rangeHoverKey = cell.dataset.rangeDay;
      paintRangeSelection();
      renderRangeSummary();
    });

    rangeMonths.addEventListener("mouseleave", () => {
      if (!state.rangeHoverKey) return;
      state.rangeHoverKey = null;
      paintRangeSelection();
      renderRangeSummary();
    });
  }

  rangeMonths.addEventListener("keydown", handleRangeGridKeydown);

  $("rangeCancel").addEventListener("click", () => closeModal("rangeModal"));

  $("rangeApply").addEventListener("click", () => {
    const draft = normalizedDraft();
    closeModal("rangeModal");
    if (draft) applyCustomRange(draft);
  });

  window.addEventListener("resize", () => {
    syncPeriodButtons();
    moveFilterThumb();
    // 轨道是否溢出只有量过才知道，宽度一变就要重量一次。
    syncTrackOverflow();
    // 单月 ↔ 双月是断点切换的，面板开着时要跟着重画。
    if (!$("rangeModal").hidden) renderRangePicker();
  });

  $("decisionFeed").addEventListener("click", (event) => {
    const button = event.target.closest("[data-decision-action]");
    if (!button) return;
    const { decisionAction, category, merchant, uid, mode, question } = button.dataset;
    if (decisionAction === "ask") {
      askFromInsight(question);
      return;
    }
    if (decisionAction === "evidence") {
      openEvidence(uid, button);
      return;
    }
    if (decisionAction === "trend") {
      if (mode) state.trendMode = mode;
      openModal("trendModal");
      return;
    }
    if (decisionAction === "ledger") focusLedger({ category, merchant });
  });

  $("categoryStack").addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-category-stack-toggle]");
    if (toggle) {
      const fromFoot = toggle.dataset.categoryStackToggle === "foot";
      state.categoryStackExpanded = fromFoot ? false : !state.categoryStackExpanded;
      syncCategoryStackOverflowState();
      if (fromFoot) {
        const overflow = toggle.closest(".category-stack-overflow");
        if (overflow && overflow.getBoundingClientRect().top < 84) {
          overflow.scrollIntoView({
            behavior: prefersReducedMotion() ? "auto" : "smooth",
            block: "nearest",
          });
        }
      }
      return;
    }
    const row = event.target.closest("[data-category-jump]");
    if (!row) return;
    const category = row.dataset.categoryJump;
    if (state.filter !== category) {
      focusLedger({ category });
      return;
    }
    // 再点已选中的那一行＝撤销这次筛选，人还留在原地，不再滚走。
    state.filter = "all";
    state.ledgerPage = 1;
    renderFilters();
    renderTransactions();
    window.refreshCfoMotion?.({ scope: "ledger", quiet: true });
  });

  // 手机上没有悬停：手指按住（包括按住拖动）时给这一行套上和选中同款的胶囊，松手即撤，
  // 和首屏「现金流」被按住时的反馈一致。用 touch 事件而不是 pointer：一旦开始滚动，
  // 浏览器会对 pointer 发 pointercancel，胶囊会在拖动中途消失。
  const clearCategoryPress = () => {
    document.querySelectorAll("#categoryStack .is-pressing").forEach((row) => row.classList.remove("is-pressing"));
  };
  $("categoryStack").addEventListener("touchstart", (event) => {
    event.target.closest("[data-category-jump]")?.classList.add("is-pressing");
  }, { passive: true });
  $("categoryStack").addEventListener("touchend", clearCategoryPress, { passive: true });
  $("categoryStack").addEventListener("touchcancel", clearCategoryPress, { passive: true });

  // 账本选中了某个分类时（不管本期有没有记录、支出去向里有没有这一行），点页面上的空白处＝撤销选中，
  // 支出去向的选中态跟着同步取消。
  // 控件、账本的内容区（分段底槽、更多分类弹层、交易表格含空状态、分页、待订正）和弹窗都不算空白：
  // 人跳到账本后在里面点来点去，不能把刚筛好的结果弄丢；账本里要撤销有现成入口（再点一次选中段、空状态里的「清掉筛选」）。
  // 但账本标题栏和各块之间的留白算空白：之前把整个 #ledger 排除，标题右边那片看着是空白，
  // 点偏上落到 <main> 会撤销、点偏下落到标题栏不撤销，像是「时灵时不灵」。
  // tabindex 只认可聚焦的：<main> 为了「跳到主要内容」带着 tabindex="-1"，算进来就整页都不是空白了。
  document.addEventListener("click", (event) => {
    if (state.filter === "all") return;
    // 这一下是用来收起「更多分类」弹层的，只收弹层，不顺手把分类也清掉。
    if (event === filterPopoverDismissClick) return;
    if (event.target.closest('button, a, input, select, textarea, label, summary, [role="button"], [tabindex]:not([tabindex="-1"]), .filter-track, .filter-popover, #correctionQueue, #ledger .table-wrap, #ledgerPagination, .modal-backdrop')) return;
    state.filter = "all";
    state.ledgerPage = 1;
    renderFilters();
    renderTransactions();
    window.refreshCfoMotion?.({ scope: "ledger", quiet: true });
  });

  // 悬停联动只认真实指针和键盘聚焦。手机上一次轻点会补发模拟的 mouseover，按钮也会留着焦点，
  // 却永远等不到 mouseleave：再点一次取消选中后，构成条那一段还会一直亮着。
  const linkCompositionSegment = (event) => {
    highlightCompositionSegment(event.target.closest("[data-category-jump]")?.dataset.segKey || "");
  };
  $("categoryStack").addEventListener("pointerover", (event) => {
    if (event.pointerType !== "touch") linkCompositionSegment(event);
  });
  $("categoryStack").addEventListener("pointerleave", () => highlightCompositionSegment());
  $("categoryStack").addEventListener("focusin", (event) => {
    if (event.target.matches(":focus-visible")) linkCompositionSegment(event);
  });
  $("categoryStack").addEventListener("focusout", (event) => {
    if (!$("categoryStack").contains(event.relatedTarget)) highlightCompositionSegment();
  });

  $("filterBar").addEventListener("input", (event) => {
    const input = event.target.closest("[data-filter-search]");
    if (!input) return;
    state.ledgerFilterSearch = input.value;
    updateFilterPopoverBody();
  });

  $("filterBar").addEventListener("keydown", (event) => {
    const input = event.target.closest("[data-filter-search]");
    if (!input) return;
    if (event.key === "Escape" && input.value) {
      event.preventDefault();
      event.stopPropagation();
      state.ledgerFilterSearch = "";
      input.value = "";
      updateFilterPopoverBody();
      return;
    }
    if (event.key === "Enter" && input.value.trim()) {
      const first = $("filterBar").querySelector(".filter-popover [data-filter]");
      if (first) {
        event.preventDefault();
        first.click();
      }
    }
  });

  $("filterBar").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-filter-search-clear")) {
      state.ledgerFilterSearch = "";
      const input = $("filterBar").querySelector("[data-filter-search]");
      if (input) {
        input.value = "";
        input.focus({ preventScroll: true });
      }
      updateFilterPopoverBody();
      return;
    }
    if (button.hasAttribute("data-category-manage")) {
      setFilterPopoverOpen(false);
      openModal("categoryModal");
      return;
    }
    if (button.dataset.filterAction === "toggle-more") {
      setFilterPopoverOpen(!state.ledgerFilterExpanded);
      return;
    }
    if (button.hasAttribute("data-clear-merchant")) {
      state.merchantFocus = "";
      state.ledgerPage = 1;
      renderFilters();
      renderTransactions();
      window.refreshCfoMotion?.({ scope: "ledger" });
      return;
    }
    if (!button.dataset.filter) return;
    // 手动选分类＝重新划定范围，之前带过来的商户约束到此为止。
    state.merchantFocus = "";
    // 再点一次已选中的分类＝取消筛选，回到「全部」。
    state.filter = button.dataset.filter === state.filter ? "all" : button.dataset.filter;
    // 筛选栏里直接点的胶囊本来就在视野内，不挪位置；从弹层选的可能排在屏幕外，提到前面。
    state.ledgerFilterPromoted = Boolean(button.closest(".filter-popover"));
    state.ledgerFilterExpanded = false;
    state.ledgerFilterSearch = "";
    state.ledgerPage = 1;
    renderFilters();
    renderTransactions();
    window.refreshCfoMotion?.({ scope: "ledger" });
  });

  $("ledgerAmountSort").addEventListener("click", () => {
    state.ledgerAmountSort = AMOUNT_SORT_CYCLE[state.ledgerAmountSort] || "date";
    state.ledgerPage = 1;
    renderTransactions();
    window.refreshCfoMotion?.({ scope: "ledger" });
  });

  // 空态里的「查看全部分类」也走同一条路径
  $("transactionList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-filter]");
    if (button) {
      state.filter = button.dataset.filter;
      state.merchantFocus = "";
      state.ledgerPage = 1;
      renderFilters();
      renderTransactions();
      return;
    }
    const transaction = event.target.closest("[data-transaction-uid]");
    if (transaction) openEvidence(transaction.dataset.transactionUid, transaction);
  });

  $("transactionList").addEventListener("keydown", (event) => {
    if (!['Enter', ' '].includes(event.key)) return;
    const transaction = event.target.closest("[data-transaction-uid]");
    if (!transaction) return;
    event.preventDefault();
    openEvidence(transaction.dataset.transactionUid, transaction);
  });

  $("correctionQueue").addEventListener("click", (event) => {
    const transaction = event.target.closest("[data-transaction-uid]");
    if (transaction) openEvidence(transaction.dataset.transactionUid, transaction);
  });

  // 捕获阶段：#filterBar 自己的处理器会重建 innerHTML，冒泡时 target 已脱离文档，
  // closest("#filterBar") 就永远是 null 了。
  document.addEventListener(
    "click",
    (event) => {
      if (!state.ledgerFilterExpanded) return;
      // 底槽和弹层里的点击归它们自己的处理器；筛选栏其余的留白和页面别处一样，点了收起弹层。
      if (event.target.closest?.(".filter-track, .filter-popover, [data-category-manage]")) return;
      filterPopoverDismissClick = event;
      setFilterPopoverOpen(false);
    },
    true,
  );

  // 弹层开着时 Esc 收起，焦点回到「更多分类」，键盘用户不会迷路。
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !state.ledgerFilterExpanded || !$("evidenceDrawer").hidden) return;
    setFilterPopoverOpen(false);
    $("filterBar").querySelector('[data-filter-action="toggle-more"]')?.focus({ preventScroll: true });
  });

  $("ledgerPagination").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.disabled || !button.dataset.pageAction) return;
    if (button.dataset.pageAction === "prev") state.ledgerPage -= 1;
    if (button.dataset.pageAction === "next") state.ledgerPage += 1;
    renderTransactions();
    document.querySelector(".table-wrap")?.scrollIntoView({ block: "nearest" });
    window.refreshCfoMotion?.({ scope: "ledger" });
  });

  $("ledgerPagination").addEventListener("submit", (event) => {
    const form = event.target.closest("[data-page-jump-form]");
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector("input");
    const requestedPage = Number.parseInt(input?.value || "", 10);
    const maxPage = Number.parseInt(input?.max || "1", 10);
    if (!Number.isFinite(requestedPage)) return;
    state.ledgerPage = Math.min(Math.max(requestedPage, 1), maxPage);
    renderTransactions();
    window.refreshCfoMotion?.({ scope: "ledger" });
  });

  updateQuickPrompts();
  $("rerollPrompts").addEventListener("click", () => {
    rollPrompts({ exclude: state.promptPicks });
    state.promptRailPulse = true;
    renderPromptRail();
    window.refreshCfoMotion?.({ scope: "global", quiet: true });
  });

  // 委托在 .chat-foot 上：三档轨道都在里面，一个处理器全覆盖。
  document.querySelector(".chat-foot").addEventListener("click", (event) => {
    const tab = event.target.closest("[data-prompt-tab]");
    if (tab) {
      selectPromptTab(tab.dataset.promptTab);
      return;
    }
    const button = event.target.closest("button[data-question]");
    if (!button || button.disabled) return;
    submitQuestion(button.dataset.question, { scoped: button.dataset.questionScope !== "free" });
  });

  // 分段自己的宽度会变（窄屏收成图标、「猜你想问」长出 / 收起、字体晚到），滑块得跟着贴住选中档。
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => movePromptThumb()).observe(document.querySelector(".prompt-tabs"));
  }

  // tablist 的标准键盘行为：左右在三档间走，Home/End 跳到两端。
  document.querySelector(".prompt-tabs").addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const tabs = Array.from(document.querySelectorAll("[data-prompt-tab]"))
      .filter((node) => !node.hidden && node.dataset.squeeze !== "out");
    if (tabs.length < 2) return;
    event.preventDefault();
    const current = tabs.findIndex((node) => node.dataset.promptTab === state.promptTabActive);
    const step = event.key === "ArrowLeft" ? -1 : 1;
    const next = event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.length - 1
        : (current + step + tabs.length) % tabs.length;
    selectPromptTab(tabs[next].dataset.promptTab, { focus: true });
  });

  const promptManager = $("promptManager");
  promptManager.addEventListener("click", (event) => {
    const move = event.target.closest("[data-prompt-move]");
    if (move) {
      moveCustomPrompt(move.dataset.promptId, move.dataset.promptMove);
      return;
    }
    const edit = event.target.closest("[data-prompt-edit]");
    if (edit) {
      state.promptEditing = edit.dataset.promptEdit;
      state.promptConfirm = null;
      setPromptStatus("");
      renderPromptManager();
      $("promptManager").querySelector("input[name='label']")?.focus({ preventScroll: true });
      return;
    }
    if (event.target.closest("[data-prompt-cancel-edit]")) {
      state.promptEditing = null;
      setPromptStatus("");
      renderPromptManager();
      return;
    }
    const confirmDelete = event.target.closest("[data-prompt-confirm-delete]");
    if (confirmDelete) {
      state.promptConfirm = confirmDelete.dataset.promptConfirmDelete;
      renderPromptManager();
      return;
    }
    if (event.target.closest("[data-prompt-cancel-delete]")) {
      state.promptConfirm = null;
      renderPromptManager();
      return;
    }
    const remove = event.target.closest("[data-prompt-delete]");
    if (remove) deleteCustomPrompt(remove.dataset.promptDelete);
  });

  // 表单每次都是重新 innerHTML 出来的，所以只能委托：预览跟着输入实时更新。
  promptManager.addEventListener("input", (event) => {
    const form = event.target.closest("[data-prompt-form]");
    if (form) syncPromptPreview(form);
  });
  promptManager.addEventListener("change", (event) => {
    const form = event.target.closest("[data-prompt-form]");
    if (form) syncPromptPreview(form);
  });
  promptManager.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-prompt-form]");
    if (!form) return;
    event.preventDefault();
    submitPromptForm(form);
  });

  const chatInput = $("chatInput");
  if (chatInput) {
    chatInput.addEventListener("input", () => syncChatInputHeight(chatInput));
    chatInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        $("chatForm")?.requestSubmit();
      }
    });
  }

  $("chatForm").addEventListener("submit", (event) => {
    event.preventDefault();
    if (state.voiceActive) return;
    const input = $("chatInput");
    const question = input.value.trim();
    if (!question) {
      input.focus();
      return;
    }
    input.value = "";
    syncChatInputHeight(input);
    submitQuestion(question);
  });

  wireVoiceInput();
  wireBillDraftInteractions();

  document.querySelectorAll(".nav-item").forEach((item) => {
    item.addEventListener("click", () => {
      if (item.dataset.navSection) setActiveNav(item.dataset.navSection);
    });
  });

  wireScrollSpy();
  movePeriodThumb();
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      movePeriodThumb();
      moveFilterThumb();
    });
  }
}

/* ------------------------------- 启动 ------------------------------- */

async function loadSnapshot() {
  const response = await fetch("./data.json", { cache: "no-store" });
  if (response.status === 401) {
    // 会话过期或在别处退出了：回登录页，不再把 401 当成「账本加载失败」
    window.location.replace("./login");
    await new Promise(() => {});
  }
  if (!response.ok) throw new Error(`data.json 加载失败：HTTP ${response.status}`);
  const data = await response.json();
  state.generatedAt = data.generated_at || null;
  state.ledgerTimeZone = data.ledger_timezone || DEFAULT_LEDGER_TIME_ZONE;
  state.demo = Boolean(data.demo);
  state.classificationPendingCount = Number(data.classification_pending_count || 0);
  state.transactions = (data.transactions || []).sort((a, b) => {
    const aTime = parseDate(a.paid_at || a.captured_at || a.created_at).getTime() || 0;
    const bTime = parseDate(b.paid_at || b.captured_at || b.created_at).getTime() || 0;
    return bTime - aTime;
  });
  state.hasLoaded = true;
  state.snapshotLoadedAt = Date.now();
}

/** 致命错误不再清空 body：保留外壳，只在主区域给一块可重试的说明。 */
function renderFatalError(title, message, { retry = true } = {}) {
  const host = document.querySelector(".main") || document.body;
  document.body.classList.remove("app-loading", "motion-running");
  document.body.classList.add("motion-ready", "motion-complete");
  host.innerHTML = `
    <section class="app-error" role="alert">
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      ${retry ? `<button class="btn btn-primary" type="button" data-retry-boot>重新加载</button>` : ""}
    </section>
  `;
  host.querySelector("[data-retry-boot]")?.addEventListener("click", () => window.location.reload());
}

async function boot() {
  if (window.location.protocol === "file:") {
    renderFatalError(
      "请通过本地服务打开",
      "当前是 file:// 页面，浏览器会阻止读取 data.json。请打开 http://localhost:8091/ 后重试。",
      { retry: false },
    );
    return;
  }

  const dataReady = Promise.all([
    loadSnapshot(),
    reloadCategories({ preserveSelection: false }),
    loadCustomPrompts(),
    // 账户和预算读不到不该挡住看账，失败就沿用本地默认值
    loadAccount()
      .then(() => loadServerBudgets())
      .catch(() => {}),
  ]).then(() => {
    rollPrompts();
    renderAll();
    if (!$("trendModal").hidden) renderTrendModal({ preserveSelection: true });
    fetchProfileReportMetadata().catch(() => {});
  });
  window.cfoDataReady = dataReady;

  const owner = ownerName();
  const initialWelcome = addMessage("agent", `${owner ? `${owner}，` : ""}账本已经准备好了，你可以来咨询任何一笔消费，尽管来问吧🤗`);
  initialWelcome.dataset.welcomeMessage = "initial";
  wireInteractions();
  window.initCfoMotion?.();
  await dataReady;
}

boot().catch((error) => {
  window.skipCfoOpening?.();
  renderFatalError("账本加载失败", error.message);
});
