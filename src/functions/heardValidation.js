// Server-side validation for POST /api/heard. Pure and dependency-free apart
// from the grid helpers, so it runs identically in Node scripts and in workerd.
import { isGrid6, grid4 } from './gridSquare.js';
// The threshold table and its comparison, shared with the client's pre-flight
// gate (heardPublish.js) and the seek/scan code. This used to be a hand-copied
// duplicate of seekStation.js's table, kept because that module pulls in the
// EventBus and the serial service and cannot be bundled for workerd; the
// values now live in a leaf module both sides can import. Relative path with
// an explicit extension, like ./gridSquare.js above, so this file keeps
// loading under plain node in scripts/test-logbook.mjs.
import { meetsSignalThreshold } from '../const/signalThresholds.js';
import { RETENTION_MS } from '../const/heardRetention.js';

const MODES = ['AM', 'LSB', 'USB', 'CW', 'FM'];

// The two bounds are deliberately asymmetric: wide looking backward, tight
// looking forward.
//
// BACKWARD, this is not a clock-skew allowance — it is how old a reception
// may be and still be publishable, and it is tied to RETENTION_MS rather
// than set to a number of its own. A listener logs offline, or with sharing
// off, and decides later to publish; the entry keeps its real `utc`, because
// restamping it to "now" would put a false reception time in the feed. The
// bound is the retention window because publishing anything older would
// INSERT a row the read filter (`WHERE utc >= now - RETENTION_MS`) already
// hides: accepted, invisible, and deleted by the next purge. One constant
// means the two can never disagree about that edge.
//
// This does NOT widen the flood surface the route's isForeignOrigin() block
// describes. That attack fills `ORDER BY utc DESC LIMIT 200`, which is won
// by the NEWEST timestamps — reachable at exactly one value, `now`, before
// and after this change. A backdated POST ranks BELOW every genuine recent
// entry; the extra room is room to bury yourself in.
//
// FORWARD stays 60 seconds. A self-declared future timestamp has no honest
// use (you cannot hear a station before it happens) and would otherwise let
// a client keep reposting to pin its own entry at the head of that same
// `utc DESC` feed forever, with no account to block it. The allowance covers
// an ordinary fast client clock and nothing more.
//
// Both exported so the client (heardPublish.js) can hide its manual
// "Publish" button once an entry sits outside this window, instead of
// offering a request the validator is guaranteed to answer 400 to. (A
// future-dated entry is reachable client-side only when the system clock
// was set backwards after logging — rare, but the button must not lie.)
export const MAX_PAST_AGE_MS = RETENTION_MS; // 30 days
export const MAX_FUTURE_SKEW_MS = 60 * 1000; // 60 seconds

