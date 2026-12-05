import test from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import Resource from '../models/Resource.js'
import { ingestResource } from '../services/contentIngestor.js'
import {
  backfillUserEmbeddings,
  buildResourceChunks,
  computeDocumentEmbedding,
  computeRelatedResources,
  cosineSimilarity,
  embedQuery,
  embedTexts,
  indexResource,
  l2Normalize,
  rankResourcesHybrid,
  searchUserResourcesHybrid,
  splitTextIntoOverlappingChunks,
} from '../services/semanticIndexer.js'

test('Resource schema defaults Phase 2 semantic fields cleanly and strips vectors in toJSON', () => {
  const userId = new mongoose.Types.ObjectId()
  const peerId = new mongoose.Types.ObjectId()

  const legacyDoc = new Resource({
    userId,
    type: 'link',
    title: 'Legacy saved article',
    url: 'https://example.com/article',
  })

  assert.equal(legacyDoc.embeddingStatus, 'idle')
  assert.equal(legacyDoc.chunkCount, 0)
  assert.equal(legacyDoc.embeddingModel, '')
  assert.equal(legacyDoc.indexedAt, null)
  assert.deepEqual(legacyDoc.relatedResources, [])
  assert.equal(legacyDoc.validateSync(), undefined)

  const indexedDoc = new Resource({
    userId,
    type: 'video',
    title: 'Indexed video',
    chunks: [
      {
        chunkIndex: 0,
        source: 'overview',
        text: 'Title: Indexed video',
        startChar: 0,
        endChar: 20,
        embedding: [0.6, 0.8],
      },
    ],
    embedding: [0.6, 0.8],
    chunkCount: 1,
    embeddingModel: 'gemini-embedding-001',
    embeddingStatus: 'ready',
    relatedResources: [{ resourceId: peerId, similarity: 0.89 }],
  })

  assert.equal(indexedDoc.validateSync(), undefined)
  assert.equal(indexedDoc.chunks.length, 1)
  assert.deepEqual(Array.from(indexedDoc.embedding), [0.6, 0.8])

  const serialized = indexedDoc.toJSON()
  assert.equal(serialized.chunks, undefined)
  assert.equal(serialized.embedding, undefined)
  assert.equal(serialized.chunkCount, 1)
  assert.equal(serialized.embeddingStatus, 'ready')
  assert.equal(serialized.relatedResources.length, 1)

  const badStatus = new Resource({
    userId,
    type: 'note',
    title: 'Bad embedding status',
    embeddingStatus: 'bogus',
  })
  assert.ok(badStatus.validateSync()?.errors?.embeddingStatus)
})

test('splitTextIntoOverlappingChunks breaks cleanly at natural boundaries with overlap', () => {
  const paragraphA =
    'Deterministic agent harnesses separate execution invariants from model reasoning so tool errors are isolated.'
  const paragraphB =
    'Episodic memory stores compact failure traces after assertions fail instead of dumping giant raw transcripts.'
  const paragraphC =
    'Evaluating fifty realistic tasks catches loop regressions before swapping underlying foundation models.'
  const longText = [paragraphA, paragraphB, paragraphC].join('\n\n')

  const chunks = splitTextIntoOverlappingChunks(longText, {
    chunkSize: 150,
    chunkOverlap: 40,
    maxChunks: 10,
  })

  assert.ok(chunks.length >= 2)
  assert.ok(chunks[0].text.includes('Deterministic agent harnesses'))
  assert.ok(chunks[chunks.length - 1].text.includes('Evaluating fifty realistic tasks'))

  for (const chunk of chunks) {
    assert.ok(chunk.text.length > 0)
    assert.ok(chunk.endChar > chunk.startChar)
    // Ensure chunks start cleanly on word boundaries rather than mid-word fragments
    assert.match(chunk.text[0], /[A-Za-z0-9]/)
  }
})

