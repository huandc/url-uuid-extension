// 校验 uuid-core.js 与油猴脚本里内联的那段核心代码是否逐字一致，以及三处接线是否还在。
// 用法：node scripts/check-core-sync.mjs          （仓库根目录或任意目录都可以）
// 退出码 0 = 通过，1 = 有不一致/接线缺失。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORE = path.join(ROOT, "modules/chrome-uuid-extension/uuid-core.js");
const USER = path.join(ROOT, "userscript/url-uuid.user.js");
const POPUP_HTML = path.join(ROOT, "modules/chrome-uuid-extension/popup.html");
const MANIFEST = path.join(ROOT, "modules/chrome-uuid-extension/manifest.json");

const BEGIN = "// #region uuid-core";
const END = "// #endregion uuid-core";

let failures = 0;
function fail(msg) {
  failures += 1;
  console.log(`✗ ${msg}`);
}
function ok(msg) {
  console.log(`✓ ${msg}`);
}

function extractRegion(file) {
  const text = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const start = text.indexOf(BEGIN);
  if (start < 0) {
    throw new Error(`${path.relative(ROOT, file)} 里找不到 "${BEGIN}" 标记`);
  }
  if (text.indexOf(BEGIN, start + 1) >= 0) {
    throw new Error(`${path.relative(ROOT, file)} 里有多个 "${BEGIN}" 标记，无法确定比对范围`);
  }
  const endIdx = text.indexOf(END, start);
  if (endIdx < 0) {
    throw new Error(`${path.relative(ROOT, file)} 里找不到 "${END}" 标记`);
  }
  return text.slice(start, endIdx + END.length);
}

let coreRegion, userRegion;
try {
  coreRegion = extractRegion(CORE);
  userRegion = extractRegion(USER);
} catch (e) {
  fail(e.message);
  process.exit(1);
}

// 1) 逐字比对
if (coreRegion === userRegion) {
  ok(`uuid-core.js 与油猴脚本内联的核心区逐字一致（${coreRegion.split("\n").length} 行）`);
} else {
  const a = coreRegion.split("\n");
  const b = userRegion.split("\n");
  let line = 0;
  while (line < Math.min(a.length, b.length) && a[line] === b[line]) line += 1;
  fail(
    `核心区不一致，首个差异在第 ${line + 1} 行：\n` +
      `    uuid-core.js : ${JSON.stringify(a[line] ?? "<缺行>")}\n` +
      `    userscript  : ${JSON.stringify(b[line] ?? "<缺行>")}`
  );
  console.log("  → 改核心逻辑只改 uuid-core.js，再把 #region uuid-core 区整段粘进油猴脚本");
}

// 2) 导出表里的名字都得在核心区里定义
const exportBlock = coreRegion.slice(coreRegion.indexOf("const UUIDCore = {"));
const exported = [...exportBlock.matchAll(/^\s{4}(\w+),$/gm)].map((m) => m[1]);
if (exported.length === 0) {
  fail("没能从 uuid-core.js 的 UUIDCore 导出表里解析出任何名字");
} else {
  const missing = exported.filter(
    (name) =>
      !new RegExp(`function ${name}\\(`).test(coreRegion) &&
      !new RegExp(`const ${name} =`).test(coreRegion)
  );
  if (missing.length === 0) {
    ok(`导出表 ${exported.length} 个名字在核心区里都有定义`);
  } else {
    fail(`导出表里这些名字在核心区没有定义：${missing.join(", ")}`);
  }
}

// 3) 消费方不该再自己定义核心函数（否则又回到各抄一份）
function assertNoLocalDef(file, names) {
  const text = fs.readFileSync(file, "utf8");
  const dup = names.filter((n) => new RegExp(`function ${n}\\(`).test(text));
  const rel = path.relative(ROOT, file);
  if (dup.length === 0) {
    ok(`${rel} 没有重复定义核心函数`);
  } else {
    fail(`${rel} 里又定义了核心函数：${dup.join(", ")}`);
  }
}
const coreNames = exported.filter((n) => n !== "FORMATS");
assertNoLocalDef(path.join(ROOT, "modules/chrome-uuid-extension/popup.js"), coreNames);
assertNoLocalDef(path.join(ROOT, "modules/chrome-uuid-extension/content.js"), coreNames);
// 油猴那边核心函数只允许出现在内联区里：去掉内联区后不应再有 function 定义
{
  const text = fs.readFileSync(USER, "utf8");
  const outside = text.replace(userRegion, "");
  const dup = coreNames.filter((n) => new RegExp(`function ${n}\\(`).test(outside));
  if (dup.length === 0) {
    ok("userscript/url-uuid.user.js 内联区之外没有重复定义核心函数");
  } else {
    fail(`userscript/url-uuid.user.js 内联区之外又定义了：${dup.join(", ")}`);
  }
}

// 4) 接线：popup.html 先引核心再引 popup.js；manifest 里 uuid-core.js 在 content.js 之前
{
  const html = fs.readFileSync(POPUP_HTML, "utf8");
  const coreAt = html.indexOf('src="uuid-core.js"');
  const popupAt = html.indexOf('src="popup.js"');
  if (coreAt >= 0 && popupAt > coreAt) {
    ok("popup.html 在 popup.js 之前引入 uuid-core.js");
  } else {
    fail("popup.html 没有在 popup.js 之前引入 uuid-core.js");
  }
}
{
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
  const js = manifest.content_scripts?.[0]?.js || [];
  const i = js.indexOf("uuid-core.js");
  const j = js.indexOf("content.js");
  if (i >= 0 && j > i) {
    ok("manifest 的 content_scripts.js 里 uuid-core.js 排在 content.js 之前");
  } else {
    fail(`manifest 的 content_scripts.js 顺序不对：${JSON.stringify(js)}`);
  }
}

console.log(failures === 0 ? "\n全部通过" : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
