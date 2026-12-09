import { useState, useEffect } from 'react'
import { useAuth } from '../hooks/useAuth'

export default function AuthModal({ onClose }) {
  const { login } = useAuth()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ email: '', password: '' })

  useEffect(() => {
    if (!onClose) return undefined
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [onClose])

  const handleChange = (e) => {
    setForm((prev) => ({ ...prev, [e.target.name]: e.target.value }))
    setError('')
  }

  const handleSubmit = async (e) => {
    e?.preventDefault()
    if (!form.email.trim() || !form.password) {
      setError('Email and password are required')
      return
    }

    try {
      setLoading(true)
      setError('')
      await login(form.email.trim(), form.password)
      onClose?.()
    } catch (err) {
      setError(err.response?.data?.message || 'Invalid email or password')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/65 backdrop-blur-sm"
        onClick={() => onClose?.()}
      />

      {/* Modal */}
      <div
        className="relative bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl w-full max-w-sm p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 bg-[#7F77DD] rounded-lg flex items-center justify-center">
              <i className="ti ti-brain text-white text-sm" />
            </div>
            <div>
              <h2 className="text-sm text-[#ededf2] font-medium leading-tight">
                Owner Login
              </h2>
              <p className="text-[10px] text-[#666]">Second Brain</p>
            </div>
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close login modal"
              className="w-7 h-7 rounded-md text-[#555] hover:text-[#ccc] hover:bg-[#242424] flex items-center justify-center transition-colors"
            >
              <i className="ti ti-x text-sm" />
            </button>
          )}
        </div>

        <p className="text-[11px] text-[#777] mb-5">
          Sign in as the vault owner to add resources, trigger live AI synthesis, and sync Telegram saves.
        </p>

        {/* Login Form */}
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <input
            name="email"
            type="email"
            autoFocus
            autoComplete="email"
            value={form.email}
            onChange={handleChange}
            placeholder="Owner email address"
            className="w-full bg-[#111] border border-[#2a2a2a] rounded-lg px-3 py-2.5 text-xs text-[#ccc] placeholder-[#4a4a4a] outline-none focus:border-[#534AB7] transition-colors"
          />
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            value={form.password}
            onChange={handleChange}
            placeholder="Password"
            className="w-full bg-[#111] border border-[#2a2a2a] rounded-lg px-3 py-2.5 text-xs text-[#ccc] placeholder-[#4a4a4a] outline-none focus:border-[#534AB7] transition-colors"
          />

          {error && <p className="text-xs text-red-400">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full mt-1 py-2.5 bg-[#7F77DD] hover:bg-[#6e66cc] disabled:opacity-50 rounded-lg text-xs text-white font-medium transition-colors"
          >
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        {/* Footer */}
        <p className="text-[10px] text-[#4a4a55] text-center mt-4">
          Single-owner vault · Public registration disabled
        </p>
      </div>
    </div>
  )
}
