const FORMAT_KEY = "uuidFormat";
const UUID_REGEX_KEY = "uuidRegex";
const FAB_VISIBLE_KEY = "fabVisible";
const THEME_KEY = "theme";

const FORMATS = {
  dashed: {
    id: "dashed",
    pattern:
      /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-f])/i,
    global:
      /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-f])/gi,
    placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    errorHint: "请输入有效的 UUID（xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx）",
    format(value) {
      return toDashedUuid(value);
    },
    isValid(value) {
      return this.pattern.test(toDashedUuid(value));
    },
  },
  compact: {
    id: "compact",
    pattern: /(?<![0-9a-f])[0-9a-f]{12}[1-8][0-9a-f]{3}[89ab][0-9a-f]{15}(?![0-9a-f])/i,
    global: /(?<![0-9a-f])[0-9a-f]{12}[1-8][0-9a-f]{3}[89ab][0-9a-f]{15}(?![0-9a-f])/gi,
    placeholder: "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    errorHint: "请输入有效的 UUID（32 位十六进制，不含 -）",
    format(value) {
      return toCompactUuid(value);
    },
    isValid(value) {
      return this.pattern.test(toCompactUuid(value));
    },
  },
};

const formatSelect = document.getElementById("formatSelect");
const regexRow = document.getElementById("regexRow");
const regexInput = document.getElementById("regexInput");
const regexError = document.getElementById("regexError");
const fabVisibleToggle = document.getElementById("fabVisibleToggle");
const themeSelect = document.getElementById("themeSelect");
const uuidSelect = document.getElementById("uuidSelect");
const uuidCount = document.getElementById("uuidCount");
const copyBtn = document.getElementById("copyBtn");
const copyLabel = document.getElementById("copyLabel");
const urlHintEl = document.getElementById("urlHint");
const uuidInput = document.getElementById("uuidInput");
const inputErrorEl = document.getElementById("inputError");
const applyBtn = document.getElementById("applyBtn");
const statusEl = document.getElementById("status");

const themeMq = window.matchMedia("(prefers-color-scheme: light)");

let currentTab = null;
let currentUuids = [];
let currentUuid = null;
let currentFormatId = "dashed";
let customRegexSource = "";
let theme = "system";

function getFormat() {
  if (currentFormatId === "custom") {
    return buildCustomFormat();
  }
  return FORMATS[currentFormatId] || FORMATS.dashed;
}

function toCompactUuid(value) {
  return value.trim().replace(/-/g, "").toLowerCase();
}

