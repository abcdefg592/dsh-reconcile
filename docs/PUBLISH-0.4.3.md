# 发布 0.4.3 需要补的两件凭据（当前卡点）

代码已提交在本地：`b71c733`（v0.4.3），四套测试全绿。**卡在凭据**：

| 卡点 | 证据 | 原因 |
|---|---|---|
| `git push` | `git credential fill` 报 `gcm.cmd: No such file or directory` | 原来的 credential helper 脚本不在了 |
| `npm publish` | `npm whoami` → `401 Unauthorized` | 项目 `.npmrc` 里的 npm token 已失效/被吊销 |

## 一、GitHub（推送 + tag）

1. 打开 https://github.com/settings/tokens → **Generate new token (classic)**
2. 勾选 `repo`（只需这一个）→ 生成 → 复制 `ghp_...`
3. 选一种方式：

**A. 你直接跑（token 不进聊天记录，最干净）**
```bash
cd /c/Users/Administrator/Desktop/dsh/dsh-reconcile
git push https://<你的用户名>:<TOKEN>@github.com/abcdefg592/dsh-reconcile.git main
git tag -f v0.4.3
git push https://<你的用户名>:<TOKEN>@github.com/abcdefg592/dsh-reconcile.git v0.4.3
git remote set-url origin https://github.com/abcdefg592/dsh-reconcile.git   # 清掉 URL 里的 token
```

**B. 把 token 给我**，我写进本地 `credential.helper=store --file .git-credentials` 后推送，推完你随时可以吊销；我也不会把 token 回显到输出里。

## 二、npm（发布 0.4.3）

1. 打开 https://www.npmjs.com/settings/<你的账号>/tokens → **Generate New Token** → 选 **Automation**（绕过 2FA）
2. 复制 `npm_...`，然后：

```bash
cd /c/Users/Administrator/Desktop/dsh/dsh-reconcile
printf '//registry.npmjs.org/:_authToken=%s\n' '<TOKEN>' > .npmrc
npm whoami          # 应打印你的 npm 用户名
npm publish --access public
```

**或者把 token 给我**，我改 `.npmrc`（已被 .gitignore 忽略）→ `npm whoami` 验证 → `npm publish`。

## 三、发布后我会做的（或你照抄）

```bash
node scripts/set-version.cjs 0.4.3     # 市场索引 + README 安装版本
git add -A && git commit -m "chore: npm 0.4.3 已生效，索引与 README 同步"
git push
```

然后建 GitHub Release（tag `v0.4.3`），文案见下。

## Release 文案（v0.4.3）

```
## 升级回归修复
- evidence.json 的 writer 现在按 `dsh-reconcile/` 前缀认自家：旧版本写出的证据是 **legacy（建议重新对账）**，
  不再被当成「被外部改过」。只有未知 writer（或缺失）才判不可信。
- 不可信的 evidence 不再只是挂一个徽章：里面的「通过」一律按未验证展示，
  status 不会继续用外部写的 5/6 冒充当前判定。

## 过期绿账
- 面板时间戳从「只有时分秒」改成「日期 + 时间 + 相对时间」，超过 24 小时挂「已 N 天未对账」黄色徽章。
  绿但过期比红更危险：不重跑命令，但不再把它伪装成刚刚的结论。

## 机制一文档对齐
- README 改成实际行为：候选只来自请求字面命中；git/mtime/会话路径只加权；
  **0 个候选是设计，不是失败**。旧的「给 2~3 个候选」叙事全部删除。

## demo 与 CI
- `demo/check.mjs` 的 exec shim 在 spawn 失败时返回 blocked（判未验证），不再显示成「退出码 1 = 失败」。
- 新增 `.github/workflows/ci.yml`：Linux/Windows × Node 20/22 跑 93 + 65 + 17 + 验收 + demo。

## 别人清单挡住时的正路
- 面板新增「归档旧清单并新建」（`/archive`）：旧 TASK.md / evidence 原样留档成
  `TASK.<slug>.<时间>.md`，再给当前会话清出空账。模型没有归档/删除通道。
- 同会话里的空骨架（只有占位项）不再挡住模型开真实清单。
- 拒绝消息明确写：在工作区里另建验收脚本绕过 ≠ 交账。

## 数字
自检 93/93 · 审计 69/69 · 客户端冒烟 17/17 · demo 可复现
```
