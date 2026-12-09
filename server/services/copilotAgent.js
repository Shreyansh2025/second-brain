import Resource from '../models/Resource.js'
import TopicNote from '../models/TopicNote.js'
import { askGroq, isGroqConfigured } from '../utils/groq.js'
import {
  computeLexicalResourceScore,
  computeSemanticResourceScore,
  cosineSimilarity,
  embedQuery,
  tokenizeMeaningfulTerms,
} from './semanticIndexer.js'

export const MAX_COPILOT_HOPS = 3
export const MAX_SUB_QUERIES = 3
export const MAX_EVIDENCE_ITEMS = 8
export const MAX_CONTEXT_CHARS = 7000
export const COPILOT_HARD_TIMEOUT_MS = 18000
export const LOW_EVIDENCE_LEXICAL_THRESHOLD = 0.24
export const LOW_EVIDENCE_SEMANTIC_THRESHOLD = 0.58

const COMPLEX_QUESTION_PATTERN =
  /\b(?:and|vs\.?|versus|compare|comparison|difference|differ|relationship|connect|connection|combine|combining|trade-?offs?|across|both|between|contrast|interact|integrate)\b/i

const normalizeStringList = (items) =>
  Array.isArray(items)
    ? items
        .filter((item) => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    : []

const parseJsonObjectLoose = (rawText = '') => {
  const cleaned = String(rawText || '')
    .replace(/```json|```/gi, '')
    .trim()
  const match = cleaned.match(/\{[\s\S]*\}/)
  if (!match) {
    throw new Error('Response did not contain a JSON object')
  }
  const parsed = JSON.parse(match[0])
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected JSON object')
  }
  return parsed
}

const isCompatibleModel = (modelA = '', modelB = '') => {
  if (!modelA || !modelB) return true
  return modelA.replace(/^models\//, '') === modelB.replace(/^models\//, '')
}

const buildResourceExternalUrl = (resource = {}) => {
  if (resource.type === 'video' && resource.videoId) {
    return `https://www.youtube.com/watch?v=${resource.videoId}`
  }
  return resource.url || ''
}

const pickBestResourceSnippet = (resource = {}, matchedChunkText = '', queryTerms = []) => {
  if (matchedChunkText && matchedChunkText.trim()) {
    return matchedChunkText.trim().slice(0, 620)
  }

  const chunks = Array.isArray(resource.chunks) ? resource.chunks : []
  if (chunks.length > 0 && queryTerms.length > 0) {
    let bestText = ''
    let bestHits = 0
    for (const chunk of chunks) {
      const text = String(chunk?.text || '')
      const lower = text.toLowerCase()
      let hits = 0
      for (const term of queryTerms) {
        if (lower.includes(term)) hits += 1
      }
      if (hits > bestHits) {
        bestHits = hits
        bestText = text
      }
    }
    if (bestText) return bestText.trim().slice(0, 620)
  }

  const bullets = normalizeStringList(resource.summary)
  if (bullets.length > 0) {
    return bullets.join(' ').slice(0, 620)
  }

  const rawBody = String(
    resource.body || resource.description || resource.transcript || resource.extractedText || ''
  )
    .replace(/\s+/g, ' ')
    .trim()

  return rawBody.slice(0, 620) || String(resource.title || '')
}

const pickBestTopicSnippet = (topic = {}, queryTerms = []) => {
  const sections = Array.isArray(topic.sections) ? topic.sections : []
  const parts = []
  if (topic.overview) {
    parts.push(String(topic.overview).trim())
  }

  if (sections.length > 0) {
    const rankedSections = [...sections]
      .map((sec) => {
        const corpus = `${sec.heading || ''} ${sec.body || ''}`.toLowerCase()
        let hits = 0
        for (const term of queryTerms) {
          if (corpus.includes(term)) hits += 1
        }
        return { sec, hits }
      })
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 2)

    for (const { sec } of rankedSections) {
      parts.push(`${sec.heading}: ${sec.body}`)
    }
  }

  return parts.join('\n').trim().slice(0, 760) || String(topic.title || '')
}

