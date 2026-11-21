// Static sanity check for the zero-dependency phone SPA.
//
// This catches the class of regression that a browser would otherwise be the
// only place to notice: a helper that is called but never defined (ReferenceError
// during boot), and a version bump that updates index.html but not the service
// worker (or vice versa), which leaves installed phones on a mixed shell.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const mobileDir = fileURLToPath(new URL('../mobile/', import.meta.url))
const appSource = readFileSync(new URL('app.js', new URL('../mobile/', import.meta.url)), 'utf8')
const html = readFileSync(`${mobileDir}index.html`, 'utf8')
const sw = readFileSync(`${mobileDir}sw.js`, 'utf8')
const modulePaths = [
  '../protocol.js',
  'lib/constants.js',
  'lib/errors.js',
  'lib/away.js',
  'lib/lock.js',
  'lib/format.js',
  'model/question.js',
  'model/history.js',
  'model/turns.js',
]
const moduleSources = modulePaths.map((name) => readFileSync(new URL(name, new URL('../mobile/', import.meta.url)), 'utf8'))
const allSource = [appSource, ...moduleSources].join('\n')

/** Strip comments and string literals so identifier scanning sees real code only. */
function stripNonCode(source) {
  let out = ''
  let i = 0
  const n = source.length
  while (i < n) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i += 1
      while (i < n) {
        if (source[i] === '\\') {
          i += 2
          continue
        }
        if (source[i] === quote) {
          i += 1
          break
        }
        i += 1
      }
      out += '""'
      continue
    }
    out += ch
    i += 1
  }
  return out
}

const code = stripNonCode(allSource)

// Declarations are scanned in the original source: a naive string/regex stripper
// can swallow code after a regex literal containing quotes, which would make a
// real helper look undefined. Calls are scanned in the stripped code.
const declared = new Set()
for (const match of allSource.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) declared.add(match[1])
for (const match of allSource.matchAll(/\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=/g)) declared.add(match[1])
for (const match of allSource.matchAll(/(?<![.\w$])([\w$]+)\s*=\s*function/g)) declared.add(match[1])
// Parameters are callable identifiers too (e.g. `resolve` inside a Promise executor).
for (const match of allSource.matchAll(/\bfunction\s*[A-Za-z_$\w]*\s*\(([^)]*)\)/g)) {
  for (const part of match[1].split(',')) {
    const name = part.trim().replace(/^\.\.\./, '').split(/[=\s]/)[0]
    if (/^[A-Za-z_$][\w$]*$/.test(name)) declared.add(name)
  }
}
for (const match of allSource.matchAll(/\(([^()]*)\)\s*=>/g)) {
  for (const part of match[1].split(',')) {
    const name = part.trim().replace(/^\.\.\./, '').split(/[=\s]/)[0]
    if (/^[A-Za-z_$][\w$]*$/.test(name)) declared.add(name)
  }
}
for (const match of allSource.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*=>/g)) declared.add(match[1])

const builtins = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'new', 'else', 'do',
  'try', 'delete', 'void', 'in', 'instanceof', 'of', 'await', 'async', 'yield', 'case', 'throw',
  'with', 'class', 'super', 'this', 'window', 'document', 'navigator', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'fetch', 'JSON', 'Math', 'Object', 'Array', 'String', 'Number',
  'Boolean', 'Promise', 'Error', 'TypeError', 'RangeError', 'Date', 'RegExp', 'Map', 'Set',
  'WeakMap', 'WeakSet', 'URL', 'URLSearchParams', 'atob', 'btoa', 'requestAnimationFrame',
  'cancelAnimationFrame', 'encodeURIComponent', 'decodeURIComponent', 'parseInt', 'parseFloat',
  'isFinite', 'isNaN', 'Response', 'Request', 'Blob', 'File', 'FileReader', 'XMLHttpRequest',
  'WebSocket', 'getComputedStyle', 'matchMedia', 'localStorage', 'sessionStorage', 'Intl',
  'TextEncoder', 'TextDecoder', 'structuredClone', 'queueMicrotask', 'customElements',
  'speechSynthesis', 'Notification', 'PublicKeyCredential', 'crypto', 'performance',
  'ResizeObserver', 'IntersectionObserver', 'MutationObserver', 'AbortController', 'Headers',
  'FormData', 'Image', 'Audio', 'history', 'location', 'screen', 'devicePixelRatio', 'confirm',
  'alert', 'prompt', 'Symbol', 'Reflect', 'Proxy', 'Function', 'Uint8Array', 'Uint32Array',
  'ArrayBuffer', 'DataView', 'MessageChannel', 'addEventListener', 'removeEventListener',
  'getSelection', 'scrollTo', 'isSecureContext',
])