test('buildResourceChunks builds structured overview + transcript chunks and deduplicates body/OCR', () => {
  const transcript = Array.from(
    { length: 8 },
    (_, idx) =>
      `Section ${idx + 1}: Combining specific knowledge with code and media creates permissionless leverage that compounds over decades.`
  ).join('\n\n')

  const chunks = buildResourceChunks(
    {
      type: 'video',
      platform: 'youtube',
      title: 'How to Get Rich Without Getting Lucky',
      channel: 'Naval',
      tags: ['wealth', 'leverage'],
      keyEntities: ['Naval Ravikant', 'Specific Knowledge'],
      summary: [
        'Seek wealth and equity rather than renting out linear time.',
        'Code and media multiply output without permission.',
      ],
      transcript,
      body: transcript, // duplicate should not be chunked twice
    },
    { chunkSize: 280, chunkOverlap: 60, maxChunks: 12 }
  )

  assert.ok(chunks.length >= 3)
  assert.equal(chunks[0].source, 'overview')
  assert.equal(chunks[0].chunkIndex, 0)
  assert.match(chunks[0].text, /How to Get Rich Without Getting Lucky/)
  assert.match(chunks[0].text, /Naval Ravikant/)
  assert.ok(chunks.some((c) => c.source === 'transcript'))
  assert.equal(chunks.some((c) => c.source === 'body'), false)
  assert.deepEqual(
    chunks.map((c) => c.chunkIndex),
    chunks.map((_, idx) => idx)
  )
})

test('l2Normalize, cosineSimilarity, and computeDocumentEmbedding handle vectors accurately', () => {
  const norm = l2Normalize([3, 4])
  assert.ok(Math.abs(norm[0] - 0.6) < 1e-6)
  assert.ok(Math.abs(norm[1] - 0.8) < 1e-6)
  assert.deepEqual(l2Normalize([0, 0, 0]), [])

  assert.ok(Math.abs(cosineSimilarity([1, 0, 0], [1, 0, 0]) - 1) < 1e-6)
  assert.equal(cosineSimilarity([1, 0, 0], [0, 1, 0]), 0)
  assert.equal(cosineSimilarity([1, 0], [1, 0, 0]), 0)

  const docVec = computeDocumentEmbedding([
    { source: 'overview', embedding: [1, 0] },
    { source: 'transcript', embedding: [0, 1] },
  ])
  assert.equal(docVec.length, 2)
  // Overview chunk receives higher weight (1.6 vs 1.0)
  assert.ok(docVec[0] > docVec[1])
  assert.ok(Math.abs(cosineSimilarity(docVec, docVec) - 1) < 1e-6)
})

test('embedTexts & embedQuery format Gemini requests and handle missing keys / 429 rate limits safely', async () => {
  // 1. Missing API key — zero network calls, zero crashes
  const unconfigured = await embedTexts(['Hello world'], {
    env: { EMBEDDING_PROVIDER: 'gemini', GEMINI_API_KEY: '' },
    fetchImpl: async () => {
      throw new Error('fetch must not be called when key is missing')
    },
  })
  assert.equal(unconfigured.ok, false)
  assert.equal(unconfigured.reason, 'unconfigured')

  // 2. Successful Gemini batch embedding call
  let capturedUrl = ''
  let capturedHeaders = null
  let capturedBody = null

  const geminiResult = await embedTexts(['Chunk one', 'Chunk two'], {
    title: 'Agent Loops',
    env: {
      GEMINI_API_KEY: 'test-gemini-key',
      EMBEDDING_MODEL: 'gemini-embedding-001',
      EMBEDDING_DIMENSIONS: '4',
    },
    fetchImpl: async (url, init) => {
      capturedUrl = url
      capturedHeaders = init.headers
      capturedBody = JSON.parse(init.body)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          embeddings: [
            { values: [3, 4, 0, 0] },
            { values: [0, 0, 6, 8] },
          ],
        }),
      }
    },
  })

  assert.equal(geminiResult.ok, true)
  assert.equal(geminiResult.model, 'gemini-embedding-001')
  assert.equal(geminiResult.dimensions, 4)
  assert.match(capturedUrl, /models\/gemini-embedding-001:batchEmbedContents$/)
  assert.equal(capturedUrl.includes('test-gemini-key'), false)
  assert.equal(capturedHeaders['x-goog-api-key'], 'test-gemini-key')
  assert.equal(capturedBody.requests[0].outputDimensionality, 4)
  assert.equal(capturedBody.requests[0].taskType, 'RETRIEVAL_DOCUMENT')
  assert.equal(capturedBody.requests[0].title, 'Agent Loops')
  assert.deepEqual(geminiResult.vectors[0], [0.6, 0.8, 0, 0])

  // 3. Rate limit (429) retries once and falls back cleanly without throwing
  let attempts = 0
  const rateLimited = await embedQuery('semantic search', {
    env: { GEMINI_API_KEY: 'test-gemini-key' },
    retryDelayMs: 0,
    disableCache: true,
    fetchImpl: async () => {
      attempts += 1
      return { ok: false, status: 429, json: async () => ({}) }
    },
  })
  assert.equal(attempts, 2)
  assert.equal(rateLimited.ok, false)
  assert.equal(rateLimited.reason, 'rate_limited')
})

