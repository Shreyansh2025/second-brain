import { useState, useEffect } from 'react'
import {
  deleteResource,
  getTopicById,
  getTopics,
  rebuildTopics,
  synthesizeTopic,
} from '../services/resourceService'
import { dummyResources, dummyTopics } from '../data/dummyData'
import { useResources } from '../hooks/useResources'
import { useSocket } from '../hooks/useSocket'
import ResourceDetailModal from '../components/ResourceDetailModal'

const DOMAIN_DOT_COLORS = [
  '#7F77DD',
  '#5DCAA5',
  '#EF9F27',
  '#D4537E',
  '#38BDF8',
  '#A78BFA',
]

const groupTopicsByParent = (topics = []) => {
  const map = new Map()
  for (const topic of topics) {
    const parent = topic.parentTopic || 'General Knowledge'
    if (!map.has(parent)) {
      map.set(parent, {
        parentTopic: parent,
        topics: [],
        resourceSet: new Set(),
      })
    }
    const entry = map.get(parent)
    entry.topics.push(topic)
    for (const rid of topic.resourceIds || []) {
      entry.resourceSet.add(String(rid))
    }
  }

  return Array.from(map.values())
    .map((g) => ({
      parentTopic: g.parentTopic,
      sourceCount: g.resourceSet.size,
      topics: [...g.topics].sort(
        (a, b) => (b.resourceCount || 0) - (a.resourceCount || 0)
      ),
    }))
    .sort(
      (a, b) =>
        b.sourceCount - a.sourceCount || a.parentTopic.localeCompare(b.parentTopic)
    )
}

const buildLocalGraphEdges = (topics = []) => {
  const edges = []
  for (let i = 0; i < topics.length; i += 1) {
    const a = topics[i]
    const resA = new Set((a.resourceIds || []).map(String))
    const entA = new Set((a.keyEntities || []).map((e) => e.toLowerCase()))

    for (let j = i + 1; j < topics.length; j += 1) {
      const b = topics[j]
      let sharedResources = 0
      for (const id of b.resourceIds || []) {
        if (resA.has(String(id))) sharedResources += 1
      }
      let sharedEntities = 0
      for (const ent of b.keyEntities || []) {
        if (entA.has(ent.toLowerCase())) sharedEntities += 1
      }
      if (sharedResources > 0 || sharedEntities > 0) {
        edges.push({
          fromTopicId: String(a._id),
          toTopicId: String(b._id),
          fromTitle: a.title,
          toTitle: b.title,
          sharedResources,
          sharedEntities,
          weight: sharedResources * 3 + sharedEntities * 2,
        })
      }
    }
  }
  return edges.sort((x, y) => y.weight - x.weight).slice(0, 20)
}

const shortenCitationLabel = (citation, resourceDoc) => {
  const creator =
    resourceDoc?.channel ||
    citation?.channel ||
    resourceDoc?.siteName ||
    citation?.siteName ||
    ''
  const title = resourceDoc?.title || citation?.title || 'Source'
  if (creator) {
    return creator.length > 22 ? `${creator.slice(0, 22)}…` : creator
  }
  return title.length > 26 ? `${title.slice(0, 26)}…` : title
}

