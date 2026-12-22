// Use a fresh workspace project with local placeholder media. Exercise the same flow on both platforms.
export async function reviewStages(page, base, capture) {
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  await page.goto(base + '/w/al-noor-studio/projects');
  await button(page, 'New project').click();
  await page.fill('#np-name', 'By the pier');
  await page.fill('#np-key', 'PIER');
  await button(page, 'Create project').click();
  await page.waitForURL(/\/p\/PIER$/);
  await page.locator('.hdr .tabs .tab', { hasText: 'Script' }).click();
  await page.locator('.script-import textarea').fill('Title: By the pier\n\n## Dawn\nA boat leaves the pier.');
  await page.getByRole('button', { name: /Break into scenes/ }).click();
  await page.locator('.script .ln', { hasText: 'A boat leaves the pier' }).waitFor();

  const chat = page.locator('#chat-in');
  if (!await chat.isVisible()) await button(page.locator('.hdr'), 'Noor').click();
  await chat.fill('Review the storyboard');
  await chat.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Stage reviews' });
  const action = name => button(panel, name);
  await action('Review script v1').click();
  await panel.locator('.stage-script').getByText(/A boat leaves/).waitFor();
  await action('Lock script').click();
  await action('Review script v1').waitFor({ state: 'hidden' });
  await panel.getByText('Pick a keyframe for shot 1.1.').waitFor();
  await panel.getByRole('link', { name: 'Open storyboard' }).click();
  await button(page, 'Shot 1.1').click();
  const shot = page.getByRole('dialog', { name: 'Shot 1.1' });
  await button(shot, 'Draw').click();
  await shot.locator('.imgs .tile').first().click();
  await page.locator('.toast', { hasText: 'Keyframe picked for 1.1' }).first().waitFor();
  await page.keyboard.press('Escape');
  await button(page.locator('.chat'), 'Stage reviews').click();

  async function approve(stage) {
    const approve = action('Approve ' + stage);
    await approve.waitFor();
    if (!await approve.isDisabled()) throw new Error('warning acceptance was optional');
    await panel.getByRole('checkbox', { name: /I accept these warnings/ }).check();
    await approve.click();
    await panel.locator('h2', { hasText: 'v1 · Approved' }).waitFor();
  }
  await action('Request storyboard review').click();
  await panel.locator('.stage-board img').first().waitFor();
  await capture('16-stage-board');
  await approve('storyboard');
  await action('Review prototype').click();
  await action('Request prototype review').click();
  await approve('prototype');
  await page.locator('.stage-future[aria-current="step"]').waitFor();
  await action('Based on Storyboard v1').click();
  await panel.getByLabel('Review note').fill('Change the angle on the opening shot.');
  await action('Reopen storyboard').click();
  await panel.locator('h2', { hasText: 'Storyboard v1 · Reopened' }).waitFor();
  await page.keyboard.press('Escape');

  // History is durable after reloading and the stored cut cannot mutate the working film.
  await page.reload();
  const receipt = page.locator('.chat .msg', { hasText: 'approved Prototype v1' });
  await button(receipt, 'View saved review').click();
  await panel.getByText('Prototype v1 · Approved · Earlier version').waitFor();
  if (await action('Approve prototype').count()) throw new Error('stale review offered approval');
  await action('Play saved prototype').click();
  const saved = page.getByRole('dialog', { name: 'Prototype v1', exact: true });
  await saved.getByText('Saved review · Read only').waitFor();
  if (await saved.locator('textarea').count()) throw new Error('historical review allows edits');
  await button(saved, 'Play').click();
  await page.waitForFunction(() => Number(document.querySelector('[data-testid="film-frame"]')?.textContent) > 0);
  await capture('17-saved-film');
  await page.keyboard.press('Escape');
  await saved.waitFor({ state: 'hidden' });
  await panel.waitFor();
  await page.keyboard.press('Escape');
}
