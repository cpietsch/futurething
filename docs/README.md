# FutureThing docs

Start with the concept. It describes the core that every question shares, then points to the method chapters.

New to the project? Read the [project README](../README.md) first: it has a screenshot, a one-minute walkthrough, the words the interface uses and a diagram of how a message becomes a change on the map.

The project used to be called *Futurescape*. The archived concept and the design exploration in `design/` keep the old name on purpose; everywhere else it is FutureThing.

| File | What it is |
| --- | --- |
| [concept.md](concept.md) | The general concept, in layers. What FutureThing is for any open question; the core loop (a seed, perspectives in parallel, claims that name their conditions, “I don’t think that follows”, Compare, preserved disagreement); the seven design principles; the interface (chat and map, helix and tree, semantic zoom); the graph model; the agents; the live architecture and first-minute targets; what to test first. |
| [methods/futures.md](methods/futures.md) | **Futures**, the default method. What could happen: a time axis from Now to a horizon, scenarios, the futures cone, wildcards, backcasting and the three phases of *Designing Futures*. Worked example: a library of things in Berlin. |
| [methods/decision.md](methods/decision.md) | **Decision**. Weighing options: stages Frame, Options, Consequences, Choice; criteria, risks, a pre-mortem and a recommendation that says when it stops holding. Worked example: three village surgeries and a merger. |
| [methods/research.md](methods/research.md) | **Research**. An open question: stages Question, Hypotheses, Evidence, Tests, Findings; rival explanations, evidence for and against, tests that tell them apart. Worked example: why new warehouse staff leave. |
| [archive/concept-2026-12-20-futures.md](archive/concept-2026-12-20-futures.md) | The first concept, written for futures only. Kept unchanged. |
| [design/](design/) | Visual direction B, *Contour*: an organic double helix that carries a graph. A static page (`direction-b.dc.html`), a rendering (`direction-b.png`) and the geometry sketch behind it (`direction-b-geometry.js`). |

## Where the docs meet the code

| Concept | Code |
| --- | --- |
| Node types, families, verbs, operations, settings, the agent line format | `shared/protocol.js` |
| Method packs: axis, strand names, types, phases, perspectives, actions, first-draft rule, examples | `shared/methods/` |
| Every causal link names its conditions | `server/graph-ops.js` rejects a causal link without `because` and the premises or evidence it rests on |
| How Compare knows what depends on what | `server/compare.js` |
| Rounds, perspectives in parallel, the first-draft check | `server/orchestrator.js`, `server/agents.js`, `server/prompts.js` |

How to run the prototype, and the measured first-minute times, are in the [project README](../README.md). If a method chapter and its pack in `shared/methods/` disagree, treat it as a bug in one of them and fix it there.
