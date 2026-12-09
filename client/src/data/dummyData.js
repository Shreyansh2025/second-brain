const daysAgoIso = (days) => {
  const date = new Date()
  date.setHours(12, 0, 0, 0)
  date.setDate(date.getDate() - days)
  return date.toISOString()
}

export const dummyResources = [
  {
    _id: 'demo-1',
    type: 'video',
    platform: 'youtube',
    title: 'Building Reliable AI Agent Harnesses in Production',
    channel: 'AI Engineering Weekly',
    duration: '24:18',
    url: 'https://www.youtube.com/watch?v=agent-harness-demo',
    tags: ['ai-agents', 'evals', 'production'],
    summary: [
      'Wrap every LLM tool loop in deterministic pre- and post-condition checks so invalid tool arguments fail fast without burning tokens.',
      'Separate short-term scratchpad memory from verified state checkpoints to make long-horizon agent runs resumable and debuggable.',
      'Pair every prompt or tool change with a lightweight regression eval suite before promoting updates to production.',
    ],
    keyEntities: ['Agent Harness', 'Tool Verification', 'Bounded Loops', 'Eval Suite', 'LLM Ops'],
    primaryTopic: 'AI Agents',
    transcript:
      'Production agent reliability rarely comes from a single prompt tweak. Instead, teams treat the LLM as a stochastic planner inside a deterministic execution harness: schemas validate every tool call, explicit retry budgets cap runaway loops, and structured traces feed automated eval suites after every release.',
    ingestionStatus: 'ready',
    embeddingStatus: 'ready',
    chunkCount: 5,
    connectedIds: ['demo-3', 'demo-7', 'demo-2'],
    relatedResources: [
      { resourceId: 'demo-3', similarity: 0.93 },
      { resourceId: 'demo-7', similarity: 0.88 },
      { resourceId: 'demo-2', similarity: 0.81 },
    ],
    isFavorite: true,
    createdAt: daysAgoIso(0),
  },
  {
    _id: 'demo-2',
    type: 'link',
    title: 'Hybrid RAG: Dense Vectors, BM25 & Reciprocal Rank Fusion',
    url: 'https://www.anthropic.com/research/contextual-retrieval',
    siteName: 'anthropic.com',
    tags: ['rag', 'graphrag', 'vector-search', 'embeddings'],
    summary: [
      'Combining dense semantic embeddings with lexical BM25 retrieval via Reciprocal Rank Fusion catches both conceptual matches and exact identifiers.',
      'Overlapping semantic chunks (400–600 tokens) with title and entity headers preserve context that naive fixed-width splitting drops.',
      'Re-ranking top candidates before synthesis cuts irrelevant citations and improves grounded answer faithfulness.',
    ],
    keyEntities: ['GraphRAG', 'Reciprocal Rank Fusion', 'BM25', 'Dense Embeddings', 'Chunking', 'Indexing'],
    primaryTopic: 'RAG & Vector Search',
    extractedText:
      'Pure vector search excels at paraphrased intent but struggles with exact error codes, library names, and acronyms. Hybrid pipelines fuse dense cosine similarity with BM25 lexical scores using Reciprocal Rank Fusion (RRF), yielding substantially higher recall at top-k without requiring expensive fine-tuning.',
    ingestionStatus: 'ready',
    embeddingStatus: 'ready',
    chunkCount: 4,
    connectedIds: ['demo-5', 'demo-1', 'demo-3'],
    relatedResources: [
      { resourceId: 'demo-5', similarity: 0.92 },
      { resourceId: 'demo-1', similarity: 0.81 },
      { resourceId: 'demo-3', similarity: 0.79 },
    ],
    isFavorite: true,
    createdAt: daysAgoIso(0),
  },
  {
    _id: 'demo-3',
    type: 'note',
    title: 'Evaluator-Optimizer Synthesis Loop Architecture',
    body: 'Pattern for Living Concept Notes: when a new source joins a topic cluster, run a cheap Evaluator pass to score novelty against the existing note. Skip rewrites when redundant; otherwise pass an explicit integration plan to the Optimizer while preserving prior [1], [2] citations.',
    tags: ['ai-agents', 'architecture', 'llm-ops'],
    summary: [
      'Gate incremental note rewrites behind an Evaluator step that checks whether incoming sources add genuinely new trade-offs or examples.',
      'Pass a concise integration plan to the Optimizer so merged sections evolve cleanly without overwriting earlier verified citations.',
      'Validate every bracket citation index deterministically and fall back to source summaries if the LLM provider rate-limits.',
    ],
    keyEntities: ['Evaluator-Optimizer', 'Agent Harness', 'LLM Ops', 'Citations'],
    primaryTopic: 'AI Agents',
    ingestionStatus: 'ready',
    embeddingStatus: 'ready',
    chunkCount: 3,
    connectedIds: ['demo-1', 'demo-2', 'demo-7'],
    relatedResources: [
      { resourceId: 'demo-1', similarity: 0.93 },
      { resourceId: 'demo-2', similarity: 0.79 },
      { resourceId: 'demo-7', similarity: 0.77 },
    ],
    isFavorite: true,
    createdAt: daysAgoIso(1),
  },
  {
    _id: 'demo-4',
    type: 'link',
    title: 'Designing Multi-Region Distributed Caches with Consistent Hashing',
    url: 'https://architecturenotes.co/things-you-should-know-about-databases/',
    siteName: 'architecturenotes.co',
    tags: ['system-design', 'caching', 'distributed'],
    summary: [
      'Consistent hashing with virtual nodes minimizes key movement when cache shards scale up or fail over.',
      'Request coalescing (singleflight) prevents cache stampedes when hot keys expire simultaneously under heavy traffic.',
      'Choose write-through vs. write-behind policies explicitly based on whether stale reads or write latency pose the bigger risk.',
    ],
    keyEntities: ['Consistent Hashing', 'Redis', 'Cache Stampede', 'Latency'],
    primaryTopic: 'System Design',
    extractedText:
      'Distributed caches keep tail latency predictable only when shard rebalancing and hot-key expiry are engineered upfront. Virtual nodes distribute partitions evenly across heterogeneous hardware, while bounded TTL jitter and singleflight deduplication shield origin databases during traffic spikes.',
    ingestionStatus: 'ready',
    embeddingStatus: 'ready',
    chunkCount: 4,
    connectedIds: ['demo-6', 'demo-8', 'demo-5'],
    relatedResources: [
      { resourceId: 'demo-6', similarity: 0.87 },
      { resourceId: 'demo-8', similarity: 0.84 },
      { resourceId: 'demo-5', similarity: 0.76 },
    ],
    isFavorite: false,
    createdAt: daysAgoIso(2),
  },
  {
    _id: 'demo-5',
    type: 'video',
    platform: 'youtube',
    title: 'HNSW & Vector Index Internals Explained Visually',
    channel: 'Systems Deep Dive',
    duration: '18:42',
    url: 'https://www.youtube.com/watch?v=hnsw-internals-demo',
    tags: ['vector-search', 'databases', 'system-design'],
    summary: [
      'Hierarchical Navigable Small World (HNSW) graphs layer sparse long-range skip links above dense local neighborhoods for logarithmic ANN lookup.',
      'Tuning efConstruction and M trades index build memory against recall accuracy at sub-10ms query latency.',
      'Pre-filtering metadata predicates (such as tenant userId) prevents post-filter recall collapse in multi-tenant vector stores.',
    ],
    keyEntities: ['HNSW', 'Cosine Similarity', 'Dense Embeddings', 'Indexing'],
    primaryTopic: 'RAG & Vector Search',
    transcript:
      'Think of HNSW like a skip list generalized to high-dimensional geometry. Search enters at the sparsest upper layer to jump rapidly across semantic space, then descends into denser layers where greedy neighbor traversal converges on the nearest cosine vectors.',
    ingestionStatus: 'ready',
    embeddingStatus: 'ready',
    chunkCount: 4,
    connectedIds: ['demo-2', 'demo-8', 'demo-4'],
    relatedResources: [
      { resourceId: 'demo-2', similarity: 0.92 },
      { resourceId: 'demo-8', similarity: 0.82 },
      { resourceId: 'demo-4', similarity: 0.76 },
    ],
    isFavorite: false,
    createdAt: daysAgoIso(2),
  },
  {
    _id: 'demo-6',
    type: 'note',
    title: 'Rate Limiting & Backpressure Checklist for LLM Gateways',
    body: 'Enforce dual token-bucket limits (RPM + TPM), cap background ingestion concurrency with p-limit(1-2), and apply exponential backoff with jitter on HTTP 429s so foreground search stays snappy.',
    tags: ['system-design', 'llm-ops', 'backend'],
    summary: [
      'Track both requests-per-minute and tokens-per-minute buckets to absorb bursty summarization payloads cleanly.',
      'Isolate background ingestion queues with strict concurrency limits so interactive user queries never starve.',
      'Bound retry budgets with jittered backoff and deterministic fallbacks when upstream LLM APIs throttle.',
    ],
    keyEntities: ['Token Bucket', 'Backpressure', 'Retry Budgets', 'LLM Ops'],
    primaryTopic: 'System Design',
    ingestionStatus: 'ready',
    embeddingStatus: 'ready',
    chunkCount: 2,
    connectedIds: ['demo-4', 'demo-1', 'demo-7'],
    relatedResources: [
      { resourceId: 'demo-4', similarity: 0.87 },
      { resourceId: 'demo-7', similarity: 0.83 },
      { resourceId: 'demo-1', similarity: 0.78 },
    ],
    isFavorite: false,
    createdAt: daysAgoIso(3),
  },
  {
    _id: 'demo-7',
    type: 'video',
    platform: 'instagram',
    title: '3 Guardrails Every Tool-Calling Agent Needs',
    channel: 'systems.with.ai',
    duration: '0:58',
    tags: ['evals', 'ai-agents', 'safety'],
    summary: [
      'Enforce strict JSON schema validation and SSRF URL guards before any agent tool touches external networks.',
      'Cap max loop iterations and retry budgets so malformed tool responses degrade gracefully instead of spinning.',
      'Log structured tool inputs and outputs to turn real failures into automated eval test cases.',
    ],
    keyEntities: ['Eval Suite', 'Retry Budgets', 'Tool Verification', 'SSRF Guard'],
    primaryTopic: 'LLM Evaluation & Safety',
    ingestionStatus: 'ready',
    embeddingStatus: 'ready',
    chunkCount: 2,
    connectedIds: ['demo-1', 'demo-6', 'demo-3'],
    relatedResources: [
      { resourceId: 'demo-1', similarity: 0.88 },
      { resourceId: 'demo-6', similarity: 0.83 },
      { resourceId: 'demo-3', similarity: 0.77 },
    ],
    isFavorite: false,
    createdAt: daysAgoIso(4),
  },
  {
    _id: 'demo-8',
    type: 'link',
    title: 'Zero-Downtime Schema Migrations & MongoDB Indexing Patterns',
    url: 'https://www.mongodb.com/docs/manual/indexes/',
    siteName: 'mongodb.com',
    tags: ['databases', 'system-design', 'backend'],
    summary: [
      'Follow the ESR (Equality, Sort, Range) rule when ordering compound index fields to avoid in-memory collection sorts.',
      'Project heavy fields like dense embedding arrays with select: false by default so list queries stay lean and fast.',
      'Roll out schema changes with expand-and-contract steps and idempotent background backfills for zero downtime.',
    ],
    keyEntities: ['Compound Indexes', 'Indexing', 'MongoDB', 'Write Amplification'],
    primaryTopic: 'System Design',
    extractedText:
      'High-throughput document stores depend on selective compound indexes aligned with query access patterns. Applying the Equality-Sort-Range (ESR) guideline and excluding large binary or embedding vectors from default projections dramatically reduces working-set memory pressure.',
    ingestionStatus: 'ready',
    embeddingStatus: 'ready',
    chunkCount: 3,
    connectedIds: ['demo-4', 'demo-5', 'demo-6'],
    relatedResources: [
      { resourceId: 'demo-4', similarity: 0.84 },
      { resourceId: 'demo-5', similarity: 0.82 },
      { resourceId: 'demo-6', similarity: 0.74 },
    ],
    isFavorite: false,
    createdAt: daysAgoIso(5),
  },
]

