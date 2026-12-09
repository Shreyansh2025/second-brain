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

Second Brain is a full-stack personal knowledge vault that turns scattered YouTube videos, articles, screenshots, and notes into a structured, semantically connected knowledge graph. Save content from the web dashboard or directly from Telegram — Second Brain automatically tags it, matches YouTube videos from screenshots, extracts transcripts/articles for a **3-bullet TL;DR summary** and **key entities**, indexes **vector embeddings** for **hybrid semantic + keyword search** and **Connected Ideas**, and organizes your library into a **Topic Tree** of auto-updated **Living Concept Notes**.

**Live:** https://second-brain-shreyansh.vercel.app

---

## Architecture

Saving any resource returns immediately while a non-blocking, three-stage AI pipeline runs in the background with bounded concurrency (`p-limit`), graceful fallbacks, and real-time JWT-authenticated Socket.IO + in-place Telegram updates:

```mermaid
flowchart LR
    subgraph Clients["Capture & Exploration Clients"]
        WEB["Web Dashboard<br/>(React 19 + Vite 8 + Tailwind v4)"]
        TG["Telegram Bot<br/>(Telegraf: URLs, Notes, OCR, /search, /topics)"]
    end

    subgraph Core["Backend Server (Node.js ESM + Express 4 + Socket.IO)"]
        API["REST API<br/>(/api/auth, /api/resources, /api/topics)"]
        WS["JWT-Isolated Socket.IO<br/>(user:&lt;id&gt; rooms)"]
        DB[("MongoDB Atlas<br/>(Resource, TopicNote, User)")]
    end

    subgraph Pipeline["Non-Blocking Async AI Pipeline (p-limit)"]
        P1["Stage 1: Content Ingestion<br/>(contentIngestor.js)<br/>YouTube Captions / SSRF-Safe Article / OCR<br/>→ Groq 3-Bullet TL;DR &amp; Key Entities"]
        P2["Stage 2: Semantic Indexing<br/>(semanticIndexer.js)<br/>Overlapping Chunks → Gemini 768-d Vectors<br/>→ Hybrid Search &amp; Connected Ideas"]
        P3["Stage 3: Knowledge Graph<br/>(conceptSynthesizer.js)<br/>Canonical Topic Clustering + Evaluator-Optimizer<br/>→ Living Concept Notes with [1], [2] Citations"]
    end

    subgraph External["AI &amp; Media Providers"]
        GROQ["Groq LLM<br/>(TL;DR, Entities, OCR, Living Notes)"]
        GEM["Gemini Embeddings<br/>(gemini-embedding-001)"]
        YT["YouTube Data API v3 +<br/>Tesseract.js OCR + Cloudinary"]
    end

    WEB -- "JWT REST" --> API
    TG -- "One-Time Hashed Link Code" --> API
    API -- "1. Immediate Persist (201)" --> DB
    API -- "2. Async Enqueue" --> P1
    P1 --> P2 --> P3

    P1 <--> GROQ
    P1 <--> YT
    P2 <--> GEM
    P3 <--> GROQ

    P1 -. "Persist TL;DR &amp; Entities" .-> DB
    P2 -. "Persist Chunks, Vectors &amp; Related" .-> DB
    P3 -. "Persist TopicNotes &amp; Citations" .-> DB

    P1 -- "Live resource:updated" --> WS
    P2 -- "Live embeddings &amp; links" --> WS
    P3 -- "Live topic:updated" --> WS
    WS -- "Real-Time UI Sync" --> WEB
    P1 -- "In-Place Message Edit" --> TG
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

### Core Library & Real-Time Sync
- 📎 **Save anything** — YouTube videos, web links/articles, Instagram reels, and notes
- ⚡ **Live Socket.IO sync** — JWT-authenticated per-user rooms sync additions, edits, deletes, AI summaries, and Topic Tree updates across tabs and Telegram instantly
- 🔍 **Hybrid semantic + keyword search** — combines dense vector similarity with exact & entity matching across titles, tags, notes, OCR text, AI summaries, key entities, and transcripts (with automatic keyword fallback)
- ⭐ **Favorites & Weekly Digest** — star key items and review everything saved over the last 7 days grouped by day
- ⌨️ **Keyboard shortcuts** — `N` to add a resource, `Ctrl+K` to search, `Esc` to close modals or clear filters

### Automated AI Content Ingestion & Synthesis
- ✨ **Non-blocking background ingestion (`contentIngestor.js`)** — saving from the Web UI or Telegram returns immediately while ingestion runs asynchronously with concurrency throttling (`p-limit`)
- 🎬 **YouTube transcript & metadata synthesis** — safely fetches available captions via YouTube InnerTube (with automatic fallback to YouTube Data API v3 title/channel/description metadata if captions are unavailable)
- 🌐 **SSRF-safe article extraction** — fetches readable web article text with private-IP/localhost blocking, redirect hop limits, timeouts, and response size caps
- 🧠 **3-bullet TL;DR & Key Entities** — Groq LLM distills each resource into 3 concise takeaways and clickable key entity chips (people, tools, frameworks, concepts)
- 🔎 **Detail View & On-Demand Retry** — inspect full summaries, click entity chips to filter your library, read/copy full transcripts or extracted text, and retry failed or legacy items via `POST /api/resources/:id/ingest`

### Hybrid Semantic Search & Connected Ideas
- 🧩 **Overlapping semantic chunking (`semanticIndexer.js`)** — splits each resource's title, tags, key entities, AI summary, notes, OCR text, and transcript into sentence-aware overlapping chunks without blocking saves
- 🧬 **Vector embeddings with graceful fallback** — generates L2-normalized embeddings via Google Gemini (`gemini-embedding-001`, 768-dim) or any OpenAI-compatible provider, with automatic background backfilling and zero crashes if an API key is missing or rate-limited
- 🧭 **Hybrid search (Web + Telegram `/search`)** — fuses chunk/document cosine similarity (or optional MongoDB Atlas `$vectorSearch`) with keyword, entity, and tag relevance
- 🔗 **Connected Ideas** — computes top semantically related resources with match percentages inside `ResourceDetailModal` and supports one-click navigation across connected notes, links, and videos

### Auto-Organized Topic Tree, Knowledge Graph & Living Concept Notes
- 🌳 **Canonical Topic Tree (`conceptSynthesizer.js`)** — clusters resources into parent domains and canonical topics using morphological stem matching, key entities, tags, and semantic centroid similarity (preventing fragmented duplicates like `"AI Agent"` vs `"AI Agents"`)
- 🧪 **Evaluator-Optimizer Living Concept Notes** — evaluates whether newly saved resources introduce novel insights and refines multi-source thematic notes while preserving interactive `[1]`, `[2]` source citations
- 🕸️ **Interactive Knowledge Graph & Citation Reader (`Topics.jsx`)** — browse collapsible domain clusters or cross-topic bridges, click inline `[1]` source pills to inspect the exact video/article/note in `ResourceDetailModal`, or trigger on-demand re-synthesis
- 📲 **Telegram `/topics` support** — list top synthesized knowledge clusters or read a Living Concept Note directly in Telegram chat (`/topics <name>`)

### Telegram Bot & Visual OCR Pipelines
- 🤖 **Telegram Bot (Telegraf)** — link your account securely with a one-time hashed link code from **Settings** (`/connect YOUR_CODE`)
  - Commands: `/start`, `/connect`, `/disconnect`, `/list`, `/topics`, `/digest`, `/search <query>`
  - Send any YouTube URL, article link, note, or screenshot directly in chat
  - Confirmation messages update **in place** once the background AI summary finishes (zero chat spam)
- 📸 **Screenshot OCR → YouTube matching** — Tesseract.js extracts text from YouTube screenshots, Groq extracts structured title/channel/views/age cues, and YouTube Data API v3 ranks top candidates with deduplication
- 🎬 **Instagram Reel caption parser** — paste a reel caption mentioning multiple videos, extract titles via Groq, match on YouTube, and bulk-save with one click

### Security & Hardening
- 🔐 **JWT authentication** with bcrypt password hashing and authenticated Socket.IO handshakes
- 👤 **Strict user ownership** on all resource, topic, and ingestion endpoints
- 🛡️ **SSRF protection** blocking loopback, link-local, and private RFC1918/IPv6 ranges during URL fetching
- 🚦 **Rate limiting** on all AI & ingestion endpoints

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
│       ├── components/             # Layout, Sidebar, ResourceCard, ResourceDetailModal, AddResourceModal, AuthModal
│       ├── pages/                  # Dashboard, Topics (Topic Tree & Living Notes), Digest, Settings
│       ├── context/                # AuthContext, ResourceContext
│       ├── hooks/                  # useAuth, useResources, useSocket
│       └── services/               # Axios API client (resourceService.js)
│
└── server/                         # Node.js (ESM) + Express 4 backend
    ├── .env.example
    ├── bot/                        # Telegraf Telegram bot (telegramBot.js)
    ├── config/                     # MongoDB & Cloudinary configuration
    ├── controllers/                # authController, resourceController, topicController
    ├── middleware/                 # JWT auth & error handler
    ├── models/                     # Resource, TopicNote & User schemas
    ├── routes/                     # authRoutes, resourceRoutes, topicRoutes
    ├── services/                   # contentIngestor.js, semanticIndexer.js, conceptSynthesizer.js, screenshotProcessor.js
    ├── tests/                      # 28 Node built-in unit tests (contentIngestor, semanticIndexer, conceptSynthesizer)
    └── utils/                      # groq, urlSafety, youtube, youtubeTranscript, decodeHtml, socket, tesseractWorker
```

---

## API Endpoints

<details>
<summary><strong>View all 28 REST API endpoints</strong> (<code>/api/auth</code>, <code>/api/resources</code>, <code>/api/topics</code>)</summary>

### Auth (`/api/auth`)
```text
POST   /api/auth/register            Create account
POST   /api/auth/login               Sign in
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
