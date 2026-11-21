# Phone SPA (`mobile/`)

## Files

| File | Role |
|---|---|
| `index.html` | shell, inline SVG sprite, pairing/chat markup, `?v=<n>` asset refs for the module graph |
| `app.js` | ES module composition root: transport, state, screens/sheets, markdown renderer, highlighting, PWA/voice/push/share |
| `lib/constants.js`, `lib/errors.js`, `lib/format.js` | pure helpers (no DOM): SPA constants, error taxonomy/debug hook, formatting |
| `model/question.js`, `model/history.js` | pure wire models: question normalization/drafts/answers, durable history rows |
| `styles/tokens.css`, `styles/base.css`, `styles/components.css`, `styles/overrides.css` | cascade-ordered stylesheets |
| `../protocol.js` | shared wire limits + frame catalog, served as `/protocol.js` and imported by Host/mock/SPA |
| `sw.js` | shell cache (`dsh-remote-v<n>`), navigation fallback, push handlers, diagnostics POST |
| `manifest.webmanifest`, `favicon.svg`, `icons/` | installable PWA |
| `mock-server.js` | dev-only protocol mock (not served by the plugin) |

No framework, no build step, no CDN, no inline scripts (CSP `script-src 'self'`). Inline styles
are allowed. Everything is served by the plugin server, not the DSH web server.

## State and transport

Reconnect is authoritative, not optimistic: the welcome replays pending cards and then sends a
`pending` id snapshot; the SPA drops locally unresolved cards that are absent (resolved while the
socket was down). Socket open re-lists sessions/history/queue/subagents, and while visible a cheap
30 s reconciliation re-lists sessions, pending ids, queue and context. Returning from a frozen page
re-syncs status even when the socket survived, `pageshow`/online force a reconnect, and an idle
session settles any tool that missed its `tool.end` instead of leaving a spinner forever.

- `S` is one global state object (connection, sessions/workspaces, active session, transcript,
  queue, approvals/questions, sheets, push, app lock).
- `sendFrame()` sends JSON over the WS; `onFrame()` dispatches by `type`. Unknown types are
  ignored so newer Hosts can add frames.
- Reconnect uses backoff plus a ping watchdog and visibility-aware fast resume. A hidden page
  reports `client.visibility false` so the Host sends pushes; visible pages do not.
- Pairing: token link (`?t=`) or PIN; cookie auth; unpair from the menu.

## Sheets

All sheets go through `openSheet(kind)` → `buildSheet()` (clears the body then dispatches).
**Never call a sheet builder directly after an async frame** — the body is appended to and a
loading spinner can survive under loaded rows (this was the old "Commands buffering" bug).
Asynchronous handlers rebuild via `buildSheet()`.

Sheets: sessions, new-session, project, model, reasoning-effort, preset, message actions, menu,
attach, rename, queue item/edit, diff, commands, command-input, plus dialogs (question/approval/lock).

## Sessions sheet (v20)

- Grouped by the Host's project workspaces (`workspaces` frame order) with a collapsible header
  (title, root path, count, folder glyph) and an **Ungrouped** section for sessions with
  `workspaceId: null`. Collapsed ids persist in `localStorage["dsh-remote-projects.v1"]`.
- Archived sessions are **hidden by default**; a **Show archived (N)** control reveals them inside
  their project (grayed, tagged); **Hide archived** hides them again. They open read-only with an
  unarchive banner.
- Pinned sessions lead inside a section (stable sort). Search filters rows, forces project bodies
  open and hides empty sections.
- A **Needs you** inbox sits above the list with every unresolved approval/question across sessions;
  tapping a row opens the owning session and flashes the card. Session rows carry a needs badge, and
  **All / Needs you / Running** chips filter the list. The pending count also drives the document
  title and the PWA app badge.
- New-session sheet offers a **Project** chip row (single-select, `No project` first) followed by
  the preset rows; the chosen project is sent as `workspaceId`, which is the only way DSH files a
  new session under a project. Below it a free-text working directory with recent-cwd chips is the
  ungrouped fallback — typing a registered project root re-selects that project automatically
  (`projectIdForPath`).
- The session menu has a **Project / Change project** row (`activeProjectId`) that opens the
  project picker. Pick a project and the phone sends `session.attach`; the Host answers
  `session.attached` plus a `sessions` refresh, and the chat moves out of **Ungrouped** on both
  devices. The picker lists every project; a session can join only the project whose folder is its
  working directory, so the Host may refuse the pick (friendly error toast, no path echoed).

