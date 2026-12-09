import test from 'node:test'
import assert from 'node:assert/strict'
import {
  askVaultCopilot,
  formatCopilotTelegramReply,
  planSubQueries,
  retrieveMultiHopEvidence,
  shouldDecomposeQuestion,
  validateCopilotSynthesis,
} from '../services/copilotAgent.js'

const makeFindMock = (docs) => ({
  find: ({ userId }) => {
    const filtered = docs.filter((d) => String(d.userId) === String(userId))
    return {
      sort: () => ({
        limit: () => ({
          select: async () => filtered,
        }),
      }),
    }
  },
})

test('shouldDecomposeQuestion and planSubQueries skip simple queries and gracefully fall back on Groq error', async () => {
  assert.equal(shouldDecomposeQuestion('What is HNSW?'), false)
  assert.equal(
    shouldDecomposeQuestion('How do AI agent harnesses connect with rate limiting and hybrid RAG?'),
    true
  )

  // Simple direct question skips Groq call completely
  let groqCalled = 0
  const simplePlan = await planSubQueries('What is HNSW?', {
    groqAvailable: true,
    askGroqImpl: async () => {
      groqCalled += 1
      return '{"subQueries":["HNSW"]}'
    },
  })
  assert.equal(groqCalled, 0)
  assert.deepEqual(simplePlan, { subQueries: ['What is HNSW?'], decomposed: false })

  // Complex question decomposes and deduplicates/caps to 3 sub-queries
  const complexPlan = await planSubQueries(
    'Compare AI agent harnesses vs rate limiting and consistent hashing',
    {
      groqAvailable: true,
      askGroqImpl: async () =>
        JSON.stringify({
          subQueries: [
            'AI agent harness verification',
            'AI agent harness verification',
            'LLM gateway rate limiting',
            'consistent hashing distributed cache',
            'extra fourth query ignored',
          ],
        }),
    }
  )
  assert.equal(complexPlan.decomposed, true)
  assert.equal(complexPlan.subQueries.length, 3)

  // Groq failure falls back cleanly to original question
  const fallbackPlan = await planSubQueries(
    'Compare AI agent harnesses vs rate limiting in production',
    {
      groqAvailable: true,
      askGroqImpl: async () => {
        throw new Error('Groq 429 rate limited')
      },
    }
  )
  assert.equal(fallbackPlan.decomposed, false)
  assert.deepEqual(fallbackPlan.subQueries, [
    'Compare AI agent harnesses vs rate limiting in production',
  ])
})

test('retrieveMultiHopEvidence deduplicates across sub-queries, expands 1-hop graph neighbors, and enforces user isolation', async () => {
  const resources = [
    {
      _id: 'r1',
      userId: 'u1',
      type: 'video',
      platform: 'youtube',
      title: 'Building Reliable AI Agent Harnesses',
      channel: 'AI Engineering Weekly',
      summary: ['Wrap tool loops in deterministic schema checks and retry budgets.'],
      keyEntities: ['Agent Harness', 'Retry Budgets'],
      tags: ['ai-agents'],
      primaryTopic: 'AI Agents',
      topicIds: ['t1'],
      relatedResources: [{ resourceId: 'r2', similarity: 0.89 }],
      chunks: [
        {
          chunkIndex: 0,
          source: 'transcript',
          text: 'Deterministic harnesses enforce bounded loops and schema verification.',
          embedding: [0.95, 0.31, 0],
        },
      ],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0.95, 0.31, 0],
    },
    {
      _id: 'r2',
      userId: 'u1',
      type: 'note',
      title: 'Rate Limiting & Backpressure for LLM Gateways',
      body: 'Use dual RPM/TPM token buckets and jittered backoff on 429 errors.',
      summary: ['Isolate background queues and cap retry budgets under burst load.'],
      keyEntities: ['Token Bucket', 'Backpressure'],
      tags: ['system-design'],
      primaryTopic: 'System Design',
      topicIds: [],
      relatedResources: [],
      chunks: [
        {
          chunkIndex: 0,
          source: 'body',
          text: 'Dual token buckets prevent runaway LLM gateway throttling.',
          embedding: [0.2, 0.98, 0],
        },
      ],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0.2, 0.98, 0],
    },
    {
      _id: 'r-other',
      userId: 'u2',
      type: 'note',
      title: 'Other User Secret Agent Harness',
      body: 'Private vault item that must never leak across users.',
      tags: ['ai-agents'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [1, 0, 0],
    },
  ]

  const topics = [
    {
      _id: 't1',
      userId: 'u1',
      title: 'AI Agents',
      parentTopic: 'AI & Machine Learning',
      overview: 'Synthesized guide on reliable agent loops and verification.',
      sections: [
        {
          heading: 'Bounded Execution',
          body: 'Combine deterministic schema checks with retry budgets [1].',
        },
      ],
      keyEntities: ['Agent Harness', 'Retry Budgets'],
      resourceIds: ['r1'],
      resourceCount: 1,
      embeddingModel: 'gemini-embedding-001',
      centroidEmbedding: [0.92, 0.39, 0],
    },
  ]

  const { evidence, stats } = await retrieveMultiHopEvidence({
    userId: 'u1',
    question: 'How do AI agent harnesses handle retries?',
    subQueries: ['AI agent harnesses', 'agent harness verification'],
    deps: {
      Resource: makeFindMock(resources),
      TopicNote: makeFindMock(topics),
      embedQuery: async () => ({
        ok: true,
        model: 'gemini-embedding-001',
        vector: [0.96, 0.28, 0],
      }),
    },
  })

  // Enforces user isolation (r-other never appears)
  assert.equal(evidence.some((e) => e.id === 'r-other'), false)
  // Deduplicates r1 even though both sub-queries matched it
  assert.equal(evidence.filter((e) => e.id === 'r1').length, 1)
  // Expands 1-hop related resource r2 via r1.relatedResources
  const expandedR2 = evidence.find((e) => e.id === 'r2')
  assert.ok(expandedR2)
  assert.equal(expandedR2.hop, 2)
  // Includes Living Concept Note t1
  assert.ok(evidence.some((e) => e.kind === 'topic' && e.id === 't1'))
  assert.equal(stats.hops, 2)
  assert.equal(stats.expandedResources, 1)
})

