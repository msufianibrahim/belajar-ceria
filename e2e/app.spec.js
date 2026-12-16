import { test, expect } from '@playwright/test';

const KEY = 'belajar-ceria-v1';

// Open the app with a fresh (or seeded) save. `?test` turns on window.__test.
// "Practice first" and automatic practice topics are off unless a test turns them on.
async function open(page, seed = {}) {
  seed = { ...seed, settings: { practiceFirst: false, practiceAuto: false, ...seed.settings } };
  await page.goto('/?test');
  if (seed) {
    await page.evaluate(([k, s]) => localStorage.setItem(k, JSON.stringify(s)), [KEY, seed]);
    await page.reload();
  }
}

const choices = (page) => page.locator('.choice');
const correctIndex = (page) => page.evaluate(() => window.__test.correctIndex());

async function typeAnswer(page, value) {
  for (const d of String(value)) await page.locator(`.key[data-arg="${d}"]`).click();
  await page.getByRole('button', { name: 'Enter' }).click();
}

async function answerRight(page) {
  if (await page.locator('.checker').count()) {
    await page.locator('.check.yes').click();
    await expect(page.locator('.check.right')).toHaveCount(0);
    return;
  }
  if (await page.locator('.keypad').count()) {
    await typeAnswer(page, await page.evaluate(() => window.__test.answer()));
    await expect(page.locator('.typed.right')).toHaveCount(0);
    return;
  }
  await choices(page).nth(await correctIndex(page)).click();
  // Wait for the feedback animation to finish and the next screen to render.
  await expect(page.locator('.choice.right, .choice.picked')).toHaveCount(0);
}

async function answerWrong(page) {
  const i = await correctIndex(page);
  const n = await choices(page).count();
  await choices(page).nth((i + 1) % n).click();
  await expect(page.locator('.choice.picked')).toHaveCount(0);
}

const coins = (page) => page.locator('.coins');
const placed = { placed: { math: true } };

test('home: all subjects open', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('button', { name: /Maths/ })).toBeEnabled();
  await expect(page.locator('.tile.locked')).toHaveCount(0);
  await expect(coins(page)).toHaveText('🪙 0');
});

test('placement: a child who gets everything right starts at the top level', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: /Maths/ }).click();
  for (let i = 0; i < 20; i++) await answerRight(page); // 10 main levels × 2 questions
  await expect(page.locator('.level:not(.locked)')).toHaveCount(18);
});

test('placement: a child who misses early starts at level 1, with no "wrong" shown', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: /Maths/ }).click();
  await answerWrong(page);
  await expect(page.locator('.choice.wrong')).toHaveCount(0);
  await answerWrong(page);
  await expect(page.locator('.level:not(.locked)')).toHaveCount(1);
});

test('perfect first round: coins, sticker, mastery progress, next level unlocked', async ({ page }) => {
  await open(page, placed);
  await page.getByRole('button', { name: /Maths/ }).click();
  await page.locator('.level').first().click();
  for (let i = 0; i < 10; i++) await answerRight(page);

  const results = page.locator('.results');
  await expect(results.locator('h1')).toContainText('Amazing! All correct!');
  await expect(results).toContainText('+10 coins');
  await expect(results).toContainText('New sticker!');
  await expect(results).toContainText('1/3 — get 9/10 again');

  await page.getByRole('button', { name: /Next/ }).click();
  await expect(page.locator('.level:not(.locked)')).toHaveCount(2);
  await expect(coins(page)).toHaveText('🪙 10');
});

test('replaying for the same score earns no coins (no farming)', async ({ page }) => {
  await open(page, placed);
  await page.getByRole('button', { name: /Maths/ }).click();
  await page.locator('.level').first().click();
  for (let i = 0; i < 10; i++) await answerRight(page);
  await page.getByRole('button', { name: /Play again/ }).click();
  for (let i = 0; i < 10; i++) await answerRight(page);

  await expect(page.locator('.results')).not.toContainText('coins');
  await page.getByRole('button', { name: /Next/ }).click();
  await expect(coins(page)).toHaveText('🪙 10');
});

test('wrong answer: child can retry, but it does not count toward the score', async ({ page }) => {
  await open(page, placed);
  await page.getByRole('button', { name: /Maths/ }).click();
  await page.locator('.level').first().click();

  const i = await correctIndex(page);
  const wrong = choices(page).nth((i + 1) % 3);
  await wrong.click();
  await expect(wrong).toHaveClass(/wrong/);
  await expect(wrong).toBeDisabled();
  for (let k = 0; k < 10; k++) await answerRight(page);

  await expect(page.locator('.results .stars')).toHaveText('★★★★☆');
  await expect(page.locator('.results')).toContainText('You kept trying');
});

