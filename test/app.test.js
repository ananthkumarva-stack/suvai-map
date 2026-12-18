import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../src/server.js'
import { playlistId, videoId, parseFeed } from '../src/youtube.js'
import { cleanPlace, cleanReview, seconds } from '../src/clean.js'
import { guess } from '../src/guess.js'
import { isMapsLink, readMapsLink, resolveMapsLink } from '../src/gmaps.js'

const A = 'aaaaaaaaaaa', B = 'bbbbbbbbbbb', LIST = 'PLabcdefghijklmnop'
const entry = (id, t) => `<entry><yt:videoId>${id}</yt:videoId><title>${t}</title><author><name>Chan &amp; Co</name></author><published>2026-05-01T00:00:00+00:00</published><media:group><media:description>Hi</media:description></media:group></entry>`
const reply = (b, ok = true) => ({ ok, status: ok ? 200 : 404, json: async () => b, text: async () => b })

async function start({ fetch, env = {} } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'suvai-'))
  const app = await createApp({ env: { ADMIN_PASSWORD: 'open sesame', ...env }, fetch, dataDir: dir, log() {} })
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${app.server.address().port}`
  let cookie = ''
  const call = async (method, p, body) => {
    const r = await globalThis.fetch(base + p, { method, headers: { cookie, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) })
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  return { app, dir, call, base, stop: () => app.server.close(), login: () => call('POST', '/api/desk/login', { password: 'open sesame' }) }
}

test('reads links, and refuses look-alike sites', () => {
  assert.equal(playlistId(`https://www.youtube.com/playlist?list=${LIST}`), LIST)
  assert.equal(playlistId(`https://youtube.com.evil.test/playlist?list=${LIST}`), null)
  for (const u of [A, `https://youtu.be/${A}?t=3`, `https://m.youtube.com/watch?v=${A}&list=x`, `https://youtube.com/shorts/${A}`]) assert.equal(videoId(u), A)
  assert.equal(videoId('https://example.com/watch?v=' + A), null)
})

test('reads the public feed', () => {
  const [v] = parseFeed(`<feed>${entry(A, 'Tom &amp; Jerry &lt;b&gt;')}</feed>`)
  assert.deepEqual([v.id, v.title, v.channel, v.description], [A, 'Tom & Jerry <b>', 'Chan & Co', 'Hi'])
})

test('cleans what is typed or drafted', () => {
  assert.equal(seconds('1:02:03'), 3723); assert.equal(seconds('soon'), null)
  assert.equal(cleanPlace({ name: 'x', website: 'javascript:alert(1)' }).website, '')
  assert.equal(cleanPlace({ lat: '', lng: '' }).lat, null)
  assert.equal(cleanPlace({ lat: 99, lng: 10 }).lat, null)
  const home = cleanPlace({ kind: 'home', meals: ['dinner', 'lunch', 'brunch', 'lunch'], mealPrice: '70', monthly: 'yes', hygiene: ['safe-water', 'x'] })
  assert.deepEqual([home.kind, home.meals, home.mealPrice, home.monthly, home.parcel, home.hygiene], ['home', ['lunch', 'dinner'], 70, true, false, ['safe-water']])
  assert.equal(cleanPlace({ kind: 'hotel', mealPrice: -5 }).kind, 'other'); assert.equal(cleanPlace({ mealPrice: -5 }).mealPrice, null)
  assert.deepEqual(cleanReview({ dishes: [{ name: 'Dosa', price: '', time: '2:05' }, { name: ' ' }] }).dishes, [{ name: 'Dosa', price: null, at: 125, note: '' }])
})

test('guesses a first draft from the title and description', () => {
  const g = guess({ title: 'கும்பகோணத்தில் கடப்பாவில் கரையும் இட்லி!', description: 'Shop name: Sri Murugan Idli Kadai\nAddress: 12, Big Street, Kumbakonam\nTimings - 6 am to 10 am\nCall 98765 43210\nhttps://maps.app.goo.gl/abc123' })
  assert.deepEqual([g.name, g.address, g.city, g.hours, g.phone, g.kind, g.meals, g.mapLink],
    ['Sri Murugan Idli Kadai', '12, Big Street, Kumbakonam', 'Kumbakonam', '6 am to 10 am', '98765 43210', 'tiffin', ['breakfast'], 'https://maps.app.goo.gl/abc123'])
  assert.equal(guess({ title: 'Nothing here', description: '' }).name, '')
})

