# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Start the full Jarvis controller (voice + screen perception)
bun run start

# Start the dashboard server with WebSocket on port 3001
bun run server

# Type-check without emitting
bun tsc --noEmit

# Run all Playwright tests
npm test
npx playwright test

# Run a specific test file
npx playwright test tests/infrastructure.spec.ts

# Run tests matching a pattern
npx playwright test --grep "test name"
```

## Configuration

**Ollama** must be running locally at `http://localhost:11434` with the `gemma4:e2b` model pulled.

**API keys** are loaded from `keys.md` in the project root (key=value format, one per line):
- `OPENROUTER_API_KEY` — OpenRouter access (model: `google/gemini-2.0-flash-001`)
- `GEMINI_API_KEY` — Google Gemini direct access (`gemini-2.0-flash`)

Environment variables override `keys.md` values: `OLLAMA_ENDPOINT`, `OLLAMA_MODEL`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `WHISPER_ENABLED`, `SCREEN_ENABLED`.

## Architecture

The system has two entry points:
- **`index.ts`** — CLI mode, runs the full orchestrator with optional voice/screen perception
- **`src/server/server.ts`** — Dashboard mode, exposes Fastify HTTP + WebSocket on port 3001, serves `dashboard/` as static files

### Core Request Flow

```
User input (text/voice/WebSocket)
  → JarvisController.processTextInput()
    → AgentEngine.process()  [primary path]
      → ModelRouter.chat()   [AI backbone with fallback chain]
      → HydraDiscovery       [web search/scrape via Playwright]
      → FileManager          [file operations]
      → MemoryStore          [persistent learning]
    → [fallback] parseIntent() → executePlan()  [if AgentEngine errors]
```

### Layer Breakdown

| Layer | Files | Responsibility |
|---|---|---|
| Command | `JarvisController`, `ModelRouter`, `OllamaClient`, `CloudClient` | Orchestration, AI routing, persona |
| Execution | `AgentEngine`, `HydraDiscovery`, `FileManager` | Tool use, web scraping, filesystem |
| Perception | `TTSEngine`, `ScreenPerception`, `WhisperStream` | TTS via Piper (`tools/piper/`), screenshots, voice |
| Memory | `MemoryStore` | In-process persistent learning across interactions |
| DB | `Database` | SQLite (`jarvis.db`) for leads, conversations, audits |
| Server | `server.ts` | Fastify + ws WebSocket bridge to dashboard |

### ModelRouter Fallback Chain

The router tries providers in order: **Gemini → OpenRouter → Ollama**. Rate-limited providers are cooled down for 60 seconds before retrying. Ollama has a 120s timeout; cloud providers have 30s.

### AgentEngine Tool Dispatch

`AgentEngine.plan()` sends a structured prompt to the LLM and receives an `AgentPlan` JSON with an `action` field. Actions: `web_search`, `web_scrape`, `file_read`, `file_write`, `file_list`, `file_search`, `memory_search`, `memory_save`, `chat`. Non-action conversational inputs skip planning entirely.

### Visual Triggers

`JarvisController` watches `ScreenPerception` output for regex patterns (Google Maps, LinkedIn, directories). On a match it emits a `visual-trigger` event and halts until the user confirms ("yes"/"go") or dismisses ("no"/"skip").

### Database Schema

SQLite tables: `leads`, `conversations`, `audits`, `context`. The `Database` class wraps `bun:sqlite` directly. Tests use `test-jarvis.db` to avoid polluting `jarvis.db`.

## Code Conventions

- All imports use double quotes
- Console logs follow `[Component] message` format
- Exported functions have explicit return types
- `noUncheckedIndexedAccess: true` — always guard array access or use the `??` operator
- Prefer `Record<string, unknown>` over `any` for flexible JSON shapes
- `src/types.ts` is the canonical source for shared interfaces; `Database.ts` has local duplicates of `Lead`, `Conversation`, `AuditResult` that should stay in sync
