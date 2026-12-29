// App code (not a port). The probe registry for Vitest: the registry
// reads NEXT_PUBLIC_SDR_DECODER_PROBE when its module runs, so the flag is
// stubbed and the module graph reset before it is imported again. A file
// that needs the probe in SdrService itself stubs the flag in vi.hoisted
// before its imports (see sdrDecoderService.test.js).
import { vi } from 'vitest';

export async function loadProbeRegistry() {
  vi.stubEnv('NEXT_PUBLIC_SDR_DECODER_PROBE', '1');
  vi.resetModules();
  return import('@/sdr/decoders/registry.js');
}

export async function loadProductRegistry() {
  vi.stubEnv('NEXT_PUBLIC_SDR_DECODER_PROBE', '');
  vi.resetModules();
  return import('@/sdr/decoders/registry.js');
}
