# Engineering health and modularity audit

Scope: the whole repository at `48d1af5` (0.0.6). Method: size/complexity measurement of every
shipped file, seam-by-seam reading of the Host, bridge, server, client module and phone SPA,
test-surface mapping (which frames/methods the checks touch), and a docs/release hygiene pass.
This is a maintainer note, not a public contract.

> **Post-audit status.** The follow-up work landed the Now list and most of the Next list:
> compressed static assets + size budgets, sheet focus trap/inert, refreshed docs, a `node:test`
> unit suite (pairing/auth + HTTP upload), shared `protocol.js` with a server/mock/PROTOCOL parity
> check, SPA ES modules (`lib/*`, `model/*`), an error taxonomy with `?debug=1`, the 30 frame
> handlers moved into `server/frames/*`, the stylesheet split into four cascade-ordered files, and
> `npm run check` / `test:unit` / `check:ui`. CI was intentionally skipped. Still deferred:
> splitting `bridge.js` by domain (highest risk, no user-visible gain yet), splitting `client.js`
> (the DSH module loader expects one factory), `checkJs`/JSDoc expansion, markdown extraction from
> `app.js`, and `<dialog>` migration (the sheets now trap focus and mark the page inert instead).

## Scorecard

| Area | Grade | Basis |
|---|---|---|
| Architecture (plane separation) | B+ | Host/client/SPA split is explicit and honest; `index.js` is a clean 108-line composition root |
| Modularity (within planes) | C | Three monoliths: SPA (11.4k lines), server class (2.6k), bridge (3.1k) |
| Code quality | B- | Readable, heavily commented, no dead functions; mixed style and a few very large functions |
| Type safety | C- | No TypeScript or checkJs; JSDoc concentrated in `bridge.js`, sparse elsewhere |
| Testing | B+ | 22 check scripts, ~645 assertion sites, strong behavioral coverage; thin unit layer |
| CI / tooling | D | No CI, no `npm test`, no linter, no formatter, no type check |
| Security | A- | Tight auth/CSP/CORS/rate limits, scrubbed logs, secrets isolated; sheet focus escapes remain |
| Performance | B- | Excellent SW caching; first-load is 363 KB JS + 92 KB CSS uncompressed |
| Accessibility | C+ | New question/composer work is strong; global sheets lack a focus trap/inert |
| Documentation / onboarding | A- | AGENT + `.agent/` + PROTOCOL + SECURITY are unusually good; `verification.md` is stale |
| Dependency hygiene | A | Zero runtime dependencies; one vendored MIT QR library with its license |
| Release discipline | B | Version invariants enforced by `release-check`; publish is manual, no provenance, no CI |

Overall: **solid product-level rigor in a codebase that is becoming hard to change.** The security,
documentation and test *breadth* are above average for a plugin of this size; the weak axis is
decomposition and automated quality gates.

## Measured shape

| File | Lines | Notes |
|---|---:|---|
| `mobile/app.js` | 11,445 | One IIFE, 441 top-level functions, 117-key state object, 1,141 `S.` refs, 113 listeners |
| `mobile/styles.css` | 4,426 | 595 top-level selectors, 109 custom properties, 29 sections, 14 `!important`, no `@layer` |
| `bridge.js` | 3,056 | One factory, 31 public methods, 107 functions, ~130 JSDoc blocks |
| `mobile/mock-server.js` | 2,742 | Fixture server; mirrors all 30 production frame cases |
| `server.js` | 2,625 | One class, 80 methods, 431-line `handleFrame`, 190-line `handleHttp` |
| `client.js` | 662 | One module factory, inline style object, settings panel + approval dock |
| `push.js` / `auth.js` / `qr.js` / `index.js` | 490 / 264 / 50 / 102 | Focused, well-separated modules |
| Host + SPA + client | ~26,000 | ~34.7k lines including checks, docs, vendor |

SPA function shape is healthier than the file size suggests: average 25 lines, only 13 functions
over 100 lines. The hotspots are `replaceTranscript` (170 lines, ~82 branch tokens),
`normalizeHistoryItem` (115), `buildSessionsSheet` (291), `renderMarkdown` (121) and
`buildMenuSheet` (207). No never-referenced functions were found in the SPA or bridge;
`server.handlePairingRoute` is used by `index.js`.

## Findings

### F1 — The phone SPA is a single 11.4k-line IIFE (high)
Evidence above. Sections are coherent (`State`, `Questions`, `Sheets`, …), but they all share one
closure, one mutable `S`, and `refs`/`el` at a distance. Pure logic (history normalisation,
markdown, question model, formatting) cannot be exercised with `node:test`.
Risk: merge conflicts, regressions in unrelated screens, slow onboarding, no unit-level safety net.
Recommendation: extract leaf, dependency-free modules first — `lib/format.js`, `lib/markdown.js`,
`lib/errors.js`, `model/history.js`, `model/question.js` — then feature views. Native ES modules
keep the no-build rule; the service-worker precache list and `spa-check` must learn the module
list. Do not attempt a big-bang split.

