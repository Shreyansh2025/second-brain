import pLimit from 'p-limit'
import mongoose from 'mongoose'
import Resource from '../models/Resource.js'
import { emitToUser } from '../utils/socket.js'

export const DEFAULT_CHUNK_SIZE = 900
export const DEFAULT_CHUNK_OVERLAP = 180
export const MAX_CHUNKS_PER_RESOURCE = 28
export const DEFAULT_GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001'
export const DEFAULT_OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small'
export const DEFAULT_EMBEDDING_DIMENSIONS = 768
export const DEFAULT_SEMANTIC_MIN_SCORE = 0.63
export const DEFAULT_RELATED_MIN_VECTOR_SIMILARITY = 0.68
export const DEFAULT_RELATED_MIN_FALLBACK_SIMILARITY = 0.28

const indexingLimit = pLimit(2)
const inFlightSemanticIds = new Set()
const recentUserBackfillTimestamps = new Map()
const queryEmbeddingCache = new Map()

const QUERY_CACHE_MAX = 100
const QUERY_CACHE_TTL_MS = 10 * 60 * 1000
const AUTO_BACKFILL_COOLDOWN_MS = 60 * 1000

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how',
  'in', ' into', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'their',
  'this', 'to', 'was', 'what', 'when', 'where', 'which', 'who', 'why', 'with',
])

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const normalizeChunkWhitespace = (raw = '') =>
  String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

const findCleanBreakIndex = (text, start, maxEnd) => {
  const minBreak = start + Math.floor((maxEnd - start) * 0.6)
  const slice = text.slice(start, maxEnd)

  const paragraphIdx = slice.lastIndexOf('\n\n')
  if (paragraphIdx !== -1 && start + paragraphIdx >= minBreak) {
    return start + paragraphIdx
  }

  const lineIdx = slice.lastIndexOf('\n')
  if (lineIdx !== -1 && start + lineIdx >= minBreak) {
    return start + lineIdx
  }

  for (let i = maxEnd - 1; i >= minBreak; i -= 1) {
    const ch = text[i]
    const next = text[i + 1] || ' '
    if ((ch === '.' || ch === '!' || ch === '?') && /\s/.test(next)) {
      return i + 1
    }
  }

  for (let i = maxEnd - 1; i >= minBreak; i -= 1) {
    const ch = text[i]
    const next = text[i + 1] || ' '
    if ((ch === ';' || ch === ':' || ch === ',') && /\s/.test(next)) {
      return i + 1
    }
  }

  const spaceIdx = text.lastIndexOf(' ', maxEnd)
  if (spaceIdx > minBreak) {
    return spaceIdx
  }

  return maxEnd
}

const advanceToWordStart = (text, index, limitIndex) => {
  let cursor = index
  if (cursor <= 0 || cursor >= limitIndex) return Math.max(0, cursor)

  // If we landed inside a word, move forward to the next whitespace boundary
  if (/\S/.test(text[cursor]) && /\S/.test(text[cursor - 1])) {
    const nextSpace = text.indexOf(' ', cursor)
    const nextNewline = text.indexOf('\n', cursor)
    const candidates = [nextSpace, nextNewline].filter((pos) => pos !== -1 && pos < limitIndex)
    if (candidates.length > 0) {
      cursor = Math.min(...candidates) + 1
    }
  }

  while (cursor < limitIndex && /\s/.test(text[cursor])) {
    cursor += 1
  }

  return cursor
}

export const splitTextIntoOverlappingChunks = (
  rawText = '',
  {
    chunkSize = DEFAULT_CHUNK_SIZE,
    chunkOverlap = DEFAULT_CHUNK_OVERLAP,
    maxChunks = MAX_CHUNKS_PER_RESOURCE,
  } = {}
) => {
  const normalized = normalizeChunkWhitespace(rawText)
  if (!normalized) return []

  const safeSize = Math.max(120, Number(chunkSize) || DEFAULT_CHUNK_SIZE)
  const safeOverlap = Math.max(0, Math.min(Math.floor(safeSize * 0.45), Number(chunkOverlap) ?? DEFAULT_CHUNK_OVERLAP))
  const safeMaxChunks = Math.max(1, Number(maxChunks) || MAX_CHUNKS_PER_RESOURCE)

  if (normalized.length <= safeSize) {
    return [{ text: normalized, startChar: 0, endChar: normalized.length }]
  }

  const chunks = []
  let start = 0

  while (start < normalized.length && chunks.length < safeMaxChunks) {
    while (start < normalized.length && /\s/.test(normalized[start])) {
      start += 1
    }
    if (start >= normalized.length) break

    if (normalized.length - start <= safeSize) {
      const tail = normalized.slice(start).trim()
      if (tail) {
        chunks.push({
          text: tail,
          startChar: start,
          endChar: normalized.length,
        })
      }
      break
    }

    const maxEnd = Math.min(normalized.length, start + safeSize)
    const end = findCleanBreakIndex(normalized, start, maxEnd)
    const piece = normalized.slice(start, end).trim()

    if (piece) {
      chunks.push({
        text: piece,
        startChar: start,
        endChar: end,
      })
    }

    if (end >= normalized.length) break

    const rawNextStart = Math.max(start + 1, end - safeOverlap)
    const snappedNextStart = advanceToWordStart(normalized, rawNextStart, end)
    start = snappedNextStart > start ? snappedNextStart : end
  }

  return chunks
}

