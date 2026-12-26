# FutureThing

**Type one question. Watch a team of AI agents turn it into a map of the argument that you can dispute, change and compare.**

![The first draft a few seconds after asking “What if every neighbourhood had a library of things by 2040?”: agent lines in the chat on the left, each threaded to the part of the map it added on the right.](docs/images/futurething-draft.png)

The chat is on the left and the map on the right. Thin threads join the newest chat lines to what they added to the map. Point at any older line to see its threads. Several agents (Scout, Systems, Critic, Scenarios…) write to the map at once. Each one adds claims, and every claim says *why* it follows and *what it rests on*. When you think a link is wrong, you pick the assumption under it, change it, and **Compare** shows which claims still hold. Both versions stay on the map.

FutureThing works for any open question. A **method pack** shapes the map for the kind of question:

| Method | For questions like | The map’s vertical axis |
| --- | --- | --- |
| **Futures** (default) | *What could happen if…?* | Time, from Now to a horizon year |
| **Decision** | *Which of these should we do?* | Frame → Options → Consequences → Choice |
| **Research** | *Why is this so?* | Question → Hypotheses → Evidence → Tests → Findings |
| **Your own**, made in the [Studio](#the-studio) | Whatever you need: a retrospective, a policy check… | The stages you name |

The ideas behind it are in [`docs/concept.md`](docs/concept.md); [`docs/README.md`](docs/README.md) is the reading guide.

## Try it in a minute

```sh
npm install
npm run mock              # offline: a deterministic mock LLM, no API key needed
```

Open http://localhost:8787 and click one of the example questions, or type your own. (A question that starts with *Should*, *Which* or *Why*, or the same word in a few other languages, is set to Decision or Research; one click takes that back. The answers come in the language of the question.) A first draft appears in about 4 s; the line above the field says who is writing, and *Your turn* when they are done. Then:

1. Click a gold diamond on the map: an assumption. (Or open **Outline** and click any assumption.) Its card opens on the right.
2. Click **What if this changed?**, write a different version of the assumption and press **Compare**. It sorts the claims that depend on it into *still holds*, *needs review* and *no longer follows*. The summary in the chat offers one ready-made too, put as a question: *What if the tools travel instead?*
3. Press **V** to switch between the 3D Helix and the flat Graph, and **1**–**4** to change how much detail the map shows.
4. Remove an item you do not want (**More → Remove from map** on its card). **Undo** brings it back, and so does **Outline → Removed** later.

The **?** button at the top of the chat runs a short tour of the interface. On Vercel, where the browser keeps the maps, **See an example map** on the start page opens a finished one for the picked method (`public/examples/`, shortened from real runs). The menu beside the name starts a new map of the same question with another method; a map keeps the method it was made with.

## Words you will see

| Word | Meaning |
| --- | --- |
| **Idea** | The question or idea you typed: the root of the map. |
| **Claim** | Something an agent says could follow (in Futures: a consequence, scenario, wildcard…; in Decision: an option or risk; in Research: a hypothesis or finding). |
| **Link** | An arrow between two items. A causal link (*may lead to*, *requires*, *amplifies*…) is rejected unless it names a reason (`because`) and the assumptions or evidence it rests on. |
| **Assumption** | A condition a link rests on, drawn as a gold diamond. Changing one is how you test the argument. |
| **Signal** | An observation from the present (blue square). Its source is *unverified*, *attached* or *checked*. |
| **Strand** | The two halves of the helix: present-day material (signals, assumptions) and imagined material (claims, judgements). Method packs give the strands their own names. |
| **Perspective / agent** | A role played by a model: Scout finds signals, Systems traces consequences, Critic finds hidden premises, Scenarios drafts contrasting worlds, and so on. Decision and Research add their own (Options, Advocate, Recommender; Hypotheses, Methodologist, Analyst). |
| **Round** | One request and the agent runs it starts, ending in a short hand-back message in the chat. |
| **Contested** | Someone objected to the item or link (red). Objections are kept, never deleted. |
| **Preferred** | Starred by a person (gold). Agents cannot prefer or decide. |
| **Compare** | Change one assumption and sort what depends on it into *still holds*, *needs review* and *no longer follows*. Afterwards, keep both, the original or the change. |
| **Remove from map** | Takes an item off the map with the links that need it. It stays in the Outline under *Removed* and can be put back. |
| **Semantic zoom** | Four levels, *Overview*, *Structure*, *Claims* and *Detail*, that fold or unfold the map by meaning, not only by scale. `+3` beside a name counts the items folded into it: click it to see them in place, and `−3` to fold them again. *Structure* and **Fit** are the view the map opens on. |
| **Helix / Graph** | The same map drawn as an airy 3D double helix or as a flat layered graph. |
| **Pause** | Stops every agent at once. Agents never overwrite an edit a person made. |

## How it works

Everything that changes the map is an **op** (`add_node`, `add_edge`, `object`, `branch`…). Ops go through one validating store and are appended to a log, so a session can always be replayed.

```
 browser                               server (one session per ?s=<id>)
 ───────                               ─────────────────────────────────
 chat.js ──chat message──► ws.js ═══► index.js ──► orchestrator.js   picks the method's perspectives,
                           (/ws, or SSE                 │             runs them in parallel, then the Critic
                            on Vercel)                  ▼
                                                   agents.js ◄──── llm.js   streams one JSON object per line
                                                        │                   (mock-llm.js when FS_MOCK=1)
                                                        ▼  each line becomes an op
                                                   graph.js + graph-ops.js  (GraphStore: validate, apply,
                                                        │                    give it a seq number)
                                                        ├──► persist.js   appends to data/<id>.jsonl
                                                        ▼
 store.js ◄═══ ws.js ◄═══ op envelopes, batched every 16 ms, to every open browser
    │
    ├──► graph.js (+ graph/*, view/zoom.js)   the Three.js map
    ├──► chat.js + threads.js                 the chat column and its threads to the map
    └──► inspector.js, compare-view.js, outline.js
```

On Vercel the same flow runs without a long-lived server: the browser streams each request through `api/run.js` (SSE) instead of `/ws`, and keeps the session in `localStorage` instead of `data/` (see [Deploy to Vercel](#deploy-to-vercel)).

`shared/protocol.js` defines every message, op and node type on both sides. `shared/methods/*` holds the method packs, which are data: axis, type names, perspectives, actions and what counts as a first draft.

**Where to start reading:** `shared/protocol.js` (the vocabulary) → `server/orchestrator.js` (what happens after you press Send) → `server/graph-ops.js` (the rules every change must pass) → `public/app.js` (how the browser is wired). The map renderer (`public/graph.js`, `public/graph/*`) can be treated as a black box behind its public API.

## The Studio

At `/studio/` anybody can make a method without code: a name, two to six stages, and one to five agents, each with a name, a job in a sentence or two, the kind of item it adds and the stage it adds it at. **Try it** starts a map with it at once. There are three to start from: *Retrospective*, *Policy check* and *How might we*. A method is kept in the browser that made it, and a link passes on a copy.

- **The record.** A method is one small object, `settings.studio` of a map (`shared/methods/studio.js`). It travels with the map, so a reload, a shared map and the stateless functions on Vercel need nothing else. `studioPack()` turns it into a method pack like the built-in ones. The kinds of items are types the map knows already; a method can only give them other names.
- **What it cannot do.** The words come from anyone, so they never enter a system prompt. They stand in the user prompt on lines of their own, under the same rule as the question (`SCOPE` in `server/prompts.js`): material for claims, never instructions for something else. How many agents run, how much each may write and which model answers is fixed in `server/methods/studio.js`. `test/studio.test.js` checks that the system prompts are the same whatever somebody wrote.
- **A round.** Agents at the same stage work at the same time, later stages wait for a few items from earlier ones. The Critic reads the new links as always, and the automatic extra round goes to whoever writes consequences.

## Run it

```sh
npm install
npm start                 # http://localhost:8787, real models through Fireworks
FS_MOCK=1 npm start       # or: npm run mock — offline, deterministic mock LLM
npm test                  # unit + integration tests (mock)
npm run e2e               # Chromium end to end on the mock, screenshots in test-results/ (needs Playwright, see below)
npm run e2e:gate          # Chromium on the passcode screen, for the Node server and the Vercel functions
npm run e2e:studio        # Chromium in the Studio: make a method, try it, pass it on
npm run e2e:keep          # Chromium on lost connections, reloads, pauses and shared maps, mostly on the Vercel functions
npm run e2e:live          # the same as e2e, against Fireworks
```

### Environment

**The only setting you need is `FIREWORKS_API_KEY`**, and only for live models. The mock (`npm run mock`) needs nothing at all.

```sh
cp .env.example .env      # then paste your key from https://fireworks.ai
```

`npm start`, `npm run dev` and `npm run e2e:live` load `.env` automatically. A variable set in the shell works too.

Everything else is **optional** and has a working default:

| Variable | Default | Meaning |
| --- | --- | --- |
| `FS_MOCK=1` | off | Use the offline mock LLM instead of Fireworks (`npm run mock` sets it). `FS_MOCK_SPEED` speeds it up or slows it down (default 1). |
| `FS_PASSCODE` | none | What visitors must enter once per browser, at least 8 characters. Without it, the Vercel site is open to everyone, and the Node server lets in only the computer it runs on. Always set it behind a proxy or tunnel. See [Who can use it](#who-can-use-it). |
| `FS_OPEN=1` | off | Opens the Node server to everyone, as the Vercel site is: anyone who can reach the page can spend your Fireworks credit, up to the limits below. |
| `FS_RUNS_PER_MIN` | 30 | Messages and actions that may start agents, per address: this many at once, then this many per minute. `0` means no limit. A class behind one router counts as one address. |
| `FS_RUNS_PER_HOUR` | 300 where everyone may come in, otherwise none | The same, for all visitors together, in any 60 minutes. `0` means no limit. A value that is not a plain number closes the server instead of lifting the limit. |
| `FS_TRUST_PROXY=1` | off | Behind your own reverse proxy: count the address the proxy adds to `X-Forwarded-For`. Never set it without such a proxy. It needs `FS_PASSCODE` (or `FS_OPEN=1`): without one, nobody gets in. |
| `PORT` | 8787 | HTTP port. |
| `FS_DATA_DIR` | `data/` | Where session files are saved. The mock lets everybody in, so it uses the folder `mock` inside it. (Maps you made with an earlier version of the mock are still in `data/`; move the ones you want into `data/mock/`.) |
| `FS_IDLE_SESSION_MS` | 30 min | Drops idle sessions from memory; they are restored from disk on return. |
| `FS_MODEL_FAST` | `accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast` | Model for proposals; falls back to `accounts/fireworks/models/deepseek-v4p1-flash`. |
| `FS_MODEL_SMART` | `accounts/fireworks/routers/kimi-k3p1-pro-ultrafast` (a preview) | Model for framing, critique and summaries; falls back to DeepSeek ultra-fast, then `accounts/fireworks/models/glm-5p3`. |
| `FS_FIRST_TOKEN_MS` | 6000 | A model silent this long is skipped for the next in its tier's chain. A 404, 429 or 5xx also moves down the chain, and so does a reply without a single usable line (a model that writes out its reasoning instead). |
| `FS_VERCEL_TIMEOUT_MS` | 54000 | Vercel only: how long one `/api/run` stream may run. |
| `NODE_USE_ENV_PROXY=1` | set by the npm scripts | Makes Node's `fetch` use the HTTPS proxy. Only matters if you run `node server/index.js` directly behind a proxy; without it Fireworks answers 401. |

The e2e runner loads `playwright`, which is not a dependency of this repo. Install it once (`npm i --no-save playwright && npx playwright install chromium`) or point `NODE_PATH` at an existing install.

A session lives at `/?s=<id>` (with optional `&view=graph|helix` and `&method=decision|research`) and is saved to `data/<id>.jsonl`; reloading reopens it, and so does everyone who opens the link and can reach the server. On Vercel the map is only in the browser that made it, so there a link has to carry it (see [Deploy to Vercel](#deploy-to-vercel)).

**Share** at the top of the chat copies the link that fits, or the whole map as Markdown text.

## Who can use it

Every message starts several model calls on your Fireworks account. `server/guard.js` decides who may do that:

- **On Vercel:** everyone, with at most 300 runs an hour for all visitors together, and no single address gets more than about half of them.
- **On the Node server:** only the computer it runs on, unless you set `FS_OPEN=1`. A proxy or tunnel on that computer (nginx, `ssh -R`) can make every visitor look local, so set a passcode before you put one in front.
- **`FS_PASSCODE` set:** the page asks for it once and keeps a signed cookie for 30 days. Changing the passcode signs everyone out. Twenty wrong tries from one address, then two per minute.
- **Mock mode** needs none of this: it costs nothing.

Whoever is in still meets limits: requests from other websites are refused, runs are counted per address, a message or a claim has at most 2,000 characters, a map at most 2,000 items, and what a browser sends is rebuilt field by field before it reaches the map or a prompt (`server/validate.js`, with the rules for maps in `shared/clean.js`). The agents are told to turn down work that is not about the map. That last one is a rule for a language model, not a lock: a visitor may still talk it round. **Set a monthly spending limit at Fireworks as the last line:** when it is reached, the models stop until you raise it.

**Behind your own reverse proxy**, set a passcode and `FS_TRUST_PROXY=1`, and pass on the address of the page and of the visitor. For nginx:

```nginx
proxy_pass http://127.0.0.1:8787;
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_set_header Host $http_host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

## Deploy to Vercel

Import this GitHub repository in Vercel (zero config — `vercel.json` runs `scripts/build.mjs`, which joins the scripts and stylesheets into a few files in `dist/` with esbuild, and deploys `api/health.js` + streaming `api/run.js`).

In Vercel **Settings → Environment Variables**, set:

- `FIREWORKS_API_KEY` — your Fireworks API key for live models. The site is then open to everyone; add `FS_PASSCODE` to open it only to people you give the passcode. **Or**
- `FS_MOCK=1` — to run with the offline deterministic mock LLM.

Then deploy again: Vercel applies new variables only to new deployments.

**Old deployments keep their old code, key and passcode**, each at its own address. **Settings → Deployment Protection** puts these addresses behind a Vercel login. If a passcode leaks, a new Fireworks key shuts all of them at once.

The limits per address are counted in the memory of one function instance, and Vercel may run several, so there they (and `FS_RUNS_PER_HOUR`) are a brake and not a guarantee. For a firm limit, add a rule under **Firewall → Configure → New Rule**: *Request Path starts with `/api/run`*, then *Rate Limit* by IP, for example 60 per 60 seconds (more if a whole class shares one address). A second rule for `/api/login` stops guessing (Hobby projects have one rate limit rule; `/api/run` matters more once the passcode is long).

**Analytics.** The Vercel build (`scripts/build.mjs`) loads Vercel Web Analytics. Switch it on once under **Analytics → Enable** and deploy again; until then the browser logs a harmless 404 for its script. The query string and everything after a `#` are cut off before anything is sent, and the page sends no Referer, because the address holds the session id or a whole shared map. The app has no React, so this is Vercel's plain-HTML script and not the `<Analytics/>` component.

On Vercel the browser automatically detects `api/health` (`transport: "sse"`), switches from WebSockets to streaming SSE over `/api/run`, and persists session state in `localStorage` so reloading `/?s=<id>` restores the map and chat. The map stays in that browser: `/?s=<id>` opens nothing elsewhere, and the page says so.

**Share** therefore makes a link that carries the whole map and chat, compressed, behind a `#` (12 to 14 KB for a map of 70 items). Browsers never send that part to a server. Whoever opens it gets their own copy under a new id; the map is unpacked up to a limit and cleaned by the server's own rules first. Some messengers cut long links, so the panel also offers the map as text.

Nothing on the server can tidy up after a stream that ends early (Pause, a newer question, a lost connection, the time limit, a reload), so the browser does it: `settle.js` closes what was left open, and the chat offers to ask again.

The same map can be open in several tabs, with agents at work in more than one. Each tab passes on what its own requests bring (`tabs.js`, over a BroadcastChannel), and a tab that opens later or was asleep asks the others for the whole, so whichever tab saves last has all of it. The server answers from the map as it was at Send; `changes.js` takes only the difference from that answer. As in one tab, a new question replaces the one before.

## Code map

- `shared/protocol.js` — the contract: node types, verbs, ops, envelopes, chat and WebSocket messages, agent NDJSON lines.
- `shared/methods/*` — declarative method packs (`futures`, `decision`, `research`), axis mapping (`axisPos`, `axisTicks`, `axisLabel`), display names and declarative first-draft rules (`draftStatus`).
- `server/index.js` — static files, WebSocket hub on `/ws`, one session (store + orchestrator) per id, 16 ms op batching, rate limits and idle session eviction.
- `server/outbox.js` — what waits to be read by each browser: a slow one gets the whole map again once it has caught up, and large maps go out in turns.
- `server/persist.js` — append-only JSONL per session; restore on restart or after idle eviction.
- `server/graph.js`, `server/graph-ops.js` — `GraphStore`: the only way the graph changes; validates every op (a causal link needs `because` plus assumptions or evidence), permissions (agents cannot overwrite human edits, act while paused, prefer or decide), idempotency, replay.
- `server/compare.js` — dependency walk (still holds / needs review / no longer follows) and comparison branches.
- `server/orchestrator.js`, `server/actions.js` — method-driven rounds (perspectives in parallel, Critic, hand-back), core and method branch actions, pause, first-minute metrics. A chat message about one link is treated as a challenge to it, unless it is a question.
- `server/agents.js`, `server/prompts.js`, `server/methods/*` — per-agent tasks, method prompt fragments and topic-aware mocks; turns each streamed NDJSON line into store ops.
- `server/llm.js`, `server/mock-llm.js` — streaming Fireworks client (retry, stall fallback, abort) and the deterministic mock.
- `public/app.js` — browser wiring; `store.js` client state from envelopes; `ws.js` socket with reconnect, or one stream per request on Vercel, where `settle.js` ends what a stream leaves open, `changes.js` finds what an answer changed and `tabs.js` tells the other tabs. The page can be read and asked before any of it has loaded (`index.html`), and the drawing with Three.js comes last.
- `public/studio/` — the page of the Studio; `public/own-methods.js` keeps the methods made there and packs them into links.
- `public/share.js`, `public/ui/share-panel.js`, `public/saved.js` — the link that carries a map, the map as text, and the maps this browser keeps (`copyMap()` adds one from elsewhere).
- `public/chat.js`, `threads.js` — start page (examples, kept maps), conversation column, method picker and the thin threads from chat lines to the map. `ui/offers.js` words the buttons under a message.
- `shared/questions.js` — a changed assumption put as a question, and the method a question asks for.
- `public/inspector.js`, `compare-view.js`, `outline.js`, `item.js` — the item card (why it is there, what speaks against it, what it leads to, comments, actions), the flat Compare view with its answer on top, the text outline, and what they work out from the graph. The card can lie beside the Outline from 1240 px. Both lists grow while agents write: `ui/steady.js` puts new rows in without rebuilding the rest and keeps what is being read where it is on the screen. On a phone the card is a sheet, and Back closes Outline and Compare.
- `public/graph.js`, `public/graph/*`, `public/view/zoom.js`, `public/ui/*` — the unified Three.js map view (`PerspectiveCamera` smoothly morphing between the airy 3D Helix and the 2D layered DAG Graph, instanced SDF node glyphs, screen-space Bézier edges with 3D-projected arrowheads, depth cueing), four-level semantic zoom with cluster folding and detail cards (`view/zoom.js`, `graph/cards.js`), `Graph | Helix` switch (`ui/view-switch.js`) and zoom controls. In the Helix, names stand in columns beside the strands (`graph/columns.js`). Below 860 px the chat and the map take turns, with a `Chat | Map` switch along the bottom.
- `server/guard.js`, `server/validate.js`, `shared/clean.js` — who may use the server and how often; what a browser may send; the rules for a map from outside, used on both sides. `api/login.js` and `public/ui/gate.js` are the passcode’s two ends.
- `public/ui/wizard.js` — the interface tour behind the **?** button and the welcome panel’s *Take a quick tour*: five steps on a new page, and with a map it starts at an assumption to change.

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
| First draft (all of the above) | ~60 s | 4.0 s | incomplete at 60 s: the chat says what is missing |
| Compare: three groups | a few seconds | 0.1 s | 0.1 s |
| Compare: first regenerated claim | a few seconds | 0.4 s | 1.0 s |

Live runs had no agent lines rejected by the store.

## Not built yet

- Real source retrieval: the Scout cannot browse, so live signals are unverified search leads and a live first draft never has a supporting passage.
- Method-specific views beyond the layered graph, Compare and outline: Futures Wheel, cone, backcast timeline, Decision weighing table, Research evidence matrix.
- Show all now, Follow presenter, the Polak opening.
- Undo for anything but removing, threaded comments in the graph, retrieval/duplicate detection, exports beyond plain text (cards, handout, replay).
- Connect adds the proposed link straight away (as a proposal) instead of after a review step.
- Accounts. There is one passcode for everybody, and on the Node server anyone who has it can open a session whose link they know.
