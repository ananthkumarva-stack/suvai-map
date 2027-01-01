// Everything saved goes through here, whether typed by a person or drafted by Gemini.
const text = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v))

export function seconds(v) {
  if (v === '' || v == null) return null
  if (/^\d+(:[0-5]?\d){0,2}$/.test(String(v).trim())) return String(v).trim().split(':').reduce((a, b) => a * 60 + Number(b), 0)
  return null
}

// What makes a place fit Suvai Map: small, homely, cheap, clean, open for everyday meals.
import { isMapsLink } from './gmaps.js'

export const KINDS = ['home', 'mess', 'tiffin', 'stall', 'canteen', 'other']
export const MEALS = ['breakfast', 'lunch', 'dinner']
export const HYGIENE = ['clean-kitchen', 'covered-food', 'safe-water', 'fresh-daily', 'clean-serving']
const pick = (v, allowed) => [...new Set((Array.isArray(v) ? v : v == null ? [] : [v]).map(String))].filter((x) => allowed.includes(x))
const yes = (v) => v === true || v === 'on' || v === 'true' || v === 'yes'

const link = (v) => {
  try { const u = new URL(text(v, 500)); return /^https?:$/.test(u.protocol) ? u.href : '' } catch { return '' }
}

export function cleanReview(r = {}) {
  return {
    verdict: text(r.verdict, 400),
    dishes: (Array.isArray(r.dishes) ? r.dishes : []).slice(0, 40).map((d) => ({
      name: text(d?.name, 80), price: num(d?.price), at: seconds(d?.time ?? d?.at), note: text(d?.note, 120),
    })).filter((d) => d.name),
  }
}

export function cleanPlace(p = {}) {
  const lat = num(p.lat), lng = num(p.lng)
  const onMap = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
  return {
    name: text(p.name, 100), area: text(p.area, 80), city: text(p.city, 80), address: text(p.address, 300),
    cuisine: text(p.cuisine, 80), phone: text(p.phone, 40), hours: text(p.hours, 160), website: link(p.website),
    diet: ['veg', 'nonveg', 'both'].includes(p.diet) ? p.diet : 'unknown',
    kind: KINDS.includes(p.kind) ? p.kind : 'other',
    meals: MEALS.filter((m) => pick(p.meals, MEALS).includes(m)),
    mealPrice: num(p.mealPrice) !== null && num(p.mealPrice) >= 0 ? num(p.mealPrice) : null,
    monthly: yes(p.monthly), parcel: yes(p.parcel),
    googlePlaceId: /^[\w-]{10,300}$/.test(p.googlePlaceId || '') ? p.googlePlaceId : '',
    mapsUrl: isMapsLink(p.mapsUrl) ? link(p.mapsUrl) : '',
    hygiene: HYGIENE.filter((x) => pick(p.hygiene, HYGIENE).includes(x)), notes: text(p.notes, 400),
    lat: onMap ? lat : null, lng: onMap ? lng : null,
  }
}

export const cleanDraft = (d) => ({ ...cleanPlace(d), ...cleanReview(d), evidence: text(d?.evidence, 300), commercial: yes(d?.commercial),
  smallHomely: ['yes', 'no'].includes(d?.smallHomely) ? d.smallHomely : 'unclear',
  nameFrom: ['sign', 'said', 'text'].includes(d?.nameFrom) ? d.nameFrom : 'unsure', concern: text(d?.concern, 200),
  // Asked for the stricter checks of channel videos, see channelHold in autopost.js.
  ...Object.fromEntries(Object.entries({ serves: ['meals', 'snacks'], premises: ['shop', 'covered', 'open'], cooking: ['protected', 'exposed'], clean: ['yes', 'no'], seating: ['yes', 'no'] })
    .map(([k, known]) => [k, known.includes(d?.[k]) ? d[k] : 'unclear'])) })
