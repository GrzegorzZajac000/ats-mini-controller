// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { classifyInput, createLevelWatch, looksLikeMic, meterFraction, onlyBuiltIn, peakDb, realInputs, SILENCE_MS } from '@/bridge/host/audioInput';
import { QR_DARK, QR_LIGHT, QR_QUIET_ZONE, qrDataUrl, qrMatrix, qrSvg } from '@/bridge/host/qr';
import { isFirmwarePath, opensInstaller } from '@/features/bridge/firmwareGuard';

const LINK = 'https://atsminiradio.com/pl/remote#Usxh8pRpCcE4iSik0cXOTw';

describe('QR code', () => {
  it('is black modules on a white square with a 4-module quiet zone on every side', () => {
    const { size, dark } = qrMatrix(LINK);
    expect(size).toBe(33);
    const svg = qrSvg(LINK);
    const total = size + 2 * QR_QUIET_ZONE;
    expect(svg).toContain(`viewBox="0 0 ${total} ${total}"`);
    expect(svg).toContain(`<rect width="${total}" height="${total}" fill="${QR_LIGHT}"/>`);
    expect(QR_DARK).toBe('#000000');
    expect(QR_LIGHT).toBe('#ffffff');
    const modules = [...svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(m => [Number(m[1]), Number(m[2])]);
    let darkCount = 0;
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (dark(x, y)) darkCount += 1;
    expect(modules).toHaveLength(darkCount);
    for (const [x, y] of modules) {
      expect(x).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(y).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(x).toBeLessThan(QR_QUIET_ZONE + size);
      expect(y).toBeLessThan(QR_QUIET_ZONE + size);
    }
    expect(svg.match(/fill="/g)).toHaveLength(2);
  });

  it('has the three finder patterns in the corners (a real QR symbol)', () => {
    const { size, dark } = qrMatrix(LINK);
    for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      expect(dark(ox, oy) && dark(ox + 6, oy) && dark(ox, oy + 6) && dark(ox + 6, oy + 6) && dark(ox + 3, oy + 3)).toBe(true);
      expect(dark(ox + 1, oy + 1)).toBe(false);
    }
  });

  it('never carries the password: it encodes only what it is given', () => {
    expect(decodeURIComponent(qrDataUrl(LINK).split(',')[1])).toBe(qrSvg(LINK));
  });
});

describe('audio input readiness', () => {
  const dev = (label, deviceId = label) => ({ kind: 'audioinput', label, deviceId });

  // Real labels as Chrome reports them (macOS, Windows, Linux PulseAudio/PipeWire,
  // Android-desktop/ChromeOS) in the languages of the app and beyond. Windows
  // names every capture endpoint "Microphone (…)", line-in interfaces included,
  // so that is micLike (a warning), not builtIn (which blocks).
  const LABELS = [
    ['MacBook Pro Microphone (Built-in)', 'builtIn'],
    ['Mikrofon (MacBook Pro) (Built-in)', 'builtIn'],
    ['MacBook Air-Mikrofon', 'builtIn'],
    ['Mikrofon (MacBook Pro)', 'builtIn'],
    ['iMac Microphone', 'builtIn'],
    ['Mac mini Microphone', 'builtIn'],
    ['Studio Display Microphone', 'builtIn'],
    ['FaceTime HD Camera (Built-in)', 'builtIn'],
    ['AirPods Pro', 'builtIn'],
    ['Microphone Array (Realtek(R) Audio)', 'builtIn'],
    ['Mikrofonarray (Intel® Smart Sound Technologie für digitale Mikrofone)', 'builtIn'],
    ['Tablica mikrofonów (Realtek(R) Audio)', 'builtIn'],
    ['Matriz de micrófonos (Realtek(R) Audio)', 'builtIn'],
    ['Réseau de microphones (Realtek(R) Audio)', 'builtIn'],
    ['Integrated Webcam', 'builtIn'],
    ['Integrated Camera Analog Stereo', 'builtIn'],
    ['Built-in Audio Analog Stereo', 'builtIn'],
    ['Wbudowany dźwięk Stereo analogowe', 'builtIn'],
    ['Mikrofon wbudowany', 'builtIn'],
    ['Wewnętrzny mikrofon', 'builtIn'],
    ['Zintegrowana kamera internetowa', 'builtIn'],
    ['Integriertes Mikrofon', 'builtIn'],
    ['Eingebautes Mikrofon', 'builtIn'],
    ['Internes Mikrofon', 'builtIn'],
    ['Microphone intégré', 'builtIn'],
    ['Microphone interne', 'builtIn'],
    ['Microfono integrato', 'builtIn'],
    ['Microfono interno', 'builtIn'],
    ['Micrófono integrado', 'builtIn'],
    ['Microfone incorporado', 'builtIn'],
    ['Ingebouwde microfoon', 'builtIn'],
    ['Interne microfoon', 'builtIn'],
    ['Vestavěný mikrofon', 'builtIn'],
    ['Vstavaný mikrofón', 'builtIn'],
    ['Встроенный микрофон', 'builtIn'],
    ['Вбудований мікрофон', 'builtIn'],
    ['Внутренний микрофон', 'builtIn'],
    ['内蔵マイク', 'builtIn'],
    ['内置麦克风', 'builtIn'],
    ['內建麥克風', 'builtIn'],
    ['내장 마이크', 'builtIn'],
    ['Headset Microphone (Jabra EVOLVE 20)', 'builtIn'],
    ['Hands-Free AG Audio', 'builtIn'],
    ['BUILT-IN MICROPHONE', 'builtIn'],
    ['Microphone (USB Audio CODEC)', 'micLike'],
    ['Mikrofon (USB Audio CODEC)', 'micLike'],
    ['Mikrofon (Realtek(R) Audio)', 'micLike'],
    ['Micrófono (USB PnP Sound Device)', 'micLike'],
    ['Microfone (Realtek High Definition Audio)', 'micLike'],
    ['Микрофон (USB Audio Device)', 'micLike'],
    ['Mikrofón (Scarlett Solo USB)', 'micLike'],
    ['マイク (USB Audio Device)', 'micLike'],
    ['麦克风 (USB Audio Device)', 'micLike'],
    ['마이크(USB Audio Device)', 'micLike'],
    ['Mic In (Focusrite)', 'micLike'],
    ['Microsoft LifeChat LX-3000', 'other'],
    ['Line In (Realtek(R) Audio)', 'other'],
    ['Wejście liniowe (Realtek(R) Audio)', 'other'],
    ['Behringer UCA222', 'other'],
    ['UCA222', 'other'],
    ['USB Audio CODEC', 'other'],
    ['USB PnP Sound Device', 'other'],
    ['Scarlett 2i2 USB Analog Stereo', 'other'],
    ['International Audio Interface', 'other'],
    ['Stereo Mix (Realtek(R) Audio)', 'other'],
    ['', 'unknown'],
    ['   ', 'unknown'],
    [undefined, 'unknown'],
  ];

  it('classifies real-world labels in many languages into builtIn, micLike, other and unknown', () => {
    expect(LABELS.length).toBeGreaterThanOrEqual(30);
    const wrong = LABELS.filter(([label, tier]) => classifyInput(label) !== tier).map(([label, tier]) => `${label} → ${classifyInput(label)} (want ${tier})`);
    expect(wrong).toEqual([]);
  });

  it('matches case-insensitively, NFKC-normalised and without diacritics, on word starts', () => {
    expect(classifyInput('MIKROFON ＷＢＵＤＯＷＡＮＹ')).toBe('builtIn');
    expect(classifyInput('wbudowany'.normalize('NFD'))).toBe('builtIn');
    expect(classifyInput('Wewnetrzny mikrofon')).toBe('builtIn');
    expect(classifyInput('Microsoft LifeChat')).toBe('other');
    expect(classifyInput('International Audio Interface')).toBe('other');
    expect(classifyInput('')).toBe('unknown');
    expect(classifyInput(undefined)).toBe('unknown');
  });

  it('spots a machine with only built-in microphones', () => {
    expect(onlyBuiltIn([dev('MacBook Pro Microphone (Built-in)'), dev('Default', 'default'), { kind: 'audiooutput', label: 'x', deviceId: 'o' }])).toBe(true);
    expect(onlyBuiltIn([dev('Mikrofon (MacBook Pro) (Built-in)')])).toBe(true);
    expect(onlyBuiltIn([dev('Microphone Array (Realtek(R) Audio)')])).toBe(true);
    expect(onlyBuiltIn([dev('MacBook Pro Microphone (Built-in)'), dev('USB Audio CODEC')])).toBe(false);
    expect(onlyBuiltIn([dev('Mikrofon (USB Audio CODEC)')])).toBe(false);
    expect(onlyBuiltIn([dev('')])).toBe(false);
    expect(onlyBuiltIn([])).toBe(true);
    expect(realInputs([dev('a', 'default'), dev('b', 'communications'), dev('USB PnP Sound Device')]).map(d => d.label)).toEqual(['USB PnP Sound Device']);
  });

  it('hints "looks like a microphone" for the chosen input, never for a line-in', () => {
    const devices = [dev('Mikrofon (USB Audio CODEC)', 'usb'), dev('Line In (Realtek(R) Audio)', 'line'), dev('Wbudowany mikrofon', 'own')];
    expect(looksLikeMic(devices, 'usb')).toBe(true);
    expect(looksLikeMic(devices, 'line')).toBe(false);
    expect(looksLikeMic(devices, 'own')).toBe(false);
    expect(looksLikeMic(devices.slice(0, 1), '')).toBe(true);
    expect(looksLikeMic(devices.slice(0, 2), '')).toBe(false);
  });

  it('measures peaks in dBFS', () => {
    expect(peakDb(new Float32Array([0, 0.5, -1]))).toBeCloseTo(0, 5);
    expect(peakDb(new Float32Array([0.1]))).toBeCloseTo(-20, 5);
    expect(peakDb(new Float32Array(4))).toBe(-Infinity);
    expect(meterFraction(-30)).toBeCloseTo(0.5, 5);
    expect(meterFraction(-Infinity)).toBe(0);
    expect(meterFraction(3)).toBe(1);
  });

  it('warns after 3 s of silence and at a peak of −1 dBFS or more', () => {
    const watch = createLevelWatch();
    expect(watch.push(-80, 0)).toEqual({ db: -80, silent: false, clipping: false });
    expect(watch.push(-80, SILENCE_MS).silent).toBe(true);
    expect(watch.push(-20, SILENCE_MS + 10)).toEqual({ db: -20, silent: false, clipping: false });
    expect(watch.push(-0.5, SILENCE_MS + 20).clipping).toBe(true);
    expect(watch.push(-70, 2 * SILENCE_MS + 19).silent).toBe(false);
    expect(watch.push(-70, 2 * SILENCE_MS + 20).silent).toBe(true);
  });
});

describe('leaving for the firmware installer', () => {
  const click = (href, extra = {}) => ({ button: 0, anchor: { href, target: null, hasDownload: false }, currentUrl: 'https://atsminiradio.com/en/guides', ...extra });

  it('catches a plain click on any locale’s installer link', () => {
    expect(opensInstaller(click('/en/firmware'))).toBe(true);
    expect(opensInstaller(click('/pl/firmware/'))).toBe(true);
    expect(opensInstaller(click('https://atsminiradio.com/de/firmware?x=1'))).toBe(true);
    expect(isFirmwarePath('/it/firmware')).toBe(true);
  });

  it('lets everything else through', () => {
    expect(opensInstaller(click('/en/firmware-guide'))).toBe(false);
    expect(opensInstaller(click('/en/guides'))).toBe(false);
    expect(opensInstaller(click('/en/firmware', { metaKey: true }))).toBe(false);
    expect(opensInstaller(click('/en/firmware', { anchor: { href: '/en/firmware', target: '_blank', hasDownload: false } }))).toBe(false);
    expect(opensInstaller(click('https://github.com/esp32-si4732/ats-mini/firmware'))).toBe(false);
    expect(opensInstaller({ ...click('/en/firmware'), defaultPrevented: true })).toBe(false);
  });
});
