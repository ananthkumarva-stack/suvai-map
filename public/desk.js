import { h, clock, day, DIET, KIND, MEAL, HYGIENE } from './common.js'
import { makeMap, searchBusinesses } from './mapkit.js'

const root = document.getElementById('desk'), toast = document.getElementById('toast')
let state, tab = 'new', hushAt
const say = (m) => { toast.textContent = m; toast.hidden = false; clearTimeout(hushAt); hushAt = setTimeout(() => { toast.hidden = true }, 6000) }

async function call(method, path, data) {
  const r = await fetch('/api/desk/' + path, { method, ...(method !== 'GET' && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data || {}) }) })
  const j = await r.json().catch(() => ({}))
  if (r.status === 401 && path !== 'login') { signIn(); throw new Error('Sign in again') }
  if (!r.ok) throw new Error(j.error || 'Something went wrong')
  return j
}
// Runs a button's action once at a time and shows what went wrong.
const act = (fn) => async (e) => {
  e.preventDefault()
  const b = e.submitter || e.currentTarget
  if (b.disabled) return
  b.disabled = true
  try { await fn(e) } catch (x) { say(x.message) } finally { b.disabled = false }
}
const field = (label, name, value = '', extra = {}) => h('label', { class: extra.wide ? 'wide' : '' }, label, h('input', { name, value: value ?? '', ...extra, wide: null }))

function signIn() {
  root.replaceChildren(h('div', { class: 'box', style: 'max-width:420px;margin:12vh auto' }, h('h1', { style: 'margin-bottom:12px' }, 'Review desk'),
    h('form', { onsubmit: act(async (e) => { await call('POST', 'login', { password: e.target.password.value }); await refresh() }) },
      field('Password', 'password', '', { type: 'password', autocomplete: 'current-password', required: true }), h('button', { class: 'btn', style: 'margin-top:12px' }, 'Sign in'))))
}

async function refresh() { state = await call('GET', 'state'); home() }

