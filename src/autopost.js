// Decides what may go on the map without a person. When in doubt, it says why and the draft waits on the desk.
import { near } from './locate.js'

// Suvai Map is for cheap everyday meals. A dearer plate is probably not that.
export const MAX_MEAL_PRICE = 200

export const unfit = (d) => d.commercial || d.smallHomely === 'no'

/** @returns {string} why a person should look at this draft, or '' */
export function holdReason(d) {
  if (!d.name) return 'The name of the place is not clear'
  if (d.nameFrom === 'unsure') return 'Not certain of the name'
  if (unfit(d)) return 'Looks like a commercial restaurant, not a small homely eatery'
  if (d.smallHomely !== 'yes') return 'Not clear that this is a small, homely eatery'
  if (d.concern) return `The video raises a concern: ${d.concern}`
  if (d.mealPrice > MAX_MEAL_PRICE) return `A meal costs ₹${d.mealPrice}, which is high for Suvai Map`
  if (!d.city) return 'The town is not mentioned'
  return ''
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
