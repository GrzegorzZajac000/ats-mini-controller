// Run by `yarn deploy` and `yarn upload`, before the build, so a deploy cannot
// go out silently without analytics, or with a D1 binding that points nowhere.
// Not part of `yarn build`, `yarn preview` or the e2e build, which all work
// without either. ALLOW_DEPLOY_WITHOUT_ANALYTICS=1 skips the analytics check
// (the code may ship switched off), never the database one.
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';

const GA = 'NEXT_PUBLIC_GA_ID';
const PLACEHOLDER = /^REPLACE_WITH/;
// What `next build` reads, highest priority first; the real environment beats all of them.
const ENV_FILES = ['.env.production.local', '.env.local', '.env.production', '.env'];

/** binding -> database_id, from the text of wrangler.jsonc (comments are skipped, trailing commas are fine). */
export function d1Ids(jsonc) {
  const code = jsonc.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
  const ids = {};
  for (const block of code.match(/\{[^{}]*"database_id"[^{}]*\}/g) ?? []) {
    const binding = block.match(/"binding"\s*:\s*"([^"]+)"/)?.[1];
    const id = block.match(/"database_id"\s*:\s*"([^"]+)"/)?.[1];
    if (binding) ids[binding] = id;
  }
  return ids;
}

function gaId() {
  if (process.env[GA] !== undefined) return process.env[GA];
  for (const file of ENV_FILES) {
    if (!existsSync(file)) continue;
    const value = parseEnv(readFileSync(file, 'utf8'))[GA];
    if (value !== undefined) return value;
  }
  return '';
}

function problems() {
  const found = [];
  if (process.env.ALLOW_DEPLOY_WITHOUT_ANALYTICS !== '1' && !gaId().trim()) {
    found.push(`${GA} is not set, so this build would have no analytics and no cookie banner. Set it, or run with ALLOW_DEPLOY_WITHOUT_ANALYTICS=1 to deploy with analytics off on purpose.`);
  }
  let ids = {};
  try {
    ids = d1Ids(readFileSync('wrangler.jsonc', 'utf8'));
    if (Object.keys(ids).length === 0) found.push('wrangler.jsonc lists no D1 database.');
  } catch (error) {
    found.push(`wrangler.jsonc could not be read: ${error.message}`);
  }
  for (const [binding, id] of Object.entries(ids)) {
    if (!id || PLACEHOLDER.test(id)) {
      found.push(`${binding} in wrangler.jsonc still has no real database id (${id ?? 'empty'}). Create the database with --jurisdiction=eu, paste its id, apply its migration.`);
    }
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const found = problems();
  if (found.length > 0) {
    console.error(`Deploy stopped:\n${found.map(line => `  - ${line}`).join('\n')}`);
    process.exit(1);
  }
}
