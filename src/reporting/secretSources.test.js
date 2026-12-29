import { expect, it } from 'vitest';
import { currentSecrets, registerSecretSource } from './secretSources';

it('collects the strings of every registered source, and forgets a source that was removed', () => {
  const off = registerSecretSource(() => ['a-secret', null]);
  const other = registerSecretSource(() => ['b-secret']);
  expect(currentSecrets()).toEqual(expect.arrayContaining(['a-secret', 'b-secret']));
  expect(currentSecrets()).not.toContain(null);
  off();
  expect(currentSecrets()).not.toContain('a-secret');
  other();
});

it('a source that throws does not stop the others', () => {
  const bad = registerSecretSource(() => { throw new Error('x'); });
  const good = registerSecretSource(() => ['still-here']);
  expect(currentSecrets()).toContain('still-here');
  bad(); good();
});
