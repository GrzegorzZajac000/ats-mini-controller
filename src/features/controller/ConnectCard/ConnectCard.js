'use client';

import { Bluetooth, FlaskConical, Power, Send, Usb } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { takeDemoFocus } from '@/demo/demoState';
import { startDemo } from '@/demo/startDemo';
import { useDemoStatus } from '@/demo/useDemo';
import { Link } from '@/i18n/navigation';
import { findPortHolder, portLocksAvailable } from '@/services/portLock';
import HelpMessages from '@/shell/HelpMessages/HelpMessages';
import Logo from '@/shell/Logo/Logo';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Field from '@/ui/Field/Field';
import Select from '@/ui/Select/Select';
import cx from '@/ui/cx';
import { ConnectNotListed, ConnectStatus, connectHint } from './ConnectHelp';
import S from './ConnectCard.module.scss';

const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];

// A link to /<locale>#demo (posts, videos) points at the demo button. It never
// starts the demo by itself. A hash, not a query: a query would miss the edge
// cache of the page.
const subscribeHash = listener => {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
};
const readDemoHash = () => window.location.hash === '#demo';
// Known only in the browser. The server's HTML must not draw the demo as the
// main button for everybody and take it back on hydration.
const never = () => () => {};
const readCannotConnect = () => !navigator.serial && !navigator.bluetooth;

/**
 * "Connect your ATS Mini":
 * while no radio is connected
 * it is the controller's only card — the display, tuning, controls and the
 * memory list wait for a radio. Wide on desktop (the two transports side by
 * side, baud rate beside Connect) so it fits a laptop screen unscrolled. Transport as two
 * native radio cards, baud rate for USB, one Connect button. Each option
 * names the radio setting it needs (USB Port / Bluetooth → Ad hoc) before
 * the press. A browser with neither API gets an alert, not a dead page.
 * Connected, it gives way to the radio display; disconnecting lives in the
 * status bar's connection menu.
 *
 * Every press ends in something the person can see and hear, in ONE
 * permanent live region (SC 4.1.3): a hint for each kind of failure (a port
 * held by another tab or program, a Bluetooth link that did not hold, no
 * adapter…), or after a chooser closed without a choice a quiet line and a
 * collapsed "Radio not in the list?" (focus stays on Connect). Before any
 * press, a note when another tab of this app has a radio (src/services/
 * portLock.js). The words are failure-only, so they live in the lazy
 * HelpConnect namespace, loaded from the first press (HelpMessages).
 */
