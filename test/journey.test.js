import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../src/server.js'
import { decode, makeRouter, thin } from '../src/route.js'
import { findTown, km, mapsLink, nearestTown, openAt, plan, searchTowns, townById, townId } from '../public/plan.js'
import { TOWNS } from '../public/towns.js'

const at = (h, m = 0) => h * 60 + m
// Chennai to Madurai along the highway, thinned: latitude, longitude.
const LINE = [[13.088, 80.278], [12.954, 80.119], [12.688, 79.96], [12.408, 79.821], [12.213, 79.64], [11.95, 79.474], [11.678, 79.275], [11.457, 79.033], [11.227, 78.891], [10.964, 78.762], [10.804, 78.712], [10.767, 78.674], [10.55, 78.502], [10.351, 78.324], [10.2, 78.221], [10.034, 78.155], [9.917, 78.119]]
const HOURS = 6.3
const route = (() => {
  let d = 0
  const along = LINE.map((p, i) => (i ? (d += km(LINE[i - 1], p)) : 0))
  return { km: 456, seconds: HOURS * 3600, points: LINE.map((p, i) => [...p, Math.round(along[i] / d * HOURS * 3600)]) }
})()
const [from, to] = [townById('chennai'), townById('madurai')]
const shop = (id, lat, lng, meals, more = {}) => ({ id, name: id, city: 'X', lat, lng, meals, diet: 'veg', hours: '', ...more })
const ids = (list) => list.map((o) => o.place.id)
const go = (places, more = {}) => plan({ route, from, to, places, start: at(6), arrive: at(13), weekday: 1, ...more })

test('towns are found by their start, other names and nearest place, and each has its own id', () => {
  assert.equal(searchTowns('trich')[0][0], 'Tiruchirappalli')
  assert.equal(searchTowns('tanj')[0][0], 'Thanjavur')
  assert.equal(findTown(' pondy ')[0], 'Puducherry'); assert.equal(findTown('Nowhere'), null); assert.deepEqual(searchTowns('  '), [])
  assert.equal(nearestTown([9.92, 78.13]).town[0], 'Madurai')
  assert.equal(new Set(TOWNS.map(townId)).size, TOWNS.length)
  for (const t of TOWNS) assert.ok(t[1] > 7.9 && t[1] < 15 && t[2] > 74 && t[2] < 80.5, t[0])
})

test('opening hours are believed only when they are clear', () => {
  const mon = 1, sun = 0
  for (const [text, minute, day, expected] of [
    ['7:00 PM - 10:00 PM (Closed Sundays)', at(20), mon, true], ['7:00 PM - 10:00 PM (Closed Sundays)', at(20), sun, false], ['7:00 PM - 10:00 PM (Closed Sundays)', at(13), mon, false],
    ['11.45am - 3.45pm', at(13), mon, true], ['9am to 2pm', at(14, 30), mon, false], ['6 to 10 am, 6 to 10 pm', at(19), mon, true], ['11 to 2 pm', at(12), mon, true], ['11 to 2 pm', at(23), mon, false],
    ['Fri-Sun: 6:00 PM - 9:00 PM', at(19), mon, false], ['Fri-Sun: 6:00 PM - 9:00 PM', at(19), sun, true], ['11:30 AM - 3:00 PM, Sunday holiday', at(12), sun, false],
    ['Mon-Sat 8:00 AM - 11:00 AM, 12:00 PM - 3:30 PM (Sun closed)', at(13), mon, true], ['24 hours', at(3), mon, true], ['6 PM - 1 AM', at(24, 30), mon, true],
    ['Lunch 12:30 PM - 2:30 PM (Mon-Sat), Dinner 7 days', at(13), sun, false],
    ['', at(8), mon, null], ['from 7:30 AM', at(9), mon, null], ['10:00 AM onwards', at(9), mon, null], ['11:30 AM - 3:30 PM, 5:30 PM onwards', at(20), mon, null], ['Open morning and evening', at(8), mon, null],
  ]) assert.equal(openAt(text, minute, day), expected, `${text} at ${minute / 60}`)
})

