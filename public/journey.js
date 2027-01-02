import { h, mark, day, DIET, KIND, MEAL, rupees } from './common.js'
import { makeMap } from './mapkit.js'
import { findTown, mapsLink, nearestTown, plan, searchTowns, townById, townId } from './plan.js'

const $ = (id) => document.getElementById(id)
const KEEP = 'suvai-journey' // the last journey, on this device only
const shownMap = makeMap($('map'), { center: [10.8, 78.6], zoom: 7 })
const loaded = fetch('/api/places').then((r) => { if (!r.ok) throw new Error(); return r.json() }).then((j) => j.places)
loaded.catch(() => {}) // told when a journey is planned

// What the traveller chose. picks: the stop for a meal, null = none wanted.
const want = { from: null, to: null, date: '', start: '06:00', arrive: '', detour: 5, diet: '', meals: ['breakfast', 'lunch', 'dinner'] }
let route = null, places = [], picks = {}, drawn = [], map = null, asked = 0

// ---- time ----
const minutes = (s) => { const [a, b] = s.split(':').map(Number); return a * 60 + b }
const clock = (m) => { const t = ((Math.round(m / 5) * 5) % 1440 + 1440) % 1440, H = Math.floor(t / 60); return `${H % 12 || 12}:${String(t % 60).padStart(2, '0')} ${H < 12 ? 'am' : 'pm'}` }
const lasts = (m) => { const H = Math.floor(m / 60), r = Math.round((m % 60) / 5) * 5; return [H + (r === 60 ? 1 : 0) ? `${H + (r === 60 ? 1 : 0)} h` : '', r % 60 ? `${r % 60} min` : ''].filter(Boolean).join(' ') }
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const theDay = (s) => new Date(s + 'T00:00')
const distance = (km) => (km < 1 ? 'on your road' : `about ${Math.round(km)} km off your road`)

// ---- choosing a town ----
function combo(input, key) {
  const list = h('ul', { class: 'picks', role: 'listbox', id: input.id + '-list', hidden: true, 'aria-label': 'Towns' })
  input.after(list)
  for (const [k, v] of Object.entries({ role: 'combobox', 'aria-expanded': 'false', 'aria-controls': list.id, 'aria-autocomplete': 'list' })) input.setAttribute(k, v)
  let on = -1
  const close = () => { list.hidden = true; on = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant') }
  const choose = (t) => { want[key] = t; input.value = t[0]; input.removeAttribute('aria-invalid'); close() }
  const light = (i) => {
    on = i;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)))
    if (i >= 0) { input.setAttribute('aria-activedescendant', list.children[i].id); list.children[i].scrollIntoView({ block: 'nearest' }) }
  }
  const option = (text, sub, act) => h('li', { role: 'option', 'aria-selected': 'false', id: `${list.id}-${list.children.length}`, onmousedown: (e) => e.preventDefault(), onclick: act }, text, sub && h('small', {}, sub))
  function open() {
    const q = input.value.trim(), found = searchTowns(q)
    list.replaceChildren()
    if (key === 'from' && !q && navigator.geolocation) list.append(option('Use my location', 'Picks the town nearest to you', here))
    for (const t of found) list.append(option(t[0], t.length > 4 ? t.slice(4).join(', ') : '', () => choose(t)))
    if (q && !found.length) list.append(h('li', { class: 'none' }, 'We don\'t know that town yet. Try a bigger one nearby.'))
    list.hidden = !list.children.length
    input.setAttribute('aria-expanded', String(!list.hidden))
    light(found.length && q ? 0 : -1)
  }
  // The position stays in the browser: only the name of the nearest town is used.
  function here() {
    close(); input.value = ''; input.placeholder = 'Finding you...'
    const done = (text) => { input.placeholder = 'Town where you start'; if (text) tell(text) }
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const { town, km } = nearestTown([coords.latitude, coords.longitude], 8)
      if (km > 40) return done('You seem to be outside the area we cover. Type the town where you start.')
      done(); choose(town); tell('')
    }, () => done('We could not get your location. Type the town where you start.'), { timeout: 10000, maximumAge: 600000 })
  }
  input.addEventListener('input', () => { want[key] = null; open() })
  input.addEventListener('focus', () => { input.select(); open() })
  input.addEventListener('blur', () => { if (!want[key]) { const t = findTown(input.value); if (t) choose(t) } close() })
  input.addEventListener('keydown', (e) => {
    const all = list.querySelectorAll('[role=option]')
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && all.length) { e.preventDefault(); if (list.hidden) open(); else light((on + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length) }
    else if (e.key === 'Enter' && !list.hidden && on >= 0) { e.preventDefault(); all[on].click() }
    else if (e.key === 'Escape') close()
  })
  return choose
}
const choose = { from: combo($('from'), 'from'), to: combo($('to'), 'to') }
$('swap').addEventListener('click', () => {
  const [a, b] = [want.from, want.to]
  for (const [k, t] of [['from', b], ['to', a]]) if (t) choose[k](t); else { want[k] = null; $(k).value = '' }
})

