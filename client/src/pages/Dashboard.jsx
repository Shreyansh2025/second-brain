import {
  backfillSemanticIndex,
  deleteResource,
  getResources,
} from '../services/resourceService.js'
import { useState, useEffect } from 'react'
import ResourceCard from '../components/ResourceCard'
import ResourceDetailModal from '../components/ResourceDetailModal'
import { useResources } from '../hooks/useResources'
import { dummyResources } from '../data/dummyData'
import { useSocket } from '../hooks/useSocket'

const EMPTY_MESSAGES = {
  all:       { icon: 'ti-brain',         text: 'Your second brain is empty',   sub: 'Add your first resource to get started.' },
  youtube:   { icon: 'ti-brand-youtube', text: 'No YouTube videos saved',      sub: 'Paste a YouTube URL or use Screenshot mode.' },
  reels:     { icon: 'ti-device-mobile', text: 'No Instagram reels saved',     sub: 'Use the Reel tab to extract videos from a caption.' },
  links:     { icon: 'ti-link',          text: 'No links saved yet',           sub: 'Save articles, docs, or any URL.' },
  notes:     { icon: 'ti-file-text',     text: 'No notes yet',                 sub: 'Write your first note.' },
  favorites: { icon: 'ti-star',          text: 'No favorites yet',             sub: 'Star resources to find them quickly.' },
}

