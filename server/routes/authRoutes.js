import express from 'express'
import {
  register,
  login,
  getMe,
  generateTelegramLinkCode,
  disconnectTelegram,
} from '../controllers/authController.js'
import { protect } from '../middleware/auth.js'

const router = express.Router()

router.post('/register', register)
router.post('/login', login)
router.get('/me', protect, getMe)
router.post('/telegram/link-code', protect, generateTelegramLinkCode)
router.delete('/telegram', protect, disconnectTelegram)

export default router