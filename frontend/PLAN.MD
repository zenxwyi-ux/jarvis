Plan approved
# Plan: JARVIS Multi-Page SPA

## Context
The frontend is a single monolithic Iron Man HUD page. The user wants 6 distinct pages inside the same SPA, with the Agent Swarm page as the centrepiece. All changes are to `claude_frontend/index.html` — no build step, no new files.

## Constraints (must not break)
- Backend-wired IDs listed below must remain in the DOM (hidden pages still exist in DOM tree; `getElementById` works regardless of `display:none`)
- All global JS function signatures stay identical
- CSS class names toggled by JS (`.listening`, `.processing`, `.glitch`, `.on`, `.off`, `.stb`, `.floating`, `.provider-*`) stay identical
- WebSocket contract unchanged

## Architecture

### Navigation
- Top-bar **center** becomes a horizontal tab strip: `HOME | VOICE | MONITOR | DIRECTORY | SWARM | SETTINGS`
- Status chips (`sys-label`, `ai-label`, `uptime`, `ws-label`) move to **top-bar right** alongside existing action buttons
- `navigateTo(page)` function: hides all `.page` divs, shows `#page-{name}`, updates active tab, triggers page-specific init

### Layout change
`#main` becomes a flex container with `position:relative; overflow:hidden`.  
Each `.page` is `position:absolute; inset:0; opacity:0; pointer-events:none` and transitions to `opacity:1; pointer-events:all` when `.active`. Smooth 200ms fade.

---

## Page Specifications

### 1. HOME (`#page-home`)
ChatGPT-style chat, two-column layout:

| Left sidebar 240px | Main chat area flex:1 |
|---|---|
| Providers panel: `#p-groq`, `#p-gemini`, `#p-openrouter`, `#p-ollama` | `#messages` (scrollable, max-width 760px centered) |
| Vitals panel: `#v-cpu`/`#n-cpu` etc. | `#typing` / `#typing-lbl` |
| Mini arc reactor (CSS-only, decorative) | `#cmd` input + `#send` + chips |
| Quick action tiles | `#cmd-panel` wrapper (for `glitchPanel()`) |

Messages use current `.msg.user/.bot/.sys/.think` styles. Input fixed at bottom of chat area.

### 2. VOICE (`#page-voice`)
Full-screen reactor stage:

- Full `#reactor` + `#reactor-glow` + `#core` + all 5 rings + `.pulse-ring` × 3 + `#waveform`
- `#status-text`, `#status-sub` below reactor
- Corner readouts `#r1`, `#r2`, `#r3`, `#r4` (all existing IDs preserved here)
- Floating resizable chatbox (bottom-right corner): its own small `<textarea>` input + a mini message echo panel. Sends via same `ws.send()`. `resize: both; min-width: 280px; min-height: 180px`.
- Reactor sized 380px on this page (slightly larger than current 340px)

### 3. MONITOR (`#page-monitor`)
3×2 CSS Grid of metric cards + a full-width sparkline area:

Row 1: CPU gauge | MEM gauge | NET gauge  
Row 2: GPU gauge | WS message count | Uptime ticker  
Bottom: Response-time sparkline chart (canvas, 60-point rolling history)

Each gauge reads from the existing `#v-cpu`, `#n-cpu` etc. elements via a shared `monitorTick()` interval, so the vitals IDs only need to live on HOME (no duplicate IDs). Monitor displays its own read-only span elements fed by the same values.

### 4. DIRECTORY (`#page-directory`)
Split-pane file browser:

- Left (220px): File tree (populated via `quickCmd('List the files in the current directory')` when page activates; parses bot response)
- Right (flex:1): File content viewer + simple terminal-style output log
- Input at bottom: path navigation + open-file command

### 5. SWARM (`#page-swarm`) — hero page
Full-page canvas force-directed graph:

**Layout:** Left sidebar 210px | Canvas flex:1 (full height) | Bottom info strip 90px when agent selected

**Canvas algorithm (Neural Sovereignty philosophy):**
- Each agent: `{id, name, model, status, task, progress, x, y, vx, vy, seed}`
- Forces: pairwise repulsion (`k=8000/d²`), spring attraction along edges (`k=0.04, rest=180px`), weak centre gravity (`0.003`)
- Damping: `0.88` per tick → organic settling
- Rendering each agent as **micro arc reactor**: 2 concentric rings (opposite spin, speed seeded per agent), pulsing radial-gradient core
- Ring/core colour by status: `idle=cyan`, `active=gold`, `busy=orange`, `error=red`, `complete=green`
- Connections: quadratic Bézier curves, animated luminous data packets (`t` 0→1 at 0.008/frame, randomly spawned)
- Canvas resizes with window; animation loop starts on page activate, pauses when leaving page

