import { useState, useEffect, useMemo } from 'react'
import {
  deleteResource,
  getTopicById,
  getTopics,
  rebuildTopics,
  synthesizeTopic,
} from '../services/resourceService'
import { dummyResources, dummyTopics } from '../data/dummyData'
import { useResources } from '../hooks/useResources'
import { useSocket } from '../hooks/useSocket'
import ResourceDetailModal from '../components/ResourceDetailModal'

const DOMAIN_DOT_COLORS = [
  '#7F77DD',
  '#5DCAA5',
  '#EF9F27',
  '#D4537E',
  '#38BDF8',
  '#A78BFA',
]

const groupTopicsByParent = (topics = []) => {
  const map = new Map()
  for (const topic of topics) {
    const parent = topic.parentTopic || 'General Knowledge'
    if (!map.has(parent)) {
      map.set(parent, {
        parentTopic: parent,
        topics: [],
        resourceSet: new Set(),
      })
    }
    const entry = map.get(parent)
    entry.topics.push(topic)
    for (const rid of topic.resourceIds || []) {
      entry.resourceSet.add(String(rid))
    }
  }

  return Array.from(map.values())
    .map((g) => ({
      parentTopic: g.parentTopic,
      sourceCount: g.resourceSet.size,
      topics: [...g.topics].sort(
        (a, b) => (b.resourceCount || 0) - (a.resourceCount || 0)
      ),
    }))
    .sort(
      (a, b) =>
        b.sourceCount - a.sourceCount || a.parentTopic.localeCompare(b.parentTopic)
    )
}

const buildLocalGraphEdges = (topics = []) => {
  const edges = []
  for (let i = 0; i < topics.length; i += 1) {
    const a = topics[i]
    const resA = new Set((a.resourceIds || []).map(String))
    const entA = new Set((a.keyEntities || []).map((e) => e.toLowerCase()))

    for (let j = i + 1; j < topics.length; j += 1) {
      const b = topics[j]
      let sharedResources = 0
      for (const id of b.resourceIds || []) {
        if (resA.has(String(id))) sharedResources += 1
      }
      let sharedEntities = 0
      for (const ent of b.keyEntities || []) {
        if (entA.has(ent.toLowerCase())) sharedEntities += 1
      }
      if (sharedResources > 0 || sharedEntities > 0) {
        edges.push({
          fromTopicId: String(a._id),
          toTopicId: String(b._id),
          fromTitle: a.title,
          toTitle: b.title,
          sharedResources,
          sharedEntities,
          weight: sharedResources * 3 + sharedEntities * 2,
        })
      }
    }
  }
  return edges.sort((x, y) => y.weight - x.weight).slice(0, 20)
}

const GRAPH_WIDTH = 380
const GRAPH_HEIGHT = 320

const truncateGraphLabel = (label = '', maxLen = 17) => {
  const clean = String(label || '').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

const computeGraphLayout = (topics = [], edges = [], domainColorMap = new Map()) => {
  const count = topics.length
  if (count === 0) return { nodes: [], domainLinks: [] }

  // Order topics by domain so related clusters initialize near each other
  const ordered = [...topics].sort((a, b) => {
    const domA = a.parentTopic || 'General Knowledge'
    const domB = b.parentTopic || 'General Knowledge'
    return (
      domA.localeCompare(domB) ||
      (b.resourceCount || 0) - (a.resourceCount || 0) ||
      (a.title || '').localeCompare(b.title || '')
    )
  })

  const cx = GRAPH_WIDTH / 2
  const cy = GRAPH_HEIGHT / 2 - 8
  const padX = 52
  const padTop = 36
  const padBottom = 46

  const nodes = ordered.map((topic, idx) => {
    const resCount = Number(topic.resourceCount) || 1
    const r = Math.min(20, Math.max(11, 10 + Math.sqrt(resCount) * 3))
    const domain = topic.parentTopic || 'General Knowledge'
    const color =
      domainColorMap.get(domain) ||
      DOMAIN_DOT_COLORS[idx % DOMAIN_DOT_COLORS.length]

    let x = cx
    let y = cy
    if (count === 2) {
      x = idx === 0 ? GRAPH_WIDTH * 0.3 : GRAPH_WIDTH * 0.7
    } else if (count >= 3) {
      const angle = (idx / count) * Math.PI * 2 - Math.PI / 2
      const ringScale = count > 8 && idx % 2 === 1 ? 0.64 : 1
      const rx = GRAPH_WIDTH * 0.34 * ringScale
      const ry = GRAPH_HEIGHT * 0.32 * ringScale
      x = cx + Math.cos(angle) * rx
      y = cy + Math.sin(angle) * ry
    }

    return {
      id: String(topic._id),
      topic,
      domain,
      color,
      r,
      x,
      y,
      vx: 0,
      vy: 0,
    }
  })

  if (count >= 3) {
    const nodeById = new Map(nodes.map((n) => [n.id, n]))
    const iterations = 60

    for (let step = 0; step < iterations; step += 1) {
      const cooling = 1 - step / iterations

      // Pairwise repulsion with collision clearance for labels
      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = nodes[i]
          const b = nodes[j]
          let dx = b.x - a.x
          let dy = b.y - a.y
          let dist = Math.hypot(dx, dy)
          if (dist < 0.1) {
            dx = 1
            dy = 0.5
            dist = Math.hypot(dx, dy)
          }

          const minDist = a.r + b.r + 36
          const repulse = dist < minDist ? (minDist - dist) * 0.35 : 950 / (dist * dist)
          const fx = (dx / dist) * repulse
          const fy = (dy / dist) * repulse

          a.vx -= fx
          a.vy -= fy
          b.vx += fx
          b.vy += fy
        }
      }

      // Spring attraction along cross-topic bridge edges
      for (const edge of edges) {
        const a = nodeById.get(edge.fromTopicId)
        const b = nodeById.get(edge.toTopicId)
        if (!a || !b) continue
        const dx = b.x - a.x
        const dy = b.y - a.y
        const dist = Math.hypot(dx, dy) || 1
        const target = Math.max(76, 118 - Math.min(28, (edge.weight || 2) * 3))
        const spring = (dist - target) * 0.045
        const fx = (dx / dist) * spring
        const fy = (dy / dist) * spring
        a.vx += fx
        a.vy += fy
        b.vx -= fx
        b.vy -= fy
      }

      // Gentle pull toward canvas center so clusters stay framed
      for (const n of nodes) {
        n.vx += (cx - n.x) * 0.018
        n.vy += (cy - n.y) * 0.018
      }

      // Integrate velocity with damping & boundary clamping
      for (const n of nodes) {
        n.x += n.vx * (0.45 + 0.35 * cooling)
        n.y += n.vy * (0.45 + 0.35 * cooling)
        n.vx *= 0.55
        n.vy *= 0.55
        n.x = Math.max(padX, Math.min(GRAPH_WIDTH - padX, n.x))
        n.y = Math.max(padTop, Math.min(GRAPH_HEIGHT - padBottom, n.y))
      }
    }
  }

  // Subtle dashed grouping chains for topics sharing the same parent domain (when not already bridged)
  const bridgeKeys = new Set(
    edges.map((e) =>
      e.fromTopicId < e.toTopicId
        ? `${e.fromTopicId}::${e.toTopicId}`
        : `${e.toTopicId}::${e.fromTopicId}`
    )
  )
  const domainLinks = []
  const byDomain = new Map()
  for (const n of nodes) {
    if (!byDomain.has(n.domain)) byDomain.set(n.domain, [])
    byDomain.get(n.domain).push(n)
  }
  for (const groupNodes of byDomain.values()) {
    for (let i = 0; i < groupNodes.length - 1; i += 1) {
      const a = groupNodes[i]
      const b = groupNodes[i + 1]
      const key = a.id < b.id ? `${a.id}::${b.id}` : `${b.id}::${a.id}`
      if (!bridgeKeys.has(key)) {
        domainLinks.push({ id: `dom-${key}`, from: a, to: b, color: a.color })
      }
    }
  }

  return { nodes, domainLinks }
}

