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
| Thinking/tool timeline presentation: a live active state, elapsed time and a folded summary | `components/messages/ReplyArea.tsx`, `view.ts` (`getAreaTitle`, `getTotalThinkingSeconds`), `ReplyArea.module.css` | `reasoningLabel`/`refreshReasoningHeader` in `mobile/app.js`: pulsing dot, shimmering `Thinking · Ns` clock, `Thought for N seconds`; the block opens while reasoning is active and folds when the answer starts. Tool cards are nested as steps inside that block, and running tools add a shimmer plus a live elapsed timer until the Host duration arrives. Covered by `dev/composer-ui-check.mjs` |
| Per-session composer drafts, cleared on send | `services/chat/drafts.ts` (`Map<sessionId, Draft>`) | `S.drafts` + `rememberComposerDraft`/`restoreComposerDraft`: text only and memory only; attachments stay session-bound because uploads are tied to the active session. Covered by `dev/composer-ui-check.mjs` |
| Branching an answer from a message | `components/messages/BranchSwitcher.tsx`, `services/chat/branches.ts` | DSH cannot version answers in place, so the message sheet offers **Branch from here** and sends `session.fork { atSeq }` for durable `seq:<n>` rows; the fork opens as a new session. Covered by `dev/composer-ui-check.mjs` and `dev/server-smoke.mjs` |
| Failed work keeps an inline retry instead of disappearing (upload errors in the demo) | `services/chat/drafts.ts`, `ChatInput.tsx`, `services/chat/describe.ts` | Generalised to prompts: a websocket write failure or a Host `error` carrying the frame's `requestId` marks the optimistic bubble failed with **Retry** / **Discard**; attachment chips already had retry. Covered by `dev/composer-ui-check.mjs` |
| Paste/drop files into the composer | `ChatInput.tsx` (`onPaste`, `DragMask`) | `onComposerPaste` + `bindComposerDrop` in `mobile/app.js`; composer highlights while dragging. Covered by `dev/composer-ui-check.mjs` |
| Read the whole conversation, not just the newest page | full history from IndexedDB | `history.load` now accepts up to 500 and reports best-effort `hasMore`; the transcript renders **Load earlier messages** and preserves the reading position. Covered by `dev/composer-ui-check.mjs` with `RM_LONG_HISTORY=1` |

## Considered, not adopted

- **Edit / regenerate / continue.** Branching is covered by forks, but the Host has no in-place
  edit, regenerate or continue call, so these stay unavailable rather than being simulated badly.
- **Read aloud.** Deliberately dropped on product grounds; the demo's full read-aloud service is
  much larger than a play/stop toggle and was not requested.
- **Chinese/English UI.** Deliberately deferred; the phone shell stays English.
- **Search citations, math (KaTeX), Mermaid, Prism language packs.** These pull dependencies and
  parsing weight against the plugin's zero-dependency budget; the Host already renders a richer
  transcript on the desktop.
- **IndexedDB history, SSE transport.** The Host is the source of truth and the wire is WebSocket;
  caching transcripts on the phone would add a second copy of conversation data at rest.

## Guardrails

The demo is MIT-licensed, but this is a different architecture (React vs plain DOM, server stream vs
SSE). Only the interaction patterns above were reused; no demo code was copied.
