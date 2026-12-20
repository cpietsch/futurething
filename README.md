# Futurescape

Futurescape turns one sentence ("What if every neighbourhood had a library of things by 2040?") into a map of possible futures: a quiet chat on the left, a 3D helix of claims on the right that grows downwards from today while several agents write to it at once. Every causal link names the condition it rests on, so a participant can dispute one link, change one assumption and compare which consequences still follow (see `docs/concept.md`).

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
| `FIREWORKS_API_KEY` | Fireworks key. In this sandbox a proxy injects it; the default header value is a placeholder. |
| `NODE_USE_ENV_PROXY=1` | Required for Node's `fetch` to go through the HTTPS proxy. The npm scripts set it; without it Fireworks answers 401. |
| `FS_MODEL_FAST` | Model for proposals (default `accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast`; falls back to `accounts/fireworks/models/deepseek-v4p1-flash`). |
| `FS_MODEL_SMART` | Model for framing, critique and summaries (default `accounts/fireworks/routers/kimi-k3p1-pro-ultrafast`, a preview; falls back to DeepSeek ultra-fast, then `accounts/fireworks/models/glm-5p3`). |
| `FS_FIRST_TOKEN_MS` | A model silent this long is skipped for the next in its tier's chain (default 6000). A 404, 429 or 5xx also moves down the chain. |
| `FS_MOCK=1` | Use the mock LLM. |
| `PORT` | HTTP port (default 8787). `FS_DATA_DIR` moves the session files (default `data/`). |

A session lives at `/?s=<id>` and is saved to `data/<id>.jsonl`; reloading or sharing the link reopens it.

## Architecture

- `shared/protocol.js` — the contract: node types, verbs, ops, envelopes, chat and WebSocket messages, agent NDJSON lines.
- `server/index.js` — static files, WebSocket hub on `/ws`, one session (store + orchestrator) per id, 16 ms op batching.
- `server/persist.js` — append-only JSONL per session; restore on restart.
- `server/graph.js`, `server/graph-ops.js` — `GraphStore`: the only way the graph changes; validates every op (a causal link needs `because` plus assumptions or evidence), permissions (agents cannot overwrite human edits, act while paused, prefer or decide), idempotency, replay.
- `server/compare.js` — dependency walk (still holds / needs review / no longer follows) and comparison branches.
- `server/orchestrator.js`, `server/actions.js` — rounds (framing, Scout and Systems at once, Scenarios, Critic, hand-back), branch actions, pause, first-minute metrics. A chat message about one link is treated as a challenge to it.
- `server/agents.js`, `server/prompts.js` — per-agent tasks and prompts; turns each streamed NDJSON line into store ops.
- `server/llm.js`, `server/mock-llm.js` — streaming Fireworks client (retry, stall fallback, abort) and the deterministic mock.
- `public/app.js` — browser wiring; `store.js` client state from envelopes; `ws.js` socket with reconnect.
- `public/chat.js`, `threads.js` — conversation column and the thin threads from chat lines to the map.
- `public/inspector.js`, `compare-view.js`, `outline.js` — item card with branch controls, the flat Compare view, the text outline.
- `public/helix.js` + `public/helix/*` — the Three.js helix (contour strands, layout, labels, picking). `helix-stub.js` is a 2D fallback used only if the helix fails to load (or with `?helix=stub`).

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
- Flat-map unrolling of a selected neighbourhood, Futures Wheel, cone, scenario board and backcast timeline views.
- Show all now, Follow presenter, the Polak opening, clustering with counts at a distance, round summaries on the axis.
- Undo, threaded comments in the graph, retrieval/duplicate detection, exports (cards, handout, replay).
- Connect adds the proposed link straight away (as a proposal) instead of after a review step.
- Rate limiting, auth, dropping idle sessions from memory.
