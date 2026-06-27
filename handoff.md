# JARVIS Project - Complete Handoff

## Project Overview

**Project Name:** Jarvis-OS  
**Type:** Autonomous AI Assistant / System-Level Orchestrator  
**Runtime:** Bun (TypeScript) with ES Modules  
**Server:** Fastify (port 3001) + WebSocket  
**Database:** SQLite (jarvis.db)  
**Frontend:** React web app (react-frontend/) or HTML (claude_frontend/)

---

## Architecture

```
User Input → JarvisController → ModelRouter
                                  ↓
                            ┌─────┴─────┐
                            │           │
                       Ollama      Cloud APIs
                       (Local)    (Groq/Gemini)
                            ↓
                        AgentEngine
                            ↓
           ┌─────────────────┼─────────────────┐
           ↓                 ↓                 ↓
     HydraDiscovery    FileManager       MemoryStore
     (Web Search)      (File Ops)       (Semantic)
                            ↓
                      LeadGenClient
                      (Lead Generation)
```

---

## Core Files

### Command Layer

| File | Purpose |
|------|---------|
| `src/command/JarvisController.ts` | Central nervous system - processes text input, emits events |
| `src/command/ModelRouter.ts` | AI routing with failover between Ollama/Groq/Gemini/OpenRouter |
| `src/command/OllamaClient.ts` | Local Ollama model management, dual mode, cascade |
| `src/command/CloudClient.ts` | Cloud AI fallback (Groq, Gemini, OpenRouter) |

### Execution Layer

| File | Purpose |
|------|---------|
| `src/execution/AgentEngine.ts` | Agent swarm orchestration, tool execution, system path scanning |
| `src/execution/HydraDiscovery.ts` | Multi-engine web search (Google, Bing, Brave, DuckDuckGo) |
| `src/execution/FileManager.ts` | File operations (read, write, list, delete) |
| `src/execution/LeadGenClient.ts` | Lead generation integration |
| `src/execution/LeadGenAPI.ts` | Lead generation API endpoints |

### Perception Layer

| File | Purpose |
|------|---------|
| `src/perception/TTSEngine.ts` | Text-to-Speech using Piper/Windows SAPI |
| `src/perception/WhisperClient.ts` | Speech-to-Text via local Whisper |
| `src/perception/WhisperStream.ts` | Streaming speech recognition |
| `src/perception/ScreenPerception.ts` | Screen capture + vision with Llava |
| `src/perception/BrowserController.ts` | Browser automation (direct exe launch) |
| `src/perception/MultimodalController.ts` | Multimodal input handling |
| `src/perception/LocalContext.ts` | Local context (location, time, system info) |
| `src/perception/SystemPrompt.ts` | Dynamic system prompt generation |

### Memory Layer

| File | Purpose |
|------|---------|
| `src/memory/MemoryStore.ts` | Semantic memory storage and retrieval |
| `src/memory/ChatSessionStore.ts` | Chat history persistence |

### Database

| File | Purpose |
|------|---------|
| `src/db/Database.ts` | SQLite database management |

### Server

| File | Purpose |
|------|---------|
| `src/server/server.ts` | Fastify server with WebSocket, REST endpoints |

### Types

| File | Purpose |
|------|---------|
| `src/types.ts` | TypeScript interfaces and types |
| `src/screenshot-desktop.d.ts` | Screenshot library types |

---

## Model Stack

### Local Models (Ollama)

| Model | Size | Purpose |
|-------|------|---------|
| `qwen2.5-coder:7b` | 7.6B | Primary code model |
| `functiongemma:latest` | 268M | Function calling, orchestration |
| `dolphin-phi:latest` | 3B | Fast conversational fallback |
| `llava:7b` | 7B | Vision/screen perception |
| `gemma4:e2b` | 5.1B | Large fallback model |

### Cloud Models (Fallback)

| Provider | Model | Priority |
|----------|-------|----------|
| Groq | llama-3.1-8b-instant | 1 (fastest) |
| Gemini | gemini-2.0-flash | 2 |
| OpenRouter | google/gemini-2.0-flash-001 | 3 |

---

## Agent Swarm Pipeline

Sequential multi-agent system preserving RAM:

```
QWEN (Analyzer)     PHI (Coordinator)    CLOUD (Executor)    LLAVA (Validator)    QWEN (Implement)
   ↓                   ↓                    ↓                    ↓                    ↓
Read files      PROCEED?            Generate code        Validate?         Final code
Analyze         or local?           framework             works           implementation
context         + briefing
```

### Trigger Keywords
`build`, `create`, `implement`, `refactor`, `framework`, `fix`, `debug`, `write code`, `generate code`

---

## Key Features

### 1. Model Routing
- Dual model cascade (fast → main → fallback)
- Agentic cascade (qwen → functiongemma → gemma4)
- Pre-warming on startup
- Model load awareness

### 2. System Path Scanning
- Dynamic app detection
- User directories mapped
- WindowsApps support (admin required)
- Discord version detection

### 3. TTS (Text-to-Speech)
- Uses Piper for offline TTS
- Windows SAPI fallback
- Error keywords skipped (no error narration)
- Mute button to disable

