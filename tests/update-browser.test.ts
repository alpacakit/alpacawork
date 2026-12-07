/** Real settings, confirmation and retry against the synthetic managed installation and loopback npm. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, expect, type Request } from '@playwright/test';
import { managedUpdateFixture } from './helpers/managed-update.ts';
import { fixtureRepositorySkills } from './helpers/update-service.ts';
import { simpleUpdateCandidate } from './helpers/simple-update-candidate.ts';

test('browser confirms after a manual skill edit, retries the same operation and reaches the updated release', { skip: process.platform !== 'linux' && 'GNU tar --transform and a linux-x64-glibc fixture image', timeout: 600000 }, async t => {
  const f = await managedUpdateFixture(t), candidate = await simpleUpdateCandidate(t, f);
  const skills = fixtureRepositorySkills(f);
  skills.failNextVersionCheck();
  // An unused older release and an obsolete/unpublished DB group must be collected by the real target controller.
  const obsoleteSource='e'.repeat(40),obsolete=join(f.releases,obsoleteSource),oldBackup=join(f.releases,'backups','obsolete');
  cpSync(f.release,obsolete,{recursive:true});writeFileSync(join(obsolete,'SOURCE'),obsoleteSource+'\n');
  mkdirSync(oldBackup,{recursive:true});writeFileSync(join(oldBackup,'control.sqlite'),'synthetic unpublished acquisition');
  mkdirSync(join(f.releases,'.release-metadata'));const provenance=join(f.releases,'.release-metadata',obsoleteSource+'.json');writeFileSync(provenance,'{}');
  await f.start();
  const settings = await f.call('/api/commands/settings/get');
  assert.equal((await f.call('/api/commands/settings/set', { key: 'language', value: 'en',
    expectedRevision: settings.body.revision, timeZone: 'Asia/Tokyo' }, { 'X-Alpacawork-Op-Id': randomUUID() })).status, 200);
  const status = await f.call('/api/update/status');
  const origin = new URL(status.url).origin;
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Asia/Tokyo', serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return /^https?:$/.test(url.protocol) && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      ? route.abort('blockedbyclient') : route.continue();
  });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  try {
    await page.goto(origin + '/?agent=1');
    await expect(page.locator('[data-update-mark="available"]')).toBeVisible({ timeout: 30000 });
    await page.getByRole('button', { name: /^Settings \(.+ available\)$/ }).click();
    await page.getByRole('tab', { name: 'Update', exact: true }).click();
    await expect(page.locator('[data-update-target="askmeclearly"]')).toBeVisible();
    assert.ok(await page.locator('[data-settings-update]').evaluate(el => el.scrollWidth <= el.clientWidth));
    const repeatedReview: string[] = [];
    const observeReview = (request: Request) => {
      if (new URL(request.url()).pathname === '/api/update/review') repeatedReview.push(request.url());
    };
    page.on('request', observeReview);
    await expect(page.locator('[data-update-target="agent-browser"]')).toHaveCount(0);
    await page.locator('[data-update-action]').click();
    await expect(page.locator('[data-update-confirm]')).toBeVisible();
    await expect(page.locator('[data-update-overwrite]')).toContainText('alpacawork');
    await expect(page.locator('[data-update-overwrite]')).toContainText('askmeclearly');
    await expect(page.locator('[data-update-target="doyourjob"]')).toHaveCount(0);
    await expect(page.locator('[data-update-overwrite]')).not.toContainText('doyourjob');
    page.off('request', observeReview);
    assert.deepEqual(repeatedReview, [], 'the button reuses the visible review');

    // This happens after the real review. It must not invalidate the one confirmation.
    const skill = join(f.skills, 'alpacawork', 'SKILL.md'), edited = 'Manual edit after opening the confirmation.\n';
    writeFileSync(skill, edited);
    candidate.failMetadata(true);
    const firstResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/update/confirm'
      && response.request().method() === 'POST');
    await page.locator('[data-update-submit]').click();
    const accepted = await firstResponse;
    assert.equal(accepted.status(), 200, await accepted.text());
    const confirmation = accepted.request().postDataJSON();
    await expect(page.locator('[data-update-confirm]')).toHaveCount(0);
    await expect(page.locator('[data-update-state]')).toContainText('The download failed', { timeout: 45000 });
    assert.equal(readFileSync(skill, 'utf8'), edited, 'failed acquisition has not placed skills');
    await f.awaitUpdateControllers(confirmation.opId);

    candidate.failMetadata(false);
    const retryResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/update/confirm'
      && response.request().method() === 'POST');
    await page.locator('[data-update-action]').click();
    const retried = await retryResponse;
    assert.equal(retried.status(), 200, await retried.text());
    assert.deepEqual(retried.request().postDataJSON(), confirmation, 'retry retains the original confirmation');
    await expect(page.locator('[data-update-confirm]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible({ timeout: 240000 });
    assert.notEqual(readFileSync(skill, 'utf8'), edited, 'the confirmed update overwrote the edited managed skill');
    assert.equal((await f.call('/api/update/status')).body.kind, 'done');
    await f.awaitUpdateControllers(confirmation.opId);
    assert.equal(readFileSync(join(f.skills,'askmeclearly/SKILL.md'),'utf8'),'updated askmeclearly');
    assert.equal(readFileSync(join(f.skills,'doyourjob/SKILL.md'),'utf8'),'original doyourjob');
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await page.setViewportSize({width:390,height:844});
    await page.locator('[data-bar-menu-trigger]').click();
    await page.locator('[data-bar-menu-settings]').click();
    await page.getByRole('tab', { name: 'Update', exact: true }).click();
    await expect(page.locator('[data-settings-update] [data-message=caution]')).toContainText('doyourjob');
    assert.ok(await page.locator('[data-settings-update]').evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.locator('[data-settings-update]').getByRole('button', { name: 'Recommended skills', exact: true }).click();
    const doyourjob = page.locator('[data-settings-skill="doyourjob"]');
    const retry = doyourjob.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    assert.equal((await f.call('/api/skills')).body.repositoryUpdateFailures?.[0]?.reason, 'unreachable');
    skills.allowRetry();
    await retry.click();
    await expect.poll(async () => (await f.call('/api/skills')).body.repositoryUpdateFailures ?? []).toEqual([]);
    await expect(retry).toHaveCount(0);
    assert.equal(readFileSync(join(f.skills,'doyourjob/SKILL.md'),'utf8'),'updated doyourjob');
    const journal=JSON.parse(readFileSync(join(f.releases,'switch.json'),'utf8'));
    assert.equal(journal.phase,'committed');assert(existsSync(journal.backup));
    assert.deepEqual(readdirSync(join(f.releases,'backups')),[confirmation.opId]);
    assert.equal(existsSync(oldBackup),false);assert.equal(existsSync(obsolete),false);assert.equal(existsSync(provenance),false);
    await context.tracing.stop();
  } catch (error) {
    const evidence = resolve('.local/test-failures', 'update-browser-' + randomUUID());
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, 'screen.png'), fullPage: true }).catch(() => {});
    await context.tracing.stop({ path: join(evidence, 'trace.zip') }).catch(() => {});
    writeFileSync(join(evidence, 'failure.txt'), String(error));
    throw error;
  } finally {
    await browser.close();
  }
});
