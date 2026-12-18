import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from './store.js'
import { playlistId, videoId, readPlaylist, readVideo, videosById } from './youtube.js'
import { analyse } from './analyse.js'
import { cleanDraft, cleanPlace, cleanReview } from './clean.js'
import { SAMPLE } from './sample.js'
import { guess } from './guess.js'
import { resolveMapsLink } from './gmaps.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff' }
const CSP = "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org https://i.ytimg.com; style-src 'self' 'unsafe-inline'; frame-src https://www.youtube-nocookie.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
// What Google asks a site to allow for Maps JavaScript: developers.google.com/maps/documentation/javascript/content-security-policy
const G = 'https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.ggpht.com https://*.googleusercontent.com'
const CSP_GOOGLE = `default-src 'self'; script-src 'self' ${G} 'unsafe-eval' blob:; img-src 'self' data: blob: https://i.ytimg.com https://tile.openstreetmap.org ${G}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self' ${G} data: blob:; worker-src blob:; frame-src https://www.youtube-nocookie.com https://*.google.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`

class Oops extends Error { constructor(status, message) { super(message); this.status = status } }
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())

export async function createApp({ env = process.env, fetch = globalThis.fetch, geminiWaits, dataDir = env.DATA_DIR || path.join(ROOT, 'data'), log = console.log } = {}) {
  const store = await openStore(dataDir)
  const { data } = store
  const secret = randomBytes(32) // signing in again after a restart is fine
  const ytKey = env.YOUTUBE_API_KEY || ''
  // gemini-3.7-flash was a wrong default in the first .env.example: there is no such model.
  const model = [undefined, '', 'gemini-3.7-flash'].includes(env.GEMINI_MODEL) ? 'gemini-3.8-flash' : env.GEMINI_MODEL
  const gemini = env.GEMINI_API_KEY ? { key: env.GEMINI_API_KEY, model } : null
  const dailyLimit = Number(env.GEMINI_DAILY_LIMIT || 10)
  if (env.PLAYLIST_URL && !data.playlistUrl) data.playlistUrl = env.PLAYLIST_URL

  // ---- playlist and drafts ----
  function upsert(v, source) {
    const old = data.videos[v.id]
    data.videos[v.id] = { status: 'new', drafts: null, error: '', source, ...old, ...v, gone: false, fetchedAt: new Date().toISOString() }
    if (old && source === 'playlist') data.videos[v.id].source = 'playlist'
    return !old
  }

  const busyDrafting = new Map()
  const draft = (v) => {
    if (!busyDrafting.has(v.id)) busyDrafting.set(v.id, draftOnce(v).finally(() => busyDrafting.delete(v.id)))
    return busyDrafting.get(v.id)
  }
  async function draftOnce(v) {
    if (!gemini) throw new Oops(400, 'Add GEMINI_API_KEY to .env to fill details in automatically')
    const day = new Date().toISOString().slice(0, 10)
    if (data.usage.day !== day) data.usage = { day, gemini: 0 }
    if (data.usage.gemini >= dailyLimit) throw new Oops(429, `Today's limit of ${dailyLimit} videos is used up. Raise GEMINI_DAILY_LIMIT or wait until tomorrow`)
    data.usage.gemini++
    try {
      v.drafts = (await analyse(fetch, gemini, v, geminiWaits)).map(cleanDraft)
      v.error = ''
    } catch (e) {
      v.error = e.message
      if (e.busy) data.usage.gemini-- // a busy server does not use up the day's limit
    }
    await store.save()
  }

  let running = null
  const sync = () => (running ||= doSync().finally(() => { running = null }))
  async function doSync() {
    const id = playlistId(data.playlistUrl)
    if (!id) throw new Oops(400, 'Set a playlist link first')
    let added = 0
    try {
      const { videos, complete } = await readPlaylist(fetch, ytKey, id)
      for (const v of videos) if (upsert(v, 'playlist')) added++
      if (complete) {
        const seen = new Set(videos.map((v) => v.id))
        for (const v of Object.values(data.videos)) if (v.source === 'playlist' && !seen.has(v.id)) v.gone = true
      }
      // Videos added one by one must be refreshed too: YouTube asks for that within 30 days.
      const singles = Object.values(data.videos).filter((v) => v.source === 'link').map((v) => v.id)
      if (ytKey && singles.length) {
        const found = await videosById(fetch, ytKey, singles)
        found.forEach((v) => upsert(v, 'link'))
        const ok = new Set(found.map((v) => v.id))
        singles.forEach((s) => { if (!ok.has(s)) data.videos[s].gone = true })
      }
      data.lastSync = { at: new Date().toISOString(), ok: true, added, message: '' }
    } catch (e) {
      data.lastSync = { at: new Date().toISOString(), ok: false, added, message: e.message }
      await store.save()
      throw new Oops(502, e.message)
    }
    await store.save()
    if (gemini) void draftWaiting()
    return data.lastSync
  }

  let drafting = false
  async function draftWaiting() {
    if (drafting) return
    drafting = true
    try {
      for (const v of Object.values(data.videos)) if (v.status === 'new' && !v.gone && !v.drafts && !v.error) await draft(v)
    } catch (e) { log('drafts paused:', e.message) } finally { drafting = false }
  }

  // ---- address search (OpenStreetMap). Only the review desk uses it, one request a second. ----
  const geoCache = new Map()
  let geoNext = 0
  // Indian street addresses are often missing from OpenStreetMap, so drop the most exact parts until something is found.
  // A PIN code keeps the search in the right area: "Gandhi Road" alone is in every town.
  async function geocode(q) {
    q = q.trim().slice(0, 200)
    if (q.length < 3) throw new Oops(400, 'Type at least three letters')
    const PIN = /\b(\d{3})\s?(\d{3})\b/
    const pin = q.match(PIN)?.slice(1).join('') || ''
    // "Opposite St. Martin's Hospital" is found as "St. Martin's Hospital". The PIN code and the state only get in the way.
    const parts = q.split(',').map((x) => x.replace(PIN, '').trim().replace(/^(?:opp(?:osite)?\.?|near|behind|beside|next to|nr\.?)\s+/i, '').trim())
      .filter((x) => x && !/^(?:india|tamil ?nadu|tn)$/i.test(x))
    // Most exact first: each part with each wider area after it ("Gandhi Road, West Tambaram"), then the town, then the PIN code.
    const tries = [q]
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) tries.push(`${parts[i]}, ${parts[j]}`)
    if (parts.length > 1) tries.push(parts.at(-1))
    if (pin) tries.push(pin)
    const elsewhere = (label) => pin && (label.match(/\b\d{6}\b/g) || []).some((x) => x !== pin)
    const seen = new Set()
    for (const [i, t] of tries.entries()) {
      if (seen.has(t)) continue
      if (seen.size >= 8 && t !== pin) continue
      seen.add(t)
      const out = (await geocodeOnce(t)).filter((x) => !elsewhere(x.label))
      if (out.length) return i ? out.map((x) => ({ ...x, near: true, label: `Near ${t.split(',')[0]}: ${x.label}` })) : out
    }
    return []
  }
  async function geocodeOnce(q) {
    if (geoCache.has(q)) return geoCache.get(q)
    const wait = Math.max(0, geoNext - Date.now())
    geoNext = Date.now() + wait + 1100
    await new Promise((r) => setTimeout(r, wait))
    const r = await fetch(`https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q, format: 'jsonv2', limit: 6, countrycodes: 'in', 'accept-language': 'en' })}`,
      { headers: { 'user-agent': `suvai-map/0.1 (${env.CONTACT_EMAIL || 'self-hosted'})` }, signal: AbortSignal.timeout(15000) })
    if (!r.ok) throw new Oops(502, 'Address search is not answering. Click the map to place the pin instead')
    const out = (await r.json()).map((x) => ({ label: x.display_name, lat: Number(x.lat), lng: Number(x.lon) }))
    if (geoCache.size > 500) geoCache.clear()
    geoCache.set(q, out)
    return out
  }

  // ---- what visitors see ----
  const card = (v) => ({ id: v.id, title: v.title, channel: v.channel, publishedAt: v.publishedAt })
  function publicPlaces() {
    const real = Object.values(data.places).map((p) => ({
      ...p,
      reviews: p.reviews.filter((r) => data.videos[r.videoId] && !data.videos[r.videoId].gone)
        .map((r) => ({ verdict: r.verdict, dishes: r.dishes, video: card(data.videos[r.videoId]) })),
    })).filter((p) => p.reviews.length || p.manual)
    return real.length ? real : SAMPLE
  }

  // ---- sign-in ----
  const sign = (exp) => createHmac('sha256', secret).update(String(exp)).digest('hex')
  function signedIn(req) {
    const [exp, mac] = (req.headers.cookie?.match(/(?:^|;\s*)desk=([^;]+)/)?.[1] || '').split('.')
    return Boolean(mac) && Number(exp) > Date.now() && same(mac, sign(exp))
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
    playlistUrl: data.playlistUrl, lastSync: data.lastSync, hasYouTubeKey: Boolean(ytKey), hasGemini: Boolean(gemini),
    // Without a Gemini draft, start the form from what the title and description say.
    videos: Object.values(data.videos).sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''))
      .map((v) => (v.drafts?.length || v.status !== 'new' ? v : { ...v, hint: guess(v) })),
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
    'POST videos': async (b) => {
      const id = videoId(b.url) || fail(400, 'That is not a YouTube video link')
      const v = await readVideo(fetch, ytKey, id).catch((e) => fail(502, e.message))
      if (!upsert(v, 'link')) return { already: true }
      await store.save()
      if (gemini) void draftWaiting()
      return { id }
    },
    'POST videos/:id/draft': async (_, id) => { await draft(video(id)); return video(id) },
    'POST videos/:id/skip': async (_, id) => {
      if (video(id).status === 'done') fail(409, 'This video is on the map. Remove it there first')
      video(id).status = 'skipped'; await store.save(); return {}
    },
    'POST videos/:id/restore': async (_, id) => { if (video(id).status === 'skipped') video(id).status = 'new'; await store.save(); return {} },
    // One video can cover several restaurants, and one restaurant can be in several videos.
    'POST videos/:id/approve': async (b, id) => {
      const v = video(id)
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
    'PUT places/:id': async (b, id) => { Object.assign(place(id), checkedPlace(b)); await store.save(); return place(id) },
    'DELETE places/:id': async (_, id) => {
      const gone = place(id)
      delete data.places[id]
      for (const { videoId: vid } of gone.reviews) {
        const used = Object.values(data.places).some((p) => p.reviews.some((r) => r.videoId === vid))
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
  async function file(url) {
    let base = path.join(ROOT, 'public'), rest = url.pathname
    const m = rest.match(/^\/vendor\/(\w+)\/(.+)$/)
    if (m && Object.hasOwn(VENDOR, m[1])) { base = path.join(ROOT, 'node_modules', VENDOR[m[1]]); rest = m[2] }
    else if (rest === '/') rest = 'index.html'
    else if (rest === '/desk') rest = 'desk.html'
    const full = path.join(base, path.normalize('/' + decodeURIComponent(rest)))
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
      if (p === '/healthz') return json(200, { ok: true, version: env.APP_VERSION || 'dev' })
      if (p === '/api/places' && req.method === 'GET') return json(200, { places: publicPlaces() })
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
      const f = await file(url)
      if (!f) throw new Oops(404, 'Not found')
      res.writeHead(200, { 'content-type': f.type, 'cache-control': f.vendor ? 'public, max-age=86400' : 'no-cache' })
      res.end(req.method === 'HEAD' ? undefined : f.data)
    } catch (e) {
      if (!e.status) log(e)
      if (!res.headersSent) json(e.status || 500, { error: e.status ? e.message : 'Something broke. Check the container log' })
      else res.end()
    }
  })
  return { server, sync, store }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await createApp()
  const port = Number(process.env.PORT || 8080)
  app.server.listen(port, () => console.log(`Suvai map on http://localhost:${port}`))
  const tick = () => playlistId(app.store.data.playlistUrl) && app.sync().then((r) => console.log('synced', r), (e) => console.log('sync failed:', e.message))
  tick()
  setInterval(tick, Math.max(1, Number(process.env.SYNC_HOURS) || 3) * 3600e3)
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => app.store.save().finally(() => process.exit(0)))
}
