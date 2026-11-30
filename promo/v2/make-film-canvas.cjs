// 8 页宣传片画布：沿用旧片风格 —— 浅灰蓝底 + 白圆角卡 + 深墨字 + 橙色强调 + 居中排版 + 页码。
// 每页 1920×1080，由 draw 插件导出成 PNG 帧，再合成为 MP4。
const fs = require('node:fs')
const path = require('node:path')

const W = 1920
const H = 1080
const C = {
  bg: '#E6ECF1', card: '#FFFFFF', ink: '#101828', dust: '#8A96A3',
  stamp: '#FF5A1F', line: '#D6DEE6', soft: '#F3F6F9',
}
const FONT = 'Microsoft YaHei'
let id = 2
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const cell = (v, style, x, y, w, h) =>
  `<mxCell id="c${id++}" value="${esc(v)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`

const one = (v, x, y, w, h, o = {}) => cell(
  v,
  `text;html=0;strokeColor=none;fillColor=none;align=${o.align ?? 'center'};verticalAlign=middle;whiteSpace=wrap;fontFamily=${FONT};fontSize=${o.size ?? 40};fontColor=${o.color ?? C.ink};fontStyle=${o.bold ? 1 : 0};`,
  x, y, w, h,
)

const text = (v, x, y, w, h, o = {}) => {
  const lines = String(v).split(/<br\s*\/?>/i)
  const size = o.size ?? 40
  const lh = Math.round(size * 1.5)
  const total = lh * lines.length
  const top = y + Math.max(0, (h - total) / 2)
  return lines.map((line, i) => one(line, x, top + i * lh, w, lh, o))
}

const box = (x, y, w, h, o = {}) => cell(
  '', `rounded=1;arcSize=${o.arc ?? 20};whiteSpace=wrap;html=0;fillColor=${o.fill ?? C.card};strokeColor=${o.stroke ?? C.card};strokeWidth=${o.width ?? 0};`,
  x, y, w, h,
)

const pill = (v, x, y, w, h, o = {}) => cell(
  v,
  `rounded=1;arcSize=50;html=0;whiteSpace=wrap;align=center;verticalAlign=middle;fillColor=${o.fill ?? C.card};strokeColor=${o.stroke ?? C.line};strokeWidth=2;fontFamily=${FONT};fontSize=${o.size ?? 34};fontColor=${o.color ?? C.ink};fontStyle=${o.bold ? 1 : 0};`,
  x, y, w, h,
)

function page(counter, cells) {
  id = 2
  return [
    box(0, 0, W, H, { fill: C.bg, stroke: C.bg, arc: 0 }),
    box(0, 0, W, 8, { fill: C.stamp, stroke: C.stamp, arc: 0 }),
    ...cells,
    one(counter, 40, 1010, 160, 44, { size: 22, color: C.dust, align: 'left' }),
    one('交账 · dsh-reconcile', W - 400, 1010, 360, 44, { size: 22, color: C.dust, align: 'right' }),
  ]
}

const pages = []

// 01 封面
pages.push(page('01 / 08', [
  box(690, 130, 540, 300, { fill: C.card }),
  one('✓', 700, 150, 520, 260, { size: 190, color: C.stamp, bold: true }),
  ...text('交账', 360, 420, 1200, 250, { size: 150, bold: true }),
  ...text('dsh-reconcile · DeepSeek Harness 的任务插件', 360, 690, 1200, 60, { size: 34, color: C.dust }),
  ...text('AI 说「做完了」，你手里却没有证据。', 360, 780, 1200, 70, { size: 42, bold: true }),
]))

// 02 三个机制
pages.push(page('02 / 08', [
  ...text('三个机制', 160, 90, 1600, 110, { size: 72, bold: true }),
  box(160, 250, 480, 420), box(720, 250, 480, 420), box(1280, 250, 480, 420),
  ...text('先核事实', 190, 280, 420, 60, { size: 40, bold: true }),
  ...text('你说「那个页面」，它先查 git 改动、最近文件、本会话引用路径，带证据的候选再问。', 190, 350, 420, 290, { size: 26, color: C.dust }),
  ...text('含糊度打分', 750, 280, 420, 60, { size: 40, bold: true }),
  ...text('10 个信号、纯本地、0 次模型调用。够高才追问，不烦你。', 750, 350, 420, 290, { size: 26, color: C.dust }),
  ...text('收工对账', 1310, 280, 420, 60, { size: 40, bold: true }),
  ...text('清单写进 TASK.md，插件真跑命令与断言；结果渲染在答复之外。', 1310, 350, 420, 290, { size: 26, color: C.dust }),
  ...text('安装：dsh plugin add dsh-reconcile', 160, 740, 1600, 70, { size: 30, color: C.dust }),
]))