test('reads Google Maps links, short ones too, and nothing else', async () => {
  const full = 'https://www.google.com/maps/place/Santhi+Tiffin+Center/@10.95,79.37,17z/data=!3m1!4b1!4m6!3m5!1sX!8m2!3d10.9601!4d79.3845'
  assert.deepEqual(readMapsLink(full), { lat: 10.9601, lng: 79.3845, name: 'Santhi Tiffin Center', text: 'Santhi Tiffin Center' })
  assert.deepEqual(readMapsLink('https://maps.google.com/?q=Santhi+Tiffin+Center,+Kumbakonam&ftid=0x1:0x2'), { lat: null, lng: null, name: '', text: 'Santhi Tiffin Center, Kumbakonam' })
  assert.ok(isMapsLink('https://maps.app.goo.gl/abc') && isMapsLink('https://maps.google.co.in/?q=1,2'))
  for (const u of ['https://evil.test/maps', 'https://google.com.evil.test/maps/x', 'javascript:alert(1)', 'https://www.google.com/search?q=x']) assert.equal(isMapsLink(u), false)
  const seen = []
  const fetch = async (u) => { seen.push(u); return { headers: { get: () => (u.includes('goo.gl') ? full : null) } } }
  const r = await resolveMapsLink(fetch, 'https://maps.app.goo.gl/abc')
  assert.deepEqual([r.lat, r.url, seen.length], [10.9601, 'https://maps.app.goo.gl/abc', 1])
  await assert.rejects(resolveMapsLink(fetch, 'https://evil.test/x'), /not a Google Maps link/)
  assert.equal(cleanPlace({ mapsUrl: 'https://evil.test/maps' }).mapsUrl, '')
  assert.equal(cleanPlace({ mapsUrl: 'https://maps.app.goo.gl/abc' }).mapsUrl, 'https://maps.app.goo.gl/abc')
})

test('playlist to map, and back', async () => {
  let feed = entry(A, 'One') + entry(B, 'Two')
  const t = await start({ fetch: async () => reply(feed) })
  try {
    assert.ok((await t.call('GET', '/api/places')).body.places.every((p) => p.sample))
    assert.equal((await t.call('GET', '/api/desk/state')).status, 401)
    assert.equal((await t.call('POST', '/api/desk/login', { password: 'no' })).status, 401)
    await t.login()
    assert.equal((await t.call('POST', '/api/desk/playlist', { url: LIST })).body.added, 2)
    assert.equal((await t.call('POST', '/api/desk/sync', {})).body.added, 0)
    const ok = { place: { name: 'Mess', city: 'Erode', lat: 11.3, lng: 77.7, diet: 'nonveg' }, review: { verdict: 'Good', dishes: [{ name: 'Meals', price: 120, time: '1:00' }] } }
    assert.equal((await t.call('POST', `/api/desk/videos/${A}/approve`, { place: { name: 'No pin' } })).status, 400)
    const p = (await t.call('POST', `/api/desk/videos/${A}/approve`, ok)).body
    await t.call('POST', `/api/desk/videos/${B}/approve`, { placeId: p.id, review: { verdict: 'Also good' } })
    const { places } = (await t.call('GET', '/api/places')).body
    assert.equal(places.length, 1); assert.equal(places[0].reviews.length, 2); assert.equal(places[0].reviews[0].video.title, 'One')
    // A sync must not undo approved work, and data must survive a restart.
    await t.call('POST', '/api/desk/sync', {})
    const again = await createApp({ env: {}, dataDir: t.dir })
    assert.equal(again.store.data.videos[A].status, 'done')
    await t.call('DELETE', `/api/desk/places/${p.id}`, {})
    assert.equal((await t.call('GET', '/api/desk/state')).body.videos.every((v) => v.status === 'new'), true)
  } finally { t.stop() }
})

