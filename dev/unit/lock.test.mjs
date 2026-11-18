// Unit tests for the decision-lock policy (pure).
import test from 'node:test'
import assert from 'node:assert/strict'
import { DECISION_GRACE_MS, decisionLockRequired } from '../../mobile/lib/lock.js'

const base = {
  enabled: true,
  supported: true,
  credentialId: 'cred-1',
  locked: false,
  sessionVerified: true,
  unlockedAt: 1_000_000,
  now: 1_000_000,
}

test('no lock configured or no WebAuthn means decisions are free', () => {
  assert.equal(decisionLockRequired({ ...base, enabled: false }), false)
  assert.equal(decisionLockRequired({ ...base, supported: false }), false)
  assert.equal(decisionLockRequired({ ...base, credentialId: '' }), false)
  assert.equal(decisionLockRequired(null), false)
})

test('a locked or unverified session always requires a check', () => {
  assert.equal(decisionLockRequired({ ...base, locked: true }), true)
  assert.equal(decisionLockRequired({ ...base, sessionVerified: false }), true)
})

test('a recent unlock covers decisions inside the grace window', () => {
  assert.equal(
    decisionLockRequired(base, base.unlockedAt + DECISION_GRACE_MS),
    false
  )
  assert.equal(
    decisionLockRequired(base, base.unlockedAt + DECISION_GRACE_MS - 1),
    false
  )
  assert.equal(decisionLockRequired(base, base.unlockedAt + 1), false)
})

test('a stale unlock requires a fresh check', () => {
  assert.equal(
    decisionLockRequired(base, base.unlockedAt + DECISION_GRACE_MS + 1),
    true
  )
  assert.equal(decisionLockRequired({ ...base, unlockedAt: 0 }, DECISION_GRACE_MS + 1), true)
})

test('the default grace is two minutes', () => {
  assert.equal(DECISION_GRACE_MS, 2 * 60 * 1000)
})
