// Everything saved goes through here, whether typed by a person or drafted by Gemini.
const text = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v))

export function seconds(v) {
  if (v === '' || v == null) return null
  if (/^\d+(:[0-5]?\d){0,2}$/.test(String(v).trim())) return String(v).trim().split(':').reduce((a, b) => a * 60 + Number(b), 0)
  return null
}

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
    lat: onMap ? lat : null, lng: onMap ? lng : null,
  }
}

export const cleanDraft = (d) => ({ ...cleanPlace(d), ...cleanReview(d), evidence: text(d?.evidence, 300) })
