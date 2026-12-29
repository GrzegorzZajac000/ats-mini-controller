import { afterEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { segmentAt, segmentsInView } from '@/sdr/bandplan';
import { SpectrumAnalyzer } from '@/sdr/dsp/spectrum';

// The default sample rate is 1.8 MS/s. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


const N = 2048;
const RATE = 2400000;

function complexTone(n, freqHz, rateHz, ampl) {
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    I[i] = ampl * Math.cos((2 * Math.PI * freqHz * i) / rateHz);
    Q[i] = ampl * Math.sin((2 * Math.PI * freqHz * i) / rateHz);
  }
  return { I, Q };
}

function argmax(buf) {
  let best = 0;
  for (let i = 1; i < buf.length; i++) if (buf[i] > buf[best]) best = i;
  return best;
}

describe('SpectrumAnalyzer', () => {
  it('places a bin-centered tone at 20log10(amplitude), DC in the middle', () => {
    const analyzer = new SpectrumAnalyzer({ fftSize: N, averaging: 1 });
    // Bin k=100 above DC, exact center (no scalloping loss).
    const { I, Q } = complexTone(N, (100 * RATE) / N, RATE, 0.5);
    analyzer.feed(I, Q);
    expect(analyzer.ready).toBe(true);
    const frame = analyzer.analyze(1000);
    expect(frame.db.length).toBe(N);
    expect(argmax(frame.db)).toBe(N / 2 + 100);
    expect(frame.db[N / 2 + 100]).toBeCloseTo(20 * Math.log10(0.5), 1);
    expect(frame.ceilDb).toBeCloseTo(20 * Math.log10(0.5), 1);
  });

  it('reads digital silence at the −160 dB floor', () => {
    const analyzer = new SpectrumAnalyzer({ fftSize: N, averaging: 1 });
    analyzer.feed(new Float32Array(N), new Float32Array(N));
    const frame = analyzer.analyze(1000);
    expect(frame.db[0]).toBe(-160);
    expect(frame.floorDb).toBe(-160);
    expect(frame.ceilDb).toBe(-160);
  });

  it('returns null until a full window is fed and reseeds on resize', () => {
    const analyzer = new SpectrumAnalyzer({ fftSize: N, averaging: 1 });
    analyzer.feed(new Float32Array(100), new Float32Array(100));
    expect(analyzer.ready).toBe(false);
    expect(analyzer.analyze(1000)).toBe(null);
    const { I, Q } = complexTone(N, 100000, RATE, 0.5);
    analyzer.feed(I, Q);
    expect(analyzer.analyze(1000)).not.toBe(null);
    analyzer.configure({ fftSize: 1024, window: 'hann', averaging: 0.3 });
    expect(analyzer.ready).toBe(false);
    expect(analyzer.analyze(2000)).toBe(null);
  });

  it('averages frames with the alpha weight and relaxes the holds', () => {
    const analyzer = new SpectrumAnalyzer({ fftSize: N, averaging: 0.3 });
    const loud = complexTone(N, (100 * RATE) / N, RATE, 0.5);
    analyzer.feed(loud.I, loud.Q);
    const first = analyzer.analyze(1000);
    const loudDb = first.db[N / 2 + 100];
    const quiet = complexTone(N, (100 * RATE) / N, RATE, 0.05);
    analyzer.feed(quiet.I, quiet.Q);
    const second = analyzer.analyze(1100);
    const quietDb = 20 * Math.log10(0.05);
    expect(second.db[N / 2 + 100]).toBeCloseTo(0.3 * quietDb + 0.7 * loudDb, 1);
    // Peak holds the loud frame, then melts 6 dB/s toward the live trace.
    // (A hold never sinks below the live trace, so the melt check feeds
    // silence — a quiet tone would keep the peak floating on itself.)
    expect(second.peak[N / 2 + 100]).toBeCloseTo(loudDb - 0.6, 1);
    // Snapshot now: later frames reuse the same live buffers.
    const secondPeak = second.peak[N / 2 + 100];
    const silence = new Float32Array(N);
    analyzer.feed(silence, silence);
    analyzer.analyze(11000);
    analyzer.feed(silence, silence);
    const melted = analyzer.analyze(21000);
    expect(melted.peak[N / 2 + 100]).toBeLessThan(secondPeak - 50);
  });

  it('grabs new extremes fast and releases them slowly', () => {
    const analyzer = new SpectrumAnalyzer({ fftSize: N, averaging: 1 });
    analyzer.feed(new Float32Array(N), new Float32Array(N));
    analyzer.analyze(1000);
    const { I, Q } = complexTone(N, (100 * RATE) / N, RATE, 0.5);
    // Frames at 10 fps: the ceiling slews 60 dB/frame toward the tone.
    let jumped = null;
    for (let f = 0; f < 5; f++) {
      analyzer.feed(I, Q);
      jumped = analyzer.analyze(1100 + f * 100);
    }
    expect(jumped.ceilDb).toBeCloseTo(20 * Math.log10(0.5), 0);
    analyzer.feed(new Float32Array(N), new Float32Array(N));
    const fell = analyzer.analyze(1600);
    // …but one silent frame barely moves it back (slow release).
    expect(fell.ceilDb).toBeGreaterThan(-13);
  });
});

