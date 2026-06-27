# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-file Iron Man HUD frontend (`index.html`) for the Jarvis AI assistant. It connects over WebSocket to the backend server at `ws://localhost:3001/ws`. No build step, no framework, no dependencies beyond Google Fonts.

## Serving it

```bash
# From the Jarvis project root:
npx serve -p 5555 claude_frontend

# Or open directly in a browser — it works as a file:// too,
# though WebSocket won't connect without the backend running.
```

Backend must be running for live commands:
```bash
bun run server   # starts ws://localhost:3001/ws
```

## Architecture

Everything lives in one `<script>` block at the bottom of `index.html`. There are no modules, no bundler, and no external JS files. The public API is a set of plain functions that agents can call directly.

### Startup flow

```
runBoot()          — plays the cinematic boot sequence
  └─ launch()      — called after boot overlay fades out
       ├─ buildWaveform()    — generates 28 waveform bars
       ├─ startParticles()   — starts canvas particle loop
       ├─ startUptime()      — ticks HH:MM:SS uptime counter
       ├─ animateVitals()    — randomises CPU/MEM/NET/GPU bars every 2.2s
       └─ connectWS()        — connects WebSocket, auto-retries every 4s
```

### WebSocket message contract

**Incoming (server → UI):** handled in `handleMsg(data)`:

| `data.type`      | What the UI does |
|-----------------|------------------|
| `connected`     | Adds a system message |
| `response`      | Hides typing, adds bot message, glitches panel |
| `thinking`      | Sets reactor to `processing`, shows typing label |
| `executing`     | Sets reactor to `processing`, adds a `think` message |
| `typing`        | Shows/hides typing indicator |
| `voice-input`   | Adds user message, sets reactor to `listening` |
| `visual-trigger`| Adds warning bot message |
| `error`         | Hides typing, adds system message |
| `pong`          | No-op |

**Outgoing (UI → server):**
```js
ws.send(JSON.stringify({ type: 'command', message: 'text here' }));
ws.send(JSON.stringify({ type: 'voice-toggle', enabled: true }));
```

## Functions agents can call or extend

### Reactor state machine
```js
setReactorState('idle')        // blue core, rings normal, waveform visible
setReactorState('listening')   // faster pulse + 3 expanding cyan rings
setReactorState('processing')  // core turns gold, inner ring accelerates
updateStatus('SCANNING')       // sets the text label below the reactor
```

### Chat messages
```js
addMsg('user',  'text')   // gold border — what the user said
addMsg('bot',   'text')   // cyan border — JARVIS response
addMsg('sys',   'text')   // dim white   — system/status notices
addMsg('think', 'text')   // gold dimmed — reasoning/execution steps
```

### Typing indicator
```js
showTyping('ANALYZING')   // shows animated dots + label
hideTyping()              // hides it
```

### Sending commands programmatically
```js
quickCmd('List files in current directory')  // sends immediately
prefill('Search the web for ')               // populates input, focuses it
```

### Panel glitch effect
```js
glitchPanel()   // briefly distorts the command panel (fires on bot response)
```

### Top-bar status labels
```js
document.getElementById('ws-label').textContent = 'ONLINE';
document.getElementById('ws-label').style.color = 'var(--green)';
document.getElementById('ai-label').textContent = 'AI: PROCESSING';
document.getElementById('sys-label').textContent = 'ALERT';
```

### Provider badges (left panel)
```js
// ids: p-gemini, p-openrouter, p-ollama
// classes: on (green), stb (gold), off (red)
const badge = document.getElementById('p-ollama');
badge.textContent = 'ONLINE';
badge.className = 'prov-badge on';
```

### Vitals bars (left panel)
```js
// fill ids: v-cpu, v-mem, v-net, v-gpu
// num  ids: n-cpu, n-mem, n-net, n-gpu
document.getElementById('v-cpu').style.width = '72%';
document.getElementById('n-cpu').textContent = '72%';
```

### Floating readouts (center stage)
```js
// ids: r1 (top-left), r2 (top-right), r3 (bottom-left), r4 (bottom-right)
document.getElementById('r1').innerHTML = 'HYDRA: ACTIVE<br>THREADS: 5';
```

### Ticker bar
```js
// Update the scrolling data strip at the bottom
document.getElementById('ticker-inner').textContent = 'your new ticker text';
```

## CSS design tokens

All colours are CSS custom properties on `:root`. Use these — do not hardcode hex values:

```css
--cyan       /* #00d4ff  — primary HUD colour */
--cyan-dim   /* rgba dim — panel backgrounds  */
--cyan-mid   /* rgba mid — borders            */
--gold       /* #ffd700  — accents, warnings  */
--red        /* #ff3366  — errors, danger     */
--green      /* #00ffaa  — online/success     */
--bg         /* #010810  — page background    */
--panel-bg   /* dark semi-transparent        */
--font-hud   /* Orbitron — headings, labels  */
--font-mono  /* Share Tech Mono — data/code  */
--font-body  /* Rajdhani — chat body text    */
```

## Adding new panels

Copy this pattern into `#left`, `#center`, or `#right`:

```html
<div class="panel" style="animation:panel-float 7s ease-in-out 1s infinite;">
  <div class="tl-corner"></div>
  <div class="panel-title">YOUR TITLE</div>
  <!-- content -->
</div>
```

The `.tl-corner` div renders the top-left gold bracket. The `panel::after` pseudo-element renders the bottom-right bracket automatically.

## Adding bottom-bar actions

```html
<div class="action" onclick="quickCmd('your command text')">
  <span class="action-icon">◈</span>
  <span class="action-lbl">Label</span>
</div>
```

## Adding quick-fill chips

```html
<div class="chip" onclick="prefill('prefix text ')">◈ NAME</div>
```
Insert into `#chips` in the HTML.

## Layout grid

```
#hud  (100vw × 100vh, grid rows: 58px | 1fr | 20px | 68px)
 ├─ #top-bar   (58px)
 ├─ #main      (1fr, grid columns: 262px | 1fr | 350px)
 │    ├─ #left    (navigation, vitals, providers)
 │    ├─ #center  (arc reactor, readouts, crosshairs)
 │    └─ #right   (command interface panel)
 ├─ #ticker    (20px scrolling data strip)
 └─ #bottom-bar (68px, 5 action tiles)
```

## Reactor CSS states

The reactor `#reactor` element gets a class set by `setReactorState()`. CSS rules keyed off these classes control all visual changes — no inline style overrides needed:

- `#reactor` (no class / `idle`) — steady blue core
- `#reactor.listening` — pulse rings expand, waveform activates
- `#reactor.processing` — core and inner ring turn gold
