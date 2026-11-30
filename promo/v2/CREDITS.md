# 交账 v2 宣传片

## 成片

| 文件 | 说明 |
|---|---|
| `jiaozhang-v2-film-1080p.mp4` | 1920×1080 / 30fps / h264+aac / 60.1s / 4.8MB / −14.1 LUFS |
| `jiaozhang-v2.drawai` | 画布源文件，节点 `n2` 已回填成片，可点播放 |
| `jiaozhang-v2.drawai.media/clip-1/` | 画布用的 clip（`source.mp4` + 海报） |
| `src/` | 可复现的场景源码：`scene-0/1/2.tsx`、`components/paint.ts`、`timeline.json` |

校验：`ffprobe` 分辨率/帧率/时长如上，`ffmpeg -i … -f null -` 完整解码退出码 0；
响度混音前 −21.3 LUFS / −6.7 dBFS → 混音后 **−14.1 LUFS / −1.9 dBFS**。

## 做法（与旧片 `promo/交账-B站宣传片-1080p51s.mp4` 同一套）

1. 画布 `jiaozhang-v2.drawai` 的节点 `n2` 建 DrawAI motion 工程，3 段 × 600 帧；
2. 场景用 **Canvas2D 逐帧绘制**（`src/components/paint.ts`）：舞台径向渐变、米白纸面 + 48px 网点、
   顶部橙色进度条、烧进画面的字幕条、颗粒 + 暗角 —— 老片的画法，不依赖 DOM 子元素；
3. 旁白：edge-tts `zh-CN-XiaoxiaoNeural`（+18%）6 句，写进 `timeline.json` 的 voice 轨；
4. BGM：同旧片曲目，−12dB 铺满全片，旁白区间自动避让；
5. `motion_render` 整片渲染（Chrome/Remotion 真逐帧），自动响度归一；
6. `motion_render apply` 把成片回填到节点 `n2`。

## 素材与许可

| 用途 | 素材 | 作者 | 许可 |
|---|---|---|---|
| BGM | Technology Corporate (loop ver.2) | AudioCoffee | CC BY-NC 4.0 · https://freesound.org/people/AudioCoffee/sounds/752441/ |
| 旁白 | 合成语音 zh-CN-XiaoxiaoNeural | Microsoft Edge TTS | 合成输出 |
| 画面 | 全部 Canvas2D 逐帧绘制 | 本工程 | 随仓库 |

**发布时须在简介署名 AudioCoffee 并附上面那条 freesound 链接**；商业投放须换 BGM。

## 复现

```bash
# 1) 把 src/ 里的文件放回 motion 工程（画布 n2 对应目录）
#    scene-*.tsx → 工程根；components/paint.ts → 工程 components/；timeline.json → 工程根
# 2) 改内容后重新渲染
#    motion_render {action:"start", nodeId:"n2"} → status → apply
```