describe('band plans', () => {
  it('covers the 2 m strip (FM simplex, repeater outputs, satellites)', () => {
    expect(segmentAt('region1', 145500000).label).toBe('FM simplex');
    expect(segmentAt('region1', 145650000).label).toBe('Repeater outputs');
    expect(segmentAt('region1', 145900000).label).toBe('Satellites');
    expect(segmentAt('region1', 144800000).label).toBe('Digital');
    const inView = segmentsInView('region1', 145200000, 145800000);
    expect(inView.map(s => s.label)).toContain('FM simplex');
    expect(inView.map(s => s.label)).toContain('Repeater outputs');
  });

  it('serves R2/R3 and answers null in gaps, R1 for unknown regions', () => {
    expect(segmentAt('region2', 146520000).label).toBe('Simplex');
    expect(segmentAt('region2', 435500000).label).toBe('Satellites');
    expect(segmentAt('region3', 144500000).label).toBe('All modes');
    expect(segmentAt('region1', 145570000)).toBe(null);
    expect(segmentAt('mars', 145500000).label).toBe('FM simplex');
    expect(segmentsInView('region1', 100000000, 101000000)).toEqual([]);
  });
});

describe('sdrService spectrum view', () => {
  const savedView = { ...sdrService.view };
  const savedSettings = { ...sdrService.settings };
  const savedCapture = sdrService.captureCenterHz;
  const restore = () => {
    sdrService.view = { ...savedView };
    sdrService.settings = { ...savedSettings };
    sdrService.captureCenterHz = savedCapture;
  };

  it('zooms in steps and clamps to the capture', () => {
    try {
      sdrService.captureCenterHz = 145500000;
      sdrService.resetView();
      expect(sdrService.view).toEqual({ widthHz: 2400000, centerHz: 145500000 });
      sdrService.zoomSpectrum('in');
      expect(sdrService.view.widthHz).toBe(1200000);
      sdrService.zoomSpectrum('out');
      sdrService.zoomSpectrum('out');
      expect(sdrService.view.widthHz).toBe(2400000);
      sdrService.setViewWidth(100);
      expect(sdrService.view.widthHz).toBe(10000);
      sdrService.setViewWidth(Number.NaN);
      expect(sdrService.view.widthHz).toBe(10000);
      // A 10 kHz window cannot leave the capture.
      sdrService.setViewCenter(999000000);
      expect(sdrService.view.centerHz).toBe(145500000 + (2400000 - 10000) / 2);
      sdrService.centreViewOnVfo();
      expect(sdrService.view.centerHz).toBe(sdrService.getActiveVfo().freqHz);
    } finally {
      restore();
    }
  });
});

