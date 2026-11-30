// 生成两张封面图（画布页面 → draw 插件导出 PNG）：
//   1) 1920×1080 视频封面  2) 1146×717 B站封面
const fs = require('node:fs')
const path = require('node:path')

const FONT = 'Microsoft YaHei'
const C = { bg: '#E6ECF1', card: '#FFFFFF', ink: '#101828', dust: '#8A96A3', stamp: '#FF5A1F', line: '#D6DEE6' }
let id = 2
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const cell = (v, style, x, y, w, h) =>
  `<mxCell id="c${id++}" value="${esc(v)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`
const txt = (v, x, y, w, h, o = {}) => cell(v,
  `text;html=0;strokeColor=none;fillColor=none;align=${o.align ?? 'left'};verticalAlign=middle;whiteSpace=wrap;fontFamily=${FONT};fontSize=${o.size ?? 40};fontColor=${o.color ?? C.ink};fontStyle=${o.bold ? 1 : 0};`,
  x, y, w, h)
const box = (x, y, w, h, o = {}) => cell('',
  `rounded=1;arcSize=${o.arc ?? 16};html=0;fillColor=${o.fill ?? C.card};strokeColor=${o.stroke ?? C.card};strokeWidth=${o.width ?? 0};`,
  x, y, w, h)
const pill = (v, x, y, w, h, o = {}) => cell(v,
  `rounded=1;arcSize=50;html=0;whiteSpace=wrap;align=center;verticalAlign=middle;fillColor=${o.fill ?? C.card};strokeColor=${o.stroke ?? C.line};strokeWidth=2;fontFamily=${FONT};fontSize=${o.size ?? 26};fontColor=${o.color ?? C.ink};fontStyle=${o.bold ? 1 : 0};`,
  x, y, w, h)

function page1080() {
  id = 2
  const W = 1920
  const H = 1080
  return [
    box(0, 0, W, H, { fill: C.bg, stroke: C.bg, arc: 0 }),
    box(0, 0, W, 10, { fill: C.stamp, stroke: C.stamp, arc: 0 }),
    box(120, 120, W - 240, H - 240, { fill: C.card, arc: 20 }),
    box(184, 196, 26, 26, { fill: C.stamp, stroke: C.stamp, arc: 0 }),
    txt('交账 · DSH 插件 · MIT 开源', 226, 186, 900, 44, { size: 28, color: C.dust }),
    txt('给 AI 装', 180, 300, 1400, 170, { size: 150, bold: true }),
    txt('一份验收单', 180, 470, 1500, 170, { size: 150, bold: true, color: C.stamp }),
    txt('让「做完了」变成一份能查的账', 184, 690, 1300, 70, { size: 46, color: C.ink }),
    txt('含糊度打分 · 零模型调用 · 插件跑证据 · 模型不能自宣通过', 184, 770, 1500, 56, { size: 30, color: C.dust }),
    pill('github.com/abcdefg592/dsh-reconcile', 180, 880, 780, 76, { size: 28, fill: '#1D2731', color: '#FFFFFF', pad: 0 }),
    pill('dsh plugin add dsh-reconcile', 1000, 880, 620, 76, { size: 26, fill: C.bg, color: C.ink }),
  ]
}

function pageBili() {
  id = 2
  const W = 1146
  const H = 717
  return [
    box(0, 0, W, H, { fill: C.bg, stroke: C.bg, arc: 0 }),
    box(0, 0, W, 8, { fill: C.stamp, stroke: C.stamp, arc: 0 }),
    box(64, 64, W - 128, H - 128, { fill: C.card, arc: 20 }),
    box(110, 118, 18, 18, { fill: C.stamp, stroke: C.stamp, arc: 0 }),
    txt('交账 · DSH 插件', 142, 108, 520, 36, { size: 21, color: C.dust }),
    txt('给 AI 装', 104, 186, 900, 108, { size: 86, bold: true }),
    txt('一份验收单', 104, 288, 960, 108, { size: 86, bold: true, color: C.stamp }),
    txt('让「做完了」变成一份能查的账', 106, 424, 900, 48, { size: 30, color: C.ink }),
    txt('插件跑证据 · 模型不能自宣通过', 106, 478, 900, 40, { size: 22, color: C.dust }),
    pill('github.com/abcdefg592/dsh-reconcile', 104, 556, 560, 56, { size: 20, fill: '#1D2731', color: '#FFFFFF' }),
    pill('★ star', 700, 556, 180, 56, { size: 22, fill: C.stamp, color: '#FFFFFF' }),
  ]
}

const diagram = (cells, w, h, name) => `  <diagram id="${name}" name="${name}">
    <mxGraphModel dx="1200" dy="800" grid="0" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${w}" pageHeight="${h}" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
${cells.map((c) => '        ' + c).join('\n')}
      </root>
    </mxGraphModel>
  </diagram>`

const xml = [
  diagram(page1080(), 1920, 1080, 'cover-1080'),
  diagram(pageBili(), 1146, 717, 'cover-bili'),
].join('\n')

fs.writeFileSync(path.join(__dirname, 'cover.drawio'),
  `<mxfile host="dsh" modified="2026-11-30T14:30:00.000Z" agent="dsh" version="24.0.0">\n${xml}\n</mxfile>\n`, 'utf8')
console.log('已生成 cover.drawio（2 页：1920×1080 + 1146×717）')
