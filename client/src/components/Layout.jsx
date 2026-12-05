import { useState, useEffect, useRef } from 'react'
import Sidebar from './Sidebar'
import AddResourceModal from './AddResourceModal'
import { useResources } from '../hooks/useResources'
import { useAuth } from '../hooks/useAuth'

export default function Layout({ children }) {
  const { counts, tags, refresh } = useResources()
  const [activeNav, setActiveNav] = useState('all')
  const [showModal, setShowModal] = useState(false)
  const [showSidebar, setShowSidebar] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const searchInputRef = useRef(null)
  const { logout } = useAuth()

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
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable

      // Esc — close modal first, then clear search
      if (e.key === 'Escape') {
        if (showModal) {
          setShowModal(false)
          return
        }
        if (searchQuery) {
          setSearchQuery('')
          setDebouncedSearch('')
          searchInputRef.current?.blur()
          return
        }
      }

      // Ctrl+K — focus search bar
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
        return
      }

      // N — open add resource modal (only when not typing anywhere)
      if (e.key === 'n' && !isTyping && !showModal) {
        e.preventDefault()
        setShowModal(true)
        return
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [showModal, searchQuery])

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

  return (
    <div className="relative flex min-h-screen bg-[#0f0f0f]">

      {showSidebar && (
        <div
          className="fixed inset-0 bg-black/60 z-20 md:hidden"
          onClick={() => setShowSidebar(false)}
        />
      )}

      <div className={`
        fixed top-0 left-0 h-full z-30 transition-transform duration-300
        md:relative md:translate-x-0 md:block
        ${showSidebar ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
      `}>
        <Sidebar
          active={activeNav}
          onNavigate={handleNavigate}
          counts={counts}
          tags={tags}
          onLogout={logout}
        />
      </div>

      <main className="flex-1 flex flex-col overflow-hidden min-w-0">

        <div className="h-12 bg-[#141414] border-b border-[#222] flex items-center px-3 gap-2 flex-shrink-0">

          <button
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
                onClick={() => { setSearchQuery(''); setDebouncedSearch('') }}
              >
                <i className="ti ti-x text-[#555] text-xs hover:text-[#aaa]" />
              </button>
            ) : (
              <span className="hidden md:inline text-[10px] font-mono text-[#4a4a4a] px-1 py-0.5 rounded bg-[#141414] border border-[#242424] shrink-0">
                Ctrl+K
              </span>
            )}
          </div>

          <div className="ml-auto flex-shrink-0">
            <button
              onClick={() => setShowModal(true)}
              className="h-7 px-2 sm:px-3 bg-[#7F77DD] rounded-md flex items-center gap-1 hover:bg-[#6e66cc] transition-colors"
            >
              <i className="ti ti-plus text-white text-xs" />
              <span className="text-xs text-white font-medium hidden sm:inline">Add resource</span>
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
        })}
      </main>

      {showModal && (
        <AddResourceModal
          onClose={() => setShowModal(false)}
          onSaved={() => {
            setShowModal(false)
            setRefreshKey(prev => prev + 1)
            refresh()
          }}
        />
      )}
    </div>
  )
}
  