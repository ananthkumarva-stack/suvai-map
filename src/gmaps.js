// Reads the location out of a Google Maps link that a person pastes, e.g. the link from "Share" on a business page.
// No Google API is called and nothing from Google is stored except the link itself; the person checks the pin.
const GOOGLE = /^(?:www\.|maps\.)?google\.(?:com|co\.in|[a-z]{2,3}(?:\.[a-z]{2})?)$/

export function isMapsLink(input) {
  try {
    const u = new URL(String(input || '').trim())
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    if (u.hostname === 'maps.app.goo.gl') return true
    if (u.hostname === 'goo.gl') return u.pathname.startsWith('/maps')
    if (u.hostname.startsWith('maps.google.')) return GOOGLE.test(u.hostname)
    return GOOGLE.test(u.hostname) && u.pathname.startsWith('/maps')
  } catch { return false }
}

const ok = (lat, lng) => Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)

export function readMapsLink(input) {
  const s = decodeURIComponent(String(input || ''))
  // !3d…!4d… is the business itself; @lat,lng is only where the map was looking.
  const tries = [/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, /[?&](?:q|query|ll|destination|center)=(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/, /@(-?\d+\.\d+),(-?\d+\.\d+)/]
  let lat = null, lng = null
  for (const re of tries) {
    const m = s.match(re)
    if (m && ok(Number(m[1]), Number(m[2]))) { lat = Number(m[1]); lng = Number(m[2]); break }
  }
  const name = s.match(/\/maps\/place\/([^/@?]+)/)?.[1]?.replace(/\+/g, ' ').trim() || ''
  // Links shared from the phone app often carry only the name and address: "?q=Santhi+Tiffin,+Kumbakonam".
  let text = ''
  try { text = new URL(String(input)).searchParams.get('q') || new URL(String(input)).searchParams.get('query') || '' } catch {}
  if (/^-?\d+\.\d+\s*,\s*-?\d+\.\d+$/.test(text.trim())) text = ''
  return { lat, lng, name, text: (text || name).replace(/\+/g, ' ').trim().slice(0, 200) }
}

// Short links (maps.app.goo.gl) only show the location after their redirects are followed.
export async function resolveMapsLink(fetch, input) {
  let url = String(input || '').trim()
  if (!isMapsLink(url)) throw Object.assign(new Error('That is not a Google Maps link'), { status: 400 })
  for (let hop = 0; hop < 6; hop++) {
    const found = readMapsLink(url)
    if (found.lat !== null) return { ...found, url: String(input).trim() }
    const host = new URL(url).hostname
    if (host !== 'maps.app.goo.gl' && host !== 'goo.gl' && hop > 0) break
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'Mozilla/5.0 suvai-map' } })
    const next = r.headers?.get?.('location')
    if (!next) break
    let n = new URL(next, url)
    if (n.hostname === 'consent.google.com' && n.searchParams.get('continue')) n = new URL(n.searchParams.get('continue'))
    if (!isMapsLink(n.href)) break
    url = n.href
  }
  return { ...readMapsLink(url), url: String(input).trim() }
}
