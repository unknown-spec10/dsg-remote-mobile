# Reference: `deepseek-ai/chat-demo`

Notes from reading <https://github.com/deepseek-ai/chat-demo> (commit `5d5dd75`, 2026-11-13) for
ideas the phone SPA can use. The demo is a React 18 + zustand + rspack *static* DeepSeek chat
client: IndexedDB history, SSE streaming, markdown AST (GFM, math, Mermaid), message branches,
read-aloud, per-session drafts and search citations. It has no Host and no remote-control surface,
so nothing here maps one-to-one; only the interaction ideas were reused, re-implemented in the
phone's zero-dependency DOM code.

## Adopted

| Demo idea | Where it lives in the demo | Phone implementation |
|---|---|---|
| Render markdown on a measured-cost throttle instead of every frame: time the render, wait `cost × 2` (capped) before the next one, merge all intermediate text | `components/markdown/useThrottleMarkdownRender.ts`, `Markdown.tsx` | `paintLiveMarkdown` in `mobile/app.js`: rAF still paints the newest text; the markdown re-parse is limited to once per cost window, capped at 500 ms, and the final render always runs in `finalizeLive` |
| Sticky-follow the bottom with a `ResizeObserver` on both the content and the scroller, and release the follow state only on an upward user scroll | `components/messages/MessageList.tsx` | `bindScroll` observes `#chat-scroll` and `#messages`; `onChatScroll` compares against the previous `scrollTop` so a reflow cannot silently unpin the reader |
| Mobile viewport: track `visualViewport`, ignore pinch zoom, reset to the CSS height on blur, recalibrate a frame later for Safari | `app/viewport.ts` (`useMobileViewport`) | `syncViewportHeight`: `--app-h` follows `visualViewport.height` only while an editable is focused, is removed otherwise (falls back to `100dvh`), and skips `scale !== 1` |
| Keep a failed attachment in place with an inline retry that re-queues the same file | `services/chat/drafts.ts` (`retryDraftAttachment`), `ChatInput.tsx` | `retryAttachment` in `mobile/app.js` plus the retry chip in `renderAttachments`; covered by `dev/composer-ui-check.mjs` (mock `RM_UPLOAD_FAIL_FIRST=1`) |
| Thinking/tool timeline presentation: a live active state, elapsed time and a folded summary | `components/messages/ReplyArea.tsx`, `view.ts` (`getAreaTitle`, `getTotalThinkingSeconds`), `ReplyArea.module.css` | `reasoningLabel`/`refreshReasoningHeader` in `mobile/app.js`: pulsing dot, shimmering `Thinking · Ns` clock, `Thought for N seconds` after the answer starts, automatic fold that respects a manual toggle; running tool cards add a shimmer plus a live elapsed timer until the Host duration arrives. Covered by `dev/composer-ui-check.mjs` |

## Considered, not adopted

- **Message branches / edit / regenerate / continue.** The demo owns generation and history; the
  Host owns both here, and the bridge exposes no rewind/regenerate call. Revisit only if the Host
  API grows one.
- **Per-session composer drafts.** The demo keeps `Map<sessionId, {text, attachments}>` and clears
  it after a send. Text-only drafts would be a small win, but our attachments are uploaded against
  the *active session* (`x-dsh-session`), so restoring a draft across sessions would need
  session-scoped upload tasks first. Backlog.
- **Read aloud.** The demo has a full read-aloud service (sentence highlighting, seek, stop on
  send). A small `speechSynthesis` toggle on assistant messages would be dependency-free and
  useful on a phone; not implemented yet.
- **Search citations, math (KaTeX), Mermaid, Prism language packs.** These pull dependencies and
  parsing weight against the plugin's zero-dependency budget; the Host already renders a richer
  transcript on the desktop.
- **IndexedDB history, SSE transport, i18n.** The Host is the source of truth, the wire is
  WebSocket, and the phone shell is English only; each is a separate project.

## Guardrails

The demo is MIT-licensed, but this is a different architecture (React vs plain DOM, server stream vs
SSE). Only the interaction patterns above were reused; no demo code was copied.
