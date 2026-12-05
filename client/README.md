# Second Brain — Web Client

React 19 + Vite 8 + Tailwind CSS v4 frontend for **Second Brain**, connected to the Express REST API and authenticated Socket.IO server.

## Environment Variables

Create `client/.env`:

```env
VITE_API_URL=http://localhost:5000/api
```

## Scripts

```bash
npm install      # Install dependencies
npm run dev      # Start Vite dev server (default: http://localhost:5173)
npm run lint     # Run ESLint across client/
npm run build    # Build production bundle into client/dist/
npm run preview  # Preview production build locally
```

## Key UI Modules

- `src/components/Layout.jsx` & `Sidebar.jsx` — Responsive dark layout, navigation (including **Topic Tree**), hybrid search bar, and keyboard shortcuts (`N`, `Ctrl+K`, `Esc`)
- `src/pages/Topics.jsx` — Collapsible **Topic Tree**, **Knowledge Graph** bridge explorer, and **Living Concept Note** reader with interactive `[1]`/`[2]` source citation chips, real media thumbnails, live Socket.IO `topic:updated` sync, and on-demand synthesis triggers
- `src/components/ResourceCard.jsx` — Resource cards with real-time AI ingestion & semantic indexing badges, semantic/hybrid match pills, 3-bullet TL;DR previews, clickable primary topic & key entity chips, Connected Ideas count, and inline retry actions
- `src/components/ResourceDetailModal.jsx` — Detailed view with real media preview, full 3-bullet AI summary, semantic chunk index status & re-index trigger, clickable topic & entity chips, note editor, collapsible transcript/article reader, and Connected Ideas cards
- `src/pages/Dashboard.jsx` & `src/pages/Digest.jsx` — Live Socket.IO library and weekly digest views with hybrid search mode indicators, semantic index sync controls, and cross-resource modal navigation
- `src/components/AddResourceModal.jsx` — Manual, Screenshot OCR, and Instagram Reel resource capture tabs
- `src/hooks/useSocket.js` — JWT-authenticated Socket.IO listener syncing live `resource:added`, `resource:updated`, `resource:deleted`, `topic:updated`, and `topic:deleted` events
