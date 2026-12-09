import crypto from 'crypto'
import { Telegraf } from 'telegraf'
import Groq from 'groq-sdk'
import Resource from '../models/Resource.js'
import TopicNote from '../models/TopicNote.js'
import User from '../models/User.js'
import { analyzeScreenshot } from '../services/screenshotProcessor.js'
import { enqueueContentIngestion, shouldIngestResource } from '../services/contentIngestor.js'
import { enqueueSemanticIndexing, searchUserResourcesHybrid } from '../services/semanticIndexer.js'
import { maybeTriggerTopicBackfill } from '../services/conceptSynthesizer.js'
import { askVaultCopilot, formatCopilotTelegramReply } from '../services/copilotAgent.js'
import { emitToUser } from '../utils/socket.js'
import { fetchSafePageTitle } from '../utils/urlSafety.js'
import {
  cleanOcrChannel,
  cleanOcrTitle,
  extractMetadataFromOcr,
  extractYoutubeVideoId,
  findBestYouTubeMatches,
  getYouTubeVideoById,
} from '../utils/youtube.js'

const MAX_TELEGRAM_MESSAGE_LENGTH = 4096

let groqClient = null

const getGroqClient = () => {
  if (!process.env.GROQ_API_KEY) return null
  if (!groqClient) {
    groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
  }
  return groqClient
}

const getUser = async (telegramId) => {
  return await User.findOne({ telegramId: String(telegramId) })
}

