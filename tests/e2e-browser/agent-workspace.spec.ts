/**
 * G2-09 AGENT SRIA Workspace Playwright E2E, Accessibility (axe WCAG 2.2 AA), Keyboard & Responsive Suite.
 *
 * Precondition: CAP server on http://localhost:4004 and Vite dev server on http://localhost:5173.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.describe('AGENT SRIA Workspace — End-to-End Journeys, Accessibility & Responsive', () => {
  test('Journey 1: Home Overview orientation -> Open AGENT SRIA Bot -> Create, evidence, feedback, rename & reopen', async ({
    page,
  }) => {
    await page.goto('/');

    // Lands cleanly on Guided Home Overview (no abrupt confusion), shows animated SRIA Bot & clear module cards
    await expect(page.getByTestId('sria-home-overview')).toBeVisible();
    await expect(page.getByTestId('sria-bot-avatar').first()).toBeVisible();
    await expect(page.getByTestId('env-tier-badge')).toBeVisible();

    // Open AGENT SRIA Bot Workspace via primary CTA
    await page.getByTestId('home-open-agent-btn').click();
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();
    await expect(page.getByTestId('synthetic-data-banner')).toBeVisible();
    await expect(page.getByTestId('agent-task-rail')).toBeVisible();
    await expect(page.getByTestId('agent-activity-panel')).toBeVisible();
    await expect(page.getByTestId('agent-chat-input')).toBeVisible();

    // Launch starter capability card 0 (Company 1000 Revenue & Net Profit)
    await page.getByTestId('starter-task-btn-0').click();

    // Wait for completed verified answer and KPI cards
    await expect(page.getByTestId('agent-final-answer')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('canvas-evidence-btn')).toBeVisible();

    // Open Evidence Drawer and close with Escape (dialog keyboard hygiene)
    await page.getByTestId('canvas-evidence-btn').click();
    await expect(page.getByTestId('agent-evidence-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('agent-evidence-drawer')).toBeHidden();

    // Submit non-financial feedback (thumbs up + UX comment)
    await expect(page.getByTestId('agent-feedback-bar')).toBeVisible();
    await page.getByTestId('feedback-thumbs-up').click();
    await page.getByTestId('feedback-comment-input').fill('Clear bot workspace layout and fast verification');
    await page.getByTestId('feedback-submit-btn').click();
    await expect(page.getByTestId('agent-feedback-bar')).toContainText('Thank you');

    // Rename the exact completed run just created in TaskRail
    const runId = await page.getByTestId('current-task-header').getAttribute('data-run-id');
    expect(runId).toBeTruthy();
    const targetRailItem = page.getByTestId(`task-rail-item-${runId}`);
    await expect(targetRailItem).toBeVisible();

    await page.getByTestId(`rename-task-btn-${runId}`).click();
    await page.getByLabel('Rename task title').fill('Q4 Exec Margin Review');
    await page.getByLabel('Save task name').click();
    await expect(targetRailItem).toContainText('Q4 Exec Margin Review');

    // Switch back to New Task, search for the renamed run, and reopen it
    await page.getByTestId('new-agent-task-btn').click();
    await page.getByTestId('task-rail-search').fill('Exec Margin');
    const reopenedItem = page.getByTestId(`task-rail-item-${runId}`);
    await expect(reopenedItem).toBeVisible();
    await reopenedItem.click();

    // Honest stale-snapshot warning appears on reopened completed runs
    await expect(page.getByTestId('reopened-stale-banner')).toBeVisible();
    await expect(page.getByTestId('agent-final-answer')).toBeVisible();
  });

  test('Journey 2: Template Studio is distinct with SRIA Bot attribution + Compare & Visibility levels work', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('home-open-studio-btn').click();

    // Template Studio renders SRIA Bot badge and Guided Scope & Metric Picker (NO duplicate freeform prompt composer)
    await expect(page.getByTestId('template-studio-page')).toBeVisible();
    await expect(page.getByTestId('template-studio-page')).toContainText('Compiled by AGENT SRIA Bot');
    await expect(page.getByTestId('studio-build-report-btn')).toBeVisible();
    await expect(page.getByText('Ask AI Finance Analyst')).toHaveCount(0);

    // Switch cleanly into AGENT SRIA Bot view via sidebar
    await page.getByTestId('nav-agent-workspace').click();
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();

    // Default Vite proxy user is FinanceManager -> allowed User & Details, NOT Admin
    await expect(page.getByTestId('visibility-mode-user')).toBeVisible();
    await expect(page.getByTestId('visibility-mode-details')).toBeVisible();
    await expect(page.getByTestId('visibility-mode-admin')).toHaveCount(0);

    // Run comparison starter task (1000 vs 2000)
    await page.getByTestId('starter-task-btn-1').click();
    await expect(page.getByTestId('agent-final-answer')).toBeVisible({ timeout: 25_000 });

    // Switch visibility User -> Details and inspect Governance / Policy & Context tab
    await page.getByTestId('visibility-mode-details').click();
    await page.getByTestId('activity-tab-governance').click();
    await expect(page.getByTestId('agent-activity-panel')).toContainText('Context Used');

    // Switch back to Timeline tab and confirm events rendered
    await page.getByRole('tab', { name: 'Timeline & Tools' }).click();
    await expect(page.getByTestId('agent-activity-panel')).toContainText('run.');
  });

  test('Journey 3: Plan Preview Approval flow — Cancel then Approve cleanly', async ({ page }) => {
    await page.goto('/?view=agent');
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();

    // Starter task 3 touches 3 company codes -> triggers Plan Preview AWAITING_APPROVAL
    await page.getByTestId('starter-task-btn-3').click();
    await expect(page.getByTestId('agent-plan-preview')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('run-waiting-live-region')).toBeVisible();

    // Reject/Cancel Plan Preview
    await page.getByTestId('plan-preview-reject-btn').click();
    await expect(page.getByTestId('agent-sria-workspace')).toContainText('Cancelled', {
      timeout: 15_000,
    });

    // Start again and Approve Plan Preview -> completes cleanly
    await page.getByTestId('new-agent-task-btn').click();
    await page.getByTestId('starter-task-btn-3').click();
    await expect(page.getByTestId('agent-plan-preview')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('plan-preview-approve-btn').click();
    await expect(page.getByTestId('agent-final-answer')).toBeVisible({ timeout: 30_000 });
  });

  test('G2-09.6: Keyboard-only navigation & axe-core WCAG 2.2 AA scans pass across Home, Agent Bot, Studio & Drawer', async ({
    page,
  }) => {
    // 1) Scan Home Overview
    await page.goto('/');
    await expect(page.getByTestId('sria-home-overview')).toBeVisible();
    const homeAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(homeAxe.violations).toEqual([]);

    // 2) Navigate to Template Studio & scan
    await page.getByTestId('home-open-studio-btn').click();
    await expect(page.getByTestId('template-studio-page')).toBeVisible();
    const studioAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(studioAxe.violations).toEqual([]);

    // 3) Enter AGENT SRIA Bot Workspace & scan welcome stage
    await page.getByTestId('nav-agent-workspace').click();
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();
    const botLandingAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(botLandingAxe.violations).toEqual([]);

    // 4) Keyboard-only launch starter 0 via Enter and scan completed run view
    await page.getByTestId('starter-task-btn-0').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('agent-final-answer')).toBeVisible({ timeout: 25_000 });

    const activeAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(activeAxe.violations).toEqual([]);

    // 5) Keyboard open Evidence Drawer, scan modal accessibility, and close with Escape
    await page.getByTestId('canvas-evidence-btn').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('agent-evidence-drawer')).toBeVisible();

    const drawerAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(drawerAxe.violations).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('agent-evidence-drawer')).toBeHidden();
  });

  test('G2-09.8: Responsive layouts at 360px, 768px, and 1280px have zero horizontal overflow', async ({
    page,
  }) => {
    // 1280x800 Home + 3-pane Agent Bot
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('sria-home-overview')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);

    await page.getByTestId('home-open-agent-btn').click();
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);

    // 768x1024 tablet: activity collapses behind mobile toggle button
    await page.setViewportSize({ width: 768, height: 1024 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
    await expect(page.getByTestId('mobile-activity-drawer-btn')).toBeVisible();
    await page.getByTestId('mobile-activity-drawer-btn').click();
    await expect(page.getByTestId('agent-activity-panel')).toBeVisible();

    // 360x800 mobile: Home + dual drawers toggle cleanly with no horizontal overflow
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
    await page.getByTestId('home-open-agent-btn').click();
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
    await expect(page.getByTestId('mobile-tasks-drawer-btn')).toBeVisible();
    await page.getByTestId('mobile-tasks-drawer-btn').click();
    await expect(page.getByTestId('agent-task-rail')).toBeVisible();
  });
});