export const shouldDecomposeQuestion = (question = '') => {
  const clean = String(question || '').trim()
  if (!clean) return false
  const words = clean.split(/\s+/).filter(Boolean)
  if (words.length <= 5 && !COMPLEX_QUESTION_PATTERN.test(clean)) {
    return false
  }
  const questionMarkCount = (clean.match(/\?/g) || []).length
  if (questionMarkCount >= 2 || clean.includes(';')) return true
  if (COMPLEX_QUESTION_PATTERN.test(clean)) return true
  return words.length >= 11
}

export const planSubQueries = async (
  question = '',
  { askGroqImpl = askGroq, groqAvailable = isGroqConfigured(), deadlineMs = 0 } = {}
) => {
  const clean = String(question || '').trim()
  if (!clean) {
    return { subQueries: [], decomposed: false }
  }

  if (!shouldDecomposeQuestion(clean)) {
    return { subQueries: [clean], decomposed: false }
  }

  if (!groqAvailable || (deadlineMs > 0 && Date.now() > deadlineMs - 5000)) {
    return { subQueries: [clean], decomposed: false }
  }

  const prompt = `You are a search planner for a personal knowledge vault.
Decompose the user's question into 1 to ${MAX_SUB_QUERIES} concise, non-overlapping search sub-queries to retrieve the right saved articles, videos, notes, and concept notes.
Keep each sub-query under 10 words.

Question: "${clean}"

Return ONLY valid JSON with no markdown fences:
{"subQueries": ["focused query 1", "focused query 2"]}`

  try {
    const raw = await askGroqImpl(prompt, { temperature: 0.1 })
    const parsed = parseJsonObjectLoose(raw)
    const unique = []
    const seen = new Set()
    for (const item of normalizeStringList(parsed.subQueries)) {
      const trimmed = item.slice(0, 120)
      const key = trimmed.toLowerCase()
      if (!trimmed || seen.has(key)) continue
      seen.add(key)
      unique.push(trimmed)
      if (unique.length >= MAX_SUB_QUERIES) break
    }
    if (unique.length === 0) {
      return { subQueries: [clean], decomposed: false }
    }
    return {
      subQueries: unique,
      decomposed: unique.length > 1 || unique[0].toLowerCase() !== clean.toLowerCase(),
    }
  } catch {
    return { subQueries: [clean], decomposed: false }
  }
}

export const scoreTopicNoteHybrid = (
  rawQuery = '',
  queryVector = [],
  queryModel = '',
  topic = {}
) => {
  const query = String(rawQuery || '').trim().toLowerCase()
  const terms = tokenizeMeaningfulTerms(query)
  const title = String(topic.title || '').toLowerCase()
  const parentTopic = String(topic.parentTopic || '').toLowerCase()
  const overview = String(topic.overview || '').toLowerCase()
  const entities = normalizeStringList(topic.keyEntities).map((e) => e.toLowerCase())
  const sectionsText = (Array.isArray(topic.sections) ? topic.sections : [])
    .map((s) => `${s.heading || ''} ${s.body || ''}`)
    .join(' ')
    .toLowerCase()

  let lexicalScore = 0
  let hasExactHit = false

  if (query && title === query) {
    lexicalScore = Math.max(lexicalScore, 0.96)
    hasExactHit = true
  } else if (query && title.includes(query)) {
    lexicalScore = Math.max(lexicalScore, 0.84)
    hasExactHit = true
  }

  if (query && entities.some((e) => e === query || e.includes(query))) {
    lexicalScore = Math.max(lexicalScore, 0.82)
    hasExactHit = true
  }

  if (terms.length > 0) {
    const fullCorpus = `${title} ${parentTopic} ${entities.join(' ')} ${overview} ${sectionsText}`
    let matchedTerms = 0
    let titleOrEntityHits = 0
    for (const term of terms) {
      if (fullCorpus.includes(term)) {
        matchedTerms += 1
        if (
          title.includes(term) ||
          parentTopic.includes(term) ||
          entities.some((e) => e.includes(term))
        ) {
          titleOrEntityHits += 1
        }
      }
    }
    const coverage = matchedTerms / terms.length
    const titleBoost = (titleOrEntityHits / terms.length) * 0.28
    if (matchedTerms > 0) {
      lexicalScore = Math.max(lexicalScore, Math.min(0.92, coverage * 0.62 + titleBoost))
    }
  }

  let semanticScore = 0
  if (
    Array.isArray(queryVector) &&
    queryVector.length > 0 &&
    Array.isArray(topic.centroidEmbedding) &&
    topic.centroidEmbedding.length === queryVector.length &&
    isCompatibleModel(queryModel, topic.embeddingModel)
  ) {
    semanticScore = Math.max(0, cosineSimilarity(queryVector, topic.centroidEmbedding))
  }

  const fusedScore =
    semanticScore > 0 && lexicalScore > 0
      ? Math.min(1, semanticScore * 0.6 + lexicalScore * 0.4 + 0.08)
      : Math.max(semanticScore, lexicalScore)

  return {
    score: fusedScore,
    semanticScore,
    lexicalScore,
    hasExactHit,
    snippet: pickBestTopicSnippet(topic, terms),
  }
}

