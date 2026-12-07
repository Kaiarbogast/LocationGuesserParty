import { expect } from '@playwright/test';

export const PASSWORD = 'TESTPW';

export async function connectHost(page) {
  await page.goto('/');
  await page.locator('#host-password').fill(PASSWORD);
  await page.locator('#host-form button[type="submit"]').click();
  await expect(page.locator('#lobby')).toBeVisible();
}

export async function wipeRoom(page) {
  await page.locator('#wipe').click();
  await expect(page.locator('#roster')).toContainText('Waiting for phones');
}

export async function joinPhone(page, name) {
  await page.goto('/play');
  await page.locator('#name').fill(name);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#join-form button[type="submit"]').click();
  await expect(page.locator('#game')).toBeVisible();
}
