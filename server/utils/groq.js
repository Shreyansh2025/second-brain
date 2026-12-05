import Groq from 'groq-sdk'

let groqClient = null

export const isGroqConfigured = () =>
  Boolean(process.env.GROQ_API_KEY && process.env.GROQ_MODEL)

export const getGroqClient = () => {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not configured')
  }
  if (!groqClient) {
    groqClient = new Groq({ apiKey: process.env.GROQ_API_KEY })
  }
  return groqClient
}

export const askGroq = async (prompt, { temperature = 0.3, systemPrompt = '' } = {}) => {
  if (!process.env.GROQ_MODEL) {
    throw new Error('GROQ_MODEL is not configured')
  }

  const groq = getGroqClient()
  const messages = []
  if (systemPrompt) {
    messages.push({ role: 'system', content: systemPrompt })
  }
  messages.push({ role: 'user', content: prompt })

  const completion = await groq.chat.completions.create({
    messages,
    model: process.env.GROQ_MODEL,
    temperature,
  })

  return completion.choices[0]?.message?.content?.trim() || ''
}
