import pLimit from 'p-limit'
import TopicNote from '../models/TopicNote.js'
import Resource from '../models/Resource.js'
import { askGroq } from '../utils/groq.js'
import { emitToUser } from '../utils/socket.js'
import { cosineSimilarity, l2Normalize } from './semanticIndexer.js'

export const TOPIC_VECTOR_MATCH_THRESHOLD = 0.75
export const SECONDARY_TOPIC_MATCH_THRESHOLD = 0.84

const topicQueueLimit = pLimit(1)
const inFlightResourceTopicIds = new Set()
const inFlightTopicSynthIds = new Set()
const recentTopicBackfillByUser = new Map()
const TOPIC_BACKFILL_COOLDOWN_MS = 60 * 1000

const ACRONYMS = new Map([
  ['ai', 'AI'],
  ['llm', 'LLM'],
  ['llms', 'LLMs'],
  ['rag', 'RAG'],
  ['api', 'API'],
  ['apis', 'APIs'],
  ['sql', 'SQL'],
  ['nosql', 'NoSQL'],
  ['css', 'CSS'],
  ['html', 'HTML'],
  ['http', 'HTTP'],
  ['https', 'HTTPS'],
  ['js', 'JS'],
  ['ts', 'TS'],
  ['ui', 'UI'],
  ['ux', 'UX'],
  ['dsa', 'DSA'],
  ['ocr', 'OCR'],
  ['jwt', 'JWT'],
  ['ssrf', 'SSRF'],
  ['bm25', 'BM25'],
  ['hnsw', 'HNSW'],
  ['gpu', 'GPU'],
  ['ml', 'ML'],
  ['nlp', 'NLP'],
  ['mcp', 'MCP'],
  ['aws', 'AWS'],
  ['gcp', 'GCP'],
])

const LOWERCASE_CONNECTORS = new Set(['and', 'or', 'of', 'in', 'on', 'for', 'to', 'with', 'vs'])

const GENERIC_NON_TOPICS = new Set([
  'video',
  'videos',
  'youtube',
  'instagram',
  'reel',
  'reels',
  'link',
  'links',
  'article',
  'articles',
  'note',
  'notes',
  'image',
  'screenshot',
  'other',
  'general',
  'misc',
  'saved',
  'bookmark',
  'bookmarks',
  'post',
  'website',
  'web',
  'github',
  'github.com',
  'roadmap.sh',
  'tutorial',
  'guide',
  'podcast',
  'http',
  'https',
  'www',
  'url',
  'untitled',
  'com',
  'org',
  'net',
])

const BROAD_GENERIC_LABELS = new Set([
  'ai',
  'ml',
  'llm',
  'llms',
  'tech',
  'technology',
  'coding',
  'programming',
  'software',
  'development',
  'dev',
  'engineering',
  'computer',
  'computers',
  'design',
  'business',
  'career',
  'finance',
  'productivity',
  'mindset',
  'learning',
  'science',
  'data',
  'tools',
  'tool',
  'tips',
  'news',
  'research',
  'study',
  'work',
  'life',
  'ideas',
  'resources',
  'content',
  'knowledge',
  'self',
  'personal',
  'startup',
  'startups',
  'frontend',
  'backend',
  'fullstack',
  'cloud',
  'security',
  'math',
  'health',
  'fitness',
  'philosophy',
  'psychology',
])

const KNOWN_DOTTED_TECH_LABELS =
  /^(?:(?:node|next|nuxt|vue|react|three|express|nest|d3|p5|chart|alpine|solid|svelte|astro|ember|backbone|electron|phaser|babylon|pixi|fabric|anime|gsap|deno|bun|web3|ethers)\.js|socket\.io|asp\.net|\.net)$/i

const URL_TLD_PATTERN =
  '(?:com|org|net|io|dev|ai|co|app|sh|edu|gov|me|tv|gg|be|ly|so|xyz|info|biz|uk|in|de|fr|ca|au|jp|cn|ru|br|nl|se|ch|tech|cloud|site|online|blog|news|page|link|wiki|docs|live|fm|to|cc|vc|is|it|es|pl)'

const BARE_DOMAIN_REGEX = new RegExp(
  `^[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.${URL_TLD_PATTERN}(?:[:/?#][^\\s]*)?$`,
  'i'
)

const SPACED_URL_REGEX = new RegExp(
  `^(?:https?|www)\\s+(?:www\\s+)?[a-z0-9-]+(?:\\s+[a-z0-9-]+)*\\s+${URL_TLD_PATTERN}\\b`,
  'i'
)

export const looksLikeUrlOrDomain = (raw = '') => {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return false
  if (KNOWN_DOTTED_TECH_LABELS.test(trimmed)) return false

  // Explicit protocol, scheme, or www prefix
  if (/^(?:https?|ftp|mailto):/i.test(trimmed)) return true
  if (/:\/\//.test(trimmed)) return true
  if (/^www\./i.test(trimmed) || /\bwww\.[a-z0-9-]+/i.test(trimmed)) return true
  if (SPACED_URL_REGEX.test(trimmed)) return true

  // Bare domain or domain + path (e.g. github.com, openai.com/blog/agents, youtu.be/abc)
  if (!/\s/.test(trimmed) && BARE_DOMAIN_REGEX.test(trimmed)) return true

  // URL query parameters or percent-encoding
  if (/[?&](?:v|id|utm_[a-z]+|ref|si|feature|list)=/i.test(trimmed)) return true
  if (/%[0-9a-f]{2}/i.test(trimmed)) return true

  // Multi-segment URL paths or path + opaque IDs (e.g. r/MachineLearning/comments/abc, status/123456)
  if (!/\s/.test(trimmed)) {
    if (/^\/?[a-z0-9._-]+(?:\/[a-z0-9._~%+-]+){2,}\/?$/i.test(trimmed)) return true
    if (/^[a-z0-9_-]+\/(?:[a-z0-9_-]*\d[a-z0-9_-]*|[a-z0-9_-]{12,})$/i.test(trimmed)) return true
    // Long kebab/underscore URL slugs (5+ hyphenated segments or slug with trailing hex/numeric ID)
    if (/^[a-z0-9]+(?:-[a-z0-9]+){4,}$/i.test(trimmed)) return true
    if (/^[a-z0-9]+(?:-[a-z0-9]+){2,}-[0-9a-f]{5,}$/i.test(trimmed)) return true
    // Opaque hex/base64-like resource IDs (e.g. YouTube/Instagram IDs)
    if (/^(?:[0-9a-f]{10,}|(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9_-]{9,})$/.test(trimmed)) {
      return true
    }
  }

  return false
}

export const isBroadGenericTopicLabel = (label = '') => {
  const normalized = String(label || '')
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/\s+/g, ' ')
  if (!normalized || normalized.includes(' ')) return false
  return BROAD_GENERIC_LABELS.has(normalized)
}

