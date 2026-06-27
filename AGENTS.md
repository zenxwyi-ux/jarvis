# Jarvis - Agent Guidelines

## Project Overview

Jarvis is an AI assistant built with TypeScript, Bun runtime, Fastify server, and Playwright tests. The project uses ES modules, strict TypeScript, and follows a modular architecture.

---

## Commands

### Running the Application

```bash
bun run start          # Run main index.ts (full CLI with voice/screen)
bun run server        # Run dashboard server (port 3001)
bun run dashboard     # Alias for server
start.bat             # Windows launcher (starts STT server, dashboard)
```

### Running Tests

```bash
npm test                       # Run all Playwright tests
npx playwright test            # Run all Playwright tests
npx playwright test tests/file.spec.ts           # Run specific test file
npx playwright test --grep "test name"           # Run tests matching pattern
npx playwright test tests/file.spec.ts:LineNum   # Run single test at line
```

### Type Checking

```bash
bun tsc --noEmit       # Type-check without emitting files
```

---

## Code Style Guidelines

### TypeScript Configuration

- `strict: true` - strict type checking enabled
- `module: "Preserve"` - keep ES module syntax
- `moduleResolution: "bundler"` - Bun-compatible resolution
- `noUncheckedIndexedAccess: true` - strict array access
- `noImplicitOverride: true` - require override keyword

### Imports

```typescript
import Fastify from "fastify";
import { join, dirname } from "path";
import type { SomeType } from "../types";
```

### Naming Conventions

- **Interfaces**: PascalCase, singular (e.g., `Lead`, `Conversation`)
- **Types**: PascalCase (e.g., `IntentType`, `VerificationStatus`)
- **Variables/Functions**: camelCase (e.g., `ollamaEndpoint`, `handleMessage`)
- **Constants**: SCREAMING_SNAKE_CASE for config values
- **Files**: kebab-case (e.g., `screen-perception.ts`)

### Error Handling

```typescript
// Use try/catch with minimal catch blocks
try {
  const data = JSON.parse(message.toString());
  handleMessage(clientId, data);
} catch {
  console.error("[WebSocket] Invalid message format");
}

// For expected errors, use early returns
const client = clients.get(clientId);
if (!client?.socket) {
  return;
}
```

### Logging

Use `[Component] message` format:

```typescript
console.log(`[WebSocket] Client connected: ${clientId}`);
console.error(`[WebSocket] Failed to send to ${client.id}`);
```

### Type Annotations

- Use explicit return types for exported functions
- Use `Record<string, unknown>` for flexible JSON objects
- Use optional properties (`?`) for nullable fields in interfaces

```typescript
function handleMessage(clientId: string, data: Record<string, unknown>): void { }
export interface Lead { id?: number; url: string; ... }
```

### Async/Await

Always use async/await with proper error handling:

```typescript
async function initialize(): Promise<void> {
  try {
    await server.listen({ port, host: "0.0.0.0" });
  } catch (err) {
    console.error("Failed to start:", err);
    process.exit(1);
  }
}
```

---

## Architecture

### Layer Breakdown

| Layer | Files | Responsibility |
|-------|-------|----------------|
| Command | JarvisController, ModelRouter, CloudClient | Orchestration, AI routing |
| Execution | AgentEngine, HydraDiscovery, FileManager | Tool use, web scraping, files |
| Perception | TTSEngine, ScreenPerception, WhisperStream | TTS, screenshots, voice |
| Memory | MemoryStore, ChatSessionStore | Persistent learning, chat history |
| DB | Database | SQLite (jarvis.db) |
| Server | server.ts | Fastify + WebSocket on port 3001 |

### Core Flow

```
User input → JarvisController.processTextInput()
  → AgentEngine.process()
    → ModelRouter.chat() (Gemini → Groq → OpenRouter)
    → FileManager / MemoryStore
```

### Two Entry Points

- **`index.ts`** — CLI mode with voice/screen perception
- **`src/server/server.ts`** — Dashboard mode (port 3001)

---

## Configuration

### Environment Variables

- `PORT` - Server port (default: 3001)
- `WHISPER_ENABLED` / `SCREEN_ENABLED` - Feature toggles

### INPUT.json

All AI provider configuration lives in `INPUT.json` at the project root. Each provider has an `enabled` flag and an `apiKey`:

```json
{
  "providers": {
    "gemini": { "enabled": true, "apiKey": "...", "model": "gemini-2.0-flash" },
    "groq": { "enabled": false, "apiKey": "...", "model": "llama-3.1-8b-instant" },
    "openrouter": { "enabled": false, "apiKey": "...", "model": "google/gemini-2.0-flash-001" }
  }
}
```

### Model Priority

Providers are tried in order of their timeout (fastest first):
1. **Groq** (10s timeout) — if enabled
2. **Gemini** (15s timeout) — if enabled
3. **OpenRouter** (20s timeout) — if enabled

The first enabled provider to respond wins. Failed providers are rate-limited for 60s.

---

## Testing Guidelines

### Playwright Tests

- Located in `tests/` directory
- Use `@playwright/test` with `describe`/`test` structure
- Tests use `test-jarvis.db` to avoid polluting production DB
- Use TypeScript casting for API responses: `as { models: { name: string }[] }`

---

## Common Pitfalls

1. **Missing `await`** - Always await async operations
2. **Type safety** - Don't use `any` unless absolutely necessary
3. **Null checks** - Use optional chaining (`client?.socket`) and early returns
4. **Import paths** - Use relative imports from project root
5. **Array access** - Always guard with `??` or optional chaining (due to `noUncheckedIndexedAccess: true`)