const scoreResourceForSubQuery = (rawQuery, queryVector, queryModel, resource) => {
  const semantic = computeSemanticResourceScore(queryVector, resource, queryModel)
  const lexical = computeLexicalResourceScore(rawQuery, resource)
  const queryTerms = tokenizeMeaningfulTerms(rawQuery)

  const semanticScore = Number(semantic.score) || 0
  const lexicalScore = Number(lexical.score) || 0

  const score =
    semanticScore > 0 && lexicalScore > 0
      ? Math.min(1, semanticScore * 0.62 + lexicalScore * 0.38 + 0.08)
      : Math.max(semanticScore, lexicalScore)

  return {
    score,
    semanticScore,
    lexicalScore,
    snippet: pickBestResourceSnippet(resource, semantic.matchedChunkText, queryTerms),
  }
}

export const retrieveMultiHopEvidence = async ({
  userId,
  question,
  subQueries = [],
  deps = {},
  deadlineMs = 0,
}) => {
  const ResourceModel = deps.Resource || Resource
  const TopicModel = deps.TopicNote || TopicNote
  const embedQueryImpl = deps.embedQuery || embedQuery

  const queries = subQueries.length > 0 ? subQueries.slice(0, MAX_SUB_QUERIES) : [question]

  const resourceQuery = ResourceModel.find({ userId })
  const resourceSorted =
    typeof resourceQuery?.sort === 'function'
      ? resourceQuery.sort({ createdAt: -1 })
      : resourceQuery
  const resourceLimited =
    typeof resourceSorted?.limit === 'function' ? resourceSorted.limit(250) : resourceSorted
  const userResources =
    typeof resourceLimited?.select === 'function'
      ? await resourceLimited.select('+embedding +chunks')
      : await resourceLimited

  const topicQuery = TopicModel.find({ userId })
  const topicSorted =
    typeof topicQuery?.sort === 'function'
      ? topicQuery.sort({ resourceCount: -1, updatedAt: -1 })
      : topicQuery
  const topicLimited =
    typeof topicSorted?.limit === 'function' ? topicSorted.limit(80) : topicSorted
  const userTopics =
    typeof topicLimited?.select === 'function'
      ? await topicLimited.select('+centroidEmbedding')
      : await topicLimited

  const resourcesList = Array.isArray(userResources) ? userResources : []
  const topicsList = Array.isArray(userTopics) ? userTopics : []

  const resourceById = new Map(resourcesList.map((r) => [String(r._id), r]))
  const topicById = new Map(topicsList.map((t) => [String(t._id), t]))

  let totalChunksScanned = 0
  for (const r of resourcesList) {
    totalChunksScanned += Array.isArray(r.chunks) && r.chunks.length > 0 ? r.chunks.length : 1
  }

  // Hop 1: Run hybrid semantic + lexical retrieval for each planned sub-query
  const evidenceMap = new Map()
  let usedEmbeddings = false

  for (const subQuery of queries) {
    let queryVector = []
    let queryModel = ''

    if (!deadlineMs || Date.now() < deadlineMs - 4500) {
      try {
        const embedded = await embedQueryImpl(subQuery)
        if (embedded?.ok && Array.isArray(embedded.vector) && embedded.vector.length > 0) {
          queryVector = embedded.vector
          queryModel = embedded.model || ''
          usedEmbeddings = true
        }
      } catch {
        // Fallback to lexical scoring for this sub-query
      }
    }

    for (const resource of resourcesList) {
      const scored = scoreResourceForSubQuery(subQuery, queryVector, queryModel, resource)
      const isStrongSemantic = scored.semanticScore >= LOW_EVIDENCE_SEMANTIC_THRESHOLD
      const isStrongLexical = scored.lexicalScore >= LOW_EVIDENCE_LEXICAL_THRESHOLD
      if (!isStrongSemantic && !isStrongLexical) continue

      const key = `resource:${String(resource._id)}`
      const existing = evidenceMap.get(key)
      if (!existing) {
        evidenceMap.set(key, {
          key,
          kind: 'resource',
          id: String(resource._id),
          doc: resource,
          title: resource.title || 'Untitled',
          subtitle:
            resource.channel ||
            resource.siteName ||
            resource.primaryTopic ||
            resource.type ||
            'Resource',
          type: resource.type || 'note',
          platform: resource.platform || '',
          url: buildResourceExternalUrl(resource),
          primaryTopic: resource.primaryTopic || '',
          score: scored.score,
          semanticScore: scored.semanticScore,
          lexicalScore: scored.lexicalScore,
          snippet: scored.snippet,
          hop: 1,
          hitCount: 1,
        })
      } else {
        existing.hitCount += 1
        existing.score = Math.min(
          1,
          Math.max(existing.score, scored.score) + 0.05
        )
        existing.semanticScore = Math.max(existing.semanticScore, scored.semanticScore)
        existing.lexicalScore = Math.max(existing.lexicalScore, scored.lexicalScore)
        if (scored.score > existing.score && scored.snippet) {
          existing.snippet = scored.snippet
        }
      }
    }

    for (const topic of topicsList) {
      const scored = scoreTopicNoteHybrid(subQuery, queryVector, queryModel, topic)
      const isStrongSemantic = scored.semanticScore >= LOW_EVIDENCE_SEMANTIC_THRESHOLD
      const isStrongLexical = scored.lexicalScore >= LOW_EVIDENCE_LEXICAL_THRESHOLD
      if (!isStrongSemantic && !isStrongLexical) continue

      const key = `topic:${String(topic._id)}`
      const existing = evidenceMap.get(key)
      if (!existing) {
        evidenceMap.set(key, {
          key,
          kind: 'topic',
          id: String(topic._id),
          doc: topic,
          title: topic.title || 'Living Concept Note',
          subtitle: `${topic.parentTopic || 'Topic Tree'} · ${topic.resourceCount || 0} sources`,
          type: 'topic',
          platform: '',
          url: '',
          primaryTopic: topic.title || '',
          score: scored.score,
          semanticScore: scored.semanticScore,
          lexicalScore: scored.lexicalScore,
          snippet: scored.snippet,
          hop: 1,
          hitCount: 1,
        })
      } else {
        existing.hitCount += 1
        existing.score = Math.min(1, Math.max(existing.score, scored.score) + 0.05)
        existing.semanticScore = Math.max(existing.semanticScore, scored.semanticScore)
        existing.lexicalScore = Math.max(existing.lexicalScore, scored.lexicalScore)
      }
    }
  }

  const hop1Ranked = Array.from(evidenceMap.values()).sort((a, b) => b.score - a.score)
  const seedResources = hop1Ranked.filter((e) => e.kind === 'resource').slice(0, 4)
  const seedTopics = hop1Ranked.filter((e) => e.kind === 'topic').slice(0, 3)

  // Hop 2: 1-hop graph expansion via relatedResources and shared TopicNote links
  let expandedResources = 0
  let expandedTopics = 0
  const questionTerms = tokenizeMeaningfulTerms(question)

  const addExpandedResource = (peerDoc, baseScore, weight = 0.76) => {
    if (!peerDoc) return
    const peerKey = `resource:${String(peerDoc._id)}`
    if (evidenceMap.has(peerKey)) return
    const lexical = computeLexicalResourceScore(question, peerDoc)
    const graphScore = Math.min(0.88, baseScore * weight + (lexical.score || 0) * 0.15)
    evidenceMap.set(peerKey, {
      key: peerKey,
      kind: 'resource',
      id: String(peerDoc._id),
      doc: peerDoc,
      title: peerDoc.title || 'Untitled',
      subtitle:
        peerDoc.channel ||
        peerDoc.siteName ||
        peerDoc.primaryTopic ||
        peerDoc.type ||
        'Resource',
      type: peerDoc.type || 'note',
      platform: peerDoc.platform || '',
      url: buildResourceExternalUrl(peerDoc),
      primaryTopic: peerDoc.primaryTopic || '',
      score: graphScore,
      semanticScore: 0,
      lexicalScore: lexical.score || 0,
      snippet: pickBestResourceSnippet(peerDoc, '', questionTerms),
      hop: 2,
      hitCount: 1,
    })
    expandedResources += 1
  }

  const addExpandedTopic = (topicDoc, baseScore) => {
    if (!topicDoc) return
    const topicKey = `topic:${String(topicDoc._id)}`
    if (evidenceMap.has(topicKey)) return
    evidenceMap.set(topicKey, {
      key: topicKey,
      kind: 'topic',
      id: String(topicDoc._id),
      doc: topicDoc,
      title: topicDoc.title || 'Living Concept Note',
      subtitle: `${topicDoc.parentTopic || 'Topic Tree'} · ${topicDoc.resourceCount || 0} sources`,
      type: 'topic',
      platform: '',
      url: '',
      primaryTopic: topicDoc.title || '',
      score: Math.min(0.89, baseScore * 0.8),
      semanticScore: 0,
      lexicalScore: 0,
      snippet: pickBestTopicSnippet(topicDoc, questionTerms),
      hop: 2,
      hitCount: 1,
    })
    expandedTopics += 1
  }

  // Expand from seed resources -> relatedResources + linked TopicNotes
  for (const seed of seedResources) {
    const relatedList = Array.isArray(seed.doc?.relatedResources)
      ? [...seed.doc.relatedResources]
          .sort((a, b) => (b.similarity || 0) - (a.similarity || 0))
          .slice(0, 2)
      : []

    for (const rel of relatedList) {
      if ((rel.similarity || 0) < 0.62) continue
      if (expandedResources >= 3) break
      const peer = resourceById.get(String(rel.resourceId))
      addExpandedResource(peer, seed.score, Math.min(0.84, (rel.similarity || 0.7) * 0.9))
    }

    const topicIds = Array.isArray(seed.doc?.topicIds) ? seed.doc.topicIds : []
    for (const tid of topicIds) {
      if (expandedTopics >= 2) break
      const linkedTopic = topicById.get(String(tid))
      addExpandedTopic(linkedTopic, seed.score)
    }

    if (expandedTopics < 2 && seed.doc?.primaryTopic) {
      const byTitle = topicsList.find(
        (t) => (t.title || '').toLowerCase() === seed.doc.primaryTopic.toLowerCase()
      )
      if (byTitle) addExpandedTopic(byTitle, seed.score)
    }
  }

  // Expand from seed topics -> top linked sibling resources
  for (const seedTopic of seedTopics) {
    const linkedIds = Array.isArray(seedTopic.doc?.resourceIds)
      ? seedTopic.doc.resourceIds.slice(0, 2)
      : []
    for (const rid of linkedIds) {
      if (expandedResources >= 3) break
      const resDoc = resourceById.get(String(rid))
      addExpandedResource(resDoc, seedTopic.score, 0.78)
    }
  }

  const finalEvidence = Array.from(evidenceMap.values())
    .sort((a, b) => b.score - a.score || a.hop - b.hop)
    .slice(0, MAX_EVIDENCE_ITEMS)
    .map((item, idx) => ({
      ...item,
      index: idx + 1,
    }))

  return {
    evidence: finalEvidence,
    stats: {
      totalResourcesInVault: resourcesList.length,
      totalTopicsInVault: topicsList.length,
      totalChunksScanned,
      usedEmbeddings,
      hops: expandedResources > 0 || expandedTopics > 0 ? 2 : 1,
      hop1Count: hop1Ranked.length,
      expandedResources,
      expandedTopics,
    },
    vaultTopicTitles: topicsList.slice(0, 4).map((t) => t.title).filter(Boolean),
  }
}

