# url-uuid-extension

从当前页面 URL 中提取 UUID 的工具集，支持一键复制与替换后刷新。

提供两种使用方式：

- **Chrome 插件**（Manifest V3）：`modules/chrome-uuid-extension/`
- **油猴脚本**（Tampermonkey / Greasemonkey）：`userscript/url-uuid.user.js`

## 功能

- 下拉选择 UUID 格式：`UUID（带 -）` / `UUID（不带 -）` / `自定义格式（正则）`，选择会自动保存；自定义正则支持 `pattern` 或 `/pattern/` 写法，自动加 `i` 标志
- 可开关「显示悬浮按钮」；开启后页面含 UUID 时显示可拖动复制按钮，位置会记住
- 界面主题可选：`白色` / `黑色` / `跟随系统`（弹窗与油猴面板同步支持）
- 按所选格式识别、展示、复制、替换当前 URL 中的 UUID；URL 含多个 UUID 时以下拉框选择，替换时仅替换所选的那一个
- 输入新 UUID 后点击「确定并刷新」，替换 URL 并跳转
- 严格校验 UUID 版本（v1–v8）与变体位，避免误识别

## Chrome 插件

安装（开发者模式）：

1. 打开 Chrome，访问 `chrome://extensions/`
2. 开启右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**
4. 选择本目录：`modules/chrome-uuid-extension`

详见 [`modules/chrome-uuid-extension/README.md`](modules/chrome-uuid-extension/README.md)。

## 油猴脚本

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)（或 Greasemonkey）扩展
2. 新建脚本，将 [`userscript/url-uuid.user.js`](userscript/url-uuid.user.js) 的全部内容粘贴进去（或直接把该文件拖入 Tampermonkey 管理面板）
3. 保存后打开任意含 UUID 的页面即可使用

与插件版相同的用法：右下角「复制 UUID」悬浮按钮点击复制、可拖动记忆位置；点击旁边的 ⚙ 打开设置面板，可切换格式、查看 / 复制当前 UUID、输入新 UUID 后「确定并刷新」。

> 油猴版的设置（格式、按钮位置）保存在脚本自身的 GM 存储中，与插件版互不影响，可同时使用。

## 版本

两个版本功能同步演进，版本号保持一致，当前均为 `1.6.0`：

- 插件：`modules/chrome-uuid-extension/manifest.json` 的 `version`
- 油猴脚本：`userscript/url-uuid.user.js` 头部的 `@version`

改功能时两份一起改、一起升版本号，避免出现「脚本比插件新 / 旧」对不上号的情况。

## 文件结构

```
url-uuid-extension/
├── modules/
│   └── chrome-uuid-extension/   # Chrome 插件（Manifest V3）
│       └── uuid-core.js         # UUID 核心逻辑（唯一来源）
├── userscript/
│   └── url-uuid.user.js         # 油猴脚本（内联同一份核心逻辑）
└── scripts/
    ├── check-core-sync.mjs      # 校验油猴内联的核心区与 uuid-core.js 逐字一致
    └── test-core.mjs            # 核心逻辑的行为回归
```

## 开发

UUID 的格式正则、提取、按位置替换、选中项保持等逻辑只在
[`modules/chrome-uuid-extension/uuid-core.js`](modules/chrome-uuid-extension/uuid-core.js)
里写一份：插件侧由 `popup.html` / `manifest.json` 引入，油猴脚本因为只能单文件，
用 `// #region uuid-core` 标记把同一段逐字内联。

改核心逻辑：只改 `uuid-core.js`，再把 `#region uuid-core` 区整段粘进油猴脚本，然后跑

```bash
node scripts/check-core-sync.mjs   # 两段是否逐字一致、接线是否还在
node scripts/test-core.mjs         # 提取 / 替换 / 自定义正则 / 选中项的行为回归
```

两段不一致时 `check-core-sync.mjs` 会直接报出首个差异行。
