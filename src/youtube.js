const ID = /^[\w-]{11}$/

export function playlistId(input) {
  const s = String(input || '').trim()
  if (/^(PL|UU|FL|OL)[\w-]{10,60}$/.test(s)) return s
  try {
    const u = new URL(s)
    const id = u.searchParams.get('list')
    return isYouTube(u) && /^[\w-]{12,64}$/.test(id || '') ? id : null
  } catch { return null }
}

export function videoId(input) {
  const s = String(input || '').trim()
  if (ID.test(s)) return s
  try {
    const u = new URL(s)
    if (!isYouTube(u)) return null
    const id = u.hostname.endsWith('youtu.be')
      ? u.pathname.slice(1).split('/')[0]
      : u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1]
    return ID.test(id || '') ? id : null
  } catch { return null }
}

/** What to ask YouTube for, from a channel link, an @handle or a channel ID. */
export function channelRef(input) {
  let s = String(input || '').trim()
  if (/^(www\.|m\.)?youtube\.com\//i.test(s)) s = 'https://' + s
  if (/^https?:/i.test(s)) {
    try {
      const u = new URL(s)
      if (!isYouTube(u) || u.hostname.endsWith('youtu.be')) return null
      s = decodeURIComponent(u.pathname) // handles can be in Tamil
    } catch { return null }
    const user = s.match(/^\/user\/([\w.-]{1,60})(?:\/|$)/)
    if (user) return { forUsername: user[1] }
    s = s.match(/^\/(?:channel\/(UC[\w-]{22})|(@[^/]+))(?:\/|$)/)?.slice(1).find(Boolean) || ''
  }
  if (/^UC[\w-]{22}$/.test(s)) return { id: s }
  return /^@[\p{L}\p{M}\p{N}._·-]{2,60}$/u.test(s) ? { forHandle: s } : null
}

const isYouTube = (u) => /^https?:$/.test(u.protocol) && /(^|\.)(youtube\.com|youtu\.be)$/.test(u.hostname)

const decode = (s = '') => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

// The public feed needs no key but only holds the newest 15 videos.
export function parseFeed(xml) {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const tag = (t) => decode(e.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1]).trim()
    return {
      id: tag('yt:videoId'), title: tag('title'), channel: tag('name'),
      publishedAt: tag('published'), description: tag('media:description'),
    }
  }).filter((v) => ID.test(v.id))
}

async function get(fetch, url, what) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) })
  if (!r.ok) throw Object.assign(new Error(`${what} (YouTube said ${r.status})`), { status: r.status })
  return r
}

const api = async (fetch, path, params) =>
  (await get(fetch, `https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(params)}`,
    'Could not read from YouTube. Check the link is public or unlisted, and that the API key is right')).json()

/** YouTube's length, e.g. PT1H2M3S, in seconds. */
export function duration(s) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s || '')
  return m ? (m[1] || 0) * 86400 + (m[2] || 0) * 3600 + (m[3] || 0) * 60 + Number(m[4] || 0) : 0
}

export async function videosById(fetch, key, ids) {
  const out = []
  for (let i = 0; i < ids.length; i += 50) {
    const r = await api(fetch, 'videos', { part: 'snippet,contentDetails', id: ids.slice(i, i + 50).join(','), key })
    for (const { id, snippet: s, contentDetails: c } of r.items || []) {
      const seconds = duration(c?.duration)
      out.push({ id, title: s.title, channel: s.channelTitle, channelId: s.channelId || '', live: ['live', 'upcoming'].includes(s.liveBroadcastContent), publishedAt: s.publishedAt, description: s.description || '', ...(seconds && { seconds }) })
    }
  }
  return out
}

/** @returns {{videos: object[], complete: boolean}} complete = every video in the playlist was read */
export async function readPlaylist(fetch, key, id) {
  if (!key) {
    const r = await get(fetch, `https://www.youtube.com/feeds/videos.xml?playlist_id=${id}`,
      'Could not read the playlist. Check it is public or unlisted')
    return { videos: parseFeed(await r.text()), complete: false }
  }
  const ids = []
  let pageToken = ''
  do {
    const r = await api(fetch, 'playlistItems',
      { part: 'contentDetails', playlistId: id, maxResults: 50, key, ...(pageToken && { pageToken }) })
    ids.push(...(r.items || []).map((x) => x.contentDetails.videoId))
    pageToken = r.nextPageToken
  } while (pageToken && ids.length < 5000)
  return { videos: await videosById(fetch, key, [...new Set(ids)]), complete: !pageToken }
}

const asChannel = ({ id, snippet: s, contentDetails: c }) => ({ id, title: s.title, uploads: c?.relatedPlaylists?.uploads || '' })
export async function findChannel(fetch, key, ref) {
  const r = await api(fetch, 'channels', { part: 'snippet,contentDetails', ...ref, key })
  return r.items?.[0] ? asChannel(r.items[0]) : null
}
export async function channelsById(fetch, key, ids) {
  const out = []
  for (let i = 0; i < ids.length; i += 50) {
    const r = await api(fetch, 'channels', { part: 'snippet,contentDetails', id: ids.slice(i, i + 50).join(','), maxResults: 50, key })
    out.push(...(r.items || []).map(asChannel))
  }
  return out
}

/** A channel's public videos from a day (YYYY-MM-DD) on. */
export async function readUploads(fetch, key, uploads, since) {
  const ids = []
  let pageToken = ''
  do {
    const r = await api(fetch, 'playlistItems', { part: 'contentDetails', playlistId: uploads, maxResults: 50, key, ...(pageToken && { pageToken }) })
    const page = (r.items || []).map((x) => x.contentDetails)
    const recent = page.filter((x) => !x.videoPublishedAt || x.videoPublishedAt >= since)
    ids.push(...recent.map((x) => x.videoId))
    // Newest first, so a page with only older videos means that the rest is older too.
    pageToken = page.length && !recent.length ? '' : r.nextPageToken
  } while (pageToken && ids.length < 5000)
  return (await videosById(fetch, key, [...new Set(ids)])).filter((v) => !v.live && v.publishedAt >= since)
}

export async function readVideo(fetch, key, id) {
  if (key) {
    const [v] = await videosById(fetch, key, [id])
    if (!v) throw new Error('That video is private or was deleted')
    return v
  }
  const r = await get(fetch, `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`,
    'Could not read that video. It may be private or deleted')
  const j = await r.json()
  return { id, title: j.title, channel: j.author_name, publishedAt: '', description: '' }
}