function home() {
  const s = state.lastSync
  const live = state.videos.filter((v) => !v.gone)
  const queued = live.filter((v) => v.queued)
  const groups = { new: ['To review', live.filter((v) => v.status === 'new' && !v.queued)], ...((queued.length || state.channels.length > 0) && { queued: ['From channels, waiting', queued] }), done: ['On the map', state.places], skipped: ['Skipped', live.filter((v) => v.status === 'skipped')] }
  if (!groups[tab]) tab = 'new'
  const auto = h('input', { type: 'checkbox', checked: state.autoPost, disabled: !state.hasGemini, onchange: act(async () => {
    const r = await call('POST', 'autopost', { on: auto.checked }).catch((x) => { auto.checked = !auto.checked; throw x })
    state.autoPost = r.autoPost; say(r.autoPost ? 'New videos go on the map by themselves' : 'New videos wait here for you')
  }) })
  root.replaceChildren(
    h('div', { class: 'bar' }, h('h1', {}, 'Review desk'), h('a', { href: '/' }, 'Open the map')),
    h('div', { class: 'box' },
      h('form', { class: 'row', onsubmit: act(async (e) => { const r = await call('POST', 'playlist', { url: e.target.url.value }); say(`Playlist saved. ${r.added} new videos`); await refresh() }) },
        field('Playlist link', 'url', state.playlistUrl, { placeholder: 'https://www.youtube.com/playlist?list=…', required: true }), h('button', { class: 'btn' }, 'Save and check now')),
      s && h('p', { class: 'note' + (s.ok ? '' : ' bad') }, `Last checked ${new Date(s.at).toLocaleString()}. ${s.ok ? `${s.added} new.` : s.message}`),
      !state.hasYouTubeKey && h('p', { class: 'note' }, 'Without a YouTube key, only the newest 15 videos are read. Add older ones below.'),
      !state.hasGemini && h('p', { class: 'note' }, 'Without a Gemini key, you fill in the place and dishes yourself, and nothing is posted automatically.'),
      h('div', { class: 'checks', style: 'margin-top:14px' }, h('label', {}, auto, 'Post places automatically when the name, type and location are clear')),
      state.googleError && h('p', { class: 'note bad' }, `Google place lookup failed: ${state.googleError}`),
      state.hasGemini && !state.hasGoogle && h('p', { class: 'note' }, 'Locations come from OpenStreetMap, which misses many small shops. Google place lookup is off: see GOOGLE_PLACES_SERVER_KEY in .env.example.'),
      state.today && h('p', { class: 'note' }, todayLine(state.today)),
      state.hasGemini && h('p', { class: 'note' }, 'Doubtful ones wait under "To review" with the reason.'),
      h('form', { class: 'row', style: 'margin-top:14px', onsubmit: act(async (e) => { const r = await call('POST', 'videos', { url: e.target.url.value }); say(r.already ? 'That video is already here' : 'Video added'); await refresh() }) },
        field('Add one video', 'url', '', { placeholder: 'https://youtu.be/…', required: true }), h('button', { class: 'btn plain' }, 'Add video')),
      h('p', { class: 'note', style: 'margin-top:14px' }, 'Know a home kitchen or mess that has no video? ',
        h('button', { class: 'btn', style: 'margin-left:4px', onclick: () => edit(null, null) }, 'Add a place by hand'))),
    channelBox(),
    h('div', { class: 'tabs', role: 'tablist' }, Object.entries(groups).map(([k, [name, list]]) => h('button', { role: 'tab', 'aria-selected': String(k === tab), onclick: () => { tab = k; home() } }, `${name} (${list.length})`))),
    h('ul', { class: 'vids' }, groups[tab][1].length ? [...groups[tab][1].slice(0, MOST).map(tab === 'done' ? placeRow : videoRow), groups[tab][1].length > MOST && h('li', { class: 'empty', style: 'display:block' }, `Showing the first ${MOST}.`)] : h('li', { class: 'empty', style: 'display:block' }, { new: 'No videos waiting. Add some to your playlist, then check now.', queued: 'No channel videos waiting.', done: 'No places yet.', skipped: 'Nothing skipped.' }[tab])))
}

const one = (n) => Number(n.toFixed(1))
const todayLine = (t) => `Today: ${t.watched} of up to ${t.limit} videos watched. Left at Google: ${t.requestsLeft} of ${t.requests} requests${t.hoursLeft == null ? '' : ` and ${one(t.hoursLeft)} of ${one(t.hours)} hours of video`}. Starts again at ${new Date(t.resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`

const yearAgo = () => { const d = new Date(); d.setFullYear(d.getFullYear() - 1); return d.toISOString().slice(0, 10) }
function channelBox() {
  const can = state.hasYouTubeKey && state.hasGemini
  const added = (r) => (r.error ? `Saved, but the videos could not be read: ${r.error}` : `${r.known ? 'Updated' : 'Added'} ${r.title}. ${r.added} new videos to look at`)
  return h('div', { class: 'box' }, h('h2', {}, 'YouTube channels'),
    h('p', { class: 'note' }, 'New videos are picked up by themselves. Their titles and descriptions are read first, and only likely ones are watched, after the videos in your playlist. Only clean places for everyday meals, in a shop or a covered stall with seats, are posted.'),
    !can && h('p', { class: 'note bad' }, 'To follow channels, set both YOUTUBE_API_KEY and GEMINI_API_KEY in .env.'),
    h('form', { class: 'row', style: 'margin-top:14px', onsubmit: act(async (e) => { const f = e.target; say('Reading the channel'); const r = await call('POST', 'channels', { url: f.url.value, since: f.since.value }); say(added(r)); await refresh() }) },
      field('Channel link', 'url', '', { placeholder: 'https://www.youtube.com/@name', required: true, disabled: !can }),
      h('label', { class: 'date' }, 'Videos since', h('input', { name: 'since', type: 'date', value: yearAgo(), max: new Date().toISOString().slice(0, 10), required: true, disabled: !can })),
      h('button', { class: 'btn', disabled: !can }, 'Add channel')),
    state.sortError && h('p', { class: 'note bad' }, `Titles could not be checked: ${state.sortError}`),
    state.channels.length > 0 && h('ul', { class: 'chans' }, state.channels.map((c) => h('li', {}, h('div', {}, h('a', { href: `https://www.youtube.com/channel/${c.id}`, target: '_blank', rel: 'noopener' }, c.title),
      h('small', {}, `Since ${new Date(c.since).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}. ${c.onMap} on the map, ${c.waiting} waiting, ${c.skipped} skipped`),
      c.error && h('small', { class: 'bad' }, c.error)),
    h('button', { class: 'btn plain', 'aria-label': `Remove ${c.title}`, onclick: act(async () => { if (!confirm(`Stop following ${c.title}? Places already on the map stay. Its videos that are still waiting are removed.`)) return; await call('DELETE', `channels/${c.id}`); await refresh() }) }, 'Remove')))))
}

