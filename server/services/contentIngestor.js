import pLimit from 'p-limit'
import Resource from '../models/Resource.js'
import { askGroq } from '../utils/groq.js'
import { decodeHtml } from '../utils/decodeHtml.js'
import { emitToUser } from '../utils/socket.js'
import { safeFetchText } from '../utils/urlSafety.js'
import { extractYoutubeVideoId, getYouTubeVideoDetails } from '../utils/youtube.js'
import { fetchYouTubeTranscript } from '../utils/youtubeTranscript.js'
import { enqueueSemanticIndexing } from './semanticIndexer.js'

export const MAX_STORED_TRANSCRIPT_CHARS = 24000
export const MAX_SYNTHESIS_INPUT_CHARS = 10000
export const MIN_NOTE_INGEST_CHARS = 160

const ingestionLimit = pLimit(2)
const inFlightResourceIds = new Set()

const hasHttpUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false
  try {
    const parsed = new URL(rawUrl.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export const resolveYouTubeVideoId = (resource = {}) => {
  if (typeof resource?.videoId === 'string' && resource.videoId.trim()) {
    return resource.videoId.trim()
  }
  if (typeof resource?.url === 'string' && resource.url.trim()) {
    return extractYoutubeVideoId(resource.url.trim())
  }
  return null
}

export const shouldIngestResource = (resource = {}) => {
  if (!resource) return false

  if (resolveYouTubeVideoId(resource)) {
    return true
  }

  if (resource.type === 'link' && hasHttpUrl(resource.url)) {
    return true
  }

  if (resource.type === 'note') {
    const noteText = (resource.body || resource.extractedText || '').trim()
    return noteText.length >= MIN_NOTE_INGEST_CHARS
  }

  return false
}

const extractMetaContent = (html, key) => {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const patterns = [
    new RegExp(
      `<meta\\b[^>]*\\b(?:name|property)=["']${escapedKey}["'][^>]*\\bcontent=["']([^"']*)["'][^>]*>`,
      'i'
    ),
    new RegExp(
      `<meta\\b[^>]*\\bcontent=["']([^"']*)["'][^>]*\\b(?:name|property)=["']${escapedKey}["'][^>]*>`,
      'i'
    ),
  ]

  for (const pattern of patterns) {
    const match = html.match(pattern)
    if (match?.[1]) {
      return decodeHtml(match[1]).replace(/\s+/g, ' ').trim()
    }
  }
  return ''
}

const extractJsonLdArticle = (html) => {
  const scripts = html.matchAll(
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  )
  let bestBody = ''
  let headline = ''
  let description = ''

  const visitNode = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(visitNode)
      return
    }
    if (Array.isArray(node['@graph'])) {
      node['@graph'].forEach(visitNode)
    }

    if (typeof node.headline === 'string' && node.headline.trim().length > headline.length) {
      headline = decodeHtml(node.headline).trim()
    }
    if (typeof node.description === 'string' && node.description.trim().length > description.length) {
      description = decodeHtml(node.description).trim()
    }
    if (typeof node.articleBody === 'string' && node.articleBody.trim().length > bestBody.length) {
      bestBody = decodeHtml(node.articleBody).trim()
    }
  }

  for (const match of scripts) {
    const raw = (match[1] || '').trim()
    if (!raw) continue
    try {
      visitNode(JSON.parse(raw))
    } catch {
      continue
    }
  }

  return { headline, description, articleBody: bestBody }
}

const htmlFragmentToReadableText = (fragment = '') => {
  if (!fragment) return ''

  const cleaned = fragment
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|template|nav|footer|aside|form|button)\b[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|main|h[1-6]|li|tr|blockquote|pre|figcaption)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')

  const decoded = decodeHtml(cleaned)
  const rawLines = decoded
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const dedupedLines = []
  let prev = ''
  for (const line of rawLines) {
    if (line === prev) continue
    // Drop lone punctuation or tiny chrome fragments unless they look like headings/numbers
    if (line.length < 3 && !/[a-zA-Z0-9]/.test(line)) continue
    dedupedLines.push(line)
    prev = line
  }

  return dedupedLines.join('\n').trim()
}

