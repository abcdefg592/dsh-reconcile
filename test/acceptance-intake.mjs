/**
 * 验收脚本（给 TASK.md 的 command 证据用）：乱码信号 + 任务维度提问。
 *
 * 单独成一个文件，是因为 `command` 证据里写 `node -e "..."` 会被引号/反引号绞死，
 * 这里给两个稳定入口：
 *   node test/acceptance-intake.mjs --scoring   乱码命中且不误伤
 *   node test/acceptance-intake.mjs --intake    任务类型 → 维度问题 → 补全提示词
 * 不带参数则两项都跑。
 */
import assert from 'node:assert/strict'

import { scoreRequest } from '../src/ambiguity.js'
import { detectTaskKind, buildIntakeQuestions, composePrompt } from '../src/probe.js'

const mode = process.argv[2] ?? '--all'
const failures = []

function check(name, fn) {
  try {
    fn()
    console.log(`  ✓ ${name}`)
  } catch (error) {
    failures.push(`${name}: ${error?.message ?? error}`)
    console.error(`  ✗ ${name}: ${error?.message ?? error}`)
  }
}

if (mode === '--scoring' || mode === '--all') {
  console.log('乱码信号：')
  check('乱码命中 gibberish 且分值 ≥ 30、仍不打断', () => {
    const result = scoreRequest('adsadadsdaffeew')
    assert.ok(result.hits.some((h) => h.id === 'gibberish'), '没命中 gibberish')
    assert.ok(result.raw >= 30, `分值应 ≥ 30，实际 ${result.raw}`)
    assert.equal(result.band, 'none', '乱码不应打断')
  })
  check('正常英文不误伤', () => {
    for (const text of ['fix the login bug', 'refactor auth module to use hooks', 'userAgentHeaderName']) {
      assert.ok(!scoreRequest(text).hits.some((h) => h.id === 'gibberish'), `误伤：${text}`)
    }
  })
  check('中文不误伤', () => {
    for (const text of ['把首页弄好看点', '做一段一分钟的动画片']) {
      assert.ok(!scoreRequest(text).hits.some((h) => h.id === 'gibberish'), `误伤：${text}`)
    }
  })
}

if (mode === '--intake' || mode === '--all') {
  console.log('任务维度提问：')
  const CASES = [
    ['做一段一分钟的动画片', 'animation', '风格'],
    ['改一下那个页面', 'page', '视觉方向'],
    ['写一份周报', 'doc', '受众'],
    ['修一下这个 bug', 'code', '改动范围'],
    ['随便弄点东西', 'generic', '交付物'],
  ]
  for (const [request, kind, dimensionLabel] of CASES) {
    check(`识别「${request}」为 ${kind}，并问「${dimensionLabel}」`, () => {
      const detected = detectTaskKind(request)
      assert.equal(detected.kind, kind, `类型识别错了：${detected.kind}`)
      const questions = buildIntakeQuestions(request)
      assert.ok(questions.length >= 1 && questions.length <= 2, `维度问题数量异常：${questions.length}`)
      assert.ok(questions.some((q) => q.header.includes(dimensionLabel)), `没有问到「${dimensionLabel}」：${JSON.stringify(questions.map((q) => q.header))}`)
    })
  }

  check('问完能拼出可执行的补全提示词', () => {
    const prompt = composePrompt(
      '做一段一分钟的动画片',
      [{ id: 'style', answer: '粗描边贴纸' }, { id: 'pacing', answer: '轻快，多切点' }],
      [{ path: 'assets/anim/intro.tsx' }],
    )
    assert.match(prompt, /一分钟/, '丢了原始需求')
    assert.match(prompt, /粗描边贴纸/, '丢了风格答案')
    assert.match(prompt, /轻快，多切点/, '丢了节奏答案')
    assert.match(prompt, /assets\/anim\/intro\.tsx/, '丢了目标')
    assert.match(prompt, /按以上要求执行/, '没有收口指令')
  })

  check('没有答案时原样返回原话（不长出空话）', () => {
    assert.equal(composePrompt(' 做一段动画 ', [], []), '做一段动画')
  })
}

if (failures.length > 0) {
  console.error(`\n失败 ${failures.length} 项`)
  process.exitCode = 1
} else {
  console.log('\nOK')
}