const MOST = 200 // rows shown in one tab
const thumb = (id) => h('img', { src: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, alt: '', loading: 'lazy' })
function videoRow(v) {
  return h('li', {}, thumb(v.id), h('div', {}, h('strong', {}, v.title), h('small', {}, [v.channel, day(v.publishedAt)].filter(Boolean).join(', ')),
    v.drafts?.length ? v.drafts.map((d) => h('small', { style: 'display:block' }, d.hold ? `${d.name || 'Unnamed place'}: ${d.hold}` : `Found: ${d.name}`)) : v.drafts && h('small', { style: 'display:block' }, 'No eatery found in the video'),
    v.status === 'skipped' && v.skippedWhy && h('small', { style: 'display:block' }, `Skipped by itself: ${v.skippedWhy}`),
    v.error && h('small', { class: 'bad', style: 'display:block' }, v.error)),
  h('div', { class: 'do' }, v.status === 'skipped'
    ? h('button', { class: 'btn plain', onclick: act(async () => { await call('POST', `videos/${v.id}/restore`); await refresh() }) }, 'Bring back')
    : [h('button', { class: 'btn plain', onclick: act(async () => { await call('POST', `videos/${v.id}/skip`); await refresh() }) }, 'Skip'), h('button', { class: 'btn', onclick: () => edit(v) }, 'Review')]))
}
function placeRow(p) {
  return h('li', {}, p.reviews[0] ? thumb(p.reviews[0].videoId) : h('span', { class: 'noimg' }), h('div', {}, h('strong', {}, p.name), h('small', {}, [p.area, p.city].filter(Boolean).join(', '), p.manual && !p.reviews.length ? ', added by hand' : `, ${p.reviews.length} ${p.reviews.length === 1 ? 'video' : 'videos'}`),
    p.auto && h('small', { style: 'display:block' }, p.approx ? 'Posted automatically. The pin shows the street or area, not the exact shop' : 'Posted automatically'),
    p.lat == null && h('small', { class: 'bad', style: 'display:block' }, 'Hidden: its Google location is out of date. It returns when Google answers, or place the pin yourself')),
    h('div', { class: 'do' }, h('button', { class: 'btn plain', onclick: act(async () => { if (!confirm(`Remove ${p.name} from the map? Its videos go back to "To review".`)) return; await call('DELETE', `places/${p.id}`); await refresh() }) }, 'Remove'),
      h('button', { class: 'btn', onclick: () => edit(null, p) }, 'Edit')))
}

