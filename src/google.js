// Finds a shop with Google's Places API (New), from the server. Used only when GOOGLE_PLACES_SERVER_KEY is set.
// Place IDs may be stored for good, coordinates for 30 days at most, and nothing else from Google is stored:
// developers.google.com/maps/documentation/places/web-service/policies
import { addressParts, near, pinOf } from './locate.js'
import { alike, plain } from './autopost.js'

const API = 'https://places.googleapis.com/v1/places'
const like = (a, b) => Boolean(a && b) && (a === b || alike(a, b) >= 0.75 || (Math.min(a.length, b.length) >= 6 && (a.includes(b) || b.includes(a))))

export function makeGoogle({ fetch, key, town }) {
  async function call(path, fields, body) {
    const r = await fetch(API + path, {
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      headers: { 'x-goog-api-key': key, 'x-goog-fieldmask': fields, ...(body && { 'content-type': 'application/json' }) },
      signal: AbortSignal.timeout(15000),
    })
    const j = await r.json().catch(() => ({}))
    if (r.status === 404) return null
    if (!r.ok) throw new Error(j.error?.message || `Google answered ${r.status}`)
    return j
  }

  // The same name is not enough: "Amma Mess" is everywhere. The town must agree, and the street, area or PIN code if known.
  /** @returns {Promise<{lat: number, lng: number, googlePlaceId: string} | {hold: string} | null>} null = no sure match */
  async function find(d) {
    const parts = addressParts(d), pin = pinOf(d.address || '')
    const j = await call(':searchText', 'places.id,places.location,places.displayName,places.formattedAddress,places.addressComponents,places.businessStatus',
      { textQuery: [d.name, d.address || d.area, d.city, 'Tamil Nadu'].filter(Boolean).join(', '), pageSize: 5, regionCode: 'IN', languageCode: 'en' })
    const sure = []
    for (const p of j?.places || []) {
      const names = (type) => (p.addressComponents || []).filter((c) => !type || c.types?.includes(type)).map((c) => plain(c.longText || ''))
      if (!p.location || !like(plain(d.name), plain(p.displayName?.text || ''))) continue
      if (!names('administrative_area_level_1').some((s) => ['tamilnadu', 'puducherry'].includes(s))) continue
      const samePin = Boolean(pin) && names('postal_code').includes(pin)
      const address = plain(p.formattedAddress || '')
      if (parts.length && !samePin && !parts.some((x) => address.includes(plain(x)) || names().some((n) => like(plain(x), n)))) continue
      if (!samePin && !names().some((n) => like(plain(d.city), n))) {
        // Google may use another name for the town, such as Tiruchirappalli for Trichy.
        const { center } = await town(d.city)
        if (!center || !near([center.lat, center.lng], [p.location.latitude, p.location.longitude], 25)) continue
      }
      sure.push(p)
    }
    const open = sure.filter((p) => p.businessStatus !== 'CLOSED_PERMANENTLY')
    if (sure.length && !open.length) return { hold: 'Google lists this place as permanently closed' }
    return open.length === 1 ? { lat: open[0].location.latitude, lng: open[0].location.longitude, googlePlaceId: open[0].id } : null
  }

  /** Where a known place is now, or null when Google no longer knows its ID. */
  async function where(id) {
    if (!id) return null
    const p = await call('/' + encodeURIComponent(id), 'id,location')
    return p?.location ? { lat: p.location.latitude, lng: p.location.longitude, googlePlaceId: p.id || id } : null
  }
  return { find, where }
}