test('progress survives closing and reopening the app', async ({ page }) => {
  await open(page, placed);
  await page.getByRole('button', { name: /Maths/ }).click();
  await page.locator('.level').first().click();
  for (let i = 0; i < 10; i++) await answerRight(page);
  await page.reload();
  await expect(coins(page)).toHaveText('🪙 10');
  await expect(page.getByRole('button', { name: /Stickers/ })).toContainText('1');
});

test('shop: asks to save up when short, buys and wears when affordable', async ({ page }) => {
  await open(page, { coins: 20 });
  await page.getByRole('button', { name: /Shop/ }).click();

  await page.locator('[data-arg="h-crown"]').click();
  await expect(page.locator('.sheet')).toContainText('Collect 🪙 20 more first!');
  await page.getByRole('button', { name: 'OK' }).click();
  await expect(coins(page)).toHaveText('🪙 20');

  await page.locator('[data-arg="h-cap"]').click();
  await page.getByRole('button', { name: 'Buy!' }).click();
  await expect(coins(page)).toHaveText('🪙 5');
  await expect(page.locator('[data-arg="h-cap"]')).toContainText('Wearing');
  await expect(page.locator('.avatar [data-item="h-cap"]')).toHaveCount(1);
});

test('shop: new free trousers can be worn by an old save; tapping a worn hat takes it off', async ({ page }) => {
  await open(page, { coins: 0, owned: ['c-yellow', 'h-cap'], equipped: { color: 'c-yellow', hat: 'h-cap', pet: null } });
  await page.getByRole('button', { name: /Shop/ }).click();
  await expect(page.locator('[data-arg="tr-blue"]')).toContainText('Wearing');
  await page.locator('[data-arg="h-cap"]').click();
  await expect(page.locator('.avatar [data-item="h-cap"]')).toHaveCount(0);
  await expect(page.locator('[data-arg="h-cap"]')).toContainText('Wear');
});

test('time limit: avatar sleeps when time is up; parent can end the rest', async ({ page }) => {
  await page.goto('/?test');
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({
    session: { usedMs: 21 * 60000, lastActive: Date.now(), restUntil: 0 },
  })), KEY);
  await page.reload();
  await expect(page.locator('.sleepy h1')).toHaveText('Rest time!');

  await page.getByRole('button', { name: 'Parents' }).click();
  const [a, b] = (await page.locator('.gate h1').textContent()).match(/\d+/g).map(Number);
  await page.locator('.gate input').fill(String(a * b));
  await page.getByRole('button', { name: 'Enter' }).click();
  await page.getByRole('button', { name: /End rest/ }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('button', { name: /Maths/ })).toBeVisible();
});

test('parent gate rejects a wrong answer', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Parents' }).click();
  await page.locator('.gate input').fill('1');
  await page.getByRole('button', { name: 'Enter' }).click();
  await expect(page.locator('.gate input')).toHaveAttribute('placeholder', 'Try again');
  await expect(page.locator('.panel')).toHaveCount(0);
});

const levelButton = (page, title) => page.locator('.level', { hasText: title });

