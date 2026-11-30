// 生成 8 页画布宣传片：每页 = 一个镜头（1920×1080）。
// 页面由 draw 插件导出成 PNG（frames/），再由 ffmpeg 合成 MP4。
const fs = require('node:fs')
const path = require('node:path')

const W = 1920
const H = 1080
const C = {
  stage: '#1D2731', paper: '#E9EEF2', field: '#F7F9FB',
  ink: '#25313D', dust: '#8C9AA8', stamp: '#FF5A36', border: '#CDD6DE',
}
const FONT = 'Microsoft YaHei'

let nextId = 2
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const cell = (id, value, style, x, y, w, h) =>
  `<mxCell id="${id}" value="${esc(value)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`

const one = (value, x, y, w, h, o = {}) => cell(
  `t${nextId++}`, value,
  `text;html=0;strokeColor=none;fillColor=none;align=${o.align ?? 'left'};verticalAlign=top;whiteSpace=wrap;fontFamily=${FONT};fontSize=${o.size ?? 34};fontColor=${o.color ?? C.ink};fontStyle=${o.bold ? 1 : 0};`,
  x, y, w, h,
)

/** 多行文本：按 <br> 拆成多个节点（宿主导出器不渲染 <br>） */
const text = (value, x, y, w, h, o = {}) => {
  const lines = String(value).split(/<br\s*\/?>/i)
  if (lines.length === 1) return [one(lines[0], x, y, w, h, o)]
  const size = o.size ?? 34
  const lineH = Math.round(size * 1.5)
  return lines.map((line, i) => one(line, x, y + i * lineH, w, lineH, o))
}

const box = (x, y, w, h, o = {}) => cell(
  `b${nextId++}`, '',
  `rounded=${o.rounded ?? 1};whiteSpace=wrap;html=0;fillColor=${o.fill ?? C.field};strokeColor=${o.stroke ?? C.border};strokeWidth=${o.width ?? 6};arcSize=8;`,
  x, y, w, h,
)

const flush = (x, y, s = 20, color = C.stamp) => box(x, y, s, s, { fill: color, stroke: color, width: 0, rounded: 0 })

const chip = (value, x, y, w, h, o = {}) => cell(
  `c${nextId++}`, value,
  `rounded=1;arcSize=50;html=0;whiteSpace=wrap;align=center;verticalAlign=middle;fillColor=${o.fill ?? C.stage};strokeColor=${o.fill ?? C.stage};fontFamily=${FONT};fontSize=${o.size ?? 26};fontColor=${o.color ?? C.field};`,
  x, y, w, h,
)

function base() {
  nextId = 2
  return [
    box(0, 0, W, H, { fill: C.stage, stroke: C.stage, width: 0, rounded: 0 }),
    box(96, 84, W - 192, H - 168, { fill: C.paper, stroke: C.paper, width: 0 }),
  ]
}

const head = (zh, en) => [
  flush(180, 156, 20),
  one(zh, 216, 140, 700, 50, { size: 30, bold: true }),
  one(en, 216 + 30 * zh.length + 30, 148, 500, 40, { size: 20, color: C.dust }),
]

const pages = []

// 00 开场
{
  const p = base()
  p.push(...head('01 它是什么', 'WHAT IT IS'))
  p.push(...text('交账', 180, 236, 900, 160, { size: 130, bold: true }))
  p.push(...text('AI 说「做完了」，<br>你手里却没有证据。', 180, 420, 1200, 190, { size: 54, bold: true }))
  p.push(...text('它自己的「已完成」不算数；<br>只有插件跑过证据、落下一份对账单，才算数。', 180, 620, 1240, 150, { size: 28, color: C.dust }))
  p.push(...text('0', 1360, 300, 380, 300, { size: 240, bold: true, color: C.stamp, align: 'right' }))
  p.push(...text('份你能拿出的证据', 1240, 640, 500, 50, { size: 24, color: C.dust, align: 'right' }))
  p.push(chip('DSH PLUGIN · 交账 · RECONCILE', 180, 880, 620, 64))
  pages.push(p)
}

// 01 三个机制
{
  const p = base()
  p.push(...head('01 三个机制', 'THREE MECHANISMS'))
  const rows = [
    ['① 指代词先查证据', '你说「那个页面」，它先查 git 改动、最近文件、本会话引用过的路径，拿带证据的候选再问，不猜。'],
    ['② 含糊度打分', '10 个信号、纯本地、0 次模型调用；够高才追问，不烦你。'],
    ['③ 收工对账', '清单写进 TASK.md，插件真跑命令与断言；结果由插件渲染在答复之外，模型改不了。'],
  ]
  rows.forEach(([title, body], i) => {
    const y = 300 + i * 190
    p.push(...text(title, 180, y, 1500, 60, { size: 40, bold: true }))
    p.push(...text(body, 180, y + 62, 1520, 70, { size: 26, color: C.dust }))
  })
  p.push(...text('安装', 180, 892, 100, 50, { size: 26, color: C.dust }))
  p.push(chip('dsh plugin add dsh-reconcile', 290, 880, 760, 64, { size: 26 }))
  pages.push(p)
}

