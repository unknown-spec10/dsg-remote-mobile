// Pure away-summary formatting. The SPA tracks event counts while hidden;
// this module decides whether the return is worth a recap and how to phrase it.
export const AWAY_MIN_MS = 15 * 1000

export function summarizeAway(events, durationMs, now = Date.now()) {
  const approvals = Number(events?.approvals) || 0
  const questions = Number(events?.questions) || 0
  const finished = Number(events?.finished) || 0
  const errors = Number(events?.errors) || 0
  const total = approvals + questions + finished + errors
  if (!Number.isFinite(durationMs) || durationMs < AWAY_MIN_MS || total === 0) return null
  return {
    durationMs,
    since: now - durationMs,
    approvals,
    questions,
    finished,
    errors,
    total,
  }
}

export function awayHeadline(summary) {
  if (!summary) return ''
  if (summary.approvals > 0 && summary.questions > 0) {
    return (
      summary.approvals +
      ' approval' +
      (summary.approvals === 1 ? '' : 's') +
      ' and ' +
      summary.questions +
      ' question' +
      (summary.questions === 1 ? '' : 's') +
      ' need you'
    )
  }
  if (summary.approvals > 0) {
    return summary.approvals + ' approval' + (summary.approvals === 1 ? ' needs' : 's need') + ' you'
  }
  if (summary.questions > 0) {
    return summary.questions + ' question' + (summary.questions === 1 ? ' needs' : 's need') + ' you'
  }
  if (summary.errors > 0) return summary.errors + ' run' + (summary.errors === 1 ? '' : 's') + ' hit an error'
  return summary.finished + ' turn' + (summary.finished === 1 ? '' : 's') + ' finished'
}