function tell(text) { $('oops').textContent = text; $('oops').hidden = !text }

// ---- planning ----
$('trip').addEventListener('submit', (e) => {
  e.preventDefault()
  for (const k of ['from', 'to']) want[k] ||= findTown($(k).value)
  const missing = ['from', 'to'].find((k) => !want[k])
  for (const k of ['from', 'to']) want[k] ? $(k).removeAttribute('aria-invalid') : $(k).setAttribute('aria-invalid', 'true')
  if (missing) { tell(missing === 'from' ? 'Choose the town where you start from the list.' : 'Choose the town where you arrive from the list.'); return $(missing).focus() }
  if (want.from === want.to) return tell('Start and destination are the same town.')
  if (!$('start').value) { tell('Say when you leave.'); return $('start').focus() }
  Object.assign(want, { date: $('date').value || isoDay(new Date()), start: $('start').value, arrive: $('arrive').value })
  picks = {}
  go(true)
})

async function go(push) {
  const mine = ++asked
  tell(''); $('go').disabled = true; $('go').textContent = 'Reading the road...'
  try {
    const r = await fetch(`/api/route?${new URLSearchParams({ from: townId(want.from), to: townId(want.to) })}`).catch(() => null)
    const j = await r?.json().catch(() => null)
    if (mine !== asked) return
    if (!r?.ok) throw new Error(j?.error || 'Could not reach Suvai Map. Check your connection and try again.')
    places = await loaded.catch(() => { throw new Error('Could not load the places. Reload the page to try again.') })
    map = await shownMap
    if (mine !== asked) return
    route = j
    if (push) history.pushState(null, '', address())
    try { localStorage.setItem(KEEP, address()) } catch { /* private window */ }
    render(true)
  } catch (e) { if (mine === asked) { edit(); tell(e.message) } } finally {
    if (mine === asked) { $('go').disabled = false; $('go').textContent = 'Find food on my way' }
  }
}

const address = () => '/journey?' + new URLSearchParams({ from: townId(want.from), to: townId(want.to), day: want.date, leave: want.start,
  ...(want.arrive && { arrive: want.arrive }), ...(want.detour !== 5 && { detour: want.detour }), ...(want.diet && { food: want.diet }), ...(want.meals.length < 3 && { meals: want.meals.join('-') }) })
function readAddress(search) {
  const q = new URLSearchParams(search), from = townById(q.get('from')), to = townById(q.get('to'))
  const time = (s) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(s || '') ? s : '')
  if (!from || !to || from === to) return false
  const today = isoDay(new Date()), date = /^\d{4}-\d\d-\d\d$/.test(q.get('day') || '') && !Number.isNaN(+theDay(q.get('day'))) ? q.get('day') : today
  const meals = Object.keys(MEAL).filter((m) => (q.get('meals') || 'breakfast-lunch-dinner').split('-').includes(m))
  Object.assign(want, { from, to, date, start: time(q.get('leave')) || '06:00', arrive: time(q.get('arrive')),
    detour: [2, 5, 10, 20].includes(Number(q.get('detour'))) ? Number(q.get('detour')) : 5, diet: q.get('food') === 'veg' ? 'veg' : '', meals: meals.length ? meals : Object.keys(MEAL) })
  return true
}
function fillForm() {
  for (const k of ['from', 'to']) $(k).value = want[k]?.[0] || ''
  $('date').value = want.date; $('start').value = want.start; $('arrive').value = want.arrive
}

function edit() {
  fillForm(); $('trip').hidden = false; $('short').hidden = true
}

// ---- the result ----
// Changing food, detour or meals plans again at once, without a new request.
function change(what) { Object.assign(want, what); picks = {}; history.replaceState(null, '', address()); try { localStorage.setItem(KEEP, address()) } catch { /* private window */ } render(true) }

