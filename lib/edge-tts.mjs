/**
 * Minimal Microsoft Edge Read Aloud (TTS) client — zero-config, no API key.
 *
 * Protocol notes are derived from the MIT-licensed `msedge-tts` package
 * (https://github.com/Migushthe2nd/MsEdgeTTS) and the edge-tts analysis at
 * https://github.com/rany2/edge-tts/pull/492. It speaks the same public
 * consumer Edge Read Aloud endpoint; only `ws` is needed (no install scripts).
 */
import WebSocket from 'ws'
import { createHash, randomBytes } from 'node:crypto'

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
const WSS_URL = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
const VOICES_URL = `https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3'
const AUDIO_DELIM = 'Path:audio\r\n'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0'
const ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold'

/** System clock skew vs Microsoft's servers, corrected from a 403 Date header. */
let clockOffsetMs = 0

// ---- Sec-MS-GEC v2 (see rany2/edge-tts#492) ---------------------------------

const EDGE_COPYRIGHT = 'Copyright (C) Microsoft Corporation. All rights reserved.'
const SWAP_FIRST = { swappedWord: 0xef0569fb, swappedSum: 0x76f50f34, swappedProduct: 0xc3efea97 }
const SWAP_SECOND = { swappedWord: 0xc31713db, swappedSum: 0x1881ce3c, swappedProduct: 0x35bd1ec9 }
const MIX_FIRST = [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83]
const MIX_SECOND = [0xa27416f5, 0xd38396ff, 0x7c932b89, 0xbfa49f69]

const swapHalves = (value) => (((value << 16) | (value >>> 16)) >>> 0)

function swapTerm(word, key, multipliers) {
  const sum = Math.imul(word, key) + Math.imul(swapHalves(word), multipliers.swappedWord)
  const product = Math.imul(swapHalves(sum), multipliers.swappedSum) >>> 0
  return (Math.imul(swapHalves(product), multipliers.swappedProduct) + product) >>> 0
}

function swapAndMultiply(value, multipliers) {
  let next = value
  for (const multiplier of multipliers) next = Math.imul(swapHalves(next), multiplier) >>> 0
  return next
}

function cs64(message, digest) {
  const digestView = new DataView(digest.buffer, digest.byteOffset, digest.byteLength)
  const firstKey = (digestView.getUint32(0, true) | 1) >>> 0
  const secondKey = (digestView.getUint32(4, true) | 1) >>> 0
  const padded = new Uint8Array(Math.ceil(message.length / 8) * 8)
  padded.set(message)
  const words = new DataView(padded.buffer)
  let swapSum = 0
  let lastSwap = 0
  let mix = 0
  let mixSum = 0
  for (let offset = 0; offset < padded.length; offset += 8) {
    const firstWord = words.getUint32(offset, true)
    const secondWord = words.getUint32(offset + 4, true)
    const firstSwap = swapTerm(firstWord, firstKey, SWAP_FIRST)
    lastSwap = swapTerm(secondWord, secondKey, SWAP_SECOND)
    swapSum = (swapSum + firstSwap + lastSwap) >>> 0
    mix = swapAndMultiply(Math.imul(mix + firstWord, firstKey), MIX_FIRST)
    mixSum = (mixSum + mix) >>> 0
    mix = swapAndMultiply(Math.imul(mix + secondWord, secondKey), MIX_SECOND)
    mixSum = (mixSum + mix) >>> 0
  }
  const checksum = new Uint8Array(8)
  const checksumView = new DataView(checksum.buffer)
  checksumView.setUint32(0, lastSwap ^ mix, true)
  checksumView.setUint32(4, swapSum ^ mixSum, true)
  return checksum
}

const toUpperHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()

function hashSecMsGecV2(ticksAndToken) {
  const message = new TextEncoder().encode(EDGE_COPYRIGHT + ticksAndToken)
  const digest = new Uint8Array(createHash('sha256').update(message).digest())
  return `${toUpperHex(cs64(message, digest))}-${toUpperHex(digest)}`
}

function synthUrl() {
  const ticks = Math.floor((Date.now() + clockOffsetMs) / 1000) + 11644473600
  const rounded = ticks - (ticks % 300)
  const gec = hashSecMsGecV2(`${rounded * 10000000}${TRUSTED_CLIENT_TOKEN}`)
  const connectionId = randomBytes(16).toString('hex')
  return `${WSS_URL}?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=2-143.0.3650.96&ConnectionId=${connectionId}`
}

// ---- WebSocket synthesis ----------------------------------------------------

function openSocket(connectionTimeoutMs) {
  const ws = new WebSocket(synthUrl(), {
    headers: { 'User-Agent': USER_AGENT, Origin: ORIGIN },
  })
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ws.removeListener('open', onOpen)
      ws.removeListener('error', onError)
      ws.removeListener('unexpected-response', onUnexpected)
      fn(value)
    }
    const onOpen = () => done(resolve, ws)
    const onError = (error) => done(reject, error)
    const onUnexpected = (req, res) => {
      const statusCode = res.statusCode
      const serverDate = res.headers.date
      res.resume()
      req.destroy()
      const error = new Error(`Edge TTS handshake failed: HTTP ${statusCode}`)
      error.statusCode = statusCode
      error.serverDate = serverDate
      done(reject, error)
    }
    const timer = setTimeout(() => {
      done(reject, new Error(`Edge TTS connection timed out after ${connectionTimeoutMs} milliseconds.`))
      try {
        ws.terminate()
      } catch {
        /* ignore */
      }
    }, connectionTimeoutMs)
    ws.once('open', onOpen)
    ws.once('error', onError)
    ws.once('unexpected-response', onUnexpected)
  })
}

function closeSocket(ws) {
  try {
    ws.terminate()
  } catch {
    /* ignore */
  }
}

export async function listVoices(options = {}) {
  const timeoutMs = options.timeoutMs ?? 15000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(VOICES_URL, { signal: controller.signal })
    if (!response.ok) throw new Error(`Edge TTS voices request failed: HTTP ${response.status}`)
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Synthesise one utterance to an MP3 buffer.
 *
 * @param {string} ssmlText escaped text (XML-escaped by the caller)
 * @param {string} voice    Edge voice short name, e.g. zh-CN-XiaoxiaoNeural
 * @param {number} rate     speaking rate, 0.5–2.0
 * @returns {Promise<Buffer>}
 */
export async function synthesize(ssmlText, voice, rate, options = {}) {
  try {
    return await synthOnce(ssmlText, voice, rate, options)
  } catch (error) {
    // Clock skew: Microsoft answers 403 with a Date header. Re-time once.
    if (error && error.statusCode === 403 && error.serverDate && !options.clockRetry) {
      const server = Date.parse(error.serverDate)
      if (Number.isFinite(server)) {
        clockOffsetMs = server - Date.now()
        return synthesize(ssmlText, voice, rate, { ...options, clockRetry: true })
      }
    }
    throw error
  }
}

async function synthOnce(ssmlText, voice, rate, options) {
  const connectionTimeoutMs = options.connectionTimeoutMs ?? 15000
  const synthesisTimeoutMs = options.synthesisTimeoutMs ?? 45000
  const ws = await openSocket(connectionTimeoutMs)
  const requestId = randomBytes(16).toString('hex')
  const locale = (/\b[a-z]{2,}-[A-Z]{2}\b/.exec(voice) || ['en-US'])[0]
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${locale}"><voice name="${voice}"><prosody pitch="+0Hz" rate="${rate}" volume="+0%">${ssmlText}</prosody></voice></speak>`
  const config = 'Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n'
    + JSON.stringify({
      context: {
        synthesis: {
          audio: {
            metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
            outputFormat: OUTPUT_FORMAT,
          },
        },
      },
    })
  const request = `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n${ssml}`

  const audio = []
  let turnEnded = false

  await new Promise((resolve, reject) => {
    let settled = false
    let inactivity = null
    const cleanup = () => {
      clearTimeout(inactivity)
      ws.removeAllListeners()
      ws.on('error', () => {})
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      cleanup()
      closeSocket(ws)
      reject(error)
    }
    const succeed = () => {
      if (settled) return
      settled = true
      cleanup()
      try {
        ws.close()
      } catch {
        /* ignore */
      }
      resolve()
    }
    const touch = () => {
      if (settled) return
      clearTimeout(inactivity)
      inactivity = setTimeout(() => {
        fail(new Error(`Edge TTS synthesis timed out after ${synthesisTimeoutMs} milliseconds without activity.`))
      }, synthesisTimeoutMs)
    }
    touch()

    ws.on('message', (data) => {
      if (settled) return
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data)
      const text = buffer.toString('utf8')
      if (text.includes('Path:turn.end')) {
        turnEnded = true
        succeed()
        return
      }
      if (text.includes('Path:audio\r\n')) {
        const at = buffer.indexOf(AUDIO_DELIM)
        if (at >= 0) {
          const chunk = buffer.subarray(at + AUDIO_DELIM.length)
          if (chunk.length) audio.push(Buffer.from(chunk))
        }
        touch()
        return
      }
      if (text.includes('Path:turn.start') || text.includes('Path:response') || text.includes('Path:audio.metadata')) {
        touch()
        return
      }
      touch()
    })
    ws.on('close', () => {
      if (!turnEnded) {
        fail(new Error('Edge TTS stream closed before the synthesis completed (no turn.end received). The audio is likely truncated.'))
      }
    })
    ws.on('error', (error) => fail(error))

    try {
      ws.send(config)
      ws.send(request)
    } catch (error) {
      fail(error)
    }
  })

  const buffer = Buffer.concat(audio)
  if (!buffer.length) throw new Error('Edge TTS returned empty audio')
  return buffer
}
