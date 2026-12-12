# 交账 · dsh-reconcile

[![npm](https://img.shields.io/npm/v/dsh-reconcile)](https://www.npmjs.com/package/dsh-reconcile)
[![license](https://img.shields.io/github/license/abcdefg592/dsh-reconcile)](LICENSE)
[![tests](https://img.shields.io/badge/tests-93%2F93%20%2B%2065%2F65-brightgreen)](#自检离线不联网不启宿主)

> **给 AI 的任务收尾装一份能被复查的账。**
> 验收清单写进 `TASK.md`，命令与文件断言由插件自己跑；模型说「做完了」不算数。
> 它不判断你的需求对不对——判定不在模型手里，**但出题权还在模型**，所以它把清单和改动都摊在你面前。

![真实对账输出（demo/check.mjs 跑出来的）](docs/screenshots/demo-terminal.gif)

- **判定由插件跑**：command 退出码 / 文件断言 / 人工确认；三态只有 **通过 · 未通过 · 未验证**。
- **收尾一行由插件渲染在答复之外**：`未达标：F 项 · 未验证 U 项`——未通过与未验证分开报，命令没跑成不会冒充「做错了」。
- **别人的账不碰**：别人的 `TASK.md` 返回 `FOREIGN_TASK`；没有属主的老清单返回 `UNCLAIMED_TASK`，只有你在面板点「接管清单」才接管。
- **不把绿账抹掉**：自动对账默认不执行命令；清单里有 command 项时整轮跳过，保留上一次全量对账的结果。

30 秒自己跑一遍（不需要 DSH、不联网）：

```bash
node demo/check.mjs      # 用同一套判定代码跑 demo/TASK.md，打印真实对账行
node demo/make-gif.mjs   # 重新生成上面这张图和 GIF（需要 ffmpeg）
```

安装：`dsh plugin add dsh-reconcile` · 源码 `github:abcdefg592/dsh-reconcile`

## 长什么样

每个 turn 收尾时，插件在会话里单独渲染一行对账结果——这行不在模型输出里，模型没有写入通道：

```
交账 · demo-checkout-flow   未达标：2 项 · 未验证 1 项
  ✗  A1 首页在 375px 下没有横向滚动 —— file `demo/fixtures/page.css` 不含「overflow-x: hidden」
  ✗  A2 单元测试全部通过 —— command `node demo/fixtures/test.mjs` 退出码 1（1 failed）
  ✓  A3 构建产物包含 built 标记
  ?  A4 发布说明已由人确认 —— 未验证：需要人工确认
```

输入框下面实时打分。零模型调用，命中的信号逐条列出来，点一下就带证据问你：

![轻提示：含糊度 55 与分值构成](docs/screenshots/01-hint.png)

点「先查再问」后，只有**请求字面命中**的候选才会出现（带 git / 修改时间等加权证据）；一个都命不中就是 0 个候选：

![带证据的候选面板](docs/screenshots/02-candidates.png)


---

## 为什么做这个

这条赛道上已经有十来个「先问几个问题再改写」的同类插件。所以本插件**不把「问得更好」当卖点**：
先核事实与含糊度打分都只做到够用，真正投入在**收工时的验收对账**——
把「什么算做完」在开工时写成清单，收工时由插件自己跑的判定结果逐条核，模型不能自己宣布通过。

## 和现有 13 个插件的差别

1. 它们把「问」当终点，我们把它当起点：问之前先在 git / mtime / 会话日志里核事实，候选必须带证据。
2. 它们优化问题措辞，我们只管「该不该打断」——一张固定分值表 + 两个可调阈值，零模型调用。
3. 它们没有收工时的那一下：我们把清单写进 `TASK.md`，判定与证据只由插件写 `TASK.evidence.json`，
   收尾的 `未达标：N 项` 由插件渲染，模型删不掉。

## 三个机制

- **先核事实**：候选**只来自请求字面命中**（「那个页面」要能在工作区里对到页面目录这类线索）；
  git 最近改动 / 修改时间 / 本会话引用过的路径只做**加权**，不能自己把候选抬进名单，且路径必须真实存在。
  **0 个候选是设计，不是失败**：这时它会直接问，而不是硬凑三个看起来很像的路径
  （选项最后一项固定「我不知道，你替我定」）。
  提问不只问「哪个目标」：`action=ask` 会按任务类型补问**效果维度**——动画问风格/节奏、页面问视觉方向/适配目标、
  文档问受众/篇幅、代码问改动范围/验收方式（认不出类型就问交付物/验收标准），总共最多 3 个问题。
  问完返回 `completedPrompt`：把用户原话 + 选中目标 + 维度答案拼成一段**可直接执行**的提示词，后续按它执行。
- **含糊度打分**：10 条信号固定加减分，夹到 0~100；`<40` 不打断、`40~70` 轻提示、`>70` 先问再动手。
  第 10 条是 `疑似乱码/无实际意图 +15`：无中文、无常见英文词、字母 ≥ 8，且字符多样性 < 0.5 或元音比例 < 0.25 时命中。
  它**只让读数诚实，不足以打断**（乱码 30 分仍在不打断区），也不会误伤 `fix the login bug` 这类正常英文或中文请求。
  每次打分把命中的信号与分值写进会话日志。
  上一轮对账有未达标、这一轮又提同一件事（bigram 相似 ≥ 0.34）时记一次返工，供 `+15 同类请求曾返工` 使用。
- **收工对账**（会话归属）：只有**这份清单**是本会话产出/对账过的（`state.mine`，或 TASK.md 前置区 `session:` 等于本会话），收尾行才渲染；
  行内带任务名（`交账 · <slug> · 未达标：F 项 · 未验证 U 项`），不会把同工作区里别的任务留下的 TASK.md 显示到无关会话。
- **清单属主校验**：属于别的会话的清单，`check` 直接返回 `FOREIGN_TASK`，不执行它的证据、不改写它的文件；
  没有 `session:` 行的老清单返回 `UNCLAIMED_TASK`，**自动对账永不认领**；接管只能由用户在面板点「接管清单」
  （工具里没有 adopt 参数，`open force` 也不能覆盖别人会话的清单）。
- **收工对账**：`TASK.md` 写「目标 / 关键约束 / 3~7 条可判定真假的验收项（command / file / manual）」；
  插件自己跑判定，写 `TASK.evidence.json`；三态只有通过 / 未通过 / 未验证；收尾一行 `未达标：F 项 · 未验证 U 项` 由插件渲染。

### 清单的两道门：质量门槛 + 你要签字

清单是模型写的，所以除了「改清单留痕」，还加了两道门：

**1. 质量门槛（自动）** —— 明显的松条目直接判不合格、不能算通过：

- 句子太短（中文 < 4 字 / 总长 < 6 字符）→ `未验证`
- 没有验法（`command` 没给命令、`file` 没给路径、规格无法识别）→ `未验证`
- 占位句、0 条验收项 → 判「清单质量不合格」

只提醒不降级的：条目数不在 3~12、超过一半是 `manual`（等于全靠人点头）、编号重复。

**2. 清单待你确认（人工）** —— 新建的清单前置区带 `confirmed: false`，
在你点面板上的「确认清单」之前，**所有条目一律记未验证**（`未达标：N 项`），
钱不算数。确认按钮只走 Host 路由 `/confirm`，**模型没有对应工具**，它自己确认不了。

老清单没有 `confirmed:` 行 → 按已确认处理，不会被追溯打扰。

两条都在 `src/quality.js` / `src/taskfile.js`，纯函数，离线可测（`test/audit.mjs` 65 项）。

### 已知限制（不是 bug，是取舍）

- **质量门槛是形态判定**：它看长度、锚点、含糊度信号。模型很快会学会「把句子写长、塞个数字」来过闸；
  反过来，短而精确的条目（「exit code 0」）也可能被判不合格。这是 Goodhart，不是安全边界——
  它只负责把「明显松」的挡在门外，最终还是要你在「确认清单」那一步看一眼。
- **一部分强制力来自提示词**：规则以 system prompt 注入（约 5 条），每轮固定占几百 token；
  模型换 preset、或别的插件抢提示词位置时，这部分可能失效。真正在运行时兜底的是「建清单之后」那一段：
  收尾行、属主校验、清单确认、证据重跑都不依赖模型配合。
- **command 证据由模型写、插件执行**：显式 `reconcile check` 会在沙箱里真跑清单里的命令；**自动对账默认不执行命令**
  （`autoCheckCommands: false`，`skipCommands` 透传到 `judgeAll`，有用例断言此时 exec 调用数为 0），
  而且**只要清单里有 command 项，自动对账就整轮跳过**——不会把上一次全量对账的「通过」覆盖成「未验证」。
  在这个 profile 里模型本来就有 shell，所以不构成提权；但在「shell 被拒、插件被放行」的会话里，这是一条绕过审批的通道——
  介意的话把 `autoCheck` 也关掉，只手工对账。
- **`TASK.md` 是工作区级的**：多个会话共用一个工作区时，靠前置区 `session:` 属主隔离；没有属主的老清单
  **不会被自动认领**，只有面板上的人点「接管清单」才会补属主。同一工作区并发跑两个任务仍不推荐。
- **机制一的「本会话提到过」只加权、不单独成立**：会话证据只取用户原话（工具结果、插件注入笔记、助手消息都不算），
  且候选必须与请求字面命中；路径还要真实存在。这样「先核事实」不会退化成用助手自己的浏览痕迹猜意图，
  代价是请求里完全没提路径、工作区也没有可命中的目录时，它会直接问而不是猜。
- **人工确认只存进程内存**：进程重启后「我确认通过」退回未验证，需要重新点一次（安全优先）。

### 清单是模型写的，改清单会留痕

`TASK.md` 的验收项是 **模型通过 `reconcile action=open` 提交的**（或你手工编辑），插件只负责落盘与执行，
不评判「这条验收是否够严」。模型确实能用文件工具事后改清单——插件拦不住（它就是一个普通文件）。

它拦不住，但它做不了两件事：

1. **改不了那一行的渲染权**：`未达标：N 项` 由插件在答复之外渲染，模型在自己的输出里删不掉。
2. **擦不掉改动痕迹**：本会话**第一次对账时**的条目原文会被记住，之后任何一条被改软 / 被删除，
   收尾行会一直挂着 `⚠ 清单被改过 A2,A3`，**重新对账也擦不掉**（换个会话重开才重新开始，那属于新任务）。

中间还有一层：清单改了但**没有重新对账**时，`planDigest` 不再匹配，旧判定全部降级成「未验证」，
不会出现「改了句子还显示通过」。

> 诚实的边界：如果模型把某条验收改成一句必然为真的废话、然后自己再调一次 `check`，
> 判定本身会通过——插件没有「原始需求」这个基准可比。`⚠ 清单被改过` 是这种情况唯一的痕迹。
> 要更硬的约束，需要把清单的定稿权交给用户（当前没有这个交互）。

### 反骚扰：不做每轮重复的事

插件最容易死在「每轮都问一遍 / 每轮都重跑一遍」。现在有三道闸：

1. **自动对账只在真的写了东西时跑**：用 	ools/result 记本会话本轮有没有写工具落地；没写且已对过账 → 跳过（不再每轮重跑 pnpm test）
2. **同一组问题 15 分钟内不重复问**：同任务类型 + 同一句话 + 同一组问题，第二次直接返回上次答案（deduped: true），并提示「不要重复问用户」
3. **分数日志去重**：档位没变、分值差 ≤ 5 时不重复写日志（连说三句「改一下」不会产生三条日志）

### 清单未建 ≠ 全通过

写操作 + 含糊度高于面板阈值 + 还没有真实验收项时，**插件自己在第一步之前就落一份占位骨架**
（`TASK.md` 里写满 `[待补充]`），并在收尾行显示 `未达标：清单未建`。
这条的作用是把「模型能拖」从「可拖」降成「拖不掉一半」：骨架已经在磁盘上，模型没法假装没有清单；
占位项也不会被真的执行（不会去跑 `echo TODO`）。

### 人工确认太多要自曝

`manual` 项占比超过一半时，报告里会多一行：

```
⚠ 4 条里 3 条靠人工确认，对账质量偏低
```


## 安装

**从 npm 装（已发布 0.4.2）：**

```bash
dsh plugin --profile web add dsh-reconcile
dsh plugin --profile web add dsh-reconcile@0.4.2     # 钉版本
```

npm 包页：<https://www.npmjs.com/package/dsh-reconcile>

**从 GitHub 装（不走 npm）：**

```bash
dsh plugin --profile web add github:abcdefg592/dsh-reconcile
```

**图形界面：** 插件 → 添加插件 → 粘贴 `dsh-reconcile` 或 `github:abcdefg592/dsh-reconcile`。

**本地目录：** 插件 → 添加插件 → 选本目录；或 `plugin_manager action=install_bundle target=<本目录绝对路径>`。

**进插件市场（自建索引）：** 在市场设置里添加索引
`https://raw.githubusercontent.com/abcdefg592/dsh-reconcile/main/market/index.json`
（format 1，已用官方校验器 `parseMarketIndex` 验证；索引文件见 `market/index.json`，发布流程见 `docs/PUBLISH.md`）

- 本目录就是 bundle 包：`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`。
- 装完重启（替换已安装版本需要重启才会加载新的 JS 模块代）。
- **零配置可用**：不需要 API key、不需要 provider 设置页、无安装期脚本、无埋点、无对外请求。

仓库：<https://github.com/abcdefg592/dsh-reconcile> · MIT

## 配置（可选）

在 profile 的 `cordis.patch.yml` 里覆盖 `dsh-reconcile` 行的 `config`：

```yaml
- id: dsh-reconcile
  config:
    hintThreshold: 40        # 轻提示阈值
    panelThreshold: 70       # 先问再动手阈值
    zeroTargetEscalation: true   # 零目标写操作升级为「先问再动手」
    deicticEscalation: true      # 指代 + 已过提示线升级为「先核事实再问」
    logScores: true          # 把分值构成写进会话日志
    scoreLogMode: threshold  # threshold | always：什么时候把分值写进会话日志
    autoCheckCommands: false # 收尾自动对账要不要执行 command 证据（默认不执行：无人值守跑模型写下的命令）
    gateWrites: false        # 打开后：高含糊度的写操作在提问前会被挡住
    commandTimeoutMs: 120000 # command 证据的超时
    autoCheck: true          # 每个 turn 收尾自动对账
    routesEnabled: true      # 面板按钮所需的 loopback 路由
```

`gateWrites` 默认关：挡工具是强干预，容易被误伤；默认只做提示与面板。

## 文件与状态

- 工作区明文：`TASK.md`（意图）、`TASK.evidence.json`（判定与证据镜像）。
- 会话日志：分值构成通过 `agent.inject` 记录。
- 不建私有数据库。

**建议的仓库约定**（插件不会去改你的 `.gitignore`，只在 `reconcile action=open` 的返回里提醒一句）：

```gitignore
# 机器产物：每次对账都整份重写，进 git 只会把 diff 弄脏
TASK.evidence.json
```

`TASK.md` 应该进 git——它是「这次要交付什么」的唯一人读记录，改了它旧判定就作废，正好配合 code review。

## 自检（离线，不联网、不启宿主）

```sh
node test/selfcheck.mjs          # 93 项：打分表 / TASK.md / 三种证据判定 / 覆盖与防伪造 / 跨站 / 候选 / 对拍 / 护栏 / 任务维度提问
node test/acceptance-intake.mjs  # 乱码信号 + 维度提问的独立验收
node test/audit.mjs              # 审计护栏 65 项：属主校验 / 相关性门槛 / 未通过与未验证分开报 / open 覆盖保护 / 回写不丢属主 / 提问取消不崩 / LRU
node test/client-smoke.mjs # 客户端冒烟：桩 React 里真渲染三个组件（抓「组件体引用未定义变量」这类运行时崩溃）
```

当前：**自检 93/93、审计 65/65 全绿**，客户端冒烟 **17/17 场景**通过。覆盖打分表 16 项、TASK.md 解析/回写 14 项、三种证据判定 16 项、
evidence 覆盖与防伪造 13 项、骨架与返工 4 项、跨站拒绝 8 项、候选排序 7 项、客户端打分器对拍 2 项、作用域护栏 1 项、任务维度提问 8 项。

其他文档：设计说明 [docs/DETAIL.md](docs/DETAIL.md) · 市场发布 [docs/PUBLISH.md](docs/PUBLISH.md) · 各平台发布稿 [promo/launch/](promo/launch/)

没有 `node` 的机器上，可以用 DSH 自带的 Electron 当 node：

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
& "$env:DSH_NODE_EXECUTABLE" test/selfcheck.mjs
```

### 写 `command` 证据时注意（Windows）

插件起命令走 `ctx.subprocess`，Windows 上落到 **PowerShell 5.1**：**不支持 `&&`**，写了会直接报
`ParentContainsErrorRecordException`。要串多条命令用分号，并把退出码显式传出去：

```yaml
# ✅ PowerShell 5.1 可移植
- [ ] A1 语法检查通过 | 证据: command `node --check index.js; if ($LASTEXITCODE -ne 0) { exit 1 }; node --check client.js`
# ❌ 5.1 里 && 不是连接符
- [ ] A1 语法检查通过 | 证据: command `node --check index.js && node --check client.js`
```

## 日志

关键路径都有结构化日志（`ctx.logger`，缺省降级到 `warn`，日志失败绝不影响主流程）：

| 时机 | 级别 | 内容 |
|---|---|---|
| `apply()` 结束 | info | `ready` —— 版本号、阈值、gateWrites/autoCheck/routes 开关 |
| 路由挂载成功 | info | `routes mounted (N)` + 路由路径列表 |
| `connection.fetch` 不可用 | warn | 面板按钮会退化成只读 |
| 每轮打分 | info | `scored` —— raw / band / 字数 / 是否写操作 |
| `probe_intent` | info | 候选数量；`probe ask`（任务类型 + 问题数）、`probe ask done`（维度答案数 + 选中目标）；事实收集失败记 `probe facts failed` |
| 写操作被 gate 拦下 | info | `write gated` + 工具名 + 分值 |
| 收尾对账 | info | `auto-check start` / `auto-check skipped`（本轮模型已对过账） |
| `reconcile` 工具 | info/error | `reconcile start` / `reconcile done`（耗时、未达标数）/ `reconcile failed` |
| 卸载 | info | `disposed` + 跟踪的会话数 |

## 实测记录（在真实会话里跑过什么）

装到本机 Desktop profile 后，用一个真实的 git 工作区（`probe/demo-workspace`）跑过：

| 实测项 | 结果 |
|---|---|
| 安装 + 重启生效 | `install_bundle` → `application: applied`；system prompt 段与两个工具当场出现 |
| `probe_intent`（机制一） | 在「请求里没有任何路径/页面字样」的工作区实测返回 **0 个候选**（正确：不再拿 git/mtime/会话痕迹硬凑；候选必须请求字面命中） |
| `reconcile action=open/check`（机制三） | 真跑命令、真读文件：`对账：2/3 通过，未达标 1 项` + `✗ A3 … command … 退出码 2` |
| `command` 证据的精确退出码 | `node -e "process.exit(7)"` → 记录 `exitCode: 7`，尾部含 stdout/stderr |
| `file` 证据 | 报告 `路径:行号` 与逐条断言结果（`README.md:3` 含 `## 安装`） |
| `manual` 证据 | 默认「未验证」，不进通过 |
| 伪造 `TASK.evidence.json` | 对账整份重写；`status` 读内存，不信文件 |
| 改 `TASK.md` 句子后 | 旧判定立即作废，标记「清单已变更，需重新对账」 |
| 清单未建（新） | 占位骨架 → `check` 报 `NO_REAL_ITEMS`，`status` 的 headline 是 `未达标：清单未建`；占位项不会被真的执行 |
| 人工占比告警（新） | 4 条里 3 条 manual → 报告多出 `⚠ 4 条里 3 条靠人工确认，对账质量偏低` |
| 客户端挂载 | `conversation.chat.turnTail` 与 `conversation.composer.dock` 两个槽里都出现了 `dsh-reconcile`（active） |
| 客户端真实渲染 | 输入 `改一下那个页面` → 输入框下真的出现 `含糊度 55 + 四条构成 + 两个按钮`；点「先查再问」→ 真的弹出带证据的候选面板（见上面的截图，真机截屏） |
| 收尾行真实渲染 | 亲眼看页面渲染出 `交账 · 未达标：0 项 · 对账：3/3 通过 · [重新对账]`（截图没抢到，见下） |
| 跨站 / 非 loopback | 无认证 `401`；`Host: evil.example.com`、`sec-fetch-site: cross-site`、外站 `Origin` 全部 `403` |

**实测抓出并修掉的三个真缺陷**（不是设计推测）：

1. 伪造 `TASK.evidence.json` 里的 `manual` 判定，会让下一次对账把人工项判成通过。
   → 改成「人工通过只认本进程内存，永不读文件」；代价是重启后要重新点一次。
2. 这台机器没有 `pwsh`，插件回落到 Windows PowerShell 5.1，而 5.1 的 `-Command`
   把任何非零退出码压成 1（`process.exit(7)` 报成 1）。→ 用 `exit $LASTEXITCODE` 精确透传。
3. 改了 `TASK.md` 的验收项句子后，内存里的旧判定仍在冒充当前结果（digest 校验只做在文件回放路径上）。
   → 抽出 `currentVerdict()` 统一判「内存是否还配当当前结果」，并补了离线用例。

**这一轮补上的实测缺口**：

- 轻提示那一行的实际渲染：已在真实 GUI 里用真草稿触发并截屏（上面两张图是真机截屏，不是设计稿）。
- 收尾行的截图**没抢到**：它每轮只在回答结束后渲染，而流式输出会把滚动位置自动拉回底部，
  自动化截图拿不到那一帧的静态画面。渲染本身已经用肉眼验证（内容与样式都正确），
  但 README 里这一块暂时只有文字示意，没有图——这是已知缺口。
- 仍然只在代码/离线层面成立、没在真实会话里跑过：`probe_intent action=ask` 的问答闭环（需要真人点一次）、
  `gateWrites` 拦截（默认关）、只读沙箱下的降级（实测中途环境被切成了 danger-full-access）、
  「补成一句能执行的话」按钮（会调 `ctx.llm.stream`）。

**没做的设计**：多任务（一个工作区同时挂多张清单）。做法可以考虑「保留单文件 + frontmatter 里多段任务」，
但 UI 要加清单选择器、收尾行要按任务分组、`planDigest` 要按任务切分——这不是加个字段，是加一层模型。
当前单文件单任务是刻意的：一个工作区任何时刻只有一个「这次要交付什么」，历史靠 git（`TASK.md` 进版本库）。
真需要多任务，更轻的路子是按任务开子目录，而不是把多份清单塞进一个文件。

## 三个必须回答的问题

### 模型能不能绕过对账？

| 绕法 | 堵住了吗 | 怎么堵 / 为什么堵不住 |
|---|---|---|
| 不生成清单，直接宣布完成 | **大部分** | 写操作 + 含糊度高 + 没有真清单时，插件在第一步之前就自己落一份占位骨架，收尾行写 `未达标：清单未建`；占位项不会被真的执行。堵不住的部分：模型仍然可以无视契约继续干，但它没法让「没有清单」这件事看起来像做完了 |
| 伪造证据（自己写 `TASK.evidence.json`） | **大部分** | 每次对账整份重写；`status`/UI 读插件内存而非文件；条目 digest + planDigest 让手改 `TASK.md` 使旧判定作废。堵不住的部分：有 shell 权限的模型仍可在两次对账之间改文件，只是下一次对账会冲掉 |
| 伪造「用户已点通过」的 manual 记录 | **是** | 人工判定只认本进程内存（只由 UI 路由写入），**从不读** `evidence.json` 里的 manual。这条是实测抓到的漏洞，已修 |
| 删掉「未达标：N 项」那行 | **是** | 那行不在模型输出里，是 `conversation.chat.turnTail` 里插件渲染的组件，模型没有写入通道 |
| 把未通过项改成「通过」再交 | **是** | `TASK.md` 的勾选由插件按判定回写；实测类项（command/file）人工不能改判；`reconcile` 工具没有 manual 动作 |
| 把断言改宽松（比如把「不出现横向滚动」改成「大致可用」） | **是** | `TASK.md` 内容一变，planDigest 与单条 digest 都对不上，旧判定整体作废、要求重新对账 |

**一句话**：模型能拖（不建清单、不调工具），但拖不掉「看起来做完了」；改不了证据与结论。
判定结果由插件算，产物由插件渲染。

### 只读沙箱下对账能力退化到什么程度？

| 证据类型 | 只读沙箱下的行为 |
|---|---|
| `command` | **不执行**，一律判「未验证」，原因写「当前会话是只读沙箱（read-only），命令未执行」 |
| `file` | 照常读、照常判（读不受限） |
| `manual` | 照常交给用户点通过 |

所以只读沙箱下剩下的能力是「文件断言 + 人工确认」。另外 `TASK.evidence.json` 也写不进去，
判定只留在本会话内存里，刷新页面后需要重新对账（这是刻意的：不写就是没证据，不是自动通过）。

### 零模型调用的边界

- 打分、候选、判定：**全部零模型调用**（纯函数 + 本地命令/文件读）。
- 唯一会调模型的是输入框旁「补成一句能执行的话」按钮：你点它才调，用当前会话的 `agentDefaultModel`，
  走 `ctx.llm.stream`，结果只写回草稿（`inputActions.setDraft`），**从不替你发送**。

## 许可与来源

图标与文案为本插件原创。不含第三方素材。
