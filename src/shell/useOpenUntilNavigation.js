import { useState } from 'react';

/**
 * Open state for a shell menu (the phone More sheet, the tablet drawer) that
 * closes on every route change. The header and the BottomBar live in the
 * layout, so their state outlives a navigation, and a link inside the menu
 * with no onClose of its own (the sponsor card's) left it open over the new
 * page. Pass the locale-less pathname from `@/i18n/navigation`.
 * @param {string} pathname
 * @returns {[boolean, (open: boolean) => void]}
 */
export default function useOpenUntilNavigation(pathname) {
  const [open, setOpen] = useState(false);
  const [openPath, setOpenPath] = useState(pathname);
  if (openPath !== pathname) {
    setOpenPath(pathname);
    setOpen(false);
  }
  return [open, setOpen];
}
