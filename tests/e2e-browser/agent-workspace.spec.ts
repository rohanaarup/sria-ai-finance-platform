/**
 * G2-09 AGENT SRIA Workspace Playwright E2E, Accessibility (axe WCAG 2.2 AA), Keyboard & Responsive Suite.
 *
 * Precondition: CAP server on http://127.0.0.1:4004 and Vite dev server on http://127.0.0.1:5173.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.describe('AGENT SRIA Workspace — End-to-End Journeys, Accessibility & Responsive', () => {
  test('Journey 1: Create task, inspect evidence, submit feedback, rename, search and reopen run', async ({
    page,
  }) => {
    await page.goto('/');

    // Lands on AGENT SRIA 3-pane workspace by default
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();
    await expect(page.getByTestId('env-tier-badge')).toBeVisible();
    await expect(page.getByTestId('synthetic-data-banner')).toBeVisible();
    await expect(page.getByTestId('agent-task-rail')).toBeVisible();
    await expect(page.getByTestId('agent-activity-panel')).toBeVisible();

    // Launch starter task 0 (Company 1000 Revenue & Operating Profit)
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
    await page.getByTestId('feedback-comment-input').fill('Clear layout and fast verification');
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

  test('Journey 2: Compare widget + Role-bounded visibility (User / Details, no Admin button)', async ({
    page,
  }) => {
    await page.goto('/');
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
    await page.goto('/');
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

  test('G2-09.6: Keyboard-only navigation & axe-core WCAG 2.2 AA scans pass on key screens', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();

    // Scan initial workspace landing state (exclude minor color contrast checks? NO — full WCAG 2.2 AA!)
    const landingAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(landingAxe.violations).toEqual([]);

    // Keyboard-only focus & launch starter 0 via Enter/Space
    await page.getByTestId('starter-task-btn-0').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('agent-final-answer')).toBeVisible({ timeout: 25_000 });

    // Scan completed run view
    const activeAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(activeAxe.violations).toEqual([]);

    // Keyboard open Evidence Drawer, scan modal accessibility, and close with Escape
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
    // 1280x800 desktop 3-pane
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();
    const overflow1280 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(overflow1280).toBe(false);

    // 768x1024 tablet: activity collapses behind mobile toggle button
    await page.setViewportSize({ width: 768, height: 1024 });
    const overflow768 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(overflow768).toBe(false);
    await expect(page.getByTestId('mobile-activity-drawer-btn')).toBeVisible();
    await page.getByTestId('mobile-activity-drawer-btn').click();
    await expect(page.getByTestId('agent-activity-panel')).toBeVisible();

    // 360x800 mobile: both task rail and activity drawer toggle cleanly with no horizontal overflow
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('agent-sria-workspace')).toBeVisible();
    const overflow360 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(overflow360).toBe(false);
    await expect(page.getByTestId('mobile-tasks-drawer-btn')).toBeVisible();
    await page.getByTestId('mobile-tasks-drawer-btn').click();
    await expect(page.getByTestId('agent-task-rail')).toBeVisible();
  });
});

