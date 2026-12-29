// App code, written for ATS Mini Controller (2026).
//
// The IQ file source (src/sdr/sources/file/IqFileSource.js) passes the IqSource contract through the
// catalog's load(), as the service reaches it: an untunable source with one
// rate, no stats, nothing to unplug, and a transport (the playback block).
// Once from a cu8 WAV, once from a ci16_le SigMF pair.
import { driverById } from '@/sdr/sources/catalog.js';
import { IqFileSource } from '@/sdr/sources/file/IqFileSource.js';
import { describeIqSourceContract } from './iqSource.contract.js';
import { fileOf, sigmfPair, wavBytes } from '../unit/helpers/iqFileFixtures.js';

const RATE = 250_000;

for (const [name, files] of [
  ['IqFileSource, a cu8 WAV', () => [fileOf(wavBytes({ format: 'cu8', rate: RATE, frames: RATE * 4 }), 'capture.wav')]],
  ['IqFileSource, a ci16_le SigMF pair', () => sigmfPair({ datatype: 'ci16_le', rate: RATE, frames: RATE * 4, centreHz: 98_800_000 })],
]) {
  describeIqSourceContract(name, async () => {
    const driver = await driverById('iqfile').load();
    const result = await driver.probeIqFile(files());
    if (!result.ok) throw new Error(`probe refused: ${result.reason}`);
    const source = driver.createSource({ probe: result.probe, sampleRate: RATE, centreHz: result.probe.centreHz ?? 145_000_000 });
    return { Source: IqFileSource, source, target: result.probe.data.file };
  });
}