function TopicGraphCanvas({
  topics,
  edges,
  domainColorMap,
  activeTopicId,
  onSelectTopic,
  onSelectTopicId,
}) {
  const [hoveredNodeId, setHoveredNodeId] = useState(null)
  const [hoveredEdgeKey, setHoveredEdgeKey] = useState(null)

  const { nodes, domainLinks } = useMemo(
    () => computeGraphLayout(topics, edges, domainColorMap),
    [topics, edges, domainColorMap]
  )

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])

  const connectedToHovered = useMemo(() => {
    if (!hoveredNodeId) return null
    const set = new Set([hoveredNodeId])
    for (const edge of edges) {
      if (edge.fromTopicId === hoveredNodeId) set.add(edge.toTopicId)
      if (edge.toTopicId === hoveredNodeId) set.add(edge.fromTopicId)
    }
    return set
  }, [edges, hoveredNodeId])

  const hoveredNode = hoveredNodeId ? nodeById.get(hoveredNodeId) : null
  const activeNode = activeTopicId ? nodeById.get(activeTopicId) : null
  const hoveredEdge = hoveredEdgeKey
    ? edges.find((e) => `${e.fromTopicId}-${e.toTopicId}` === hoveredEdgeKey)
    : null

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-[#111117] border border-[#232332] overflow-hidden">
        {/* Canvas header */}
        <div className="px-3 py-2 border-b border-[#1d1d29] flex items-center justify-between gap-2 bg-[#14141c]">
          <span className="text-[10px] uppercase tracking-widest text-[#787887]">
            Interactive Topic Graph
          </span>
          <span className="text-[10px] font-mono text-[#8E8E9E] tabular-nums">
            {nodes.length} {nodes.length === 1 ? 'node' : 'nodes'} · {edges.length}{' '}
            {edges.length === 1 ? 'bridge' : 'bridges'}
          </span>
        </div>

        {/* SVG Node-and-Edge Canvas */}
        <svg
          viewBox={`0 0 ${GRAPH_WIDTH} ${GRAPH_HEIGHT}`}
          className="w-full h-[300px] sm:h-[320px] select-none block"
          role="img"
          aria-label="Interactive knowledge graph of topic nodes and cross-topic bridges"
        >
          <defs>
            <pattern
              id="topic-graph-dots"
              width="20"
              height="20"
              patternUnits="userSpaceOnUse"
            >
              <circle cx="2" cy="2" r="0.8" fill="#232334" />
            </pattern>
            <filter id="topic-node-glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <rect width={GRAPH_WIDTH} height={GRAPH_HEIGHT} fill="url(#topic-graph-dots)" />

          {/* Subtle same-domain dashed links */}
          <g aria-hidden="true">
            {domainLinks.map((link) => (
              <line
                key={link.id}
                x1={link.from.x}
                y1={link.from.y}
                x2={link.to.x}
                y2={link.to.y}
                stroke={link.color}
                strokeOpacity={hoveredNodeId ? 0.08 : 0.18}
                strokeWidth="1"
                strokeDasharray="2 4"
              />
            ))}
          </g>

          {/* Cross-topic bridge edges */}
          <g>
            {edges.map((edge) => {
              const from = nodeById.get(edge.fromTopicId)
              const to = nodeById.get(edge.toTopicId)
              if (!from || !to) return null

              const edgeKey = `${edge.fromTopicId}-${edge.toTopicId}`
              const isEdgeHovered = hoveredEdgeKey === edgeKey
              const isConnectedToActive =
                edge.fromTopicId === activeTopicId || edge.toTopicId === activeTopicId
              const isConnectedToHovered =
                hoveredNodeId &&
                (edge.fromTopicId === hoveredNodeId || edge.toTopicId === hoveredNodeId)
              const isDimmed = Boolean(hoveredNodeId && !isConnectedToHovered)
              const isHighlighted = isEdgeHovered || isConnectedToHovered || isConnectedToActive
              const strokeWidth = Math.min(3.5, 1.3 + (edge.weight || 2) * 0.22)

              return (
                <g
                  key={edgeKey}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredEdgeKey(edgeKey)}
                  onMouseLeave={() => setHoveredEdgeKey(null)}
                  onClick={() => {
                    const targetId =
                      edge.fromTopicId === activeTopicId
                        ? edge.toTopicId
                        : edge.fromTopicId
                    onSelectTopicId(targetId)
                  }}
                >
                  <title>
                    {`${edge.fromTitle} ↔ ${edge.toTitle} (${
                      edge.sharedResources > 0
                        ? `${edge.sharedResources} shared ${edge.sharedResources === 1 ? 'source' : 'sources'}`
                        : `${edge.sharedEntities} shared ${edge.sharedEntities === 1 ? 'entity' : 'entities'}`
                    })`}
                  </title>
                  {/* Generous invisible hit area for effortless hover/click */}
                  <line
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke="transparent"
                    strokeWidth="12"
                  />
                  <line
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke={isHighlighted ? '#9d93ff' : '#4a4572'}
                    strokeOpacity={isDimmed ? 0.16 : isHighlighted ? 0.92 : 0.55}
                    strokeWidth={isEdgeHovered ? strokeWidth + 0.8 : strokeWidth}
                    strokeLinecap="round"
                    className="transition-all duration-150"
                  />
                </g>
              )
            })}
          </g>

          {/* Interactive Topic Nodes */}
          <g>
            {nodes.map((node) => {
              const isSelected = node.id === activeTopicId
              const isHovered = node.id === hoveredNodeId
              const isDimmed = Boolean(
                connectedToHovered && !connectedToHovered.has(node.id)
              )
              const sourceCount = node.topic.resourceCount || 0

              return (
                <g
                  key={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${node.topic.title}, ${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'}`}
                  aria-pressed={isSelected}
                  onClick={() => onSelectTopic(node.topic)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelectTopic(node.topic)
                    }
                  }}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId(null)}
                  onFocus={() => setHoveredNodeId(node.id)}
                  onBlur={() => setHoveredNodeId(null)}
                  style={{ opacity: isDimmed ? 0.3 : 1 }}
                  className="cursor-pointer outline-none transition-opacity duration-150"
                >
                  <title>
                    {`${node.topic.title} • ${node.domain} (${sourceCount} ${sourceCount === 1 ? 'source' : 'sources'})`}
                  </title>

                  {/* Selected / hovered outer halo */}
                  {(isSelected || isHovered) && (
                    <circle
                      r={node.r + (isSelected ? 6 : 4)}
                      fill={node.color}
                      fillOpacity={isSelected ? 0.18 : 0.12}
                      stroke={node.color}
                      strokeOpacity={isSelected ? 0.75 : 0.45}
                      strokeWidth="1.2"
                      filter={isSelected ? 'url(#topic-node-glow)' : undefined}
                    />
                  )}

                  {/* Main topic circle */}
                  <circle
                    r={node.r}
                    fill={isSelected ? '#241f3f' : isHovered ? '#1d1b30' : '#161621'}
                    stroke={node.color}
                    strokeWidth={isSelected ? 2.4 : isHovered ? 2 : 1.5}
                  />

                  {/* Source count centered inside circle */}
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={isSelected || isHovered ? '#ffffff' : '#d2d2e4'}
                    fontSize="10"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    fontWeight={isSelected ? '600' : '500'}
                    pointerEvents="none"
                  >
                    {sourceCount}
                  </text>

                  {/* Topic title label below node with dark stroke halo for crisp legibility */}
                  <text
                    y={node.r + 13}
                    textAnchor="middle"
                    fill={isSelected ? '#ffffff' : isHovered ? '#e8e6ff' : '#a8a8be'}
                    fontSize={isSelected ? '10.5' : '9.5'}
                    fontWeight={isSelected ? '600' : '500'}
                    stroke="#111117"
                    strokeWidth="3.5"
                    paintOrder="stroke"
                    pointerEvents="none"
                  >
                    {truncateGraphLabel(node.topic.title)}
                  </text>
                </g>
              )
            })}
          </g>
        </svg>

        {/* Live Inspector Footer */}
        <div className="px-3 py-2 border-t border-[#1d1d29] bg-[#14141c] flex items-center justify-between gap-2 min-h-[34px]">
          {hoveredEdge ? (
            <>
              <span className="text-[11px] text-[#d8d5f5] truncate">
                {hoveredEdge.fromTitle}{' '}
                <span className="text-[#8e83f0]">↔</span> {hoveredEdge.toTitle}
              </span>
              <span className="text-[10px] font-mono text-[#a39ae8] shrink-0 tabular-nums">
                {hoveredEdge.sharedResources > 0
                  ? `${hoveredEdge.sharedResources} shared`
                  : `${hoveredEdge.sharedEntities} entities`}
              </span>
            </>
          ) : hoveredNode || activeNode ? (
            <>
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: (hoveredNode || activeNode).color }}
                />
                <span className="text-[11px] text-[#e2e2ee] font-medium truncate">
                  {(hoveredNode || activeNode).topic.title}
                </span>
              </span>
              <span className="text-[10px] text-[#7c7c92] truncate shrink-0">
                {(hoveredNode || activeNode).domain}
              </span>
            </>
          ) : (
            <span className="text-[11px] text-[#6d6d7e]">
              Click any node to read its Living Concept Note
            </span>
          )}
        </div>
      </div>

      {/* Compact Cross-Topic Bridges quick-jump list */}
      {edges.length > 0 ? (
        <div className="rounded-lg bg-[#16161e] border border-[#22222e] p-3 space-y-2">
          <p className="text-[10px] uppercase tracking-widest text-[#787887]">
            Cross-Topic Bridges
          </p>
          <div className="space-y-1.5">
            {edges.slice(0, 6).map((edge) => (
              <button
                key={`${edge.fromTopicId}-${edge.toTopicId}`}
                type="button"
                onClick={() => {
                  const targetId =
                    edge.fromTopicId === activeTopicId
                      ? edge.toTopicId
                      : edge.fromTopicId
                  onSelectTopicId(targetId)
                }}
                onMouseEnter={() => setHoveredEdgeKey(`${edge.fromTopicId}-${edge.toTopicId}`)}
                onMouseLeave={() => setHoveredEdgeKey(null)}
                className="w-full text-left px-2.5 py-1.5 rounded-md bg-[#121218] border border-[#22222c] hover:border-[#6956E3]/50 flex items-center justify-between gap-2 transition-colors"
              >
                <span className="text-[11px] text-[#d4d4e0] truncate">
                  {edge.fromTitle} <span className="text-[#6956E3]">↔</span>{' '}
                  {edge.toTitle}
                </span>
                <span className="text-[10px] font-mono text-[#9d96e8] shrink-0 tabular-nums">
                  {edge.sharedResources > 0
                    ? `${edge.sharedResources} shared`
                    : `${edge.sharedEntities} entities`}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-[#666] px-1">
          Cross-topic bridges connect automatically as topics share key entities or multi-domain sources.
        </p>
      )}
    </div>
  )
}

const shortenCitationLabel = (citation, resourceDoc) => {
  const creator =
    resourceDoc?.channel ||
    citation?.channel ||
    resourceDoc?.siteName ||
    citation?.siteName ||
    ''
  const title = resourceDoc?.title || citation?.title || 'Source'
  if (creator) {
    return creator.length > 22 ? `${creator.slice(0, 22)}…` : creator
  }
  return title.length > 26 ? `${title.slice(0, 26)}…` : title
}

export default function Topics({
  activeNav = 'topics',
  searchQuery = '',
  refreshKey = 0,
  onEntityClick,
  onTopicClick,
  onReadOnlyAction,
}) {
  const { allResources, refresh } = useResources()
  const [topics, setTopics] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedTopicId, setSelectedTopicId] = useState(null)
  const [topicDetailCache, setTopicDetailCache] = useState({})
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [collapsedDomains, setCollapsedDomains] = useState({})
  const [leftTab, setLeftTab] = useState('tree')
  const [synthesizing, setSynthesizing] = useState(false)
  const [rebuilding, setRebuilding] = useState(false)
  const [selectedResource, setSelectedResource] = useState(null)

  const isGuest = !localStorage.getItem('token')

  useEffect(() => {
    let cancelled = false

    const loadTopics = async () => {
      if (!localStorage.getItem('token')) {
        if (!cancelled) {
          setTopics(dummyTopics)
          setLoading(false)
        }
        return
      }

      try {
        setLoading(true)
        setError('')
        const res = await getTopics()
        if (!cancelled) {
          setTopics(res.data?.data || [])
        }
      } catch {
        if (!cancelled) {
          setError('Failed to load Topic Tree')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    loadTopics()
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  // Resolve requested topic from activeNav ("topic:<titleOrSlug>") or user click
  const navRequestedRef =
    typeof activeNav === 'string' && activeNav.startsWith('topic:')
      ? activeNav.slice('topic:'.length).trim().toLowerCase()
      : ''

  const filteredTopics = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return topics
    return topics.filter((t) => {
      const corpus = [
        t.title,
        t.parentTopic,
        t.overview,
        ...(t.keyEntities || []),
        ...((t.sections || []).map((s) => `${s.heading} ${s.body}`)),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return corpus.includes(q)
    })
  }, [topics, searchQuery])

  const navMatchedTopic = navRequestedRef
    ? topics.find(
        (t) =>
          String(t._id).toLowerCase() === navRequestedRef ||
          (t.slug || '').toLowerCase() === navRequestedRef ||
          (t.title || '').toLowerCase() === navRequestedRef
      )
    : null

  const activeTopic =
    (selectedTopicId &&
      filteredTopics.find((t) => String(t._id) === String(selectedTopicId))) ||
    (navMatchedTopic &&
      filteredTopics.find((t) => String(t._id) === String(navMatchedTopic._id))) ||
    filteredTopics[0] ||
    null

  const activeTopicId = activeTopic?._id ? String(activeTopic._id) : ''

  // Fetch hydrated sources when activeTopic changes or finishes synthesis
  useEffect(() => {
    if (!activeTopicId || isGuest) return
    let cancelled = false

    const loadDetail = async () => {
      try {
        setLoadingDetail(true)
        const res = await getTopicById(activeTopicId)
        const detail = res.data?.data
        if (!cancelled && detail?._id) {
          setTopicDetailCache((prev) => ({
            ...prev,
            [String(detail._id)]: detail,
          }))
        }
      } catch {
        // silent fallback to list-level topic fields
      } finally {
        if (!cancelled) {
          setLoadingDetail(false)
        }
      }
    }

    loadDetail()
    return () => {
      cancelled = true
    }
  }, [activeTopicId, activeTopic?.lastSynthesizedAt, activeTopic?.synthesisStatus, isGuest])

  useSocket(
    null,
    (deletedResourceId) => {
      setSelectedResource((curr) =>
        curr?._id === deletedResourceId ? null : curr
      )
      refresh()
    },
    (updatedResource) => {
      setSelectedResource((curr) =>
        curr?._id === updatedResource._id ? updatedResource : curr
      )
    },
    (updatedTopic) => {
      if (!updatedTopic?._id) return
      setTopics((prev) => {
        const exists = prev.some((t) => String(t._id) === String(updatedTopic._id))
        if (!exists) return [updatedTopic, ...prev]
        return prev.map((t) =>
          String(t._id) === String(updatedTopic._id) ? updatedTopic : t
        )
      })
      refresh()
    },
    (deletedTopicId) => {
      setTopics((prev) => prev.filter((t) => String(t._id) !== String(deletedTopicId)))
      setSelectedTopicId((curr) =>
        String(curr) === String(deletedTopicId) ? null : curr
      )
      refresh()
    }
  )

  const handleToggleDomain = (domain) => {
    setCollapsedDomains((prev) => ({
      ...prev,
      [domain]: !prev[domain],
    }))
  }

  const handleSelectTopic = (topic) => {
    if (!topic?._id) return
    setSelectedTopicId(String(topic._id))
  }

  const handleRefreshSynthesis = async () => {
    if (isGuest) {
      onReadOnlyAction?.()
      return
    }
    if (!activeTopic?._id || synthesizing) return
    try {
      setSynthesizing(true)
      const res = await synthesizeTopic(activeTopic._id)
      const next = res.data?.data
      if (next?._id) {
        setTopics((prev) =>
          prev.map((t) => (String(t._id) === String(next._id) ? next : t))
        )
      }
    } catch (err) {
      console.error('Topic synthesis trigger failed:', err)
    } finally {
      setSynthesizing(false)
    }
  }

  const handleRebuildTree = async (force = false) => {
    if (isGuest) {
      onReadOnlyAction?.()
      return
    }
    if (rebuilding) return
    try {
      setRebuilding(true)
      await rebuildTopics({ force, limit: 80 })
      const res = await getTopics()
      setTopics(res.data?.data || [])
      refresh()
    } catch (err) {
      console.error('Rebuild Topic Tree failed:', err)
    } finally {
      setRebuilding(false)
    }
  }

  const handleDeleteResource = async (id) => {
    if (isGuest) {
      onReadOnlyAction?.()
      return
    }
    try {
      await deleteResource(id)
      setSelectedResource((curr) => (curr?._id === id ? null : curr))
      refresh()
    } catch (err) {
      console.error('Delete resource failed:', err)
    }
  }

  const handleResourceUpdated = (updated) => {
    if (!updated?._id) return
    setSelectedResource((curr) => (curr?._id === updated._id ? updated : curr))
    refresh()
  }

  const domainGroups = useMemo(() => groupTopicsByParent(filteredTopics), [filteredTopics])
  const domainColorMap = useMemo(() => {
    const map = new Map()
    domainGroups.forEach((group, idx) => {
      map.set(group.parentTopic, DOMAIN_DOT_COLORS[idx % DOMAIN_DOT_COLORS.length])
    })
    return map
  }, [domainGroups])
  const graphEdges = useMemo(() => buildLocalGraphEdges(filteredTopics), [filteredTopics])

  const uniqueClusteredIds = new Set()
  for (const t of topics) {
    for (const rid of t.resourceIds || []) {
      uniqueClusteredIds.add(String(rid))
    }
  }

  const pendingTopicsCount = topics.filter(
    (t) => t.synthesisStatus === 'pending'
  ).length

  // Resolve hydrated sources for the active Living Concept Note
  const cachedDetail = activeTopicId ? topicDetailCache[activeTopicId] : null
  const displayTopic = cachedDetail || activeTopic

  const sourceByIndex = new Map()
  const compiledSources = []

  if (displayTopic) {
    if (isGuest) {
      for (const cit of displayTopic.citations || []) {
        const doc = dummyResources.find(
          (r) => String(r._id) === String(cit.resourceId)
        )
        if (doc) {
          sourceByIndex.set(cit.index, { citation: cit, resource: doc })
          compiledSources.push({ index: cit.index, resource: doc })
        }
      }
    } else if (Array.isArray(cachedDetail?.sources) && cachedDetail.sources.length > 0) {
      for (const entry of cachedDetail.sources) {
        const cit = (displayTopic.citations || []).find(
          (c) => c.index === entry.index
        )
        sourceByIndex.set(entry.index, {
          citation: cit || { index: entry.index, title: entry.resource?.title },
          resource: entry.resource,
        })
        compiledSources.push(entry)
      }
    } else {
      for (const cit of displayTopic.citations || []) {
        const fallbackDoc = allResources.find(
          (r) => String(r._id) === String(cit.resourceId)
        )
        sourceByIndex.set(cit.index, { citation: cit, resource: fallbackDoc || null })
        if (fallbackDoc) {
          compiledSources.push({ index: cit.index, resource: fallbackDoc })
        }
      }
    }
  }

  const renderSectionBodyWithCitations = (bodyText = '') => {
    const parts = String(bodyText || '').split(/(\[\d+\])/g)
    return parts.map((segment, idx) => {
      const match = segment.match(/^\[(\d+)\]$/)
      if (!match) {
        return <span key={idx}>{segment}</span>
      }
      const citeIndex = Number(match[1])
      const resolved = sourceByIndex.get(citeIndex)
      if (!resolved) {
        return (
          <span
            key={idx}
            className="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded bg-[#1E1B2E] text-[#B4A9FF] text-[10px] font-mono tabular-nums"
          >
            [{citeIndex}]
          </span>
        )
      }

      const shortLabel = shortenCitationLabel(resolved.citation, resolved.resource)
      return (
        <button
          key={idx}
          type="button"
          onClick={() => {
            if (resolved.resource) {
              setSelectedResource(resolved.resource)
            }
          }}
          disabled={!resolved.resource}
          title={resolved.resource?.title || resolved.citation?.title || `Source ${citeIndex}`}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 mx-1 rounded bg-[#1E1B2E] border border-[#6956E3]/40 text-[#B4A9FF] hover:bg-[#6956E3]/25 hover:text-white text-[10px] font-mono tabular-nums transition-colors align-baseline disabled:opacity-60"
        >
          [{citeIndex}] {shortLabel}
        </button>
      )
    })
  }

  if (loading) {
    return (
      <div className="flex-1 p-6">
        <p className="text-[#555] text-sm">Loading Topic Tree…</p>
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="grid grid-cols-1 lg:grid-cols-12 min-h-full">
        {/* Left Column: Knowledge Clusters Tree & Graph */}
        <section
          aria-label="Topic tree"
          className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-[#222] bg-[#121216] p-4 sm:p-5 flex flex-col gap-4"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#ededf2]">
                Knowledge Clusters
              </h2>
              <p className="text-[11px] text-[#787887] tabular-nums mt-0.5">
                {uniqueClusteredIds.size}{' '}
                {uniqueClusteredIds.size === 1 ? 'resource' : 'resources'} grouped across{' '}
                {topics.length} {topics.length === 1 ? 'topic' : 'topics'}
              </p>
            </div>

            {pendingTopicsCount > 0 ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1E1B2E] border border-[#6956E3]/40 text-[10px] font-mono text-[#B4A9FF] tabular-nums">
                <i className="ti ti-loader-2 animate-spin text-[11px]" />
                Synthesizing ({pendingTopicsCount})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#191922] border border-[#262632] text-[10px] font-mono text-[#8E8E9E]">
                Auto-synced
              </span>
            )}
          </div>

          {/* Tree / Graph Toggle + Sync Controls */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex rounded-md bg-[#181820] border border-[#262632] p-0.5">
              <button
                type="button"
                onClick={() => setLeftTab('tree')}
                className={`px-2.5 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                  leftTab === 'tree'
                    ? 'bg-[#26243b] text-[#c7c1ff]'
                    : 'text-[#787887] hover:text-[#ccc]'
                }`}
              >
                <i className="ti ti-sitemap text-xs" />
                Tree
              </button>
              <button
                type="button"
                onClick={() => setLeftTab('graph')}
                className={`px-2.5 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                  leftTab === 'graph'
                    ? 'bg-[#26243b] text-[#c7c1ff]'
                    : 'text-[#787887] hover:text-[#ccc]'
                }`}
              >
                <i className="ti ti-topology-star-3 text-xs" />
                Graph
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleRebuildTree(false)}
              disabled={rebuilding}
              title={
                isGuest
                  ? 'Read-only demo mode — Owner login required'
                  : 'Cluster any ungrouped resources and refresh stale concept notes'
              }
              className="px-2.5 py-1 rounded-md bg-[#181820] border border-[#262632] hover:border-[#6956E3] text-[11px] text-[#a39de8] hover:text-white disabled:opacity-50 inline-flex items-center gap-1 transition-colors"
            >
              <i
                className={`ti ${
                  rebuilding ? 'ti-loader-2 animate-spin' : 'ti-refresh'
                } text-xs`}
              />
              Sync clusters
            </button>
          </div>

          {error && <p className="text-xs text-red-400">{error}</p>}

          {filteredTopics.length === 0 ? (
            <div className="rounded-lg bg-[#16161d] border border-[#22222c] p-5 text-center space-y-2.5">
              <i className="ti ti-sitemap text-3xl text-[#343446]" />
              <p className="text-xs text-[#999]">
                {searchQuery
                  ? `No topics matching "${searchQuery}"`
                  : 'No synthesized topics yet'}
              </p>
              <p className="text-[11px] text-[#666]">
                {searchQuery
                  ? 'Clear your search filter to browse all knowledge clusters.'
                  : allResources.length > 0
                    ? 'Click Sync clusters to group your saved resources into Living Concept Notes.'
                    : 'Save videos, articles, or notes — Second Brain automatically organizes them into Living Concept Notes.'}
              </p>
              {!isGuest && !searchQuery && allResources.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleRebuildTree(true)}
                  disabled={rebuilding}
                  className="px-3 py-1.5 rounded-md bg-[#7F77DD] hover:bg-[#6e66cc] text-xs text-white font-medium inline-flex items-center gap-1.5"
                >
                  <i
                    className={`ti ${
                      rebuilding ? 'ti-loader-2 animate-spin' : 'ti-sparkles'
                    } text-xs`}
                  />
                  Build Topic Tree now
                </button>
              )}
            </div>
          ) : leftTab === 'tree' ? (
            <div className="flex flex-col gap-2.5">
              {domainGroups.map((group, groupIdx) => {
                const isCollapsed = Boolean(collapsedDomains[group.parentTopic])
                const dotColor = DOMAIN_DOT_COLORS[groupIdx % DOMAIN_DOT_COLORS.length]

                return (
                  <div
                    key={group.parentTopic}
                    className="bg-[#16161e] border border-[#22222e] rounded-lg p-3 flex flex-col gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => handleToggleDomain(group.parentTopic)}
                      className="flex items-center justify-between w-full text-left gap-2"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <i
                          className={`ti ${
                            isCollapsed ? 'ti-chevron-right' : 'ti-chevron-down'
                          } text-xs text-[#8E8E9E] shrink-0`}
                        />
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: dotColor }}
                        />
                        <span className="text-xs font-medium text-[#F4F4F7] truncate">
                          {group.parentTopic}
                        </span>
                      </span>
                      <span className="text-[10px] font-mono text-[#787887] tabular-nums shrink-0">
                        {group.sourceCount}{' '}
                        {group.sourceCount === 1 ? 'source' : 'sources'}
                      </span>
                    </button>

                    {!isCollapsed && (
                      <div className="pl-4 ml-2 border-l border-[#262634] flex flex-col gap-1">
                        {group.topics.map((topic) => {
                          const isSelected = String(topic._id) === activeTopicId
                          return (
                            <button
                              key={topic._id}
                              type="button"
                              onClick={() => handleSelectTopic(topic)}
                              className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left transition-colors ${
                                isSelected
                                  ? 'bg-[#1E1B2E] border border-[#6956E3]/40 text-[#B4A9FF]'
                                  : 'text-[#9a9ab0] hover:text-[#F4F4F7] hover:bg-[#1c1c26]'
                              }`}
                            >
                              <span className="text-xs truncate flex items-center gap-1.5">
                                {topic.synthesisStatus === 'pending' && (
                                  <i className="ti ti-loader-2 animate-spin text-[10px] text-[#B4A9FF]" />
                                )}
                                {topic.title}
                              </span>
                              <span className="text-[10px] font-mono tabular-nums shrink-0 opacity-80">
                                {topic.resourceCount || 0}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            /* Interactive SVG Knowledge Graph */
            <TopicGraphCanvas
              topics={filteredTopics}
              edges={graphEdges}
              domainColorMap={domainColorMap}
              activeTopicId={activeTopicId}
              onSelectTopic={handleSelectTopic}
              onSelectTopicId={setSelectedTopicId}
            />
          )}
        </section>

        {/* Right Column: Living Concept Note Reader */}
        <article
          aria-label="Living Concept Note"
          className="lg:col-span-8 p-5 sm:p-8 max-w-3xl flex flex-col gap-6"
        >
          {!displayTopic ? (
            <div className="flex flex-col items-center justify-center h-64 text-center gap-2">
              <i className="ti ti-book-2 text-4xl text-[#2a2a36]" />
              <p className="text-sm text-[#666]">
                Select a topic from Knowledge Clusters to read its Living Concept Note
              </p>
            </div>
          ) : (
            <>
              <header className="flex flex-col gap-3 border-b border-[#22222e] pb-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1E1B2E] border border-[#6956E3]/40 text-[#B4A9FF] text-[11px] font-medium tabular-nums">
                      <i className="ti ti-sparkles text-xs" />
                      Living Concept Note • Compiled from {displayTopic.resourceCount || 0}{' '}
                      {(displayTopic.resourceCount || 0) === 1 ? 'source' : 'sources'}
                    </span>

                    {displayTopic.parentTopic && (
                      <span className="text-[11px] px-2 py-0.5 rounded bg-[#181822] border border-[#262634] text-[#9a9ab0]">
                        {displayTopic.parentTopic}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {displayTopic.lastSynthesizedAt && (
                      <span className="text-[11px] font-mono text-[#787887] tabular-nums">
                        Updated {new Date(displayTopic.lastSynthesizedAt).toLocaleDateString()}
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={handleRefreshSynthesis}
                      disabled={
                        synthesizing || displayTopic.synthesisStatus === 'pending'
                      }
                      title={
                        isGuest
                          ? 'Read-only demo mode — Owner login required'
                          : 'Re-run Evaluator-Optimizer synthesis on linked sources'
                      }
                      className="px-2.5 py-1 rounded-md bg-[#181822] border border-[#282838] hover:border-[#6956E3] text-[11px] text-[#B4A9FF] hover:text-white disabled:opacity-50 inline-flex items-center gap-1 transition-colors"
                    >
                      <i
                        className={`ti ${
                          synthesizing || displayTopic.synthesisStatus === 'pending'
                            ? 'ti-loader-2 animate-spin'
                            : 'ti-refresh'
                        } text-xs`}
                      />
                      {displayTopic.synthesisStatus === 'pending'
                        ? 'Synthesizing…'
                        : 'Re-synthesize'}
                    </button>
                  </div>
                </div>

                <h1 className="text-xl sm:text-2xl font-semibold text-[#F4F4F7] leading-snug">
                  {displayTopic.title}
                </h1>

                {displayTopic.overview && (
                  <p className="text-xs sm:text-sm text-[#9e9eb2] leading-relaxed">
                    {displayTopic.overview}
                  </p>
                )}

                {Array.isArray(displayTopic.keyEntities) &&
                  displayTopic.keyEntities.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {displayTopic.keyEntities.map((entity) => (
                        <button
                          key={entity}
                          type="button"
                          onClick={() => onEntityClick?.(entity)}
                          title={`Search all resources for "${entity}"`}
                          className="text-[10px] px-2 py-0.5 rounded-md bg-[#191924] border border-[#28283a] text-[#b4aef2] hover:border-[#7F77DD] hover:text-white transition-colors"
                        >
                          {entity}
                        </button>
                      ))}
                    </div>
                  )}
              </header>

              {/* Synthesized Thematic Sections */}
              {displayTopic.synthesisStatus === 'pending' &&
              (!displayTopic.sections || displayTopic.sections.length === 0) ? (
                <div className="space-y-4 py-2">
                  <div className="h-5 w-1/2 rounded bg-[#1c1c26] animate-pulse" />
                  <div className="h-16 w-full rounded bg-[#181820] animate-pulse" />
                  <div className="h-5 w-2/5 rounded bg-[#1c1c26] animate-pulse" />
                  <div className="h-16 w-full rounded bg-[#181820] animate-pulse" />
                  <p className="text-xs text-[#787887]">
                    Evaluator-Optimizer is synthesizing key insights and source citations…
                  </p>
                </div>
              ) : Array.isArray(displayTopic.sections) &&
                displayTopic.sections.length > 0 ? (
                <div className="space-y-5">
                  {displayTopic.sections.map((section, idx) => (
                    <section key={idx} className="space-y-2">
                      <h2 className="text-sm sm:text-base font-semibold text-[#F4F4F7]">
                        {idx + 1}. {section.heading}
                      </h2>
                      <p className="text-xs sm:text-sm text-[#d8d8e4] leading-relaxed">
                        {renderSectionBodyWithCitations(section.body)}
                      </p>
                    </section>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg bg-[#16161e] border border-[#242432] p-4 text-xs text-[#888]">
                  No synthesized sections yet. Click Re-synthesize to compile a Living Concept Note from the linked sources.
                </div>
              )}

              {/* Evaluator Status Note (when available) */}
              {displayTopic.lastEvaluatorReasoning && (
                <div className="rounded-lg bg-[#14141d] border border-[#222232] px-3.5 py-2.5 flex items-start gap-2 text-[11px] text-[#8E8E9E]">
                  <i className="ti ti-circle-check text-[#5DCAA5] text-xs mt-0.5 shrink-0" />
                  <span>
                    <strong className="text-[#c6c6d8] font-medium">
                      Evaluator status ({displayTopic.lastEvaluatorDecision || 'ready'}):
                    </strong>{' '}
                    {displayTopic.lastEvaluatorReasoning}
                  </span>
                </div>
              )}

              {/* Grounded Compiled Sources Strip */}
              <footer className="bg-[#121218] border border-[#22222e] rounded-xl p-4 space-y-3 mt-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#ededf2]">
                    Compiled Sources
                  </span>
                  {loadingDetail && (
                    <span className="text-[10px] text-[#787887] inline-flex items-center gap-1">
                      <i className="ti ti-loader-2 animate-spin text-[11px]" />
                      Syncing sources…
                    </span>
                  )}
                </div>

                {compiledSources.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {compiledSources.map(({ index, resource: src }) => {
                      const srcThumb =
                        src.type === 'video' ? src.thumbnail : src.previewImage || ''
                      return (
                        <button
                          key={src._id}
                          type="button"
                          onClick={() => setSelectedResource(src)}
                          className="text-left flex items-center justify-between gap-2.5 p-2.5 rounded-lg bg-[#191923] border border-[#262636] hover:border-[#6956E3]/60 hover:bg-[#1f1f2c] transition-colors group"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {srcThumb && (
                              <img
                                src={srcThumb}
                                alt={src.title}
                                className="w-8 h-8 rounded object-cover border border-[#262632] shrink-0"
                              />
                            )}
                            <span className="text-xs text-[#e4e4ef] group-hover:text-[#B4A9FF] truncate font-medium">
                              <span className="font-mono text-[#9d96e8] mr-1 tabular-nums">
                                [{index}]
                              </span>
                              {src.title}
                            </span>
                          </div>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-medium capitalize shrink-0
                              ${src.type === 'video' && src.platform === 'instagram' ? 'bg-[#1a0d1e] text-[#D4537E]' : ''}
                              ${src.type === 'video' && src.platform !== 'instagram' ? 'bg-[#0d2010] text-[#5DCAA5]' : ''}
                              ${src.type === 'link' ? 'bg-[#0d0d24] text-[#9990e0]' : ''}
                              ${src.type === 'note' ? 'bg-[#1a1209] text-[#EF9F27]' : ''}
                              ${src.type === 'other' ? 'bg-[#222] text-[#888]' : ''}
                            `}
                          >
                            {src.type === 'video' ? src.platform || 'video' : src.type}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <p className="text-[11px] text-[#666]">
                    Linked source details will appear here once loaded.
                  </p>
                )}
              </footer>
            </>
          )}
        </article>
      </div>

      {selectedResource && (
        <ResourceDetailModal
          key={selectedResource._id}
          resource={selectedResource}
          allResources={isGuest ? dummyResources : allResources}
          onClose={() => setSelectedResource(null)}
          onDelete={handleDeleteResource}
          onUpdated={handleResourceUpdated}
          onEntityClick={onEntityClick}
          onTopicClick={onTopicClick}
          onSelectResource={(peer) => setSelectedResource(peer)}
          isReadOnly={isGuest}
          onReadOnlyAction={onReadOnlyAction}
        />
      )}
    </div>
  )
}
