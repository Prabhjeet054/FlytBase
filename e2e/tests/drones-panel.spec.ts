import { expect, test, type Page } from '@playwright/test';
import { createIncidentAsOperator } from '../helpers/incident.js';

const M3TD_ID = 'd0000002-0000-4000-8000-000000000002';
const cockpitURL = process.env.COCKPIT_URL ?? 'http://127.0.0.1:4100';

test('drone detail keeps unknown fields honest through a drop, a link loss, and a tether', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'The simulator cockpit is shared.');
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await createIncidentAsOperator(page);
  await page.getByRole('button', { name: 'Close invites' }).click();
  await page.getByRole('tab', { name: 'Drones' }).click();
  await attachDrone(page, 'M3TD Bravo');
  await attachDrone(page, 'Tether T1 West');

  await openDrone(page, 'M3TD Bravo');
  const ambient = fieldRow(page, 'ambient_temp_c');
  await expect(ambient.locator('.freshness')).toHaveAttribute('data-freshness', 'live', {
    timeout: 15_000,
  });
  await muteField(M3TD_ID, 'ambient_temp_c', true);
  await expect(ambient.locator('.freshness')).toHaveAttribute('data-freshness', 'stale', {
    timeout: 12_000,
  });
  await expect(ambient.locator('.freshness')).toContainText(/old/);
  for (const key of ['battery_pct', 'battery_voltage_v', 'satellites', 'link_dbm']) {
    await expect(fieldRow(page, key).locator('.freshness')).toHaveAttribute('data-freshness', 'live');
  }

  await muteField(M3TD_ID, 'ambient_temp_c', false);
  await expect(ambient.locator('.freshness')).toHaveAttribute('data-freshness', 'live', {
    timeout: 8_000,
  });

  await forceLinkLoss(M3TD_ID, 20);
  await expect(page.locator('[data-drone-freshness]')).toHaveAttribute(
    'data-drone-freshness',
    'disconnected',
    { timeout: 15_000 },
  );
  const rows = page.locator('[data-telemetry-field]');
  const count = await rows.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    await expect(row.locator('.freshness')).toHaveAttribute('data-freshness', 'disconnected');
    await expect(row.locator('.drone-value-old')).toHaveText('old');
    await expect(row.locator('.drone-metric-value')).not.toHaveText(/^\s*$/);
  }
  const frozen = await fieldValues(page);
  await page.waitForTimeout(1_500);
  expect(await fieldValues(page)).toEqual(frozen);

  await expect(page.locator('[data-drone-freshness]')).toHaveAttribute('data-drone-freshness', 'live', {
    timeout: 25_000,
  });
  await expect(ambient.locator('.freshness')).toHaveAttribute('data-freshness', 'live');
  await expect(fieldRow(page, 'battery_pct').locator('.freshness')).toHaveAttribute(
    'data-freshness',
    'live',
  );
  await expect(page.locator('.drone-value-old')).toHaveCount(0);

  await page.getByRole('button', { name: 'Back to drones' }).click();
  const tether = page.locator('[data-drone-open]', { hasText: 'Tether T1 West' });
  await expect(tether).toContainText('—');
  await expect(tether).not.toContainText(/%/);
  await openDrone(page, 'Tether T1 West');
  await expect(page.locator('[data-telemetry-field="tether_tension_n"]')).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator('[data-telemetry-field*="battery"]')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

function fieldRow(page: Page, key: string) {
  return page.locator(`[data-telemetry-field="${key}"]`);
}

async function fieldValues(page: Page): Promise<Record<string, string>> {
  return page.locator('[data-telemetry-field]').evaluateAll((rows) => {
    const values: Record<string, string> = {};
    for (const row of rows) {
      const key = row.getAttribute('data-telemetry-field');
      const value = row.querySelector('.drone-metric-value')?.textContent?.replace(/\s*old\s*$/, '').trim();
      if (key && value) values[key] = value;
    }
    return values;
  });
}

async function attachDrone(page: Page, name: string): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Attach drones' });
  if (await toggle.isVisible()) await toggle.click();
  const row = page.locator('.drone-inventory-row', { hasText: name });
  await row.getByRole('button', { name: 'Attach', exact: true }).click();
  await expect(page.locator('[data-drone-open]', { hasText: name })).toBeVisible({ timeout: 15_000 });
}

async function openDrone(page: Page, name: string): Promise<void> {
  await page.locator('[data-drone-open]', { hasText: name }).click();
  await expect(page.locator('[data-drone-detail]')).toBeVisible();
  const showTelemetry = page.getByRole('button', { name: 'Telemetry Show' });
  if (await showTelemetry.isVisible()) await showTelemetry.click();
}

async function muteField(droneId: string, fieldKey: string, muted: boolean): Promise<void> {
  const response = await fetch(
    `${cockpitURL}/api/drones/${droneId}/${encodeURIComponent('fields')}/${encodeURIComponent(fieldKey)}/mute`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ muted }),
    },
  );
  if (!response.ok) throw new Error(`Mute ${fieldKey} failed: ${response.status}`);
}

async function forceLinkLoss(droneId: string, durationSec: number): Promise<void> {
  const response = await fetch(`${cockpitURL}/api/drones/${droneId}/link-loss`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ durationSec }),
  });
  if (!response.ok) throw new Error(`Link loss failed: ${response.status}`);
}
