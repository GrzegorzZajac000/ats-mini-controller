import { describe, expect, it } from 'vitest';
import { createShotFacts } from './shotFacts';

const am = { frequencyHz: 9420000, mode: 'AM', bandName: '31M', rssi: 40, snr: 20, volume: 35 };
const other = { ...am, frequencyHz: 9425000 };

describe('what a screenshot shows', () => {
  it('is the first frame after the capture, named fields only', () => {
    const facts = createShotFacts();
    facts.start();
    facts.landed(1);
    facts.frame(am);
    facts.frame(other);
    expect(facts.of(1)).toEqual({ freqHz: 9420000, mode: 'AM', bandName: '31M', rssi: 40, snr: 20 });
  });

  it('a change made just before the capture is in the picture: the later frame counts', () => {
    const facts = createShotFacts();
    facts.frame(am);
    facts.changed();
    facts.start();
    facts.landed(1);
    facts.frame(other);
    expect(facts.of(1).freqHz).toBe(9425000);
  });

  it('a retune between the capture and that frame leaves the picture without a caption', () => {
    const facts = createShotFacts();
    facts.frame(am);
    facts.start();
    facts.changed();
    facts.landed(1);
    facts.frame(other);
    expect(facts.of(1)).toBeUndefined();
  });

  it('a command that did not move the frequency (volume) keeps it', () => {
    const facts = createShotFacts();
    facts.frame(am);
    facts.start();
    facts.landed(1);
    facts.changed();
    facts.frame(am);
    expect(facts.of(1).freqHz).toBe(9420000);
  });

  it('forgets the image when the radio goes', () => {
    const facts = createShotFacts();
    facts.start();
    facts.landed(1);
    facts.reset();
    facts.frame(am);
    expect(facts.of(1)).toBeUndefined();
  });
});
