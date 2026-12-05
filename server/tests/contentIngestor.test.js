import test from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import Resource from '../models/Resource.js'
import { decodeHtml } from '../utils/decodeHtml.js'
import { isPrivateIp, isSafeExternalUrl, safeFetchText } from '../utils/urlSafety.js'
import { formatIsoDuration } from '../utils/youtube.js'
import {
  extractJsonArrayAfterKey,
  fetchYouTubeTranscript,
  parseTranscriptJson3,
  parseTranscriptXml,
  selectBestCaptionTrack,
} from '../utils/youtubeTranscript.js'
import {
  buildSynthesisExcerpt,
  extractReadableArticle,
  ingestResource,
  parseSynthesisResponse,
  shouldIngestResource,
} from '../services/contentIngestor.js'

test('Resource schema defaults Phase 1 fields cleanly for backward compatibility', () => {
  const legacyDoc = new Resource({
    userId: new mongoose.Types.ObjectId(),
    type: 'link',
    title: 'Legacy saved bookmark',
    url: 'https://example.com',
  })

  assert.deepEqual(legacyDoc.summary, [])
  assert.equal(legacyDoc.transcript, '')
  assert.deepEqual(legacyDoc.keyEntities, [])
  assert.equal(legacyDoc.ingestionStatus, 'ready')
  assert.equal(legacyDoc.validateSync(), undefined)

  const pendingDoc = new Resource({
    userId: new mongoose.Types.ObjectId(),
    type: 'video',
    title: 'New video',
    ingestionStatus: 'pending',
  })
  assert.equal(pendingDoc.ingestionStatus, 'pending')
  assert.equal(pendingDoc.validateSync(), undefined)

  const invalidStatusDoc = new Resource({
    userId: new mongoose.Types.ObjectId(),
    type: 'note',
    title: 'Invalid status',
    ingestionStatus: 'unknown',
  })
  assert.ok(invalidStatusDoc.validateSync()?.errors?.ingestionStatus)
})

test('decodeHtml handles named, decimal, hex, and double-encoded entities', () => {
  assert.equal(
    decodeHtml('Naval &amp; Co &#39;Rules&#x27; &mdash; &#169; &amp;#39;test&amp;#39;'),
    "Naval & Co 'Rules' — © 'test'"
  )
})

test('formatIsoDuration formats ISO-8601 YouTube durations', () => {
  assert.equal(formatIsoDuration('PT22M38S'), '22:38')
  assert.equal(formatIsoDuration('PT3H35M37S'), '3:35:37')
  assert.equal(formatIsoDuration('PT5M4S'), '5:04')
  assert.equal(formatIsoDuration(''), '')
})

test('urlSafety blocks localhost, private IPs, and non-HTTP schemes', async () => {
  assert.equal(isPrivateIp('127.0.0.1'), true)
  assert.equal(isPrivateIp('10.0.0.5'), true)
  assert.equal(isPrivateIp('169.254.169.254'), true)
  assert.equal(isPrivateIp('192.168.1.10'), true)
  assert.equal(isPrivateIp('::ffff:127.0.0.1'), true)
  assert.equal(isPrivateIp('93.184.216.34'), false)

  assert.equal(await isSafeExternalUrl('http://localhost:5000/api'), false)
  assert.equal(await isSafeExternalUrl('file:///etc/passwd'), false)
  assert.equal(await isSafeExternalUrl('http://169.254.169.254/latest/meta-data'), false)
  assert.equal(
    await isSafeExternalUrl('https://example.com/post', {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    }),
    true
  )

  await assert.rejects(
    safeFetchText('http://127.0.0.1:5000/secret', {
      fetchImpl: async () => {
        throw new Error('fetch should not have been called')
      },
    }),
    /Blocked unsafe or private URL/
  )
})

test('youtubeTranscript parsers handle json3, xml, and track selection', () => {
  const best = selectBestCaptionTrack([
    { languageCode: 'es', baseUrl: 'https://www.youtube.com/api/timedtext?lang=es' },
    { languageCode: 'en', kind: 'asr', baseUrl: 'https://www.youtube.com/api/timedtext?lang=en&kind=asr' },
    { languageCode: 'en-US', baseUrl: 'https://www.youtube.com/api/timedtext?lang=en-US' },
  ])
  assert.equal(best.languageCode, 'en-US')

  const json3Text = parseTranscriptJson3({
    events: [
      { segs: [{ utf8: 'How to ' }, { utf8: 'get rich' }] },
      { segs: [{ utf8: '\n' }] },
      { segs: [{ utf8: 'without getting lucky.' }] },
    ],
  })
  assert.equal(json3Text, 'How to get rich without getting lucky.')

  const xmlText = parseTranscriptXml(
    '<transcript><text start="0">Hello &amp;#39;world&#39;</text><text start="2">Building leverage.</text></transcript>'
  )
  assert.equal(xmlText, "Hello 'world' Building leverage.")

  const tracks = extractJsonArrayAfterKey(
    'var yt = {"captions":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abc","languageCode":"en"}]}};',
    '"captionTracks"'
  )
  assert.equal(tracks.length, 1)
  assert.equal(tracks[0].languageCode, 'en')
})

