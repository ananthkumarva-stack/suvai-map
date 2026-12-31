import { h, clock, mark, day, DIET, KIND, MEAL, HYGIENE, rupees } from './common.js'
import { makeMap } from './mapkit.js'

const $ = (id) => document.getElementById(id)
const form = $('filters')
const map = await makeMap($('map'), { center: [10.8, 78.6], zoom: 7 })
let places = [], pins = new Map(), open = null, listScroll = 0

// Google's terms: a location from Google may only be shown on a Google map. On the fallback map those have no pin.
const pinned = (p) => !p.googleAt || map.kind === 'google'
const icon = (p, on) => h('div', { class: 'pin' + (on ? ' on' : '') }, mark(p.diet))
const words = (p) => [p.name, p.area, p.city, p.cuisine, KIND[p.kind], p.notes, ...p.reviews.flatMap((r) => r.dishes.map((d) => d.name))].join(' ').toLowerCase()

function matches(p, f) {
  return (!f.q || f.q.toLowerCase().trim().split(/\s+/).every((w) => words(p).includes(w)))
    && (!f.city || p.city === f.city) && (!f.kind || p.kind === f.kind)
    && (!f.meal || p.meals?.includes(f.meal)) && (!f.price || (p.mealPrice != null && p.mealPrice <= Number(f.price)))
    && (!f.monthly || p.monthly)
    && (!f.diet || (f.diet === 'veg' ? p.diet === 'veg' : ['nonveg', 'both'].includes(p.diet)))
    && (!f.channel || p.reviews.some((r) => r.video?.channel === f.channel))
}

function draw(fit) {
  const shown = places.filter((p) => matches(p, Object.fromEntries(new FormData(form))))
  pins.forEach((m) => m.remove()); pins.clear()
  for (const p of shown) {
    if (!pinned(p)) continue
    pins.set(p.id, map.pin([p.lat, p.lng], { el: icon(p, p.id === open), title: p.name, onClick: () => show(p.id) }))
  }
  $('count').textContent = shown.length === 1 ? '1 place' : `${shown.length} places`
  $('list').replaceChildren(...shown.map((p) => h('li', {}, h('button', { onclick: () => show(p.id) },
    mark(p.diet), h('strong', {}, p.name),
    h('span', { class: 'sub' }, [[p.area, p.city].filter((x, i, a) => x && a.indexOf(x) === i).join(', '), KIND[p.kind]].filter(Boolean).join(' · ')),
    h('span', { class: 'sub' }, [meals(p), p.mealPrice != null && `meal ${rupees(p.mealPrice)}`, p.monthly && 'monthly plan'].filter(Boolean).join(' · '))))))
  if (!shown.length) $('list').replaceChildren(h('li', { class: 'empty' }, 'Nothing matches. ', h('button', { class: 'btn plain', style: 'width:auto;display:inline-block;margin-top:8px', onclick: () => { form.reset(); draw(true) } }, 'Clear filters')))
  const onMap = shown.filter(pinned)
  if (fit && onMap.length) map.fit(onMap.map((p) => [p.lat, p.lng]), 14)
}

const meals = (p) => (p.meals || []).map((m) => MEAL[m]).join(', ')

function review(r, city) {
  const box = h('section', { class: 'review' })
  const v = r.video
  let holder
  const play = (at = 0) => {
    const f = h('iframe', { class: 'player', title: v.title, allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowFullscreen: true,
      src: `https://www.youtube-nocookie.com/embed/${v.id}?autoplay=1&start=${at}` })
    holder.replaceWith(f); holder = f
    f.scrollIntoView({ block: 'nearest' })
  }
  if (v) {
    holder = h('button', { class: 'player poster', 'aria-label': `Play ${v.title}`, onclick: () => play() }, h('img', { src: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, alt: '' }), h('span', {}, 'Play video'))
    box.append(holder, h('p', { class: 'credit' }, h('a', { href: `https://www.youtube.com/watch?v=${v.id}`, target: '_blank', rel: 'noopener' }, v.title), ` by ${v.channel}`, v.publishedAt ? `, ${day(v.publishedAt)}` : ''))
  }
  if (r.verdict) box.append(h('p', { class: 'verdict' }, r.verdict))
  if (r.dishes.length) {
    const when = v && day(v.publishedAt)
    box.append(h('h3', {}, v ? 'Dishes in this video' : 'Dishes'))
    if (r.dishes.some((d) => d.price != null)) box.append(h('p', { class: 'credit', style: 'margin:0 0 4px' }, when ? `Prices as of ${when}` : 'Prices as shown in the video'))
    box.append(h('ul', { class: 'dishes' }, r.dishes.map((d) => h('li', {}, h('span', {}, d.name, d.note && h('small', {}, d.note)),
      h('span', { class: 'price' }, rupees(d.price)),
      d.at == null ? h('span') : v ? h('button', { class: 'jump', 'aria-label': `Play from ${clock(d.at)}, ${d.name}`, onclick: () => play(d.at) }, clock(d.at)) : h('span', { class: 'credit', style: 'margin:0;min-width:48px;text-align:right' }, clock(d.at))))))
  }
  return box
}