**Left sidebar:**
- Agent cards (name, model, status dot)
- `[+ SPAWN AGENT]` button — opens a small form (name, model select)
- Status filter tabs

**Sample agents on first load:**
```
ORCHESTRATOR (claude-sonnet) → active
RESEARCHER   (gemini-flash)  → busy
CODE AGENT   (claude-haiku)  → idle
ANALYST      (gpt-4o)        → active
MEMORY MGR   (ollama-gemma)  → idle
EXECUTOR     (groq-mixtral)  → complete
```
Default connections: orchestrator → all others; researcher → analyst; analyst → executor.

**Bottom strip (on agent select):** name, model, status, task description, progress bar.

### 6. SETTINGS (`#page-settings`)
3-column card grid:

- **Connection**: WS URL input (editable, `Reconnect` button), reconnect interval
- **Voice**: TTS toggle, speed slider, pitch slider, preferred voice select
- **Display**: Scanline toggle, particle count, vignette toggle, colour theme (cyan/gold/green)
- **Reactor**: Ring speed multiplier slider, glow intensity
- **Providers**: Manual status override for each provider badge
- **About**: Version info, uptime, system info

---

## Backend-Wired ID Placement Summary

| ID(s) | Page |
|---|---|
| `ws-label`, `ws-badge`, `sys-label`, `ai-label`, `uptime`, `voice-btn`, `mic-btn`, `mute-btn` | Top bar (always visible) |
| `ticker-inner` | Ticker strip (always visible) |
| `messages`, `cmd`, `typing`, `typing-lbl`, `cmd-panel`, `p-groq`, `p-gemini`, `p-openrouter`, `p-ollama`, `v-cpu/mem/net/gpu`, `n-cpu/mem/net/gpu` | `#page-home` |
| `reactor`, `reactor-glow`, `core`, `waveform`, `status-text`, `status-sub`, `r1`, `r2`, `r3`, `r4` | `#page-voice` |

All other pages use new IDs and are not backend-wired.

---

## JS Changes

### New functions
```js
navigateTo(page)         // page routing + swarm lifecycle
initSwarm()              // build canvas, agents, start RAF loop
swarmTick(dt)            // force physics update
swarmDraw(t)             // canvas render (agents + connections + packets)
drawAgentNode(ctx, agent, t)   // mini arc reactor per agent
spawnAgent(name, model)  // add new agent node
selectAgent(id)          // update bottom info strip
monitorTick()            // feed monitor page read-only displays
submitVoiceCmd()         // send from VOICE page chatbox
```

### Modified functions
- `launch()`: add `navigateTo('home')` + `initMonitor()`
- `nav()`: replaced by `navigateTo()` (old `nav()` becomes a thin wrapper)
- Top-bar HTML: replace `.top-center` chips with nav tab strip; move status chips right

### Preserved unchanged
All existing functions: `setReactorState`, `addMsg`, `showTyping`, `hideTyping`, `quickCmd`, `prefill`, `glitchPanel`, `updateStatus`, `setProvider`, `submitCmd`, `connectWS`, `handleMsg`, `toggleVoice`, `toggleMic`, `toggleMute`, `toggleLeft`, `makeDraggable`, `dockPanel`, `showPopup`, `closePopup`, `startParticles`, `animateVitals`, `buildWaveform`, `startUptime`, `speakText`, `speakText`, `runBoot`.

---

## Critical Files
- **Modify:** `E:\backups\coding-projects\Jarvis\claude_frontend\index.html` (full rewrite, ~2800 lines)
- **Reference:** `E:\backups\coding-projects\Jarvis\claude_frontend\CLAUDE.md` (ID/function contract)
- **Reference:** `E:\backups\coding-projects\Jarvis\claude_frontend\PHILOSOPHY.md` (aesthetic guide)

---

## Verification
1. Open `index.html` in browser (file:// or `npx serve -p 5555`)
2. Boot sequence plays → lands on HOME tab
3. Click each tab → correct page renders, no layout breaks
4. Type a message on HOME → reactor state changes visible (even on other pages if navigated)
5. Switch to VOICE → reactor visuals render, floating chatbox works, draggable + resizable
6. Switch to SWARM → force graph animates, agent nodes spin as micro reactors, data packets travel edges
7. Resize window → canvas redraws, layout holds at 768px and 400px
8. Start backend (`bun run server`) → WS connects, messages appear on HOME, provider badge updates