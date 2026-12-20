// The installed method packs, in menu order (the first is the default). Data only, no protocol
// import, so shared/protocol.js can build its type unions from it without an import cycle.
// To add a method: write shared/methods/<id>.js (and server/methods/<id>.js), then list it here.

import futures from './futures.js';
import decision from './decision.js';
import research from './research.js';

export const PACKS = [futures, decision, research];
