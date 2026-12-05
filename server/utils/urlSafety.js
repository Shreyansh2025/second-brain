import dns from 'dns/promises'
import net from 'net'
import { decodeHtml } from './decodeHtml.js'

const DEFAULT_TIMEOUT_MS = 10000
const DEFAULT_MAX_REDIRECTS = 4
const DEFAULT_MAX_BYTES = 1_500_000
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (compatible; SecondBrainBot/2.0; +https://github.com/Shreyansh2025/second-brain)'

export const isPrivateIp = (ip) => {
  if (!ip) return true
  const normalized = ip.toLowerCase()

  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7)
    return net.isIP(mapped) === 4 ? isPrivateIp(mapped) : true
  }

  const version = net.isIP(normalized)
  if (version === 4) {
    const [a, b] = normalized.split('.').map(Number)
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    )
  }

  if (version === 6) {
    return (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      /^fe[89ab]/.test(normalized) ||
      normalized.startsWith('ff')
    )
  }

  return true
}

export const isSafeExternalUrl = async (rawUrl, { lookup = dns.lookup } = {}) => {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false

    const host = parsed.hostname.toLowerCase()
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false
    }

    if (net.isIP(host)) {
      return !isPrivateIp(host)
    }

    const records = await lookup(host, { all: true })
    if (!records || records.length === 0) return false

    return records.every((record) => !isPrivateIp(record.address))
  } catch {
    return false
  }
}

const isAllowedTextContentType = (contentType = '', allowedContentTypes = null) => {
  if (!contentType) return true
  const mime = contentType.split(';')[0].trim().toLowerCase()
  if (Array.isArray(allowedContentTypes) && allowedContentTypes.length > 0) {
    return allowedContentTypes.some((allowed) => mime === allowed || mime.startsWith(allowed))
  }
  return (
    mime.startsWith('text/') ||
    mime === 'application/xhtml+xml' ||
    mime === 'application/xml' ||
    mime === 'application/json'
  )
}

const readBodyWithLimit = async (res, maxBytes) => {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text()
    return text.slice(0, maxBytes)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let totalBytes = 0
  let result = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        const overflow = totalBytes - maxBytes
        const slice = value.subarray(0, Math.max(0, value.byteLength - overflow))
        result += decoder.decode(slice, { stream: false })
        await reader.cancel().catch(() => {})
        break
      }

      result += decoder.decode(value, { stream: true })
    }
    result += decoder.decode()
  } finally {
    reader.releaseLock?.()
  }

  return result
}

export const safeFetchText = async (
  rawUrl,
  {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    maxBytes = DEFAULT_MAX_BYTES,
    allowedContentTypes = null,
    headers = {},
    fetchImpl = fetch,
    urlValidator = isSafeExternalUrl,
  } = {}
) => {
  let currentUrl = rawUrl

  for (let hops = 0; hops <= maxRedirects; hops++) {
    const safe = await urlValidator(currentUrl)
    if (!safe) {
      throw new Error('Blocked unsafe or private URL')
    }

    const res = await fetchImpl(currentUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.9',
        ...headers,
      },
    })

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.('location')
      if (!location) {
        throw new Error(`Redirect response (${res.status}) missing location header`)
      }
      currentUrl = new URL(location, currentUrl).href
      continue
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching URL`)
    }

    const contentType = res.headers?.get?.('content-type') || ''
    if (!isAllowedTextContentType(contentType, allowedContentTypes)) {
      throw new Error(`Unsupported content type: ${contentType}`)
    }

    const text = await readBodyWithLimit(res, maxBytes)
    return {
      url: currentUrl,
      status: res.status,
      contentType,
      text,
    }
  }

  throw new Error('Too many redirects')
}

export const fetchSafePageTitle = async (rawUrl) => {
  const fallback = new URL(rawUrl).hostname

  try {
    const { text } = await safeFetchText(rawUrl, {
      timeoutMs: 5000,
      maxRedirects: 3,
      maxBytes: 256_000,
      allowedContentTypes: ['text/html', 'application/xhtml+xml'],
    })
    const match = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
    const decoded = match ? decodeHtml(match[1]).replace(/\s+/g, ' ').trim() : ''
    return decoded || fallback
  } catch {
    return fallback
  }
}