const MAX_STATION_LEN = 64;
// Coarse pre-slice applied BEFORE the character-by-character scan below,
// which walks the ENTIRE input. It is the only thing standing between one
// unauthenticated POST and roughly a second of server CPU: with this
// constant inflated so the bound cannot bite, and nothing else changed,
// one 25,000,000-character station value costs ~0.8-1.4 SECONDS through
// validateHeardPayload on a Node 24 / arm64 laptop.
//
// THE ORDER OF MAGNITUDE IS THE CLAIM; the tight range is not. Two
// independent 5-run measurements of the same reconstruction gave 869-1417ms
// and 817-1146ms. Neither reproduces the other's bounds, because run-to-run
// spread on a multi-second string benchmark is ~40% on this hardware. Two
// earlier revisions of this comment each quoted their own run's min and max
// as though they were the figure, which is false precision on a noisy
// measurement -- the honest statement is "about a second, three orders of
// magnitude over the bounded path", and that is what the argument needs.
//
// That cost belongs to the hand-written scan, which exists to keep a regex
// away from any slice whose parent is the full request body (see
// scrubStationChars). An earlier revision of this comment credited the
// ~28ms-per-25M-characters figure to "the implementation this replaced";
// that is the wrong revision. ~28ms (26-36ms re-measured) is what the
// ORIGINAL regex-only implementation cost -- two revisions back. The
// version this scan actually replaced already walked the pre-sliced string
// with a hand-written surrogate loop, and reconstructed with the bound
// removed it measures the same order as the scan below (1095-1428ms on one
// run of the reconstruction, 890-1134ms on another -- again, same order,
// different bounds). The pre-slice has therefore been load-bearing since
// that version, not only since this one.
//
// These figures are recorded here and nowhere else. scripts/test-logbook.mjs
// pins STATION_PRESCAN_LEN against a fixed ceiling rather than a value
// derived from this constant, and its comment points back at this one
// instead of restating a number -- two copies of a measurement drift
// whether or not they cross-reference each other; one copy cannot.
//
// This function only defends the cost of validating an already-parsed
// body -- it does nothing about the cost of JSON.parse()'ing an oversized
// request body in the first place, which is paid before
// validateHeardPayload is ever called. The ROUTE that calls
// validateHeardPayload must reject oversized request bodies before parsing
// them; this comment is a backstop reminder in case that requirement and
// this code drift apart.
//
// That parse cost is deliberately NOT quoted here. It belongs to the route,
// which is where the decision it justifies lives, and it is recorded in
// exactly one place: the readBoundedBodyText comment in
// src/app/api/heard/route.js. An earlier revision restated it here as
// "13-15ms" while the route said "10-13 ms" -- the same measurement, two
// copies, already drifted, in the very comment arguing that two copies
// drift. Do not paste the number back.
//
// The 8x headroom over MAX_STATION_LEN is NOT lossless. It is consumed by
// LEADING padding specifically -- trailing padding is harmless, since
// trim() discards it regardless of how much survived the pre-slice. Enough
// leading whitespace destroys a legitimate name rather than truncating it:
// 511 leading spaces before "Radio Praha" leaves only "R"; 512 leading
// spaces leaves "". No real EiBi station name is preceded by hundreds of
// spaces, so this trade-off is acceptable -- but it IS a trade-off, not a
// guarantee that nothing legitimate is lost.
export const STATION_PRESCAN_LEN = MAX_STATION_LEN * 8;

// C1 controls, explicit bidi direction controls, and the invisible or
// deprecated format characters. This is the only gate in front of an
// anonymous, unmoderated public feed, so each of these is dropped outright
// (not replaced with a space, since none of them has a visible width of its
// own). Two harms motivate the list, and every entry below achieves at
// least one of them:
//   - Direction hijack. The OPENERS do the hijacking: 0x202A/0x202B
//     (LRE/RLE), 0x202D/0x202E (LRO/RLO) and 0x2066-0x2068 (LRI/RLI/FSI)
//     flip or force the reading direction of everything after them -- e.g.
//     "Radio " + RLO + "gnihsihp" renders as left-to-right text read
//     backwards. 0x202C (PDF) and 0x2069 (PDI) flip NOTHING: they are the
//     terminators that END an embedding or isolate, and an earlier revision
//     of this comment described the whole range as though every member
//     flipped direction. They are dropped anyway, and for a reason of their
//     own -- a terminator with no opener is inert, but leaving terminators
//     behind while removing openers would let a name close a scope opened by
//     the SURROUNDING page, which is a hijack in the opposite direction.
//     Openers and terminators only make sense as a set, so the set goes.
//     0x200E/0x200F (LRM/RLM) and 0x061C (ARABIC LETTER MARK) are the
//     invisible, weaker form of the same nudge.
//   - Invisible padding. A character with no glyph lets two rows that
//     render identically compare as different strings, so the same name can
//     be posted over and over and every copy looks like a distinct entry.
//     ZERO WIDTH SPACE (0x200B) is the obvious one; SOFT HYPHEN (0x00AD),
//     COMBINING GRAPHEME JOINER (0x034F), the Hangul fillers (0x115F,
//     0x1160, 0x3164, 0xFFA0), the Khmer inherent vowels (0x17B4, 0x17B5),
//     the Mongolian free variation selectors and vowel separator
//     (0x180B-0x180F), the whole 0x2060-0x206F block (WORD JOINER, the
//     invisible math operators, one unassigned code point, the bidi
//     isolates listed above, and the deprecated shaping and digit-form
//     controls), the BOM (0xFEFF), and the unassigned Specials plus the
//     interlinear annotation controls (0xFFF0-0xFFFB) all do the same job.
//   - 0x80-0x9F, the C1 control range (the 8-bit continuation of C0),
//     including U+009B (CSI): stored verbatim, a raw control sequence
//     introducer would be replayed by any terminal or log that later
//     renders the feed.
// Deliberately NOT included: U+200C (ZWNJ) and U+200D (ZWJ), which Arabic,
// Devanagari, Sinhala and Bengali need to render correctly and which also
// join emoji sequences, and the combining marks that carry the vowels and
// diacritics of real scripts (Arabic tashkil, Hebrew niqqud, Devanagari
// matras, and so on) -- none of THOSE appear in this list, so real names in
// those scripts are unaffected. The variation selectors (0xFE00-0xFE0F, and
// 0xE0100-0xE01EF in the astral plane) are left alone for the same reason.
//
// Stated that way on purpose. An earlier revision said "every combining
// mark", which is literally false against this list: U+034F (COMBINING
// GRAPHEME JOINER), U+17B4/U+17B5 (the Khmer inherent vowels) and
// U+180B-U+180D/U+180F (the Mongolian free variation selectors) are all
// General Category Mn -- verified against Node 24's own Unicode tables with
// \p{gc=Mn} rather than asserted -- and all of them ARE dropped above.
// (U+180E, the Mongolian vowel separator, sits in the same dropped range and
// is Cf, not a mark.) They are in the list
// because they are invisible padding, which is the harm this gate is for,
// and none of them writes a vowel or a diacritic anyone can see. The
// practical claim -- that a name in Arabic, Hebrew, Devanagari, Thai or
// Vietnamese survives byte-identical -- is the one that matters and it is
// true; it is pinned by the 20-name, dozen-script corpus in
// scripts/test-logbook.mjs rather than by this paragraph.
function isDisallowedFormatChar(code) {
  if (code < 0x80) return false; // the overwhelmingly common case
  if (code <= 0x9f) return true; // C1
  if (code >= 0x180b && code <= 0x180f) return true; // Mongolian FVS + MVS
  if (code >= 0x202a && code <= 0x202e) return true; // bidi embed/override
  if (code >= 0x2060 && code <= 0x206f) return true; // WJ .. NOMINAL DIGIT SHAPES
  if (code >= 0xfff0 && code <= 0xfffb) return true; // Specials, annotation
  return (
    code === 0x00ad ||
    code === 0x034f ||
    code === 0x061c ||
    code === 0x115f ||
    code === 0x1160 ||
    code === 0x17b4 ||
    code === 0x17b5 ||
    code === 0x200b ||
    code === 0x200e ||
    code === 0x200f ||
    code === 0x3164 ||
    code === 0xffa0 ||
    code === 0xfeff
  );
}

