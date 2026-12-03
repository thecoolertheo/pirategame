/*
 * Chat moderation.
 *
 * moderate(text) splits a message into parts: plain text, and "blur" parts
 * for anything offensive. The offensive text itself is never sent to other
 * players \u2014 clients only learn how long the hidden part is and draw a blurred
 * placeholder in its place.
 *
 * It sees through common tricks: l33t-speak (sh1t, @ss), stretched letters
 * (fuuuuck), punctuation inside words (f.u.c.k), asterisks (f*ck), letters
 * spaced apart (f u c k) and words glued together (youfuckingidiot).
 */
'use strict';

// Whole words only (these appear inside innocent words, e.g. "class", "cocktail").
const EXACT = `
ass arse asshat asswipe bastard bitch bitchy bollocks boner boob boobs butthole buttplug chink coon cum
dick dickhead dildo douche douchebag dyke fag faggot fap fck fcking fk fking fuk fuker fuking ffs gook hoe
jizz kike kys milf nigga nigger nob nonce paki penis piss pissed poon porn porno prick pube pussy rape raped
rapist retard retarded scrotum semen shit shitty shite skank slag slut smegma spastic spaz spic stfu tit
titty titties tosser tranny twat vagina wank wanker wetback whore wtf
`.trim().split(/\s+/);

// Roots that are offensive wherever they appear inside a word.
const ROOTS = `
fuck phuck shit bitch cunt nigger nigga faggot asshole arsehole dickhead motherf whore slut wanker
twat porn retard jizz dildo bastard penis vagina cocksuck bollock
`.trim().split(/\s+/);

// Look-alike characters. Ambiguous ones try every reading.
const LEET = {
  '@': ['a'], '4': ['a'], '^': ['a'], '8': ['b'], '(': ['c'], '<': ['c'], '3': ['e'], '€': ['e'], '6': ['g'], '9': ['g'],
  '1': ['i', 'l'], '!': ['i', 'l'], '|': ['i', 'l'], '0': ['o'], '$': ['s'], '5': ['s'], '7': ['t'], '+': ['t'], '2': ['z'],
};
const WILDCARDS = /[*#%]/; // f*ck, sh#t
const WILDCARD_FILL = 'aeiouy';

// Each word becomes a pattern where every letter may repeat: "ass" -> a+s{2,}
function letterPattern(word) {
  let out = '';
  for (let i = 0; i < word.length;) {
    let j = i;
    while (word[j] === word[i]) j++;
    out += word[i] + (j - i > 1 ? `{${j - i},}` : '+');
    i = j;
  }
  return out;
}
const SUFFIX = '(?:s|ing|er|ers)?';
const EXACT_RE = new RegExp(`^(?:${EXACT.map(letterPattern).join('|')})${SUFFIX}$`);
const ROOT_RE = new RegExp(ROOTS.map(letterPattern).join('|'));
const ROOT_WHOLE_RE = new RegExp(`^(?:${ROOTS.map(letterPattern).join('|')})${SUFFIX}$`);

// A single typed word: whole-word list, or a root anywhere inside it.
const isBadWord = (w) => w.length > 1 && (EXACT_RE.test(w) || ROOT_RE.test(w));
// Text glued together from several typed words must match *exactly*,
// so "this hit" (-> "thishit") is fine but "fu ck" is not.
const isBadWhole = (w) => w.length > 1 && (EXACT_RE.test(w) || ROOT_WHOLE_RE.test(w));

/** All plausible plain-letter readings of a raw token (bounded). */
function readings(raw) {
  let outs = [''];
  for (const ch of raw.toLowerCase().normalize('NFKD')) {
    let opts;
    if (/[a-z]/.test(ch)) opts = [ch];
    else if (LEET[ch]) opts = LEET[ch];
    else if (WILDCARDS.test(ch)) opts = WILDCARD_FILL.split('');
    else continue; // punctuation, accents, zero-width chars: ignore
    if (outs.length * opts.length > 256) opts = opts.slice(0, 1);
    const next = [];
    for (const o of outs) for (const c of opts) next.push(o + c);
    outs = next;
  }
  return outs.filter(Boolean);
}

const tokenIsBad = (raw) => readings(raw).some(isBadWord);
const joinedIsBad = (raw) => readings(raw).some(isBadWhole);

/**
 * Returns { parts, flagged } where parts is an array of
 * { text: string } or { blur: number } (the length of the hidden text).
 */
function moderate(text) {
  // Split into words and whitespace, keeping positions.
  const pieces = String(text).match(/\s+|\S+/g) || [];
  const words = [];
  pieces.forEach((p, i) => { if (!/^\s+$/.test(p)) words.push(i); });
  const bad = new Set();

  for (const i of words) if (tokenIsBad(pieces[i])) bad.add(i);

  // Spaced-out letters: "f u c k", "s h 1 t"
  for (let a = 0; a < words.length; a++) {
    if (readings(pieces[words[a]]).every((r) => r.length !== 1)) continue;
    let b = a;
    while (b + 1 < words.length && readings(pieces[words[b + 1]]).some((r) => r.length === 1)) b++;
    if (b - a >= 2) {
      // Try every window inside the run of single letters.
      for (let x = a; x <= b; x++) {
        for (let y = x + 2; y <= b; y++) {
          const joined = words.slice(x, y + 1).map((k) => pieces[k]).join('');
          if (joinedIsBad(joined)) for (let k = x; k <= y; k++) bad.add(words[k]);
        }
      }
    }
    a = b;
  }

  // Two-word splits: "fu ck", "sh it"
  for (let a = 0; a + 1 < words.length; a++) {
    const i = words[a], j = words[a + 1];
    if (bad.has(i) || bad.has(j)) continue;
    if (joinedIsBad(pieces[i] + pieces[j]) && !readings(pieces[i]).some(isCommon) && !readings(pieces[j]).some(isCommon)) {
      bad.add(i); bad.add(j);
    }
  }

  const parts = [];
  pieces.forEach((p, i) => {
    const last = parts[parts.length - 1];
    if (bad.has(i)) {
      if (last && last.blur !== undefined) last.blur += p.length;
      else parts.push({ blur: p.length });
    } else if (last && last.text !== undefined) {
      last.text += p;
    } else if (last && last.blur !== undefined && /^\s+$/.test(p) && bad.has(i + 1)) {
      last.blur += p.length; // join "f u c k" into one blurred block
    } else {
      parts.push({ text: p });
    }
  });
  return { parts, flagged: bad.size > 0 };
}

// Short real words that should never be glued into a two-word match ("as sh..." etc).
const COMMON = new Set('a an and are as at be but by do go he hi i if in is it me my no of oh ok on or so to up us we ya yo you'.split(' '));
function isCommon(w) { return COMMON.has(w); }

/** Display names: strip junk, and replace offensive names entirely. */
function cleanName(name, fallback) {
  let n = String(name || '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').trim().replace(/\s+/g, ' ');
  n = n.slice(0, 20);
  if (!n || moderate(n).flagged || tokenIsBad(n.replace(/\s+/g, ''))) return fallback;
  return n;
}

/** Strip control/invisible characters and limit length. */
function sanitizeMessage(text) {
  return String(text || '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

module.exports = { moderate, cleanName, sanitizeMessage, isBadWord, readings };
