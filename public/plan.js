// The thinking behind the journey page, with no page in it: where the traveller is at mealtimes, and which places are near then.
// It runs in the browser, so a change of time, food or detour needs no new request.
// Times are minutes from midnight of the day the journey starts, so 1500 is 1 am the next day.
import { TOWNS } from './towns.js'

export const WINDOWS = { breakfast: [420, 630, 510], lunch: [720, 900, 780], dinner: [1140, 1320, 1200] } // from, to, best
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const EARLY = 90 // how far outside the mealtime the "nearest to a match" places may be
const AFTER = 60 // a meal that starts this soon after arriving is offered at the destination

// ---- towns ----
const plain = (s) => s.toLowerCase().replace(/[^a-z]/g, '')
export const townId = (t) => t[0].toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '')
const byId = new Map(TOWNS.map((t) => [townId(t), t]))
export const townById = (id) => byId.get(id) || null
/** Towns whose name, or another name, starts with what is typed. Big towns first. */
export function searchTowns(q, max = 7) {
  const w = plain(q)
  if (!w) return []
  const names = (t) => [t[0], ...t.slice(4)].map(plain)
  const starts = TOWNS.filter((t) => names(t).some((n) => n.startsWith(w)))
  return [...starts, ...(w.length > 2 ? TOWNS.filter((t) => !starts.includes(t) && names(t).some((n) => n.includes(w))) : [])].slice(0, max)
}
export function findTown(q) {
  const w = plain(q)
  return w ? TOWNS.find((t) => [t[0], ...t.slice(4)].some((n) => plain(n) === w)) || null : null
}
export function km([a, b], [c, d]) {
  const y = (c - a) * 111.2, x = (d - b) * 111.2 * Math.cos((a + c) * Math.PI / 360)
  return Math.hypot(x, y)
}
export function nearestTown(p, minSize = 0) {
  let best = null, least = Infinity
  for (const t of TOWNS) { const d = t[3] >= minSize ? km(p, [t[1], t[2]]) : Infinity; if (d < least) { best = t; least = d } }
  return { town: best, km: least }
}

// ---- opening hours, which are free text such as "6 to 10 am, 6 to 10 pm (closed Sundays)" ----
const DAY = '(sun|mon|tue|wed|thu|fri|sat)[a-z]*\\.?'
/** @returns {boolean|null} open at this minute of this weekday (0 = Sunday); null when the text does not say clearly */
export function openAt(hours, minute, weekday) {
  let s = ` ${String(hours || '').toLowerCase().replace(/[–—]/g, '-').replace(/\b([ap])\.?m\b\.?/g, '$1m')} `
  if (!s.trim()) return null
  const closed = new Set()
  const shut = (_, d) => { closed.add(DAYS.indexOf(d)); return ' ' }
  s = s.replace(new RegExp(`\\b(?:closed|holiday)\\s*(?:on|:)?\\s*${DAY}`, 'g'), shut).replace(new RegExp(`\\b${DAY}\\s*(?:is\\s*)?(?:closed|holiday)`, 'g'), shut)
  if (closed.has(weekday)) return false
  const spans = []
  s = s.replace(new RegExp(`\\b${DAY}\\s*(?:-|to)\\s*${DAY}`, 'g'), (_, a, b) => { spans.push([DAYS.indexOf(a), DAYS.indexOf(b)]); return ' ' })
  if (spans.length > 1) return null
  if (spans.length && (weekday - spans[0][0] + 7) % 7 > (spans[0][1] - spans[0][0] + 7) % 7) return false
  if (/\b24\s*(?:hours|hrs)\b|\b24\s*[x/]\s*7\b/.test(s)) return true
  const ranges = []
  const at = (h, m, half) => (Number(h) % 12) * 60 + Number(m || 0) + (half === 'pm' ? 720 : 0)
  s = s.replace(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*(?:-|to|till|until)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/g, (_, h1, m1, a1, h2, m2, a2) => {
    const end = at(h2, m2, a2)
    let start = at(h1, m1, a1 || a2)
    if (!a1 && start >= end) start = at(h1, m1, a2 === 'pm' ? 'am' : 'pm') // "11 to 2 pm"
    ranges.push([start, end <= start ? end + 1440 : end])
    return ' '
  })
  const t = ((minute % 1440) + 1440) % 1440
  if (ranges.some(([a, b]) => (t >= a && t < b) || (t + 1440 >= a && t + 1440 < b))) return true
  // Only sure that it is closed when nothing else is written that could matter.
  const rest = s.replace(/\b(?:and|open|opens|daily|every ?day|all days|hours|timings?|from|morning|evening|afternoon|night|breakfast|lunch|dinner)\b/g, ' ')
  return ranges.length && !/[a-z\d]/.test(rest) ? false : null
}

