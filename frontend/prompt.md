# JARVIS OS Frontend - Development Prompt

## Project Overview

Build a **premium AI assistant dashboard** called JARVIS OS - a futuristic, Iron Man-inspired interface for controlling a local AI assistant. The frontend connects via WebSocket to a backend server that processes AI commands using local Ollama models and cloud fallbacks.

---

## Tech Stack

- **Framework:** React 18 with Vite
- **Language:** TypeScript
- **Styling:** CSS (custom design system, no Tailwind)
- **State:** React hooks (useState, useEffect, useCallback)
- **Communication:** WebSocket (ws://localhost:3001/ws)
- **Build:** Vite (fast HMR, optimized builds)

---

## Design System

### Color Palette (Dark Theme)

```css
--bg: #050507           /* Near-black background */
--cyan: #00d4ff         /* Primary accent - cyan */
--gold: #ffd700         /* Secondary accent - gold */
--green: #00ffaa        /* Success/online states */
--red: #ff3366          /* Error/danger states */
--panel-bg: rgba(10,10,15,0.7)
--panel-border: rgba(255,255,255,0.06)
```

### Typography

- **Display Font:** Geist (headings, labels)
- **Body Font:** Plus Jakarta Sans (UI text)
- **Mono Font:** Space Mono (code, data)

### Animation

- **Easing:** `cubic-bezier(0.32, 0.72, 0, 1)` for fluid transitions
- **Page transitions:** Smooth fade/slide between tabs
- **Hover states:** Subtle transforms with 0.4s duration

---

## Core Features

### 1. WebSocket Connection
- Connect to `ws://localhost:3001/ws`
- Auto-reconnect on disconnect (4s delay)
- Handle incoming messages: `response`, `thinking`, `executing`, `error`, `connected`
- Send commands: `{ type: 'command', message: string }`

### 2. Text-to-Speech (TTS)
- Use Web Speech API (`SpeechSynthesisUtterance`)
- Speak bot responses automatically (unless muted)
- Rate: 1.1, Pitch: 0.95
- Mute toggle in top-right

### 3. Real-time Chat
- Send messages via WebSocket
- Display: user (gold), bot (cyan), sys (dim white)
- Auto-scroll to latest message
- Show typing indicator during processing

### 4. Navigation
- Top nav bar with tabs: Home, Voice, Monitor, Directory, Swarm, Settings
- Active tab highlighted with cyan background

---

## Page Structure

### 1. Home Page (`/`)
**Layout:** 2-column grid (280px sidebar | main)

**Left Sidebar:**
- System Status card with mini reactor (animated CSS)
- Vital bars: CPU, MEM, NET, GPU (progress bars with percentages)
- Provider status: OLLAMA, GROQ, GEMINI, OPENROUTER
- Quick action buttons: FILES, WEB, VOICE, SCREEN

**Main Content:**
- Scrollable message container
- Input form: text input + voice button + send button

### 2. Voice Page (`/voice`)
- Large animated visualizer (3 expanding rings + core pulse)
- "START LISTENING" / "STOP LISTENING" button
- Uses Web Speech API for voice input

### 3. Monitor Page (`/monitor`)
**Layout:** 2-column (main | sidebar)

**Main:**
- Sparkline canvas (real-time random data, gradient fill)
- Stats boxes: Active Models, Tasks Queued, Uptime

**Sidebar:**
- Agent Activity list with status dots

### 4. Directory Page (`/directory`)
**Layout:** 2-column (280px | main)

**Left:**
- Folder tree: Home, Documents, Downloads, Projects, Videos, Music

**Right:**
- File list with icons (📁 folders, 📄 files)

### 5. Swarm Page (`/swarm`)
**Layout:** 2-column (canvas | panel)

**Canvas:**
- Agent nodes with physics simulation (gravity + repulsion)
- Connection lines between agents
- Agent nodes: ORCHESTRATOR, RESEARCHER, CODE AGENT, ANALYST, MEMORY MGR, EXECUTOR
- Status colors: idle (cyan), active (green), busy (gold), complete (green)

**Panel:**
- Agent list with progress percentages
- Model Configuration:
  - Orchestrator dropdown (functiongemma, qwen2.5-coder, gemma4:e2b)
  - Researcher dropdown (qwen2.5-coder, dolphin-phi, gemma4:e2b)
  - Code Agent dropdown (gemma4:e2b, qwen2.5-coder, llama3.1:8b)
  - Max Agents input (1-10)
- "LAUNCH SWARM" button

### 6. Settings Page (`/settings`)
**Layout:** 2-column (nav | content)

**Left Nav:**
- 5 tabs: AI Providers, Voice, Display, Memory, Security

**Content (per tab):**

*AI Providers:*
- Default Model select
- Fast Model select
- Vision Model select
- Groq API Key input
- Gemini API Key input
- Cloud Fallback toggle

*Voice:*
- TTS Enabled toggle
- Speech Rate slider (0.5-2)
- STT Enabled toggle
- Language select

*Display:*
- Theme select (Dark/Light/Matrix)
- Animations toggle

*Memory:*
- Session Memory toggle
- Max History input

*Security:*
- Local Processing toggle
- Log Commands toggle

---

## Component Specifications

### Bezel Card
```css
.bezel-card {
  background: rgba(255,255,255,0.02);
  border: 1px solid var(--panel-border);
  border-radius: 24px;
  padding: 20px;
}
```

### Mini Reactor (Home Sidebar)
- 100px circle, 3 rings with CSS
- Pulse animation: 3s infinite

### Command Input
```css
.cmd-input {
  background: rgba(0,0,0,0.4);
  border: 1px solid var(--panel-border);
  border-radius: 24px;
  padding: 14px 20px;
}
```

### Toggle Switch
```css
.setting-toggle {
  width: 48px; height: 26px;
  border-radius: 13px;
  background: rgba(255,255,255,0.1);
}
.setting-toggle.active { background: var(--cyan); }
```

### Status Badges
```css
.status.online { background: var(--green); color: var(--bg); }
.status.stby { background: var(--gold); color: var(--bg); }
.status.off { background: var(--red); color: #fff; }
```

---

## Responsive Behavior

### Mobile (< 768px)
- Single column layout
- Hide left sidebar on Home
- Hide top nav center (use mobile-friendly nav)
- Stack all 2-column pages

---

## Integration Contract

### Server → Frontend Messages
```typescript
// Response
{ type: 'response', content: string }

// Thinking/Executing
{ type: 'thinking' | 'executing', message: string }

// Error
{ type: 'error', content: string }

// Connected
{ type: 'connected' }
```

### Frontend → Server Messages
```typescript
// Send command
{ type: 'command', message: string }
```

---

## Implementation Notes

1. Use `useWebSocket` custom hook for WS management
2. Separate page components in `src/pages/`
3. Use CSS variables for theming
4. Implement TTS in HomePage when receiving bot response
5. Use `dangerouslySetInnerHTML` for Settings tab content or build proper React components
6. Canvas physics should use requestAnimationFrame
7. Uptime counter in top bar updates every second

---

## Deliverable

A complete, working React application in `react-frontend/` folder that:
- ✅ Connects to backend WebSocket
- ✅ Sends/receives messages
- ✅ Implements all 6 pages
- ✅ Has TTS working
- ✅ Responsive design
- ✅ Matches the dark cyan/gold aesthetic