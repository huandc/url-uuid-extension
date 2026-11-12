// uuid-core.js 的行为回归。用法：node scripts/test-core.mjs
// 跑的是「三份实现现在共用的那一份」，所以这里过了，插件与油猴的核心行为就都过。
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const core = require(path.join(ROOT, "modules/chrome-uuid-extension/uuid-core.js"));

const {
  FORMATS,
  toDashedUuid,
  toCompactUuid,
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
} = core;

let total = 0;
let fail = 0;
function eq(actual, expected, label) {
  total += 1;
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    fail += 1;
    console.log(`✗ ${label}\n    实际 ${a}\n    期望 ${e}`);
  }
}
function t(cond, label) {
  eq(Boolean(cond), true, label);
}

const V = {
  1: "a1b2c3d4-e5f6-1789-a012-3456789abcde",
  2: "a1b2c3d4-e5f6-2789-a012-3456789abcde",
  3: "a1b2c3d4-e5f6-3789-a012-3456789abcde",
  4: "a1b2c3d4-e5f6-4789-a012-3456789abcde",
  5: "a1b2c3d4-e5f6-5789-a012-3456789abcde",
  6: "a1b2c3d4-e5f6-6789-a012-3456789abcde",
  7: "a1b2c3d4-e5f6-7789-a012-3456789abcde",
  8: "a1b2c3d4-e5f6-8789-a012-3456789abcde",
};
const compactOf = (u) => u.replace(/-/g, "");
const B = "b1c2d3e4-f5a6-4789-8bcd-ef0123456789";
const COMPACT_B = compactOf(B);

// ---------- 1) 版本位 v1-v8 全支持，nil / 版本位 0 / 变体位非法 不命中 ----------
for (const [ver, uuid] of Object.entries(V)) {
  t(FORMATS.dashed.pattern.test(uuid), `dashed 命中 v${ver}`);
  eq(extractUuids(`https://x.com/a/${uuid}`, FORMATS.dashed).length, 1, `extractUuids 找到 v${ver}`);
  t(FORMATS.compact.pattern.test(compactOf(uuid)), `compact 命中 v${ver}`);
}
{
  const nil = "00000000-0000-0000-0000-000000000000";
  const badVariant = "a1b2c3d4-e5f6-4789-c012-3456789abcde";
  const v0 = "a1b2c3d4-e5f6-0789-a012-3456789abcde";
  for (const [name, s] of [["nil", nil], ["变体位 c", badVariant], ["版本位 0", v0]]) {
    t(!FORMATS.dashed.pattern.test(s), `dashed 不命中 ${name}`);
    t(!FORMATS.compact.pattern.test(s.replace(/-/g, "")), `compact 不命中 ${name}`);
    eq(extractUuids(`https://x.com/${s}`, FORMATS.dashed), [], `extractUuids 也不命中 ${name}`);
  }
}

// ---------- 2) 边界：串在更长 hex 串里不算命中 ----------
{
  const cases = [
    ["38 位 hex", "https://x.com/ffa1b2c3d4e5f64789a0123456789abcdeeeee"],
    ["33 位 hex", "https://x.com/a1b2c3d4e5f64789a0123456789abcdee"],
    ["dashed 前接 hex", "https://x.com/ffa1b2c3d4-e5f6-4789-a012-3456789abcde"],
    ["dashed 后接 hex", "https://x.com/a1b2c3d4-e5f6-4789-a012-3456789abcdeff"],
  ];
  for (const [name, url] of cases) {
    eq(extractUuids(url, FORMATS.dashed), [], `dashed 不误报：${name}`);
    eq(extractUuids(url, FORMATS.compact), [], `compact 不误报：${name}`);
  }
  // 下划线 / 大写 / 前后普通字符 照常命中
  t(FORMATS.compact.pattern.test(COMPACT_B), "compact 命中纯 32 位");
  eq(extractUuids(`https://x.com/_${COMPACT_B}_`, FORMATS.compact).length, 1, "compact 命中下划线包围");
  eq(extractUuids(`https://x.com/${V[4].toUpperCase()}`, FORMATS.dashed)[0].value, V[4], "大写输入按小写展示");
  eq(extractUuids(`https://x.com/${V[7]}?a=1#b`, FORMATS.dashed)[0].value, V[7], "带 query/hash 命中");
}

