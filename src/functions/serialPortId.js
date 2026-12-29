/**
 * Whether a chosen SerialPort says it is not a USB device: a Bluetooth serial
 * port, COM1, ttyS0. The browser's port list shows them beside the radio, and
 * the radio always has USB ids, by itself or through its USB-serial chip.
 * A port that cannot be asked (no getInfo, or it throws) is not accused.
 */
export function lacksUsbId(port) {
  if (typeof port?.getInfo !== 'function') return false;
  try {
    const info = port.getInfo() || {};
    return info.usbVendorId == null || info.usbProductId == null;
  } catch {
    return false;
  }
}
