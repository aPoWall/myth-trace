import { createRequire } from 'node:module';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Reuse an existing QA runtime; never installs a production dependency.
const require = createRequire(import.meta.url);
async function installedPlaywright() {
  if (process.env.PLAYWRIGHT_MODULE) return require(process.env.PLAYWRIGHT_MODULE);
  try { return require('playwright'); } catch {}
  const cache = join(homedir(), '.npm', '_npx');
  for (const entry of await readdir(cache).catch(() => [])) {
    try { return require(require.resolve('playwright', { paths: [join(cache, entry)] })); } catch {}
  }
  throw new Error('Install Playwright for QA or set PLAYWRIGHT_MODULE to an existing runtime.');
}
export const { chromium } = await installedPlaywright();

export async function openStoryCard(page, id) {
  const button = page.locator(`button[data-workflow="${id}"],button[data-story-cue="${id}"],button[data-demo-template="${id}"]`);
  if (id === 'memory') {
    if (await page.locator('#scene-console').isHidden()) await page.locator('#controls [data-action="scene"],.controls [data-action="scene"]').first().click();
  } else {
    const deck = await button.evaluate(node => node.closest('[data-card-set]').dataset.cardSet);
    if (await page.locator('#card-deck').inputValue() !== deck) await page.locator('#card-deck').selectOption(deck);
  }
  await button.click();
  return button;
}

export async function applyStory(page, id) {
  await openStoryCard(page, id);
  await page.locator('[data-story-apply]').click();
}