export default function ConnectCard() {
  const t = useTranslations('Connect');
  const tc = useTranslations('ConnectionPanel');
  const tr = useTranslations('Report');
  const {
    connected, baudRate, setBaudRate, transport, setTransport,
    bleAvailable, usbAvailable, connect,
  } = useDeviceControlContext().serial;
  const [connecting, setConnecting] = useState(false);
  // How the last attempt ended: { kind: 'error', transport, name, stage } from
  // the transports' usb/bleConnectError, or { kind: 'cancel', transport } when
  // it ended without one (the pickers emit no error when closed). null while
  // a new attempt runs and after a connect.
  const [outcome, setOutcome] = useState(null);
  // The transport whose chooser was last closed without a choice: its "Radio
  // not in the list?" stays (and stays open) across the next presses, until
  // a real error or a connect replaces it.
  const [notListed, setNotListed] = useState(null);
  // Pressed once on this page: from then on the help words are fetched, so
  // they are there when the attempt ends.
  const [pressed, setPressed] = useState(false);
  // Another tab of this app with a radio's port open: 'controller' |
  // 'installer' | null.
  const [holder, setHolder] = useState(null);
  const ids = useId();
  // Another transport chosen: the last attempt's outcome and its help belong
  // to the one left, so both go (adjusted during render, not in an effect);
  // switching back does not bring them, or their announcement, back.
  const [outcomeTransport, setOutcomeTransport] = useState(transport);
  if (outcomeTransport !== transport) {
    setOutcomeTransport(transport);
    setOutcome(null);
    setNotListed(null);
  }

  useEffect(() => {
    // The attempt in progress, as the connection service announces it.
    let attempt = null;
    const onStart = () => { attempt = { errored: false }; };
    const onError = transport => info => {
      if (attempt) attempt.errored = true;
      setOutcome({ kind: 'error', transport, name: info?.name, stage: info?.stage });
      setNotListed(null);
    };
    const onUsbError = onError('usb');
    const onBleError = onError('ble');
    const onDone = ({ transport, ok } = {}) => {
      const current = attempt;
      attempt = null;
      if (ok) {
        setOutcome(null);
        setNotListed(null);
      } else if (ok === false && current && !current.errored) {
        const kind = transport === 'ble' ? 'ble' : 'usb';
        setOutcome({ kind: 'cancel', transport: kind });
        setNotListed(kind);
      }
    };
    eventBus.on('connectStart', onStart);
    eventBus.on('usbConnectError', onUsbError);
    eventBus.on('bleConnectError', onBleError);
    eventBus.on('connectDone', onDone);
    return () => {
      eventBus.off('connectStart', onStart);
      eventBus.off('usbConnectError', onUsbError);
      eventBus.off('bleConnectError', onBleError);
      eventBus.off('connectDone', onDone);
    };
  }, []);

  // Before a press: is a radio connected in another tab of this app? Asked
  // on mount and whenever this tab comes back into view. Connect stays
  // usable (a second radio is a real case).
  useEffect(() => {
    if (connected || !portLocksAvailable()) return undefined;
    let alive = true;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      findPortHolder({ family: 'ats' }).then(found => { if (alive) setHolder(found); });
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', check);
    };
  }, [connected]);

  // After the demo: the banner's button went with it, so focus lands here.
  const titleRef = useRef(null);
  useEffect(() => {
    if (!connected && takeDemoFocus('connect')) titleRef.current?.focus();
  }, [connected]);
  const demoStatus = useDemoStatus();
  const demoLinked = useSyncExternalStore(subscribeHash, readDemoHash, () => false);
  const cannotConnect = useSyncExternalStore(never, readCannotConnect, () => false);
  const demoRef = useRef(null);
  useEffect(() => {
    if (demoLinked) demoRef.current?.scrollIntoView?.({ block: 'center' });
  }, [demoLinked]);

  if (connected) return null;
  const noTransport = !usbAvailable && !bleAvailable;

  const handleConnect = async () => {
    setOutcome(null);
    setPressed(true);
    setConnecting(true);
    try {
      await connect();
    } finally {
      setConnecting(false);
    }
  };

  // Hints follow the selected transport; "Send a report" follows any failure
  // (a switch of transport clears both, above).
  const shown = outcome?.transport === transport ? outcome : null;
  const failure = outcome?.kind === 'error' && connectHint(outcome).report ? { name: outcome.name } : null;

  const options = [
    { value: 'usb', icon: Usb, available: usbAvailable, title: t('usbTitle'), badge: t('usbBadge'), tone: 'accent', text: t('usbDescription') },
    { value: 'ble', icon: Bluetooth, available: bleAvailable, title: t('bleTitle'), badge: t('bleBadge'), tone: 'neutral', text: t('bleDescription') },
  ];

  return (
    <section className={S.card} aria-labelledby={`${ids}-title`} data-connect-card="">
      <div className={S.hero}>
        <Logo size={56} className={S.logo} />
        <div className={S.heroText}>
          <h2 ref={titleRef} tabIndex={-1} id={`${ids}-title`} className={S.title}>{t('title')}</h2>
          <p className={S.lead}>{t('lead')}</p>
        </div>
      </div>

      {noTransport && <p className={S.unsupported} role="alert">{tc('unsupportedBanner')}</p>}

      <fieldset className={S.transports} disabled={connecting}>
        <legend className={S.srOnly}>{t('transport')}</legend>
        {options.map(option => {
          const Icon = option.icon;
          const checked = transport === option.value;
          return (
            <label key={option.value} className={cx(S.option, checked && S.checked, !option.available && S.unavailable)}>
              <input
                type="radio"
                name={`${ids}-transport`}
                value={option.value}
                checked={checked}
                disabled={!option.available}
                aria-describedby={`${ids}-${option.value}`}
                className={S.radio}
                onChange={() => setTransport(option.value)}
              />
              <span className={S.optionRow}>
                <span className={S.iconTile} aria-hidden="true"><Icon className={S.icon} /></span>
                <span className={S.optionText}>
                  <span className={S.optionTitle}>{option.title}</span>
                  <Badge tone={option.tone} className={S.badge}>{option.badge}</Badge>
                </span>
                <span className={S.indicator} aria-hidden="true" />
              </span>
              <span id={`${ids}-${option.value}`} className={S.optionDescription}>
                {option.available ? option.text : (option.value === 'usb' ? t('unsupportedUsb') : t('unsupportedBle'))}
              </span>
            </label>
          );
        })}
      </fieldset>

      <div className={S.connectRow}>
        {transport === 'usb' && (
          <Field label={t('baudRate')} className={S.baud}>
            {props => (
              <Select {...props} value={baudRate} disabled={connecting} onChange={e => setBaudRate(Number(e.target.value))}>
                {BAUD_RATES.map(rate => <option key={rate} value={rate}>{t('baudValue', { rate })}</option>)}
              </Select>
            )}
          </Field>
        )}
        <Button variant="primary" size="lg" fullWidth icon={Power} loading={connecting} disabled={noTransport || demoStatus === 'starting'} className={S.connect} data-track="connect" onClick={handleConnect}>
          {t('connect')}
        </Button>
      </div>

      {/* Permanent live region: in the DOM before its text is written, or a
          screen reader would not announce it (SC 4.1.3). Its words load
          lazily; if they cannot, a failure still says the radio did not
          connect. */}
      <div className={S.hint} role="status">
        {demoStatus === 'failed' ? t('demoFailed') : pressed || shown || holder ? (
          <HelpMessages fallback={shown?.kind === 'error' ? tc('connectFailed') : null}>
            <ConnectStatus outcome={shown} holder={holder} />
          </HelpMessages>
        ) : null}
      </div>

      {notListed && notListed === transport ? (
        <HelpMessages>
          <ConnectNotListed transport={notListed} />
        </HelpMessages>
      ) : null}

      {failure && (
        <div className={S.report}>
          <Button variant="secondary" icon={Send} aria-haspopup="dialog" onClick={() => eventBus.emit('report:open', { source: 'connect_failed', error: failure })}>
            {tr('action')}
          </Button>
        </div>
      )}

      {/* A simulated radio, in any browser. The main way on where this one
          cannot connect, and for a link that points here. Under the
          help: that belongs right after Connect, in Tab order too. */}
      <Button
        ref={demoRef}
        variant={cannotConnect || demoLinked ? 'primary' : 'secondary'}
        size="lg"
        fullWidth
        icon={FlaskConical}
        loading={demoStatus === 'starting'}
        disabled={connecting}
        data-track="try-demo"
        onClick={startDemo}
      >
        {t('tryDemo')}
      </Button>

      <div className={S.footer}>
        <p className={S.links}>
          <Link href="/gear/accessories" className={S.link}>{t('cableLink')}</Link>
          <Link href="/guides/connecting-usb-bluetooth" className={S.link}>{t('guideLink')}</Link>
        </p>
        <p className={S.note}>{t('browserNote')}</p>
      </div>
    </section>
  );
}
