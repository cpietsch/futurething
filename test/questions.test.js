// Words made from questions and claims (shared/questions.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whatIf, guessMethod } from '../shared/questions.js';

test('a changed premise reads as a question; names keep their capital', () => {
  assert.equal(whatIf('The service comes to them.'), 'What if the service comes to them?');
  assert.equal(whatIf('What if remaining members object?'), 'What if remaining members object?');
  const map = ['Borrowing stays cheaper after deposits', 'Shops in Leeds lose the Saturday trade'];
  assert.equal(whatIf('Deposits make borrowing cost more', map), 'What if deposits make borrowing cost more?');
  assert.equal(whatIf('Leeds pays for the shelves', map), 'What if Leeds pays for the shelves?');
  assert.equal(whatIf('Main Street stays open'), 'What if Main Street stays open?');
  assert.equal(whatIf('NHS staff run it'), 'What if NHS staff run it?');
  assert.equal(whatIf('I pay for it'), 'What if I pay for it?');
});

test('in another language a changed premise stands as it was written', () => {
  const map = ['Geteilte Flotten fahren nachts', 'Bewohner teilen sich Räder', 'Taxis kosten weniger'];
  assert.equal(whatIf('Geteilte Flotten bleiben nachts lückenhaft', map), 'Geteilte Flotten bleiben nachts lückenhaft');
});

test('the first word alone suggests a method, and only when it leaves no doubt', () => {
  assert.equal(guessMethod('Should we move to Lisbon?'), 'decision');
  assert.equal(guessMethod('  which laptop is right for school'), 'decision');
  assert.equal(guessMethod('“Why do new starters leave?”'), 'research');
  assert.equal(guessMethod('Sollten wir umziehen?'), 'decision');
  assert.equal(guessMethod('Pourquoi partent-ils si vite ?'), 'research');
  for (const text of ['What if we all lived in smaller homes or shared them?', 'Shoulder pain at work', 'We should talk', 'Whichever way we go', '', null]) assert.equal(guessMethod(text), null);
});