test('validateCopilotSynthesis maps valid citations strictly and strips out-of-bounds markers', () => {
  const evidence = [
    {
      index: 1,
      kind: 'resource',
      id: 'r1',
      title: 'Hybrid RAG Guide',
      subtitle: 'anthropic.com',
      type: 'link',
      platform: '',
      url: 'https://anthropic.com/rag',
      primaryTopic: 'RAG & Vector Search',
      hop: 1,
      score: 0.91,
      snippet: 'Reciprocal Rank Fusion combines BM25 with dense vectors.',
    },
    {
      index: 2,
      kind: 'topic',
      id: 't1',
      title: 'RAG & Vector Search',
      subtitle: 'AI & Machine Learning · 2 sources',
      type: 'topic',
      platform: '',
      url: '',
      primaryTopic: 'RAG & Vector Search',
      hop: 2,
      score: 0.78,
      snippet: 'HNSW layers skip links above dense local neighborhoods.',
    },
  ]

  const validated = validateCopilotSynthesis(
    {
      answer: 'Hybrid RAG fuses BM25 and dense vectors [1] [99] using HNSW graphs [2].',
      confidence: 'high',
      insufficientEvidence: false,
      citedIndices: [1, 2, 99],
      followUpQuestions: ['How should chunk overlap be tuned?'],
    },
    evidence,
    ['RAG & Vector Search']
  )

  assert.equal(validated.answer.includes('[99]'), false)
  assert.equal(validated.answer.includes('[1]'), true)
  assert.equal(validated.answer.includes('[2]'), true)
  assert.equal(validated.citations.length, 2)
  assert.equal(validated.citations[0].id, 'r1')
  assert.equal(validated.citations[1].kind, 'topic')
  assert.equal(validated.confidence, 'high')
})

test('askVaultCopilot enforces low-evidence refusal without calling Groq synthesis and formats Telegram replies', async () => {
  const resources = [
    {
      _id: 'r1',
      userId: 'u1',
      type: 'note',
      title: 'Consistent Hashing & Redis Shards',
      body: 'Virtual nodes rebalance distributed cache keys smoothly.',
      tags: ['system-design', 'caching'],
      keyEntities: ['Consistent Hashing', 'Redis'],
      chunks: [
        {
          chunkIndex: 0,
          source: 'body',
          text: 'Virtual nodes rebalance distributed cache keys smoothly.',
          embedding: [1, 0, 0],
        },
      ],
      embeddingModel: 'gemini-embedding-001',
      embedding: [1, 0, 0],
    },
  ]

  // 1. Unrelated question triggers low-evidence refusal guardrail and skips Groq synthesis
  let synthesisCalls = 0
  const refused = await askVaultCopilot(
    { userId: 'u1', question: 'What is the best sourdough bread hydration ratio?' },
    {
      deps: {
        Resource: makeFindMock(resources),
        TopicNote: makeFindMock([]),
        embedQuery: async () => ({ ok: true, model: 'gemini-embedding-001', vector: [0, 1, 0] }),
        askGroq: async () => {
          synthesisCalls += 1
          return '{}'
        },
      },
    }
  )

  assert.equal(synthesisCalls, 0)
  assert.equal(refused.insufficientEvidence, true)
  assert.equal(refused.confidence, 'low')
  assert.match(refused.answer, /Insufficient evidence in vault/i)
  assert.deepEqual(refused.citations, [])

  // 2. Grounded question runs synthesis and formats concise Telegram reply
  const grounded = await askVaultCopilot(
    { userId: 'u1', question: 'How does consistent hashing help Redis?' },
    {
      deps: {
        Resource: makeFindMock(resources),
        TopicNote: makeFindMock([]),
        embedQuery: async () => ({ ok: true, model: 'gemini-embedding-001', vector: [0.99, 0.1, 0] }),
        askGroq: async () =>
          JSON.stringify({
            answer: 'Consistent hashing uses virtual nodes to rebalance Redis shards smoothly [1].',
            confidence: 'high',
            insufficientEvidence: false,
            citedIndices: [1],
            followUpQuestions: ['How does singleflight prevent cache stampedes?'],
          }),
      },
    }
  )

  assert.equal(grounded.insufficientEvidence, false)
  assert.equal(grounded.confidence, 'high')
  assert.equal(grounded.citations.length, 1)
  assert.ok(grounded.trace.steps.length > 0)

  const tgReply = formatCopilotTelegramReply(grounded)
  assert.match(tgReply, /Second Brain Copilot/)
  assert.match(tgReply, /\[1\]/)
  assert.match(tgReply, /Consistent Hashing & Redis Shards/)
})
