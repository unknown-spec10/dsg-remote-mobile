// Live check for the project-grouping frames against the INSTALLED plugin.
//
// The bug this guards: `sessions.create` sent only `cwd`, and DSH files a
// session under a project only when creation names the Workspace, so a chat
// created from the phone appeared as **Ungrouped** on the desktop even when its
// directory was a registered project root.
//
// This probe is deliberately non-destructive: it never creates a session in a
// real project and never moves a real session between projects. It proves the
// new frames are dispatched and validated by the running Host, and that a
// refused request leaves grouping untouched. The success paths are covered
// deterministically by `dev/server-smoke.mjs` and `dev/changes-bridge-check.mjs`.
//
// Pairs a temporary device with the desktop token and revokes it afterwards.
import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { randomBytes } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = 'http://127.0.0.1:3456'
const KEY_PATH = join(homedir(), '.dsh', 'remote-mobile-state.json.desk-key')
const key = readFileSync(KEY_PATH, 'utf8').trim()
const MISSING_WORKSPACE = 'ws-phone-live-missing'

const log = (...args) => console.log('[live]', ...args)

function expect(value, message) {
  if (!value) throw new Error(message)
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

async function nextOfTypes(client, types, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const remaining = Math.max(1, deadline - Date.now())
    const frame = await client.next(remaining)
    if (frame && types.includes(frame.type)) return frame
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${types.join(' or ')}`)
  }
}

async function main() {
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
  try {
    const ready = await nextOfTypes(client, ['ready'])
    deviceId = ready.device?.id ?? null
    const workspaces = Array.isArray(ready.workspaces) ? ready.workspaces : []
    const sessions = Array.isArray(ready.sessions) ? ready.sessions : []
    expect(workspaces.length > 0, 'this Host reported no project workspaces; grouping cannot be checked')
    expect(
      workspaces.every((ws) => typeof ws.id === 'string' && typeof ws.path === 'string'),
      'workspace rows must carry id + path',
    )
    log(`${workspaces.length} projects, ${sessions.length} sessions`)

    // A project create must reach the Host and be validated before it touches
    // anything: an unknown project is an error, not an ungrouped session.
    client.send({ type: 'sessions.create', workspaceId: MISSING_WORKSPACE })
    const createError = await nextOfTypes(client, ['error'])
    expect(createError.code === 'not-found', `unknown project create should be not-found, got ${createError.code}`)

    // `workspaceId` wins over `cwd` (the Host rejects sending both), so this
    // must also fail instead of silently creating a cwd-only session.
    client.send({ type: 'sessions.create', workspaceId: MISSING_WORKSPACE, cwd: tmpdir() })
    const createBothError = await nextOfTypes(client, ['error'])
    expect(createBothError.code === 'not-found', `project+cwd create should be not-found, got ${createBothError.code}`)

    client.send({ type: 'sessions.list' })
    const afterCreate = await nextOfTypes(client, ['sessions'])
    expect(
      afterCreate.sessions.length === sessions.length,
      `a refused create must not create a session (${sessions.length} -> ${afterCreate.sessions.length})`,
    )
    log('refused creates leave the session list untouched')

    // Attach is dispatched and validated; a refused move must not change the
    // session's existing project.
    const grouped = afterCreate.sessions.find((item) => item && typeof item.workspaceId === 'string' && item.workspaceId)
    if (!grouped) {
      log('attach checks skipped (no grouped session on this Host)')
    } else {
      client.send({ type: 'session.attach', sessionId: grouped.id, workspaceId: MISSING_WORKSPACE })
      const attachMissing = await nextOfTypes(client, ['error'])
      expect(attachMissing.code === 'not-found', `unknown project attach should be not-found, got ${attachMissing.code}`)

      const other = workspaces.find((ws) => ws.id !== grouped.workspaceId)
      if (other) {
        client.send({ type: 'session.attach', sessionId: grouped.id, workspaceId: other.id })
        const attachMisfiled = await nextOfTypes(client, ['error'])
        expect(
          attachMisfiled.code === 'bad-request',
          `attach to a different project root should be bad-request, got ${attachMisfiled.code}`,
        )
        expect(
          !/\\\\|:\//.test(attachMisfiled.message ?? ''),
          'the refusal must not echo Host paths',
        )
        log('a session cannot join a project that is not its folder')
      } else {
        log('misfiled attach check skipped (only one project on this Host)')
      }

      // Idempotent success path: re-attaching to the current project answers
      // `session.attached` and leaves grouping as it was.
      client.send({ type: 'session.attach', sessionId: grouped.id, workspaceId: grouped.workspaceId })
      const attached = await nextOfTypes(client, ['session.attached'])
      expect(attached.sessionId === grouped.id, 'session.attached carries the wrong session')
      expect(attached.workspaceId === grouped.workspaceId, 'session.attached carries the wrong project')
      const afterAttach = await nextOfTypes(client, ['sessions'])
      const row = afterAttach.sessions.find((item) => item.id === grouped.id)
      expect(row && row.workspaceId === grouped.workspaceId, 're-attaching must not move the session')
      log('idempotent attach OK')
    }

    log(`refused-create guard OK (workspace ${MISSING_WORKSPACE} stays unknown)`)
    console.log('PASS live project grouping (create validation, attach validation, no mutation)')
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
