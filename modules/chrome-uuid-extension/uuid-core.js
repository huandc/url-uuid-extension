/**
 * uuid-core.js —— 插件与油猴脚本共用的 UUID 核心逻辑（唯一来源）
 *
 * 三份消费方：
 *   1. modules/chrome-uuid-extension/popup.js     —— 弹窗，popup.html 里用 <script> 先引入本文件
 *   2. modules/chrome-uuid-extension/content.js   —— 页内悬浮按钮，manifest 的 content_scripts.js 前置引入
 *   3. userscript/url-uuid.user.js                —— 油猴脚本只能单文件，把下面的 #region uuid-core
 *                                                   区逐字内联
 *
 * 改逻辑只改本文件，然后同步油猴脚本里内联的那段；`node scripts/check-core-sync.mjs`
 * 会比对两段是否逐字一致，不一致直接报错（这是防止三份实现再次漂移的护栏）。
 *
 * 这里全部是纯函数：不读任何全局设置变量。需要「当前格式」「当前自定义正则」的地方，
 * 由调用方把 customRegexSource 作为参数传进来——这样三份消费方共用同一份实现，而各自的
 * 存储与 UI 状态互不干扰。
 */
(function (root) {
  "use strict";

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

  if (typeof module === "object" && module.exports) {
    module.exports = UUIDCore;
  } else {
    root.UUIDCore = UUIDCore;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
