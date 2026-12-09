<div align="center">
  <h1>🧠 Second Brain</h1>
  <p><strong>AI-Powered Personal Knowledge Management &amp; GraphRAG System</strong></p>
  <p>
    <a href="https://second-brain-shreyansh.vercel.app">Live Demo</a> •
    <a href="#architecture">Architecture</a> •
    <a href="#screenshots">Screenshots</a> •
    <a href="#features">Features</a> •
    <a href="#getting-started">Getting Started</a> •
    <a href="#api-endpoints">API</a>
  </p>

  <img src="https://img.shields.io/badge/React-19-blue?style=flat-square&logo=react" alt="React 19" />
  <img src="https://img.shields.io/badge/Node.js-Express%204-green?style=flat-square&logo=node.js" alt="Node.js Express 4" />
  <img src="https://img.shields.io/badge/MongoDB-Atlas-green?style=flat-square&logo=mongodb" alt="MongoDB Atlas" />
  <img src="https://img.shields.io/badge/Socket.IO-Realtime-black?style=flat-square&logo=socket.io" alt="Socket.IO Realtime" />
  <img src="https://img.shields.io/badge/Gemini-768d%20Embeddings-4285F4?style=flat-square&logo=google" alt="Gemini Embeddings" />
  <img src="https://img.shields.io/badge/Telegram-Bot-26A5E4?style=flat-square&logo=telegram" alt="Telegram Bot" />

  <br/><br/>
  <img src="screenshots/dashboard.png" alt="Second Brain Dashboard with Hybrid Semantic Search" width="100%" />
</div>

---

## What is Second Brain?

Second Brain is a full-stack personal knowledge vault that turns scattered YouTube videos, articles, screenshots, and notes into a structured, semantically connected knowledge graph. Save content from the web dashboard or directly from Telegram — Second Brain automatically tags it, matches YouTube videos from screenshots, extracts transcripts/articles for an on-demand **3-bullet TL;DR summary** and **key entities**, indexes **vector embeddings** for **hybrid semantic + keyword search** and **Connected Ideas**, organizes your library into an interactive **SVG Topic Graph** & **Living Concept Notes**, and lets you query your entire vault with a **Phase 4 Agentic Multi-Hop RAG (`/ask` Copilot)** via slide-over drawer (`Ctrl+Shift+K`) or Telegram `/ask`. Unauthenticated visitors land directly in an interactive **Read-Only Demo Workspace** with zero backend LLM spend.

**Live:** https://second-brain-shreyansh.vercel.app

---

## Architecture

Saving any resource returns immediately while a non-blocking, three-stage AI pipeline runs in the background with bounded concurrency (`p-limit`), graceful fallbacks, and real-time JWT-authenticated Socket.IO + in-place Telegram updates — feeding an on-demand **Stage 4 Agentic Multi-Hop RAG Copilot (`POST /api/ask` & Telegram `/ask`)**:

