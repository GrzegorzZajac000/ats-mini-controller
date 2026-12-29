// BLE / Web Bluetooth configuration for ATS Mini.
//
// Firmware 2.34+ exposes a Nordic UART Service (NUS) over BLE when the
// receiver is set to `Settings → Bluetooth → Ad hoc`. The same ASCII
// remote-control protocol used by USB Serial flows over these two
// characteristics — RX (client → device WRITE) and TX (device → client
// NOTIFY). UUIDs must be lowercase to satisfy Web Bluetooth's filter
// comparator.
const ble = {
  serviceUuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
  rxUuid:      '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
  txUuid:      '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
  // ATS Mini advertises itself under this name; useful only for the
  // "found device" log line — we filter by service UUID.
  deviceNamePrefix: 'ATS-Mini',
  // Chunk for outbound writes. writeValueWithoutResponse rejects payloads
  // over `MTU - 3`, and the negotiated MTU isn't exposed by Web Bluetooth —
  // on a default-MTU (23) link the limit is just 20 bytes, so 100 B can be
  // rejected. BleTransport handles that adaptively: after the first rejection
  // it switches permanently to writeValue (write-with-response), which has no
  // such payload ceiling.
  maxWriteChunk: 100,
  // Waits before the second and third GATT connection attempt. Windows often
  // fails the first one right after pairing ("Connection attempt failed.",
  // "GATT Server is disconnected"), and a second press used to work (reports
  // from November 2026), so the transport retries by itself.
  connectRetryDelaysMs: [500, 1000],
  // How long each GATT step may take before the attempt counts as failed and
  // is retried like a network failure. Chrome on macOS can leave one of these
  // promises unsettled for good (the radio showed its green
  // Bluetooth icon and Connect spun for ever). `connect` covers pairing-time
  // link set-up, so it gets longer than the steps after it.
  gattTimeoutsMs: { connect: 10000, step: 5000 },
  // A disconnect must finish even when the link no longer answers.
  stopNotificationsTimeoutMs: 1000,
};

export default ble;
