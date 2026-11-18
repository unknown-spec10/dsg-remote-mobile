// Unit tests for the pairing/auth module. No Host, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAuth, equals } from '../../auth.js'

const log = { info() {}, warn() {}, error() {} }
const secret = (char) => char.repeat(32)

test('equals is constant-time-safe for mismatched input', () => {
  assert.equal(equals('abc', 'abc'), true)
  assert.equal(equals('abc', 'abd'), false)
  assert.equal(equals('abc', 'abcd'), false)
  assert.equal(equals(null, 'abc'), false)
})

test('token pairing is one-shot and rotates the token', () => {
  const auth = createAuth({ secret: secret('a'), log })
  const token = auth.status().token
  const first = auth.pairWithToken(token, 'Test UA', '127.0.0.1')
  assert.equal(first.ok, true)
  assert.equal(first.device.canApprove, true)
  const second = auth.pairWithToken(token, 'Test UA', '127.0.0.1')
  assert.equal(second.ok, false)
  assert.equal(second.error, 'invalid-token')
  assert.notEqual(auth.status().token, token)
})

test('PIN failures lock the address, then reject the correct PIN', () => {
  const auth = createAuth({
    secret: secret('b'),
    log,
    maxFailures: 2,
    failureWindowMs: 60_000,
  })
  const pin = auth.status().pin
  const wrong = pin === '0000' ? '1111' : '0000'
  assert.equal(auth.pairWithPin(wrong, 'UA', '10.0.0.9').ok, false)
  assert.equal(auth.pairWithPin(wrong, 'UA', '10.0.0.9').ok, false)
  const locked = auth.pairWithPin(pin, 'UA', '10.0.0.9')
  assert.equal(locked.ok, false)
  assert.equal(locked.error, 'rate-limited')
  // A different address is unaffected.
  assert.equal(auth.pairWithPin(pin, 'UA', '10.0.0.10').ok, true)
})

test('cookies verify, reject tampering and expire', async () => {
  const auth = createAuth({ secret: secret('c'), log, cookieTtlMs: 20 })
  const paired = auth.pairWithToken(auth.status().token, 'UA', '127.0.0.1')
  const value = auth.cookieValue(paired.device.id)
  const device = auth.deviceFromCookie(value)
  assert.ok(device)
  assert.equal(device.id, paired.device.id)
  assert.equal(auth.deviceFromCookie(value.slice(0, -1) + 'x'), null)
  assert.equal(auth.deviceFromCookie('not-a-cookie'), null)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(auth.deviceFromCookie(value), null)
})

test('state export/import keeps the approval flag and device identity', () => {
  const source = createAuth({ secret: secret('d'), log })
  const paired = source.pairWithToken(source.status().token, 'UA', '127.0.0.1')
  source.setCanApprove(paired.device.id, false)
  const state = source.exportState()

  const restored = createAuth({ secret: secret('d'), log })
  restored.importState(state)
  const devices = restored.devices()
  assert.equal(devices.length, 1)
  assert.equal(devices[0].id, paired.device.id)
  assert.equal(devices[0].canApprove, false)
})

test('a device can rename itself with a trimmed, bounded name', () => {
  const auth = createAuth({ secret: secret('e'), log })
  const paired = auth.pairWithToken(auth.status().token, 'UA', '127.0.0.1')
  const renamed = auth.renameDevice(paired.device.id, '  Kitchen   phone  ')
  assert.equal(renamed.name, 'Kitchen phone')
  assert.equal(auth.renameDevice(paired.device.id, '   '), null)
  assert.equal(auth.renameDevice('missing', 'Nope'), null)
  const long = auth.renameDevice(paired.device.id, 'x'.repeat(80))
  assert.equal(long.name.length, 40)
})
