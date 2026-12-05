import { decodeHtml } from './decodeHtml.js'

export const extractYoutubeVideoId = (rawUrl) => {
  try {
    const urlObj = new URL(rawUrl)
    const host = urlObj.hostname.replace(/^www\./, '').toLowerCase()

    if (host === 'youtu.be') {
      const id = urlObj.pathname.split('/').filter(Boolean)[0]
      return id || null
    }

    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const vParam = urlObj.searchParams.get('v')
      if (vParam) return vParam

      const segments = urlObj.pathname.split('/').filter(Boolean)
      if (segments.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(segments[0])) {
        return segments[1]
      }
    }

    return null
  } catch {
    return null
  }
}

export const formatIsoDuration = (isoDuration = '') => {
  if (typeof isoDuration !== 'string' || !isoDuration) return ''
  const match = isoDuration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i)
  if (!match) return ''

  const hours = Number(match[1] || 0)
  const minutes = Number(match[2] || 0)
  const seconds = Number(match[3] || 0)
  if (hours === 0 && minutes === 0 && seconds === 0) return ''

  const pad = (n) => String(n).padStart(2, '0')
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`
}

export const getYouTubeVideoById = async (videoId) => {
  const url = new URL('https://www.googleapis.com/youtube/v3/videos')
  url.searchParams.set('part', 'snippet')
  url.searchParams.set('id', videoId)
  url.searchParams.set('key', process.env.YOUTUBE_API_KEY)

  const res = await fetch(url)
  const data = await res.json()
  if (data.error) throw new Error(data.error.message)

  const item = data.items?.[0]
  if (!item) return null

  return {
    videoId,
    title: decodeHtml(item.snippet.title),
    channel: decodeHtml(item.snippet.channelTitle),
    thumbnail: item.snippet.thumbnails?.medium?.url || item.snippet.thumbnails?.default?.url || '',
    url: `https://www.youtube.com/watch?v=${videoId}`,
  }
}

export const getYouTubeVideoDetails = async (videoId, { fetchImpl = fetch, timeoutMs = 8000 } = {}) => {
  if (!videoId || !process.env.YOUTUBE_API_KEY) return null

  const url = new URL('https://www.googleapis.com/youtube/v3/videos')
  url.searchParams.set('part', 'snippet,contentDetails')
  url.searchParams.set('id', videoId)
  url.searchParams.set('key', process.env.YOUTUBE_API_KEY)

  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
  const data = await res.json()
  if (data.error) throw new Error(data.error.message)

  const item = data.items?.[0]
  if (!item) return null

  return {
    videoId,
    title: decodeHtml(item.snippet?.title || ''),
    channel: decodeHtml(item.snippet?.channelTitle || ''),
    description: decodeHtml(item.snippet?.description || ''),
    videoTags: Array.isArray(item.snippet?.tags) ? item.snippet.tags.filter((t) => typeof t === 'string') : [],
    duration: formatIsoDuration(item.contentDetails?.duration || ''),
    thumbnail: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || '',
    url: `https://www.youtube.com/watch?v=${videoId}`,
  }
}

export const searchYouTube = async (query, maxResults = 5) => {
  const url = new URL('https://www.googleapis.com/youtube/v3/search')
  url.searchParams.set('part', 'snippet')
  url.searchParams.set('q', query)
  url.searchParams.set('type', 'video')
  url.searchParams.set('maxResults', String(maxResults))
  url.searchParams.set('key', process.env.YOUTUBE_API_KEY)

  const res = await fetch(url)
  const data = await res.json()
  if (data.error) throw new Error(data.error.message)

  return (data.items ?? []).map(item => ({
    videoId: item.id.videoId,
    title: decodeHtml(item.snippet.title),
    channel: decodeHtml(item.snippet.channelTitle),
    thumbnail: item.snippet.thumbnails?.medium?.url || item.snippet.thumbnails?.default?.url || '',
    url: `https://www.youtube.com/watch?v=${item.id.videoId}`,
    publishedAt: item.snippet.publishedAt || null,
  }))
}

// Common lowercase OCR artifacts from YouTube's three-dot overflow icon (⋮ / ...)
const OCR_NOISE_TOKENS = new Set([
  'oes', 'ees', 'eos', 'oee', 'oos', 'ces', 'ses', 'ese', 'eoe', 'oeo', 'oo',
])