const CANONICAL_ALIASES = new Map([
  ['ai agent', 'AI Agents'],
  ['ai agents', 'AI Agents'],
  ['agentic ai', 'AI Agents'],
  ['llm agent', 'AI Agents'],
  ['llm agents', 'AI Agents'],
  ['autonomous agent', 'AI Agents'],
  ['autonomous agents', 'AI Agents'],
  ['agent workflow', 'AI Agents'],
  ['agent workflows', 'AI Agents'],
  ['agentic workflow', 'AI Agents'],
  ['agentic workflows', 'AI Agents'],
  ['agent harness', 'AI Agents'],
  ['agent harnesses', 'AI Agents'],
  ['rag', 'RAG & Vector Search'],
  ['retrieval augmented generation', 'RAG & Vector Search'],
  ['vector search', 'RAG & Vector Search'],
  ['semantic search', 'RAG & Vector Search'],
  ['hybrid search', 'RAG & Vector Search'],
  ['embeddings', 'RAG & Vector Search'],
  ['vector embeddings', 'RAG & Vector Search'],
  ['system design', 'System Design'],
  ['systems design', 'System Design'],
  ['distributed system', 'System Design'],
  ['distributed systems', 'System Design'],
  ['react', 'React'],
  ['reactjs', 'React'],
  ['react js', 'React'],
  ['node', 'Node.js'],
  ['nodejs', 'Node.js'],
  ['node js', 'Node.js'],
  ['nextjs', 'Next.js'],
  ['next js', 'Next.js'],
  ['self help', 'Self-Discipline & Habits'],
  ['self improvement', 'Self-Discipline & Habits'],
  ['self discipline', 'Self-Discipline & Habits'],
  ['discipline', 'Self-Discipline & Habits'],
  ['habit', 'Self-Discipline & Habits'],
  ['habits', 'Self-Discipline & Habits'],
  ['habit loop', 'Self-Discipline & Habits'],
  ['habit loops', 'Self-Discipline & Habits'],
  ['extreme ownership', 'Self-Discipline & Habits'],
  ['stoic', 'Stoicism'],
  ['stoicism', 'Stoicism'],
  ['stoic philosophy', 'Stoicism'],
  ['wealth', 'Wealth & Leverage'],
  ['leverage', 'Wealth & Leverage'],
  ['specific knowledge', 'Wealth & Leverage'],
])

const DOMAIN_RULES = [
  {
    domain: 'AI & Machine Learning',
    keywords: [
      'ai', 'llm', 'agent', 'rag', 'vector', 'embedding', 'semantic', 'prompt',
      'machine learning', 'deep learning', 'neural', 'eval', 'harness', 'memory',
      'copilot', 'model', 'openai', 'gemini', 'groq', 'nlp', 'transformer',
    ],
  },
  {
    domain: 'Software & System Design',
    keywords: [
      'system design', 'backend', 'database', 'sql', 'nosql', 'mongo', 'mongodb',
      'redis', 'cache', 'caching', 'distributed', 'api', 'architecture', 'docker',
      'kubernetes', 'cloud', 'security', 'auth', 'jwt', 'dsa', 'algorithm',
      'coding', 'programming', 'node', 'python', 'rust', 'go', 'java', 'testing',
    ],
  },
  {
    domain: 'Web & Frontend Engineering',
    keywords: [
      'react', 'frontend', 'css', 'tailwind', 'html', 'javascript', 'typescript',
      'vite', 'next.js', 'nextjs', 'ui', 'ux', 'design system', 'dom', 'state management',
    ],
  },
  {
    domain: 'Startups, Career & Finance',
    keywords: [
      'startup', 'wealth', 'leverage', 'finance', 'investing', 'business',
      'entrepreneur', 'entrepreneurship', 'career', 'internship', 'resume',
      'interview', 'product', 'saas', 'equity', 'money', 'marketing',
    ],
  },
  {
    domain: 'Mindset & Personal Mastery',
    keywords: [
      'discipline', 'habit', 'stoicism', 'stoic', 'philosophy', 'productivity',
      'focus', 'mindset', 'learning', 'psychology', 'health', 'fitness',
      'meditation', 'ownership', 'motivation',
    ],
  },
]

const normalizeStringList = (arr) =>
  Array.isArray(arr)
    ? arr
        .filter((x) => typeof x === 'string')
        .map((x) => x.trim())
        .filter(Boolean)
    : []

export const stemTopicWord = (word = '') => {
  const lower = String(word || '').toLowerCase().trim()
  if (lower.length <= 3) return lower
  if (ACRONYMS.has(lower) && !lower.endsWith('s')) return lower
  if (lower === 'llms') return 'llm'
  if (lower === 'apis') return 'api'
  if (lower.endsWith('ies') && lower.length > 4) {
    return `${lower.slice(0, -3)}y`
  }
  if (/(?:ches|shes|xes|zes|ses)$/.test(lower) && lower.length > 4) {
    return lower.slice(0, -2)
  }
  if (lower.endsWith('s') && !lower.endsWith('ss') && !lower.endsWith('us') && !lower.endsWith('is')) {
    return lower.slice(0, -1)
  }
  return lower
}

