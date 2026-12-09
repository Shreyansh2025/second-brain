import test from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import TopicNote from '../models/TopicNote.js'
import Resource from '../models/Resource.js'
import { indexResource } from '../services/semanticIndexer.js'
import {
  areTopicLabelsEquivalent,
  canonicalizeTopicLabel,
  extractCandidateTopicLabels,
  inferParentDomain,
  isBroadGenericTopicLabel,
  looksLikeUrlOrDomain,
  removeResourceFromTopics,
  selectTopicsForResource,
  slugifyTopic,
  syncResourceTopicsAndSynthesize,
  synthesizeTopicById,
  validateAndNormalizeSynthesis,
} from '../services/conceptSynthesizer.js'

test('TopicNote and Resource Phase 3 schema fields default cleanly and strip centroid vectors', () => {
  const userId = new mongoose.Types.ObjectId()
  const resId = new mongoose.Types.ObjectId()

  const topic = new TopicNote({
    userId,
    title: 'AI Agents',
    slug: 'ai-agents',
    parentTopic: 'AI & Machine Learning',
    hierarchyPath: ['AI & Machine Learning', 'AI Agents'],
    resourceIds: [resId],
    resourceCount: 1,
    centroidEmbedding: [0.6, 0.8],
    synthesisStatus: 'ready',
  })

  assert.equal(topic.validateSync(), undefined)
  const json = topic.toJSON()
  assert.equal(json.centroidEmbedding, undefined)
  assert.equal(json.title, 'AI Agents')
  assert.equal(json.resourceCount, 1)

  const resDoc = new Resource({
    userId,
    type: 'note',
    title: 'Agent note',
    topicIds: [topic._id],
    primaryTopic: 'AI Agents',
  })
  assert.equal(resDoc.validateSync(), undefined)
  assert.equal(resDoc.primaryTopic, 'AI Agents')
  assert.equal(resDoc.topicIds.length, 1)
})

test('canonicalizeTopicLabel and areTopicLabelsEquivalent prevent duplicate fragmented topics', () => {
  assert.equal(canonicalizeTopicLabel('AI Agent'), 'AI Agents')
  assert.equal(canonicalizeTopicLabel('ai-agents'), 'AI Agents')
  assert.equal(canonicalizeTopicLabel('Agentic AI'), 'AI Agents')
  assert.equal(slugifyTopic('AI Agent'), 'ai-agents')

  // General singular/plural stem equivalence
  assert.equal(
    areTopicLabelsEquivalent('Distributed Microservice', 'Distributed Microservices'),
    true
  )
  assert.equal(areTopicLabelsEquivalent('Knowledge Graph', 'knowledge-graphs'), true)
  assert.equal(areTopicLabelsEquivalent('React', 'Stoicism'), false)

  // Generic meta words are filtered out
  assert.equal(canonicalizeTopicLabel('youtube'), '')
  assert.equal(canonicalizeTopicLabel('article'), '')

  // Parent domain classification
  assert.equal(inferParentDomain('AI Agents', ['LLM', 'Eval Harness'], ['ai']), 'AI & Machine Learning')
  assert.equal(inferParentDomain('System Design', ['Redis', 'Databases'], ['backend']), 'Software & System Design')
  assert.equal(inferParentDomain('Stoicism', ['Marcus Aurelius'], ['discipline']), 'Mindset & Personal Mastery')
})

