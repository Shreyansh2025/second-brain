import { useState, useEffect } from 'react'
import { getDailyDigest, deleteResource } from '../services/resourceService'
import { buildDummyDigest, dummyResources } from '../data/dummyData'
import ResourceCard from '../components/ResourceCard'
import ResourceDetailModal from '../components/ResourceDetailModal'
import { useSocket } from '../hooks/useSocket'
import { useResources } from '../hooks/useResources'

export default function Digest({ onEntityClick, onTopicClick, onReadOnlyAction }) {
  const { refresh } = useResources()
  const [digest, setDigest] = useState(null)
  const [loading, setLoading] = useState(true)
  const [selectedResourceId, setSelectedResourceId] = useState(null)
  const [externalSelectedResource, setExternalSelectedResource] = useState(null)
  const isGuest = !localStorage.getItem('token')

  useEffect(() => {
    const fetchDigest = async () => {
      if (!localStorage.getItem('token')) {
        setDigest(buildDummyDigest(dummyResources))
        setLoading(false)
        return
      }
      try {
        const res = await getDailyDigest()
        setDigest(res.data.data)
      } catch (err) {
        console.error(err)
      } finally {
        setLoading(false)
      }
    }
    fetchDigest()
  }, [])

  const applyResourceUpdate = (updatedResource) => {
    if (!updatedResource?._id) return
    setDigest((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        days: prev.days.map((day) => ({
          ...day,
          items: day.items.map((r) =>
            r._id === updatedResource._id ? updatedResource : r
          ),
        })),
      }
    })
    setExternalSelectedResource((curr) =>
      curr?._id === updatedResource._id ? updatedResource : curr
    )
  }

  useSocket(
    null,
    (deletedId) => {
      setDigest((prev) => {
        if (!prev) return prev
        const nextDays = prev.days
          .map((day) => {
            const items = day.items.filter((r) => r._id !== deletedId)
            return { ...day, items, count: items.length }
          })
          .filter((day) => day.items.length > 0)
        return {
          ...prev,
          days: nextDays,
          total: nextDays.reduce((sum, d) => sum + d.count, 0),
          streak: nextDays.length,
        }
      })
      setSelectedResourceId((curr) => (curr === deletedId ? null : curr))
      setExternalSelectedResource((curr) => (curr?._id === deletedId ? null : curr))
    },
    (updatedResource) => {
      applyResourceUpdate(updatedResource)
    }
  )

  const handleDelete = async (id) => {
    if (isGuest) {
      onReadOnlyAction?.()
      return
    }
    try {
      await deleteResource(id)
      setDigest((prev) => {
        if (!prev) return prev
        const nextDays = prev.days
          .map((day) => {
            const items = day.items.filter((r) => r._id !== id)
            return { ...day, items, count: items.length }
          })
          .filter((day) => day.items.length > 0)
        return {
          ...prev,
          days: nextDays,
          total: nextDays.reduce((sum, d) => sum + d.count, 0),
          streak: nextDays.length,
        }
      })
      setSelectedResourceId((curr) => (curr === id ? null : curr))
      setExternalSelectedResource((curr) => (curr?._id === id ? null : curr))
      refresh()
    } catch (err) {
      console.error(err)
    }
  }

  const handleFavoriteToggle = (id, isFavorite) => {
    setDigest((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        days: prev.days.map((day) => ({
          ...day,
          items: day.items.map((r) => (r._id === id ? { ...r, isFavorite } : r)),
        })),
      }
    })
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

  const allDigestItems = digest?.days ? digest.days.flatMap((d) => d.items) : []
  const selectedResource = selectedResourceId
    ? allDigestItems.find((r) => r._id === selectedResourceId) ||
      (externalSelectedResource?._id === selectedResourceId ? externalSelectedResource : null)
    : null

  const indexingCount = allDigestItems.filter(
    (r) => r.ingestionStatus === 'pending' || r.embeddingStatus === 'pending'
  ).length
  const indexedReadyCount = allDigestItems.filter(
    (r) => r.embeddingStatus === 'ready' && (r.chunkCount || 0) > 0
  ).length

  if (loading) return <div className="flex-1 p-6"><p className="text-[#555] text-sm">Loading...</p></div>

  return (
    <div className="flex-1 p-4 sm:p-6 overflow-y-auto">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div>
          <h1 className="text-lg font-medium text-[#e0e0e0] mb-1">Weekly Digest</h1>
          <p className="text-xs text-[#555] tabular-nums">
            {digest?.total > 0
              ? `${digest.total} resources saved across ${digest.streak} day${digest.streak > 1 ? 's' : ''} this week`
              : 'Nothing saved in the last 7 days'}
          </p>
        </div>

        {indexingCount > 0 && (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#181628] border border-[#6956E3]/40 text-[11px] text-[#B4A9FF] tabular-nums">
            <i className="ti ti-loader-2 animate-spin text-xs" />
            Indexing {indexingCount} {indexingCount === 1 ? 'save' : 'saves'}…
          </span>
        )}
      </div>

      {/* Stats */}
      {digest?.total > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-6">
          <div className="bg-[#1a1a1a] border border-[#222] rounded-lg p-4">
            <p className="text-[10px] text-[#555] mb-1">Saved this week</p>
            <p className="text-2xl font-medium text-[#7F77DD] tabular-nums">{digest.total}</p>
          </div>
          <div className="bg-[#1a1a1a] border border-[#222] rounded-lg p-4">
            <p className="text-[10px] text-[#555] mb-1">Active days</p>
            <p className="text-2xl font-medium text-[#5DCAA5] tabular-nums">{digest.streak}</p>
          </div>
          <div className="bg-[#1a1a1a] border border-[#222] rounded-lg p-4 col-span-2 sm:col-span-1">
            <p className="text-[10px] text-[#555] mb-1">Semantically indexed</p>
            <p className="text-2xl font-medium text-[#B4A9FF] tabular-nums">{indexedReadyCount}</p>
          </div>
        </div>
      )}

      {/* Empty state */}
      {digest?.total === 0 && (
        <div className="flex flex-col items-center justify-center h-48 gap-3">
          <i className="ti ti-calendar-off text-4xl text-[#2a2a2a]" />
          <p className="text-sm text-[#444]">Nothing saved this week</p>
          <p className="text-xs text-[#333]">Start adding resources to see your digest</p>
        </div>
      )}

      {/* Days */}
      {digest?.days.map((day) => (
        <div key={day.date} className="mb-8">
          <div className="flex items-center gap-3 mb-3">
            <p className="text-xs font-medium text-[#7F77DD]">{day.date}</p>
            <div className="flex-1 h-px bg-[#1e1e1e]" />
            <p className="text-[10px] text-[#444] tabular-nums">{day.count} saved</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {day.items.map((resource) => (
              <ResourceCard
                key={resource._id}
                resource={resource}
                onDelete={handleDelete}
                onFavoriteToggle={handleFavoriteToggle}
                onUpdated={(updated) => {
                  applyResourceUpdate(updated)
                  refresh()
                }}
                onSelect={handleSelectResource}
                onEntityClick={onEntityClick}
                onTopicClick={onTopicClick}
                isReadOnly={isGuest}
                onReadOnlyAction={onReadOnlyAction}
              />
            ))}
          </div>
        </div>
      ))}

      {selectedResource && (
        <ResourceDetailModal
          key={selectedResource._id}
          resource={selectedResource}
          allResources={isGuest ? dummyResources : allDigestItems}
          onClose={handleCloseModal}
          onDelete={handleDelete}
          onUpdated={(updated) => {
            applyResourceUpdate(updated)
            refresh()
          }}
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
