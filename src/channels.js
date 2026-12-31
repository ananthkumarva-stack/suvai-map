// Channels that the person follows from the desk. Their videos join the same queue as the playlist, behind it.
import { unfit } from './autopost.js'

// Of the day's videos, this many are kept for the playlist and for videos added one by one.
export const reserved = (dailyLimit) => Math.min(10, Math.floor(dailyLimit / 5))
export const SORT_BATCH = 40
// A video that Google turned away on this many different days (say, one that is too long) stops going first.
const PATIENCE = 3

export const fromChannel = (v) => v.source === 'channel' && !v.noAuto // noAuto: a person has already decided about it

/** What to watch first: 0 chosen by the person, 1 likely, 2 not looked at yet, 3 unsure, 4 keeps being turned away. */
export function rank(v) {
  if ((v.waitDays || 0) >= PATIENCE) return 4
  if (!fromChannel(v)) return 0
  return v.fit === 'yes' ? 1 : v.fit ? 3 : 2
}
const before = (a, b) => rank(a) - rank(b) || (a.waits || 0) - (b.waits || 0) || (rank(a) ? (b.publishedAt || '').localeCompare(a.publishedAt || '') : 0)
export function nextUp(videos, tried) {
  let best
  for (const v of videos) if (v.status === 'new' && !v.gone && !tried.has(v.id) && (!best || before(v, best) < 0)) best = v
  return best
}

/** Why a watched channel video needs nobody's time, or ''. A person did not pick these one by one, so clear misses leave the desk. */
export function clearMiss(v) {
  if (!fromChannel(v) || v.status !== 'new' || !v.drafts) return ''
  if (!v.drafts.length) return 'No eatery found in the video'
  return v.drafts.every(unfit) ? 'Looks like a commercial restaurant, not a small homely eatery' : ''
}

export const dateOnly = (s) => (/^\d{4}-\d\d-\d\d$/.test(s || '') && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s) ? s : null)