test('each meal is offered where the traveller is at that time', () => {
  const tindivanam = shop('tindivanam', 12.22, 79.65, ['breakfast', 'lunch']), trichy = shop('trichy', 10.8, 78.71, ['lunch', 'breakfast']), chennai = shop('dinner only', 13, 80.1, ['dinner'])
  const t = go([trichy, tindivanam, chennai])
  assert.deepEqual(t.meals.map((m) => m.meal), ['breakfast', 'lunch'])
  assert.deepEqual(t.meals.map((m) => ids(m.options)), [['tindivanam'], []]) // Trichy is passed at about 11, too early for lunch
  assert.ok(Math.abs(t.meals[0].options[0].at - at(8)) < 30)
  assert.deepEqual([ids(t.meals[1].close), t.meals[1].close[0].miss > 0], [['trichy'], true])
  // Leaving as much later as it says makes it fit.
  const { shift } = t.meals[1].close[0]
  assert.ok(shift > 30 && shift < 90)
  assert.deepEqual(ids(go([trichy], { start: at(6) + shift, arrive: at(13) + shift }).meals.find((m) => m.meal === 'lunch').options), ['trichy'])
  assert.equal(go([{ ...trichy, hours: '6 AM - 11:45 AM' }]).meals[1].close[0].shift, 0) // closed by then
  assert.deepEqual(t.passing, ['Chengalpattu', 'Villupuram', 'Tiruchirappalli'])
  // Two hours later, lunch is in Trichy.
  assert.deepEqual(ids(go([trichy], { start: at(8), arrive: at(15) }).meals.find((m) => m.meal === 'lunch').options), ['trichy'])
})

test('closed, far and unfit places are left out, and the better ones come first', () => {
  const near = (id, more) => shop(id, 12.22, 79.65, ['breakfast'], more)
  const all = [near('closed', { hours: '6 PM - 9 PM' }), near('unknown'), near('open', { hours: '6 AM - 11 AM' }), shop('8 km off', 12.28, 79.58, ['breakfast']), near('mixed', { diet: 'both', hours: '6 AM - 11 AM' }), near('no pin', { lat: null })]
  const first = (more) => ids(go(all, more).meals[0].options)
  assert.deepEqual(first(), ['open', 'mixed', 'unknown'])
  assert.deepEqual(first({ diet: 'veg', detour: 10 }), ['open', 'unknown', '8 km off'])
  assert.deepEqual(go(all, { wanted: ['lunch'] }).meals.map((m) => m.meal), ['lunch'])
  assert.deepEqual(ids(go([all[3]]).meals[0].close), ['8 km off'])
})

test('an empty stretch is said honestly', () => {
  const { meals } = go([])
  assert.deepEqual([meals[0].options, meals[0].close], [[], []])
  assert.ok(meals[0].stretch.every((x) => typeof x === 'string') && meals[0].stretch[0] !== meals[0].stretch[1])
})

test('times: estimated, too short, over midnight, and a meal just after arriving', () => {
  const auto = go([], { arrive: null })
  assert.ok(auto.estimated && auto.end - auto.start > HOURS * 60 * 1.15 && auto.end - auto.start < HOURS * 60 * 1.15 + 90)
  const fast = go([], { arrive: at(9) })
  assert.ok(fast.tooFast && fast.end > at(12))
  const night = go([shop('madurai', 9.92, 78.12, ['breakfast'], { hours: '7 AM - 10 AM, closed Tuesday' })], { start: at(21), arrive: at(6, 30) })
  assert.equal(night.end, at(30, 30))
  const b = night.meals.find((m) => m.meal === 'breakfast')
  assert.ok(b.after && b.at === at(31))
  assert.deepEqual(ids(b.options), []) // left on Monday, so it is Tuesday by then
  const wed = go([shop('madurai', 9.92, 78.12, ['breakfast'], { hours: '7 AM - 10 AM, closed Tuesday' }), shop('chennai', 13.08, 80.27, ['breakfast'])], { start: at(21), arrive: at(6, 30), weekday: 2 })
  assert.deepEqual(wed.meals.find((m) => m.meal === 'breakfast').options.map((o) => [o.place.id, o.at]), [['madurai', at(31)]])
  assert.ok(go([], { start: at(12), arrive: at(11, 30) }).meals.every((m) => m.at <= at(36)))
})

test('the Google Maps link has the stops, and no Google position', () => {
  const a = { name: 'A | B', city: 'Salem', address: '', lat: 1, lng: 2, googleAt: 'x', googlePlaceId: 'ID1' }, b = { name: 'B', city: 'Erode', lat: 11.1, lng: 77.2 }
  const u = new URL(mapsLink(from, to, [a, b]))
  assert.equal(u.searchParams.get('origin'), 'Chennai, India'); assert.equal(u.searchParams.get('waypoints'), 'A   B, Salem|11.1,77.2')
  assert.equal(u.searchParams.get('waypoint_place_ids'), null)
  assert.equal(new URL(mapsLink(from, to, [a])).searchParams.get('waypoint_place_ids'), 'ID1')
  assert.equal(new URL(mapsLink(from, to, [])).searchParams.get('waypoints'), null)
})

