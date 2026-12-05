# demo —— 30 秒看它到底做什么

不需要启动 DSH、不联网、不装依赖，只用仓库里的代码跑一遍**真实判定**：

```bash
node demo/check.mjs      # 打印真实对账行（走 src/evidence.js 的 judgeAll）
node demo/make-gif.mjs   # 重新生成 docs/screenshots 里的 PNG/GIF（需要 ffmpeg）
```

## 里面有什么

| 文件 | 作用 |
|---|---|
| `TASK.md` | 演示清单：4 条验收项，file / command / manual 三种证据都覆盖 |
| `fixtures/page.css` | 故意漏掉横向滚动的隐藏规则 → A1 判「未通过」 |
| `fixtures/test.mjs` | 故意让一条单测失败（exit 1）→ A2 判「未通过」 |
| `fixtures/dist.txt` | 含 `built` → A3 判「通过」 |
| `check.mjs` | 把宿主的 io 换成脚本里的 exec/readFile，调同一套 `judgeAll` |
| `make-gif.mjs` | 把真实输出逐行画成 PNG/GIF（README 首屏那张） |

## 真实输出

```
交账 · demo-checkout-flow   未达标：2 项 · 未验证 1 项
  ✗ A1   首页在 375px 下没有横向滚动
  ✗ A2   单元测试全部通过
  ✓ A3   构建产物包含 built 标记
  ? A4   发布说明已由人确认
      需要人工确认（默认未验证）

对账：1/4 通过，未通过 2 项，未验证 1 项
✗ A1 首页在 375px 下没有横向滚动 —— file `demo/fixtures/page.css` 不含「overflow-x: hidden」
✗ A2 单元测试全部通过 —— command `node demo/fixtures/test.mjs` 退出码 1（1 failed；FAIL 金额四舍五入到分）
✗ A4 发布说明已由人确认 —— 未验证：需要人工确认（默认未验证）
```

想让它变绿：给 `fixtures/page.css` 补上隐藏规则、把 `fixtures/test.mjs` 里那条失败用例改绿，
A4 则要在真实会话里由人点「我确认通过」——**插件不能替人点**。

> 这个 demo 只演示判定与排版，不是产品的一部分；真实用法见 [README](../README.md)。
