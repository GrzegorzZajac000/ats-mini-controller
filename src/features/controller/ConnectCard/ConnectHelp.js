'use client';

import { ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { track } from '@/analytics/track';
import { isLinuxBrowser } from '@/functions/linuxBrowser';
import { Link } from '@/i18n/navigation';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import Button from '@/ui/Button/Button';
// The disclosure's own styles: already on every page (the header's drawer
// uses them), so the help adds no CSS to the controller.
import S from './ConnectCard.module.scss';

// What the Connect card says after an attempt. The words live in the lazy
// HelpConnect namespace (src/shell/HelpMessages), so these components render
// only inside <HelpMessages>.

const GUIDE_USB_NOT_LISTED = '/guides/connecting-usb-bluetooth#radio-not-in-the-list';
const GUIDE_USB_PORT = '/guides/connecting-usb-bluetooth#port-will-not-open';
const GUIDE_BLE = '/guides/ats-mini-bluetooth-setup#if-it-does-not-work';
const CABLES = '/gear/accessories';

// Items of a help list: no bullets and no new CSS rule (the list role keeps
// the list for VoiceOver, which drops it with list-style: none).
const LIST_STYLE = { display: 'grid', gap: 'var(--space-2)', listStyle: 'none' };
const STACK_STYLE = { display: 'grid', gap: 'var(--space-3)', paddingInline: 'var(--space-3)' };

/**
 * The help a failed attempt gets: the HelpConnect key, an optional guide
 * link, whether the Linux line applies, and whether the card offers "Send a
 * report". No report where the hint names the whole fix and nothing in the
 * app failed: another tab holds the port, the chosen port is not a USB
 * device at all, or this browser has no USB serial
 * or no Bluetooth at all.
 * @param {{ transport: 'usb'|'ble', name?: string, stage?: string }} failure
 */
export function connectHint({ transport, name, stage }) {
  if (transport === 'usb') {
    if (stage === 'api') return { key: 'usb.api', report: false };
    if (stage === 'open') {
      if (name === 'busy-tab') return { key: 'usb.busyTab', report: false };
      if (name === 'busy-installer') return { key: 'usb.busyInstaller', report: false };
      if (name === 'no-usb-id') return { key: 'usb.noUsbId', link: 'usbNotListed', report: false };
      return { key: 'usb.busy', linux: true, link: 'usbPort', report: true };
    }
    // The list of ports never opened (no stage on an older event, too).
    return { key: 'usb.picker', report: true };
  }
  if (stage === 'api') return { key: 'ble.unsupported', report: false };
  // A chooser that failed for a reason the transport did not classify
  // (SecurityError, NotAllowedError, TypeError…): no radio was found, so
  // never the link hint below.
  if (stage === 'picker' && !name?.startsWith('bt-')) return { key: 'ble.picker', report: true };
  switch (name) {
    case 'bt-no-adapter': return { key: 'ble.noAdapter', report: false };
    case 'bt-disabled': return { key: 'ble.disabled', report: false };
    case 'bt-unsupported': return { key: 'ble.unsupported', report: false };
    case 'bt-permission': return { key: 'ble.permission', report: true };
    case 'bt-vanished': return { key: 'ble.vanished', report: true };
    case 'bt-out-of-range': return { key: 'ble.outOfRange', link: 'ble', report: true };
    case 'TimeoutError': return { key: 'ble.timeout', link: 'ble', report: true };
    case 'ServiceNotFound': return { key: 'ble.serviceMissing', link: 'ble', report: true };
    case 'NotSupportedError':
    case 'bt-notify-unsupported': return { key: 'ble.notify', link: 'ble', report: true };
    default: return { key: 'ble.link', link: 'ble', report: true };
  }
}

const LINKS = {
  usbPort: { href: GUIDE_USB_PORT, label: 'usbGuideLink' },
  usbNotListed: { href: GUIDE_USB_NOT_LISTED, label: 'usbGuideLink' },
  ble: { href: GUIDE_BLE, label: 'bleGuideLink' },
};

/**
 * The text of the card's live region: the outcome of the last attempt on
 * the selected transport, else a note that another tab of this app has a
 * radio. `outcome`: { kind: 'cancel', transport } | { kind: 'error',
 * transport, name, stage }; `holder`: 'controller' | 'installer' | null.
 */
export function ConnectStatus({ outcome, holder }) {
  const t = useTranslations('HelpConnect');
  if (outcome?.kind === 'cancel') return t(`cancelled.${outcome.transport}`);
  if (outcome?.kind === 'error') {
    const hint = connectHint(outcome);
    const link = LINKS[hint.link];
    return (
      <>
        {t(hint.key)}
        {hint.linux && isLinuxBrowser() ? ` ${t('usb.linux')}` : null}
        {link ? <>{' '}<Link href={link.href} className={S.link}>{t(link.label)}</Link></> : null}
      </>
    );
  }
  if (holder === 'controller' || holder === 'installer') return t(`otherTab.${holder}`);
  return null;
}

const STEPS = {
  usb: ['power', 'cable', 'name'],
  ble: ['adHoc', 'other', 'name'],
};

/**
 * "Radio not in the list?" after a chooser closed without a choice: what
 * hides the radio from that list, collapsed until asked for (a disclosure
 * button, so focus stays on Connect and nothing above it moves). Opening it
 * counts as feature_use connect_help_usb | connect_help_ble.
 */
export function ConnectNotListed({ transport }) {
  const t = useTranslations('HelpConnect');
  const { open, toggle, triggerProps, panelProps } = useDisclosure();
  const kind = transport === 'ble' ? 'ble' : 'usb';
  const onClick = () => {
    if (!open) track('feature_use', { feature: `connect_help_${kind}` });
    toggle();
  };
  return (
    <div>
      {/* The shared Button, not Disclosure.module.scss: importing that module
          here re-split the pages' shared CSS (+4.7 KB gzip on every page). */}
      <Button variant="ghost" size="sm" iconEnd={open ? ChevronUp : ChevronDown} data-track="connect-help" {...triggerProps} onClick={onClick}>
        {t('notListed')}
      </Button>
      <div {...panelProps}>
        {/* Layout on an inner box: a display set inline on the panel would beat its [hidden] rule. */}
        <div style={STACK_STYLE}>
          <ul role="list" className={S.hint} style={LIST_STYLE}>
            {STEPS[kind].map(step => <li key={step}>{t(`${kind}Steps.${step}`)}</li>)}
          </ul>
          <p className={S.links}>
            {kind === 'usb' ? <Link href={CABLES} className={S.link}>{t('cableLink')}</Link> : null}
            <Link href={kind === 'usb' ? GUIDE_USB_NOT_LISTED : GUIDE_BLE} className={S.link}>
              {t(kind === 'usb' ? 'usbGuideLink' : 'bleGuideLink')}
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
