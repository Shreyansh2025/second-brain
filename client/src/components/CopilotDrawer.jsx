import { useState, useEffect, useRef } from 'react'
import { askCopilot } from '../services/resourceService'
import { dummyCopilotThreads } from '../data/dummyData'

let nextMessageSeq = 1
const createMessageId = (prefix) => {
  const id = `${prefix}-${nextMessageSeq}`
  nextMessageSeq += 1
  return id
}

const LIVE_STARTER_PROMPTS = [
  'Summarize the core patterns across my saved resources',
  'How do my top topics connect or trade off against each other?',
  'What practical checklists or guardrails have I saved recently?',
]

const shortenSourceLabel = (citation) => {
  const raw = citation?.title || 'Source'
  return raw.length > 26 ? `${raw.slice(0, 25)}…` : raw
}

const renderFormattedInline = (text, citationByIndex, onCitationClick) => {
  // Split inline code, bold segments, and [n] citations cleanly
  const tokens = String(text || '').split(/(`[^`]+`|\*\*[^*]+\*\*|\[\d+\])/g)
  return tokens.map((token, idx) => {
    if (!token) return null

    if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded bg-[#1b1b26] border border-[#2a2a3b] text-[#c7c1ff] text-[11px] font-mono"
        >
          {token.slice(1, -1)}
        </code>
      )
    }

    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      return (
        <strong key={idx} className="text-[#ededf5] font-medium">
          {token.slice(2, -2)}
        </strong>
      )
    }

    const citeMatch = token.match(/^\[(\d+)\]$/)
    if (citeMatch) {
      const num = Number(citeMatch[1])
      const citation = citationByIndex.get(num)
      if (!citation) {
        return (
          <span
            key={idx}
            className="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded bg-[#1e1b2e] text-[#b4a9ff] text-[10px] font-mono tabular-nums"
          >
            [{num}]
          </span>
        )
      }

      const isTopic = citation.kind === 'topic'
      return (
        <button
          key={idx}
          type="button"
          onClick={() => onCitationClick?.(citation)}
          title={`${isTopic ? 'Open Living Concept Note' : 'Open resource'}: ${citation.title}`}
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 mx-0.5 rounded text-[10px] font-mono tabular-nums align-baseline transition-colors border ${
            isTopic
              ? 'bg-[#13221c] border-[#1D9E75]/45 text-[#5DCAA5] hover:bg-[#1D9E75]/25 hover:text-white'
              : 'bg-[#1e1b2e] border-[#6956E3]/45 text-[#b4a9ff] hover:bg-[#6956E3]/30 hover:text-white'
          }`}
        >
          <span>[{num}]</span>
          <span className="font-sans max-w-[130px] truncate">
            {shortenSourceLabel(citation)}
          </span>
        </button>
      )
    }

    return <span key={idx}>{token}</span>
  })
}

