// Decides what may go on the map without a person. When in doubt, it says why and the draft waits on the desk.
import { near } from './locate.js'

// Suvai Map is for cheap everyday meals. A dearer plate is probably not that.
export const MAX_MEAL_PRICE = 200

export const unfit = (d) => d.commercial || d.smallHomely === 'no'

// Channel videos are not picked by the person one by one, so they are checked more strictly: a clean place for everyday meals,
// protected from the street, and preferably a shop with somewhere to sit.
/** @returns {string} why a place from a channel clearly does not belong on the map, or '' */
export function channelMiss(d) {
  if (unfit(d)) return 'Looks like a commercial restaurant, not a small homely eatery'
  if (d.serves === 'snacks') return 'Sells only snacks, not breakfast, lunch or dinner'
  if (d.clean === 'no') return 'Does not look clean in the video'
  if (d.premises === 'open' && d.cooking === 'exposed') return 'Food is prepared uncovered on the open street'
  return ''
}
/** @returns {string} what a person should check first, or ''. Anything the video does not show counts as a doubt. */
function channelHold(d) {
  if (d.serves !== 'meals') return 'Not clear that it serves breakfast, lunch or dinner'
  if (d.clean !== 'yes') return 'The video does not show clearly that it is clean'
  if (d.cooking === 'exposed') return 'Food is prepared or kept uncovered near the street'
  // A shop is enough without seats (many home kitchens only give parcels), and a covered stall is enough with them.
  if (d.premises === 'shop' || (d.premises === 'covered' && d.seating === 'yes')) return ''
  if (d.premises === 'open') return 'It is on the open street, not in a shop'
  return d.premises === 'covered' ? 'A stall without clear seating' : 'Not clear that it has a proper shop'
}

/** strict: for channel videos. @returns {string} why a person should look at this draft, or '' */
export function holdReason(d, strict = false) {
  if (!d.name) return 'The name of the place is not clear'
  if (d.nameFrom === 'unsure') return 'Not certain of the name'
  if (unfit(d)) return 'Looks like a commercial restaurant, not a small homely eatery'
  if (strict && channelMiss(d)) return channelMiss(d)
  if (d.smallHomely !== 'yes') return 'Not clear that this is a small, homely eatery'
  if (d.concern) return `The video raises a concern: ${d.concern}`
  if (d.mealPrice > MAX_MEAL_PRICE) return `A meal costs ₹${d.mealPrice}, which is high for Suvai Map`
  if (!d.city) return 'The town is not mentioned'
  return strict ? channelHold(d) : ''
}

export const plain = (s) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\b(?:the|sri|shri|sree)\b/g, '').replace(/\bcentre\b/g, 'center').replace(/\s+/g, '')
const digits = (s) => s.replace(/\D/g, '').slice(-10)
const pairs = (s) => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)))
export function alike(a, b) {
  const x = pairs(a), y = pairs(b)
  return x.size + y.size ? (2 * [...x].filter((p) => y.has(p)).length) / (x.size + y.size) : 0
}

// One eatery can be in several videos, with its name spelled differently each time.
/** @returns {{same?: object, maybe?: object}} */
export function sameEatery(d, at, places) {
  const name = plain(d.name), phone = digits(d.phone)
  let maybe
  for (const p of places) {
    const other = plain(p.name), score = alike(name, other)
    const close = near([at.lat, at.lng], [p.lat, p.lng], 3), town = close || plain(p.city) === plain(d.city)
    const samePhone = phone.length === 10 && phone === digits(p.phone)
    if (samePhone && score >= 0.5) return { same: p }
    if (name && name === other && close && !(phone && digits(p.phone) && !samePhone)) return { same: p }
    if (samePhone || (town && score >= 0.7)) maybe ||= p
  }
  return { maybe }
}