test('fetchYouTubeTranscript extracts captions via InnerTube Android player cleanly', async () => {
  const mockFetch = async (url) => {
    const href = String(url)
    if (href.includes('youtube.com/watch')) {
      return {
        ok: true,
        text: async () => '<html><script>{"INNERTUBE_API_KEY":"fake-key-123"}</script></html>',
      }
    }
    if (href.includes('youtubei/v1/player')) {
      return {
        ok: true,
        json: async () => ({
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                {
                  languageCode: 'en',
                  baseUrl: 'https://www.youtube.com/api/timedtext?v=1-TZqOsVCNM&lang=en',
                },
              ],
            },
          },
        }),
      }
    }
    if (href.includes('api/timedtext')) {
      return {
        ok: true,
        text: async () =>
          JSON.stringify({
            events: [
              { segs: [{ utf8: 'Seek wealth, not money or status. ' }] },
              { segs: [{ utf8: 'Wealth is having assets that earn while you sleep.' }] },
            ],
          }),
      }
    }
    return { ok: false, status: 404, text: async () => '' }
  }

  const result = await fetchYouTubeTranscript('1-TZqOsVCNM', { fetchImpl: mockFetch })
  assert.ok(result)
  assert.equal(result.language, 'en')
  assert.match(result.transcript, /Seek wealth, not money or status/)
})

test('extractReadableArticle extracts article body, strips nav/scripts, and decodes entities', () => {
  const html = `
    <!doctype html>
    <html>
      <head>
        <title>Building Reliable AI Agents &mdash; Engineering Blog</title>
        <meta name="description" content="Practical lessons from running LLM loops in production." />
        <meta property="og:site_name" content="Engineering Blog" />
      </head>
      <body>
        <nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav>
        <article>
          <h1>Building Reliable AI Agents</h1>
          <p>Agent harnesses combine structured tool calling, deterministic guardrails, and clear evaluation loops.</p>
          <p>In production, keeping prompts narrow and verifying outputs against schemas cuts failure rates dramatically.</p>
          <p>Observability across latency, retries, and token budgets turns flaky prototypes into dependable systems.</p>
        </article>
        <script>console.log("ignore me completely")</script>
        <footer>Copyright 2026</footer>
      </body>
    </html>
  `

  const article = extractReadableArticle(html, 'https://eng.example.com/ai-agents')
  assert.equal(article.title, 'Building Reliable AI Agents — Engineering Blog')
  assert.equal(article.siteName, 'Engineering Blog')
  assert.match(article.text, /Agent harnesses combine structured tool calling/)
  assert.doesNotMatch(article.text, /ignore me completely/)
  assert.doesNotMatch(article.text, /Copyright 2026/)
})

test('parseSynthesisResponse cleans bullets, strips fences, and deduplicates keyEntities', () => {
  const raw = '```json\n{"summary": ["- First key takeaway about systems.", "2. Second takeaway on leverage.", "• Third concise insight.", "Fourth extra bullet dropped."], "keyEntities": ["Naval Ravikant", "naval ravikant", "#Leverage", "MongoDB", "Groq"]}\n```'
  const parsed = parseSynthesisResponse(raw)
  assert.deepEqual(parsed.summary, [
    'First key takeaway about systems.',
    'Second takeaway on leverage.',
    'Third concise insight.',
  ])
  assert.deepEqual(parsed.keyEntities, ['Naval Ravikant', 'Leverage', 'MongoDB', 'Groq'])
})

test('buildSynthesisExcerpt preserves head, middle, and tail of long text', () => {
  const longText = `${'A'.repeat(600)}${'B'.repeat(600)}${'C'.repeat(600)}`
  const excerpt = buildSynthesisExcerpt(longText, 300)
  assert.ok(excerpt.startsWith('AAA'))
  assert.ok(excerpt.includes('[...]'))
  assert.ok(excerpt.endsWith('CCC'))
})

test('shouldIngestResource selects videos, links, and substantive notes only', () => {
  assert.equal(shouldIngestResource({ type: 'video', videoId: '1-TZqOsVCNM' }), true)
  assert.equal(shouldIngestResource({ type: 'link', url: 'https://example.com/article' }), true)
  assert.equal(shouldIngestResource({ type: 'note', body: 'Short reminder' }), false)
  assert.equal(shouldIngestResource({ type: 'note', body: 'x'.repeat(200) }), true)
})