// The tag block is the same class of invisible character, but it lives in
// the astral plane, so the code-unit scan in scrubStationChars never sees
// its code point -- it sees a surrogate pair. U+E0001 (the deprecated
// LANGUAGE TAG) and U+E0020-U+E007F (the TAG characters, an invisible copy
// of printable ASCII) all encode as high surrogate 0xDB40 followed by low
// surrogate 0xDC01 or 0xDC20-0xDC7F, so the pair is checked at that level.
// Nothing else under 0xDB40 is touched: the astral variation selectors
// U+E0100-U+E01EF pair 0xDB40 with 0xDD00-0xDDEF and pass straight through.
function isDisallowedAstralPair(high, low) {
  if (high !== 0xdb40) return false;
  return low === 0xdc01 || (low >= 0xdc20 && low <= 0xdc7f);
}

// Single hand-written pass over the (already STATION_PRESCAN_LEN-bounded)
// station value: control characters become spaces, disallowed format
// characters (see isDisallowedFormatChar) are dropped outright, and any
// UTF-16 surrogate code unit that is not part of a valid pair is dropped,
// wherever it occurs -- not only at a later truncation boundary. Written
// by hand, walking one code unit at a time, rather than as regex passes,
// because handing a string whose parent may be the full (possibly
// multi-megabyte) request body to a regex engine can record that string in
// V8's RegExp last-match statics, which keeps the ENTIRE parent buffer
// resident for the isolate's lifetime (until some unrelated regex call
// anywhere in the isolate overwrites the statics) -- not merely for the
// duration of this call. Reading code units by index never touches those
// statics, and building the result by concatenation of single characters
// produces a genuinely fresh, independent string, so nothing beyond this
// short result stays reachable.
//
// "CAN RECORD", NOT "RECORDS", and the distinction was measured rather than
// reasoned: V8 populates the last-match statics only when the regex MATCHES.
// A scan over a 20MB body that finds nothing leaves 19.07MB reachable, which
// is the ordinary baseline for a live 20MB string; one that matches leaves
// 38.1MB, i.e. the extra copy the statics pin. Earlier revisions stated the
// retention unconditionally. The defence is still worth having exactly as
// written -- an attacker chooses the input, so "only on a match" is a
// condition the attacker controls and can always satisfy -- but the reason a
// naive local test shows no leak is that the test's input did not match.
//
// This pass strips control/format/surrogate characters FIRST and the
// caller trims SECOND -- deliberately, and in that order. An earlier
// version stripped control characters, trimmed, and only then stripped
// stray surrogates; a lone surrogate sitting between leading padding and
// real text blocked that trim from ever reaching the padding behind it.
// The damage is not the leftover whitespace itself -- cleanStation trims
// again at the end, so edge whitespace would be cleaned up either way. It
// is that the stranded padding sits INSIDE the MAX_STATION_LEN truncation
// window, so every space that should already have been gone pushes one
// real character off the far end of the stored name. The ordering test in
// scripts/test-logbook.mjs pins a name that loses two characters under the
// old order and none under this one; it was confirmed to fail against a
// copy of this module with the two passes split back apart.
function scrubStationChars(value) {
  let result = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    // C0 controls and DEL, plus NEXT LINE (0x0085), LINE SEPARATOR (0x2028)
    // and PARAGRAPH SEPARATOR (0x2029): every one of these becomes a single
    // space, because a station name is stored and rendered as one line.
    //
    // Read the branch, not this sentence, for the exact set: it is the whole
    // C0 range and DEL plus three code points above it. Most of C0 is not a
    // line break at all (and DEL certainly is not) — they become a space
    // because nothing unprintable may survive into a stored name, not because
    // they break a line.
    //
    // Of the ones that ARE line breaks — 0x0A, 0x0D, 0x0B, 0x0C from inside
    // the C0 range, plus 0x0085, 0x2028 and 0x2029 — every one forces a
    // MANDATORY break in UAX #14 (rules LB4/LB5), but NOT through one shared
    // property value, which an earlier revision of this comment claimed ("the
    // same one 0x0A carries"). They are spread across four Line_Break classes:
    // 0x0A is LF, 0x0D is CR, 0x0085 is NL, and 0x0B/0x0C/0x2028/0x2029 are
    // BK. Same outcome, four spellings; the shared property is "mandatory
    // break", not the class. 0x0A/0x0D/0x2028/0x2029 are additionally
    // ECMAScript LineTerminators, which is why only INTERIOR ones used to
    // slip through: the caller's trim() already removed those from the edges,
    // so the gap never showed up in a leading- or trailing-position test.
    //
    // 0x0085 IS TESTED BEFORE isDisallowedFormatChar, and the order is the
    // whole point. NEL is inside the C1 range that function drops, so it
    // was once DROPPED rather than spaced: "Radio"
    // + NEL + "Praha" stored as "RadioPraha", silently joining two words,
    // while every other line separator in the same input became a space. It
    // is the one C1 code point with a legitimate text meaning, so it is
    // handled as the line separator it is; the rest of C1 stays dropped for
    // the reason isDisallowedFormatChar gives.
    if (
      (code >= 0x00 && code <= 0x1f) ||
      code === 0x7f ||
      code === 0x0085 ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      result += ' ';
    } else if (isDisallowedFormatChar(code)) {
      // Dropped -- see isDisallowedFormatChar for exactly what and why.
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        // A well-formed pair. Keep it unless the code point it spells out
        // is an astral format character (see isDisallowedAstralPair);
        // either way both code units are consumed together.
        if (!isDisallowedAstralPair(code, next)) result += value[i] + value[i + 1];
        i++;
      }
      // else: lone high surrogate -- drop it.
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // Lone low surrogate not already consumed above as the second half
      // of a pair -- drop it.
    } else {
      result += value[i];
    }
  }
  return result;
}