test('number bonds: a written pair, choices are other pairs, can be completed', async ({ page }) => {
  await open(page, { placed: { math: true }, frontier: { math: 'math-bond10' } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Pairs of 10').click();

  await expect(page.locator('.qtext')).toHaveText(/^\d \+ \d$/);
  await expect(page.locator('.speak')).toContainText('Which is the same as');
  await expect(page.locator('.visual')).toHaveCount(0);
  await expect(page.locator('.choice .pair')).toHaveCount(3);
  for (let i = 0; i < 10; i++) await answerRight(page);
  await expect(page.locator('.results h1')).toContainText('Amazing! All correct!');
});

test('number recognition: choices are picture groups', async ({ page }) => {
  await open(page, { placed: { math: true }, frontier: { math: 'math-numerals' } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Number match').click();
  await expect(page.locator('.numeral')).toBeVisible();
  await expect(page.locator('.choice .items')).toHaveCount(3);
});

test('old saves keep the same level open after the new levels were added', async ({ page }) => {
  // Old format: highest unlocked level saved by position. 3 was "Tambah hingga 5".
  await open(page, { placed: { math: true }, unlocked: { math: 3 } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await expect(levelButton(page, 'Add within 5')).toBeEnabled();
  await expect(levelButton(page, 'Subtract within 5')).toBeDisabled();
  await expect(levelButton(page, 'Pairs of 5')).toBeEnabled(); // new level before it is open too
});

const masteredCount5 = {
  placed: { math: true },
  frontier: { math: 'math-count10' },
  levels: { 'math-count5': { best: 5, cleared: true, perfectDays: ['a', 'b', 'c'], mastered: true } },
};

test('Mandarin on mastered levels: characters, pinyin, English subtitle', async ({ page }) => {
  await open(page, masteredCount5);
  await page.getByRole('button', { name: /Maths/ }).click();
  await expect(levelButton(page, 'Count 1–5').locator('.tag', { hasText: '华文' })).toHaveCount(1);
  await expect(levelButton(page, 'Number match').locator('.tag', { hasText: '华文' })).toHaveCount(0);

  await levelButton(page, 'Count 1–5').click();
  await expect(page.locator('.speak .zh')).toContainText('有几');
  await expect(page.locator('.speak .py')).toContainText('yǒu jǐ');
  await expect(page.locator('.speak .sub')).toContainText('How many');
});

test('new levels are in English by default', async ({ page }) => {
  await open(page, masteredCount5);
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Number match').click();
  await expect(page.locator('.speak .zh')).toHaveCount(0);
  await expect(page.locator('.speak')).toContainText('Which group has');
});

test('parent can turn Mandarin off and switch the whole app to BM', async ({ page }) => {
  await open(page, masteredCount5);
  await page.getByRole('button', { name: 'Parents' }).click();
  const [a, b] = (await page.locator('.gate h1').textContent()).match(/\d+/g).map(Number);
  await page.locator('.gate input').fill(String(a * b));
  await page.getByRole('button', { name: 'Enter' }).click();
  await page.locator('select[data-setting="mandarin"]').selectOption('off');
  await page.locator('select[data-setting="lang"]').selectOption('ms');
  await page.getByRole('button', { name: 'Kembali' }).click();

  await page.getByRole('button', { name: /Matematik/ }).click();
  await expect(page.locator('.level').first()).toContainText('Kira 1–5');
  await levelButton(page, 'Kira 1–5').click();
  await expect(page.locator('.speak .zh')).toHaveCount(0);
  await expect(page.locator('.speak')).toContainText('Berapa banyak');
});

test('subtraction within 20: written sum only, can be completed', async ({ page }) => {
  await open(page, { placed: { math: true }, frontier: { math: 'math-sub20' } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Subtract within 20').click();
  await expect(page.locator('.qtext')).toHaveText(/^1\d|20 − \d = \?$/);
  await expect(page.locator('.visual')).toHaveCount(0);
  for (let i = 0; i < 10; i++) await answerRight(page);
  await expect(page.locator('.results h1')).toContainText('Amazing! All correct!');
});

test('mastery progress shows on passed levels; Review replays the oldest one', async ({ page }) => {
  await open(page, {
    placed: { math: true },
    frontier: { math: 'math-less' },
    levels: {
      'math-count5': { best: 5, cleared: true, perfectDays: ['2026-01-01'], mastered: false, lastPlayed: '2026-01-05' },
      'math-less': { best: 4, cleared: true, perfectDays: [], mastered: false, lastPlayed: '2026-01-02' },
    },
  });
  await page.getByRole('button', { name: /Review/ }).click();
  await expect(page.locator('.line .here')).toBeVisible(); // a "Kurang 1, kurang 2" question

  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(levelButton(page, 'Count 1–5').locator('.tag.gold')).toHaveText('👑 1/3 → 🪙 15');
  await expect(levelButton(page, '1 less, 2 less').locator('.tag.gold')).toHaveText('👑 0/3 → 🪙 15');
});

test('no Review button before any level is passed', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('button', { name: /Review/ })).toHaveCount(0);
});

const passedAdd5 = {
  placed: { math: true },
  frontier: { math: 'math-less' },
  levels: { 'math-add5': { best: 4, cleared: true, perfectDays: [], mastered: false } },
};

test('before passing an add/subtract level: choices; a perfect round says to type next time', async ({ page }) => {
  await open(page, { placed: { math: true }, frontier: { math: 'math-add5' } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Add within 5').click();
  await expect(page.locator('.keypad')).toHaveCount(0);
  for (let i = 0; i < 10; i++) await answerRight(page);
  await expect(page.locator('.results')).toContainText('type the answer');
  await expect(page.locator('.results')).not.toContainText('get 9/10 again');
});

test('after passing: number pad, and a perfect typed round counts toward mastery', async ({ page }) => {
  await open(page, passedAdd5);
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Add within 5').click();
  await expect(page.locator('.keypad')).toBeVisible();
  await expect(choices(page)).toHaveCount(0);
  for (let i = 0; i < 10; i++) await answerRight(page);
  await expect(page.locator('.results')).toContainText('1/3 — get 9/10 again');
});

test('number pad: a wrong answer clears the box and he can try again', async ({ page }) => {
  await open(page, passedAdd5);
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Add within 5').click();
  const right = await page.evaluate(() => window.__test.answer());
  await typeAnswer(page, right === 1 ? 2 : 1);
  await expect(page.locator('.typed')).toHaveText('?');
  await page.locator('.key[data-arg="3"]').click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('.typed')).toHaveText('?');
  await typeAnswer(page, right);
  await expect(page.locator('.dots .done')).toHaveCount(1);
});

test('parent can open levels up to a chosen one', async ({ page }) => {
  await open(page, placed);
  await page.getByRole('button', { name: 'Parents' }).click();
  const [a, b] = (await page.locator('.gate h1').textContent()).match(/\d+/g).map(Number);
  await page.locator('.gate input').fill(String(a * b));
  await page.getByRole('button', { name: 'Enter' }).click();
  await page.locator('select[data-unlock="math"]').selectOption({ label: '16. Add within 20' });
  await page.getByRole('button', { name: 'Back', exact: true }).click();

  await page.getByRole('button', { name: /Maths/ }).click();
  await expect(levelButton(page, 'Add within 10')).toBeEnabled();
  await expect(levelButton(page, 'Add within 20')).toBeEnabled();
  await expect(levelButton(page, 'Subtract within 20')).toBeDisabled();
});

test('passing Add within 5 opens Add within 10 straight away', async ({ page }) => {
  await open(page, { placed: { math: true }, frontier: { math: 'math-add5' } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await expect(levelButton(page, 'Add within 10')).toBeDisabled();
  await levelButton(page, 'Add within 5').click();
  for (let i = 0; i < 10; i++) await answerRight(page);
  await page.getByRole('button', { name: /Next/ }).click();
  await expect(levelButton(page, 'Add within 10')).toBeEnabled();
  await expect(levelButton(page, 'Pairs of 10')).toBeDisabled();
});

test('Iqra: opens up to Dhammah terbalik without a quiz; a round can be completed', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: /Iqra/ }).click();
  await expect(page.locator('.level:not(.locked)')).toHaveCount(20);
  await expect(levelButton(page, 'Mix: a, i, u')).toBeDisabled();
  await levelButton(page, 'Dhammah terbalik').click();
  await expect(page.locator('.speak')).toContainText('Read it aloud!');
  await expect(page.locator('.read.ar')).toHaveCount(1);
  await expect(page.locator('.choice')).toHaveCount(0);
  await page.locator('.check.no').click();               // grown-up: try again
  await expect(page.locator('.dots .done')).toHaveCount(0);
  for (let i = 0; i < 10; i++) await answerRight(page);
  await expect(page.locator('.results h1')).toContainText('Well done!');  // 9/10: first one needed a retry
  await page.getByRole('button', { name: /Next/ }).click();
  await expect(levelButton(page, 'Mix: a, i, u')).toBeEnabled();
});

test('daily practice: card on home, 2 rounds pay once; medals show under the avatar', async ({ page }) => {
  await open(page, {
    placed: { math: true }, frontier: { math: 'math-add5' },
    settings: { practice: ['math-count5'] },
    levels: { 'math-count5': { best: 5, cleared: true, perfectDays: [], mastered: false, rounds: 9 } },
  });
  await expect(page.locator('.big-btn.practice')).toContainText("Today's practice");
  await page.locator('.big-btn.practice').click();
  for (let i = 0; i < 10; i++) await answerRight(page);
  await expect(page.locator('.results')).toContainText('Practice 1/2');
  await expect(page.locator('.results')).toContainText('New medal!');
  await expect(page.locator('.results .goal')).toContainText('3 crowns = 🪙 15');
  await page.getByRole('button', { name: /Next/ }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('.hero .shelf .medal')).toContainText('🥉');
  await page.locator('.big-btn.practice').click();
  for (let i = 0; i < 10; i++) await answerRight(page);
  await expect(page.locator('.results')).toContainText("Today's practice done! (+10)");
  await page.getByRole('button', { name: /Next/ }).click();
  await expect(coins(page)).toHaveText('🪙 10');
});

test('parent sets daily practice to 3 rounds; the home card shows it', async ({ page }) => {
  await open(page, { placed: { math: true }, settings: { practice: ['math-count5'] } });
  await page.getByRole('button', { name: 'Parents' }).click();
  const [a, b] = (await page.locator('.gate h1').textContent()).match(/\d+/g).map(Number);
  await page.locator('.gate input').fill(String(a * b));
  await page.getByRole('button', { name: 'Enter' }).click();
  await page.locator('select[data-practice-rounds]').selectOption('3');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('.big-btn.practice')).toContainText('3 rounds = 🪙 15');
});

// Draw a digit in a whiteboard box with the mouse, using the recognizer's own template shape.
async function drawDigit(page, col, digit) {
  const strokes = await page.evaluate(async (d) => (await import('/js/digits.js'))._templates[d][0], digit);
  const box = await page.locator(`canvas.ans[data-col="${col}"]`).boundingBox();
  const at = ([x, y]) => [box.x + box.width * (0.2 + 0.6 * x / 100), box.y + box.height * (0.15 + 0.7 * y / 100)];
  for (const s of strokes) {
    await page.mouse.move(...at(s[0]));
    await page.mouse.down();
    for (const p of s.slice(1)) await page.mouse.move(...at(p), { steps: 3 });
    await page.mouse.up();
  }
}

test('column add: he writes the answer digits on the whiteboard; a wrong one is cleared', async ({ page }) => {
  const passed = { best: 10, of: 10, cleared: true, perfectDays: [], mastered: false };
  await open(page, { placed: { math: true }, frontier: { math: 'math-add10' }, levels: { 'math-add10': passed } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Column add').first().click();
  await expect(page.locator('.colsum canvas.ans')).toHaveCount(2);
  // Strike through the top number: scribbles on the sum are never read as the answer.
  const top = await page.locator('.colsum > span').nth(2).boundingBox();
  await page.mouse.move(top.x - 10, top.y + top.height / 2);
  await page.mouse.down();
  await page.mouse.move(top.x + top.width + 10, top.y + top.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  await expect(page.locator('[data-read="t"]')).toHaveText('🔢');
  await expect(page.locator('[data-read="o"]')).toHaveText('🔢');
  const answer = await page.evaluate(() => window.__test.answer());
  const wrong = (answer + 1) % 10 === answer % 10 ? answer : (answer % 10 + 1) % 10;
  await drawDigit(page, 'o', wrong);
  await expect(page.locator('[data-read="o"]')).toHaveText(String(wrong));
  await page.getByRole('button', { name: 'Check' }).click();
  await expect(page.locator('[data-read="o"]')).toHaveText('🔢');
  if (answer >= 10) await drawDigit(page, 't', Math.floor(answer / 10));
  await drawDigit(page, 'o', answer % 10);
  await expect(page.locator('[data-read="o"]')).toHaveText(String(answer % 10));
  await page.getByRole('button', { name: 'Check' }).click();
  await expect(page.locator('.dots .done')).toHaveCount(1);
});

test('column sums can use the number pad instead (parent setting)', async ({ page }) => {
  const passed = { best: 10, of: 10, cleared: true, perfectDays: [], mastered: false };
  await open(page, { placed: { math: true }, settings: { columnInput: 'pad' }, levels: { 'math-sub10': passed } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Column subtract').first().click();
  await expect(page.locator('.colsum')).toBeVisible();
  for (let i = 0; i < 10; i++) await answerRight(page);
  await expect(page.locator('.results h1')).toContainText('Amazing! All correct!');
});

test('practice first: other Maths levels wait until today\'s practice is done; topics are picked automatically', async ({ page }) => {
  const passed = { best: 10, of: 10, cleared: true, perfectDays: [], mastered: false };
  await open(page, { placed: { math: true }, frontier: { math: 'math-sub10' }, settings: { columnInput: 'pad', practiceFirst: true, practiceAuto: true }, levels: { 'math-add10': passed, 'math-sub10': passed } });
  await expect(page.locator('.big-btn.practice')).toContainText('Column add');
  await page.getByRole('button', { name: /Maths/ }).click();
  await expect(page.locator('.gate-note')).toBeVisible();
  await expect(levelButton(page, 'Count 1–5')).toBeDisabled();
  await expect(levelButton(page, 'Column subtract').first()).toBeEnabled();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  for (let r = 0; r < 2; r++) {
    await page.locator('.big-btn.practice').click();
    for (let i = 0; i < 10; i++) await answerRight(page);
    await page.getByRole('button', { name: /Next/ }).click();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
  }
  await page.getByRole('button', { name: /Maths/ }).click();
  await expect(page.locator('.gate-note')).toHaveCount(0);
  await expect(levelButton(page, 'Count 1–5')).toBeEnabled();
});

test('stopping halfway saves the round: Continue picks up at the same question, a miss still counts', async ({ page }) => {
  await open(page, placed);
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Count 1–5').click();
  for (let i = 0; i < 3; i++) await answerRight(page);
  await answerWrong(page);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(levelButton(page, 'Count 1–5')).toContainText('▶️ 3/10');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.reload();
  await expect(page.locator('.big-btn.continue')).toContainText('Count 1–5');
  await page.locator('.big-btn.continue').click();
  await expect(page.locator('.dots .done')).toHaveCount(3);
  for (let i = 0; i < 7; i++) await answerRight(page);
  await expect(page.locator('.results h1')).toContainText('Well done!');
  await page.getByRole('button', { name: /Next/ }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('.big-btn.continue')).toHaveCount(0);
});

test('Bahasa Melayu: no quiz, starts at level 1; listening hides the answer; reading is checked by a grown-up', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: /Bahasa Melayu/ }).click();
  await expect(page.locator('.level:not(.locked)')).toHaveCount(1);
  await page.locator('.level').first().click();
  await expect(page.locator('.speak')).toHaveText('🔊 Dengar, kemudian pilih.');
  await expect(page.locator('.choice')).toHaveCount(3);
  for (let i = 0; i < 10; i++) await answerRight(page);
  await page.getByRole('button', { name: /Next/ }).click();
  await page.locator('.level:not(.locked)').nth(1).click();
  await expect(page.locator('.read')).toHaveCount(1);
  await expect(page.locator('.read.ar')).toHaveCount(0);
  await expect(page.locator('.checker')).toHaveCount(1);
});

test('whiteboard: clear one box only; fix a misread number on the pad; right answers teach his writing', async ({ page }) => {
  const passed = { best: 10, of: 10, cleared: true, perfectDays: [], mastered: false };
  await open(page, { placed: { math: true }, frontier: { math: 'math-add10' }, levels: { 'math-add10': passed } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Column add').first().click();
  const answer = await page.evaluate(() => window.__test.answer());
  const other = (answer % 10 + 1) % 10;
  // Two boxes written; clearing the tens box leaves the ones box alone.
  await drawDigit(page, 't', 1);
  await drawDigit(page, 'o', other);
  await expect(page.locator('[data-read="o"]')).toHaveText(String(other));
  await page.locator('[data-act="wipe-box"][data-arg="t"]').click();
  await expect(page.locator('[data-read="t"]')).toHaveText('🔢');
  await expect(page.locator('[data-read="o"]')).toHaveText(String(other));
  // The ones box was "misread": fix it on the pad, without changing settings.
  await expect(page.locator('.fixpad')).toBeHidden();
  await page.locator('[data-read="o"]').click();
  await page.locator(`.fixpad [data-arg="${answer % 10}"]`).click();
  await expect(page.locator('.fixpad')).toBeHidden();
  await expect(page.locator('[data-read="o"]')).toHaveText(String(answer % 10));
  if (answer >= 10) {
    await page.locator('[data-read="t"]').click();
    await page.locator(`.fixpad [data-arg="${Math.floor(answer / 10)}"]`).click();
  }
  await page.getByRole('button', { name: 'Check' }).click();
  await expect(page.locator('.dots .done')).toHaveCount(1);
  // His ones-box writing is saved as the right digit.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  const ink = await page.evaluate(() => JSON.parse(localStorage.getItem('belajar-ceria-v1')).ink);
  expect(ink[answer % 10]).toHaveLength(1);
});

test('mic test page: shows the sample as words, and Mandarin by character', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/mic-test.html');
  await expect(page.locator('#page span')).toHaveCount(15);
  await page.locator('#lang').selectOption('cmn-Hans-CN');
  await expect(page.locator('#page span')).toHaveCount(18);
  expect(errors).toEqual([]);
});

test('mic test page: uses whichever guess fits the page', async ({ page }) => {
  // A fake recogniser: its 1st guess mishears "kicks", the 2nd guess has it.
  await page.addInitScript(() => {
    window.SpeechRecognition = class {
      start() {
        const guess = (transcript, confidence) => ({ transcript, confidence });
        const result = Object.assign([guess('Sam has a big red ball he keeps', 0.8), guess('Sam has a big red ball he kicks', 0.5)], { isFinal: true });
        setTimeout(() => this.onresult({ resultIndex: 0, results: [result] }), 50);
      }
      stop() {}
    };
  });
  await page.goto('/mic-test.html');
  await page.locator('#lang').selectOption('en-GB');
  await page.locator('#go').click();
  await expect(page.locator('#score')).toContainText('Didengar betul: 8/18');
  await expect(page.locator('#heard')).toContainText('tekaan lain: Sam has a big red ball he keeps');
});

// A fake speech recogniser: window.__hear([guess, ...]) delivers one finished phrase.
const fakeMic = (page) => page.addInitScript(() => {
  window.SpeechRecognition = class {
    start() {
      window.__hear = (guesses) => this.onresult({ resultIndex: 0, results: [Object.assign(guesses.map((transcript) => ({ transcript, confidence: 0.9 })), { isFinal: true })] });
    }
    stop() {}
  };
});

const SAM = { id: 'k1', title: 'Sam', lang: 'en', pages: [{ id: 'b1', text: 'Sam has a big red ball. He kicks it.' }, { id: 'b2', text: 'The ball goes up.' }] };

test('anyone can make a book and add pages to it from home, no gate', async ({ page }) => {
  await open(page);
  await page.locator('.big-btn.books').click();
  await page.locator('.book-card.new').click();
  await page.locator('#book-title').fill('Sam');
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('button', { name: /add the first page/ }).click();
  await page.getByRole('button', { name: /Save page/ }).click();
  await expect(page.locator('#ocr-status')).toContainText('words on the page');
  await page.locator('#book-text').fill('Sam has a big red ball.');
  await page.getByRole('button', { name: /Save page/ }).click();
  await expect(page.locator('.big-btn.page')).toHaveCount(1);
  await page.getByRole('button', { name: /Add a page/ }).click();
  await page.locator('#book-text').fill('He kicks it.');
  await page.getByRole('button', { name: /Save page/ }).click();
  await expect(page.locator('.big-btn.page')).toHaveCount(2);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('.book-card').first()).toContainText('2 pages');
  const books = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).books, KEY);
  expect(books[0]).toMatchObject({ title: 'Sam', lang: 'en' });
  expect(books[0].pages.map((p) => p.text)).toEqual(['Sam has a big red ball.', 'He kicks it.']);
});

test('deleting pages needs the parent gate', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  await open(page, { books: [SAM] });
  await page.locator('.big-btn.books').click();
  await page.locator('.book-card').first().click();
  await expect(page.locator('[data-act="delPage"]')).toHaveCount(0);
  await page.getByRole('button', { name: /Delete pages/ }).click();
  await parentArea(page);
  await page.locator('[data-act="delPage"]').first().click();
  await expect(page.locator('.big-btn.page')).toHaveCount(1);
  await page.getByRole('button', { name: /Delete the whole book/ }).click();
  await expect(page.locator('.book-card:not(.new)')).toHaveCount(0);
});

test('reading companion: missed word turns orange, then red if he reads on; only red words can be tapped', async ({ page }) => {
  await fakeMic(page);
  await open(page, { books: [SAM] });
  await page.locator('.big-btn.books').click();
  await page.locator('.book-card').first().click();
  await page.locator('.big-btn.page').first().click();
  await expect(page.locator('.reading [data-w]')).toHaveCount(9);
  await page.locator('.mic').click();
  await page.evaluate(() => window.__hear(['Sam has a red']));
  await expect(page.locator('.reading .ok')).toHaveCount(4);
  await expect(page.locator('.reading [data-w="3"]')).toHaveClass(/orange/);
  await expect(page.locator('.read-status')).toContainText('orange');
  await expect(page.locator('.reading [data-act="hear"]')).toHaveCount(0);
  // He reads on without the orange word: it turns red. A later guess that fits the page is used.
  await page.evaluate(() => window.__hear(['ball he keeps it', 'ball he kicks it']));
  await expect(page.locator('.reading [data-w="3"]')).toHaveClass(/red/);
  await expect(page.locator('.reading [data-act="hear"]')).toHaveCount(1);
  await expect(page.locator('.read-status')).toContainText('whole page');
  const reads = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).reads, KEY);
  expect(reads.b1.red).toBe(1);
  await page.screenshot({ path: 'test-results/reading.png' });
  // The big button now goes to the next page.
  await page.locator('.mic').click();
  await expect(page.locator('.reading')).toContainText('The ball goes up.');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('.big-btn.page').first()).toContainText('🔴 1');
});

async function parentArea(page) {
  const [a, b] = (await page.locator('.gate h1').textContent()).match(/\d+/g).map(Number);
  await page.locator('.gate input').fill(String(a * b));
  await page.getByRole('button', { name: 'Enter' }).click();
}

async function addPageOf(page) {
  await page.locator('.big-btn.books').click();
  await page.locator('.book-card').first().click();
  await page.getByRole('button', { name: /Add a page/ }).click();
}

test.describe(() => {
// The app's service worker would fetch the OCR script itself, out of page.route's reach.
test.use({ serviceWorkers: 'block' });
test('a photo of the page can be read on the tablet', async ({ page }) => {
  // Stand-in for the OCR library from the CDN.
  const ocrText = JSON.stringify('Bola itu ber-\nwarna merah.');
  await page.route('**/tesseract.min.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `window.Tesseract = { createWorker: async () => ({
    recognize: async () => ({ data: { text: ${ocrText} } }), terminate: async () => {} }) };` }));
  await open(page, { books: [{ ...SAM, lang: 'ms' }] });
  await addPageOf(page);
  const png = Buffer.from(await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 40; return c.toDataURL('image/png').split(',')[1]; }), 'base64');
  await page.locator('#book-photo').setInputFiles({ name: 'page.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: /read it on this tablet/ }).click();
  await expect(page.locator('#book-text')).toHaveValue('Bola itu berwarna merah.');
  await page.getByRole('button', { name: /Save page/ }).click();
  await expect(page.locator('.big-btn.page')).toHaveCount(3);
});
});

test('a page photo goes to an AI app through the share sheet; its reply shared back fills the page', async ({ page }) => {
  await open(page, { books: [SAM] });
  await page.evaluate(() => {
    navigator.canShare = () => true;
    navigator.share = async (d) => { window.__shared = { files: d.files.map((f) => f.name), text: d.text }; };
  });
  await addPageOf(page);
  await expect(page.locator('[data-act="shareAi"]')).toHaveCount(0); // only once there's a photo
  await page.locator('#book-text').fill('half typed');
  await page.locator('#book-photo').setInputFiles({ name: 'page.png', mimeType: 'image/png', buffer: Buffer.from('x') });
  await expect(page.locator('#book-text')).toHaveValue('half typed'); // a new photo keeps the words
  await page.getByRole('button', { name: /Ask AI for the words/ }).click();
  await expect(page.locator('#ocr-status')).toContainText('Sent');
  const sent = await page.evaluate(() => window.__shared);
  expect(sent.files).toEqual(['page.png']);
  expect(sent.text).toContain('exact words');
  // The AI app shares its reply to Belajar Ceria: it opens on the same book's new page.
  await page.goto('/?test&text=' + encodeURIComponent('**The ball\ngoes down.**\nhttps://g.co/gemini/share/abc'));
  await expect(page.locator('#book-text')).toHaveValue('The ball goes down.');
  await page.getByRole('button', { name: /Save page/ }).click();
  await expect(page.locator('.big-btn.page')).toHaveCount(3);
});

test('refreshing mid-round goes straight back to the same question', async ({ page }) => {
  await open(page, placed);
  await page.getByRole('button', { name: /Maths/ }).click();
  await levelButton(page, 'Count 1–5').click();
  for (let i = 0; i < 3; i++) await answerRight(page);
  await expect(page.locator('.dots .done')).toHaveCount(3);
  await page.reload();
  await expect(page.locator('.dots .done')).toHaveCount(3);
  await expect(page.locator('.dots .now')).toHaveCount(1);
  // Leaving the round: a refresh then stays on home.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.reload();
  await expect(page.locator('.big-btn.continue')).toBeVisible();
});

test('maths: sums written across get a working area; small ones do not', async ({ page }) => {
  await open(page, { placed: { math: true }, frontier: { math: 'math-col-sub-borrow' },
    levels: { 'math-y1-addsub': { best: 5, cleared: true, perfectDays: [], mastered: false } } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await page.locator('.level', { hasText: 'Add & subtract to 999' }).filter({ hasNotText: '9999' }).click();
  const pad = page.locator('canvas.work-pad');
  await expect(pad).toBeVisible();
  const box = await pad.boundingBox();
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 120, { steps: 5 });
  await page.mouse.up();
  expect(await pad.evaluate((c) => c.strokes.length)).toBe(1);
  if (process.env.SHOT) await page.screenshot({ path: `test-results/work-${test.info().project.name}.png`, fullPage: true });
  await page.locator('[data-act="wipe-work"]').click();
  expect(await pad.evaluate((c) => c.strokes.length)).toBe(0);

  await open(page, { placed: { math: true }, frontier: { math: 'math-sub20' } });
  await page.getByRole('button', { name: /Maths/ }).click();
  await page.getByRole('button', { name: /Subtract within 20/ }).click();
  await expect(page.locator('.speak')).toBeVisible();
  await expect(page.locator('canvas.work-pad')).toHaveCount(0);
});

test('华文 say: only the character shows; pinyin waits behind Show answer', async ({ page }) => {
  await open(page, { frontier: { zh: 'zh-numbers-say' } });
  await page.locator('.tile', { hasText: '华文' }).first().click();
  await page.locator('.level', { hasText: 'Numbers: Say' }).click();
  await expect(page.locator('.read')).toBeVisible();
  await expect(page.locator('.qtext')).toHaveCount(0);
  await expect(page.locator('.checker .hint')).toHaveCount(0);
  if (process.env.SHOT) await page.screenshot({ path: 'test-results/zh-say.png' });
  await page.locator('[data-act="peek"]').click();
  await expect(page.locator('.checker .hint')).toContainText(/[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/);
  if (process.env.SHOT) await page.screenshot({ path: 'test-results/zh-say-peek.png' });
});