```mermaid
flowchart LR
    subgraph Clients["Capture &amp; Exploration Clients"]
        WEB["Web Dashboard + Copilot Drawer<br/>(React 19 + Vite 8 + Tailwind v4<br/>Read-Only Demo Mode &amp; Ctrl+Shift+K)"]
        TG["Telegram Bot<br/>(Telegraf: URLs, Notes, OCR,<br/>/search, /topics, /ask)"]
    end

    subgraph Core["Backend Server (Node.js ESM + Express 4 + Socket.IO)"]
        API["REST API<br/>(/api/auth, /api/resources,<br/>/api/topics, /api/ask)"]
        WS["JWT-Isolated Socket.IO<br/>(user:&lt;id&gt; rooms)"]
        DB[("MongoDB Atlas<br/>(Resource, TopicNote, User)")]
    end

    subgraph Pipeline["Non-Blocking Async AI Pipeline (p-limit)"]
        P1["Phase 1: Content Ingestion<br/>(contentIngestor.js)<br/>YouTube Captions / SSRF-Safe Article / OCR<br/>→ Groq 3-Bullet TL;DR &amp; Key Entities"]
        P2["Phase 2: Semantic Indexing<br/>(semanticIndexer.js)<br/>Overlapping Chunks → Gemini 768-d Vectors<br/>→ Hybrid Search &amp; Connected Ideas"]
        P3["Phase 3: Knowledge Graph<br/>(conceptSynthesizer.js)<br/>Canonical Topic Clustering + Evaluator-Optimizer<br/>→ Living Concept Notes &amp; SVG Graph"]
    end

    subgraph Copilot["Phase 4: Agentic Multi-Hop RAG (copilotAgent.js)"]
        P4["Bounded Multi-Hop /ask Pipeline<br/>1. Sub-Query Decomposition (1-3 queries)<br/>2. Hybrid Chunk + TopicNote Retrieval<br/>3. 1-Hop Graph Expansion (relatedResources)<br/>4. Strict [1],[2] Citations + Low-Evidence Refusal"]
    end

    subgraph External["AI &amp; Media Providers"]
        GROQ["Groq LLM<br/>(TL;DR, Entities, OCR,<br/>Living Notes, /ask Synthesis)"]
        GEM["Gemini Embeddings<br/>(gemini-embedding-001)"]
        YT["YouTube Data API v3 +<br/>Tesseract.js OCR + Cloudinary"]
    end

    WEB -- "JWT REST / /api/ask" --> API
    TG -- "One-Time Hashed Link Code" --> API
    API -- "1. Immediate Persist (201)" --> DB
    API -- "2. Async Enqueue" --> P1
    API -- "POST /api/ask" --> P4
    P1 --> P2 --> P3

    P1 <--> GROQ
    P1 <--> YT
    P2 <--> GEM
    P3 <--> GROQ
    P4 <--> DB
    P4 <--> GEM
    P4 <--> GROQ

    P1 -. "Persist TL;DR &amp; Entities" .-> DB
    P2 -. "Persist Chunks, Vectors &amp; Related" .-> DB
    P3 -. "Persist TopicNotes &amp; Citations" .-> DB

    P1 -- "Live resource:updated" --> WS
    P2 -- "Live embeddings &amp; links" --> WS
    P3 -- "Live topic:updated" --> WS
    WS -- "Real-Time UI Sync" --> WEB
    P1 -- "In-Place Message Edit" --> TG
    P4 -- "Grounded Cited Answer" --> API
```

---

## Screenshots

| Smart Dashboard & Hybrid Semantic Search | AI Synthesis, Key Entities & Connected Ideas |
|---|---|
| ![Second Brain Dashboard & Hybrid Search](screenshots/dashboard.png) | ![Resource Detail Modal with AI Summary & Connected Ideas](screenshots/resource-detail.png) |

### Topic Tree, Domain Clusters & Living Concept Notes

![Topic Tree Workspace & Living Concept Note with Inline Citations](screenshots/topic-tree.png)

---

## Features

### Core Library, Calm Cards & Instant Read-Only Demo Mode
- 📎 **Save anything** — YouTube videos, web links/articles, Instagram reels, and notes
- 🧘 **Decluttered calm card layout** — clean single-line topic + `#tag` pill row, minimal status badges (`TL;DR` or `% match` during search), and an on-demand `✦ Summary ▾` footer toggle that expands/collapses the 3-bullet AI TL;DR inline
- 👁️ **Instant Read-Only Demo Workspace** — unauthenticated visitors explore a pre-populated AI & System Design vault (with `✦ Summary ▾`, Connected Ideas, SVG Topic Graph, Weekly Digest, and pre-seeded Copilot Q&A) with zero backend LLM calls while write/AI actions require Owner Login
- ⚡ **Live Socket.IO sync** — JWT-authenticated per-user rooms sync additions, edits, deletes, AI summaries, and Topic Tree updates across tabs and Telegram instantly
- 🔍 **Hybrid semantic + keyword search** — combines dense vector similarity with exact & entity matching across titles, tags, notes, OCR text, AI summaries, key entities, and transcripts (with automatic keyword fallback)
- ⭐ **Favorites & Weekly Digest** — star key items and review everything saved over the last 7 days grouped by day
- ⌨️ **Keyboard shortcuts** — `N` to add a resource, `Ctrl+K` to search, `Ctrl+Shift+K` to open **Ask Second Brain** Copilot, `Esc` to close modals/drawer or clear filters

### Phase 1: Automated AI Content Ingestion & Synthesis
- ✨ **Non-blocking background ingestion (`contentIngestor.js`)** — saving from the Web UI or Telegram returns immediately while ingestion runs asynchronously with concurrency throttling (`p-limit`)
- 🎬 **YouTube transcript & metadata synthesis** — safely fetches available captions via YouTube InnerTube (with automatic fallback to YouTube Data API v3 title/channel/description metadata if captions are unavailable)
- 🌐 **SSRF-safe article extraction** — fetches readable web article text with private-IP/localhost blocking, redirect hop limits, timeouts, and response size caps
- 🧠 **3-bullet TL;DR & Key Entities** — Groq LLM distills each resource into 3 concise takeaways and clickable key entity chips (people, tools, frameworks, concepts)
- 🔎 **Detail View & On-Demand Retry** — inspect full summaries, click entity chips to filter your library, read/copy full transcripts or extracted text, and retry failed or legacy items via `POST /api/resources/:id/ingest`