export const dummyTags = Array.from(
  new Set(dummyResources.flatMap((item) => item.tags || []))
)

export const dummyTopics = [
  {
    _id: 'topic-ai-agents',
    title: 'AI Agents',
    slug: 'ai-agents',
    parentTopic: 'AI & Machine Learning',
    hierarchyPath: ['AI & Machine Learning', 'AI Agents'],
    overview:
      'Production patterns for wrapping stochastic LLM planners inside deterministic execution harnesses, Evaluator-Optimizer synthesis loops, and regression eval suites.',
    sections: [
      {
        heading: 'Deterministic Execution Harnesses & Verification',
        body: 'Reliable agent systems treat the model as a bounded planner guarded by strict tool schemas, pre- and post-condition checks, and resumable state checkpoints rather than relying on fragile prompt engineering alone [1].',
        citationResourceIds: ['demo-1'],
      },
      {
        heading: 'Incremental Evaluator-Optimizer Synthesis',
        body: 'Before rewriting a Living Concept Note, a lightweight Evaluator pass scores incoming novelty so redundant sources skip unnecessary edits while genuine insights merge cleanly alongside preserved citations [2] and production guardrails [1].',
        citationResourceIds: ['demo-1', 'demo-3'],
      },
    ],
    citations: [
      {
        index: 1,
        resourceId: 'demo-1',
        title: 'Building Reliable AI Agent Harnesses in Production',
        type: 'video',
        platform: 'youtube',
        channel: 'AI Engineering Weekly',
      },
      {
        index: 2,
        resourceId: 'demo-3',
        title: 'Evaluator-Optimizer Synthesis Loop Architecture',
        type: 'note',
      },
    ],
    keyEntities: [
      'Agent Harness',
      'Tool Verification',
      'Evaluator-Optimizer',
      'Eval Suite',
      'LLM Ops',
    ],
    resourceIds: ['demo-1', 'demo-3'],
    resourceCount: 2,
    synthesisStatus: 'ready',
    lastEvaluatorDecision: 'merged',
    lastEvaluatorReasoning:
      'Merged Evaluator-Optimizer synthesis architecture with production harness verification patterns.',
    lastSynthesizedAt: daysAgoIso(0),
  },
  {
    _id: 'topic-rag-vector',
    title: 'RAG & Vector Search',
    slug: 'rag-and-vector-search',
    parentTopic: 'AI & Machine Learning',
    hierarchyPath: ['AI & Machine Learning', 'RAG & Vector Search'],
    overview:
      'End-to-end semantic retrieval architecture combining overlapping chunking, HNSW approximate nearest-neighbor indexing, and hybrid BM25 + vector ranking.',
    sections: [
      {
        heading: 'Hybrid Retrieval & Reciprocal Rank Fusion',
        body: 'Fusing dense semantic embeddings with BM25 lexical matching via Reciprocal Rank Fusion balances conceptual recall with exact identifier precision, especially when paired with overlapping contextual chunks [1].',
        citationResourceIds: ['demo-2'],
      },
      {
        heading: 'HNSW Graph Navigation & Multi-Tenant Filtering',
        body: 'HNSW indexes accelerate cosine lookup through hierarchical skip layers, while applying tenant userId pre-filters prevents post-filter recall collapse at scale [2] and keeps hybrid retrieval latency sub-10ms [1].',
        citationResourceIds: ['demo-2', 'demo-5'],
      },
    ],
    citations: [
      {
        index: 1,
        resourceId: 'demo-2',
        title: 'Hybrid RAG: Dense Vectors, BM25 & Reciprocal Rank Fusion',
        type: 'link',
        siteName: 'anthropic.com',
      },
      {
        index: 2,
        resourceId: 'demo-5',
        title: 'HNSW & Vector Index Internals Explained Visually',
        type: 'video',
        platform: 'youtube',
        channel: 'Systems Deep Dive',
      },
    ],
    keyEntities: [
      'GraphRAG',
      'Reciprocal Rank Fusion',
      'BM25',
      'Dense Embeddings',
      'HNSW',
      'Indexing',
    ],
    resourceIds: ['demo-2', 'demo-5'],
    resourceCount: 2,
    synthesisStatus: 'ready',
    lastEvaluatorDecision: 'merged',
    lastEvaluatorReasoning:
      'Combined HNSW index internals with hybrid BM25 and Reciprocal Rank Fusion retrieval trade-offs.',
    lastSynthesizedAt: daysAgoIso(0),
  },
  {
    _id: 'topic-system-design',
    title: 'System Design',
    slug: 'system-design',
    parentTopic: 'Software & System Design',
    hierarchyPath: ['Software & System Design', 'System Design'],
    overview:
      'Core backend resilience patterns spanning distributed caching, LLM gateway backpressure, and zero-downtime MongoDB compound indexing.',
    sections: [
      {
        heading: 'Distributed Caching & Stampede Protection',
        body: 'Consistent hashing with virtual nodes stabilizes shard rebalancing while request coalescing and TTL jitter prevent cache stampedes during hot-key expiry [1].',
        citationResourceIds: ['demo-4'],
      },
      {
        heading: 'Gateway Backpressure & Lean Storage Indexing',
        body: 'Dual RPM/TPM token buckets and bounded background concurrency isolate interactive APIs from LLM rate limits [2], while ESR compound indexes and excluding heavy embedding vectors from default projections keep MongoDB reads fast [3].',
        citationResourceIds: ['demo-6', 'demo-8'],
      },
    ],
    citations: [
      {
        index: 1,
        resourceId: 'demo-4',
        title: 'Designing Multi-Region Distributed Caches with Consistent Hashing',
        type: 'link',
        siteName: 'architecturenotes.co',
      },
      {
        index: 2,
        resourceId: 'demo-6',
        title: 'Rate Limiting & Backpressure Checklist for LLM Gateways',
        type: 'note',
      },
      {
        index: 3,
        resourceId: 'demo-8',
        title: 'Zero-Downtime Schema Migrations & MongoDB Indexing Patterns',
        type: 'link',
        siteName: 'mongodb.com',
      },
    ],
    keyEntities: [
      'Consistent Hashing',
      'Redis',
      'Backpressure',
      'Retry Budgets',
      'LLM Ops',
      'Indexing',
    ],
    resourceIds: ['demo-4', 'demo-6', 'demo-8'],
    resourceCount: 3,
    synthesisStatus: 'ready',
    lastEvaluatorDecision: 'merged',
    lastEvaluatorReasoning:
      'Unified caching, gateway backpressure, and MongoDB ESR indexing guidance across saved backend notes.',
    lastSynthesizedAt: daysAgoIso(1),
  },
  {
    _id: 'topic-llm-evals',
    title: 'LLM Evaluation & Safety',
    slug: 'llm-evaluation-and-safety',
    parentTopic: 'AI & Machine Learning',
    hierarchyPath: ['AI & Machine Learning', 'LLM Evaluation & Safety'],
    overview:
      'Practical safety guardrails, schema validation, bounded retry budgets, and automated regression suites for tool-calling LLM applications.',
    sections: [
      {
        heading: 'Runtime Tool Guardrails & Bounded Loops',
        body: 'Every external tool invocation should pass strict JSON schema validation, SSRF network guards, and capped retry budgets so malformed model outputs fail safely [1] inside a deterministic harness [2].',
        citationResourceIds: ['demo-7', 'demo-1'],
      },
      {
        heading: 'Continuous Failure-to-Eval Feedback Loops',
        body: 'Capturing structured traces from production tool failures enables teams to turn edge cases directly into repeatable regression evals before deploying new prompts or models [1] [2].',
        citationResourceIds: ['demo-7', 'demo-1'],
      },
    ],
    citations: [
      {
        index: 1,
        resourceId: 'demo-7',
        title: '3 Guardrails Every Tool-Calling Agent Needs',
        type: 'video',
        platform: 'instagram',
        channel: 'systems.with.ai',
      },
      {
        index: 2,
        resourceId: 'demo-1',
        title: 'Building Reliable AI Agent Harnesses in Production',
        type: 'video',
        platform: 'youtube',
        channel: 'AI Engineering Weekly',
      },
    ],
    keyEntities: [
      'Eval Suite',
      'Retry Budgets',
      'Tool Verification',
      'SSRF Guard',
    ],
    resourceIds: ['demo-7', 'demo-1'],
    resourceCount: 2,
    synthesisStatus: 'ready',
    lastEvaluatorDecision: 'merged',
    lastEvaluatorReasoning:
      'Connected tool-calling safety guardrails with production harness eval workflows.',
    lastSynthesizedAt: daysAgoIso(1),
  },
]

