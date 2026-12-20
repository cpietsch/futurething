# FutureThing

FutureThing turns one sentence into a shared map of an open question: a quiet chat on the left, a living map of claims on the right (switchable between an airy 3D Helix and a 2D layered Graph, built with Three.js, with four semantic zoom levels) while several agents write to it at once. Three method packs sit on top of one general core — **Futures** (the default, on a time axis), **Decision** (stages: Frame → Options → Consequences → Choice) and **Research** (stages: Question → Hypotheses → Evidence → Tests → Findings). Every causal link names the condition it rests on, so a participant can dispute one link, change one assumption and compare which consequences still follow (see `docs/concept.md` and `docs/README.md`).

## Run it

```sh
npm install
npm start                 # http://localhost:8787, real models through Fireworks
FS_MOCK=1 npm start       # or: npm run mock — offline, deterministic mock LLM
npm test                  # unit + integration tests (mock)
npm run e2e               # Chromium end to end on the mock, screenshots in test-results/
npm run e2e:live          # the same against Fireworks
```

Environment:

| Variable | Meaning |
| --- | --- |
| `FIREWORKS_API_KEY` | Fireworks key (set in `.env` or the shell; loaded automatically by `npm start`, `npm run dev`, `npm run e2e:live`). |
| `NODE_USE_ENV_PROXY=1` | Required for Node's `fetch` to go through the HTTPS proxy. The npm scripts set it; without it Fireworks answers 401. |
| `FS_MODEL_FAST` | Model for proposals (default `accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast`; falls back to `accounts/fireworks/models/deepseek-v4p1-flash`). |
| `FS_MODEL_SMART` | Model for framing, critique and summaries (default `accounts/fireworks/routers/kimi-k3p1-pro-ultrafast`, a preview; falls back to DeepSeek ultra-fast, then `accounts/fireworks/models/glm-5p3`). |
| `FS_FIRST_TOKEN_MS` | A model silent this long is skipped for the next in its tier's chain (default 6000). A 404, 429 or 5xx also moves down the chain. |
| `FS_MOCK=1` | Use the mock LLM. |
| `PORT` | HTTP port (default 8787). `FS_DATA_DIR` moves the session files (default `data/`). `FS_IDLE_SESSION_MS` drops idle sessions from memory (default 30 min, restored from disk on return). |

A session lives at `/?s=<id>` (with optional `&view=graph|helix` and `&method=decision|research`) and is saved to `data/<id>.jsonl`; reloading or sharing the link reopens it.

## Deploy to Vercel

Import this GitHub repository in Vercel (zero config — `vercel.json` builds static assets into `dist/` and deploys `api/health.js` + streaming `api/run.js`).

In Vercel **Settings → Environment Variables**, set:

- `FIREWORKS_API_KEY` — your Fireworks API key for live models, **or**
- `FS_MOCK=1` — to run with the offline deterministic mock LLM.

On Vercel the browser automatically detects `api/health` (`transport: "sse"`), switches from WebSockets to streaming SSE over `/api/run`, and persists session state in `localStorage` so reloading `/?s=<id>` restores the map and chat.

## Architecture

- `shared/protocol.js` — the contract: node types, verbs, ops, envelopes, chat and WebSocket messages, agent NDJSON lines.
- `shared/methods/*` — declarative method packs (`futures`, `decision`, `research`), axis mapping (`axisPos`, `axisTicks`, `axisLabel`), display names and declarative first-draft rules (`draftStatus`).
- `server/index.js` — static files, WebSocket hub on `/ws`, one session (store + orchestrator) per id, 16 ms op batching, per-client rate limiting and idle session eviction.
- `server/persist.js` — append-only JSONL per session; restore on restart or after idle eviction.
- `server/graph.js`, `server/graph-ops.js` — `GraphStore`: the only way the graph changes; validates every op (a causal link needs `because` plus assumptions or evidence), permissions (agents cannot overwrite human edits, act while paused, prefer or decide), idempotency, replay.
- `server/compare.js` — dependency walk (still holds / needs review / no longer follows) and comparison branches.
- `server/orchestrator.js`, `server/actions.js` — method-driven rounds (perspectives in parallel, Critic, hand-back), core and method branch actions, pause, first-minute metrics. A chat message about one link is treated as a challenge to it.
- `server/agents.js`, `server/prompts.js`, `server/methods/*` — per-agent tasks, method prompt fragments and topic-aware mocks; turns each streamed NDJSON line into store ops.
- `server/llm.js`, `server/mock-llm.js` — streaming Fireworks client (retry, stall fallback, abort) and the deterministic mock.
- `public/app.js` — browser wiring; `store.js` client state from envelopes; `ws.js` socket with reconnect.
- `public/chat.js`, `threads.js` — conversation column, method picker and the thin threads from chat lines to the map.
- `public/inspector.js`, `compare-view.js`, `outline.js` — item card with core and method controls, the flat Compare view, the text outline.
- `public/graph.js`, `public/graph/*`, `public/view/zoom.js`, `public/ui/*` — the unified Three.js map view (`PerspectiveCamera` smoothly morphing between the airy 3D Helix and the 2D layered DAG Graph, instanced SDF node glyphs, screen-space Bézier edges with 3D-projected arrowheads, depth cueing), four-level semantic zoom with cluster folding and detail cards (`view/zoom.js`, `graph/cards.js`), `Graph | Helix` switch (`ui/view-switch.js`) and zoom controls.

## The first minute

Measured from Send to what is on screen (Chromium at 1440×900, software WebGL). Targets from the concept.

| Milestone | Target | Mock (`npm run e2e`) | Live (Fireworks, 20 Dec 2026) |
| --- | --- | --- | --- |
| Idea visible | immediately | 11 ms | 10–13 ms |
| First contribution in chat | ~1 s | 0.35 s | 0.95–1.2 s |
| First contribution on the map | ~1 s | 0.6 s | 1.5 s |
| Chain of two consequences | — | 1.4 s | 3.1 s |
| Four scenarios at one horizon | — | 4.0 s | 7.4 s |
| A challenge to an assumption | — | 1.9 s | 9.2 s |
| Signal with a supporting passage | — | 0.35 s | not reached (Scout gives search leads) |
| First draft (all of the above) | ~60 s | 4.0 s | incomplete at 60 s: shown in chat as missing |
| Compare: three groups | a few seconds | 0.1 s | 0.1 s |
| Compare: first regenerated claim | a few seconds | 0.4 s | 1.0 s |

Live runs had no agent lines rejected by the store.

## Not built yet

- Real source retrieval: the Scout cannot browse, so live signals are unverified search leads and a live first draft never has a supporting passage.
- Method-specific views beyond the layered graph, Compare and outline: Futures Wheel, cone, backcast timeline, Decision weighing table, Research evidence matrix.
- Show all now, Follow presenter, the Polak opening.
- Undo, threaded comments in the graph, retrieval/duplicate detection, exports (cards, handout, replay).
- Connect adds the proposed link straight away (as a proposal) instead of after a review step.
- Auth / access control.