function render(fit) {
  const t = plan({ route, from: want.from, to: want.to, places, start: minutes(want.start), arrive: want.arrive ? minutes(want.arrive) : null,
    weekday: theDay(want.date).getDay(), detour: want.detour, diet: want.diet, wanted: want.meals })
  const key = (m, i) => m.meal + i
  const stops = t.meals.map((m, i) => {
    const all = [...m.options, ...m.close], id = picks[key(m, i)]
    return { m, k: key(m, i), stop: id === null ? null : all.find((o) => o.place.id === id) || m.options[0] || null }
  })
  const nextDay = (at) => (at >= 1440 ? ' the next day' : '')

  $('sample').hidden = !places.some((p) => p.sample)
  $('tries').hidden = true; $('trip').hidden = true; $('short').hidden = false; $('result').hidden = false
  $('short').replaceChildren(h('h2', {}, `${want.from[0]} to ${want.to[0]}`),
    h('p', {}, `${theDay(want.date).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}, leaving at ${clock(t.start)}`),
    h('button', { class: 'btn light', onclick: () => { edit(); $('from').focus({ preventScroll: true }) } }, 'Change journey'))

  const choice = (name, value, options, act) => h('label', {}, name, h('select', { onchange: (e) => act(e.target.value) }, options.map(([v, text]) => h('option', { value: v, selected: String(v) === String(value) }, text))))
  const toggle = (m) => h('label', { class: 'chip' }, h('input', { type: 'checkbox', checked: want.meals.includes(m), onchange: (e) => {
    const meals = Object.keys(MEAL).filter((x) => (x === m ? e.target.checked : want.meals.includes(x)))
    if (meals.length) change({ meals }); else e.target.checked = true
  } }), MEAL[m])

  const end = (at, town, text) => h('li', { class: 'end' }, h('div', { class: 'when-at' }, h('b', {}, clock(at)), nextDay(at) && h('small', {}, 'next day')), h('div', { class: 'what' }, h('h3', {}, town), text && h('p', { class: 'quiet' }, text)))
  $('result').replaceChildren(...[
    h('p', { class: 'sum' }, h('b', {}, `${Math.round(t.km)} km`), `, about ${lasts(t.driving)} of driving without traffic.`, t.passing.length > 0 && ` You pass ${t.passing.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`),
    t.tooFast && h('p', { class: 'warn' }, `The drive is longer than the time you gave. We planned with arrival at about ${clock(t.end)}${nextDay(t.end)}.`),
    h('div', { class: 'tune' }, h('div', { class: 'chips', role: 'group', 'aria-label': 'Meals' }, Object.keys(MEAL).map(toggle)),
      choice('Food', want.diet, [['', 'Veg and non-veg'], ['veg', 'Veg only']], (diet) => change({ diet })),
      choice('Detour', want.detour, [2, 5, 10, 20].map((n) => [n, `Up to ${n} km`]), (n) => change({ detour: Number(n) }))),
    h('ol', { class: 'road' }, end(t.start, want.from[0]),
      stops.map((s) => mealStop(s)),
      !t.meals.length && h('li', { class: 'meal' }, h('div', { class: 'when-at' }), h('div', { class: 'what' }, h('p', { class: 'quiet' }, 'No mealtime falls within this journey. Choose other times to see places to eat.'))),
      end(t.end, want.to[0], t.estimated || t.tooFast ? 'Our estimate, with time for meals and some traffic' : '')),
    h('p', { class: 'credit-line' }, 'Times assume an even pace. Call ahead: small places close early or when the food is finished. Route from ',
      h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, 'OpenStreetMap contributors'), ' (',
      h('a', { href: 'https://www.openstreetmap.org/fixthemap', target: '_blank', rel: 'noopener' }, 'fix the map'), '). Town names from ',
      h('a', { href: 'https://www.geonames.org/', target: '_blank', rel: 'noopener' }, 'GeoNames'), '.'),
  ].filter((x) => x instanceof Node)) // replaceChildren would print a missing part as "false"

  const chosen = stops.filter((s) => s.stop).sort((a, b) => a.stop.km - b.stop.km)
  const shared = h('button', { class: 'btn plain', onclick: () => share(shared, chosen) }, 'Share')
  $('finish').hidden = false
  $('finish').replaceChildren(h('a', { class: 'btn', target: '_blank', rel: 'noopener', href: mapsLink(want.from, want.to, chosen.map((s) => s.stop.place)) },
    chosen.length ? `Navigate with ${chosen.length} food stop${chosen.length > 1 ? 's' : ''}` : 'Navigate'), shared)
  draw(stops, fit)
}

