// Dashboard smoke test with a real browser (runs in CI). Signs in with the contract-test
// account, clicks through the main pages, edits targeting, and saves screenshots.
import { readFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const S = JSON.parse(readFileSync(new URL('../contract/.state.json', import.meta.url), 'utf8'));
const out = new URL('./screenshots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const shot = (page, name) => page.screenshot({ path: `${out}${name}.png`, fullPage: true });
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok && process.env.GITHUB_ACTIONS) console.log(`::error title=${name}::${String(detail).replace(/\n/g, ' ').slice(0, 500)}`);
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

try {
  await page.goto(S.base);
  await page.getByLabel('Email').fill('contract@flagwire.test');
  await page.getByRole('textbox', { name: 'Password' }).fill('contract-test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Flags' }).waitFor();

  await page.goto(`${S.base}/#/projects/${S.project}/flags`);
  await page.getByTestId('env-menu').click();
  await page.getByRole('menuitem', { name: new RegExp(S.env, 'i') }).click();
  await page.getByText('Checkout theme').waitFor();
  check('flag list shows the test flags', await page.getByText('banner-config').isVisible());
  await shot(page, '01-flags');

  await page.getByText('Spike flag').click();
  await page.getByRole('heading', { name: /Spike flag/ }).waitFor();
  await shot(page, '02-flag-targeting');

  await page.getByRole('button', { name: '+ Add rule' }).click();
  await page.getByRole('button', { name: 'Review and save' }).click();
  await page.getByPlaceholder('Why this change?').fill('UI smoke test');
  await shot(page, '03-review');
  // The new rule has an empty value list, so the server must refuse it with a message.
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.locator('.toast.error').waitFor();
  check('invalid rule is refused with a message', (await page.locator('.toast.error').textContent()).includes('value'));
  await page.getByRole('button', { name: 'Back' }).click();
  await page.locator('.rule').last().getByPlaceholder('values, comma separated').fill('@acme.dev');
  await page.getByRole('button', { name: 'Review and save' }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved. Connected SDKs have the change.').waitFor();
  check('rule saves', true);
  await shot(page, '04-saved');

  await page.getByRole('tab', { name: 'Settings' }).click();
  await shot(page, '05-settings');
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByText('UI smoke test').waitFor();
  check('history shows the comment', true);
  await shot(page, '06-history');

  await page.getByRole('link', { name: 'Environments' }).click();
  await page.getByRole('heading', { name: 'Environments' }).waitFor();
  await shot(page, '07-environments');

  await page.getByRole('link', { name: 'Audit log' }).click();
  await page.getByRole('heading', { name: 'Audit log' }).waitFor();
  await shot(page, '08-audit');

  for (const extra of process.argv.slice(2)) {
    await page.getByRole('link', { name: extra }).click();
    await page.getByRole('heading', { name: extra }).waitFor();
    await shot(page, `09-${extra.toLowerCase().replace(/\W+/g, '-')}`);
  }
  check('no page errors', errors.length === 0, errors.join(' | '));
  if (errors.length) console.log(errors.join('\n'));
} catch (e) {
  check('smoke test step', false, e.message);
  await shot(page, 'zz-failure');
} finally {
  await browser.close();
}
console.log(failures ? `\nUI: ${failures} failure(s)` : '\nUI: all passed');
process.exit(failures ? 1 : 0);
