'use client';

import { useLocale, useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import Tabs, { TabPanel } from '@/ui/Tabs/Tabs';
import { useCopy } from '../useCopy';
import { OS_TABS, detectOsTab } from './osTab';
import S from './SdrConnectCard.module.scss';

const OS_LABELS = { windows: 'Windows', linux: 'Linux', macos: 'macOS', android: 'Android', chromeos: 'ChromeOS' };

// "Before you connect" gives the Windows steps and the Linux reference
// in full; the macOS/Android/ChromeOS panels are honest short copies in the
// same voice (there is genuinely nothing to install there).
const WINDOWS_STEPS = ['windowsStep1', 'windowsStep2', 'windowsStep3', 'windowsStep4', 'windowsStep5'];
// The blacklist only stops the next autoload: a dvb_usb_rtl28xxu already
// loaded keeps the stick until it is unloaded (or the machine reboots), so
// the command unloads it too (production 2026-12-13: Try again kept failing).
export const BLACKLIST_COMMAND = "echo 'blacklist dvb_usb_rtl28xxu' | sudo tee /etc/modprobe.d/rtl-sdr.conf && sudo modprobe -r dvb_usb_rtl28xxu";
// Also copied by the Linux access banner (SdrConnectCard.js): one rule, one place.
export const UDEV_RULE = 'SUBSYSTEM=="usb", ATTRS{idVendor}=="0bda", ATTRS{idProduct}=="2838", MODE="0660", TAG+="uaccess"';

/**
 * Driver setup per OS.
 * The tab follows the visitor's OS; the "Show me how"
 * button of the Windows error state jumps here and opens the Windows tab.
 * Tabs at every width (one pattern); on a narrow card they wrap onto
 * a second line instead of scrolling sideways. Under them, at every width,
 * the browser note and the iOS footnote: iPhone and iPad have no tab of
 * their own because nothing there can open the stick.
 */
export default function SdrConnectHelp({ tab, onTabChange }) {
  const t = useTranslations('SdrConnect');
  const locale = useLocale();
  const { copiedKey, copy } = useCopy();
  const system = detectOsTab();
  const systemLine = system
    ? t('helpSystem', { system: OS_LABELS[system] })
    : t('helpSystemUnknown');

  return (
    <Card
      id="sdr-driver-help"
      title={t('helpTitle')}
      meta={systemLine}
      className={S.helpCard}
    >
      <Tabs
        idBase="sdr-help"
        label={t('helpTitle')}
        className={S.helpTabs}
        tabs={OS_TABS.map(value => ({ value, label: OS_LABELS[value] }))}
        value={tab}
        onChange={onTabChange}
      />
      <TabPanel idBase="sdr-help" value="windows" active={tab === 'windows'}>
        <ol className={S.stepList}>
          {WINDOWS_STEPS.map(key => <li key={key}>{t(key)}</li>)}
        </ol>
        {/* The app's own getting-started guide walks through Zadig with
            the same steps (a plain link: the locale Link is not for SDR
            code, sdrInitialChunkImports.test.js); Zadig's page is where
            it downloads. */}
        <div className={S.zadigLinks}>
          <Button variant="secondary" as="a" href={`/${locale}/guides/rtl-sdr-getting-started`}>
            {t('guideLink')}
          </Button>
          <Button variant="ghost" as={ExternalLink} href="https://zadig.akeo.ie/" bare>
            {t('zadigDownload')}
          </Button>
        </div>
      </TabPanel>
      <TabPanel idBase="sdr-help" value="linux" active={tab === 'linux'}>
        <p className={S.linuxIntro}>{t('linuxIntro')}</p>
        <div className={S.codeRow}>
          <code className={S.code}>{BLACKLIST_COMMAND}</code>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => copy(BLACKLIST_COMMAND, 'blacklist')}
          >
            {copiedKey === 'blacklist' ? t('copiedCode') : t('copyCode')}
          </Button>
        </div>
        <div className={S.codeRow}>
          <code className={S.code}>{UDEV_RULE}</code>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => copy(UDEV_RULE, 'udev')}
          >
            {copiedKey === 'udev' ? t('copiedCode') : t('copyCode')}
          </Button>
        </div>
      </TabPanel>
      <TabPanel idBase="sdr-help" value="macos" active={tab === 'macos'}>
        <p>{t('macosBody')}</p>
        <p className={S.osNote}>{t('macosNote')}</p>
      </TabPanel>
      <TabPanel idBase="sdr-help" value="android" active={tab === 'android'}>
        <p>{t('androidBody')}</p>
        <p className={S.osNote}>{t('androidNote')}</p>
      </TabPanel>
      <TabPanel idBase="sdr-help" value="chromeos" active={tab === 'chromeos'}>
        <p>{t('chromeosBody')}</p>
      </TabPanel>
      <div className={S.notes}>
        <p className={S.browserNote} role="note">{t('browserNote')}</p>
        <p className={S.browserNote} role="note">{t('iosNote')}</p>
      </div>
    </Card>
  );
}
