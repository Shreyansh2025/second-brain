import Resource from '../models/Resource.js'
import Groq from 'groq-sdk'
import {
  cleanOcrChannel,
  cleanOcrTitle,
  extractMetadataFromOcr,
  extractYoutubeVideoId,
  findBestYouTubeMatches,
  getYouTubeVideoById,
  searchYouTube,
} from '../utils/youtube.js'
import { analyzeScreenshot } from '../services/screenshotProcessor.js'
import { enqueueContentIngestion, shouldIngestResource } from '../services/contentIngestor.js'
import {
  backfillUserEmbeddings,
  enqueueSemanticIndexing,
  getHydratedRelatedResources,
  maybeTriggerBackgroundBackfill,
  searchUserResourcesHybrid,
} from '../services/semanticIndexer.js'
import { removeResourceFromTopics } from '../services/conceptSynthesizer.js'
import { emitToUser } from '../utils/socket.js'

let groqClient = null

const getGroqClient = () => {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not configured')
  }
  if (!groqClient) {
    groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
  }
  return groqClient
}

const askGroq = async (prompt, temperature = 0.3) => {
  if (!process.env.GROQ_MODEL) {
    throw new Error('GROQ_MODEL is not configured')
  }
  const groq = getGroqClient()
  const completion = await groq.chat.completions.create({
    messages: [{ role: 'user', content: prompt }],
    model: process.env.GROQ_MODEL,
    temperature,
  })
  return completion.choices[0]?.message?.content?.trim() || ''
}

const parseJsonStringArray = (text) => {
  const cleaned = (text || '').replace(/```json|```/g, '').trim()
  const match = cleaned.match(/\[[\s\S]*\]/)
  if (!match) {
    throw new Error('Invalid AI response format')
  }
  const parsed = JSON.parse(match[0])
  if (!Array.isArray(parsed)) {
    throw new Error('Expected JSON array from AI response')
  }
  return parsed
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
}

// CREATE
export const createResource = async (req, res) => {
  try {
    const { type, title, description, url, body, tags, platform,
            videoId, channel, thumbnail, siteName, imageUrl,
            extractedText, customType } = req.body

    if (!type || !title) {
      return res.status(400).json({ success: false, message: 'type and title are required' })
    }

    const resolvedVideoId = videoId || (url ? extractYoutubeVideoId(url) : undefined) || undefined
    const candidateData = {
      userId: req.user._id,
      type, title, description, url, body, tags: tags ?? [],
      platform: platform || (resolvedVideoId ? 'youtube' : undefined),
      videoId: resolvedVideoId,
      channel, thumbnail, siteName,
      imageUrl, extractedText, customType,
      isFavorite: false,
    }

    const willIngest = shouldIngestResource(candidateData)
    candidateData.ingestionStatus = willIngest ? 'pending' : 'ready'
    candidateData.embeddingStatus = 'pending'

    const resource = await Resource.create(candidateData)
    // Notify connected clients of this user
    emitToUser(resource.userId, 'resource:added', resource)

    if (willIngest) {
      enqueueContentIngestion(resource._id)
    } else {
      enqueueSemanticIndexing(resource._id)
    }

    res.status(201).json({ success: true, data: resource })
  } catch (error) {
    res.status(400).json({ success: false, message: error.message })
  }
}

// GET ALL (with pagination + hybrid semantic & keyword search)
export const getResources = async (req, res) => {
  try {
    const { type, platform, tags, isFavorite, search, page = 1, limit = 30 } = req.query
    const baseFilter = {}
    if (type) baseFilter.type = type
    if (platform) baseFilter.platform = platform
    if (isFavorite) baseFilter.isFavorite = isFavorite === 'true'
    if (tags) baseFilter.tags = { $in: tags.split(',') }

    if (req.user?._id) {
      maybeTriggerBackgroundBackfill(req.user._id)
    }

    const result = await searchUserResourcesHybrid({
      userId: req.user?._id,
      baseFilter,
      search: search || '',
      page: Number(page) || 1,
      limit: Number(limit) || 30,
    })

    res.status(200).json({
      success: true,
      data: result.resources,
      pagination: {
        total: result.total,
        page: result.page,
        pages: result.pages,
      },
      searchMode: result.searchMode,
    })
  } catch (error) {
    res.status(400).json({ success: false, message: error.message })
  }
}

