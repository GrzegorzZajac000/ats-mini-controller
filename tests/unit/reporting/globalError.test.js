// app/global-error.js renders when the root layout itself fails. It still
// reports (kind 'global'), but loads the reporter with import(): a static
// import there put a second copy of it into every page's first load
// (tests/unit/reporting/importBoundary.test.js pins the import's shape).
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const report = vi.hoisted(() => vi.fn());
vi.mock('@/reporting/clientErrors', () => ({ reportClientError: report }));

const { default: GlobalError } = await import('@/app/global-error');

let consoleError;
beforeEach(() => {
  report.mockClear();
  // React warns that <html> does not belong inside the test's <div>.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

it('reports the error once, as kind global, through the lazily loaded reporter', async () => {
  const error = new TypeError('layout broke');
  render(<GlobalError error={error} />);
  expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
  await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
  expect(report).toHaveBeenCalledWith(error, { kind: 'global' });
});