function show(id, push = true) {
  const p = places.find((x) => x.id === id)
  if (!p) return hide(false)
  if (!open) listScroll = $('scroll').scrollTop
  open = id
  const fact = (k, v) => (v ? [h('dt', {}, k), h('dd', {}, v)] : [])
  $('detail').replaceChildren(...[
    h('button', { class: 'back', onclick: () => hide() }, '← All places'),
    h('h2', {}, mark(p.diet), h('span', {}, p.name)),
    h('p', { class: 'where' }, p.address || [p.area, p.city].filter((x, i, a) => x && a.indexOf(x) === i).join(', ')),
    h('div', { class: 'acts' },
      h('a', { class: 'btn', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps/dir/?api=1&destination=${p.approx || !pinned(p) ? encodeURIComponent([p.name, p.address || p.area, p.city].filter(Boolean).join(', ')) : `${p.lat},${p.lng}`}` }, 'Directions'),
      !p.sample && h('a', { class: 'btn plain', target: '_blank', rel: 'noopener', href: p.mapsUrl || `https://www.google.com/maps/search/?api=1&${new URLSearchParams({ query: [p.name, p.area, p.city].filter(Boolean).join(', '), ...(p.googlePlaceId && { query_place_id: p.googlePlaceId }) })}` }, p.mapsUrl || p.googlePlaceId ? 'Open on Google Maps' : 'Hours and photos on Google Maps')),
    p.approx && h('p', { class: 'warn' }, 'The pin shows the street or area, not the exact shop.', p.mapsUrl ? ' Use "Open on Google Maps" to find it.' : p.phone ? ' Call for directions.' : ''),
    !pinned(p) && h('p', { class: 'warn' }, 'This place has no pin on this map. Use the buttons above to see it on Google Maps.'),
    p.auto && h('p', { class: 'note' }, 'These details were read from the video automatically and may have changed.'),
    h('dl', { class: 'facts' }, fact('Type', KIND[p.kind]), fact('Meals', meals(p)), fact('One meal', rupees(p.mealPrice)),
      fact('Monthly plan', p.monthly && 'Yes, ask for the monthly rate'), fact('Parcel', p.parcel && 'Yes'),
      fact('Cuisine', p.cuisine), fact('Food', DIET[p.diet]), fact('Hours', p.hours),
      fact('Phone', p.phone && h('a', { href: 'tel:' + p.phone.replace(/[^\d+]/g, '') }, p.phone)), fact('Website', p.website && h('a', { href: p.website, target: '_blank', rel: 'noopener' }, new URL(p.website).hostname))),
    p.notes && h('p', { class: 'verdict' }, p.notes),
    p.hygiene?.length > 0 && h('section', { class: 'clean' }, h('h3', {}, p.auto ? 'Cleanliness seen in the video' : 'Cleanliness we checked'), h('ul', {}, p.hygiene.map((x) => h('li', {}, HYGIENE[x])))),
    ...p.reviews.map((r) => review(r)),
  ].filter((x) => x instanceof Node)) // replaceChildren would print a missing part as "false"
  $('listing').hidden = true; $('detail').hidden = false
  $('scroll').scrollTop = 0
  if (innerWidth <= 800) $('detail').scrollIntoView()
  draw(false)
  if (pinned(p)) map.setView([p.lat, p.lng], Math.max(map.getZoom(), 13))
  if (push) history.pushState(null, '', '#' + id)
}
function hide(push = true) {
  open = null
  $('listing').hidden = false; $('detail').hidden = true; $('detail').replaceChildren()
  draw(true); $('scroll').scrollTop = listScroll
  if (push) history.pushState(null, '', location.pathname)
}

const fill = (name, values) => form[name].append(...[...new Set(values.filter(Boolean))].sort().map((v) => h('option', { value: v }, v)))
form.addEventListener('input', () => { if (open) hide(); draw(true) })
form.addEventListener('submit', (e) => e.preventDefault())
addEventListener('popstate', () => (location.hash ? show(location.hash.slice(1), false) : hide(false)))

try {
  const r = await fetch('/api/places')
  if (!r.ok) throw new Error()
  const got = await r.json()
  places = got.places
  $('channels').replaceChildren(...(got.channels || []).map((c) => h('li', {}, h('a', { href: `https://www.youtube.com/channel/${encodeURIComponent(c.id)}`, target: '_blank', rel: 'noopener' }, c.title))))
  $('thanks').hidden = !got.channels?.length
  $('sample').hidden = !places.some((p) => p.sample)
  fill('city', places.map((p) => p.city))
  form.kind.append(...Object.entries(KIND).filter(([k]) => places.some((p) => p.kind === k)).map(([k, t]) => h('option', { value: k }, t)))
  fill('channel', places.flatMap((p) => p.reviews.map((x) => x.video?.channel)))
  form.channel.disabled = form.channel.options.length < 2
  draw(true)
  if (location.hash) show(location.hash.slice(1), false)
} catch {
  $('count').textContent = 'Could not load the places. Reload the page to try again.'
}
