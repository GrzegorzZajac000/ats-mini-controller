// App code (not a port).
// The CADU derandomiser (own code, not meteor_decode's ecc/descramble.*):
// CCSDS 131.0-B §10, the pseudo-random sequence h(x) = x⁸+x⁷+x⁵+x³+1, all
// ones at the first bit after the ASM, XORed over the 1020-byte codeblock.
// The sequence itself is fec/ccsds.js's derandomise().
import { derandomise } from '../fec/ccsds.js';

/** Bytes of the attached sync marker in front of the codeblock. */
export const ASM_BYTES = 4;

/** Derandomises the codeblock of a 1024-byte CADU in place (the ASM is left as it is). */
export function descramble(cadu) {
  derandomise(cadu.subarray(ASM_BYTES));
  return cadu;
}