function toDashedUuid(value) {
  const compact = toCompactUuid(value);
  if (!/^[0-9a-f]{32}$/.test(compact)) {
    return value.trim().toLowerCase();
  }
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

function parseRegexSource(source) {
  const s = (source || "").trim();
  // 兼容 /pattern/ 写法
  if (s.length > 2 && s.startsWith("/") && s.endsWith("/")) {
    return s.slice(1, -1);
  }
  return s;
}

function compileCustomPattern() {
  const source = parseRegexSource(customRegexSource);
  if (!source) {
    return null;
  }
  try {
    return new RegExp(source, "i");
  } catch {
    return null;
  }
}

function buildCustomFormat() {
  const pattern = compileCustomPattern();
  const hasInput = customRegexSource.trim().length > 0;
  return {
    id: "custom",
    pattern,
    global: pattern ? new RegExp(pattern.source, "gi") : null,
    placeholder: "匹配自定义正则的任意文本",
    errorHint: hasInput ? "输入内容未匹配自定义正则" : "请输入或修正正则表达式",
    format(value) {
      return value.trim();
    },
    isValid(value) {
      return Boolean(pattern) && pattern.test(value.trim());
    },
  };
}

// 提取 URL 中所有匹配的 UUID，按展示值去重
// 返回 [{ value, hits: [{ index, raw }] }]：hits 记下每次命中在 URL 里的位置
function extractUuids(url) {
  const format = getFormat();
  if (!format.pattern) {
    return [];
  }
  const re = new RegExp(format.pattern.source, "gi");
  const map = new Map();
  let m;
  while ((m = re.exec(url)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    const value = format.format(m[0]);
    if (!map.has(value)) {
      map.set(value, []);
    }
    map.get(value).push({ index: m.index, raw: m[0] });
  }
  return Array.from(map.entries()).map(([value, hits]) => ({ value, hits }));
}

// 按命中位置替换，只动正则真正匹配到的片段
// 从后往前拼，前面的位置就不会被已经改过的部分顶偏
function replaceHits(url, hits, newUuid) {
  const sorted = [...hits].sort((a, b) => b.index - a.index);
  let result = url;
  for (const { index, raw } of sorted) {
    // 位置对不上说明 URL 已经变了，跳过这次命中，不去猜
    if (result.slice(index, index + raw.length) !== raw) {
      continue;
    }
    result = result.slice(0, index) + newUuid + result.slice(index + raw.length);
  }
  return result;
}

// dashed 与 compact 只是展示形式不同，切格式后要能认出是同一个 UUID
function uuidKey(value) {
  const compact = String(value || "").replace(/-/g, "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(compact) ? compact : "";
}

// 刷新列表后尽量保留用户原来选中的那个，找不到才退回第一个
function pickSelectedValue(list, previous) {
  if (!previous) {
    return null;
  }
  const prevKey = uuidKey(previous);
  const hit = list.find(
    (item) => item.value === previous || (prevKey !== "" && uuidKey(item.value) === prevKey)
  );
  return hit ? hit.value : null;
}

// ---------- 主题 ----------

function effectiveTheme() {
  if (theme === "system") {
    return themeMq.matches ? "light" : "dark";
  }
  return theme;
}

function applyTheme() {
  document.documentElement.dataset.theme = effectiveTheme();
}

function setStatus(message, type = "") {
  statusEl.textContent = message;
  statusEl.className = `status${type ? ` ${type}` : ""}`;
}

function truncateUrl(url, max = 52) {
  if (url.length <= max) {
    return url;
  }
  const head = Math.floor(max * 0.55);
  const tail = max - head - 3;
  return `${url.slice(0, head)}...${url.slice(-tail)}`;
}

function updateInputState() {
  const format = getFormat();
  const raw = uuidInput.value.trim();
  const hasCurrentUuid = Boolean(currentUuid);
  const valid = raw.length === 0 || format.isValid(raw);

  let errorText = "";
  if (raw.length > 0 && !valid) {
    if (currentFormatId === "custom" && !format.pattern) {
      errorText = customRegexSource.trim()
        ? "正则表达式无效"
        : "请输入正则表达式";
    } else {
      errorText = format.errorHint;
    }
  }

  uuidInput.classList.toggle("invalid", raw.length > 0 && !valid);
  inputErrorEl.classList.toggle("hidden", raw.length === 0 || valid);
  inputErrorEl.textContent = errorText;

  applyBtn.disabled = !hasCurrentUuid || !valid || raw.length === 0;
}

function updateRegexState() {
  const show = currentFormatId === "custom";
  regexRow.classList.toggle("hidden", !show);
  const source = customRegexSource.trim();
  const valid = source.length === 0 || Boolean(compileCustomPattern());
  regexInput.classList.toggle("invalid", show && source.length > 0 && !valid);
  regexError.classList.toggle("hidden", !show || source.length === 0 || valid);
  regexError.textContent =
    show && source.length > 0 && !valid ? "正则表达式无效" : "";
}

function applyFormatToUi() {
  const format = getFormat();
  uuidInput.placeholder = currentUuid || format.placeholder;

  if (uuidInput.value.trim()) {
    const formatted = format.format(uuidInput.value);
    if (format.isValid(uuidInput.value)) {
      uuidInput.value = formatted;
    }
  }

  updateInputState();
}

function renderSettingsUi() {
  formatSelect.value = currentFormatId;
  // 输入过程中值本来就相等，别再写一遍，否则光标会被顶到末尾
  if (regexInput.value !== customRegexSource) {
    regexInput.value = customRegexSource;
  }
  themeSelect.value = theme;
  updateRegexState();
}

async function saveFormat(formatId) {
  if (formatId !== "custom" && !FORMATS[formatId]) {
    formatId = "dashed";
  }
  currentFormatId = formatId;
  renderSettingsUi();
  await chrome.storage.sync.set({ [FORMAT_KEY]: currentFormatId });
}

// 正则设置的保存：输入时先同步更新内存里的正则并刷新列表，写盘做防抖。
// 每敲一个字符写一次 chrome.storage.sync 很容易撞上 120 次/分的配额，
// 撞上时 set 会静默失败（原实现没有 try/catch）。
const REGEX_SAVE_DELAY_MS = 400;
let regexSaveTimer = null;
let savedRegexSource = null;
let regexSaveFailed = false;
let regexSaveInFlight = false;

function scheduleRegexSave() {
  if (regexSaveTimer !== null) {
    clearTimeout(regexSaveTimer);
  }
  regexSaveTimer = setTimeout(flushRegexSave, REGEX_SAVE_DELAY_MS);
}

async function flushRegexSave() {
  if (regexSaveTimer !== null) {
    clearTimeout(regexSaveTimer);
    regexSaveTimer = null;
  }
  // 直接比对内存值：与已保存内容相同就不写，也省掉「改回原值」这种无效写入
  const source = customRegexSource;
  if (source === savedRegexSource || regexSaveInFlight) {
    return;
  }
  regexSaveInFlight = true;
  try {
    await chrome.storage.sync.set({ [UUID_REGEX_KEY]: source });
    savedRegexSource = source;
    if (regexSaveFailed) {
      regexSaveFailed = false;
      setStatus("正则已保存", "success");
      setTimeout(() => setStatus(""), 1500);
    }
  } catch {
    // 失败时 savedRegexSource 不动，下次输入 / 失焦 / 关窗时自然会再试一次
    regexSaveFailed = true;
    setStatus("正则未能写入同步存储（可能写入过于频繁），当前页面仍使用新正则", "error");
  } finally {
    regexSaveInFlight = false;
  }
}

async function saveFabVisible(visible) {
  fabVisibleToggle.checked = visible;
  await chrome.storage.sync.set({ [FAB_VISIBLE_KEY]: visible });
}

async function saveTheme(value) {
  theme = value === "light" || value === "dark" ? value : "system";
  renderSettingsUi();
  applyTheme();
  await chrome.storage.sync.set({ [THEME_KEY]: theme });
}

async function loadSettings() {
  const data = await chrome.storage.sync.get({
    [FORMAT_KEY]: "dashed",
    [UUID_REGEX_KEY]: "",
    [FAB_VISIBLE_KEY]: true,
    [THEME_KEY]: "system",
  });
  const fmt = data[FORMAT_KEY];
  currentFormatId = fmt === "custom" || FORMATS[fmt] ? fmt : "dashed";
  customRegexSource = data[UUID_REGEX_KEY] || "";
  savedRegexSource = customRegexSource;
  fabVisibleToggle.checked = data[FAB_VISIBLE_KEY] !== false;
  theme = data[THEME_KEY] === "light" || data[THEME_KEY] === "dark" ? data[THEME_KEY] : "system";
  renderSettingsUi();
  applyTheme();
}

async function loadCurrentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab;

  if (!tab?.url || tab.url.startsWith("chrome://") || tab.url.startsWith("chrome-extension://")) {
    currentUuids = [];
    currentUuid = null;
    uuidCount.textContent = "0";
    uuidSelect.innerHTML = "";
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "无法读取此页面";
    uuidSelect.appendChild(opt);
    uuidSelect.disabled = true;
    uuidSelect.title = "";
    urlHintEl.textContent = "请在普通网页中使用此插件";
    copyBtn.disabled = true;
    applyBtn.disabled = true;
    applyFormatToUi();
    return;
  }

  refreshFromUrl();
  urlHintEl.textContent = truncateUrl(tab.url);
}

function refreshFromUrl() {
  if (!currentTab?.url) {
    return;
  }
  // 切格式 / 改正则 / SPA 换 URL 都会走到这里，先记住用户选的是哪一个
  const previousUuid = currentUuid;
  currentUuids = extractUuids(currentTab.url);
  uuidCount.textContent = String(currentUuids.length);

  uuidSelect.innerHTML = "";
  if (currentUuids.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "未找到 UUID";
    uuidSelect.appendChild(opt);
    uuidSelect.disabled = true;
    uuidSelect.title = "";
    currentUuid = null;
    copyBtn.disabled = true;
  } else {
    currentUuids.forEach((item) => {
      const opt = document.createElement("option");
      opt.value = item.value;
      opt.textContent = item.value;
      uuidSelect.appendChild(opt);
    });
    uuidSelect.disabled = false;
    currentUuid = pickSelectedValue(currentUuids, previousUuid) || currentUuids[0].value;
    uuidSelect.value = currentUuid;
    uuidSelect.title =
      currentUuids.length > 1
        ? "检测到多个 UUID，请选择要复制 / 替换的一个"
        : currentUuid;
    copyBtn.disabled = false;
  }

  applyFormatToUi();
}

async function copyUuid() {
  if (!currentUuid) {
    return;
  }

  try {
    await navigator.clipboard.writeText(currentUuid);
    copyLabel.textContent = "已复制";
    copyBtn.classList.add("copied");
    setStatus("UUID 已复制到剪贴板", "success");

    setTimeout(() => {
      copyLabel.textContent = "复制";
      copyBtn.classList.remove("copied");
      setStatus("");
    }, 1800);
  } catch {
    setStatus("复制失败，请检查权限", "error");
  }
}

async function applyUuid() {
  // 跳转 / 关闭弹窗之前，把还没写盘的正则补上（不等它，避免拖慢跳转）
  flushRegexSave();

  const format = getFormat();
  const newUuid = format.format(uuidInput.value);

  if (!currentTab?.id || !currentUuid || !format.isValid(newUuid)) {
    return;
  }
  if (newUuid === currentUuid) {
    setStatus("新 UUID 与当前相同", "error");
    return;
  }

  const entry = currentUuids.find((e) => e.value === currentUuid);
  if (!entry) {
    setStatus("无法替换 URL 中的 UUID", "error");
    return;
  }

  // 仅替换所选 UUID 对应的原文，其余 UUID 保持不变
  const newUrl = replaceHits(currentTab.url, entry.hits, newUuid);
  if (newUrl === currentTab.url) {
    setStatus("无法替换 URL 中的 UUID", "error");
    return;
  }

  applyBtn.disabled = true;
  setStatus("正在跳转...");

  try {
    await chrome.tabs.update(currentTab.id, { url: newUrl });
    window.close();
  } catch {
    setStatus("更新失败，请重试", "error");
    applyBtn.disabled = false;
  }
}

formatSelect.addEventListener("change", async () => {
  await saveFormat(formatSelect.value);
  await loadCurrentTab();
  if (currentFormatId === "custom") {
    regexInput.focus();
  }
});

regexInput.addEventListener("input", () => {
  // 正则立即生效（列表马上按新正则重算），只有写盘是防抖的
  customRegexSource = regexInput.value;
  renderSettingsUi();
  scheduleRegexSave();
  refreshFromUrl();
});

// 失焦 / 弹窗被关掉时把还没写盘的正则补上
regexInput.addEventListener("blur", flushRegexSave);
window.addEventListener("pagehide", flushRegexSave);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    flushRegexSave();
  }
});

regexInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !applyBtn.disabled) {
    applyUuid();
  }
});

uuidSelect.addEventListener("change", () => {
  currentUuid = uuidSelect.value || null;
  copyBtn.disabled = !currentUuid;
  applyFormatToUi();
});

fabVisibleToggle.addEventListener("change", async () => {
  await saveFabVisible(fabVisibleToggle.checked);
  setStatus(fabVisibleToggle.checked ? "已开启悬浮按钮" : "已隐藏悬浮按钮", "success");
  setTimeout(() => setStatus(""), 1500);
});

themeSelect.addEventListener("change", async () => {
  await saveTheme(themeSelect.value);
  setStatus(themeSelect.value === "light" ? "已切换为白色主题" : themeSelect.value === "dark" ? "已切换为黑色主题" : "已切换为跟随系统", "success");
  setTimeout(() => setStatus(""), 1500);
});

themeMq.addEventListener("change", () => {
  if (theme === "system") {
    applyTheme();
  }
});

copyBtn.addEventListener("click", copyUuid);
applyBtn.addEventListener("click", applyUuid);
uuidInput.addEventListener("input", () => {
  const format = getFormat();
  const raw = uuidInput.value.trim();
  if (raw && format.isValid(raw)) {
    const formatted = format.format(raw);
    if (formatted !== uuidInput.value) {
      uuidInput.value = formatted;
    }
  }
  updateInputState();
});
uuidInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !applyBtn.disabled) {
    applyUuid();
  }
});

(async () => {
  await loadSettings();
  await loadCurrentTab();
})();
