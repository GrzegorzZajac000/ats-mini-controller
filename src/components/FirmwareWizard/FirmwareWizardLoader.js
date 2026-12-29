'use client';

// Thin client boundary whose only job is the next/dynamic call below.
//
// `ssr: false` is a CLIENT-only option — Next throws if a Server Component
// passes it — so the /firmware page (a server component, like every other
// page in this app) cannot make this call itself. Splitting it out keeps the
// page server-rendered while esptool-js, FlasherService and the whole wizard
// stay in an async chunk no other route pulls in. Same pattern as
// Overlays.js's DecoderPanel import.
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useHandheld } from './HandheldNotice';

// Returned from `loading` as an ELEMENT, not passed as the component itself:
// next/dynamic may invoke `loading` as a plain function rather than rendering
// it, and this component uses a hook.
function WizardFallback() {
  const t = useTranslations('FirmwarePage');
  return <p aria-live="polite">{t('wizard.loading')}</p>;
}

const FirmwareWizard = dynamic(() => import('@/components/FirmwareWizard/FirmwareWizard'), {
  ssr: false,
  loading: () => <WizardFallback />,
});

// On a phone or tablet HandheldNotice, at the top of the page, stands in for
// the wizard, and its chunk is never downloaded.
export default function FirmwareWizardLoader() {
  if (useHandheld()) return null;
  return <FirmwareWizard />;
}
