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
    node.scrollTop = Math.max(0, node.scrollTop - 240);
  })()`)
  await sleep(300)
  const scrolledUp = await evaluate(`({
    jumpVisible: !document.getElementById('jump').hidden,
    label: document.getElementById('jump-label').textContent,
  })`)
  check('scrolling up shows the jump control', scrolledUp.jumpVisible, true)
  check('jump label defaults to latest', scrolledUp.label, 'Jump to latest')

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

  // --- Thinking timeline: live clock/shimmer, then a folded duration --------
  await waitForExpression("document.getElementById('composer-note').textContent === 'Ready'", 30000)
  await evaluate(`(() => {
    const input = document.getElementById('composer-input');
    input.value = 'Think about the next step';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btn-send').click();
  })()`)
  await waitForExpression("!!document.querySelector('.reasoning.is-active')", 20000)
  const thinking = await evaluate(`(() => {
    const details = document.querySelector('.reasoning.is-active');
    return {
      open: details.open,
      title: details.querySelector('.reasoning-title')?.textContent,
      shimmer: details.querySelector('.reasoning-title')?.classList.contains('is-shimmer'),
      dot: !!details.querySelector('.reasoning-dot'),
      body: details.querySelector('.reasoning-body')?.textContent.trim().slice(0, 24),
    };
  })()`)
  check('thinking timeline is active', /^Thinking · \d+s$/.test(thinking.title), true)
  check('thinking timeline shimmers', thinking.shimmer, true)
  check('thinking timeline has a step dot', thinking.dot, true)
  check('thinking timeline is open while active', thinking.open, true)
  check('thinking timeline renders reasoning text', thinking.body.length > 0, true)
  await shot('thinking-active.png')

  await waitForExpression("!!document.querySelector('.reasoning:not(.is-active):not([hidden])')", 20000)
  const thought = await evaluate(`(() => {
    const list = document.querySelectorAll('.reasoning:not(.is-active):not([hidden])');
    const details = list[list.length - 1];
    return {
      open: details.open,
      title: details.querySelector('.reasoning-title')?.textContent,
      shimmer: details.querySelector('.reasoning-title')?.classList.contains('is-shimmer'),
    };
  })()`)
  check('thinking timeline reports its duration', /^Thought for \d+ seconds?$/.test(thought.title), true)
  check('thinking timeline stops shimmering', thought.shimmer, false)
  check('thinking timeline folds once the answer starts', thought.open, false)

  // --- A running tool shows a live, shimmering elapsed timer ----------------
  await waitForExpression("!!document.querySelector('.tool-status.is-running')", 20000)
  const toolLive = await evaluate(`(() => {
    const status = document.querySelector('.tool-status.is-running');
    const card = status.closest('.tool');
    return {
      shimmer: status.classList.contains('is-shimmer'),
      elapsed: card.querySelector('[data-tool-elapsed]')?.textContent,
    };
  })()`)
  check('running tool shimmers', toolLive.shimmer, true)
  check('running tool shows an elapsed timer', /^\d+s$/.test(toolLive.elapsed), true)
  await shot('tool-running.png')

  const labels = []
  for (let i = 0; i < 12; i += 1) {
    labels.push(await evaluate("document.querySelector('[data-tool-elapsed]')?.textContent"))
    if (labels.includes('1s')) break
    await sleep(150)
  }
  check('running tool timer advances', labels.includes('1s'), true)

  await waitForExpression(
    "[...document.querySelectorAll('.tool-status.is-ok')].length > 0",
    20000
  )
  await sleep(250)
  const toolDone = await evaluate(`(() => {
    const list = document.querySelectorAll('.tool-status.is-ok');
    const card = list[list.length - 1].closest('.tool');
    return {
      elapsedGone: !card.querySelector('[data-tool-elapsed]'),
      duration: card.querySelector('.tool-dur')?.textContent,
    };
  })()`)
  check('tool timer stops when the call ends', toolDone.elapsedGone, true)
  check('finished tool shows its duration', toolDone.duration, '812ms')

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
