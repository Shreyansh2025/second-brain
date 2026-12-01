import { decodeHtml } from './decodeHtml.js'

export const extractYoutubeVideoId = (rawUrl) => {
  try {
    const urlObj = new URL(rawUrl)
    const host = urlObj.hostname.replace(/^www\./, '').toLowerCase()

    if (host === 'youtu.be') {
      const id = urlObj.pathname.split('/').filter(Boolean)[0]
      return id || null
    }

    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const vParam = urlObj.searchParams.get('v')
      if (vParam) return vParam

      const segments = urlObj.pathname.split('/').filter(Boolean)
      if (segments.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(segments[0])) {
        return segments[1]
      }
    }

    return null
  } catch {
    return null
  }
}

export const getYouTubeVideoById = async (videoId) => {
  const url = new URL('https://www.googleapis.com/youtube/v3/videos')
  url.searchParams.set('part', 'snippet')
  url.searchParams.set('id', videoId)
  url.searchParams.set('key', process.env.YOUTUBE_API_KEY)

  const res = await fetch(url)
  const data = await res.json()
  if (data.error) throw new Error(data.error.message)

  const item = data.items?.[0]
  if (!item) return null

  return {
    videoId,
    title: decodeHtml(item.snippet.title),
    channel: decodeHtml(item.snippet.channelTitle),
    thumbnail: item.snippet.thumbnails?.medium?.url || item.snippet.thumbnails?.default?.url || '',
    url: `https://www.youtube.com/watch?v=${videoId}`,
  }
}

export const searchYouTube = async (query, maxResults = 5) => {
  const url = new URL('https://www.googleapis.com/youtube/v3/search')
  url.searchParams.set('part', 'snippet')
  url.searchParams.set('q', query)
  url.searchParams.set('type', 'video')
  url.searchParams.set('maxResults', String(maxResults))
  url.searchParams.set('key', process.env.YOUTUBE_API_KEY)

  const res = await fetch(url)
  const data = await res.json()
  if (data.error) throw new Error(data.error.message)

  return (data.items ?? []).map(item => ({
    videoId: item.id.videoId,
    title: decodeHtml(item.snippet.title),
    channel: decodeHtml(item.snippet.channelTitle),
    thumbnail: item.snippet.thumbnails?.medium?.url || item.snippet.thumbnails?.default?.url || '',
    url: `https://www.youtube.com/watch?v=${item.id.videoId}`,
  }))
}
