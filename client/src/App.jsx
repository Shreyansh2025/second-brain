import { useState } from 'react'
import { AuthProvider } from './context/AuthContext'
import { ResourceProvider } from './context/ResourceContext'
import Layout from './components/Layout'
import Dashboard from './pages/Dashboard'
import Settings from './pages/Settings'
import AuthModal from './components/AuthModal'
import Digest from './pages/Digest'
import Topics from './pages/Topics'
import { useAuth } from './hooks/useAuth'

function AppContent() {
  const { user, loading } = useAuth()
  const [showAuthModal, setShowAuthModal] = useState(false)

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 bg-[#7F77DD] rounded-md flex items-center justify-center">
            <i className="ti ti-brain text-white text-xs" />
          </div>
          <span className="text-[#555] text-sm">Loading...</span>
        </div>
      </div>
    )
  }

  return (
    <>
      <ResourceProvider key={user?._id ?? 'guest'}>
        <Layout onOpenLogin={() => setShowAuthModal(true)}>
          {(props) =>
            props.activeNav === 'settings' ? (
              <Settings
                onOpenLogin={() => setShowAuthModal(true)}
                onReadOnlyAction={props.onReadOnlyAction}
              />
            ) : props.activeNav === 'digest' ? (
              <Digest
                onEntityClick={props.onEntityClick}
                onTopicClick={props.onTopicClick}
                onReadOnlyAction={props.onReadOnlyAction}
              />
            ) : props.activeNav === 'topics' ||
              props.activeNav?.startsWith('topic:') ? (
              <Topics {...props} />
            ) : (
              <Dashboard {...props} />
            )
          }
        </Layout>
      </ResourceProvider>

      {/* Owner Login modal — opened on demand when unauthenticated */}
      {!user && showAuthModal && (
        <AuthModal onClose={() => setShowAuthModal(false)} />
      )}
    </>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  )
}