const buildContextPacket = (evidence = []) => {
  let remaining = MAX_CONTEXT_CHARS
  const blocks = []

  for (const item of evidence) {
    const header = `[${item.index}] (${
      item.kind === 'topic' ? 'Living Concept Note' : item.type
    }) ${item.title}${item.subtitle ? ` — ${item.subtitle}` : ''}`
    const snippetBudget = Math.max(180, Math.min(720, remaining - header.length - 20))
    if (remaining <= header.length + 40) break

    const body = String(item.snippet || '').slice(0, snippetBudget).trim()
    const block = `${header}\n${body}`
    blocks.push(block)
    remaining -= block.length + 2
  }

  return blocks.join('\n\n')
}

const buildDefaultFollowUps = (evidence = [], vaultTopicTitles = []) => {
  const suggestions = []
  const topics = [
    ...new Set([
      ...evidence.map((e) => e.primaryTopic).filter(Boolean),
      ...vaultTopicTitles,
    ]),
  ]

  if (topics.length >= 2) {
    suggestions.push(`How do ${topics[0]} and ${topics[1]} connect across my saved notes?`)
  }
  if (topics.length >= 1) {
    suggestions.push(`What are the key trade-offs I saved about ${topics[0]}?`)
  }
  if (evidence.length >= 2) {
    suggestions.push(`Summarize the main takeaways from "${evidence[0].title}"`)
  }
  return suggestions.slice(0, 3)
}