const makeFallbackTitle = (text, fallback = 'Untitled note') => {
  const firstLine = (text || '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean)

  if (!firstLine) return fallback
  return firstLine.length > 60 ? `${firstLine.slice(0, 60)}...` : firstLine
}

const formatTelegramSummaryUpdate = (baseMessage, updatedResource, error) => {
  const bullets = Array.isArray(updatedResource?.summary)
    ? updatedResource.summary.filter(Boolean).slice(0, 3)
    : []
  const entities = Array.isArray(updatedResource?.keyEntities)
    ? updatedResource.keyEntities.filter(Boolean).slice(0, 5)
    : []

  if (error || updatedResource?.ingestionStatus === 'failed' || bullets.length === 0) {
    return `${baseMessage}\n⚠️ AI summary unavailable`.slice(0, MAX_TELEGRAM_MESSAGE_LENGTH)
  }

  const lines = [
    baseMessage,
    '',
    '✨ TL;DR:',
    ...bullets.map((bullet) => `• ${bullet}`),
  ]

  if (entities.length > 0) {
    lines.push(`🔎 ${entities.join(' · ')}`)
  }

  const combined = lines.join('\n')
  return combined.length > MAX_TELEGRAM_MESSAGE_LENGTH
    ? `${combined.slice(0, MAX_TELEGRAM_MESSAGE_LENGTH - 1)}…`
    : combined
}

const replyAndQueueIngestion = async (ctx, baseMessage, resource) => {
  if (!resource || resource.ingestionStatus !== 'pending') {
    if (resource?._id) {
      enqueueSemanticIndexing(resource._id)
    }
    return await ctx.reply(baseMessage)
  }

  const sentMsg = await ctx.reply(`${baseMessage}\n🧠 Summarizing in background...`)

  enqueueContentIngestion(resource._id, {
    onComplete: async (updated, err) => {
      if (!sentMsg?.chat?.id || !sentMsg?.message_id) return
      const nextText = formatTelegramSummaryUpdate(baseMessage, updated, err)
      await ctx.telegram
        .editMessageText(sentMsg.chat.id, sentMsg.message_id, undefined, nextText)
        .catch(() => {})
    },
  })

  return sentMsg
}

const getAutoTags = async (title) => {
  const groq = getGroqClient()
  if (!groq || !process.env.GROQ_MODEL || !title) return []

  try {
    const completion = await groq.chat.completions.create({
      messages: [{
        role: 'user',
        content: `Suggest 3-5 relevant tags for: "${title}". Return ONLY a JSON array of lowercase strings. Example: ["coding","react"]`,
      }],
      model: process.env.GROQ_MODEL,
      temperature: 0.3,
    })

    const text = completion.choices[0]?.message?.content?.trim() || ''
    const cleaned = text.replace(/```json|```/g, '').trim()
    const match = cleaned.match(/\[[\s\S]*?\]/)
    if (!match) return []

    const parsed = JSON.parse(match[0])
    if (!Array.isArray(parsed)) return []

    return parsed
      .filter((t) => typeof t === 'string')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
  } catch (err) {
    console.error('getAutoTags error:', err.message)
    return []
  }
}

const NOT_A_VIDEO_RESULT = {
  isVideo: false,
  title: '',
  channel: '',
  viewsText: '',
  ageText: '',
}

const classifyScreenshotOcr = async (extractedText) => {
  const groq = getGroqClient()
  if (!groq || !process.env.GROQ_MODEL) return NOT_A_VIDEO_RESULT

  try {
    const completion = await groq.chat.completions.create({
      messages: [{
        role: 'user',
        content: `Look at this OCR text from a screenshot.

Decide if this is a screenshot showing a specific YouTube video (player or video card).
Signs it IS a YouTube video: channel/creator name, view count (e.g. "13m", "549k", "views"), upload age ("ago") or date, video duration timestamp.
Signs it is NOT: LinkedIn post, infographic, list of courses, article, general note.

If YES:
- Stitch wrapped multi-line video titles into one clean title.
- Remove OCR UI/icon noise (stray avatar/frame symbols like "[ |", "“v", "=", "*", trailing three-dot menu noise like "oes"/"eee", and play/view icons like "D>"/">"/"▷").
- Extract the channel/creator name cleanly without view counts, icons, or upload dates attached.
- Extract any visible view count (viewsText, e.g. "13m", "549k") and upload age or date (ageText, e.g. "6 yr ago", "2 wk ago").

Return ONLY valid JSON with no markdown or explanation:
{"isVideo": true, "title": "video title", "channel": "channel name", "viewsText": "view count or empty", "ageText": "upload age or empty"}
If NO, return:
{"isVideo": false, "title": "", "channel": "", "viewsText": "", "ageText": ""}

OCR: ${extractedText}`,
      }],
      model: process.env.GROQ_MODEL,
      temperature: 0,
    })

    const raw = completion.choices[0]?.message?.content?.trim() || ''
    if (!raw) return NOT_A_VIDEO_RESULT

    const ocrMeta = extractMetadataFromOcr(extractedText)
    const cleaned = raw.replace(/```json|```/gi, '').trim()
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/)

    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0])
        if (!parsed?.isVideo) return NOT_A_VIDEO_RESULT

        const title = cleanOcrTitle(typeof parsed.title === 'string' ? parsed.title : '')
        if (!title) return NOT_A_VIDEO_RESULT

        const channel = cleanOcrChannel(typeof parsed.channel === 'string' ? parsed.channel : '')
        const viewsText =
          (typeof parsed.viewsText === 'string' && parsed.viewsText.trim()) || ocrMeta.viewsText
        const ageText =
          (typeof parsed.ageText === 'string' && parsed.ageText.trim()) || ocrMeta.ageText

        return { isVideo: true, title, channel, viewsText, ageText }
      } catch {
        // Fall through to plain-text safe fallback below
      }
    }

    if (cleaned.toUpperCase().includes('NOT_A_VIDEO') || cleaned.startsWith('{')) {
      return NOT_A_VIDEO_RESULT
    }

    const firstLine = cleaned.split('\n').map((line) => line.trim()).find(Boolean) || ''
    const fallbackTitle = cleanOcrTitle(firstLine)
    if (!fallbackTitle) return NOT_A_VIDEO_RESULT

    return {
      isVideo: true,
      title: fallbackTitle,
      channel: '',
      viewsText: ocrMeta.viewsText,
      ageText: ocrMeta.ageText,
    }
  } catch (err) {
    console.error('classifyScreenshotOcr error:', err.message)
    return NOT_A_VIDEO_RESULT
  }
}

const extractUrls = (text) => {
  const matches = text.match(/https?:\/\/[^\s"'<>]+/g) || []
  const cleaned = matches
    .map((u) => u.replace(/[.,);:!?\]]+$/, ''))
    .filter((u) => {
      try {
        new URL(u)
        return true
      } catch {
        return false
      }
    })
  return [...new Set(cleaned)]
}

