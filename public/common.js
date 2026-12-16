// h('button', { class: 'btn', onclick }, 'Save') builds elements. Text is never parsed as HTML.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k in el && k !== 'style') el[k] = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false))
  return el
}
export const clock = (s) => {
  if (s == null) return ''
  const H = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0')
  return H ? `${H}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`
}
export const DIET = { veg: 'Pure veg', nonveg: 'Non-veg', both: 'Veg and non-veg', unknown: 'Not known' }
export const mark = (diet) => h('span', { class: `mark ${diet}`, role: 'img', 'aria-label': DIET[diet] || DIET.unknown })
export const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : '')
export function tiles(map) {
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map)
  return map
}
