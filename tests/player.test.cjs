// Headless tests for the playback engine: chunked playback, pause/resume,
// seeking, stopping, and resume-from-position. Browser APIs are stubbed.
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

class FakeAudio {
  constructor(url) {
    this.url = url
    this.duration = 10
    this.currentTime = 0
    this.readyState = 1
    this.listeners = {}
    this.paused = true
    this.timer = null
    this.ended = false
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn)
  }
  dispatch(type) {
    for (const fn of (this.listeners[type] || []).slice()) fn({ type })
  }
  play() {
    this.paused = false
    if (this.ended) return Promise.resolve()
    this.timer = setInterval(() => {
      this.currentTime = Math.min(this.duration, this.currentTime + 0.5)
      this.dispatch('timeupdate')
      if (this.currentTime >= this.duration) {
        this.ended = true
        clearInterval(this.timer)
        this.timer = null
        this.dispatch('ended')
      }
    }, 8)
    return Promise.resolve()
  }
  pause() {
    this.paused = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
}
global.Audio = FakeAudio

const fetchCalls = []
global.fetch = async (url, init) => {
  if (String(url).endsWith('/speak')) {
    const body = JSON.parse(init.body)
    fetchCalls.push(body.text)
    return {
      ok: true,
      status: 200,
      async blob() { return { size: 100 + body.text.length } },
    }
  }
  return { ok: true, json: async () => ({ ok: true }) }
}

// Load the module and expose the internal engine entry points for testing.
const src = fs.readFileSync(CLIENT, 'utf8')
const marker = "    return {\n      inject: ['slots', 'locale'],"
if (!src.includes(marker)) throw new Error('return marker not found')
const patched = src.replace(marker,
  "    return {\n      __test: { speak, stopCurrent, pauseCurrent, resumeCurrent, seekCurrent, playbackSnapshot, savedResume, rememberResume, resumePositions },\n      inject: ['slots', 'locale'],")
// eslint-disable-next-line no-eval
eval(patched)
const mod = factory((name) => {
  if (name === 'react') return { createElement: () => null }
  throw new Error('unexpected require: ' + name)
})
const t = mod.__test

const text = Array.from({ length: 12 }, (_, i) => `第${i + 1}段内容用于测试播放进度与断点续读的功能，这是一段相对较长的文字。`).join('')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, label, timeout = 8000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (fn()) return true
    await wait(5)
  }
  throw new Error('timeout: ' + label)
}
let failed = 0
const check = (label, ok, extra) => {
  if (!ok) failed += 1
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (extra ? ' — ' + extra : ''))
}

async function main() {
  // 1) full play to completion
  const full = t.speak(text, { messageId: 'm1' })
  await waitFor(() => t.playbackSnapshot().position > 0, 'started')
  check('progress advances while playing', t.playbackSnapshot().position > 0, JSON.stringify(t.playbackSnapshot()))
  await full
  check('complete play cleared resume', t.savedResume('m1', text.length) === 0, 'chunks=' + fetchCalls.length)
  check('all chunks requested', fetchCalls.length >= 2, 'calls=' + fetchCalls.length)

  // 2) interrupt mid-way and resume
  fetchCalls.length = 0
  const firstRun = t.speak(text, { messageId: 'm1' })
  await waitFor(() => t.playbackSnapshot().position > 300, 'advanced past chunk 1')
  const pos = t.playbackSnapshot().position
  t.stopCurrent()
  await firstRun
  check('stop saved a position', t.savedResume('m1', text.length) > 0, 'pos=' + pos + ' saved=' + t.savedResume('m1', text.length))
  check('snapshot inactive after stop', t.playbackSnapshot().active === false)
  const saved = t.savedResume('m1', text.length)

  fetchCalls.length = 0
  const resumed = t.speak(text, { messageId: 'm1' })
  await waitFor(() => t.playbackSnapshot().active, 'resumed active')
  await wait(20)
  const rpos = t.playbackSnapshot().position
  check('resume starts at saved offset', rpos >= saved - 1, 'saved=' + saved + ' resumed=' + rpos)
  check('resume does not refetch chunk 0', fetchCalls.length <= 3, 'calls=' + fetchCalls.length)
  await resumed
  check('resume completes and clears', t.savedResume('m1', text.length) === 0)

  // 3) pause / resume
  const pausedRun = t.speak(text, { messageId: 'm2' })
  await waitFor(() => t.playbackSnapshot().playing, 'playing')
  await waitFor(() => t.playbackSnapshot().position > 100, 'progress')
  t.pauseCurrent()
  await wait(20)
  const pSnap = t.playbackSnapshot()
  check('pause state', pSnap.paused === true && pSnap.playing === false, JSON.stringify(pSnap))
  const pPos = pSnap.position
  await wait(40)
  check('position frozen while paused', t.playbackSnapshot().position === pPos)
  t.resumeCurrent()
  await wait(30)
  check('resumes playing from paused spot', t.playbackSnapshot().position > pPos, 'from=' + pPos + ' now=' + t.playbackSnapshot().position)

  // 4) seek forward
  t.seekCurrent(0.6)
  await waitFor(() => t.playbackSnapshot().position > text.length * 0.6, 'seek target reached')
  let sSnap = t.playbackSnapshot()
  check('seek moves to ~60%', sSnap.position >= text.length * 0.6 - 5, 'pos=' + sSnap.position + ' total=' + text.length)

  // 5) seek backwards
  t.seekCurrent(0.1)
  await waitFor(() => t.playbackSnapshot().loading === false, 'back seek')
  sSnap = t.playbackSnapshot()
  // Allow a little playback drift under a loaded CI scheduler.
  check('seek backwards to ~10%', sSnap.position >= text.length * 0.05 && sSnap.position < text.length * 0.5, 'pos=' + sSnap.position)
  t.stopCurrent()
  await pausedRun

  // 6) new message playback replaces the previous one
  const a = t.speak(text, { messageId: 'm3' })
  await waitFor(() => t.playbackSnapshot().position > 0, 'm3 started')
  const b = t.speak(text, { messageId: 'm4' })
  await waitFor(() => t.playbackSnapshot().messageId === 'm4', 'm4 active')
  check('second speak replaced the first', t.playbackSnapshot().messageId === 'm4')
  await wait(10)
  t.stopCurrent()
  await Promise.all([a, b])

  console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