test('rankResourcesHybrid combines semantic similarity with keyword/entity matching', () => {
  const resources = [
    {
      _id: 'r-semantic-only',
      title: 'How to Build Daily Consistency',
      summary: ['Small repeatable routines reduce friction without relying on willpower.'],
      tags: ['habits'],
      keyEntities: ['Atomic Habits'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0.95, 0.3122, 0],
      chunks: [{ chunkIndex: 0, source: 'overview', text: 'routines', embedding: [0.95, 0.3122, 0] }],
      createdAt: '2026-12-01T00:00:00Z',
    },
    {
      _id: 'r-hybrid-both',
      title: 'Stoic Discipline and Self Mastery',
      summary: ['Discipline comes from internal standards and daily habit execution.'],
      tags: ['discipline', 'stoicism'],
      keyEntities: ['Marcus Aurelius'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0.92, 0.3919, 0],
      chunks: [{ chunkIndex: 0, source: 'overview', text: 'discipline', embedding: [0.92, 0.3919, 0] }],
      createdAt: '2026-12-02T00:00:00Z',
    },
    {
      _id: 'r-unrelated',
      title: 'CSS Grid Cheatsheet',
      summary: ['Frontend layout reference for responsive web design.'],
      tags: ['css', 'frontend'],
      keyEntities: ['CSS Grid'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0, 1, 0],
      chunks: [{ chunkIndex: 0, source: 'overview', text: 'css grid', embedding: [0, 1, 0] }],
      createdAt: '2026-12-03T00:00:00Z',
    },
  ]

  const ranked = rankResourcesHybrid(resources, 'discipline', {
    queryVector: [1, 0, 0],
    queryModel: 'gemini-embedding-001',
    semanticMinScore: 0.6,
  })

  assert.equal(ranked.length, 2)
  assert.equal(ranked[0]._id, 'r-hybrid-both')
  assert.equal(ranked[0].searchMeta.matchType, 'hybrid')
  assert.equal(ranked[1]._id, 'r-semantic-only')
  assert.equal(ranked[1].searchMeta.matchType, 'semantic')
  // Heavy vectors are stripped from ranked client payloads
  assert.equal(ranked[0].chunks, undefined)
  assert.equal(ranked[0].embedding, undefined)

  // Stopword phrase query ("How to") still works via exact substring matching
  const stopwordHits = rankResourcesHybrid(resources, 'How to', {
    queryVector: null,
  })
  assert.equal(stopwordHits.length, 1)
  assert.equal(stopwordHits[0]._id, 'r-semantic-only')
})

