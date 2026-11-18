// Live check for branching from a message: creates a throwaway session, sends
// one tiny prompt, then forks at the user message's event sequence (the exact
// frame the phone's "Branch from here" sends). Archives both sessions and
// revokes its own device. Costs one small model call.
import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = 'http://127.0.0.1:3456'
const KEY_PATH = join(homedir(), '.dsh', 'remote-mobile-state.json.desk-key')
const key = readFileSync(KEY_PATH, 'utf8').trim()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const log = (...args) => console.log('[live]', ...args)

function fail(message) {
  throw new Error(message)
}

function expect(value, message) {
  if (!value) fail(message)
}

function encodeFrame(value) {
  const payload = Buffer.from(JSON.stringify(value), 'utf8')
  const mask = randomBytes(4)
  const masked = Buffer.from(payload)
  for (let i = 0; i < masked.length; i += 1) masked[i] ^= mask[i % 4]
  let header
  if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length])
  else {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 0x80 | 126
    header.writeUInt16BE(payload.length, 2)
  }
  return Buffer.concat([header, mask, masked])
}

function openSocket(cookie) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: '127.0.0.1',
      port: 3456,
      path: '/ws',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
        Cookie: cookie,
      },
    })
    request.on('response', (res) => reject(new Error(`upgrade refused: ${res.statusCode}`)))
    request.on('upgrade', (res, socket, head) => {
      if (head && head.length > 0) socket.unshift(head)
      let buffer = Buffer.alloc(0)
      const queue = []
      const waiters = []
      const push = (value) => {
        const waiter = waiters.shift()
        if (waiter) waiter(value)
        else queue.push(value)
      }
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk])
        while (buffer.length >= 2) {
          const opcode = buffer[0] & 0x0f
          let length = buffer[1] & 0x7f
          let offset = 2
          if (length === 126) {
            if (buffer.length < 4) return
            length = buffer.readUInt16BE(2)
            offset = 4
          } else if (length === 127) {
            if (buffer.length < 10) return
            length = Number(buffer.readBigUInt64BE(2))
            offset = 10
          }
          if (buffer.length < offset + length) return
          const payload = buffer.subarray(offset, offset + length)
          buffer = buffer.subarray(offset + length)
          if (opcode === 0x1) push(JSON.parse(payload.toString('utf8')))
          if (opcode === 0x9) socket.write(Buffer.from([0x8a, 0]))
        }
      })
      socket.on('error', reject)
      resolve({
        next: (timeoutMs = 5000) => new Promise((res, rej) => {
          if (queue.length > 0) {
            res(queue.shift())
            return
          }
          const timer = setTimeout(() => rej(new Error('ws timeout waiting for frame')), timeoutMs)
          waiters.push((value) => {
            clearTimeout(timer)
            res(value)
          })
        }),
        send: (value) => socket.write(encodeFrame(value)),
        close: () => socket.end(),
      })
    })
    request.on('error', reject)
    request.end()
  })
}

async function nextOfTypes(client, types, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const remaining = Math.max(1, deadline - Date.now())
    const frame = await client.next(remaining)
    if (frame && types.includes(frame.type)) return frame
    if (Date.now() >= deadline) fail(`timed out waiting for ${types.join(' or ')}`)
  }
}

async function main() {
  const stamp = Date.now()
  const status = await (await fetch(`${BASE}/api/desktop/status?key=${key}`)).json()
  expect(status.enabled === true, 'remote access is disabled')
  const token = new URL(status.url).searchParams.get('t')
  expect(token, 'desktop status did not expose a pairing token')

  const paired = await fetch(`${BASE}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  expect(paired.status === 200, `pair failed: ${paired.status}`)
  const cookie = (paired.headers.get('set-cookie') ?? '').split(';')[0]
  expect(cookie.startsWith('dsh_rm_session='), 'pair did not set the session cookie')

  const client = await openSocket(cookie)
  let deviceId = null
  let createdId = null
  let forkId = null
  try {
    const ready = await nextOfTypes(client, ['ready'])
    deviceId = ready.device?.id ?? null

    client.send({ type: 'sessions.create', cwd: tmpdir() })
    const created = await nextOfTypes(client, ['sessions'])
    createdId = created.activeSessionId
    expect(typeof createdId === 'string', 'sessions.create did not activate a session')
    log(`created ${createdId}`)
    client.send({ type: 'session.rename', sessionId: createdId, title: `Branch test ${stamp}` })
    await nextOfTypes(client, ['session.updated'])

    client.send({
      type: 'prompt',
      sessionId: createdId,
      requestId: randomUUID(),
      text: 'Reply with exactly: OK',
    })
    await nextOfTypes(client, ['assistant.end'], 120000)
    await sleep(800)
    log('turn completed')

    client.send({ type: 'history.load', sessionId: createdId, limit: 20 })
    const history = await nextOfTypes(client, ['history'], 20000)
    const sequenced = (history.items ?? []).filter((item) => /^seq:\d+$/.test(String(item.id || '')))
    const userItem = [...sequenced].reverse().find((item) => item.kind === 'user')
    expect(userItem, 'no durable user message in history')
    const atSeq = Number(userItem.id.slice(4))
    log(`branching at ${userItem.id}`)

    for (let attempt = 0; attempt < 4 && !forkId; attempt += 1) {
      client.send({ type: 'session.fork', sessionId: createdId, atSeq })
      const frame = await nextOfTypes(client, ['session.opened', 'error'], 30000)
      if (frame.type === 'error') {
        if (frame.code === 'bad-request' && attempt < 3) {
          log(`fork retry after: ${frame.message}`)
          await sleep(1200)
          continue
        }
        fail(`fork at seq ${atSeq} failed: ${frame.code} ${frame.message}`)
      }
      forkId = frame.session?.id ?? null
      expect(forkId && forkId !== createdId, 'fork did not open a different session')
      const forked = (frame.history ?? []).filter((item) => /^seq:\d+$/.test(String(item.id || '')))
      expect(forked.some((item) => item.id === userItem.id), 'fork history is missing the boundary message')
      for (const item of forked) {
        expect(Number(item.id.slice(4)) <= atSeq, `fork history leaked seq ${item.id} past ${atSeq}`)
      }
      log(`forked ${forkId}; boundary respected`)
    }
    expect(forkId, 'fork never opened')

    client.send({ type: 'session.archive', sessionId: forkId })
    await nextOfTypes(client, ['session.archived'])
    client.send({ type: 'session.archive', sessionId: createdId })
    await nextOfTypes(client, ['session.archived'])
    log('throwaway sessions archived')

    console.log('PASS live branch-from-message (session.fork atSeq)')
  } finally {
    client.close()
    if (deviceId) {
      await fetch(`${BASE}/api/desktop/revoke?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deviceId }),
      }).catch(() => {})
    }
  }
}

main().catch((error) => {
  console.error('FAIL', error instanceof Error ? error.message : error)
  process.exitCode = 1
})
