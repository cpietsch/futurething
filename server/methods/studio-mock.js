// Mock script for the agents of a method made in the Studio: a few items of the kind their TASK names.
import { cap, clip, ofType } from './mock-core.js';
import { RESEARCH } from './research-mock.js';

const LINK = {
  option: ['responds_to', true], hypothesis: ['responds_to', true], consequence: ['may_lead_to', false], risk: ['may_lead_to', false], signal: ['evidence_for', true],
  stakeholder: ['affects', false], criterion: ['part_of', true], tension: ['contradicts', true], test: ['tests', true], finding: ['favours', true], recommendation: ['favours', true], action: ['part_of', true],
};

function work(p) {
  const [, type = 'option', stage = 1] = p.task.match(/type "(\w+)" at stage (\d+)/) || [];
  const [verb, fromItem] = LINK[type];
  const t = p.t, what = cap(p.kind || type);
  const to = p.focus.filter((id) => p.map.some((m) => m.id === id)), had = ofType(p, type).length;
  const texts = [`${cap(t.lex.people[0])} start with one ${t.lex.unit}`, `${cap(t.lex.providers)} share the work for ${clip(t.subject, 50)}`, `${cap(t.lex.people[1])} get a say before anything changes`];
  return [...texts.slice(0, p.limit || 3).flatMap((text, i) => {
    const target = to[i % (to.length || 1)] || 'idea', ends = fromItem ? { from: `x${i}`, to: type === 'criterion' ? 'idea' : target } : { from: target, to: `x${i}` };
    return [
      { t: 'node', ref: `a${i}`, type: 'assumption', text: `${what} ${had + i + 1} only works if ${t.lex.people[(i + had) % 3]} have the time` },
      { t: 'node', ref: `x${i}`, type, text: `${what} ${had + i + 1}: ${text}`, stage: Number(stage), ...(type === 'signal' ? { lead: true, source: { publisher: 'Example Institute', location: `Search: ${t.subject}` } } : {}) },
      { t: 'edge', ...ends, verb, because: 'It takes up the point where people feel it first.', ...(type === 'signal' ? {} : { assumes: [`a${i}`] }) },
      { t: 'edge', from: `x${i}`, to: `a${i}`, verb: 'rests_on', because: 'Without that time nothing comes of it.' },
    ];
  }), { t: 'say', text: `${what}: ${texts[0]}.` }];
}

export const STUDIO_SCRIPTS = Object.fromEntries([['orchestrator:frame', RESEARCH['orchestrator:frame']], ...[1, 2, 3, 4, 5].map((i) => [`member${i}:work`, work])]);
