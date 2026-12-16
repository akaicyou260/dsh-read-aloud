/**
 * dsh-read-aloud — host half.
 *
 * Serves a tiny HTTP surface the browser half talks to:
 *   GET  /read-aloud/status    current voice / rate
 *   GET  /read-aloud/voices    Chinese Edge neural voices
 *   POST /read-aloud/settings  persist voice / rate
 *   POST /read-aloud/speak     text -> audio/mpeg
 *
 * Synthesis uses Microsoft Edge's Read Aloud service: free, no API key,
 * no account. The small protocol client lives in ./lib/edge-tts.mjs.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { listVoices as fetchEdgeVoices, synthesize } from './lib/edge-tts.mjs'

const ROUTE_PREFIX = '/read-aloud'
const SETTINGS_DIR = path.join(homedir(), '.dsh')
const SETTINGS_PATH = path.join(SETTINGS_DIR, 'read-aloud.json')

const DEFAULTS = {
  voice: 'zh-CN-XiaoxiaoNeural',
  rate: 1,
  maxChars: 1200,
  /** Read every freshly finished reply without a click. */
  auto: false,
}

/** Shown when the live voice list cannot be fetched; keeps the picker usable. */
const FALLBACK_VOICES = [
  { shortName: 'zh-CN-XiaoxiaoNeural', name: '晓晓', locale: 'zh-CN', gender: 'Female', tag: '自然亲和' },
  { shortName: 'zh-CN-XiaoyiNeural', name: '晓伊', locale: 'zh-CN', gender: 'Female', tag: '活泼' },
  { shortName: 'zh-CN-YunxiNeural', name: '云希', locale: 'zh-CN', gender: 'Male', tag: '年轻阳光' },
  { shortName: 'zh-CN-YunjianNeural', name: '云健', locale: 'zh-CN', gender: 'Male', tag: '沉稳' },
  { shortName: 'zh-CN-YunyangNeural', name: '云扬', locale: 'zh-CN', gender: 'Male', tag: '播音' },
  { shortName: 'zh-CN-XiaochenNeural', name: '晓辰', locale: 'zh-CN', gender: 'Female', tag: '轻松' },
  { shortName: 'zh-CN-XiaohanNeural', name: '晓涵', locale: 'zh-CN', gender: 'Female', tag: '温柔' },
  { shortName: 'zh-CN-XiaomengNeural', name: '晓梦', locale: 'zh-CN', gender: 'Female', tag: '甜' },
  { shortName: 'zh-CN-XiaomoNeural', name: '晓墨', locale: 'zh-CN', gender: 'Female', tag: '知性' },
  { shortName: 'zh-CN-XiaoruiNeural', name: '晓睿', locale: 'zh-CN', gender: 'Female', tag: '成熟' },
  { shortName: 'zh-CN-XiaoxuanNeural', name: '晓萱', locale: 'zh-CN', gender: 'Female', tag: '干练' },
  { shortName: 'zh-CN-XiaoyanNeural', name: '晓颜', locale: 'zh-CN', gender: 'Female', tag: '温婉' },
  { shortName: 'zh-CN-YunfengNeural', name: '云枫', locale: 'zh-CN', gender: 'Male', tag: '磁性' },
  { shortName: 'zh-CN-YunhaoNeural', name: '云皓', locale: 'zh-CN', gender: 'Male', tag: '广告' },
  { shortName: 'zh-CN-YunxiaNeural', name: '云夏', locale: 'zh-CN', gender: 'Male', tag: '少年' },
  { shortName: 'zh-CN-YunzeNeural', name: '云泽', locale: 'zh-CN', gender: 'Male', tag: '大叔' },
  { shortName: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北', locale: 'zh-CN-liaoning', gender: 'Female', tag: '东北话' },
  { shortName: 'zh-CN-shaanxi-XiaoniNeural', name: '晓妮', locale: 'zh-CN-shaanxi', gender: 'Female', tag: '陕西话' },
  { shortName: 'zh-HK-HiuMaanNeural', name: '曉曼', locale: 'zh-HK', gender: 'Female', tag: '粤语' },
  { shortName: 'zh-TW-HsiaoChenNeural', name: '曉臻', locale: 'zh-TW', gender: 'Female', tag: '台湾' },
]

/** Live voice rows are Latin-tagged; reuse the curated Chinese names when known. */
function describeVoice(voice) {
  const known = FALLBACK_VOICES.find((entry) => entry.shortName === voice.ShortName)
  const derived = String(voice.ShortName)
    .replace(/^zh-[A-Za-z-]+-/, '')
    .replace(/Neural$/, '')
  return {
    shortName: voice.ShortName,
    name: known ? known.name : derived,
    locale: voice.Locale,
    gender: voice.Gender,
    tag: known ? known.tag : (voice.Gender === 'Male' ? '男声' : '女声'),
  }
}

export const inject = ['webServer']

function clampRate(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULTS.rate
  return Math.min(2, Math.max(0.5, Math.round(n * 100) / 100))
}

function normalizeText(value) {
  const raw = typeof value === 'string' ? value : ''
  const flattened = raw.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim()
  // The client splits longer replies into ~300-char chunks; this ceiling only
  // guards a single request against absurd input. Never truncate a reply.
  const ceiling = 200000
  return flattened.length > ceiling ? flattened.slice(0, ceiling) : flattened
}

/** Escape text for the SSML body msedge-tts wraps around it. */
function escapeXml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // Control characters break the SSML parse.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
}