export const validateCopilotSynthesis = (
  rawParsed,
  evidence = [],
  vaultTopicTitles = []
) => {
  const maxIndex = evidence.length
  let answer = String(rawParsed?.answer || '').trim()
  if (!answer) {
    throw new Error('Copilot synthesis missing answer text')
  }

  const citedIndices = new Set()
  if (Array.isArray(rawParsed?.citedIndices)) {
    for (const num of rawParsed.citedIndices) {
      const parsed = Number(num)
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= maxIndex) {
        citedIndices.add(parsed)
      }
    }
  }

  // Strip out-of-bounds hallucinated citations while tracking valid inline [1..maxIndex]
  answer = answer
    .replace(/\[(\d+)\]/g, (full, digits) => {
      const n = Number(digits)
      if (n >= 1 && n <= maxIndex) {
        citedIndices.add(n)
        return full
      }
      return ''
    })
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim()

  const insufficientEvidence = Boolean(rawParsed?.insufficientEvidence)
  const rawConfidence = String(rawParsed?.confidence || '').toLowerCase()
  const confidence = ['high', 'medium', 'low'].includes(rawConfidence)
    ? rawConfidence
    : insufficientEvidence
      ? 'low'
      : evidence[0]?.score >= 0.72
        ? 'high'
        : 'medium'

  // If the answer made claims from evidence without inline brackets, attach top source marker
  if (!insufficientEvidence && citedIndices.size === 0 && maxIndex > 0) {
    citedIndices.add(1)
    answer = `${answer} [1]`
  }

  const orderedCited =
    citedIndices.size > 0
      ? [...citedIndices].sort((a, b) => a - b)
      : insufficientEvidence
        ? []
        : evidence.slice(0, 3).map((e) => e.index)

  const citations = orderedCited
    .map((idx) => evidence[idx - 1])
    .filter(Boolean)
    .map((item) => ({
      index: item.index,
      kind: item.kind,
      id: item.id,
      title: item.title,
      subtitle: item.subtitle,
      type: item.type,
      platform: item.platform,
      url: item.url,
      primaryTopic: item.primaryTopic,
      hop: item.hop,
      score: Math.round((item.score || 0) * 100) / 100,
      snippet: String(item.snippet || '').slice(0, 220),
    }))

  const followUpQuestions = normalizeStringList(rawParsed?.followUpQuestions).slice(0, 3)

  return {
    answer,
    confidence,
    insufficientEvidence,
    citations,
    followUpQuestions:
      followUpQuestions.length > 0
        ? followUpQuestions
        : buildDefaultFollowUps(evidence, vaultTopicTitles),
  }
}