const renderAnswerBlocks = (answer = '', citations = [], onCitationClick) => {
  const citationByIndex = new Map((citations || []).map((c) => [c.index, c]))
  const lines = String(answer || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  return (
    <div className="space-y-2 text-xs text-[#d6d6e2] leading-relaxed">
      {lines.map((line, idx) => {
        const isBullet = /^[-•*]\s+/.test(line)
        const content = isBullet ? line.replace(/^[-•*]\s+/, '') : line
        if (isBullet) {
          return (
            <div key={idx} className="flex items-start gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-[#7F77DD] mt-1.5 shrink-0" />
              <p className="flex-1">
                {renderFormattedInline(content, citationByIndex, onCitationClick)}
              </p>
            </div>
          )
        }
        return (
          <p key={idx}>
            {renderFormattedInline(content, citationByIndex, onCitationClick)}
          </p>
        )
      })}
    </div>
  )
}

export default function CopilotDrawer({
  open,
  onClose,
  isDemoMode = false,
  onOpenLogin,
  onCitationClick,
}) {
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [asking, setAsking] = useState(false)
  const [activeStage, setActiveStage] = useState('')
  const [error, setError] = useState('')
  const [demoLoginPrompt, setDemoLoginPrompt] = useState(false)
  const inputRef = useRef(null)
  const scrollEndRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const focusTimer = setTimeout(() => {
      inputRef.current?.focus()
    }, 80)
    return () => clearTimeout(focusTimer)
  }, [open])

  useEffect(() => {
    if (open) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, asking, demoLoginPrompt, open])

  if (!open) return null

  const findDemoThread = (questionText = '') => {
    const normalized = String(questionText || '').trim().toLowerCase()
    return (
      dummyCopilotThreads.find(
        (t) => t.question.trim().toLowerCase() === normalized
      ) || null
    )
  }

  const runDemoThread = (demoThread) => {
    if (asking || !demoThread) return
    setError('')
    setDemoLoginPrompt(false)
    setAsking(true)
    setActiveStage('Planning sub-queries & searching vault chunks…')

    const userMsg = {
      id: createMessageId('user'),
      role: 'user',
      content: demoThread.question,
    }
    setMessages((prev) => [...prev, userMsg])

    setTimeout(() => {
      setActiveStage('Expanding Living Concept Notes & linked sources…')
    }, 180)

    setTimeout(() => {
      const assistantMsg = {
        id: createMessageId('assistant'),
        role: 'assistant',
        content: demoThread.answer,
        confidence: demoThread.confidence,
        insufficientEvidence: demoThread.insufficientEvidence,
        citations: demoThread.citations,
        trace: demoThread.trace,
        followUpQuestions: demoThread.followUpQuestions,
      }
      setMessages((prev) => [...prev, assistantMsg])
      setAsking(false)
      setActiveStage('')
    }, 420)
  }

  const submitQuestion = async (rawText) => {
    const question = String(rawText ?? input).trim()
    if (!question || asking) return

    setError('')
    setInput('')

    if (isDemoMode) {
      const matchedDemo = findDemoThread(question)
      if (matchedDemo) {
        runDemoThread(matchedDemo)
        return
      }
      setDemoLoginPrompt(true)
      return
    }

    setDemoLoginPrompt(false)
    const userMsg = {
      id: createMessageId('user'),
      role: 'user',
      content: question,
    }
    const historyPayload = messages.slice(-6).map((m) => ({
      role: m.role,
      content: m.content,
    }))

    setMessages((prev) => [...prev, userMsg])
    setAsking(true)
    setActiveStage('Searching chunks, Living Concept Notes & linked graph…')

    try {
      const res = await askCopilot({ question, history: historyPayload })
      const data = res.data?.data
      if (!data) {
        throw new Error('Empty response from Copilot')
      }

      const assistantMsg = {
        id: createMessageId('assistant'),
        role: 'assistant',
        content: data.answer,
        confidence: data.confidence,
        insufficientEvidence: Boolean(data.insufficientEvidence),
        citations: Array.isArray(data.citations) ? data.citations : [],
        trace: data.trace || null,
        followUpQuestions: Array.isArray(data.followUpQuestions)
          ? data.followUpQuestions
          : [],
      }
      setMessages((prev) => [...prev, assistantMsg])
    } catch (err) {
      setError(
        err.response?.data?.message ||
          'Could not reach Second Brain Copilot. Please try again.'
      )
    } finally {
      setAsking(false)
      setActiveStage('')
    }
  }

  const handleFormSubmit = (e) => {
    e.preventDefault()
    submitQuestion(input)
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
        onClick={onClose}
      />

      {/* Slide-over drawer */}
      <aside
        role="dialog"
        aria-label="Ask Second Brain Copilot"
        className="relative w-full max-w-lg h-full bg-[#121218] border-l border-[#252536] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="px-4 py-3 border-b border-[#222230] bg-[#15151e] flex items-center justify-between gap-2 flex-shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[#7F77DD]/20 border border-[#7F77DD]/45 flex items-center justify-center shrink-0">
              <i className="ti ti-sparkles text-[#b4a9ff] text-sm" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="text-sm font-medium text-[#ededf5] truncate">
                  Ask Second Brain
                </h2>
                <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#1e1b2e] border border-[#6956E3]/40 text-[#b4a9ff] shrink-0">
                  {isDemoMode ? 'Demo RAG' : 'Multi-Hop RAG'}
                </span>
              </div>
              <p className="text-[10px] text-[#78788a] truncate">
                Grounded Q&amp;A across chunks, Connected Ideas &amp; Living Concept Notes
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setMessages([])
                  setError('')
                  setDemoLoginPrompt(false)
                }}
                title="Clear conversation"
                className="px-2 py-1 rounded-md text-[11px] text-[#78788a] hover:text-[#ddd] hover:bg-[#1e1e2a] transition-colors"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Ask Second Brain"
              className="w-7 h-7 rounded-md text-[#666] hover:text-[#ddd] hover:bg-[#1e1e2a] flex items-center justify-center transition-colors"
            >
              <i className="ti ti-x text-sm" />
            </button>
          </div>
        </header>

        {/* Scrollable Conversation / Starter Area */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.length === 0 ? (
            <div className="space-y-4 pt-2">
              <div className="rounded-xl bg-[#161620] border border-[#242434] p-4 space-y-2">
                <p className="text-xs font-medium text-[#e4e4f0]">
                  {isDemoMode
                    ? 'Explore Multi-Hop Copilot on the sample AI & System Design vault'
                    : 'Ask across your entire knowledge graph'}
                </p>
                <p className="text-[11px] text-[#848499] leading-relaxed">
                  {isDemoMode
                    ? 'Click any pre-seeded question below to inspect multi-hop retrieval traces and clickable [1], [2] citations with zero backend spend. Owner login unlocks live custom Q&A.'
                    : 'Complex questions are automatically decomposed, searched across resource chunks & Living Concept Notes, and graph-expanded via Connected Ideas with strict source citations.'}
                </p>
              </div>

              <div className="space-y-2">
                <p className="text-[10px] uppercase tracking-widest text-[#68687a] px-0.5">
                  {isDemoMode ? 'Interactive Sample Questions' : 'Try Asking'}
                </p>

                {isDemoMode
                  ? dummyCopilotThreads.map((sample) => (
                      <button
                        key={sample.id}
                        type="button"
                        onClick={() => runDemoThread(sample)}
                        className="w-full text-left p-3 rounded-lg bg-[#16161f] border border-[#242434] hover:border-[#6956E3]/70 hover:bg-[#1b1a29] transition-colors group"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs text-[#d8d8ea] group-hover:text-white leading-snug">
                            {sample.question}
                          </span>
                          <i className="ti ti-arrow-up-right text-xs text-[#6e67b8] group-hover:text-[#b4a9ff] shrink-0 mt-0.5" />
                        </div>
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {sample.trace.steps.slice(0, 2).map((step) => (
                            <span
                              key={step}
                              className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#12121a] border border-[#252536] text-[#8d87c8]"
                            >
                              {step}
                            </span>
                          ))}
                        </div>
                      </button>
                    ))
                  : LIVE_STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => submitQuestion(prompt)}
                        className="w-full text-left p-3 rounded-lg bg-[#16161f] border border-[#242434] hover:border-[#6956E3]/70 hover:bg-[#1b1a29] transition-colors flex items-center justify-between gap-2 group"
                      >
                        <span className="text-xs text-[#d4d4e6] group-hover:text-white">
                          {prompt}
                        </span>
                        <i className="ti ti-arrow-right text-xs text-[#555] group-hover:text-[#b4a9ff] shrink-0" />
                      </button>
                    ))}
              </div>
            </div>
          ) : (
            messages.map((msg) =>
              msg.role === 'user' ? (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-xl rounded-tr-sm bg-[#232040] border border-[#534AB7]/50 px-3.5 py-2.5 text-xs text-[#f0eeff] leading-relaxed">
                    {msg.content}
                  </div>
                </div>
              ) : (
                <div
                  key={msg.id}
                  className="rounded-xl bg-[#161620] border border-[#242434] p-3.5 space-y-3"
                >
                  {/* Step-by-step retrieval trace pills + confidence */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {msg.insufficientEvidence ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#261b12] border border-[#EF9F27]/40 text-[#EF9F27]">
                        <i className="ti ti-alert-triangle text-[11px]" />
                        Insufficient evidence in vault
                      </span>
                    ) : (
                      <span
                        className={`inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                          msg.confidence === 'high'
                            ? 'bg-[#0f2119] border-[#1D9E75]/45 text-[#5DCAA5]'
                            : 'bg-[#1d1b2e] border-[#6956E3]/40 text-[#b4a9ff]'
                        }`}
                      >
                        <i className="ti ti-shield-check text-[11px]" />
                        {msg.confidence === 'high' ? 'High confidence' : 'Grounded'}
                      </span>
                    )}

                    {(msg.trace?.steps || []).map((step) => (
                      <span
                        key={step}
                        className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#12121a] border border-[#262638] text-[#9490b8]"
                      >
                        {step}
                      </span>
                    ))}
                  </div>

                  {/* Planned sub-queries (when decomposed) */}
                  {msg.trace?.decomposed &&
                    Array.isArray(msg.trace.subQueries) &&
                    msg.trace.subQueries.length > 1 && (
                      <div className="flex flex-wrap items-center gap-1 text-[10px] text-[#787890]">
                        <span className="text-[#66667c] mr-0.5">Sub-queries:</span>
                        {msg.trace.subQueries.map((sq) => (
                          <span
                            key={sq}
                            className="px-1.5 py-0.5 rounded bg-[#121219] border border-[#222232] text-[#a09bc8]"
                          >
                            “{sq}”
                          </span>
                        ))}
                      </div>
                    )}

                  {/* Grounded Answer with clickable inline citations */}
                  {renderAnswerBlocks(msg.content, msg.citations, onCitationClick)}

                  {/* Grounded Source Cards */}
                  {Array.isArray(msg.citations) && msg.citations.length > 0 && (
                    <div className="pt-2.5 border-t border-[#222232] space-y-1.5">
                      <p className="text-[10px] uppercase tracking-widest text-[#68687c]">
                        Cited Vault Sources
                      </p>
                      <div className="grid grid-cols-1 gap-1.5">
                        {msg.citations.map((cit) => {
                          const isTopic = cit.kind === 'topic'
                          return (
                            <button
                              key={`${cit.kind}-${cit.id}-${cit.index}`}
                              type="button"
                              onClick={() => onCitationClick?.(cit)}
                              className="w-full text-left px-2.5 py-2 rounded-lg bg-[#12121a] border border-[#242434] hover:border-[#6956E3]/65 hover:bg-[#191827] flex items-center justify-between gap-2 transition-colors group"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded tabular-nums shrink-0 ${
                                    isTopic
                                      ? 'bg-[#13221c] text-[#5DCAA5]'
                                      : 'bg-[#1e1b2e] text-[#b4a9ff]'
                                  }`}
                                >
                                  [{cit.index}]
                                </span>
                                <div className="min-w-0">
                                  <p className="text-[11px] font-medium text-[#dfdfec] group-hover:text-white truncate">
                                    {cit.title}
                                  </p>
                                  <p className="text-[10px] text-[#707086] truncate">
                                    {cit.subtitle}
                                    {cit.hop === 2 ? ' · 1-hop graph link' : ''}
                                  </p>
                                </div>
                              </div>
                              <span
                                className={`text-[9px] px-1.5 py-0.5 rounded-full shrink-0 capitalize ${
                                  isTopic
                                    ? 'bg-[#13221c] text-[#5DCAA5]'
                                    : 'bg-[#1b1b26] text-[#9b96d6]'
                                }`}
                              >
                                {isTopic ? 'Concept Note' : cit.platform || cit.type}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {/* Suggested Follow-Up Questions */}
                  {Array.isArray(msg.followUpQuestions) &&
                    msg.followUpQuestions.length > 0 && (
                      <div className="pt-2 border-t border-[#20202e] space-y-1.5">
                        <p className="text-[10px] uppercase tracking-widest text-[#646478]">
                          Follow-ups
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {msg.followUpQuestions.map((fq) => (
                            <button
                              key={fq}
                              type="button"
                              onClick={() => submitQuestion(fq)}
                              disabled={asking}
                              className="text-left text-[11px] px-2.5 py-1 rounded-md bg-[#12121a] border border-[#262638] hover:border-[#6956E3]/65 text-[#b6b2d8] hover:text-white disabled:opacity-50 transition-colors"
                            >
                              {fq}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                </div>
              )
            )
          )}

          {/* Active retrieval progress state */}
          {asking && (
            <div className="rounded-xl bg-[#161620] border border-[#2a2744] p-3.5 space-y-2.5">
              <div className="flex items-center gap-2 text-xs text-[#b4a9ff]">
                <i className="ti ti-loader-2 animate-spin text-sm" />
                <span>{activeStage || 'Searching vault…'}</span>
              </div>
              <div className="space-y-1.5">
                <div className="h-2.5 w-11/12 rounded bg-[#222232] animate-pulse" />
                <div className="h-2.5 w-9/12 rounded bg-[#222232] animate-pulse" />
                <div className="h-2.5 w-10/12 rounded bg-[#222232] animate-pulse" />
              </div>
            </div>
          )}

          {/* Demo custom-query login guardrail */}
          {isDemoMode && demoLoginPrompt && (
            <div className="rounded-xl bg-[#191728] border border-[#6956E3]/55 p-3.5 space-y-2.5">
              <div className="flex items-start gap-2">
                <i className="ti ti-lock text-[#b4a9ff] text-sm mt-0.5 shrink-0" />
                <div className="space-y-1">
                  <p className="text-xs font-medium text-[#ebe8ff]">
                    Owner login required for live vault Q&amp;A
                  </p>
                  <p className="text-[11px] text-[#9b96c4] leading-relaxed">
                    Custom multi-hop synthesis uses live LLM tokens. Sign in as the vault owner to ask arbitrary questions, or try one of the pre-seeded interactive sample queries below.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDemoLoginPrompt(false)
                    onOpenLogin?.()
                  }}
                  className="px-3 py-1 rounded-md bg-[#7F77DD] hover:bg-[#6e66cc] text-xs text-white font-medium transition-colors"
                >
                  Owner Login
                </button>
                <button
                  type="button"
                  onClick={() => runDemoThread(dummyCopilotThreads[0])}
                  className="px-2.5 py-1 rounded-md bg-[#12121a] border border-[#2a2940] hover:border-[#6956E3] text-[11px] text-[#b4a9ff] transition-colors"
                >
                  Try sample Q&amp;A
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-lg bg-[#241315] border border-red-500/35 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>

        {/* Input Composer */}
        <form
          onSubmit={handleFormSubmit}
          className="p-3 border-t border-[#222230] bg-[#15151e] flex-shrink-0"
        >
          <div className="flex items-center gap-2 bg-[#111117] border border-[#262638] focus-within:border-[#6956E3] rounded-lg px-3 py-1.5 transition-colors">
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => {
                setInput(e.target.value)
                if (demoLoginPrompt) setDemoLoginPrompt(false)
              }}
              placeholder={
                isDemoMode
                  ? 'Ask a question (Owner login required for live Q&A)…'
                  : 'Ask across your videos, articles, notes & topics…'
              }
              maxLength={600}
              disabled={asking}
              className="flex-1 min-w-0 bg-transparent text-xs text-[#e2e2ee] placeholder-[#56566a] outline-none py-1"
            />
            <button
              type="submit"
              disabled={asking || !input.trim()}
              className="h-7 px-3 rounded-md bg-[#7F77DD] hover:bg-[#6e66cc] disabled:opacity-40 text-xs text-white font-medium inline-flex items-center gap-1 shrink-0 transition-colors"
            >
              <i className={`ti ${asking ? 'ti-loader-2 animate-spin' : 'ti-send'} text-xs`} />
              Ask
            </button>
          </div>
          <div className="flex items-center justify-between mt-1.5 px-0.5 text-[10px] text-[#555568]">
            <span>Grounded strictly in your vault · Zero external hallucination</span>
            <span className="font-mono hidden sm:inline">Ctrl+Shift+K</span>
          </div>
        </form>
      </aside>
    </div>
  )
}