// GET ONE
export const getResource = async (req, res) => {
  try {
    const resource = await Resource.findOne({
      _id: req.params.id,
      userId: req.user._id,
    })

    if (!resource) {
      return res.status(404).json({
        success: false,
        message: 'Resource not found',
      })
    }

    res.status(200).json({
      success: true,
      data: resource,
    })
  } catch (error) {
    const status = error.name === 'CastError' ? 400 : 500

    res.status(status).json({
      success: false,
      message: status === 400 ? 'Invalid resource ID' : 'Failed to fetch resource',
    })
  }
}

// UPDATE
export const updateResource = async (req, res) => {
  try {
    const allowedFields = [
      'type',
      'title',
      'description',
      'tags',
      'isFavorite',
      'url',
      'siteName',
      'previewImage',
      'platform',
      'videoId',
      'channel',
      'duration',
      'thumbnail',
      'imageUrl',
      'extractedText',
      'youtubeVideoId',
      'youtubeTitle',
      'body',
      'customType',
    ]

    const updates = {}

    for (const field of allowedFields) {
      if (Object.prototype.hasOwnProperty.call(req.body, field)) {
        updates[field] = req.body[field]
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid fields provided',
      })
    }

    const semanticImpactFields = [
      'title',
      'description',
      'tags',
      'url',
      'siteName',
      'channel',
      'extractedText',
      'body',
    ]
    const needsReindex = semanticImpactFields.some((field) =>
      Object.prototype.hasOwnProperty.call(updates, field)
    )
    if (needsReindex) {
      updates.embeddingStatus = 'pending'
    }

    const resource = await Resource.findOneAndUpdate(
      {
        _id: req.params.id,
        userId: req.user._id,
      },
      { $set: updates },
      {
        returnDocument: 'after',
        runValidators: true,
      }
    )

    if (!resource) {
      return res.status(404).json({
        success: false,
        message: 'Resource not found',
      })
    }

    emitToUser(resource.userId, 'resource:updated', resource)
    if (needsReindex) {
      enqueueSemanticIndexing(resource._id)
    }

    res.status(200).json({
      success: true,
      data: resource,
    })
  } catch (error) {
    const isClientError = error.name === 'CastError' || error.name === 'ValidationError'
    const status = isClientError ? 400 : 500

    res.status(status).json({
      success: false,
      message: isClientError
        ? (error.name === 'ValidationError' ? error.message : 'Invalid resource ID or field value')
        : 'Failed to update resource',
    })
  }
}

// DELETE
export const deleteResource = async (req, res) => {
  try {
    const resource = await Resource.findOneAndDelete({
      _id: req.params.id,
      userId: req.user._id
    })
    if (!resource) {
      return res.status(404).json({ success: false, message: 'Resource not found' })
    }
    emitToUser(resource.userId, 'resource:deleted', { id: req.params.id })
    await removeResourceFromTopics(resource._id, req.user._id).catch(() => {})
    res.status(200).json({ success: true, message: 'Resource deleted' })
  } catch (error) {
    const status = error.name === 'CastError' ? 400 : 500
    res.status(status).json({
      success: false,
      message: status === 400 ? 'Invalid resource ID' : error.message,
    })
  }
}

