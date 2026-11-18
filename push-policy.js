// Per-device Web Push policy. Evaluated by the Host so preferences still work
// when the phone page is closed. Pure and unit-testable.
export const DEFAULT_PUSH_PREFS = Object.freeze({
  muted: false,
  decisionsOnly: false,
  quietStart: null,
  quietEnd: null,
  utcOffsetMinutes: 0,
})

function hour(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0 || n > 23) return null
  return n
}

export function normalizePushPrefs(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const offset = Number(input.utcOffsetMinutes)
  const start = hour(input.quietStart)
  const end = hour(input.quietEnd)
  return {
    muted: input.muted === true,
    decisionsOnly: input.decisionsOnly === true,
    quietStart: start,
    quietEnd: end,
    utcOffsetMinutes:
      Number.isFinite(offset) && Math.abs(offset) <= 14 * 60 ? Math.round(offset) : 0,
  }
}

function localHour(prefs, now) {
  const shifted = new Date(now + (Number(prefs.utcOffsetMinutes) || 0) * 60_000)
  return shifted.getUTCHours()
}

export function inQuietHours(prefs, now = Date.now()) {
  const start = prefs?.quietStart
  const end = prefs?.quietEnd
  if (!Number.isInteger(start) || !Number.isInteger(end) || start === end) return false
  const h = localHour(prefs, now)
  if (start < end) return h >= start && h < end
  return h >= start || h < end
}

/** @param {'approval'|'question'|'reply'|'step'|'test'|string} kind */
export function pushAllowed(prefs, kind, now = Date.now()) {
  if (!prefs) return true
  // A test push must always prove delivery, whatever the preferences say.
  if (kind === 'test') return true
  if (prefs.muted === true) return false
  if (prefs.decisionsOnly === true && kind !== 'approval' && kind !== 'question') {
    return false
  }
  if (inQuietHours(prefs, now)) return false
  return true
}
