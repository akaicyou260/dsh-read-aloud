// Verifies the chunker that keeps long replies inside Edge TTS limits.
const fs = require('node:fs')
const path = require('node:path')

const src = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
const CHUNK = 300

function extract(name) {
  const start = src.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`not found: ${name}`)
  let depth = 0
  let seen = false
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') {
      depth += 1
      seen = true
    } else if (src[i] === '}') {
      depth -= 1
      if (seen && depth === 0) return src.slice(start, i + 1)
    }
  }
  throw new Error(`unterminated: ${name}`)
}

const splitForSpeech = new Function(
  'CHUNK_CHARS',
  `${extract('splitForSpeech')}; return splitForSpeech`,
)(CHUNK)

let failed = 0
function check(label, ok, detail) {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`)
}

const long = Array.from({ length: 160 }, (_, i) => `第${i + 1}句内容，这是一句用于测试长文本分段的中文句子。`).join('')
const chunks = splitForSpeech(long)
check('long text is split into multiple chunks', chunks.length > 1, `chunks=${chunks.length}`)
check('every chunk is within the limit', chunks.every((c) => c.length <= CHUNK), chunks.map((c) => c.length).join(','))
check('chunks rejoin to the original text', chunks.join('').replace(/\s/g, '') === long.replace(/\s/g, ''))
check('chunks end on sentence punctuation where possible', /[。！？!?…，,、；;：:\n]$/.test(chunks[0]) || chunks[0].length === CHUNK, JSON.stringify(chunks[0].slice(-12)))

const noPunct = '字'.repeat(1000)
const hard = splitForSpeech(noPunct)
check('unpunctured text splits at the hard limit', hard.length === 4 && hard.every((c) => c.length <= CHUNK), hard.map((c) => c.length).join(','))
check('hard splits preserve every character', hard.join('') === noPunct)

const short = splitForSpeech('你好，世界。')
check('short text stays one chunk', short.length === 1 && short[0] === '你好，世界。')

check('empty text yields no chunks', splitForSpeech('   ').length === 0)

const lines = Array.from({ length: 80 }, (_, i) => `第${i + 1}行内容`).join('\n')
const lineChunks = splitForSpeech(lines)
check('newline-separated text stays within the limit', lineChunks.every((c) => c.length <= CHUNK) && lineChunks.join('').replace(/\s/g, '') === lines.replace(/\s/g, ''))

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
process.exitCode = failed === 0 ? 0 : 1
