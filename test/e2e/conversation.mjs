// Offline sample projects only. Shared by the browser and packaged desktop smoke checks.
export async function sayToProject(page, text) {
  const before = await page.locator('.chat .msg').count();
  await page.fill('#chat-in', text);
  await page.keyboard.press('Enter');
  await page.waitForFunction(n => document.querySelectorAll('.chat .msg').length >= n + 2 && !document.querySelector('.chat .typing'), before, { timeout: 15000 });
  return page.locator('.chat .msg').last();
}

export async function reviewFromChat(page, shot) {
  const chat = page.getByRole('complementary', { name: 'Project conversation' });
  const work = chat.locator('.chat-work');
  await work.getByRole('button', { name: 'Reply here' }).click();
  await sayToProject(page, 'Keep the opening quiet until we see the light.');
  await work.getByRole('button', { name: 'Run to review' }).click();
  await work.getByRole('button', { name: 'Run one pass' }).click();
  await work.getByText(/Sample text only/).waitFor({ timeout: 8000 });
  await work.getByRole('button', { name: 'Inspect work' }).click();
  const modal = page.getByRole('dialog', { name: 'Work inspector' });
  await modal.getByText('Current brief · v2').waitFor({ timeout: 5000 });
  await shot('03-inspect');
  await page.keyboard.press('Escape');
  await chat.locator('.chat-scope').selectOption('pin');
  await sayToProject(page, 'Keep the sun on the right throughout the film.');
  await chat.getByRole('button', { name: 'Pinned · 1' }).click();
  await chat.locator('.chat-pins').getByText(/Keep the sun/).waitFor({ timeout: 5000 });
  await chat.getByRole('button', { name: 'Unpin', exact: true }).click();
  await chat.getByRole('button', { name: 'Pinned · 0' }).click();
  await shot('03-direct');
}

export async function timeInChat(page, shot) {
  await page.getByRole('button', { name: 'Play film', exact: true }).click();
  const film = page.getByRole('dialog', { name: 'Play film' });
  const button = name => film.getByRole('button', { name, exact: true });
  await film.getByLabel('Jump to scene').selectOption('2');
  await film.locator('.sp-shot', { hasText: '3.1' }).waitFor();
  const frame = await film.getByTestId('film-frame').textContent();
  const composer = film.locator('.film-discussion #film-chat-in');
  await composer.fill('Hold this shot half a second longer. Keep the music and the full duration.');
  await composer.press('Enter');
  await film.locator('.film-compare', { hasText: '3.1 gains 15 frames' }).waitFor({ timeout: 8000 });
  await button('Original').click();
  await film.locator('.sp-shot', { hasText: '3.2' }).waitFor();
  await button('Preview').click();
  await film.locator('.sp-shot', { hasText: '3.1' }).waitFor();
  await shot('05-film-compare');
  await button('Accept timing').click();
  await film.locator('.film-discussion .msg', { hasText: 'Timing v1 saved' }).waitFor({ timeout: 8000 });
  if (await film.getByTestId('film-frame').textContent() !== frame) throw new Error('did not return to the selected frame');
  await page.keyboard.press('Escape');
  await film.waitFor({ state: 'hidden' });
}
