// Pages that render without the site's chrome: no header, footer, bottom
// bar or shell dialogs, and no radio session or dock (DeviceSession). The
// remote bridge's guest page is a single-purpose listener view for someone
// who may never have seen this site; it never touches Serial or Bluetooth.
// Paths are next-intl's, without the locale prefix.
export const BARE_ROUTES = Object.freeze(['/remote']);

export const isBareRoute = pathname => BARE_ROUTES.includes(pathname);
