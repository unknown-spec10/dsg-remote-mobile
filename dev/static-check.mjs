// Static asset + header check for the phone SPA served by server.js.
//
// Fails (exit 1) instead of only printing: the SPA is served by this plugin, so a
// broken reference, a missing security header, a cacheable asset or a broken PWA
// install surface is a defect.
import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { RemoteMobileServer } from '../server.js'

const log = { info() {}, warn() {}, error() {} }
const bridge = {
  async listSessions() { return [] },
  subscribe() { return () => {} },
  dispose() {},
}
const server = new RemoteMobileServer({ logger: log }, { host: '127.0.0.1', port: 0 }, bridge, log)
await server.start()
const base = `http://127.0.0.1:${server.port}`

async function fetchOk(path, expectedType) {
  const response = await fetch(base + path)
  const body = await response.text()
  assert.equal(response.status, 200, `${path} status`)
  if (expectedType) assert.match(response.headers.get('content-type') ?? '', expectedType, `${path} content type`)
  return { response, body }
}

/** Raw HTTP response so content-encoding is observable (fetch decompresses). */
function rawGet(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: '127.0.0.1',
      port: server.port,
      path,
      method: 'GET',
      headers,
    }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }))
    })
    request.on('error', reject)
    request.end()
  })
}

try {
  const pageResponse = await fetch(`${base}/`)
  const page = await pageResponse.text()
  assert.equal(pageResponse.status, 200, 'index status')
  assert.match(pageResponse.headers.get('content-type') ?? '', /text\/html/, 'index content type')
  const csp = pageResponse.headers.get('content-security-policy') ?? ''
  assert.match(csp, /script-src 'self'/, 'index is missing the CSP header')
  assert.match(csp, /worker-src 'self'/, 'CSP must allow the service worker')
  assert.match(csp, /img-src 'self' data: blob:/, 'CSP must allow blob: previews')
  assert.ok(page.length > 1000, 'index unexpectedly small')

  // The SPA busts its own cache with a version query, so match the reference and
  // then fetch exactly what the page asks for.
  const jsMatch = page.match(/src="(\/app\.js[^"]*)"/)
  const cssMatches = [...page.matchAll(/href="(\/styles\/[^"]+\.css\?v=[a-z0-9]+)"/g)].map((match) => match[1])
  assert.ok(jsMatch, 'index.html does not reference /app.js')
  assert.equal(cssMatches.length, 4, 'index.html must link the four stylesheet modules')
  const servedRevision = /\?v=([a-z0-9]+)/.exec(jsMatch[1])?.[1] ?? ''
  assert.match(servedRevision, /^[0-9a-f]{10}$/, 'server must serve a content-derived shell revision')
  assert.notEqual(servedRevision, '1', 'the source placeholder must be rewritten at serve time')
  for (const path of cssMatches) {
    assert.match(path, new RegExp('\\?v=' + servedRevision + '$'), 'stylesheet reference must use the same shell revision')
  }
  const swBody = (await fetchOk('/sw.js', /javascript/)).body
  assert.ok(swBody.includes(`dsh-remote-v${servedRevision}`), 'service worker cache must use the served revision')
  assert.ok(swBody.includes(`/app.js?v=${servedRevision}`), 'service worker precache must use the served revision')
  // Installability: manifest, touch icon and theme colour must be linked.
  assert.match(page, /rel="manifest" href="\/manifest\.webmanifest"/, 'index.html does not link the web app manifest')
  assert.match(page, /rel="apple-touch-icon"/, 'index.html does not link an apple touch icon')
  assert.match(page, /name="theme-color"/, 'index.html does not declare a theme colour')
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i.test(page), 'index.html must not contain inline scripts (CSP)')

  for (const [path, contentType, cache] of [
    [jsMatch[1], /javascript/, /no-store/],
    ...cssMatches.map((path) => [path, /text\/css/, /no-store/]),
  ]) {
    const { response, body } = await fetchOk(path, contentType)
    assert.match(response.headers.get('cache-control') ?? '', cache, `${path} must not be cached`)
    assert.ok(body.length > 1000, `${path} unexpectedly small`)
    console.log(path, response.status, response.headers.get('content-type'), 'bytes', body.length)
  }

  // Text assets are precompressed for the phone link; the uncompressed body must
  // still match exactly and the header set must stay cache-safe.
  const compressed = await rawGet(jsMatch[1], { 'accept-encoding': 'gzip' })
  assert.equal(compressed.status, 200, 'gzip app.js status')
  assert.equal(compressed.headers['content-encoding'], 'gzip', 'app.js is not gzipped')
  assert.match(compressed.headers.vary ?? '', /accept-encoding/, 'gzip responses must vary on accept-encoding')
  assert.match(compressed.headers['cache-control'] ?? '', /no-store/, 'gzip app.js must stay no-store')
  assert.deepEqual([...compressed.body.subarray(0, 2)], [0x1f, 0x8b], 'app.js gzip magic missing')
  const plain = await rawGet(jsMatch[1])
  assert.equal(plain.headers['content-encoding'], undefined, 'plain app.js must not claim gzip')
  assert.equal(gunzipSync(compressed.body).toString('utf8'), plain.body.toString('utf8'), 'gzip body differs from the source')
  console.log('gzip OK', compressed.body.length, 'bytes vs', plain.body.length, 'raw')

  const pngCompressed = await rawGet('/icons/icon-192.png', { 'accept-encoding': 'gzip' })
  assert.equal(pngCompressed.headers['content-encoding'], undefined, 'PNG must not be gzipped')

  // Every module the SPA imports must be served. Derive the list from app.js so a
  // new lib/model file cannot be forgotten in server.js's static allowlist (that
  // omission breaks the whole page: the import 404s and boot never finishes).
  const appSource = readFileSync(new URL('../mobile/app.js', import.meta.url), 'utf8')
  const importedModules = [...new Set(
    [...appSource.matchAll(/from '\.\/((?:lib|model)\/[a-z0-9-]+\.js)(?:\?v=\d+)?'/g)]
      .map((match) => '/' + match[1]),
  )].sort()
  assert.ok(importedModules.length >= 8, 'app.js imports fewer lib/model modules than expected')
  for (const modulePath of ['/protocol.js', ...importedModules]) {
    const moduleFile = await fetchOk(modulePath, /javascript/)
    assert.ok(moduleFile.body.length > 100, `${modulePath} is unexpectedly small`)
    assert.match(moduleFile.body, /\bexport\b/, `${modulePath} is not an ES module`)
    console.log(modulePath, 'OK')
  }

  const js = (await fetchOk(jsMatch[1])).body
  assert.ok(js.includes(`?v=${servedRevision}`), 'app.js imports must use the served revision')
  assert.ok(js.includes('/api/state'), 'app.js missing /api/state')
  assert.ok(js.includes('/api/pair'), 'app.js missing /api/pair')
  assert.ok(js.includes('/sw.js'), 'app.js does not register the service worker')

  // Installable PWA surface.
  const manifest = (await fetchOk('/manifest.webmanifest', /application\/manifest\+json/)).body
  const parsedManifest = JSON.parse(manifest)
  assert.equal(parsedManifest.name, 'DSH Remote')
  assert.equal(parsedManifest.display, 'standalone')
  assert.equal(parsedManifest.start_url, '/')
  assert.ok(Array.isArray(parsedManifest.icons) && parsedManifest.icons.length >= 3, 'manifest needs at least 3 icons')
  const shortcuts = Array.isArray(parsedManifest.shortcuts) ? parsedManifest.shortcuts : []
  assert.equal(shortcuts.length, 2, 'manifest must expose the New session and Needs you shortcuts')
  assert.deepEqual(shortcuts.map((item) => item.url).sort(), ['/?shortcut=new', '/?shortcut=needs'].sort())
  assert.ok(parsedManifest.icons.some((icon) => icon.purpose === 'maskable'), 'manifest needs a maskable icon')
  assert.equal(parsedManifest.share_target?.action, '/share-target')
  console.log('/manifest.webmanifest OK, icons', parsedManifest.icons.length)

  const sw = await fetchOk('/sw.js', /javascript/)
  assert.equal(sw.response.headers.get('service-worker-allowed'), '/', 'sw.js must be served with Service-Worker-Allowed: /')
  assert.ok(sw.body.includes('dsh-remote-v'), 'sw.js does not version its cache')

  for (const icon of ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png']) {
    const response = await fetch(base + icon)
    assert.equal(response.status, 200, `${icon} status`)
    assert.match(response.headers.get('content-type') ?? '', /image\/png/, `${icon} content type`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    assert.ok(bytes.length > 100, `${icon} is empty`)
    assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], `${icon} is not a PNG`)
  }
  console.log('PWA icons OK')

  const favicon = await fetchOk('/favicon.svg', /image\/svg\+xml/)
  assert.ok(favicon.body.includes('<svg'), 'favicon.svg is not an SVG')

  // Share target bounces into the app with a JSON payload.
  const share = await fetch(`${base}/share-target?title=t&text=x&url=${encodeURIComponent('https://example.com')}`, {
    redirect: 'manual',
  })
  assert.equal(share.status, 302, 'share-target must redirect')
  const location = share.headers.get('location') ?? ''
  assert.match(location, /^\/\?share=/, 'share-target redirect must carry the share payload')
  const payload = JSON.parse(decodeURIComponent(location.slice('/?share='.length)))
  assert.deepEqual(payload, { title: 't', text: 'x', url: 'https://example.com' })
  console.log('/share-target OK')

  console.log('PASS static asset + header check')
} finally {
  await server.stop()
}