### F2 — `server.js` is a god object with a 431-line frame switch (high)
It owns HTTP routing, WebSocket upgrades, cookies, static serving, uploads, previews, push
endpoints, desktop loopback API, state persistence, heartbeat and broadcast fan-out. `handleFrame`
alone has 30 cases and ~240 branch tokens.
Recommendation: keep `RemoteMobileServer` as the composition/transport facade and move handlers
into modules: `server/http/{static,pairing,push,desktop,upload}.js`,
`server/ws/frames/{session,prompt,queue,approval,question,command}.js` (a `Map<type, handler>`),
`server/state.js` for the atomic state file. This is mechanical and testable against the existing
`server-smoke` suite.

### F3 — `bridge.js` spans too many Host services (medium)
31 methods and 107 functions cover sessions, prompts, queue, approvals, questions, commands,
changes, context, attachments, uploads, models, presets and workspaces. Cohesion is "the Host
adapter", but comprehension and targeted testing suffer.
Recommendation: split by domain (`bridge/sessions.js`, `prompts.js`, `approvals.js`,
`questions.js`, `attachments.js`, `commands.js`) around an injected context that owns services,
logging and pending maps. Keep the public method names stable so `server.js` does not change.

### F4 — The mock is a second protocol implementation (medium)
`mobile/mock-server.js` (2,742 lines) handles exactly the same 30 frame types as `server.js`.
That parity is why the SPA checks are possible, but limits, clamps and fixtures are duplicated and
have already drifted subtly (fork `atSeq` emulation, history paging, upload failure hooks).
Recommendation: extract shared constants/catalog (`protocol/limits.js`, `protocol/frames.js`) that
both import, and add a deterministic parity check that compares the frame sets. Treat the mock as
a fixture, not as protocol documentation.

### F5 — No CI and no package scripts (high, process)
There are 22 `dev/*.mjs` checks and ~645 assertion sites, all run by hand. `package.json` has no
`scripts`; there is no `.github/`. The release gate is human discipline plus `release-check`.
Recommendation: `npm` scripts for syntax, deterministic checks and UI checks; a GitHub Actions
workflow with Node 22/24 for the Host/transport checks and a second job with Chrome for
`question-ui-check`/`composer-ui-check`; live checks stay manual (they mutate a Host). Add
`--provenance` to the publish command when the account allows it.

### F6 — No linter, formatter or type checking (medium)
Style differs between host (no semicolons) and SPA (semicolons); JSDoc coverage is 41/441 in the
SPA, 1/23 in `client.js`, 39/80 methods in `server.js`. `node --check` catches syntax only.
Recommendation: adopt `node --test` first (built in), then a pinned `oxlint`/`oxfmt` via `npx` in
CI without adding runtime dependencies. For the host, a `jsconfig.json` with `checkJs` on the pure
modules (`auth.js`, `qr.js`, `push.js`, `protocol/`) is a low-risk start.

### F7 — Tests are broad but unit-thin, and one HTTP path is uncovered (medium)
All 30 frame cases and 29/31 bridge methods are referenced by checks; question (52) and composer
(50) checks are genuinely end-to-end. Gaps: no unit tests for pure helpers; `POST /api/upload` has
no deterministic coverage (only the live image check); sheet accessibility is untested; voice,
app-lock/WebAuthn and the service-worker update flow are static/manual only.
Recommendation: a `node:test` suite for `normalizeAnswerBatch`, `wireQuestion`, history mapping,
formatting and question-model functions; a fake-bridge upload test; a keyboard/focus assertion for
each sheet.

### F8 — Sheets declare `aria-modal` without trapping focus (medium)
`openSheet` moves focus in, restores it on close and handles Escape, but Tab can leave the sheet
and the background is not `inert`. The lightbox and app-lock dialogs are better.
Recommendation: either migrate sheets to `<dialog>` + `showModal()` (focus trap, Escape, backdrop
for free) or add a small focus loop plus `inert` on the app root while open. Add a Tab-cycle check
to `ui-check`.

### F9 — First load is uncompressed and unbudgeted (medium)
`serveStatic` sends `no-store` and no `content-encoding`; `app.js` is 363 KB and `styles.css`
92 KB. The service worker makes repeat loads cheap, but first load and every shell version bump
pay full price. CSP is strict except `style-src 'unsafe-inline'` (inline style attributes) and a
broad `connect-src ws: wss:`.
Recommendation: gzip text assets with `node:zlib` (zero deps), keep `no-store`; add size budgets to
`release-check` (e.g. app ≤ 400 KB, CSS ≤ 110 KB) so growth is deliberate.

### F10 — Documentation drift (low-medium)
`docs/verification.md` still describes v1 on Harness 0.2.2-rc.1 and `?v=20`; `.agent/architecture.md`
does not mention history paging, per-session drafts, branch-from-message or the live timeline.
Recommendation: refresh both at release time; add a docs checkbox to the release workflow and a
"last verified" line to research notes (`docs/api-notes*.md`).

