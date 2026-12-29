'use client';

// App code (not a port).
// Whether any decoder exists to offer
// (gated in one place). Every decoder entry point reads
// it: the Output tab, Radio tools → Decoders, the More tile, the spectrum's
// "Decode here", the D key and its shortcuts line, the ⌘K action. With
// an empty registry all of them stay hidden; the e2e and
// test builds carry the probe decoders too.
//
// Structural only: the length of the service's `listDecoders()` (the same
// frozen list while nothing in it changed), never whether the capture can
// feed one now (the add menu says that per entry). No engine loaded yet
// means nothing to offer. It lives outside SdrDecoders/ on purpose: the
// strip and the dock read it, and they never import anything from the
// decoders' lazy folder; it imports nothing the strip lacks.

import { useSdr } from './SdrProvider/SdrProvider';

/** @returns {{ any: boolean }} */
export function useDecodersAvailable() {
  const { service } = useSdr();
  return { any: Boolean(service?.listDecoders && service.listDecoders().length > 0) };
}

export default useDecodersAvailable;
