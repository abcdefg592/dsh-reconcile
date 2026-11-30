# 交账 v2 宣传片 · 素材与许可

## 画面

- 8 页画面由 **DrawAI 画布（draw 插件）** 绘制：`jiaozhang-film.drawio` 的 8 个页面，每页 1920×1080；
- 用 `diagram_export`（draw 插件宿主侧渲染）逐页导出 PNG 到 `frames/frame-0X.png`；
- `assemble.cjs` 用 ffmpeg 拼成 MP4（每页 5s，30fps，h264+aac）。
- 全部为排版/文字/形状，无第三方照片或插图。

## 音频

| 用途 | 素材 | 作者 | 许可 | 来源 |
|---|---|---|---|---|
| BGM | Technology Corporate (loop ver.2) | AudioCoffee | CC BY-NC 4.0 | https://freesound.org/people/AudioCoffee/sounds/752441/ |
| 转场 | `assets/builtin/whoosh.wav` | DSH DrawAI 插件内置 | 随插件分发 | 工程自带 |
| 收尾 | `assets/builtin/impact.wav` | DSH DrawAI 插件内置 | 随插件分发 | 工程自带 |

BGM 是 **CC BY-NC 4.0（署名 · 非商业性使用）**：这支片子是免费 MIT 插件的非商业宣传，
符合非商业使用；**发布时必须在简介里署名 AudioCoffee 并附上面那条 freesound 链接**。
若将来要商业投放（带付费产品/投流），必须换掉这条 BGM。

## 响度

成片 `ffmpeg volumedetect`：mean −19.7 dB / max −4.0 dB（旧片为 −17.7 / −1.9，量级一致）。
BGM 在 −7 dB 混入，转场 whoosh 在 −6 dB，收尾 impact 在 −4 dB，末端 `alimiter` 限到 0.95。

## 复现

```bash
node make-film-canvas.cjs   # 生成 8 页画布 jiaozhang-film.drawio
# 用 draw 插件 diagram_export 逐页导出 frames/frame-0X.png（page 0..7）
node assemble.cjs           # 合成有声成片 jiaozhang-v2-draw-1080p.mp4
```
