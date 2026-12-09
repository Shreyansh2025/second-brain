import { useState, useEffect } from 'react'
import {
  getRelatedResources,
  ingestResource,
  reindexResource,
  updateResource,
} from '../services/resourceService'

const normalizeSummary = (summary) => {
  if (Array.isArray(summary)) {
    return summary.filter((item) => typeof item === 'string' && item.trim())
  }
  if (typeof summary === 'string' && summary.trim()) {
    return [summary.trim()]
  }
  return []
}

const normalizeList = (items) =>
  Array.isArray(items) ? items.filter((item) => typeof item === 'string' && item.trim()) : []

const getExternalUrl = (resource) => {
  if (!resource) return ''
  if (resource.type === 'video' && resource.videoId) {
    return `https://www.youtube.com/watch?v=${resource.videoId}`
  }
  return resource.url || ''
}

const isGuestDummyResource = (resource) =>
  !resource?._id || /^(?:demo-|\d+$)/.test(String(resource._id))

const canTriggerIngestion = (resource) => {
  if (!resource || isGuestDummyResource(resource)) return false
  if (resource.videoId) return true
  if (resource.url && /^https?:\/\//i.test(resource.url)) return true
  if (
    resource.type === 'note' &&
    (resource.body || resource.extractedText || '').trim().length >= 160
  ) {
    return true
  }
  return false
}

const formatRelatedSubtitle = (item) => {
  if (!item) return ''
  if (item.type === 'video') {
    const platform = item.platform ? item.platform.charAt(0).toUpperCase() + item.platform.slice(1) : 'Video'
    return item.channel ? `${item.channel} · ${platform}` : platform
  }
  if (item.type === 'link') {
    return item.siteName ? `${item.siteName} · Article` : 'Web Link'
  }
  if (item.type === 'note') {
    return 'Personal Note'
  }
  return item.type || 'Resource'
}

export default function ResourceDetailModal({
  resource,
  allResources = [],
  onClose,
  onDelete,
  onUpdated,
  onEntityClick,
  onTopicClick,
  onSelectResource,
  isReadOnly = false,
  onReadOnlyAction,
}) {
  const [retrying, setRetrying] = useState(false)
  const [reindexing, setReindexing] = useState(false)
  const [ingestError, setIngestError] = useState('')
  const [showTranscript, setShowTranscript] = useState(false)
  const [copiedTranscript, setCopiedTranscript] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [isEditingNote, setIsEditingNote] = useState(false)
  const [editTitle, setEditTitle] = useState(resource?.title || '')
  const [editBody, setEditBody] = useState(resource?.body || '')
  const [savingNote, setSavingNote] = useState(false)
  const [fetchedRelated, setFetchedRelated] = useState([])
  const [loadingRelated, setLoadingRelated] = useState(false)

  const isGuest =
    isReadOnly || isGuestDummyResource(resource) || !localStorage.getItem('token')

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [onClose])

  useEffect(() => {
    if (!resource?._id || isGuest) return
    let cancelled = false

    const loadRelated = async () => {
      try {
        setLoadingRelated(true)
        const res = await getRelatedResources(resource._id, { limit: 4 })
        if (!cancelled) {
          setFetchedRelated(Array.isArray(res.data?.data) ? res.data.data : [])
        }
      } catch {
        if (!cancelled) {
          setFetchedRelated([])
        }
      } finally {
        if (!cancelled) {
          setLoadingRelated(false)
        }
      }
    }

    loadRelated()
    return () => {
      cancelled = true
    }
  }, [resource?._id, resource?.embeddingStatus, resource?.indexedAt, isGuest])

  if (!resource) return null

  const guestRelated = isGuest
    ? Array.isArray(resource.relatedResources) && resource.relatedResources.length > 0
      ? resource.relatedResources
          .map((rel) => {
            const peer = allResources.find(
              (item) => String(item._id) === String(rel.resourceId)
            )
            if (!peer) return null
            return {
              resource: peer,
              similarity: rel.similarity,
              matchType: 'semantic',
            }
          })
          .filter(Boolean)
      : Array.isArray(resource.connectedIds)
        ? resource.connectedIds
            .map((id, idx) => {
              const peer = allResources.find((item) => String(item._id) === String(id))
              if (!peer) return null
              return {
                resource: peer,
                similarity: Math.max(0.75, 0.92 - idx * 0.05),
                matchType: 'semantic',
              }
            })
            .filter(Boolean)
        : []
    : []

  const relatedItems = isGuest ? guestRelated : fetchedRelated
  const summary = normalizeSummary(resource.summary)
  const keyEntities = normalizeList(resource.keyEntities)
  const cleanTags = normalizeList(resource.tags)
  const status = resource.ingestionStatus || 'ready'
  const embeddingStatus = resource.embeddingStatus || 'idle'
  const chunkCount = Number(resource.chunkCount) || 0
  const externalUrl = getExternalUrl(resource)
  const transcriptText = (resource.transcript || '').trim()
  const ocrText = (resource.extractedText || '').trim()
  const readableSource = transcriptText || (resource.type !== 'note' ? ocrText : '')
  const wordCount = readableSource ? readableSource.split(/\s+/).filter(Boolean).length : 0
  const ingestible = canTriggerIngestion(resource)
  const previewImage =
    resource.type === 'video' ? resource.thumbnail : resource.previewImage || ''

  const handleFavoriteToggle = async () => {
    if (isGuest) {
      onReadOnlyAction?.()
      return
    }
    try {
      const nextFav = !resource.isFavorite
      const res = await updateResource(resource._id, { isFavorite: nextFav })
      onUpdated?.(res.data?.data || { ...resource, isFavorite: nextFav })
    } catch {
      // silent
    }
  }

  const handleTriggerIngest = async () => {
    if (isGuest) {
      onReadOnlyAction?.()
      return
    }
    try {
      setRetrying(true)
      setIngestError('')
      const res = await ingestResource(resource._id)
      onUpdated?.(
        res.data?.data || {
          ...resource,
          ingestionStatus: 'pending',
          embeddingStatus: 'pending',
        }
      )
    } catch (err) {
      setIngestError(err.response?.data?.message || 'Could not start AI summarization')
    } finally {
      setRetrying(false)
    }
  }

  const handleTriggerReindex = async () => {
    if (isGuest) {
      onReadOnlyAction?.()
      return
    }
    if (reindexing) return
    try {
      setReindexing(true)
      setIngestError('')
      const res = await reindexResource(resource._id)
      onUpdated?.(res.data?.data || { ...resource, embeddingStatus: 'pending' })
    } catch (err) {
      setIngestError(err.response?.data?.message || 'Could not start semantic indexing')
    } finally {
      setReindexing(false)
    }
  }

  const handleSaveNote = async () => {
    if (!editTitle.trim() || isGuest) return
    try {
      setSavingNote(true)
      const res = await updateResource(resource._id, {
        title: editTitle.trim(),
        body: editBody.trim(),
      })
      onUpdated?.(
        res.data?.data || { ...resource, title: editTitle.trim(), body: editBody.trim() }
      )
      setIsEditingNote(false)
    } catch {
      // silent
    } finally {
      setSavingNote(false)
    }
  }

  const handleCopyTranscript = () => {
    if (!readableSource) return
    navigator.clipboard?.writeText(readableSource).then(() => {
      setCopiedTranscript(true)
      setTimeout(() => setCopiedTranscript(false), 2000)
    })
  }

  return (
    <div
      className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="bg-[#161616] border border-[#262626] rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#222] bg-[#141414] flex-shrink-0">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <span
              className={`text-[10px] px-2 py-0.5 rounded-full font-medium capitalize shrink-0
                ${resource.type === 'video' && resource.platform === 'youtube' ? 'bg-[#0d2010] text-[#5DCAA5]' : ''}
                ${resource.type === 'video' && resource.platform === 'instagram' ? 'bg-[#1a0d1e] text-[#D4537E]' : ''}
                ${resource.type === 'link' ? 'bg-[#0d0d24] text-[#9990e0]' : ''}
                ${resource.type === 'note' ? 'bg-[#1a1209] text-[#EF9F27]' : ''}
                ${resource.type === 'other' ? 'bg-[#222] text-[#888]' : ''}
              `}
            >
              {resource.type === 'video' ? resource.platform || 'video' : resource.type}
            </span>

            {status === 'pending' && (
              <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-[#1e1e2e] border border-[#534AB7]/50 text-[#a9a2ec]">
                <i className="ti ti-loader-2 animate-spin text-[11px]" />
                AI summarizing…
              </span>
            )}
            {status === 'ready' && summary.length > 0 && (
              <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-[#0d2010] border border-[#1D9E75]/30 text-[#5DCAA5]">
                <i className="ti ti-sparkles text-[11px]" />
                AI summary ready
              </span>
            )}
            {status === 'failed' && (
              <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-red-500/10 border border-red-500/30 text-red-400">
                <i className="ti ti-alert-circle text-[11px]" />
                Summary failed
              </span>
            )}

            {embeddingStatus === 'pending' && (
              <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-[#1e1b2e] border border-[#6956E3]/40 text-[#B4A9FF]">
                <i className="ti ti-loader-2 animate-spin text-[11px]" />
                Indexing vectors…
              </span>
            )}
            {embeddingStatus === 'ready' && chunkCount > 0 && (
              <span
                className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-[#1a1a24] border border-[#2b2942] text-[#9e97e8] tabular-nums"
                title="Semantically chunked and indexed for hybrid search & Connected Ideas"
              >
                <i className="ti ti-git-branch text-[11px]" />
                {chunkCount} {chunkCount === 1 ? 'chunk' : 'chunks'} indexed
              </span>
            )}

            {resource.primaryTopic && onTopicClick && (
              <button
                type="button"
                onClick={() => {
                  onTopicClick(resource.primaryTopic)
                  onClose()
                }}
                className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-[#13221c] border border-[#1D9E75]/40 text-[#5DCAA5] hover:border-[#5DCAA5] hover:text-white transition-colors"
                title={`Open "${resource.primaryTopic}" Living Concept Note`}
              >
                <i className="ti ti-sitemap text-[11px]" />
                {resource.primaryTopic}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleFavoriteToggle}
              title={resource.isFavorite ? 'Remove favorite' : 'Add to favorites'}
              className="w-7 h-7 rounded-md bg-[#1a1a1a] border border-[#242424] hover:border-[#333] flex items-center justify-center transition-colors"
            >
              <i
                className={`ti ti-star text-xs ${
                  resource.isFavorite ? 'text-[#EF9F27]' : 'text-[#555]'
                }`}
              />
            </button>

            {externalUrl && (
              <a
                href={externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="h-7 px-2.5 rounded-md bg-[#7F77DD] hover:bg-[#6e66cc] text-white text-xs font-medium inline-flex items-center gap-1 transition-colors"
              >
                <i
                  className={`ti ${
                    resource.type === 'video' && resource.platform === 'youtube'
                      ? 'ti-brand-youtube'
                      : 'ti-external-link'
                  } text-xs`}
                />
                <span className="hidden sm:inline">Open original</span>
              </a>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close detail view"
              className="w-7 h-7 rounded-md text-[#555] hover:text-[#ccc] hover:bg-[#1f1f1f] flex items-center justify-center transition-colors"
            >
              <i className="ti ti-x text-sm" />
            </button>
          </div>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* Real media preview if present */}
          {previewImage && (
            <div className="rounded-lg overflow-hidden border border-[#242424] bg-[#0f0f0f] max-h-56">
              <img
                src={previewImage}
                alt={resource.title}
                className="w-full max-h-56 object-cover"
              />
            </div>
          )}

          {/* Title & metadata */}
          <div>
            {isEditingNote ? (
              <div className="space-y-2.5 bg-[#121212] border border-[#262626] rounded-lg p-3">
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full bg-[#1a1a1a] border border-[#2a2a2a] rounded-md px-3 py-1.5 text-sm text-[#e0e0e0] outline-none focus:border-[#534AB7]"
                />
                <textarea
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                  rows={5}
                  className="w-full bg-[#1a1a1a] border border-[#2a2a2a] rounded-md px-3 py-2 text-xs text-[#ccc] outline-none focus:border-[#534AB7] resize-y"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditTitle(resource.title || '')
                      setEditBody(resource.body || '')
                      setIsEditingNote(false)
                    }}
                    className="px-3 py-1 rounded-md bg-[#222] text-xs text-[#888] hover:text-[#ccc]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveNote}
                    disabled={savingNote || !editTitle.trim()}
                    className="px-3 py-1 rounded-md bg-[#7F77DD] hover:bg-[#6e66cc] disabled:opacity-50 text-xs text-white font-medium"
                  >
                    {savingNote ? 'Saving…' : 'Save note'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <h2 className="text-base font-medium text-[#e6e6e6] leading-snug">
                  {resource.title}
                </h2>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1.5 text-[11px] text-[#666] tabular-nums">
                  {resource.channel && (
                    <span className="text-[#888]">{resource.channel}</span>
                  )}
                  {resource.duration && <span>· {resource.duration}</span>}
                  {resource.siteName && (
                    <span className="text-[#888]">{resource.siteName}</span>
                  )}
                  {resource.createdAt && (
                    <span>· Saved {new Date(resource.createdAt).toLocaleDateString()}</span>
                  )}
                </div>
              </>
            )}
          </div>

          {/* AI Summary Card */}
          <section className="bg-[#121212] border border-[#232323] rounded-lg p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <i className="ti ti-sparkles text-[#7F77DD] text-sm" />
                <h3 className="text-xs font-medium text-[#d4d4d4]">AI TL;DR Summary</h3>
              </div>

              <div className="flex items-center gap-1.5">
                {!isGuest && embeddingStatus !== 'pending' && status !== 'pending' && (
                  <button
                    type="button"
                    onClick={handleTriggerReindex}
                    disabled={reindexing}
                    title="Recompute semantic chunks, embeddings, and Connected Ideas"
                    className="text-[11px] px-2 py-1 rounded-md bg-[#1a1a1a] border border-[#2a2a2a] hover:border-[#534AB7] text-[#888] hover:text-[#b4aef2] disabled:opacity-50 inline-flex items-center gap-1 transition-colors"
                  >
                    <i
                      className={`ti ${
                        reindexing ? 'ti-loader-2 animate-spin' : 'ti-git-branch'
                      } text-xs`}
                    />
                    {embeddingStatus === 'ready' ? 'Re-index' : 'Index'}
                  </button>
                )}

                {ingestible && status !== 'pending' && (
                  <button
                    type="button"
                    onClick={handleTriggerIngest}
                    disabled={retrying}
                    className="text-[11px] px-2 py-1 rounded-md bg-[#1a1a1a] border border-[#2a2a2a] hover:border-[#534AB7] text-[#9990e0] disabled:opacity-50 inline-flex items-center gap-1 transition-colors"
                  >
                    <i className={`ti ${retrying ? 'ti-loader-2 animate-spin' : 'ti-refresh'} text-xs`} />
                    {summary.length > 0 ? 'Regenerate' : status === 'failed' ? 'Retry' : 'Generate'}
                  </button>
                )}
              </div>
            </div>

            {ingestError && (
              <p className="text-xs text-red-400">{ingestError}</p>
            )}

            {status === 'pending' && (
              <div className="space-y-2 py-1">
                <div className="h-3 w-11/12 rounded bg-[#1e1e1e] animate-pulse" />
                <div className="h-3 w-10/12 rounded bg-[#1e1e1e] animate-pulse" />
                <div className="h-3 w-8/12 rounded bg-[#1e1e1e] animate-pulse" />
                <p className="text-[11px] text-[#666] pt-1">
                  Fetching content and synthesizing key takeaways in the background…
                </p>
              </div>
            )}

            {status !== 'pending' && summary.length > 0 && (
              <ul className="space-y-2">
                {summary.map((bullet, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-xs text-[#c8c8c8] leading-relaxed">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#7F77DD] mt-1.5 shrink-0" />
                    <span>{bullet}</span>
                  </li>
                ))}
              </ul>
            )}

            {status === 'failed' && summary.length === 0 && (
              <p className="text-xs text-[#777]">
                Could not extract or summarize content for this resource. You can retry whenever the source is reachable.
              </p>
            )}

            {status === 'ready' && summary.length === 0 && (
              <p className="text-xs text-[#666]">
                {ingestible
                  ? 'No AI summary generated yet. Click Generate to synthesize a 3-bullet TL;DR and key entities.'
                  : 'Short notes are saved as-is without background summarization.'}
              </p>
            )}
          </section>

          {/* Key Entities */}
          {keyEntities.length > 0 && (
            <section className="space-y-2">
              <p className="text-[10px] text-[#555] uppercase tracking-widest">
                Key Entities
              </p>
              <div className="flex flex-wrap gap-1.5">
                {keyEntities.map((entity) => (
                  <button
                    key={entity}
                    type="button"
                    onClick={() => {
                      onEntityClick?.(entity)
                      onClose()
                    }}
                    className="text-[11px] px-2.5 py-1 rounded-full bg-[#1e1e2e] border border-[#2f2d4d] text-[#b4aef2] hover:border-[#7F77DD] hover:text-white transition-colors inline-flex items-center gap-1"
                    title={`Search library for "${entity}"`}
                  >
                    <i className="ti ti-tag text-[10px] text-[#7F77DD]" />
                    {entity}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Note Body */}
          {resource.type === 'note' && resource.body && !isEditingNote && (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-[10px] text-[#555] uppercase tracking-widest">Note</p>
                {!isGuest && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditTitle(resource.title || '')
                      setEditBody(resource.body || '')
                      setIsEditingNote(true)
                    }}
                    className="text-[11px] text-[#EF9F27] hover:underline inline-flex items-center gap-1"
                  >
                    <i className="ti ti-edit text-xs" />
                    Edit
                  </button>
                )}
              </div>
              <div className="bg-[#121212] border border-[#222] rounded-lg p-3 text-xs text-[#c2c2c2] whitespace-pre-wrap leading-relaxed max-h-60 overflow-y-auto">
                {resource.body}
              </div>
            </section>
          )}

          {/* Tags */}
          {cleanTags.length > 0 && (
            <section className="space-y-2">
              <p className="text-[10px] text-[#555] uppercase tracking-widest">Tags</p>
              <div className="flex flex-wrap gap-1.5">
                {cleanTags.map((tag) => (
                  <span
                    key={tag}
                    className="text-[11px] px-2 py-0.5 rounded-full bg-[#1f1f1f] border border-[#2a2a2a] text-[#888]"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            </section>
          )}

          {/* Collapsible Transcript / Extracted Content */}
          {readableSource && (
            <section className="bg-[#121212] border border-[#222] rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setShowTranscript((prev) => !prev)}
                className="w-full flex items-center justify-between px-3.5 py-2.5 text-left hover:bg-[#181818] transition-colors"
              >
                <span className="text-xs text-[#aaa] font-medium inline-flex items-center gap-1.5">
                  <i className="ti ti-file-text text-xs text-[#666]" />
                  {resource.type === 'video' ? 'Transcript' : 'Extracted article text'}
                  <span className="text-[10px] text-[#555] font-normal tabular-nums">
                    ({wordCount.toLocaleString()} words)
                  </span>
                </span>
                <i
                  className={`ti ${
                    showTranscript ? 'ti-chevron-up' : 'ti-chevron-down'
                  } text-xs text-[#666]`}
                />
              </button>

              {showTranscript && (
                <div className="border-t border-[#222] p-3.5 space-y-2">
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleCopyTranscript}
                      className="text-[10px] px-2 py-1 rounded bg-[#1a1a1a] border border-[#2a2a2a] text-[#888] hover:text-[#ccc] inline-flex items-center gap-1"
                    >
                      <i className={`ti ${copiedTranscript ? 'ti-check text-[#5DCAA5]' : 'ti-copy'} text-xs`} />
                      {copiedTranscript ? 'Copied' : 'Copy text'}
                    </button>
                  </div>
                  <div className="text-xs text-[#9a9a9a] leading-relaxed whitespace-pre-wrap max-h-60 overflow-y-auto pr-1">
                    {readableSource}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Phase 2: Connected Ideas (Semantically Related Resources) */}
          <section className="space-y-2.5 pt-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <i className="ti ti-git-branch text-[#7F77DD] text-xs" />
                <h3 className="text-xs font-medium text-[#d4d4d4]">Connected Ideas</h3>
              </div>
              <span className="text-[10px] text-[#666]">
                Semantic similarity
              </span>
            </div>

            {(loadingRelated || embeddingStatus === 'pending') && relatedItems.length === 0 ? (
              <div className="space-y-2">
                <div className="h-12 rounded-lg bg-[#121212] border border-[#222] animate-pulse" />
                <div className="h-12 rounded-lg bg-[#121212] border border-[#222] animate-pulse" />
              </div>
            ) : relatedItems.length > 0 ? (
              <div className="space-y-2">
                {relatedItems.map(({ resource: peer, similarity, matchType }) => {
                  const pct = Math.max(1, Math.min(99, Math.round((similarity || 0) * 100)))
                  const peerThumb =
                    peer.type === 'video' ? peer.thumbnail : peer.previewImage || ''

                  return (
                    <button
                      key={peer._id}
                      type="button"
                      onClick={() => onSelectResource?.(peer)}
                      className="w-full text-left flex items-center justify-between gap-3 p-2.5 rounded-lg bg-[#121218] border border-[#22222c] hover:border-[#6956E3]/60 hover:bg-[#191922] transition-colors group"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {peerThumb ? (
                          <img
                            src={peerThumb}
                            alt={peer.title}
                            className="w-10 h-10 rounded-md object-cover border border-[#262632] shrink-0"
                          />
                        ) : (
                          <div
                            className={`w-10 h-10 rounded-md flex items-center justify-center shrink-0 border border-[#24242e]
                              ${peer.type === 'video' ? 'bg-[#0d2010] text-[#5DCAA5]' : ''}
                              ${peer.type === 'link' ? 'bg-[#0f0f24] text-[#9990e0]' : ''}
                              ${peer.type === 'note' ? 'bg-[#1a1209] text-[#EF9F27]' : ''}
                              ${peer.type === 'other' ? 'bg-[#1a1a1a] text-[#888]' : ''}
                            `}
                          >
                            <i
                              className={`ti text-sm ${
                                peer.type === 'video'
                                  ? 'ti-player-play'
                                  : peer.type === 'link'
                                    ? 'ti-link'
                                    : peer.type === 'note'
                                      ? 'ti-file-text'
                                      : 'ti-bookmark'
                              }`}
                            />
                          </div>
                        )}

                        <div className="min-w-0">
                          <p className="text-xs font-medium text-[#e4e4ec] group-hover:text-[#B4A9FF] truncate transition-colors">
                            {peer.title}
                          </p>
                          <p className="text-[11px] text-[#787887] truncate">
                            {formatRelatedSubtitle(peer)}
                          </p>
                        </div>
                      </div>

                      <span
                        className={`shrink-0 px-2 py-0.5 rounded-md text-[10px] font-mono tabular-nums border ${
                          matchType === 'lexical'
                            ? 'bg-[#1a1a22] border-[#2c2c38] text-[#9a9ab0]'
                            : 'bg-[#1E1B2E] border-[#6956E3]/40 text-[#B4A9FF]'
                        }`}
                      >
                        {pct}% match
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="rounded-lg bg-[#121212] border border-[#202020] px-3 py-2.5 text-[11px] text-[#666]">
                No closely connected resources yet. Save more notes, articles, or videos on related topics to surface semantic links automatically.
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-[#222] bg-[#141414] flex items-center justify-between gap-2 flex-shrink-0">
          {isGuest ? (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onReadOnlyAction?.()}
                className="text-xs text-[#666] hover:text-red-400 inline-flex items-center gap-1 transition-colors"
              >
                <i className="ti ti-trash text-xs" />
                Delete
              </button>
              <span className="text-[11px] text-[#555]">Read-only demo</span>
            </div>
          ) : confirmDelete ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-red-400">Delete permanently?</span>
              <button
                type="button"
                onClick={() => {
                  onDelete?.(resource._id)
                  onClose()
                }}
                className="px-3 py-1 bg-red-500/20 hover:bg-red-500/30 border border-red-500/30 text-red-400 text-xs rounded-md transition-colors"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="px-2.5 py-1 bg-[#222] hover:bg-[#2a2a2a] text-[#888] text-xs rounded-md transition-colors"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="text-xs text-[#666] hover:text-red-400 inline-flex items-center gap-1 transition-colors"
            >
              <i className="ti ti-trash text-xs" />
              Delete
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md bg-[#222] hover:bg-[#2a2a2a] text-xs text-[#bbb] transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