// Truncate at MAX_STATION_LEN UTF-16 code units, then drop a trailing lone
// high surrogate left by THIS cut. Pre-existing unpaired surrogates
// elsewhere in the string are handled earlier, by scrubStationChars.
function truncateStationName(value) {
  const cut = value.slice(0, MAX_STATION_LEN);
  const lastCode = cut.charCodeAt(cut.length - 1);
  return lastCode >= 0xd800 && lastCode <= 0xdbff ? cut.slice(0, -1) : cut;
}

function cleanStation(value) {
  if (typeof value !== 'string') return '';
  const bounded = value.slice(0, STATION_PRESCAN_LEN);
  // `cleaned` is a fresh string built by scrubStationChars, independent of
  // `bounded`/`value` -- see that function's comment for why this matters.
  const cleaned = scrubStationChars(bounded).trim();
  // A name is supposed to come from EiBi. Anything carrying a link is not
  // one, so drop the field rather than storing it. This regex runs against
  // `cleaned`, not `bounded`, so even though a match records `cleaned` in
  // RegExp statics, that is at most STATION_PRESCAN_LEN characters, never
  // the original request body.
  if (/https?:\/\/|www\.|\.[a-z]{2,}\//i.test(cleaned)) return '';
  // A cut landing exactly on a space that was never at the string's edge
  // before truncation would otherwise survive as trailing whitespace --
  // trim once more, after truncating.
  const truncated = truncateStationName(cleaned).trim();
  // Force a fresh, independent string rather than returning `truncated`
  // directly. `truncated` is typically a V8 SlicedString whose parent is
  // `cleaned` -- up to STATION_PRESCAN_LEN (512) characters -- because
  // both slice() and trim() commonly return slices rather than copies
  // when nothing needs removing. That means every stored 64-character
  // result would otherwise pin roughly 8x its own size for as long as it
  // stays in memory. This is NOT about multi-megabyte request bodies --
  // scrubStationChars already keeps regexes off anything that large --
  // it is purely about the up-to-512-character `cleaned` parent: 200,000
  // retained results from 506-character station inputs measured 113.65MB
  // as bare slices and 25.65MB once flattened here (--expose-gc, five
  // forced collections either side).
  //
  // Do not "simplify" this back to `return truncated;`. That exact
  // deletion has already shipped once on this branch and no assertion
  // noticed. It is now pinned structurally rather than by a memory
  // threshold: scripts/test-logbook.mjs keeps a batch of results whose
  // parents each carry a marker beyond position 65, writes a V8 heap
  // snapshot (which forces a full GC first), and fails if those parents
  // are still reachable. Concatenating with a non-empty string is what
  // makes them unreachable -- the concatenation is flattened on the
  // .slice(1), and the copy it produces no longer points at `cleaned`.
  return (' ' + truncated).slice(1);
}

export function validateHeardPayload(body, nowMs) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'body' };

  const { utc, freqHz, mode, rssi, snr, grid6 } = body;

  // Fail closed if the reference clock itself is bad, rather than letting a
  // NaN comparison silently pass the window check below.
  if (!Number.isFinite(nowMs)) return { ok: false, error: 'clock' };
  if (!Number.isInteger(utc)) return { ok: false, error: 'utc' };
  const withinClockWindow =
    utc >= nowMs - MAX_PAST_AGE_MS && utc <= nowMs + MAX_FUTURE_SKEW_MS;
  if (!withinClockWindow) return { ok: false, error: 'utc' };

  if (!MODES.includes(mode)) return { ok: false, error: 'mode' };
  if (!Number.isInteger(freqHz)) return { ok: false, error: 'freqHz' };

  // The device covers two separate windows: 150 kHz - 30 MHz for AM/SSB and
  // 64 - 108 MHz for FM (src/const/bands.js). Validating one range would
  // silently reject every FM reception.
  const hf = freqHz >= 150_000 && freqHz <= 30_000_000 && mode !== 'FM';
  const vhf = freqHz >= 64_000_000 && freqHz <= 108_000_000 && mode === 'FM';
  if (!hf && !vhf) return { ok: false, error: 'range' };

  if (!Number.isInteger(rssi) || rssi < 0 || rssi > 127) return { ok: false, error: 'rssi' };
  if (!Number.isInteger(snr) || snr < 0 || snr > 127) return { ok: false, error: 'snr' };

  // Same predicate the client runs before POSTing (heardPublish.js) and the
  // same one the seek/scan code runs — one import, so "the client sent
  // something the server then rejected on threshold" is unreachable by
  // construction rather than by two files agreeing.
  if (!meetsSignalThreshold(mode, rssi, snr)) return { ok: false, error: 'threshold' };

  if (!isGrid6(grid6)) return { ok: false, error: 'grid' };

  return {
    ok: true,
    value: {
      utc,
      freqHz,
      mode,
      rssi,
      snr,
      station: cleanStation(body.station),
      grid4: grid4(grid6),
      grid6,
    },
  };
}
