import { fileURLToPath } from 'node:url';
import { transformWithOxc } from 'vite';
import { defineConfig } from 'vitest/config';

// Unit tests for React components and hooks (jsdom). The plain-Node suites in
// scripts/ keep running on their own; `yarn test` runs both.
//
// Every component in this repo is a .js file with JSX in it. Vite 8's oxc
// plugin skips .js entirely (`exclude || /\.js$/`), and widening its include
// is not enough: oxc picks the language from the extension, so a .js file is
// parsed as plain JavaScript and JSX is a syntax error. `lang` is not part of
// Vite's public oxc options, so this small pre-plugin transforms our own .js
// files as JSX before Vite's plugin sees them.
const jsxInJs = {
  name: 'ats-jsx-in-js',
  enforce: 'pre',
  async transform(code, id) {
    if (id.includes('/node_modules/') || !/\.js(\?.*)?$/.test(id)) return null;
    if (!/\/(src|tests|e2e)\//.test(id)) return null;
    const result = await transformWithOxc(code, id, { lang: 'jsx', jsx: { runtime: 'automatic' } });
    return { code: result.code, map: result.map };
  },
};

export default defineConfig({
  plugins: [jsxInJs],
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
    ],
  },
  test: {
    environment: 'jsdom',
    environmentOptions: { jsdom: { url: 'http://localhost:3000/en' } },
    include: ['src/**/*.test.js', 'tests/unit/**/*.test.js', 'tests/contract/**/*.test.js'],
    setupFiles: ['tests/setup/vitest.setup.js'],
    // next-intl ships ESM that imports `next/navigation` without an extension;
    // letting Vite transform it resolves that the way Next does.
    server: { deps: { inline: ['next-intl'] } },
    env: { TZ: 'UTC' },
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    testTimeout: 5000,
  },
});
