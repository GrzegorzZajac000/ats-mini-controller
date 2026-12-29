import { Radio } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import TrackedLink from '@/analytics/TrackedLink';
import { DEVICE_LABELS } from '@/content/devices';
import S from './ProductCard.module.scss';

// Format a snapshot price string (e.g. "12.34" + "USD"). Returns null when there
// is no price (product not in the affiliate catalogue, or KV not yet synced).
function formatPrice(price, currency) {
  if (price == null || price === '') return null;
  if (currency === 'USD') return `$${price}`;
  return currency ? `${price} ${currency}` : `${price}`;
}

/**
 * @param {object} props
 * @param {{ productId:string, sourceUrl:string, label:string, description:string, devices:string[] }} props.product
 *        `devices` (src/content/devices.js) renders as the card's tags.
 * @param {object|null} props.snapshot  KV snapshot for this productId, or null.
 *        A `priceStale` flag (set by the page at request time — Date.now() can't
 *        run in render) suppresses a too-old price so it can't be shown as current.
 * @param {string} props.placement  Where the card sits (analytics only), e.g. 'gear_page'.
 * @param {string} [props.lang]  Language of the editorial label/description when
 *        it differs from the page's locale (IT/DE render the English content).
 */
export default async function ProductCard({ product, snapshot, lang, placement }) {
  const t = await getTranslations('ProductCard');
  const tc = await getTranslations('Content');
  const href = snapshot?.affiliateLink || product.sourceUrl;
  // Our own catalogue id and the placement: never the URL.
  const trackParams = { placement, product_id: product.productId };
  const image = snapshot?.image || snapshot?.images?.[0] || null;

  const price = snapshot?.priceStale ? null : formatPrice(snapshot?.price, snapshot?.currency);
  const original = snapshot?.priceStale ? null : formatPrice(snapshot?.originalPrice, snapshot?.currency);
  const showOriginal = original && original !== price;

  return (
    // The id is the anchor target used by the page's Product JSON-LD `url`
    // (gearProductLd in functions/jsonLd.js).
    <article className={S.card} id={`product-${product.productId}`}>
      <TrackedLink
        event="affiliate_click"
        params={trackParams}
        className={S.media}
        href={href}
        target="_blank"
        rel="sponsored nofollow noopener noreferrer"
        aria-label={t('mediaAriaLabel', { label: product.label })}
      >
        {image ? (
          // Decorative: the enclosing link already carries the product name.
          // no-referrer keeps the alicdn CDN from seeing our host as Referer
          // (its terms discourage hotlinking; some CDNs 403 a foreign Referer).
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className={S.img}
            src={image}
            alt=""
            loading="lazy"
            width="320"
            height="320"
            referrerPolicy="no-referrer"
          />
        ) : (
          <span className={S.noImg} aria-hidden="true">
            <Radio size={30} strokeWidth={1.5} />
          </span>
        )}
      </TrackedLink>
      <div className={S.bodyCol}>
        <h3 className={S.title} lang={lang}>
          {product.label}
        </h3>
        {product.devices?.length > 0 && (
          <ul className={S.tags} aria-label={tc('devices.label')}>
            {product.devices.map((id) => (
              <li key={id} className={S.tag}>
                {DEVICE_LABELS[id]}
              </li>
            ))}
          </ul>
        )}
        <p className={S.desc} lang={lang}>
          {product.description}
        </p>
        <div className={S.priceRow}>
          {price ? (
            <span className={S.price}>
              {price}
              {showOriginal ? (
                <s className={S.original}>
                  <span className={S.srOnly}>{t('wasLabel')}</span>
                  {original}
                </s>
              ) : null}
            </span>
          ) : (
            <span className={S.priceNa}>{t('priceUnavailable')}</span>
          )}
        </div>
        <TrackedLink
          event="affiliate_click"
          params={trackParams}
          className={S.cta}
          href={href}
          target="_blank"
          rel="sponsored nofollow noopener noreferrer"
          aria-label={t('viewAriaLabel', { label: product.label })}
        >
          {t('viewCta')}
        </TrackedLink>
      </div>
    </article>
  );
}