export const extractReadableArticle = (html = '', url = '') => {
  if (typeof html !== 'string' || !html.trim()) {
    return { title: '', description: '', author: '', siteName: '', text: '' }
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const rawTitle = titleMatch ? decodeHtml(titleMatch[1]).replace(/\s+/g, ' ').trim() : ''
  const ogTitle = extractMetaContent(html, 'og:title')
  const description =
    extractMetaContent(html, 'description') || extractMetaContent(html, 'og:description')
  const author = extractMetaContent(html, 'author') || extractMetaContent(html, 'article:author')
  const siteName = extractMetaContent(html, 'og:site_name')
  const jsonLd = extractJsonLdArticle(html)

  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)

  const articleText = articleMatch ? htmlFragmentToReadableText(articleMatch[1]) : ''
  const mainText = mainMatch ? htmlFragmentToReadableText(mainMatch[1]) : ''
  const bodyText = htmlFragmentToReadableText(bodyMatch ? bodyMatch[1] : html)

  let primaryText = ''
  if (jsonLd.articleBody.length >= 250 && jsonLd.articleBody.length >= articleText.length) {
    primaryText = jsonLd.articleBody
  } else if (articleText.length >= 250) {
    primaryText = articleText
  } else if (mainText.length >= 250) {
    primaryText = mainText
  } else {
    primaryText = [articleText, mainText, bodyText].sort((a, b) => b.length - a.length)[0] || ''
  }

  const resolvedTitle = ogTitle || jsonLd.headline || rawTitle
  const resolvedDescription = description || jsonLd.description

  if (primaryText.length < 140) {
    const combined = [resolvedTitle, resolvedDescription, primaryText]
      .filter(Boolean)
      .join('\n\n')
      .trim()
    primaryText = combined
  }

  let fallbackSiteName = siteName
  if (!fallbackSiteName && url) {
    try {
      fallbackSiteName = new URL(url).hostname
    } catch {
      fallbackSiteName = ''
    }
  }

  return {
    title: resolvedTitle,
    description: resolvedDescription,
    author,
    siteName: fallbackSiteName,
    text: primaryText.trim(),
  }
}

export const buildSynthesisExcerpt = (text = '', maxChars = MAX_SYNTHESIS_INPUT_CHARS) => {
  const normalized = String(text || '').trim()
  if (normalized.length <= maxChars) return normalized

  const headSize = Math.floor(maxChars * 0.65)
  const midSize = Math.floor(maxChars * 0.15)
  const tailSize = Math.max(0, maxChars - headSize - midSize - 24)

  const midStart = Math.max(headSize, Math.floor((normalized.length - midSize) / 2))
  const head = normalized.slice(0, headSize).trim()
  const mid = normalized.slice(midStart, midStart + midSize).trim()
  const tail = tailSize > 0 ? normalized.slice(normalized.length - tailSize).trim() : ''

  return [head, mid, tail].filter(Boolean).join('\n\n[...]\n\n')
}

