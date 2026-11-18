// Unit tests for the Web Push preference policy (pure).
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PUSH_PREFS,
  inQuietHours,
  normalizePushPrefs,
  pushAllowed,
} from '../../push-policy.js'

// 2026-01-15T12:00:00Z
const NOON = Date.UTC(2026, 0, 15, 12, 0, 0)

test('defaults allow every kind', () => {
  for (const kind of ['approval', 'question', 'reply', 'step', 'test']) {
    assert.equal(pushAllowed(DEFAULT_PUSH_PREFS, kind, NOON), true)
  }
})

test('mute silences everything except the test push', () => {
  const prefs = { ...DEFAULT_PUSH_PREFS, muted: true }
  assert.equal(pushAllowed(prefs, 'approval', NOON), false)
  assert.equal(pushAllowed(prefs, 'reply', NOON), false)
  assert.equal(pushAllowed(prefs, 'test', NOON), true)
})

test('decisions-only keeps approvals and questions', () => {
  const prefs = { ...DEFAULT_PUSH_PREFS, decisionsOnly: true }
  assert.equal(pushAllowed(prefs, 'approval', NOON), true)
  assert.equal(pushAllowed(prefs, 'question', NOON), true)
  assert.equal(pushAllowed(prefs, 'reply', NOON), false)
  assert.equal(pushAllowed(prefs, 'step', NOON), false)
})

test('quiet hours wrap across midnight and honor the offset', () => {
  const prefs = {
    ...DEFAULT_PUSH_PREFS,
    quietStart: 22,
    quietEnd: 7,
    utcOffsetMinutes: 0,
  }
  assert.equal(inQuietHours(prefs, Date.UTC(2026, 0, 15, 23, 0)), true)
  assert.equal(inQuietHours(prefs, Date.UTC(2026, 0, 15, 3, 0)), true)
  assert.equal(inQuietHours(prefs, Date.UTC(2026, 0, 15, 12, 0)), false)
  // UTC+05:30: 23:30 UTC is 05:00 local, still quiet.
  assert.equal(
    inQuietHours({ ...prefs, utcOffsetMinutes: 330 }, Date.UTC(2026, 0, 15, 23, 30)),
    true
  )
  assert.equal(pushAllowed(prefs, 'reply', Date.UTC(2026, 0, 15, 23, 0)), false)
  assert.equal(pushAllowed(prefs, 'test', Date.UTC(2026, 0, 15, 23, 0)), true)
})

test('normalization clamps hours and offsets', () => {
  assert.deepEqual(normalizePushPrefs({}), DEFAULT_PUSH_PREFS)
  assert.deepEqual(
    normalizePushPrefs({
      muted: 1,
      decisionsOnly: true,
      quietStart: 25,
      quietEnd: '7',
      utcOffsetMinutes: 9999,
    }),
    {
      muted: false,
      decisionsOnly: true,
      quietStart: null,
      quietEnd: 7,
      utcOffsetMinutes: 0,
    }
  )
  assert.equal(normalizePushPrefs({ quietStart: 22, quietEnd: 7 }).quietStart, 22)
  assert.equal(normalizePushPrefs({ quietStart: 22, quietEnd: 7 }).quietEnd, 7)
})
