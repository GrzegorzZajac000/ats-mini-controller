/** The text of a refusal from the session's snapshot ({ key, number }). */
export default function refusalText(t, refusal) {
  if (!refusal) return '';
  if (refusal.key === 'lease') return refusal.number ? t('refusal.lease', { number: refusal.number }) : t('refusal.leaseUnknown');
  return t(`refusal.${refusal.key}`);
}
