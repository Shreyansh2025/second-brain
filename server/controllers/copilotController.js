import { askVaultCopilot } from '../services/copilotAgent.js'

// POST /api/ask — Agentic multi-hop Q&A over the authenticated user's vault
export const askCopilot = async (req, res) => {
  try {
    const rawQuestion = typeof req.body?.question === 'string' ? req.body.question.trim() : ''
    if (!rawQuestion) {
      return res.status(400).json({
        success: false,
        message: 'Question is required',
      })
    }

    if (rawQuestion.length > 600) {
      return res.status(400).json({
        success: false,
        message: 'Question must be 600 characters or fewer',
      })
    }

    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-6) : []

    const result = await askVaultCopilot({
      userId: req.user._id,
      question: rawQuestion,
      history,
    })

    return res.status(200).json({
      success: true,
      data: result,
    })
  } catch (error) {
    console.error('askCopilot error:', error.message)
    return res.status(500).json({
      success: false,
      message: 'Failed to answer question from vault',
    })
  }
}
