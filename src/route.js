// Driving routes between two towns, from the free OpenStreetMap routing server run by FOSSGIS: routing.openstreetmap.de/about.html
// Its rules: one request a second at most, no heavy use, a user agent, and credit on the page with a link to fix the map.
// So visitors can only ask for towns in public/towns.js, answers are kept, and there is a limit for each visitor and for the day.
import { TOWNS } from '../public/towns.js'
import { townId } from '../public/plan.js'
import { Oops } from './oops.js'

const KEEP = 400, LINE = 8, A_DAY = 1500, EACH = 20, TEN_MINUTES = 600e3
const towns = new Map(TOWNS.map((t) => [townId(t), t]))

/** Google's encoded polyline, which OSRM uses too. */
export function decode(s) {
  const out = []
  let i = 0, lat = 0, lng = 0
  const next = () => { let n = 0, shift = 0, b; do { b = s.charCodeAt(i++) - 63; n |= (b & 31) << shift; shift += 5 } while (b >= 32); return n & 1 ? ~(n >> 1) : n >> 1 }
  while (i < s.length) { lat += next(); lng += next(); out.push([lat / 1e5, lng / 1e5]) }
  return out
}

/** Leaves out points that change the line by less than about 50 metres (Douglas-Peucker). */
export function thin(points, limit = 0.00045) {
  const keep = new Set([0, points.length - 1]), todo = [[0, points.length - 1]]
  while (todo.length) {
    const [a, b] = todo.pop()
    const [p, q] = [points[a], points[b]], k = Math.cos(p[0] * Math.PI / 180)
    const X = (q[1] - p[1]) * k, Y = q[0] - p[0]
    let far = limit, at = 0
    for (let i = a + 1; i < b; i++) {
      const x = (points[i][1] - p[1]) * k, y = points[i][0] - p[0]
      const t = Math.max(0, Math.min(1, (x * X + y * Y) / (X * X + Y * Y || 1)))
      const d = Math.hypot(x - t * X, y - t * Y)
      if (d > far) { far = d; at = i }
    }
    if (at) { keep.add(at); todo.push([a, at], [at, b]) }
  }
  return [...keep].sort((a, b) => a - b).map((i) => points[i])
}

export function makeRouter({ fetch, contact, gap = 1100, now = Date.now }) {
  const cache = new Map(), asking = new Map(), visitors = new Map()
  let next = 0, waiting = 0, day = '', asked = 0

  async function ask(a, b) {
    const wait = Math.max(0, next - Date.now())
    next = Date.now() + wait + gap
    await new Promise((r) => setTimeout(r, wait))
    const q = 'overview=full&geometries=polyline&annotations=duration&steps=false'
    const sorry = new Oops(502, 'The route service is not answering. Please try again in a minute')
    let j
    try {
      const r = await fetch(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${a[2]},${a[1]};${b[2]},${b[1]}?${q}`,
        { headers: { 'user-agent': `suvai-map/0.1 (${contact || 'self-hosted'})` }, signal: AbortSignal.timeout(15000) })
      j = await r.json()
      if (!r.ok && j.code !== 'NoRoute') throw sorry
    } catch { throw sorry }
    if (j.code === 'NoRoute') throw new Oops(404, 'No road was found between these towns')
    const r = j.routes?.[0], line = decode(r?.geometry || ''), times = r?.legs?.[0]?.annotation?.duration || []
    if (line.length < 2 || times.length !== line.length - 1 || !(r.duration > 0)) throw sorry
    // The times of the pieces leave out turns, so they are stretched to the whole.
    const sum = times.reduce((n, x) => n + x, 0) || 1
    let t = 0
    const points = line.map((p, i) => [...p, i ? (t += times[i - 1]) : 0])
    return { km: Math.round(r.distance / 100) / 10, seconds: Math.round(r.duration), points: thin(points).map(([x, y, s]) => [Number(x.toFixed(4)), Number(y.toFixed(4)), Math.round(s / sum * r.duration)]) }
  }

  /** from and to are ids of towns. visitor: who is asking, only to share the free service fairly; it is not stored. */
  return async function route(from, to, visitor = '') {
    const a = towns.get(from), b = towns.get(to)
    if (!a || !b) throw new Oops(400, 'Choose both towns from the list')
    if (a === b) throw new Oops(400, 'Choose two different towns')
    const key = `${from}>${to}`
    if (cache.has(key)) { const r = cache.get(key); cache.delete(key); cache.set(key, r); return r }
    if (asking.has(key)) return asking.get(key)

    const t = now(), today = new Date(t).toISOString().slice(0, 10)
    if (day !== today) { day = today; asked = 0 }
    for (const [v, times] of visitors) if (times.at(-1) < t - TEN_MINUTES) visitors.delete(v)
    const mine = (visitors.get(visitor) || []).filter((x) => x > t - TEN_MINUTES)
    if (mine.length >= EACH) throw new Oops(429, 'You have looked up many journeys. Please try again in ten minutes')
    if (waiting >= LINE || asked >= A_DAY) throw new Oops(503, asked >= A_DAY ? 'Too many journeys were planned today. Please try again tomorrow' : 'Many people are planning a journey right now. Please try again in a minute')
    visitors.set(visitor, [...mine, t])
    asked++; waiting++
    const p = ask(a, b).then((r) => { if (cache.size >= KEEP) cache.delete(cache.keys().next().value); cache.set(key, r); return r })
      .finally(() => { waiting--; asking.delete(key) })
    asking.set(key, p)
    return p
  }
}