const isOcrGlyphNoiseToken = (token) => {
  if (!token) return false
  // Lone symbol/punctuation runs (keep meaningful symbols like & or + only when attached)
  if (/^[^a-zA-Z0-9]+$/.test(token) && token !== '&') return true
  // Repeated lowercase glyph runs like "eee", "ooo", "iii", "lll"
  if (/^([a-z])\1{2,}$/.test(token)) return true
  // Known lowercase overflow-menu OCR garbles
  if (OCR_NOISE_TOKENS.has(token)) return true
  return false
}

export const cleanOcrTitle = (raw = '') => {
  if (typeof raw !== 'string') return ''

  let text = raw.replace(/\r?\n+/g, ' ').trim()

  // Strip balanced wrapping quotes only (e.g. LLM returning "\"Title\"")
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'")) ||
    (text.startsWith('`') && text.endsWith('`'))
  ) {
    text = text.slice(1, -1).trim()
  }

  // Strip leading UI/avatar/frame noise like "[ | ", "= ", "* ", "“v "
  text = text
    .replace(/^(?:["'“”‘’][a-zA-Z]\s+|[\s[\](){}|=*•·—–\-~_<>:;“”‘’"'`^\\/▷►]+)+/, '')
    .trim()

  // Remove isolated OCR symbol tokens and overflow-menu garbles while keeping real words
  const tokens = text.split(/\s+/).filter(Boolean)
  const cleanedTokens = []

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const stripped = token.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9+#?!)]+$/g, '')

    if (isOcrGlyphNoiseToken(token) || (stripped && isOcrGlyphNoiseToken(stripped))) {
      continue
    }

    cleanedTokens.push(token)
  }

  return cleanedTokens
    .join(' ')
    .replace(/\.{2,}$/, '')
    .replace(/[\s[\](){}|=*•·—–\-~_<>:;“”‘’"'`^\\/▷►]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export const cleanOcrChannel = (raw = '') => {
  if (typeof raw !== 'string') return ''

  let text = raw
    .replace(/\r?\n+/g, ' ')
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')
    .trim()

  // Strip leading UI symbols/avatars
  text = text.replace(/^[\s[\](){}|=*•·—–\-~_<>:;“”‘’"'`^\\/▷►]+/, '').trim()

  // Strip trailing play/view/age metadata accidentally attached to channel line
  text = text
    .replace(/\s*(?:D>|▷|►|>)\s*\d.*$/i, '')
    .replace(/\s+\d+(?:[.,]\d+)?\s*[kmb]?\s*views\b.*$/i, '')
    .replace(/\s+\d+\s*(?:sec|min|hr|hour|day|wk|week|mo|month|yr|year)s?\s+ago\b.*$/i, '')
    .replace(/\s+(?:D>|▷|►|>)+$/i, '')
    .replace(/[\s[\](){}|=*•·—–\-~_<>:;“”‘’"'`^\\/▷►]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  return text
}

export const extractMetadataFromOcr = (extractedText = '') => {
  if (typeof extractedText !== 'string' || !extractedText) {
    return { viewsText: '', ageText: '' }
  }

  const ageMatch = extractedText.match(
    /\b\d+\s*(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mo|mos|month|months|yr|yrs|year|years)\s+ago\b/i
  )
  const ageText = ageMatch ? ageMatch[0].trim() : ''

  const withoutAge = ageText ? extractedText.replace(ageText, ' ') : extractedText
  const viewsMatch =
    withoutAge.match(/(?:D>|▷|►|>)\s*(\d+(?:[.,]\d+)?\s*[kmb])\b/i) ||
    withoutAge.match(/\b(\d+(?:[.,]\d+)?\s*[kmb]?)\s*views\b/i) ||
    withoutAge.match(/\b(\d+(?:[.,]\d+)?\s*[kmb])\b(?!\s*ago\b)/i)

  const viewsText = viewsMatch ? viewsMatch[1].replace(/\s+/g, '').trim() : ''

  return { viewsText, ageText }
}

export const parseViewCount = (viewsText = '') => {
  if (typeof viewsText !== 'string' || !viewsText.trim()) return null

  // Remove any upload-age fragment so "13m 6 yr ago" keeps "13m" and "13 min ago" is ignored
  const cleaned = viewsText
    .replace(/\b\d+\s*(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mo|mos|month|months|yr|yrs|year|years)\s+ago\b/gi, ' ')
    .replace(/(?:D>|▷|►|>)/g, ' ')
    .trim()

  const commaIntMatch = cleaned.match(/\b(\d{1,3}(?:,\d{3})+)\b/)
  if (commaIntMatch) {
    const parsed = Number(commaIntMatch[1].replace(/,/g, ''))
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }

  const compactMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*([kmb])?\b(?!\s*ago\b)/i)
  if (!compactMatch) return null

  const base = Number(compactMatch[1])
  if (!Number.isFinite(base) || base <= 0) return null

  const unit = (compactMatch[2] || '').toLowerCase()
  const multiplier = unit === 'b' ? 1e9 : unit === 'm' ? 1e6 : unit === 'k' ? 1e3 : 1
  return Math.round(base * multiplier)
}

export const parseUploadAgeDays = (ageText = '', nowMs = Date.now()) => {
  if (typeof ageText !== 'string' || !ageText.trim()) return null

  const relMatch = ageText.match(
    /(\d+(?:\.\d+)?)\s*(sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mo|mos|month|months|yr|yrs|year|years)\b/i
  )
  if (relMatch) {
    const value = Number(relMatch[1])
    if (!Number.isFinite(value) || value < 0) return null

    const unitRaw = relMatch[2].toLowerCase()
    if (unitRaw.startsWith('sec')) return { ageDays: value / 86400, unit: 'second' }
    if (unitRaw.startsWith('min')) return { ageDays: value / 1440, unit: 'minute' }
    if (unitRaw.startsWith('h')) return { ageDays: value / 24, unit: 'hour' }
    if (unitRaw.startsWith('d')) return { ageDays: value, unit: 'day' }
    if (unitRaw.startsWith('w')) return { ageDays: value * 7, unit: 'week' }
    if (unitRaw.startsWith('mo')) return { ageDays: value * 30, unit: 'month' }
    if (unitRaw.startsWith('y')) return { ageDays: value * 365, unit: 'year' }
  }

  // Fallback for explicit calendar dates with a 4-digit year (e.g. "Oct 23, 2026")
  if (/\b(?:19|20)\d{2}\b/.test(ageText)) {
    const parsedMs = Date.parse(ageText)
    if (Number.isFinite(parsedMs)) {
      return { ageDays: Math.max(0, (nowMs - parsedMs) / 86400000), unit: 'date' }
    }
  }

  return null
}

export const buildYouTubeSearchQuery = (title = '', channel = '') => {
  const cleanTitle = cleanOcrTitle(title)
  const cleanChannel = cleanOcrChannel(channel)
  if (!cleanTitle) return ''
  return cleanChannel ? `${cleanTitle} ${cleanChannel}` : cleanTitle
}

export const enrichYouTubeCandidates = async (candidates = []) => {
  if (!Array.isArray(candidates) || candidates.length === 0) return []
  if (!process.env.YOUTUBE_API_KEY) return candidates

  const ids = [...new Set(candidates.map((c) => c.videoId).filter(Boolean))]
  if (ids.length === 0) return candidates

  try {
    const url = new URL('https://www.googleapis.com/youtube/v3/videos')
    url.searchParams.set('part', 'snippet,statistics')
    url.searchParams.set('id', ids.join(','))
    url.searchParams.set('key', process.env.YOUTUBE_API_KEY)

    const res = await fetch(url)
    const data = await res.json()
    if (data.error || !Array.isArray(data.items)) return candidates

    const byId = new Map(data.items.map((item) => [item.id, item]))

    return candidates.map((candidate) => {
      const details = byId.get(candidate.videoId)
      if (!details) return candidate

      const rawViews = Number(details.statistics?.viewCount)
      return {
        ...candidate,
        title: details.snippet?.title ? decodeHtml(details.snippet.title) : candidate.title,
        channel: details.snippet?.channelTitle ? decodeHtml(details.snippet.channelTitle) : candidate.channel,
        publishedAt: details.snippet?.publishedAt || candidate.publishedAt || null,
        viewCount: Number.isFinite(rawViews) ? rawViews : null,
      }
    })
  } catch {
    return candidates
  }
}

const normalizeForMatch = (str = '') =>
  str
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const tokenize = (str = '') => {
  const normalized = normalizeForMatch(str)
  return normalized ? normalized.split(' ') : []
}

export const scoreYouTubeCandidate = (candidate, signals = {}, index = 0, total = 1, nowMs = Date.now()) => {
  let score = 0

  // 1. Title similarity (primary signal)
  const qTitle = normalizeForMatch(signals.title || '')
  const cTitle = normalizeForMatch(candidate.title || '')
  if (qTitle && cTitle) {
    if (cTitle === qTitle) {
      score += 55
    } else {
      const qTokens = tokenize(qTitle)
      const cTokens = tokenize(cTitle)
      const qSet = new Set(qTokens)
      const cSet = new Set(cTokens)

      let overlap = 0
      for (const t of qSet) {
        if (cSet.has(t)) overlap += 1
      }

      const coverage = qSet.size > 0 ? overlap / qSet.size : 0
      const precision = cSet.size > 0 ? overlap / cSet.size : 0

      score += coverage * 30
      score += precision * 15
      if (cTitle.includes(qTitle)) score += 10
    }
  }

  const lowerTitle = (candidate.title || '').toLowerCase()
  if (lowerTitle.includes('#shorts') || lowerTitle.includes('reels')) {
    score -= 15
  }

  // 2. Channel match strength (primary signal when channel cue is available)
  const qChannel = normalizeForMatch(signals.channel || '')
  const cChannel = normalizeForMatch(candidate.channel || '')
  if (qChannel && cChannel) {
    if (cChannel === qChannel) {
      score += 40
    } else if (cChannel.includes(qChannel) || qChannel.includes(cChannel)) {
      score += 30
    } else {
      const qChanSet = new Set(tokenize(qChannel))
      const cChanSet = new Set(tokenize(cChannel))
      let chanOverlap = 0
      for (const t of qChanSet) {
        if (cChanSet.has(t)) chanOverlap += 1
      }
      if (chanOverlap > 0 && qChanSet.size > 0) {
        score += (chanOverlap / qChanSet.size) * 25
      } else {
        score -= 15
      }
    }
  }

  // 3. View count monotonicity (live views >= screenshot views with rounding tolerance)
  const expectedViews = parseViewCount(signals.viewsText || '')
  if (expectedViews && Number.isFinite(candidate.viewCount)) {
    const ratio = candidate.viewCount / expectedViews
    if (ratio >= 0.85) {
      score += 10
      if (ratio <= 5) score += 5
    } else if (ratio >= 0.5) {
      score -= 5
    } else {
      score -= 18
    }
  }

  // 4. Publish date / upload age consistency (supporting / tie-breaker signal, never a hard reject)
  const parsedAge = parseUploadAgeDays(signals.ageText || '', nowMs)
  const publishedMs = candidate.publishedAt ? Date.parse(candidate.publishedAt) : NaN
  if (parsedAge && Number.isFinite(publishedMs)) {
    const liveAgeDays = (nowMs - publishedMs) / 86400000
    if (liveAgeDays < -1) {
      score -= 12
    } else {
      const minExpectedDays = parsedAge.ageDays < 2 ? 0 : parsedAge.ageDays * 0.75
      if (liveAgeDays >= minExpectedDays) {
        score += 6
        if (liveAgeDays <= Math.max(parsedAge.ageDays * 2.5, parsedAge.ageDays + 60)) {
          score += 4
        }
      } else if (liveAgeDays >= parsedAge.ageDays * 0.4) {
        score -= 4
      } else {
        score -= 12
      }
    }
  }

  // 5. Gentle tie-breaker preserving YouTube's relevance ordering
  score += Math.max(0, total - index) * 0.5

  return Number(score.toFixed(2))
}

export const rankYouTubeCandidates = (candidates = [], signals = {}, nowMs = Date.now()) => {
  if (!Array.isArray(candidates) || candidates.length === 0) return []

  return candidates
    .map((candidate, index) => ({
      candidate,
      score: scoreYouTubeCandidate(candidate, signals, index, candidates.length, nowMs),
      index,
    }))
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .map(({ candidate }) => candidate)
}

export const findBestYouTubeMatches = async (signals = {}, maxResults = 5) => {
  const cleanTitle = cleanOcrTitle(signals.title || '')
  const cleanChannel = cleanOcrChannel(signals.channel || '')

  if (!cleanTitle) {
    return { searchQuery: '', candidates: [], bestMatch: null }
  }

  const searchQuery = buildYouTubeSearchQuery(cleanTitle, cleanChannel)
  let rawCandidates = await searchYouTube(searchQuery, maxResults)

  // Fallback to cleaned title alone if appending channel produced zero results
  if (rawCandidates.length === 0 && cleanChannel) {
    rawCandidates = await searchYouTube(cleanTitle, maxResults)
  }

  if (rawCandidates.length === 0) {
    return { searchQuery, candidates: [], bestMatch: null }
  }

  const enriched = await enrichYouTubeCandidates(rawCandidates)
  const ranked = rankYouTubeCandidates(enriched, {
    title: cleanTitle,
    channel: cleanChannel,
    viewsText: signals.viewsText || '',
    ageText: signals.ageText || '',
  })

  return {
    searchQuery,
    candidates: ranked,
    bestMatch: ranked[0] ?? null,
  }
}
