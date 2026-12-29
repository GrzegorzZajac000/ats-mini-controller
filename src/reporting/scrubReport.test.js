import { describe, expect, it } from 'vitest';
import { generatePassword } from '@/bridge/password';
import { isRoomId, newRoomId } from '@/bridge/protocol';
import { signalingUrl } from '@/bridge/host/signaling';
import { scrubClientErrorText } from './clientErrors';
import { scrubReport } from './scrubReport';

describe('scrubReport', () => {
  it('removes known secrets and remote fragments', () => {
    const room = 'r00mSecretValue';
    const pw = 'abcd-efgh-ijkl-mnop';
    const out = scrubReport(`join https://atsminiradio.com/en/remote#${room} pw ${pw} done`, [room, pw]);
    expect(out).not.toContain(room);
    expect(out).not.toContain(pw);
    expect(out).toContain('done');
  });

  it('removes a fragment it was not told about', () => {
    expect(scrubReport('/remote#unknownRoom1234 ok')).not.toContain('unknownRoom1234');
  });

  it('leaves device lines intact, they are the point of the report', () => {
    const lines = [
      'Received: 0x2.38 FM 10250 kHz',
      'Received: ?',
      'Memory slot #3 stored: BBC 6195 kHz',
      'vol=47 band=FM rssi=34 snr=18 mode=AM',
      'Connected over USB at 115200 baud',
    ];
    for (const line of lines) expect(scrubReport(line)).toBe(line);
  });

  describe('real formats from src/bridge', () => {
    it('a room id in the host link (newRoomId + /remote#)', () => {
      const room = newRoomId();
      expect(isRoomId(room)).toBe(true);
      const out = scrubReport(`link: https://atsminiradio.com/pl/remote#${room}`);
      expect(out).not.toContain(room);
    });

    it('a room id in the signaling URL path (signalingUrl)', () => {
      const room = newRoomId();
      const out = scrubReport(`WebSocket ${signalingUrl('https://atsminiradio.com', room)} failed`);
      expect(out).not.toContain(room);
      expect(out).toContain('failed');
    });

    it('a generated password, in the form the host sees (16 characters of the Crockford alphabet), without being told', () => {
      const pw = generatePassword();
      expect(pw).toHaveLength(16);
      const out = scrubReport(`password ${pw} shown`);
      expect(out).not.toContain(pw);
      expect(out).toContain('shown');
    });

    it('a generated password typed in groups of four', () => {
      const pw = generatePassword();
      const grouped = pw.match(/.{4}/g).join('-');
      expect(scrubReport(`pw ${grouped} end`)).not.toContain(grouped);
    });

    it('a password and a room id the app knows about, wherever they stand, however often', () => {
      const room = newRoomId();
      const own = 'zażółć gęślą jaźń 2026'.normalize('NFC');
      const out = scrubReport(`a ${room} b ${own} c ${room} d ${own.normalize('NFD')}`, [room, own]);
      expect(out).not.toContain(room);
      expect(out).not.toContain(own);
      expect(out).toBe('a [removed] b [removed] c [removed] d [removed]');
    });

    it('a known secret with regex characters is matched literally', () => {
      expect(scrubReport('x a.b*c(d y', ['a.b*c(d'])).toBe('x [removed] y');
      expect(scrubReport('axbbc', ['a.b*c'])).toBe('axbbc');
    });
  });

  describe('secrets the app does not know, in the shapes people really write them', () => {
    const PW = 'k3m9p2q7r8s4t6v5';
    const gone = (text, secret = PW) => expect(scrubReport(text)).not.toContain(secret);

    it('an upper-case password', () => gone(`pw ${PW.toUpperCase()} ok`, PW.toUpperCase()));
    it('a password right after a hyphen', () => gone(`pw-${PW} ok`));
    it('a password right after a letter, and a letter right before it', () => {
      gone(`ak3m9p2q7r8s4t6v5 ok`, PW);
      expect(scrubReport('xk3m9p2q7r8s4t6v5')).not.toMatch(/k3m9p2q7r8s4t6v5|r8s4t6v5/);
      gone(`${PW}z ok`);
    });
    it('a password at the edges of the text and inside quotes or brackets', () => {
      gone(PW);
      gone(`("${PW}")`);
      gone(`[${PW}]`);
    });
    it('a password typed in groups of four with spaces, dashes, or either, in any case', () => {
      expect(scrubReport('pw k3m9 p2q7 r8s4 t6v5 ok')).not.toMatch(/k3m9|p2q7|r8s4|t6v5/);
      expect(scrubReport('pw K3M9-P2Q7-R8S4-T6V5 ok')).not.toMatch(/k3m9|p2q7|r8s4|t6v5/i);
      expect(scrubReport('pw k3m9 p2q7-r8s4 t6v5 ok')).not.toMatch(/k3m9|p2q7|r8s4|t6v5/);
    });
    it('groups of four digits only (a scan list) are not a password', () => {
      const line = 'scan list: 7200 7210 7220 7230 7240 kHz';
      expect(scrubReport(line)).toBe(line);
    });
    it('four groups of four where one is a word made of the same alphabet look like a password: accepted false positive', () => {
      expect(scrubReport('step 7200 7210 7220 7230 kHz')).not.toContain('step');
    });
    it('a run of 16 or more digits only is left alone', () => {
      expect(scrubReport('counter 1234567890123456')).toBe('counter 1234567890123456');
    });
    it('a 16-character hex-like token is removed too: a known false positive, accepted on purpose', () => {
      expect(scrubReport('id deadbeefcafebabe seen')).toBe('id [removed] seen');
      expect(scrubReport('hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08')).not.toMatch(/9f86d081884c7d65/);
    });
    it('a shorter token, and words, stay', () => {
      expect(scrubReport('id deadbeef seen')).toBe('id deadbeef seen');
      expect(scrubReport('Received: 0x2.38 FM 10250 kHz')).toBe('Received: 0x2.38 FM 10250 kHz');
    });

    it('a slash before the fragment', () => gone('/en/remote/#unknownRoom1234 ok', 'unknownRoom1234'));
    it('a query before the fragment', () => gone('/en/remote?x=1#unknownRoom1234 ok', 'unknownRoom1234'));
    it('a percent-encoded fragment', () => {
      gone('https://atsminiradio.com/en/remote%23unknownRoom1234 ok', 'unknownRoom1234');
      gone('/en/remote/%23unknownRoom1234 ok', 'unknownRoom1234');
    });
    it('REMOTE in any case', () => gone('/EN/REMOTE#unknownRoom1234 ok', 'unknownRoom1234'));
    it('a fragment of any http(s) URL, in any case of the scheme', () => gone('HTTPS://site.test/a#unknownRoom1234 ok', 'unknownRoom1234'));
    it('a bare room id with no prefix is NOT recognised when unknown (no distinguishing shape; the preview is the safeguard)', () => {
      const room = 'Ab3dEf6hIj9LmN2pQr5StU';
      expect(scrubReport(`room ${room}`)).toContain(room);
    });
  });

  it('ignores empty, short and non-string secrets instead of mangling the text', () => {
    const line = 'Received: 0x2.38 FM 10250 kHz';
    expect(scrubReport(line, ['', 'ab', null, undefined, 42])).toBe(line);
  });

  it('removes the fragment and query of any URL, keeps the rest of it', () => {
    expect(scrubReport('at https://site.test/_next/a.js?v=secret#frag:1:2 ok')).not.toMatch(/secret|frag/);
    expect(scrubReport('at https://site.test/_next/a.js?v=secret#frag:1:2 ok')).toContain('https://site.test/_next/a.js');
  });

  it('a question mark that is not in a URL is device text and stays', () => {
    expect(scrubReport('what? really')).toBe('what? really');
    expect(scrubReport('sent "?" got reply')).toBe('sent "?" got reply');
  });

  it('is not a stateful regex: the same call twice gives the same answer', () => {
    const text = 'a https://s.test/remote#abc b';
    expect(scrubReport(text)).toBe(scrubReport(text));
  });

  it('non-string input becomes an empty string', () => {
    expect(scrubReport(undefined)).toBe('');
    expect(scrubReport(null)).toBe('');
  });
});

describe('one implementation for the automatic client errors', () => {
  it('scrubClientErrorText also removes a bare query string, which the report keeps in device text', () => {
    expect(scrubClientErrorText('GET /api/x?key=1&b=2 failed')).toBe('GET /api/x failed');
    expect(scrubClientErrorText('at https://s.test/remote#room123 ok')).toBe('at https://s.test/remote ok');
  });

  it('it also scrubs what scrubReport scrubs', () => {
    const pw = generatePassword();
    expect(scrubClientErrorText(`oops ${pw}`)).not.toContain(pw);
  });
});
