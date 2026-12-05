import { useState, useCallback, useEffect } from 'react'
import { getResources, getTags, getTopics } from '../services/resourceService'
import { dummyResources, dummyTopics } from '../data/dummyData'
import { ResourceContext } from './resource-context.js'

const DEFAULT_TAGS = ['coding', 'self-help', 'career', 'discipline']

const hasToken = () => Boolean(localStorage.getItem('token'))

async function fetchResourceData() {
  const [resourcesResponse, tagsResponse, topicsResponse] = await Promise.all([
    getResources({ limit: 1000 }),
    getTags(),
    getTopics().catch(() => ({ data: { data: [] } })),
  ])

  return {
    resources: resourcesResponse.data.data || [],
    tags: tagsResponse.data.data || [],
    topics: topicsResponse.data?.data || [],
  }
}

export function ResourceProvider({ children }) {
  const [allResources, setAllResources] = useState(() =>
    hasToken() ? [] : dummyResources
  )

  const [tags, setTags] = useState(() =>
    hasToken() ? [] : DEFAULT_TAGS
  )

  const [topicCount, setTopicCount] = useState(() =>
    hasToken() ? 0 : dummyTopics.length
  )

  const [loading, setLoading] = useState(() => hasToken())

  const refresh = useCallback(async () => {
    if (!hasToken()) {
      setAllResources(dummyResources)
      setTags(DEFAULT_TAGS)
      setTopicCount(dummyTopics.length)
      setLoading(false)
      return
    }

    setLoading(true)

    try {
      const data = await fetchResourceData()

      setAllResources(data.resources)
      setTags(data.tags)
      setTopicCount(data.topics.length)
    } catch (err) {
      console.error('ResourceContext refresh failed:', err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!hasToken()) return

    let active = true

    fetchResourceData()
      .then(({ resources, tags: fetchedTags, topics }) => {
        if (!active) return

        setAllResources(resources)
        setTags(fetchedTags)
        setTopicCount(topics.length)
      })
      .catch((err) => {
        if (active) {
          console.error('ResourceContext initial load failed:', err)
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })

    return () => {
      active = false
    }
  }, [])

  const sevenDaysAgo = new Date()
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)

  const counts = {
    all: allResources.length,
    topics: topicCount,
    digest: allResources.filter(
      (resource) => new Date(resource.createdAt) >= sevenDaysAgo
    ).length,
    links: allResources.filter((r) => r.type === 'link').length,
    youtube: allResources.filter(
      (r) => r.type === 'video' && r.platform === 'youtube'
    ).length,
    reels: allResources.filter(
      (r) => r.type === 'video' && r.platform === 'instagram'
    ).length,
    notes: allResources.filter((r) => r.type === 'note').length,
    favorites: allResources.filter((r) => r.isFavorite).length,
  }

  return (
    <ResourceContext.Provider
      value={{ allResources, counts, tags, loading, refresh }}
    >
      {children}
    </ResourceContext.Provider>
  )
}