### Phase 2: Hybrid Semantic Search & Connected Ideas
- 🧩 **Overlapping semantic chunking (`semanticIndexer.js`)** — splits each resource's title, tags, key entities, AI summary, notes, OCR text, and transcript into sentence-aware overlapping chunks without blocking saves
- 🧬 **Vector embeddings with graceful fallback** — generates L2-normalized embeddings via Google Gemini (`gemini-embedding-001`, 768-dim) or any OpenAI-compatible provider, with automatic background backfilling and zero crashes if an API key is missing or rate-limited
- 🧭 **Hybrid search (Web + Telegram `/search`)** — fuses chunk/document cosine similarity (or optional MongoDB Atlas `$vectorSearch`) with keyword, entity, and tag relevance
- 🔗 **Connected Ideas** — computes top semantically related resources with match percentages inside `ResourceDetailModal` and supports one-click navigation across connected notes, links, and videos

### Phase 3: Auto-Organized Topic Tree, Interactive SVG Graph & Living Concept Notes
- 🌳 **Canonical Topic Tree (`conceptSynthesizer.js`)** — clusters resources into parent domains and canonical topics using morphological stem matching, URL/domain filtering, broad-label specificity penalties (so `"AI Agents"` forms cleanly instead of being swallowed by `"AI"`), and semantic centroid similarity
- 🧪 **Evaluator-Optimizer Living Concept Notes** — evaluates whether newly saved resources introduce novel insights and refines multi-source thematic notes while preserving interactive `[1]`, `[2]` source citations
- 🕸️ **Interactive SVG Knowledge Graph & Citation Reader (`Topics.jsx`)** — switch between collapsible domain clusters and a force-relaxed SVG node-and-edge canvas showing cross-topic bridges; click any node or inline `[1]` source pill to open its Living Concept Note or original resource
- 📲 **Telegram `/topics` support** — list top synthesized knowledge clusters or read a Living Concept Note directly in Telegram chat (`/topics <name>`)

### Phase 4: Agentic Multi-Hop RAG (`/ask` Copilot)
- 🤖 **Bounded multi-hop retrieval (`copilotAgent.js` & `POST /api/ask`)** — decomposes complex questions into 1–3 focused sub-queries (skipping decomposition for simple direct queries), runs hybrid vector + lexical search across user-scoped `Resource` chunks and `TopicNote` Living Concept Notes, and follows **1-hop graph expansion** via `relatedResources` and shared topic links within hard latency and token guardrails
- 🛡️ **Strict citation validation & low-evidence refusal guardrail** — strips out-of-bounds citation markers, maps every inline `[1]`, `[2]` pill strictly to retrieved vault sources, and returns an honest **`Insufficient evidence in vault`** refusal (skipping LLM synthesis) when the vault lacks strong evidence
- 💬 **Slide-over Copilot Drawer (`CopilotDrawer.jsx` · `Ctrl+Shift+K`)** — displays step-by-step retrieval trace pills (*Planned sub-queries • Searched chunks • Expanded Living Concept Notes*), confidence badges, inline clickable `[1]`, `[2]` pills that open `ResourceDetailModal` or the linked `TopicNote`, follow-up suggestions, and 3 pre-seeded interactive Q&A threads in Read-Only Demo Mode
- 📲 **Telegram `/ask <question>`** — ask multi-hop questions across your vault directly in Telegram and receive a concise mobile-formatted answer with retrieval traces and numbered source links

### Telegram Bot & Visual OCR Pipelines
- 🤖 **Telegram Bot (Telegraf)** — link your account securely with a one-time hashed link code from **Settings** (`/connect YOUR_CODE`)
  - Commands: `/start`, `/connect`, `/disconnect`, `/ask <question>`, `/list`, `/topics`, `/digest`, `/search <query>`
  - Send any YouTube URL, article link, note, or screenshot directly in chat
  - Confirmation messages update **in place** once the background AI summary finishes (zero chat spam)
- 📸 **Screenshot OCR → YouTube matching** — Tesseract.js extracts text from YouTube screenshots, Groq extracts structured title/channel/views/age cues, and YouTube Data API v3 ranks top candidates with deduplication
- 🎬 **Instagram Reel caption parser** — paste a reel caption mentioning multiple videos, extract titles via Groq, match on YouTube, and bulk-save with one click

