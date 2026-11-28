# 自建插件市场索引（format 1）

官方「插件市场」页面读的是**可配置的索引 URL**（`dsh-plugin-market`：*Configured plugin market indexes*）。
也就是说：把下面这份 JSON 放到任何能公开访问的 https 地址（GitHub Pages、raw.githubusercontent.com、自己的 CDN），
用户在市场的「索引」设置里加上这个 URL，就能搜到本插件。

字段约束来自 `@deepseek-ai/dsh-plugin-market-index` 的 format 1：

- `format` 必须是 `1`
- `title` / `description` 是 `LocalizedText`：字符串，或 `{ "en": "...", "<locale>": "..." }`，**`en` 必填**
- `versions[].source` 只能是：
  - `{ "type": "npm" }`（可选 `registry`），或
  - `{ "type": "git", "url": "https://…", "commit": "<40 位小写 hex>", "path"?: "…" }`
- `versions[]` 按 SemVer 降序，`version` 精确
- `metadata.category` 必须在顶层 `metadata.categories` 里声明过
- `icon` 可以是 base64 `data:` URL，也可以是**相对索引 URL 的路径**（发布时把 icon.svg 一起放上去）
- `repository` 只用于展示，**不是安装源**

发布 npm 之后，把 `versions[0].version` 改成实际版本、`publishTimestamp` 改成真实发布时间（Unix 秒），即可。
