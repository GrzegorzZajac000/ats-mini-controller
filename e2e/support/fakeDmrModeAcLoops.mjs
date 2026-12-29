// App code (not a port).
// The DMR and Mode A/C fake loops for the fake stick's `decodersDmrModeAc` scenario
// (e2e/support/fakeRtlsdr.mjs, createDmrModeAcModulator): copies of the
// generators (tests/unit/helpers/dmrGen.js and modeacGen.js), because the
// page cannot import them. Do not edit by hand: the DMR symbols were packed
// with tests/unit/helpers/dmrGen.js (`repeaterOutbound` of a `voiceCall`
// with a group-call LC header, two voice superframes and a terminator on
// slot 1, idle bursts on slot 2, CACH with a C_SYS_Parms Short LC; 4032
// symbols at 4800 sym/s, packed 4 symbols (2 bits each: 00 -> +1, 01 -> +3,
// 10 -> -1, 11 -> -3) to a byte, hex below), the Mode A/C replies follow
// tests/unit/helpers/modeacGen.js (octal codes, F1/F2 framing, SPI).
//
// - dmr: a Tier II repeater outbound on 438.500 MHz (colour code 1, group
//   call 9 from 1234567): the 840 ms loop of one voice call, so the card
//   shows a live call row and a CSBK-free table within seconds.
// - modeac: SSR Mode A/C replies on 1090 MHz (the adsb capture): a 1 s loop
//   with a dense 3-reply train of 1234 (60 us apart, for the aggregation),
//   single replies 2077, 4321 and 2000, and one SPI reply, all clean (the
//   specs assert rows, not receiver sensitivity).
export const FAKE_DMR_MODEAC = Object.freeze({
  dmr: {
    hz: 438_500_000,
    cc: 1,
    periodMs: 840,
    symbolsHex:
      '24793a028f083403680f981a203f20c46dff57d75df5de33d8174813a004405401bb00ae' +
      '0ccd38000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '038b4a5aa98b157e18d619c14fc95bc95755fd7df75f746a424d39e72813c331f33e5e9f' +
      '6bf51a000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '24793a5d75ba94c2ebf3fafdbada3e6601303000f0091177989e7f27565630d8ecd55ce5' +
      '0ccd38000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '038b4af06166140996ef908b1c78f8af617050c0006741715c5d471863ce5642d8ee9ca7' +
      '6bf51a000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '24793afd960b74cbb15a6154c7650efe717030f0905749aca939e13f24128b15e43f45f6' +
      '0ccd38000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '038b4a33d7e400d13214261ed522bca3815060606050784a49340e2421f7016623b1e12d' +
      '6bf51a000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '24793a80f2d48145024711cffd22d80dc1100000000e2bf620fcddb6ade6b9eb3912d952' +
      '0ccd38000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '038b4aa3432b72eef30a184db173b1253755fd7df75f7b40b84bfe55faeee96d0186131a' +
      '6bf51a000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '24793aa5633e26525639d93f3a89693751303000f0091e8147374ae009eac06219b2ae0b' +
      '0ccd38000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '038b4a6e52e548bd99b092efc7d84ba0317050c0006740ff910915ff76dfc8b694555e51' +
      '6bf51a000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '24793a1bca70963309e7828da348dabef17030f09057459a6f84072e1bafe99c91a99a1e' +
      '0ccd38000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '038b4aa34481e08bf09769ffd0e5346551506060605074142c08be9247dcf74bbdf4c3ff' +
      '6bf51a000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '24793a0649627c2778530d61c2264f2b61100000000e29afd0aa21e856f3bdbfb5f5edf8' +
      '0ccd38000000000000000000000000065dff57d75df5d928000000000000000000000000' +
      '038b4a02e008e003d80fe01a503f80c4adff57d75df5d966cc147014c008005c01a2009d' +
      '6bf51a000000000000000000000000065dff57d75df5d928000000000000000000000000',
  },
  modeac: {
    hz: 1_090_000_000,
    periodMs: 1_000,
    replies: [
      { atMs: 500, code: '1234' },
      { atMs: 500.06, code: '1234' },
      { atMs: 500.12, code: '1234' },
      { atMs: 600, code: '2077' },
      { atMs: 700, code: '4321' },
      { atMs: 800, code: '2000' },
      { atMs: 900, code: '1234', spi: true },
    ],
  },
});