test('selectTopicsForResource merges into existing canonical/semantic topics and enforces user isolation', () => {
  const existingTopics = [
    {
      _id: 'topic-user-a-agents',
      userId: 'user-a',
      title: 'AI Agents',
      slug: 'ai-agents',
      parentTopic: 'AI & Machine Learning',
      keyEntities: ['Agent Harness', 'Episodic Memory'],
      embeddingModel: 'gemini-embedding-001',
      centroidEmbedding: [0.96, 0.28, 0],
    },
    {
      _id: 'topic-other-user',
      userId: 'user-b',
      title: 'Stoicism',
      slug: 'stoicism',
      parentTopic: 'Mindset & Personal Mastery',
      keyEntities: ['Marcus Aurelius'],
      embeddingModel: 'gemini-embedding-001',
      centroidEmbedding: [1, 0, 0],
    },
  ]

  // 1. Matches existing topic via singular/alias tag ("ai-agent" -> "AI Agents")
  const aliasSelected = selectTopicsForResource(
    {
      userId: 'user-a',
      title: 'Building Bounded Loops',
      tags: ['ai-agent'],
      keyEntities: ['Tool Verification'],
    },
    existingTopics
  )
  assert.equal(aliasSelected.length, 1)
  assert.equal(aliasSelected[0].existingTopic?._id, 'topic-user-a-agents')

  // 2. Matches existing topic via semantic vector centroid similarity even with distinct tags
  const vectorSelected = selectTopicsForResource(
    {
      userId: 'user-a',
      title: 'Autonomous Execution Guardrails',
      tags: ['guardrails'],
      keyEntities: ['Execution Loop'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0.95, 0.31, 0],
    },
    existingTopics
  )
  assert.equal(vectorSelected[0].existingTopic?._id, 'topic-user-a-agents')

  // 3. Never matches another user's topic even with identical tags & vectors
  const isolatedSelected = selectTopicsForResource(
    {
      userId: 'user-a',
      title: 'Meditations Reflections',
      tags: ['stoicism'],
      keyEntities: ['Marcus Aurelius'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [1, 0, 0],
    },
    existingTopics
  )
  assert.equal(isolatedSelected[0].existingTopic, null)
  assert.equal(isolatedSelected[0].title, 'Stoicism')
})

test('extractCandidateTopicLabels filters raw URLs, domains, and URL slugs while preserving tech names', () => {
  assert.equal(looksLikeUrlOrDomain('https://openai.com/blog/agents'), true)
  assert.equal(looksLikeUrlOrDomain('http://example.com/page'), true)
  assert.equal(looksLikeUrlOrDomain('www.youtube.com/watch?v=dQw4w9WgXcQ'), true)
  assert.equal(looksLikeUrlOrDomain('docs.python.org/3/library'), true)
  assert.equal(looksLikeUrlOrDomain('how-to-build-ai-agents-in-production'), true)
  assert.equal(looksLikeUrlOrDomain('Node.js'), false)
  assert.equal(looksLikeUrlOrDomain('Next.js'), false)
  assert.equal(looksLikeUrlOrDomain('HTTP Caching'), false)

  // Untitled link with URL title and URL-like tags/entities never becomes a URL topic node
  const untitledLinkCandidates = extractCandidateTopicLabels({
    title: 'https://www.reddit.com/r/MachineLearning/comments/abc123/some-post',
    tags: ['https://example.com', 'www.github.com', 'how-to-build-an-agent-from-scratch'],
    keyEntities: ['openai.com/index', 'dQw4w9WgXcQ'],
  })
  assert.deepEqual(untitledLinkCandidates, [])

  const untitledSelection = selectTopicsForResource(
    {
      userId: 'user-a',
      title: 'https://example.com/posts/2026/04/my-untitled-link',
      tags: [],
      keyEntities: [],
    },
    []
  )
  assert.equal(untitledSelection[0].title, 'General Notes')

  // Legitimate dotted tech topics remain intact
  const nodeCandidates = extractCandidateTopicLabels({
    title: 'Scaling Node.js APIs',
    tags: ['node.js', 'www.medium.com'],
    keyEntities: ['HTTP Caching'],
  })
  assert.equal(nodeCandidates[0].title, 'Node.js')
  assert.equal(nodeCandidates.some((c) => c.title === 'HTTP Caching'), true)
})

test('broad generic single-word labels like AI are penalized so specific sub-topics like AI Agents form cleanly', () => {
  assert.equal(isBroadGenericTopicLabel('AI'), true)
  assert.equal(isBroadGenericTopicLabel('AI Agents'), false)

  // Candidate extraction ranks specific sub-topic "AI Agents" ahead of broad tag "AI"
  const candidates = extractCandidateTopicLabels({
    title: 'Production Agent Loops',
    tags: ['ai'],
    keyEntities: ['AI Agents', 'Tool Verification'],
  })
  assert.equal(candidates[0].title, 'AI Agents')
  assert.ok(candidates[0].weight > candidates.find((c) => c.title === 'AI').weight)

  // Even when a broad "AI" topic already exists with a close centroid, "AI Agents" forms cleanly instead of getting swallowed
  const existingWithBroadAi = [
    {
      _id: 'topic-broad-ai',
      userId: 'user-a',
      title: 'AI',
      slug: 'ai',
      parentTopic: 'AI & Machine Learning',
      keyEntities: ['AI', 'LLMs'],
      embeddingModel: 'gemini-embedding-001',
      centroidEmbedding: [0.96, 0.28, 0],
    },
  ]

  const specificSelected = selectTopicsForResource(
    {
      userId: 'user-a',
      title: 'Deterministic Tool Loops for AI Agents',
      tags: ['ai', 'ai-agents'],
      keyEntities: ['AI Agents', 'Eval Harness'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0.95, 0.31, 0],
    },
    existingWithBroadAi
  )
  assert.equal(specificSelected.length, 1)
  assert.equal(specificSelected[0].existingTopic, null)
  assert.equal(specificSelected[0].title, 'AI Agents')

  // A resource that ONLY has broad "AI" still merges cleanly into existing "AI"
  const broadOnlySelected = selectTopicsForResource(
    {
      userId: 'user-a',
      title: 'Weekly Industry Roundup',
      tags: ['ai'],
      keyEntities: [],
    },
    existingWithBroadAi
  )
  assert.equal(broadOnlySelected[0].existingTopic?._id, 'topic-broad-ai')
})

test('validateAndNormalizeSynthesis preserves valid citations and strips out-of-bounds markers', () => {
  const resources = [
    { _id: 'r1', title: 'Harness Architecture', type: 'video', channel: 'Eero Alvar' },
    { _id: 'r2', title: 'Loop Eval Suites', type: 'note' },
  ]

  const normalized = validateAndNormalizeSynthesis(
    {
      overview: 'Unified synthesis on reliable agent loops.',
      sections: [
        {
          heading: '1. State Verification',
          body: 'Deterministic checks isolate bad tool calls [1] [99] and pair with regression rubrics.',
          citations: [1, 2, 99],
        },
      ],
    },
    resources,
    'AI Agents'
  )

  assert.equal(normalized.sections.length, 1)
  assert.equal(normalized.sections[0].heading, 'State Verification')
  assert.equal(normalized.sections[0].body.includes('[99]'), false)
  assert.equal(normalized.sections[0].body.includes('[1]'), true)
  assert.equal(normalized.sections[0].body.includes('[2]'), true)
  assert.deepEqual(normalized.sections[0].citationResourceIds, ['r1', 'r2'])
  assert.match(normalized.livingNote, /## Compiled Sources/)
})

test('synthesizeTopicById runs Evaluator-Optimizer merge, redundant skip, and graceful LLM fallback', async () => {
  const resources = [
    {
      _id: 'res-1',
      userId: 'u1',
      type: 'video',
      title: 'Agent Harness Fundamentals',
      channel: 'Eero Alvar',
      summary: ['Deterministic state verification prevents infinite agent loops.'],
      keyEntities: ['Agent Harness', 'State Verification'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [1, 0, 0],
      createdAt: '2026-12-01T00:00:00Z',
    },
    {
      _id: 'res-2',
      userId: 'u1',
      type: 'note',
      title: 'Planner Executor Retry Budgets',
      summary: ['Bounded retry budgets cap runaway token spend across tool loops.'],
      keyEntities: ['Retry Budgets', 'LLM Ops'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0.9, 0.435, 0],
      createdAt: '2026-12-02T00:00:00Z',
    },
  ]

  let storedTopic = {
    _id: 'topic-1',
    userId: 'u1',
    title: 'AI Agents',
    slug: 'ai-agents',
    parentTopic: 'AI & Machine Learning',
    overview: 'Initial note covering state verification.',
    sections: [
      {
        heading: 'Deterministic State Verification',
        body: 'State checks catch bad tool outputs early [1].',
        citationResourceIds: ['res-1'],
      },
    ],
    citations: [{ index: 1, resourceId: 'res-1', title: 'Agent Harness Fundamentals', type: 'video' }],
    resourceIds: ['res-1', 'res-2'],
    resourceCount: 2,
    synthesisStatus: 'pending',
  }

  const emitted = []
  const mockTopicModel = {
    findById: () => ({ select: async () => storedTopic }),
    findByIdAndUpdate: async (_id, update) => {
      storedTopic = { ...storedTopic, ...update.$set }
      return storedTopic
    },
  }
  const mockResourceModel = {
    find: () => ({
      sort: () => ({
        select: async () => resources,
      }),
    }),
  }

  // A. Evaluator returns addsNewInsights=true -> Optimizer merges & preserves [1] and [2]
  let groqCalls = 0
  const merged = await synthesizeTopicById('topic-1', {
    deps: {
      TopicNote: mockTopicModel,
      Resource: mockResourceModel,
      emitToUser: (userId, event, payload) => emitted.push({ userId, event, payload }),
      askGroq: async (prompt) => {
        groqCalls += 1
        if (prompt.includes('You are the Evaluator')) {
          return JSON.stringify({
            addsNewInsights: true,
            noveltyScore: 0.88,
            reasoning: 'Introduces bounded retry budgets to cap runaway token spend.',
            integrationPlan: 'Keep section 1 citing [1] and add retry budget architecture citing [2].',
          })
        }
        return JSON.stringify({
          overview: 'Synthesizes state verification and bounded retry budgets for AI agents.',
          sections: [
            {
              heading: 'Deterministic State Verification',
              body: 'Pre- and post-condition checks isolate faulty tool outputs [1].',
              citations: [1],
            },
            {
              heading: 'Bounded Retry Budgets',
              body: 'Explicit retry budgets prevent runaway token consumption across loops [1] [2].',
              citations: [1, 2],
            },
          ],
        })
      },
    },
  })

  assert.equal(groqCalls, 2)
  assert.equal(merged.synthesisStatus, 'ready')
  assert.equal(merged.lastEvaluatorDecision, 'merged')
  assert.equal(merged.sections.length, 2)
  assert.deepEqual(merged.sections[1].citationResourceIds, ['res-1', 'res-2'])
  assert.ok(emitted.some((e) => e.event === 'topic:updated'))

  // B. Evaluator returns addsNewInsights=false -> skips Optimizer rewrite cleanly
  storedTopic = {
    ...storedTopic,
    citations: [{ index: 1, resourceId: 'res-1', title: 'Agent Harness Fundamentals', type: 'video' }],
  }
  let skipGroqCalls = 0
  const skipped = await synthesizeTopicById('topic-1', {
    deps: {
      TopicNote: mockTopicModel,
      Resource: mockResourceModel,
      emitToUser: () => {},
      askGroq: async () => {
        skipGroqCalls += 1
        return JSON.stringify({
          addsNewInsights: false,
          noveltyScore: 0.05,
          reasoning: 'Incoming note repeats existing retry budget guidance.',
          integrationPlan: 'No structural changes needed.',
        })
      },
    },
  })
  assert.equal(skipGroqCalls, 1)
  assert.equal(skipped.lastEvaluatorDecision, 'skipped_redundant')
  assert.equal(skipped.citations.length, 2)

  // C. LLM failure falls back gracefully to deterministic cited summary compilation
  const fallbackTopic = await synthesizeTopicById('topic-1', {
    force: true,
    deps: {
      TopicNote: mockTopicModel,
      Resource: mockResourceModel,
      emitToUser: () => {},
      askGroq: async () => {
        throw new Error('Groq 429 rate limited')
      },
    },
  })
  assert.equal(fallbackTopic.synthesisStatus, 'ready')
  assert.equal(fallbackTopic.lastEvaluatorDecision, 'fallback')
  assert.equal(fallbackTopic.sections.length, 2)
  assert.match(fallbackTopic.sections[0].body, /\[1\]/)
})

test('syncResourceTopicsAndSynthesize, Phase 2 -> Phase 3 chaining, and resource deletion cleanup work cleanly', async () => {
  // 1. Verify indexResource chains enqueueConceptSynthesis
  const chainedTopicResourceIds = []
  const sampleDoc = {
    _id: 'res-idx-1',
    userId: 'u1',
    type: 'note',
    title: 'Vector Search Fundamentals',
    body: 'Dense embeddings map semantic similarity into cosine distance.',
    tags: ['rag'],
    embeddingStatus: 'pending',
  }

  await indexResource('res-idx-1', {
    deps: {
      Resource: {
        findById: () => ({ select: async () => sampleDoc }),
        find: () => ({ select: () => ({ limit: async () => [] }) }),
        findByIdAndUpdate: async (_id, update) => ({ ...sampleDoc, ...update.$set }),
      },
      emitToUser: () => {},
      embedTexts: async () => ({ ok: true, model: 'gemini-embedding-001', dimensions: 2, vectors: [[0.6, 0.8]] }),
      enqueueConceptSynthesis: (id) => chainedTopicResourceIds.push(id),
    },
  })
  assert.deepEqual(chainedTopicResourceIds, ['res-idx-1'])

  // 2. Verify syncResourceTopicsAndSynthesize links resource.primaryTopic + creates TopicNote
  const topicStore = new Map()
  let resourceDoc = {
    _id: 'res-sync-1',
    userId: 'u1',
    type: 'note',
    title: 'Agentic Loops in Production',
    summary: ['Bounded loops keep autonomous agents predictable.'],
    keyEntities: ['AI Agents'],
    tags: ['ai-agent'],
    embedding: [0.8, 0.6],
    embeddingModel: 'gemini-embedding-001',
  }

  const synced = await syncResourceTopicsAndSynthesize('res-sync-1', {
    deps: {
      Resource: {
        findById: () => ({ select: async () => resourceDoc }),
        find: () => ({ sort: () => ({ select: async () => [resourceDoc] }) }),
        findByIdAndUpdate: async (_id, update) => {
          resourceDoc = { ...resourceDoc, ...update.$set }
          return resourceDoc
        },
      },
      TopicNote: {
        find: () => ({ select: async () => Array.from(topicStore.values()) }),
        findOneAndUpdate: async ({ slug }, update) => {
          const created = {
            _id: 't-new-1',
            ...update.$setOnInsert,
            resourceIds: [update.$addToSet.resourceIds],
            sections: [],
            citations: [],
          }
          topicStore.set(slug, created)
          return created
        },
        findById: (id) => ({
          select: async () =>
            Array.from(topicStore.values()).find((t) => t._id === id) || null,
        }),
        findByIdAndUpdate: async (id, update) => {
          const entry = Array.from(topicStore.values()).find((t) => t._id === id)
          const next = { ...entry, ...update.$set }
          topicStore.set(next.slug, next)
          return next
        },
      },
      emitToUser: () => {},
      askGroq: async () =>
        JSON.stringify({
          overview: 'Overview of production AI agents.',
          sections: [
            {
              heading: 'Bounded Execution',
              body: 'Bounded loops keep autonomous agents predictable [1].',
              citations: [1],
            },
          ],
        }),
    },
  })

  assert.equal(synced.length, 1)
  assert.equal(resourceDoc.primaryTopic, 'AI Agents')
  assert.deepEqual(resourceDoc.topicIds, ['t-new-1'])

  // 3. Verify removeResourceFromTopics deletes empty topic and emits topic:deleted
  const deletedTopicEvents = []
  await removeResourceFromTopics('res-sync-1', 'u1', {
    TopicModel: {
      find: async () => [topicStore.get('ai-agents')],
      findByIdAndDelete: async (id) => {
        topicStore.clear()
        return { _id: id }
      },
    },
    emit: (_uid, event, payload) => deletedTopicEvents.push({ event, payload }),
  })
  assert.equal(topicStore.size, 0)
  assert.equal(deletedTopicEvents[0].event, 'topic:deleted')
})
