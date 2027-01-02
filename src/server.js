import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from './store.js'
import { Oops } from './oops.js'
import { playlistId, videoId, readPlaylist, readVideo, videosById, channelRef, findChannel, channelsById, readUploads } from './youtube.js'
import { analyse, sortVideos, videoModels } from './analyse.js'
import { UNKNOWN_LENGTH, googleDay, makeQuota, nextReset } from './limits.js'
import { cleanDraft, cleanPlace, cleanReview } from './clean.js'
import { SAMPLE } from './sample.js'
import { guess } from './guess.js'
import { linkInDescription, resolveMapsLink } from './gmaps.js'
import { makeLocator } from './locate.js'
import { makeGoogle } from './google.js'
import { makeRouter } from './route.js'
import { holdReason, sameEatery } from './autopost.js'
import { SORT_BATCH, clearMiss, dateOnly, fromChannel, nextUp, reserved } from './channels.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff' }
const CSP = "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org https://i.ytimg.com; style-src 'self' 'unsafe-inline'; frame-src https://www.youtube-nocookie.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
// What Google asks a site to allow for Maps JavaScript: developers.google.com/maps/documentation/javascript/content-security-policy
const G = 'https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.ggpht.com https://*.googleusercontent.com'
const CSP_GOOGLE = `default-src 'self'; script-src 'self' ${G} 'unsafe-eval' blob:; img-src 'self' data: blob: https://i.ytimg.com https://tile.openstreetmap.org ${G}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self' ${G} data: blob:; worker-src blob:; frame-src https://www.youtube-nocookie.com https://*.google.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`

// Raise when the questions put to Gemini change in a way autopost.js relies on. Version 3 added what only channel videos are
// checked for, so the person's own videos that were watched with version 2 need not be watched again.
const DRAFT_VERSION = 3
const upToDate = (v) => (v.draftedBy || 0) >= (fromChannel(v) ? 3 : 2)
const MAX_TRIES = 3
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())