const normalizeStringArray = (value) =>
  Array.isArray(value)
    ? value
        .filter((item) => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    : []

export const buildResourceChunks = (
  resource = {},
  {
    chunkSize = DEFAULT_CHUNK_SIZE,
    chunkOverlap = DEFAULT_CHUNK_OVERLAP,
    maxChunks = MAX_CHUNKS_PER_RESOURCE,
  } = {}
) => {
  if (!resource || typeof resource !== 'object') return []

  const title = String(resource.title || '').trim()
  const description = String(resource.description || '').trim()
  const channel = String(resource.channel || '').trim()
  const siteName = String(resource.siteName || '').trim()
  const tags = normalizeStringArray(resource.tags)
  const keyEntities = normalizeStringArray(resource.keyEntities)
  const summary = normalizeStringArray(resource.summary)
  const transcript = normalizeChunkWhitespace(resource.transcript || '')
  const body = normalizeChunkWhitespace(resource.body || '')
  const extractedText = normalizeChunkWhitespace(resource.extractedText || '')

  const overviewLines = []
  if (title) overviewLines.push(title)
  const sourceAttribution = [channel, siteName].filter(Boolean).join(' — ')
  if (sourceAttribution) overviewLines.push(sourceAttribution)
  if (description) overviewLines.push(description)
  if (summary.length > 0) {
    overviewLines.push(summary.join(' '))
  }
  const topicSignals = [...new Set([...keyEntities, ...tags])]
  if (topicSignals.length > 0) {
    overviewLines.push(topicSignals.join(', '))
  }

  const rawChunks = []
  const seenNormalized = new Set()

  const pushUniqueChunks = (source, pieces) => {
    for (const piece of pieces) {
      if (rawChunks.length >= maxChunks) break
      const text = String(piece.text || '').trim()
      if (!text) continue
      const fingerprint = text.toLowerCase().replace(/\s+/g, ' ')
      if (seenNormalized.has(fingerprint)) continue
      seenNormalized.add(fingerprint)
      rawChunks.push({
        chunkIndex: rawChunks.length,
        source,
        text,
        startChar: piece.startChar ?? 0,
        endChar: piece.endChar ?? text.length,
      })
    }
  }

  const overviewText = overviewLines.join('\n').trim()
  if (overviewText) {
    pushUniqueChunks(
      'overview',
      splitTextIntoOverlappingChunks(overviewText, {
        chunkSize: Math.max(chunkSize, 1100),
        chunkOverlap,
        maxChunks: 3,
      })
    )
  }

  const contentSources = []
  if (transcript) {
    contentSources.push({ source: 'transcript', text: transcript })
  }
  if (body && body.toLowerCase() !== transcript.toLowerCase()) {
    contentSources.push({ source: 'body', text: body })
  }
  if (
    extractedText &&
    extractedText.toLowerCase() !== body.toLowerCase() &&
    extractedText.toLowerCase() !== transcript.toLowerCase()
  ) {
    contentSources.push({ source: 'ocr', text: extractedText })
  }

  for (const entry of contentSources) {
    if (rawChunks.length >= maxChunks) break
    const remainingBudget = maxChunks - rawChunks.length
    const splitPieces = splitTextIntoOverlappingChunks(entry.text, {
      chunkSize,
      chunkOverlap,
      maxChunks: remainingBudget,
    })
    pushUniqueChunks(entry.source, splitPieces)
  }

  return rawChunks.map((chunk, idx) => ({
    ...chunk,
    chunkIndex: idx,
  }))
}

export const l2Normalize = (vector = []) => {
  if (!Array.isArray(vector) || vector.length === 0) return []

  let sumSq = 0
  for (let i = 0; i < vector.length; i += 1) {
    const val = Number(vector[i])
    if (!Number.isFinite(val)) return []
    sumSq += val * val
  }

  if (sumSq <= 0) return []
  const norm = Math.sqrt(sumSq)
  return vector.map((val) => Number((Number(val) / norm).toFixed(7)))
}

export const cosineSimilarity = (vecA = [], vecB = []) => {
  if (!Array.isArray(vecA) || !Array.isArray(vecB)) return 0
  if (vecA.length === 0 || vecA.length !== vecB.length) return 0

  let dot = 0
  let normA = 0
  let normB = 0

  for (let i = 0; i < vecA.length; i += 1) {
    const a = Number(vecA[i])
    const b = Number(vecB[i])
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
    dot += a * b
    normA += a * a
    normB += b * b
  }

  if (normA <= 0 || normB <= 0) return 0
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB))
  if (!Number.isFinite(sim)) return 0
  return Math.max(-1, Math.min(1, sim))
}

export const computeDocumentEmbedding = (chunks = []) => {
  if (!Array.isArray(chunks) || chunks.length === 0) return []

  const valid = chunks.filter(
    (chunk) => Array.isArray(chunk?.embedding) && chunk.embedding.length > 0
  )
  if (valid.length === 0) return []

  const dim = valid[0].embedding.length
  const sum = new Array(dim).fill(0)
  let totalWeight = 0

  for (const chunk of valid) {
    if (chunk.embedding.length !== dim) continue
    const weight = chunk.source === 'overview' ? 1.6 : 1.0
    for (let i = 0; i < dim; i += 1) {
      sum[i] += Number(chunk.embedding[i]) * weight
    }
    totalWeight += weight
  }

  if (totalWeight <= 0) return []
  return l2Normalize(sum.map((val) => val / totalWeight))
}