export const buildDummyDigest = (resources = dummyResources) => {
  const sevenDaysAgo = new Date()
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)
  sevenDaysAgo.setHours(0, 0, 0, 0)

  const recent = resources
    .filter((r) => new Date(r.createdAt) >= sevenDaysAgo)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))

  const todayKey = new Date().toDateString()
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  const yesterdayKey = yesterday.toDateString()

  const grouped = new Map()
  for (const item of recent) {
    const dt = new Date(item.createdAt)
    const key = dt.toDateString()
    const label =
      key === todayKey
        ? 'Today'
        : key === yesterdayKey
          ? 'Yesterday'
          : dt.toLocaleDateString(undefined, {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
            })
    if (!grouped.has(label)) {
      grouped.set(label, [])
    }
    grouped.get(label).push(item)
  }

  const days = Array.from(grouped.entries()).map(([date, items]) => ({
    date,
    count: items.length,
    items,
  }))

  return {
    total: recent.length,
    streak: days.length,
    days,
  }
}

export const dummyCopilotThreads = [
  {
    id: 'demo-qa-1',
    question:
      'How do AI agent harnesses connect with rate limiting & safety guardrails?',
    answer:
      'Across your vault, reliable production agents combine a deterministic execution harness with strict gateway backpressure and runtime safety checks:\n\n• **Bounded Tool Loops & Verification**: Treat the LLM as a stochastic planner inside a deterministic harness that validates JSON tool schemas, enforces pre- and post-condition checks, and writes resumable state checkpoints [1] [2].\n• **Gateway Backpressure & Retry Budgets**: Enforce dual RPM/TPM token buckets, cap background ingestion concurrency, and pair jittered exponential backoff with explicit retry budgets so malformed tool responses or HTTP 429s degrade cleanly instead of spinning [3].\n• **Failure-to-Eval Feedback**: Apply SSRF network guards on external tool calls and convert structured production failure traces directly into automated regression eval suites [2] [4].',
    confidence: 'high',
    insufficientEvidence: false,
    trace: {
      hops: 3,
      decomposed: true,
      subQueries: [
        'AI agent harness verification loops',
        'LLM gateway rate limiting backpressure',
        'tool-calling agent safety guardrails',
      ],
      searchedChunks: 27,
      matchedResources: 3,
      matchedTopics: 1,
      expandedResources: 1,
      expandedTopics: 1,
      steps: [
        'Planned 3 sub-queries',
        'Searched 27 chunks',
        'Expanded 2 Living Concept Notes',
        'Graph-expanded 1 linked source',
      ],
      durationMs: 640,
    },
    citations: [
      {
        index: 1,
        kind: 'resource',
        id: 'demo-1',
        title: 'Building Reliable AI Agent Harnesses in Production',
        subtitle: 'AI Engineering Weekly',
        type: 'video',
        platform: 'youtube',
        primaryTopic: 'AI Agents',
        hop: 1,
      },
      {
        index: 2,
        kind: 'topic',
        id: 'topic-llm-evals',
        title: 'LLM Evaluation & Safety',
        subtitle: 'AI & Machine Learning · 2 sources',
        type: 'topic',
        primaryTopic: 'LLM Evaluation & Safety',
        hop: 2,
      },
      {
        index: 3,
        kind: 'resource',
        id: 'demo-6',
        title: 'Rate Limiting & Backpressure Checklist for LLM Gateways',
        subtitle: 'Personal Note · System Design',
        type: 'note',
        primaryTopic: 'System Design',
        hop: 1,
      },
      {
        index: 4,
        kind: 'resource',
        id: 'demo-7',
        title: '3 Guardrails Every Tool-Calling Agent Needs',
        subtitle: 'systems.with.ai',
        type: 'video',
        platform: 'instagram',
        primaryTopic: 'LLM Evaluation & Safety',
        hop: 2,
      },
    ],
    followUpQuestions: [
      'Compare Hybrid RAG (BM25 + Dense Vectors) with HNSW indexing in my vault',
      'How does the Evaluator-Optimizer loop prevent redundant concept note rewrites?',
    ],
  },
  {
    id: 'demo-qa-2',
    question:
      'Compare Hybrid RAG (BM25 + Dense Vectors) with HNSW indexing in my vault',
    answer:
      'Your saved RAG & Vector Search notes show that Hybrid RAG and HNSW solve complementary layers of the retrieval stack [1]:\n\n• **Hybrid RAG (Ranking Layer)**: Fuses dense semantic embeddings with BM25 lexical matching via Reciprocal Rank Fusion (RRF), capturing both paraphrased conceptual intent and exact identifiers like error codes or library names across overlapping 400–600 token chunks [2].\n• **HNSW (Index Storage Layer)**: Organizes dense vectors into hierarchical navigable skip layers above local neighborhoods so approximate nearest-neighbor cosine search finishes in sub-10ms—provided multi-tenant metadata pre-filters (like `userId`) are applied before traversal to prevent recall collapse [3].\n• **MongoDB Storage Complement**: Exclude heavy embedding vectors from default list projections (`select: false`) and apply ESR compound indexes to keep working-set memory lean [4].',
    confidence: 'high',
    insufficientEvidence: false,
    trace: {
      hops: 3,
      decomposed: true,
      subQueries: [
        'Hybrid RAG BM25 Reciprocal Rank Fusion',
        'HNSW vector index internals recall',
      ],
      searchedChunks: 27,
      matchedResources: 3,
      matchedTopics: 1,
      expandedResources: 1,
      expandedTopics: 1,
      steps: [
        'Planned 2 sub-queries',
        'Searched 27 chunks',
        'Expanded 1 Living Concept Note',
        'Graph-expanded 1 linked source',
      ],
      durationMs: 520,
    },
    citations: [
      {
        index: 1,
        kind: 'topic',
        id: 'topic-rag-vector',
        title: 'RAG & Vector Search',
        subtitle: 'AI & Machine Learning · 2 sources',
        type: 'topic',
        primaryTopic: 'RAG & Vector Search',
        hop: 1,
      },
      {
        index: 2,
        kind: 'resource',
        id: 'demo-2',
        title: 'Hybrid RAG: Dense Vectors, BM25 & Reciprocal Rank Fusion',
        subtitle: 'anthropic.com',
        type: 'link',
        primaryTopic: 'RAG & Vector Search',
        hop: 1,
      },
      {
        index: 3,
        kind: 'resource',
        id: 'demo-5',
        title: 'HNSW & Vector Index Internals Explained Visually',
        subtitle: 'Systems Deep Dive',
        type: 'video',
        platform: 'youtube',
        primaryTopic: 'RAG & Vector Search',
        hop: 1,
      },
      {
        index: 4,
        kind: 'resource',
        id: 'demo-8',
        title: 'Zero-Downtime Schema Migrations & MongoDB Indexing Patterns',
        subtitle: 'mongodb.com',
        type: 'link',
        primaryTopic: 'System Design',
        hop: 2,
      },
    ],
    followUpQuestions: [
      'How do AI agent harnesses connect with rate limiting & safety guardrails?',
      'How does the Evaluator-Optimizer loop prevent redundant concept note rewrites?',
    ],
  },
  {
    id: 'demo-qa-3',
    question:
      'How does the Evaluator-Optimizer loop prevent redundant concept note rewrites?',
    answer:
      'According to your **AI Agents** Living Concept Note and architecture note [1] [2]:\n\n• **Novelty-Gated Evaluator Pass**: Whenever a new resource joins a topic cluster, a lightweight Evaluator pass compares it against the current Living Concept Note and skips rewrites if the incoming source only repeats existing guidance [2].\n• **Targeted Optimizer Integration**: When genuine new trade-offs or examples are found, the Evaluator passes a concise integration plan so the Optimizer merges new sections while preserving earlier `[1]`, `[2]` citations [1] [2].\n• **Deterministic Fallbacks**: Every inline citation index is validated against retrieved sources, and deterministic summary compilation ensures graceful degradation if the LLM provider throttles [2] [3].',
    confidence: 'high',
    insufficientEvidence: false,
    trace: {
      hops: 2,
      decomposed: false,
      subQueries: [
        'How does the Evaluator-Optimizer loop prevent redundant concept note rewrites?',
      ],
      searchedChunks: 27,
      matchedResources: 2,
      matchedTopics: 1,
      expandedResources: 1,
      expandedTopics: 1,
      steps: [
        'Searched 27 chunks',
        'Expanded 1 Living Concept Note',
        'Graph-expanded 1 linked source',
      ],
      durationMs: 410,
    },
    citations: [
      {
        index: 1,
        kind: 'topic',
        id: 'topic-ai-agents',
        title: 'AI Agents',
        subtitle: 'AI & Machine Learning · 2 sources',
        type: 'topic',
        primaryTopic: 'AI Agents',
        hop: 2,
      },
      {
        index: 2,
        kind: 'resource',
        id: 'demo-3',
        title: 'Evaluator-Optimizer Synthesis Loop Architecture',
        subtitle: 'Personal Note · AI Agents',
        type: 'note',
        primaryTopic: 'AI Agents',
        hop: 1,
      },
      {
        index: 3,
        kind: 'resource',
        id: 'demo-1',
        title: 'Building Reliable AI Agent Harnesses in Production',
        subtitle: 'AI Engineering Weekly',
        type: 'video',
        platform: 'youtube',
        primaryTopic: 'AI Agents',
        hop: 2,
      },
    ],
    followUpQuestions: [
      'How do AI agent harnesses connect with rate limiting & safety guardrails?',
      'Compare Hybrid RAG (BM25 + Dense Vectors) with HNSW indexing in my vault',
    ],
  },
]