### Security & Hardening
- 🔒 **Single-owner registration guard (`ALLOW_SIGNUP`)** — public registration is disabled by default (`HTTP 403`) with a login-only Owner modal (`AuthModal.jsx`)
- 🔐 **JWT authentication** with bcrypt password hashing and authenticated Socket.IO handshakes
- 👤 **Strict user ownership** on all resource, topic, ingestion, and `/api/ask` Copilot endpoints
- 🛡️ **SSRF protection** blocking loopback, link-local, and private RFC1918/IPv6 ranges during URL fetching
- 🚦 **Rate limiting** on all AI, ingestion, and Copilot endpoints

---

## Tech Stack

### Frontend (`client/`)
| Technology | Purpose |
|---|---|
| React 19 + Vite 8 | UI framework & bundler |
| Tailwind CSS v4 | Dark-mode UI styling |
| Axios | Authenticated HTTP client |
| `socket.io-client` | Real-time resource & topic updates |
| Context API | Auth & library counts/tags state |

### Backend (`server/`)
| Technology | Purpose |
|---|---|
| Node.js (ESM) + Express 4 | REST API server |
| MongoDB Atlas + Mongoose 9 | Database & schema modeling |
| Socket.IO 4 | Authenticated real-time rooms |
| Telegraf 4 | Telegram bot integration |
| Groq SDK (`GROQ_MODEL`) | Auto-tagging, OCR parsing, 3-bullet TL;DR & Living Concept Note synthesis |
| Gemini Embeddings (`gemini-embedding-001`) | 768-dim semantic chunk & query embeddings for hybrid search and Connected Ideas |
| Tesseract.js 7 | Serialized screenshot OCR worker |
| YouTube Data API v3 | Video metadata, search, and candidate ranking |
| Multer + Cloudinary | Image uploads |
| JWT + bcryptjs | Authentication |

---

## Getting Started