// ---- the route: points are [lat, lng, seconds of driving from the start] ----
function measure(route) {
  let at = 0
  return route.points.map((p, i) => [p[0], p[1], p[2], i ? (at += km(route.points[i - 1], p)) : 0])
}
/** The spot on the road nearest to a place. */
function project(track, [lat, lng]) {
  const k = Math.cos(lat * Math.PI / 180)
  let best = { off: Infinity }
  for (let i = 1; i < track.length; i++) {
    const [a, b] = [track[i - 1], track[i]]
    const X = (b[1] - a[1]) * k, Y = b[0] - a[0], x = (lng - a[1]) * k, y = lat - a[0]
    const t = Math.max(0, Math.min(1, (x * X + y * Y) / (X * X + Y * Y || 1)))
    const off = Math.hypot(x - t * X, y - t * Y) * 111.2
    if (off < best.off) best = { off, secs: a[2] + t * (b[2] - a[2]), along: a[3] + t * (b[3] - a[3]) }
  }
  return best
}
function spotAt(track, secs) {
  const i = Math.max(1, track.findIndex((p) => p[2] >= secs)), b = track[i] || track.at(-1), a = track[i - 1]
  const t = Math.max(0, Math.min(1, (secs - a[2]) / (b[2] - a[2] || 1)))
  return { point: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], along: a[3] + t * (b[3] - a[3]) }
}
/** A few sizeable towns on the way, spread over the route. */
function passing(track, from, to) {
  const all = TOWNS.filter((t) => t !== from && t !== to && t[3] >= 55).map((t) => ({ t, ...project(track, [t[1], t[2]]) }))
    .filter((x) => x.off < 5 && x.along > track.at(-1)[3] * 0.1 && x.along < track.at(-1)[3] * 0.9).sort((a, b) => b.t[3] - a.t[3])
  const out = []
  for (const x of all) if (out.length < 4 && out.every((o) => Math.abs(o.along - x.along) > track.at(-1)[3] / 8)) out.push(x)
  return out.sort((a, b) => a.along - b.along).map((x) => x.t[0])
}

// Driving times from the map are without traffic, and nobody drives for hours without a stop.
/** @returns {number} minutes the journey takes when no arrival time is given: driving, traffic and half an hour for each meal */
function estimate(start, driving) {
  const moving = driving * 1.15
  const meals = mealtimes(start, start + moving).length
  return Math.ceil((moving + meals * 30) / 15) * 15
}
function mealtimes(start, end) {
  const out = []
  for (let day = 0; day * 1440 <= end; day++) for (const [meal, [a, b, best]] of Object.entries(WINDOWS)) {
    const from = Math.max(a + day * 1440, start), to = Math.min(b + day * 1440, end)
    if (to - from >= 10) out.push({ meal, from, to, best: Math.max(from, Math.min(to, best + day * 1440)) })
    else if (a + day * 1440 > end - 10 && a + day * 1440 <= end + AFTER) out.push({ meal, from: end, to: end, best: end, after: Math.max(end, a + day * 1440) })
  }
  return out.sort((x, y) => x.from - y.from)
}

/** Minutes to leave later (or earlier, negative) so that this place is passed at the mealtime, or 0 when that does not help. */
function shiftFor({ place, at, miss }, m, weekday) {
  if (!miss) return 0
  const [a, b] = WINDOWS[m.meal], day = Math.floor(m.best / 1440) * 1440
  const shift = at < a + day ? Math.ceil((a + day - at + 5) / 5) * 5 : at > b + day ? -Math.ceil((at - b - day + 5) / 5) * 5 : 0
  return shift && openAt(place.hours, at + shift, (weekday + Math.floor((at + shift) / 1440)) % 7) !== false ? shift : 0
}

