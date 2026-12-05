import { decodeHtml } from './decodeHtml.js'

const VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{6,20}$/
const DEFAULT_TIMEOUT_MS = 10000
const MIN_TRANSCRIPT_LENGTH = 20

const WATCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
}

const isTrustedCaptionUrl = (rawUrl) => {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
    const host = parsed.hostname.toLowerCase()
    return (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'google.com' ||
      host.endsWith('.google.com')
    )
  } catch {
    return false
  }
}

export const extractJsonArrayAfterKey = (source, keyLiteral) => {
  if (typeof source !== 'string' || !source) return null
  const keyIndex = source.indexOf(keyLiteral)
  if (keyIndex === -1) return null

  const arrayStart = source.indexOf('[', keyIndex + keyLiteral.length)
  if (arrayStart === -1) return null

  let depth = 0
  let inString = false
  let escaped = false

  for (let i = arrayStart; i < source.length; i++) {
    const ch = source[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      inString = true
    } else if (ch === '[') {
      depth += 1
    } else if (ch === ']') {
      depth -= 1
      if (depth === 0) {
        try {
          const parsed = JSON.parse(source.slice(arrayStart, i + 1))
          return Array.isArray(parsed) ? parsed : null
        } catch {
          return null
        }
      }
    }
  }

  return null
}

export const selectBestCaptionTrack = (tracks = []) => {
  if (!Array.isArray(tracks) || tracks.length === 0) return null

  const validTracks = tracks.filter(
    (track) => track && typeof track.baseUrl === 'string' && isTrustedCaptionUrl(track.baseUrl)
  )
  if (validTracks.length === 0) return null

  const isEnglish = (track) => {
    const code = String(track.languageCode || '').toLowerCase()
    return code === 'en' || code.startsWith('en-') || code.startsWith('en_')
  }
  const isManual = (track) => String(track.kind || '').toLowerCase() !== 'asr'

  return (
    validTracks.find((t) => isEnglish(t) && isManual(t)) ||
    validTracks.find((t) => isEnglish(t)) ||
    validTracks.find((t) => isManual(t)) ||
    validTracks[0]
  )
}

export const normalizeTranscriptText = (text = '') =>
  decodeHtml(String(text || ''))
    .replace(/\u200B|\uFEFF/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export const parseTranscriptJson3 = (payload) => {
  if (!payload || !Array.isArray(payload.events)) return ''

  const parts = []
  for (const event of payload.events) {
    if (!Array.isArray(event?.segs)) continue
    const segmentText = event.segs
      .map((seg) => (typeof seg?.utf8 === 'string' ? seg.utf8 : ''))
      .join('')
      .trim()
    if (segmentText && segmentText !== '\n') {
      parts.push(segmentText)
    }
  }

  return normalizeTranscriptText(parts.join(' '))
}

export const parseTranscriptXml = (xml = '') => {
  if (typeof xml !== 'string' || !xml.trim()) return ''

  const parts = []
  const tagRegex = /<(?:text|p)\b[^>]*>([\s\S]*?)<\/(?:text|p)>/gi
  let match = tagRegex.exec(xml)

  while (match !== null) {
    const inner = match[1].replace(/<[^>]+>/g, ' ')
    const cleaned = normalizeTranscriptText(inner)
    if (cleaned) {
      parts.push(cleaned)
    }
    match = tagRegex.exec(xml)
  }

  return normalizeTranscriptText(parts.join(' '))
}

const fetchCaptionTracksViaInnertube = async (videoId, apiKey, fetchImpl, timeoutMs) => {
  const endpoint = `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'ANDROID',
          clientVersion: '20.10.38',
          hl: 'en',
        },
      },
      videoId,
    }),
  })

  if (!res.ok) return []
  const data = await res.json()
  return data?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []
}

export const fetchYouTubeTranscript = async (
  videoId,
  { fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) => {
  if (typeof videoId !== 'string' || !VIDEO_ID_PATTERN.test(videoId.trim())) {
    return null
  }

  const cleanId = videoId.trim()

  try {
    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(cleanId)}&hl=en`
    const watchRes = await fetchImpl(watchUrl, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: WATCH_HEADERS,
    })

    if (!watchRes.ok) return null
    const html = await watchRes.text()

    let tracks = []
    const apiKeyMatch = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/)
    if (apiKeyMatch?.[1]) {
      try {
        tracks = await fetchCaptionTracksViaInnertube(cleanId, apiKeyMatch[1], fetchImpl, timeoutMs)
      } catch {
        tracks = []
      }
    }

    if (!Array.isArray(tracks) || tracks.length === 0) {
      tracks = extractJsonArrayAfterKey(html, '"captionTracks"') || []
    }

    const bestTrack = selectBestCaptionTrack(tracks)
    if (!bestTrack) return null

    const captionUrl = new URL(bestTrack.baseUrl)
    captionUrl.searchParams.set('fmt', 'json3')

    const captionRes = await fetchImpl(captionUrl.href, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: WATCH_HEADERS,
    })

    if (!captionRes.ok) return null
    const rawCaptionBody = await captionRes.text()

    let transcript = ''
    if (rawCaptionBody.trim().startsWith('{')) {
      try {
        transcript = parseTranscriptJson3(JSON.parse(rawCaptionBody))
      } catch {
        transcript = ''
      }
    }

    if (!transcript) {
      transcript = parseTranscriptXml(rawCaptionBody)
    }

    if (transcript.length < MIN_TRANSCRIPT_LENGTH) {
      return null
    }

    return {
      transcript,
      language: bestTrack.languageCode || 'unknown',
      isAutoGenerated: String(bestTrack.kind || '').toLowerCase() === 'asr',
    }
  } catch {
    return null
  }
}