test('searchUserResourcesHybrid falls back to keyword search when query embedding is unavailable', async () => {
  const docs = [
    {
      _id: 'doc-1',
      userId: 'u1',
      title: 'Agent Harness Architecture',
      keyEntities: ['Eval Harness', 'Episodic Memory'],
      tags: ['ai'],
      summary: ['Deterministic state checks prevent runaway agent loops.'],
      createdAt: '2026-12-04T00:00:00Z',
    },
    {
      _id: 'doc-2',
      userId: 'u1',
      title: 'Sourdough Bread Hydration Guide',
      keyEntities: ['Fermentation'],
      tags: ['cooking'],
      summary: ['Baking temperatures and starter ratios.'],
      createdAt: '2026-12-04T00:00:00Z',
    },
  ]

  const mockModel = {
    find: () => ({
      sort: () => ({
        limit: () => ({
          select: async () => docs,
        }),
      }),
    }),
  }

  const res = await searchUserResourcesHybrid({
    userId: 'u1',
    search: 'Episodic Memory',
    ResourceModel: mockModel,
    embedQueryImpl: async () => ({ ok: false, reason: 'unconfigured', vector: [], model: '' }),
  })

  assert.equal(res.searchMode, 'keyword-fallback')
  assert.equal(res.total, 1)
  assert.equal(res.resources[0]._id, 'doc-1')
})