export const getEmbeddingProviderConfig = (env = process.env) => {
  const explicitProvider = String(env.EMBEDDING_PROVIDER || '').trim().toLowerCase()
  const rawDim = Number(env.EMBEDDING_DIMENSIONS)
  const dimensions =
    Number.isFinite(rawDim) && rawDim > 0
      ? Math.floor(rawDim)
      : DEFAULT_EMBEDDING_DIMENSIONS

  if (explicitProvider === 'none' || explicitProvider === 'disabled') {
    return { enabled: false, provider: 'none', model: '', apiKey: '', dimensions: 0 }
  }

  const geminiKey = String(env.GEMINI_API_KEY || '').trim()
  const openaiKey = String(env.EMBEDDING_API_KEY || env.OPENAI_API_KEY || '').trim()

  if (explicitProvider === 'gemini' || (!explicitProvider && geminiKey)) {
    if (!geminiKey) {
      return { enabled: false, provider: 'gemini', model: '', apiKey: '', dimensions: 0 }
    }
    return {
      enabled: true,
      provider: 'gemini',
      model: String(env.EMBEDDING_MODEL || DEFAULT_GEMINI_EMBEDDING_MODEL).trim(),
      apiKey: geminiKey,
      dimensions,
      baseUrl: String(
        env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta'
      )
        .trim()
        .replace(/\/+$/, ''),
    }
  }

  if (explicitProvider === 'openai' || (!explicitProvider && openaiKey)) {
    if (!openaiKey) {
      return { enabled: false, provider: 'openai', model: '', apiKey: '', dimensions: 0 }
    }
    return {
      enabled: true,
      provider: 'openai',
      model: String(env.EMBEDDING_MODEL || DEFAULT_OPENAI_EMBEDDING_MODEL).trim(),
      apiKey: openaiKey,
      dimensions,
      baseUrl: String(env.EMBEDDING_BASE_URL || 'https://api.openai.com/v1')
        .trim()
        .replace(/\/+$/, ''),
    }
  }

  return { enabled: false, provider: 'none', model: '', apiKey: '', dimensions: 0 }
}

const requestWithSingleRetry = async (doFetch, { retryDelayMs = 1200 } = {}) => {
  let response = await doFetch()
  if ((response.status === 429 || response.status >= 500) && retryDelayMs >= 0) {
    if (retryDelayMs > 0) {
      await sleep(retryDelayMs)
    }
    response = await doFetch()
  }
  return response
}

