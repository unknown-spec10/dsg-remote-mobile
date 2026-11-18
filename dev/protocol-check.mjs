// Protocol parity check: the server and the dev mock must expose the same
// client frame surface, and that surface must match the shared catalog and
// PROTOCOL.md. Deterministic, no Host.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { CLIENT_FRAME_TYPES, HISTORY_MAX_LIMIT } from '../protocol.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (name) => readFileSync(join(root, name), 'utf8')

const frameCases = (source) =>
  [...new Set([...source.matchAll(/case '([a-z][a-z0-9.]+)':/g)].map((match) => match[1]))].sort()

const serverSource = read('server.js')
const frameDir = join(root, 'server/frames')
const frameFiles = readdirSync(frameDir).filter((name) => name.endsWith('.js'))
const frameSources = frameFiles
  .map((name) => readFileSync(join(frameDir, name), 'utf8'))
  .join('\n')
const serverFrames = [...new Set(
  [...frameSources.matchAll(/^  '([a-z][a-z0-9.]+)': '(on[A-Za-z0-9]+Frame)',$/gm)].map((match) => match[1]),
)].sort()
const mockFrames = frameCases(read('mobile/mock-server.js'))

assert.equal(new Set(CLIENT_FRAME_TYPES).size, CLIENT_FRAME_TYPES.length, 'the catalog must not duplicate a frame')
assert.deepEqual([...CLIENT_FRAME_TYPES].sort(), CLIENT_FRAME_TYPES, 'the catalog must be sorted')
assert.deepEqual(serverFrames, [...CLIENT_FRAME_TYPES], 'server.js dispatches a different frame set')
assert.deepEqual(mockFrames, [...CLIENT_FRAME_TYPES], 'the mock handles a different frame set')

// Every mapped method must exist in a frame module (mixed into the prototype).
for (const match of frameSources.matchAll(/^  '([a-z][a-z0-9.]+)': '(on[A-Za-z0-9]+Frame)',$/gm)) {
  assert.ok(
    frameSources.includes(`async ${match[2]}(`),
    `frame ${match[1]} maps to a missing method ${match[2]}`,
  )
}

const protocol = read('PROTOCOL.md')
for (const type of CLIENT_FRAME_TYPES) {
  assert.ok(
    protocol.includes(`"type": "${type}"`),
    `PROTOCOL.md does not document the client frame ${type}`,
  )
}
assert.match(protocol, new RegExp(`limit 1\\.\\.${HISTORY_MAX_LIMIT}`), 'PROTOCOL.md limit range is stale')

assert.match(serverSource, /from '\.\/protocol\.js'/, 'server.js must import the shared protocol module')
assert.match(read('mobile/mock-server.js'), /from '\.\.\/protocol\.js'/, 'the mock must import the shared protocol module')
assert.match(serverSource, /HISTORY_MAX_LIMIT/, 'server.js must use the shared history limit')
assert.match(read('mobile/mock-server.js'), /HISTORY_MAX_LIMIT/, 'the mock must use the shared history limit')

console.log(
  `PASS protocol parity (${CLIENT_FRAME_TYPES.length} client frames, ${frameFiles.length} handler modules, server = mock = catalog = PROTOCOL)`,
)
