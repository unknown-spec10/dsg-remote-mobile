// Decision-lock policy: even after the app is unlocked, an approval or answer
// requires a recent biometric verification. Pure and unit-testable.
export const DECISION_GRACE_MS = 2 * 60 * 1000

/**
 * @param {object} state app-lock state
 * @param {boolean} state.enabled lock configured for this device
 * @param {boolean} state.supported WebAuthn + secure context available
 * @param {string} state.credentialId stored credential
 * @param {boolean} state.locked overlay currently shown
 * @param {boolean} state.sessionVerified this page session was verified
 * @param {number} state.unlockedAt last successful verification timestamp
 * @param {number} [now] current clock
 * @param {number} [graceMs] how long one verification covers decisions
 */
export function decisionLockRequired(state, now = Date.now(), graceMs = DECISION_GRACE_MS) {
  if (!state || state.enabled !== true || state.supported !== true) return false
  if (!state.credentialId) return false
  if (state.locked === true || state.sessionVerified !== true) return true
  return now - (Number(state.unlockedAt) || 0) > graceMs
}
