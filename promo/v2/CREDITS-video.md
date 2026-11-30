# 交账 v2 宣传片（DrawAI Remotion 版）

## 成片

- `jiaozhang-v2-film-1080p.mp4` — 1920×1080 / 30fps / h264+aac / 60.1s / 5.1MB
- 响度：混音前 −21.3 LUFS、真峰值 −6.7 dBFS → 混音后 **−14.1 LUFS / −1.9 dBFS**（与旧片同规格）
- 完整解码校验：`ffmpeg -f null -` 退出码 0

## 做法（与旧片 `promo/交账-B站宣传片-1080p51s.mp4` 同一套）

1. DrawAI 画布节点 `n2`（`jiaozhang-v2.drawai`）建工程，3 段 × 600 帧；
2. `scene-0/1/2.tsx` 用 **Canvas2D 逐帧绘制**（`components/paint.ts`）：舞台径向渐变、米白纸面、48px 网点、
   顶部橙色进度条、烧进画面的字幕、颗粒 + 暗角 —— 全部和老片同一套画法，不依赖 DOM 子元素；
3. 旁白用 edge-tts（zh-CN-XiaoxiaoNeural，+18%）生成 6 句，时长 3.19/7.46/6.22/5.14/3.91/5.74s，
   写进 `timeline.json` 的 voice 轨（每个 cue 带 from/durationInFrames/fade）；
4. BGM 同旧片曲目（AudioCoffee · Technology Corporate loop ver.2，CC BY-NC 4.0），−12dB 铺满全片；
5. `motion_render` 整片渲染（Chrome/Remotion 真实逐帧），自动响度归一到 −14 LUFS；
6. `motion_render apply` 把成片回填到画布节点 n2，画布上可直接播放。

## 素材与许可

| 用途 | 素材 | 作者 | 许可 |
|---|---|---|---|
| BGM | Technology Corporate (loop ver.2) | AudioCoffee | CC BY-NC 4.0 · https://freesound.org/people/AudioCoffee/sounds/752441/ |
| 旁白 | 合成语音 zh-CN-XiaoxiaoNeural | Microsoft Edge TTS | 合成输出 |
| 画面 | 全部 Canvas2D 逐帧绘制 | 本工程 | 随仓库 |

**发布时需在简介署名 AudioCoffee 并附 freesound 链接**；商业投流须换 BGM。

## 复现

```bash
# 画布：promo/v2/jiaozhang-v2.drawai（节点 n2 = 视频）
# 工程：promo/v2/.drawai-motion/v2/<hash>/（scene-*.tsx 与 components/paint.ts）
# 1) 改内容改 scene-*.tsx / timeline.json 的 audio+subtitles
# 2) motion_render start → status → apply
```