// Reviews a video (v), edits a place already on the map (p), or adds a place by hand (neither).
function edit(v, p, draftIndex = 0) {
  const d = p || v?.drafts?.[draftIndex] || v?.hint || {}
  let pos = d.lat != null ? [d.lat, d.lng] : null, pin
  const placeIdBox = h('input', { type: 'hidden', name: 'googlePlaceId', value: d.googlePlaceId || '' })
  let ready // the map, made once the form is on the page
  const dishes = h('div')
  const addDish = (x = {}) => {
    const row = h('div', { class: 'dish' }, h('input', { placeholder: 'Dish', value: x.name || '', 'aria-label': 'Dish' }), h('input', { placeholder: 'Price ₹', type: 'number', min: 0, step: 'any', value: x.price ?? '', 'aria-label': 'Price in rupees' }),
      h('input', { placeholder: 'Time 2:15', value: clock(x.at), 'aria-label': 'Time in video', pattern: '\\d+(:[0-5]?\\d){0,2}' }), h('input', { placeholder: 'Note', value: x.note || '', 'aria-label': 'Note' }), h('button', { type: 'button', 'aria-label': 'Remove dish', onclick: () => row.remove() }, '×'))
    dishes.append(row)
  }
  if (v) { (d.dishes || []).forEach(addDish); if (!d.dishes?.length) addDish() }
  const hits = h('ul', { class: 'hits' }), pick = h('div', { id: 'pick' })
  // On Google Maps, the shop's own icon is clickable: that places the pin and remembers which listing it is.
  const query = h('input', { value: [d.name, d.address || d.area, d.city].filter(Boolean).join(', '), 'aria-label': 'Search for the place' })
  const gmap = h('input', { name: 'mapsUrl', type: 'url', value: d.mapsUrl || '', placeholder: 'https://maps.app.goo.gl/…', 'aria-label': 'Google Maps link' })
  const fromLink = act(async () => {
    if (!gmap.value.trim()) throw new Error('Paste the link from Share on the Google Maps page first')
    const r = await call('GET', 'mapslink?url=' + encodeURIComponent(gmap.value.trim()))
    if (r.lat == null && r.text) { query.value = r.text; say('That link has a name and address but no exact spot. Searching for it'); return find({ preventDefault() {}, currentTarget: query }) }
    if (r.lat == null) throw new Error('That link has no exact location. Open it, then copy the link from the address bar, or click the map')
    // Only moves the view there: Google's location is not copied. The pin is the one the person clicks.
    ;(await ready).setView([r.lat, r.lng], 19); hits.replaceChildren(); say('The map now shows that spot. Click the shop to place the pin')
  })
  const existing = h('select', { name: 'placeId', onchange: () => { fresh.hidden = Boolean(existing.value); fresh.querySelectorAll('[required]').forEach((x) => { x.disabled = fresh.hidden }) } }, h('option', { value: '' }, 'New place'), state.places.map((x) => h('option', { value: x.id }, `${x.name}, ${x.city}`)))
  const put = async (lat, lng, zoom) => {
    const map = await ready
    pos = [lat, lng]
    if (pin) pin.move(pos)
    else pin = map.pin(pos, { el: h('div', { class: 'pin on' }, h('span', { class: 'mark veg' })), title: 'This place', draggable: true, onDragEnd: (a, b) => { pos = [a, b] } })
    if (zoom) map.setView(pos, zoom)
  }
  const find = act(async () => {
    const map = await ready
    const shops = await searchBusinesses(map, query.value).catch((e) => { say('Google search failed: ' + e.message); return [] })
    if (shops?.length) {
      hits.replaceChildren(...shops.map((x) => h('li', {}, h('button', { type: 'button', onclick: act(async () => {
        map.setView(await x.locate(), 19); placeIdBox.value = x.placeId; hits.replaceChildren()
        say('Now click the shop on the map to place the pin'); pick.scrollIntoView({ block: 'center' })
      }) }, x.label))))
      return
    }
    const list = await call('GET', 'geocode?q=' + encodeURIComponent(query.value))
    hits.replaceChildren(...(list.length ? list.map((x) => h('li', {}, h('button', { type: 'button', onclick: () => { put(x.lat, x.lng, 17); hits.replaceChildren() } }, x.label))) : [h('li', { class: 'note' }, 'Not found. Try only the street or area, then click the exact spot on the map.')]))
  })
  query.addEventListener('keydown', (e) => { if (e.key === 'Enter') find(e) })
  const box = (name, value, label, on) => h('label', {}, h('input', { type: 'checkbox', name, value, checked: Boolean(on) }), label)
  const fresh = h('div', {}, h('h2', {}, 'Place'),
    d.hold && h('p', { class: 'warn' }, `Why this waits for you: ${d.hold}`),
    d.commercial && !d.hold && h('p', { class: 'warn' }, 'This looks like a commercial restaurant. Suvai Map is for small, homely eateries, so consider skipping it.'),
    h('div', { class: 'grid' },
    field('Name', 'name', d.name, { wide: true, required: true }), field('Area', 'area', d.area), field('City or town', 'city', d.city, { required: true }), field('Address', 'address', d.address, { wide: true }),
    h('label', {}, 'Type of place', h('select', { name: 'kind' }, Object.entries(KIND).map(([k, t]) => h('option', { value: k, selected: (d.kind || 'home') === k }, t)))),
    field('Price of one meal ₹', 'mealPrice', d.mealPrice, { type: 'number', min: 0, step: 'any' }),
    h('div', { class: 'wide' }, h('label', {}, 'Meals and service'), h('div', { class: 'checks' }, Object.entries(MEAL).map(([k, t]) => box('meals', k, t, d.meals?.includes(k))),
      box('monthly', 'yes', 'Monthly plan', d.monthly), box('parcel', 'yes', 'Parcel', d.parcel))),
    field('Cuisine', 'cuisine', d.cuisine),
    h('label', {}, 'Food', h('select', { name: 'diet' }, Object.entries(DIET).map(([k, t]) => h('option', { value: k, selected: (d.diet || 'unknown') === k }, t)))), field('Hours', 'hours', d.hours), field('Phone', 'phone', d.phone), field('Website', 'website', d.website, { wide: true, type: 'url' }),
    h('div', { class: 'wide' }, h('label', {}, 'Cleanliness you checked yourself or saw clearly'), h('div', { class: 'checks' }, Object.entries(HYGIENE).map(([k, t]) => box('hygiene', k, t, d.hygiene?.includes(k))))),
    h('label', { class: 'wide' }, 'Notes for visitors', h('textarea', { name: 'notes', rows: 2, maxLength: 400, value: d.notes || '', placeholder: 'e.g. Order dinner by 5 pm. Closed on Sundays.' }))),
  h('h2', {}, 'Location'), placeIdBox,
  h('div', { class: 'row' }, h('label', {}, 'Google Maps link (best: from Share on the business page)', gmap), h('button', { type: 'button', class: 'btn plain', onclick: fromLink }, 'Show on map')),
  h('p', { class: 'note' }, 'Or search by shop name or address. If the street is not found, nearby places are shown instead.'),
  h('div', { class: 'row' }, h('label', {}, 'Search, then check the pin', query), h('button', { type: 'button', class: 'btn plain', onclick: find }, 'Search')), hits, pick, h('p', { class: 'note' }, 'Click the shop or its door on the map. You can drag the pin to adjust it.'))

  const more = h('input', { type: 'checkbox', style: 'width:20px;min-height:20px;margin:0 8px 0 0;vertical-align:middle' })
  const save = act(async (e) => {
    const fd = new FormData(e.target), f = Object.fromEntries(fd)
    const place = { ...f, meals: fd.getAll('meals'), hygiene: fd.getAll('hygiene'), monthly: fd.has('monthly'), parcel: fd.has('parcel'), lat: pos?.[0], lng: pos?.[1] }
    if (p) await call('PUT', `places/${p.id}`, place)
    else if (!v) await call('POST', 'places', place)
    else await call('POST', `videos/${v.id}/approve`, { placeId: f.placeId, place, more: more.checked, ...(v.drafts?.length && { draftIndex }),
      review: { verdict: f.verdict, dishes: [...dishes.children].map((r) => { const [name, price, time, note] = [...r.querySelectorAll('input')].map((i) => i.value); return { name, price, time, note } }) } })
    say(p ? 'Saved' : 'On the map'); await refresh(); scrollTo(0, 0)
  })
  root.replaceChildren(h('div', { class: 'bar' }, h('button', { class: 'back', onclick: home }, '← Review desk')),
    h('form', { class: v ? 'edit' : '', onsubmit: save },
      v && h('div', {}, h('iframe', { class: 'player', title: v.title, allow: 'encrypted-media; picture-in-picture; fullscreen', allowFullscreen: true, src: `https://www.youtube-nocookie.com/embed/${v.id}` }),
        h('p', { class: 'credit' }, h('a', { href: `https://www.youtube.com/watch?v=${v.id}`, target: '_blank', rel: 'noopener' }, v.title), ` by ${v.channel}`),
        v.drafts?.length > 1 && h('p', { class: 'acts' }, v.drafts.map((x, i) => h('button', { type: 'button', class: 'btn' + (i === draftIndex ? '' : ' plain'), onclick: () => edit(v, null, i) }, x.name))),
        d.evidence && h('p', { class: 'note' }, `How it was identified: ${d.evidence}`),
        d.mapLink && h('p', { class: 'note' }, 'The description has a map link: ', h('a', { href: d.mapLink, target: '_blank', rel: 'noopener' }, 'open it'), ', then place the pin on the same spot.'),
        state.hasGemini && h('button', { type: 'button', class: 'btn plain', style: 'margin-top:8px', onclick: act(async () => { say('Watching the video. This can take a minute'); const n = await call('POST', `videos/${v.id}/draft`); if (n.error) throw new Error(n.error); state = await call('GET', 'state'); edit(n) }) }, v.drafts ? 'Watch it again' : 'Fill in from the video'),
        v.description && [h('h2', {}, 'Video description'), h('div', { class: 'desc' }, v.description)]),
      h('div', {}, v && state.places.length > 0 && h('label', {}, 'Add to', existing), fresh,
        v && [h('h2', {}, 'The review'), h('label', {}, 'Verdict in your own words', h('textarea', { name: 'verdict', rows: 2, maxLength: 400, value: d.verdict || '' })), h('h2', {}, 'Dishes'), dishes, h('button', { type: 'button', class: 'btn plain', onclick: () => addDish() }, 'Add dish'),
          h('p', { style: 'margin-top:16px' }, h('label', { style: 'color:inherit' }, more, 'This video has another place to add'))],
        h('div', { class: 'acts' }, h('button', { class: 'btn' }, p ? 'Save' : 'Put on the map'), h('button', { type: 'button', class: 'btn plain', onclick: home }, 'Cancel')))))
  // A location from Google may only be shown on a Google map.
  const google = Boolean(d.googleAt)
  ready = makeMap(pick, { center: (!google && pos) || [10.8, 78.6], zoom: pos && !google ? 17 : 7, businesses: true })
  ready.then((map) => map.onClick((a, b, placeId) => { put(a, b); if (placeId) placeIdBox.value = placeId }))
  if (pos) ready.then((map) => { if (!google || map.kind === 'google') put(...pos, google ? 17 : undefined) })
  // Suggest pins straight away from the name, area and town that were found.
  else if (gmap.value) fromLink({ preventDefault() {}, currentTarget: gmap }).then(() => pick.scrollIntoView({ block: 'center' }))
  else if (!p && query.value.trim().length >= 3) find({ preventDefault() {}, currentTarget: query })
  scrollTo(0, 0)
}

refresh().catch(() => {})
