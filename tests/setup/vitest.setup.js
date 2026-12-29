import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { installDialogPolyfill } from './dialogPolyfill';
import { installBrowserStubs, MockIntersectionObserver, resetMedia } from './browserStubs';

installDialogPolyfill();

// next/navigation and the locale-aware wrappers need a Next request context
// that does not exist in jsdom. These doubles keep the same shapes; tests read
// the spies through `vi.mocked(useRouter)` etc.
vi.mock('next/navigation', () => {
  const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() };
  return {
    useRouter: () => router,
    usePathname: vi.fn(() => '/en'),
    useSearchParams: vi.fn(() => new URLSearchParams()),
    useParams: vi.fn(() => ({ locale: 'en' })),
    notFound: vi.fn(),
    redirect: vi.fn(),
  };
});

vi.mock('@/i18n/navigation', () => {
  const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() };
  return {
    Link: ({ href, locale, prefetch, children, ...rest }) => {
      const path = typeof href === 'string' ? href : href?.pathname ?? '/';
      return <a href={`/${locale ?? 'en'}${path === '/' ? '' : path}`} {...rest}>{children}</a>;
    },
    useRouter: () => router,
    usePathname: vi.fn(() => '/'),
    redirect: vi.fn(),
    getPathname: ({ href }) => (typeof href === 'string' ? href : href?.pathname ?? '/'),
  };
});

// Pure-function suites opt into `// @vitest-environment node`; everything
// below that touches the DOM only runs when there is one.
const HAS_DOM = typeof window !== 'undefined';

beforeEach(() => {
  if (!HAS_DOM) return;
  installBrowserStubs();
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

afterEach(() => {
  if (HAS_DOM) cleanup();
  eventBus.listeners = {};
  MockIntersectionObserver.instances.clear();
  resetMedia();
  vi.useRealTimers();
});
