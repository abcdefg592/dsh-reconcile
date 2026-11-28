# 发布清单（npm → GitHub → 插件市场）

> 事实来源：本机 DSH `0.2.2-rc.5` 的 `@deepseek-ai/dsh-plugin-market-index`（format 1 校验器）、
> `@deepseek-ai/dsh-plugin-manager`（安装 spec 解析）、`dsh --help`（CLI 形态）。
> 本文件里的 index.json **已用官方校验器 `parseMarketIndex` 跑过**，结果见第 5 节。

## 0. 先改三个占位符

| 位置 | 占位符 | 换成 |
|---|---|---|
| `package.json` | `your-name` / `<你的名字>` | 你的 GitHub 用户名/署名 |
| `market/index.json` | `your-name` | 同上 |
| `LICENSE` | `<你的名字>` | 同上 |

## 1. 发布到 npm（市场用 `source.type: "npm"` 安装，必须这步）

```powershell
cd C:\Users\Administrator\Desktop\dsh\dsh-reconcile
npm.cmd adduser            # 或 npm.cmd login，二选一
npm.cmd publish --access public
npm.cmd view dsh-reconcile version    # 应回 0.1.0
```

已核实：`dsh-reconcile` 这个名字在 npm 上**当前未被占用**（`GET /dsh-reconcile` 返回 404）。
`package.json` 已去掉 `"private": true`、补了 `license`/`repository`/`engines.dsh`/`publishConfig`，
并把 **`host/` 加进了 `files`**（不加的话发布出去的包缺 `host/io.js`，装上就崩）。

## 2. 用户的安装命令（两条都可用）

```bash
# 图形界面：插件 → 添加插件 → 粘贴包名
dsh-reconcile

# 命令行（dsh 把参数透传给 pnpm，已核实 dsh --help 的用法行）
dsh plugin --profile web add dsh-reconcile
dsh plugin --profile web add dsh-reconcile@0.1.0     # 钉版本

# 不走 npm 的形式（市场 format 1 也支持 git + 40 位 commit）
dsh plugin --profile web add github:your-name/dsh-reconcile#<40位小写commit>
dsh plugin --profile web add C:\Users\you\dsh-reconcile        # 本地绝对路径
```

安装后启用/重启才是生效点；`dsh-reconcile` 的 bundle 会自己写 `cordis.patch.yml` 那一层。

## 3. 推到 GitHub

```powershell
git remote add origin https://github.com/your-name/dsh-reconcile.git
git push -u origin main
git tag v0.1.0; git push --tags
```

仓库里已经有：`README.md`、`MIT LICENSE`、`.gitignore`、`test/selfcheck.mjs`（79 项离线自检）、
`docs/screenshots/`（两张真机截图）、`docs/DETAIL.md`。

## 4. 上架到插件市场

官方「插件市场 / Discover」读的是**可配置的索引 URL**（`dsh-plugin-market`：*Configured plugin market indexes*），
格式是 format 1 JSON。所以有两条路：

**A. 自建索引（现在就能用，无需任何人批准）**

1. 把 `market/index.json` 和 `market/icon.svg` 放到同一个公开目录：
   - 最简单：仓库开 GitHub Pages，`market/` 里的两个文件拷到 `docs/` 或 `gh-pages`
   - 得到形如 `https://your-name.github.io/dsh-reconcile/index.json` 的地址
2. 在 DSH 的插件市场里添加这个索引 URL（市场插件的 `setIndexes` 动作 / 设置页的索引项）
3. 搜 `交账` 或 `dsh-reconcile` 即可出现，点安装会执行 `dsh-reconcile@0.1.0`

> `icon` 支持**相对索引 URL 的路径**，所以 `"icon": "icon.svg"` 会和 index.json 一起被解析成绝对地址。

**B. 进官方索引**

官方索引由 DeepSeek 维护，收录入口在官方渠道（我在这台机器上**没有找到**公开的提交入口，属未验证项）。
一般做法是：仓库达到可用标准后，按官方发布的收录方式提交仓库地址。

## 5. 索引已通过官方校验器

用安装里自带的 `parseMarketIndex` 校验 `market/index.json`：

```
VALID format 1 | plugins: 1
 plugin: dsh-reconcile | title: {"en":"Ledger","zh":"交账"}
 versions: 0.1.0 | icon: <index-url>/icon.svg
 market install spec: {"spec":"dsh-reconcile@0.1.0"}
```

最后一行就是市场点「安装」时实际会用的 spec。

## 6. 发版检查清单

- [ ] `npm.cmd publish` 成功，`npm.cmd view dsh-reconcile version` 等于 `package.json.version`
- [ ] `market/index.json` 的 `versions[0].version` 与已发布版本一致，`publishTimestamp` 改成真实发布时间（Unix 秒）
- [ ] `engines.dsh` 与实际兼容范围一致（当前是 `>=0.2.2-rc.5`）
- [ ] `git tag v<version>` 已推
- [ ] 全新 profile 里装一次验证：`dsh plugin --profile web add dsh-reconcile`，打开界面看收尾行有没有出来
