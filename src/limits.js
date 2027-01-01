// Keeps every Gemini request inside Google's limits: requests a minute (RPM), input tokens a minute (TPM), requests a day (RPD) for each
// model, and hours of YouTube video a day. Google counts per project and starts a new day at midnight Pacific time.
// Free tier numbers, from aistudio.google.com/rate-limit on 2027-01-01. Google's public page does not list them for these models.
const FLASH = { rpm: 5, tpm: 250000, rpd: 20 }
const LITE = { rpm: 15, tpm: 250000, rpd: 500 }
const FREE = { 'gemini-3.5-flash-lite': LITE, 'gemini-3.1-flash-lite': LITE }
const VIDEO_HOURS = 8

const MINUTE = 61000 // a second more than Google's, for the time a request travels
const SAFE = 0.9 // tokens are estimated, so part of the minute's allowance is left alone
const FRAME = 75, AUDIO = 32 // tokens for a picture (with its timestamp) and for a second of sound
const TEXT = 4000 // the question, title and description that go with a video
const MIN_FPS = 0.2 // one picture in 5 seconds; with fewer, signboards are missed
export const UNKNOWN_LENGTH = 1200 // seconds assumed when YouTube did not say: without YOUTUBE_API_KEY

const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const inPacific = (t) => Object.fromEntries(pacific.formatToParts(t).map((p) => [p.type, p.value]))
export function googleDay(t) { const p = inPacific(t); return `${p.year}-${p.month}-${p.day}` }
/** When Google's next day starts. */
export function nextReset(t) {
  const p = inPacific(t)
  let at = t - (t % 1000) + (86400 - p.hour * 3600 - p.minute * 60 - p.second) * 1000
  // The clocks change on two days a year, which makes those an hour longer or shorter.
  if (googleDay(at) === googleDay(t)) at += 3600e3
  else if (googleDay(at - 3600e3) !== googleDay(t)) at -= 3600e3
  return at
}

const number = (s) => (s === undefined || String(s).trim() === '' || !(Number(s) >= 0) ? undefined : Number(s))

/**
 * usage: an object that is saved with the app's data, so a restart does not forget what was asked today.
 * video: the models that watch videos. GEMINI_RPM, GEMINI_TPM, GEMINI_RPD and GEMINI_VIDEO_HOURS replace the free limits for these.
 */
export function makeQuota({ usage = {}, env = {}, video = [], save = async () => {}, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const own = { rpm: number(env.GEMINI_RPM) || undefined, tpm: number(env.GEMINI_TPM) || undefined, rpd: number(env.GEMINI_RPD) }
  const limits = (m) => {
    const free = FREE[m] || FLASH
    return video.includes(m) ? { rpm: own.rpm ?? free.rpm, tpm: own.tpm ?? free.tpm, rpd: own.rpd ?? free.rpd } : free
  }
  const maxSeconds = (number(env.GEMINI_VIDEO_HOURS) ?? VIDEO_HOURS) * 3600 || Infinity // 0: no limit

  function today() {
    const day = googleDay(now())
    if (usage.day !== day) Object.assign(usage, { day, gemini: 0, seconds: 0, models: {} })
    usage.seconds ||= 0; usage.models ||= {}
    usage.recent ||= {} // not emptied with the day: the last minute still counts after midnight
    return usage
  }
  const model = (m) => (today().models[m] ||= { asked: 0, out: false })
  const left = (m) => (model(m).out ? 0 : Math.max(0, limits(m).rpd - model(m).asked))

  /** How long until one more request with this many tokens fits in the last minute. */
  function gap(m, tokens) {
    const t = now(), { rpm, tpm } = limits(m)
    const recent = today().recent[m] = (usage.recent[m] || []).filter((x) => x.at > t - MINUTE && x.at <= t)
    const order = [...recent].sort((a, b) => a.at - b.at)
    let sum = order.reduce((n, x) => n + x.tokens, 0), ms = 0
    while (order.length && (order.length >= rpm || sum + tokens > tpm * SAFE)) {
      const x = order.shift()
      sum -= x.tokens; ms = x.at + MINUTE - t
    }
    return ms
  }

  return {
    today, left,
    requestsLeft: () => video.reduce((n, m) => n + left(m), 0),
    requestsADay: () => video.reduce((n, m) => n + limits(m).rpd, 0),
    secondsLeft: () => Math.max(0, maxSeconds - today().seconds),
    maxSeconds,

    /** Waits for its turn in the minute and counts the request. @returns null when the day's limit is used up */
    async take(m, tokens, seconds = 0) {
      for (;;) {
        if (!left(m) || seconds > maxSeconds - usage.seconds) return null
        const ms = gap(m, tokens)
        if (!ms) break
        await wait(ms)
      }
      const turn = { at: now(), tokens }
      usage.recent[m].push(turn); model(m).asked++; usage.seconds += seconds
      await save()
      return turn
    },
    /** Google may count a long request when it ends, so it holds its place in the minute from then. */
    done(turn, tokens) { turn.at = now(); if (tokens) turn.tokens = tokens },
    /** Corrects the day's video time, e.g. for a video that Google did not watch after all. */
    addSeconds(n) { today(); usage.seconds = Math.max(0, usage.seconds + n) },
    /** Google says that the day is used up, which wins over our own count: other apps may share the project. */
    usedUp(m) { model(m).out = true },

    /**
     * Long videos are watched with fewer pictures a second, so that one fits in a minute's tokens.
     * @returns {{tokens: number, fps?: number} | null} null when even that is too much
     */
    plan(seconds) {
      const room = Math.min(...video.map((m) => limits(m).tpm)) * SAFE - TEXT
      if (seconds > maxSeconds) return null
      if (seconds * (FRAME + AUDIO) <= room) return { tokens: TEXT + seconds * (FRAME + AUDIO) }
      const fps = Math.floor(((room / seconds - AUDIO) / FRAME) * 100) / 100
      return fps >= MIN_FPS ? { fps, tokens: Math.ceil(TEXT + seconds * (fps * FRAME + AUDIO)) } : null
    },
  }
}