function mealStop({ m, k, stop }) {
  const pick = (id) => { picks[k] = id; render(false); document.getElementById('meal-' + k)?.focus({ preventScroll: true }) }
  const rest = [...m.options, ...m.close].filter((o) => o !== stop)
  const gmaps = h('a', { href: `https://www.google.com/maps/search/?api=1&${new URLSearchParams({ query: `mess or tiffin centre near ${m.town}` })}`, target: '_blank', rel: 'noopener' }, `Search Google Maps near ${m.town}`)
  const stretch = m.stretch[0] === m.stretch[1] ? `near ${m.stretch[0]}` : `between ${m.stretch[0]} and ${m.stretch[1]}`
  const body = []
  if (stop) body.push(card(stop, m))
  else if (picks[k] === null) body.push(h('p', { class: 'quiet' }, 'No stop for this meal.'))
  else body.push(h('p', {}, `We have no ${m.meal} place ${stretch} yet${want.diet ? ' with veg food only' : ''}${want.detour < 20 ? `, within ${want.detour} km of your road` : ''}.`))
  if (rest.length) {
    const many = rest.slice(0, 6), close = !m.options.length
    body.push(h('details', { class: 'more', open: !stop }, h('summary', {}, close ? 'Closest we have' : `${stop ? 'Swap: ' : ''}${rest.length > 6 ? '6 of ' : ''}${rest.length} ${stop ? 'more' : rest.length === 1 ? 'place' : 'places'}`),
      h('ul', {}, many.map((o) => h('li', {}, h('button', { onclick: () => pick(o.place.id) }, mark(o.place.diet), h('span', {}, h('strong', {}, o.place.name), h('small', {}, line(o, m))), h('span', { class: 'pick' }, 'Choose')))))))
  }
  const tip = !stop && m.close.find((o) => o.shift && o.off <= want.detour && minutes(want.start) + o.shift >= 0 && minutes(want.start) + o.shift < 1440)
  if (tip) {
    const later = (time) => { const t = (minutes(time) + tip.shift + 1440) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` }
    const start = later(want.start)
    body.push(h('p', { class: 'tip' }, `Leave at ${clock(minutes(start))} instead and you reach ${tip.place.name} in time for ${m.meal}. `,
      h('button', { class: 'btn plain', onclick: () => change({ start, arrive: want.arrive && later(want.arrive) }) }, `Leave at ${clock(minutes(start))}`)))
  }
  if (!m.options.length) body.push(h('p', { class: 'quiet' }, gmaps, ' for other places. We have not checked those.'))
  if (stop) body.push(h('button', { class: 'skip', onclick: () => pick(null) }, `Skip ${m.meal}`))
  return h('li', { class: 'meal' + (stop ? ' set' : '') }, h('div', { class: 'when-at' }, h('b', {}, clock(stop ? stop.at : m.at)), (stop ? stop.at : m.at) >= 1440 && h('small', {}, 'next day')),
    h('div', { class: 'what' }, h('h3', { id: 'meal-' + k, tabIndex: -1 }, MEAL[m.meal], h('small', {}, ` near ${stop ? stop.place.city || m.town : m.town}${m.after ? ', after you arrive' : ''}`)), body))
}
const late = (o, m) => (o.miss > 0 ? `you pass at ${clock(o.at)}, ${o.at < m.at ? 'early' : 'late'} for ${m.meal}` : '')
const line = (o, m) => [o.place.city, late(o, m) || clock(o.at), distance(o.off), o.place.mealPrice != null && `meal ${rupees(o.place.mealPrice)}`].filter(Boolean).join(', ')

function card(stop, m) {
  const { place: p, off, open, at, miss } = stop
  return h('article', { class: 'stop' },
    h('h4', {}, mark(p.diet), h('a', { href: '/#' + p.id }, p.name)),
    h('p', {}, [KIND[p.kind], DIET[p.diet] !== DIET.unknown && DIET[p.diet], p.mealPrice != null && `meal ${rupees(p.mealPrice)}`].filter(Boolean).join(', ')),
    h('p', {}, `${distance(off)[0].toUpperCase()}${distance(off).slice(1)}, ${Math.round(stop.km)} km from ${want.from[0]}`),
    miss > 0 && h('p', { class: 'quiet' }, `Note: ${late(stop, m)}.`),
    h('p', { class: open ? 'open' : 'quiet' }, open ? `Open at ${clock(at)}` : p.hours ? 'Please check the hours' : 'Opening hours not known', p.hours && h('small', {}, p.hours)),
    p.approx && h('p', { class: 'quiet' }, 'We know the street or area, not the exact shop.'),
    h('p', { class: 'do' }, p.phone && h('a', { href: 'tel:' + p.phone.replace(/[^\d+]/g, '') }, `Call ${p.phone}`), h('a', { href: '/#' + p.id }, p.reviews?.some((r) => r.video) ? 'Watch the video' : 'See details')))
}

// Google's terms: a location from Google may only be shown on a Google map.
const pinned = (p) => !p.googleAt || map.kind === 'google'
function draw(stops, fit) {
  drawn.forEach((x) => x.remove())
  const spots = route.points.map((p) => [p[0], p[1]])
  drawn = [map.line(spots, { color: '#12523a' })]
  const end = (t, letter) => map.pin(letter === 'A' ? spots[0] : spots.at(-1), { el: h('div', { class: 'pin' }, h('span', { class: 'flag' }, letter)), title: t[0] })
  drawn.push(end(want.from, 'A'), end(want.to, 'B'))
  const seen = new Set()
  for (const { stop } of stops) if (stop && pinned(stop.place) && !seen.has(stop.place.id)) { seen.add(stop.place.id); drawn.push(pin(stop.place, true)) }
  for (const { m, k } of stops) for (const o of [...m.options, ...m.close]) if (pinned(o.place) && !seen.has(o.place.id)) {
    seen.add(o.place.id)
    drawn.push(pin(o.place, false, () => { picks[k] = o.place.id; render(false) }))
  }
  if (fit) map.fit([...spots], 13)
}
const pin = (p, on, onClick) => map.pin([p.lat, p.lng], { el: h('div', { class: 'pin' + (on ? ' on' : '') }, mark(p.diet)), title: on ? p.name : `Choose ${p.name}`, onClick })

async function share(button, chosen) {
  const url = new URL(address(), location.origin).href
  const text = [`${want.from[0]} to ${want.to[0]}, leaving ${clock(minutes(want.start))}`, ...chosen.map(({ m, stop }) => `${MEAL[m.meal]} about ${clock(stop.at)}: ${stop.place.name}, ${stop.place.city}`)].join('\n')
  try {
    if (navigator.share) return await navigator.share({ title: 'Food stops on Suvai Map', text, url })
    await navigator.clipboard.writeText(`${text}\n${url}`)
    button.textContent = 'Copied'
  } catch (e) { if (e.name === 'AbortError') return; button.textContent = 'Could not share' }
  setTimeout(() => { button.textContent = 'Share' }, 2500)
}

// ---- start ----
function welcome() {
  const last = (() => { try { return localStorage.getItem(KEEP) } catch { return null } })()
  const items = []
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1)
  want.date = isoDay(tomorrow)
  const row = (from, to, leave, sub) => h('li', {}, h('button', { onclick: () => { readAddress(new URLSearchParams({ from, to, leave, day: isoDay(tomorrow) })); fillForm(); picks = {}; go(true) } }, h('strong', {}, `${townById(from)[0]} to ${townById(to)[0]}`), h('small', {}, sub)))
  const old = last && new URLSearchParams(last.split('?')[1])
  if (old && townById(old.get('from')) && townById(old.get('to'))) {
    const again = () => { readAddress(old); if (want.date < isoDay(new Date())) want.date = isoDay(tomorrow); fillForm(); picks = {}; go(true) }
    items.push(h('li', {}, h('button', { onclick: again }, h('strong', {}, `${townById(old.get('from'))[0]} to ${townById(old.get('to'))[0]}`), h('small', {}, 'Your last journey'))))
  }
  items.push(row('chennai', 'madurai', '06:00', 'Leaving at 6 am'), row('coimbatore', 'chennai', '07:00', 'Leaving at 7 am'), row('madurai', 'tirunelveli', '11:00', 'Leaving at 11 am'))
  $('tries').querySelector('ul').replaceChildren(...items)
}
function open() {
  picks = {}
  if (readAddress(location.search)) { fillForm(); return go(false) }
  asked++; route = null
  drawn.forEach((x) => x.remove()); drawn = []
  $('go').disabled = false; $('go').textContent = 'Find food on my way'
  $('result').hidden = $('finish').hidden = true; $('tries').hidden = false
  edit()
}
welcome()
addEventListener('popstate', open)
open()