test('ingestResource succeeds for YouTube video with captions and emits resource:updated', async () => {
  const doc = {
    _id: 'res-yt-1',
    userId: 'user-1',
    type: 'video',
    platform: 'youtube',
    title: 'How to Get Rich',
    channel: 'Naval',
    videoId: '1-TZqOsVCNM',
    ingestionStatus: 'pending',
  }

  let savedUpdate = null
  const emitted = []
  let callbackResult = null

  const mockModel = {
    findById: async () => doc,
    findByIdAndUpdate: async (_id, update) => {
      savedUpdate = update.$set
      return { ...doc, ...update.$set }
    },
  }

  const updated = await ingestResource('res-yt-1', {
    onComplete: (res, err) => {
      callbackResult = { res, err }
    },
    deps: {
      Resource: mockModel,
      emitToUser: (userId, event, payload) => emitted.push({ userId, event, payload }),
      fetchYouTubeTranscript: async () => ({
        transcript: 'Seek wealth, not money or status. Leverage comes from code and media.',
        language: 'en',
        isAutoGenerated: false,
      }),
      getYouTubeVideoDetails: async () => ({
        videoId: '1-TZqOsVCNM',
        title: 'How to Get Rich',
        channel: 'Naval',
        description: 'Full podcast episode on wealth creation.',
        duration: '3:35:37',
        videoTags: ['wealth', 'leverage'],
      }),
      askGroq: async () =>
        JSON.stringify({
          summary: [
            'Focus on building equity and assets that generate value while you sleep.',
            'Combine specific knowledge with permissionless leverage like code and media.',
            'Play long-term games with trustworthy people to unlock compound returns.',
          ],
          keyEntities: ['Naval Ravikant', 'Specific Knowledge', 'Leverage'],
        }),
    },
  })

  assert.equal(updated.ingestionStatus, 'ready')
  assert.equal(savedUpdate.duration, '3:35:37')
  assert.equal(savedUpdate.summary.length, 3)
  assert.deepEqual(savedUpdate.keyEntities, ['Naval Ravikant', 'Specific Knowledge', 'Leverage'])
  assert.match(savedUpdate.transcript, /Seek wealth/)
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].event, 'resource:updated')
  assert.equal(callbackResult.err, null)
})

test('ingestResource falls back gracefully when YouTube captions are unavailable', async () => {
  const doc = {
    _id: 'res-yt-2',
    userId: 'user-1',
    type: 'video',
    platform: 'youtube',
    title: 'Agent Harness for Learning Things',
    videoId: 'nfTDljFG2g0',
    ingestionStatus: 'pending',
  }

  const mockModel = {
    findById: async () => doc,
    findByIdAndUpdate: async (_id, update) => ({ ...doc, ...update.$set }),
  }

  const updated = await ingestResource('res-yt-2', {
    deps: {
      Resource: mockModel,
      emitToUser: () => {},
      fetchYouTubeTranscript: async () => null,
      getYouTubeVideoDetails: async () => ({
        videoId: 'nfTDljFG2g0',
        title: 'Agent Harness for Learning Things',
        channel: 'Eero Alvar',
        description: 'How to structure an AI coding agent harness to practice concepts faster.',
        duration: '22:38',
        videoTags: ['AI agents', 'learning'],
      }),
      askGroq: async (prompt) => {
        assert.match(prompt, /captions were unavailable/i)
        return JSON.stringify({
          summary: [
            'Explains how to wrap an LLM in a structured harness for active learning.',
            'Highlights tight feedback loops for practicing new engineering concepts.',
            'Demonstrates practical workflows presented by Eero Alvar.',
          ],
          keyEntities: ['Eero Alvar', 'Agent Harness', 'LLM'],
        })
      },
    },
  })

  assert.equal(updated.ingestionStatus, 'ready')
  assert.equal(updated.transcript, '')
  assert.equal(updated.summary.length, 3)
  assert.equal(updated.channel, 'Eero Alvar')
})

test('ingestResource marks status failed cleanly without throwing on article fetch error', async () => {
  const doc = {
    _id: 'res-link-1',
    userId: 'user-1',
    type: 'link',
    title: 'Broken Article',
    url: 'https://unreachable.example.com/post',
    ingestionStatus: 'pending',
  }

  const emitted = []
  let callbackErr = null

  const mockModel = {
    findById: async () => doc,
    findByIdAndUpdate: async (_id, update) => ({ ...doc, ...update.$set }),
  }

  const result = await ingestResource('res-link-1', {
    onComplete: (_res, err) => {
      callbackErr = err
    },
    deps: {
      Resource: mockModel,
      emitToUser: (userId, event, payload) => emitted.push({ userId, event, payload }),
      safeFetchText: async () => {
        throw new Error('HTTP 403 fetching URL')
      },
    },
  })

  assert.equal(result.ingestionStatus, 'failed')
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].payload.ingestionStatus, 'failed')
  assert.match(callbackErr.message, /HTTP 403/)
})
