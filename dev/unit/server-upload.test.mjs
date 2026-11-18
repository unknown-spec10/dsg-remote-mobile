// Unit test for the HTTP upload path: cookie gate, byte transfer and metadata.
// Starts the real server with a fake bridge; no Host and no network beyond loopback.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RemoteMobileServer } from '../../server.js'

const log = { info() {}, warn() {}, error() {} }

function fakeBridge() {
  const uploads = []
  return {
    uploads,
    async listSessions() { return [] },
    async saveUpload(sessionId, upload) {
      uploads.push({ sessionId, upload })
      return {
        ok: true,
        name: upload.name,
        path: `/tmp/${sessionId}/${upload.name}`,
        relativePath: upload.name,
        size: upload.data.length,
        mediaType: upload.mediaType,
      }
    },
    subscribe() { return () => {} },
    dispose() {},
  }
}

async function withServer(run) {
  const home = mkdtempSync(join(tmpdir(), 'rm-upload-unit-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const bridge = fakeBridge()
  const server = new RemoteMobileServer({ logger: log }, { host: '127.0.0.1', port: 0 }, bridge, log)
  await server.start()
  try {
    await run({ server, bridge, base: `http://127.0.0.1:${server.port}` })
  } finally {
    await server.stop()
    process.env.DSH_HOME = previous
    try { rmSync(home, { recursive: true, force: true }) } catch { /* best effort */ }
  }
}

async function pair(base, server) {
  const token = server.auth.status().token
  const response = await fetch(`${base}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  assert.equal(response.status, 200)
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0]
  assert.ok(cookie.startsWith('dsh_rm_session='))
  return cookie
}

test('upload rejects a missing cookie', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/api/upload`, {
      method: 'POST',
      headers: {
        'x-dsh-session': 's1',
        'x-dsh-filename': 'note.txt',
        'x-dsh-media-type': 'text/plain',
      },
      body: 'hello',
    })
    assert.equal(response.status, 401)
  })
})

test('upload rejects a missing session header', async () => {
  await withServer(async ({ base, server }) => {
    const cookie = await pair(base, server)
    const response = await fetch(`${base}/api/upload`, {
      method: 'POST',
      headers: { cookie, 'x-dsh-filename': 'note.txt' },
      body: 'hello',
    })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'missing-session' })
  })
})

test('upload transfers the exact bytes and returns bridge metadata', async () => {
  await withServer(async ({ base, server, bridge }) => {
    const cookie = await pair(base, server)
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0a, 0x1a, 0x0a, 0x00])
    const response = await fetch(`${base}/api/upload`, {
      method: 'POST',
      headers: {
        cookie,
        'x-dsh-session': 's1',
        'x-dsh-filename': 'pixel.png',
        'x-dsh-media-type': 'image/png',
      },
      body: bytes,
    })
    assert.equal(response.status, 200)
    const stored = await response.json()
    assert.equal(stored.path, '/tmp/s1/pixel.png')
    assert.equal(stored.size, bytes.length)
    assert.equal(stored.mediaType, 'image/png')

    assert.equal(bridge.uploads.length, 1)
    const call = bridge.uploads[0]
    assert.equal(call.sessionId, 's1')
    assert.equal(call.upload.name, 'pixel.png')
    assert.ok(Buffer.isBuffer(call.upload.data))
    assert.deepEqual([...call.upload.data], [...bytes])
  })
})

test('push preferences round-trip for the paired device', async () => {
  await withServer(async ({ base, server }) => {
    const cookie = await pair(base, server)
    const before = await fetch(`${base}/api/push/prefs`, { headers: { cookie } })
    assert.equal(before.status, 200)
    assert.equal((await before.json()).prefs.muted, false)

    const saved = await fetch(`${base}/api/push/prefs`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ muted: true, decisionsOnly: true, quietStart: 22, quietEnd: 7, utcOffsetMinutes: 330 }),
    })
    assert.equal(saved.status, 200)
    const prefs = (await saved.json()).prefs
    assert.equal(prefs.muted, true)
    assert.equal(prefs.decisionsOnly, true)
    assert.equal(prefs.quietStart, 22)
    assert.equal(prefs.quietEnd, 7)

    const after = await fetch(`${base}/api/push/prefs`, { headers: { cookie } })
    assert.deepEqual((await after.json()).prefs, prefs)

    const anonymous = await fetch(`${base}/api/push/prefs`)
    assert.equal(anonymous.status, 401)
  })
})

test('devices list marks the current phone and rename updates it', async () => {
  await withServer(async ({ base, server }) => {
    const cookie = await pair(base, server)
    const listed = await fetch(`${base}/api/devices`, { headers: { cookie } })
    assert.equal(listed.status, 200)
    const devices = (await listed.json()).devices
    assert.equal(devices.length, 1)
    assert.equal(devices[0].current, true)

    const renamed = await fetch(`${base}/api/devices/name`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '  Test phone  ' }),
    })
    assert.equal(renamed.status, 200)
    assert.equal((await renamed.json()).device.name, 'Test phone')

    const again = await fetch(`${base}/api/devices`, { headers: { cookie } })
    assert.equal((await again.json()).devices[0].name, 'Test phone')

    const anonymous = await fetch(`${base}/api/devices`)
    assert.equal(anonymous.status, 401)
  })
})
