'use client';

import { Copy } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { SDR_STATUS } from '@/sdr/status';
import Badge from '@/ui/Badge/Badge';
import IconButton from '@/ui/IconButton/IconButton';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useCopy } from '../useCopy';
import useReconnectLost from '../useReconnectLost';
import useRds from '../useRds';
import { eccCountry, ptyLabel } from './rdsNames';
import { useSdrFormat } from '../useSdrFormat';
import S from './RdsBody.module.scss';

const dash = '—';

/**
 * The RDS tab: the active VFO's decode (identity row with the PS name,
 * PTY/PI/TP/TA/Music badges and the quality line; the RadioText box with
 * a copy button; the clock/AF/DI/ECC/EON readouts), or why there is none,
 * in this order:
 * - the stick is lost or reconnecting and no decode was kept (it comes
 *   back with the stream);
 * - no stick and no decode kept;
 * - the active VFO is not in WFM, or its RDS is off;
 * - it is outside the capture (not demodulated, so never decoded);
 * - the capture is too narrow for the subcarrier (`supported`);
 * - nothing decoded yet.
 * A lost stick keeps its last decode on show (the workspace is frozen). A
 * decode shows only for the VFO it was decoded for, with the PTY named
 * from that VFO's region. The PS and RT change while they are read, so
 * nothing here is a live region: the tab is the place to read them, the
 * VFO bar's line the glance. The decode arrives through useRds, on its own
 * channel: a decode re-renders this tab, not the settings panels.
 */
export default function RdsBody() {
  const t = useTranslations('SdrOutput');
  const fmt = useSdrFormat();
  const locale = useLocale();
  const { status, activeVfo, service } = useSdr();
  const { rds: decoded, supported } = useRds();
  const { phase } = useReconnectLost();
  const { copiedKey, copy } = useCopy();
  const rds = decoded && decoded.vfoId === activeVfo?.id ? decoded : null;
  const say = text => <p className={S.empty}>{text}</p>;

  if (phase && !rds) return say(t('rds.lost'));
  if (status !== SDR_STATUS.RUNNING && !rds) return say(t('rds.empty'));
  if (activeVfo?.mode !== 'wfm') return say(t('rds.notWfm', { id: activeVfo?.id ?? '' }));
  if (activeVfo.rdsRegion === 'off') return say(t('rds.off', { id: activeVfo.id }));
  if (service?.isVfoInCapture(activeVfo.id) === false) return say(t('rds.outside', { id: activeVfo.id }));
  if (supported === false) return say(t('rds.narrow'));
  if (!rds) return say(t('rds.listening'));

  const pty = ptyLabel(t, { ...rds, region: activeVfo.rdsRegion });
  const country = eccCountry(locale, rds.eccIso);
  const ps = rds.ps?.trim();
  const di = `${rds.stereo === false ? t('rds.mono') : t('rds.stereo')} · ${
    rds.dynamicPty ? t('rds.dynamicPty') : t('rds.staticPty')
  }`;
  const af = Array.isArray(rds.af) && rds.af.length > 0
    ? rds.af.map(f => fmt.number(f, 1)).join(' · ')
    : dash;

  return (
    <div className={S.body}>
      <div className={S.identity}>
        <span className={S.ps}>{ps || dash}</span>
        {pty && <Badge>{t('rds.pty', { name: pty })}</Badge>}
        {rds.pi != null && <Badge>{t('rds.pi', { code: rds.pi })}</Badge>}
        {rds.tp === true && <Badge tone="accent">{t('rds.tp')}</Badge>}
        <Badge>{rds.ta === true ? t('rds.taOn') : t('rds.taOff')}</Badge>
        <Badge>{rds.music === false ? t('rds.speech') : t('rds.music')}</Badge>
        <span className={S.spacer} />
        <span className={S.quality}>
          {t('rds.quality', {
            pct: rds.qualityPct ?? 0,
            rate: rds.groupsPerSec ?? 0,
            lock: t(rds.pllLocked === false ? 'rds.unlocked' : 'rds.locked'),
          })}
        </span>
      </div>
      <div className={S.rtBox}>
        <span className={S.rtTag}>{t('rds.rt')}</span>
        <span className={S.rtText}>{rds.rt?.trim() ? rds.rt : dash}</span>
        <IconButton
          icon={Copy}
          label={copiedKey === 'rt' ? t('rds.copied') : t('rds.copy')}
          onClick={() => copy(rds.rt ?? '', 'rt')}
        />
      </div>
      <ReadoutList className={S.details}>
        <Readout label={t('rds.clock')} value={rds.clockUtc ? `${rds.clockUtc} UTC` : dash} />
        <Readout label={t('rds.af')} value={af} />
        <Readout label={t('rds.di')} value={di} />
        <Readout
          label={t('rds.ecc')}
          value={rds.ecc ? `${rds.ecc}${country ? ` · ${country}` : ''}` : dash}
        />
        <Readout label={t('rds.eon')} value={t('rds.linked', { count: rds.eonLinked ?? 0 })} />
      </ReadoutList>
    </div>
  );
}
