// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { d1Ids } from '../../scripts/check-deploy-config.mjs';

const SCRIPT = resolve('scripts/check-deploy-config.mjs');
const REAL_ID = '6983f97e-9416-41af-80a3-19d5a10b2208';

const wrangler = ({ consent = REAL_ID, reports = REAL_ID } = {}) => `{
  // replace "REPLACE_WITH_ANYTHING" in a comment means nothing
  "d1_databases": [
    { "binding": "HEARD_DB", "database_name": "h", "database_id": "${REAL_ID}" },
    { "binding": "CONSENT_DB", "database_name": "c", "database_id": "${consent}" },
    { "binding": "REPORTS_DB", "database_name": "r", "database_id": "${reports}" }
  ]
}`;

let cwd;
const run = (env = {}) => {
  const { NEXT_PUBLIC_GA_ID: _a, ALLOW_DEPLOY_WITHOUT_ANALYTICS: _b, ...rest } = process.env;
  return spawnSync(process.execPath, [SCRIPT], { cwd, env: { ...rest, ...env }, encoding: 'utf8' });
};
beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), 'deploy-config-')); });
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe('check-deploy-config', () => {
  it('passes with a measurement ID and real database ids', () => {
    writeFileSync(join(cwd, 'wrangler.jsonc'), wrangler());
    const res = run({ NEXT_PUBLIC_GA_ID: 'G-ABC' });
    expect(res.status).toBe(0);
  });

  it('fails and names the variable when the measurement ID is unset or empty', () => {
    writeFileSync(join(cwd, 'wrangler.jsonc'), wrangler());
    for (const env of [{}, { NEXT_PUBLIC_GA_ID: '' }, { NEXT_PUBLIC_GA_ID: '  ' }]) {
      const res = run(env);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('NEXT_PUBLIC_GA_ID');
      expect(res.stderr).toContain('ALLOW_DEPLOY_WITHOUT_ANALYTICS=1');
    }
  });

  it('takes the measurement ID from the .env file next build would read', () => {
    writeFileSync(join(cwd, 'wrangler.jsonc'), wrangler());
    writeFileSync(join(cwd, '.env.production'), 'NEXT_PUBLIC_GA_ID=G-FROMFILE\n');
    expect(run().status).toBe(0);
  });

  it('the override skips the analytics check only', () => {
    writeFileSync(join(cwd, 'wrangler.jsonc'), wrangler());
    expect(run({ ALLOW_DEPLOY_WITHOUT_ANALYTICS: '1' }).status).toBe(0);
    expect(run({ ALLOW_DEPLOY_WITHOUT_ANALYTICS: 'yes' }).status).toBe(1);

    writeFileSync(join(cwd, 'wrangler.jsonc'), wrangler({ consent: 'REPLACE_WITH_CONSENT_DB_ID' }));
    const res = run({ ALLOW_DEPLOY_WITHOUT_ANALYTICS: '1' });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('CONSENT_DB');
  });

  it.each([
    ['CONSENT_DB', { consent: 'REPLACE_WITH_CONSENT_DB_ID' }],
    ['REPORTS_DB', { reports: 'REPLACE_WITH_REPORTS_DB_ID' }],
  ])('fails and names %s while its id is a placeholder', (binding, ids) => {
    writeFileSync(join(cwd, 'wrangler.jsonc'), wrangler(ids));
    const res = run({ NEXT_PUBLIC_GA_ID: 'G-ABC' });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain(binding);
  });

  it('fails on a config it cannot read instead of letting the deploy through', () => {
    const res = run({ NEXT_PUBLIC_GA_ID: 'G-ABC' });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('wrangler.jsonc');
  });

  it('the real wrangler.jsonc parses: the script sees every binding', () => {
    const ids = d1Ids(readFileSync('wrangler.jsonc', 'utf8'));
    expect(Object.keys(ids)).toEqual(expect.arrayContaining(['HEARD_DB', 'CONSENT_DB', 'REPORTS_DB']));
  });
});

describe('package scripts', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  it.each(['deploy', 'upload'])('%s runs the check before anything else', name => {
    expect(scripts[name].startsWith('node scripts/check-deploy-config.mjs && ')).toBe(true);
  });
  it.each(['build', 'preview', 'e2e', 'e2e:build', 'dev'])('%s does not run it', name => {
    expect(scripts[name]).not.toContain('check-deploy-config');
  });
});
