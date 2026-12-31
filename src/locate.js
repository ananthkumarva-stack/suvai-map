// Finds places with OpenStreetMap's address search (Nominatim): one request at a time, one a second, answers kept.
import { Oops } from './oops.js'

const PIN = /\b(\d{3})\s?(\d{3})\b/
const LANDMARK = /^(?:opp(?:osite)?\.?|near|behind|beside|next to|nr\.?)\s+/i
const STATE = /^(?:india|tamil ?nadu|tn)$/i
// "Opposite St. Martin's Hospital" is found as "St. Martin's Hospital". The PIN code and the state only get in the way.
const split = (s) => s.split(',').map((x) => x.replace(PIN, '').trim().replace(LANDMARK, '').trim()).filter((x) => x && !STATE.test(x))
export const pinOf = (s) => s.match(PIN)?.slice(1).join('') || ''
const wrongPin = (pin, label) => Boolean(pin) && (label.match(/\b\d{6}\b/g) || []).some((x) => x !== pin)

// The streets, areas and landmarks in an address, most exact first, without door numbers, the town or the shop's own name.
const DOOR = /^(?:(?:door|shop|plot|old|new)\s*)?(?:no\b\.?)?\s*:?\s*\d[\w/-]*\s*/i
export function addressParts({ name = '', area = '', address = '', city = '' }) {
  const skip = [name.toLowerCase(), city.toLowerCase()]
  return [...new Set([...split(address), ...split(area)].map((x) => x.replace(DOOR, '').trim()).filter((x) => x.length > 3 && !skip.includes(x.toLowerCase())))].slice(0, 5)
}

/** Whether two [lat, lng] points are within km of each other. */
export function near([a, b], [c, d], km) {
  const rad = Math.PI / 180
  const h = Math.sin((c - a) * rad / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin((d - b) * rad / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h)) <= km
}

