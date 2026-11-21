// Composer check (no Host needed): drives the bundled mock SPA in headless
// Chrome and asserts the phone composer behaviours taken from the reference
// chat client — failed upload shows an inline retry that re-queues the same
// file, a sent attachment renders on the optimistic message, and the chat
// follows the bottom until the reader scrolls up.
// Run: node dev/composer-ui-check.mjs   (Chrome path via CHROME_PATH, ports via
// MOCK_PORT/CDP_PORT; RM_UPLOAD_FAIL_FIRST makes the mock fail the first upload).
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const MOCK = join(ROOT, 'mobile', 'mock-server.js')
const PIN = '1234'
const MOCK_PORT = Number(process.env.MOCK_PORT || 3506)
const CDP_PORT = Number(process.env.CDP_PORT || 9352)
const BASE = `http://127.0.0.1:${MOCK_PORT}`
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let checks = 0
const failures = []
function check(name, actual, expected) {
  checks += 1
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} = ${JSON.stringify(actual)}`)
}

function launchChrome() {
  const profile = mkdtempSync(join(tmpdir(), 'rm-composer-probe-'))
  return spawn(CHROME, [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-scrollbars',
    'about:blank',
  ], { stdio: 'ignore' })
}

async function waitForHttp(url) {
  for (let i = 0; i < 120; i += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {
      /* not up yet */
    }
    await sleep(250)
  }
  throw new Error(`mock server never came up at ${url}`)
}

async function connect() {
  let version = null
  for (let i = 0; i < 80; i += 1) {
    try {
      version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json()
      break
    } catch {
      await sleep(250)
    }
  }
  if (!version) throw new Error('headless Chrome did not expose a debugging endpoint')
  const ws = new WebSocket(version.webSocketDebuggerUrl)
  const pending = new Map()
  let nextId = 0
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else resolve(message.result)
    }
  })
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
  return { ws, send }
}

const chrome = launchChrome()
const mock = spawn(process.execPath, [MOCK], {
  env: {
    ...process.env,
    PORT: String(MOCK_PORT),
    HOST: '127.0.0.1',
    RM_PIN: PIN,
    RM_UPLOAD_FAIL_FIRST: '1',
    RM_LONG_HISTORY: '1',
  },
  stdio: 'ignore',
})

try {
  await waitForHttp(`${BASE}/api/state`)
  const { send } = await connect()
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  await send('Page.enable', {}, sessionId)
  await send('Runtime.enable', {}, sessionId)
  await send('Network.enable', {}, sessionId)
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844,
  }, sessionId)

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed')
    return result.result.value
  }
  const SHOTS = process.env.RM_SHOTS ? mkdtempSync(join(tmpdir(), 'rm-composer-shots-')) : ''
  const shot = async (name) => {
    if (!SHOTS) return
    const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId)
    writeFileSync(join(SHOTS, name), Buffer.from(image.data, 'base64'))
    console.log('wrote ' + join(SHOTS, name))
  }

  const waitForExpression = async (expression, timeoutMs = 30000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return
      await sleep(200)
    }
    throw new Error(`timed out waiting for: ${expression}`)
  }

  const paired = await fetch(`${BASE}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin: PIN }),
  })
  if (!paired.ok) throw new Error(`mock pair failed: ${paired.status}`)
  const cookieValue = (paired.headers.get('set-cookie') ?? '').split(';')[0].split('=').slice(1).join('=')
  await send('Network.setCookie', {
    name: 'rm_session', value: cookieValue, domain: '127.0.0.1', path: '/', httpOnly: true,
  }, sessionId)
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, sessionId)
  await send('Page.navigate', { url: `${BASE}/` }, sessionId)
  await waitForExpression("document.getElementById('composer-input') && document.getElementById('pairing').hidden")
  await sleep(600)

  // --- Durable history folds a turn's tools into its assistant row ----------
  // The Host records tool rows before the assistant row that closes the turn;
  // they must not render as a stack of top-level cards.
  const foldedHistory = await evaluate(`(() => {
    const topLevel = document.querySelectorAll('#messages > .tool').length;
    const cards = [...document.querySelectorAll('.msg-assistant .tool')];
    const host = cards.length ? cards[cards.length - 1].closest('.msg-assistant') : null;
    const label = host ? host.querySelector('.turn-label') : null;
    return {
      topLevel,
      folded: !!host,
      label: label ? label.textContent : '',
      detailHidden: host ? host.querySelector('.turn-detail').hidden : null,
      failHidden: host ? host.querySelector('.turn-fail')?.hidden : null,
      hostKind: host && host.__rmItem ? host.__rmItem.kind : null,
    };
  })()`)
  check('no tool card renders at the top level', foldedHistory.topLevel, 0)
  check('tools-first history folds into one turn', foldedHistory.folded, true)
  check('the folded turn counts its tools', foldedHistory.label, 'Used 3 pwsh, read')
  check('the folded turn hides the failure suffix', foldedHistory.failHidden, true)
  check('the folded turn starts collapsed', foldedHistory.detailHidden, true)
  check('the fold belongs to the closing assistant row', foldedHistory.hostKind, 'assistant')

  // --- Context usage is a ring around the header menu button ----------------
  await waitForExpression("document.getElementById('menu-ring')?.classList.contains('is-visible')", 15000)
  const contextUi = await evaluate(`(() => {
    const ring = document.getElementById('menu-ring');
    const button = document.getElementById('btn-menu');
    return {
      ringVisible: !!ring && ring.classList.contains('is-visible'),
      hasMeter: !!document.getElementById('context-meter'),
      describedBy: button ? button.getAttribute('aria-describedby') : null,
      title: button ? button.getAttribute('title') : '',
      offset: document.getElementById('menu-ring-fill')?.style.strokeDashoffset ?? '',
    };
  })()`)
  check('context ring is visible around the menu button', contextUi.ringVisible, true)
  check('the old composer context meter is gone', contextUi.hasMeter, false)
  check('the menu button describes context', contextUi.describedBy, 'menu-context-label')
  check('the menu title carries the context reading', /^Context .+ \/ .+ · \d+%$/.test(contextUi.title), true)
  check('the ring arc has a progress offset', Number(contextUi.offset) >= 0 && Number(contextUi.offset) <= 1, true)

  // --- The ring opens an actionable context sheet ---------------------------
  await evaluate("document.getElementById('menu-ring').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))")
  await waitForExpression("!document.getElementById('sheet').hidden && document.getElementById('sheet-title').textContent === 'Context'", 5000)
  const contextSheet = await evaluate(`(() => {
    const hero = document.querySelector('.context-hero');
    return {
      hero: !!hero,
      value: hero ? hero.querySelector('.context-hero-value')?.textContent : '',
      sub: hero ? hero.querySelector('.context-hero-sub')?.textContent : '',
      actions: [...document.querySelectorAll('.sheet-body .row-title')].map((node) => node.textContent),
    };
  })()`)
  check('the context ring opens a context sheet', contextSheet.hero, true)
  check('the context sheet shows the percentage', /^\d+%$/.test(contextSheet.value), true)
  check('the context sheet shows used / window', /tokens$/.test(contextSheet.sub), true)
  check('the context sheet offers compact', contextSheet.actions.includes('Compact now'), true)
  check('the context sheet offers a fork', contextSheet.actions.includes('Fork from here'), true)
  await evaluate("document.getElementById('sheet').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))")
  await waitForExpression("document.getElementById('sheet').hidden", 5000)

  // --- Long history: older messages can be paged in without losing place ----
  const historyBefore = await evaluate(`(() => {
    const messages = [...document.querySelectorAll('.msg')];
    const first = messages[0];
    return {
      button: !!document.getElementById('history-more'),
      count: messages.length,
      anchorId: first && first.__rmItem ? first.__rmItem.id : null,
      anchorTop: first ? first.getBoundingClientRect().top : null,
    };
  })()`)
  check('long history offers older messages', historyBefore.button, true)
  await evaluate("document.getElementById('history-more').click()")
  await waitForExpression(`document.querySelectorAll('.msg').length > ${historyBefore.count}`, 15000)
  await sleep(300)
  const historyAfter = await evaluate(`(() => {
    const messages = [...document.querySelectorAll('.msg')];
    const anchor = messages.find((node) => node.__rmItem && node.__rmItem.id === ${JSON.stringify(historyBefore.anchorId)});
    return {
      count: messages.length,
      anchorTop: anchor ? anchor.getBoundingClientRect().top : null,
      button: !!document.getElementById('history-more'),
    };
  })()`)
  check('loading earlier adds messages', historyAfter.count > historyBefore.count, true)
  check(
    'loading earlier keeps the reading position',
    Math.abs(historyAfter.anchorTop - historyBefore.anchorTop) <= 4,
    true
  )
  check('the button hides once history is exhausted', historyAfter.button, false)

  // --- Sheets are modal: inert page, trapped Tab, restored focus -------------
  await evaluate(`(() => {
    const opener = document.getElementById('btn-sessions');
    opener.focus();
    opener.click();
  })()`)
  await waitForExpression("!document.getElementById('sheet').hidden", 5000)
  const modal = await evaluate(`(() => {
    const nodes = [...document.querySelectorAll('#sheet button:not([disabled]), #sheet [href], #sheet input:not([disabled]), #sheet [tabindex]:not([tabindex="-1"])')]
      .filter((node) => node.getClientRects().length > 0);
    return {
      inert: document.getElementById('app').hasAttribute('inert'),
      focusables: nodes.length,
    };
  })()`)
  check('a sheet marks the page inert', modal.inert, true)
  check('a sheet has focusable controls', modal.focusables > 0, true)

  const trapped = await evaluate(`(() => {
    const nodes = [...document.querySelectorAll('#sheet button:not([disabled]), #sheet [href], #sheet input:not([disabled]), #sheet [tabindex]:not([tabindex="-1"])')]
      .filter((node) => node.getClientRects().length > 0);
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    last.focus();
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const forward = document.activeElement === first;
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    const backward = document.activeElement === last;
    return { forward, backward };
  })()`)
  check('Tab wraps to the first sheet control', trapped.forward, true)
  check('Shift+Tab wraps to the last sheet control', trapped.backward, true)

  await evaluate(`document.getElementById('sheet').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
  await waitForExpression("document.getElementById('sheet').hidden", 5000)
  const sheetClosed = await evaluate(`({
    inert: document.getElementById('app').hasAttribute('inert'),
    focusRestored: document.activeElement === document.getElementById('btn-sessions'),
  })`)
  check('closing the sheet releases inert', sheetClosed.inert, false)
  check('closing the sheet restores focus to the opener', sheetClosed.focusRestored, true)

  // --- Subagents live in Activity with a read-only transcript ----------------
  await evaluate("document.getElementById('btn-activity').click()")
  await waitForExpression("!document.getElementById('subagents-panel').hidden && !!document.querySelector('.subagent-row')", 10000)
  const subagentsUi = await evaluate(`(() => {
    const panel = document.getElementById('subagents-panel');
    const rows = [...panel.querySelectorAll('.subagent-row')];
    return {
      heading: panel.querySelector('.subagents-title')?.textContent,
      meta: panel.querySelector('.subagents-meta')?.textContent,
      rows: rows.length,
      running: panel.querySelectorAll('.subagent-row.is-running').length,
      statuses: rows.map((row) => row.querySelector('.subagent-status')?.textContent),
      first: rows[0]?.querySelector('.subagent-name')?.textContent,
    };
  })()`)
  check('Activity has a subagents section', subagentsUi.heading, 'Subagents')
  check('the section lists child sessions', subagentsUi.rows, 3)
  check('a running child is marked', subagentsUi.running, 1)
  check('idle and running states are visible', subagentsUi.statuses.join(','), 'Running,Idle,External')
  const externalRow = await evaluate(`(() => {
    const row = document.querySelector('.subagent-row.is-external');
    return {
      present: !!row,
      disabled: row?.getAttribute('aria-disabled') === 'true',
      chevron: !!row?.querySelector('.subagent-chevron'),
    };
  })()`)
  check('external subagents are visibly read-only', externalRow.present && externalRow.disabled, true)
  check('external subagents have no open affordance', externalRow.chevron, false)
  await evaluate("document.querySelector('.subagent-row').click()")
  await waitForExpression("document.getElementById('sheet-title').textContent === 'Research the workspace API'", 5000)
  const subagentSheet = await evaluate(`(() => {
    const body = document.getElementById('sheet-body');
    return {
      subtitle: document.getElementById('sheet-sub')?.textContent,
      note: /Read-only view/.test(body.textContent),
      messages: body.querySelectorAll('.subagent-msg').length,
      tools: body.querySelectorAll('.subagent-tool').length,
      transcript: body.textContent.includes('workspace registry'),
    };
  })()`)
  check('the subagent sheet shows status and mode', /Continuable · Running/.test(subagentSheet.subtitle), true)
  check('the subagent sheet explains it is read-only', subagentSheet.note, true)
  check('the transcript renders messages', subagentSheet.messages >= 2, true)
  check('the transcript renders tool rows', subagentSheet.tools >= 1, true)
  check('the transcript carries child content', subagentSheet.transcript, true)
  await evaluate("document.getElementById('sheet').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))")
  await waitForExpression("document.getElementById('sheet').hidden", 5000)
  await evaluate("document.getElementById('btn-activity').click()")

  // --- Needs-you inbox, attention badges and session filters ----------------
  await evaluate(`(() => {
    const input = document.getElementById('composer-input');
    input.value = 'cross-session fixture';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btn-send').click();
  })()`)
  await waitForExpression("Number(document.documentElement.getAttribute('data-needs-you')) >= 2", 20000)
  const needsMeta = await evaluate(`({
    count: Number(document.documentElement.getAttribute('data-needs-you')) || 0,
    title: document.title,
  })`)
  check('pending decisions across sessions are counted', needsMeta.count >= 2, true)
  check('the document title carries the pending count', /^\(\d+\) /.test(needsMeta.title), true)

  await evaluate("document.getElementById('btn-sessions').focus(); document.getElementById('btn-sessions').click()")
  await waitForExpression("!document.getElementById('sheet').hidden", 5000)
  const inbox = await evaluate(`(() => {
    const section = document.querySelector('.needs-section');
    const rows = section ? [...section.querySelectorAll('.row')] : [];
    const chips = [...document.querySelectorAll('.filter-chip')].map((chip) => chip.textContent.trim());
    return {
      hasSection: !!section,
      rows: rows.length,
      chips,
      needsRows: document.querySelectorAll('.sheet-session-list .row.is-needs').length,
    };
  })()`)
  check('the sessions sheet has a needs-you inbox', inbox.hasSection, true)
  check('the inbox lists each pending decision', inbox.rows >= 2, true)
  check('session rows carry a needs-you badge', inbox.needsRows > 0, true)
  check('filters include All / Needs you / Running', inbox.chips.length, 3)
  await shot('needs-you.png')

  await evaluate(`[...document.querySelectorAll('.filter-chip')].find((chip) => chip.textContent.indexOf('Needs you') === 0).click()`)
  const filtered = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('.sheet-session-list .row')].filter((row) => !row.hidden);
    return {
      pressed: document.querySelector('.filter-chip.is-active')?.textContent.trim(),
      allNeed: rows.every((row) => row.classList.contains('is-needs')),
    };
  })()`)
  check('the Needs you filter is pressed', /^Needs you/.test(filtered.pressed), true)
  check('the filter only shows sessions that need you', filtered.allNeed, true)

  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('.needs-section .row')];
    if (rows[1]) rows[1].click();
  })()`)
  await waitForExpression("document.getElementById('sheet').hidden && !!document.querySelector('.is-attention')", 15000)
  check('opening an inbox row reveals the owning card', true, true)

  // --- A failed upload keeps the file with an inline retry -------------------
  await evaluate(`(() => {
    const input = document.querySelector('.attach-input');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['hello from the mock'], 'note.txt', { type: 'text/plain' }));
    Object.defineProperty(input, 'files', { configurable: true, value: transfer.files });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitForExpression("!!document.querySelector('.attachment-chip.is-error')", 15000)
  const failed = await evaluate(`(() => {
    const chip = document.querySelector('.attachment-chip.is-error');
    return {
      status: chip.className,
      name: chip.querySelector('.attachment-name')?.textContent,
      retry: !!chip.querySelector('.attachment-retry'),
      retryLabel: chip.querySelector('.attachment-retry')?.getAttribute('aria-label'),
    };
  })()`)
  check('failed upload is marked', failed.status.includes('is-error'), true)
  check('failed upload keeps the file name', failed.name, 'note.txt')
  check('failed upload offers retry', failed.retry, true)
  check('retry is labelled', failed.retryLabel, 'Retry upload for note.txt')

  await evaluate("document.querySelector('.attachment-retry').click()")
  await waitForExpression("!!document.querySelector('.attachment-chip.is-done')", 20000)
  const retried = await evaluate(`(() => {
    const chip = document.querySelector('.attachment-chip.is-done');
    return {
      retryGone: !chip.querySelector('.attachment-retry'),
      remove: !!chip.querySelector('.attachment-remove'),
      sendDisabled: document.getElementById('btn-send').disabled,
    };
  })()`)
  check('retry clears the error state', retried.retryGone, true)
  check('retried attachment can be removed', retried.remove, true)
  check('send enables after retry', retried.sendDisabled, false)

  // --- The attachment rides the optimistic message --------------------------
  await evaluate("document.getElementById('btn-send').click()")
  await waitForExpression(
    "[...document.querySelectorAll('.msg-user .bubble-file-name')].some((node) => node.textContent === 'note.txt')",
    15000
  )
  const sent = await evaluate(`({
    files: [...document.querySelectorAll('.msg-user .bubble-file-name')].map((node) => node.textContent),
    trayHidden: document.querySelector('.attachments')?.hidden,
  })`)
  check('sent attachment renders on the message', sent.files.includes('note.txt'), true)
  check('composer tray clears after send', sent.trayHidden, true)

  // --- The chat follows the bottom until the reader scrolls up --------------
  await sleep(1200)
  const atBottom = await evaluate(`(() => {
    const node = document.getElementById('chat-scroll');
    return node.scrollHeight - node.scrollTop - node.clientHeight < 72;
  })()`)
  check('chat follows the bottom', atBottom, true)

  await evaluate(`(() => {
    const node = document.getElementById('chat-scroll');
    node.scrollTop = 0;
    node.dispatchEvent(new Event('scroll'));
  })()`)
  await waitForExpression("!document.getElementById('jump').hidden", 5000)
  const scrolledUp = await evaluate(`({
    jumpVisible: !document.getElementById('jump').hidden,
    label: document.getElementById('jump-label').textContent,
  })`)
  check('scrolling up shows the jump control', scrolledUp.jumpVisible, true)
  check('jump label is actionable', /^(Jump to latest|New messages)$/.test(scrolledUp.label), true)

  await evaluate("document.getElementById('jump').click()")
  await sleep(400)
  const repinned = await evaluate(`(() => {
    const node = document.getElementById('chat-scroll');
    return {
      jumpHidden: document.getElementById('jump').hidden,
      atBottom: node.scrollHeight - node.scrollTop - node.clientHeight < 72,
    };
  })()`)
  check('jump returns to the bottom', repinned.atBottom, true)
  check('jump control hides when pinned', repinned.jumpHidden, true)

  // --- Turn disclosure: one quiet line per turn, expand for reasoning/tools --
  await waitForExpression("document.getElementById('composer-note').textContent === 'Ready'", 30000)
  await evaluate(`(() => {
    const input = document.getElementById('composer-input');
    input.value = 'Think about the next step';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btn-send').click();
  })()`)
  await waitForExpression("!!document.querySelector('.msg-assistant.is-streaming .turn-activity:not([hidden])')", 20000)
  const thinking = await evaluate(`(() => {
    const msg = document.querySelector('.msg-assistant.is-streaming');
    const activity = msg.querySelector('.turn-activity');
    return {
      label: activity.querySelector('.turn-label')?.textContent,
      busy: activity.classList.contains('is-busy'),
      expanded: activity.getAttribute('aria-expanded'),
      detailHidden: msg.querySelector('.turn-detail')?.hidden,
      reasoning: (msg.querySelector('.turn-detail .reasoning-body')?.textContent || '').trim().slice(0, 24),
    };
  })()`)
  check('a live turn shows one activity line', /^Thinking · \d+s$/.test(thinking.label || ''), true)
  check('the live turn is marked busy', thinking.busy, true)
  check('the turn detail starts folded', thinking.expanded, 'false')
  check('the folded detail stays hidden', thinking.detailHidden, true)
  check('reasoning text waits inside the detail', thinking.reasoning.length > 0, true)
  await shot('turn-thinking.png')

  await waitForExpression(
    "(() => { const cards = [...document.querySelectorAll('.msg-assistant .tool')]; const card = cards[cards.length - 1]; const msg = card?.closest('.msg-assistant'); return /Working · .* — git status/.test(msg?.querySelector('.turn-sub')?.textContent || ''); })()",
    20000
  )
  const working = await evaluate(`(() => {
    const cards = [...document.querySelectorAll('.msg-assistant .tool')];
    const msg = cards[cards.length - 1].closest('.msg-assistant');
    return {
      label: msg.querySelector('.turn-label')?.textContent,
      sub: msg.querySelector('.turn-sub')?.textContent,
      subHidden: msg.querySelector('.turn-sub')?.hidden,
      elapsed: msg.querySelector('[data-tool-elapsed]')?.textContent,
      cardsVisible: [...msg.querySelectorAll('.tool')].some((card) => card.getClientRects().length > 0),
    };
  })()`)
  check('the heading stays the thinking line', /^(Thinking · \d+s|Thought \d+s)$/.test(working.label || ''), true)
  check('the running command sits on the quiet sub line', /^Working · pwsh — git status --short$/.test(working.sub || ''), true)
  check('the sub line is visible while a tool runs', working.subHidden, false)
  check('running tool shows an elapsed timer', /^\d+s$/.test(working.elapsed || ''), true)
  check('tool cards stay folded while the answer streams', working.cardsVisible, false)

  const reveal = await evaluate(`(() => {
    const cards = [...document.querySelectorAll('.msg-assistant .tool')];
    const msg = cards[cards.length - 1].closest('.msg-assistant');
    const activity = msg.querySelector('.turn-activity');
    activity.click();
    const card = [...msg.querySelectorAll('.tool')].pop();
    return {
      expanded: activity.getAttribute('aria-expanded'),
      detailVisible: !msg.querySelector('.turn-detail').hidden,
      nested: !!card && !!card.closest('.turn-steps'),
      inDetail: !!card && !!card.closest('.turn-detail'),
      cardVisible: !!card && card.getClientRects().length > 0,
      topLevel: document.querySelectorAll('#messages > .tool').length,
    };
  })()`)
  check('tapping the activity line expands the turn', reveal.expanded, 'true')
  check('the revealed detail is visible', reveal.detailVisible, true)
  check('the tool card is nested in the turn steps', reveal.nested, true)
  check('the tool card lives inside the detail', reveal.inDetail, true)
  check('the expanded tool card is visible', reveal.cardVisible, true)
  check('no tool card sits at the top level', reveal.topLevel, 0)
  await shot('turn-tool-open.png')

  await waitForExpression(
    "(() => { const cards = [...document.querySelectorAll('.msg-assistant .tool')]; const card = cards[cards.length - 1]; const msg = card?.closest('.msg-assistant'); return /^Used 1 pwsh$/.test(msg?.querySelector('.turn-sub')?.textContent || ''); })()",
    20000
  )
  const turnDone = await evaluate(`(() => {
    const cards = [...document.querySelectorAll('.msg-assistant .tool')];
    const msg = cards[cards.length - 1].closest('.msg-assistant');
    const card = [...msg.querySelectorAll('.tool')].pop();
    return {
      label: msg.querySelector('.turn-label')?.textContent,
      sub: msg.querySelector('.turn-sub')?.textContent,
      busy: msg.querySelector('.turn-activity')?.classList.contains('is-busy'),
      duration: card ? card.querySelector('.tool-dur')?.textContent : null,
      elapsedGone: card ? !card.querySelector('[data-tool-elapsed]') : null,
    };
  })()`)
  check('the finished turn keeps the thinking heading', /^Thought \d+s$/.test(turnDone.label || ''), true)
  check('the finished turn summarizes its tools on the sub line', /^Used 1 pwsh$/.test(turnDone.sub || ''), true)
  check('the finished turn is no longer busy', turnDone.busy, false)
  check('finished tool shows its duration', turnDone.duration, '812ms')
  check('tool timer stops when the call ends', turnDone.elapsedGone, true)

  // --- Copy stays out of the transcript until the message is tapped ---------
  const copyHidden = await evaluate(`(() => {
    const foot = document.querySelector('.msg-assistant .msg-foot');
    return { hidden: !foot || foot.getClientRects().length === 0 };
  })()`)
  check('copy is hidden until the message is tapped', copyHidden.hidden, true)
  const copyShown = await evaluate(`(() => {
    const cards = [...document.querySelectorAll('.msg-assistant .tool')];
    const msg = cards[cards.length - 1].closest('.msg-assistant');
    msg.querySelector('.md').click();
    const foot = msg.querySelector('.msg-foot');
    return { visible: !!foot && foot.getClientRects().length > 0, label: foot?.textContent.trim() };
  })()`)
  check('tapping a message reveals its actions', copyShown.visible, true)
  check('the revealed action is copy', /Copy/.test(copyShown.label || ''), true)

  // --- Drafts stay with their session across switches -----------------------
  const firstTitle = await evaluate("document.getElementById('session-title').textContent")
  await evaluate(`(() => {
    const input = document.getElementById('composer-input');
    input.value = 'draft for the first session';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await evaluate("document.getElementById('btn-sessions').click()")
  await waitForExpression("!document.getElementById('sheet').hidden", 5000)
  const otherTitle = await evaluate(`(() => {
    const active = document.getElementById('session-title').textContent;
    const row = [...document.querySelectorAll('#sheet-body .row')].find((candidate) => {
      const title = candidate.querySelector('.row-title')?.textContent || '';
      return title && title !== active && candidate.hasAttribute('data-search') && !candidate.classList.contains('is-archived');
    });
    return row ? row.querySelector('.row-title').textContent : null;
  })()`)
  check('draft test finds a second session', !!otherTitle, true)
  await evaluate(`(() => {
    const target = ${JSON.stringify(otherTitle)};
    [...document.querySelectorAll('#sheet-body .row')]
      .find((row) => row.hasAttribute('data-search') && row.querySelector('.row-title')?.textContent === target)
      .click();
  })()`)
  await waitForExpression(
    `document.getElementById('session-title').textContent === ${JSON.stringify(otherTitle)}`,
    15000
  )
  await waitForExpression("document.getElementById('composer-input').value === ''", 5000)
  const cleared = await evaluate("document.getElementById('composer-input').value")
  check('switching sessions clears the composer', cleared, '')
  await evaluate(`(() => {
    const input = document.getElementById('composer-input');
    input.value = 'draft for the second session';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await evaluate("document.getElementById('btn-sessions').click()")
  await waitForExpression("!document.getElementById('sheet').hidden", 5000)
  await evaluate(`(() => {
    const target = ${JSON.stringify(firstTitle)};
    [...document.querySelectorAll('#sheet-body .row')]
      .find((row) => row.hasAttribute('data-search') && row.querySelector('.row-title')?.textContent === target)
      .click();
  })()`)
  await waitForExpression(
    `document.getElementById('session-title').textContent === ${JSON.stringify(firstTitle)}`,
    15000
  )
  await waitForExpression(
    "document.getElementById('composer-input').value === 'draft for the first session'",
    5000
  )
  const restored = await evaluate("document.getElementById('composer-input').value")
  check('switching back restores the first draft', restored, 'draft for the first session')
  await evaluate("document.getElementById('btn-sessions').click()")
  await waitForExpression("!document.getElementById('sheet').hidden", 5000)
  await evaluate(`(() => {
    const target = ${JSON.stringify(otherTitle)};
    [...document.querySelectorAll('#sheet-body .row')]
      .find((row) => row.querySelector('.row-title')?.textContent === target)
      .click();
  })()`)
  await waitForExpression(
    `document.getElementById('session-title').textContent === ${JSON.stringify(otherTitle)}`,
    15000
  )
  await waitForExpression(
    "document.getElementById('composer-input').value === 'draft for the second session'",
    5000
  )
  const restoredOther = await evaluate("document.getElementById('composer-input').value")
  check('the second draft is still its own', restoredOther, 'draft for the second session')

  // --- Branch from a message: fork at that sequence and open the copy --------
  await waitForExpression("document.getElementById('composer-note').textContent === 'Ready'", 30000)
  const branch = await evaluate(`(() => {
    const node = [...document.querySelectorAll('.msg-user')].find((candidate) => /^seq:\\d+$/.test(candidate.__rmItem?.id || ''));
    if (!node) return null;
    node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    return { id: node.__rmItem.id, seq: Number(node.__rmItem.id.slice(4)) };
  })()`)
  check('a durable message exposes its sequence', !!branch, true)
  await waitForExpression("!document.getElementById('sheet').hidden", 5000)
  const branchRow = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('#sheet-body .row')];
    return rows.some((row) => row.querySelector('.row-title')?.textContent === 'Branch from here');
  })()`)
  check('message actions offer branch from here', branchRow, true)
  const editRow = await evaluate(`[...document.querySelectorAll('#sheet-body .row-title')].some((node) => node.textContent === 'Edit in composer')`)
  check('message actions offer edit in composer', editRow, true)

  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('#sheet-body .row')];
    rows.find((row) => row.querySelector('.row-title')?.textContent === 'Branch from here').click();
  })()`)
  await sleep(150)
  const branchConfirm = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('#sheet-body .row')];
    return rows.some((row) => (row.querySelector('.row-title')?.textContent || '').includes('tap to confirm'));
  })()`)
  check('branch asks for a second tap', branchConfirm, true)

  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('#sheet-body .row')];
    rows.find((row) => (row.querySelector('.row-title')?.textContent || '').includes('tap to confirm')).click();
  })()`)
  await waitForExpression(
    `document.getElementById('session-title').textContent.includes('(fork@${branch.seq})')`,
    15000
  )
  await waitForExpression("document.getElementById('sheet').hidden", 5000)
  const branched = await evaluate(`({
    title: document.getElementById('session-title').textContent,
    sheetClosed: document.getElementById('sheet').hidden,
  })`)
  check('branch opens the fork at that message', branched.title.includes(`(fork@${branch.seq})`), true)
  check('branch closes the action sheet', branched.sheetClosed, true)

  // --- A Host-rejected prompt stays in place with a retry -------------------
  await waitForExpression("document.getElementById('composer-note').textContent === 'Ready'", 30000)
  await evaluate(`(() => {
    const input = document.getElementById('composer-input');
    input.value = 'reject once';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btn-send').click();
  })()`)
  await waitForExpression("!!document.querySelector('.msg-user.is-failed')", 15000)
  const rejected = await evaluate(`(() => {
    const node = document.querySelector('.msg-user.is-failed');
    return {
      text: node.querySelector('.bubble-text')?.textContent,
      reason: node.querySelector('.msg-failed-text')?.textContent,
      actions: [...node.querySelectorAll('.msg-failed-action')].map((button) => button.textContent),
    };
  })()`)
  check('rejected prompt keeps its text', rejected.text, 'reject once')
  check('rejected prompt explains itself', rejected.reason, 'Prompt rejected by fixture.')
  check('rejected prompt offers retry and discard', rejected.actions, ['Retry', 'Discard'])

  const repliesBefore = await evaluate("document.querySelectorAll('.msg-assistant').length")
  await evaluate("document.querySelector('.msg-user.is-failed .msg-failed-action').click()")
  await waitForExpression("!document.querySelector('.msg-user.is-failed')", 15000)
  await waitForExpression("document.getElementById('composer-note').textContent === 'Ready'", 30000)
  await waitForExpression(`document.querySelectorAll('.msg-assistant').length > ${repliesBefore}`, 20000)
  const recovered = await evaluate(`({
    failedCount: document.querySelectorAll('.msg-user.is-failed').length,
    textPresent: [...document.querySelectorAll('.msg-user .bubble-text')].some((node) => node.textContent === 'reject once'),
    assistantReplies: document.querySelectorAll('.msg-assistant').length,
  })`)
  check('retry clears the failed state', recovered.failedCount, 0)
  check('retried message stays in the transcript', recovered.textPresent, true)
  check('retry reaches the agent', recovered.assistantReplies > repliesBefore, true)

  // --- Files can be pasted or dropped onto the composer ---------------------
  await evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['from clipboard'], 'pasted.txt', { type: 'text/plain' }));
    document.getElementById('composer-input').dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer })
    );
  })()`)
  await waitForExpression(
    "[...document.querySelectorAll('.attachment-chip.is-done .attachment-name')].some((node) => node.textContent === 'pasted.txt')",
    15000
  )
  const pasted = await evaluate("[...document.querySelectorAll('.attachment-chip.is-done .attachment-name')].some((node) => node.textContent === 'pasted.txt')")
  check('pasting a file attaches it', pasted, true)
  await evaluate(`(() => {
    const chips = [...document.querySelectorAll('.attachment-chip')];
    const chip = chips.find((node) => node.querySelector('.attachment-name')?.textContent === 'pasted.txt');
    chip.querySelector('.attachment-remove').click();
  })()`)
  await waitForExpression(
    "![...document.querySelectorAll('.attachment-name')].some((node) => node.textContent === 'pasted.txt')",
    5000
  )

  await evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['from drop'], 'dropped.txt', { type: 'text/plain' }));
    const composer = document.getElementById('composer');
    composer.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    return composer.classList.contains('is-dragover');
  })()`)
  const dragState = await evaluate("document.getElementById('composer').classList.contains('is-dragover')")
  check('dragging files marks the composer', dragState, true)
  await evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['from drop'], 'dropped.txt', { type: 'text/plain' }));
    document.getElementById('composer').dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer })
    );
  })()`)
  await waitForExpression(
    "[...document.querySelectorAll('.attachment-chip.is-done .attachment-name')].some((node) => node.textContent === 'dropped.txt')",
    15000
  )
  const dropped = await evaluate(`({
    attached: [...document.querySelectorAll('.attachment-chip.is-done .attachment-name')].some((node) => node.textContent === 'dropped.txt'),
    dragoverCleared: !document.getElementById('composer').classList.contains('is-dragover'),
  })`)
  check('dropping a file attaches it', dropped.attached, true)
  check('the drop target state clears', dropped.dragoverCleared, true)

  // --- Notification preferences ---------------------------------------------
  await evaluate("document.getElementById('btn-menu').click()")
  await waitForExpression("!document.getElementById('sheet').hidden && [...document.querySelectorAll('.row-title')].some((node) => node.textContent === 'Mute notifications')", 5000)
  await evaluate(`[...document.querySelectorAll('.row')].find((row) => row.querySelector('.row-title')?.textContent === 'Mute notifications').click()`)
  await waitForExpression("[...document.querySelectorAll('.row')].some((row) => row.querySelector('.row-title')?.textContent === 'Mute notifications' && /Only the test push/.test(row.textContent))", 5000)
  check('muting notifications updates the menu', true, true)
  await evaluate(`[...document.querySelectorAll('.row')].find((row) => row.querySelector('.row-title')?.textContent === 'Mute notifications').click()`)
  await waitForExpression("[...document.querySelectorAll('.row')].some((row) => row.querySelector('.row-title')?.textContent === 'Mute notifications' && /Silence background alerts/.test(row.textContent))", 5000)
  check('unmuting notifications updates the menu', true, true)
  const menuRows = await evaluate(`[...document.querySelectorAll('.row-title')].map((node) => node.textContent)`)
  check('the menu offers devices', menuRows.includes('Devices'), true)
  check('the menu offers transcript sharing', menuRows.includes('Share transcript'), true)
  check('the menu offers a session link', menuRows.includes('Copy session link'), true)
  check('the menu offers onboarding', menuRows.includes('Get started'), true)
  await evaluate(`[...document.querySelectorAll('.row')].find((row) => row.querySelector('.row-title')?.textContent === 'Get started').click()`)
  await waitForExpression("document.getElementById('sheet-title').textContent === 'Get started' && /Send a test notification/.test(document.getElementById('sheet-body').textContent)", 5000)
  check('the onboarding sheet shows install and alert steps', true, true)
  await evaluate("document.getElementById('sheet').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))")
  await waitForExpression("document.getElementById('sheet').hidden", 5000)
  await evaluate("document.getElementById('btn-menu').click()")
  await waitForExpression("!document.getElementById('sheet').hidden && [...document.querySelectorAll('.row-title')].some((node) => node.textContent === 'Devices')", 5000)
  await evaluate(`[...document.querySelectorAll('.row')].find((row) => row.querySelector('.row-title')?.textContent === 'Devices').click()`)
  await waitForExpression("document.getElementById('sheet-title').textContent === 'Devices' && /This phone/.test(document.getElementById('sheet-body').textContent)", 5000)
  check('the devices sheet marks this phone', true, true)
  await evaluate("document.getElementById('sheet').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))")
  await waitForExpression("document.getElementById('sheet').hidden", 5000)
  await evaluate("document.getElementById('btn-menu').click()")
  await waitForExpression("!document.getElementById('sheet').hidden && [...document.querySelectorAll('.row-title')].some((node) => node.textContent === 'Quiet hours')", 5000)
  await evaluate(`[...document.querySelectorAll('.row')].find((row) => row.querySelector('.row-title')?.textContent === 'Quiet hours').click()`)
  await waitForExpression("document.getElementById('sheet-title').textContent === 'Quiet hours'", 5000)
  await evaluate(`(() => {
    const inputs = [...document.querySelectorAll('#sheet-body input[type="number"]')];
    if (inputs[0]) { inputs[0].value = '22'; inputs[0].dispatchEvent(new Event('input', { bubbles: true })); }
    if (inputs[1]) { inputs[1].value = '7'; inputs[1].dispatchEvent(new Event('input', { bubbles: true })); }
    const save = [...document.querySelectorAll('#sheet-body button')].find((button) => button.textContent === 'Save quiet hours');
    if (save) save.click();
  })()`)
  await waitForExpression("document.getElementById('sheet').hidden", 5000)
  await evaluate("document.getElementById('btn-menu').click()")
  await waitForExpression("!document.getElementById('sheet').hidden && /Quiet 22:00/.test(document.getElementById('sheet-body').textContent)", 5000)
  check('quiet hours are saved and summarized', true, true)
  await evaluate("document.getElementById('sheet').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))")
  await waitForExpression("document.getElementById('sheet').hidden", 5000)

  // --- Away recap: events that arrived while the page was hidden ------------
  const hiddenReady = await evaluate(`(() => {
    try {
      window.__rmHidden = true;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__rmHidden });
      document.dispatchEvent(new Event('visibilitychange'));
      return document.hidden === true;
    } catch (err) {
      return false;
    }
  })()`)
  if (hiddenReady) {
    const needsBefore = await evaluate("Number(document.documentElement.getAttribute('data-needs-you')) || 0")
    await evaluate(`(() => {
      const input = document.getElementById('composer-input');
      input.value = 'cross-session fixture again';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btn-send').click();
    })()`)
    await waitForExpression(`Number(document.documentElement.getAttribute('data-needs-you')) > ${needsBefore}`, 10000)
    await sleep(16000)
    await evaluate(`(() => {
      window.__rmHidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    })()`)
    await waitForExpression("!!document.getElementById('away-recap')", 5000)
    const recap = await evaluate(`(() => {
      const bar = document.getElementById('away-recap');
      return {
        text: bar ? bar.textContent : '',
        review: !!bar && [...bar.querySelectorAll('button')].some((button) => button.textContent === 'Review'),
      };
    })()`)
    check('an away recap appears after hidden activity', /While you were away/.test(recap.text), true)
    check('the recap names the pending decisions', /approval|question/.test(recap.text), true)
    check('the recap offers review', recap.review, true)
    await evaluate(`[...document.querySelectorAll('#away-recap button')].find((button) => button.textContent === 'Review').click()`)
    await waitForExpression("document.getElementById('sheet-title').textContent === 'While you were away'", 5000)
    const recapSheet = await evaluate(`[...document.querySelectorAll('.sheet-body .row-title')].map((node) => node.textContent)`)
    check('the recap sheet lists activity needed', recapSheet.includes('Activity needed'), true)
    await evaluate("document.getElementById('sheet').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))")
    await waitForExpression("document.getElementById('sheet').hidden", 5000)
  } else {
    check('the browser allows a visibility override for the away test', false, true)
  }

  // --- Slash-command autocomplete -------------------------------------------
  await evaluate(`(() => {
    const input = document.getElementById('composer-input');
    input.value = '/';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await waitForExpression("!!document.querySelector('.command-suggest-item')", 10000)
  const suggest = await evaluate(`(() => {
    const list = [...document.querySelectorAll('.command-suggest-item')];
    return {
      names: list.map((node) => node.querySelector('.command-suggest-name')?.textContent || ''),
      visible: !!document.getElementById('command-suggest') && !document.getElementById('command-suggest').hidden,
      active: document.querySelectorAll('.command-suggest-item.is-active').length,
    };
  })()`)
  check('typing / opens command suggestions', suggest.visible, true)
  check('command suggestions include /compact', suggest.names.includes('/compact'), true)
  check('one suggestion is highlighted', suggest.active, 1)
  await evaluate("document.getElementById('composer-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))")
  const suggestClosed = await evaluate("document.getElementById('command-suggest').hidden")
  check('Escape closes command suggestions', suggestClosed, true)
  await evaluate(`(() => {
    const input = document.getElementById('composer-input');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)

  // --- New session: explicit selection + the footer Start button ------------
  await evaluate("document.getElementById('btn-new').click()")
  await waitForExpression("!document.getElementById('sheet').hidden && document.querySelectorAll('#sheet-body .row').length > 0", 10000)
  const newSheet = await evaluate(`({
    presets: document.querySelectorAll('#sheet-body .row').length,
    start: (document.querySelector('#sheet-foot .btn-block')?.textContent || '').trim(),
    hint: (document.querySelector('#sheet-foot .sheet-cta-hint')?.textContent || '').trim(),
    selected: document.querySelectorAll('#sheet-body .row.is-active').length,
  })`)
  check('new session offers presets', newSheet.presets > 0, true)
  check('new session has a Start button', newSheet.start, 'Start session')
  check('the default preset starts selected', newSheet.selected, 1)
  check('the footer names the preset', /standard/i.test(newSheet.hint), true)

  // Tapping a preset selects it; it must not create a session by itself.
  await evaluate("document.querySelectorAll('#sheet-body .row')[1].click()")
  const afterSelect = await evaluate(`({
    selected: document.querySelectorAll('#sheet-body .row.is-active').length,
    sheetOpen: !document.getElementById('sheet').hidden,
    creating: /Creating session/.test(document.getElementById('session-title').textContent),
    hint: (document.querySelector('#sheet-foot .sheet-cta-hint')?.textContent || '').trim(),
  })`)
  check('tapping a preset keeps the sheet open', afterSelect.sheetOpen, true)
  check('tapping a preset does not start creation', afterSelect.creating, false)
  check('exactly one preset is selected', afterSelect.selected, 1)
  check('the footer follows the selected preset', afterSelect.hint !== newSheet.hint, true)

  await evaluate("document.querySelector('#sheet-foot .btn-block').click()")
  await waitForExpression("document.getElementById('sheet').hidden && document.getElementById('session-title').textContent === 'New session'", 15000)
  const created = await evaluate(`({
    title: document.getElementById('session-title').textContent,
    creating: /Creating session/.test(document.getElementById('session-title').textContent),
    sheetHidden: document.getElementById('sheet').hidden,
    composer: !!document.getElementById('composer-input'),
  })`)
  check('creating a session opens it', created.title, 'New session')
  check('the creating state clears', created.creating, false)
  check('the sheet closes after the session opens', created.sheetHidden, true)
  check('the composer is ready in the new session', created.composer, true)

  if (failures.length) {
    console.log(`FAIL composer UI (${failures.length} of ${checks}):\n- ${failures.join('\n- ')}`)
  } else {
    console.log(`PASS composer UI (${checks} checks)`)
  }
  if (failures.length) process.exitCode = 1
} finally {
  chrome.kill()
  mock.kill()
}