export const parseSynthesisResponse = (rawText = '') => {
  const cleaned = String(rawText || '')
    .replace(/```json|```/gi, '')
    .trim()

  const jsonMatch = cleaned.match(/\{[\s\S]*\}/)
  if (!jsonMatch) {
    throw new Error('AI synthesis response did not contain JSON')
  }

  const parsed = JSON.parse(jsonMatch[0])
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI synthesis JSON must be an object')
  }

  let rawSummary = parsed.summary
  if (typeof rawSummary === 'string') {
    rawSummary = rawSummary.split(/\r?\n/)
  }
  if (!Array.isArray(rawSummary)) {
    throw new Error('AI synthesis response missing summary array')
  }

  const summary = rawSummary
    .filter((item) => typeof item === 'string')
    .map((item) =>
      item
        .trim()
        .replace(/^(?:[-*•–—]+|\d+[.)])\s+/, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((item) => item.length >= 6)
    .slice(0, 3)

  if (summary.length === 0) {
    throw new Error('AI synthesis returned an empty summary')
  }

  const rawEntities = Array.isArray(parsed.keyEntities)
    ? parsed.keyEntities
    : Array.isArray(parsed.entities)
      ? parsed.entities
      : []

  const seenEntities = new Set()
  const keyEntities = []
  for (const item of rawEntities) {
    if (typeof item !== 'string') continue
    const cleanEntity = item
      .trim()
      .replace(/^#+/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!cleanEntity || cleanEntity.length < 2 || cleanEntity.length > 60) continue

    const key = cleanEntity.toLowerCase()
    if (seenEntities.has(key)) continue
    seenEntities.add(key)
    keyEntities.push(cleanEntity)
    if (keyEntities.length >= 8) break
  }

  return { summary, keyEntities }
}

const capTranscript = (text = '') => {
  const trimmed = String(text || '').trim()
  if (trimmed.length <= MAX_STORED_TRANSCRIPT_CHARS) return trimmed
  return trimmed.slice(0, MAX_STORED_TRANSCRIPT_CHARS).trim()
}

export const extractContentForResource = async (
  resource,
  {
    fetchYouTubeTranscriptImpl = fetchYouTubeTranscript,
    getYouTubeVideoDetailsImpl = getYouTubeVideoDetails,
    safeFetchTextImpl = safeFetchText,
  } = {}
) => {
  const videoId = resolveYouTubeVideoId(resource)

  // 1. YouTube video path (captions primary, YouTube Data API metadata graceful fallback)
  if (videoId) {
    const [captionResult, detailsResult] = await Promise.all([
      fetchYouTubeTranscriptImpl(videoId).catch(() => null),
      getYouTubeVideoDetailsImpl(videoId).catch(() => null),
    ])

    const transcript = captionResult?.transcript ? capTranscript(captionResult.transcript) : ''
    const extraUpdates = {}
    if (!resource.videoId) extraUpdates.videoId = videoId
    if (!resource.duration && detailsResult?.duration) extraUpdates.duration = detailsResult.duration
    if (!resource.channel && detailsResult?.channel) extraUpdates.channel = detailsResult.channel

    if (transcript) {
      const metadataHeader = [
        `Video Title: ${detailsResult?.title || resource.title || ''}`,
        detailsResult?.channel || resource.channel
          ? `Channel: ${detailsResult?.channel || resource.channel}`
          : '',
        detailsResult?.description ? `Description: ${detailsResult.description.slice(0, 800)}` : '',
      ]
        .filter(Boolean)
        .join('\n')

      return {
        transcript,
        sourceKind: 'youtube-transcript',
        sourceText: `${metadataHeader}\n\nTranscript:\n${transcript}`.trim(),
        extraUpdates,
      }
    }

    // Graceful fallback when captions are unavailable or blocked
    const fallbackParts = [
      `Video Title: ${detailsResult?.title || resource.title || ''}`,
      detailsResult?.channel || resource.channel
        ? `Channel: ${detailsResult?.channel || resource.channel}`
        : '',
      detailsResult?.description ? `Video Description:\n${detailsResult.description}` : '',
      detailsResult?.videoTags?.length
        ? `Video Topics: ${detailsResult.videoTags.slice(0, 15).join(', ')}`
        : '',
      resource.extractedText ? `Screenshot OCR Context:\n${resource.extractedText}` : '',
      resource.tags?.length ? `User Tags: ${resource.tags.join(', ')}` : '',
    ].filter(Boolean)

    const fallbackText = fallbackParts.join('\n\n').trim()
    if (fallbackText.length < 15) {
      throw new Error('No captions or metadata available for YouTube video')
    }

    return {
      transcript: '',
      sourceKind: 'youtube-metadata-fallback',
      sourceText: fallbackText,
      extraUpdates,
    }
  }

  // 2. Web link / article path (SSRF-safe fetch + clean readable text extraction)
  if (resource.type === 'link' && hasHttpUrl(resource.url)) {
    const response = await safeFetchTextImpl(resource.url, {
      timeoutMs: 10000,
      maxRedirects: 4,
      maxBytes: 1_500_000,
      allowedContentTypes: ['text/html', 'application/xhtml+xml', 'text/plain', 'text/markdown'],
    })

    const isPlainText =
      response.contentType.toLowerCase().includes('text/plain') ||
      response.contentType.toLowerCase().includes('text/markdown')

    let readableText = ''
    let articleMeta = { title: '', description: '', author: '', siteName: '' }

    if (isPlainText) {
      readableText = response.text.replace(/\r\n/g, '\n').trim()
    } else {
      const extracted = extractReadableArticle(response.text, response.url)
      readableText = extracted.text
      articleMeta = extracted
    }

    if (readableText.length < 40) {
      throw new Error('No readable article text found at URL')
    }

    const storedText = capTranscript(readableText)
    const header = [
      `Page Title: ${articleMeta.title || resource.title || ''}`,
      articleMeta.author ? `Author: ${articleMeta.author}` : '',
      articleMeta.siteName || resource.siteName
        ? `Source: ${articleMeta.siteName || resource.siteName}`
        : '',
      articleMeta.description ? `Meta Description: ${articleMeta.description}` : '',
    ]
      .filter(Boolean)
      .join('\n')

    return {
      transcript: storedText,
      sourceKind: 'web-article',
      sourceText: `${header}\n\nArticle Content:\n${storedText}`.trim(),
      extraUpdates: {},
    }
  }

  // 3. Substantive note path
  if (resource.type === 'note') {
    const noteText = (resource.body || resource.extractedText || '').trim()
    if (noteText.length < MIN_NOTE_INGEST_CHARS) {
      throw new Error('Note is too short to require AI synthesis')
    }
    return {
      transcript: '',
      sourceKind: 'note',
      sourceText: `Note Title: ${resource.title || ''}\n\nContent:\n${noteText}`,
      extraUpdates: {},
    }
  }

  throw new Error(`Unsupported resource type for ingestion: ${resource.type}`)
}

export const synthesizeContent = async (
  { type, title, sourceKind, sourceText },
  { askGroqImpl = askGroq } = {}
) => {
  const excerpt = buildSynthesisExcerpt(sourceText, MAX_SYNTHESIS_INPUT_CHARS)
  const fallbackNotice =
    sourceKind === 'youtube-metadata-fallback'
      ? 'Note: Video captions were unavailable; synthesize strictly from the provided title, channel, and video description without inventing unstated specifics.'
      : ''

  const prompt = `Analyze the following saved ${type || 'resource'} and extract structured knowledge for a personal knowledge base.

${fallbackNotice}

Requirements:
1. "summary": Produce EXACTLY 3 concise, high-signal bullet strings (no leading hyphens, bullets, or numbering; each 10-25 words) capturing the core ideas, takeaways, or value of this content. Stay strictly grounded in the provided text.
2. "keyEntities": Produce 3 to 8 short canonical names (1-4 words each) of the most important people, tools, technologies, frameworks, books, organizations, or key concepts mentioned.

Return ONLY valid JSON with no markdown fences or extra commentary:
{"summary": ["Bullet 1", "Bullet 2", "Bullet 3"], "keyEntities": ["Entity 1", "Entity 2", "Entity 3"]}

Title: ${title || 'Untitled'}

Content:
${excerpt}`

  const rawResponse = await askGroqImpl(prompt, { temperature: 0.2 })
  return parseSynthesisResponse(rawResponse)
}

export const ingestResource = async (resourceId, options = {}) => {
  const {
    onComplete,
    deps = {},
  } = options

  const ResourceModel = deps.Resource || Resource
  const emit = deps.emitToUser || emitToUser
  const enqueueIndexing =
    deps.enqueueSemanticIndexing !== undefined
      ? deps.enqueueSemanticIndexing
      : deps.Resource
        ? null
        : enqueueSemanticIndexing

  if (!resourceId) return null

  try {
    const resource = await ResourceModel.findById(resourceId)
    if (!resource) {
      return null
    }

    if (!shouldIngestResource(resource)) {
      if (resource.ingestionStatus !== 'ready') {
        const updated = await ResourceModel.findByIdAndUpdate(
          resourceId,
          { $set: { ingestionStatus: 'ready' } },
          { returnDocument: 'after' }
        )
        if (updated) {
          emit(updated.userId, 'resource:updated', updated)
          enqueueIndexing?.(resourceId)
          await Promise.resolve(onComplete?.(updated, null)).catch(() => {})
        }
        return updated
      }
      enqueueIndexing?.(resourceId)
      return resource
    }

    const extracted = await extractContentForResource(resource, {
      fetchYouTubeTranscriptImpl: deps.fetchYouTubeTranscript,
      getYouTubeVideoDetailsImpl: deps.getYouTubeVideoDetails,
      safeFetchTextImpl: deps.safeFetchText,
    })

    const { summary, keyEntities } = await synthesizeContent(
      {
        type: resource.type,
        title: resource.title,
        sourceKind: extracted.sourceKind,
        sourceText: extracted.sourceText,
      },
      { askGroqImpl: deps.askGroq }
    )

    const updatePayload = {
      ...extracted.extraUpdates,
      summary,
      transcript: extracted.transcript,
      keyEntities,
      ingestionStatus: 'ready',
      ...(enqueueIndexing ? { embeddingStatus: 'pending' } : {}),
    }

    const updated = await ResourceModel.findByIdAndUpdate(
      resourceId,
      { $set: updatePayload },
      { returnDocument: 'after' }
    )

    if (!updated) {
      return null
    }

    emit(updated.userId, 'resource:updated', updated)
    enqueueIndexing?.(resourceId)
    await Promise.resolve(onComplete?.(updated, null)).catch(() => {})
    return updated
  } catch (error) {
    console.error(`Content ingestion failed for resource ${resourceId}:`, error.message)

    try {
      const failed = await ResourceModel.findByIdAndUpdate(
        resourceId,
        {
          $set: {
            ingestionStatus: 'failed',
            ...(enqueueIndexing ? { embeddingStatus: 'pending' } : {}),
          },
        },
        { returnDocument: 'after' }
      )
      if (failed) {
        emit(failed.userId, 'resource:updated', failed)
        enqueueIndexing?.(resourceId)
        await Promise.resolve(onComplete?.(failed, error)).catch(() => {})
      }
      return failed
    } catch (updateErr) {
      console.error(`Failed to mark resource ${resourceId} as failed:`, updateErr.message)
      await Promise.resolve(onComplete?.(null, error)).catch(() => {})
      return null
    }
  }
}

export const enqueueContentIngestion = (resourceOrId, options = {}) => {
  const resourceId =
    typeof resourceOrId === 'string'
      ? resourceOrId
      : resourceOrId?._id?.toString?.() || ''

  if (!resourceId) return false
  if (inFlightResourceIds.has(resourceId)) return false

  inFlightResourceIds.add(resourceId)

  setImmediate(() => {
    ingestionLimit(() => ingestResource(resourceId, options))
      .catch((err) => {
        console.error(`Unexpected ingestion queue error for ${resourceId}:`, err.message)
      })
      .finally(() => {
        inFlightResourceIds.delete(resourceId)
      })
  })

  return true
}
