# Jarvis Command Reference

All available slash commands and natural language patterns for Jarvis AI Assistant.

---

## Lead Generation Commands

### `/leads [number] [industry] [in location]`
Find and generate leads for a specific industry and location.

**Examples:**
- `/leads 10 SaaS in San Francisco`
- `/leads 5 restaurants in New York`
- `/leads crypto startups`

**Natural Language:**
- "Find 10 leads in SaaS"
- "Find leads for restaurants in Chicago"
- "Search for 5 prospects in healthcare"

---

### `/search [query]`
Search the web using Hydra multi-engine failover (Google, Brave, Bing, DuckDuckGo).

**Examples:**
- `/search best AI startups 2024`
- `/search marketing agencies in Austin`

**Natural Language:**
- "Search the web for..."
- "Search for..."

---

### `/audit [url]`
Audit a website for performance, SEO, and technical issues using Google PageSpeed Insights.

**Examples:**
- `/audit https://example.com`
- `/audit example.com`

**Natural Language:**
- "Audit website..."
- "Check performance on..."
- "Check leaks on..."

---

### `/scan [platform] [username]`
Scan a social media profile for engagement metrics, follower count, and activity.

**Examples:**
- `/scan instagram johndoe`
- `/scan twitter elonmusk`
- `/scan linkedin johndoe`

**Natural Language:**
- "Scan social profile..."
- "Scan Instagram..."

---

### `/dm [username] [platform] [message]`
Send a direct message to a user on social media (Instagram, X/Twitter).

**Examples:**
- `/dm johndoe instagram "Hey, love your work!"`
- `/dm elonmusk x "Great post!"`

**Natural Language:**
- "Send dm to... on..."

---

### `/showleads`
Display all stored leads from the lead database.

**Natural Language:**
- "Show me the leads"
- "Show leads"

---

## System Commands

### `/help`
Display this command reference guide.

---

### `/status`
Show system status including:
- Active AI provider
- Memory usage
- Local context (time, location)
- Connected services

---

### `/setprovider [ollama|gemini|groq|openrouter|auto]`
Switch the AI provider for all requests. Useful when you want to force local-only or cloud-only.

**Examples:**
- `/setprovider ollama` - Force all requests to use local Ollama models
- `/setprovider gemini` - Force all requests to use Gemini API
- `/setprovider auto` - Reset to automatic fallback (Groq → Gemini → OpenRouter → Ollama)

**Current Status:** Shows which provider is currently active.

---

### `/tasks` or `/agent menu`
Show the agent task queue - lists all active, queued, and completed tasks.

**Examples:**
- `/tasks`
- `agent menu`
- `queue list`

---

### `btw` (by the way)
Quick status query while Jarvis is busy processing another task. Use this to ask questions without interrupting the current task.

**Examples:**
- "btw what are you doing?"
- "by the way, what's the status?"
- "quick - what task is running?"

**Also works while processing:**
- "what time is it?"
- "who built you?"
- "how does this work?"

---

### `/clear`
Clear conversation history and reset context.

---

### `/topic`
Show the current conversation topic summary.

---

## File Operations

### `/ls [path]`
List files in a directory.

**Examples:**
- `/ls`
- `/ls src`
- `/ls ./documents`

---

### `/read [file]`
Read the contents of a file.

**Examples:**
- `/read package.json`
- `/read src/index.ts`

---

### `/write [path] [content]`
Write content to a file (creates or overwrites).

**Examples:**
- `/write test.txt "Hello World"`

---

### `/mkdir [name]`
Create a new directory.

---

### `/delete [path]`
Delete a file or directory.

---

## Web Browsing

### `/browse [url]`
Open a URL in the browser for visual analysis.

**Examples:**
- `/browse https://github.com`
- `/browse https://youtube.com`

---

### `/screenshot`
Capture and analyze the current screen using Llava vision.

---

## Voice Commands

### Voice Input ( microphone button )
- Toggle voice input on/off
- Uses Whisper for speech-to-text
- Requires microphone permissions

---

## Quick Commands (Chip Buttons)

The frontend provides clickable chip buttons for common actions:
- `◈ LEADS` - Opens lead generation
- `◈ SEARCH` - Opens web search
- `◈ AUDIT` - Opens website audit
- `◈ BROWSE` - Opens browser

---

## Provider Fallback Order

Jarvis uses function calling for intelligent tool execution:

### Local Models (Ollama)
- **functiongemma** - Primary model with native function calling (300MB)
- **qwen3.5:0.8b** - Fast model for simple chat
- **gemma4:e2b** - Large model for complex reasoning
- **llava:7b** - Vision model for screen analysis

### Cloud Providers (fallback)
1. **Groq** - Fast (llama-3.1-8b-instant)
2. **Gemini** - gemini-2.0-flash
3. **OpenRouter** - google/gemini-2.0-flash-001

The AgentEngine uses functiongemma for actual tool execution, with cloud providers as backup.

---

## Configuration

### Environment Variables
- `GROQ_API_KEY` - Groq API key
- `GEMINI_API_KEY` - Google Gemini API key
- `OPENROUTER_API_KEY` - OpenRouter API key
- `OLLAMA_ENDPOINT` - Local Ollama server (default: http://localhost:11434)

### Feature Toggles
- `WHISPER_ENABLED` - Enable voice input
- `SCREEN_ENABLED` - Enable screen capture

---

## Tips

1. **Use natural language** - Jarvis understands commands like "Find leads in SaaS" without needing `/leads`
2. **Mention quantities** - "Find 5 leads..." gets more specific results
3. **Specify location** - Adding "in [city]" improves lead quality
4. **Use the chips** - Quick-fill buttons help with command formatting
5. **Voice input** - Click the microphone for hands-free commands

---

*Last updated: 2024*
*Jarvis AI Assistant - Mark VII*