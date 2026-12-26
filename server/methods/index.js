// Server half of the method packs: prompt fragments, method perspectives' tasks, the first-round
// plan, method actions, who replies to comments, and the hand-back suggestion. The shared half
// (types, axis, phases, draft) lives in shared/methods/*. A server method file:
//   id, context(settings) -> one sentence for every prompt,
//   tasks    { "<agent>:<task>": { agent, prompt, tier, limit, budgetMs, maxTokens } }
//   plan     [{ task, ask, limit?, focus?, showFocus?, extra?, wait?, once?, followup?, useFrame? }]
//   extra    optional step for draft mode's automatic extra round (default: systems on the frontier; null: no such round)
//   handback { kind, type, pick, name, label(name) }
//   replier  { [nodeType]: agentId }
//   actions  { [actionId]: { task, target?, targetOptional?, error?, say, limit, ask, extra?, withDetail? } }
//   prompts  { [promptKey]: (settings, helpers) => slots object (core personas) | full prompt string }

import futures from './futures.js';
import decision from './decision.js';
import research from './research.js';
import { methodOf } from '../../shared/methods/index.js';
import { STUDIO } from '../../shared/methods/studio.js';
import { studioServer } from './studio.js';

export const SERVER_METHODS = { futures, decision, research };

/** The server method for a settings object, a method id or a shared pack. */
export function serverMethod(settingsOrId) {
  const pack = methodOf(settingsOrId);
  return pack.id === STUDIO ? studioServer(pack) : SERVER_METHODS[pack.id] || futures;
}

export const DEFAULT_EXTRA = {
  task: 'systems:round', focus: 'frontier', limit: 4, showFocus: true,
  ask: 'Open a second ring: trace effects of the FOCUS consequences, and where honest one feedback loop.',
};