// ---------- 3) 多个 UUID：按展示值去重、hits 记对位置 ----------
{
  const url = `https://x.com/${V[4]}/edit?ref=${B}&alt=${COMPACT_B}`;
  const list = extractUuids(url, FORMATS.dashed);
  eq(list.map((e) => e.value), [V[4], B], "dashed 找到两个且顺序正确");
  eq(list[1].hits.length, 1, "另一个 UUID 只有一处命中（compact 形式不被 dashed 重复算）");
  for (const entry of list) {
    for (const hit of entry.hits) {
      eq(url.slice(hit.index, hit.index + hit.raw.length), hit.raw, `hit 位置能对回原文：${hit.raw}`);
    }
  }
  // 同一个 UUID 在 URL 出现两次（不同大小写）→ 去重成一条、两个 hit
  const twice = `https://x.com/${V[5]}?copy=${V[5].toUpperCase()}`;
  const l2 = extractUuids(twice, FORMATS.dashed);
  eq(l2.length, 1, "同一 UUID 两处命中合并成一条");
  eq(l2[0].hits.length, 2, "合并后保留两个 hit");
  eq(l2[0].hits.map((h) => h.index), [14, 56], "两个 hit 的 index 正确");
  // compact 格式下 dashed 里那段不算命中（正则决定，不是 bug）
  eq(extractUuids(url, FORMATS.compact).map((e) => e.value), [COMPACT_B], "切 compact 只认 compact 形式");
}

// ---------- 4) 自定义格式 ----------
{
  eq(parseRegexSource("  /id-(\\d+)/  "), "id-(\\d+)", "parseRegexSource 去掉 /.../");
  eq(parseRegexSource("id-(\\d+)"), "id-(\\d+)", "parseRegexSource 原样返回");
  eq(parseRegexSource("   "), "", "parseRegexSource 空输入");
  eq(parseRegexSource(null), "", "parseRegexSource null");
  eq(compileCustomPattern("id-(\\d+)") instanceof RegExp, true, "合法正则编译成功");
  eq(compileCustomPattern("(unclosed"), null, "非法正则返回 null");
  eq(compileCustomPattern("   "), null, "空正则返回 null");

  const fmt = buildCustomFormat("/id-(\\d+)/");
  eq(fmt.id, "custom", "自定义格式 id");
  eq(fmt.format("  ID-42 "), "ID-42", "自定义格式只 trim");
  eq(fmt.isValid("id-42"), true, "自定义 isValid 命中");
  eq(fmt.isValid("nope"), false, "自定义 isValid 不命中");
  eq(buildCustomFormat("id-(\\d+)").errorHint, "输入内容未匹配自定义正则", "有输入时的 errorHint");
  eq(buildCustomFormat("").errorHint, "请输入或修正正则表达式", "无输入时的 errorHint");
  eq(buildCustomFormat("(unclosed").isValid("x"), false, "非法正则 isValid 恒 false");
  eq(extractUuids("https://x.com/id-42/edit", buildCustomFormat("id-(\\d+)")), [{ value: "id-42", hits: [{ index: 14, raw: "id-42" }] }], "自定义格式提取");
  // 零宽匹配不应死循环
  eq(extractUuids("xxabc", buildCustomFormat("x*")).map((e) => e.value), ["xx"], "零宽匹配跳过不死循环");
  eq(extractUuids("https://x.com/", buildCustomFormat("https?://")).length, 1, "自定义格式也能匹配 URL 前缀");
}

// ---------- 5) resolveFormat / isKnownFormatId ----------
{
  eq(isKnownFormatId("dashed"), true, "isKnownFormatId dashed");
  eq(isKnownFormatId("compact"), true, "isKnownFormatId compact");
  eq(isKnownFormatId("custom"), true, "isKnownFormatId custom");
  eq(isKnownFormatId("nope"), false, "isKnownFormatId 未知");
  eq(isKnownFormatId(null), false, "isKnownFormatId null");
  eq(resolveFormat("compact", "").id, "compact", "resolveFormat compact");
  eq(resolveFormat("nope", "").id, "dashed", "未知 id 退回 dashed");
  eq(resolveFormat("custom", "id-(\\d+)").id, "custom", "resolveFormat custom");
  eq(resolveFormat("custom", "").pattern, null, "自定义正则留空时 pattern 为 null");
  eq(extractUuids(`https://x.com/${V[4]}`, resolveFormat("custom", "")), [], "自定义正则留空时提取为空");
}

// ---------- 6) extractUuid（悬浮按钮用） ----------
{
  eq(extractUuid(`https://x.com/${V[7]}/edit`, FORMATS.dashed), V[7], "extractUuid 返回展示值");
  eq(extractUuid(`https://x.com/${COMPACT_B}`, FORMATS.compact), COMPACT_B, "extractUuid compact 保持 compact 展示");
  eq(extractUuid("https://x.com/none", FORMATS.dashed), null, "extractUuid 无匹配返回 null");
  eq(extractUuid("https://x.com/none", buildCustomFormat("")), null, "extractUuid 自定义无 pattern 返回 null");
  eq(extractUuid(`https://x.com/${B}`, FORMATS.dashed), B, "extractUuid 取第一个");
}

