import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

const report = vi.hoisted(() => vi.fn());
vi.mock('@/reporting/clientErrors', () => ({ reportClientError: report }));
vi.mock('next-intl', () => ({ useTranslations: () => key => key }));
vi.mock('@/features/content/ContentPage/ContentPage', () => ({ default: ({ children }) => <div>{children}</div> }));

const { default: ErrorView } = await import('@/features/content/views/ErrorView');
beforeEach(() => report.mockClear());

it('reports the error once as a render error, and offers the manual report as a third button', () => {
  const error = new Error('boom');
  const { queryAllByRole } = render(<ErrorView error={error} reset={() => {}} />);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith(error, { kind: 'render' });
  expect(queryAllByRole('button')).toHaveLength(3);
});
