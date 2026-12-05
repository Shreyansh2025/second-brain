import express from 'express'
import rateLimit from 'express-rate-limit'
import { protect } from '../middleware/auth.js'
import {
  getTopicById,
  getTopics,
  rebuildTopics,
  triggerTopicSynthesis,
} from '../controllers/topicController.js'

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many requests, slow down.' },
})

const router = express.Router()
router.use(protect)

router.get('/', getTopics)
router.post('/rebuild', aiLimiter, rebuildTopics)
router.get('/:id', getTopicById)
router.post('/:id/synthesize', aiLimiter, triggerTopicSynthesis)

export default router
