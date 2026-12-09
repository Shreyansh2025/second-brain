import express from 'express'
import rateLimit from 'express-rate-limit'
import { protect } from '../middleware/auth.js'
import { askCopilot } from '../controllers/copilotController.js'

const askLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  message: { success: false, message: 'Too many Copilot requests, please slow down.' },
})

const router = express.Router()
router.use(protect)

router.post('/', askLimiter, askCopilot)

export default router