export function makeLocator({ fetch, contact, gap = 1100 }) {
  const cache = new Map()
  let next = 0

  async function ask(q) {
    if (cache.has(q)) return cache.get(q)
    const wait = Math.max(0, next - Date.now())
    next = Date.now() + wait + gap
    await new Promise((r) => setTimeout(r, wait))
    const r = await fetch(`https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'jsonv2', limit: 6, countrycodes: 'in', addressdetails: 1, 'accept-language': 'en' })}`,
      { headers: { 'user-agent': `suvai-map/0.1 (${contact || 'self-hosted'})` }, signal: AbortSignal.timeout(15000) })
    if (!r.ok) throw new Oops(502, 'Address search is not answering. Click the map to place the pin instead')
    const out = (await r.json()).map((x) => ({
      label: x.display_name, lat: Number(x.lat), lng: Number(x.lon),
      rank: Number(x.place_rank) || 0, category: x.category || '', type: x.type || '', state: x.address?.['ISO3166-2-lvl4'] || '',
    }))
    if (cache.size > 500) cache.clear()
    cache.set(q, out)
    return out
  }

  // ---- for the desk: a person picks from the list ----
  // Indian street addresses are often missing from OpenStreetMap, so drop the most exact parts until something is found.
  // A PIN code keeps the search in the right area: "Gandhi Road" alone is in every town.
  async function geocode(q) {
    q = q.trim().slice(0, 200)
    if (q.length < 3) throw new Oops(400, 'Type at least three letters')
    const pin = pinOf(q), parts = split(q)
    // Most exact first: each part with each wider area after it ("Gandhi Road, West Tambaram"), then the town, then the PIN code.
    const tries = [q]
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) tries.push(`${parts[i]}, ${parts[j]}`)
    if (parts.length > 1) tries.push(parts.at(-1))
    if (pin) tries.push(pin)
    const seen = new Set()
    for (const [i, t] of tries.entries()) {
      if (seen.has(t)) continue
      if (seen.size >= 8 && t !== pin) continue
      seen.add(t)
      const out = (await ask(t)).filter((x) => !wrongPin(pin, x.label)).map(({ label, lat, lng }) => ({ label, lat, lng }))
      if (out.length) return i ? out.map((x) => ({ ...x, near: true, label: `Near ${t.split(',')[0]}: ${x.label}` })) : out
    }
    return []
  }

  const inState = (x) => ['IN-TN', 'IN-PY'].includes(x.state)
  /** @returns {Promise<{center: object} | {hold: string}>} */
  async function town(city) {
    // place_rank: up to 12 is a district or bigger, 13 to 18 a city or town, 19 and up is a village, suburb, street or building.
    const towns = async (q) => {
      const all = (await ask(q)).filter((x) => inState(x) && ['place', 'boundary'].includes(x.category) && x.type !== 'postcode')
      const exact = all.filter((x) => x.rank >= 13)
      return exact.length ? exact : all.filter((x) => x.rank === 12) // Tiruchirappalli is only there as a taluk
    }
    let centers = await towns(`${city}, Tamil Nadu`)
    if (!centers.length) centers = await towns(city) // Puducherry
    const center = centers[0]
    if (!center) return { hold: `Could not find ${city} in Tamil Nadu on the map` }
    // The same village name can be in several districts. A town wins over a far-off hamlet that shares its name.
    if (centers.some((x) => x.rank <= (center.rank <= 18 ? 18 : 99) && !near([x.lat, x.lng], [center.lat, center.lng], 25))) return { hold: `There is more than one ${city} in Tamil Nadu` }
    return { center }
  }

  // ---- for automatic posting: nobody checks, so it must be the right town and a single spot ----
  /** @returns {Promise<{lat: number, lng: number, approx: boolean} | {hold: string}>} approx = the street or area, not the shop itself */
  async function locate({ name, area, address, city }) {
    const { center, hold } = await town(city)
    if (hold) return { hold }

    const pin = pinOf(address)
    const search = async (q) => (await ask(q)).filter((x) => inState(x) && x.rank >= 19 && x.type !== 'postcode'
      && near([x.lat, x.lng], [center.lat, center.lng], 25) && !wrongPin(pin, x.label))
    const one = (list) => (list.length && list.every((x) => near([x.lat, x.lng], [list[0].lat, list[0].lng], 1.5)) ? list[0] : null)

    const words = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2)
    const want = words(name)
    const shops = !want.length ? [] : (await search(`${name}, ${city}`)).filter((x) => {
      const got = words(x.label.split(',')[0])
      return ['amenity', 'shop', 'building', 'tourism'].includes(x.category) && want.every((w) => got.includes(w))
    })
    const parts = addressParts({ name, area, address, city })
    const areas = split(area).filter((x) => parts.includes(x))
    // "Gandhi Road, West Tambaram, Chennai" before "Gandhi Road, Chennai".
    const tries = [...new Set([...parts.flatMap((x) => areas.filter((a) => a !== x).map((a) => `${x}, ${a}, ${city}`)), ...parts.map((x) => `${x}, ${city}`)])].slice(0, 8)
    let spot = null
    for (const q of tries) {
      // Other shops are often named after an area they are not in.
      const found = (await search(q)).filter((x) => x.category !== 'shop' && !/^(?:restaurant|cafe|fast_food|bar|pub)$/.test(x.type))
      // The suburb itself beats a station or highway that carries its name.
      const area = found.filter((x) => x.category === 'place' && x.label.toLowerCase().startsWith(q.split(',')[0].toLowerCase()))
      spot = one(area.length ? area : found)
      if (spot) break
    }
    // Names like "Amma Mess" are everywhere, so a shop with the right name must also be in the right street or area.
    const inArea = (x) => (spot && near([x.lat, x.lng], [spot.lat, spot.lng], 2)) || parts.some((w) => x.label.toLowerCase().includes(w.toLowerCase()))
    const shop = one(shops.filter(inArea))
    if (shop) return { lat: shop.lat, lng: shop.lng, approx: false }
    if (spot) return { lat: spot.lat, lng: spot.lng, approx: true }
    // A village is small enough to be found by its name alone. A town is not.
    if (center.rank >= 19) return { lat: center.lat, lng: center.lng, approx: true }
    return { hold: parts.length ? `Could not find the street or area in ${city}. Place the pin by hand` : `Only the town (${city}) is known. Place the pin by hand` }
  }
  return { geocode, locate, town }
}