## New session flow

The sheet collects three choices and then creates nothing until the footer **Start session**
button is tapped: **Project** (single-select chips; a chosen project sends `workspaceId` and
locks the directory to the project root), **Working directory** (free text + recent-cwd chips;
only for the ungrouped case, and typing a project root re-selects that project), and
**Agent preset** (tap selects, the deployment default starts selected and keeps its *Default*
tag). Selecting a preset never creates a session — that tap used to be the only way to start,
which is exactly what made the flow unclear. The footer CTA's caption names the preset and
the project ("Standard · no project") and follows the selection live.

Tapping **Start session** keeps the sheet open in a **Creating session** state (spinner,
chosen preset and project) instead of dropping back to chat. The server answers `sessions`
plus `session.opened`; the opened frame closes the sheet and switches the transcript. A
matching `requestId` on an error turns the sheet into a retry state immediately; after 25 s
without confirmation it offers **Check sessions** and **Create another**. Leaving with
**Back to chat** is safe — creation keeps running and the session opens when confirmed.

## Commands sheet (v20)

- Rows show `/name`, description (2-line clamp) and the argument hint on its own line.
- Hinted commands open a **command-input** sheet (hint as placeholder, Run command) and execute
  `commands.execute { line: "/name <args>" }`.
- Un-hinted commands keep the double-tap confirm and execute the bare `/name`.
- A lost list reply times out after 10 s with a retry message (no infinite spinner).
- The sheet only shows what the bridge allows: `/export` and `/permission` never appear.

## Chat, approvals, questions

- **One quiet line per turn, thinking-first.** Each assistant message owns a
  `.turn-activity` disclosure. The heading is the reasoning line (`Thinking · 4s` while it
  streams, `Thought 12s` once settled); the tool work sits on the dim `.turn-sub` line
  (`Used 21 Shell, Edit` — first-seen names, capped at four with `+N` — or
  `Working · Shell — git status` while one runs). A turn with tools but no reasoning promotes
  the summary to the heading. Failures add a separate `.turn-fail` chunk (`· 2 failed`) that
  is the only red part: one failed tool does not turn a whole turn into an error. Tapping the
  line opens `.turn-detail`, which holds the reasoning markdown (`.reasoning-body`) and the
  per-tool cards (`.turn-steps`); the label updates live from `turnToolStats()`. The old
  `<details class="reasoning">` block and its rail are gone — expanding the turn is the single
  way to inspect it.
- **Grouping runs in both directions.** `model/turns.js` (`groupTurns`) is applied by
  `renderTranscript`: DSH records tool events before the assistant row that closes a turn,
  so tools are joined to the assistant row that follows them (or the one they follow, for a
  live stream). Tool runs with no assistant row in the loaded page render as an
  assistant-less turn line. Do not reintroduce the naive "look back for the last assistant"
  walk — that is what rendered a stack of cards for durable history.
- **Settled cards fold.** A resolved question/approval renders a `.card-summary` button
  (`✓ Answered · Staging +1 more`, `✓ Approved · pwsh — npm run build`) and hides the
  original card markup in `.card-body`; tapping toggles `.is-open`. A card answered live
  gets `expanded = true` for that visit; one rebuilt from history starts folded.
- **Message actions are tap-revealed.** `Copy` and the timestamp live in `.msg-foot`, which
  is `display: none` until the message body is tapped (`.is-actions-shown`). Long-press
  still opens the message action sheet.
- The header is a single row — drawer · Activity · title/status · new · overflow. The
  Activity view is a toggle (`#btn-activity`, `aria-pressed`, badge dot) rather than a tab
  row; `setView()` binds both directions.
- The composer meta row (`#composer-meta`) only renders when it says something (upload,
  offline/reconnect, archived, running with Queue/Steer, context warning); an idle "Ready"
  line is hidden. The model/effort chip stays in the session menu.
- **Activity → Subagents** is the native monitor for child sessions: running/idle rows with elapsed
time, mode (continuable/one-shot/external) and a read-only transcript sheet. It uses the
cold-safe Host catalog plus summary fallback; live status arrives as `subagents.changed` and a
running detail polls its transcript. Transcripts come from `sessionQuery.observeSession` (the
generic session route rejects subagents) with inherited seed events skipped; external tasks have
no local transcript and render as disabled rows. Prompting/stopping a child stays on the
parent/desktop.
- Manifest **shortcuts** open a new session or the needs-you inbox. A captured install prompt
  appears in the menu; **Get started** is a pairing/install/alerts checklist.