// ---------- 7) replaceHits ----------
{
  const url = `https://x.com/${V[4]}/edit?ref=${B}`;
  const list = extractUuids(url, FORMATS.dashed);
  const newU = "11111111-2222-4333-8444-555555555555";
  eq(replaceHits(url, list[0].hits, newU), `https://x.com/${newU}/edit?ref=${B}`, "只替换选中的那一个");
  eq(replaceHits(url, list[1].hits, newU), `https://x.com/${V[4]}/edit?ref=${newU}`, "替换第二个");
  // 同一 UUID 两处命中都要换
  const twice = `https://x.com/${V[5]}?copy=${V[5].toUpperCase()}`;
  const hits = extractUuids(twice, FORMATS.dashed)[0].hits;
  eq(replaceHits(twice, hits, newU), `https://x.com/${newU}?copy=${newU}`, "两处命中都替换（前一处改动不顶偏后一处）");
  // 位置失效就跳过，不猜
  eq(replaceHits(url, [{ index: 999, raw: V[4] }], newU), url, "位置越界时原样返回");
  eq(replaceHits(url, [{ index: 14, raw: "对不上" }], newU), url, "位置内容对不上时跳过");
  // 更长 hex 串里的片段本来就不在 hits 里
  const padded = `https://x.com/ff${V[4]}ff`;
  eq(extractUuids(padded, FORMATS.dashed), [], "加 hex 前后缀的 URL 提取为空");
  eq(replaceHits(padded, [], newU), padded, "空 hits 不做改动");
}

// ---------- 8) uuidKey / pickSelectedValue ----------
{
  eq(uuidKey(V[4]), compactOf(V[4]), "uuidKey dashed → 32 位");
  eq(uuidKey(COMPACT_B), COMPACT_B, "uuidKey compact 原样");
  eq(uuidKey(COMPACT_B.toUpperCase()), COMPACT_B, "uuidKey 大小写归一");
  eq(uuidKey("ABCD1234"), "", "uuidKey 8 位 hex 不算 UUID");
  eq(uuidKey("id-42"), "", "uuidKey 非 UUID 返回空串");
  eq(uuidKey(null), "", "uuidKey null");
  eq(uuidKey(""), "", "uuidKey 空串");

  const list = [{ value: V[4] }, { value: B }];
  eq(pickSelectedValue(list, V[4]), V[4], "pick 精确命中");
  eq(pickSelectedValue([{ value: COMPACT_B }], B), COMPACT_B, "pick dashed → compact 认出同一个");
  eq(pickSelectedValue([{ value: B }], COMPACT_B), B, "pick compact → dashed 认出同一个");
  eq(pickSelectedValue(list, V[7]), null, "pick 不在列表返回 null");
  eq(pickSelectedValue(list, null), null, "pick 没有上次选中返回 null");
  eq(pickSelectedValue([{ value: "id-42" }], "id-42"), "id-42", "pick 自定义文本精确匹配");
  eq(pickSelectedValue([{ value: "abcd1234" }], "abcd-1234"), null, "pick 非 UUID 文本不误判");
}

// ---------- 9) 格式化与校验 ----------
{
  eq(toDashedUuid(COMPACT_B), B, "toDashedUuid");
  eq(toCompactUuid(B), COMPACT_B, "toCompactUuid");
  eq(toDashedUuid("  ID-42  "), "id-42", "toDashedUuid 非 UUID 文本只 trim+小写");
  eq(toCompactUuid("  ID-42  "), "id42", "toCompactUuid 会去掉连字符（只影响 UUID 以外文本的次要行为）");
  eq(FORMATS.dashed.isValid(V[4]), true, "dashed.isValid 接受 dashed");
  eq(FORMATS.dashed.isValid(COMPACT_B), true, "dashed.isValid 接受 compact 输入");
  eq(FORMATS.compact.isValid(B), true, "compact.isValid 接受 dashed 输入");
  eq(FORMATS.dashed.isValid("nope"), false, "dashed.isValid 拒绝乱串");
  // 死代码：老的 FORMATS.*.global 字段应当已经删掉
  eq("global" in FORMATS.dashed, false, "FORMATS.dashed 不再有 global 字段");
  eq("global" in FORMATS.compact, false, "FORMATS.compact 不再有 global 字段");
}

console.log(`\n合计 ${total} 条断言，${fail} 条不符预期`);
process.exit(fail === 0 ? 0 : 1);