const cleanRawTopicPhrase = (raw = '') =>
  String(raw || '')
    .replace(/^#+/, '')
    .replace(/[_/]+/g, ' ')
    .replace(/[^\w\s.&+-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const formatTitleCaseWord = (word, index) => {
  const lower = word.toLowerCase()
  if (ACRONYMS.has(lower)) return ACRONYMS.get(lower)
  if (lower === 'node.js') return 'Node.js'
  if (lower === 'next.js') return 'Next.js'
  if (index > 0 && LOWERCASE_CONNECTORS.has(lower)) return lower
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

export const canonicalizeTopicLabel = (rawLabel = '') => {
  if (looksLikeUrlOrDomain(rawLabel)) return ''

  const cleaned = cleanRawTopicPhrase(rawLabel)
  if (!cleaned || looksLikeUrlOrDomain(cleaned)) return ''

  const normalizedSpaces = cleaned
    .toLowerCase()
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!normalizedSpaces || GENERIC_NON_TOPICS.has(normalizedSpaces)) {
    return ''
  }

  if (CANONICAL_ALIASES.has(normalizedSpaces)) {
    return CANONICAL_ALIASES.get(normalizedSpaces)
  }

  // Check stemmed phrase against canonical aliases too (e.g. "autonomous ai agents" / "habit loop")
  const stemmedPhrase = normalizedSpaces
    .split(' ')
    .map(stemTopicWord)
    .join(' ')

  for (const [aliasKey, canonicalValue] of CANONICAL_ALIASES.entries()) {
    const stemmedAlias = aliasKey.split(' ').map(stemTopicWord).join(' ')
    if (stemmedPhrase === stemmedAlias) {
      return canonicalValue
    }
  }

  const words = normalizedSpaces.split(' ').filter(Boolean).slice(0, 5)
  if (words.length === 0) return ''
  if (words.length === 1 && words[0].length < 2) return ''

  return words.map((w, idx) => formatTitleCaseWord(w, idx)).join(' ')
}

export const slugifyTopic = (label = '') => {
  const canonical = canonicalizeTopicLabel(label) || cleanRawTopicPhrase(label)
  return canonical
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

export const getTopicStemSignature = (label = '') => {
  const canonical = canonicalizeTopicLabel(label) || cleanRawTopicPhrase(label)
  const tokens = canonical
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !LOWERCASE_CONNECTORS.has(t))
    .map(stemTopicWord)
    .filter(Boolean)

  return [...new Set(tokens)].sort().join(' ')
}

export const areTopicLabelsEquivalent = (labelA = '', labelB = '') => {
  if (!labelA || !labelB) return false
  const slugA = slugifyTopic(labelA)
  const slugB = slugifyTopic(labelB)
  if (slugA && slugA === slugB) return true

  const sigA = getTopicStemSignature(labelA)
  const sigB = getTopicStemSignature(labelB)
  return Boolean(sigA && sigA === sigB)
}

export const inferParentDomain = (topicTitle = '', entities = [], tags = []) => {
  const corpus = [
    topicTitle,
    ...normalizeStringList(entities),
    ...normalizeStringList(tags),
  ]
    .join(' ')
    .toLowerCase()

  let bestDomain = 'General Knowledge'
  let bestHits = 0

  for (const rule of DOMAIN_RULES) {
    let hits = 0
    for (const kw of rule.keywords) {
      if (kw.length <= 3) {
        const wordRegex = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
        if (wordRegex.test(corpus)) hits += 2
      } else if (corpus.includes(kw)) {
        hits += 2
      }
    }
    if (hits > bestHits) {
      bestHits = hits
      bestDomain = rule.domain
    }
  }

  return bestDomain
}

const looksLikePersonNameOnly = (entity = '', tags = []) => {
  const words = String(entity || '').trim().split(/\s+/)
  if (words.length !== 2) return false
  const lower = entity.toLowerCase()
  if (CANONICAL_ALIASES.has(lower)) return false
  for (const rule of DOMAIN_RULES) {
    if (rule.keywords.some((kw) => lower.includes(kw))) return false
  }
  const tagSet = new Set(tags.map((t) => t.toLowerCase()))
  if (tagSet.has(lower)) return false
  return words.every((w) => /^[A-Z][a-z]{2,}$/.test(w))
}

const CANONICAL_ALIAS_TARGETS = new Set(CANONICAL_ALIASES.values())

export const extractCandidateTopicLabels = (resource = {}) => {
  const rawTags = normalizeStringList(resource.tags)
  const rawEntities = normalizeStringList(resource.keyEntities)
  const candidates = []
  const seenSignatures = new Set()
  let order = 0

  const addCandidate = (raw, baseWeight) => {
    if (looksLikeUrlOrDomain(raw)) return
    const canonical = canonicalizeTopicLabel(raw)
    if (!canonical || looksLikeUrlOrDomain(canonical)) return
    const sig = getTopicStemSignature(canonical)
    if (!sig || seenSignatures.has(sig)) return
    seenSignatures.add(sig)

    let weight = baseWeight
    if (isBroadGenericTopicLabel(canonical)) {
      // Strongly penalize broad umbrella labels like "AI" so specific sub-topics win
      weight = baseWeight * 0.42
    } else if (CANONICAL_ALIAS_TARGETS.has(canonical)) {
      weight = baseWeight + 0.08
    } else if (canonical.includes(' ')) {
      weight = baseWeight + 0.04
    }

    candidates.push({
      title: canonical,
      slug: slugifyTopic(canonical),
      weight,
      order: order++,
    })
  }

  // Prefer conceptual tags and conceptual keyEntities first
  for (const tag of rawTags) {
    addCandidate(tag, 1.0)
  }

  for (const entity of rawEntities) {
    if (looksLikePersonNameOnly(entity, rawTags) && candidates.length > 0) {
      continue
    }
    addCandidate(entity, 0.92)
  }

  // Fallback to person entities if no concept tags/entities existed
  if (candidates.length === 0) {
    for (const entity of rawEntities) {
      addCandidate(entity, 0.75)
    }
  }

  // Check resource title (excluding raw URLs/domains) when no specific sub-topic exists yet
  const rawTitle = String(resource.title || '').trim()
  const titleIsUrl = looksLikeUrlOrDomain(rawTitle)
  const strippedTitle = titleIsUrl
    ? ''
    : rawTitle
        .replace(/(?:https?|ftp):\/\/\S+/gi, ' ')
        .replace(/\bwww\.\S+/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()

  const hasSpecificCandidate = candidates.some((c) => !isBroadGenericTopicLabel(c.title))

  if (strippedTitle && !looksLikeUrlOrDomain(strippedTitle)) {
    const cleanedTitle = cleanRawTopicPhrase(strippedTitle)
    const lowerCleanedTitle = cleanedTitle.toLowerCase()

    // If all existing candidates are broad (e.g. only "AI") or none exist, promote matching canonical sub-topics from title
    if (!hasSpecificCandidate) {
      for (const [aliasKey, canonicalValue] of CANONICAL_ALIASES.entries()) {
        if (lowerCleanedTitle.includes(aliasKey)) {
          addCandidate(canonicalValue, 0.88)
          break
        }
      }
    }

    // Fallback to title domain/keywords only if no tags or keyEntities produced any candidate
    if (candidates.length === 0) {
      const domain = inferParentDomain(strippedTitle, [], [])
      if (domain !== 'General Knowledge') {
        addCandidate(domain.split('&')[0].trim(), 0.7)
      } else {
        const titleWords = cleanedTitle
          .split(/\s+/)
          .filter(
            (w) =>
              w.length > 3 &&
              !LOWERCASE_CONNECTORS.has(w.toLowerCase()) &&
              !GENERIC_NON_TOPICS.has(w.toLowerCase()) &&
              !looksLikeUrlOrDomain(w)
          )
          .slice(0, 3)
          .join(' ')
        if (titleWords && !looksLikeUrlOrDomain(titleWords)) {
          addCandidate(titleWords, 0.6)
        }
      }
    }
  }

  return candidates
    .sort((a, b) => b.weight - a.weight || a.order - b.order)
    .map(({ title, slug, weight }) => ({ title, slug, weight }))
}

const computeSetOverlap = (listA = [], listB = []) => {
  if (listA.length === 0 || listB.length === 0) return 0
  const setA = new Set(listA.map(getTopicStemSignature).filter(Boolean))
  const setB = new Set(listB.map(getTopicStemSignature).filter(Boolean))
  if (setA.size === 0 || setB.size === 0) return 0
  let hits = 0
  for (const item of setA) {
    if (setB.has(item)) hits += 1
  }
  return hits / Math.min(setA.size, setB.size)
}

export const selectTopicsForResource = (resource = {}, existingTopics = []) => {
  const resourceUserId = resource?.userId ? String(resource.userId) : ''
  const userTopics = (Array.isArray(existingTopics) ? existingTopics : []).filter((topic) => {
    if (!topic) return false
    const topicUserId = topic.userId ? String(topic.userId) : ''
    return !resourceUserId || !topicUserId || resourceUserId === topicUserId
  })

  const candidates = extractCandidateTopicLabels(resource)
  const primaryCandidate = candidates[0] || null
  const hasSpecificPrimaryCandidate = Boolean(
    primaryCandidate && !isBroadGenericTopicLabel(primaryCandidate.title)
  )

  const safeTitleForDomain = looksLikeUrlOrDomain(resource.title) ? '' : resource.title || ''
  const resourceDomain = inferParentDomain(
    primaryCandidate?.title || safeTitleForDomain,
    resource.keyEntities,
    resource.tags
  )
  const resourceSignals = [
    ...normalizeStringList(resource.tags),
    ...normalizeStringList(resource.keyEntities),
  ].filter((signal) => !looksLikeUrlOrDomain(signal))

  // Score existing user topics for anti-fragmentation matching
  const scoredExisting = []
  for (const topic of userTopics) {
    let score = 0
    const topicIsBroad = isBroadGenericTopicLabel(topic.title)

    for (const cand of candidates) {
      if (areTopicLabelsEquivalent(topic.title, cand.title) || topic.slug === cand.slug) {
        // Avoid letting a broad topic like "AI" score 0.98 when a specific sub-topic like "AI Agents" is present
        const exactScore =
          topicIsBroad && hasSpecificPrimaryCandidate ? Math.min(0.55, cand.weight) : 0.98
        score = Math.max(score, exactScore)
      }
    }

    const overlap = computeSetOverlap(
      resourceSignals,
      [topic.title, ...normalizeStringList(topic.keyEntities)]
    )
    if (overlap > 0) {
      const overlapScore = 0.45 + overlap * 0.42
      score = Math.max(
        score,
        topicIsBroad && hasSpecificPrimaryCandidate ? overlapScore * 0.6 : overlapScore
      )
    }

    const topicDomain = topic.parentTopic || 'General Knowledge'
    const domainCompatible =
      resourceDomain === 'General Knowledge' ||
      topicDomain === 'General Knowledge' ||
      resourceDomain === topicDomain

    if (
      domainCompatible &&
      Array.isArray(resource.embedding) &&
      Array.isArray(topic.centroidEmbedding) &&
      resource.embedding.length > 0 &&
      resource.embedding.length === topic.centroidEmbedding.length &&
      (!resource.embeddingModel ||
        !topic.embeddingModel ||
        resource.embeddingModel === topic.embeddingModel)
    ) {
      const vecSim = cosineSimilarity(resource.embedding, topic.centroidEmbedding)
      if (vecSim >= TOPIC_VECTOR_MATCH_THRESHOLD) {
        score = Math.max(
          score,
          topicIsBroad && hasSpecificPrimaryCandidate ? vecSim * 0.6 : vecSim
        )
      }
    }

    if (score >= 0.72) {
      scoredExisting.push({ topic, score })
    }
  }

  scoredExisting.sort((a, b) => b.score - a.score)

  const selected = []
  if (scoredExisting.length > 0) {
    const best = scoredExisting[0].topic
    selected.push({
      existingTopic: best,
      title: best.title,
      slug: best.slug,
      parentTopic:
        best.parentTopic ||
        inferParentDomain(best.title, resource.keyEntities, resource.tags),
    })

    if (
      scoredExisting.length > 1 &&
      scoredExisting[1].score >= SECONDARY_TOPIC_MATCH_THRESHOLD &&
      String(scoredExisting[1].topic._id) !== String(best._id)
    ) {
      const second = scoredExisting[1].topic
      selected.push({
        existingTopic: second,
        title: second.title,
        slug: second.slug,
        parentTopic:
          second.parentTopic ||
          inferParentDomain(second.title, resource.keyEntities, resource.tags),
      })
    }
    return selected
  }

  const chosenPrimary = primaryCandidate || {
    title: 'General Notes',
    slug: 'general-notes',
  }
  const parentTopic = inferParentDomain(
    chosenPrimary.title,
    resource.keyEntities,
    resource.tags
  )

  return [
    {
      existingTopic: null,
      title: chosenPrimary.title,
      slug: chosenPrimary.slug || slugifyTopic(chosenPrimary.title) || 'general-notes',
      parentTopic,
    },
  ]
}

export const computeTopicCentroid = (resources = []) => {
  const withVectors = (Array.isArray(resources) ? resources : []).filter(
    (r) => Array.isArray(r?.embedding) && r.embedding.length > 0
  )
  if (withVectors.length === 0) {
    return { centroid: [], embeddingModel: '' }
  }

  const anchorModel = withVectors[0].embeddingModel || ''
  const dim = withVectors[0].embedding.length
  const compatible = withVectors.filter(
    (r) =>
      r.embedding.length === dim &&
      (!anchorModel || !r.embeddingModel || r.embeddingModel === anchorModel)
  )

  const sum = new Array(dim).fill(0)
  for (const r of compatible) {
    for (let i = 0; i < dim; i += 1) {
      sum[i] += Number(r.embedding[i]) || 0
    }
  }

  return {
    centroid: l2Normalize(sum.map((val) => val / compatible.length)),
    embeddingModel: anchorModel,
  }
}

export const buildCitationsList = (resources = []) =>
  resources.map((res, idx) => ({
    index: idx + 1,
    resourceId: res._id,
    title: res.title || 'Untitled',
    type: res.type || 'note',
    platform: res.platform || '',
    channel: res.channel || '',
    siteName: res.siteName || '',
  }))

const formatSourcePacket = (resources = []) =>
  resources
    .map((res, idx) => {
      const num = idx + 1
      const bullets = normalizeStringList(res.summary)
      const entities = normalizeStringList(res.keyEntities)
      const excerpt = String(res.body || res.description || res.transcript || res.extractedText || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 650)

      return [
        `[${num}] Title: ${res.title || 'Untitled'} (${res.type || 'resource'}${res.channel ? ` · ${res.channel}` : res.siteName ? ` · ${res.siteName}` : ''})`,
        bullets.length > 0 ? `Takeaways: ${bullets.join(' | ')}` : '',
        entities.length > 0 ? `Entities: ${entities.join(', ')}` : '',
        excerpt ? `Excerpt: ${excerpt}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')

export const compileLivingNoteMarkdown = ({
  title = '',
  overview = '',
  sections = [],
  citations = [],
}) => {
  const lines = []
  if (title) lines.push(`# ${title}`)
  if (overview) lines.push('', overview)

  sections.forEach((sec, idx) => {
    lines.push('', `## ${idx + 1}. ${sec.heading}`, sec.body)
  })

  if (citations.length > 0) {
    lines.push('', '## Compiled Sources')
    for (const cit of citations) {
      const meta = cit.channel || cit.siteName || cit.type
      lines.push(`- [${cit.index}] ${cit.title}${meta ? ` (${meta})` : ''}`)
    }
  }

  return lines.join('\n').trim()
}

export const buildFallbackLivingNote = (topicTitle = 'Topic', resources = []) => {
  const citations = buildCitationsList(resources)
  if (resources.length === 0) {
    return {
      overview: '',
      sections: [],
      citations: [],
      livingNote: '',
    }
  }

  const overview = `Compiled synthesis across ${resources.length} saved ${
    resources.length === 1 ? 'resource' : 'resources'
  } covering ${topicTitle}.`

  const sections = resources.slice(0, 5).map((res, idx) => {
    const citeNum = idx + 1
    const bullets = normalizeStringList(res.summary)
    const fallbackBody =
      bullets.length > 0
        ? `${bullets.join(' ')} [${citeNum}]`
        : `${String(res.body || res.description || res.extractedText || res.title || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 320)} [${citeNum}]`

    return {
      heading: res.title || `Key Takeaway ${citeNum}`,
      body: fallbackBody.trim(),
      citationResourceIds: [res._id],
    }
  })

  const livingNote = compileLivingNoteMarkdown({
    title: topicTitle,
    overview,
    sections,
    citations,
  })

  return { overview, sections, citations, livingNote }
}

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

export const validateAndNormalizeSynthesis = (rawParsed, resources = [], topicTitle = '') => {
  const citations = buildCitationsList(resources)
  const maxIndex = resources.length

  const overview =
    typeof rawParsed?.overview === 'string' && rawParsed.overview.trim()
      ? rawParsed.overview.trim()
      : `Synthesized insights across ${resources.length} saved ${
          resources.length === 1 ? 'source' : 'sources'
        } on ${topicTitle}.`

  const rawSections = Array.isArray(rawParsed?.sections) ? rawParsed.sections : []
  if (rawSections.length === 0) {
    throw new Error('Synthesis output missing sections array')
  }

  const normalizedSections = []
  for (const sec of rawSections.slice(0, 5)) {
    const heading = String(sec?.heading || '')
      .replace(/^\d+[.)]\s*/, '')
      .trim()
    let body = String(sec?.body || '').trim()
    if (!heading || !body) continue

    // Collect valid [n] indices from both inline markers and explicit citations array
    const citedIndices = new Set()
    const explicitCites = Array.isArray(sec.citations) ? sec.citations : []
    for (const num of explicitCites) {
      const parsedNum = Number(num)
      if (Number.isInteger(parsedNum) && parsedNum >= 1 && parsedNum <= maxIndex) {
        citedIndices.add(parsedNum)
      }
    }

    // Strip any out-of-bounds [99] hallucinated markers while collecting valid [1..maxIndex]
    body = body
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

    if (citedIndices.size === 0 && maxIndex > 0) {
      citedIndices.add(1)
      body = `${body} [1]`
    }

    // Ensure any cited index in citedIndices appears inline in body so UI chips are clickable
    for (const idxNum of citedIndices) {
      if (!body.includes(`[${idxNum}]`)) {
        body = `${body} [${idxNum}]`
      }
    }

    const citationResourceIds = [...citedIndices]
      .sort((a, b) => a - b)
      .map((n) => resources[n - 1]?._id)
      .filter(Boolean)

    normalizedSections.push({
      heading,
      body,
      citationResourceIds,
    })
  }

  if (normalizedSections.length === 0) {
    throw new Error('No valid sections remained after normalization')
  }

  const livingNote = compileLivingNoteMarkdown({
    title: topicTitle,
    overview,
    sections: normalizedSections,
    citations,
  })

  return {
    overview,
    sections: normalizedSections,
    citations,
    livingNote,
  }
}

export const evaluateTopicDelta = async (
  { topic, resources = [], newResources = [] },
  { askGroqImpl = askGroq } = {}
) => {
  if (!topic?.sections?.length || newResources.length === 0) {
    return {
      addsNewInsights: true,
      noveltyScore: 1,
      reasoning: 'Initial synthesis required for topic.',
      integrationPlan: 'Synthesize structured thematic sections citing all linked sources.',
    }
  }

  const currentSectionsText = topic.sections
    .map((s, idx) => `${idx + 1}. ${s.heading}: ${s.body}`)
    .join('\n')

  const indexById = new Map(resources.map((r, i) => [String(r._id), i + 1]))
  const incomingPacket = newResources
    .map((r) => {
      const idx = indexById.get(String(r._id)) || resources.length
      const bullets = normalizeStringList(r.summary).join(' | ')
      const snippet = String(r.body || r.description || r.transcript || '').slice(0, 500)
      return `[${idx}] ${r.title}: ${bullets || snippet}`
    })
    .join('\n\n')

  const prompt = `You are the Evaluator in an Evaluator-Optimizer knowledge synthesis pipeline for the topic "${topic.title}".

Existing Living Concept Note:
Overview: ${topic.overview || ''}
Sections:
${currentSectionsText}

Incoming Resource(s):
${incomingPacket}

Decide whether the incoming resource(s) contribute genuinely new insights, concrete examples, architectural trade-offs, or distinct perspectives not yet captured in the Existing Living Concept Note.

Return ONLY valid JSON with no markdown fences:
{"addsNewInsights": true, "noveltyScore": 0.85, "reasoning": "One concise sentence explaining what is new or why it is redundant", "integrationPlan": "Concise instruction on how the Optimizer should merge or refine sections while keeping prior citations"}`

  const raw = await askGroqImpl(prompt, { temperature: 0.1 })
  const parsed = parseJsonObjectLoose(raw)

  return {
    addsNewInsights: Boolean(parsed.addsNewInsights),
    noveltyScore: Number.isFinite(Number(parsed.noveltyScore))
      ? Math.max(0, Math.min(1, Number(parsed.noveltyScore)))
      : parsed.addsNewInsights
        ? 0.8
        : 0.1,
    reasoning:
      typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
        ? parsed.reasoning.trim().slice(0, 300)
        : '',
    integrationPlan:
      typeof parsed.integrationPlan === 'string' && parsed.integrationPlan.trim()
        ? parsed.integrationPlan.trim().slice(0, 400)
        : 'Integrate novel insights cleanly and preserve existing citations.',
  }
}

export const optimizeLivingConceptNote = async (
  { topicTitle, existingTopic = null, evaluation = null, resources = [] },
  { askGroqImpl = askGroq } = {}
) => {
  const sourcePacket = formatSourcePacket(resources)
  const hasExisting = Boolean(existingTopic?.sections?.length)

  const existingContext = hasExisting
    ? `Current Living Concept Note to refine:
Overview: ${existingTopic.overview || ''}
Current Sections:
${existingTopic.sections.map((s, i) => `${i + 1}. ${s.heading}: ${s.body}`).join('\n')}

Evaluator Assessment: ${evaluation?.reasoning || ''}
Integration Plan: ${evaluation?.integrationPlan || 'Merge new insights cleanly while preserving valid citations.'}
`
    : ''

  const prompt = `You are the Optimizer in an Evaluator-Optimizer synthesis loop maintaining a Living Concept Note on "${topicTitle}".

${existingContext}
Numbered Grounded Sources (cite ONLY valid indices [1] through [${resources.length}]):
${sourcePacket}

Requirements:
1. "overview": 1-2 crisp sentences distilling the core thesis across the saved sources.
2. "sections": 2 to 4 cohesive thematic sections (merge overlapping ideas across sources rather than listing one source per section when multiple sources exist).
3. Every section "body" MUST stay strictly grounded in the provided sources and include inline bracket citations like [1] or [1] [2] matching the numbered sources above.
4. Preserve important insights and citations from earlier sources alongside new insights.

Return ONLY valid JSON with no markdown fences:
{
  "overview": "Concise synthesis overview.",
  "sections": [
    {
      "heading": "Thematic Section Heading",
      "body": "Synthesized explanation grounded in sources [1] and refined by [2].",
      "citations": [1, 2]
    }
  ]
}`

  const raw = await askGroqImpl(prompt, { temperature: 0.2 })
  const parsed = parseJsonObjectLoose(raw)
  return validateAndNormalizeSynthesis(parsed, resources, topicTitle)
}

const collectMergedKeyEntities = (resources = []) => {
  const seen = new Set()
  const merged = []
  for (const r of resources) {
    for (const entity of normalizeStringList(r.keyEntities)) {
      const key = entity.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(entity)
      if (merged.length >= 12) return merged
    }
  }
  return merged
}

export const synthesizeTopicById = async (topicId, options = {}) => {
  const { force = false, deps = {} } = options
  const TopicModel = deps.TopicNote || TopicNote
  const ResourceModel = deps.Resource || Resource
  const emit = deps.emitToUser || emitToUser
  const askGroqImpl = deps.askGroq || askGroq

  if (!topicId) return null

  try {
    const topicQuery = TopicModel.findById(topicId)
    const topic =
      typeof topicQuery?.select === 'function'
        ? await topicQuery.select('+centroidEmbedding')
        : await topicQuery

    if (!topic) return null

    const resourceQuery = ResourceModel.find({
      _id: { $in: topic.resourceIds || [] },
      userId: topic.userId,
    }).sort({ createdAt: 1 })

    const resources =
      typeof resourceQuery?.select === 'function'
        ? await resourceQuery.select('+embedding')
        : await resourceQuery

    if (!resources || resources.length === 0) {
      await TopicModel.findByIdAndDelete(topic._id)
      emit(topic.userId, 'topic:deleted', { id: String(topic._id) })
      return null
    }

    const validIds = resources.map((r) => r._id)
    const { centroid, embeddingModel } = computeTopicCentroid(resources)
    const keyEntities = collectMergedKeyEntities(resources)
    const citations = buildCitationsList(resources)

    const previouslyCitedIds = new Set(
      (topic.citations || []).map((c) => String(c.resourceId))
    )
    const unmergedResources = resources.filter(
      (r) => !previouslyCitedIds.has(String(r._id))
    )

    const isIncremental =
      !force &&
      Array.isArray(topic.sections) &&
      topic.sections.length > 0 &&
      unmergedResources.length > 0

    let synthesized = null
    let decision = force || !topic.sections?.length ? 'initial' : 'merged'
    let reasoning = ''

    try {
      if (isIncremental) {
        const evaluation = await evaluateTopicDelta(
          { topic, resources, newResources: unmergedResources },
          { askGroqImpl }
        )
        reasoning = evaluation.reasoning

        if (!evaluation.addsNewInsights) {
          const updatedRedundant = await TopicModel.findByIdAndUpdate(
            topic._id,
            {
              $set: {
                resourceIds: validIds,
                resourceCount: validIds.length,
                citations,
                keyEntities,
                centroidEmbedding: centroid,
                embeddingModel,
                synthesisStatus: 'ready',
                lastEvaluatorDecision: 'skipped_redundant',
                lastEvaluatorReasoning: reasoning,
                lastSynthesizedAt: new Date(),
              },
            },
            { returnDocument: 'after' }
          )
          if (updatedRedundant) {
            emit(updatedRedundant.userId, 'topic:updated', updatedRedundant)
          }
          return updatedRedundant
        }

        synthesized = await optimizeLivingConceptNote(
          {
            topicTitle: topic.title,
            existingTopic: topic,
            evaluation,
            resources,
          },
          { askGroqImpl }
        )
        decision = 'merged'
      } else {
        synthesized = await optimizeLivingConceptNote(
          {
            topicTitle: topic.title,
            existingTopic: force ? null : topic,
            evaluation: null,
            resources,
          },
          { askGroqImpl }
        )
        decision = topic.sections?.length && !force ? 'merged' : 'initial'
      }
    } catch (llmErr) {
      console.warn(
        `Topic synthesis fallback for "${topic.title}" (${topic._id}): ${llmErr.message}`
      )
      synthesized = buildFallbackLivingNote(topic.title, resources)
      decision = 'fallback'
      reasoning = 'Compiled directly from resource summaries (LLM synthesis unavailable).'
    }

    const updated = await TopicModel.findByIdAndUpdate(
      topic._id,
      {
        $set: {
          overview: synthesized.overview,
          sections: synthesized.sections,
          citations: synthesized.citations,
          livingNote: synthesized.livingNote,
          keyEntities,
          resourceIds: validIds,
          resourceCount: validIds.length,
          centroidEmbedding: centroid,
          embeddingModel,
          synthesisStatus: 'ready',
          lastEvaluatorDecision: decision,
          lastEvaluatorReasoning: reasoning,
          lastSynthesizedAt: new Date(),
        },
      },
      { returnDocument: 'after' }
    )

    if (updated) {
      emit(updated.userId, 'topic:updated', updated)
    }
    return updated
  } catch (error) {
    console.error(`Failed to synthesize topic ${topicId}:`, error.message)
    try {
      const failed = await TopicModel.findByIdAndUpdate(
        topicId,
        { $set: { synthesisStatus: 'failed' } },
        { returnDocument: 'after' }
      )
      if (failed) {
        emit(failed.userId, 'topic:updated', failed)
      }
      return failed
    } catch {
      return null
    }
  }
}

export const syncResourceTopicsAndSynthesize = async (resourceId, options = {}) => {
  const { deps = {} } = options
  const TopicModel = deps.TopicNote || TopicNote
  const ResourceModel = deps.Resource || Resource
  const emit = deps.emitToUser || emitToUser

  if (!resourceId) return null

  const resQuery = ResourceModel.findById(resourceId)
  const resource =
    typeof resQuery?.select === 'function'
      ? await resQuery.select('+embedding')
      : await resQuery

  if (!resource) return null

  const existingQuery = TopicModel.find({ userId: resource.userId })
  const existingTopics =
    typeof existingQuery?.select === 'function'
      ? await existingQuery.select('+centroidEmbedding')
      : await existingQuery

  const chosenTopics = selectTopicsForResource(resource, existingTopics)
  const assignedTopicDocs = []

  for (const choice of chosenTopics) {
    let topicDoc = choice.existingTopic

    if (!topicDoc) {
      try {
        topicDoc = await TopicModel.findOneAndUpdate(
          { userId: resource.userId, slug: choice.slug },
          {
            $setOnInsert: {
              userId: resource.userId,
              title: choice.title,
              slug: choice.slug,
              parentTopic: choice.parentTopic,
              hierarchyPath: [choice.parentTopic, choice.title],
              synthesisStatus: 'pending',
            },
            $addToSet: { resourceIds: resource._id },
          },
          { upsert: true, returnDocument: 'after' }
        )
      } catch {
        topicDoc = await TopicModel.findOne({
          userId: resource.userId,
          slug: choice.slug,
        })
      }
    }

    if (!topicDoc) continue

    const existingIdSet = new Set(
      (topicDoc.resourceIds || []).map((id) => String(id))
    )
    const wasAlreadyMember = existingIdSet.has(String(resource._id))
    const nextResourceIds = wasAlreadyMember
      ? topicDoc.resourceIds
      : [...(topicDoc.resourceIds || []), resource._id]

    const needsSynthesis =
      !wasAlreadyMember ||
      !Array.isArray(topicDoc.sections) ||
      topicDoc.sections.length === 0 ||
      topicDoc.synthesisStatus === 'idle' ||
      topicDoc.synthesisStatus === 'failed'

    if (needsSynthesis) {
      const pendingTopic = await TopicModel.findByIdAndUpdate(
        topicDoc._id,
        {
          $set: {
            resourceIds: nextResourceIds,
            resourceCount: nextResourceIds.length,
            synthesisStatus: 'pending',
          },
        },
        { returnDocument: 'after' }
      )
      if (pendingTopic) {
        emit(pendingTopic.userId, 'topic:updated', pendingTopic)
        topicDoc = pendingTopic
      }
    }

    assignedTopicDocs.push({ topicDoc, needsSynthesis })
  }

  if (assignedTopicDocs.length > 0) {
    const topicIds = assignedTopicDocs.map((entry) => entry.topicDoc._id)
    const primaryTopic = assignedTopicDocs[0].topicDoc.title || ''
    const updatedResource = await ResourceModel.findByIdAndUpdate(
      resource._id,
      { $set: { topicIds, primaryTopic } },
      { returnDocument: 'after' }
    )
    if (updatedResource) {
      emit(updatedResource.userId, 'resource:updated', updatedResource)
    }
  }

  const synthesizedTopics = []
  for (const { topicDoc, needsSynthesis } of assignedTopicDocs) {
    if (needsSynthesis) {
      const result = await synthesizeTopicById(topicDoc._id, { deps })
      if (result) synthesizedTopics.push(result)
    } else {
      synthesizedTopics.push(topicDoc)
    }
  }

  return synthesizedTopics
}

export const enqueueConceptSynthesisForResource = (resourceOrId, options = {}) => {
  const resourceId =
    typeof resourceOrId === 'string'
      ? resourceOrId
      : resourceOrId?._id?.toString?.() || ''

  if (!resourceId) return false
  if (inFlightResourceTopicIds.has(resourceId)) return false

  inFlightResourceTopicIds.add(resourceId)

  setImmediate(() => {
    topicQueueLimit(() => syncResourceTopicsAndSynthesize(resourceId, options))
      .catch((err) => {
        console.error(`Topic clustering queue error for resource ${resourceId}:`, err.message)
      })
      .finally(() => {
        inFlightResourceTopicIds.delete(resourceId)
      })
  })

  return true
}

export const enqueueTopicSynthesisById = (topicOrId, options = {}) => {
  const topicId =
    typeof topicOrId === 'string'
      ? topicOrId
      : topicOrId?._id?.toString?.() || ''

  if (!topicId) return false
  if (inFlightTopicSynthIds.has(topicId)) return false

  inFlightTopicSynthIds.add(topicId)

  setImmediate(() => {
    topicQueueLimit(() => synthesizeTopicById(topicId, options))
      .catch((err) => {
        console.error(`Topic synthesis queue error for topic ${topicId}:`, err.message)
      })
      .finally(() => {
        inFlightTopicSynthIds.delete(topicId)
      })
  })

  return true
}

export const removeResourceFromTopics = async (
  resourceId,
  userId,
  { TopicModel = TopicNote, emit = emitToUser } = {}
) => {
  if (!resourceId || !userId) return

  const affected = await TopicModel.find({
    userId,
    resourceIds: resourceId,
  })

  for (const topic of affected) {
    const remainingIds = (topic.resourceIds || []).filter(
      (id) => String(id) !== String(resourceId)
    )

    if (remainingIds.length === 0) {
      await TopicModel.findByIdAndDelete(topic._id)
      emit(userId, 'topic:deleted', { id: String(topic._id) })
      continue
    }

    const filteredCitations = (topic.citations || [])
      .filter((c) => String(c.resourceId) !== String(resourceId))
      .map((c, idx) => ({ ...c.toObject?.() ?? c, index: idx + 1 }))

    const updated = await TopicModel.findByIdAndUpdate(
      topic._id,
      {
        $set: {
          resourceIds: remainingIds,
          resourceCount: remainingIds.length,
          citations: filteredCitations,
        },
      },
      { returnDocument: 'after' }
    )
    if (updated) {
      emit(userId, 'topic:updated', updated)
    }
  }
}

export const rebuildUserTopicTree = async (
  userId,
  {
    force = false,
    limit = 60,
    TopicModel = TopicNote,
    ResourceModel = Resource,
    enqueueImpl = enqueueConceptSynthesisForResource,
    enqueueTopicImpl = enqueueTopicSynthesisById,
  } = {}
) => {
  if (!userId) return { queuedResources: 0, queuedTopics: 0 }

  if (force) {
    await TopicModel.deleteMany({ userId })
    await ResourceModel.updateMany(
      { userId },
      { $set: { topicIds: [], primaryTopic: '' } }
    )
  }

  const filter = {
    userId,
    ingestionStatus: { $ne: 'pending' },
  }
  if (!force) {
    filter.$or = [
      { topicIds: { $exists: false } },
      { topicIds: { $size: 0 } },
      { primaryTopic: { $in: ['', null] } },
    ]
  }

  const unclustered = await ResourceModel.find(filter)
    .sort({ createdAt: 1 })
    .limit(Math.max(1, Math.min(150, Number(limit) || 60)))
    .select('_id')

  let queuedResources = 0
  for (const doc of unclustered) {
    if (enqueueImpl(doc._id.toString())) {
      queuedResources += 1
    }
  }

  let queuedTopics = 0
  if (!force && queuedResources === 0) {
    const staleTopics = await TopicModel.find({
      userId,
      $or: [
        { synthesisStatus: { $in: ['idle', 'failed'] } },
        { sections: { $size: 0 } },
      ],
    }).select('_id')

    for (const t of staleTopics) {
      if (enqueueTopicImpl(t._id.toString(), { force: true })) {
        queuedTopics += 1
      }
    }
  }

  return { queuedResources, queuedTopics }
}

export const maybeTriggerTopicBackfill = (userId) => {
  if (!userId) return
  const key = String(userId)
  const last = recentTopicBackfillByUser.get(key) || 0
  if (Date.now() - last < TOPIC_BACKFILL_COOLDOWN_MS) return
  recentTopicBackfillByUser.set(key, Date.now())

  setImmediate(() => {
    rebuildUserTopicTree(userId, { force: false, limit: 25 }).catch(() => {})
  })
}

export const buildTopicTreeGroups = (topics = []) => {
  const groupMap = new Map()

  for (const topic of topics) {
    const plain = typeof topic?.toJSON === 'function' ? topic.toJSON() : { ...topic }
    const parent = plain.parentTopic || 'General Knowledge'
    if (!groupMap.has(parent)) {
      groupMap.set(parent, {
        parentTopic: parent,
        topics: [],
        resourceIdSet: new Set(),
      })
    }
    const group = groupMap.get(parent)
    group.topics.push(plain)
    for (const rid of plain.resourceIds || []) {
      group.resourceIdSet.add(String(rid))
    }
  }

  const groups = Array.from(groupMap.values()).map((g) => ({
    parentTopic: g.parentTopic,
    topicCount: g.topics.length,
    sourceCount: g.resourceIdSet.size,
    topics: g.topics.sort((a, b) => (b.resourceCount || 0) - (a.resourceCount || 0)),
  }))

  groups.sort((a, b) => b.sourceCount - a.sourceCount || a.parentTopic.localeCompare(b.parentTopic))
  return groups
}
