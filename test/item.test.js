// What the card and the outline say about an item: its links sorted by meaning, its comments, the
// progress of what an agent was asked, and what comes back with it when it is put back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relations, commentsOn, progressOf, linksToRestore, count } from '../public/item.js';

const edge = (id, from, verb, to, extra = {}) => ({ id, from, to, verb, status: 'proposed', ...extra });
const ids = (list) => list.map((r) => r.id);

test('relations: why an item is there, what speaks for and against it, what it leads to', () => {
  const r = relations('b', [
    edge('e1', 'a', 'may_lead_to', 'b', { because: 'prices rise', assumptions: ['p'], evidence: ['s'] }),
    edge('e2', 'b', 'may_lead_to', 'c'),
    edge('e3', 'd', 'dampens', 'b', { because: 'habits' }),
    edge('e4', 'x', 'contradicts', 'b'),
    edge('e5', 'b', 'rests_on', 'q'),
    edge('e6', 'y', 'evidence_for', 'b'),
  ]);
  assert.deepEqual(r.from, [{ id: 'a', words: '', edge: 'e1', because: 'prices rise' }]);
  assert.deepEqual(ids(r.rests), ['p', 'q']);
  assert.deepEqual(ids(r.for), ['s', 'y']);
  assert.deepEqual(r.against.map((x) => [x.id, x.words]), [['d', 'dampened by'], ['x', '']]);
  assert.deepEqual(ids(r.leads), ['c']);
});

test('relations: an assumption lists each claim that rests on it once', () => {
  const r = relations('p', [
    edge('e1', 'a', 'may_lead_to', 'b', { assumptions: ['p'] }),
    edge('e2', 'c', 'may_lead_to', 'b', { assumptions: ['p'] }),
    edge('e3', 'd', 'rests_on', 'p'),
  ]);
  assert.deepEqual(ids(r.users), ['b', 'd']);
  assert.deepEqual(r.from, []);
});

test('relations: that an option answers the question is no news on its card, but it is on the question', () => {
  const list = [edge('e1', 'o', 'responds_to', 'idea')];
  assert.deepEqual(relations('o', list).from, []);
  assert.deepEqual(ids(relations('idea', list).leads), ['o']);
});

test('comments: what people wrote, without objections and without the requests the buttons send', () => {
  const it = { id: 'n1', text: 'Borrowing stays cheaper than buying after deposits', objections: [{ text: 'Not in our street' }] };
  const says = (text, selection = ['n1'], role = 'person') => ({ id: text, role, text, selection });
  const list = commentsOn(it, [
    says('Is that still true with a van?'),
    says('Note: ask the Leeds branch'),
    says('Not in our street'),
    says('Expand: Borrowing stays cheaper than buying after deposits'),
    says('Compare: what if borrowing cost more'),
    says('What if borrowing cost more?'),
    says('Show a day in “Borrowing stays cheaper than buying after deposits”'),
    says('How could “Borrowing stays cheaper than buying after deposits” fail?'),
    says('How could we check “Borrowing stays cheaper than buying after deposits”?'),
    says('I doubt that “borrowing stays cheaper than buying after deposits” here'),
    says('About something else', ['n2']),
    says('An agent answers', ['n1'], 'agent'),
  ], [{ replacement: 'Borrowing cost more.' }]);
  assert.deepEqual(list.map((m) => m.text), ['Is that still true with a van?', 'Note: ask the Leeds branch', 'I doubt that “borrowing stays cheaper than buying after deposits” here']);
});

test('comments on a link leave out the requests about "this link"', () => {
  const list = commentsOn({ id: 'e1', from: 'a', to: 'b' }, [
    { role: 'person', text: 'Critique: this link', selection: ['e1'] },
    { role: 'person', text: 'I saw this happen', selection: ['e1'] },
  ]);
  assert.deepEqual(list.map((m) => m.text), ['I saw this happen']);
});

test('progress: from sent to what was added, or that nobody could answer', () => {
  const items = { n1: { id: 'n1' }, n2: { id: 'n2' }, e1: { id: 'e1', from: 'n1' } };
  const item = (id) => items[id] || null;
  const asked = { id: 'm1', role: 'person', clientId: 'c1', round: 4 };
  const line = (state, contributions = [], id = 'm2') => ({ id, role: 'agent', round: 4, state, contributions, author: { name: 'Systems' } });
  assert.equal(progressOf('c1', [], item).state, 'sent');
  assert.equal(progressOf('c1', [asked, { ...line('done'), round: 3 }], item).state, 'sent');
  assert.deepEqual(progressOf('c1', [asked, line('streaming', ['n1'])], item), { state: 'busy', who: 'Systems', message: 'm2', items: 1, links: 0 });
  assert.deepEqual(progressOf('c1', [asked, line('done', ['n1', 'n2', 'e1', 'gone'])], item), { state: 'done', who: 'Systems', message: 'm2', items: 2, links: 1 });
  assert.equal(progressOf('c1', [asked, line('error')], item).state, 'failed');
  assert.equal(progressOf('c1', [asked, line('error'), line('done', ['n1'], 'm3')], item).state, 'done');
});

test('putting an item back brings its removed links back, where the other end is still there', () => {
  const items = { a: { status: 'superseded' }, b: { status: 'proposed' }, c: { status: 'superseded' }, d: { status: 'held' } };
  const gone = { status: 'superseded' };
  const list = [edge('e1', 'a', 'may_lead_to', 'b', gone), edge('e2', 'c', 'may_lead_to', 'a', gone), edge('e3', 'a', 'affects', 'd', gone), edge('e4', 'a', 'affects', 'b'), edge('e5', 'b', 'affects', 'c', gone)];
  assert.deepEqual(linksToRestore('a', list, (id) => items[id]), ['e1']);
});

test('count', () => { assert.equal(count(1, 'item'), '1 item'); assert.equal(count(3, 'item'), '3 items'); });