// ---- the route service ----
function encode(points) {
  let out = '', prev = [0, 0]
  for (const p of points) for (const i of [0, 1]) {
    const v = Math.round(p[i] * 1e5), d = v - Math.round(prev[i] * 1e5)
    let n = d < 0 ? ~(d << 1) : d << 1
    while (n >= 32) { out += String.fromCharCode((32 | (n & 31)) + 63); n >>= 5 }
    out += String.fromCharCode(n + 63)
    if (i) prev = p
  }
  return out
}
const answer = { code: 'Ok', routes: [{ distance: 455618, duration: 1700, geometry: encode(LINE), legs: [{ annotation: { duration: LINE.slice(1).map(() => 100) } }] }] }
const ok = (b, status = 200) => ({ ok: status < 400, status, json: async () => b })

test('reads and thins the road, and keeps the whole time', async () => {
  assert.deepEqual(decode('_p~iF~ps|U_ulLnnqC_mqNvxq`@'), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]])
  assert.deepEqual(thin([[0, 0], [0, 0.5], [0, 1], [1, 1]]), [[0, 0], [0, 1], [1, 1]])
  const seen = []
  const r = await makeRouter({ gap: 0, contact: 'me', fetch: async (u, o) => { seen.push([u, o.headers['user-agent']]); return ok(answer) } })('chennai', 'madurai')
  assert.deepEqual([r.km, r.seconds, r.points.at(-1)], [455.6, 1700, [9.917, 78.119, 1700]])
  assert.ok(seen[0][0].startsWith('https://routing.openstreetmap.de/routed-car/route/v1/driving/80.278,13.088;78.12,9.919?') && seen[0][1].includes('suvai-map'))
})

test('the free route service is asked as little as possible', async () => {
  let asked = 0, t = 0
  const router = makeRouter({ gap: 0, now: () => t, fetch: async () => { asked++; return ok(answer) } })
  await Promise.all([router('chennai', 'madurai', 'a'), router('chennai', 'madurai', 'b')]); await router('chennai', 'madurai', 'c')
  assert.equal(asked, 1)
  for (const [a, b] of [['chennai', 'x'], ['chennai', 'chennai'], [null, '__proto__']]) await assert.rejects(router(a, b), { status: 400 })
  const many = TOWNS.slice(4, 30).map(townId)
  for (const x of many.slice(0, 20)) await router('chennai', x, 'greedy')
  await assert.rejects(router('chennai', many[20], 'greedy'), { status: 429 })
  await router('chennai', many[20], 'other'); await router('chennai', many[0], 'greedy') // kept answers are always given
  t = 601e3; await router('chennai', many[21], 'greedy')
  const line = await Promise.allSettled(many.slice(0, 12).map((x, i) => router('madurai', x, 'v' + i)))
  assert.equal(line.filter((x) => x.reason?.status === 503).length, 4)
})

test('a route that fails is told and not kept', async () => {
  const replies = [async () => { throw new Error('down') }, async () => ok({}, 429), async () => ok({ code: 'NoRoute' }, 400), async () => ok({ code: 'Ok', routes: [] }), async () => ok(answer)]
  const router = makeRouter({ gap: 0, fetch: () => replies.shift()() })
  for (const status of [502, 502, 404, 502]) await assert.rejects(router('chennai', 'madurai'), { status })
  assert.equal((await router('chennai', 'madurai')).km, 455.6)
})

test('the journey page and its routes are public', async () => {
  const app = await createApp({ env: { CONTACT_EMAIL: 'x@example.com' }, geoGap: 0, fetch: async () => ok(answer), dataDir: await mkdtemp(path.join(os.tmpdir(), 'suvai-')), log() {} })
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${app.server.address().port}`, headers = { 'x-forwarded-for': '203.0.113.5', 'tailscale-funnel-request': '?1' }
  try {
    for (const p of ['/journey?from=chennai', '/journey.js', '/journey.css', '/plan.js', '/towns.js']) assert.equal((await fetch(base + p, { headers })).status, 200, p)
    assert.equal((await (await fetch(base + '/api/route?from=chennai&to=madurai', { headers })).json()).km, 455.6)
    const bad = await fetch(base + '/api/route?from=chennai&to=1,2', { headers })
    assert.deepEqual([bad.status, (await bad.json()).error], [400, 'Choose both towns from the list'])
  } finally { app.server.close() }
})