test('a place added by hand goes on the map without a video', async () => {
  const t = await start({ fetch: async () => reply('') })
  try {
    assert.equal((await t.call('POST', '/api/desk/places', { name: 'Amma kitchen', lat: 11, lng: 77 })).status, 401)
    await t.login()
    assert.equal((await t.call('POST', '/api/desk/places', { name: 'No pin' })).status, 400)
    await t.call('POST', '/api/desk/places', { name: 'Amma kitchen', city: 'Erode', lat: 11.3, lng: 77.7, kind: 'home', meals: ['lunch'], mealPrice: 60, monthly: true })
    const { places } = (await t.call('GET', '/api/places')).body
    assert.deepEqual(places.map((p) => [p.name, p.kind, p.meals, p.mealPrice, p.monthly, p.sample]), [['Amma kitchen', 'home', ['lunch'], 60, true, undefined]])
  } finally { t.stop() }
})

test('with a key, a video taken out of the playlist leaves the map', async () => {
  let ids = [A, B]
  const fetch = async (u) => reply(String(u).includes('playlistItems') ? { items: ids.map((videoId) => ({ contentDetails: { videoId } })) } : { items: ids.map((id) => ({ id, snippet: { title: id, channelTitle: 'C', publishedAt: '2026-01-01T00:00:00Z' } })) })
  const t = await start({ fetch, env: { YOUTUBE_API_KEY: 'k', PLAYLIST_URL: LIST } })
  try {
    await t.login(); await t.call('POST', '/api/desk/sync', {})
    await t.call('POST', `/api/desk/videos/${A}/approve`, { place: { name: 'X', lat: 1, lng: 1 }, review: {} })
    ids = [B]; await t.call('POST', '/api/desk/sync', {})
    assert.ok((await t.call('GET', '/api/places')).body.places.every((p) => p.sample))
    ids = [A, B]; await t.call('POST', '/api/desk/sync', {})
    assert.equal((await t.call('GET', '/api/places')).body.places[0].name, 'X')
  } finally { t.stop() }
})

test('Gemini drafts wait for approval and stop at the daily limit', async () => {
  let asked = 0
  const fetch = async (u) => {
    if (!String(u).includes('generativelanguage')) return reply(entry(A, 'One') + entry(B, 'Two'))
    asked++
    return reply({ candidates: [{ content: { parts: [{ text: JSON.stringify({ restaurants: [{ name: 'R1', dishes: [{ name: 'Dosa', price: 50, time: '0:30' }] }, { name: 'R2', dishes: [] }] }) }] } }] })
  }
  const t = await start({ fetch, env: { GEMINI_API_KEY: 'k', GEMINI_DAILY_LIMIT: '1' } })
  try {
    await t.login(); await t.call('POST', '/api/desk/playlist', { url: LIST })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(asked, 1)
    const v = (await t.call('GET', '/api/desk/state')).body.videos.find((x) => x.drafts)
    assert.equal(v.drafts[0].dishes[0].at, 30)
    assert.ok((await t.call('GET', '/api/places')).body.places.every((p) => p.sample))
    await t.call('POST', `/api/desk/videos/${v.id}/approve`, { draftIndex: 0, place: { name: 'R1', lat: 1, lng: 1 }, review: {} })
    const left = (await t.call('GET', '/api/desk/state')).body.videos.find((x) => x.id === v.id)
    assert.deepEqual([left.status, left.drafts.map((d) => d.name)], ['new', ['R2']])
  } finally { t.stop() }
})

