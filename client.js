/**
 * dsh-read-aloud — browser half.
 *
 * Adds one「朗读 / Read aloud」button to every finalized assistant reply and a
 * settings page for voice + speed. Audio is synthesised by the host half
 * (Edge TTS, free, no API key) and played back in the page.
 */
window.__ModuleLoader__.load({
  id: 'dsh-read-aloud',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-read-aloud'
    const ENDPOINT = '/read-aloud'

    // ---------------------------------------------------------------- i18n --

    const DICT = {
      zh: {
        'meta.title': '语音朗读',
        'meta.description': '给每条助手回复加一个朗读按钮，用 Edge TTS 把文字念出来，免费、无需 API key。',
        'section.title': '语音朗读',
        'section.subtitle': 'Edge TTS · 免 API Key',
        'label.play': '朗读这条',
        'label.continue': '继续朗读',
        'label.pause': '暂停',
        'label.resume': '继续播放',
        'label.progress': '朗读进度',
        'label.latest': '朗读最新回复',
        'label.stop': '停止',
        'label.busy': '合成中…',
        'label.voice': '音色',
        'label.rate': '语速',
        'label.preview': '试听',
        'label.save': '保存设置',
        'label.saving': '保存中…',
        'label.saved': '已保存 ✓',
        'label.autosave': '改动会自动保存，不用点按钮，直接关掉即可。',
        'label.saveFailed': '保存失败',
        'label.refresh': '刷新音色',
        'label.engine': '引擎',
        'label.engineValue': '微软 Edge 朗读（免费）',
        'label.auto': '自动朗读新回复',
        'hint.auto': '打开后，每次回复生成完就自动念出来，不用点按钮。',
        'status.loading': '加载中…',
        'hint.engine': '音频由微软 Edge 的朗读服务在线合成，不需要任何账号或 API key。',
        'hint.limit': '长回复会自动分段合成，从头到尾完整朗读。',
        'hint.rate': '1.0 是正常语速，下限 0.5 上限 2.0。',
        'hint.preview': '先用一句示例话试听当前音色。',
        'err.synth': '合成失败',
        'err.play': '播放失败',
        'err.network': '无法连接朗读服务',
        'empty': '这条回复没有可朗读的文字',
        'previewText': '你好，我是 DeepSeek，这段话用来试听当前音色。',
      },
      en: {
        'meta.title': 'Read aloud',
        'meta.description': 'A read-aloud button on every assistant reply, synthesised with Edge TTS. Free, no API key.',
        'section.title': 'Read aloud',
        'section.subtitle': 'Edge TTS · no API key',
        'label.play': 'Read aloud',
        'label.continue': 'Continue reading',
        'label.pause': 'Pause',
        'label.resume': 'Resume',
        'label.progress': 'Reading progress',
        'label.latest': 'Read the latest reply',
        'label.stop': 'Stop',
        'label.busy': 'Synthesising…',
        'label.voice': 'Voice',
        'label.rate': 'Speed',
        'label.preview': 'Preview',
        'label.save': 'Save',
        'label.saving': 'Saving…',
        'label.saved': 'Saved ✓',
        'label.autosave': 'Changes save automatically — just close this panel.',
        'label.saveFailed': 'Could not save',
        'label.refresh': 'Refresh voices',
        'label.engine': 'Engine',
        'label.engineValue': 'Microsoft Edge Read Aloud (free)',
        'label.auto': 'Read new replies automatically',
        'hint.auto': 'When on, every finished reply is spoken without clicking anything.',
        'status.loading': 'Loading…',
        'hint.engine': 'Audio is synthesised online by Microsoft Edge Read Aloud. No account or API key required.',
        'hint.limit': 'Long replies are synthesised in segments so the whole reply is read.',
        'hint.rate': '1.0 is normal speed; range 0.5–2.0.',
        'hint.preview': 'Hear the current voice with one sample sentence.',
        'err.synth': 'Synthesis failed',
        'err.play': 'Playback failed',
        'err.network': 'Cannot reach the read-aloud service',
        'empty': 'This reply has no speakable text',
        'previewText': 'Hello, this is DeepSeek reading the current voice.',
      },
    }

    const FLAT = Object.assign({}, DICT.zh)

    // ------------------------------------------------------- text shaping --

    const SKIP_BLOCK_TYPES = new Set([
      'tool-call', 'tool-use', 'tool-result', 'tool_call', 'tool_result',
      'image', 'image-attachment', 'attachment', 'thinking', 'reasoning',
      'reasoning-delta', 'step-start', 'step-finish', 'step_start', 'step_finish',
      'code', 'code-block', 'command', 'command-input',
    ])

    /** Node kinds that never carry speakable prose. */
    const SKIP_NODE_KINDS = /tool|reason|think|command|tail|trigger|context|compact|system|question|steer|retry|max-token|max_token|process|error|unknown|partial|image|attachment/i

    /** Last chat snapshot seen by any of our cells, for store-based reads. */
    let chatStore = null
    let storeStamp = ''

    function rememberStore(state) {
      if (!state || typeof state !== 'object') return
      const next = state.legacy && Array.isArray(state.legacy.nodes) ? state.legacy : state
      const nodes = Array.isArray(next.nodes) ? next.nodes : []
      const last = nodes[nodes.length - 1]
      const stamp = nodes.length + ':' + (last && (last.seq ?? last.messageId ?? ''))
      // New content invalidates every memoised message text.
      if (stamp !== storeStamp) {
        storeStamp = stamp
        storeTextCache.clear()
      }
      chatStore = next
    }

    function storeNodes() {
      if (!chatStore) return []
      if (Array.isArray(chatStore.nodes)) return chatStore.nodes
      if (Array.isArray(chatStore.messages)) return chatStore.messages
      return []
    }

    /** Keys that never hold prose: identifiers, clocks, routing metadata. */
    const META_KEYS = /^(id|messageId|sessionId|turnId|nodeId|callId|seq|time|timestamp|createdAt|updatedAt|kind|type|role|name|model|status|hash|path|url|parentId|toolName|call|args|meta|v|version|lang|locale|provider|preset|title|label|icon|class|className|mime|size|index)$/i

    /** A single identifier-like token is metadata, not a sentence. */
    function isSpeakableString(value) {
      const text = String(value).trim()
      if (text.length < 2) return false
      if (text.length < 48 && !/\s/.test(text) && /^[A-Za-z0-9_.:@/+-]+$/.test(text)) return false
      return true
    }

    /**
     * Resolve text from one value without assuming a field name.
     *
     * DSH node kinds carry their prose under different keys across releases
     * (`content`, `text`, `source.text`, …), so this walks every non-metadata
     * field and keeps the prose, dropping tool/reasoning/code blocks by type.
     */
    function pushSpeakable(value, out, depth) {
      if (value === null || value === undefined || depth > 8) return
      if (typeof value === 'string') {
        if (isSpeakableString(value)) out.push(String(value))
        return
      }
      if (typeof value !== 'object') return
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index += 1) pushSpeakable(value[index], out, depth + 1)
        return
      }
      const type = typeof value.type === 'string'
        ? value.type
        : (typeof value.kind === 'string' ? value.kind : '')
      if (type && SKIP_BLOCK_TYPES.has(type)) return
      const keys = Object.keys(value)
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index]
        if (META_KEYS.test(key)) continue
        pushSpeakable(value[key], out, depth + 1)
      }
    }

    const storeTextCache = new Map()

    /**
     * Speakable text of one message, keyed by the durable message id the
     * assistant-actions owner hands every action.
     *
     * The rendered flow keeps a message's body and its action row in separate
     * virtualised rows, so the DOM cannot delimit a reply; the store can.
     */
    function findMessageNodes(messageId) {
      const nodes = storeNodes()
      const hits = []
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index]
        if (!node || typeof node !== 'object') continue
        const nodeId = node.messageId
          || node.id
          || (node.message && node.message.id)
          || (node.meta && node.meta.messageId)
        if (nodeId === messageId) hits.push(node)
      }
      return hits
    }

    function storeReplyText(messageId) {
      if (!messageId) return ''
      if (storeTextCache.has(messageId)) return storeTextCache.get(messageId)
      const nodes = storeNodes()
      const own = findMessageNodes(messageId)

      // One rendered reply spans several step nodes, each with its own message
      // id but the same `turn`; the turn is the unit a reader hears.
      let turn = null
      for (let index = 0; index < own.length; index += 1) {
        if (typeof own[index].turn === 'number') {
          turn = own[index].turn
          break
        }
      }
      let scope = own
      if (turn !== null) {
        scope = []
        for (let index = 0; index < nodes.length; index += 1) {
          const node = nodes[index]
          if (!node || typeof node !== 'object') continue
          if (node.turn !== turn) continue
          if (String(node.kind || '') !== 'assistant') continue
          scope.push(node)
        }
      }

      const parts = []
      for (let index = 0; index < scope.length; index += 1) {
        const node = scope[index]
        if (SKIP_NODE_KINDS.test(String(node.kind || ''))) continue
        pushSpeakable(node, parts, 1)
      }
      const text = cleanForSpeech(dedupeParts(parts))
      storeTextCache.set(messageId, text)
      if (storeTextCache.size > 200) storeTextCache.clear()
      return text
    }

    /** One message node often repeats its text in two fields; keep it once. */
    function dedupeParts(parts) {
      const seen = new Set()
      const unique = []
      for (let index = 0; index < parts.length; index += 1) {
        const part = String(parts[index] || '').trim()
        if (!part || seen.has(part)) continue
        seen.add(part)
        unique.push(part)
      }
      return unique.join('\n')
    }

    /** Newest assistant reply straight from the store, with its message id. */
    function latestStoreReply() {
      const nodes = storeNodes()
      for (let index = nodes.length - 1; index >= 0; index -= 1) {
        const node = nodes[index]
        if (!node || typeof node !== 'object') continue
        const id = node.messageId || node.id
        if (!id) continue
        if (SKIP_NODE_KINDS.test(String(node.kind || ''))) continue
        const text = storeReplyText(id)
        // A bare timestamp or an id must never be spoken.
        if (text && !isTimestampLike(text)) return { text, messageId: id }
      }
      return null
    }

    function latestStoreReplyText() {
      const found = latestStoreReply()
      return found ? found.text : ''
    }

    /** Strip the parts of Markdown that sound wrong when spoken. */
    function cleanForSpeech(value) {
      if (typeof value !== 'string') return ''
      let text = value
      text = text.replace(/```[\s\S]*?```/g, ' ')
      text = text.replace(/~~~[\s\S]*?~~~/g, ' ')
      text = text.replace(/`([^`]*)`/g, '$1')
      text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '')
      text = text.replace(/^\s{0,3}>\s?/gm, '')
      text = text.replace(/^\s{0,3}([-*+]|\d+[.)])\s+/gm, '')
      text = text.replace(/^\s*\|.*\|\s*$/gm, (row) => row.replace(/[|:-]+/g, ' '))
      text = text.replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, '$1')
      text = text.replace(/~~([^~]+)~~/g, '$1')
      text = text.replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
      text = text.replace(/https?:\/\/\S+/g, ' ')
      text = text.replace(/[ \t]+/g, ' ')
      text = text.replace(/\n{3,}/g, '\n\n')
      return text.trim()
    }

    /** A rendered timestamp is never a reply. */
    function isTimestampLike(text) {
      if (!text) return true
      const flat = text.replace(/\s/g, '')
      if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(flat)) return true
      if (/^(刚刚|昨天|前天|\d+分钟前|\d+小时前)$/.test(flat)) return true
      return false
    }

    /**
     * Chrome guard for the DOM path only: rendered action rows often contain
     * nothing but a clock, so the fallback insists on real prose.
     */
    function looksLikeChrome(text) {
      if (!text) return true
      if (isTimestampLike(text)) return true
      return text.replace(/\s/g, '').length < 12
    }

    /**
     * Read the reply straight out of the rendered message.
     *
     * Store shapes change between DSH releases, so when the snapshot path finds
     * nothing we fall back to the DOM: climb from the button to the nearest
     * ancestor that contains rendered Markdown, clone it, drop every control
     * (our own label included) and speak what is left.
     */
    function domSpeechText(start) {
      let node = start && start.parentElement ? start : null
      for (let depth = 0; depth < 12 && node; depth += 1) {
        if (typeof node.querySelector === 'function'
          && node.querySelector('p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, ul, ol, table')) {
          let raw = ''
          try {
            const clone = node.cloneNode(true)
            const controls = clone.querySelectorAll('button, [role="button"], svg, style, script')
            for (let index = 0; index < controls.length; index += 1) controls[index].remove()
            raw = clone.textContent || ''
          } catch {
            raw = node.textContent || ''
          }
          const cleaned = cleanForSpeech(raw)
          // Two characters is the floor: an empty bubble must not be read out.
          if (cleaned.length >= 2) return cleaned
        }
        node = node.parentElement
      }
      return ''
    }

    /** Prose blocks worth speaking; `pre` is skipped so code is never read out. */
    const SPEECH_BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th'

    /**
     * The largest subtree that still belongs to exactly one reply.
     *
     * Our own play buttons are perfect message boundaries: an ancestor holding
     * two of them spans two replies. Climbing while the count stays at one
     * therefore stops exactly at this message, whatever the shipped DOM looks
     * like — no class names or data attributes required.
     */
    function messageScope(start) {
      if (!start || typeof start.parentElement === 'undefined') return null
      let node = start.parentElement
      let best = null
      for (let depth = 0; depth < 20 && node && node !== document.body; depth += 1) {
        if (typeof node.querySelectorAll !== 'function') break
        if (node.querySelectorAll('[data-dsh-read-aloud="play"]').length > 1) break
        best = node
        node = node.parentElement
      }
      return best
    }

    /**
     * Text of exactly one reply: the message scope, then only its prose blocks.
     *
     * Speaking the whole container would drag in the action row, tool chrome and
     * any sibling replies, so blocks are collected outermost-first instead.
     */
    function domReplyText(start) {
      const scope = messageScope(start)
      if (!scope) return ''
      let clone = null
      try {
        clone = scope.cloneNode(true)
      } catch {
        return ''
      }
      const junk = clone.querySelectorAll('button, [role="button"], svg, img, style, script, textarea, input')
      for (let index = 0; index < junk.length; index += 1) junk[index].remove()

      const blocks = clone.querySelectorAll(SPEECH_BLOCKS)
      const parts = []
      const taken = []
      for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index]
        let nested = false
        for (let seen = 0; seen < taken.length; seen += 1) {
          if (taken[seen].contains(block)) {
            nested = true
            break
          }
        }
        if (nested) continue
        taken.push(block)
        const text = (block.textContent || '').trim()
        if (text) parts.push(text)
      }

      let raw = parts.join('\n')
      // A reply with no prose blocks at all (bare table, plain text node).
      if (raw.replace(/\s/g, '').length < 10) raw = clone.textContent || ''
      return cleanForSpeech(raw)
    }

    // ----------------------------------------------------------- debugging --

    let debugSent = false

    /** Report the live chat store shape once per page load (host keeps it). */
    function captureDebugState(state) {
      if (debugSent || !state || typeof state !== 'object') return
      debugSent = true
      const report = { keys: Object.keys(state).slice(0, 40) }
      try {
        const legacy = state.legacy && typeof state.legacy === 'object' ? state.legacy : null
        report.hasLegacy = Boolean(legacy)
        const root = legacy || state
        report.rootKeys = Object.keys(root).slice(0, 40)
        for (const key of ['nodes', 'messages', 'items', 'list', 'entries', 'byId']) {
          const value = root[key]
          if (Array.isArray(value) && value.length) {
            report.arrayKey = key
            report.arrayLength = value.length
            const probe = (item) => {
              if (!item || typeof item !== 'object') return typeof item
              const shape = { keys: Object.keys(item).slice(0, 30) }
              if (item.message && typeof item.message === 'object') {
                shape.messageKeys = Object.keys(item.message).slice(0, 30)
                const content = item.message.content
                shape.contentKind = Array.isArray(content) ? 'array' : typeof content
                if (Array.isArray(content) && content[0] && typeof content[0] === 'object') {
                  shape.blockKeys = Object.keys(content[0]).slice(0, 20)
                  shape.blockType = content[0].type
                }
              }
              return shape
            }
            report.first = probe(value[0])
            report.last = probe(value[value.length - 1])
            break
          }
          if (value && typeof value === 'object') {
            report.objectKey = key
            report.objectKeys = Object.keys(value).slice(0, 10)
            break
          }
        }
      } catch (error) {
        report.captureError = error instanceof Error ? error.message : String(error)
      }
      postDebug(report)
    }

    /** Fire-and-forget report to the host's diagnostic endpoint. */
    function postDebug(report) {
      try {
        fetch(ENDPOINT + '/debug', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(report),
        }).catch(() => {})
      } catch {
        /* diagnostics must never break the page */
      }
    }

    /** Compact structural view of the store nodes behind one message id. */
    function describeMessageNodes(messageId) {
      const nodes = storeNodes()
      const hits = []
      for (let index = 0; index < nodes.length && hits.length < 3; index += 1) {
        const node = nodes[index]
        if (!node || typeof node !== 'object') continue
        const nodeId = node.messageId || node.id
        if (nodeId !== messageId) continue
        let preview = 'n/a'
        try {
          preview = JSON.stringify(node, (key, value) => (
            typeof value === 'string' && value.length > 80 ? value.slice(0, 80) + '…' : value
          )).slice(0, 400)
        } catch {
          preview = 'unserialisable'
        }
        hits.push({
          kind: String(node.kind || ''),
          keys: Object.keys(node).slice(0, 16),
          preview,
        })
      }
      return { total: nodes.length, matched: hits.length, hits }
    }

    /** Record what one click actually resolved to speak. */
    function reportClick(payload) {
      const report = Object.assign({ kind: 'click', at: new Date().toISOString() }, payload)
      try {
        report.playCount = document.querySelectorAll('[data-dsh-read-aloud="play"]').length
      } catch {
        report.playCount = -1
      }
      postDebug(report)
      return report
    }

    function domFacts(el) {
      if (!el || typeof el.getBoundingClientRect !== 'function') return null
      const rect = el.getBoundingClientRect()
      const style = window.getComputedStyle(el)
      return {
        tag: el.tagName ? el.tagName.toLowerCase() : '',
        cls: String(el.className || '').slice(0, 110),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
        top: Math.round(rect.top),
        opacity: style.opacity,
        visibility: style.visibility,
        display: style.display,
      }
    }

    function probeChain(el, depth) {
      const rows = []
      let node = el
      for (let index = 0; index < depth && node; index += 1) {
        rows.push(domFacts(node))
        node = node.parentElement
      }
      return rows
    }

    /** Ancestor ladder with the count of our own buttons at each level. */
    function probeBoundary(anchor, depth) {
      const rows = []
      let node = anchor
      for (let index = 0; index < depth && node && node !== document.body; index += 1) {
        const facts = domFacts(node) || {}
        rows.push({
          tag: facts.tag,
          cls: facts.cls,
          h: facts.h,
          plays: typeof node.querySelectorAll === 'function'
            ? node.querySelectorAll('[data-dsh-read-aloud="play"]').length
            : -1,
          blocks: typeof node.querySelectorAll === 'function'
            ? node.querySelectorAll(SPEECH_BLOCKS).length
            : -1,
        })
        node = node.parentElement
      }
      return rows
    }

    /** Snapshot enough DOM truth to see why a registered button stays invisible. */
    function probeDom(reason) {
      const report = { at: new Date().toISOString(), reason: reason || 'manual' }
      try {
        report.counts = {
          play: document.querySelectorAll('[data-dsh-read-aloud="play"]').length,
          latest: document.querySelectorAll('[data-dsh-read-aloud="play-latest"]').length,
          auto: document.querySelectorAll('[data-dsh-read-aloud="auto"]').length,
        }
        const anchors = document.querySelectorAll('[data-dsh-read-aloud="play"]')
        report.play = []
        for (let index = 0; index < anchors.length && index < 3; index += 1) {
          report.play.push(probeChain(anchors[index], 5))
        }
        // Boundary truth: how many of our buttons each ancestor still contains.
        report.boundary = []
        for (let index = 0; index < anchors.length && index < 2; index += 1) {
          report.boundary.push(probeBoundary(anchors[index], 12))
        }
        // Run the production extraction on every reply so the run itself proves
        // each button resolves to its own text and not to the whole flow.
        report.replies = []
        for (let index = 0; index < anchors.length && index < 10; index += 1) {
          try {
            const id = anchors[index].getAttribute('data-dsh-message-id') || ''
            const domText = domReplyText(anchors[index])
            const storeText = storeReplyText(id)
            report.replies.push({
              index,
              id: id.slice(0, 8),
              domChars: domText.length,
              domHead: domText.slice(0, 30),
              storeChars: storeText.length,
              storeHead: storeText.slice(0, 40),
            })
          } catch (caught) {
            report.replies.push({ index, error: caught instanceof Error ? caught.message : String(caught) })
          }
        }
        // Store truth: what node kinds exist and what the id-keyed reader yields.
        const nodes = storeNodes()
        report.store = { nodeCount: nodes.length, kinds: {}, samples: [], shapes: [] }
        for (let index = 0; index < nodes.length; index += 1) {
          const node = nodes[index]
          const kind = node && typeof node === 'object' ? String(node.kind || '?') : '?'
          report.store.kinds[kind] = (report.store.kinds[kind] || 0) + 1
        }
        const describe = (value, depth) => {
          if (value === null) return 'null'
          if (typeof value === 'string') return 'string(' + value.length + ')<' + value.slice(0, 70) + '>'
          if (Array.isArray(value)) {
            const first = value[0]
            return 'array(' + value.length + ')' + (first && typeof first === 'object'
              ? '{' + Object.keys(first).slice(0, 10).join(',') + '}'
              : first === undefined ? '' : ':' + String(first).slice(0, 40))
          }
          if (typeof value === 'object') return 'object{' + Object.keys(value).slice(0, 14).join(',') + '}'
          return typeof value + ':' + String(value)
        }
        const shapeOf = (node) => {
          const fields = {}
          for (const key of Object.keys(node).slice(0, 20)) {
            const value = node[key]
            if (key === 'content' || key === 'blocks' || key === 'text' || key === 'source'
              || key === 'message' || key === 'parts' || key === 'delta' || key === 'body') {
              fields[key] = describe(value, 0)
              if (Array.isArray(value) && value[0] && typeof value[0] === 'object') {
                const inner = {}
                for (const innerKey of Object.keys(value[0]).slice(0, 10)) {
                  inner[innerKey] = describe(value[0][innerKey], 1)
                }
                fields[key + '[0]'] = inner
              }
            } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
              fields[key] = describe(value, 0)
            }
          }
          return { kind: String(node.kind || ''), messageId: String(node.messageId || '').slice(0, 8), fields }
        }
        for (let index = 0; index < nodes.length && report.store.shapes.length < 3; index += 1) {
          const node = nodes[index]
          if (node && typeof node === 'object' && String(node.kind || '') === 'assistant') {
            report.store.shapes.push(shapeOf(node))
          }
        }
        for (let index = nodes.length - 1; index >= 0 && report.store.shapes.length < 6; index -= 1) {
          const node = nodes[index]
          if (node && typeof node === 'object' && String(node.kind || '') === 'assistant') {
            report.store.shapes.push(shapeOf(node))
          }
        }
        // One raw sample decides the field names beyond doubt.
        const rawSample = () => {
          for (let index = 0; index < nodes.length; index += 1) {
            const node = nodes[index]
            if (node && typeof node === 'object' && String(node.kind || '') === 'assistant') return node
          }
          return null
        }
        try {
          const sample = rawSample()
          report.store.raw = sample
            ? JSON.stringify(sample, (key, value) => {
              if (typeof value === 'string' && value.length > 90) return value.slice(0, 90) + '…'
              return value
            }).slice(0, 900)
            : 'none'
        } catch (caught) {
          report.store.raw = 'unserialisable: ' + (caught instanceof Error ? caught.message : String(caught))
        }
        const ids = []
        for (let index = nodes.length - 1; index >= 0 && ids.length < 4; index -= 1) {
          const node = nodes[index]
          const id = node && (node.messageId || node.id)
          if (id && ids.indexOf(id) === -1) ids.push(id)
        }
        for (let index = 0; index < ids.length; index += 1) {
          const id = ids[index]
          const sample = nodes.filter((node) => node && (node.messageId === id || node.id === id))[0]
          const text = storeReplyText(id)
          report.store.samples.push({
            id: String(id).slice(0, 8),
            kind: sample ? String(sample.kind || '') : '',
            contentKind: sample
              ? (Array.isArray(sample.content) ? 'array/' + sample.content.length : typeof sample.content)
              : 'missing',
            blockType: sample && Array.isArray(sample.content) && sample.content[0]
              ? String(sample.content[0].type || sample.content[0].kind || '')
              : '',
            blockKeys: sample && Array.isArray(sample.content) && sample.content[0]
              ? Object.keys(sample.content[0]).slice(0, 8)
              : [],
            chars: text.length,
            head: text.slice(0, 50),
          })
        }
        report.buttons = []
        const controls = document.querySelectorAll('button, [role="button"]')
        for (let index = 0; index < controls.length && report.buttons.length < 60; index += 1) {
          const el = controls[index]
          const facts = domFacts(el)
          if (!facts) continue
          report.buttons.push({
            label: String(el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim().slice(0, 36),
            tag: facts.tag,
            cls: facts.cls,
            w: facts.w,
            h: facts.h,
            opacity: facts.opacity,
            display: facts.display,
            parentCls: el.parentElement ? String(el.parentElement.className || '').slice(0, 110) : '',
            parentOpacity: el.parentElement ? window.getComputedStyle(el.parentElement).opacity : '',
          })
        }
        report.tagged = []
        const tagged = document.querySelectorAll('[data-message-id], [data-turn-id], [data-turn], [data-chat-node], [data-kind], [data-testid]')
        for (let index = 0; index < tagged.length && report.tagged.length < 24; index += 1) {
          const el = tagged[index]
          const attrs = {}
          for (let a = 0; a < el.attributes.length; a += 1) {
            const attr = el.attributes[a]
            if (attr.name.indexOf('data-') === 0 || attr.name === 'id' || attr.name === 'role') {
              attrs[attr.name] = String(attr.value).slice(0, 48)
            }
          }
          report.tagged.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 90), attrs })
        }
      } catch (caught) {
        report.error = caught instanceof Error ? caught.message : String(caught)
      }
      postDebug(report)
      return report
    }

    /**
     * Keep the assistant action row on screen.
     *
     * The row fades in on hover, so the per-reply button is easy to miss even
     * though it is mounted. Climbing from our own anchor and pinning opacity is
     * idempotent and never touches the message body itself.
     */
    function revealActionRows() {
      let changed = 0
      try {
        const anchors = document.querySelectorAll('[data-dsh-read-aloud="play"], [data-dsh-read-aloud="player"]')
        for (let index = 0; index < anchors.length; index += 1) {
          let node = anchors[index].parentElement
          for (let depth = 0; depth < 4 && node; depth += 1) {
            const style = window.getComputedStyle(node)
            const faded = Number(style.opacity) < 0.99
            const hidden = style.visibility === 'hidden' || style.display === 'none'
            if (!faded && !hidden) {
              node = node.parentElement
              continue
            }
            const rect = node.getBoundingClientRect()
            // Only ever reveal a compact control strip, never the message body.
            if (rect.height > 260 || node.querySelectorAll('button').length > 8) break
            if (faded) node.style.setProperty('opacity', '1', 'important')
            if (style.visibility === 'hidden') node.style.setProperty('visibility', 'visible', 'important')
            if (style.display === 'none') node.style.setProperty('display', 'flex', 'important')
            changed += 1
            node = node.parentElement
          }
        }
      } catch {
        /* never break the page for a cosmetic fix */
      }
      return changed
    }

    let revealTimer = null
    let probedOnMount = false
    function scheduleReveal(delay) {
      if (revealTimer) return
      revealTimer = setTimeout(() => {
        revealTimer = null
        const changed = revealActionRows()
        // Capture facts the first time the per-reply row actually mounts, even
        // if that only happens once the pointer hovers the message.
        if (!probedOnMount && document.querySelectorAll('[data-dsh-read-aloud="play"]').length > 0) {
          probedOnMount = true
          probeDom('mount')
        }
        if (changed) revealActionRows()
      }, typeof delay === 'number' ? delay : 400)
    }

    // ------------------------------------------------------------ playback --

    /** One page-wide voice at a time. */
    let current = null

    /**
     * Characters per synthesis request. Short enough that speech starts
     * quickly and each Edge request stays well inside its size limit.
     */
    const CHUNK_CHARS = 300

    /** Split a long reply into TTS-sized pieces at natural boundaries. */
    function splitForSpeech(text) {
      const source = String(text || '').replace(/\r\n?/g, '\n').trim()
      if (!source) return []
      if (source.length <= CHUNK_CHARS) return [source]

      const cutAt = (windowText) => {
        const patterns = [
          /\n+/g,
          /[。！？!?…]+/g,
          /[；;：:]/g,
          /[，,、]/g,
          /[ \t]/g,
        ]
        for (const pattern of patterns) {
          let last = -1
          let match
          pattern.lastIndex = 0
          while ((match = pattern.exec(windowText)) !== null) {
            last = match.index + match[0].length
          }
          // Prefer a break in the back two thirds; a break at the very front
          // would produce tiny chunks.
          if (last >= CHUNK_CHARS * 0.35) return last
        }
        return windowText.length
      }

      const pieces = []
      let rest = source
      while (rest.length > CHUNK_CHARS) {
        const windowText = rest.slice(0, CHUNK_CHARS)
        const at = cutAt(windowText)
        const piece = rest.slice(0, at).trim()
        if (piece) pieces.push(piece)
        rest = rest.slice(at).trim()
      }
      if (rest) pieces.push(rest)
      return pieces
    }

    // ---- resume positions: survive interruption, reload and app restart ----

    const RESUME_KEY = 'dsh-read-aloud:resume'
    const resumePositions = new Map()
    try {
      const stored = JSON.parse(localStorage.getItem(RESUME_KEY) || '{}')
      if (stored && typeof stored === 'object') {
        for (const key of Object.keys(stored).slice(0, 200)) {
          const entry = stored[key]
          if (entry && Number.isFinite(entry.chars) && Number.isFinite(entry.total)) {
            resumePositions.set(key, {
              chars: Math.max(0, Math.round(entry.chars)),
              total: Math.round(entry.total),
            })
          }
        }
      }
    } catch {
      /* storage unavailable: resume simply stays in memory */
    }

    function persistResume() {
      try {
        const out = {}
        for (const [key, value] of resumePositions) out[key] = value
        localStorage.setItem(RESUME_KEY, JSON.stringify(out))
      } catch {
        /* ignore quota errors */
      }
    }

    /** Remember (or clear, once finished) where this reply was left off. */
    function rememberResume(session) {
      if (!session || !session.messageId) return
      const chars = Math.max(0, Math.min(session.totalChars, session.position))
      if (session.completed || chars >= session.totalChars - 1) {
        resumePositions.delete(session.messageId)
      } else {
        resumePositions.set(session.messageId, { chars: Math.round(chars), total: session.totalChars })
      }
      persistResume()
    }

    /** Saved character offset for a message, or 0 when it should start over. */
    function savedResume(messageId, totalChars) {
      if (!messageId || !totalChars) return 0
      const entry = resumePositions.get(messageId)
      if (!entry || entry.total !== totalChars) return 0
      const chars = Math.max(0, Math.min(totalChars, entry.chars))
      return chars >= totalChars - 1 ? 0 : chars
    }

    // ---- playback store: components subscribe to it for the progress UI ----

    const playbackListeners = new Set()
    let playbackTimer = null

    function emitPlayback(immediate) {
      const flush = () => {
        for (const listener of Array.from(playbackListeners)) {
          try {
            listener()
          } catch {
            /* a listener error must not break playback */
          }
        }
      }
      if (immediate) {
        if (playbackTimer) {
          clearTimeout(playbackTimer)
          playbackTimer = null
        }
        flush()
        return
      }
      // timeupdate fires several times a second; coalesce renders.
      if (playbackTimer) return
      playbackTimer = setTimeout(() => {
        playbackTimer = null
        flush()
      }, 80)
    }

    function playbackSnapshot() {
      const session = current
      if (!session) {
        return {
          active: false, messageId: null, fraction: 0,
          playing: false, paused: false, loading: false,
          position: 0, totalChars: 0,
        }
      }
      return {
        active: true,
        messageId: session.messageId || null,
        fraction: session.totalChars
          ? Math.max(0, Math.min(1, session.position / session.totalChars))
          : 0,
        playing: session.state === 'playing',
        paused: session.state === 'paused',
        loading: session.state === 'loading',
        position: Math.max(0, Math.min(session.totalChars, Math.round(session.position))),
        totalChars: session.totalChars,
      }
    }

    function usePlayback() {
      const [, setTick] = React.useState(0)
      React.useEffect(() => {
        let alive = true
        const listener = () => {
          if (alive) setTick((n) => n + 1)
        }
        playbackListeners.add(listener)
        listener()
        return () => {
          alive = false
          playbackListeners.delete(listener)
        }
      }, [])
      return playbackSnapshot()
    }

    /** Stop whatever is playing (the position is kept for resume). */
    function stopCurrent() {
      const session = current
      current = null
      if (!session || session.stopped) return
      session.stopped = true
      teardownRun(session)
      rememberResume(session)
      emitPlayback(true)
    }

    /** Drop the in-flight chunk/audio of one session without touching state. */
    function teardownRun(session) {
      if (session.runAbort) {
        try {
          session.runAbort.abort()
        } catch {
          /* already aborted */
        }
        session.runAbort = null
      }
      if (session.audio) {
        try {
          session.audio.pause()
        } catch {
          /* already stopped */
        }
        session.audio = null
      }
      if (session.url) {
        try {
          URL.revokeObjectURL(session.url)
        } catch {
          /* ignore */
        }
        session.url = ''
      }
    }

    function pauseCurrent() {
      const session = current
      if (!session || session.stopped) return
      if (session.state !== 'playing' && session.state !== 'loading') return
      session.state = 'paused'
      session.pausedByUser = true
      try {
        if (session.audio) session.audio.pause()
      } catch {
        /* ignore */
      }
      rememberResume(session)
      emitPlayback(true)
    }

    function resumeCurrent() {
      const session = current
      if (!session || session.stopped || session.state !== 'paused') return
      session.state = 'playing'
      session.pausedByUser = false
      const audio = session.audio
      if (audio) {
        try {
          const plays = audio.play()
          if (plays && typeof plays.catch === 'function') {
            plays.catch(() => {
              if (session.state === 'playing') {
                session.state = 'paused'
                emitPlayback(true)
              }
            })
          }
        } catch {
          session.state = 'paused'
          emitPlayback(true)
        }
      }
      emitPlayback(true)
    }

    /** Seek within the current session: restart its run at the new offset. */
    function seekCurrent(fraction) {
      const session = current
      if (!session || session.stopped) return
      const ratio = Math.max(0, Math.min(1, Number(fraction) || 0))
      session.seeking = true
      // Never aim past the last character: playSession treats total as "restart".
      session.seekTarget = Math.min(Math.max(0, session.totalChars - 1), ratio * session.totalChars)
      session.position = session.seekTarget
      session.state = 'loading'
      session.pausedByUser = false
      rememberResume(session)
      teardownRun(session)
      emitPlayback(true)
    }

    /** Synthesise one chunk; the host answers with audio/mpeg bytes. */
    async function requestChunk(text, signal) {
      const response = await fetch(ENDPOINT + '/speak', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
        signal,
      })
      if (!response.ok) {
        let message = 'HTTP ' + response.status
        try {
          const payload = await response.json()
          if (payload && payload.error) message = payload.error
        } catch {
          /* body was not JSON */
        }
        throw new Error(message)
      }
      const blob = await response.blob()
      if (!blob.size) throw new Error('empty audio')
      return blob
    }

    /** Play one chunk of a session; resolves with how that chunk ended. */
    function playChunkAudio(session, abort, blob, index, startFraction) {
      return new Promise((resolve) => {
        const { chunks, starts } = session
        const url = URL.createObjectURL(blob)
        const audio = new Audio(url)
        session.audio = audio
        session.url = url
        let settled = false
        const finish = (kind, error) => {
          if (settled) return
          settled = true
          try {
            audio.pause()
          } catch {
            /* ignore */
          }
          try {
            URL.revokeObjectURL(url)
          } catch {
            /* ignore */
          }
          if (session.audio === audio) session.audio = null
          if (session.url === url) session.url = ''
          resolve({ kind, error })
        }
        audio.addEventListener('ended', () => finish('ended'))
        audio.addEventListener('error', () => finish('error', new Error('播放失败')))
        abort.signal.addEventListener('abort', () => finish('stopped'), { once: true })
        audio.addEventListener('timeupdate', () => {
          if (session.stopped || session.audio !== audio) return
          const duration = audio.duration
          if (!Number.isFinite(duration) || duration <= 0) return
          const fraction = Math.max(0, Math.min(1, audio.currentTime / duration))
          session.position = starts[index] + fraction * chunks[index].length
          if (Date.now() - (session.savedAt || 0) > 2000) {
            session.savedAt = Date.now()
            rememberResume(session)
          }
          emitPlayback(false)
        })

        const begin = () => {
          if (settled || session.stopped) {
            finish('stopped')
            return
          }
          if (session.pausedByUser) {
            session.state = 'paused'
            emitPlayback(true)
            return
          }
          let plays
          try {
            plays = audio.play()
          } catch (error) {
            finish('error', error)
            return
          }
          const onPlaying = () => {
            if (settled || session.stopped || session.audio !== audio) return
            if (session.pausedByUser) {
              // Pause pressed between two chunks: load this one but wait.
              try {
                audio.pause()
              } catch {
                /* ignore */
              }
              session.state = 'paused'
            } else {
              session.state = 'playing'
            }
            emitPlayback(true)
          }
          if (plays && typeof plays.then === 'function') {
            plays.then(onPlaying, (error) => finish('error', error))
          } else {
            onPlaying()
          }
        }

        if (startFraction > 0.0005) {
          // Resume or seek: jump inside this clip once its duration is known.
          const apply = () => {
            const duration = audio.duration
            if (Number.isFinite(duration) && duration > 0) {
              try {
                audio.currentTime = Math.min(0.999, Math.max(0, startFraction)) * duration
              } catch {
                /* ignore */
              }
            }
            begin()
          }
          if (audio.readyState >= 1) apply()
          else audio.addEventListener('loadedmetadata', apply, { once: true })
        } else {
          begin()
        }
      })
    }

    /** Play from an absolute character offset; stops when a seek is requested. */
    async function playSession(session, startChar) {
      const { chunks, starts } = session
      const total = session.totalChars
      let position = Math.max(0, Math.min(total, Math.floor(Number(startChar) || 0)))
      if (position >= total) position = 0
      let index = 0
      while (index < chunks.length - 1 && position >= starts[index + 1]) index += 1
      let localFraction = chunks[index].length > 0
        ? Math.max(0, Math.min(1, (position - starts[index]) / chunks[index].length))
        : 0

      const abort = new AbortController()
      session.runAbort = abort
      session.position = position
      session.state = 'loading'
      emitPlayback(true)

      try {
        let pending = requestChunk(chunks[index], abort.signal)
        for (; index < chunks.length; index += 1) {
          if (session.stopped) return 'stopped'
          if (session.seeking) return 'seek'
          let blob
          try {
            blob = await pending
          } catch (error) {
            if (session.stopped) return 'stopped'
            if (session.seeking) return 'seek'
            throw error
          }
          if (session.stopped) return 'stopped'
          if (session.seeking) return 'seek'
          if (index + 1 < chunks.length) {
            // Prefetch the next chunk while this one is being spoken.
            pending = requestChunk(chunks[index + 1], abort.signal)
            pending.catch(() => {})
          }
          session.chunkStart = starts[index]
          session.chunkLen = chunks[index].length
          session.position = starts[index] + localFraction * chunks[index].length
          emitPlayback(true)

          const outcome = await playChunkAudio(session, abort, blob, index, localFraction)
          localFraction = 0
          if (session.stopped) return 'stopped'
          if (session.seeking) return 'seek'
          if (outcome.kind === 'stopped') return 'stopped'
          if (outcome.kind === 'error') {
            throw outcome.error instanceof Error
              ? outcome.error
              : new Error(String(outcome.error || '播放失败'))
          }
          // The next chunk starts at its first character.
          session.position = starts[index + 1]
        }
        return 'completed'
      } catch (error) {
        if (session.stopped) return 'stopped'
        if (session.seeking) return 'seek'
        throw error
      }
    }

    /**
     * Speak a whole reply.
     *
     * A reply is split into ~300-character chunks so Edge never sees an
     * over-long request; chunk 0 plays while chunk 1 is already being
     * synthesised. Pass `{ messageId }` to make the position resumable and
     * seekable. Resolves when the reply finishes, or null when stopped.
     */
    async function speak(text, hooks) {
      const chunks = splitForSpeech(text)
      if (!chunks.length) throw new Error('empty text')
      stopCurrent()

      const starts = [0]
      for (let index = 0; index < chunks.length; index += 1) {
        starts.push(starts[index] + chunks[index].length)
      }
      const totalChars = starts[chunks.length]
      const messageId = hooks && hooks.messageId ? String(hooks.messageId) : null
      let startChar = 0
      if (messageId && !(hooks && hooks.resume === false)) {
        startChar = savedResume(messageId, totalChars)
      }

      const session = {
        messageId,
        chunks,
        starts,
        totalChars,
        position: startChar,
        state: 'loading',
        stopped: false,
        completed: false,
        seeking: false,
        seekTarget: 0,
        pausedByUser: false,
        audio: null,
        url: '',
        runAbort: null,
        savedAt: 0,
      }
      current = session
      emitPlayback(true)

      try {
        let target = startChar
        for (;;) {
          if (session.stopped) return null
          session.seeking = false
          const outcome = await playSession(session, target)
          if (session.stopped) return null
          if (outcome === 'seek') {
            target = session.seekTarget
            continue
          }
          if (outcome === 'completed') {
            session.completed = true
            session.position = totalChars
            if (current === session) current = null
            rememberResume(session)
            emitPlayback(true)
            return true
          }
          return null
        }
      } finally {
        if (current === session) {
          current = null
          emitPlayback(true)
        }
      }
    }

    // --------------------------------------------------- shared settings ----

    const SETTINGS = { auto: false, voice: '', rate: 1, maxChars: 1200 }
    let settingsAt = 0
    let settingsPending = null

    /** Cached `/status` read, refreshed on demand. */
    function loadSettings(force) {
      if (!force && Date.now() - settingsAt < 10000) return Promise.resolve(SETTINGS)
      if (settingsPending) return settingsPending
      settingsPending = fetch(ENDPOINT + '/status')
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (data && data.ok) {
            SETTINGS.auto = Boolean(data.auto)
            SETTINGS.voice = data.voice
            SETTINGS.rate = Number(data.rate) || 1
            SETTINGS.maxChars = Number(data.maxChars) || 1200
            settingsAt = Date.now()
          }
          return SETTINGS
        })
        .catch(() => SETTINGS)
        .finally(() => {
          settingsPending = null
        })
      return settingsPending
    }

    /**
     * Text (and message id) of the newest assistant reply.
     *
     * Store first, because a rendered action row only ever holds its own
     * timestamp; the DOM is the fallback for a conversation we cannot read.
     */
    function latestReplyTarget() {
      try {
        const found = latestStoreReply()
        if (found && !isTimestampLike(found.text)) {
          return { text: found.text, messageId: found.messageId || null }
        }
      } catch {
        /* fall through to the DOM */
      }
      try {
        const anchors = document.querySelectorAll('[data-dsh-read-aloud="play"]')
        for (let index = anchors.length - 1; index >= 0; index -= 1) {
          const bounded = domReplyText(anchors[index])
          if (!looksLikeChrome(bounded) && bounded.length < 8000) {
            return {
              text: bounded,
              messageId: anchors[index].getAttribute('data-dsh-message-id') || null,
            }
          }
        }
      } catch {
        /* the flow may be unmounted */
      }
      return { text: '', messageId: null }
    }

    function latestReplyText() {
      return latestReplyTarget().text
    }

    // -------------------------------------------------------------- glyphs --

    function SpeakerIcon(size) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
      h('path', { d: 'M3 6.2h2.2L8.4 3.6v8.8L5.2 9.8H3z' }),
      h('path', { d: 'M10.8 5.6a3.4 3.4 0 0 1 0 4.8' }),
      h('path', { d: 'M12.6 4a5.8 5.8 0 0 1 0 8' }))
    }

    function StopIcon(size) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': 'true',
      }, h('rect', { x: 4.5, y: 4.5, width: 7, height: 7, rx: 1.4, fill: 'currentColor', stroke: 'none' }))
    }

    function PauseIcon(size) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true',
      },
      h('rect', { x: 4.4, y: 3.4, width: 2.6, height: 9.2, rx: 0.8 }),
      h('rect', { x: 9, y: 3.4, width: 2.6, height: 9.2, rx: 0.8 }))
    }

    function PlayIcon(size) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true',
      }, h('path', { d: 'M5 3.3v9.4l7.6-4.7z' }))
    }

    function Spinner(size) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true',
        style: { animation: 'dsh-read-aloud-spin 900ms linear infinite' },
      },
      h('circle', { cx: 8, cy: 8, r: 5.6, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, opacity: 0.25 }),
      h('path', { d: 'M8 2.4a5.6 5.6 0 0 1 5.6 5.6', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }))
    }

    function ensureSpinKeyframes() {
      const id = 'dsh-read-aloud-keyframes'
      if (document.getElementById(id)) return
      const style = document.createElement('style')
      style.id = id
      style.textContent = '@keyframes dsh-read-aloud-spin{to{transform:rotate(360deg)}}'
      document.head.appendChild(style)
    }

    // -------------------------------------------------------- reply button --

    function ReadButton(props) {
      const t = props.t
      const [error, setError] = React.useState('')
      const [dragging, setDragging] = React.useState(null)
      const dragRef = React.useRef(null)
      const buttonRef = React.useRef(null)
      const playback = usePlayback()

      const useChat = typeof props.useChat === 'function'
        ? props.useChat
        : () => undefined
      // One subscription: remember the store and get a cheap change token.
      const snapshotHash = useChat((state) => {
        if (!state || typeof state !== 'object') return 0
        captureDebugState(state)
        rememberStore(state)
        const nodes = storeNodes()
        const last = nodes[nodes.length - 1]
        return nodes.length * 1000000 + (last && typeof last.seq === 'number' ? last.seq : 0)
      })

      // Store read by message id: exact, and unaffected by virtualisation.
      const storeText = React.useMemo(() => {
        try {
          return storeReplyText(props.messageId)
        } catch {
          return ''
        }
      }, [props.messageId, snapshotHash])

      // Total characters as the chunker will see them, for resume bookkeeping.
      const totalChars = React.useMemo(() => {
        let total = 0
        for (const chunk of splitForSpeech(storeText)) total += chunk.length
        return total
      }, [storeText])

      React.useEffect(() => {
        ensureSpinKeyframes()
      }, [])

      // Deliberately no "stop on unmount": the chat virtualises rows, so a
      // long reply's button can unmount while its audio is still playing.

      const mine = playback.active && playback.messageId === props.messageId
      const loading = mine && playback.loading
      const paused = mine && playback.paused
      const playing = mine && playback.playing
      const resumeChars = mine ? 0 : savedResume(props.messageId, totalChars)

      // A drag starts fresh; clear it when this message is no longer playing.
      React.useEffect(() => {
        if (!mine) {
          dragRef.current = null
          setDragging(null)
        }
      }, [mine])

      const commitSlide = () => {
        const value = dragRef.current
        if (value === null || value === undefined) return
        dragRef.current = null
        setDragging(null)
        seekCurrent(value)
      }

      // Releasing the pointer anywhere (even outside the slider) commits.
      React.useEffect(() => {
        if (dragging === null) return
        const up = () => commitSlide()
        window.addEventListener('pointerup', up, true)
        window.addEventListener('touchend', up, true)
        return () => {
          window.removeEventListener('pointerup', up, true)
          window.removeEventListener('touchend', up, true)
        }
      }, [dragging])

      /** Store first (never overshoots); bounded DOM second; never the whole flow. */
      const resolveText = () => {
        const fromStore = storeText || storeReplyText(props.messageId)
        if (fromStore && !isTimestampLike(fromStore)) return { text: fromStore, source: 'store' }
        const bounded = domReplyText(buttonRef.current)
        if (!looksLikeChrome(bounded) && bounded.length < 8000) return { text: bounded, source: 'dom-reply' }
        // Reporting "nothing to read" beats reading the entire conversation.
        return { text: '', source: 'none' }
      }

      const onClick = async () => {
        if (mine) return
        const resolved = resolveText()
        const text = resolved.text
        if (!text) {
          reportClick({
            action: 'reply',
            source: resolved.source,
            chars: 0,
            messageId: props.messageId,
            nodes: describeMessageNodes(props.messageId),
          })
          setError(t('empty'))
          return
        }
        reportClick({
          action: 'reply',
          source: resolved.source,
          chars: text.length,
          head: text.slice(0, 60),
          tail: text.slice(-40),
          messageId: props.messageId,
          nodes: describeMessageNodes(props.messageId),
        })
        setError('')
        try {
          await speak(text, { messageId: props.messageId })
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught))
        }
      }

      const iconButtonStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 22,
        height: 22,
        padding: 0,
        border: 'none',
        borderRadius: 999,
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
      }

      if (mine) {
        const fraction = dragging !== null ? dragging : playback.fraction
        const percent = Math.round(fraction * 100)
        return h('div', {
          'data-dsh-read-aloud': 'player',
          'data-action-ongoing': 'true',
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: 26,
            padding: '0 6px 0 3px',
            borderRadius: 999,
            background: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent)',
            color: 'var(--dsw-alias-brand-primary)',
          },
        },
        h('button', {
          type: 'button',
          title: paused ? t('label.resume') : t('label.pause'),
          'aria-label': paused ? t('label.resume') : t('label.pause'),
          onClick: () => (paused ? resumeCurrent() : pauseCurrent()),
          style: iconButtonStyle,
        }, loading ? Spinner(13) : paused ? PlayIcon(13) : PauseIcon(13)),
        h('input', {
          type: 'range',
          min: 0,
          max: 1000,
          step: 1,
          value: Math.round(fraction * 1000),
          'aria-label': t('label.progress'),
          onChange: (event) => {
            const value = Number(event.target.value) / 1000
            dragRef.current = value
            setDragging(value)
          },
          onPointerUp: commitSlide,
          onMouseUp: commitSlide,
          onKeyUp: commitSlide,
          onBlur: commitSlide,
          style: {
            width: 140,
            flex: '1 1 120px',
            maxWidth: 200,
            height: 14,
            margin: 0,
            accentColor: 'var(--dsw-alias-brand-primary)',
            cursor: 'pointer',
          },
        }),
        h('span', {
          style: { fontSize: 11, minWidth: 30, textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
        }, percent + '%'),
        h('button', {
          type: 'button',
          title: t('label.stop'),
          'aria-label': t('label.stop'),
          onClick: () => stopCurrent(),
          style: iconButtonStyle,
        }, StopIcon(13)))
      }

      const label = resumeChars > 0 ? t('label.continue') : t('label.play')
      const hint = error
        ? `${label} — ${error}`
        : resumeChars > 0
          ? `${label} (${Math.round(resumeChars / Math.max(1, totalChars) * 100)}%)`
          : label

      return h('button', {
        ref: buttonRef,
        type: 'button',
        title: hint,
        'aria-label': hint,
        'aria-pressed': 'false',
        'data-dsh-read-aloud': 'play',
        'data-dsh-message-id': props.messageId || '',
        onClick,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          font: 'inherit',
          fontSize: 12,
          lineHeight: 1,
          height: 26,
          padding: '0 10px 0 8px',
          borderRadius: 999,
          border: 'none',
          cursor: 'pointer',
          background: 'color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent)',
          color: error
            ? 'var(--dsw-alias-state-error-primary)'
            : 'var(--dsw-alias-label-secondary)',
          transition: 'background 120ms ease, color 120ms ease',
        },
      }, SpeakerIcon(13), h('span', null, label))
    }

    // ------------------------------------------------- composer controls ----

    /**
     * One always-visible control in the composer tool row.
     *
     * The per-message button lives in a hover row, which is easy to miss, so the
     * composer carries a permanent「朗读最新回复」that reads the newest reply.
     */
    function LatestButton(props) {
      const t = props.t
      const [error, setError] = React.useState('')
      const playback = usePlayback()

      // The composer is always mounted, so it keeps the store snapshot fresh.
      const useChat = typeof props.useChat === 'function'
        ? props.useChat
        : () => undefined
      useChat((state) => {
        if (!state || typeof state !== 'object') return 0
        rememberStore(state)
        const nodes = storeNodes()
        const last = nodes[nodes.length - 1]
        return nodes.length * 1000000 + (last && typeof last.seq === 'number' ? last.seq : 0)
      })

      React.useEffect(() => {
        ensureSpinKeyframes()
      }, [])

      const active = playback.active
      const busy = active && playback.loading

      const onClick = async () => {
        if (active) {
          stopCurrent()
          return
        }
        const target = latestReplyTarget()
        const text = target.text
        if (!text) {
          reportClick({ action: 'latest', source: 'none', chars: 0 })
          setError(t('empty'))
          return
        }
        reportClick({
          action: 'latest',
          source: 'latest',
          chars: text.length,
          head: text.slice(0, 60),
          tail: text.slice(-40),
        })
        setError('')
        try {
          await speak(text, { messageId: target.messageId || undefined })
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught))
        }
      }

      const label = busy ? t('label.busy') : active ? t('label.stop') : t('label.latest')

      return h('button', {
        type: 'button',
        title: error ? `${label} — ${error}` : label,
        'aria-label': label,
        'aria-pressed': active ? 'true' : 'false',
        'data-dsh-read-aloud': 'play-latest',
        'data-action-ongoing': active ? 'true' : undefined,
        onClick,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 5,
          width: 28,
          height: 28,
          padding: 0,
          border: 'none',
          borderRadius: 8,
          background: active
            ? 'color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent)'
            : 'transparent',
          color: error
            ? 'var(--dsw-alias-state-error-primary)'
            : active
              ? 'var(--dsw-alias-brand-primary)'
              : 'var(--dsw-alias-label-secondary)',
          cursor: busy ? 'progress' : 'pointer',
          transition: 'background 120ms ease, color 120ms ease',
        },
      }, busy ? Spinner(15) : active ? StopIcon(15) : SpeakerIcon(15))
    }

    // -------------------------------------------------------- auto reader ----

    /** Text already spoken (or adopted as baseline) by the auto reader. */
    let autoSeen = null
    const PAGE_LOADED_AT = Date.now()

    /**
     * Invisible tap on a completed Turn: speaks that reply once when the user
     * turned auto-read on. Rendering nothing keeps the turn layout untouched.
     */
    function AutoReader(props) {
      const anchor = React.useRef(null)

      React.useEffect(() => {
        let cancelled = false
        const timers = []

        const attempt = async () => {
          if (cancelled) return
          const settings = await loadSettings()
          if (cancelled || !settings.auto) return
          const own = domReplyText(anchor.current) || domSpeechText(anchor.current)
          const target = latestReplyTarget()
          const text = target.text || own
          if (!text) return
          if (autoSeen === null || Date.now() - PAGE_LOADED_AT < 6000) {
            // First sighting (or a page refresh replaying old turns): adopt
            // silently so opening the app never starts talking.
            autoSeen = text
            return
          }
          if (text === autoSeen) return
          autoSeen = text
          try {
            await speak(text, {
              messageId: target.text ? target.messageId : undefined,
              resume: false,
            })
          } catch {
            /* a failed auto read must stay quiet */
          }
        }

        for (const delay of [600, 1400, 2600]) {
          timers.push(setTimeout(attempt, delay))
        }

        return () => {
          cancelled = true
          for (const timer of timers) clearTimeout(timer)
        }
      }, [props.turn, props.seq])

      return h('span', {
        ref: anchor,
        'data-dsh-read-aloud': 'auto',
        style: { display: 'none' },
        'aria-hidden': 'true',
      })
    }

    // ------------------------------------------------------ settings page --

    function Row(props) {
      return h('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '10px 0',
          borderBottom: '1px solid var(--dsw-alias-border-l1)',
          flexWrap: 'wrap',
        },
      }, props.children)
    }

    function RowLabel(props) {
      return h('span', {
        style: {
          fontSize: 13,
          color: 'var(--dsw-alias-label-secondary)',
          minWidth: 72,
        },
      }, props.children)
    }

    const controlStyle = {
      font: 'inherit',
      fontSize: 13,
      padding: '5px 8px',
      borderRadius: 8,
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
      outline: 'none',
    }

    const buttonStyle = {
      font: 'inherit',
      fontSize: 13,
      padding: '6px 12px',
      borderRadius: 8,
      border: 'none',
      cursor: 'pointer',
      background: 'var(--dsw-alias-brand-primary)',
      color: '#fff',
    }

    const ghostButtonStyle = Object.assign({}, buttonStyle, {
      background: 'color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent)',
      color: 'var(--dsw-alias-label-primary)',
    })

    /*
     * Auto-save queue. Lives outside React so that closing the settings panel
     * mid-edit still flushes the pending change: the panel unmounts on close,
     * and a debounced save owned by a component would be cancelled with it.
     */
    let saveTimer = null
    let savePatch = {}
    let saveListener = null

    /** Queue a settings patch; `delay` coalesces slider drags. */
    function queueSave(patch, delay) {
      savePatch = Object.assign({}, savePatch, patch)
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => { void flushSave() }, delay)
      if (saveListener) saveListener({ state: 'pending' })
    }

    /** Send whatever is queued; safe to call when the queue is empty. */
    async function flushSave() {
      if (saveTimer) {
        clearTimeout(saveTimer)
        saveTimer = null
      }
      const patch = savePatch
      savePatch = {}
      if (!patch || !Object.keys(patch).length) return { ok: true, skipped: true }
      let result
      try {
        const response = await fetch(ENDPOINT + '/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(patch),
        })
        if (!response.ok) throw new Error('HTTP ' + response.status)
        const data = await response.json().catch(() => null)
        if (data && data.ok) {
          SETTINGS.auto = Boolean(data.auto)
          SETTINGS.voice = data.voice
          SETTINGS.rate = Number(data.rate) || 1
          SETTINGS.maxChars = Number(data.maxChars) || 1200
          settingsAt = Date.now()
        }
        result = { ok: true }
      } catch (caught) {
        result = { ok: false, error: caught instanceof Error ? caught.message : String(caught) }
      }
      if (saveListener) saveListener(result)
      return result
    }

    function SettingsPage(props) {
      const t = props.t
      const [status, setStatus] = React.useState(null)
      const [voices, setVoices] = React.useState([])
      const [voice, setVoice] = React.useState('')
      const [rate, setRate] = React.useState(1)
      const [auto, setAuto] = React.useState(false)
      const [phase, setPhase] = React.useState('loading')
      const [notice, setNotice] = React.useState('')

      const load = React.useCallback(async () => {
        setPhase('loading')
        try {
          const response = await fetch(ENDPOINT + '/status')
          const data = response.ok ? await response.json() : null
          if (data && data.ok) {
            setStatus(data)
            setVoice(data.voice)
            setRate(Number(data.rate) || 1)
            setAuto(Boolean(data.auto))
          }
          const voiceResponse = await fetch(ENDPOINT + '/voices')
          if (voiceResponse.ok) {
            const payload = await voiceResponse.json()
            if (payload && Array.isArray(payload.voices)) setVoices(payload.voices)
          }
          setPhase('ready')
        } catch (caught) {
          setPhase('error')
          setNotice(caught instanceof Error ? caught.message : String(caught))
        }
      }, [])

      React.useEffect(() => {
        ensureSpinKeyframes()
        // A reload must show what is actually stored, not the 10 s cache.
        void flushSave().then(() => loadSettings(true)).catch(() => {})
        load()
      }, [load])

      // Report save results, and flush anything still queued when the panel closes.
      React.useEffect(() => {
        saveListener = (result) => {
          if (result && result.state === 'pending') {
            setNotice(t('label.saving'))
            return
          }
          if (result && result.ok) setNotice(t('label.saved'))
          else if (result && result.error) setNotice(t('label.saveFailed') + ': ' + result.error)
        }
        return () => {
          saveListener = null
          void flushSave()
        }
      }, [t])

      /** Change a value locally and persist it right away. */
      const commit = (patch, delay) => {
        queueSave(patch, delay)
      }

      const preview = async () => {
        setPhase('preview')
        setNotice('')
        try {
          // Preview with the speed that is on screen, even mid-drag.
          await flushSave()
          await speak(t('previewText'), {})
        } catch (caught) {
          setNotice(caught instanceof Error ? caught.message : String(caught))
        } finally {
          setPhase('ready')
        }
      }

      const options = voices.length
        ? voices
        : [{ shortName: status ? status.voice : 'zh-CN-XiaoxiaoNeural', name: status ? status.voice : 'zh-CN', tag: '' }]

      const heading = h('div', { style: { marginBottom: 4 } },
        h('div', { style: { fontSize: 15, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, t('section.title')),
        h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginTop: 2 } }, t('section.subtitle')))

      // Keep the select value representable even when the saved voice is missing.
      const known = options.some((item) => item.shortName === voice)

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '4px 0 20px' } },
        heading,

        h(Row, null,
          h(RowLabel, null, t('label.engine')),
          h('span', { style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)' } }, t('label.engineValue'))),

        h(Row, null,
          h(RowLabel, null, t('label.voice')),
          h('select', {
            style: Object.assign({}, controlStyle, { minWidth: 240, maxWidth: 380, flex: '0 1 380px' }),
            value: known ? voice : (options[0] && options[0].shortName) || '',
            onChange: (event) => {
              setVoice(event.target.value)
              commit({ voice: event.target.value }, 0)
            },
          }, options.map((item) => h('option', { key: item.shortName, value: item.shortName },
            item.name + (item.tag ? ' · ' + item.tag : '') + ' — ' + item.shortName))),
          h('button', {
            type: 'button',
            style: ghostButtonStyle,
            onClick: load,
            disabled: phase === 'loading',
          }, t('label.refresh'))),

        h(Row, null,
          h(RowLabel, null, t('label.rate')),
          h('input', {
            type: 'range',
            min: 0.5,
            max: 2,
            step: 0.05,
            value: rate,
            onChange: (event) => {
              const next = Number(event.target.value)
              setRate(next)
              commit({ rate: next }, 300)
            },
            // Releasing the thumb saves immediately instead of waiting out the debounce.
            onPointerUp: () => { void flushSave() },
            onKeyUp: () => { void flushSave() },
            onBlur: () => { void flushSave() },
            style: { flex: '0 1 240px', accentColor: 'var(--dsw-alias-brand-primary)' },
          }),
          h('span', {
            style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)', minWidth: 40 },
          }, rate.toFixed(2))),

        h(Row, null,
          h(RowLabel, null, t('label.auto')),
          h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--dsw-alias-label-primary)', cursor: 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: auto,
              onChange: (event) => {
                const next = event.target.checked
                setAuto(next)
                commit({ auto: next }, 0)
              },
              style: { width: 15, height: 15, accentColor: 'var(--dsw-alias-brand-primary)' },
            }),
            h('span', null, t('hint.auto')))),

        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', paddingTop: 14, flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            style: ghostButtonStyle,
            onClick: preview,
            disabled: phase === 'preview' || phase === 'loading',
          }, phase === 'preview' ? t('label.busy') : t('label.preview')),
          notice
            ? h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, notice)
            : h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, t('label.autosave'))),

        h('p', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', margin: '14px 0 0', lineHeight: '18px' } },
          t('hint.engine')),
        h('p', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', margin: '6px 0 0', lineHeight: '18px' } },
          t('hint.limit') + ' ' + t('hint.rate')))
    }

    // ----------------------------------------------------------- lifecycle --

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        let t = (key) => (typeof FLAT[key] === 'string' ? FLAT[key] : key)

        try {
          ctx.effect(() => ctx.locale.register(NS, FLAT), 'dsh-read-aloud: dictionaries')
          const bound = ctx.locale.bind(NS)
          if (typeof bound === 'function') {
            t = (key) => {
              let value
              try {
                value = bound(key)
              } catch {
                value = undefined
              }
              if (typeof value === 'string' && value && value !== key) return value
              return typeof FLAT[key] === 'string' ? FLAT[key] : key
            }
          }
        } catch {
          /* locale service unavailable: fall back to the built-in Chinese strings */
        }

        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'read-aloud-play',
          order: 20,
          locale: NS,
        }, (props) => h(ReadButton, Object.assign({}, props, { t }))))

        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'read-aloud-latest',
          order: 20,
          locale: NS,
        }, (props) => h(LatestButton, Object.assign({}, props, { t }))))

        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: 'read-aloud-auto',
          order: 30,
          locale: NS,
        }, (props) => h(AutoReader, Object.assign({}, props, { t }))))

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'read-aloud',
          order: 110,
          locale: NS,
          label: () => t('section.title'),
        }, (props) => h(SettingsPage, Object.assign({}, props, { t }))))

        // Keep the per-reply button permanently visible instead of hover-only.
        try {
          if (typeof MutationObserver === 'function' && document.body) {
            ctx.effect(() => {
              const observer = new MutationObserver(() => scheduleReveal(250))
              observer.observe(document.body, { childList: true, subtree: true })
              scheduleReveal(0)
              scheduleReveal(1200)
              return () => {
                observer.disconnect()
                if (revealTimer) {
                  clearTimeout(revealTimer)
                  revealTimer = null
                }
              }
            }, 'dsh-read-aloud: keep the read button visible')
          }
        } catch {
          /* a missing MutationObserver only costs the cosmetic reveal */
        }

        // Diagnostics: `window.__dshReadAloudProbe()` reports live DOM facts.
        try {
          window.__dshReadAloudProbe = () => probeDom('manual')
          setTimeout(() => probeDom('load'), 3000)
          setTimeout(() => probeDom('load2'), 9000)
        } catch {
          /* ignore */
        }
      },
    }
  },
})