// 02 改清单会被抓住
{
  const p = base()
  p.push(...head('02 这轮更新', "WHAT'S NEW"))
  p.push(...text('改清单，会被抓住', 180, 250, 1400, 90, { size: 70, bold: true }))
  p.push(box(180, 380, 900, 250))
  p.push(...text('改过 / 删过的条目 → 强制「未验证」', 220, 420, 840, 50, { size: 32 }))
  p.push(...text('要你在面板点确认，才恢复通过', 220, 490, 840, 50, { size: 28, color: C.dust }))
  p.push(box(1120, 380, 620, 250, { fill: C.stage, stroke: C.stage }))
  p.push(...text('偷偷把命令改成永远成功？', 1160, 420, 560, 50, { size: 30, color: C.field }))
  p.push(...text('照样抓得到：比对的是「句子 + 证据」指纹', 1160, 490, 560, 90, { size: 24, color: C.dust }))
  p.push(...text('删掉条目也不会让未达标变少——被删的那条会以「未验证」补回来。', 180, 700, 1560, 60, { size: 30, color: C.dust }))
  p.push(...text('清单改动跨「重新对账」也擦不掉。', 180, 780, 1560, 60, { size: 30, color: C.dust }))
  pages.push(p)
}

// 03 质量 + 签字
{
  const p = base()
  p.push(...head('02 这轮更新', "WHAT'S NEW"))
  p.push(...text('太松的清单，不能算通过', 180, 250, 1500, 90, { size: 70, bold: true }))
  p.push(box(180, 380, 720, 280))
  p.push(...text('「页面流畅就行」', 220, 416, 660, 50, { size: 34, bold: true, color: C.stamp }))
  p.push(...text('含糊度 + 可判定锚点：没有数字、引用、路径、比较词的验收句，判不合格。', 220, 484, 640, 150, { size: 26 }))
  p.push(box(940, 380, 800, 280))
  p.push(...text('「确认清单」', 980, 416, 720, 50, { size: 34, bold: true }))
  p.push(...text('新清单默认待确认，你点过之后才开始计分；模型没有这个按钮。', 980, 484, 720, 150, { size: 26 }))
  p.push(...text('三道闸门叠起来：质量合格 → 你签过字 → 结果没被改动污染。', 180, 740, 1560, 60, { size: 30, color: C.dust }))
  pages.push(p)
}

// 04 不烦你也不串台
{
  const p = base()
  p.push(...head('02 这轮更新', "WHAT'S NEW"))
  p.push(...text('不烦你，也不串台', 180, 250, 1400, 90, { size: 70, bold: true }))
  const items = [
    '只有这一轮真的写了文件，才重跑对账（不再每轮跑测试）',
    '同一组问题 15 分钟内不重复问；分数日志去重',
    '收尾行只在本会话产出的清单上出现，并且带任务名',
    '两个对话同时开着，也不会看到对方任务的结尾',
  ]
  items.forEach((line, i) => p.push(...text('· ' + line, 180, 390 + i * 88, 1560, 60, { size: 30 })))
  p.push(box(180, 780, 1560, 140, { fill: C.stage, stroke: C.stage }))
  p.push(...text('让 AI 的「做完了」，变成一份能查的账。', 220, 820, 1480, 70, { size: 34, color: C.field, bold: true }))
  pages.push(p)
}

// 05 数字
{
  const p = base()
  p.push(...head('02 这轮更新', "WHAT'S NEW"))
  p.push(...text('这些不是口号', 180, 250, 1200, 90, { size: 70, bold: true }))
  const nums = [['91', '离线自检项'], ['36', '审计回归项'], ['17', '客户端冒烟场景']]
  nums.forEach(([n, label], i) => {
    const x = 180 + i * 540
    p.push(...text(n, x, 400, 480, 240, { size: 200, bold: true }))
    p.push(...text(label, x, 660, 480, 50, { size: 30, color: C.dust }))
  })
  p.push(chip('全部通过', 180, 800, 300, 70, { size: 30 }))
  p.push(...text('对账本身也是插件跑的：它自己给自己记账。', 520, 812, 1200, 50, { size: 28, color: C.dust }))
  pages.push(p)
}

// 06 slogan + star
{
  const p = base()
  p.push(...head('03 去点个 star', 'GIVE IT A STAR'))
  p.push(...text('让「做完了」，<br>变成一份能查的账。', 180, 260, 1500, 330, { size: 92, bold: true }))
  p.push(...text('如果它让你少一次「它说做完了，你心里没底」——<br>去 GitHub 点个 star，就是最实在的支持。', 180, 640, 1500, 150, { size: 30, color: C.dust }))
  p.push(chip('★  Star · 一分钟，帮我被更多人看见', 180, 800, 900, 88, { size: 32 }))
  pages.push(p)
}

// 07 收尾地址
{
  const p = base()
  p.push(...text('github.com/abcdefg592/dsh-reconcile', 180, 360, 1560, 110, { size: 52, bold: true }))
  p.push(...text('交账 · dsh-reconcile · MIT · 给 DeepSeek Harness 的一个插件', 180, 520, 1560, 60, { size: 28, color: C.dust }))
  p.push(chip('★ 去点个 star', 180, 700, 420, 80, { size: 30 }))
  pages.push(p)
}

const xml = pages.map((cells, i) => `  <diagram id="page${i}" name="frame-${String(i).padStart(2, '0')}">
    <mxGraphModel dx="1400" dy="900" grid="0" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${W}" pageHeight="${H}" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
${cells.map((c) => '        ' + c).join('\n')}
      </root>
    </mxGraphModel>
  </diagram>`).join('\n')

const out = path.join(__dirname, 'jiaozhang-film.drawio')
fs.writeFileSync(out, `<mxfile host="dsh" modified="2026-11-30T13:10:00.000Z" agent="dsh" version="24.0.0">\n${xml}\n</mxfile>\n`, 'utf8')
console.log('已生成', out, '共', pages.length, '页')
