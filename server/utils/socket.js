let ioInstance = null

export const setIO = (io) => {
  ioInstance = io
}

export const emitToUser = (userId, event, payload) => {
  if (!ioInstance || !userId) return
  ioInstance.to(`user:${userId.toString()}`).emit(event, payload)
}
