// Error taxonomy for the phone shell: protocol code -> message/action, plus an
// opt-in debug hook for swallowed failures (?debug=1). No DOM, no state.
const FALLBACK_MESSAGE = 'The Harness reported an error.'
const ACTIONS = {
  'not-live': 'Open the session on the desktop to make it live.',
  forbidden: 'This device is not allowed to do that.',
  unavailable: 'That feature is unavailable on this deployment.',
  'not-found': 'That item is no longer available.',
  'bad-request': 'The Host rejected the request.',
  internal: 'The Host hit an internal error.',
}

let debugEnabled = false

export function setDebugLogging(enabled) {
  debugEnabled = enabled === true
}

export function isDebugLogging() {
  return debugEnabled
}

export function describeServerError(frame) {
  const code = frame && typeof frame.code === 'string' && frame.code.length > 0 ? frame.code : 'internal'
  const message = frame && typeof frame.message === 'string' && frame.message.length > 0
    ? frame.message
    : FALLBACK_MESSAGE
  return { code, message, action: ACTIONS[code] ?? null }
}

/**
 * Record a failure that the UI intentionally degrades over. Disabled unless the
 * page was opened with ?debug=1 so normal use never logs conversation content.
 */
export function debugError(scope, detail) {
  if (!debugEnabled) return
  try {
    console.warn('[dsh-remote]', scope, detail)
  } catch {
    /* a console failure must never break the caller */
  }
}
