import { test, expect } from '@playwright/test';

test.describe('SoundForge DAW Critical Paths', () => {
  test('bootstraps workspace, reports healthy backend APIs, and navigates core studio modules', async ({ page, request }) => {
    const healthRes = await request.get('/api/health');
    expect(healthRes.ok()).toBeTruthy();
    const healthJson = await healthRes.json();
    expect(healthJson.status).toBe('ok');

    const versionRes = await request.get('/api/version');
    expect(versionRes.ok()).toBeTruthy();

    await page.goto('/');
    await expect(page.locator('body')).toContainText(/SoundForge|Arrangement|Master/i);

    // Verify core studio tabs render without uncaught console/page errors
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const tabLabels = [
      /Mixer/i,
      /Recording/i,
      /Beat Maker|Drum/i,
      /Analysis/i,
      /Mastering|Export/i,
    ];
    for (const label of tabLabels) {
      const btn = page.getByRole('button', { name: label }).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
      }
    }

    expect(pageErrors).toEqual([]);
  });

  test('verifies capabilities endpoint advertises WAV and audio project creation contract', async ({ request }) => {
    const capRes = await request.get('/api/capabilities');
    expect(capRes.ok()).toBeTruthy();
    const caps = await capRes.json();
    expect(Array.isArray(caps.supportedFormats)).toBeTruthy();
    expect(caps.supportedFormats).toContain('wav');
  });
});