/**
 * start, arrive: minutes of the day (arrive null: estimated; earlier than start: the next day). weekday: of the start, 0 = Sunday.
 * @returns {{ start, end, driving, km, passing, tooFast, meals: { meal, at, town, options, close, stretch }[] }}
 * options: places that fit, best first. close: the nearest ones that miss by a little, only when nothing fits;
 * their shift is how many minutes later to leave to eat there.
 */
export function plan({ route, from, to, places, start, arrive = null, weekday = 0, detour = 5, diet = '', wanted = Object.keys(WINDOWS) }) {
  const track = measure(route), total = track.at(-1)[2], driving = route.seconds / 60
  let end = arrive == null ? start + estimate(start, driving) : arrive <= start ? arrive + 1440 : arrive
  const tooFast = arrive != null && end - start < driving * 0.95
  if (tooFast) end = start + estimate(start, driving)
  const clock = (secs) => start + (secs / total) * (end - start) // the time is spread evenly, so stops are part of the pace
  const secsAt = (min) => ((min - start) / (end - start)) * total

  const spots = places.filter((p) => p.lat != null && (!diet || p.diet === diet)).map((p) => ({ p, ...project(track, [p.lat, p.lng]) }))
  const meals = mealtimes(start, end).filter((m) => wanted.includes(m.meal)).map((m) => {
    const sized = spots.filter((s) => s.p.meals?.includes(m.meal)).map((s) => {
      // Places in the town where the journey ends can wait for the mealtime to begin.
      const atEnd = m.after && end - clock(s.secs) < 20
      const at = atEnd ? m.after : clock(s.secs)
      const open = openAt(s.p.hours, at, (weekday + Math.floor(at / 1440)) % 7)
      const off = Math.round(s.off * 10) / 10
      const miss = atEnd || m.after ? (atEnd ? 0 : Infinity) : at < m.from ? m.from - at : at > m.to ? at - m.to : 0
      const score = Math.abs(at - (atEnd ? m.after : m.best)) / 60 + off / 4 + (open ? -0.5 : 0) + (s.p.approx ? 0.2 : 0) - 0.05 * (s.p.hygiene?.length || 0)
      return { place: s.p, at, km: s.along, off, open, miss, score }
    }).filter((s) => s.open !== false)
    const options = sized.filter((s) => s.miss === 0 && s.off <= detour).sort((a, b) => a.score - b.score)
    const close = options.length ? [] : sized.filter((s) => s.miss <= EARLY && s.off <= Math.max(20, detour * 2))
      .sort((a, b) => a.miss / 30 + a.off / 10 - b.miss / 30 - b.off / 10).slice(0, 2)
      .map((s) => ({ ...s, shift: shiftFor(s, m, weekday) }))
    const name = (min) => nearestTown(spotAt(track, secsAt(min)).point, 8).town[0]
    return { meal: m.meal, at: m.after || m.best, after: Boolean(m.after), town: name(m.best), options, close, stretch: [name(m.from), name(m.to)] }
  })
  return { start, end, driving, km: route.km, passing: passing(track, from, to), tooFast, estimated: arrive == null, meals }
}

/** A Google Maps link with the chosen stops on the way. Phones' browsers take three stops at most. */
export function mapsLink(from, to, stops) {
  // Names of small towns are often shared, so those go by their position.
  const town = (t) => (t[3] < 20 || t[0].includes('(') ? `${t[1]},${t[2]}` : `${t[0]}, India`)
  const where = (p) => (p.approx || p.googleAt ? [p.name, p.address || p.area, p.city].filter(Boolean).join(', ') : `${p.lat},${p.lng}`)
  const q = new URLSearchParams({ api: 1, origin: town(from), destination: town(to), travelmode: 'driving' })
  const some = stops.slice(0, 3)
  if (some.length) q.set('waypoints', some.map((p) => where(p).replaceAll('|', ' ')).join('|'))
  if (some.length && some.every((p) => p.googlePlaceId)) q.set('waypoint_place_ids', some.map((p) => p.googlePlaceId).join('|'))
  return `https://www.google.com/maps/dir/?${q}`
}