- **Offline transcript is intentionally not stored** (no plaintext conversation in localStorage);
  the PWA caches only the shell. Plan-review questions are the only plan surface the Host exposes;
  there are no subagent/background-job frames to render yet.
- **Devices** lists paired phones (current/role/last seen) and lets this phone rename itself;
  approval roles and revoking other devices stay desktop-only. Session actions add **Share
  transcript** and **Copy session link** (`/?session=<id>`).
- Notification preferences are per device and enforced **on the Host**, so they work with the
  page closed: mute (test pushes still arrive), decisions-only, and quiet hours with the phone's
  UTC offset. Test pushes bypass every preference. Store: `push-policy.js` + `/api/push/prefs`.
- Composer drafts are per session (text only, memory only): switching sessions clears the box,
  switching back restores that session's text; a successful send deletes it.
- Typing `/` opens an inline command palette (arrow keys/Tab/Enter, Escape closes) fed by the
  session's `commands.list`; a hint opens the argument sheet, otherwise the command runs.
- A user message's action sheet offers **Edit in composer**: it loads the text for changes (the
  original row stays; sending adds a new message). Attachments already support camera/photos/files
  and queued messages can be edited, steered or removed. Attachments stay
  session-bound and are cleared on switch because uploads are tied to the active session.
- A prompt whose websocket write fails, or that the Host rejects (the server echoes the frame's
  `requestId` on `error`), stays in the transcript as a failed bubble with **Retry** / **Discard**
  instead of being dropped or restored into the composer.
- Files can be attached from the picker, pasted from the clipboard, or dropped onto the composer
  (desktop browsers); the composer box highlights while a file drag is over it.
- Long sessions page: the initial open loads the newest 50 events and a **Load earlier messages**
  control asks for a larger tail (up to 500) while keeping the reading position. The wire has no
  cursor, so this re-reads the tail rather than older pages.
- Message actions (long-press / right-click) include **Branch from here** for durable rows: the
  phone sends `session.fork { atSeq }` and opens the copy, which is the closest equivalent to the
  reference client's answer branching.
- Streaming deltas are buffered until the next animation frame; the markdown re-parse on top of
  that is limited to once per measured cost window (capped at 500 ms) so long code blocks do not
  block every frame, while the final answer always renders unthrottled. See
  `paintLiveMarkdown`/`markdown-throttle` in `mobile/app.js`.
- The turn disclosure is a live timeline step: a pulsing dot, `Thinking · Ns` with a one-second
  clock, then `Working · tool` plus the command while a tool runs, then `Used N tool, tool`.
  The reasoning markdown and the tool cards live inside the folded detail, so the answer keeps
  the screen; a tap opens them and a second tap folds them back.
  Running tool cards shimmer their `Running` label and show a one-second elapsed timer; the
  finished card switches to the Host's duration. The per-second tick only runs while the session
  runs.
- The transcript follows the bottom while pinned: a `ResizeObserver` on the content and the
  scroller re-sticks after image/tool-card growth or a keyboard resize, and only an upward user
  scroll releases the follow state.
- `--app-h` tracks `visualViewport.height` only while an editable is focused; it falls back to
  `100dvh` otherwise and ignores pinch zoom. This keeps the composer above the keyboard without
  shrinking the app when Safari reports a stale height after blur.
- Failed attachments keep their chip and offer a retry that re-queues the same file
  (`retryAttachment`).
- Approval cards show bounded, secret-scrubbed context (`argsPreview`, `argsKind`, `detail.path`).
- Question cards mirror the desktop composer's flow (see below), not a stacked form.
- Cross-session pending interactions appear in a notice bar with an **Open** action and in the
  sessions inbox; a card only renders in its owning session.
- Returning after 15+ seconds away with activity shows a **While you were away** bar (approvals,
  questions, finished turns, errors) with a Review sheet that jumps to the needs-you inbox.
- The header context ring is tappable: it opens a context sheet with used/window, basis, remaining
  tokens, **Compact now** (when the command exists), **Fork from here** and **Copy usage report**.
  Crossing 85% warns once per session; the composer footer no longer carries a meter.
- When **App lock** is on, approvals and answers also require a biometric check within the last
  2 minutes (decision lock). Reading and scrolling stay free; the overlay explains that the tap is
  being verified. A view-only device can read but its approval controls stay disabled.
- Queue strip supports edit/remove/steer and Queue vs Steer for the next send.

Ideas from the reference chat client, and what was intentionally not adopted, are recorded in
`docs/reference-chat-demo.md`.

