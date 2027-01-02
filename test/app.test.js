import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../src/server.js'
import { channelRef, playlistId, videoId, parseFeed } from '../src/youtube.js'
import { cleanDraft, cleanPlace, cleanReview, seconds } from '../src/clean.js'
import { analyse, sortVideos } from '../src/analyse.js'
import { googleDay, makeQuota, nextReset } from '../src/limits.js'
import { duration } from '../src/youtube.js'
import { channelMiss, holdReason } from '../src/autopost.js'
import { guess } from '../src/guess.js'
import { isMapsLink, linkInDescription, readMapsLink, resolveMapsLink } from '../src/gmaps.js'

const A = 'aaaaaaaaaaa', B = 'bbbbbbbbbbb', LIST = 'PLabcdefghijklmnop'
const entry = (id, t) => `<entry><yt:videoId>${id}</yt:videoId><title>${t}</title><author><name>Chan &amp; Co</name></author><published>2026-05-01T00:00:00+00:00</published><media:group><media:description>Hi</media:description></media:group></entry>`
const reply = (b, ok = true) => ({ ok, status: ok ? 200 : 404, json: async () => b, text: async () => b })

// A clock that moves only when the app waits, so tests of the limits take no time.
function clock(waits = [1]) {
  const c = { t: Date.now(), waits, slept: [], now: () => c.t, wait: async (ms) => { c.slept.push(ms); c.t += ms } }
  return c
}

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

test('the desk is hidden from the public internet, and the map is not', async () => {
  const t = await start()
  try {
    const get = async (p, headers) => (await fetch(t.base + p, { headers })).status
    const proxy = { 'x-forwarded-host': 'suvai.example.ts.net', 'x-forwarded-for': '203.0.113.5', 'x-forwarded-proto': 'https' }
    const funnel = { ...proxy, 'tailscale-funnel-request': '?1' }
    const own = { ...proxy, 'tailscale-user-login': 'me@example.com' }
    const pages = ['/desk', '/desk.html', '/desk.js', '/%64esk.html', '/%2Fdesk.html', '/DESK.html']
    for (const h of [funnel, proxy, { ...own, 'tailscale-funnel-request': '?1' }]) {
      for (const p of [...pages, '/api/desk/state']) assert.equal(await get(p, h), 404, p)
      const r = await fetch(t.base + '/api/desk/login', { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: '{"password":"open sesame"}' })
      assert.equal(r.status, 404); assert.equal(r.headers.get('set-cookie'), null)
      for (const p of ['/', '/api/places', '/api/config']) assert.equal(await get(p, h), 200, p)
    }
    for (const h of [own, {}]) { assert.equal(await get('/desk', h), 200); assert.equal(await get('/api/desk/state', h), 401) }
  } finally { t.stop() }
})

