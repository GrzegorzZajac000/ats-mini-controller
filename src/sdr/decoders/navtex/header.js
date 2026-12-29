// App code (not a port).
// Written from ITU-R M.540-2 Annex II and the IMO NAVTEX Manual's public
// subject indicator list (as published by the USCG Navigation Center).
//
// The NAVTEX message format (M.540-2 Annex II §3, Fig. 1): phasing, then
// "ZCZC", one space, B1 B2 B3 B4, carriage return + line feed, the
// message, "NNNN", carriage return + two line feeds. B1 (A–Z) is the
// transmitter coverage area, B2 (A–Z) the type of message, B3B4 a
// two-digit serial number per B2 (01…99; 00 for messages that must always
// be printed, §2.2, §6).
import { ERROR_CHAR } from '../sitor/code476.js';

/** IMO NAVTEX Manual subject indicators; the rest are not in use. */
export const NAVTEX_SUBJECTS = Object.freeze({
  A: 'navWarning',
  B: 'metWarning',
  C: 'ice',
  D: 'sar',
  E: 'metForecast',
  F: 'pilot',
  G: 'ais',
  H: 'loran',
  J: 'gnss',
  K: 'otherNav',
  L: 'navWarningExtra',
  V: 'special',
  W: 'special',
  X: 'special',
  Y: 'special',
  Z: 'noMessage',
});

/**
 * Subjects a receiver must never hide: A, B and D (M.540-2 Annex II
 * §2.1.2), and L, which the IMO NAVTEX Manual adds to them.
 */
export const MANDATORY_SUBJECTS = 'ABDL';

/** The header line after "ZCZC" → { station, subject, serial } or null (any error symbol, any other shape). */
export function parseHeader(line) {
  if (line.includes(ERROR_CHAR)) return null;
  const m = /^ ?([A-Z])([A-Z])([0-9]{2}) *$/.exec(line.replace(/\r/g, ''));
  return m ? { station: m[1], subject: m[2], serial: m[3] } : null;
}

// Engineering limits (not in the standard): a header line
// longer than this is not a header; a message still open after this many
// characters closes as incomplete.
const MAX_HEADER = 12;
export const MAX_MESSAGE_CHARS = 12_000;

/**
 * The message layer over printed characters. push(ch, atMs) takes each
 * character the ITA2 layer printed ('\r', '\n' included, ERROR_CHAR for a
 * mutilated signal); lost() says the FEC layer went to stand-by.
 *
 * Handlers: onHeader({ station, subject, serial, atMs }) → truthy to
 * show the message; onBadHeader(); onText(text) while it grows;
 * onEnd({ text, complete }).
 */
export function createMessageAssembler({ onHeader, onBadHeader = () => {}, onText = () => {}, onEnd = () => {} }) {
  let state = 'idle';
  let tail = '';
  let tailAt = [];
  let header = '';
  let headerAt = 0;
  let body = '';
  let shown = false;

  function clean(text) {
    return text.replace(/\r/g, '').replace(/^\n+/, '').replace(/\s+$/, '');
  }

  function end(complete) {
    if (state === 'body' && shown) onEnd({ text: clean(body), complete });
    state = 'idle';
    body = '';
    header = '';
    tail = '';
    tailAt = [];
    shown = false;
  }

  return {
    get state() {
      return state;
    },
    push(ch, atMs) {
      if (!ch) return;
      if (state === 'idle') {
        tail = (tail + ch).slice(-4);
        tailAt = [...tailAt, atMs].slice(-4);
        if (tail === 'ZCZC') {
          state = 'header';
          header = '';
          headerAt = tailAt[0];
        }
        return;
      }
      if (state === 'header') {
        if (ch === '\r' || ch === '\n') {
          const h = parseHeader(header);
          if (!h) {
            onBadHeader();
            state = 'skip';
          } else {
            shown = !!onHeader({ ...h, atMs: headerAt });
            state = 'body';
            body = '';
            if (!shown) state = 'skip';
          }
          tail = '';
          return;
        }
        header += ch;
        if (header.length > MAX_HEADER) {
          onBadHeader();
          state = 'idle';
          tail = '';
        }
        return;
      }
      // body or skip: watch for the end ("NNNN") or a new header ("ZCZC").
      tail = (tail + ch).slice(-4);
      if (state === 'body') {
        body += ch;
        if (tail === 'NNNN') {
          body = body.slice(0, -4);
          end(true);
          return;
        }
        if (tail === 'ZCZC') {
          body = body.slice(0, -4);
          end(false);
          state = 'header';
          header = '';
          headerAt = atMs;
          return;
        }
        if (body.length >= MAX_MESSAGE_CHARS) {
          end(false);
          state = 'skip';
          return;
        }
        if (ch !== '\r') onText(clean(body));
        return;
      }
      if (tail === 'NNNN') end(true);
      else if (tail === 'ZCZC') {
        end(false);
        state = 'header';
        header = '';
        headerAt = atMs;
      }
    },
    lost() {
      end(false);
    },
    reset() {
      state = 'idle';
      tail = '';
      tailAt = [];
      body = '';
      header = '';
      shown = false;
    },
  };
}