export default function Topics({
  activeNav = 'topics',
  searchQuery = '',
  refreshKey = 0,
  onEntityClick,
  onTopicClick,
}) {
  const { allResources, refresh } = useResources()
  const [topics, setTopics] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedTopicId, setSelectedTopicId] = useState(null)
  const [topicDetailCache, setTopicDetailCache] = useState({})
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [collapsedDomains, setCollapsedDomains] = useState({})
  const [leftTab, setLeftTab] = useState('tree')
  const [synthesizing, setSynthesizing] = useState(false)
  const [rebuilding, setRebuilding] = useState(false)
  const [selectedResource, setSelectedResource] = useState(null)

  const isGuest = !localStorage.getItem('token')

  useEffect(() => {
    let cancelled = false

    const loadTopics = async () => {
      if (!localStorage.getItem('token')) {
        if (!cancelled) {
          setTopics(dummyTopics)
          setLoading(false)
        }
        return
      }

      try {
        setLoading(true)
        setError('')
        const res = await getTopics()
        if (!cancelled) {
          setTopics(res.data?.data || [])
        }
      } catch {
        if (!cancelled) {
          setError('Failed to load Topic Tree')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    loadTopics()
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  // Resolve requested topic from activeNav ("topic:<titleOrSlug>") or user click
  const navRequestedRef =
    typeof activeNav === 'string' && activeNav.startsWith('topic:')
      ? activeNav.slice('topic:'.length).trim().toLowerCase()
      : ''

  const filteredTopics = searchQuery.trim()
    ? topics.filter((t) => {
        const q = searchQuery.trim().toLowerCase()
        const corpus = [
          t.title,
          t.parentTopic,
          t.overview,
          ...(t.keyEntities || []),
          ...((t.sections || []).map((s) => `${s.heading} ${s.body}`)),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return corpus.includes(q)
      })
    : topics

  const navMatchedTopic = navRequestedRef
    ? topics.find(
        (t) =>
          String(t._id).toLowerCase() === navRequestedRef ||
          (t.slug || '').toLowerCase() === navRequestedRef ||
          (t.title || '').toLowerCase() === navRequestedRef
      )
    : null

  const activeTopic =
    (selectedTopicId &&
      filteredTopics.find((t) => String(t._id) === String(selectedTopicId))) ||
    (navMatchedTopic &&
      filteredTopics.find((t) => String(t._id) === String(navMatchedTopic._id))) ||
    filteredTopics[0] ||
    null

  const activeTopicId = activeTopic?._id ? String(activeTopic._id) : ''

  // Fetch hydrated sources when activeTopic changes or finishes synthesis
  useEffect(() => {
    if (!activeTopicId || isGuest) return
    let cancelled = false

    const loadDetail = async () => {
      try {
        setLoadingDetail(true)
        const res = await getTopicById(activeTopicId)
        const detail = res.data?.data
        if (!cancelled && detail?._id) {
          setTopicDetailCache((prev) => ({
            ...prev,
            [String(detail._id)]: detail,
          }))
        }
      } catch {
        // silent fallback to list-level topic fields
      } finally {
        if (!cancelled) {
          setLoadingDetail(false)
        }
      }
    }

    loadDetail()
    return () => {
      cancelled = true
    }
  }, [activeTopicId, activeTopic?.lastSynthesizedAt, activeTopic?.synthesisStatus, isGuest])

  useSocket(
    null,
    (deletedResourceId) => {
      setSelectedResource((curr) =>
        curr?._id === deletedResourceId ? null : curr
      )
      refresh()
    },
    (updatedResource) => {
      setSelectedResource((curr) =>
        curr?._id === updatedResource._id ? updatedResource : curr
      )
    },
    (updatedTopic) => {
      if (!updatedTopic?._id) return
      setTopics((prev) => {
        const exists = prev.some((t) => String(t._id) === String(updatedTopic._id))
        if (!exists) return [updatedTopic, ...prev]
        return prev.map((t) =>
          String(t._id) === String(updatedTopic._id) ? updatedTopic : t
        )
      })
      refresh()
    },
    (deletedTopicId) => {
      setTopics((prev) => prev.filter((t) => String(t._id) !== String(deletedTopicId)))
      setSelectedTopicId((curr) =>
        String(curr) === String(deletedTopicId) ? null : curr
      )
      refresh()
    }
  )

  const handleToggleDomain = (domain) => {
    setCollapsedDomains((prev) => ({
      ...prev,
      [domain]: !prev[domain],
    }))
  }

  const handleSelectTopic = (topic) => {
    if (!topic?._id) return
    setSelectedTopicId(String(topic._id))
  }

  const handleRefreshSynthesis = async () => {
    if (!activeTopic?._id || isGuest || synthesizing) return
    try {
      setSynthesizing(true)
      const res = await synthesizeTopic(activeTopic._id)
      const next = res.data?.data
      if (next?._id) {
        setTopics((prev) =>
          prev.map((t) => (String(t._id) === String(next._id) ? next : t))
        )
      }
    } catch (err) {
      console.error('Topic synthesis trigger failed:', err)
    } finally {
      setSynthesizing(false)
    }
  }

  const handleRebuildTree = async (force = false) => {
    if (isGuest || rebuilding) return
    try {
      setRebuilding(true)
      await rebuildTopics({ force, limit: 80 })
      const res = await getTopics()
      setTopics(res.data?.data || [])
      refresh()
    } catch (err) {
      console.error('Rebuild Topic Tree failed:', err)
    } finally {
      setRebuilding(false)
    }
  }

  const handleDeleteResource = async (id) => {
    try {
      await deleteResource(id)
      setSelectedResource((curr) => (curr?._id === id ? null : curr))
      refresh()
    } catch (err) {
      console.error('Delete resource failed:', err)
    }
  }

  const handleResourceUpdated = (updated) => {
    if (!updated?._id) return
    setSelectedResource((curr) => (curr?._id === updated._id ? updated : curr))
    refresh()
  }

  const domainGroups = groupTopicsByParent(filteredTopics)
  const graphEdges = buildLocalGraphEdges(filteredTopics)

  const uniqueClusteredIds = new Set()
  for (const t of topics) {
    for (const rid of t.resourceIds || []) {
      uniqueClusteredIds.add(String(rid))
    }
  }

  const pendingTopicsCount = topics.filter(
    (t) => t.synthesisStatus === 'pending'
  ).length

  // Resolve hydrated sources for the active Living Concept Note
  const cachedDetail = activeTopicId ? topicDetailCache[activeTopicId] : null
  const displayTopic = cachedDetail || activeTopic

  const sourceByIndex = new Map()
  const compiledSources = []

  if (displayTopic) {
    if (isGuest) {
      for (const cit of displayTopic.citations || []) {
        const doc = dummyResources.find(
          (r) => String(r._id) === String(cit.resourceId)
        )
        if (doc) {
          sourceByIndex.set(cit.index, { citation: cit, resource: doc })
          compiledSources.push({ index: cit.index, resource: doc })
        }
      }
    } else if (Array.isArray(cachedDetail?.sources) && cachedDetail.sources.length > 0) {
      for (const entry of cachedDetail.sources) {
        const cit = (displayTopic.citations || []).find(
          (c) => c.index === entry.index
        )
        sourceByIndex.set(entry.index, {
          citation: cit || { index: entry.index, title: entry.resource?.title },
          resource: entry.resource,
        })
        compiledSources.push(entry)
      }
    } else {
      for (const cit of displayTopic.citations || []) {
        const fallbackDoc = allResources.find(
          (r) => String(r._id) === String(cit.resourceId)
        )
        sourceByIndex.set(cit.index, { citation: cit, resource: fallbackDoc || null })
        if (fallbackDoc) {
          compiledSources.push({ index: cit.index, resource: fallbackDoc })
        }
      }
    }
  }

  const renderSectionBodyWithCitations = (bodyText = '') => {
    const parts = String(bodyText || '').split(/(\[\d+\])/g)
    return parts.map((segment, idx) => {
      const match = segment.match(/^\[(\d+)\]$/)
      if (!match) {
        return <span key={idx}>{segment}</span>
      }
      const citeIndex = Number(match[1])
      const resolved = sourceByIndex.get(citeIndex)
      if (!resolved) {
        return (
          <span
            key={idx}
            className="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded bg-[#1E1B2E] text-[#B4A9FF] text-[10px] font-mono tabular-nums"
          >
            [{citeIndex}]
          </span>
        )
      }

      const shortLabel = shortenCitationLabel(resolved.citation, resolved.resource)
      return (
        <button
          key={idx}
          type="button"
          onClick={() => {
            if (resolved.resource) {
              setSelectedResource(resolved.resource)
            }
          }}
          disabled={!resolved.resource}
          title={resolved.resource?.title || resolved.citation?.title || `Source ${citeIndex}`}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-1 rounded bg-[#1E1B2E] border border-[#6956E3]/40 text-[#B4A9FF] hover:bg-[#6956E3]/25 hover:text-white text-[10px] font-mono tabular-nums transition-colors align-baseline disabled:opacity-60"
        >
          [{citeIndex}] {shortLabel}
        </button>
      )
    })
  }

  if (loading) {
    return (
      <div className="flex-1 p-6">
        <p className="text-[#555] text-sm">Loading Topic Tree…</p>
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="grid grid-cols-1 lg:grid-cols-12 min-h-full">
        {/* Left Column: Knowledge Clusters Tree & Graph */}
        <section
          aria-label="Topic tree"
          className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-[#222] bg-[#121216] p-4 sm:p-5 flex flex-col gap-4"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#ededf2]">
                Knowledge Clusters
              </h2>
              <p className="text-[11px] text-[#787887] tabular-nums mt-0.5">
                {uniqueClusteredIds.size}{' '}
                {uniqueClusteredIds.size === 1 ? 'resource' : 'resources'} grouped across{' '}
                {topics.length} {topics.length === 1 ? 'topic' : 'topics'}
              </p>
            </div>

            {pendingTopicsCount > 0 ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1E1B2E] border border-[#6956E3]/40 text-[10px] font-mono text-[#B4A9FF] tabular-nums">
                <i className="ti ti-loader-2 animate-spin text-[11px]" />
                Synthesizing ({pendingTopicsCount})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#191922] border border-[#262632] text-[10px] font-mono text-[#8E8E9E]">
                Auto-synced
              </span>
            )}
          </div>

          {/* Tree / Graph Toggle + Sync Controls */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex rounded-md bg-[#181820] border border-[#262632] p-0.5">
              <button
                type="button"
                onClick={() => setLeftTab('tree')}
                className={`px-2.5 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                  leftTab === 'tree'
                    ? 'bg-[#26243b] text-[#c7c1ff]'
                    : 'text-[#787887] hover:text-[#ccc]'
                }`}
              >
                <i className="ti ti-sitemap text-xs" />
                Tree
              </button>
              <button
                type="button"
                onClick={() => setLeftTab('graph')}
                className={`px-2.5 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                  leftTab === 'graph'
                    ? 'bg-[#26243b] text-[#c7c1ff]'
                    : 'text-[#787887] hover:text-[#ccc]'
                }`}
              >
                <i className="ti ti-topology-star-3 text-xs" />
                Graph
              </button>
            </div>

            {!isGuest && (
              <button
                type="button"
                onClick={() => handleRebuildTree(false)}
                disabled={rebuilding}
                title="Cluster any ungrouped resources and refresh stale concept notes"
                className="px-2.5 py-1 rounded-md bg-[#181820] border border-[#262632] hover:border-[#6956E3] text-[11px] text-[#a39de8] hover:text-white disabled:opacity-50 inline-flex items-center gap-1 transition-colors"
              >
                <i
                  className={`ti ${
                    rebuilding ? 'ti-loader-2 animate-spin' : 'ti-refresh'
                  } text-xs`}
                />
                Sync clusters
              </button>
            )}
          </div>

          {error && <p className="text-xs text-red-400">{error}</p>}

          {filteredTopics.length === 0 ? (
            <div className="rounded-lg bg-[#16161d] border border-[#22222c] p-5 text-center space-y-2.5">
              <i className="ti ti-sitemap text-3xl text-[#343446]" />
              <p className="text-xs text-[#999]">
                {searchQuery
                  ? `No topics matching "${searchQuery}"`
                  : 'No synthesized topics yet'}
              </p>
              <p className="text-[11px] text-[#666]">
                {searchQuery
                  ? 'Clear your search filter to browse all knowledge clusters.'
                  : allResources.length > 0
                    ? 'Click Sync clusters to group your saved resources into Living Concept Notes.'
                    : 'Save videos, articles, or notes — Second Brain automatically organizes them into Living Concept Notes.'}
              </p>
              {!isGuest && !searchQuery && allResources.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleRebuildTree(true)}
                  disabled={rebuilding}
                  className="px-3 py-1.5 rounded-md bg-[#7F77DD] hover:bg-[#6e66cc] text-xs text-white font-medium inline-flex items-center gap-1.5"
                >
                  <i
                    className={`ti ${
                      rebuilding ? 'ti-loader-2 animate-spin' : 'ti-sparkles'
                    } text-xs`}
                  />
                  Build Topic Tree now
                </button>
              )}
            </div>
          ) : leftTab === 'tree' ? (
            <div className="flex flex-col gap-2.5">
              {domainGroups.map((group, groupIdx) => {
                const isCollapsed = Boolean(collapsedDomains[group.parentTopic])
                const dotColor = DOMAIN_DOT_COLORS[groupIdx % DOMAIN_DOT_COLORS.length]

                return (
                  <div
                    key={group.parentTopic}
                    className="bg-[#16161e] border border-[#22222e] rounded-lg p-3 flex flex-col gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleDomain(group.parentTopic)}
                      className="flex items-center justify-between w-full text-left gap-2"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <i
                          className={`ti ${
                            isCollapsed ? 'ti-chevron-right' : 'ti-chevron-down'
                          } text-xs text-[#8E8E9E] shrink-0`}
                        />
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: dotColor }}
                        />
                        <span className="text-xs font-medium text-[#F4F4F7] truncate">
                          {group.parentTopic}
                        </span>
                      </span>
                      <span className="text-[10px] font-mono text-[#787887] tabular-nums shrink-0">
                        {group.sourceCount}{' '}
                        {group.sourceCount === 1 ? 'source' : 'sources'}
                      </span>
                    </button>

                    {!isCollapsed && (
                      <div className="pl-4 ml-2 border-l border-[#262634] flex flex-col gap-1">
                        {group.topics.map((topic) => {
                          const isSelected = String(topic._id) === activeTopicId
                          return (
                            <button
                              key={topic._id}
                              type="button"
                              onClick={() => handleSelectTopic(topic)}
                              className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left transition-colors ${
                                isSelected
                                  ? 'bg-[#1E1B2E] border border-[#6956E3]/40 text-[#B4A9FF]'
                                  : 'text-[#9a9ab0] hover:text-[#F4F4F7] hover:bg-[#1c1c26]'
                              }`}
                            >
                              <span className="text-xs truncate flex items-center gap-1.5">
                                {topic.synthesisStatus === 'pending' && (
                                  <i className="ti ti-loader-2 animate-spin text-[10px] text-[#B4A9FF]" />
                                )}
                                {topic.title}
                              </span>
                              <span className="text-[10px] font-mono tabular-nums shrink-0 opacity-80">
                                {topic.resourceCount || 0}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            /* Knowledge Graph Node & Edge Explorer */
            <div className="space-y-3">
              <div className="rounded-lg bg-[#16161e] border border-[#22222e] p-3 space-y-2.5">
                <p className="text-[10px] uppercase tracking-widest text-[#787887]">
                  Concept Nodes (sized by sources)
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {filteredTopics.map((topic, idx) => {
                    const isSelected = String(topic._id) === activeTopicId
                    const accent = DOMAIN_DOT_COLORS[idx % DOMAIN_DOT_COLORS.length]
                    return (
                      <button
                        key={topic._id}
                        type="button"
                        onClick={() => handleSelectTopic(topic)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs transition-colors border ${
                          isSelected
                            ? 'bg-[#1E1B2E] border-[#6956E3] text-white'
                            : 'bg-[#1a1a24] border-[#282838] text-[#b8b8cc] hover:border-[#6956E3]/60'
                        }`}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: accent }}
                        />
                        <span>{topic.title}</span>
                        <span className="text-[10px] font-mono text-[#888] tabular-nums">
                          {topic.resourceCount || 0}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="rounded-lg bg-[#16161e] border border-[#22222e] p-3 space-y-2">
                <p className="text-[10px] uppercase tracking-widest text-[#787887]">
                  Cross-Topic Bridges
                </p>
                {graphEdges.length > 0 ? (
                  <div className="space-y-1.5">
                    {graphEdges.map((edge) => (
                      <button
                        key={`${edge.fromTopicId}-${edge.toTopicId}`}
                        type="button"
                        onClick={() => {
                          const targetId =
                            edge.fromTopicId === activeTopicId
                              ? edge.toTopicId
                              : edge.fromTopicId
                          setSelectedTopicId(targetId)
                        }}
                        className="w-full text-left p-2 rounded-md bg-[#121218] border border-[#22222c] hover:border-[#6956E3]/50 flex items-center justify-between gap-2 transition-colors"
                      >
                        <span className="text-[11px] text-[#d4d4e0] truncate">
                          {edge.fromTitle} <span className="text-[#6956E3]">↔</span>{' '}
                          {edge.toTitle}
                        </span>
                        <span className="text-[10px] font-mono text-[#9d96e8] shrink-0 tabular-nums">
                          {edge.sharedResources > 0
                            ? `${edge.sharedResources} shared`
                            : `${edge.sharedEntities} entities`}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-[#666]">
                    Cross-topic bridges appear automatically as topics share key entities or multi-domain sources.
                  </p>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Right Column: Living Concept Note Reader */}
        <article
          aria-label="Living Concept Note"
          className="lg:col-span-8 p-5 sm:p-8 max-w-3xl flex flex-col gap-6"
        >
          {!displayTopic ? (
            <div className="flex flex-col items-center justify-center h-64 text-center gap-2">
              <i className="ti ti-book-2 text-4xl text-[#2a2a36]" />
              <p className="text-sm text-[#666]">
                Select a topic from Knowledge Clusters to read its Living Concept Note
              </p>
            </div>
          ) : (
            <>
              <header className="flex flex-col gap-3 border-b border-[#22222e] pb-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1E1B2E] border border-[#6956E3]/40 text-[#B4A9FF] text-[11px] font-medium tabular-nums">
                      <i className="ti ti-sparkles text-xs" />
                      Living Concept Note • Compiled from {displayTopic.resourceCount || 0}{' '}
                      {(displayTopic.resourceCount || 0) === 1 ? 'source' : 'sources'}
                    </span>

                    {displayTopic.parentTopic && (
                      <span className="text-[11px] px-2 py-0.5 rounded bg-[#181822] border border-[#262634] text-[#9a9ab0]">
                        {displayTopic.parentTopic}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {displayTopic.lastSynthesizedAt && (
                      <span className="text-[11px] font-mono text-[#787887] tabular-nums">
                        Updated {new Date(displayTopic.lastSynthesizedAt).toLocaleDateString()}
                      </span>
                    )}

                    {!isGuest && (
                      <button
                        type="button"
                        onClick={handleRefreshSynthesis}
                        disabled={
                          synthesizing || displayTopic.synthesisStatus === 'pending'
                        }
                        className="px-2.5 py-1 rounded-md bg-[#181822] border border-[#282838] hover:border-[#6956E3] text-[11px] text-[#B4A9FF] hover:text-white disabled:opacity-50 inline-flex items-center gap-1 transition-colors"
                      >
                        <i
                          className={`ti ${
                            synthesizing || displayTopic.synthesisStatus === 'pending'
                              ? 'ti-loader-2 animate-spin'
                              : 'ti-refresh'
                          } text-xs`}
                        />
                        {displayTopic.synthesisStatus === 'pending'
                          ? 'Synthesizing…'
                          : 'Re-synthesize'}
                      </button>
                    )}
                  </div>
                </div>

                <h1 className="text-xl sm:text-2xl font-semibold text-[#F4F4F7] leading-snug">
                  {displayTopic.title}
                </h1>

                {displayTopic.overview && (
                  <p className="text-xs sm:text-sm text-[#9e9eb2] leading-relaxed">
                    {displayTopic.overview}
                  </p>
                )}

                {Array.isArray(displayTopic.keyEntities) &&
                  displayTopic.keyEntities.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {displayTopic.keyEntities.map((entity) => (
                        <button
                          key={entity}
                          type="button"
                          onClick={() => onEntityClick?.(entity)}
                          title={`Search all resources for "${entity}"`}
                          className="text-[10px] px-2 py-0.5 rounded-md bg-[#191924] border border-[#28283a] text-[#b4aef2] hover:border-[#7F77DD] hover:text-white transition-colors"
                        >
                          {entity}
                        </button>
                      ))}
                    </div>
                  )}
              </header>

              {/* Synthesized Thematic Sections */}
              {displayTopic.synthesisStatus === 'pending' &&
              (!displayTopic.sections || displayTopic.sections.length === 0) ? (
                <div className="space-y-4 py-2">
                  <div className="h-5 w-1/2 rounded bg-[#1c1c26] animate-pulse" />
                  <div className="h-16 w-full rounded bg-[#181820] animate-pulse" />
                  <div className="h-5 w-2/5 rounded bg-[#1c1c26] animate-pulse" />
                  <div className="h-16 w-full rounded bg-[#181820] animate-pulse" />
                  <p className="text-xs text-[#787887]">
                    Evaluator-Optimizer is synthesizing key insights and source citations…
                  </p>
                </div>
              ) : Array.isArray(displayTopic.sections) &&
                displayTopic.sections.length > 0 ? (
                <div className="space-y-5">
                  {displayTopic.sections.map((section, idx) => (
                    <section key={idx} className="space-y-2">
                      <h2 className="text-sm sm:text-base font-semibold text-[#F4F4F7]">
                        {idx + 1}. {section.heading}
                      </h2>
                      <p className="text-xs sm:text-sm text-[#d8d8e4] leading-relaxed">
                        {renderSectionBodyWithCitations(section.body)}
                      </p>
                    </section>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg bg-[#16161e] border border-[#242432] p-4 text-xs text-[#888]">
                  No synthesized sections yet. Click Re-synthesize to compile a Living Concept Note from the linked sources.
                </div>
              )}

              {/* Evaluator Status Note (when available) */}
              {displayTopic.lastEvaluatorReasoning && (
                <div className="rounded-lg bg-[#14141d] border border-[#222232] px-3.5 py-2.5 flex items-start gap-2 text-[11px] text-[#8E8E9E]">
                  <i className="ti ti-circle-check text-[#5DCAA5] text-xs mt-0.5 shrink-0" />
                  <span>
                    <strong className="text-[#c6c6d8] font-medium">
                      Evaluator status ({displayTopic.lastEvaluatorDecision || 'ready'}):
                    </strong>{' '}
                    {displayTopic.lastEvaluatorReasoning}
                  </span>
                </div>
              )}

              {/* Grounded Compiled Sources Strip */}
              <footer className="bg-[#121218] border border-[#22222e] rounded-xl p-4 space-y-3 mt-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#ededf2]">
                    Compiled Sources
                  </span>
                  {loadingDetail && (
                    <span className="text-[10px] text-[#787887] inline-flex items-center gap-1">
                      <i className="ti ti-loader-2 animate-spin text-[11px]" />
                      Syncing sources…
                    </span>
                  )}
                </div>

                {compiledSources.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {compiledSources.map(({ index, resource: src }) => {
                      const srcThumb =
                        src.type === 'video' ? src.thumbnail : src.previewImage || ''
                      return (
                        <button
                          key={src._id}
                          type="button"
                          onClick={() => setSelectedResource(src)}
                          className="text-left flex items-center justify-between gap-2.5 p-2.5 rounded-lg bg-[#191923] border border-[#262636] hover:border-[#6956E3]/60 hover:bg-[#1f1f2c] transition-colors group"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {srcThumb && (
                              <img
                                src={srcThumb}
                                alt={src.title}
                                className="w-8 h-8 rounded object-cover border border-[#262632] shrink-0"
                              />
                            )}
                            <span className="text-xs text-[#e4e4ef] group-hover:text-[#B4A9FF] truncate font-medium">
                              <span className="font-mono text-[#9d96e8] mr-1 tabular-nums">
                                [{index}]
                              </span>
                              {src.title}
                            </span>
                          </div>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-medium capitalize shrink-0
                              ${src.type === 'video' && src.platform === 'instagram' ? 'bg-[#1a0d1e] text-[#D4537E]' : ''}
                              ${src.type === 'video' && src.platform !== 'instagram' ? 'bg-[#0d2010] text-[#5DCAA5]' : ''}
                              ${src.type === 'link' ? 'bg-[#0d0d24] text-[#9990e0]' : ''}
                              ${src.type === 'note' ? 'bg-[#1a1209] text-[#EF9F27]' : ''}
                              ${src.type === 'other' ? 'bg-[#222] text-[#888]' : ''}
                            `}
                          >
                            {src.type === 'video' ? src.platform || 'video' : src.type}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <p className="text-[11px] text-[#666]">
                    Linked source details will appear here once loaded.
                  </p>
                )}
              </footer>
            </>
          )}
        </article>
      </div>

      {selectedResource && (
        <ResourceDetailModal
          key={selectedResource._id}
          resource={selectedResource}
          allResources={isGuest ? dummyResources : allResources}
          onClose={() => setSelectedResource(null)}
          onDelete={handleDeleteResource}
          onUpdated={handleResourceUpdated}
          onEntityClick={onEntityClick}
          onTopicClick={onTopicClick}
          onSelectResource={(peer) => setSelectedResource(peer)}
        />
      )}
    </div>
  )
}