const buildDeterministicFallbackAnswer = (question, evidence = [], vaultTopicTitles = []) => {
  const top = evidence.slice(0, 3)
  const lines = [
    `Based on your saved vault sources for "${question}":`,
    ...top.map(
      (item) =>
        `• **${item.title}**: ${String(item.snippet || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 210)} [${item.index}]`
    ),
  ]

  return validateCopilotSynthesis(
    {
      answer: lines.join('\n\n'),
      confidence: top[0]?.score >= 0.65 ? 'medium' : 'low',
      insufficientEvidence: false,
      citedIndices: top.map((t) => t.index),
      followUpQuestions: buildDefaultFollowUps(evidence, vaultTopicTitles),
    },
    evidence,
    vaultTopicTitles
  )
}

export const askVaultCopilot = async (
  { userId, question = '', history = [] },
  { deps = {} } = {}
) => {
  const startedAt = Date.now()
  const deadlineMs = startedAt + COPILOT_HARD_TIMEOUT_MS
  const cleanQuestion = String(question || '').trim()

  if (!cleanQuestion) {
    throw new Error('Question is required')
  }

  const askGroqImpl = deps.askGroq || askGroq
  const groqAvailable =
    typeof deps.askGroq === 'function' ? true : isGroqConfigured()

  // 1. Optional query decomposition for complex multi-concept questions
  const plan = await planSubQueries(cleanQuestion, {
    askGroqImpl,
    groqAvailable,
    deadlineMs,
  })

  // 2. Bounded multi-hop retrieval (Hop 1: hybrid chunks + Living Concept Notes; Hop 2: 1-hop graph expansion)
  const { evidence, stats, vaultTopicTitles } = await retrieveMultiHopEvidence({
    userId,
    question: cleanQuestion,
    subQueries: plan.subQueries,
    deps,
    deadlineMs,
  })

  const buildTrace = (finalHops) => {
    const steps = []
    if (plan.decomposed && plan.subQueries.length > 1) {
      steps.push(`Planned ${plan.subQueries.length} sub-queries`)
    }
    steps.push(
      `Searched ${stats.totalChunksScanned} ${
        stats.totalChunksScanned === 1 ? 'chunk' : 'chunks'
      }`
    )
    const matchedTopics = evidence.filter((e) => e.kind === 'topic').length
    const matchedResources = evidence.filter((e) => e.kind === 'resource').length
    if (matchedTopics > 0) {
      steps.push(
        `${stats.expandedTopics > 0 ? 'Expanded' : 'Matched'} ${matchedTopics} Living Concept ${
          matchedTopics === 1 ? 'Note' : 'Notes'
        }`
      )
    }
    if (stats.expandedResources > 0) {
      steps.push(
        `Graph-expanded ${stats.expandedResources} linked ${
          stats.expandedResources === 1 ? 'source' : 'sources'
        }`
      )
    }
    return {
      hops: Math.min(MAX_COPILOT_HOPS, finalHops),
      decomposed: plan.decomposed,
      subQueries: plan.subQueries,
      searchedChunks: stats.totalChunksScanned,
      matchedResources,
      matchedTopics,
      expandedResources: stats.expandedResources,
      expandedTopics: stats.expandedTopics,
      usedEmbeddings: stats.usedEmbeddings,
      steps,
      durationMs: Date.now() - startedAt,
    }
  }

  // 3. Low-evidence / refusal guardrail (never hallucinate outside the vault)
  const strongestDirectHit = evidence.find((e) => e.hop === 1)
  const hasSufficientEvidence = Boolean(
    strongestDirectHit &&
      (strongestDirectHit.lexicalScore >= LOW_EVIDENCE_LEXICAL_THRESHOLD ||
        strongestDirectHit.semanticScore >= LOW_EVIDENCE_SEMANTIC_THRESHOLD)
  )

  if (!hasSufficientEvidence) {
    return {
      answer:
        'Insufficient evidence in vault — I could not find saved resources or Living Concept Notes with enough grounded context to answer that reliably. Try saving a source on this topic or asking about concepts already in your library.',
      confidence: 'low',
      insufficientEvidence: true,
      citations: [],
      followUpQuestions: buildDefaultFollowUps([], vaultTopicTitles),
      trace: buildTrace(1),
    }
  }

  // 4. Hop 3: Grounded synthesis via Groq with strict citation verification
  const contextPacket = buildContextPacket(evidence)
  const recentHistory = (Array.isArray(history) ? history : [])
    .slice(-4)
    .map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${String(m.content || '').slice(0, 240)}`)
    .join('\n')

  const prompt = `You are Second Brain Copilot, an honest, grounded personal knowledge assistant.
Answer the user's question STRICTLY using the numbered vault sources below.
${recentHistory ? `\nRecent conversation context:\n${recentHistory}\n` : ''}
User Question: "${cleanQuestion}"

Retrieved Vault Sources (cite ONLY valid indices [1] through [${evidence.length}]):
${contextPacket}

Rules:
1. Synthesize a clear, concise, structured answer grounded ONLY in the retrieved sources above.
2. Attach inline bracket citations like [1] or [1] [2] immediately after claims supported by those sources.
3. NEVER invent facts not present in the sources. If the retrieved sources do not actually answer the question, set "insufficientEvidence": true, "confidence": "low", and explain clearly what is missing from the vault.
4. Provide 2-3 brief, relevant follow-up questions grounded in these vault topics.

Return ONLY valid JSON with no markdown fences:
{
  "answer": "Concise grounded answer with inline [1] and [2] citations.",
  "confidence": "high",
  "insufficientEvidence": false,
  "citedIndices": [1, 2],
  "followUpQuestions": ["Follow-up question 1?", "Follow-up question 2?"]
}`

  let synthesized
  if (!groqAvailable || Date.now() > deadlineMs - 2000) {
    synthesized = buildDeterministicFallbackAnswer(cleanQuestion, evidence, vaultTopicTitles)
  } else {
    try {
      const raw = await askGroqImpl(prompt, { temperature: 0.2 })
      const parsed = parseJsonObjectLoose(raw)
      synthesized = validateCopilotSynthesis(parsed, evidence, vaultTopicTitles)
    } catch {
      synthesized = buildDeterministicFallbackAnswer(cleanQuestion, evidence, vaultTopicTitles)
    }
  }

  return {
    ...synthesized,
    trace: buildTrace(stats.hops + 1),
  }
}

export const formatCopilotTelegramReply = (result = {}, maxLength = 4096) => {
  const confidenceBadge = result.insufficientEvidence
    ? '⚠️ Insufficient evidence in vault'
    : result.confidence === 'high'
      ? '🧠 Second Brain Copilot (High confidence)'
      : '🧠 Second Brain Copilot'

  const answerText = String(result.answer || '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .trim()

  const traceLine =
    Array.isArray(result.trace?.steps) && result.trace.steps.length > 0
      ? `🔎 ${result.trace.steps.join(' • ')}`
      : ''

  const citations = Array.isArray(result.citations) ? result.citations : []
  const sourceLines = citations.map((c) => {
    const icon =
      c.kind === 'topic' ? '🧭' : c.type === 'video' ? '▶️' : c.type === 'link' ? '🔗' : '📝'
    return `[${c.index}] ${icon} ${c.title}${c.url ? `\n${c.url}` : ''}`
  })

  const parts = [confidenceBadge, '', answerText]
  if (traceLine) {
    parts.push('', traceLine)
  }
  if (sourceLines.length > 0) {
    parts.push('', 'Sources:', ...sourceLines)
  }

  const combined = parts.join('\n').trim()
  return combined.length > maxLength
    ? `${combined.slice(0, maxLength - 1)}…`
    : combined
}
