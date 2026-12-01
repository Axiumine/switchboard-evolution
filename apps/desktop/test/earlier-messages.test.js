const { test } = require('node:test');
const assert = require('node:assert/strict');

const { EARLIER_STEP_PX, EARLIER_CANCEL_PX, earlierChoices, earlierChoiceAt, earlierLabel } = require('../public/earlier-messages');

test('the choices go up ten at a time, to a hundred', () => {
  assert.deepEqual(earlierChoices(519), [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.deepEqual(earlierChoices(100), [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
});

test('with fewer messages left, the last choice is all of them', () => {
  assert.deepEqual(earlierChoices(37), [10, 20, 30, 37]);
  assert.deepEqual(earlierChoices(30), [10, 20, 30]);
  assert.deepEqual(earlierChoices(4), [4]);
  assert.deepEqual(earlierChoices(0), []);
});

test('a press that does not move is the first choice, and each step up is the next one', () => {
  const choices = earlierChoices(37);
  assert.equal(earlierChoiceAt(choices, 0), 10);
  assert.equal(earlierChoiceAt(choices, EARLIER_STEP_PX - 1), 10);
  assert.equal(earlierChoiceAt(choices, EARLIER_STEP_PX), 20);
  assert.equal(earlierChoiceAt(choices, EARLIER_STEP_PX * 2.5), 30);
});

test('further up than the last choice stays on it', () => {
  assert.equal(earlierChoiceAt(earlierChoices(37), EARLIER_STEP_PX * 50), 37);
});

test('a small slip down is still the first choice; below the button is none', () => {
  const choices = earlierChoices(519);
  assert.equal(earlierChoiceAt(choices, -EARLIER_CANCEL_PX + 1), 10);
  assert.equal(earlierChoiceAt(choices, -EARLIER_CANCEL_PX), null);
});

test('nothing left is no choice', () => {
  assert.equal(earlierChoiceAt([], 0), null);
});

test('the label says how many', () => {
  assert.equal(earlierLabel(10), 'Load 10 earlier messages');
  assert.equal(earlierLabel(1), 'Load 1 earlier message');
});