test('Google Maps is asked again a minute after it refused the key', async () => {
  const { googleRefused } = await import('../public/mapkit.js')
  const now = Date.now()
  assert.equal(googleRefused(null, now), false)
  assert.equal(googleRefused(String(now), now + 5000), true)
  assert.equal(googleRefused(String(now), now + 61000), false)
  assert.equal(googleRefused('1', now), false)   // what older versions left in the tab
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

test('takes the Google Maps link from the description, for the right place', async () => {
  const one = 'https://maps.app.goo.gl/Tzmx2isPMGWYfCZL8', two = 'https://maps.app.goo.gl/two'
  const desc = `Sri Kumaran Mess\nPhone: 093601 35886\nLocation : ${one}\n\nhttps://www.youtube.com/c/x`
  assert.equal(linkInDescription(desc, 'Kumaran', [], true), one)
  assert.equal(linkInDescription(`(${one}).`, '', [], true), one)
  const both = `1. Sri Kumaran Mess\n${one}\n2. Amma Kadai\n${two}`
  assert.deepEqual([['Sri Kumaran Mess', 'Amma Kadai'], ['Amma Kadai', 'Sri Kumaran Mess'], ['Other', 'Amma Kadai']].map(([n, o]) => linkInDescription(both, n, [o])), [one, two, ''])
  assert.equal(linkInDescription(both, 'Sri Kumaran Mess', [], true), one)
  assert.equal(linkInDescription(`${one}\nSri Kumaran Mess\n${two}\nAmma Kadai`, 'Sri Kumaran Mess', ['Amma Kadai']), '') // links above the names: cannot tell
  assert.equal(linkInDescription(desc, 'Amma Kadai', ['Sri Kumaran Mess']), '')
  assert.equal(linkInDescription('no link', 'x', [], true), '')
  // A draft made before this existed shows the link on the desk without being watched again.
  const t = await start({ fetch: async () => reply('') })
  try {
    t.app.store.data.videos[A] = { id: A, status: 'new', source: 'playlist', description: desc, drafts: [{ name: 'Sri Kumaran Mess', mapsUrl: '' }] }
    await t.login()
    assert.equal((await t.call('GET', '/api/desk/state')).body.videos[0].drafts[0].mapsUrl, one)
  } finally { t.stop() }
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
    await t.app.idle()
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
  const app = await createApp({ env: { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm1' }, fetch, dataDir: dir, log() {}, geminiWaits: clock() })
  const out = await analyse(fetch, { key: 'k', model: 'm1' }, { id: A, title: 't', channel: 'c' }, clock())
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

// ---- automatic posting ----
const TN = { 'ISO3166-2-lvl4': 'IN-TN' }
const osm = (display_name, lat, lon, place_rank, category = 'place', type = 'x', address = TN) => ({ display_name, lat: String(lat), lon: String(lon), place_rank, category, type, address })
const KUMBAKONAM = osm('Kumbakonam, Thanjavur, Tamil Nadu, India', 10.96, 79.38, 16)
const good = { name: 'Santhi Tiffin Center', city: 'Kumbakonam', area: 'Big Street', address: '12, Big Street, Kumbakonam', kind: 'tiffin', mealPrice: 40, commercial: false, smallHomely: 'yes', nameFrom: 'sign', concern: '', verdict: 'Soft idlis', dishes: [{ name: 'Idli', price: 10, time: '0:30' }] }
// answers: video id -> restaurants. map: search text -> results.
async function auto({ videos, answers, map = {}, env = {} }) {
  const asked = [], state = { videos, answers, map, down: false }
  const fetch = async (u, o) => {
    u = String(u)
    if (u.includes('generativelanguage')) {
      const id = JSON.parse(o.body).contents[0].parts[0].fileData.fileUri.slice(-11); asked.push(id)
      return reply({ candidates: [{ content: { parts: [{ text: JSON.stringify({ restaurants: state.answers[id] }) }] } }] })
    }
    if (u.includes('nominatim')) return state.down ? reply({}, false) : reply(state.map[new URL(u).searchParams.get('q')] || [])
    return reply(state.videos.map((id) => entry(id, id)).join(''))
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'suvai-'))
  const app = await createApp({ env: { GEMINI_API_KEY: 'k', PLAYLIST_URL: LIST, ADMIN_PASSWORD: 'open sesame', ...env }, fetch, dataDir: dir, geoGap: 0, log() {}, geminiWaits: clock() })
  const settle = async () => { await app.sync(); await app.idle() }
  return { app, state, asked, settle, data: app.store.data, places: () => Object.values(app.store.data.places) }
}
const MAP = { 'Kumbakonam, Tamil Nadu': [KUMBAKONAM], 'Big Street, Kumbakonam': [osm('Big Street, Kumbakonam, 612001', 10.961, 79.381, 26, 'highway')] }

test('a playlist video goes on the map by itself, with an approximate pin when only the street is known', async () => {
  const t = await auto({ videos: [A], answers: { [A]: [good] }, map: MAP })
  await t.settle()
  const [p] = t.places()
  assert.deepEqual([p.name, p.lat, p.approx, p.auto, p.reviews[0].dishes[0].at, t.data.videos[A].status], ['Santhi Tiffin Center', 10.961, true, true, 30, 'done'])
  await t.settle()
  assert.deepEqual([t.places().length, t.asked.length], [1, 1])
  const shop = await auto({ videos: [A], answers: { [A]: [good] }, map: { ...MAP, 'Santhi Tiffin Center, Kumbakonam': [osm('Santhi Tiffin Center, Big Street', 10.9612, 79.3811, 30, 'amenity')] } })
  await shop.settle()
  assert.deepEqual([shop.places()[0].lat, shop.places()[0].approx], [10.9612, false])
})

test('doubtful places wait on the desk with the reason', async () => {
  const cases = [
    [{ commercial: true }, /commercial/], [{ smallHomely: 'unclear' }, /Not clear/], [{ nameFrom: 'unsure' }, /name/], [{ name: '' }, /name/],
    [{ concern: 'flies on food' }, /flies/], [{ mealPrice: 450 }, /450/], [{ city: '' }, /town/], [{ city: 'Atlantis' }, /Could not find Atlantis/],
    [{ address: '', area: '' }, /Only the town/], [{ address: 'Unknown Lane', area: '' }, /street or area/],
  ]
  for (const [change, why] of cases) {
    const t = await auto({ videos: [A], answers: { [A]: [{ ...good, ...change }] }, map: MAP })
    await t.settle()
    assert.equal(t.places().length, 0); assert.equal(t.data.videos[A].status, 'new'); assert.match(t.data.videos[A].drafts[0].hold, why)
  }
})

test('the location must be one spot in the right town and state', async () => {
  const street = (...x) => ({ ...MAP, 'Big Street, Kumbakonam': x })
  const at = (lat, lng, address) => osm('Big Street', lat, lng, 26, 'highway', 'x', address)
  for (const [map, why] of [
    [street(at(13.08, 80.27)), /street or area/], [street(at(10.96, 79.38), at(10.99, 79.41)), /street or area/], [street(at(10.96, 79.38, { 'ISO3166-2-lvl4': 'IN-KL' })), /street or area/],
    [{ 'Kumbakonam, Tamil Nadu': [osm('Kumbakonam', 10.96, 79.38, 19), osm('Kumbakonam', 9.1, 77.5, 19)] }, /more than one/],
  ]) {
    const t = await auto({ videos: [A], answers: { [A]: [good] }, map })
    await t.settle()
    assert.equal(t.places().length, 0); assert.match(t.data.videos[A].drafts[0].hold, why)
  }
  const hamlet = await auto({ videos: [A], answers: { [A]: [good] }, map: { ...MAP, 'Kumbakonam, Tamil Nadu': [KUMBAKONAM, osm('Kumbakonam', 9.1, 77.5, 20)] } })
  await hamlet.settle(); assert.equal(hamlet.places().length, 1)
  // The suburb wins over a highway named after it. Another shop named after the street does not count.
  const suburb = await auto({ videos: [A], answers: { [A]: [good] }, map: street(at(10.9, 79.3), osm('Big Street, Kumbakonam', 10.97, 79.39, 19)) })
  await suburb.settle(); assert.equal(suburb.places()[0].lat, 10.97)
  const shop = await auto({ videos: [A], answers: { [A]: [good] }, map: street(osm('Big Street Textiles', 10.97, 79.39, 30, 'shop')) })
  await shop.settle(); assert.match(shop.data.videos[A].drafts[0].hold, /street or area/)
  // A shop with the same name elsewhere in town is not this one.
  const other = await auto({ videos: [A], answers: { [A]: [good] }, map: { ...MAP, 'Santhi Tiffin Center, Kumbakonam': [osm('Santhi Tiffin Center, Station Road', 11.03, 79.45, 30, 'amenity')] } })
  await other.settle(); assert.deepEqual([other.places()[0].lat, other.places()[0].approx], [10.961, true])
})

test('a second video joins the same place, and a look-alike waits', async () => {
  const t = await auto({ videos: [A, B], answers: { [A]: [good], [B]: [{ ...good, name: 'Sri Santhi Tiffin Centre' }] }, map: MAP })
  await t.settle()
  assert.deepEqual([t.places().length, t.places()[0].reviews.map((r) => r.videoId)], [1, [A, B]])
  const u = await auto({ videos: [A, B], answers: { [A]: [good], [B]: [{ ...good, name: 'Shanthi Tiffin Center' }] }, map: MAP })
  await u.settle()
  assert.equal(u.places().length, 1); assert.match(u.data.videos[B].drafts[0].hold, /same place/)
})

test('one video with a clear and a doubtful place posts only the clear one', async () => {
  const t = await auto({ videos: [A], answers: { [A]: [good, { ...good, name: 'Grand Palace', commercial: true }] }, map: MAP })
  await t.settle()
  assert.deepEqual([t.places().map((p) => p.name), t.data.videos[A].status, t.data.videos[A].drafts.map((d) => d.name)], [['Santhi Tiffin Center'], 'new', ['Grand Palace']])
})

test('automatic posting retries, respects the switch, and never brings back what a person removed', async () => {
  const t = await auto({ videos: [A], answers: { [A]: [good] }, map: MAP })
  t.state.down = true; await t.settle()
  assert.equal(t.places().length, 0); assert.equal(t.data.videos[A].drafts[0].hold, undefined)
  t.state.down = false; t.data.autoPost = false; await t.settle()
  assert.equal(t.places().length, 0)
  t.data.autoPost = true; await t.settle()
  assert.equal(t.places().length, 1)

  await new Promise((r) => t.app.server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${t.app.server.address().port}/api/desk/`
  const cookie = (await fetch(base + 'login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":"open sesame"}' })).headers.get('set-cookie').split(';')[0]
  const send = (method, p, b = {}) => fetch(base + p, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(b) })
  assert.equal((await fetch(base + 'autopost', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"on":false}' })).status, 401)
  await send('DELETE', `places/${t.places()[0].id}`)
  t.data.videos[A].drafts = null; await t.settle()
  assert.deepEqual([t.places().length, t.data.videos[A].drafts.length], [0, 1])
  assert.equal((await (await send('POST', 'autopost', { on: false })).json()).autoPost, false)
  t.app.server.close()
})

test('drafts from before automatic posting are watched again, and edits by a person are kept', async () => {
  const t = await auto({ videos: [A], answers: { [A]: [good] }, map: MAP })
  t.data.videos[A] = { id: A, status: 'new', source: 'playlist', drafts: [{ name: 'Old' }], error: '' }
  t.data.places.x = { ...cleanPlace({ ...good, lat: 10.961, lng: 79.381 }), id: 'x', reviews: [{ videoId: A, verdict: 'My own words', dishes: [] }] }
  await t.settle()
  assert.deepEqual([t.asked.length, t.places().length, t.places()[0].reviews.length, t.places()[0].reviews[0].verdict, t.data.videos[A].status], [1, 1, 1, 'My own words', 'done'])
})

// ---- Google place lookup ----
const gplace = (name, address, lat, lng, extra = {}) => ({ id: 'ChIJabcdefghijk', location: { latitude: lat, longitude: lng }, displayName: { text: name }, formattedAddress: address,
  addressComponents: [['Vengikkal', 'sublocality'], ['Tiruvannamalai', 'locality'], ['Tamil Nadu', 'administrative_area_level_1'], ['606604', 'postal_code']].map(([longText, t]) => ({ longText, types: [t] })), ...extra })
const KUMARAN = { ...good, name: 'Sri Kumaran Mess', area: 'Vengikkal', city: 'Tiruvannamalai', address: 'No : 375, Selva Nagar Main Road, Vengikkal, Tiruvannamalai, Tamil Nadu 606604' }
const SHOP = gplace('Sri Kumaran Mess', 'Selva Nagar Main Road, Vengikkal, Tiruvannamalai, Tamil Nadu 606604', 12.26, 79.07)
const TVM = { 'Tiruvannamalai, Tamil Nadu': [osm('Tiruvannamalai', 12.23, 79.07, 18)] }
const KEYS = { GOOGLE_MAPS_API_KEY: 'browser-key', GOOGLE_PLACES_SERVER_KEY: 'server-key' }

async function withGoogle({ places, env = KEYS, draft = KUMARAN, map = TVM }) {
  const g = { places, calls: [], status: 200, details: null }
  const fetch = async (u, o) => {
    u = String(u)
    if (u.startsWith('https://places.googleapis.com/')) {
      g.calls.push([u, o])
      const b = u.endsWith(':searchText') ? { places: g.places } : g.details
      return { ok: g.status === 200 && Boolean(b), status: b ? g.status : 404, json: async () => (g.status === 200 ? b || {} : { error: { message: 'API key not valid' } }) }
    }
    if (u.includes('generativelanguage')) return reply({ candidates: [{ content: { parts: [{ text: JSON.stringify({ restaurants: [draft] }) }] } }] })
    if (u.includes('nominatim')) return reply(map[new URL(u).searchParams.get('q')] || [])
    return reply(entry(A, 'One'))
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'suvai-'))
  const make = (e) => createApp({ env: { GEMINI_API_KEY: 'k', PLAYLIST_URL: LIST, ...e }, fetch, dataDir: dir, geoGap: 0, log() {}, geminiWaits: clock() })
  const app = await make(env)
  const settle = async (x = app) => { await x.upkeep(); await x.sync(); await x.idle(); return Object.values(x.store.data.places) }
  return { g, app, make, settle, hold: (x = app) => x.store.data.videos[A].drafts?.[0]?.hold }
}

test('Google finds a shop that OpenStreetMap does not know, also for one already waiting', async () => {
  const t = await withGoogle({ places: [SHOP], env: {} })
  assert.equal((await t.settle()).length, 0); assert.match(t.hold(), /street or area/); assert.equal(t.g.calls.length, 0)
  const later = await t.make(KEYS)
  const [p] = await t.settle(later)
  assert.deepEqual([p.lat, p.approx, p.googlePlaceId, Boolean(p.googleAt)], [12.26, false, 'ChIJabcdefghijk', true])
  assert.equal(t.g.calls[0][1].headers['x-goog-api-key'], 'server-key')
  // Without the browser key there is no Google map to show it on, so Google is not asked.
  const half = await withGoogle({ places: [SHOP], env: { GOOGLE_PLACES_SERVER_KEY: 'server-key' } })
  await half.settle(); assert.equal(half.g.calls.length, 0)
})

test('Google results that are not surely this shop are not used', async () => {
  const other = (c) => SHOP.addressComponents.map((x) => ({ ...x, longText: c[x.types[0]] ?? x.longText }))
  for (const places of [
    [], [{ ...SHOP, displayName: { text: 'Hotel Ashoka' } }], [SHOP, { ...SHOP, id: 'ChIJzzzzzzzzzzz' }],
    [{ ...SHOP, addressComponents: other({ administrative_area_level_1: 'Kerala' }) }],
    [{ ...SHOP, formattedAddress: 'Car Street, Tiruvannamalai', addressComponents: other({ sublocality: 'Car Street', postal_code: '606601' }) }],
    [{ ...SHOP, location: { latitude: 13.08, longitude: 80.27 }, addressComponents: other({ locality: 'Chennai', postal_code: '600001' }) }],
  ]) {
    const t = await withGoogle({ places })
    assert.equal((await t.settle()).length, 0); assert.match(t.hold(), /street or area/)
    await t.settle(); assert.equal(t.g.calls.length, 1) // asked once, not at every check
  }
  const closed = await withGoogle({ places: [{ ...SHOP, businessStatus: 'CLOSED_PERMANENTLY' }] })
  await closed.settle(); assert.match(closed.hold(), /closed/)
  const trichy = await withGoogle({ places: [SHOP], draft: { ...KUMARAN, city: 'Arunai', address: 'Vengikkal' }, map: { 'Arunai, Tamil Nadu': TVM['Tiruvannamalai, Tamil Nadu'] } })
  assert.equal((await trichy.settle()).length, 1) // another name for the town
})

test('a Google error does not stop posting, and the pin becomes exact later', async () => {
  const map = { ...TVM, 'Vengikkal, Tiruvannamalai': [osm('Vengikkal, Tiruvannamalai', 12.25, 79.06, 19)] }
  const t = await withGoogle({ places: [SHOP], map }); t.g.status = 403
  assert.deepEqual((await t.settle()).map((p) => [p.lat, p.approx, p.googleAt]), [[12.25, true, undefined]])
  t.g.status = 200
  assert.deepEqual((await t.settle()).map((p) => [p.lat, p.approx, Boolean(p.googleAt)]), [[12.26, false, true]])
})

test('Google locations are refreshed after 20 days and never kept past 30', async () => {
  const days = (n) => new Date(Date.now() - n * 864e5).toISOString()
  const t = await withGoogle({ places: [SHOP] })
  const [p] = await t.settle(), n = t.g.calls.length
  p.googleAt = days(10); await t.app.upkeep(); assert.equal(t.g.calls.length, n)
  p.googleAt = days(21); t.g.details = { id: 'ChIJnewnewnewne', location: { latitude: 12.27, longitude: 79.08 } }
  await t.app.upkeep(); assert.deepEqual([p.lat, p.googlePlaceId], [12.27, 'ChIJnewnewnewne']); assert.ok(Date.parse(p.googleAt) > Date.now() - 6e4)
  p.googleAt = days(21); t.g.details = null // the ID is gone: search again
  await t.app.upkeep(); assert.equal(p.lat, 12.26)

  await new Promise((r) => t.app.server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${t.app.server.address().port}`
  const seen = async () => (await (await fetch(base + '/api/places')).json()).places.filter((x) => !x.sample).length
  assert.ok(!(await (await fetch(base + '/api/config')).text()).includes('server-key'))
  assert.equal(await seen(), 1)
  p.googleAt = days(30); assert.equal(await seen(), 0) // even before the next check
  t.g.status = 500; await t.app.upkeep(); assert.equal(p.lat, null)
  t.g.status = 200; await t.app.upkeep(); assert.deepEqual([p.lat, await seen()], [12.26, 1])
  t.app.server.close()
})

test("videos wait for Google's daily limit and are never given up on", async () => {
  const C = 'ccccccccccc', daily = { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }
  let refuse = daily, only = null
  const time = clock()
  const asked = []
  const fetch = async (u, o) => {
    if (!String(u).includes('generativelanguage')) return reply([A, B, C].map((id) => entry(id, id)).join(''))
    const id = JSON.parse(o.body).contents[0].parts[0].fileData.fileUri.slice(-11); asked.push(id)
    if (refuse && (!only || only === id)) return { ok: false, status: 429, json: async () => refuse }
    return reply({ candidates: [{ content: { parts: [{ text: '{"restaurants":[]}' }] } }] })
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'suvai-'))
  const app = await createApp({ env: { GEMINI_API_KEY: 'k', PLAYLIST_URL: LIST }, fetch, dataDir: dir, log() {}, geminiWaits: time })
  const check = async () => { asked.length = 0; await app.sync(); await app.idle(); return [...asked] }
  const v = app.store.data.videos
  for (let i = 0; i < 5; i++) {
    assert.equal((await check()).length, 2) // one try with each model
    assert.equal((await check()).length, 0) // and no more until Google's next day
    time.t = nextReset(time.t)
  }
  assert.ok(Object.values(v).every((x) => !x.tries && x.status === 'new' && !x.drafts)); assert.equal(app.store.data.usage.gemini, 0)
  assert.match(v[A].error, /tried again by itself/)
  // One video that is always too much for the per-minute limit goes last and does not stop the others.
  refuse = { error: { code: 429, message: 'Quota exceeded: input tokens per minute' } }; only = A
  await check(); assert.ok(v[B].drafts && v[C].drafts && !v[A].drafts)
  refuse = null; await check()
  assert.ok(v[A].drafts); assert.equal(v[A].error, '')
})

// ---- following channels ----
const clean = { ...good, serves: 'meals', premises: 'shop', cooking: 'protected', clean: 'yes', seating: 'yes' }
const UC = 'UC' + 'x'.repeat(22), UP = 'UU' + 'x'.repeat(22)
const vid = (n) => 'v' + String(n).padStart(10, '0')
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString()

test('reads channel links, and refuses what is not one', () => {
  for (const u of ['https://www.youtube.com/@Food.Tamil?si=x', 'youtube.com/@Food.Tamil/videos', '@Food.Tamil']) assert.deepEqual(channelRef(u), { forHandle: '@Food.Tamil' })
  assert.deepEqual(channelRef('https://www.youtube.com/' + encodeURIComponent('@சுவை')), { forHandle: '@சுவை' })
  assert.deepEqual(channelRef(`https://m.youtube.com/channel/${UC}/featured`), { id: UC })
  assert.deepEqual(channelRef('https://www.youtube.com/user/abc'), { forUsername: 'abc' })
  for (const u of ['', `https://youtube.com.evil.test/@abc`, `https://youtu.be/${A}`, `https://www.youtube.com/watch?v=${A}`, 'https://www.youtube.com/c/abc', 'https://www.youtube.com/%E0%A4%A', 'abc']) assert.equal(channelRef(u), null)
})

// uploads: [{ id, days, title }]. sort: title -> fit. answers: video id -> restaurants.
async function channels({ time = clock([]), uploads, sort = {}, answers = {}, env = {}, list = [] }) {
  const s = { uploads, sort, answers, list, deleted: new Set(), watched: [], sorted: [], sortFails: null, watchFails: null, playlistDown: false }
  const all = () => [...s.uploads, ...s.list].filter((v) => !s.deleted.has(v.id))
  const fetch = async (u, o) => {
    const url = new URL(u)
    if (url.pathname.endsWith('/channels')) {
      const by = url.searchParams.get('forHandle') || url.searchParams.get('id')
      return reply({ items: by === '@food' || by.includes(UC) ? [{ id: UC, snippet: { title: 'Food Tamil' }, contentDetails: { relatedPlaylists: { uploads: UP } } }] : [] })
    }
    if (url.pathname.endsWith('/playlistItems')) {
      if (url.searchParams.get('playlistId') !== UP) return s.playlistDown ? reply({}, false) : reply({ items: s.list.map((v) => ({ contentDetails: { videoId: v.id } })) })
      const from = Number(url.searchParams.get('pageToken') || 0), rows = s.uploads.filter((v) => !s.deleted.has(v.id))
      return reply({ items: rows.slice(from, from + 50).map((v) => ({ contentDetails: { videoId: v.id, videoPublishedAt: daysAgo(v.days) } })), ...(rows.length > from + 50 && { nextPageToken: String(from + 50) }) })
    }
    if (url.pathname.endsWith('/videos')) return reply({ items: url.searchParams.get('id').split(',').map((id) => all().find((v) => v.id === id)).filter(Boolean).map((v) => ({ id: v.id, contentDetails: { duration: v.length || 'PT10M' }, snippet: { title: v.title, channelTitle: 'Food Tamil', channelId: UC, publishedAt: daysAgo(v.days), liveBroadcastContent: v.live || 'none' } })) })
    if (u.includes('generativelanguage')) {
      const parts = JSON.parse(o.body).contents[0].parts
      if (parts[0].fileData) {
        const id = parts[0].fileData.fileUri.slice(-11); s.watched.push(id); s.onWatch?.(id)
        if (s.watchFails) return s.watchFails
        return reply({ candidates: [{ content: { parts: [{ text: JSON.stringify({ restaurants: s.answers[id] || [] }) }] } }] })
      }
      if (s.sortFails) return s.sortFails
      const rows = JSON.parse(parts[0].text.slice(parts[0].text.indexOf('\n\n[') + 2)); s.sorted.push(rows.length)
      return reply({ candidates: [{ content: { parts: [{ text: JSON.stringify({ videos: rows.filter((r) => s.sort[r.title] !== null).map((r) => ({ n: r.n, fit: s.sort[r.title] || 'yes', reason: 'Because' })) }) }] } }] })
    }
    return reply(MAP[url.searchParams.get('q')] || [])
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'suvai-'))
  const app = await createApp({ env: { GEMINI_API_KEY: 'k', YOUTUBE_API_KEY: 'k', ADMIN_PASSWORD: 'open sesame', ...env }, fetch, dataDir: dir, geoGap: 0, log() {}, geminiWaits: time })
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${app.server.address().port}`
  let cookie = ''
  const call = async (method, p, b) => {
    const r = await globalThis.fetch(base + p, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(b || {}) })
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie
    return { status: r.status, body: await r.json() }
  }
  await call('POST', '/api/desk/login', { password: 'open sesame' })
  const add = async (since = daysAgo(365).slice(0, 10), url = '@food') => { const r = await call('POST', '/api/desk/channels', { url, since }); await app.idle(); return r }
  return { s, time, app, call, add, v: app.store.data.videos, data: app.store.data, sync: async () => { await app.sync(); await app.idle() }, stop: () => app.server.close() }
}

test('a followed channel: sorts by title, watches likely videos, posts, skips clear misses, and is credited', async () => {
  const t = await channels({
    uploads: [{ id: A, days: 1, title: 'mess' }, { id: B, days: 2, title: 'recipe' }, { id: vid(1), days: 3, title: 'vlog' }, { id: vid(2), days: 4, title: 'palace' }, { id: vid(3), days: 5, title: 'doubt' }, { id: vid(4), days: 5, title: 'soon', live: 'upcoming' }, { id: vid(5), days: 500, title: 'old' }],
    sort: { recipe: 'no', doubt: null }, answers: { [A]: [clean], [vid(2)]: [{ ...clean, name: 'Grand', commercial: true }], [vid(3)]: [{ ...clean, name: 'Maybe Mess', smallHomely: 'unclear' }] },
  })
  try {
    assert.deepEqual((await t.add()).body, { title: 'Food Tamil', added: 5, known: false, error: '' })
    assert.deepEqual(t.s.watched, [A, vid(1), vid(2), vid(3)]) // newest first, the unsure one last, never the recipe
    assert.deepEqual([A, B, vid(1), vid(2), vid(3)].map((id) => [t.v[id].status, t.v[id].skippedWhy]), [['done', undefined], ['skipped', 'Because'], ['skipped', 'No eatery found in the video'], ['skipped', 'Looks like a commercial restaurant, not a small homely eatery'], ['new', undefined]])
    const pub = (await t.call('GET', '/api/places')).body
    assert.deepEqual([pub.places.map((p) => p.name), pub.channels], [['Santhi Tiffin Center'], [{ id: UC, title: 'Food Tamil' }]])
    const st = (await t.call('GET', '/api/desk/state')).body
    assert.deepEqual([st.channels[0].onMap, st.channels[0].waiting, st.channels[0].skipped], [1, 0, 3])
    await t.sync(); assert.equal(t.s.watched.length, 4) // nothing is watched twice
    // Brought back by a person: watched, but it stays on the desk.
    t.s.answers[B] = [clean]; await t.call('POST', `/api/desk/videos/${B}/restore`); await t.sync()
    assert.deepEqual([t.v[B].status, t.v[B].drafts.length], ['new', 1])
    // A video that leaves YouTube leaves the map too.
    t.s.deleted.add(A); await t.sync(); assert.equal(t.v[A].gone, true)
  } finally { t.stop() }
})

test('the playlist goes first and keeps part of the day', async () => {
  const P = 'ppppppppppp', Q = 'qqqqqqqqqqq'
  const t = await channels({ uploads: Array.from({ length: 60 }, (_, i) => ({ id: vid(i), days: i + 1, title: 't' + i })), list: [{ id: P, days: 400, title: 'P' }], env: { GEMINI_DAILY_LIMIT: '5', PLAYLIST_URL: LIST } })
  try {
    // Added while the channel is being watched: it is next.
    t.s.onWatch = (id) => { if (id === vid(0)) { t.v[Q] = { id: Q, status: 'new', source: 'link', drafts: null, publishedAt: '' } } }
    await t.add()
    assert.deepEqual(t.s.watched, [vid(0), Q, vid(1), vid(2)]); assert.deepEqual(t.s.sorted, [40]) // no more is sorted than needed
    await t.sync()
    assert.deepEqual(t.s.watched.slice(4), [P])
    const { videos } = (await t.call('GET', '/api/desk/state')).body
    assert.equal(videos.filter((v) => v.queued).length, 57)
  } finally { t.stop() }
})

test("the person's playlist wins over the channel, for skipped videos too", async () => {
  const t = await channels({ uploads: [{ id: A, days: 1, title: 'a' }], sort: { a: 'no' }, answers: { [A]: [clean] }, env: { PLAYLIST_URL: LIST } })
  try {
    await t.add(); assert.equal(t.v[A].status, 'skipped')
    t.s.list = [t.s.uploads[0]]; await t.sync()
    assert.deepEqual([t.v[A].source, t.v[A].status], ['playlist', 'done'])
    t.s.list = []; await t.sync(); await t.sync()
    assert.equal(t.v[A].gone, true) // taken out by the person, so the channel does not bring it back
  } finally { t.stop() }
})

test('changing the date and removing a channel forget only what nobody decided about', async () => {
  const t = await channels({ uploads: [{ id: A, days: 1, title: 'a' }, { id: B, days: 100, title: 'b' }, { id: vid(1), days: 101, title: 'c' }, { id: vid(2), days: 2, title: 'd' }], answers: { [A]: [clean] }, env: { GEMINI_DAILY_LIMIT: '1' } })
  try {
    await t.add(); assert.equal(t.v[A].status, 'done')
    await t.call('POST', `/api/desk/videos/${vid(1)}/skip`)
    assert.equal((await t.add(daysAgo(30).slice(0, 10))).body.known, true)
    assert.deepEqual(Object.keys(t.v).sort(), [A, vid(1), vid(2)].sort())
    assert.equal((await t.call('DELETE', `/api/desk/channels/${UC}`)).status, 200)
    assert.deepEqual(Object.keys(t.v).sort(), [A, vid(1)].sort())
    const pub = (await t.call('GET', '/api/places')).body
    assert.deepEqual([pub.places.length, pub.channels.length], [1, 1]) // still on the map, still credited
    assert.equal((await t.call('DELETE', `/api/desk/channels/${UC}`)).status, 404)
  } finally { t.stop() }
})

test('a channel removed while its video is being watched posts nothing', async () => {
  const t = await channels({ uploads: [{ id: A, days: 1, title: 'a' }], answers: { [A]: [clean] } })
  try {
    let removal
    t.s.onWatch = () => { removal = t.call('DELETE', `/api/desk/channels/${UC}`); delete t.data.channels[UC]; delete t.v[A] }
    await t.add(); await removal
    assert.deepEqual([Object.keys(t.data.places), Object.keys(t.v)], [[], []])
  } finally { t.stop() }
})

test('channel problems are shown, and do not lose videos or stop the playlist', async () => {
  const t = await channels({ uploads: [{ id: A, days: 1, title: 'a' }], answers: { [A]: [clean] }, env: { PLAYLIST_URL: LIST } })
  try {
    assert.equal((await t.add(undefined, 'https://www.youtube.com/@nobody')).status, 404)
    assert.equal((await t.add(undefined, 'https://example.com/@food')).status, 400)
    for (const since of ['', '2026-02-31', '2999-01-01']) assert.equal((await t.add(since)).status, 400)
    assert.deepEqual(t.data.channels, {})
    t.s.sortFails = { ok: false, status: 429, json: async () => ({ error: { message: 'per day' } }) }
    await t.add(); await t.sync()
    assert.deepEqual([t.v[A].status, t.s.watched.length], ['new', 0])
    assert.match((await t.call('GET', '/api/desk/state')).body.sortError, /daily limit/)
    // Errors that waiting does not cure: watched unsorted after three tries.
    t.time.t = nextReset(t.time.t)
    t.s.sortFails = { ok: false, status: 400, json: async () => ({ error: { message: 'bad' } }) }
    await t.sync(); await t.sync(); assert.equal(t.s.watched.length, 0)
    await t.sync(); assert.equal(t.v[A].status, 'done')
    // The playlist being down does not hold up channels.
    t.s.playlistDown = true; t.s.sortFails = null; t.s.uploads.unshift({ id: B, days: 0, title: 'b' })
    await assert.rejects(t.app.sync()); await t.app.idle()
    assert.equal(t.v[B].status, 'skipped')
  } finally { t.stop() }
  const none = await channels({ uploads: [], env: { YOUTUBE_API_KEY: '' } })
  try { assert.match((await none.add()).body.error, /YOUTUBE_API_KEY/) } finally { none.stop() }
})

// ---- Google's limits ----
test("Google's day starts at midnight Pacific time, also when the clocks change", () => {
  for (const [now, next] of [['2027-01-01T18:30:00Z', '2027-01-02T08:00:00Z'], ['2027-07-01T06:59:59Z', '2027-07-01T07:00:00Z'], ['2027-03-14T08:30:00Z', '2027-03-15T07:00:00Z'], ['2026-11-01T07:30:00Z', '2026-11-02T08:00:00Z']]) {
    const at = nextReset(Date.parse(now))
    assert.equal(new Date(at).toISOString(), next.replace('Z', '.000Z'))
    assert.notEqual(googleDay(at), googleDay(at - 1))
  }
  assert.deepEqual(['PT1H2M3S', 'PT45S', 'P1DT1S', 'P0D', '', undefined].map(duration), [3723, 45, 86401, 0, 0, 0])
})

test('never more requests or tokens in a minute, or requests in a day, than allowed', async () => {
  const time = clock(), q = makeQuota({ video: ['m'], ...time }), sent = []
  const ask = async (m, tokens) => { const turn = await q.take(m, tokens); if (turn) sent.push({ at: turn.at, tokens }); return turn }
  const most = (of) => Math.max(...sent.map((x) => sent.filter((y) => y.at >= x.at && y.at < x.at + 60000).reduce((n, y) => n + of(y), 0)))
  await Promise.all(Array.from({ length: 12 }, () => ask('m', 1000))) // all at once
  assert.equal(most(() => 1), 5)
  for (let i = 0; i < 12; i++) await ask('m', 90000)
  assert.ok(most((x) => x.tokens) <= 250000)
  assert.deepEqual([sent.length, q.left('m'), await q.take('m', 1)], [20, 0, null])
  time.t = nextReset(time.t); assert.equal(q.left('m'), 20)
  // Numbers from .env replace the free ones, for the models that watch videos only.
  const paid = makeQuota({ video: ['m'], env: { GEMINI_RPD: '1000', GEMINI_RPM: '', GEMINI_TPM: 'x', GEMINI_VIDEO_HOURS: '0' }, ...time })
  assert.deepEqual([paid.left('m'), paid.left('gemini-3.5-flash-lite'), paid.secondsLeft()], [1000, 500, Infinity])
})

test('long videos are watched with fewer pictures, and the real token count is kept', async () => {
  const time = clock(), sent = []
  const fetch = async (u, o) => { sent.push(JSON.parse(o.body).contents[0].parts[0]); return reply({ candidates: [{ content: { parts: [{ text: '{"restaurants":[]}' }] } }], usageMetadata: { promptTokenCount: 200000 } }) }
  const usage = {}, gemini = { key: 'k', model: 'm', quota: makeQuota({ usage, video: ['m'], ...time }) }
  await analyse(fetch, gemini, { id: A, seconds: 600 }, time)
  assert.equal(sent[0].videoMetadata, undefined); assert.deepEqual([usage.recent.m[0].tokens, usage.seconds], [200000, 600])
  await analyse(fetch, gemini, { id: A, seconds: 3600 }, time)
  assert.ok(sent[1].videoMetadata.fps >= 0.2 && sent[1].videoMetadata.fps < 1); assert.ok(time.slept[0] > 60000)
  await assert.rejects(analyse(fetch, gemini, { id: A, seconds: 3 * 3600 }, time), /too long/); assert.equal(sent.length, 2)
  await analyse(fetch, gemini, { id: A }, time); assert.equal(usage.seconds, 4200 + 2000) // length not known before
})

test('titles are sorted by a lighter model, and a limit per minute is waited for as long as Google says', async () => {
  const time = clock(), asked = []
  let refuse = true
  const fetch = async (u) => {
    asked.push(String(u).match(/models\/([^:]+)/)[1])
    if (refuse) { refuse = false; return { ok: false, status: 429, json: async () => ({ error: { message: 'per minute', details: [{ retryDelay: '37.5s' }] } }) } }
    return reply({ candidates: [{ content: { parts: [{ text: '{"videos":[{"n":1,"fit":"no","reason":"Recipe"}]}' }] } }] })
  }
  assert.equal((await sortVideos(fetch, { key: 'k', model: 'm' }, [{ title: 'x' }], time))[0].fit, 'no')
  assert.deepEqual([asked, time.slept], [['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite'], [38500]])
})

test("the queue stays within the day's requests and video hours, with room kept for the playlist", async () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ id: vid(i), days: i + 1, title: 't' + i }))
  const t = await channels({ uploads: many })
  try {
    await t.add(); assert.equal(t.s.watched.length, 32) // 2 models with 20 requests each, 8 kept
    const { today } = (await t.call('GET', '/api/desk/state')).body
    assert.deepEqual([today.limit, today.requestsLeft, today.requests], [40, 8, 40])
    await t.sync(); assert.equal(t.s.watched.length, 32)
    t.time.t = nextReset(t.time.t); await t.sync(); assert.equal(t.s.watched.length, 60)
  } finally { t.stop() }
  // 8 hours a day, 1.6 of them kept: six of an hour, and then a short one that still fits.
  const h = await channels({ uploads: [...many.slice(0, 9).map((v) => ({ ...v, length: 'PT1H' })), { id: B, days: 300, title: 'short', length: 'PT5M' }, { id: A, days: 301, title: 'huge', length: 'PT3H' }], list: [] })
  try {
    await h.add(); assert.deepEqual([h.s.watched.length, h.s.watched.at(-1)], [7, B])
    const huge = (await h.call('GET', '/api/desk/state')).body.videos.find((v) => v.id === A)
    assert.match(huge.error, /180 minutes long/); assert.equal(huge.queued, false)
    assert.equal((await h.call('POST', `/api/desk/videos/${A}/draft`)).status, 400)
    h.time.t = nextReset(h.time.t); await h.sync(); assert.equal(h.s.watched.length, 10)
  } finally { h.stop() }
})

test('places from channels are checked strictly, and the playlist is not', async () => {
  const d = (x) => cleanDraft({ ...clean, ...x })
  const posted = [{}, { seating: 'no' }, { cooking: 'unclear' }, { premises: 'covered' }]
  const waits = [[{ serves: 'unclear' }, /breakfast/], [{ clean: 'unclear' }, /clean/], [{ cooking: 'exposed' }, /uncovered near/], [{ premises: 'covered', seating: 'no' }, /seating/],
    [{ premises: 'covered', seating: 'unclear' }, /seating/], [{ premises: 'open' }, /open street/], [{ premises: 'unclear' }, /proper shop/], [{ serves: 'nonsense' }, /breakfast/]]
  const skipped = [[{ serves: 'snacks' }, /snacks/], [{ clean: 'no' }, /clean/], [{ premises: 'open', cooking: 'exposed' }, /open street/], [{ commercial: true }, /commercial/]]
  for (const x of posted) assert.equal(holdReason(d(x), true), '', JSON.stringify(x))
  for (const [x, why] of waits) { assert.match(holdReason(d(x), true), why); assert.equal(channelMiss(d(x)), '') }
  for (const [x, why] of skipped) { assert.match(holdReason(d(x), true), why); assert.match(channelMiss(d(x)), why) }
  for (const [x] of [...waits, ...skipped.slice(0, 3)]) assert.equal(holdReason(d(x)), '')

  const P = 'ppppppppppp', snack = { ...clean, name: 'Bajji Kadai', serves: 'snacks' }
  const t = await channels({ uploads: [{ id: A, days: 1, title: 'a' }, { id: B, days: 2, title: 'b' }, { id: vid(1), days: 3, title: 'c' }], list: [{ id: P, days: 9, title: 'P' }], env: { PLAYLIST_URL: LIST },
    answers: { [A]: [snack], [B]: [{ ...clean, name: 'Quiet Mess', clean: 'unclear' }, snack], [vid(1)]: [clean, snack], [P]: [{ ...good, name: 'My Pick', serves: 'snacks' }] } })
  try {
    await t.add(); await t.sync()
    assert.deepEqual([t.v[A].status, t.v[B].status, t.v[vid(1)].status, t.v[P].status], ['skipped', 'new', 'done', 'done'])
    assert.match(t.v[A].skippedWhy, /snacks/); assert.match(t.v[B].drafts[0].hold, /clean/)
    assert.deepEqual(Object.values(t.data.places).map((p) => p.name).sort(), ['My Pick', 'Santhi Tiffin Center'])
  } finally { t.stop() }
})

test('channel videos watched before the stricter checks are watched once more, the playlist is not', async () => {
  const P = 'ppppppppppp'
  const t = await channels({ uploads: [{ id: A, days: 1, title: 'a' }], list: [{ id: P, days: 9, title: 'P' }], env: { PLAYLIST_URL: LIST }, answers: { [A]: [{ ...clean, serves: 'snacks' }] } })
  try {
    const old = { drafts: [cleanDraft({ ...good, name: 'Old One' })], draftedBy: 2, status: 'new', error: '' }
    for (const d of old.drafts) for (const k of ['serves', 'premises', 'cooking', 'clean', 'seating']) delete d[k]
    t.v[A] = { id: A, source: 'channel', fit: 'yes', channelId: UC, publishedAt: daysAgo(1), ...structuredClone(old) }; t.v[A].drafts[0].hold = 'Something'
    t.v[P] = { id: P, source: 'playlist', publishedAt: daysAgo(9), ...structuredClone(old) }
    await t.add(); await t.sync(); await t.sync()
    assert.deepEqual([t.s.watched, t.v[A].status, t.v[P].status], [[A], 'skipped', 'done'])
  } finally { t.stop() }
})
