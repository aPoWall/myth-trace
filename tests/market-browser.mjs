import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const playwrightModule = process.env.PLAYWRIGHT_MODULE;
const base = process.env.MARKET_TEST_URL || 'http://127.0.0.1:8787/market.html';

test('market shows real-shaped quotes and candle history, and retains them on network failure', {
  skip: !playwrightModule && 'set PLAYWRIGHT_MODULE to the installed Playwright entry point',
}, async () => {
  const { chromium } = await import(pathToFileURL(playwrightModule));
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const failures = [];
  const requests = [];
  await page.clock.install();
  let offline = false;
  page.on('pageerror', error => failures.push(error.message));
  await page.route('https://api.exchange.coinbase.com/**', async route => {
    const url = new URL(route.request().url());
    const [, , pair, resource] = url.pathname.split('/');
    requests.push({
      pair, resource, granularity: url.searchParams.get('granularity'),
      span: (Date.parse(url.searchParams.get('end')) - Date.parse(url.searchParams.get('start'))) / 1000,
    });
    if (offline) {
      await route.abort('failed');
      return;
    }
    const ether = pair === 'ETH-USD';
    const spot = ether ? 2500.12 : 95000.34;
    const time = Math.floor(Date.now() / 1000);
    const interval = Number(url.searchParams.get('granularity'));
    const boundary = Math.floor(time / interval) * interval;
    const history = [0, 1, 2, 3].map(step => [
      boundary - step * interval, spot - 500, spot + 500, spot - 300, spot - step * 150, 100,
    ]);
    await route.fulfill({
      json: resource === 'ticker' ? { price: String(spot), time: new Date().toISOString() } : history,
      headers: { 'Access-Control-Allow-Origin': '*' },
    });
  });
  const waitForText = (selector, value) =>
    page.waitForFunction(([selector, value]) => document.querySelector(selector)?.textContent.includes(value), [selector, value]);
  try {
    assert.equal((await page.goto(base)).status(), 200, 'the standalone market route exists');
    await waitForText('#spot-price', '$95,000.34');
    await waitForText('#chart-reading', '$94,850.34');
    const history24h = requests.find(r => r.pair === 'BTC-USD' && r.resource === 'candles');
    assert.equal(history24h.span, 87_300, '24 hours of closes need an additional 15-minute opening bucket');
    await page.getByRole('button', { name: /ETH \/ USD/ }).click();
    await waitForText('#spot-price', '$2,500.12');
    await waitForText('#chart-reading', '$2,350.12');
    await page.getByRole('button', { name: '7D', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#chart-period').textContent.includes('1 hour'));
    assert(requests.some(r => r.pair === 'ETH-USD' && r.resource === 'candles' && r.granularity === '3600'));
    const cursor = page.getByRole('slider', { name: 'Inspect candle close' });
    await cursor.press('ArrowLeft');
    await waitForText('#chart-reading', '$2,200.12');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    const setHidden = hidden => page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await setHidden(true);
    const beforeHide = requests.length;
    await page.clock.fastForward(25_000);
    assert.equal(requests.length, beforeHide, 'no polling while hidden');
    const quotesResumed = page.waitForRequest(request => request.url().endsWith('/ticker'));
    await setHidden(false);
    await quotesResumed;
    await page.getByRole('button', { name: 'Pause updates' }).click();
    await waitForText('#feed-status', 'Paused');
    const beforePause = requests.length;
    await page.clock.fastForward(25_000);
    assert.equal(requests.length, beforePause, 'no polling while explicitly paused');
    offline = true;
    await page.getByRole('button', { name: 'Resume updates' }).click();
    await waitForText('#feed-status', 'Feed unavailable');
    assert.equal(await page.locator('#spot-price').textContent(), '$2,500.12');
    await waitForText('#chart-reading', '$2,200.12');
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});