const filterDummyResources = (items, activeNav, searchQuery) => {
  let list = items
  if (activeNav === 'links') list = list.filter((r) => r.type === 'link')
  if (activeNav === 'youtube') list = list.filter((r) => r.type === 'video' && r.platform === 'youtube')
  if (activeNav === 'reels') list = list.filter((r) => r.type === 'video' && r.platform === 'instagram')
  if (activeNav === 'notes') list = list.filter((r) => r.type === 'note')
  if (activeNav === 'favorites') list = list.filter((r) => r.isFavorite)
  if (activeNav.startsWith('tag:')) {
    const tag = activeNav.replace('tag:', '')
    list = list.filter((r) => Array.isArray(r.tags) && r.tags.includes(tag))
  }
  if (searchQuery && searchQuery.trim()) {
    const q = searchQuery.trim().toLowerCase()
    list = list.filter((r) => {
      const corpus = [
        r.title,
        r.channel,
        r.siteName,
        r.body,
        r.primaryTopic,
        ...(r.tags || []),
        ...(r.keyEntities || []),
        ...(r.summary || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return corpus.includes(q)
    })
  }
  return list
}

export default function Dashboard({
  activeNav = 'all',
  searchQuery = '',
  refreshKey = 0,
  onEntityClick,
  onTopicClick,
  onClearSearch,
  onReadOnlyAction,
}) {
  const { counts, refresh } = useResources()
  const [resources, setResources] = useState([])
  const [searchMode, setSearchMode] = useState('none')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [selectedResourceId, setSelectedResourceId] = useState(null)
  const [externalSelectedResource, setExternalSelectedResource] = useState(null)
  const [syncingIndex, setSyncingIndex] = useState(false)

  const isGuest = !localStorage.getItem('token')

  useEffect(() => {
    const fetchResources = async () => {
      const token = localStorage.getItem('token')
      if (!token) {
        setResources(filterDummyResources(dummyResources, activeNav, searchQuery))
        setSearchMode(searchQuery ? 'keyword-fallback' : 'none')
        setLoading(false)
        return
      }
      try {
        setLoading(true)
        setError(null)
        const params = {}
        if (activeNav === 'links')     { params.type = 'link' }
        if (activeNav === 'youtube')   { params.type = 'video'; params.platform = 'youtube' }
        if (activeNav === 'reels')     { params.type = 'video'; params.platform = 'instagram' }
        if (activeNav === 'notes')     { params.type = 'note' }
        if (activeNav === 'favorites') { params.isFavorite = true }
        if (activeNav.startsWith('tag:')) { params.tags = activeNav.replace('tag:', '') }
        if (searchQuery) { params.search = searchQuery }
        const res = await getResources(params)
        setResources(res.data.data || [])
        setSearchMode(res.data.searchMode || (searchQuery ? 'hybrid' : 'none'))
      } catch {
        setError('Failed to fetch resources')
      } finally {
        setLoading(false)
      }
    }
    fetchResources()
  }, [activeNav, searchQuery, refreshKey])

  useSocket(
    (newResource) => {
      setResources((prev) => {
        const matchesFilter =
          activeNav === 'all' ||
          (activeNav === 'youtube' && newResource.platform === 'youtube') ||
          (activeNav === 'links' && newResource.type === 'link') ||
          (activeNav === 'notes' && newResource.type === 'note') ||
          (activeNav === 'reels' && newResource.platform === 'instagram')

        if (!matchesFilter) return prev
        if (prev.find((r) => r._id === newResource._id)) return prev
        return [newResource, ...prev]
      })
      refresh()
    },
    (deletedId) => {
      setResources((prev) => prev.filter((r) => r._id !== deletedId))
      setSelectedResourceId((curr) => (curr === deletedId ? null : curr))
      setExternalSelectedResource((curr) => (curr?._id === deletedId ? null : curr))
      refresh()
    },
    (updatedResource) => {
      setResources((prev) =>
        prev.map((r) =>
          r._id === updatedResource._id
            ? { ...updatedResource, ...(r.searchMeta ? { searchMeta: r.searchMeta } : {}) }
            : r
        )
      )
      setExternalSelectedResource((curr) =>
        curr?._id === updatedResource._id ? updatedResource : curr
      )
      refresh()
    }
  )

  const handleDelete = async (id) => {
    if (isGuest) {
      onReadOnlyAction?.()
      return
    }
    try {
      await deleteResource(id)
      setResources((prev) => prev.filter((r) => r._id !== id))
      setSelectedResourceId((curr) => (curr === id ? null : curr))
      setExternalSelectedResource((curr) => (curr?._id === id ? null : curr))
      refresh()
    } catch (err) {
      console.error('Delete failed:', err)
    }
  }

  const handleResourceUpdated = (updatedResource) => {
    if (!updatedResource?._id) return
    setResources((prev) =>
      prev.map((r) =>
        r._id === updatedResource._id
          ? { ...updatedResource, ...(r.searchMeta ? { searchMeta: r.searchMeta } : {}) }
          : r
      )
    )
    setExternalSelectedResource((curr) =>
      curr?._id === updatedResource._id ? updatedResource : curr
    )
    refresh()
  }

  const handleFavoriteToggle = (id, isFavorite) => {
    setResources((prev) =>
      prev.map((r) => (r._id === id ? { ...r, isFavorite } : r))
    )
    setExternalSelectedResource((curr) =>
      curr?._id === id ? { ...curr, isFavorite } : curr
    )
    refresh()
  }

  const handleSelectResource = (target) => {
    if (!target?._id) return
    setSelectedResourceId(target._id)
    setExternalSelectedResource(target)
  }

  const handleCloseModal = () => {
    setSelectedResourceId(null)
    setExternalSelectedResource(null)
  }

  const handleSyncSemanticIndex = async () => {
    if (isGuest || syncingIndex) return
    try {
      setSyncingIndex(true)
      await backfillSemanticIndex({ force: false, limit: 30 })
    } catch (err) {
      console.error('Semantic index sync failed:', err)
    } finally {
      setSyncingIndex(false)
    }
  }

  const selectedResource = selectedResourceId
    ? resources.find((r) => r._id === selectedResourceId) ||
      (externalSelectedResource?._id === selectedResourceId ? externalSelectedResource : null)
    : null

  const pendingIndexCount = resources.filter(
    (r) => r.ingestionStatus === 'pending' || r.embeddingStatus === 'pending'
  ).length
  const unindexedCount = !isGuest
    ? resources.filter(
        (r) =>
          r.ingestionStatus !== 'pending' &&
          r.embeddingStatus !== 'pending' &&
          (r.embeddingStatus === 'idle' || r.embeddingStatus === 'failed' || !r.chunkCount)
      ).length
    : 0

  const emptyState = EMPTY_MESSAGES[activeNav] ?? EMPTY_MESSAGES.all

  return (
    <div className="flex-1 p-4 sm:p-6 overflow-y-auto">
      {/* Stats Row — always uses totals from context, never filtered data */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
        {[
          { label: 'Total saved', value: counts.all,                     color: '#e0e0e0' },
          { label: 'Videos',      value: counts.youtube + counts.reels,  color: '#5DCAA5' },
          { label: 'Links',       value: counts.links,                   color: '#9990e0' },
          { label: 'Notes',       value: counts.notes,                   color: '#EF9F27' },
        ].map((stat) => (
          <div key={stat.label} className="bg-[#1a1a1a] border border-[#222] rounded-lg p-3">
            <p className="text-[10px] text-[#555] mb-1">{stat.label}</p>
            <p className="text-lg font-medium tabular-nums" style={{ color: stat.color }}>
              {stat.value}
            </p>
          </div>
        ))}
      </div>

      {/* Active search / semantic status bar */}
      {(searchQuery || pendingIndexCount > 0 || unindexedCount > 0) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-[#888]">
            {searchQuery && (
              <>
                <span>Query:</span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#1e1e2e] border border-[#534AB7]/50 text-[#b4aef2]">
                  {searchQuery}
                  <button
                    type="button"
                    onClick={onClearSearch}
                    aria-label="Clear search filter"
                    className="hover:text-white"
                  >
                    <i className="ti ti-x text-xs" />
                  </button>
                </span>
                {!loading && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#161620] border border-[#28263d] text-[11px] text-[#9d96e8] tabular-nums">
                    <i
                      className={`ti ${
                        searchMode === 'hybrid' || searchMode === 'hybrid-atlas'
                          ? 'ti-sparkles'
                          : 'ti-search'
                      } text-xs`}
                    />
                    {searchMode === 'hybrid' || searchMode === 'hybrid-atlas'
                      ? 'Hybrid semantic + keyword'
                      : 'Keyword & entity'}
                    {' · '}
                    {resources.length} {resources.length === 1 ? 'result' : 'results'}
                  </span>
                )}
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            {pendingIndexCount > 0 && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#181628] border border-[#6956E3]/40 text-[11px] text-[#B4A9FF] tabular-nums">
                <i className="ti ti-loader-2 animate-spin text-xs" />
                Indexing {pendingIndexCount} {pendingIndexCount === 1 ? 'item' : 'items'}…
              </span>
            )}

            {pendingIndexCount === 0 && unindexedCount > 0 && (
              <button
                type="button"
                onClick={handleSyncSemanticIndex}
                disabled={syncingIndex}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#181820] border border-[#2a293d] hover:border-[#6956E3] text-[11px] text-[#a6a0e8] hover:text-white disabled:opacity-50 transition-colors"
              >
                <i
                  className={`ti ${
                    syncingIndex ? 'ti-loader-2 animate-spin' : 'ti-git-branch'
                  } text-xs`}
                />
                Sync semantic index ({unindexedCount})
              </button>
            )}
          </div>
        </div>
      )}

      {loading && (
        <p className="text-[#555] text-sm">Loading...</p>
      )}
      {error && (
        <p className="text-red-500 text-sm">{error}</p>
      )}

      {!loading && !error && resources.length === 0 && (
        <div className="flex flex-col items-center justify-center h-48 gap-3 text-center">
          <i className={`ti ${emptyState.icon} text-4xl text-[#2a2a2a]`} />
          <p className="text-sm text-[#444]">
            {searchQuery ? `No results for "${searchQuery}"` : emptyState.text}
          </p>
          <p className="text-xs text-[#333]">
            {searchQuery ? 'Try a related concept, entity, or clear your filter.' : emptyState.sub}
          </p>
        </div>
      )}

      {!loading && !error && resources.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {resources.map((resource) => (
            <ResourceCard
              key={resource._id}
              resource={resource}
              onDelete={handleDelete}
              onFavoriteToggle={handleFavoriteToggle}
              onUpdated={handleResourceUpdated}
              onSelect={handleSelectResource}
              onEntityClick={onEntityClick}
              onTopicClick={onTopicClick}
              isReadOnly={isGuest}
              onReadOnlyAction={onReadOnlyAction}
            />
          ))}
        </div>
      )}

      {selectedResource && (
        <ResourceDetailModal
          key={selectedResource._id}
          resource={selectedResource}
          allResources={isGuest ? dummyResources : resources}
          onClose={handleCloseModal}
          onDelete={handleDelete}
          onUpdated={handleResourceUpdated}
          onEntityClick={onEntityClick}
          onTopicClick={onTopicClick}
          onSelectResource={handleSelectResource}
          isReadOnly={isGuest}
          onReadOnlyAction={onReadOnlyAction}
        />
      )}
    </div>
  )
}