const missing = new Set()
for (const match of code.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
  const name = match[1]
  if (builtins.has(name) || declared.has(name)) continue
  missing.add(name)
}
assert.deepEqual(
  [...missing].sort(),
  [],
  'app.js calls identifiers that are never defined (a boot-time ReferenceError)'
)

// Version refs in the page and the service-worker precache must agree.
const jsVersion = /src="\/app\.js\?v=(\d+)"/.exec(html)?.[1]
assert.ok(jsVersion, 'index.html does not reference /app.js?v=<n>')
assert.equal(jsVersion, '1', 'source shell refs must stay at the ?v=1 placeholder; the server derives the revision')
const styleLinks = [...html.matchAll(/href="(\/styles\/[a-z]+\.css\?v=(\d+))"/g)]
assert.equal(styleLinks.length, 4, 'index.html must link the four stylesheet modules')
const styleOrder = styleLinks.map((match) => match[1].split('?')[0])
assert.deepEqual(styleOrder, [
  '/styles/tokens.css', '/styles/base.css', '/styles/components.css', '/styles/overrides.css',
], 'stylesheet modules must load in cascade order')
for (const match of styleLinks) {
  assert.equal(match[2], jsVersion, `${match[1]} cache version differs from app.js`)
  assert.ok(sw.includes(match[1]), `service worker precache does not name ${match[1]}`)
}
const cacheVersion = /var CACHE = 'dsh-remote-v(\d+)'/.exec(sw)?.[1]
assert.equal(cacheVersion, jsVersion, 'service worker cache version differs from the page asset version')
assert.ok(sw.includes(`/app.js?v=${jsVersion}`), 'service worker precache does not name the versioned app.js')

// Every DOM id the SPA caches must exist in the served HTML. Only the literal
// id list inside cacheRefs() is considered (other refs are derived from it).
const cachedIds = new Set()
const refsBlock = /function cacheRefs\(\) \{([\s\S]*?)\n  \}/.exec(appSource)?.[1] ?? ''
const idsBlock = /var ids = \[([\s\S]*?)\]/.exec(refsBlock)?.[1] ?? ''
for (const match of idsBlock.matchAll(/'([a-z0-9-]+)'/g)) cachedIds.add(match[1])
const missingIds = [...cachedIds].filter((id) => !html.includes(`id="${id}"`))
assert.deepEqual(missingIds, [], 'SPA caches DOM ids that index.html does not contain')

// The shell is a native ES module graph now: index.html must load it as a
// module, every import must carry the shell version (so a half-updated service
// worker cannot mix old modules with a new app.js), and every imported file
// must be precached.
assert.match(html, /<script type="module" src="\/app\.js\?v=\d+" defer><\/script>/, 'index.html must load app.js as a module')
const imports = [
  './protocol.js',
  './lib/constants.js',
  './lib/errors.js',
  './lib/format.js',
  './model/question.js',
  './model/history.js',
  './model/turns.js',
]
for (const spec of imports) {
  assert.ok(appSource.includes(`'${spec}?v=${jsVersion}'`), `app.js must import ${spec} with ?v=${jsVersion}`)
  const served = spec === './protocol.js' ? '/protocol.js' : spec.slice(1)
  assert.ok(sw.includes(`'${served}?v=${jsVersion}'`), `service worker precache is missing ${served}?v=${jsVersion}`)
}
for (const source of moduleSources) {
  for (const match of source.matchAll(/from '(\.\.?\/[^']+\.js)(?:\?v=(\d+))?'/g)) {
    assert.equal(match[2], jsVersion, `module import ${match[1]} must carry ?v=${jsVersion}`)
  }
}

console.log(
  `PASS spa check (${declared.size} helpers, ${cachedIds.size} cached ids, v${jsVersion}, ${modulePaths.length} modules)`
)