### F11 — CSS is one flat global namespace (medium-low)
4,426 lines, 595 selectors, 109 tokens, 14 `!important`, no `@layer` and no per-feature files.
Generic class names (`.row`, `.btn`, `.tool`) are global.
Recommendation: introduce `@layer tokens, base, components, utilities` (cheap, no build) and split
by feature when a feature is next touched; avoid CSS-in-JS/build tooling.

### F12 — Manual invariants are well enforced but scattered (low)
Package version lives in six files and the shell version in two more; `release-check` already
fails on drift. That is good, but every release edits eight constants.
Recommendation: derive the Host `VERSION` from `package.json` via an import attribute where
possible; keep the SPA fallback and SW cache version separate (they track *shell* changes, not
package releases).

### F13 — Error handling is resilient but opaque (low-medium)
The Host consistently returns protocol errors and degrades on missing services. In the SPA,
`onServerError` is 91 lines/31 branch tokens and there are ~42 best-effort catch blocks; a few
swallow failures with only a comment.
Recommendation: a `mobile/lib/errors.js` mapping code → message/action, and a debug-only hook
(`?debug=1` or a global flag) that records swallowed errors for field diagnosis without logging
content.

### F14 — `client.js` mixes two surfaces and inline styling (low)
662 lines in one factory: settings page, approval dock, shared inline style object. It works and
is small enough, but the registration module is also the component library.
Recommendation: split the factory body into `client/settings-panel.js` and
`client/approval-dock.js` with a shared `client/styles.js`, still one registration id.

### F15 — Vendored QR library has no provenance note (low)
`vendor/qrcode.js` is 1,802 lines with its license. There is no version/source/update note.
Recommendation: record upstream, version and patch status in `vendor/README` and the release
checklist.

## What is healthy (do not "fix")

- Plane separation and `index.js` wiring; `auth.js` (290 lines) and `push.js` (490 lines) are
  focused, defensive, and covered by vectors/smoke tests.
- Security posture: HMAC cookies, constant-time compares, PIN lockout, loopback/desk-key policy,
  CSP, scrubbed logs, secret isolation. Keep the fail-closed defaults.
- Protocol discipline: `PROTOCOL.md` as the contract, additive frames, `release-check` invariants.
- Test breadth: the behavioral checks catch real regressions (the question-card and composer
  suites each found genuine bugs). Keep them.
- Docs and onboarding: `AGENT.md` + `.agent/` is better than most repositories this size.

## Prioritized roadmap

**Now (low risk, high payoff)**
1. CI + `package.json` scripts (F5).
2. gzip for static text + asset size budgets (F9).
3. Sheet focus trap or `<dialog>` migration + a Tab-cycle test (F8).
4. Refresh `verification.md` and `.agent/architecture.md` (F10).
5. Seed `node:test` with pure functions and add a deterministic upload test (F6/F7).

**Next (contained refactors)**
6. Shared protocol constants/catalog for server + mock, with a parity check (F4).
7. Extract SPA leaf modules (`dom`, `format`, `markdown`, `errors`, history/question models) and
   update the SW precache + `spa-check` (F1).
8. Extract server frame/HTTP handlers into modules behind the existing facade (F2).
9. Error taxonomy module and debug hook (F13).
10. CSS `@layer` adoption (F11).

**Later (only when the pain is real)**
11. Split `bridge.js` by domain (F3).
12. Split `client.js` (F14) and add vendor provenance (F15).
13. JSDoc/`checkJs` expansion (F6).
14. Reassess virtualization only after measuring real transcripts.

## Target module map (no build step)

```
index.js                     composition root
server/
  index.js                   facade: listen, peers, broadcast, state
  http/{static,pairing,push,desktop,upload}.js
  ws/{upgrade,frames/index,frames/*}.js
  state.js
bridge/
  index.js                   facade returned to the server
  sessions.js prompts.js approvals.js questions.js attachments.js commands.js
protocol/
  limits.js frames.js        shared by server and the dev mock
mobile/
  app.js                     transport + state + boot (composition root)
  lib/{dom,format,markdown,errors}.js
  model/{history,question,session}.js
  views/{transcript,question,plan-review,composer}.js
client/
  index.js                   registration only
  settings-panel.js approval-dock.js styles.js
```

Native ES modules preserve the zero-dependency, no-build contract. The service worker must
precache the new module URLs (and `spa-check` must check them).

## Metrics to keep visible

| Metric | Today | Budget |
|---|---:|---|
| `mobile/app.js` | 363 KB | ≤ 400 KB |
| `mobile/styles.css` | 92 KB | ≤ 110 KB |
| Top-level SPA functions | 441 | track, trend down per feature |
| Functions > 100 lines | 13 | ≤ 10 |
| Deterministic checks | 9 | grow with features |
| Live/browser checks | 13 | manual only |
| First-load text (gzip) | ~460 KB raw | ≤ 120 KB compressed |

## Method appendix

Measurements were produced with small Node scripts over the working tree: line counts per file,
top-level function spans by indentation, branch-token counts, `S.`/`refs.`/listener counts, CSS
selector/token/`!important` counts, server/bridge method inventories, frame-case comparison between
`server.js` and `mobile/mock-server.js`, and a search of `dev/*.mjs` for each frame type and bridge
method. No files were modified to produce this audit.
