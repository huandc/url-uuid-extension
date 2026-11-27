// ==UserScript==
// @name         URL UUID 工具（油猴脚本）
// @namespace    https://github.com/huandc/url-uuid-extension
// @version      1.6.0
// @description  从当前页面 URL 中提取 UUID：悬浮按钮一键复制（可拖动、位置记忆），支持格式切换与替换后刷新
// @author       huandC
// @match        http://*/*
// @match        https://*/*
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

(function () {
  "use strict";

  const FORMAT_KEY = "uuidFormat";
  const UUID_REGEX_KEY = "uuidRegex";
  const FAB_VISIBLE_KEY = "fabVisible";
  const FAB_POSITION_KEY = "fabPosition";
  const THEME_KEY = "theme";
  const DRAG_THRESHOLD = 5;
  // SPA 换 URL 的检测间隔：pushState 没法监听，只能轮询 location.href
  const URL_POLL_INTERVAL_MS = 300;
  const themeMq = window.matchMedia("(prefers-color-scheme: light)");

  // #region uuid-core
  // UUID 版本位 1-8：1-5 是标准版本，6/7/8 是后来补充的（v7 是当前时间有序的推荐版本）。
  // 版本位 0 是保留值、只由 nil UUID 使用，而 nil 的变体位不满足 [89ab]，本来就不命中，
  // 所以这里从 1 起而不是从 0 起。
  // 前后各加一个「十六进制字符」边界断言：UUID 只由 hex 和 - 组成，不加边界时
  // 38 位、33 位的十六进制串会被截出中间 32 位当成 compact UUID。用 hex 边界而不是
  // \b：\b 把下划线当非单词字符，与数字相邻时的行为不一致。
  const FORMATS = {
    dashed: {
      id: "dashed",
      pattern:
        /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-f])/i,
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

  function toCompactUuid(value) {
    return String(value || "").trim().replace(/-/g, "").toLowerCase();
  }

  // 32 位 hex 才重排成 dashed 形式；其它文本（自定义正则匹配到的任意串）原样小写返回
  function toDashedUuid(value) {
    const compact = toCompactUuid(value);
    if (!/^[0-9a-f]{32}$/.test(compact)) {
      return String(value || "").trim().toLowerCase();
    }
    return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
  }

  // 兼容 /pattern/ 写法：去掉首尾斜杠
  function parseRegexSource(source) {
    const s = String(source || "").trim();
    if (s.length > 2 && s.startsWith("/") && s.endsWith("/")) {
      return s.slice(1, -1);
    }
    return s;
  }

  // 编译失败（正则语法错误）返回 null，由调用方决定怎么提示
  function compileCustomPattern(source) {
    const patternSource = parseRegexSource(source);
    if (!patternSource) {
      return null;
    }
    try {
      return new RegExp(patternSource, "i");
    } catch {
      return null;
    }
  }

  function buildCustomFormat(source) {
    const pattern = compileCustomPattern(source);
    const hasInput = String(source || "").trim().length > 0;
    return {
      id: "custom",
      pattern,
      placeholder: "匹配自定义正则的任意文本",
      errorHint: hasInput ? "输入内容未匹配自定义正则" : "请输入或修正正则表达式",
      format(value) {
        return String(value || "").trim();
      },
      isValid(value) {
        return Boolean(pattern) && pattern.test(String(value || "").trim());
      },
    };
  }

  function isKnownFormatId(formatId) {
    return formatId === "custom" || Object.prototype.hasOwnProperty.call(FORMATS, formatId);
  }

  // 当前生效的格式对象：自定义正则按当前输入现编译，未知 id 退回 dashed
  function resolveFormat(formatId, customRegexSource) {
    if (formatId === "custom") {
      return buildCustomFormat(customRegexSource);
    }
    return FORMATS[formatId] || FORMATS.dashed;
  }

  // 提取 URL 中所有匹配项，按展示值去重
  // 返回 [{ value, hits: [{ index, raw }] }]：hits 记下每次命中在 URL 里的位置
  function extractUuids(url, format) {
    if (!format || !format.pattern) {
      return [];
    }
    const re = new RegExp(format.pattern.source, "gi");
    const map = new Map();
    let m;
    while ((m = re.exec(url)) !== null) {
      // 零宽匹配会让 lastIndex 卡住，跳过一格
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

  // 只要第一个（页内悬浮按钮用），展示形式与 extractUuids 一致
  function extractUuid(url, format) {
    if (!format || !format.pattern) {
      return null;
    }
    const match = url.match(format.pattern);
    return match ? format.format(match[0]) : null;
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

  const UUIDCore = {
    FORMATS,
    toCompactUuid,
    toDashedUuid,
    parseRegexSource,
    compileCustomPattern,
    buildCustomFormat,
    isKnownFormatId,
    resolveFormat,
    extractUuid,
    extractUuids,
    replaceHits,
    uuidKey,
    pickSelectedValue,
  };
  // #endregion uuid-core

  const COPY_ICON = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <rect x="9" y="9" width="13" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/>
  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="1.5"/>
</svg>`;

  const CHECK_ICON = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <path d="M5 13l4 4L19 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

  const GEAR_ICON = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="3"/>
  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
</svg>`;

  const CLOSE_ICON = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="2" stroke-linecap="round">
  <line x1="18" y1="6" x2="6" y2="18"/>
  <line x1="6" y1="6" x2="18" y2="18"/>
</svg>`;

  let fab = null;
  let mini = null;
  let panel = null;
  let panelEls = null;
  let currentUuids = [];
  let currentUuid = null;
  let fabUuid = null;
  let currentFormatId = "dashed";
  let customRegexSource = "";
  let fabVisible = true;
  let theme = "system";
  let fabPosition = null;
  let resetTimer = null;
  let lastUrl = location.href;
  let dragState = null;

  // ---------- UUID 工具 ----------

  // 核心逻辑已内联为上面的 #region uuid-core 区（与 uuid-core.js 逐字一致，改一处必须同步
  // 另一处，`node scripts/check-core-sync.mjs` 会比对）。这里只保留「当前格式」这一层胶水，
  // 把设置里的两个值喂给那几个纯函数；下面直接调用 region 里声明的函数，UUIDCore 对象
  // 本身只有插件侧在用。
  function getFormat() {
    return resolveFormat(currentFormatId, customRegexSource);
  }

  // ---------- 主题 ----------

  function effectiveTheme() {
    if (theme === "system") {
      return themeMq.matches ? "light" : "dark";
    }
    return theme;
  }

  function applyTheme() {
    const eff = effectiveTheme();
    document.documentElement.classList.toggle("us-theme-light", eff === "light");
    document.documentElement.classList.toggle("us-theme-dark", eff === "dark");
  }

  // ---------- 存储 / 位置 ----------

  function loadSettings() {
    const format = GM_getValue(FORMAT_KEY, "dashed");
    currentFormatId = isKnownFormatId(format) ? format : "dashed";
    customRegexSource = GM_getValue(UUID_REGEX_KEY, "") || "";
    fabVisible = GM_getValue(FAB_VISIBLE_KEY, true) !== false;
    const savedTheme = GM_getValue(THEME_KEY, "system");
    theme =
      savedTheme === "light" || savedTheme === "dark" ? savedTheme : "system";
    fabPosition = normalizePosition(GM_getValue(FAB_POSITION_KEY, null));
  }

  function normalizePosition(pos) {
    if (!pos || typeof pos.left !== "number" || typeof pos.top !== "number") {
      return null;
    }
    return clampPosition(pos.left, pos.top);
  }

  function clampPosition(left, top) {
    if (!fab) {
      return { left, top };
    }
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - fab.offsetWidth - margin);
    const maxTop = Math.max(margin, window.innerHeight - fab.offsetHeight - margin);
    return {
      left: Math.min(Math.max(margin, left), maxLeft),
      top: Math.min(Math.max(margin, top), maxTop),
    };
  }

  function applyFabPosition() {
    if (!fab) {
      return;
    }
    if (fabPosition) {
      const pos = clampPosition(fabPosition.left, fabPosition.top);
      fab.style.left = `${pos.left}px`;
      fab.style.top = `${pos.top}px`;
      fab.style.right = "auto";
      fab.style.bottom = "auto";
    } else {
      fab.style.left = "";
      fab.style.top = "";
      fab.style.right = "";
      fab.style.bottom = "";
    }
  }

  function saveFabPosition(left, top) {
    fabPosition = clampPosition(left, top);
    try {
      GM_setValue(FAB_POSITION_KEY, fabPosition);
    } catch (e) {
      // ignore
    }
  }

  // ---------- 复制 ----------

  async function copyText(text) {
    if (typeof GM_setClipboard === "function") {
      try {
        const ret = GM_setClipboard(text, { type: "text/plain" });
        if (ret && typeof ret.then === "function") {
          await ret;
        }
        return true;
      } catch (e) {
        // fallthrough
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      // fallthrough
    }
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.cssText = "position:fixed;left:-9999px;top:0;";
    document.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      // ignore
    }
    textarea.remove();
    return ok;
  }

  // ---------- 悬浮按钮（FAB） ----------

  function renderFabContent(copied) {
    if (!fab) {
      return;
    }
    const copyBtn = fab.querySelector(".uuid-fab-copy");
    if (copied) {
      fab.classList.add("copied");
      copyBtn.innerHTML = `${CHECK_ICON}<span>已复制</span>`;
    } else {
      fab.classList.remove("copied");
      copyBtn.innerHTML = `${COPY_ICON}<span>复制 UUID</span>`;
    }
    fab.title = fabUuid ? `${fabUuid}（可拖动）` : "可拖动";
  }

  function showCopiedState() {
    if (!fab) {
      return;
    }
    renderFabContent(true);
    if (resetTimer) {
      clearTimeout(resetTimer);
    }
    resetTimer = setTimeout(() => {
      if (!fab || !fabUuid) {
        return;
      }
      renderFabContent(false);
      resetTimer = null;
    }, 1600);
  }

  function endDrag(save) {
    if (!dragState) {
      return;
    }
    const { moved, left, top } = dragState;
    dragState = null;
    fab?.classList.remove("dragging");
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("pointercancel", onPointerUp);
    if (save && moved && fab) {
      saveFabPosition(left, top);
    }
  }

  function onPointerMove(event) {
    if (!dragState || !fab) {
      return;
    }
    const dx = event.clientX - dragState.startX;
    const dy = event.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
      dragState.moved = true;
      fab.classList.add("dragging");
    }
    if (!dragState.moved) {
      return;
    }
    event.preventDefault();
    const next = clampPosition(dragState.originLeft + dx, dragState.originTop + dy);
    dragState.left = next.left;
    dragState.top = next.top;
    fab.style.left = `${next.left}px`;
    fab.style.top = `${next.top}px`;
    fab.style.right = "auto";
    fab.style.bottom = "auto";
  }

  function onPointerUp(event) {
    if (!dragState || !fab) {
      return;
    }
    const { moved, pressTarget } = dragState;
    endDrag(true);

    if (moved) {
      return;
    }
    event.preventDefault();
    const gearBtn = fab.querySelector(".uuid-fab-gear");
    if (gearBtn && gearBtn.contains(pressTarget)) {
      togglePanel();
    } else if (fabUuid) {
      copyText(fabUuid).then((ok) => {
        if (ok) {
          showCopiedState();
        }
      });
    }
  }

  function enableDrag() {
    fab.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !fab) {
        return;
      }
      event.preventDefault();
      const rect = fab.getBoundingClientRect();
      dragState = {
        startX: event.clientX,
        startY: event.clientY,
        originLeft: rect.left,
        originTop: rect.top,
        left: rect.left,
        top: rect.top,
        moved: false,
        pressTarget: event.target,
      };
      try {
        fab.setPointerCapture?.(event.pointerId);
      } catch (e) {
        // ignore
      }
      document.addEventListener("pointermove", onPointerMove, { passive: false });
      document.addEventListener("pointerup", onPointerUp);
      document.addEventListener("pointercancel", onPointerUp);
    });
  }

  function createFab(uuid) {
    removeFab();
    fabUuid = uuid;

    fab = document.createElement("div");
    fab.id = "uuid-userscript-fab";
    fab.innerHTML = `
      <button class="uuid-fab-copy" type="button">${COPY_ICON}<span>复制 UUID</span></button>
      <button class="uuid-fab-gear" type="button" title="打开设置面板">${GEAR_ICON}</button>
    `;
    document.documentElement.appendChild(fab);
    renderFabContent(false);
    enableDrag();
    applyFabPosition();
  }

  function removeFab() {
    if (resetTimer) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
    endDrag(false);
    fab?.remove();
    fab = null;
    fabUuid = null;
  }

  // 悬浮按钮隐藏时的小齿轮入口，保证设置面板仍可打开
  function showMiniTrigger() {
    if (mini) {
      return;
    }
    mini = document.createElement("button");
    mini.id = "uuid-userscript-mini";
    mini.type = "button";
    mini.title = "打开 URL UUID 工具";
    mini.innerHTML = GEAR_ICON;
    document.documentElement.appendChild(mini);
    if (fabPosition) {
      mini.style.left = `${fabPosition.left}px`;
      mini.style.top = `${fabPosition.top}px`;
      mini.style.right = "auto";
      mini.style.bottom = "auto";
    }
    mini.addEventListener("click", togglePanel);
  }

  function hideMiniTrigger() {
    mini?.remove();
    mini = null;
  }

  function syncFab() {
    if (!fabVisible) {
      removeFab();
      showMiniTrigger();
      return;
    }
    hideMiniTrigger();
    const uuid = extractUuid(location.href, getFormat());
    if (!uuid) {
      removeFab();
      return;
    }
    if (fab && fabUuid === uuid) {
      applyFabPosition();
      return;
    }
    createFab(uuid);
  }

  // ---------- 设置面板 ----------

  function setPanelStatus(msg, ok) {
    if (!panelEls) {
      return;
    }
    panelEls.status.textContent = msg || "";
    panelEls.status.className = `uuid-panel-status${
      ok === true ? " ok" : ok === false ? " err" : ""
    }`;
  }

  function updateInputState() {
    if (!panelEls) {
      return;
    }
    const format = getFormat();
    const raw = panelEls.input.value.trim();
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

    panelEls.input.classList.toggle("invalid", raw.length > 0 && !valid);
    panelEls.error.classList.toggle("hidden", raw.length === 0 || valid);
    panelEls.error.textContent = errorText;
    panelEls.apply.disabled = !currentUuid || !valid || raw.length === 0;

    if (raw && valid) {
      const formatted = format.format(raw);
      if (formatted !== panelEls.input.value) {
        panelEls.input.value = formatted;
      }
    }
  }

  function renderPanel() {
    if (!panelEls) {
      return;
    }
    panelEls.select.value = currentFormatId;
    panelEls.theme.value = theme;
    panelEls.fab.checked = fabVisible;
    const format = getFormat();
    panelEls.input.placeholder = currentUuid || format.placeholder;

    // 自定义正则：显示/隐藏正则输入行并校验
    const showRegex = currentFormatId === "custom";
    panelEls.regexRow.classList.toggle("hidden", !showRegex);
    if (panelEls.regex.value !== customRegexSource) {
      panelEls.regex.value = customRegexSource;
    }
    const hasRegex = customRegexSource.trim().length > 0;
    const regexValid = !hasRegex || Boolean(compileCustomPattern(customRegexSource));
    panelEls.regex.classList.toggle(
      "invalid",
      showRegex && hasRegex && !regexValid
    );
    panelEls.regexError.classList.toggle(
      "hidden",
      !showRegex || !hasRegex || regexValid
    );
    panelEls.regexError.textContent =
      showRegex && hasRegex && !regexValid ? "正则表达式无效" : "";

    // 当前 UUID 下拉
    // 切格式 / 改正则 / SPA 换 URL 都会走到这里，先记住用户选的是哪一个
    const previousUuid = currentUuid;
    currentUuids = extractUuids(location.href, getFormat());
    panelEls.count.textContent = String(currentUuids.length);
    panelEls.uuidSelect.innerHTML = "";
    if (currentUuids.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "未找到 UUID";
      panelEls.uuidSelect.appendChild(opt);
      panelEls.uuidSelect.disabled = true;
      panelEls.uuidSelect.title = "";
      currentUuid = null;
    } else {
      currentUuids.forEach((item) => {
        const opt = document.createElement("option");
        opt.value = item.value;
        opt.textContent = item.value;
        panelEls.uuidSelect.appendChild(opt);
      });
      panelEls.uuidSelect.disabled = false;
      currentUuid = pickSelectedValue(currentUuids, previousUuid) || currentUuids[0].value;
      panelEls.uuidSelect.value = currentUuid;
      panelEls.uuidSelect.title =
        currentUuids.length > 1
          ? "检测到多个 UUID，请选择要复制 / 替换的一个"
          : currentUuid;
    }

    updateInputState();
  }

  async function applyReplace() {
    if (!panelEls) {
      return;
    }
    const format = getFormat();
    const newUuid = format.format(panelEls.input.value);
    if (!currentUuid || !format.isValid(newUuid)) {
      return;
    }
    if (newUuid === currentUuid) {
      setPanelStatus("新 UUID 与当前相同", false);
      return;
    }
    const entry = currentUuids.find((e) => e.value === currentUuid);
    if (!entry) {
      setPanelStatus("无法替换 URL 中的 UUID", false);
      return;
    }
    // 仅替换所选 UUID 对应的原文，其余 UUID 保持不变
    const newUrl = replaceHits(location.href, entry.hits, newUuid);
    if (newUrl === location.href) {
      setPanelStatus("无法替换 URL 中的 UUID", false);
      return;
    }
    setPanelStatus("正在刷新…", true);
    location.href = newUrl;
  }

  function togglePanel() {
    if (!panel) {
      return;
    }
    const hidden = panel.classList.toggle("hidden");
    if (!hidden) {
      renderPanel();
      panelEls.input.focus();
    }
  }

  function buildPanel() {
    panel = document.createElement("div");
    panel.id = "uuid-userscript-panel";
    panel.className = "hidden";
    panel.innerHTML = `
      <div class="uuid-panel-head">
        <span>URL UUID 工具</span>
        <button class="uuid-panel-close" type="button" title="关闭">${CLOSE_ICON}</button>
      </div>
      <div class="uuid-panel-body">
        <details class="uuid-panel-settings">
          <summary class="uuid-panel-settings-summary">
            <span>设置</span>
            <svg class="uuid-panel-settings-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
          </summary>
          <div class="uuid-panel-settings-body">
            <label for="uuid-panel-select">UUID 格式</label>
            <select id="uuid-panel-select" class="uuid-panel-select">
              <option value="dashed">UUID（带 -）</option>
              <option value="compact">UUID（不带 -）</option>
              <option value="custom">自定义格式（正则）</option>
            </select>
            <div class="uuid-panel-regex-row hidden">
              <label for="uuid-panel-regex">正则表达式</label>
              <input id="uuid-panel-regex" class="uuid-panel-regex" type="text"
                placeholder="例如：[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
                spellcheck="false" autocomplete="off" />
              <p class="uuid-panel-regex-error hidden"></p>
            </div>

            <div class="uuid-panel-theme-row">
              <label for="uuid-panel-theme">界面主题</label>
              <select id="uuid-panel-theme" class="uuid-panel-select">
                <option value="system">跟随系统</option>
                <option value="light">白色</option>
                <option value="dark">黑色</option>
              </select>
            </div>

            <div class="uuid-panel-fab-row">
              <label for="uuid-panel-fab">显示悬浮按钮</label>
              <input id="uuid-panel-fab" type="checkbox" checked />
            </div>
          </div>
        </details>

        <label>当前 UUID（<span class="uuid-panel-count">0</span> 个）</label>
        <div class="uuid-panel-current">
          <select class="uuid-panel-select uuid-panel-uuid-select" title=""></select>
          <button class="uuid-panel-copy" type="button">复制</button>
        </div>

        <label for="uuid-panel-input">替换为</label>
        <input id="uuid-panel-input" class="uuid-panel-input" type="text"
          placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
          spellcheck="false" autocomplete="off" />
        <p class="uuid-panel-error hidden"></p>
        <button class="uuid-panel-apply" type="button" disabled>确定并刷新</button>
        <p class="uuid-panel-status"></p>
      </div>
    `;
    document.documentElement.appendChild(panel);

    panelEls = {
      select: panel.querySelector(".uuid-panel-select"),
      theme: panel.querySelector("#uuid-panel-theme"),
      fab: panel.querySelector("#uuid-panel-fab"),
      regexRow: panel.querySelector(".uuid-panel-regex-row"),
      regex: panel.querySelector(".uuid-panel-regex"),
      regexError: panel.querySelector(".uuid-panel-regex-error"),
      uuidSelect: panel.querySelector(".uuid-panel-uuid-select"),
      count: panel.querySelector(".uuid-panel-count"),
      copy: panel.querySelector(".uuid-panel-copy"),
      input: panel.querySelector(".uuid-panel-input"),
      error: panel.querySelector(".uuid-panel-error"),
      apply: panel.querySelector(".uuid-panel-apply"),
      status: panel.querySelector(".uuid-panel-status"),
      close: panel.querySelector(".uuid-panel-close"),
    };

    panelEls.close.addEventListener("click", () => panel.classList.add("hidden"));
    panelEls.select.addEventListener("change", () => {
      const next = panelEls.select.value;
      currentFormatId = isKnownFormatId(next) ? next : "dashed";
      try {
        GM_setValue(FORMAT_KEY, currentFormatId);
      } catch (e) {
        // ignore
      }
      renderPanel();
      syncFab();
      if (currentFormatId === "custom") {
        panelEls.regex.focus();
      }
    });
    panelEls.regex.addEventListener("input", () => {
      customRegexSource = panelEls.regex.value;
      try {
        GM_setValue(UUID_REGEX_KEY, customRegexSource);
      } catch (e) {
        // ignore
      }
      renderPanel();
      syncFab();
    });
    panelEls.theme.addEventListener("change", () => {
      theme =
        panelEls.theme.value === "light" || panelEls.theme.value === "dark"
          ? panelEls.theme.value
          : "system";
      try {
        GM_setValue(THEME_KEY, theme);
      } catch (e) {
        // ignore
      }
      applyTheme();
    });
    panelEls.fab.addEventListener("change", () => {
      fabVisible = panelEls.fab.checked;
      try {
        GM_setValue(FAB_VISIBLE_KEY, fabVisible);
      } catch (e) {
        // ignore
      }
      syncFab();
      setPanelStatus(fabVisible ? "已开启悬浮按钮" : "已隐藏悬浮按钮", true);
    });
    panelEls.uuidSelect.addEventListener("change", () => {
      currentUuid = panelEls.uuidSelect.value || null;
      updateInputState();
    });
    panelEls.copy.addEventListener("click", async () => {
      if (!currentUuid) {
        return;
      }
      const ok = await copyText(currentUuid);
      setPanelStatus(ok ? `已复制：${currentUuid}` : "复制失败", ok);
    });
    panelEls.input.addEventListener("input", updateInputState);
    panelEls.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !panelEls.apply.disabled) {
        applyReplace();
      }
    });
    panelEls.apply.addEventListener("click", applyReplace);
  }

  // ---------- URL 变化监听（兼容 SPA） ----------

  function watchUrlChanges() {
    const refresh = () => {
      syncFab();
      if (panel && !panel.classList.contains("hidden")) {
        renderPanel();
      }
    };

    // 只用轮询 + 事件，不再挂 MutationObserver：SPA 用 pushState 换 URL 时既不触发
    // popstate/hashchange，也不一定有 DOM 变更，观察整个 document 的 subtree 既漏又贵
    // （每次 DOM 变化都要跑一次回调）。轮询每 300ms 只做一次字符串比较。
    const checkUrl = () => {
      if (document.hidden) {
        return;
      }
      if (location.href === lastUrl) {
        return;
      }
      lastUrl = location.href;
      refresh();
    };

    setInterval(checkUrl, URL_POLL_INTERVAL_MS);
    window.addEventListener("popstate", checkUrl);
    window.addEventListener("hashchange", checkUrl);
    document.addEventListener("visibilitychange", checkUrl);
    window.addEventListener("resize", () => {
      if (!fab || !fabPosition) {
        return;
      }
      fabPosition = clampPosition(fabPosition.left, fabPosition.top);
      applyFabPosition();
    });

    themeMq.addEventListener("change", () => {
      if (theme === "system") {
        applyTheme();
      }
    });
  }

  // ---------- 样式 ----------

  GM_addStyle(`
    #uuid-userscript-fab {
      position: fixed;
      right: 20px;
      bottom: 24px;
      z-index: 2147483647;
      display: flex;
      align-items: center;
      gap: 2px;
      padding: 4px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 999px;
      background: linear-gradient(135deg, #6366f1, #7c3aed);
      color: #fff;
      box-shadow: 0 8px 24px rgba(99, 102, 241, 0.45);
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
        "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif;
      transition: box-shadow 0.15s ease, filter 0.15s ease;
    }
    #uuid-userscript-fab:hover {
      filter: brightness(1.08);
      box-shadow: 0 10px 28px rgba(99, 102, 241, 0.55);
    }
    #uuid-userscript-fab.dragging {
      cursor: grabbing;
      filter: brightness(1.05);
      transition: none;
    }
    #uuid-userscript-fab.copied {
      background: linear-gradient(135deg, #059669, #10b981);
      box-shadow: 0 8px 24px rgba(16, 185, 129, 0.4);
    }
    #uuid-userscript-fab button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: none;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      line-height: 1;
      padding: 6px 10px;
      border-radius: 999px;
      cursor: grab;
      white-space: nowrap;
    }
    #uuid-userscript-fab .uuid-fab-gear {
      padding: 6px;
    }
    #uuid-userscript-fab .uuid-fab-gear:hover {
      background: rgba(255, 255, 255, 0.15);
    }
    #uuid-userscript-fab .uuid-fab-copy span {
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    #uuid-userscript-fab svg {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      pointer-events: none;
    }

    #uuid-userscript-mini {
      position: fixed;
      right: 20px;
      bottom: 24px;
      z-index: 2147483647;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 999px;
      background: linear-gradient(135deg, #6366f1, #7c3aed);
      color: #fff;
      box-shadow: 0 8px 24px rgba(99, 102, 241, 0.45);
      cursor: pointer;
      transition: filter 0.15s ease;
    }
    #uuid-userscript-mini:hover {
      filter: brightness(1.08);
    }
    #uuid-userscript-mini svg {
      width: 18px;
      height: 18px;
    }

    #uuid-userscript-panel {
      position: fixed;
      right: 20px;
      bottom: 84px;
      z-index: 2147483646;
      width: 300px;
      max-width: calc(100vw - 40px);
      background: #1a1d27;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 12px;
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
      color: #f4f4f5;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
        "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      line-height: 1.5;
      box-sizing: border-box;
    }
    #uuid-userscript-panel.hidden {
      display: none;
    }
    #uuid-userscript-panel * {
      box-sizing: border-box;
    }
    #uuid-userscript-panel .uuid-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 14px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 13px;
      font-weight: 600;
    }
    #uuid-userscript-panel .uuid-panel-close {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      padding: 0;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: #a1a1aa;
      cursor: pointer;
    }
    #uuid-userscript-panel .uuid-panel-close:hover {
      background: rgba(255, 255, 255, 0.1);
      color: #f4f4f5;
    }
    #uuid-userscript-panel .uuid-panel-close svg {
      width: 14px;
      height: 14px;
    }
    #uuid-userscript-panel .uuid-panel-body {
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    #uuid-userscript-panel label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #a1a1aa;
    }
    #uuid-userscript-panel select,
    #uuid-userscript-panel input {
      width: 100%;
      padding: 8px 10px;
      background: #0f1117;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 8px;
      color: #f4f4f5;
      font-size: 12px;
      outline: none;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    #uuid-userscript-panel select:focus,
    #uuid-userscript-panel input:focus {
      border-color: #6366f1;
      box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.35);
    }
    #uuid-userscript-panel input {
      font-family: "SF Mono", "Fira Code", "Cascadia Code", Consolas, monospace;
    }
    #uuid-userscript-panel input.invalid {
      border-color: #f87171;
      box-shadow: 0 0 0 3px rgba(248, 113, 113, 0.2);
    }
    #uuid-userscript-panel .uuid-panel-current {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    #uuid-userscript-panel .uuid-panel-uuid-select {
      flex: 1;
      min-width: 0;
      padding: 8px 30px 8px 10px;
      font-family: "SF Mono", "Fira Code", "Cascadia Code", Consolas, monospace;
      font-size: 11.5px;
    }
    #uuid-userscript-panel .uuid-panel-uuid-select:disabled {
      color: #a1a1aa;
      font-style: italic;
      opacity: 0.7;
    }
    #uuid-userscript-panel .uuid-panel-copy {
      flex-shrink: 0;
      padding: 8px 10px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 8px;
      background: #222633;
      color: #f4f4f5;
      font-size: 12px;
      cursor: pointer;
    }
    #uuid-userscript-panel .uuid-panel-copy:hover {
      background: #2a2f3d;
    }
    #uuid-userscript-panel .uuid-panel-error {
      font-size: 11px;
      color: #f87171;
      margin: -2px 0 0;
    }
    #uuid-userscript-panel .uuid-panel-error.hidden {
      display: none;
    }
    #uuid-userscript-panel .uuid-panel-apply {
      width: 100%;
      padding: 10px 16px;
      border: none;
      border-radius: 8px;
      background: linear-gradient(135deg, #6366f1, #7c3aed);
      color: #fff;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      box-shadow: 0 4px 14px rgba(99, 102, 241, 0.35);
    }
    #uuid-userscript-panel .uuid-panel-apply:hover:not(:disabled) {
      filter: brightness(1.08);
    }
    #uuid-userscript-panel .uuid-panel-apply:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    #uuid-userscript-panel .uuid-panel-status {
      min-height: 16px;
      font-size: 11px;
      color: #a1a1aa;
      margin: 0;
    }
    #uuid-userscript-panel .uuid-panel-status.ok {
      color: #34d399;
    }
    #uuid-userscript-panel .uuid-panel-status.err {
      color: #f87171;
    }
    #uuid-userscript-panel .uuid-panel-regex-row {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-top: -2px;
    }
    #uuid-userscript-panel .uuid-panel-regex-row.hidden {
      display: none;
    }
    #uuid-userscript-panel .uuid-panel-regex {
      font-family: "SF Mono", "Fira Code", "Cascadia Code", Consolas, monospace;
    }
    #uuid-userscript-panel .uuid-panel-regex.invalid {
      border-color: #f87171;
      box-shadow: 0 0 0 3px rgba(248, 113, 113, 0.2);
    }
    #uuid-userscript-panel .uuid-panel-regex-error {
      font-size: 11px;
      color: #f87171;
      margin: -2px 0 0;
    }
    #uuid-userscript-panel .uuid-panel-regex-error.hidden {
      display: none;
    }

    /* ---- 设置折叠区 ---- */
    #uuid-userscript-panel .uuid-panel-settings-summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
      user-select: none;
      list-style: none;
    }
    #uuid-userscript-panel .uuid-panel-settings-summary::-webkit-details-marker {
      display: none;
    }
    #uuid-userscript-panel .uuid-panel-settings-summary span {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #a1a1aa;
    }
    #uuid-userscript-panel .uuid-panel-settings-chevron {
      width: 14px;
      height: 14px;
      color: #a1a1aa;
      transition: transform 0.15s ease;
    }
    #uuid-userscript-panel .uuid-panel-settings[open] .uuid-panel-settings-chevron {
      transform: rotate(180deg);
    }
    #uuid-userscript-panel .uuid-panel-settings-body {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-top: 8px;
      margin-top: 8px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    #uuid-userscript-panel .uuid-panel-theme-row,
    #uuid-userscript-panel .uuid-panel-fab-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    #uuid-userscript-panel .uuid-panel-theme-row select {
      width: auto;
    }
    #uuid-userscript-panel .uuid-panel-fab-row input {
      width: auto;
      accent-color: #6366f1;
    }

    /* ---- 浅色（白色）主题 ---- */
    html.us-theme-light #uuid-userscript-panel {
      background: #ffffff;
      border-color: rgba(0, 0, 0, 0.12);
      color: #1f2328;
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.12);
    }
    html.us-theme-light #uuid-userscript-panel .uuid-panel-head,
    html.us-theme-light #uuid-userscript-panel .uuid-panel-settings-body {
      border-bottom-color: rgba(0, 0, 0, 0.12);
    }
    html.us-theme-light #uuid-userscript-panel label,
    html.us-theme-light #uuid-userscript-panel .uuid-panel-status,
    html.us-theme-light #uuid-userscript-panel .uuid-panel-close,
    html.us-theme-light #uuid-userscript-panel .uuid-panel-settings-summary span,
    html.us-theme-light #uuid-userscript-panel .uuid-panel-settings-chevron {
      color: #656d76;
    }
    html.us-theme-light #uuid-userscript-panel .uuid-panel-close:hover {
      background: rgba(0, 0, 0, 0.08);
      color: #1f2328;
    }
    html.us-theme-light #uuid-userscript-panel select,
    html.us-theme-light #uuid-userscript-panel input {
      background: #f6f8fa;
      border-color: rgba(0, 0, 0, 0.12);
      color: #1f2328;
    }
    html.us-theme-light #uuid-userscript-panel input::placeholder {
      color: #9ca3af;
    }
    html.us-theme-light #uuid-userscript-panel .uuid-panel-uuid-select:disabled {
      color: #656d76;
    }
    html.us-theme-light #uuid-userscript-panel .uuid-panel-copy {
      background: #eaeef2;
      border-color: rgba(0, 0, 0, 0.12);
      color: #1f2328;
    }
    html.us-theme-light #uuid-userscript-panel .uuid-panel-copy:hover {
      background: #e2e8f0;
    }
    html.us-theme-light #uuid-userscript-panel .uuid-panel-status.ok {
      color: #16a34a;
    }
    html.us-theme-light #uuid-userscript-panel .uuid-panel-status.err,
    html.us-theme-light #uuid-userscript-panel .uuid-panel-error,
    html.us-theme-light #uuid-userscript-panel .uuid-panel-regex-error {
      color: #dc2626;
    }
    html.us-theme-light #uuid-userscript-panel input.invalid,
    html.us-theme-light #uuid-userscript-panel .uuid-panel-regex.invalid {
      border-color: #dc2626;
    }
  `);

  // ---------- 启动 ----------

  loadSettings();
  applyTheme();
  buildPanel();
  syncFab();
  watchUrlChanges();
})();
