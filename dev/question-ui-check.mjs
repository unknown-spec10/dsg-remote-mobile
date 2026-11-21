// Question card parity check (no Host needed): drives the bundled mock SPA in
// headless Chrome and asserts the phone question card matches the desktop
// composer's behaviour — paging, numbering, recommended options, single-select
// custom rules, per-question skip, batch validation, dismissal, plan review.
// Run: node dev/question-ui-check.mjs   (Chrome path via CHROME_PATH, ports via
// MOCK_PORT/CDP_PORT; screenshots go to a temporary directory).
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const MOCK = join(ROOT, 'mobile', 'mock-server.js')
const OUT = mkdtempSync(join(tmpdir(), 'rm-question-shots-'))
const PIN = '1234'
const MOCK_PORT = Number(process.env.MOCK_PORT || 3505)
const CDP_PORT = Number(process.env.CDP_PORT || 9351)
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
  const profile = mkdtempSync(join(tmpdir(), 'rm-q-probe-'))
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

const mockChrome = launchChrome()
const mock = spawn(process.execPath, [MOCK], {
  env: { ...process.env, PORT: String(MOCK_PORT), HOST: '127.0.0.1', RM_PIN: PIN },
  stdio: 'ignore',
})

try {
  await waitForHttp(`${BASE}/api/state`)
  mkdirSync(OUT, { recursive: true })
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
  const waitForExpression = async (expression, timeoutMs = 30000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return
      await sleep(200)
    }
    throw new Error(`timed out waiting for: ${expression}`)
  }
  const shot = async (name) => {
    const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId)
    writeFileSync(join(OUT, name), Buffer.from(image.data, 'base64'))
    console.log(`wrote ${join(OUT, name)}`)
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

  let riskChecked = false
  const dismissApproval = async () => {
    let seen = false
    for (let i = 0; i < 25; i += 1) {
      if (await evaluate("!!document.querySelector('.approval:not(.is-resolved)')")) { seen = true; break }
      await sleep(200)
    }
    if (!seen) return
    if (!riskChecked) {
      riskChecked = true
      const risk = await evaluate("document.querySelector('.approval .risk-chip')?.textContent || ''")
      check('approval shows a risk label', /Destructive|High impact|Writes files|Network|Runs/.test(risk), true)
    }
    await evaluate(`(() => {
      const card = document.querySelector('.approval:not(.is-resolved)');
      const reject = [...card.querySelectorAll('.approval-actions .btn')].find((n) => n.textContent === 'Reject');
      if (reject) reject.click();
    })()`)
    await waitForExpression("!document.querySelector('.approval:not(.is-resolved)')", 15000)
    await waitForExpression("document.getElementById('composer-note').textContent === 'Ready'", 25000)
    await sleep(400)
  }

  const ask = async (text, selector) => {
    const before = await evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
    await evaluate(`(() => {
      const input = document.getElementById('composer-input');
      input.value = ${JSON.stringify(text)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btn-send').click();
    })()`)
    await waitForExpression(`document.querySelectorAll(${JSON.stringify(selector)}).length > ${before}`)
    await sleep(400)
  }

  // --- Question 1: recommended option preselected, pager, numbering ----------
  await ask('Please deploy the build', '.question.is-pending')
  const first = await evaluate(`(() => {
    const card = (() => { const list = document.querySelectorAll('.question.is-pending'); return list[list.length - 1]; })();
    return {
      pager: card.querySelector('.question-pager-text')?.textContent,
      progress: card.querySelector('.question-progress')?.textContent,
      eyebrow: card.querySelector('.question-eyebrow')?.textContent,
      numbers: [...card.querySelectorAll('.q-control.is-number')].map((n) => n.textContent),
      badges: [...card.querySelectorAll('.q-badge')].map((n) => n.textContent),
      optionLabels: [...card.querySelectorAll('.q-option-label')].map((n) => n.textContent),
      customTag: card.querySelector('.q-custom-input')?.tagName,
      customPlaceholder: card.querySelector('.q-custom-input')?.placeholder,
      oldCustomLabel: !!card.querySelector('.q-custom-label'),
      advance: card.querySelector('[data-q-submit]')?.textContent,
      advanceDisabled: card.querySelector('[data-q-submit]')?.disabled,
      prevDisabled: card.querySelector('[data-q-prev]')?.disabled,
      nextDisabled: card.querySelector('[data-q-next]')?.disabled,
      selected: card.querySelectorAll('.q-option.is-selected').length,
      close: !!card.querySelector('.q-close'),
    };
  })()`)
  check('q1 pager', first.pager, '1 / 2')
  check('q1 progress', first.progress, 'Question 1 of 2')
  check('q1 eyebrow', first.eyebrow, 'Deploy')
  check('q1 numbers', first.numbers, ['1', '2'])
  check('q1 recommended badge', first.badges, ['Recommended'])
  check('q1 labels strip suffix', first.optionLabels, ['Staging', 'Production'])
  check('q1 custom control', first.customTag, 'TEXTAREA')
  check('q1 custom placeholder', first.customPlaceholder, 'Type your answer')
  check('q1 no OTHER label', first.oldCustomLabel, false)
  check('q1 advance label', first.advance, 'Next')
  check('q1 next enabled by recommendation', first.advanceDisabled, false)
  check('q1 prev disabled', first.prevDisabled, true)
  check('q1 pager next disabled', first.nextDisabled, false)
  check('q1 recommended preselected', first.selected, 1)
  check('q1 has close control', first.close, true)
  await shot('question-1-recommended.png')

  // --- Pick the second option: single-select advances to question 2 ---------
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    card.querySelectorAll('.q-option')[1].click();
  })()`)
  await sleep(300)
  const second = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    return {
      pager: card.querySelector('.question-pager-text')?.textContent,
      progress: card.querySelector('.question-progress')?.textContent,
      checkboxes: card.querySelectorAll('.q-input[type=checkbox]').length,
      radios: card.querySelectorAll('.q-input[type=radio]').length,
      advance: card.querySelector('[data-q-submit]')?.textContent,
      advanceDisabled: card.querySelector('[data-q-submit]')?.disabled,
      pagerNextDisabled: card.querySelector('[data-q-next]')?.disabled,
      pagerPrevDisabled: card.querySelector('[data-q-prev]')?.disabled,
    };
  })()`)
  check('q2 auto-advanced pager', second.pager, '2 / 2')
  check('q2 progress', second.progress, 'Question 2 of 2')
  check('q2 checkboxes', second.checkboxes, 3)
  check('q2 no radios', second.radios, 0)
  check('q2 advance label', second.advance, 'Submit')
  check('q2 submit stays enabled while unanswered', second.advanceDisabled, false)
  check('q2 pager next disabled', second.pagerNextDisabled, true)
  check('q2 pager prev enabled', second.pagerPrevDisabled, false)
  await shot('question-2-multiselect.png')

  // --- Validation is reachable: an enabled advance reports the missing answer -
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    card.querySelector('[data-q-submit]').click();
  })()`)
  await sleep(750)
  const unanswered = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    const feedback = card.querySelector('[data-q-feedback]');
    return {
      feedback: feedback?.textContent,
      groupInvalid: card.querySelector('.q-options')?.getAttribute('aria-invalid'),
      describedBy: card.querySelector('.q-options')?.getAttribute('aria-describedby') === feedback?.id,
      focusIsOption: !!document.activeElement && document.activeElement.classList.contains('q-input'),
      announced: document.getElementById('sr-announcer')?.textContent,
    };
  })()`)
  check('unanswered advance shows the error', unanswered.feedback, 'Please select an option or enter a custom answer.')
  check('error marks the group invalid', unanswered.groupInvalid, 'true')
  check('error is described by the feedback', unanswered.describedBy, true)
  check('error focuses the first option', unanswered.focusIsOption, true)
  check('error is announced politely', unanswered.announced, 'Please select an option or enter a custom answer.')

  // --- Back to question 1: single-select custom clears the choice -----------
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    card.querySelector('[data-q-prev]').click();
  })()`)
  await sleep(250)
  const back = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    const area = card.querySelector('.q-custom-input');
    area.value = 'Custom answer';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    const baseHeight = area.getBoundingClientRect().height;
    area.value = 'Custom answer\\nsecond line\\nthird line\\nfourth line';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    const grownHeight = area.getBoundingClientRect().height;
    area.value = 'Custom answer';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      pager: card.querySelector('.question-pager-text')?.textContent,
      selected: card.querySelectorAll('.q-option.is-selected').length,
      advanceDisabled: card.querySelector('[data-q-submit]')?.disabled,
      hasText: card.querySelector('.q-custom')?.classList.contains('has-text'),
      yielded: card.querySelector('.q-custom')?.classList.contains('is-yielded'),
      baseHeight,
      grownHeight,
    };
  })()`)
  check('back pager', back.pager, '1 / 2')
  check('custom clears single-select', back.selected, 0)
  check('custom enables advance', back.advanceDisabled, false)
  check('custom row marked typed', back.hasText, true)
  check('custom row not yielded', back.yielded, false)
  check('answer field grows with content', back.grownHeight > back.baseHeight, true)
  await shot('question-1-custom.png')

  // --- Next, pick a check, skip the last question -> send the batch ---------
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    card.querySelector('[data-q-submit]').click();
  })()`)
  await sleep(250)
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    card.querySelectorAll('.q-option')[0].click();
  })()`)
  await sleep(250)
  const lastMulti = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    return { checked: card.querySelectorAll('.q-input[type=checkbox]:checked').length, selectedRows: card.querySelectorAll('.q-option.is-selected').length };
  })()`)
  check('multi-select checked', lastMulti.checked, 1)
  check('multi-select no selection chrome', lastMulti.selectedRows, 0)
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    [...card.querySelectorAll('[data-q-skip]')].slice(-1)[0].click();
  })()`)
  await waitForExpression("!!document.querySelector('.question.is-resolved:not([data-question-source=\\\"history\\\"])')", 15000)
  await sleep(600)
  const resolved = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-resolved:not([data-question-source=\"history\"])');
    const card = list[list.length - 1];
    return {
      chip: card.querySelector('.question-status')?.textContent,
      answers: [...card.querySelectorAll('.q-answer-value')].map((n) => n.textContent),
      outcome: card.querySelector('.question-outcome span')?.textContent,
    };
  })()`)
  check('resolved chip', resolved.chip, 'Answered')
  check('resolved answers', resolved.answers, ['Other: Custom answer', 'Skipped'])
  check('resolved outcome', resolved.outcome, 'Answered')
  await shot('question-resolved.png')

  // A card answered in this visit stays open, and folds to one summary line.
  const cardState = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-resolved:not([data-question-source="history"])');
    const card = list[list.length - 1];
    const summary = card.querySelector('.card-summary');
    const body = card.querySelector('.card-body');
    return {
      summary: !!summary,
      expanded: summary?.getAttribute('aria-expanded'),
      bodyVisible: !!body && body.getClientRects().length > 0,
      preview: summary?.querySelector('.card-summary-sub')?.textContent,
    };
  })()`)
  check('a settled card offers a summary line', cardState.summary, true)
  check('a just-answered card stays open', cardState.expanded, 'true')
  check('the just-answered body is visible', cardState.bodyVisible, true)
  check('the summary previews the answer', /Custom answer/.test(cardState.preview || ''), true)
  const folded = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-resolved:not([data-question-source="history"])');
    const card = list[list.length - 1];
    const summary = card.querySelector('.card-summary');
    summary.click();
    const collapsed = !card.querySelector('.card-body').getClientRects().length;
    summary.click();
    const reopened = !!card.querySelector('.card-body').getClientRects().length;
    return { collapsed, reopened, expanded: summary.getAttribute('aria-expanded') };
  })()`)
  check('tapping the summary folds the settled card', folded.collapsed, true)
  check('tapping again reopens it', folded.reopened, true)
  check('the summary tracks its state', folded.expanded, 'true')

  // A settled card rebuilt from history starts folded (the scrollback stays clean).
  const historyCard = await evaluate(`(() => {
    const card = document.querySelector('.question.is-resolved[data-question-source="history"]');
    if (!card) return { present: false };
    return {
      present: true,
      summary: !!card.querySelector('.card-summary'),
      open: card.classList.contains('is-open'),
      bodyVisible: !!card.querySelector('.card-body')?.getClientRects().length,
    };
  })()`)
  check('a settled card from history renders its summary', historyCard.present && historyCard.summary, true)
  check('the history card body starts hidden', historyCard.bodyVisible, false)
  await dismissApproval()

  // --- Validation jump: skip the last question with an untouched earlier one -
  await ask('Deploy again please', '.question.is-pending')
  await sleep(700)
  // Clear the recommended pre-selection so question 1 is genuinely untouched.
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    const area = card.querySelector('.q-custom-input');
    area.value = 'x';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.value = '';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    card.querySelector('[data-q-next]').click();
  })()`)
  await sleep(250)
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    card.querySelector('[data-q-skip]').click();
  })()`)
  await sleep(750)
  const validation = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    const feedback = card.querySelector('[data-q-feedback]');
    return {
      pager: card.querySelector('.question-pager-text')?.textContent,
      feedback: feedback?.textContent,
      groupInvalid: card.querySelector('.q-options')?.getAttribute('aria-invalid'),
      announced: document.getElementById('sr-announcer')?.textContent,
    };
  })()`)
  check('skip validation jumps to first incomplete', validation.pager, '1 / 2')
  check('skip validation feedback', validation.feedback, 'Please complete this question first.')
  check('skip validation marks the group invalid', validation.groupInvalid, 'true')
  check('skip validation announces the error', validation.announced, 'Please complete this question first.')
  await shot('question-validation.png')

  // --- Dismiss the request with the close control ---------------------------
  const resolvedBefore = await evaluate("document.querySelectorAll('.question.is-resolved:not([data-question-source=\\\"history\\\"])').length")
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    card.querySelector('.q-close').click();
  })()`)
  await waitForExpression(`document.querySelectorAll('.question.is-resolved:not([data-question-source=\\\"history\\\"])').length > ${resolvedBefore}`, 15000)
  await sleep(400)
  const dismissed = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-resolved:not([data-question-source=\"history\"])');
    const card = list[list.length - 1];
    return card.querySelector('.question-status')?.textContent;
  })()`)
  check('dismiss resolves the card', dismissed, 'Skipped')
  await dismissApproval()

  // --- Plan review intent ---------------------------------------------------
  await ask('Plan the parity fix', '.question.is-pending')
  const planCard = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    return {
      hasPlanReview: !!card.querySelector('.plan-review'),
      strip: card.querySelector('.plan-review-strip-text')?.textContent,
      title: card.querySelector('.plan-review-title')?.textContent,
      toggle: card.querySelector('.plan-review-toggle')?.textContent,
      optionRows: card.querySelectorAll('.q-option').length,
    };
  })()`)
  check('plan review card', planCard.hasPlanReview, true)
  check('plan review strip', planCard.strip, 'Plan review')
  check('plan review title', planCard.title, 'Ship the question-card parity fix')
  check('plan review summary first', planCard.toggle, 'View plan')
  check('plan review no option rows', planCard.optionRows, 0)
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    card.querySelector('.plan-review-toggle').click();
  })()`)
  await sleep(250)
  const planOpen = await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    return {
      toggle: card.querySelector('.plan-review-toggle')?.textContent,
      headings: [...card.querySelectorAll('.plan-review-plan h1, .plan-review-plan h2')].map((n) => n.textContent),
      actions: [...card.querySelectorAll('.question-actions .btn')].map((n) => n.textContent),
    };
  })()`)
  check('plan review hides again', planOpen.toggle, 'Hide plan')
  check('plan review renders markdown', planOpen.headings, ['Ship the question-card parity fix', 'Steps'])
  check('plan review actions', planOpen.actions, ['Request changes', 'Approve'])
  await shot('plan-review.png')
  await evaluate(`(() => {
    const list = document.querySelectorAll('.question.is-pending');
    const card = list[list.length - 1];
    [...card.querySelectorAll('.question-actions .btn')].slice(-1)[0].click();
  })()`)
  await waitForExpression("!!document.querySelector('.question.is-resolved:not([data-question-source=\\\"history\\\"])')", 15000)
  if (failures.length) {
    console.log(`FAIL question UI parity (${failures.length} of ${checks}):\n- ${failures.join('\n- ')}`)
  } else {
    console.log(`PASS question UI parity (${checks} checks)`)
  }
  if (failures.length) process.exitCode = 1
} finally {
  mockChrome.kill()
  mock.kill()
}