async function readSettings() {
  try {
    const raw = await readFile(SETTINGS_PATH, 'utf8')
    const parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

async function writeSettings(patch) {
  const current = await readSettings()
  const next = { ...current, ...patch }
  await mkdir(SETTINGS_DIR, { recursive: true })
  await writeFile(SETTINGS_PATH, JSON.stringify(next, null, 2), 'utf8')
  return next
}

/**
 * Synthesise one utterance to an MP3 buffer.
 * A fresh WebSocket per attempt keeps concurrent clicks isolated.
 */
async function synthOnce(text, voice, rate) {
  return synthesize(escapeXml(text), voice, rate, {
    connectionTimeoutMs: 15000,
    synthesisTimeoutMs: 45000,
  })
}

/**
 * Synthesise one chunk, retrying dropped websockets. Edge occasionally closes
 * a connection before `turn.end`; the patched msedge-tts reports that as a
 * truncation error instead of a short file, so a retry gives a complete clip.
 */
async function synthToMp3(text, voice, rate) {
  let lastError = null
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await synthOnce(text, voice, rate)
    } catch (error) {
      lastError = error
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 300 * attempt))
    }
  }
  throw lastError
}

export function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}) }

  /** Small LRU so re-clicking the same reply is instant and free. */
  const cache = new Map()
  const CACHE_LIMIT = 12
  const remember = (key, buffer) => {
    cache.delete(key)
    cache.set(key, buffer)
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
  }

  let voiceCache = null
  let voiceCacheAt = 0
  /** Last browser-half diagnostic report, for trouble-shooting the button. */
  let lastDebug = null
  let lastProbe = null
  const debugHistory = []

  const listVoices = async () => {
    if (voiceCache && Date.now() - voiceCacheAt < 10 * 60 * 1000) return voiceCache
    try {
      const all = await fetchEdgeVoices({ timeoutMs: 15000 })
      const zh = (Array.isArray(all) ? all : [])
        .filter((voice) => typeof voice?.Locale === 'string' && voice.Locale.toLowerCase().startsWith('zh'))
        .map((voice) => describeVoice(voice))
      if (zh.length) {
        voiceCache = zh
        voiceCacheAt = Date.now()
        return zh
      }
    } catch (error) {
      ctx.logger?.warn?.(`read-aloud: voice list unavailable (${error instanceof Error ? error.message : String(error)})`)
    }
    return FALLBACK_VOICES
  }

  const web = ctx.get('webServer')
  if (!web || typeof web.register !== 'function') {
    ctx.logger?.warn?.('read-aloud: webServer service unavailable, routes not mounted')
    return
  }

  ctx.effect(() => web.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const route = url.pathname.slice(ROUTE_PREFIX.length) || '/'
      const json = (status, payload) => {
        res.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(payload))
      }
      const readBody = async () => {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const raw = Buffer.concat(chunks).toString('utf8')
        if (!raw) return {}
        try {
          return JSON.parse(raw)
        } catch {
          return {}
        }
      }

      try {
        if (route === '/status' && req.method === 'GET') {
          const saved = await readSettings()
          return json(200, {
            ok: true,
            engine: 'edge',
            voice: saved.voice || cfg.voice,
            rate: clampRate(saved.rate ?? cfg.rate),
            maxChars: Number(saved.maxChars ?? cfg.maxChars),
            auto: Boolean(saved.auto ?? cfg.auto),
            cached: cache.size,
          })
        }

        if (route === '/voices' && req.method === 'GET') {
          const voices = await listVoices()
          return json(200, { ok: true, voices })
        }

        if (route === '/settings' && req.method === 'POST') {
          const body = await readBody()
          const patch = {}
          if (typeof body.voice === 'string' && body.voice.trim()) patch.voice = body.voice.trim()
          if (body.rate !== undefined) patch.rate = clampRate(body.rate)
          if (body.maxChars !== undefined) patch.maxChars = Math.min(6000, Math.max(100, Number(body.maxChars) || cfg.maxChars))
          if (typeof body.auto === 'boolean') patch.auto = body.auto
          const saved = await writeSettings(patch)
          cache.clear()
          return json(200, {
            ok: true,
            voice: saved.voice || cfg.voice,
            rate: clampRate(saved.rate ?? cfg.rate),
            maxChars: Number(saved.maxChars ?? cfg.maxChars),
            auto: Boolean(saved.auto ?? cfg.auto),
          })
        }

        if (route === '/speak' && req.method === 'POST') {
          const body = await readBody()
          const saved = await readSettings()
          const voice = typeof body.voice === 'string' && body.voice.trim()
            ? body.voice.trim()
            : (saved.voice || cfg.voice)
          const rate = clampRate(body.rate ?? saved.rate ?? cfg.rate)
          const text = normalizeText(body.text)
          if (!text) return json(400, { ok: false, error: 'empty text' })

          const key = `${voice}|${rate}|${text}`
          let audio = cache.get(key)
          if (audio) {
            remember(key, audio)
          } else {
            try {
              audio = await synthToMp3(text, voice, rate)
              remember(key, audio)
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              ctx.logger?.warn?.(`read-aloud: synthesis failed (${message})`)
              return json(502, { ok: false, error: message })
            }
          }

          res.writeHead(200, {
            'content-type': 'audio/mpeg',
            'content-length': String(audio.length),
            'cache-control': 'no-store',
          })
          return res.end(audio)
        }

        if (route === '/debug' && req.method === 'POST') {
          const report = await readBody()
          lastDebug = { at: new Date().toISOString(), report }
          // Keep probes and clicks apart so a chatty click log never evicts the
          // structural snapshot we actually need to debug with.
          if (report && typeof report === 'object' && typeof report.reason === 'string' && report.reason) {
            lastProbe = lastDebug
          }
          debugHistory.push(lastDebug)
          while (debugHistory.length > 40) debugHistory.shift()
          return json(200, { ok: true })
        }

        if (route === '/debug' && req.method === 'GET') {
          return json(200, { ok: true, last: lastDebug, probe: lastProbe, history: debugHistory })
        }

        if (route === '/cache' && req.method === 'DELETE') {
          cache.clear()
          return json(200, { ok: true })
        }

        return json(404, { ok: false, error: 'unknown route', route })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        try {
          json(500, { ok: false, error: message })
        } catch {
          /* headers may already be sent */
        }
      }
    },
  }), 'dsh-read-aloud: http routes')

  ctx.logger?.info?.(`read-aloud ready (edge tts · ${cfg.voice})`)
}