// 03 改清单会被抓住
pages.push(page('03 / 08', [
  ...text('改清单，会被抓住', 160, 90, 1600, 110, { size: 72, bold: true }),
  box(160, 250, 780, 320), box(980, 250, 780, 320, { fill: '#101828', stroke: '#101828' }),
  ...text('改过 / 删过的条目 → 强制「未验证」', 200, 280, 700, 60, { size: 34, bold: true }),
  ...text('要你在面板点确认，才恢复通过。删掉的条目会以「未验证」补回来。', 200, 360, 700, 160, { size: 28, color: C.dust }),
  ...text('偷偷把命令改成永远成功？', 1020, 280, 700, 60, { size: 34, bold: true, color: '#FFFFFF' }),
  ...text('照样抓得到：比对的是「句子 + 证据」指纹，不是字面。', 1020, 360, 700, 160, { size: 28, color: '#B8C4CF' }),
  ...text('清单改动跨「重新对账」也擦不掉。', 160, 660, 1600, 70, { size: 32, color: C.ink }),
]))

// 04 太松的清单 + 你签字
pages.push(page('04 / 08', [
  ...text('太松的清单，不算通过', 160, 90, 1600, 110, { size: 72, bold: true }),
  box(160, 260, 780, 380), box(980, 260, 780, 380),
  pill('「页面流畅就行」', 220, 300, 460, 90, { size: 34, bold: true, color: C.stamp, stroke: C.stamp }),
  ...text('含糊度 + 可判定锚点：没有数字、引用、路径、比较词的验收句，判不合格。', 200, 430, 700, 180, { size: 28, color: C.dust }),
  pill('「确认清单」', 1040, 300, 420, 90, { size: 34, bold: true, color: C.stamp, stroke: C.stamp }),
  ...text('新清单默认待确认，你点过才开始计分；模型没有这个按钮。', 1020, 430, 700, 180, { size: 28, color: C.dust }),
  ...text('三道闸门：质量合格 → 你签过字 → 结果没被改动污染。', 160, 700, 1600, 70, { size: 32 }),
]))

// 05 不烦你也不串台
pages.push(page('05 / 08', [
  ...text('不烦你，也不串台', 160, 90, 1600, 110, { size: 72, bold: true }),
  box(160, 250, 1600, 420),
  ...text('只有这一轮真的写了文件，才重跑对账（不再每轮跑测试）', 220, 280, 1480, 70, { size: 34 }),
  ...text('同一组问题 15 分钟内不重复问；分数日志去重', 220, 360, 1480, 70, { size: 34 }),
  ...text('收尾行只在本会话产出的清单上出现，且带任务名', 220, 440, 1480, 70, { size: 34 }),
  ...text('两个对话同时开着，也不会看到对方任务的结尾', 220, 520, 1480, 70, { size: 34 }),
  ...text('让 AI 的「做完了」，变成一份能查的账。', 160, 730, 1600, 90, { size: 44, bold: true, color: C.stamp }),
]))

// 06 数字
pages.push(page('06 / 08', [
  ...text('这些不是口号', 160, 90, 1600, 110, { size: 72, bold: true }),
  box(160, 260, 480, 340), box(720, 260, 480, 340), box(1280, 260, 480, 340),
  ...text('91', 190, 300, 420, 170, { size: 150, bold: true }),
  ...text('36', 750, 300, 420, 170, { size: 150, bold: true }),
  ...text('17', 1310, 300, 420, 170, { size: 150, bold: true }),
  ...text('离线自检项', 190, 480, 420, 70, { size: 30, color: C.dust }),
  ...text('审计回归项', 750, 480, 420, 70, { size: 30, color: C.dust }),
  ...text('客户端冒烟场景', 1310, 480, 420, 70, { size: 30, color: C.dust }),
  pill('全部通过 · 插件自己给自己记账', 460, 680, 1000, 90, { size: 32, bold: true, color: '#FFFFFF', fill: C.stamp, stroke: C.stamp }),
]))

// 07 slogan
pages.push(page('07 / 08', [
  ...text('让「做完了」，<br>变成一份能查的账。', 360, 200, 1200, 380, { size: 84, bold: true }),
  ...text('如果它让你少一次「它说做完了，你心里没底」——', 360, 620, 1200, 60, { size: 34, color: C.dust }),
  ...text('去 GitHub 点个 star，就是最实在的支持。', 360, 690, 1200, 60, { size: 34, color: C.dust }),
]))

// 08 仓库地址 + star
pages.push(page('08 / 08', [
  box(260, 250, 1400, 200),
  ...text('github.com/abcdefg592/dsh-reconcile', 290, 280, 1340, 140, { size: 54, bold: true }),
  pill('★  去点个 star', 660, 540, 600, 110, { size: 42, bold: true, color: '#FFFFFF', fill: C.stamp, stroke: C.stamp }),
  ...text('交账 · dsh-reconcile · MIT · 给 DeepSeek Harness 的一个插件', 260, 720, 1400, 60, { size: 28, color: C.dust }),
]))

const xml = pages.map((cells, i) => `  <diagram id="page${i}" name="frame-${String(i).padStart(2, '0')}">
    <mxGraphModel dx="1400" dy="900" grid="0" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${W}" pageHeight="${H}" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
${cells.map((c) => '        ' + c).join('\n')}
      </root>
    </mxGraphModel>
  </diagram>`).join('\n')

fs.writeFileSync(path.join(__dirname, 'jiaozhang-film.drawio'),
  `<mxfile host="dsh" modified="2026-11-30T14:00:00.000Z" agent="dsh" version="24.0.0">\n${xml}\n</mxfile>\n`, 'utf8')
console.log('已生成 8 页（旧片风格：浅底 + 白卡 + 橙色强调 + 页码）')
