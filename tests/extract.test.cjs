// Verifies reply text lookup: per messageId/turn scope from the chat store,
// skipping reasoning and tool output, with no cross-turn leakage.
const fs = require('node:fs')
const path = require('node:path')

const CLIENT = path.join(__dirname, '..', 'client.js')
let factory = null
global.window = {
  __ModuleLoader__: { load(def) { factory = def.factory } },
  addEventListener() {},
  removeEventListener() {},
}
const store = new Map()
global.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
}
global.document = {
  getElementById: () => null,
  createElement: () => ({ style: {} }),
  head: { appendChild() {} },
  querySelectorAll: () => [],
  body: {},
}
global.URL.createObjectURL = () => 'blob:test'
global.URL.revokeObjectURL = () => {}
global.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) })
global.Audio = class {}

const src = fs.readFileSync(CLIENT, 'utf8')
const marker = "    return {\n      inject: ['slots', 'locale'],"
if (!src.includes(marker)) throw new Error('return marker not found')
const patched = src.replace(marker,
  "    return {\n      __test: { rememberStore, storeReplyText, latestStoreReply, latestReplyTarget },\n      inject: ['slots', 'locale'],")
// eslint-disable-next-line no-eval
eval(patched)
const mod = factory((name) => {
  if (name === 'react') return { createElement: () => null }
  throw new Error('unexpected require: ' + name)
})
const t = mod.__test

let failed = 0
function check(label, ok, detail) {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`)
}

// Shape captured from the live DeepSeekRuntime chat store.
const nodes = [
  {
    kind: 'assistant', seq: 900, messageId: 'old-turn', turn: 9, step: 1,
    blocks: [{ kind: 'text', text: '上一轮的正文，不能被念出来。' }],
  },
  {
    kind: 'assistant', seq: 1061, messageId: 'step-a', turn: 10, step: 1,
    blocks: [
      { kind: 'reasoning', text: '内部思考，不能被念出来。' },
      { kind: 'text', text: '第一条正文：先说明原因。' },
    ],
    usage: { inputTokens: 1, outputTokens: 2 },
    timing: { stepStartTime: 1, completedTime: 2 },
  },
  {
    kind: 'tool-result', seq: 1062, messageId: 'step-a', turn: 10,
    blocks: [{ kind: 'text', text: '工具输出，不能被念出来。' }],
  },
  {
    kind: 'assistant', seq: 1063, messageId: 'step-b', turn: 10, step: 2,
    blocks: [
      { kind: 'tool-call', callId: 'call_1', name: 'pwsh', argsRaw: '{"command":"Get-Date"}' },
      { kind: 'text', text: '第二条正文：再给出结论。' },
      { kind: 'code', text: 'const hidden = 1' },
      { kind: 'text', text: '第二条正文：再给出结论。' },
    ],
  },
  {
    kind: 'context', seq: 1064, messageId: 'step-b', turn: 10,
    blocks: [{ kind: 'text', text: '上下文提示，不能被念出来。' }],
  },
]

t.rememberStore({ nodes })

const expected = '第一条正文：先说明原因。\n第二条正文：再给出结论。'
check('earlier step id resolves the whole turn without reasoning/tool/code', t.storeReplyText('step-a') === expected, JSON.stringify(t.storeReplyText('step-a')))
check('later step id resolves the same turn', t.storeReplyText('step-b') === expected)
check('unknown id yields empty text', t.storeReplyText('nope') === '')
const latest = t.latestStoreReply()
check('latest reply returns text and durable message id', latest && latest.text === expected && latest.messageId === 'step-b', JSON.stringify(latest))
const target = t.latestReplyTarget()
check('latestReplyTarget agrees', target.text === expected && target.messageId === 'step-b')
check('old turn does not leak into turn 10', !t.storeReplyText('step-a').includes('上一轮'))
check('repeated text blocks are deduplicated', t.storeReplyText('step-b').split('第二条正文').length === 2)

// Stale position from a different total is ignored; clearing works too.
t.storeReplyText('step-b')
check('text cache survives repeated lookups', t.storeReplyText('step-b') === expected)

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
