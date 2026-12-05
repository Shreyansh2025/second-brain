import { useState } from 'react'
import { ingestResource, updateResource } from '../services/resourceService'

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

function EditNoteModal({ resource, onClose, onSaved }) {
  const [title, setTitle] = useState(resource.title)
  const [body, setBody] = useState(resource.body || '')
  const [saving, setSaving] = useState(false)

  const handleSave = async (e) => {
    e.stopPropagation()
    if (!title.trim()) return
    setSaving(true)
    try {
      const res = await updateResource(resource._id, { title: title.trim(), body: body.trim() })
      onSaved(res.data?.data || { ...resource, title: title.trim(), body: body.trim() })
    } catch {
      // silent
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl w-full max-w-md p-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs font-medium text-[#888]">Edit note</span>
          <button type="button" onClick={onClose}>
            <i className="ti ti-x text-[#444] hover:text-[#888] text-sm" />
          </button>
        </div>

        <div className="space-y-2">
          <label className="text-[10px] text-[#444] uppercase tracking-widest">Title</label>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full bg-[#111] border border-[#242424] rounded-lg px-3 py-2 text-sm text-[#ccc] outline-none focus:border-[#534AB7] transition-colors"
          />
        </div>

        <div className="space-y-2">
          <label className="text-[10px] text-[#444] uppercase tracking-widest">Note</label>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={5}
            className="w-full bg-[#111] border border-[#242424] rounded-lg px-3 py-2 text-sm text-[#ccc] outline-none focus:border-[#534AB7] transition-colors resize-none"
          />
        </div>

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !title.trim()}
            className="flex-1 h-8 bg-[#7F77DD] hover:bg-[#6e66cc] disabled:opacity-50 rounded-lg text-xs text-white font-medium transition-colors"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 bg-[#222] hover:bg-[#2a2a2a] rounded-lg text-xs text-[#666] transition-colors"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

export default function ResourceCard({
  resource,
  onDelete,
  onFavoriteToggle,
  onUpdated,
  onSelect,
  onEntityClick,
  onTopicClick,
}) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [showEdit, setShowEdit] = useState(false)
  const [retrying, setRetrying] = useState(false)

  const summary = normalizeSummary(resource.summary)
  const keyEntities = normalizeList(resource.keyEntities)
  const cleanTags = normalizeList(resource.tags)
  const status = resource.ingestionStatus || 'ready'
  const embeddingStatus = resource.embeddingStatus || 'idle'
  const searchMeta = resource.searchMeta || null
  const relatedCount = Array.isArray(resource.relatedResources)
    ? resource.relatedResources.length
    : 0
  const isFav = Boolean(resource.isFavorite)
  const externalUrl =
    resource.type === 'video'
      ? resource.videoId
        ? `https://www.youtube.com/watch?v=${resource.videoId}`
        : resource.url
      : resource.url

  const handleFavorite = async (e) => {
    e.stopPropagation()
    try {
      const nextFav = !isFav
      const res = await updateResource(resource._id, { isFavorite: nextFav })
      const updated = res.data?.data || { ...resource, isFavorite: nextFav }
      onUpdated?.(updated)
      onFavoriteToggle?.(resource._id, nextFav)
    } catch {
      // silent
    }
  }

  const handleRetryIngest = async (e) => {
    e.stopPropagation()
    if (retrying) return
    try {
      setRetrying(true)
      const res = await ingestResource(resource._id)
      onUpdated?.(res.data?.data || { ...resource, ingestionStatus: 'pending' })
    } catch {
      // silent
    } finally {
      setRetrying(false)
    }
  }

  const handleEditSaved = (updated) => {
    onUpdated?.(updated)
    setShowEdit(false)
  }

  const handleCardClick = () => {
    if (confirmDelete) {
      setConfirmDelete(false)
      return
    }
    if (onSelect) {
      onSelect(resource)
      return
    }
    if (externalUrl) {
      window.open(externalUrl, '_blank', 'noopener,noreferrer')
    }
  }

  return (
    <>
      {showEdit && (
        <EditNoteModal
          resource={resource}
          onClose={() => setShowEdit(false)}
          onSaved={handleEditSaved}
        />
      )}

      <div
        className="bg-[#1a1a1a] border border-[#1e1e1e] rounded-lg overflow-hidden cursor-pointer hover:border-[#2e2e3e] transition-colors relative flex flex-col"
        onClick={handleCardClick}
      >
        {/* Delete overlay — shown when confirmDelete is true */}
        {confirmDelete && (
          <div
            className="absolute inset-0 bg-black/80 z-10 flex flex-col items-center justify-center gap-3 rounded-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <i className="ti ti-trash text-red-400 text-2xl" />
            <p className="text-white text-xs font-medium">Delete this resource?</p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onDelete(resource._id)}
                className="px-4 py-1.5 bg-red-500/20 hover:bg-red-500/30 text-red-400 text-xs rounded-lg border border-red-500/30 transition-colors"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="px-4 py-1.5 bg-[#2a2a2a] hover:bg-[#333] text-[#888] text-xs rounded-lg transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Preview Area */}
        <div className="h-24 relative overflow-hidden flex-shrink-0">
          {resource.type === 'video' && resource.thumbnail ? (
            <>
              <img
                src={resource.thumbnail}
                alt={resource.title}
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-black/30 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity">
                <i className="ti ti-player-play text-white text-3xl" />
              </div>
            </>
          ) : (
            <div
              className={`h-full flex items-center justify-center
                ${resource.type === 'link' ? 'bg-[#0d0d14]' : ''}
                ${resource.type === 'note' ? 'bg-[#141009]' : ''}
                ${resource.type === 'video' ? 'bg-[#0d0f0d]' : ''}
                ${resource.type === 'other' ? 'bg-[#141414]' : ''}
              `}
            >
              {resource.type === 'link' && <i className="ti ti-link text-[#1a1a3a] text-3xl" />}
              {resource.type === 'note' && <i className="ti ti-file-text text-[#2a2010] text-3xl" />}
              {resource.type === 'video' && <i className="ti ti-player-play text-[#1a4030] text-3xl" />}
              {resource.type === 'other' && <i className="ti ti-bookmark text-[#2a2a2a] text-3xl" />}
            </div>
          )}

          {/* Type Badge */}
          <span
            className={`absolute top-1.5 left-1.5 text-[9px] px-1.5 py-0.5 rounded-full font-medium
              ${resource.type === 'video' && resource.platform === 'youtube' ? 'bg-[#0d2010] text-[#5DCAA5]' : ''}
              ${resource.type === 'video' && resource.platform === 'instagram' ? 'bg-[#1a0d1e] text-[#D4537E]' : ''}
              ${resource.type === 'link' ? 'bg-[#0d0d24] text-[#9990e0]' : ''}
              ${resource.type === 'note' ? 'bg-[#1a1209] text-[#EF9F27]' : ''}
              ${resource.type === 'other' ? 'bg-[#1f1f1f] text-[#888]' : ''}
            `}
          >
            {resource.type === 'video' ? resource.platform || 'video' : resource.type}
          </span>

          {/* Ingestion & Semantic Status Badge */}
          {searchMeta && (searchMeta.matchType === 'semantic' || searchMeta.matchType === 'hybrid') ? (
            <span
              className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded-full bg-[#1e1b2e]/95 border border-[#6956E3]/60 text-[#B4A9FF] font-mono tabular-nums"
              title={
                searchMeta.matchType === 'semantic'
                  ? 'Matched by semantic vector similarity'
                  : 'Matched by hybrid semantic + keyword relevance'
              }
            >
              <i className="ti ti-sparkles text-[10px]" />
              {searchMeta.matchType === 'semantic'
                ? `${Math.round((searchMeta.semanticScore || searchMeta.score || 0) * 100)}% semantic`
                : `${Math.round((searchMeta.score || 0) * 100)}% match`}
            </span>
          ) : status === 'pending' ? (
            <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded-full bg-[#141326]/90 border border-[#534AB7]/60 text-[#b4aef2]">
              <i className="ti ti-loader-2 animate-spin text-[10px]" />
              Analyzing
            </span>
          ) : embeddingStatus === 'pending' ? (
            <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded-full bg-[#141326]/90 border border-[#534AB7]/50 text-[#b4aef2]">
              <i className="ti ti-loader-2 animate-spin text-[10px]" />
              Indexing
            </span>
          ) : status === 'ready' && summary.length > 0 ? (
            <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded-full bg-[#0c1b14]/90 border border-[#1D9E75]/40 text-[#5DCAA5]">
              <i className="ti ti-sparkles text-[10px]" />
              TL;DR
            </span>
          ) : status === 'failed' ? (
            <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded-full bg-[#241010]/90 border border-red-500/40 text-red-300">
              <i className="ti ti-alert-circle text-[10px]" />
              Failed
            </span>
          ) : null}

          {/* Favorite Star */}
          <i
            className={`ti ti-star absolute bottom-1.5 right-1.5 text-sm cursor-pointer transition-colors
              ${isFav ? 'text-[#EF9F27]' : 'text-[#555] hover:text-[#EF9F27]'}`}
            onClick={handleFavorite}
          />
        </div>

        {/* Card Body */}
        <div className="p-3 flex-1 flex flex-col">
          <p className="text-xs font-medium text-[#d4d4d4] mb-1 truncate" title={resource.title}>
            {resource.title}
          </p>
          <p className="text-[10px] text-[#555] mb-2 truncate">
            {resource.type === 'video' &&
              `${resource.channel || ''}${resource.duration ? ' · ' + resource.duration : ''}`}
            {resource.type === 'link' && resource.siteName}
            {resource.type === 'note' && resource.body}
          </p>

          {/* Phase 1: 3-Bullet AI Summary Preview */}
          {status === 'pending' && (
            <div className="bg-[#141414] border border-[#222] rounded-md p-2 mb-2 space-y-1.5">
              <div className="h-2 w-11/12 rounded bg-[#222] animate-pulse" />
              <div className="h-2 w-9/12 rounded bg-[#222] animate-pulse" />
              <div className="h-2 w-10/12 rounded bg-[#222] animate-pulse" />
            </div>
          )}

          {status !== 'pending' && summary.length > 0 && (
            <ul className="bg-[#141414] border border-[#222] rounded-md p-2 mb-2 space-y-1">
              {summary.slice(0, 3).map((bullet, idx) => (
                <li key={idx} className="flex items-start gap-1.5 text-[11px] text-[#a6a6a6] leading-snug">
                  <span className="w-1 h-1 rounded-full bg-[#7F77DD] mt-1.5 shrink-0" />
                  <span className="line-clamp-2">{bullet}</span>
                </li>
              ))}
            </ul>
          )}

          {status === 'failed' && summary.length === 0 && (
            <div className="bg-[#181212] border border-red-500/20 rounded-md px-2 py-1.5 mb-2 flex items-center justify-between gap-2">
              <span className="text-[10px] text-[#888]">AI summary unavailable</span>
              <button
                type="button"
                onClick={handleRetryIngest}
                disabled={retrying}
                className="text-[10px] text-[#9990e0] hover:text-white disabled:opacity-50 inline-flex items-center gap-0.5"
              >
                <i className={`ti ${retrying ? 'ti-loader-2 animate-spin' : 'ti-refresh'} text-[11px]`} />
                Retry
              </button>
            </div>
          )}

          {/* Phase 3: Primary Topic & Phase 1: Key Entity Chips */}
          {(resource.primaryTopic || keyEntities.length > 0) && (
            <div className="flex flex-wrap gap-1 mb-2">
              {resource.primaryTopic && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    if (onTopicClick) {
                      onTopicClick(resource.primaryTopic)
                    } else {
                      onEntityClick?.(resource.primaryTopic)
                    }
                  }}
                  className="text-[9px] px-1.5 py-0.5 rounded-full bg-[#18221e] border border-[#1D9E75]/40 text-[#5DCAA5] hover:border-[#5DCAA5] hover:text-white transition-colors inline-flex items-center gap-0.5"
                  title={`Open "${resource.primaryTopic}" in Topic Tree`}
                >
                  <i className="ti ti-sitemap text-[9px]" />
                  {resource.primaryTopic}
                </button>
              )}
              {keyEntities.slice(0, 3).map((entity) => (
                <button
                  key={entity}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onEntityClick?.(entity)
                  }}
                  className="text-[9px] px-1.5 py-0.5 rounded-full bg-[#1e1e2e] border border-[#2d2b47] text-[#a9a2ec] hover:border-[#7F77DD] hover:text-white transition-colors"
                  title={`Filter by ${entity}`}
                >
                  {entity}
                </button>
              ))}
              {keyEntities.length > 3 && (
                <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-[#181824] text-[#6d68a8]">
                  +{keyEntities.length - 3}
                </span>
              )}
            </div>
          )}

          {/* Tags — empty strings filtered out */}
          {cleanTags.length > 0 && (
            <div className="flex flex-wrap gap-1 mb-2">
              {cleanTags.map((tag) => (
                <span
                  key={tag}
                  className="text-[9px] px-1.5 py-0.5 rounded-full bg-[#1e1e1e] text-[#666]"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}

          {/* Footer */}
          <div className="flex items-center justify-between mt-auto pt-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[9px] text-[#444] tabular-nums">
                {new Date(resource.createdAt).toLocaleDateString()}
              </span>
              {relatedCount > 0 && (
                <span
                  className="inline-flex items-center gap-0.5 text-[9px] text-[#8d85d6] tabular-nums"
                  title={`${relatedCount} semantically connected ${relatedCount === 1 ? 'idea' : 'ideas'}`}
                >
                  <i className="ti ti-git-branch text-[10px]" />
                  {relatedCount}
                </span>
              )}
            </div>
            <div className="flex gap-1.5 items-center">
              {externalUrl && (
                <a
                  href={externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  title="Open original"
                  className="text-[#555] hover:text-[#9990e0] transition-colors"
                >
                  <i
                    className={`ti ${
                      resource.type === 'video' && resource.platform === 'youtube'
                        ? 'ti-brand-youtube hover:text-[#5DCAA5]'
                        : 'ti-external-link'
                    } text-xs`}
                  />
                </a>
              )}
              {resource.type === 'note' && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    setShowEdit(true)
                  }}
                  title="Edit note"
                  className="text-[#555] hover:text-[#EF9F27] transition-colors"
                >
                  <i className="ti ti-edit text-xs" />
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setConfirmDelete(true)
                }}
                title="Delete resource"
                className="text-[#555] hover:text-red-500 transition-colors"
              >
                <i className="ti ti-trash text-xs" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