### 4. Browser Launch
- Direct exe launch instead of Playwright
- Supports Brave, Edge, Chrome

### 5. Slash Commands
| Command | Description |
|---------|-------------|
| `/help` | Show all commands |
| `/leads [industry] [location]` | Generate business leads |
| `/search [query]` | Web search |
| `/scan [url]` | Scan website for leads |
| `/setprovider [provider]` | Switch AI provider |

---

## Configuration

### Environment Variables (or keys.md)
```
OLLAMA_ENDPOINT=http://localhost:11434
OLLAMA_MODEL=qwen2.5-coder:7b
OLLAMA_FAST_MODEL=dolphin-phi:latest
GROQ_API_KEY=...
GEMINI_API_KEY=...
OPENROUTER_API_KEY=...
```

### Files
- `keys.md` - API keys (add to .gitignore)
- `commandhelp.md` - Command documentation
- `system-paths.md` - Discovered app paths

---

## Running the Project

### Start Ollama (separate terminal)
```bash
ollama serve
```

### Start Jarvis Server
```bash
bun run server
# or
start.bat  # Windows launcher
```

### Start React Frontend (NEW)
```bash
cd react-frontend
npm run dev
# Opens at http://localhost:5173
```

### Start HTML Frontend (Legacy)
```bash
npx serve -p 5555 claude_frontend
# Opens at http://localhost:5555
```

### Run Tests
```bash
npm test
npx playwright test
```

---

## Frontend Options

### 1. React Frontend (Recommended)
**Location:** `react-frontend/`  
**URL:** http://localhost:5173  
**Tech:** React 18 + Vite + TypeScript + CSS

**Pages:**
- Home (chat + TTS + system status)
- Voice (visualizer + mic)
- Monitor (sparkline + stats)
- Directory (file browser)
- Swarm (canvas visualization + config)
- Settings (5 tabs: AI, Voice, Display, Memory, Security)

### 2. HTML Frontend (Legacy)
**Location:** `claude_frontend/index.html`  
**URL:** http://localhost:5555  
**Tech:** Single HTML file, vanilla JS

**Note:** Has critical bug where model returns "undefined" - use React frontend instead.

---

## Server Endpoints

| Endpoint | Description |
|----------|-------------|
| `GET /health` | Health check with uptime |
| `GET /metrics` | Processing metrics |
| `GET /help` | Command help |
| `GET /logs` | Recent log lines |
| `GET /logs/tail` | Last 20 log lines |
| `GET /context` | Current agent context |
| `GET /provider` | Current provider status |
| `WS /ws` | WebSocket for real-time updates |

---

## WebSocket Protocol

### Server → Frontend
```typescript
{ type: 'response', content: string }
{ type: 'thinking' | 'executing', message: string }
{ type: 'error', content: string }
{ type: 'connected' }
```

### Frontend → Server
```typescript
{ type: 'command', message: string }
```

---

## Design System (Applied to Frontend)

| Pattern | Implementation |
|---------|----------------|
| **Fonts** | Geist (display), Plus Jakarta Sans (body), Space Mono (code) |
| **Colors** | #050507 bg, #00d4ff cyan, #ffd700 gold, #00ffaa green, #ff3366 red |
| **Transitions** | `cubic-bezier(0.32, 0.72, 0, 1)` |
| **Cards** | Bezel styling with rgba(255,255,255,0.02) bg |

---

## Documentation Files

| File | Purpose |
|------|---------|
| `PROJECT.md` | Full project documentation |
| `AGENTS.md` | Agent guidelines and code style |
| `CLAUDE.md` | Claude Code instructions |
| `system-paths.md` | Discovered app paths |
| `commandhelp.md` | Command reference |
| `SESSION_CONFIG.md` | Session configuration |
| `PROMPT.md` | Development prompt |
| `claude_frontend/prompt.md` | Frontend development prompt |
| `claude_frontend/handoff.md` | Frontend session handoff |
| `claude_frontend/PLAN.MD` | Frontend rewrite specification |
| `claude_frontend/PHILOSOPHY.md` | Design philosophy |

---

## Scripts & Tools

| File | Purpose |
|------|---------|
| `scripts/system-scanner.ts` | Dynamic system path scanner |
| `tools/whisper-server.py` | Python Whisper server |
| `tools/piper/` | Offline TTS engine |

---

## Database

- **File:** `jarvis.db` (SQLite)
- **Test file:** `test-jarvis.db` (for Playwright tests)

---

## Known Issues & Notes

1. **Browser commands** - Uses direct exe launch, not Playwright
2. **TTS errors** - Skip error keywords, no error narration
3. **WindowsApps** - Requires admin privileges
4. **Discord path** - Dynamic detection needed (version changes)
5. **RAM efficiency** - Models run sequentially, not parallel

---

## Design Principles

1. **RAM Efficiency** - Models run sequentially, not parallel
2. **Failover** - Multiple providers, automatic switching
3. **Privacy** - 100% local, no data leaves machine
4. **Persona** - Iron Man/Jarvis: formal, dry wit, "Sir"
5. **Proactive** - Screen perception, memory, context awareness