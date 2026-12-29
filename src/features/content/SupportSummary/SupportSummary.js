'use client';

import { CircleAlert, Coffee, History } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { BUY_ME_A_COFFEE_URL } from '@/const/site';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Skeleton from '@/ui/Skeleton/Skeleton';
import cx from '@/ui/cx';
import S from './SupportSummary.module.scss';

const DAY_MS = 86_400_000;

// Support per UTC day over the window, oldest first, in the primary currency.
function perDay(payments, currency, days, now) {
  const today = Math.floor(now / DAY_MS);
  const sums = Array.from({ length: days }, () => 0);
  for (const payment of payments) {
    if (payment.currency !== currency) continue;
    const day = Math.floor(Date.parse(`${payment.date}T00:00:00Z`) / DAY_MS);
    const i = days - 1 - (today - day);
    if (i >= 0 && i < days) sums[i] += payment.amountCents;
  }
  return sums;
}

/**
 * The anonymous 30-day support summary:
 * loading (aria-busy, skeletons that hold the height, a polite status line),
 * error (dashes and a status message: nothing the visitor did failed),
 * empty ($0 and 0 rather than hiding, with the coffee button) and the data:
 * total, count, a bar per day and the recent payments. Only the day and the
 * amount exist here; there is nothing else to show.
 */
export default function SupportSummary() {
  const t = useTranslations('SponsorsPage.counter');
  const tc = useTranslations('Content.sponsors');
  const tp = useTranslations('SponsorsPage');
  const locale = useLocale();
  const [state, setState] = useState({ status: 'loading', data: null });

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/sponsors', { signal: controller.signal })
      .then(res => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then(data => setState({ status: 'ready', data, at: Date.now() }))
      .catch(err => {
        if (err?.name !== 'AbortError') setState({ status: 'error', data: null });
      });
    return () => controller.abort();
  }, []);

  const { status, data } = state;
  const days = data?.windowDays ?? 30;
  const totals = data?.totals?.length ? data.totals : [{ currency: 'USD', amountCents: 0 }];
  const primary = totals.find(total => total.currency === 'USD') ?? totals[0];
  const money = (cents, currency) => new Intl.NumberFormat(locale, {
    style: 'currency', currency, minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2,
  }).format(cents / 100);
  const day = iso => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const empty = status === 'ready' && data.payments.length === 0;
  const bars = status === 'ready' && !empty ? perDay(data.payments, primary.currency, days, state.at) : null;
  const max = bars ? Math.max(...bars, 1) : 1;

  return (
    <section className={S.card} aria-labelledby="support-summary" aria-busy={status === 'loading'}>
      <div className={S.header}>
        <h2 id="support-summary" className={S.title}>{t('heading', { days })}</h2>
        <Badge tone="support">{tc('anonymous')}</Badge>
      </div>

      {status === 'loading' ? (
        <div className={S.figures} aria-hidden="true">
          <span className={S.figureSkeleton}><Skeleton width={72} height={28} /><Skeleton width={48} height={12} /></span>
          <span className={S.figureSkeleton}><Skeleton width={48} height={28} /><Skeleton width={64} height={12} /></span>
        </div>
      ) : (
        <dl className={S.figures}>
          <div className={S.figure}>
            <dt className={S.label}>{t('totalLabel')}</dt>
            <dd className={S.value}>{status === 'error' ? '—' : money(primary.amountCents, primary.currency)}</dd>
          </div>
          <div className={S.figure}>
            <dt className={S.label}>{tc('payments')}</dt>
            <dd className={S.value}>{status === 'error' ? '—' : data.count}</dd>
          </div>
        </dl>
      )}

      {status === 'loading' && (
        <div className={S.chart} aria-hidden="true">
          {Array.from({ length: days }, (_, i) => <Skeleton key={i} height={`${20 + ((i * 37) % 60)}%`} className={S.skeletonBar} />)}
        </div>
      )}
      {/* The status line is always mounted, so loading and failing are announced. */}
      <p className={cx(S.status, status === 'error' && S.error)} role="status">
        {status === 'loading' && <><History className={S.statusIcon} aria-hidden="true" />{t('loading')}</>}
        {status === 'error' && <><CircleAlert className={S.statusIcon} aria-hidden="true" />{t('error')}</>}
      </p>

      {bars && (
        <figure className={S.chartFigure}>
          <div className={S.chart} role="img" aria-label={tc('chartLabel', { days })}>
            {bars.map((cents, i) => (
              <span key={i} className={cx(S.bar, cents > 0 && S.barOn)} style={{ height: cents > 0 ? `${Math.max(8, (cents / max) * 100)}%` : undefined }} />
            ))}
          </div>
          <figcaption className={S.axis} aria-hidden="true"><span>{tc('daysAgo', { days })}</span><span>{tc('today')}</span></figcaption>
        </figure>
      )}

      {bars && (
        <>
          <h3 className={S.listHeading}>{t('listHeading')}</h3>
          <ol className={S.list}>
            {data.payments.map((payment, i) => (
              // Anonymous rows carry no id; the order is fixed per response.
              <li key={i} className={S.row}>
                <Coffee className={S.rowIcon} aria-hidden="true" />
                <time dateTime={payment.date} className={S.rowDate}>{day(payment.date)}</time>
                <span className={S.amount}>{money(payment.amountCents, payment.currency)}</span>
              </li>
            ))}
          </ol>
        </>
      )}

      {empty && (
        <div className={S.empty}>
          <span className={S.emptyIcon} aria-hidden="true"><Coffee /></span>
          <p>{t('empty', { days })}</p>
          <Button as="a" href={BUY_ME_A_COFFEE_URL} rel="noopener" variant="support" icon={Coffee}>{tp('cta')}</Button>
        </div>
      )}

      {status === 'ready' && <p className={S.footnote}>{t('footnote')}</p>}
    </section>
  );
}
