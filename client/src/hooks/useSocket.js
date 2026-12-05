import { useEffect, useRef } from 'react'
import { io } from 'socket.io-client'
import { useAuth } from './useAuth'

export function useSocket(
  onResourceAdded,
  onResourceDeleted,
  onResourceUpdated,
  onTopicUpdated,
  onTopicDeleted
) {
  const { user } = useAuth()
  const socketRef = useRef(null)

  const callbacksRef = useRef({
    onResourceAdded,
    onResourceDeleted,
    onResourceUpdated,
    onTopicUpdated,
    onTopicDeleted,
  })

  useEffect(() => {
    callbacksRef.current = {
      onResourceAdded,
      onResourceDeleted,
      onResourceUpdated,
      onTopicUpdated,
      onTopicDeleted,
    }
  }, [
    onResourceAdded,
    onResourceDeleted,
    onResourceUpdated,
    onTopicUpdated,
    onTopicDeleted,
  ])

  useEffect(() => {
    if (!user) return

    const token = localStorage.getItem('token')
    if (!token) return

    const socket = io(
      import.meta.env.VITE_API_URL?.replace(/\/api\/?$/, '') ||
        'http://localhost:5000',
      {
        withCredentials: true,
        auth: { token },
      }
    )

    socketRef.current = socket

    socket.on('connect_error', (err) => {
      console.error('Socket error:', err.message)
    })

    socket.on('resource:added', (resource) => {
      callbacksRef.current.onResourceAdded?.(resource)
    })

    socket.on('resource:updated', (resource) => {
      callbacksRef.current.onResourceUpdated?.(resource)
    })

    socket.on('resource:deleted', ({ id }) => {
      callbacksRef.current.onResourceDeleted?.(id)
    })

    socket.on('topic:updated', (topic) => {
      callbacksRef.current.onTopicUpdated?.(topic)
    })

    socket.on('topic:deleted', ({ id }) => {
      callbacksRef.current.onTopicDeleted?.(id)
    })

    return () => {
      socket.disconnect()
      socketRef.current = null
    }
  }, [user])
}
