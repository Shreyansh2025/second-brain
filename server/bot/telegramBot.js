import crypto from 'crypto'
import dns from 'dns/promises'
import net from 'net'
import { Telegraf } from 'telegraf'
import Groq from 'groq-sdk'
import Resource from '../models/Resource.js'
import User from '../models/User.js'
import { analyzeScreenshot } from '../services/screenshotProcessor.js'
import { decodeHtml } from '../utils/decodeHtml.js'
import { emitToUser } from '../utils/socket.js'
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

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const makeFallbackTitle = (text, fallback = 'Untitled note') => {
  const firstLine = (text || '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean)

  if (!firstLine) return fallback
  return firstLine.length > 60 ? `${firstLine.slice(0, 60)}...` : firstLine
}

const isPrivateIp = (ip) => {
  if (!ip) return true
  const normalized = ip.toLowerCase()

  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7)
    return net.isIP(mapped) === 4 ? isPrivateIp(mapped) : true
  }

  const version = net.isIP(normalized)
  if (version === 4) {
    const [a, b] = normalized.split('.').map(Number)
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    )
  }

  if (version === 6) {
    return (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      /^fe[89ab]/.test(normalized) ||
      normalized.startsWith('ff')
    )
  }

  return true
}

const isSafeExternalUrl = async (rawUrl) => {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false

    const host = parsed.hostname.toLowerCase()
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false
    }

    if (net.isIP(host)) {
      return !isPrivateIp(host)
    }

    const records = await dns.lookup(host, { all: true })
    if (!records || records.length === 0) return false

    return records.every((record) => !isPrivateIp(record.address))
  } catch {
    return false
  }
}

const fetchSafePageTitle = async (rawUrl) => {
  const fallback = new URL(rawUrl).hostname

  try {
    let currentUrl = rawUrl

    for (let hops = 0; hops < 4; hops++) {
      if (!(await isSafeExternalUrl(currentUrl))) return fallback

      const res = await fetch(currentUrl, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      })

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location) return fallback
        currentUrl = new URL(location, currentUrl).href
        continue
      }

      if (!res.ok) return fallback

      const html = await res.text()
      const match = html.match(/<title[^>]*>([^<]+)<\/title>/i)
      const decoded = match ? decodeHtml(match[1]).replace(/\s+/g, ' ').trim() : ''
      return decoded || fallback
    }

    return fallback
  } catch {
    return fallback
  }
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
          `Welcome back ${user.name}! 🧠\n\nSend me anything to save it:\n\n🔗 URL → link\n▶️ YouTube URL → video\n📸 Screenshot → OCR pipeline\n📝 Text → note\n\n/list — recent saves\n/digest — this week\n/search [query] — search\n/disconnect — unlink Telegram`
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

  bot.command('search', async (ctx) => {
    try {
      const user = await getUser(ctx.from.id)
      if (!user) return await ctx.reply('Connect first: generate a code in Settings and send /connect YOUR_CODE')

      const query = ctx.message.text
        .replace(/^\/search(?:@\S+)?\s*/i, '')
        .trim()

      if (!query) return await ctx.reply('Usage: /search discipline')

      const regex = { $regex: escapeRegex(query), $options: 'i' }
      const resources = await Resource.find({
        userId: user._id,
        $or: [{ title: regex }, { tags: regex }, { body: regex }, { extractedText: regex }],
      }).limit(5)

      if (resources.length === 0) return await ctx.reply(`No results for "${query}"`)

      const list = resources.map((r) => {
        const icon = r.type === 'video' ? '▶️' : r.type === 'link' ? '🔗' : '📝'
        return `${icon} ${r.title}${r.url ? '\n' + r.url : ''}`
      }).join('\n\n')

      await ctx.reply(`Results for "${query}":\n\n${list}`)
    } catch (err) {
      console.error('Bot /search error:', err)
      await ctx.reply('❌ Search failed. Try again.')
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
          })
          emitToUser(user._id, 'resource:added', resource)

          return await ctx.reply(
            `✅ Saved!\n\n▶️ ${video.title}\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
          )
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
        })
        emitToUser(user._id, 'resource:added', resource)

        return await ctx.reply(
          `✅ Saved!\n\n🔗 ${title}\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
        )
      }

      const tags = await getAutoTags(text.slice(0, 100))
      const resource = await Resource.create({
        userId: user._id,
        type: 'note',
        title: makeFallbackTitle(text),
        body: text,
        tags,
      })
      emitToUser(user._id, 'resource:added', resource)

      await ctx.reply(`✅ Note saved!\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`)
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
            })
            emitToUser(user._id, 'resource:added', resource)
            return await ctx.reply(
              `✅ Found and saved!\n\n▶️ ${video.title}\n🔗 ${video.url}\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
            )
          }
        }
      }

      if (foundUrls.length >= 1) {
        const tags = await getAutoTags(extractedText.slice(0, 100))
        const savedTitles = []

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
            })
            emitToUser(user._id, 'resource:added', resource)
            savedTitles.push(title)
          } catch {
            continue
          }
        }

        if (savedTitles.length > 0) {
          return await ctx.reply(
            `✅ Saved ${savedTitles.length} link${savedTitles.length > 1 ? 's' : ''}!\n\n${savedTitles.map((t) => `🔗 ${t}`).join('\n')}`
          )
        }
      }

      // 4. Classify screenshot & extract structured metadata via Groq
      const classification = await classifyScreenshotOcr(extractedText)
      const isNotVideo = !classification.isVideo || !classification.title

      if (isNotVideo) {
        const tags = await getAutoTags(extractedText.slice(0, 100))
        const resource = await Resource.create({
          userId: user._id,
          type: 'note',
          title: makeFallbackTitle(extractedText, 'Image note'),
          body: extractedText,
          extractedText,
          tags,
        })
        emitToUser(user._id, 'resource:added', resource)

        return await ctx.reply(
          `✅ Saved as note!\n\n📝 Text extracted from image\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}\n\nPreview:\n${extractedText.slice(0, 150)}`
        )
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
        })
        emitToUser(user._id, 'resource:added', resource)

        return await ctx.reply(
          `✅ Found and saved!\n\n▶️ ${matchedVideo.title}\n🔗 ${matchedVideo.url}\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
        )
      }

      const tags = await getAutoTags(extractedText.slice(0, 100))
      const resource = await Resource.create({
        userId: user._id,
        type: 'note',
        title: makeFallbackTitle(extractedText, 'Image note'),
        body: extractedText,
        extractedText,
        tags,
      })
      emitToUser(user._id, 'resource:added', resource)

      await ctx.reply(
        `✅ Saved as note!\n\n📝 No video found, saved text instead\n🏷️ ${tags.length > 0 ? tags.join(', ') : 'no tags'}`
      )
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