### Prerequisites
- **Node.js v20+** (tested on Node v24)
- MongoDB Atlas connection string
- Cloudinary account (for web screenshot uploads)
- YouTube Data API v3 key
- Groq API key & model name (e.g. `openai/gpt-oss-20b` or `llama-3.3-70b-versatile`)
- *(Recommended)* Google Gemini API key (`GEMINI_API_KEY` for `gemini-embedding-001` vector embeddings, or an OpenAI-compatible embedding key; falls back cleanly to keyword/entity matching if omitted)
- *(Optional)* Telegram bot token from [@BotFather](https://t.me/BotFather)

### Installation

**1. Clone the repository**
```bash
git clone https://github.com/Shreyansh2025/second-brain.git
cd second-brain
```

**2. Setup the backend**
```bash
cd server
npm install
cp .env.example .env
```

Fill in your keys in `server/.env` (see [`server/.env.example`](./server/.env.example) for all required and optional embedding/Telegram variables), then run the server or unit tests:
```bash
npm run dev
npm test
```

**3. Setup the frontend**
```bash
cd ../client
npm install
cp .env.example .env
```

Verify `VITE_API_URL=http://localhost:5000/api` in `client/.env` (see [`client/.env.example`](./client/.env.example)), then start Vite:
```bash
npm run dev
```

**4. Open** `http://localhost:5173`

*(To connect Telegram: open **Settings → Telegram bot**, generate a 10-minute one-time code, and send `/connect YOUR_CODE` to your bot.)*

---

## Project Structure

```text
second-brain/
├── README.md                       # Project overview, architecture diagram, screenshots & setup
├── LICENSE                         # MIT License
├── screenshots/                    # Dark-mode showcase captures embedded in README.md
│   ├── dashboard.png
│   ├── resource-detail.png
│   └── topic-tree.png
├── client/                         # React 19 + Vite 8 + Tailwind v4 frontend
│   ├── .env.example
│   └── src/
│       ├── components/             # Layout, Sidebar, ResourceCard, ResourceDetailModal, CopilotDrawer, AddResourceModal, AuthModal
│       ├── pages/                  # Dashboard, Topics (SVG Graph & Living Notes), Digest, Settings
│       ├── context/                # AuthContext, ResourceContext
│       ├── data/                   # Read-Only Demo Workspace resources, Living Notes & sample Copilot Q&A
│       ├── hooks/                  # useAuth, useResources, useSocket
│       └── services/               # Axios API client (resourceService.js)
│
└── server/                         # Node.js (ESM) + Express 4 backend
    ├── .env.example
    ├── bot/                        # Telegraf Telegram bot (telegramBot.js — includes /ask, /topics, /search)
    ├── config/                     # MongoDB & Cloudinary configuration
    ├── controllers/                # authController, resourceController, topicController, copilotController
    ├── middleware/                 # JWT auth & error handler
    ├── models/                     # Resource, TopicNote & User schemas
    ├── routes/                     # authRoutes, resourceRoutes, topicRoutes, askRoutes
    ├── services/                   # contentIngestor, semanticIndexer, conceptSynthesizer, copilotAgent, screenshotProcessor
    ├── tests/                      # 36 Node built-in unit tests (auth, ingestor, indexer, synthesizer, copilot)
    └── utils/                      # groq, urlSafety, youtube, youtubeTranscript, decodeHtml, socket, tesseractWorker
```

---

## API Endpoints

<details>
<summary><strong>View all 29 REST API endpoints</strong> (<code>/api/auth</code>, <code>/api/resources</code>, <code>/api/topics</code>, <code>/api/ask</code>)</summary>

### Auth (`/api/auth`)
```text
POST   /api/auth/register            Create account (guarded by ALLOW_SIGNUP=true; returns 403 by default)
POST   /api/auth/login               Owner sign in
GET    /api/auth/me                  Get current user
POST   /api/auth/telegram/link-code  Generate one-time Telegram /connect code
DELETE /api/auth/telegram            Disconnect linked Telegram account
```

### Resources (`/api/resources`, JWT protected)
```text
GET    /api/resources                    List resources (filters + hybrid semantic & keyword/entity search)
POST   /api/resources                    Create resource & trigger async AI ingestion + semantic indexing
GET    /api/resources/:id                Get single resource
PUT    /api/resources/:id                Update resource & re-index embeddings on content edits
DELETE /api/resources/:id                Delete resource (and prune from linked TopicNotes)
GET    /api/resources/:id/related        Top semantically related resources ("Connected Ideas")
POST   /api/resources/:id/ingest         Retry or trigger on-demand AI ingestion + indexing (202 Accepted)
POST   /api/resources/:id/reindex        Re-index semantic chunks & embeddings for a resource (202 Accepted)
POST   /api/resources/reindex            Backfill or re-index semantic embeddings across library (202 Accepted)
GET    /api/resources/digest             Weekly digest (last 7 days grouped by day)
GET    /api/resources/tags               All unique tags for current user
POST   /api/resources/upload             Upload screenshot to Cloudinary
POST   /api/resources/extract-text       Extract text via Tesseract OCR
POST   /api/resources/search-youtube     Search YouTube videos
POST   /api/resources/process-screenshot OCR + Groq metadata extraction + ranked YouTube match
POST   /api/resources/process-reel       Instagram reel caption parser
POST   /api/resources/save-reel-videos   Bulk save deduplicated videos & enqueue AI ingestion
POST   /api/resources/youtube-details    Fetch YouTube metadata by URL
POST   /api/resources/auto-tag           AI tag suggestions
```

### Topics & Living Concept Notes (`/api/topics`, JWT protected)
```text
GET    /api/topics                       List synthesized topics, domain tree groups & graph edges
GET    /api/topics/:id                   Get single TopicNote (by ID or slug) with hydrated cited sources
POST   /api/topics/:id/synthesize        Trigger on-demand Evaluator-Optimizer re-synthesis (202 Accepted)
POST   /api/topics/rebuild               Cluster ungrouped resources or rebuild Topic Tree (202 Accepted)
```

### Agentic Multi-Hop Copilot (`/api/ask`, JWT protected)
```text
POST   /api/ask                          Multi-hop Q&A across chunks, TopicNotes & 1-hop graph links with strict [1], [2] citations
```

</details>

---

## Deployment

- **Backend** → [Render](https://render.com) — configure all variables from [`server/.env.example`](./server/.env.example) in the Render dashboard
- **Frontend** → [Vercel](https://vercel.com) — set `VITE_API_URL` to your Render backend `/api` URL

---

## License

Licensed under the [MIT License](./LICENSE).

---

## Author

**Shreyansh Surana**
- GitHub: [@shreyansh2025](https://github.com/shreyansh2025)
- LinkedIn: [Shreyansh Surana](https://linkedin.com/in/shreyansh-surana-dev)

---

<div align="center">
  <p>Built from scratch — no boilerplate, no templates.</p>
</div>