test('a busy Gemini is retried, then the second model is tried', async () => {
  const asked = []
  const fetch = async (u) => {
    if (!String(u).includes('generativelanguage')) return reply(entry(A, 'One'))
    asked.push(String(u).match(/models\/([^:]+)/)[1])
    if (asked.length < 3) return { ok: false, status: 503, json: async () => ({ error: { message: 'The model is overloaded' } }) }
    return reply({ candidates: [{ content: { parts: [{ text: JSON.stringify({ restaurants: [{ name: 'R1', dishes: [] }] }) }] } }] })
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'suvai-'))
  const app = await createApp({ env: { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm1' }, fetch, dataDir: dir, log() {}, geminiWaits: { waits: [1], wait: async () => {} } })
  const { analyse } = await import('../src/analyse.js')
  const out = await analyse(fetch, { key: 'k', model: 'm1' }, { id: A, title: 't', channel: 'c' }, { waits: [1], wait: async () => {} })
  assert.deepEqual([asked, out[0].name], [['m1', 'm1', 'gemini-3.6-flash'], 'R1'])
  app.server.close()
})

test('address search falls back to landmarks and the town', async () => {
  const asked = []
  const fetch = async (u) => {
    const q = new URL(u).searchParams.get('q'); asked.push(q)
    return reply(q === "St. Martin's Hospital, Kumbakonam" ? [{ display_name: 'Hospital', lat: '10.96', lon: '79.38' }] : [])
  }
  const t = await start({ fetch })
  try {
    await t.login()
    const r = await t.call('GET', '/api/desk/geocode?q=' + encodeURIComponent("Santhi Tiffin Center, Opposite St. Martin's Hospital, Kumbakonam"))
    assert.deepEqual(r.body, [{ label: "Near St. Martin's Hospital: Hospital", lat: 10.96, lng: 79.38, near: true }])
    assert.equal(asked.length, 4)
  } finally { t.stop() }
})

test('address search keeps to the PIN code area', async () => {
  const asked = []
  const fetch = async (u) => {
    const q = new URL(u).searchParams.get('q'); asked.push(q)
    if (q === 'Gandhi Road, Chennai') return reply([{ display_name: 'Gandhi Road, Adyar, Chennai, 600042, India', lat: '13.0', lon: '80.2' }])
    if (q === 'Gandhi Road, West Tambaram') return reply([{ display_name: 'Gandhi Road, Anna Nagar, Chennai, 600106, India', lat: '13.1', lon: '80.2' }, { display_name: 'Gandhi Road, West Tambaram, Tamil Nadu, 600045, India', lat: '12.93', lon: '80.11' }])
    return reply([])
  }
  const t = await start({ fetch })
  try {
    await t.login()
    const r = await t.call('GET', '/api/desk/geocode?q=' + encodeURIComponent('Gandhi Road, Kailasapuram, West Tambaram, Chennai 600045, Tamil Nadu'))
    assert.deepEqual(r.body, [{ label: 'Near Gandhi Road: Gandhi Road, West Tambaram, Tamil Nadu, 600045, India', lat: 12.93, lng: 80.11, near: true }])
    assert.deepEqual(asked.slice(1), ['Gandhi Road, Kailasapuram', 'Gandhi Road, West Tambaram'])
  } finally { t.stop() }
})

test('Google Maps is offered only when its key is set', async () => {
  const off = await start()
  try {
    assert.deepEqual((await off.call('GET', '/api/config')).body, {})
    assert.ok(!(await fetch(off.base + '/')).headers.get('content-security-policy').includes('googleapis'))
  } finally { off.stop() }
  const on = await start({ env: { GOOGLE_MAPS_API_KEY: 'browser-key' } })
  try {
    assert.equal((await on.call('GET', '/api/config')).body.googleMapsKey, 'browser-key')
    assert.ok((await fetch(on.base + '/')).headers.get('content-security-policy').includes('https://*.googleapis.com'))
    await on.login()
    const p = (await on.call('POST', '/api/desk/places', { name: 'X', lat: 1, lng: 1, googlePlaceId: 'ChIJN1t_tDeuEmsRUsoyG83frY4' })).body
    assert.equal(p.googlePlaceId, 'ChIJN1t_tDeuEmsRUsoyG83frY4')
    assert.equal(cleanPlace({ googlePlaceId: '<script>' }).googlePlaceId, '')
  } finally { on.stop() }
})

test('safe by default', async () => {
  const t = await start({ fetch: async () => reply('', false) })
  try {
    for (const p of ['/../package.json', '/%2e%2e/package.json', '/vendor/leaflet/..%2f..%2fpackage.json', '/.env']) assert.equal((await fetch(t.base + p)).status, 404)
    assert.equal((await fetch(t.base + '/')).status, 200)
    assert.equal((await fetch(t.base + '/vendor/leaflet/leaflet.js')).status, 200)
    for (let i = 0; i < 10; i++) await t.call('POST', '/api/desk/login', { password: 'x' })
    assert.equal((await t.call('POST', '/api/desk/login', { password: 'open sesame' })).status, 429)
  } finally { t.stop() }
  const none = await start({ env: { ADMIN_PASSWORD: '' } })
  assert.equal((await none.call('POST', '/api/desk/login', { password: '' })).status, 403); none.stop()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'suvai-')); await writeFile(path.join(dir, 'suvai.json'), '{broken')
  await assert.rejects(createApp({ env: {}, dataDir: dir }), /Cannot read/)
})
