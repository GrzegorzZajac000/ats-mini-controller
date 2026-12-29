'use client';

import dynamic from 'next/dynamic';
import { Component, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useBridgeState } from '@/shell/bridgeStore';

// Every piece of the host bridge (dialog, panel, WebRTC, CPace, QR) is in this
// one chunk, loaded on the first "Share radio". Nothing inside it loads more
// code later: after a deploy the previous build's chunks answer 404 (spike),
// and a sharing page must keep working through a deploy.
// The import() stays INLINE in dynamic() and is the only site in this module,
// with no prefetch: a named loader that is also called directly made Turbopack
// build a server (SSR) chunk of the whole host, +42.7 KB gzip in the Worker,
// for code that is client-only (ssr: false).
// React.lazy, under next/dynamic, keeps a failed load for good: each attempt
// after a failure gets a new one, so a later "Share radio" asks again.
const lazyHost = () => dynamic(() => import('./BridgeHost'), { ssr: false });
let BridgeHost = lazyHost();
const reloadHost = () => { BridgeHost = lazyHost(); };

// The mount sits in the root [locale] layout, outside every error.js: a chunk
// that fails to load (or a host that throws) must take only the bridge down.
class HostBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onFailed();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Mounted by DeviceSession round every page. Renders the bridge once it was
 * asked for, and again after a remount while a share is running (a language
 * switch remounts the locale layout; the share itself lives on in the
 * chunk's module-level controller).
 */
export default function BridgeHostMount() {
  const t = useTranslations('Bridge.toast');
  const { toast } = useDeviceControlContext();
  const [requested, setRequested] = useState(false);
  // Down after a failure until the user asks again: a running share whose
  // host failed must not reload the chunk in a loop.
  const [failed, setFailed] = useState(false);
  const { active, busy } = useBridgeState();
  useEffect(() => {
    const open = () => {
      setFailed(false);
      setRequested(true);
    };
    eventBus.on('bridge:open', open);
    return () => eventBus.off('bridge:open', open);
  }, []);
  const onFailed = () => {
    reloadHost();
    setRequested(false);
    setFailed(true);
    toast.showToast(t('appUpdated'), 'warning', 6000, null, { live: 'polite' });
  };
  // `busy`: a language switch during the volume ramp or a Stop must not drop the host.
  const show = requested || (!failed && (active || busy));
  return (
    <>
      {show && <HostBoundary onFailed={onFailed}><BridgeHost /></HostBoundary>}
    </>
  );
}