describe('sdrService bookmarks', () => {
  const savedBookmarks = sdrService.bookmarks.map(b => ({ ...b }));
  const restore = () => {
    sdrService.bookmarks = savedBookmarks.map(b => ({ ...b }));
    sdrService.persistBookmarks();
  };

  it('adds, matches and removes bookmarks, rejecting garbage', () => {
    try {
      expect(sdrService.addBookmark({ freqHz: -1, name: 'x' })).toBe(null);
      expect(sdrService.addBookmark({ freqHz: 145500000, name: '   ' })).toBe(null);
      expect(sdrService.addBookmark({ freqHz: 145500000, mode: 'bogus', name: 'x' })).toBe(null);
      const entry = sdrService.addBookmark({ freqHz: 145500000, mode: 'nfm', name: 'S20 · calling' });
      expect(entry).not.toBe(null);
      expect(sdrService.matchingBookmark(145500000, 12500).id).toBe(entry.id);
      expect(sdrService.matchingBookmark(145512500, 12500)).toBe(null);
      expect(sdrService.matchingBookmark(145500000, 12500).name).toBe('S20 · calling');
      expect(sdrService.removeBookmark('missing')).toBe(false);
      expect(sdrService.removeBookmark(entry.id)).toBe(true);
      expect(sdrService.matchingBookmark(145500000, 12500)).toBe(null);
    } finally {
      restore();
    }
  });
});

describe('bookmark extras', () => {
  const savedBookmarks = sdrService.bookmarks.map(b => ({ ...b }));
  afterEach(() => {
    sdrService.bookmarks = savedBookmarks.map(b => ({ ...b }));
    sdrService.persistBookmarks();
  });

  it('shapes extras on add, with Favourites/accent/true defaults', () => {
    const entry = sdrService.addBookmark({ freqHz: 145500000, mode: 'nfm', name: 'S20' });
    expect(entry).toMatchObject({
      bandwidthHz: null, squelchDb: null, group: 'Favourites', tags: [],
      colour: 'accent', notes: '', showOnSpectrum: true, includeInScan: true,
    });
    const full = sdrService.addBookmark({
      freqHz: 144800000, mode: 'nfm', name: 'APRS', bandwidthHz: 12500, squelchDb: -62,
      group: 'Packet', tags: ['data', '', 7], colour: 'info', notes: 'digi', showOnSpectrum: false,
    });
    expect(full).toMatchObject({
      bandwidthHz: 12500, squelchDb: -62, group: 'Packet', tags: ['data'],
      colour: 'info', notes: 'digi', showOnSpectrum: false, includeInScan: true,
    });
    const bad = sdrService.addBookmark({
      freqHz: 144800000, name: 'x', bandwidthHz: -5, squelchDb: 99, colour: 'pink', group: '  ',
    });
    expect(bad).toMatchObject({ bandwidthHz: null, squelchDb: 0, colour: 'accent', group: 'Favourites' });
  });

  it('updateBookmark patches strictly and never partially', () => {
    const entry = sdrService.addBookmark({ freqHz: 145500000, name: 'S20' });
    expect(sdrService.updateBookmark('missing', { name: 'x' })).toBe(null);
    expect(sdrService.updateBookmark(entry.id, { freqHz: -1, name: 'Sneaky' })).toBe(null);
    expect(sdrService.bookmarks.find(b => b.id === entry.id).name).toBe('S20');
    const next = sdrService.updateBookmark(entry.id, { name: 'S20 · calling', group: 'Ham', tags: ['2m'] });
    expect(next).toMatchObject({ name: 'S20 · calling', group: 'Ham', tags: ['2m'], freqHz: 145500000 });
    const cleared = sdrService.updateBookmark(entry.id, { bandwidthHz: 12500 });
    expect(cleared.bandwidthHz).toBe(12500);
    expect(sdrService.updateBookmark(entry.id, { bandwidthHz: null }).bandwidthHz).toBe(null);
  });

  it('applyBookmark tunes and applies mode, bandwidth and squelch', async () => {
    const entry = sdrService.addBookmark({
      freqHz: 145500000, mode: 'nfm', name: 'S20', bandwidthHz: 12500, squelchDb: -62,
    });
    const vfo = sdrService.getActiveVfo();
    await sdrService.applyBookmark(entry.id);
    expect(vfo.freqHz).toBe(145500000);
    expect(vfo.mode).toBe('nfm');
    expect(vfo.bandwidth).toBe(12500);
    // The bookmark's dBFS lands 1:1 and switches the squelch on.
    expect(vfo.squelchDbfs).toBe(-62);
    expect(vfo.squelchEnabled).toBe(true);
    expect(await sdrService.applyBookmark('missing')).toBe(false);
  });
});
