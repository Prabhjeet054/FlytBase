import { devices, type Browser, type Page } from '@playwright/test';

export type JoinDevice = 'desktop-chrome' | 'pixel-7' | 'iphone-14';

export interface JoinAsOptions {
  name: string;
  org: string;
  role: string;
  device: JoinDevice;
}

const deviceDescriptors = {
  'desktop-chrome': devices['Desktop Chrome'],
  'pixel-7': devices['Pixel 7'],
  'iphone-14': devices['iPhone 14'],
};

export async function createIncidentAsOperator(
  page: Page,
): Promise<{ incidentId: string; inviteUrl: string }> {
  await page.goto('/ops');
  await page
    .getByLabel('Operator passcode')
    .fill(process.env.E2E_OPERATOR_PASSCODE ?? 'e2e-operator-passcode');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { name: 'Operator console' }).waitFor();
  await page.getByRole('button', { name: 'Start incident' }).first().click();
  await page.getByLabel('Incident title').fill('E2E operator incident');
  await page
    .locator('.incident-create-card')
    .getByRole('button', { name: 'Start incident' })
    .click();
  await page.waitForURL(/\/ops\/incidents\/[^/]+$/);

  const incidentId = new URL(page.url()).pathname.split('/').at(-1);
  if (!incidentId) {
    throw new Error('Operator console navigated without an incident ID');
  }

  const inviteUrl = new URL(`/j/${encodeURIComponent(incidentId)}`, page.url()).toString();
  return { incidentId, inviteUrl };
}

export async function joinAs(
  browser: Browser,
  inviteUrl: string,
  options: JoinAsOptions,
): Promise<Page> {
  const { name, device } = options;
  const context = await browser.newContext(deviceDescriptors[device]);
  const page = await context.newPage();

  await page.goto(inviteUrl);
  await page.getByLabel('Your name or callsign').fill(name);
  await page.getByRole('button', { name: 'Join incident' }).click();
  await page.waitForURL(/\/i\/[^/]+$/);
  return page;
}
