import { expect, test } from '@playwright/test';
import { PASSWORD, connectHost, joinPhone, wipeRoom } from './support.js';

test.beforeEach(async ({ page }) => {
  await connectHost(page);
  await wipeRoom(page);
});

test('host rejects a wrong password and never shows the party password', async ({ browser, page }) => {
  await expect(page.locator('body')).not.toContainText(PASSWORD);
  await expect(page.locator('#join-url')).not.toContainText(PASSWORD);
  await expect(page.locator('#start')).toBeDisabled();

  const stranger = await browser.newPage();
  await stranger.goto('/');
  await stranger.locator('#host-password').fill('NOPE');
  await stranger.locator('#host-form button[type="submit"]').click();
  await expect(stranger.locator('#host-error')).toHaveText('Wrong password');
  await expect(stranger.locator('#lobby')).toBeHidden();

  const lobby = await stranger.request.get('/api/lobby');
  expect(lobby.status()).toBe(403);
  expect(await lobby.text()).not.toContain(PASSWORD);
});

test('phone rejects a wrong password and a bad name', async ({ browser }) => {
  const phone = await browser.newPage();
  await phone.goto('/play');
  await phone.locator('#name').fill('SAM');
  await phone.locator('#password').fill('NOPE');
  await phone.locator('#join-form button[type="submit"]').click();
  await expect(phone.locator('#join-error')).toHaveText('Wrong password');
  await expect(phone.locator('#game')).toBeHidden();

  await phone.locator('#password').fill(PASSWORD);
  await phone.locator('#name').fill('!!!');
  await phone.locator('#join-form button[type="submit"]').click();
  await expect(phone.locator('#join-error')).toHaveText('Use 1–6 letters or numbers');
});

test('github pages origin can call the host', async ({ request }) => {
  const response = await request.post('/api/join', {
    headers: {
      Origin: 'https://kaiarbogast.github.io',
      'Content-Type': 'application/json'
    },
    data: { name: 'SAM', password: 'NOPE' }
  });
  expect(response.status()).toBe(401);
  expect(response.headers()['access-control-allow-origin']).toBe('https://kaiarbogast.github.io');
});

test('a phone joins, drops a pin, and the reveal stays hidden until the pin is locked', async ({ browser, page }) => {
  const phone = await browser.newPage();
  await joinPhone(phone, 'SAM');
  await expect(page.locator('#roster')).toContainText('SAM');

  await page.locator('#start').click();
  await expect(phone.locator('#photo')).toBeVisible();
  await expect(page.locator('#photo')).toBeVisible();
  await expect.poll(() => page.locator('#photo').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('#copyright')).toHaveText('© Fixture');

  const id = await phone.evaluate(() => localStorage.getItem('pinfall-id'));
  const secret = await phone.request.get(`/api/state?id=${id}`);
  const duringGuess = await secret.json();
  expect(duringGuess.phase).toBe('guess');
  expect(duringGuess.answer).toBeUndefined();
  expect(JSON.stringify(duringGuess)).not.toContain('45.5152');

  await phone.waitForSelector('#map.leaflet-container');
  await expect.poll(() => phone.locator('#map .leaflet-tile[src*="tile.openstreetmap.org"]').count()).toBeGreaterThan(0);
  await phone.locator('#map').click({ position: { x: 80, y: 80 } });
  await expect(phone.locator('#map .pin')).toBeVisible();
  await phone.locator('#lock').click();

  await expect(page.locator('#results')).toContainText('SAM');
  await expect.poll(() => page.locator('#map .leaflet-tile[src*="tile.openstreetmap.org"]').count()).toBeGreaterThan(0);
  await expect(phone.locator('#results')).toContainText('SAM');
  const revealed = await (await phone.request.get(`/api/state?id=${id}`)).json();
  expect(revealed.phase).toBe('reveal');
  expect(revealed.answer.lat).toBe(45.5152);
  expect(revealed.answer.lon).toBe(-122.6784);
});
