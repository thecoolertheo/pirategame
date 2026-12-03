const test = require('node:test');
const assert = require('node:assert');
const { moderate, cleanName } = require('../server/moderation');

const shown = (t) => moderate(t).parts.map((p) => (p.text !== undefined ? p.text : '#'.repeat(p.blur))).join('');

test('clean messages pass through untouched', () => {
  for (const t of ['hello there', 'pirate booty ahoy', 'I love spicy food', 'assassin class passion', 'therapist', 'this hit was great', 'pen is red', 'cocktail', 'grape', 'a b c d', 'I am at A 5']) {
    const r = moderate(t);
    assert.strictEqual(r.flagged, false, t);
    assert.strictEqual(shown(t), t);
  }
});

test('offensive words are hidden, the rest is kept', () => {
  const cases = {
    'you are a f*cking idiot': 'you are a ####### idiot',
    'sh1t happens': '#### happens',
    'f u c k you': '####### you',
    'what the fuuuuck': 'what the #######',
    'f.u.c.k off': '####### off',
    'fu ck off': '##### off',
    '@$$hole': '#######',
    'youfuckingidiot': '###############',
  };
  for (const [input, expected] of Object.entries(cases)) assert.strictEqual(shown(input), expected, input);
});

test('the hidden text is never included in the output', () => {
  const r = moderate('well shit');
  assert.ok(!JSON.stringify(r).includes('shit'));
});

test('names are cleaned', () => {
  assert.strictEqual(cleanName('  Captain   Hook ', 'X'), 'Captain Hook');
  assert.strictEqual(cleanName('sh1tlord', 'Sailor'), 'Sailor');
  assert.strictEqual(cleanName('', 'Sailor'), 'Sailor');
});