export async function createApp({ env = process.env, fetch = globalThis.fetch, geminiWaits, geoGap, dataDir = env.DATA_DIR || path.join(ROOT, 'data'), log = console.log } = {}) {
  const store = await openStore(dataDir)
  const { data } = store
  const secret = randomBytes(32) // signing in again after a restart is fine
  const ytKey = env.YOUTUBE_API_KEY || ''
  // gemini-3.7-flash was a wrong default in the first .env.example: there is no such model.
  const model = [undefined, '', 'gemini-3.7-flash'].includes(env.GEMINI_MODEL) ? 'gemini-3.8-flash' : env.GEMINI_MODEL
  const now = geminiWaits?.now || Date.now
  const quota = makeQuota({ usage: data.usage, env, video: videoModels(model), save: () => store.save(), now, wait: geminiWaits?.wait })
  const gemini = env.GEMINI_API_KEY ? { key: env.GEMINI_API_KEY, model, quota } : null
  const { geocode, locate, town } = makeLocator({ fetch, contact: env.CONTACT_EMAIL, gap: geoGap })
  const route = makeRouter({ fetch, contact: env.CONTACT_EMAIL, gap: geoGap })
  // Google's terms allow its locations on a Google map only, so the browser key is needed too.
  const google = env.GOOGLE_PLACES_SERVER_KEY && env.GOOGLE_MAPS_API_KEY ? makeGoogle({ fetch, key: env.GOOGLE_PLACES_SERVER_KEY, town }) : null
  const dailyLimit = Number(env.GEMINI_DAILY_LIMIT || 50)
  if (env.PLAYLIST_URL && !data.playlistUrl) data.playlistUrl = env.PLAYLIST_URL

  // ---- playlist, channels and drafts ----
  function upsert(v, source) {
    const old = data.videos[v.id]
    data.videos[v.id] = { status: 'new', drafts: null, error: '', source, ...old, ...v, gone: false, fetchedAt: new Date().toISOString() }
    if (old && source === 'playlist') data.videos[v.id].source = 'playlist'
    // Picked by the person after all, so it moves ahead of the channel's other videos.
    if (old?.source === 'channel' && source !== 'channel') {
      Object.assign(data.videos[v.id], { source })
      if (old.skippedWhy) Object.assign(data.videos[v.id], { status: 'new', skippedWhy: '' })
    }
    return !old
  }

  const busyDrafting = new Map()
  const draft = (v) => {
    if (!busyDrafting.has(v.id)) busyDrafting.set(v.id, draftOnce(v).finally(() => busyDrafting.delete(v.id)))
    return busyDrafting.get(v.id)
  }
  const usedToday = () => quota.today().gemini
  // The day's videos: our own limit, or fewer when Google's requests do not allow as many.
  const videosADay = Math.min(dailyLimit, quota.requestsADay())
  const keep = reserved(videosADay)
  const lengthOf = (v) => v.seconds || UNKNOWN_LENGTH
  const tooLong = (v) => (quota.plan(lengthOf(v)) ? '' : `This video is ${Math.round(lengthOf(v) / 60)} minutes long, which is more than Google's limits allow at once. Fill it in by hand`)
  /** Nothing more can be watched today. Part of the day is kept for the person's own videos. */
  const dayFull = (extra) => usedToday() >= dailyLimit - (extra ? keep : 0) || quota.requestsLeft() <= (extra ? keep : 0)
  /** This video does not fit in what is left of the day's video hours; a shorter one may. */
  const noTime = (v, extra) => lengthOf(v) > quota.secondsLeft() - (extra && quota.maxSeconds !== Infinity ? quota.maxSeconds / 5 : 0)

  async function draftOnce(v) {
    if (!gemini) throw new Oops(400, 'Add GEMINI_API_KEY to .env to fill details in automatically')
    if (usedToday() >= dailyLimit) throw new Oops(429, `Today's limit of ${dailyLimit} videos is used up. Raise GEMINI_DAILY_LIMIT or wait until tomorrow`)
    if (tooLong(v)) throw new Oops(400, tooLong(v))
    if (dayFull()) throw new Oops(429, "Google's requests for today are used up. The video is tried again by itself after Google's day ends")
    if (noTime(v)) throw new Oops(429, "This video is longer than what is left of Google's video hours for today. It is tried again by itself")
    data.usage.gemini++
    try {
      v.drafts = (await analyse(fetch, gemini, v, geminiWaits)).map(cleanDraft)
      v.error = ''
      v.tries = v.waits = v.waitDays = 0
      v.draftedBy = DRAFT_VERSION
    } catch (e) {
      v.error = e.message
      if (e.busy) {
        data.usage.gemini = Math.max(0, data.usage.gemini - 1) // a busy server does not use up the day's limit
        v.waits = (v.waits || 0) + 1
        const today = googleDay(now())
        if (v.waitDay !== today) Object.assign(v, { waitDay: today, waitDays: (v.waitDays || 0) + 1 })
      } else v.tries = (v.tries || 0) + 1
      await store.save()
      return { daily: Boolean(e.daily) }
    }
    await store.save()
    return { daily: false }
  }

  // Read from the description each time, so drafts made earlier get their link too.
  function withLink(v, d) {
    if (d.mapsUrl) return d
    const others = v.drafts.filter((x) => x !== d).map((x) => x.name)
    for (const p of Object.values(data.places)) if (p.reviews.some((r) => r.videoId === v.id)) others.push(p.name)
    return { ...d, mapsUrl: linkInDescription(v.description, d.name, others, !others.length) }
  }

  let running = null
  const sync = () => (running ||= doSync().finally(() => { running = null }))
  async function doSync() {
    const id = playlistId(data.playlistUrl)
    if (!id && !Object.keys(data.channels).length) throw new Oops(400, 'Set a playlist link or add a channel first')
    let added = 0
    const fresh = await readChannels() // first, so that a playlist problem does not hold them up
    try {
      const { videos, complete } = id ? await readPlaylist(fetch, ytKey, id) : { videos: [], complete: false }
      for (const v of videos) if (upsert(v, 'playlist')) added++
      if (complete) {
        const seen = new Set(videos.map((v) => v.id))
        for (const v of Object.values(data.videos)) if (v.source === 'playlist' && !seen.has(v.id)) v.gone = true
      }
      // Videos added one by one must be refreshed too: YouTube asks for that within 30 days.
      // So must a channel's videos that its list no longer shows, which also tells whether they still exist.
      const singles = Object.values(data.videos).filter((v) => v.source === 'link' || (v.source === 'channel' && !fresh.has(v.id))).map((v) => v.id)
      if (ytKey && singles.length) {
        const found = await videosById(fetch, ytKey, singles)
        found.forEach((v) => { if (data.videos[v.id]) upsert(v, data.videos[v.id].source) })
        const ok = new Set(found.map((v) => v.id))
        singles.forEach((s) => { if (!ok.has(s) && data.videos[s]) data.videos[s].gone = true })
      }
      data.lastSync = { at: new Date().toISOString(), ok: true, added, message: '' }
    } catch (e) {
      data.lastSync = { at: new Date().toISOString(), ok: false, added, message: e.message }
      await store.save()
      if (gemini && fresh.size) work = Promise.all([work, draftWaiting()])
      throw new Oops(502, e.message)
    }
    await store.save()
    if (gemini) work = Promise.all([work, draftWaiting()])
    return data.lastSync
  }

  /** Reads every followed channel. @returns the ids of all videos seen */
  async function readChannels() {
    const all = Object.values(data.channels), seen = new Set()
    if (!all.length) return seen
    if (!ytKey) { for (const c of all) c.error = 'Needs YOUTUBE_API_KEY in .env'; return seen }
    try {
      const now = await channelsById(fetch, ytKey, all.map((c) => c.id))
      for (const c of all) {
        const n = now.find((x) => x.id === c.id)
        if (n) await readChannel(Object.assign(c, n), seen)
        else c.error = 'YouTube no longer has this channel'
      }
    } catch (e) { for (const c of all) c.error = e.message }
    return seen
  }
  async function readChannel(c, seen = new Set()) {
    let added = 0
    try {
      const videos = await readUploads(fetch, ytKey, c.uploads, c.since)
      if (data.channels[c.id] !== c) return 0 // removed meanwhile
      for (const v of videos) {
        // Videos in the playlist or added one by one stay under the person's own control.
        const old = data.videos[v.id]
        if ((old && old.source !== 'channel') || v.publishedAt < c.since) continue
        if (upsert(v, 'channel')) added++
        seen.add(v.id)
      }
      Object.assign(c, { error: '', checkedAt: new Date().toISOString() })
    } catch (e) { c.error = e.message }
    return added
  }
  const onMap = (id) => Object.values(data.places).some((p) => p.reviews.some((r) => r.videoId === id))
  // Forgets a channel's videos that nobody decided about. Those on the map, and the person's own choices, stay.
  function forget(channelId, olderThan = '9999') {
    for (const v of Object.values(data.videos)) {
      if (v.source !== 'channel' || v.channelId !== channelId || v.publishedAt >= olderThan || v.noAuto || onMap(v.id)) continue
      if (v.status === 'new' || v.skippedWhy) delete data.videos[v.id]
    }
  }

  // Sorts the newest channel videos that nobody looked at yet, by title and description only.
  let sortError = ''
  /** @returns {Promise<boolean>} false when Google cannot be asked now */
  async function sortSome(first) {
    const rest = Object.values(data.videos).filter((v) => v !== first && v.status === 'new' && !v.gone && !v.drafts && !v.fit && fromChannel(v))
      .sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''))
    const some = [first, ...rest].slice(0, SORT_BATCH)
    try {
      const out = await sortVideos(fetch, gemini, some, geminiWaits)
      some.forEach((v, i) => {
        v.fit = out[i].fit
        // The desk may have been used meanwhile.
        if (v.fit === 'no' && v.status === 'new' && fromChannel(v) && !v.drafts) Object.assign(v, { status: 'skipped', skippedWhy: out[i].reason || 'Does not look like a small eatery' })
      })
      sortError = ''
    } catch (e) {
      sortError = e.message
      if (e.busy) return false
      // After a few failures they are watched without sorting, so that they are not stuck.
      for (const v of some) if ((v.sortTries = (v.sortTries || 0) + 1) >= MAX_TRIES) v.fit = 'unsure'
      await store.save()
      return some.some((v) => v.fit)
    }
    await store.save()
    return true
  }

  // ---- from playlist to map without the desk ----
  // Each waiting video is watched, then every place that passes the checks in autopost.js goes on the map.
  // Anything doubtful stays on the desk with the reason in draft.hold.
  let drafting = false, again = false
  let work = Promise.resolve() // the round that is running, for tests to wait on
  async function draftWaiting() {
    if (drafting) { again = true; return } // a video added meanwhile gets its turn right after
    drafting = true
    try {
      let limit = false, sorting = true
      const tried = new Set()
      // Picked anew each time, so a video added to the playlist meanwhile goes before the rest of a channel.
      // Videos that Google turned away before go last, so one that never fits its limits cannot hold up the others.
      for (let v; (v = nextUp(Object.values(data.videos), tried));) {
        const extra = fromChannel(v)
        const full = limit || dayFull(extra)
        // A video that never fits stays on the desk. One that only does not fit today is left for later, and shorter ones go on.
        const skip = full || tooLong(v) || noTime(v, extra)
        if (extra && !v.drafts && !v.fit) {
          if (!full && sorting) { sorting = await sortSome(v); if (sorting) continue }
          tried.add(v.id)
          continue
        }
        tried.add(v.id)
        // Drafts from before automatic posting lack the answers its checks need, so those videos are watched again.
        const stale = (data.autoPost || extra) && !v.noAuto && v.drafts?.length && !upToDate(v)
        if (!skip && (!v.drafts || stale) && (v.tries || 0) < MAX_TRIES) await draft(v).then((r) => { limit = r.daily }, (e) => { limit = true; log('drafts paused:', e.message) })
        await postConfident(v).catch((e) => log('automatic posting will be tried again:', v.id, e.message))
        const miss = clearMiss(v)
        if (miss) { Object.assign(v, onMap(v.id) ? { status: 'done' } : { status: 'skipped', skippedWhy: miss }); await store.save() }
      }
    } finally { drafting = false }
    if (again) { again = false; await draftWaiting() }
  }

  // Google when it can, else OpenStreetMap. A Google error is shown on the desk and does not stop posting.
  let googleError = ''
  async function onGoogle(fn) {
    try { const r = await fn(); googleError = ''; return r } catch (e) { googleError = e.message; log('Google lookup failed:', e.message); return undefined }
  }
  async function whereIs(d) {
    const g = google && await onGoogle(() => google.find(d))
    if (g?.lat != null || g?.hold) return { ...g, asked: true }
    return { ...await locate(d), asked: Boolean(google) && g === null }
  }

  // Google locations may be kept for 30 days at most (Places API policies). They are asked for again after 20.
  const age = (p) => Date.now() - Date.parse(p.googleAt)
  const expired = (p) => Boolean(p.googleAt) && !(age(p) < 29 * 864e5)
  const setGoogle = (p, g) => Object.assign(p, { lat: g.lat, lng: g.lng, googlePlaceId: g.googlePlaceId, googleAt: new Date().toISOString(), approx: false })
  let upkeeping = null
  const upkeep = () => (upkeeping ||= doUpkeep().finally(() => { upkeeping = null }))
  async function doUpkeep() {
    let up = Boolean(google)
    for (const p of Object.values(data.places)) {
      const at = p.googleAt
      if (up && at && age(p) >= 20 * 864e5) {
        const g = await onGoogle(async () => await google.where(p.googlePlaceId) || await google.find(p))
        up = g !== undefined // after an error, wait for the next check
        // Unchanged since we asked: the desk may have moved the pin or removed the place meanwhile.
        if (g?.lat != null && p.googleAt === at && data.places[p.id] === p) setGoogle(p, g)
      } else if (up && p.auto && p.approx && !p.askedGoogle) {
        const g = await onGoogle(() => google.find(p))
        up = g !== undefined
        if (up && p.auto && p.approx) { p.askedGoogle = true; if (g?.lat != null) setGoogle(p, g) }
      }
      if (expired(p)) p.lat = p.lng = null
    }
    await store.save()
  }

  async function postConfident(v) {
    const allowed = () => data.videos[v.id] === v && data.autoPost && !v.noAuto && !v.gone && v.status === 'new' && upToDate(v)
    if (!allowed() || !v.drafts?.length) return
    const reason = (d) => holdReason(d, fromChannel(v))
    for (const d of [...v.drafts]) {
      // Places that OpenStreetMap could not find get one more try once Google is set up.
      if (d.hold && !(google && !d.askedGoogle && !reason(d))) continue
      let hold = reason(d), at = null
      if (!hold) {
        at = await whereIs(d) // throws when the search is down: tried again at the next check
        if (at.hold) hold = at.hold
      }
      // The desk may have been used while the address was looked up.
      if (!allowed() || !v.drafts.includes(d)) return
      if (!hold) {
        const twin = sameEatery(d, at, Object.values(data.places))
        if (twin.maybe) hold = `This may be the same place as ${twin.maybe.name}, ${twin.maybe.city}, which is already on the map`
        else if (twin.same) {
          // Never replace a review that is already there for this video: a person may have edited it.
          if (!twin.same.reviews.some((r) => r.videoId === v.id)) twin.same.reviews.push({ videoId: v.id, ...cleanReview(d) })
        } else {
          const p = { id: randomUUID(), ...cleanPlace({ ...withLink(v, d), lat: at.lat, lng: at.lng }), auto: true, approx: at.approx, askedGoogle: at.asked, reviews: [{ videoId: v.id, ...cleanReview(d) }] }
          if (at.googlePlaceId) setGoogle(p, at)
          data.places[p.id] = p
          log('posted automatically:', p.name, p.city)
        }
      }
      if (hold) Object.assign(d, { hold, askedGoogle: Boolean(at?.asked) })
      else {
        v.drafts.splice(v.drafts.indexOf(d), 1)
        if (!v.drafts.length) v.status = 'done'
      }
      await store.save()
    }
  }

  // ---- what visitors see ----
  const card = (v) => ({ id: v.id, title: v.title, channel: v.channel, publishedAt: v.publishedAt })
  function publicPlaces() {
    const real = Object.values(data.places).filter((p) => p.lat !== null && !expired(p)).map((p) => ({
      ...p,
      reviews: p.reviews.filter((r) => data.videos[r.videoId] && !data.videos[r.videoId].gone)
        .map((r) => ({ verdict: r.verdict, dishes: r.dishes, video: card(data.videos[r.videoId]) })),
    })).filter((p) => p.reviews.length || p.manual)
    return real.length ? real : SAMPLE
  }

  // The channels behind the map: those followed, and those of any other video on it.
  function credits() {
    const out = new Map(Object.values(data.channels).map((c) => [c.id, { id: c.id, title: c.title }]))
    for (const p of Object.values(data.places)) for (const r of p.reviews) {
      const v = data.videos[r.videoId]
      if (v?.channelId && !v.gone && !out.has(v.channelId)) out.set(v.channelId, { id: v.channelId, title: v.channel })
    }
    return [...out.values()].sort((a, b) => a.title.localeCompare(b.title))
  }

  // ---- sign-in ----
  const sign = (exp) => createHmac('sha256', secret).update(String(exp)).digest('hex')
  function signedIn(req) {
    const [exp, mac] = (req.headers.cookie?.match(/(?:^|;\s*)desk=([^;]+)/)?.[1] || '').split('.')
    return Boolean(mac) && Number(exp) > Date.now() && same(mac, sign(exp))
  }
  // Through Tailscale, the desk is only for the person's own signed-in devices. Public (Funnel) visitors get "Not found",
  // and so does anything from a proxy that does not say who is asking. Tailscale removes copies of these headers that visitors send.
  function deskHidden(req) {
    const h = req.headers
    if (h['tailscale-funnel-request']) return true
    const proxied = h['x-forwarded-host'] || h['x-forwarded-for'] || h['x-forwarded-proto']
    return Boolean(proxied) && !h['tailscale-user-login']
  }
  let misses = []
  function login(password) {
    if (!env.ADMIN_PASSWORD) throw new Oops(403, 'Set ADMIN_PASSWORD in .env, then restart')
    misses = misses.filter((t) => t > Date.now() - 15 * 60000)
    if (misses.length >= 10) throw new Oops(429, 'Too many wrong passwords. Try again in 15 minutes')
    if (!same(String(password || ''), env.ADMIN_PASSWORD)) { misses.push(Date.now()); throw new Oops(401, 'Wrong password') }
    const exp = Date.now() + 14 * 864e5
    return `desk=${exp}.${sign(exp)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${14 * 86400}`
  }

  // ---- review desk ----
  const video = (id) => (Object.hasOwn(data.videos, id) ? data.videos[id] : null) || fail(404, 'No such video')
  const place = (id) => (Object.hasOwn(data.places, id) ? data.places[id] : null) || fail(404, 'No such place')
  const fail = (s, m) => { throw new Oops(s, m) }
  function checkedPlace(body) {
    const p = cleanPlace(body)
    if (!p.name) fail(400, 'Give the place a name')
    if (p.lat === null) fail(400, 'Put the pin on the map first')
    return p
  }
  const deskState = () => ({
    autoPost: data.autoPost, playlistUrl: data.playlistUrl, lastSync: data.lastSync, hasYouTubeKey: Boolean(ytKey), hasGemini: Boolean(gemini), hasGoogle: Boolean(google), googleError, sortError,
    today: gemini && { watched: usedToday(), limit: videosADay, requestsLeft: quota.requestsLeft(), requests: quota.requestsADay(), hoursLeft: quota.maxSeconds === Infinity ? null : quota.secondsLeft() / 3600, hours: quota.maxSeconds / 3600, resetsAt: new Date(nextReset(now())).toISOString() },
    channels: Object.values(data.channels).sort((a, b) => a.title.localeCompare(b.title)).map((c) => {
      const mine = Object.values(data.videos).filter((v) => v.channelId === c.id && !v.gone)
      return { ...c, waiting: mine.filter((v) => v.status === 'new' && !v.drafts).length, skipped: mine.filter((v) => v.status === 'skipped').length, onMap: Object.values(data.places).filter((p) => p.reviews.some((r) => data.videos[r.videoId]?.channelId === c.id)).length }
    }),
    // Without a Gemini draft, start the form from what the title and description say.
    videos: Object.values(data.videos).sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''))
      .map((v) => (v.drafts?.length ? { ...v, drafts: v.drafts.map((d) => withLink(v, d)) } : v.status !== 'new' ? v
        // queued: from a channel, and the app has not come to it yet
        : { ...v, hint: guess(v), queued: fromChannel(v) && !v.drafts && (v.tries || 0) < MAX_TRIES && !(v.fit && tooLong(v)), ...(gemini && !v.drafts && tooLong(v) && { error: tooLong(v) }) })),
    places: Object.values(data.places),
  })

  const desk = {
    'GET state': () => deskState(),
    'GET geocode': (_, __, url) => geocode(url.searchParams.get('q') || ''),
    'GET mapslink': (_, __, url) => resolveMapsLink(fetch, url.searchParams.get('url')).catch((e) => fail(e.status || 502, e.status ? e.message : 'Could not open that link. Try the full link from your browser\'s address bar')),
    'POST playlist': async (b) => {
      if (!playlistId(b.url)) fail(400, 'That is not a playlist link. It should contain "list="')
      data.playlistUrl = String(b.url).trim()
      await store.save()
      return sync()
    },
    'POST sync': () => sync(),
    // Adding a channel again changes its start date.
    'POST channels': async (b) => {
      if (!ytKey || !gemini) fail(400, 'Following a channel needs both YOUTUBE_API_KEY and GEMINI_API_KEY in .env')
      const ref = channelRef(b.url) || fail(400, 'That is not a channel link. Open the channel on YouTube and copy its address, like https://www.youtube.com/@name')
      const since = dateOnly(b.since) || fail(400, 'Choose the date to start from')
      if (since > new Date().toISOString().slice(0, 10)) fail(400, 'The start date cannot be in the future')
      const found = await findChannel(fetch, ytKey, ref).catch((e) => fail(502, e.message))
      if (!found?.uploads) fail(404, 'YouTube does not know that channel. Check the link')
      const known = Object.hasOwn(data.channels, found.id)
      const c = known ? data.channels[found.id] : (data.channels[found.id] = { addedAt: new Date().toISOString() })
      Object.assign(c, found, { since })
      if (known) forget(c.id, since)
      const added = await readChannel(c)
      if (!known && c.error) { delete data.channels[c.id]; fail(502, c.error) }
      await store.save()
      work = Promise.all([work, draftWaiting()])
      return { title: c.title, added, known, error: c.error }
    },
    'DELETE channels/:id': async (_, id) => {
      if (!Object.hasOwn(data.channels, id)) fail(404, 'No such channel')
      delete data.channels[id]
      forget(id)
      await store.save()
      return {}
    },
    'POST autopost': async (b) => {
      data.autoPost = b.on === true
      await store.save()
      if (gemini && data.autoPost) work = Promise.all([work, draftWaiting()])
      return { autoPost: data.autoPost }
    },
    'POST videos': async (b) => {
      const id = videoId(b.url) || fail(400, 'That is not a YouTube video link')
      const v = await readVideo(fetch, ytKey, id).catch((e) => fail(502, e.message))
      const old = data.videos[id]?.source
      const added = upsert(v, 'link')
      await store.save()
      if (!added && old !== 'channel') return { already: true }
      if (gemini) work = Promise.all([work, draftWaiting()])
      return { id }
    },
    'POST videos/:id/draft': async (_, id) => { await draft(video(id)); return video(id) },
    'POST videos/:id/skip': async (_, id) => {
      if (video(id).status === 'done') fail(409, 'This video is on the map. Remove it there first')
      Object.assign(video(id), { status: 'skipped', skippedWhy: '' }); await store.save(); return {}
    },
    'POST videos/:id/restore': async (_, id) => { if (video(id).status === 'skipped') Object.assign(video(id), { status: 'new', noAuto: true, skippedWhy: '' }); await store.save(); return {} },
    // One video can cover several restaurants, and one restaurant can be in several videos.
    'POST videos/:id/approve': async (b, id) => {
      const v = video(id)
      if (v.status === 'done') fail(409, 'This video is already on the map. Reload the desk')
      const review = { videoId: id, ...cleanReview(b.review) }
      let p
      if (b.placeId) {
        p = place(b.placeId)
        p.reviews = [...p.reviews.filter((r) => r.videoId !== id), review]
      } else {
        p = { id: randomUUID(), ...checkedPlace(b.place), reviews: [review] }
        data.places[p.id] = p
      }
      if (Number.isInteger(b.draftIndex)) v.drafts?.splice(b.draftIndex, 1)
      v.status = b.more || (Number.isInteger(b.draftIndex) && v.drafts?.length) ? 'new' : 'done'
      await store.save()
      return p
    },
    // Most home kitchens are not on YouTube: these are added from a visit or a trusted tip.
    'POST places': async (b) => {
      const p = { id: randomUUID(), ...checkedPlace(b), manual: true, reviews: [] }
      data.places[p.id] = p
      await store.save()
      return p
    },
    'PUT places/:id': async (b, id) => {
      const old = place(id), next = checkedPlace(b)
      // A pin that a person moved is theirs, not Google's.
      if (old.googleAt && (old.lat !== next.lat || old.lng !== next.lng)) delete old.googleAt
      Object.assign(old, next, { auto: false, approx: false })
      await store.save()
      return old
    },
    'DELETE places/:id': async (_, id) => {
      const gone = place(id)
      delete data.places[id]
      for (const { videoId: vid } of gone.reviews) {
        const used = Object.values(data.places).some((p) => p.reviews.some((r) => r.videoId === vid))
        // A person took it off, so it must not come back by itself.
        if (data.videos[vid]) data.videos[vid].noAuto = true
        if (!used && data.videos[vid]) data.videos[vid].status = 'new'
      }
      await store.save()
      return {}
    },
  }

  // ---- http ----
  async function body(req) {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new Oops(415, 'Send JSON')
    const parts = []
    let size = 0
    for await (const c of req) { if ((size += c.length) > 200000) throw new Oops(413, 'Too much data'); parts.push(c) }
    try { return JSON.parse(Buffer.concat(parts).toString() || '{}') || {} } catch { throw new Oops(400, 'Bad JSON') }
  }
  const VENDOR = { leaflet: 'leaflet/dist', thambi: '@fontsource/baloo-thambi-2', madurai: '@fontsource/hind-madurai' }
  async function file(url, noDesk) {
    let base = path.join(ROOT, 'public'), rest = url.pathname
    const m = rest.match(/^\/vendor\/(\w+)\/(.+)$/)
    if (m && Object.hasOwn(VENDOR, m[1])) { base = path.join(ROOT, 'node_modules', VENDOR[m[1]]); rest = m[2] }
    else if (rest === '/') rest = 'index.html'
    else if (rest === '/desk') rest = 'desk.html'
    else if (rest === '/journey') rest = 'journey.html'
    const full = path.join(base, path.normalize('/' + decodeURIComponent(rest)))
    if (noDesk && /^desk\./i.test(path.basename(full))) return null
    if (!full.startsWith(base + path.sep) || !TYPES[path.extname(full)]) return null
    if (!(await stat(full).catch(() => null))?.isFile()) return null
    return { type: TYPES[path.extname(full)], data: await readFile(full), vendor: Boolean(m) }
  }

  const server = http.createServer(async (req, res) => {
    const json = (status, obj, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(obj)) }
    res.setHeader('content-security-policy', env.GOOGLE_MAPS_API_KEY ? CSP_GOOGLE : CSP)
    res.setHeader('x-content-type-options', 'nosniff')
    // YouTube's player and OpenStreetMap both need to see which site is asking.
    res.setHeader('referrer-policy', 'strict-origin-when-cross-origin')
    try {
      const url = new URL(req.url, 'http://x')
      const p = url.pathname
      const noDesk = deskHidden(req)
      if (noDesk && p.startsWith('/api/desk/')) throw new Oops(404, 'Not found')
      if (p === '/healthz') return json(200, { ok: true, version: env.APP_VERSION || 'dev' })
      if (p === '/api/places' && req.method === 'GET') return json(200, { places: publicPlaces(), channels: credits() })
      if (p === '/api/route' && req.method === 'GET') {
        // Tailscale and other proxies put the visitor last in this list; the rest of it could be made up.
        const visitor = req.headers['x-forwarded-for']?.split(',').at(-1).trim() || req.socket.remoteAddress
        return json(200, await route(url.searchParams.get('from'), url.searchParams.get('to'), visitor))
      }
      // A Maps JavaScript key is public by design: it is locked to this site's address in Google Cloud.
      if (p === '/api/config' && req.method === 'GET') return json(200, env.GOOGLE_MAPS_API_KEY ? { googleMapsKey: env.GOOGLE_MAPS_API_KEY, googleMapId: env.GOOGLE_MAP_ID || '' } : {})
      if (p === '/api/desk/login' && req.method === 'POST') return json(200, {}, { 'set-cookie': login((await body(req)).password) })
      if (p.startsWith('/api/desk/')) {
        if (!signedIn(req)) throw new Oops(401, 'Sign in first')
        const [kind, id, act] = p.slice(10).split('/')
        const fn = desk[`${req.method} ${[kind, id && ':id', act].filter(Boolean).join('/')}`]
        if (!fn) throw new Oops(404, 'Not found')
        return json(200, await fn(req.method === 'GET' ? {} : await body(req), id, url))
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new Oops(405, 'Not allowed')
      const f = await file(url, noDesk)
      if (!f) throw new Oops(404, 'Not found')
      res.writeHead(200, { 'content-type': f.type, 'cache-control': f.vendor ? 'public, max-age=86400' : 'no-cache' })
      res.end(req.method === 'HEAD' ? undefined : f.data)
    } catch (e) {
      if (!e.status) log(e)
      if (!res.headersSent) json(e.status || 500, { error: e.status ? e.message : 'Something broke. Check the container log' })
      else res.end()
    }
  })
  return { server, sync, store, upkeep, idle: () => work }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await createApp()
  const port = Number(process.env.PORT || 8080)
  app.server.listen(port, () => console.log(`Suvai map on http://localhost:${port}`))
  const tick = async () => {
    await app.upkeep().catch((e) => console.log('upkeep failed:', e.message))
    if (playlistId(app.store.data.playlistUrl) || Object.keys(app.store.data.channels).length) await app.sync().then((r) => console.log('synced', r), (e) => console.log('sync failed:', e.message))
  }
  tick()
  setInterval(tick, Math.max(1, Number(process.env.SYNC_HOURS) || 3) * 3600e3)
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => app.store.save().finally(() => process.exit(0)))
}
