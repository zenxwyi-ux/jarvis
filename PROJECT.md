# JARVIS-OS Documentation

## Project Overview

**Project Name:** Jarvis-OS  
**Type:** Autonomous AI Assistant / System-Level Orchestrator  
**Runtime:** Bun (TypeScript)  
**Server:** Fastify (port 3001) + WebSocket  
**Database:** SQLite (jarvis.db)

---

## Core Architecture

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

## Model Stack

### Local Models (Ollama)

| Model | Size | Purpose |
|-------|------|---------|
| `qwen2.5-coder:7b` | 7.6B | Code analysis & implementation |
| `functiongemma:latest` | 268M | Master coordinator, decision making |
| `dolphin-phi:latest` | 3B | Fast conversational fallback |
| `llava:7b` | 7B | Vision/screen perception |
| `gemma4:e2b` | 5.1B | Final fallback for complex tasks |

### Cloud Models (Fallback)

- **Groq** (primary) - fastest
- **Gemini** - gemini-2.0-flash
- **OpenRouter** - google/gemini-2.0-flash-001

---

## Agent Swarm Pipeline

The agent swarm is a sequential multi-agent system that preserves RAM by running one model at a time.

```
┌──────────────────────────────────────────────────────────────┐
│                    AGENT SWARM PIPELINE                      │
└──────────────────────────────────────────────────────────────┘

  QWEN (Analyzer)     PHI (Coordinator)    CLOUD (Executor)
  ┌─────────────┐      ┌─────────────┐     ┌─────────────┐
  │ Read files  │ ───→ │ PROCEED?    │ ──→ │ Generate    │
  │ Analyze    │      │ or local?   │     │ code/frame  │
  │ context    │      │ + briefing  │     │ works       │
  └─────────────┘      └─────────────┘     └──────┬──────┘
                                                 ↓
                                           ┌─────────────┐
                                           │ LLAVA       │
                                           │ Validate?   │
                                           └──────┬──────┘
                                                  ↓
                                           ┌─────────────┐
                                           │ QWEN        │
                                           │ Implement   │
                                           │ Final code  │
                                           └─────────────┘
```

### Trigger Keywords (activates swarm)
- `build`, `create new`, `implement`, `refactor`
- `framework`, `architecture`, `design pattern`
- `fix this`, `debug`, `issue`, `bug`
- `write code`, `generate code`, `scaffold`
- `what framework`, `best practice`

---

## Dual Model Cascade

For agentic tasks, multiple models run in parallel with intelligent fallback:

### Agentic Tasks (Code, Files, Web)
```
qwen2.5-coder:7b (25s) → functiongemma:latest (25s) → gemma4:e2b (120s)
```

### Conversational Tasks
```
dolphin-phi:latest (30s) with dual fallback to main model
```

### Model Load Awareness
- On startup: pre-warms qwen2.5-coder and functiongemma in background
- Before cascade: checks `/api/ps` for already-loaded models
- Prioritizes loaded models first
- Pre-loads unloaded models for next request

---

## Available Tools

### FileManager
- `readFile(path)` - Read file contents
- `writeFile(path, content)` - Create/update files
- `listFiles(directory)` - List directory contents
- `deleteFile(path)` - Delete files

### HydraDiscovery
- `webSearch(query)` - Multi-engine web search (Google, Bing, Brave, DuckDuckGo)
- `scrapeUrl(url)` - Extract content from URLs
- `hydraSearch(query)` - Fallback between engines on CAPTCHA

### LeadGenClient
- `generateLeads(industry, location)` - Find business leads
- `researchCompany(companyName)` - Deep company research
- `findContacts(companyName)` - Find contact information

### MemoryStore
- `saveMemory(content, metadata)` - Store semantic memory
- `queryMemory(searchText)` - Semantic search
- `recall(topic)` - Recall specific topics

### BrowserController
- `openBrowser(url)` - Open browser to URL
- `navigate(page, action)` - Navigate and perform actions
- `analyzePage()` - Analyze page with vision (llava)

### CloudRouter
- `chat(messages, provider)` - Route to cloud AI
- Automatic failover between Groq → Gemini → OpenRouter

---

## Slash Commands

| Command | Description |
|---------|-------------|
| `/help` | Show all available commands |
| `/leads [industry] [location]` | Generate business leads |
| `/search [query]` | Web search |
| `/audit [url]` | Audit website performance |
| `/scan [url]` | Scan website for leads |
| `/dm [platform] [username]` | Send DM to target |
| `/setprovider [provider]` | Switch AI provider (ollama/groq/gemini/openrouter) |
| `/tasks` | Show task queue |
| `/clear` | Clear conversation history |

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
- `logs/` - Session logs (jarvis-YYYY-MM-DDTHH-MM-SS.log)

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

## Key Files

| File | Purpose |
|------|---------|
| `src/command/JarvisController.ts` | Central nervous system |
| `src/command/ModelRouter.ts` | AI routing with failover |
| `src/command/OllamaClient.ts` | Local model management |
| `src/execution/AgentEngine.ts` | Agent swarm & execution |
| `src/execution/HydraDiscovery.ts` | Web search with failover |
| `src/execution/LeadGenClient.ts` | Lead generation |
| `src/execution/FileManager.ts` | File operations |
| `src/perception/ScreenPerception.ts` | Screen capture & vision |
| `src/perception/BrowserController.ts` | Browser automation |
| `src/server/server.ts` | Fastify server + WebSocket |

---

## Running the Project

```bash
# Start Ollama (separate terminal)
ollama serve

# Start Jarvis server
bun run server

# Or use batch files
start.bat     # Start everything
terminate.bat # Kill all processes
```

---

## Design Principles

1. **RAM Efficiency** - Models run sequentially, not parallel
2. **Failover** - Multiple providers, automatic switching
3. **Privacy** - 100% local, no data leaves machine
4. **Persona** - Iron Man/Jarvis: formal, dry wit, "Sir"
5. **Proactive** - Screen perception, memory, context awareness

---

## Known Models

```
qwen2.5-coder:7b     - Code expert (7.6B)
functiongemma:latest - Function calling (268M)
dolphin-phi:latest   - Fast chat (3B)
llava:7b             - Vision (7B)
llava-phi3:latest    - Vision (4B)
qwen3.5:0.8b         - Tiny chat (0.8B)
gemma4:e2b           - Large fallback (5.1B)
```