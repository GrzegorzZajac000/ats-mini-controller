'use client';

// App code (not a port).

import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import DecoderMenu from './DecoderMenu';

const KNOWN = Object.freeze(['csv', 'kml', 'gpx', 'adif', 'json', 'png']);

/**
 * "Export": the entry's declared formats as a
 * disclosure menu (DecoderMenu, MenuButton's twin: Tab through the items, Escape closes, focus
 * back on the button), opening toward the card from its end edge. Nothing at all with no
 * format. `onExport(format)` builds the file
 * (exportOutput / the image's PNG). `disabledReason` keeps every item
 * focusable, aria-disabled, with the reason shown and read.
 *
 * Props: `formats` (string[]), `onExport(format)`, `disabledReason?`.
 */
export default function ExportMenu({ formats, onExport, disabledReason }) {
  const t = useTranslations('SdrDecoderViews');
  const list = (formats ?? []).filter(f => KNOWN.includes(f));
  if (list.length === 0) return null;
  const items = list.map(format => ({
    id: format,
    label: t(`export.formats.${format}`),
    description: t(`export.descriptions.${format}`),
    onSelect: () => onExport(format),
    disabledReason: disabledReason || undefined,
  }));
  return <DecoderMenu label={t('export.label')} icon={Download} items={items} variant="secondary" align="end" />;
}