// UPLOAD IMAGE
export const uploadImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' })
    }
    res.status(200).json({
      success: true,
      data: {
        imageUrl: req.file.path,
        publicId: req.file.filename,
      },
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// EXTRACT TEXT FROM IMAGE
export const extractText = async (req, res) => {
  try {
    const { imageUrl } = req.body
    if (!imageUrl) {
      return res.status(400).json({ success: false, message: 'No image URL provided' })
    }
    const { extractedText } = await analyzeScreenshot(imageUrl)
    res.status(200).json({
      success: true,
      data: { extractedText }
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// SEARCH YOUTUBE
export const searchYoutube = async (req, res) => {
  try {
    const { query } = req.body
    if (!query) {
      return res.status(400).json({ success: false, message: 'No search query provided' })
    }
    const videos = await searchYouTube(query, 5)
    res.status(200).json({ success: true, data: videos })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// FULL SCREENSHOT PIPELINE
export const processScreenshot = async (req, res) => {
  try {
    const { imageUrl } = req.body
    if (!imageUrl) {
      return res.status(400).json({ success: false, message: 'No image URL provided' })
    }

    // Step 1 — OCR (reuse shared serialized worker)
    const { extractedText } = await analyzeScreenshot(imageUrl)
    if (!extractedText) {
      return res.status(200).json({
        success: true,
        data: { extractedText: '', searchQuery: '', videos: [] }
      })
    }

    // Step 2 — Extract title, channel, and metadata with Groq (with pattern fallback)
    const ocrMeta = extractMetadataFromOcr(extractedText)
    let extractedSignals = {
      title: '',
      channel: '',
      viewsText: ocrMeta.viewsText,
      ageText: ocrMeta.ageText,
    }

    try {
      const groqResponse = await askGroq(`
        This is OCR text from a YouTube screenshot or an Instagram post showing a YouTube video card.

        IGNORE these completely:
        - Social/Instagram UI text (likes, comments, shares, hashtags, "COMMENT W FOR THE LINKS")
        - Background music/song names (usually after a music note symbol ♪ or "J1")
        - Large numbered headings (like "1. VOIDED THOUGHTS")
        - OCR UI/icon artifacts (stray avatar/frame symbols like "[ |", "“v", "=", "*", trailing three-dot menu noise like "oes"/"eee", and play icons like "D>"/">"/"▷")

        FIND these from the YouTube video card:
        - title: clean video title (stitch wrapped multi-line titles into one line)
        - channel: clean channel/creator name without view count, icons, or upload date
        - viewsText: visible view count (e.g. "13m", "549k", "1.2M views") or empty string
        - ageText: visible upload age or date (e.g. "6 yr ago", "2 wk ago") or empty string

        Return ONLY valid JSON: {"title": "video title", "channel": "channel name", "viewsText": "", "ageText": ""}
        No explanation, no markdown.

        OCR text: ${extractedText}
      `, 0)
      const cleaned = groqResponse.replace(/```json|```/gi, '').trim()
      const jsonMatch = cleaned.match(/\{[\s\S]*\}/)
      const parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : null
      const extractedTitle = cleanOcrTitle(typeof parsed?.title === 'string' ? parsed.title : '')
      const extractedChannel = cleanOcrChannel(typeof parsed?.channel === 'string' ? parsed.channel : '')

      if (!extractedTitle) {
        throw new Error('Groq response missing title')
      }

      extractedSignals = {
        title: extractedTitle,
        channel: extractedChannel,
        viewsText: (typeof parsed?.viewsText === 'string' && parsed.viewsText.trim()) || ocrMeta.viewsText,
        ageText: (typeof parsed?.ageText === 'string' && parsed.ageText.trim()) || ocrMeta.ageText,
      }
    } catch {
      console.error('Groq failed, using pattern fallback')
      const lines = extractedText.split('\n').map(l => l.trim()).filter(l => l.length > 3)
      const viewsLineIndex = lines.findIndex(l =>
        /\d+(?:\.\d+)?\s*[kmb]\s*(?:views|ago)\b/i.test(l) ||
        /(?:D>|▷|►|>)\s*\d+(?:\.\d+)?\s*[kmb]\b/i.test(l) ||
        /\b\d+\s*(?:sec|min|hr|hour|day|wk|week|mo|month|yr|year)s?\s+ago\b/i.test(l)
      )
      const fallbackLine = viewsLineIndex > 0
        ? lines[viewsLineIndex - 1]
        : lines[1] || lines[0] || ''

      extractedSignals.title = cleanOcrTitle(fallbackLine)
    }

    // Step 3 — Search & rank top YouTube candidates
    if (!extractedSignals.title) {
      return res.status(200).json({
        success: true,
        data: { extractedText, searchQuery: '', videos: [] }
      })
    }

    const { searchQuery, candidates } = await findBestYouTubeMatches(extractedSignals, 5)
    const videos = candidates.filter(v => {
      const t = (v.title || '').toLowerCase().trim()
      return t.length > 0 && !t.includes('#shorts') && !t.includes('reels')
    })

    res.status(200).json({
      success: true,
      data: { extractedText, searchQuery, videos }
    })
  } catch (error) {
    console.error('processScreenshot error:', error)
    res.status(500).json({ success: false, message: error.message })
  }
}

// PROCESS FULL REEL
export const processReel = async (req, res) => {
  try {
    const { caption } = req.body
    if (!caption) {
      return res.status(400).json({ success: false, message: 'No caption provided' })
    }

    // Step 1 — Extract titles with Groq
    const text = await askGroq(`
      Extract all YouTube video titles mentioned in this Instagram reel caption.
      Return ONLY a JSON array of strings, nothing else.
      Example: ["Title one", "Title two"]
      Caption: ${caption}
    `)
    const titles = parseJsonStringArray(text)
    if (titles.length === 0) {
      return res.status(200).json({ success: true, data: { videos: [] } })
    }

    // Step 2 — Search YouTube for each title (max 3 concurrent to avoid rate-limiting)
    const { default: pLimit } = await import('p-limit')
    const limit = pLimit(3)

    const videoResults = await Promise.all(
      titles.map(title => limit(() => searchYouTube(title, 1).then(items => items[0] ?? null)))
    )

    const seen = new Set()
    const videos = videoResults.filter(v => {
      if (!v || seen.has(v.videoId)) return false
      seen.add(v.videoId)
      return true
    })

    res.status(200).json({ success: true, data: { videos } })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// SAVE MULTIPLE VIDEOS AT ONCE
export const saveReelVideos = async (req, res) => {
  try {
    const { videos, tags } = req.body
    if (!videos || videos.length === 0) {
      return res.status(400).json({ success: false, message: 'No videos provided' })
    }
    const seenIncoming = new Set()
    const uniqueVideos = videos.filter((video) => {
      if (!video?.videoId) return true
      if (seenIncoming.has(video.videoId)) return false
      seenIncoming.add(video.videoId)
      return true
    })

    const resources = uniqueVideos.map((video) => ({
      type: 'video',
      platform: 'youtube',
      title: video.title,
      channel: video.channel,
      videoId: video.videoId,
      thumbnail: video.thumbnail,
      url: video.url,
      tags: tags || [],
      isFavorite: false,
      ingestionStatus: 'pending',
      embeddingStatus: 'pending',
      userId: req.user._id,
    }))

    const incomingIds = resources.map(r => r.videoId).filter(Boolean)
    const existing = await Resource.find({ 
      videoId: { $in: incomingIds },
      userId: req.user._id 
    }).select('videoId')
    const existingIds = new Set(existing.map(r => r.videoId))
    const newResources = resources.filter(r => !existingIds.has(r.videoId))

    if (newResources.length === 0) {
      return res.status(200).json({ 
        success: true, 
        message: 'All videos already in your library',
        data: [],
        alreadySaved: true
      })
    }
    const saved = await Resource.insertMany(newResources)
    res.status(201).json({
      success: true,
      message: `${saved.length} videos saved`,
      data: saved,
    })
    // Notify and enqueue background AI ingestion for each saved resource
    saved.forEach(r => {
      emitToUser(r.userId, 'resource:added', r)
      enqueueContentIngestion(r._id)
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// AUTO TAG
export const autoTag = async (req, res) => {
  try {
    const { title, description, body } = req.body
    if (!title) {
      return res.status(400).json({ success: false, message: 'No title provided' })
    }
    const text = await askGroq(`
      Suggest 3-5 relevant tags for this content.
      Return ONLY a JSON array of lowercase strings, nothing else.
      Example: ["coding", "react", "tutorial"]
      Title: ${title}
      ${description ? `Description: ${description}` : ''}
      ${body ? `Content: ${body}` : ''}
    `)
    const tags = parseJsonStringArray(text)
    res.status(200).json({ success: true, data: { tags } })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// GET ALL UNIQUE TAGS
export const getTags = async (req, res) => {
  try {
    const tags = await Resource.distinct('tags', { userId: req.user._id })
    const cleanTags = tags.filter(t => t && t.trim() !== '').sort()
    res.status(200).json({ success: true, data: cleanTags })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// FETCH YOUTUBE VIDEO DETAILS BY URL
export const getYoutubeDetails = async (req, res) => {
  try {
    const { url } = req.body
    if (!url) {
      return res.status(400).json({ success: false, message: 'No URL provided' })
    }

    try {
      new URL(url)
    } catch {
      return res.status(400).json({ success: false, message: 'Invalid URL' })
    }

    const videoId = extractYoutubeVideoId(url)
    if (!videoId) {
      return res.status(400).json({ success: false, message: 'Could not extract video ID' })
    }

    const video = await getYouTubeVideoById(videoId)
    if (!video) {
      return res.status(404).json({ success: false, message: 'Video not found' })
    }

    res.status(200).json({
      success: true,
      data: video,
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// DAILY DIGEST
export const getDailyDigest = async (req, res) => {
  try {
    const sevenDaysAgo = new Date()
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)

    const resources = await Resource.find({
      userId: req.user._id,
      createdAt: { $gte: sevenDaysAgo }
    }).sort({ createdAt: -1 })

    // Group by day
    const grouped = {}
    resources.forEach(r => {
      const day = new Date(r.createdAt).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'short',
        day: 'numeric'
      })
      if (!grouped[day]) grouped[day] = []
      grouped[day].push(r)
    })

    const days = Object.entries(grouped).map(([date, items]) => ({
      date,
      items,
      count: items.length
    }))

    res.status(200).json({
      success: true,
      data: {
        days,
        total: resources.length,
        streak: days.length
      }
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
}

// RE-TRIGGER / ON-DEMAND CONTENT INGESTION
export const triggerResourceIngestion = async (req, res) => {
  try {
    const resource = await Resource.findOne({
      _id: req.params.id,
      userId: req.user._id,
    })

    if (!resource) {
      return res.status(404).json({
        success: false,
        message: 'Resource not found',
      })
    }

    if (!shouldIngestResource(resource)) {
      return res.status(400).json({
        success: false,
        message: 'This resource does not have external content or enough text to summarize',
      })
    }

    const updated = await Resource.findOneAndUpdate(
      {
        _id: req.params.id,
        userId: req.user._id,
      },
      { $set: { ingestionStatus: 'pending', embeddingStatus: 'pending' } },
      { returnDocument: 'after' }
    )

    emitToUser(updated.userId, 'resource:updated', updated)
    enqueueContentIngestion(updated._id)

    res.status(202).json({
      success: true,
      data: updated,
    })
  } catch (error) {
    const status = error.name === 'CastError' ? 400 : 500
    res.status(status).json({
      success: false,
      message: status === 400 ? 'Invalid resource ID' : 'Failed to start content ingestion',
    })
  }
}

// GET SEMANTICALLY RELATED RESOURCES ("CONNECTED IDEAS")
export const getRelatedResources = async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(8, Number(req.query.limit) || 4))
    const related = await getHydratedRelatedResources(req.params.id, req.user._id, { limit })

    if (related === null) {
      return res.status(404).json({
        success: false,
        message: 'Resource not found',
      })
    }

    res.status(200).json({
      success: true,
      data: related,
    })
  } catch (error) {
    const status = error.name === 'CastError' ? 400 : 500
    res.status(status).json({
      success: false,
      message: status === 400 ? 'Invalid resource ID' : 'Failed to load related resources',
    })
  }
}

// RE-INDEX SEMANTIC EMBEDDINGS FOR A SINGLE RESOURCE
export const triggerResourceReindex = async (req, res) => {
  try {
    const updated = await Resource.findOneAndUpdate(
      {
        _id: req.params.id,
        userId: req.user._id,
      },
      { $set: { embeddingStatus: 'pending' } },
      { returnDocument: 'after' }
    )

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Resource not found',
      })
    }

    emitToUser(updated.userId, 'resource:updated', updated)
    enqueueSemanticIndexing(updated._id)

    res.status(202).json({
      success: true,
      data: updated,
    })
  } catch (error) {
    const status = error.name === 'CastError' ? 400 : 500
    res.status(status).json({
      success: false,
      message: status === 400 ? 'Invalid resource ID' : 'Failed to start semantic indexing',
    })
  }
}

// BACKFILL / RE-INDEX SEMANTIC EMBEDDINGS ACROSS USER LIBRARY
export const backfillResourcesSemanticIndex = async (req, res) => {
  try {
    const force = Boolean(req.body?.force)
    const limit = Math.max(1, Math.min(100, Number(req.body?.limit) || 30))
    const result = await backfillUserEmbeddings(req.user._id, { force, limit })

    res.status(202).json({
      success: true,
      data: result,
    })
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to queue semantic backfill',
    })
  }
}