## Question card (parity with the desktop composer)

`ask_user_question` renders one question at a time with a footer pager (`‹ 1 / 2 ›`), matching
`QuestionComposer.tsx` in the shipped desktop UI:

- Single-select options carry their 1-based number; multi-select options are checkboxes.
- A trailing `(recommended)` / `（推荐）` suffix is stripped from the label, shown as a
  **Recommended** badge, and preselected as the draft (first option for single-select, all for
  multi-select), so the batch can be submitted without touching it.
- Single-select picks advance to the next question; `Next` / `Submit` labels follow the position.
  Unlike the desktop card, the advance button is **not disabled** for an unanswered question:
  clicking it is how the inline "select an option or enter a custom answer" error is reached, so
  keyboard and screen-reader users are never stuck on a dead control.
- The free-text row is an option-shaped row with an edit glyph (single) or checkbox (multi),
  an auto-growing `<textarea>` (Enter continues, Shift+Enter breaks a line), placeholder
  "Type your answer". Growth uses `field-sizing: content` where supported and a
  `scrollHeight` fallback otherwise. Enter-to-continue prevents the default action *before*
  checking `isComposing`/`keyCode 229`, so IME confirmation never inserts a stray newline.
  Typing on a single-select clears the picked option; picking an option clears the text.
  Answer encoding is the protocol rule: single-select custom sends `selected: []`,
  multi-select custom supplements `selected`.
- `Skip` skips only the shown question (wire item `{ id, selected: [] }`), keeping the other
  drafts; on the last question it submits. Submitting validates the whole batch, jumps to the
  first unanswered/unskipped question and renders the desktop's inline error.
- The close control dismisses the request (`question.cancel`) instead of sending a blank batch.
- `detail` is rendered as markdown; plan-review intent (`intent.kind === "plan-review"`) renders a
  plan decision card (Approve / Request changes) instead of an option list, and an `approval`
  intent never shows free text.
- Settled cards keep the compact per-question answer summary (the desktop replays a paged
  read-only composer); a timed question that continues stays answerable through its `callId`.

### Question card accessibility

- The option group is a named `role="radiogroup"` / `role="group"` with native radios and
  checkboxes kept in the accessibility tree (visually hidden, never replaced).
- `aria-invalid` / `aria-describedby` on the group and the answer field follow the visible
  feedback, and the message id is only referenced while it is shown.
- Validation errors are announced once through a single polite page live region
  (`#sr-announcer`), not by making each rebuilt feedback node a live region; the first control of
  the failing question receives focus so its label and error are read together.
- Step changes (auto-advance, pager, Next, Skip) move focus to the new question heading
  (`tabindex="-1"`), and the chat scroller reserves `scroll-padding-block-end` so a focused answer
  stays above the on-screen keyboard.

Deliberate phone differences: the card lives in the transcript instead of taking over the
composer, there is no minimize control, and timed countdown / "Take time" is not transported to
the phone (the bridge only reports the `continued` outcome), so a timed card shows no countdown.


## Versioning / caching

There are two different numbers:

- **Product version** (`0.0.1`) lives in the six places enforced by `release-check`. It only
  changes for a deliberate major release.
- **Shell revision** is a content hash derived by `server.js` at listener start. Source files use
  `?v=1` and `dsh-remote-v1` as placeholders; the server rewrites `index.html`, module imports and
  `sw.js` (cache name + PRECACHE URLs) to the hash. Minor edits therefore refresh phones without
  any manual bump, and an installed service worker cannot mix old modules with a new `app.js`.

The page reloads at most once when a new SW activates; after a deploy the phone may need one
refresh (or close/reopen) to pick up the new shell.

## Screenshots / README images

`docs/screenshots/` is generated by `dev/capture-screenshots.mjs` from the mock server at
390×844 @2x: pairing, sessions grouped by project, chat, commands. The README references them via
raw GitHub URLs so they render on both GitHub and npm; `package.json` includes the PNGs.
Never publish screenshots of a live Host (they would contain real session titles/paths).

## SPA checks

- `dev/spa-check.mjs`: undefined helper calls, cached DOM ids present in `index.html`, version refs
  coherent.
- `dev/ui-check.mjs`: live headless-Chrome assertions for grouping/archived/commands and zero
  console errors.
- `dev/layout-probe.mjs`: no horizontal overflow at 320/360/390/412; header title and footer
  header context ring centred around the menu button (`titleCenterOffset` ≈ 0).
