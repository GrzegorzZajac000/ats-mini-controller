import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

it('the guard is installed as soon as the component module loads in a browser', async () => {
  const before = Node.prototype.removeChild;
  await import('./TranslateGuard');
  expect(Node.prototype.removeChild).not.toBe(before);
  expect(Node.prototype.removeChild.name).toBe('guardedRemoveChild');
});

it('the locale layout mounts it', () => {
  const layout = readFileSync('src/app/[locale]/layout.js', 'utf8');
  expect(layout).toMatch(/import TranslateGuard from '@\/shell\/TranslateGuard\/TranslateGuard'/);
  expect(layout).toMatch(/<TranslateGuard \/>/);
});