export const embedTexts = async (
  texts = [],
  {
    title = '',
    taskType = 'RETRIEVAL_DOCUMENT',
    env = process.env,
    fetchImpl = fetch,
    retryDelayMs = 1200,
    timeoutMs = 15000,
  } = {}
) => {
  const cleanTexts = Array.isArray(texts)
    ? texts.map((t) => String(t || '').trim()).filter(Boolean)
    : []

  if (cleanTexts.length === 0) {
    return { ok: true, vectors: [], model: '', dimensions: 0 }
  }

  const config = getEmbeddingProviderConfig(env)
  if (!config.enabled || !config.apiKey) {
    return {
      ok: false,
      reason: 'unconfigured',
      error: 'No embedding API key configured',
      vectors: [],
      model: '',
      dimensions: 0,
    }
  }

  try {
    if (config.provider === 'gemini') {
      const modelResource = config.model.startsWith('models/')
        ? config.model
        : `models/${config.model}`
      const endpoint = `${config.baseUrl}/${modelResource}:batchEmbedContents`

      const requests = cleanTexts.map((text) => {
        const reqItem = {
          model: modelResource,
          content: { parts: [{ text }] },
          taskType,
          outputDimensionality: config.dimensions,
        }
        if (taskType === 'RETRIEVAL_DOCUMENT' && title) {
          reqItem.title = String(title).slice(0, 200)
        }
        return reqItem
      })

      const response = await requestWithSingleRetry(
        () =>
          fetchImpl(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': config.apiKey,
            },
            body: JSON.stringify({ requests }),
            signal: AbortSignal.timeout(timeoutMs),
          }),
        { retryDelayMs }
      )

      if (!response.ok) {
        const reason = response.status === 429 ? 'rate_limited' : 'provider_error'
        return {
          ok: false,
          reason,
          error: `Gemini embedding HTTP ${response.status}`,
          vectors: [],
          model: '',
          dimensions: 0,
        }
      }

      const payload = await response.json()
      const rawEmbeddings = Array.isArray(payload?.embeddings) ? payload.embeddings : []
      if (rawEmbeddings.length !== cleanTexts.length) {
        return {
          ok: false,
          reason: 'provider_error',
          error: 'Embedding count mismatch from Gemini API',
          vectors: [],
          model: '',
          dimensions: 0,
        }
      }

      const vectors = rawEmbeddings.map((entry) => l2Normalize(entry?.values || []))
      if (vectors.some((vec) => vec.length === 0)) {
        return {
          ok: false,
          reason: 'provider_error',
          error: 'Invalid empty vector returned by Gemini API',
          vectors: [],
          model: '',
          dimensions: 0,
        }
      }

      const canonicalModel = config.model.replace(/^models\//, '')
      return {
        ok: true,
        vectors,
        model: canonicalModel,
        dimensions: vectors[0].length,
      }
    }

    // OpenAI-compatible embeddings provider
    const endpoint = `${config.baseUrl}/embeddings`
    const input = cleanTexts.map((text) =>
      taskType === 'RETRIEVAL_DOCUMENT' && title ? `${title}\n\n${text}` : text
    )

    const bodyPayload = {
      model: config.model,
      input,
    }
    if (config.model.startsWith('text-embedding-3')) {
      bodyPayload.dimensions = config.dimensions
    }

    const response = await requestWithSingleRetry(
      () =>
        fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.apiKey}`,
          },
          body: JSON.stringify(bodyPayload),
          signal: AbortSignal.timeout(timeoutMs),
        }),
      { retryDelayMs }
    )

    if (!response.ok) {
      const reason = response.status === 429 ? 'rate_limited' : 'provider_error'
      return {
        ok: false,
        reason,
        error: `Embedding API HTTP ${response.status}`,
        vectors: [],
        model: '',
        dimensions: 0,
      }
    }

    const payload = await response.json()
    const rows = Array.isArray(payload?.data) ? payload.data : []
    if (rows.length !== cleanTexts.length) {
      return {
        ok: false,
        reason: 'provider_error',
        error: 'Embedding count mismatch from OpenAI-compatible API',
        vectors: [],
        model: '',
        dimensions: 0,
      }
    }

    const sorted = [...rows].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    const vectors = sorted.map((row) => l2Normalize(row?.embedding || []))
    if (vectors.some((vec) => vec.length === 0)) {
      return {
        ok: false,
        reason: 'provider_error',
        error: 'Invalid empty vector returned by embedding API',
        vectors: [],
        model: '',
        dimensions: 0,
      }
    }

    return {
      ok: true,
      vectors,
      model: config.model,
      dimensions: vectors[0].length,
    }
  } catch (error) {
    return {
      ok: false,
      reason: 'provider_error',
      error: error?.message || 'Embedding request failed',
      vectors: [],
      model: '',
      dimensions: 0,
    }
  }
}

export const embedQuery = async (query = '', options = {}) => {
  const cleanQuery = String(query || '').trim()
  if (!cleanQuery) {
    return { ok: false, reason: 'empty_query', vector: [], model: '' }
  }

  const config = getEmbeddingProviderConfig(options.env || process.env)
  if (!config.enabled) {
    return { ok: false, reason: 'unconfigured', vector: [], model: '' }
  }

  const useCache = !options.fetchImpl && !options.disableCache
  const cacheKey = `${config.provider}:${config.model}:${config.dimensions}:${cleanQuery.toLowerCase()}`

  if (useCache) {
    const cached = queryEmbeddingCache.get(cacheKey)
    if (cached && Date.now() - cached.createdAt < QUERY_CACHE_TTL_MS) {
      return { ok: true, vector: cached.vector, model: cached.model, cached: true }
    }
  }

  const result = await embedTexts([cleanQuery], {
    ...options,
    taskType: 'RETRIEVAL_QUERY',
  })

  if (!result.ok || !result.vectors[0]?.length) {
    return {
      ok: false,
      reason: result.reason || 'provider_error',
      error: result.error,
      vector: [],
      model: '',
    }
  }

  if (useCache) {
    if (queryEmbeddingCache.size >= QUERY_CACHE_MAX) {
      const oldestKey = queryEmbeddingCache.keys().next().value
      if (oldestKey) queryEmbeddingCache.delete(oldestKey)
    }
    queryEmbeddingCache.set(cacheKey, {
      vector: result.vectors[0],
      model: result.model,
      createdAt: Date.now(),
    })
  }

  return {
    ok: true,
    vector: result.vectors[0],
    model: result.model,
  }
}

export const tokenizeMeaningfulTerms = (text = '') => {
  const matches = String(text || '')
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9+#.-]{1,35}/g)
  if (!matches) return []
  return matches.filter((token) => token.length >= 2 && !STOPWORDS.has(token))
}

const isCompatibleEmbeddingModel = (modelA = '', modelB = '') => {
  if (!modelA || !modelB) return true
  return modelA.replace(/^models\//, '') === modelB.replace(/^models\//, '')
}

export const computeSemanticResourceScore = (queryVector = [], resource = {}, queryModel = '') => {
  if (!Array.isArray(queryVector) || queryVector.length === 0 || !resource) {
    return { score: 0, matchedChunkText: '' }
  }

  if (
    queryModel &&
    resource.embeddingModel &&
    !isCompatibleEmbeddingModel(queryModel, resource.embeddingModel)
  ) {
    return { score: 0, matchedChunkText: '' }
  }

  const docSim = Array.isArray(resource.embedding)
    ? Math.max(0, cosineSimilarity(queryVector, resource.embedding))
    : 0

  const chunkScores = []
  let bestChunkSim = 0
  let matchedChunkText = ''

  if (Array.isArray(resource.chunks)) {
    for (const chunk of resource.chunks) {
      if (!Array.isArray(chunk?.embedding) || chunk.embedding.length !== queryVector.length) {
        continue
      }
      const sim = Math.max(0, cosineSimilarity(queryVector, chunk.embedding))
      chunkScores.push(sim)
      if (sim > bestChunkSim) {
        bestChunkSim = sim
        matchedChunkText = chunk.text || ''
      }
    }
  }

  chunkScores.sort((a, b) => b - a)
  const combinedChunkSim =
    chunkScores.length >= 2
      ? chunkScores[0] * 0.88 + chunkScores[1] * 0.12
      : bestChunkSim

  const score = Math.max(docSim, combinedChunkSim)
  return { score, matchedChunkText }
}

export const computeLexicalResourceScore = (rawQuery = '', resource = {}) => {
  const query = String(rawQuery || '').trim().toLowerCase()
  if (!query || !resource) {
    return { score: 0, hasExactHit: false, tokenCoverage: 0 }
  }

  const title = String(resource.title || '').toLowerCase()
  const description = String(resource.description || '').toLowerCase()
  const channel = String(resource.channel || '').toLowerCase()
  const siteName = String(resource.siteName || '').toLowerCase()
  const body = String(resource.body || '').toLowerCase()
  const extractedText = String(resource.extractedText || '').toLowerCase()
  const transcript = String(resource.transcript || '').toLowerCase()
  const tags = normalizeStringArray(resource.tags).map((t) => t.toLowerCase())
  const entities = normalizeStringArray(resource.keyEntities).map((e) => e.toLowerCase())
  const primaryTopic = String(resource.primaryTopic || '').toLowerCase()
  const summaryText = normalizeStringArray(resource.summary).join(' ').toLowerCase()

  let score = 0
  let hasExactHit = false

  if (title === query) {
    score = Math.max(score, 0.96)
    hasExactHit = true
  } else if (title.includes(query)) {
    score = Math.max(score, 0.82)
    hasExactHit = true
  }

  if (primaryTopic && (primaryTopic === query || primaryTopic.includes(query))) {
    score = Math.max(score, primaryTopic === query ? 0.86 : 0.75)
    hasExactHit = true
  }

  if (entities.some((e) => e === query)) {
    score = Math.max(score, 0.88)
    hasExactHit = true
  } else if (entities.some((e) => e.includes(query))) {
    score = Math.max(score, 0.74)
    hasExactHit = true
  }

  if (tags.some((t) => t === query)) {
    score = Math.max(score, 0.84)
    hasExactHit = true
  } else if (tags.some((t) => t.includes(query))) {
    score = Math.max(score, 0.68)
    hasExactHit = true
  }

  if (summaryText.includes(query)) {
    score = Math.max(score, 0.72)
    hasExactHit = true
  }

  if (channel.includes(query) || siteName.includes(query)) {
    score = Math.max(score, 0.64)
    hasExactHit = true
  }

  if (description.includes(query) || body.includes(query) || extractedText.includes(query)) {
    score = Math.max(score, 0.62)
    hasExactHit = true
  }

  if (transcript.includes(query)) {
    score = Math.max(score, 0.56)
    hasExactHit = true
  }

  const queryTokens = tokenizeMeaningfulTerms(query)
  let tokenCoverage = 0

  if (queryTokens.length >= 2) {
    const combinedCorpus = [
      title,
      entities.join(' '),
      tags.join(' '),
      summaryText,
      channel,
      siteName,
      description,
      body,
      extractedText,
      transcript,
    ].join(' ')

    let matchedCount = 0
    let titleOrEntityMatches = 0

    for (const token of queryTokens) {
      if (combinedCorpus.includes(token)) {
        matchedCount += 1
        if (title.includes(token) || entities.some((e) => e.includes(token)) || tags.some((t) => t.includes(token))) {
          titleOrEntityMatches += 1
        }
      }
    }

    tokenCoverage = matchedCount / queryTokens.length
    if (tokenCoverage >= 0.66) {
      const tokenScore = 0.42 + tokenCoverage * 0.28 + Math.min(0.14, titleOrEntityMatches * 0.05)
      score = Math.max(score, Math.min(0.84, tokenScore))
    }
  }

  return {
    score: Number(score.toFixed(4)),
    hasExactHit,
    tokenCoverage,
  }
}

const stripVectorsToClientObject = (resource) => {
  const plain =
    typeof resource?.toJSON === 'function'
      ? resource.toJSON()
      : { ...resource }
  delete plain.chunks
  delete plain.embedding
  return plain
}

export const rankResourcesHybrid = (
  resources = [],
  query = '',
  {
    queryVector = null,
    queryModel = '',
    semanticMinScore = Number(process.env.SEMANTIC_MIN_SCORE) || DEFAULT_SEMANTIC_MIN_SCORE,
  } = {}
) => {
  const trimmedQuery = String(query || '').trim()
  if (!trimmedQuery) {
    return resources.map(stripVectorsToClientObject)
  }

  const hasQueryVector = Array.isArray(queryVector) && queryVector.length > 0
  const scored = []

  for (const resource of resources) {
    const lexical = computeLexicalResourceScore(trimmedQuery, resource)
    const semantic = hasQueryVector
      ? computeSemanticResourceScore(queryVector, resource, queryModel)
      : { score: 0, matchedChunkText: '' }

    const hasLexicalMatch = lexical.hasExactHit || lexical.tokenCoverage >= 0.66
    const hasSemanticMatch = hasQueryVector && semantic.score >= semanticMinScore

    if (!hasLexicalMatch && !hasSemanticMatch) {
      continue
    }

    let hybridScore = 0
    let matchType = 'keyword'

    if (hasSemanticMatch && hasLexicalMatch) {
      hybridScore = Math.min(1, semantic.score * 0.56 + lexical.score * 0.44 + 0.08)
      matchType = 'hybrid'
    } else if (hasSemanticMatch) {
      hybridScore = semantic.score * 0.88
      matchType = 'semantic'
    } else if (hasQueryVector && semantic.score > 0) {
      hybridScore = lexical.score * 0.78 + semantic.score * 0.22
      matchType = 'keyword'
    } else {
      hybridScore = lexical.score
      matchType = 'keyword'
    }

    const clientDoc = stripVectorsToClientObject(resource)
    clientDoc.searchMeta = {
      score: Number(hybridScore.toFixed(4)),
      semanticScore: Number(semantic.score.toFixed(4)),
      lexicalScore: Number(lexical.score.toFixed(4)),
      matchType,
    }

    scored.push({
      doc: clientDoc,
      hybridScore,
      createdAtMs: clientDoc.createdAt ? new Date(clientDoc.createdAt).getTime() : 0,
    })
  }

  scored.sort((a, b) => {
    if (Math.abs(b.hybridScore - a.hybridScore) > 0.005) {
      return b.hybridScore - a.hybridScore
    }
    return b.createdAtMs - a.createdAtMs
  })

  return scored.map((entry) => entry.doc)
}

const computeSetJaccard = (itemsA = [], itemsB = []) => {
  if (itemsA.length === 0 || itemsB.length === 0) return 0
  const setA = new Set(itemsA.map((s) => s.toLowerCase()))
  const setB = new Set(itemsB.map((s) => s.toLowerCase()))
  let intersection = 0
  for (const item of setA) {
    if (setB.has(item)) intersection += 1
  }
  if (intersection === 0) return 0
  const union = setA.size + setB.size - intersection
  return union > 0 ? intersection / union : 0
}

const computeResourcePairVectorSimilarity = (target, candidate) => {
  if (!target || !candidate) return 0
  if (
    target.embeddingModel &&
    candidate.embeddingModel &&
    !isCompatibleEmbeddingModel(target.embeddingModel, candidate.embeddingModel)
  ) {
    return 0
  }

  let best = 0

  if (
    Array.isArray(target.embedding) &&
    Array.isArray(candidate.embedding) &&
    target.embedding.length > 0 &&
    target.embedding.length === candidate.embedding.length
  ) {
    best = Math.max(best, cosineSimilarity(target.embedding, candidate.embedding))
  }

  const targetChunks = Array.isArray(target.chunks)
    ? target.chunks.filter((c) => Array.isArray(c?.embedding) && c.embedding.length > 0).slice(0, 8)
    : []
  const candidateChunks = Array.isArray(candidate.chunks)
    ? candidate.chunks.filter((c) => Array.isArray(c?.embedding) && c.embedding.length > 0).slice(0, 8)
    : []

  if (targetChunks.length > 0 && candidateChunks.length > 0) {
    let maxChunkPair = 0
    for (const tc of targetChunks) {
      for (const cc of candidateChunks) {
        if (tc.embedding.length !== cc.embedding.length) continue
        const sim = cosineSimilarity(tc.embedding, cc.embedding)
        if (sim > maxChunkPair) maxChunkPair = sim
      }
    }
    // Blend document-level vector with strongest passage alignment
    best = best > 0 ? best * 0.65 + maxChunkPair * 0.35 : maxChunkPair
  }

  return Math.max(0, best)
}

const extractCoreTokens = (resource) => {
  const parts = [
    resource?.title || '',
    normalizeStringArray(resource?.keyEntities).join(' '),
    normalizeStringArray(resource?.tags).join(' '),
    normalizeStringArray(resource?.summary).join(' '),
    resource?.description || '',
    (resource?.body || '').slice(0, 600),
  ]
  return tokenizeMeaningfulTerms(parts.join(' '))
}

export const computeRelatedResources = (
  targetResource,
  candidateResources = [],
  {
    limit = 4,
    minVectorSimilarity = DEFAULT_RELATED_MIN_VECTOR_SIMILARITY,
    minFallbackSimilarity = DEFAULT_RELATED_MIN_FALLBACK_SIMILARITY,
  } = {}
) => {
  if (!targetResource || !Array.isArray(candidateResources) || candidateResources.length === 0) {
    return []
  }

  const targetId = String(targetResource._id || '')
  const targetUserId = targetResource.userId ? String(targetResource.userId) : ''
  const targetEntities = normalizeStringArray(targetResource.keyEntities)
  const targetTags = normalizeStringArray(targetResource.tags)
  const targetTokens = extractCoreTokens(targetResource)

  const matches = []

  for (const candidate of candidateResources) {
    if (!candidate) continue
    const candidateId = String(candidate._id || '')
    if (!candidateId || candidateId === targetId) continue

    const candidateUserId = candidate.userId ? String(candidate.userId) : ''
    if (targetUserId && candidateUserId && targetUserId !== candidateUserId) {
      continue
    }

    const entityOverlap = computeSetJaccard(
      targetEntities,
      normalizeStringArray(candidate.keyEntities)
    )
    const tagOverlap = computeSetJaccard(
      targetTags,
      normalizeStringArray(candidate.tags)
    )

    const vectorSim = computeResourcePairVectorSimilarity(targetResource, candidate)

    if (vectorSim > 0) {
      const passesVector =
        vectorSim >= minVectorSimilarity ||
        (vectorSim >= minVectorSimilarity - 0.05 && (entityOverlap > 0 || tagOverlap >= 0.34))

      if (!passesVector) continue

      const similarity = Math.min(
        0.99,
        vectorSim + entityOverlap * 0.06 + tagOverlap * 0.04
      )

      matches.push({
        resourceId: candidate._id,
        similarity: Number(similarity.toFixed(3)),
        matchType: 'semantic',
      })
      continue
    }

    // Safe lexical/entity fallback when vector embeddings are unavailable or pending
    const tokenOverlap = computeSetJaccard(targetTokens, extractCoreTokens(candidate))
    const fallbackSim = Math.min(
      0.92,
      entityOverlap * 0.45 + tagOverlap * 0.25 + tokenOverlap * 0.45
    )

    if (fallbackSim >= minFallbackSimilarity) {
      matches.push({
        resourceId: candidate._id,
        similarity: Number(fallbackSim.toFixed(3)),
        matchType: 'lexical',
      })
    }
  }

  matches.sort((a, b) => b.similarity - a.similarity)
  return matches.slice(0, Math.max(1, limit))
}

const defaultEnqueueConceptSynthesis = (id) => {
  import('./conceptSynthesizer.js')
    .then((mod) => mod.enqueueConceptSynthesisForResource(id))
    .catch((err) => {
      console.error(`Concept synthesis trigger error for ${id}:`, err.message)
    })
}

export const indexResource = async (resourceId, options = {}) => {
  const { deps = {}, onComplete } = options
  const ResourceModel = deps.Resource || Resource
  const emit = deps.emitToUser || emitToUser
  const embedTextsImpl = deps.embedTexts || embedTexts
  const enqueueConcept =
    deps.enqueueConceptSynthesis !== undefined
      ? deps.enqueueConceptSynthesis
      : deps.Resource
        ? null
        : defaultEnqueueConceptSynthesis

  if (!resourceId) return null

  try {
    const query = ResourceModel.findById(resourceId)
    const resource =
      typeof query?.select === 'function'
        ? await query.select('+chunks +embedding')
        : await query

    if (!resource) {
      return null
    }

    const rawChunks = buildResourceChunks(resource)
    if (rawChunks.length === 0) {
      const emptyUpdated = await ResourceModel.findByIdAndUpdate(
        resourceId,
        {
          $set: {
            chunks: [],
            embedding: [],
            chunkCount: 0,
            embeddingStatus: 'ready',
            indexedAt: new Date(),
          },
        },
        { returnDocument: 'after' }
      )
      if (emptyUpdated) {
        emit(emptyUpdated.userId, 'resource:updated', emptyUpdated)
      }
      await Promise.resolve(onComplete?.(emptyUpdated, null)).catch(() => {})
      return emptyUpdated
    }

    const embedResult = await embedTextsImpl(
      rawChunks.map((chunk) => chunk.text),
      {
        title: resource.title || '',
        taskType: 'RETRIEVAL_DOCUMENT',
        env: deps.env || process.env,
        fetchImpl: deps.fetchImpl,
        retryDelayMs: deps.retryDelayMs,
      }
    )

    const storedChunks = rawChunks.map((chunk, idx) => ({
      ...chunk,
      embedding: embedResult.ok ? embedResult.vectors[idx] || [] : [],
    }))

    const docEmbedding = embedResult.ok ? computeDocumentEmbedding(storedChunks) : []
    const nextStatus = embedResult.ok ? 'ready' : 'failed'
    const nextModel = embedResult.ok ? embedResult.model : resource.embeddingModel || ''

    if (!embedResult.ok && embedResult.reason !== 'unconfigured') {
      console.warn(
        `Semantic embedding fallback for resource ${resourceId} (${embedResult.reason}): ${embedResult.error || 'unavailable'}`
      )
    }

    // Load user's other resources to compute Connected Ideas
    let candidates = []
    if (typeof ResourceModel.find === 'function') {
      const peerQuery = ResourceModel.find({
        userId: resource.userId,
        _id: { $ne: resource._id },
      })
      candidates =
        typeof peerQuery?.select === 'function'
          ? await peerQuery.select('+chunks +embedding').limit(150)
          : await peerQuery
    }

    const virtualSelf = {
      ...(typeof resource.toObject === 'function' ? resource.toObject() : resource),
      chunks: storedChunks,
      embedding: docEmbedding,
      embeddingModel: embedResult.ok ? embedResult.model : '',
    }

    const relatedMatches = computeRelatedResources(virtualSelf, candidates, { limit: 4 })
    const relatedResources = relatedMatches.map(({ resourceId: rid, similarity }) => ({
      resourceId: rid,
      similarity,
    }))

    const updated = await ResourceModel.findByIdAndUpdate(
      resourceId,
      {
        $set: {
          chunks: storedChunks,
          embedding: docEmbedding,
          chunkCount: storedChunks.length,
          embeddingModel: nextModel,
          embeddingStatus: nextStatus,
          indexedAt: new Date(),
          relatedResources,
        },
      },
      { returnDocument: 'after' }
    )

    if (!updated) return null

    // Reciprocally refresh relatedResources on top connected peers so links stay bidirectional
    if (relatedMatches.length > 0 && typeof ResourceModel.findByIdAndUpdate === 'function') {
      const candidatePool = [virtualSelf, ...candidates]
      for (const match of relatedMatches.slice(0, 4)) {
        const peer = candidates.find((c) => String(c._id) === String(match.resourceId))
        if (!peer) continue
        const peerRelated = computeRelatedResources(peer, candidatePool, { limit: 4 }).map(
          ({ resourceId: rid, similarity }) => ({ resourceId: rid, similarity })
        )
        const updatedPeer = await ResourceModel.findByIdAndUpdate(
          peer._id,
          { $set: { relatedResources: peerRelated } },
          { returnDocument: 'after' }
        ).catch(() => null)
        if (updatedPeer) {
          emit(updatedPeer.userId, 'resource:updated', updatedPeer)
        }
      }
    }

    emit(updated.userId, 'resource:updated', updated)
    enqueueConcept?.(resourceId)
    await Promise.resolve(onComplete?.(updated, null)).catch(() => {})
    return updated
  } catch (error) {
    console.error(`Semantic indexing error for resource ${resourceId}:`, error.message)
    try {
      const failed = await ResourceModel.findByIdAndUpdate(
        resourceId,
        { $set: { embeddingStatus: 'failed' } },
        { returnDocument: 'after' }
      )
      if (failed) {
        emit(failed.userId, 'resource:updated', failed)
        enqueueConcept?.(resourceId)
      }
      await Promise.resolve(onComplete?.(failed, error)).catch(() => {})
      return failed
    } catch {
      await Promise.resolve(onComplete?.(null, error)).catch(() => {})
      return null
    }
  }
}

export const enqueueSemanticIndexing = (resourceOrId, options = {}) => {
  const resourceId =
    typeof resourceOrId === 'string'
      ? resourceOrId
      : resourceOrId?._id?.toString?.() || ''

  if (!resourceId) return false
  if (inFlightSemanticIds.has(resourceId)) return false

  inFlightSemanticIds.add(resourceId)

  setImmediate(() => {
    indexingLimit(() => indexResource(resourceId, options))
      .catch((err) => {
        console.error(`Unexpected semantic queue error for ${resourceId}:`, err.message)
      })
      .finally(() => {
        inFlightSemanticIds.delete(resourceId)
      })
  })

  return true
}

export const backfillUserEmbeddings = async (
  userId,
  {
    force = false,
    limit = 25,
    ResourceModel = Resource,
    emit = emitToUser,
    enqueueImpl = enqueueSemanticIndexing,
  } = {}
) => {
  if (!userId) return { queued: 0, ids: [] }

  const filter = {
    userId,
    ingestionStatus: { $ne: 'pending' },
  }

  if (!force) {
    filter.$or = [
      { embeddingStatus: { $in: ['idle', 'failed'] } },
      { embeddingStatus: { $exists: false } },
      { chunkCount: { $lte: 0 } },
    ]
  }

  const docs = await ResourceModel.find(filter)
    .sort({ createdAt: -1 })
    .limit(Math.max(1, Math.min(100, Number(limit) || 25)))
    .select('_id userId')

  if (docs.length === 0) {
    return { queued: 0, ids: [] }
  }

  const ids = docs.map((d) => d._id)
  await ResourceModel.updateMany(
    { _id: { $in: ids }, userId },
    { $set: { embeddingStatus: 'pending' } }
  )

  const queuedIds = []
  for (const doc of docs) {
    const idStr = doc._id.toString()
    if (enqueueImpl(idStr)) {
      queuedIds.push(idStr)
      const freshDoc = await ResourceModel.findById(doc._id).catch(() => null)
      if (freshDoc) {
        emit(userId, 'resource:updated', freshDoc)
      }
    }
  }

  return { queued: queuedIds.length, ids: queuedIds }
}

export const maybeTriggerBackgroundBackfill = (userId, env = process.env) => {
  if (!userId) return
  const config = getEmbeddingProviderConfig(env)
  if (!config.enabled) return

  const key = String(userId)
  const lastRun = recentUserBackfillTimestamps.get(key) || 0
  if (Date.now() - lastRun < AUTO_BACKFILL_COOLDOWN_MS) return
  recentUserBackfillTimestamps.set(key, Date.now())

  setImmediate(() => {
    backfillUserEmbeddings(userId, { force: false, limit: 12 }).catch(() => {})
  })
}

const tryAtlasVectorSearchIds = async ({
  userId,
  queryVector,
  indexName,
  limit = 40,
  ResourceModel = Resource,
}) => {
  if (!indexName || !userId || !Array.isArray(queryVector) || queryVector.length === 0) {
    return null
  }
  if (typeof ResourceModel.aggregate !== 'function') {
    return null
  }

  const normalizedUserId =
    typeof userId === 'string' && mongoose.Types.ObjectId.isValid(userId)
      ? new mongoose.Types.ObjectId(userId)
      : userId

  try {
    const hits = await ResourceModel.aggregate([
      {
        $vectorSearch: {
          index: indexName,
          path: 'embedding',
          queryVector,
          numCandidates: Math.max(80, limit * 4),
          limit,
          filter: { userId: normalizedUserId },
        },
      },
      {
        $project: {
          _id: 1,
          vectorScore: { $meta: 'vectorSearchScore' },
        },
      },
    ])
    return Array.isArray(hits) ? hits : null
  } catch {
    // Gracefully fall back to in-app cosine similarity when Atlas index is absent
    return null
  }
}

export const searchUserResourcesHybrid = async ({
  userId,
  baseFilter = {},
  search = '',
  page = 1,
  limit = 30,
  ResourceModel = Resource,
  embedQueryImpl = embedQuery,
  env = process.env,
} = {}) => {
  const trimmedSearch = String(search || '').trim()
  const safePage = Math.max(1, Number(page) || 1)
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30))
  const scopedFilter = { ...baseFilter, ...(userId ? { userId } : {}) }

  if (!trimmedSearch) {
    const skip = (safePage - 1) * safeLimit
    const [resources, total] = await Promise.all([
      ResourceModel.find(scopedFilter).sort({ createdAt: -1 }).skip(skip).limit(safeLimit),
      ResourceModel.countDocuments(scopedFilter),
    ])
    return {
      resources,
      total,
      page: safePage,
      pages: Math.ceil(total / safeLimit),
      searchMode: 'none',
    }
  }

  // Embed query in parallel with loading candidate pool (with automatic graceful fallback)
  const queryEmbedPromise = embedQueryImpl(trimmedSearch, { env })

  const candidateQuery = ResourceModel.find(scopedFilter).sort({ createdAt: -1 }).limit(250)
  const [queryEmbed, candidates] = await Promise.all([
    queryEmbedPromise,
    typeof candidateQuery?.select === 'function'
      ? candidateQuery.select('+chunks +embedding')
      : candidateQuery,
  ])

  let candidatePool = candidates
  let usedAtlasVectorSearch = false

  if (queryEmbed.ok && env.ATLAS_VECTOR_SEARCH_INDEX && userId) {
    const atlasHits = await tryAtlasVectorSearchIds({
      userId,
      queryVector: queryEmbed.vector,
      indexName: env.ATLAS_VECTOR_SEARCH_INDEX,
      limit: 60,
      ResourceModel,
    })

    if (atlasHits && atlasHits.length > 0) {
      usedAtlasVectorSearch = true
      const existingIds = new Set(candidates.map((c) => String(c._id)))
      const missingIds = atlasHits
        .map((h) => h._id)
        .filter((id) => !existingIds.has(String(id)))

      if (missingIds.length > 0) {
        const extraQuery = ResourceModel.find({
          ...scopedFilter,
          _id: { $in: missingIds },
        })
        const extraDocs =
          typeof extraQuery?.select === 'function'
            ? await extraQuery.select('+chunks +embedding')
            : await extraQuery
        candidatePool = [...candidates, ...extraDocs]
      }
    }
  }

  const ranked = rankResourcesHybrid(candidatePool, trimmedSearch, {
    queryVector: queryEmbed.ok ? queryEmbed.vector : null,
    queryModel: queryEmbed.ok ? queryEmbed.model : '',
    semanticMinScore: Number(env.SEMANTIC_MIN_SCORE) || DEFAULT_SEMANTIC_MIN_SCORE,
  })

  const total = ranked.length
  const skip = (safePage - 1) * safeLimit
  const paged = ranked.slice(skip, skip + safeLimit)

  const searchMode = queryEmbed.ok
    ? usedAtlasVectorSearch
      ? 'hybrid-atlas'
      : 'hybrid'
    : 'keyword-fallback'

  return {
    resources: paged,
    total,
    page: safePage,
    pages: Math.ceil(total / safeLimit),
    searchMode,
  }
}

export const getHydratedRelatedResources = async (
  resourceId,
  userId,
  {
    limit = 4,
    ResourceModel = Resource,
  } = {}
) => {
  if (!resourceId || !userId) return []

  const targetQuery = ResourceModel.findOne({ _id: resourceId, userId })
  const target =
    typeof targetQuery?.select === 'function'
      ? await targetQuery.select('+chunks +embedding')
      : await targetQuery

  if (!target) return null

  const peerQuery = ResourceModel.find({
    userId,
    _id: { $ne: target._id },
  })
    .sort({ createdAt: -1 })
    .limit(150)

  const peers =
    typeof peerQuery?.select === 'function'
      ? await peerQuery.select('+chunks +embedding')
      : await peerQuery

  const ranked = computeRelatedResources(target, peers, { limit })
  if (ranked.length === 0) return []

  const peerMap = new Map(peers.map((p) => [String(p._id), p]))
  return ranked
    .map((entry) => {
      const doc = peerMap.get(String(entry.resourceId))
      if (!doc) return null
      return {
        resource: stripVectorsToClientObject(doc),
        similarity: entry.similarity,
        matchType: entry.matchType,
      }
    })
    .filter(Boolean)
}
