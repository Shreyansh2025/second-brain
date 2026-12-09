import { useState, useEffect, useRef, useCallback } from 'react'
import Sidebar from './Sidebar'
import AddResourceModal from './AddResourceModal'
import CopilotDrawer from './CopilotDrawer'
import ResourceDetailModal from './ResourceDetailModal'
import { useResources } from '../hooks/useResources'
import { useAuth } from '../hooks/useAuth'
import { deleteResource, getResource } from '../services/resourceService'
import { dummyResources } from '../data/dummyData'

const READ_ONLY_DEMO_MESSAGE =
  'Read-only demo mode — Owner login required for live AI ingestion.'

export default function Layout({ children, onOpenLogin }) {
  const { allResources, counts, tags, refresh } = useResources()
  const [activeNav, setActiveNav] = useState('all')
  const [showModal, setShowModal] = useState(false)
  const [showCopilot, setShowCopilot] = useState(false)
  const [citedResource, setCitedResource] = useState(null)
  const [showSidebar, setShowSidebar] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [demoNoticeId, setDemoNoticeId] = useState(0)
  const searchInputRef = useRef(null)
  const { user, logout } = useAuth()
  const isDemoMode = !user

  const notifyReadOnlyDemo = useCallback(() => {
    setDemoNoticeId((prev) => prev + 1)
  }, [])

  useEffect(() => {
    if (demoNoticeId === 0) return undefined
    const timer = setTimeout(() => {
      setDemoNoticeId(0)
    }, 4500)
    return () => clearTimeout(timer)
  }, [demoNoticeId])

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery)
    }, searchQuery ? 350 : 0)
    return () => clearTimeout(timer)
  }, [searchQuery])

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = document.activeElement?.tagName
      const isTyping =
        tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable

      // Esc — close cited modal / add modal / copilot drawer first, then clear search
      if (e.key === 'Escape') {
        if (citedResource) {
          setCitedResource(null)
          return
        }
        if (showModal) {
          setShowModal(false)
          return
        }
        if (showCopilot) {
          setShowCopilot(false)
          return
        }
        if (searchQuery) {
          setSearchQuery('')
          setDebouncedSearch('')
          searchInputRef.current?.blur()
          return
        }
      }

      // Ctrl+Shift+K — toggle Ask Second Brain Copilot drawer
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setShowCopilot((prev) => !prev)
        return
      }

      // Ctrl+K — focus search bar
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
        return
      }

      // N — open add resource modal (only when not typing anywhere)
      if (e.key === 'n' && !isTyping && !showModal && !showCopilot) {
        e.preventDefault()
        if (isDemoMode) {
          notifyReadOnlyDemo()
        } else {
          setShowModal(true)
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [showModal, showCopilot, citedResource, searchQuery, isDemoMode, notifyReadOnlyDemo])

  const handleSearchChange = (e) => {
    setSearchQuery(e.target.value)
  }

  const handleClearSearch = () => {
    setSearchQuery('')
    setDebouncedSearch('')
  }

  const handleEntityClick = (entity) => {
    if (!entity) return
    setActiveNav('all')
    setSearchQuery(entity)
    setDebouncedSearch(entity)
  }

  const handleTopicClick = (topicRef) => {
    if (!topicRef) return
    setSearchQuery('')
    setDebouncedSearch('')
    setActiveNav(`topic:${topicRef}`)
    setShowSidebar(false)
  }

  const handleNavigate = (key) => {
    setActiveNav(key)
    setShowSidebar(false)
  }

  const handleAddResourceClick = () => {
    if (isDemoMode) {
      notifyReadOnlyDemo()
      return
    }
    setShowModal(true)
  }

  const handleCopilotCitationClick = async (citation) => {
    if (!citation) return
    if (citation.kind === 'topic') {
      handleTopicClick(citation.id || citation.title)
      setShowCopilot(false)
      return
    }

    const pool = isDemoMode ? dummyResources : allResources
    const localMatch = pool.find((r) => String(r._id) === String(citation.id))
    if (localMatch) {
      setCitedResource(localMatch)
      return
    }

    if (!isDemoMode && citation.id) {
      try {
        const res = await getResource(citation.id)
        if (res.data?.data) {
          setCitedResource(res.data.data)
        }
      } catch {
        // silent fallback
      }
    }
  }

  const handleDeleteCitedResource = async (id) => {
    if (isDemoMode) {
      notifyReadOnlyDemo()
      return
    }
    try {
      await deleteResource(id)
      setCitedResource(null)
      setRefreshKey((prev) => prev + 1)
      refresh()
    } catch {
      // silent
    }
  }

  return (
    <div className="relative flex min-h-screen bg-[#0f0f0f]">
      {showSidebar && (
        <div
          className="fixed inset-0 bg-black/60 z-20 md:hidden"
          onClick={() => setShowSidebar(false)}
        />
      )}

      <div
        className={`
        fixed top-0 left-0 h-full z-30 transition-transform duration-300
        md:relative md:translate-x-0 md:block
        ${showSidebar ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
      `}
      >
        <Sidebar
          active={activeNav}
          onNavigate={handleNavigate}
          counts={counts}
          tags={tags}
          isAuthenticated={Boolean(user)}
          onLogout={logout}
          onOpenLogin={onOpenLogin}
        />
      </div>

      <main className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Slim Read-Only Demo Workspace banner when unauthenticated */}
        {isDemoMode && (
          <div className="bg-[#161524] border-b border-[#2b2847] px-3 sm:px-4 py-1.5 flex items-center justify-between gap-2 flex-shrink-0">
            <span className="text-[11px] text-[#c8c2f8] truncate">
              ✦ Read-Only Demo Workspace — Exploring sample AI &amp; System Design vault
            </span>
            <button
              type="button"
              onClick={() => onOpenLogin?.()}
              className="px-2.5 py-0.5 rounded-md bg-[#7F77DD] hover:bg-[#6e66cc] text-[11px] text-white font-medium shrink-0 transition-colors"
            >
              Owner Login
            </button>
          </div>
        )}

        <div className="h-12 bg-[#141414] border-b border-[#222] flex items-center px-3 gap-2 flex-shrink-0">
          <button
            type="button"
            className="md:hidden flex items-center justify-center w-7 h-7 rounded-md text-[#555] hover:text-[#888]"
            onClick={() => setShowSidebar(true)}
          >
            <i className="ti ti-menu-2 text-sm" />
          </button>

          <span className="text-sm font-medium text-[#e0e0e0] truncate shrink-0 max-w-[110px] sm:max-w-none">
            {activeNav === 'all'
              ? 'All resources'
              : activeNav === 'topics' || activeNav.startsWith('topic:')
                ? 'Topic Tree'
                : activeNav.startsWith('tag:')
                  ? `#${activeNav.replace('tag:', '')}`
                  : activeNav.charAt(0).toUpperCase() + activeNav.slice(1)}
          </span>

          <div className="flex-1 max-w-sm ml-1 sm:ml-2 h-7 bg-[#1a1a1a] border border-[#242424] rounded-md flex items-center px-2 gap-1.5 focus-within:border-[#534AB7] transition-colors min-w-0">
            <i className="ti ti-search text-[#555] text-xs shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={handleSearchChange}
              placeholder="Search by meaning, entities, or tags..."
              className="flex-1 min-w-0 bg-transparent text-xs text-[#ccc] placeholder-[#4a4a4a] outline-none"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setSearchQuery('')
                  setDebouncedSearch('')
                }}
              >
                <i className="ti ti-x text-[#555] text-xs hover:text-[#aaa]" />
              </button>
            ) : (
              <span className="hidden md:inline text-[10px] font-mono text-[#4a4a4a] px-1 py-0.5 rounded bg-[#141414] border border-[#242424] shrink-0">
                Ctrl+K
              </span>
            )}
          </div>

          <div className="ml-auto flex items-center gap-1.5 flex-shrink-0">
            <button
              type="button"
              onClick={() => setShowCopilot(true)}
              title="Ask Second Brain (Ctrl+Shift+K)"
              className="h-7 px-2 sm:px-2.5 bg-[#1b1930] border border-[#6956E3]/55 hover:border-[#8e82f3] hover:bg-[#232042] text-[#d2cbff] hover:text-white rounded-md flex items-center gap-1.5 transition-colors"
            >
              <i className="ti ti-sparkles text-xs text-[#a99eff]" />
              <span className="text-xs font-medium hidden sm:inline">
                Ask Second Brain
              </span>
            </button>

            <button
              type="button"
              onClick={handleAddResourceClick}
              className="h-7 px-2 sm:px-3 bg-[#7F77DD] rounded-md flex items-center gap-1 hover:bg-[#6e66cc] transition-colors"
            >
              <i className="ti ti-plus text-white text-xs" />
              <span className="text-xs text-white font-medium hidden sm:inline">
                Add resource
              </span>
            </button>
          </div>
        </div>

        {children({
          activeNav,
          searchQuery: debouncedSearch,
          refreshKey,
          onEntityClick: handleEntityClick,
          onTopicClick: handleTopicClick,
          onClearSearch: handleClearSearch,
          onReadOnlyAction: notifyReadOnlyDemo,
        })}
      </main>

      {/* Non-intrusive toast for blocked write/AI actions in demo mode */}
      {isDemoMode && demoNoticeId > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-[60] max-w-md bg-[#191826] border border-[#6956E3]/60 rounded-lg px-3.5 py-2.5 shadow-2xl flex items-center gap-2.5"
        >
          <i className="ti ti-lock text-[#B4A9FF] text-sm shrink-0" />
          <span className="text-xs text-[#e2dff8] leading-snug">
            {READ_ONLY_DEMO_MESSAGE}
          </span>
          <button
            type="button"
            onClick={() => {
              setDemoNoticeId(0)
              onOpenLogin?.()
            }}
            className="px-2 py-1 rounded bg-[#7F77DD] hover:bg-[#6e66cc] text-[11px] text-white font-medium shrink-0 transition-colors"
          >
            Login
          </button>
          <button
            type="button"
            onClick={() => setDemoNoticeId(0)}
            aria-label="Dismiss notice"
            className="text-[#6d6a88] hover:text-white shrink-0"
          >
            <i className="ti ti-x text-xs" />
          </button>
        </div>
      )}

      <CopilotDrawer
        open={showCopilot}
        onClose={() => setShowCopilot(false)}
        isDemoMode={isDemoMode}
        onOpenLogin={() => {
          setShowCopilot(false)
          onOpenLogin?.()
        }}
        onCitationClick={handleCopilotCitationClick}
      />

      {citedResource && (
        <ResourceDetailModal
          key={citedResource._id}
          resource={citedResource}
          allResources={isDemoMode ? dummyResources : allResources}
          onClose={() => setCitedResource(null)}
          onDelete={handleDeleteCitedResource}
          onUpdated={(updated) => {
            setCitedResource(updated)
            setRefreshKey((prev) => prev + 1)
            refresh()
          }}
          onEntityClick={(entity) => {
            setCitedResource(null)
            setShowCopilot(false)
            handleEntityClick(entity)
          }}
          onTopicClick={(topicRef) => {
            setCitedResource(null)
            setShowCopilot(false)
            handleTopicClick(topicRef)
          }}
          onSelectResource={(peer) => setCitedResource(peer)}
          isReadOnly={isDemoMode}
          onReadOnlyAction={notifyReadOnlyDemo}
        />
      )}

      {!isDemoMode && showModal && (
        <AddResourceModal
          onClose={() => setShowModal(false)}
          onSaved={() => {
            setShowModal(false)
            setRefreshKey((prev) => prev + 1)
            refresh()
          }}
        />
      )}
    </div>
  )
}
