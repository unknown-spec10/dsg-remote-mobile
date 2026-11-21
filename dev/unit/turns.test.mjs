// Transcript grouping: tools must fold into their turn whatever order the Host
// recorded them in. DSH writes `tool/start`/`tool/end` events as they happen and
// the assistant prose row only when the turn's text is known, so durable history
// arrives as [tools, assistant] while a live stream produces [assistant, tools].
import test from 'node:test'
import assert from 'node:assert/strict'
import { groupTurns } from '../../mobile/model/turns.js'

const user = { kind: 'user', id: 'u1', text: 'hi' }
const assistant = (id) => ({ kind: 'assistant', id, text: 'answer ' + id })
const tool = (id) => ({ kind: 'tool', id, name: 'pwsh', ok: true })
const question = { kind: 'question', id: 'q1' }

test('durable ordering folds tools into the assistant row that closes the turn', () => {
  const blocks = groupTurns([user, tool('t1'), tool('t2'), assistant('a1')])
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].kind, 'item')
  assert.equal(blocks[1].kind, 'turn')
  assert.equal(blocks[1].assistant.id, 'a1')
  assert.deepEqual(blocks[1].tools.map((entry) => entry.id), ['t1', 't2'])
})

test('live ordering keeps tools with the assistant row they follow', () => {
  const blocks = groupTurns([assistant('a1'), tool('t1'), tool('t2')])
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].assistant.id, 'a1')
  assert.deepEqual(blocks[0].tools.map((entry) => entry.id), ['t1', 't2'])
})

test('a second assistant row starts a new turn', () => {
  const blocks = groupTurns([assistant('a1'), tool('t1'), assistant('a2'), tool('t2')])
  assert.equal(blocks.length, 2)
  assert.deepEqual(blocks[0].tools.map((entry) => entry.id), ['t1'])
  assert.equal(blocks[1].assistant.id, 'a2')
  assert.deepEqual(blocks[1].tools.map((entry) => entry.id), ['t2'])
})

test('tools without any assistant row become an assistant-less turn', () => {
  const blocks = groupTurns([tool('t1'), tool('t2')])
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].kind, 'turn')
  assert.equal(blocks[0].assistant, null)
  assert.equal(blocks[0].tools.length, 2)
})

test('an interaction boundary closes the turn', () => {
  const blocks = groupTurns([assistant('a1'), tool('t1'), question, tool('t2'), assistant('a2')])
  assert.deepEqual(
    blocks.map((block) => (block.kind === 'item' ? block.item.kind : block.assistant?.id ?? 'tools')),
    ['a1', 'question', 'a2'],
  )
  assert.deepEqual(blocks[0].tools.map((entry) => entry.id), ['t1'])
  assert.deepEqual(blocks[2].tools.map((entry) => entry.id), ['t2'])
})

test('turns without tools stay single blocks', () => {
  const blocks = groupTurns([user, assistant('a1')])
  assert.equal(blocks.length, 2)
  assert.deepEqual(blocks[1].tools, [])
})

test('empty and junk input is tolerated', () => {
  assert.deepEqual(groupTurns([]), [])
  assert.deepEqual(groupTurns(null), [])
  const blocks = groupTurns([null, undefined, assistant('a1'), { kind: 'tool' }])
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].tools.length, 1)
})
