# Changelog

## 0.2.0

- Add a per-reply **seekable progress bar** with pause/resume and stop.
- Add **resume positions**: stop, pause, page reload or app restart and click
  「继续朗读」 to carry on from the same character; completed replies reset.
- Split long replies into ~300-character chunks at sentence boundaries and
  prefetch the next chunk, so the whole reply is read without cutting off.
- Rewrite text lookup: read each reply by durable `messageId` and its turn from
  the chat store (skipping reasoning, tool calls/results and code), with a
  bounded DOM fallback; never read timestamps or the whole conversation.
- Keep the per-reply action row visible and use `data-action-ongoing` while
  reading; remove stop-on-unmount so virtualised rows do not silence playback.
- Auto-save settings on change (voice, rate, auto-read toggle); fix settings
  reverting after closing the panel.
- Retry transient Edge TTS drops (up to 3 attempts) on the host.
- Bundle a small Edge Read Aloud client (`lib/edge-tts.mjs`) so the only
  dependency is `ws` (no install scripts); install no longer needs build-script
  approval and there is no `msedge-tts` dependency.
- Support the latest DeepSeekRuntime plugin manifest conventions
  (`icon`, `./package.json` export, plugin card metadata).

## 0.1.0

- Initial private version: per-reply read-aloud button and composer "read
  latest reply" button, Edge TTS synthesis with voice/rate settings, optional
  auto-read of new replies.
