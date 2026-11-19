// Bridge-level check for the read-only subagent catalog. No Host, no network.
import assert from 'node:assert/strict'
import { createBridge } from '../bridge.js'

const log = { info() {}, warn() {}, error() {}, debug() {} }
const now = Date.now()
let observationsDisposed = 0
const parent = { session: { id: 's1' }, status: 'idle' }
const child = {
  session: { id: 's2', header: { origin: 'subagent', parentSessionId: 's1' } },
  status: 'running',
}
const agents = new Map([['s1', parent], ['s2', child]])

const summaries = [
  { sessionId: 's1', running: false, updatedAt: now, projections: { values: { title: 'Parent' } } },
  {
    sessionId: 's2',
    running: true,
    updatedAt: now,
    origin: 'subagent',
    parentSessionId: 's1',
    projections: { values: { title: 'Research the API' } },
  },
  {
    sessionId: 's3',
    running: false,
    updatedAt: now,
    origin: 'subagent',
    parentSessionId: 'other',
    projections: { values: { title: 'Other child' } },
  },
]
const services = {
  sessionController: { async list() { return { items: summaries } } },
  agents: { get: (id) => agents.get(id), list: () => [...agents.values()] },
  sessionQuery: {
    async observeSession(id) {
      if (id !== 's2') throw new Error('missing');
      return {
        header: { origin: 'subagent', parentSession: 's1' },
        inheritedEventCount: 1,
        events: [
          { type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'parent seed' }] } },
          { type: 'user/message', seq: 2, time: 2, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'child task' }] } },
        ],
        dispose() {
          observationsDisposed += 1;
        },
      };
    },
  },
  subagents: {
    async listDescendants(sessionId) {
      assert.equal(sessionId, 's1')
      return [{ id: 's2', parentId: 's1', depth: 1, createdAt: now - 3000, label: 'research', mode: 'continuable' }]
    },
  },
}

const bridge = createBridge({ get: (name) => services[name], on: () => () => {} }, { log })
try {
  const items = await bridge.listSubagents('s1')
  assert.equal(items.length, 1)
  const item = items[0]
  assert.equal(item.id, 's2')
  assert.equal(item.parentId, 's1')
  assert.equal(item.depth, 1)
  assert.equal(item.title, 'Research the API')
  assert.equal(item.mode, 'continuable')
  assert.equal(item.label, 'research')
  assert.equal(item.running, true)
  assert.equal(item.status, 'running')
  assert.ok(item.createdAt > 0)
  assert.deepEqual(await bridge.listSubagents('missing'), [])

  const transcript = await bridge.subagentHistory('s1', 's2', { limit: 50 })
  assert.equal(transcript.length, 1)
  assert.equal(transcript[0].text, 'child task')
  assert.deepEqual(await bridge.subagentHistory('other', 's2', { limit: 50 }), [])
  assert.equal(observationsDisposed, 2, 'each observation must be disposed')
} finally {
  bridge.dispose?.()
}

// Older deployments without the subagents service fall back to persisted
// summaries, still parent-scoped and origin-filtered.
const fallback = createBridge(
  {
    get: (name) => (name === 'subagents' ? undefined : services[name]),
    on: () => () => {},
  },
  { log },
)
try {
  const items = await fallback.listSubagents('s1')
  assert.equal(items.length, 1)
  assert.equal(items[0].id, 's2')
  assert.equal(items[0].mode, 'unknown')
} finally {
  fallback.dispose?.()
}

console.log('PASS subagent bridge (catalog, parent scoping, summary fallback)')
