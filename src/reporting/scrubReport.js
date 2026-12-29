// What a report may carry, made safe before the person sees it. ONE scrubber:
// the preview shows its output, the send sends the same text, and the
// automatic client-error reports (clientErrors.js) call it too.
//
// Device text is NOT scrubbed. A line like `Received: 0x2.38 FM 10250 kHz` is
// the whole point of a report from a receiver nobody else owns. What goes is
// what the remote bridge (src/bridge) makes secret:
//   - the room id: 22 base64url characters, in the host link
//     `<origin>/<locale>/remote#<room>` (hostController.js), in the guest's own
//     address bar, and in the signaling path `/api/bridge/room/<room>`
//     (signalingUrl, src/bridge/host/signaling.js);
//   - the password: generated ones are 16 characters of the Crockford base32
//     alphabet (generatePassword, src/bridge/password.js), a host's own can be
//     anything of 16-128 characters. The current room and password come in as
//     `secrets` (bridge state); the pattern below also catches a generated one
//     the app no longer knows about, with or without dashes between groups.
// The host token never leaves the signaling socket and is in no URL or log.
//
// The password pattern is deliberately blunt: ANY run of 16 or more characters
// of that alphabet (0-9 and the letters except i, l, o, u, in either case) that
// holds at least one letter is removed, wherever it stands: after a hyphen or
// a letter, in quotes, upper-case. So a 16+ character hex string (a hash, an
// id) is removed too. That false positive is accepted on purpose: it costs a
// token of a log, a miss costs a secret. A password typed in four groups of
// four (spaces or dashes) is removed as well. A bare room id with no URL
// prefix has no shape of its own and stays when the app does not know it; the
// preview is the safeguard there.
//
// Relative imports only, so the node test scripts can load it.

const MARK = '[removed]';
const MIN_SECRET = 4;

// `remote#...` (also `remote/#`, `remote?x=1#`, `remote%23`, also inside an
// encoded link, where `%2F` stands right before it) and the fragment of any
// http(s) URL.
const FRAGMENT = /(remote\/?(?:\?[^\s#)'"`]*)?|\bhttps?:\/\/[^\s#)'"`]*)(#|%23)[^\s)'"`]*/gi;
// The query of an http(s) URL. A bare `?` in device text is not one.
const URL_QUERY = /(\bhttps?:\/\/[^\s?#)'"`]*)\?[^\s#)'"`]*/gi;
const ROOM_PATH = /(\/api\/bridge\/room\/)[A-Za-z0-9_-]+/g;
const WORD = '[0-9a-hjkmnp-tv-z]';
const PASSWORD = new RegExp(`${WORD}{16,}`, 'gi');
const PASSWORD_GROUPS = new RegExp(`${WORD}{4}(?:[ -]${WORD}{4}){3}`, 'gi');
const hasLetter = text => (/[a-z]/i.test(text) ? MARK : text);

// The older, blunter rules the automatic error reports had: any `x#...` and
// `x?...`, because an error message has no device text worth keeping.
const ANY_FRAGMENT = /(\S)#[^\s)'"`]*/g;
const ANY_QUERY = /(\S)\?[^\s)'"`#]+/g;

function secretForms(secrets) {
  const forms = new Set();
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length < MIN_SECRET) continue;
    forms.add(secret);
    forms.add(secret.normalize('NFC'));
    forms.add(secret.normalize('NFD'));
  }
  // Longest first, so a secret that contains another is not left half there.
  return [...forms].sort((a, b) => b.length - a.length);
}

/**
 * `text` without secrets. `secrets`: strings the app knows are secret right
 * now (the room id, the password). `bluntly`: also drop any bare `#...` and
 * `?...`, for error messages and stacks (clientErrors.js).
 */
export function scrubReport(text, secrets = [], { bluntly = false } = {}) {
  if (typeof text !== 'string') return '';
  let out = text;
  for (const secret of secretForms(secrets)) out = out.split(secret).join(MARK);
  out = out
    .replace(FRAGMENT, `$1$2${MARK}`)
    .replace(URL_QUERY, '$1')
    .replace(ROOM_PATH, `$1${MARK}`)
    .replace(PASSWORD_GROUPS, hasLetter)
    .replace(PASSWORD, hasLetter);
  if (bluntly) out = out.replace(ANY_FRAGMENT, '$1').replace(ANY_QUERY, '$1');
  return out;
}
