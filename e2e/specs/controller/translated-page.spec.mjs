import { expect, test } from '../../support/test.mjs';

// Chrome's and Edge's page translators swap text nodes for <font> elements.
// React then failed with NotFoundError (removeChild / insertBefore) and the
// page fell into the error view: 82 reports in four days, most on the
// firmware installer. src/shell/translateGuard.js keeps React going.

// What a translator does, run in the page.
const translate = () => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.data.trim() && !node.parentElement.closest('script, style')) texts.push(node);
  }
  for (const text of texts) {
    const font = document.createElement('font');
    font.textContent = text.data;
    text.replaceWith(font);
  }
  document.documentElement.lang = 'pl';
  return texts.length;
};

test('the guard is live in the built page: a translator-detached node no longer throws', async ({ page }) => {
  await page.goto('/en/firmware');
  const outcome = await page.evaluate(() => {
    const host = document.createElement('div');
    const text = document.createTextNode('x');
    host.append(text);
    document.body.append(host);
    text.replaceWith(document.createElement('font'));
    try {
      host.removeChild(text);
      host.insertBefore(document.createElement('b'), text);
      return host.lastChild.nodeName;
    } catch (error) {
      return error.name;
    } finally {
      host.remove();
    }
  });
  expect(outcome).toBe('B');
});

test.describe('a translated controller', () => {
  test.use({ radioScenario: 'openFails' });

  test('keeps working through a failed connection and shows the port hint', async ({ page }) => {
    await page.goto('/en');
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
    // A translator runs after the page has loaded; translating mid-hydration
    // is a mismatch no guard can help.
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(translate)).toBeGreaterThan(10);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByText(/Another program is probably using it/)).toBeVisible();
    await expect(page.getByText(/probably charge-only/)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Something went wrong' })).toHaveCount(0);
  });
});