const formatDigestMessage = (resources) => {
  const header = `📅 This week: ${resources.length} resources\n\n`
  const maxBodyLength = MAX_TELEGRAM_MESSAGE_LENGTH - 60
  let message = header
  let included = 0

  for (const resource of resources) {
    const line = `• ${resource.title || 'Untitled'}\n`
    if (message.length + line.length > maxBodyLength) {
      break
    }
    message += line
    included += 1
  }

  const remaining = resources.length - included
  if (remaining > 0) {
    message += `\n…and ${remaining} more`
  }

  return message.trimEnd()
}

export const setupBot = () => {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) {
    console.log('Telegram bot disabled: TELEGRAM_BOT_TOKEN is not set')
    return null
  }

  const bot = new Telegraf(token)

  bot.catch((err) => {
    console.error('Telegram bot update error:', err)
  })

  bot.start(async (ctx) => {
    try {
      const user = await getUser(ctx.from.id)
      if (user) {
        await ctx.reply(
          `Welcome back ${user.name}! 🧠\n\nSend me anything to save it:\n\n🔗 URL → link\n▶️ YouTube URL → video\n📸 Screenshot → OCR pipeline\n📝 Text → note\n\n/ask [question] — ask your Second Brain\n/list — recent saves\n/topics — synthesized knowledge topics\n/digest — this week\n/search [query] — hybrid search\n/disconnect — unlink Telegram`
        )
      } else {
        await ctx.reply(
          `Welcome to Second Brain Bot! 🧠\n\nTo connect your account:\n1. Open Second Brain → Settings\n2. Generate a one-time Telegram link code\n3. Send: /connect YOUR_CODE`
        )
      }
    } catch (err) {
      console.error('Bot /start error:', err)
      await ctx.reply('❌ Something went wrong. Try again.')
    }
  })

  bot.command('connect', async (ctx) => {
    try {
      const args = ctx.message.text
        .replace(/^\/connect(?:@\S+)?\s*/i, '')
        .trim()
        .split(/\s+/)
        .filter(Boolean)

      if (args.length !== 1) {
        if (args.length > 1) {
          await ctx.deleteMessage().catch(() => {})
        }
        return await ctx.reply(
          '🔐 Passwords are not accepted in Telegram.\n\nGenerate a one-time link code in Second Brain → Settings, then send:\n/connect YOUR_CODE'
        )
      }

      const code = args[0].toUpperCase()
      const codeHash = crypto.createHash('sha256').update(code).digest('hex')

      const user = await User.findOne({
        telegramLinkCodeHash: codeHash,
        telegramLinkCodeExpiresAt: { $gt: new Date() },
      })

      if (!user) {
        return await ctx.reply('❌ Invalid or expired link code. Generate a new code in Settings.')
      }

      const telegramId = String(ctx.from.id)
      await User.updateMany(
        { telegramId, _id: { $ne: user._id } },
        { $unset: { telegramId: 1 } }
      )

      user.telegramId = telegramId
      user.telegramLinkCodeHash = undefined
      user.telegramLinkCodeExpiresAt = undefined
      await user.save()

      await ctx.reply(`✅ Connected! Welcome ${user.name}. Your Second Brain is ready.`)
    } catch (err) {
      console.error('Bot /connect error:', err)
      await ctx.reply('❌ Something went wrong. Try again.')
    }
  })

  bot.command('disconnect', async (ctx) => {
    try {
      const result = await User.updateMany(
        { telegramId: String(ctx.from.id) },
        { $unset: { telegramId: 1 } }
      )

      if (result.modifiedCount === 0) {
        return await ctx.reply('No Second Brain account is currently connected.')
      }

      await ctx.reply('✅ Disconnected your Telegram account from Second Brain.')
    } catch (err) {
      console.error('Bot /disconnect error:', err)
      await ctx.reply('❌ Failed to disconnect. Try again.')
    }
  })

  bot.command('list', async (ctx) => {
    try {
      const user = await getUser(ctx.from.id)
      if (!user) return await ctx.reply('Connect first: generate a code in Settings and send /connect YOUR_CODE')

      const resources = await Resource.find({ userId: user._id })
        .sort({ createdAt: -1 })
        .limit(5)

      if (resources.length === 0) return await ctx.reply('Nothing saved yet.')

      const list = resources.map((r, i) => {
        const icon = r.type === 'video' ? '▶️' : r.type === 'link' ? '🔗' : '📝'
        return `${i + 1}. ${icon} ${r.title || 'Untitled'}`
      }).join('\n')

      await ctx.reply(`Your recent saves:\n\n${list}`)
    } catch (err) {
      console.error('Bot /list error:', err)
      await ctx.reply('❌ Failed to load recent saves.')
    }
  })

  bot.command('digest', async (ctx) => {
    try {
      const user = await getUser(ctx.from.id)
      if (!user) return await ctx.reply('Connect first: generate a code in Settings and send /connect YOUR_CODE')

      const sevenDaysAgo = new Date()
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)

      const resources = await Resource.find({
        userId: user._id,
        createdAt: { $gte: sevenDaysAgo },
      }).sort({ createdAt: -1 })

      if (resources.length === 0) return await ctx.reply('Nothing saved this week.')

      await ctx.reply(formatDigestMessage(resources))
    } catch (err) {
      console.error('Bot /digest error:', err)
      await ctx.reply('❌ Failed to load weekly digest.')
    }
  })

  bot.command('topics', async (ctx) => {
    try {
      const user = await getUser(ctx.from.id)
      if (!user) return await ctx.reply('Connect first: generate a code in Settings and send /connect YOUR_CODE')

      maybeTriggerTopicBackfill(user._id)

      const queryArg = ctx.message.text
        .replace(/^\/topics(?:@\S+)?\s*/i, '')
        .trim()
        .toLowerCase()

      const topics = await TopicNote.find({ userId: user._id })
        .sort({ resourceCount: -1, updatedAt: -1 })
        .limit(12)

      if (topics.length === 0) {
        return await ctx.reply(
          '🗂️ No synthesized topics yet — save a few resources or open Topic Tree in the web app to build your knowledge clusters.'
        )
      }

      if (queryArg) {
        const matched = topics.find(
          (t) =>
            t.title.toLowerCase().includes(queryArg) ||
            t.slug.includes(queryArg) ||
            (t.parentTopic || '').toLowerCase().includes(queryArg)
        )
        if (!matched) {
          return await ctx.reply(`No topic matching "${queryArg}". Send /topics to list all clusters.`)
        }

        const sectionLines = (matched.sections || [])
          .slice(0, 3)
          .map((s, idx) => `${idx + 1}. ${s.heading}\n${s.body}`)
          .join('\n\n')

        const detailMsg = [
          `🧭 ${matched.title} (${matched.resourceCount} ${matched.resourceCount === 1 ? 'source' : 'sources'})`,
          `📂 ${matched.parentTopic || 'General Knowledge'}`,
          matched.overview ? `\n${matched.overview}` : '',
          sectionLines ? `\n${sectionLines}` : '',
        ]
          .filter(Boolean)
          .join('\n')
          .slice(0, MAX_TELEGRAM_MESSAGE_LENGTH)

        return await ctx.reply(detailMsg)
      }

      const lines = topics.slice(0, 8).map((t, i) => {
        const overviewSnippet = t.overview
          ? `\n   ${t.overview.slice(0, 110)}${t.overview.length > 110 ? '…' : ''}`
          : ''
        return `${i + 1}. 🧭 ${t.title} · ${t.resourceCount} ${t.resourceCount === 1 ? 'source' : 'sources'} [${t.parentTopic || 'General'}]${overviewSnippet}`
      })

      const message = `🗂️ Knowledge Clusters (${topics.length}):\n\n${lines.join('\n\n')}\n\nTip: send /topics <name> to read a Living Concept Note.`
      await ctx.reply(message.slice(0, MAX_TELEGRAM_MESSAGE_LENGTH))
    } catch (err) {
      console.error('Bot /topics error:', err)
      await ctx.reply('❌ Failed to load topics.')
    }
  })

  bot.command('search', async (ctx) => {
    try {
      const user = await getUser(ctx.from.id)
      if (!user) return await ctx.reply('Connect first: generate a code in Settings and send /connect YOUR_CODE')

      const query = ctx.message.text
        .replace(/^\/search(?:@\S+)?\s*/i, '')
        .trim()

      if (!query) return await ctx.reply('Usage: /search discipline')

      const result = await searchUserResourcesHybrid({
        userId: user._id,
        search: query,
        page: 1,
        limit: 5,
      })
      const resources = result.resources

      if (resources.length === 0) return await ctx.reply(`No results for "${query}"`)

      const list = resources.map((r) => {
        const icon = r.type === 'video' ? '▶️' : r.type === 'link' ? '🔗' : '📝'
        const matchLabel =
          r.searchMeta?.matchType === 'semantic' && r.searchMeta?.semanticScore > 0
            ? ` (${Math.round(r.searchMeta.semanticScore * 100)}% semantic)`
            : r.searchMeta?.matchType === 'hybrid' && r.searchMeta?.score > 0
              ? ` (${Math.round(r.searchMeta.score * 100)}% match)`
              : ''
        return `${icon} ${r.title}${matchLabel}${r.url ? '\n' + r.url : ''}`
      }).join('\n\n')

      await ctx.reply(`Results for "${query}":\n\n${list}`)
    } catch (err) {
      console.error('Bot /search error:', err)
      await ctx.reply('❌ Search failed. Try again.')
    }
  })

  bot.command('ask', async (ctx) => {
    try {
      const user = await getUser(ctx.from.id)
      if (!user) {
        return await ctx.reply(
          'Connect first: generate a code in Settings and send /connect YOUR_CODE'
        )
      }

      const question = ctx.message.text
        .replace(/^\/ask(?:@\S+)?\s*/i, '')
        .trim()

      if (!question) {
        return await ctx.reply(
          'Usage: /ask How do AI agent harnesses handle retries and guardrails?'
        )
      }

      if (question.length > 600) {
        return await ctx.reply('Please keep your /ask question under 600 characters.')
      }

      await ctx.sendChatAction('typing').catch(() => {})
      const thinkingMsg = await ctx.reply('🧠 Searching your Second Brain vault…')

      const result = await askVaultCopilot({
        userId: user._id,
        question,
      })

      const formatted = formatCopilotTelegramReply(result, MAX_TELEGRAM_MESSAGE_LENGTH)

      if (thinkingMsg?.chat?.id && thinkingMsg?.message_id) {
        await ctx.telegram
          .editMessageText(thinkingMsg.chat.id, thinkingMsg.message_id, undefined, formatted, {
            disable_web_page_preview: true,
          })
          .catch(async () => {
            await ctx.reply(formatted, { disable_web_page_preview: true })
          })
      } else {
        await ctx.reply(formatted, { disable_web_page_preview: true })
      }
    } catch (err) {
      console.error('Bot /ask error:', err)
      await ctx.reply('❌ Could not answer right now. Try again shortly.')
    }
  })

  bot.on('text', async (ctx) => {
    try {
      const user = await getUser(ctx.from.id)
      if (!user) return await ctx.reply('Connect first: generate a code in Settings and send /connect YOUR_CODE')

      const text = ctx.message.text
      if (text.startsWith('/')) return

      const urls = extractUrls(text)

      if (urls.length > 0) {
        const url = urls[0]
        await ctx.reply('🔄 Saving...')

        const videoId = extractYoutubeVideoId(url)
        if (videoId) {
          const video = await getYouTubeVideoById(videoId)
          if (!video) {
            return await ctx.reply('❌ Could not fetch video details.')
          }

          const tags = await getAutoTags(video.title)
          const resource = await Resource.create({
            userId: user._id,
            type: 'video',
            platform: 'youtube',
            title: video.title,
            channel: video.channel,
            videoId: video.videoId,
            thumbnail: video.thumbnail,
            url: video.url,
            tags,
            ingestionStatus: 'pending',
            embeddingStatus: 'pending',
          })
          emitToUser(user._id, 'resource:added', resource)

          const baseMessage = `✅ Saved!\n\n▶️ ${video.title}\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
          return await replyAndQueueIngestion(ctx, baseMessage, resource)
        }

        const customTitle = text.replace(url, '').trim()
        const title = customTitle || await fetchSafePageTitle(url)
        const siteName = new URL(url).hostname
        const tags = await getAutoTags(title)

        const resource = await Resource.create({
          userId: user._id,
          type: 'link',
          title,
          url,
          siteName,
          tags,
          ingestionStatus: 'pending',
          embeddingStatus: 'pending',
        })
        emitToUser(user._id, 'resource:added', resource)

        const baseMessage = `✅ Saved!\n\n🔗 ${title}\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
        return await replyAndQueueIngestion(ctx, baseMessage, resource)
      }

      const tags = await getAutoTags(text.slice(0, 100))
      const noteData = {
        userId: user._id,
        type: 'note',
        title: makeFallbackTitle(text),
        body: text,
        tags,
        embeddingStatus: 'pending',
      }
      noteData.ingestionStatus = shouldIngestResource(noteData) ? 'pending' : 'ready'

      const resource = await Resource.create(noteData)
      emitToUser(user._id, 'resource:added', resource)

      const baseMessage = `✅ Note saved!\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
      await replyAndQueueIngestion(ctx, baseMessage, resource)
    } catch (err) {
      console.error('Bot text error:', err)
      await ctx.reply('❌ Failed to save. Try again.')
    }
  })

  bot.on('photo', async (ctx) => {
    try {
      const user = await getUser(ctx.from.id)
      if (!user) return await ctx.reply('Connect first: generate a code in Settings and send /connect YOUR_CODE')

      await ctx.reply('📸 Processing... (~15 seconds)')

      // 1. Download highest-resolution photo bytes
      const photo = ctx.message.photo[ctx.message.photo.length - 1]
      const fileLink = await ctx.telegram.getFileLink(photo.file_id)
      const imageRes = await fetch(fileLink.href, { signal: AbortSignal.timeout(15000) })
      if (!imageRes.ok) {
        throw new Error(`Failed to download Telegram photo (${imageRes.status})`)
      }
      const imageBuffer = Buffer.from(await imageRes.arrayBuffer())

      // 2. Run OCR via shared serialized worker
      const { extractedText } = await analyzeScreenshot(imageBuffer)
      if (!extractedText) {
        return await ctx.reply('❌ Could not read any text from that image.')
      }

      // 3. Handle 1+ URLs found in OCR text
      const foundUrls = extractUrls(extractedText)
      if (foundUrls.length === 1) {
        const videoId = extractYoutubeVideoId(foundUrls[0])
        if (videoId) {
          const video = await getYouTubeVideoById(videoId).catch(() => null)
          if (video) {
            const existing = await Resource.findOne({
              userId: user._id,
              videoId: video.videoId,
            })
            if (existing) {
              return await ctx.reply(
                `ℹ️ Already in your library!\n\n▶️ ${existing.title}\n🔗 ${existing.url || video.url}`
              )
            }

            const tags = await getAutoTags(video.title)
            const resource = await Resource.create({
              userId: user._id,
              type: 'video',
              platform: 'youtube',
              title: video.title,
              channel: video.channel,
              videoId: video.videoId,
              thumbnail: video.thumbnail,
              url: video.url,
              extractedText,
              tags,
              ingestionStatus: 'pending',
              embeddingStatus: 'pending',
            })
            emitToUser(user._id, 'resource:added', resource)
            const baseMessage = `✅ Found and saved!\n\n▶️ ${video.title}\n🔗 ${video.url}\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
            return await replyAndQueueIngestion(ctx, baseMessage, resource)
          }
        }
      }

      if (foundUrls.length >= 1) {
        const tags = await getAutoTags(extractedText.slice(0, 100))
        const savedResources = []

        for (const url of foundUrls.slice(0, 10)) {
          try {
            const siteName = new URL(url).hostname
            const title = foundUrls.length === 1 ? await fetchSafePageTitle(url) : siteName
            const resource = await Resource.create({
              userId: user._id,
              type: 'link',
              title,
              url,
              siteName,
              extractedText,
              tags,
              ingestionStatus: 'pending',
              embeddingStatus: 'pending',
            })
            emitToUser(user._id, 'resource:added', resource)
            savedResources.push(resource)
          } catch {
            continue
          }
        }

        if (savedResources.length === 1) {
          const single = savedResources[0]
          const baseMessage = `✅ Saved 1 link!\n\n🔗 ${single.title}`
          return await replyAndQueueIngestion(ctx, baseMessage, single)
        }

        if (savedResources.length > 1) {
          savedResources.forEach((r) => enqueueContentIngestion(r._id))
          return await ctx.reply(
            `✅ Saved ${savedResources.length} links!\n\n${savedResources.map((r) => `🔗 ${r.title}`).join('\n')}\n\n🧠 AI summaries are generating in the background.`
          )
        }
      }

      // 4. Classify screenshot & extract structured metadata via Groq
      const classification = await classifyScreenshotOcr(extractedText)
      const isNotVideo = !classification.isVideo || !classification.title

      if (isNotVideo) {
        const tags = await getAutoTags(extractedText.slice(0, 100))
        const noteData = {
          userId: user._id,
          type: 'note',
          title: makeFallbackTitle(extractedText, 'Image note'),
          body: extractedText,
          extractedText,
          tags,
          embeddingStatus: 'pending',
        }
        noteData.ingestionStatus = shouldIngestResource(noteData) ? 'pending' : 'ready'

        const resource = await Resource.create(noteData)
        emitToUser(user._id, 'resource:added', resource)

        const baseMessage = `✅ Saved as note!\n\n📝 Text extracted from image\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}\n\nPreview:\n${extractedText.slice(0, 150)}`
        return await replyAndQueueIngestion(ctx, baseMessage, resource)
      }

      // 5. Search & rank top YouTube candidates using title, channel, views, and upload age
      let matchedVideo = null
      try {
        const { bestMatch } = await findBestYouTubeMatches(classification, 5)
        matchedVideo = bestMatch
      } catch (ytErr) {
        console.error('Bot photo YouTube search error:', ytErr.message)
      }

      if (matchedVideo) {
        const existing = await Resource.findOne({
          userId: user._id,
          videoId: matchedVideo.videoId,
        })
        if (existing) {
          return await ctx.reply(
            `ℹ️ Already in your library!\n\n▶️ ${existing.title}\n🔗 ${existing.url || matchedVideo.url}`
          )
        }

        const tags = await getAutoTags(matchedVideo.title)
        const resource = await Resource.create({
          userId: user._id,
          type: 'video',
          platform: 'youtube',
          title: matchedVideo.title,
          channel: matchedVideo.channel,
          videoId: matchedVideo.videoId,
          thumbnail: matchedVideo.thumbnail,
          url: matchedVideo.url,
          extractedText,
          tags,
          ingestionStatus: 'pending',
          embeddingStatus: 'pending',
        })
        emitToUser(user._id, 'resource:added', resource)

        const baseMessage = `✅ Found and saved!\n\n▶️ ${matchedVideo.title}\n🔗 ${matchedVideo.url}\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
        return await replyAndQueueIngestion(ctx, baseMessage, resource)
      }

      const tags = await getAutoTags(extractedText.slice(0, 100))
      const fallbackNoteData = {
        userId: user._id,
        type: 'note',
        title: makeFallbackTitle(extractedText, 'Image note'),
        body: extractedText,
        extractedText,
        tags,
        embeddingStatus: 'pending',
      }
      fallbackNoteData.ingestionStatus = shouldIngestResource(fallbackNoteData) ? 'pending' : 'ready'

      const resource = await Resource.create(fallbackNoteData)
      emitToUser(user._id, 'resource:added', resource)

      const baseMessage = `✅ Saved as note!\n\n📝 No video found, saved text instead\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
      await replyAndQueueIngestion(ctx, baseMessage, resource)
    } catch (err) {
      console.error('Bot photo error:', err)
      await ctx.reply('❌ Failed to process image.')
    }
  })

  let isRunning = false

  bot.launch(() => {
    isRunning = true
    console.log('🤖 Telegram bot is running')
  }).catch((err) => {
    isRunning = false
    console.error('Telegram bot launch error:', err.message)
  })

  const stopBot = (signal) => {
    if (!isRunning) return
    isRunning = false
    try {
      bot.stop(signal)
    } catch (err) {
      console.error(`Telegram bot stop (${signal}) error:`, err.message)
    }
  }

  process.once('SIGINT', () => stopBot('SIGINT'))
  process.once('SIGTERM', () => stopBot('SIGTERM'))

  return bot
}