test('computeRelatedResources ranks same-user semantic neighbors and enforces user isolation', () => {
  const target = {
    _id: 'target-1',
    userId: 'user-a',
    title: 'Agent Harness for Learning Things',
    keyEntities: ['Agent Harness', 'Episodic Memory'],
    tags: ['ai', 'agents'],
    embeddingModel: 'gemini-embedding-001',
    embedding: [1, 0, 0],
    chunks: [{ chunkIndex: 0, source: 'overview', text: 'agent harness', embedding: [1, 0, 0] }],
  }

  const candidates = [
    {
      _id: 'peer-close',
      userId: 'user-a',
      title: 'Loop Engineering for AI Agents',
      keyEntities: ['Agent Harness', 'LLM Ops'],
      tags: ['ai', 'agents'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0.94, 0.34, 0],
      chunks: [{ chunkIndex: 0, source: 'overview', text: 'loop engineering', embedding: [0.94, 0.34, 0] }],
    },
    {
      _id: 'peer-moderate',
      userId: 'user-a',
      title: 'Evaluating Tool-Use Pipelines',
      keyEntities: ['Eval Suite'],
      tags: ['ai'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0.72, 0.69, 0],
      chunks: [{ chunkIndex: 0, source: 'overview', text: 'eval pipelines', embedding: [0.72, 0.69, 0] }],
    },
    {
      _id: 'other-user-leak-check',
      userId: 'user-b',
      title: 'Identical Vector Belonging to Another User',
      keyEntities: ['Agent Harness'],
      tags: ['ai'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [1, 0, 0],
      chunks: [{ chunkIndex: 0, source: 'overview', text: 'identical', embedding: [1, 0, 0] }],
    },
    {
      _id: 'peer-unrelated',
      userId: 'user-a',
      title: 'Marathon Taper Nutrition',
      keyEntities: ['Glycogen'],
      tags: ['running'],
      embeddingModel: 'gemini-embedding-001',
      embedding: [0, 1, 0],
      chunks: [{ chunkIndex: 0, source: 'overview', text: 'marathon', embedding: [0, 1, 0] }],
    },
  ]

  const related = computeRelatedResources(target, candidates, { limit: 4 })

  assert.equal(related.length, 2)
  assert.equal(related[0].resourceId, 'peer-close')
  assert.equal(related[1].resourceId, 'peer-moderate')
  assert.ok(related[0].similarity > related[1].similarity)
  assert.equal(
    related.some((item) => item.resourceId === 'other-user-leak-check'),
    false
  )
})

test('indexResource persists chunks, vectors, and reciprocal Connected Ideas, and chains from ingestResource', async () => {
  const store = new Map([
    [
      'res-1',
      {
        _id: 'res-1',
        userId: 'user-1',
        type: 'note',
        title: 'RAG Chunking Strategies',
        body: 'Overlapping sentence-aware chunks preserve semantic context across passages.',
        tags: ['rag', 'embeddings'],
        keyEntities: ['Vector Search', 'Chunking'],
        summary: ['Overlapping chunks improve retrieval recall across passage boundaries.'],
        embeddingStatus: 'pending',
      },
    ],
    [
      'res-2',
      {
        _id: 'res-2',
        userId: 'user-1',
        type: 'link',
        title: 'Hybrid BM25 and Vector Search',
        tags: ['rag', 'search'],
        keyEntities: ['Vector Search', 'BM25'],
        summary: ['Combining dense embeddings with lexical matching improves precision.'],
        embeddingModel: 'gemini-embedding-001',
        embeddingStatus: 'ready',
        embedding: [0.88, 0.475, 0],
        chunks: [
          {
            chunkIndex: 0,
            source: 'overview',
            text: 'Hybrid BM25 and Vector Search',
            embedding: [0.88, 0.475, 0],
          },
        ],
        relatedResources: [],
      },
    ],
  ])

  const emitted = []
  const mockResourceModel = {
    findById: (id) => ({
      select: async () => store.get(String(id)) || null,
    }),
    find: ({ userId, _id }) => ({
      select: () => ({
        limit: async () =>
          Array.from(store.values()).filter(
            (doc) => doc.userId === userId && doc._id !== _id?.$ne
          ),
      }),
    }),
    findByIdAndUpdate: async (id, update) => {
      const existing = store.get(String(id))
      if (!existing) return null
      const next = { ...existing, ...update.$set }
      store.set(String(id), next)
      return next
    },
  }

  const updated = await indexResource('res-1', {
    deps: {
      Resource: mockResourceModel,
      emitToUser: (userId, event, payload) => emitted.push({ userId, event, payload }),
      embedTexts: async (texts) => ({
        ok: true,
        model: 'gemini-embedding-001',
        dimensions: 3,
        vectors: texts.map(() => [0.92, 0.392, 0]),
      }),
    },
  })

  assert.equal(updated.embeddingStatus, 'ready')
  assert.ok(updated.chunkCount >= 1)
  assert.equal(updated.embeddingModel, 'gemini-embedding-001')
  assert.equal(updated.relatedResources.length, 1)
  assert.equal(updated.relatedResources[0].resourceId, 'res-2')
  // Reciprocal Connected Ideas updated on peer res-2 as well
  assert.equal(store.get('res-2').relatedResources[0].resourceId, 'res-1')
  assert.ok(emitted.some((e) => e.event === 'resource:updated' && e.payload._id === 'res-1'))

  // Verify ingestResource triggers enqueueSemanticIndexing upon Phase 1 completion
  const chainedIds = []
  const ingestDoc = {
    _id: 'res-chain-1',
    userId: 'user-1',
    type: 'note',
    title: 'Substantive Architecture Note',
    body: 'A'.repeat(200),
    ingestionStatus: 'pending',
  }
  await ingestResource('res-chain-1', {
    deps: {
      Resource: {
        findById: async () => ingestDoc,
        findByIdAndUpdate: async (_id, update) => ({ ...ingestDoc, ...update.$set }),
      },
      emitToUser: () => {},
      askGroq: async () =>
        JSON.stringify({
          summary: [
            'First key architectural takeaway grounded in the note content.',
            'Second key architectural takeaway grounded in the note content.',
            'Third key architectural takeaway grounded in the note content.',
          ],
          keyEntities: ['System Design', 'RAG'],
        }),
      enqueueSemanticIndexing: (id) => chainedIds.push(id),
    },
  })
  assert.deepEqual(chainedIds, ['res-chain-1'])

  // Verify backfillUserEmbeddings queues unindexed resources
  const queuedBackfill = []
  const backfillResult = await backfillUserEmbeddings('user-1', {
    ResourceModel: {
      find: () => ({
        sort: () => ({
          limit: () => ({
            select: async () => [{ _id: { toString: () => 'legacy-1' }, userId: 'user-1' }],
          }),
        }),
      }),
      updateMany: async () => ({ modifiedCount: 1 }),
      findById: async () => ({ _id: 'legacy-1', userId: 'user-1', embeddingStatus: 'pending' }),
    },
    emit: () => {},
    enqueueImpl: (id) => {
      queuedBackfill.push(id)
      return true
    },
  })
  assert.equal(backfillResult.queued, 1)
  assert.deepEqual(queuedBackfill, ['legacy-1'])
})
