import cx from '../cx';
import S from './Skeleton.module.scss';

/**
 * Loading placeholder. Always aria-hidden: the loading state is announced by
 * the container (aria-busy + a status line). The shimmer is the design's only
 * loop and stops as soon as the data arrives, because the skeleton is gone
 * (WCAG 2.2.2); reduced motion shows it still.
 */
export default function Skeleton({ width = '100%', height = 16, radius = 'sm', className }) {
  return (
    <span
      className={cx(S.skeleton, S[radius], className)}
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}
