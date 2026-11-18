// Unit tests for the away-summary module (pure).
import test from 'node:test'
import assert from 'node:assert/strict'
import { AWAY_MIN_MS, awayHeadline, summarizeAway } from '../../mobile/lib/away.js'

test('short or empty absences produce no recap', () => {
  assert.equal(summarizeAway({ approvals: 1 }, AWAY_MIN_MS - 1), null)
  assert.equal(summarizeAway({ approvals: 0, questions: 0, finished: 0, errors: 0 }, 60_000), null)
  assert.equal(summarizeAway({ approvals: 1 }, Number.NaN), null)
})

test('counts are summed and the window is anchored to now', () => {
  const summary = summarizeAway(
    { approvals: 2, questions: 1, finished: 3, errors: 1 },
    120_000,
    1_000_000
  )
  assert.deepEqual(summary, {
    durationMs: 120_000,
    since: 880_000,
    approvals: 2,
    questions: 1,
    finished: 3,
    errors: 1,
    total: 7,
  })
})

test('headline prioritizes decisions, then errors, then finished turns', () => {
  assert.equal(
    awayHeadline({ approvals: 2, questions: 1, finished: 4, errors: 3 }),
    '2 approvals and 1 question need you'
  )
  assert.equal(
    awayHeadline({ approvals: 1, questions: 0, finished: 4, errors: 0 }),
    '1 approval needs you'
  )
  assert.equal(
    awayHeadline({ approvals: 0, questions: 0, finished: 4, errors: 2 }),
    '2 runs hit an error'
  )
  assert.equal(
    awayHeadline({ approvals: 0, questions: 0, finished: 1, errors: 0 }),
    '1 turn finished'
  )
  assert.equal(awayHeadline(null), '')
})

test('the minimum absence is fifteen seconds', () => {
  assert.equal(AWAY_MIN_MS, 15_000)
})
