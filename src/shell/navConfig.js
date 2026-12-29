import {
  BookOpen, CircuitBoard, GraduationCap, Info, Layers, ListMusic, Radio, ShoppingBag,
} from 'lucide-react';

// The site's information architecture, for the header, tablet drawer,
// More sheet and footer. One source for every surface that lists pages, so
// they cannot drift. Labels are AppShell.nav.* keys; `match` decides which
// top-level item is "current" for a pathname (without the locale prefix).
// `family` marks a page that only one receiver family uses (the firmware
// installer flashes an ATS Mini): menus leave it out while another family
// is selected (`forFamily`); its URL keeps working.

export const TOOLS = [
  { key: 'firmware', href: '/firmware', icon: CircuitBoard, family: 'ats' },
  { key: 'onAir', href: '/on-air', icon: ListMusic },
  // /recently-heard is in no menu while it is nearly empty.
  // The page works, the logbook panel links to it and ⌘K finds it.
];

export const LEARN = [
  { key: 'guides', href: '/guides', icon: BookOpen, compactIcon: GraduationCap },
  { key: 'rtlSdr', href: '/rtl-sdr', icon: Radio },
  { key: 'resources', href: '/resources', icon: Layers },
  { key: 'about', href: '/about', icon: Info },
];

export const PRIMARY = [
  { key: 'controller', href: '/', icon: Radio, match: p => p === '/' },
  { key: 'tools', menu: TOOLS, match: p => TOOLS.some(i => startsWith(p, i.href)) },
  { key: 'learn', menu: LEARN, match: p => LEARN.some(i => startsWith(p, i.href)) },
  { key: 'gear', href: '/gear', icon: ShoppingBag, match: p => startsWith(p, '/gear') },
];

/** The items of a menu a receiver family sees (an item without `family` is everyone's). */
export function forFamily(items, family) {
  return items.filter(item => !item.family || item.family === family);
}

/** Hrefs only one family's menus offer (the search palette hides their pages too). */
export function familyOnlyHrefs(family) {
  return [...TOOLS, ...LEARN].filter(item => item.family && item.family !== family).map(item => item.href);
}

export function startsWith(pathname, href) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function isCurrent(pathname, href) {
  return href === '/' ? pathname === '/' : startsWith(pathname, href);
}
