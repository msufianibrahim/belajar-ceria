import { load, save, fromJson, requestPersist, todayKey } from './storage.js';
import { speak, chime } from './audio.js';
import { settleRound, ROUND, masteryMark, MASTERY_DAYS, MEDALS, MEDAL_ROUNDS, medalCount, PRACTICE_CHOICES, practicePlan, COINS } from './rewards.js';
import { mustRest as mustRestFor, addPlayTime, endRest } from './session.js';
import { topIndex, isOpen, openUpTo, pickReview, answerMode, autoPractice } from './progress.js';
import { SUBJECTS } from './subjects/index.js';
import { makeRound, pick } from './subjects/util.js';
import { SHOP, REAL_WORLD, allStickers } from './catalog.js';
import { avatarSvg } from './avatar.js';
import { recognize, toCloud } from './digits.js';
import { questionLang, L, VOICE, PRAISE, RETRY } from './lang.js';
import { tokens, companion, chooseGuesses } from './follow.js';
import { canListen, listen, LISTEN_LANG } from './listen.js';
import { readPhoto, cleanText } from './ocr.js';

const PLACEMENT_PER_LEVEL = 2;  // placement questions asked per level
// Screens where the play clock runs and the rest gate applies.
const KID_SCREENS = new Set(['home', 'subject', 'play', 'placement', 'results', 'stickers', 'shop', 'books', 'book', 'reading']);

const app = document.getElementById('app');
let state = load();
let view = { name: 'home' };

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const subjectById = (id) => SUBJECTS.find((s) => s.id === id);
const shopItem = (id) => SHOP.find((i) => i.id === id);
const owns = (id) => shopItem(id)?.price === 0 || state.owned.includes(id); // free items are always his
const ALWAYS_WORN = ['color', 'pants'];
const persist = () => save(state);
// App language: tr('English', 'BM') picks one; N() picks from a { en, ms } pair in data.
const tr = (en, ms) => (state.settings.lang === 'ms' ? ms : en);
const N = (v) => esc(L(state, v));
const say = (text, lang = state.settings.lang) => state.settings.voice && speak(text, VOICE[lang]);
const clock = (ms) => new Date(ms).toLocaleTimeString(tr('en-MY', 'ms-MY'), { hour: 'numeric', minute: '2-digit' });

// ---------------------------------------------------------------- session limit

function mustRest() {
  const before = state.session.restUntil;
  const rest = mustRestFor(state.session, state.settings, Date.now());
  if (state.session.restUntil !== before) persist();
  return rest;
}

setInterval(() => {
  if (view.name === 'sleepy' && state.session.restUntil <= Date.now()) return go('home');
  if (document.hidden || !KID_SCREENS.has(view.name)) return;
  addPlayTime(state.session, 5000, Date.now());
  persist();
}, 5000);

// ---------------------------------------------------------------- navigation

function go(name, data = {}) {
  stopListening(); // leaving the reading screen (or restarting it) turns the mic off
  // 'results' is exempt so a round that runs over time still shows its rewards.
  if (KID_SCREENS.has(name) && name !== 'results' && mustRest()) {
    view = { name: 'sleepy' };
    render();
    say(tr('Time for a rest. See you later!', 'Masa untuk rehat. Jumpa lagi nanti!'));
    return false;
  }
  view = { name, ...data };
  const inRound = name === 'play' ? subjectById(data.subjectId).levels[data.levelIdx].id : null;
  if ((state.inRound ?? null) !== inRound) { state.inRound = inRound; persist(); }
  render();
  return true;
}

function render() {
  const screens = {
    home: homeScreen, subject: subjectScreen, play: questionScreen, placement: questionScreen,
    results: resultsScreen, stickers: stickersScreen, shop: shopScreen,
    sleepy: sleepyScreen, gate: gateScreen, parent: parentScreen,
    books: booksScreen, book: bookScreen, newBook: newBookScreen, addPage: addPageScreen, reading: readingScreen,
  };
  document.documentElement.lang = state.settings.lang;
  app.innerHTML = screens[view.name]();
  window.scrollTo(0, 0);
  if (view.name === 'gate') app.querySelector('input')?.focus();
}

// ---------------------------------------------------------------- shared bits

// What he's wearing, optionally with one item swapped in (for shop previews).
function look(tryOn) {
  const eq = { ...state.equipped, ...(tryOn ? { [tryOn.cat]: tryOn.id } : {}) };
  return {
    shirt: shopItem(eq.color)?.value ?? '#ffd54d',
    pants: shopItem(eq.pants)?.value ?? '#3f6fb5',
    hat: eq.hat,
    extra: eq.extra,
  };
}

function avatar(mood = 'smile', size = '') {
  const pet = shopItem(state.equipped.pet)?.value;
  return `<div class="avatar ${size}">
    ${avatarSvg(look(), mood)}
    ${pet ? `<span class="pet">${pet}</span>` : ''}
  </div>`;
}

const topBar = (title) => `<header class="top">
  <button class="icon-btn" data-act="back" aria-label="${tr('Back', 'Kembali')}">⬅️</button>
  <h2>${title}</h2>
  <div class="coins">🪙 ${state.coins}</div>
</header>`;

// Where a level lives: { subject, idx, level } or null.
function findLevel(id) {
  for (const subject of SUBJECTS) {
    const idx = subject.levels.findIndex((l) => l.id === id);
    if (idx >= 0) return { subject, idx, level: subject.levels[idx] };
  }
  return null;
}
const levelIcon = (subject, l) => (subject.arabic ? `<span class="ar">${l.icon}</span>` : l.icon);

// Practice medals, best first, shown under the avatar.
function medalShelf() {
  const earned = SUBJECTS.flatMap((subject) => subject.levels
    .map((l) => ({ subject, l, n: medalCount(state.levels[l.id]?.rounds) }))
    .filter((m) => m.n > 0));
  if (!earned.length) return '';
  earned.sort((a, b) => b.n - a.n);
  return `<div class="shelf">${earned.map(({ subject, l, n }) =>
    `<span class="medal">${MEDALS[n - 1]} ${levelIcon(subject, l)} <small>${N(l.title)}</small></span>`).join('')}</div>`;
}

// Practice topics: picked automatically from his Maths progress, or by the parent.
const practiceIds = () => (state.settings.practiceAuto !== false
  ? autoPractice(state, subjectById('math'))
  : state.settings.practice ?? []);

// Today's practice; the topics take turns.
function practiceToday() {
  const picks = practiceIds().map(findLevel).filter(Boolean);
  if (!picks.length) return null;
  const day = state.practiceDay?.date === todayKey() ? state.practiceDay : { rounds: 0, paid: false };
  return { picks, next: picks[day.rounds % picks.length], rounds: Math.min(day.rounds, practicePlan(state).rounds), paid: day.paid };
}

function practiceCard() {
  const p = practiceToday();
  if (!p) return '';
  const plan = practicePlan(state);
  const dots = Array.from({ length: plan.rounds }, (_, k) => (k < p.rounds ? '●' : '○')).join('');
  const topics = p.picks.map(({ subject, level }) => `${levelIcon(subject, level)} ${N(level.title)}`).join(' · ');
  return `<button class="big-btn practice ${p.paid ? 'done' : ''}" data-act="practice">
    🎯 ${tr("Today's practice", 'Latihan hari ini')}: ${topics}
    <small>${p.paid ? tr('✓ Done today! Play more for medals', '✓ Siap hari ini! Main lagi untuk pingat') : `${dots} — ${tr(`${plan.rounds} rounds`, `${plan.rounds} pusingan`)} = 🪙 ${plan.coins}`}</small>
  </button>`;
}

function continueCard() {
  const c = lastPaused();
  if (!c) return '';
  return `<button class="big-btn continue" data-act="resume">▶️ ${tr('Continue', 'Sambung')}: ${levelIcon(c.subject, c.level)} ${N(c.level.title)}
    <small>${c.p.i}/${c.p.qs.length}</small></button>`;
}

// Always 5 stars, so a 10-question round shows 9/10 as ★★★★☆.
const stars = (n, total) => {
  const k = Math.floor((n * 5) / total);
  return '★'.repeat(k) + '☆'.repeat(5 - k);
};

// ---------------------------------------------------------------- screens

function homeScreen() {
  const name = state.childName ? `, ${esc(state.childName)}` : '';
  const tiles = SUBJECTS.map((s) => s.levels.length
    ? `<button class="tile" style="--c:${s.color}" data-act="subject" data-arg="${s.id}"><span class="tile-icon">${s.icon}</span>${N(s.name)}</button>`
    : `<button class="tile locked" style="--c:${s.color}" disabled><span class="tile-icon">${s.icon}</span>${N(s.name)}<small>${tr('Coming soon', 'Akan datang')}</small></button>`
  ).join('');
  return `<header class="top">
      <div class="coins">🪙 ${state.coins}</div>
      <button class="icon-btn parent-btn" data-act="gate" aria-label="${tr('Parents', 'Ibu bapa')}">⚙️</button>
    </header>
    <section class="hero">${avatar()}${medalShelf()}<h1>Assalamualaikum${name}!</h1></section>
    ${continueCard()}
    ${practiceCard()}
    <section class="subjects">${tiles}</section>
    ${pickReview(state, SUBJECTS, todayKey()) ? `<button class="big-btn review" data-act="review">🔁 ${tr('Review', 'Ulang kaji')} <small>— 👑 = 🪙 ${COINS.mastery}</small></button>` : ''}
    <button class="big-btn books" data-act="go" data-arg="books">📚 ${tr('Read a book', 'Baca buku')}</button>
    <nav class="bottom">
      <button class="big-btn" data-act="go" data-arg="stickers">📒 ${tr('Stickers', 'Pelekat')} <b>${state.stickers.length}</b></button>
      <button class="big-btn" data-act="go" data-arg="shop">🛍️ ${tr('Shop', 'Kedai')}</button>
    </nav>`;
}

// "Practice first": until today's practice is done, only its topics are playable in that subject.
function practiceGate(subjectId) {
  if (state.settings.practiceFirst === false) return null;
  const p = practiceToday();
  if (!p || p.paid || !p.picks.some((x) => x.subject.id === subjectId)) return null;
  return new Set(p.picks.map((x) => x.level.id));
}

function subjectScreen() {
  const s = subjectById(view.subjectId);
  const gate = practiceGate(s.id);
  const staged = s.levels.some((l) => l.year);
  const items = s.levels.map((l, i) => {
    const r = state.levels[l.id];
    // School-year headings (KSSR Tahun 1–6); levels without a year come first, as preschool.
    const yr = l.year ?? 0;
    const head = staged && (i === 0 || yr !== (s.levels[i - 1].year ?? 0))
      ? `<li class="stage">${yr ? tr(`Year ${yr}`, `Tahun ${yr}`) : tr('Preschool', 'Prasekolah')}</li>` : '';
    const waiting = gate && isOpen(state, s, i) && !gate.has(l.id);
    const locked = !isOpen(state, s, i) || waiting;
    const badge = waiting ? '🎯' : locked ? '🔒' : r?.mastered ? '👑' : i + 1;
    const zh = !locked && questionLang(state, l.id, !!s.mandarin) === 'zh' ? '<span class="tag">华文</span>' : '';
    const toward = r?.cleared && !r.mastered ? `<span class="tag gold">👑 ${r.perfectDays.length}/${MASTERY_DAYS} → 🪙 ${COINS.mastery}</span>` : '';
    // What this level can still pay, so he knows where the coins are.
    const pays = locked || r?.mastered ? 0 : !r?.cleared ? COINS.firstClear : r.best < ROUND ? COINS.newBest : 0;
    const coinTag = pays ? `<span class="tag coin">🪙 ${pays}</span>` : '';
    const paused = state.paused?.[l.id];
    const pausedTag = paused && !locked ? `<span class="tag">▶️ ${paused.i}/${paused.qs.length}</span>` : '';
    return `${head}<li><button class="level ${locked ? 'locked' : ''} ${waiting ? 'waiting' : ''} ${gate?.has(l.id) ? 'today' : ''} ${r?.mastered ? 'mastered' : ''}" ${locked ? 'disabled' : ''} data-act="play" data-arg="${i}">
      <span class="lvl-num">${badge}</span>
      <span class="lvl-title">${s.arabic ? `<span class="ar lvl-ar">${l.icon}</span>` : l.icon} ${N(l.title)} ${zh} ${pausedTag} ${coinTag} ${toward}</span>
      <span class="stars">${medalCount(r?.rounds) ? `<span class="lvl-medal">${MEDALS[medalCount(r.rounds) - 1]}</span>` : ''}${stars(r?.best ?? 0, ROUND)}</span>
    </button></li>`;
  }).join('');
  const note = gate ? `<p class="gate-note">🎯 ${tr("Do today's practice first, then you can play any level!", 'Buat latihan hari ini dulu, lepas tu boleh main mana-mana tahap!')}</p>` : '';
  return `${topBar(`${s.icon} ${N(s.name)}`)}${note}<ol class="path">${items}</ol>`;
}

function questionScreen() {
  const q = currentQ();
  const dots = view.name === 'play'
    ? view.qs.map((_, k) => `<span class="${k < view.i ? 'done' : k === view.i ? 'now' : ''}"></span>`).join('')
    : '<span class="now"></span>';
  return `${topBar(view.name === 'placement' ? tr("Let's play!", 'Jom main!') : '')}
    <div class="dots">${dots}</div>
    <div class="question">
      ${q.visual ? `<div class="visual">${q.visual}</div>` : ''}
      ${q.text ? `<div class="qtext">${q.text}</div>` : ''}
      ${q.column ? columnSum(q.column, view.mode !== 'type' && state.settings.columnInput !== 'pad') : ''}
      ${q.read ? `<div class="read ${subjectById(view.subjectId).arabic ? 'ar' : ''}">${q.read}</div>` : ''}
      <button class="speak" data-act="say">🔊 ${promptHtml(q.prompt, currentLang())}</button>
    </div>
    ${needsWork(q) ? workArea() : ''}
    ${q.read ? checker(q) : q.column ? (state.settings.columnInput === 'pad' ? keypad() : boardButtons()) : view.mode === 'type' ? keypad() : `<div class="choices ${q.wide ? 'wide' : ''} ${q.stack ? 'stack' : ''}">
      ${q.choices.map((c, k) => `<button class="choice" data-act="answer" data-arg="${k}">${c.label}</button>`).join('')}
    </div>`}`;
}

// Column sum set out like school: digits in tens/ones columns. With `write`, he writes
// the answer digits in whiteboard boxes, and can scribble anywhere on the sum (strike out
// a digit to borrow, write a carry above): that layer is never read.
function columnSum({ a, b, op }, write) {
  const digits = (n) => [n >= 10 ? Math.floor(n / 10) : '', n % 10].map((d) => `<span>${d}</span>`).join('');
  return `<div class="colsum">
    ${write ? '<span class="carry-row"></span>' : ''}
    <span></span>${digits(a)}
    <span class="op">${op === '-' ? '−' : '+'}</span>${digits(b)}
    <span class="rule"></span>
    ${write ? `<span></span>
      ${['t', 'o'].map((col) => `<div class="box"><canvas class="pad ans" data-col="${col}"></canvas>
        <div class="box-tools"><button class="box-btn" data-act="wipe-box" data-arg="${col}" aria-label="${tr('Clear box', 'Padam kotak')}">🧽</button><button class="box-btn read-fix" data-act="fix" data-arg="${col}" data-read="${col}" aria-label="${tr('Fix this number', 'Betulkan nombor ini')}">🔢</button></div></div>`).join('')}
      <canvas class="pad scratch" aria-label="scribble"></canvas>` : ''}
  </div>`;
}

// A sum written across ("98 − 39 = ?") with big enough numbers gets a squared-paper area
// to set it out in columns himself. Like the column scribbles, it is never read.
function needsWork(q) {
  if (view.subjectId !== 'math' || !q.text || q.text.includes('<') || !/= \?/.test(q.text) || !/[+−×÷]/.test(q.text)) return false;
  const lens = (q.text.split('=')[0].match(/\d[\d.]*/g) ?? []).map((n) => n.replace('.', '').length);
  return lens.filter((n) => n >= 2).length >= 2 || lens.some((n) => n >= 3);
}

const workArea = () => `<div class="work">
    <canvas class="pad work-pad" aria-label="${tr('Working area', 'Ruang mengira')}"></canvas>
    <button class="box-btn work-wipe" data-act="wipe-work" aria-label="${tr('Clear working', 'Padam kiraan')}">🧽</button>
  </div>`;

// The fix pad sets one box's number when the app read his writing wrong (tap the number under a box).
const boardButtons = () => `<div class="fixpad" hidden>
    ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((d) => `<button class="key" data-act="fix-digit" data-arg="${d}">${d}</button>`).join('')}
  </div>
  <div class="board-btns">
    <button class="key del" data-act="wipe">🧽 ${tr('Clear', 'Padam')}</button>
    <button class="key ok" data-act="check-written" aria-label="${tr('Check', 'Semak')}">✓</button>
  </div>`;

// Read-aloud questions (Iqra): a grown-up listens and marks it.
// `hint`: the answer for the grown-up (e.g. pinyin), hidden until asked for so he can't read it off.
const checker = (q) => `<div class="checker">
    <p>${tr('Grown-up: did he read it right?', 'Orang dewasa: betulkah bacaannya?')}</p>
    ${q.hint ? `<button class="peek" data-act="peek">👀 ${tr('Show answer', 'Tunjuk jawapan')}</button>` : ''}
    <button class="check no" data-act="check" data-arg="0">✗ ${tr('Try again', 'Cuba lagi')}</button>
    <button class="check yes" data-act="check" data-arg="1">✓ ${tr('Right', 'Betul')}</button>
  </div>`;

const keypad = () => `<div class="typed">${view.typed || '?'}</div>
  <div class="keypad">
    ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `<button class="key" data-act="key" data-arg="${d}">${d}</button>`).join('')}
    <button class="key del" data-act="del" aria-label="${tr('Delete', 'Padam')}">⌫</button>
    <button class="key" data-act="key" data-arg="0">0</button>
    <button class="key ok" data-act="enter" aria-label="${tr('Enter', 'Hantar')}">✓</button>
  </div>`;

function resultTitle(res) {
  if (res.score === res.total) return tr('Amazing! All correct!', 'Hebat! Semua betul!');
  if (res.passed) return tr('Well done!', 'Bagus!');
  return tr('Good try!', 'Kamu sudah cuba!');
}

// The next step to 👑, in a box so he sees what replaying another day is worth.
function masteryGoal(res, levelId) {
  const r = state.levels[levelId];
  if (!r || r.mastered) return '';
  const crowns = Array.from({ length: MASTERY_DAYS }, (_, k) => `<span class="${k < r.perfectDays.length ? 'got' : ''}">👑</span>`).join('');
  const msg = res.masteryProgress
    ? tr(`${res.masteryProgress}/${MASTERY_DAYS} — get ${masteryMark(ROUND)}/${ROUND} again on another day!`, `${res.masteryProgress}/${MASTERY_DAYS} — dapat ${masteryMark(ROUND)}/${ROUND} lagi pada hari lain!`)
    : r.perfectDays.includes(todayKey())
      ? tr('Already counted today — come back tomorrow!', 'Sudah dikira hari ini — datang lagi esok!')
      : tr(`Get ${masteryMark(ROUND)}/${ROUND} to earn a crown!`, `Dapat ${masteryMark(ROUND)}/${ROUND} untuk dapat mahkota!`);
  return `<div class="goal"><div class="crowns">${crowns}</div>
    <b>${tr(`${MASTERY_DAYS} crowns = 🪙 ${COINS.mastery}`, `${MASTERY_DAYS} mahkota = 🪙 ${COINS.mastery}`)}</b><small>${msg}</small></div>`;
}

function resultsScreen() {
  const { res, retries } = view;
  const lines = [];
  if (res.coins) lines.push(`🪙 +${res.coins} ${tr('coins', 'syiling')}`);
  if (res.practice) lines.push(res.practice.paid
    ? tr(`🎯 Today's practice done! (+${res.practice.coins})`, `🎯 Latihan hari ini siap! (+${res.practice.coins})`)
    : res.practice.done < res.practice.of ? (res.practice.of - res.practice.done === 1
      ? tr(`🎯 Practice ${res.practice.done}/${res.practice.of} — one more!`, `🎯 Latihan ${res.practice.done}/${res.practice.of} — satu lagi!`)
      : tr(`🎯 Practice ${res.practice.done}/${res.practice.of} — keep going!`, `🎯 Latihan ${res.practice.done}/${res.practice.of} — teruskan!`)) : '');
  if (res.medal) lines.push(tr(`${res.medal} New medal!`, `${res.medal} Pingat baru!`));
  else {
    const next = MEDAL_ROUNDS.find((n) => n > (state.levels[view.levelId]?.rounds ?? 0));
    if (next) lines.push(tr(`🏅 ${state.levels[view.levelId].rounds}/${next} rounds to the next medal`, `🏅 ${state.levels[view.levelId].rounds}/${next} pusingan ke pingat seterusnya`));
  }
  if (res.sticker) lines.push(`${res.sticker.e} ${tr('New sticker!', 'Pelekat baru!')}`);
  if (res.newBest) lines.push(tr('⬆️ New best score!', '⬆️ Markah terbaik baru!'));
  if (res.needsTyping) lines.push(tr('⌨️ Next time, type the answer to earn 👑', '⌨️ Lain kali taip jawapan untuk dapat 👑'));
  if (res.justMastered) lines.push(tr('👑 You mastered it!', '👑 Kamu sudah mahir!'));
  if (retries && res.passed) lines.push(tr('🌱 You kept trying — that is great!', '🌱 Kamu terus mencuba — itu hebat!'));
  if (!res.passed) lines.push(tr("💪 Let's try once more — you can do it!", '💪 Jom cuba sekali lagi — kamu boleh!'));
  const emoji = res.score === res.total ? ' 🎉' : res.passed ? ' 👏' : '';
  return `<section class="results">
    ${avatar(res.passed ? 'happy' : 'smile')}
    <h1>${resultTitle(res)}${emoji}</h1>
    <div class="stars big">${stars(res.score, res.total)}</div>
    <ul>${lines.filter(Boolean).map((l) => `<li>${l}</li>`).join('')}</ul>
    ${masteryGoal(res, view.levelId)}
    <div class="row">
      <button class="big-btn" data-act="play" data-arg="${view.levelIdx}">🔁 ${tr('Play again', 'Main lagi')}</button>
      <button class="big-btn primary" data-act="subject" data-arg="${view.subjectId}">➡️ ${tr('Next', 'Seterusnya')}</button>
    </div>
  </section>`;
}

function stickersScreen() {
  const cells = allStickers().map((s) => state.stickers.includes(s.id)
    ? `<div class="sticker">${s.e}<small>${N(s.label)}</small></div>`
    : '<div class="sticker empty">?</div>'
  ).join('');
  return `${topBar(tr('📒 Sticker Book', '📒 Buku Pelekat'))}<section class="sticker-grid">${cells}</section>`;
}

function shopScreen() {
  const cats = [['color', tr('Shirts', 'Baju')], ['pants', tr('Trousers', 'Seluar')], ['hat', tr('Hats', 'Topi')],
    ['extra', tr('Extras', 'Aksesori')], ['pet', tr('Pets', 'Haiwan')]];
  const rows = cats.map(([cat, label]) => `<h3>${label}</h3><div class="shop-row">${SHOP.filter((i) => i.cat === cat).map((i) => {
    const owned = owns(i.id);
    const on = state.equipped[cat] === i.id;
    const face = cat === 'pet'
      ? `<span class="item-e">${i.value}</span>`
      : `<span class="mini-kid">${avatarSvg(look(i))}</span>`;
    return `<button class="shop-item ${on ? 'on' : ''}" data-act="shopItem" data-arg="${i.id}">${face}<small>${on ? tr('✓ Wearing', '✓ Dipakai') : owned ? tr('Wear', 'Pakai') : `🪙 ${i.price}`}</small></button>`;
  }).join('')}</div>`).join('');

  let sheet = '';
  const p = view.pending && shopItem(view.pending);
  if (p) {
    const short = p.price - state.coins;
    const icon = p.cat === 'pet' ? p.value : `<span class="mini-kid inline">${avatarSvg(look(p))}</span>`;
    sheet = `<div class="sheet">
      <div>${icon} ${N(p.label)} — 🪙 ${p.price}</div>
      ${short > 0
        ? `<p>${tr(`Collect 🪙 ${short} more first!`, `Kumpul lagi 🪙 ${short} dulu!`)}</p><div class="row"><button class="big-btn" data-act="buyNo">OK</button></div>`
        : `<div class="row"><button class="big-btn" data-act="buyNo">${tr('No', 'Tidak')}</button><button class="big-btn primary" data-act="buyYes">${tr('Buy!', 'Beli!')}</button></div>`}
    </div>`;
  }
  return `${topBar(`🛍️ ${tr('Shop', 'Kedai')}`)}<section class="hero small">${avatar()}${medalShelf()}</section>${rows}${sheet}`;
}

function sleepyScreen() {
  return `<section class="sleepy">
    ${avatar('sleepy', 'big')}
    <h1>${tr('Rest time!', 'Masa rehat!')}</h1>
    <p>${tr('Drink some water, play outside, or read a book with Mum &amp; Dad.', 'Jom minum air, main di luar, atau baca buku dengan Ayah &amp; Ibu.')}</p>
    <p class="muted">${tr('See you again at', 'Jumpa lagi pukul')} ${clock(state.session.restUntil)} 🌙</p>
    <button class="icon-btn corner" data-act="gate" aria-label="${tr('Parents', 'Ibu bapa')}">⚙️</button>
  </section>`;
}

function gateScreen() {
  return `${topBar(tr('For Parents', 'Untuk Ibu Bapa'))}
    <form class="gate" id="gate-form">
      <p>${tr('Answer to enter:', 'Jawab untuk masuk:')}</p>
      <h1>${view.a} × ${view.b} = ?</h1>
      <input type="number" inputmode="numeric" autocomplete="off">
      <p><button class="btn" type="submit">${tr('Enter', 'Masuk')}</button></p>
    </form>`;
}

function parentScreen() {
  const s = state.session;
  const resting = s.restUntil > Date.now();
  const textSelect = (key, opts) => `<select data-setting="${key}" data-kind="text">${opts.map(([v, label]) =>
    `<option value="${v}" ${state.settings[key] === v ? 'selected' : ''}>${label}</option>`).join('')}</select>`;
  const select = (key, vals) => `<select data-setting="${key}">${vals.map((v) =>
    `<option value="${v}" ${state.settings[key] === v ? 'selected' : ''}>${v} ${tr('min', 'minit')}</option>`).join('')}</select>`;
  const progress = SUBJECTS.filter((sub) => sub.levels.length).map((sub) => `
    <h4>${sub.icon} ${N(sub.name)}</h4>
    <label>${tr('Open levels up to', 'Buka tahap hingga')} <select data-unlock="${sub.id}">${sub.levels.map((l, i) =>
      `<option value="${i}" ${i === topIndex(state, sub) ? 'selected' : ''}>${i + 1}. ${N(l.title)}</option>`).join('')}</select></label>
    <table>${sub.levels.map((l) => {
      const r = state.levels[l.id];
      const mastery = r?.mastered ? tr('👑 Mastered', '👑 Mahir') : r ? `${tr('Mastery', 'Mahir')} ${r.perfectDays.length}/${MASTERY_DAYS}` : '';
      return `<tr><td>${N(l.title)}</td><td>${r ? `${r.best}/${ROUND}` : '–'}</td><td>${mastery}</td></tr>`;
    }).join('')}</table>`).join('');
  const tasks = REAL_WORLD.map((t) => {
    const has = state.stickers.includes(t.id);
    return `<div class="task"><span>${t.e} ${N(t.label)}</span>
      <button class="btn" data-act="award" data-arg="${t.id}" ${has ? 'disabled' : ''}>${has ? tr('✓ Given', '✓ Diberi') : tr('Give sticker', 'Beri pelekat')}</button></div>`;
  }).join('');

  return `${topBar(`⚙️ ${tr('Parents', 'Ibu Bapa')}`)}
    <section class="panel"><h3>${tr('Language / Bahasa', 'Bahasa / Language')}</h3>
      <label>${tr('App and questions', 'Aplikasi dan soalan')} ${textSelect('lang', [['en', 'English'], ['ms', 'Bahasa Melayu']])}</label>
    </section>
    <section class="panel"><h3>${tr('Profile', 'Profil')}</h3>
      <label>${tr("Child's name", 'Nama anak')} <input id="child-name" value="${esc(state.childName)}" maxlength="20"></label>
    </section>
    <section class="panel"><h3>${tr('Time limit', 'Had masa')}</h3>
      <label>${tr('Play time per session', 'Masa main setiap sesi')} ${select('sessionMinutes', [10, 15, 20, 30, 45])}</label>
      <label>${tr('Rest time', 'Masa rehat')} ${select('restMinutes', [30, 60, 120, 240])}</label>
      <p class="muted">${tr('This session', 'Sesi ini')}: ${Math.round(s.usedMs / 60000)} ${tr('min', 'minit')}${resting ? ` · ${tr('Resting until', 'Sedang rehat hingga')} ${clock(s.restUntil)}` : ''}</p>
      ${resting ? `<button class="btn" data-act="endRest">${tr('End rest now', 'Tamatkan rehat sekarang')}</button>` : ''}
      <label>${tr('Voice', 'Suara arahan')} <input type="checkbox" data-setting="voice" ${state.settings.voice ? 'checked' : ''}></label>
      <label>${tr('Column sums', 'Bentuk lazim')} <select data-setting="columnInput" data-kind="text">
        <option value="write" ${state.settings.columnInput !== 'pad' ? 'selected' : ''}>${tr('Write the answer', 'Tulis jawapan')}</option>
        <option value="pad" ${state.settings.columnInput === 'pad' ? 'selected' : ''}>${tr('Number pad', 'Pad nombor')}</option>
      </select></label>
    </section>
    <section class="panel"><h3>${tr('Maths in Mandarin', 'Matematik dalam 华文')}</h3>
      <label>华文 (Mandarin) ${textSelect('mandarin', [['off', tr('Off', 'Tutup')], ['mastered', tr('👑 levels only', 'Tahap 👑 sahaja')], ['all', tr('All levels', 'Semua tahap')]])}</label>
      <p class="muted">${tr('👑 levels only: mastered levels ask in 华文 + pinyin + English subtitle, so only the language is new.', 'Tahap 👑 sahaja: soalan dalam 华文 + pinyin + sari kata English untuk tahap yang sudah mahir, supaya hanya bahasa yang baru.')}</p>
    </section>
    <section class="panel"><h3>${tr('Daily practice', 'Latihan harian')}</h3>
      <p class="muted">${tr('Topics to drill. Coins once a day for finishing, whatever the score.', 'Topik untuk diulang. Syiling sekali sehari bila siap, walau apa pun markahnya.')}</p>
      <label>${tr('Topics', 'Topik')} <select data-setting="practiceAuto" data-kind="bool">
        <option value="1" ${state.settings.practiceAuto !== false ? 'selected' : ''}>${tr('Automatic: his Maths level', 'Automatik: tahap Matematiknya')}</option>
        <option value="0" ${state.settings.practiceAuto === false ? 'selected' : ''}>${tr('I choose', 'Saya pilih')}</option>
      </select></label>
      ${state.settings.practiceAuto !== false ? `<p class="muted">${tr('Now', 'Sekarang')}: ${practiceIds().map(findLevel).filter(Boolean).map(({ level }) => N(level.title)).join(' · ') || '—'}</p>` : ''}
      <label>${tr('Practice first', 'Latihan dulu')} <input type="checkbox" data-setting="practiceFirst" ${state.settings.practiceFirst !== false ? 'checked' : ''}></label>
      <p class="muted">${tr('Other levels in that subject open after today’s practice.', 'Tahap lain dalam subjek itu dibuka selepas latihan hari ini.')}</p>
      <label>${tr('Length', 'Panjang')} <select data-practice-rounds>${PRACTICE_CHOICES.map((n) =>
        `<option value="${n}" ${practicePlan(state).rounds === n ? 'selected' : ''}>${tr(`${n} rounds (${n * ROUND} questions) = 🪙 ${n * COINS.practice}`, `${n} pusingan (${n * ROUND} soalan) = 🪙 ${n * COINS.practice}`)}</option>`).join('')}</select></label>
      ${state.settings.practiceAuto === false ? [0, 1].map((k) => `<label>${tr('Topic', 'Topik')} ${k + 1} <select data-practice="${k}">
        <option value="">—</option>
        ${SUBJECTS.filter((sub) => sub.levels.length).map((sub) => `<optgroup label="${esc(L(state, sub.name))}">${sub.levels.map((l) =>
          `<option value="${l.id}" ${state.settings.practice?.[k] === l.id ? 'selected' : ''}>${N(l.title)}</option>`).join('')}</optgroup>`).join('')}
      </select></label>`).join('') : ''}
    </section>
    <section class="panel"><h3>${tr('Real-world rewards', 'Hadiah dunia sebenar')}</h3>
      <p class="muted">${tr('Give a sticker when your child does these with you.', 'Beri pelekat bila anak buat aktiviti ini bersama anda.')}</p>${tasks}
    </section>
    <section class="panel"><h3>${tr('Progress', 'Kemajuan')}</h3>${progress}</section>
    <section class="panel"><h3>Data</h3>
      <p class="muted">${tr('Data is saved on this tablet only. Save a backup now and then.', 'Data disimpan dalam tablet ini sahaja. Simpan salinan sekali-sekala.')}</p>
      <button class="btn" data-act="exportData">⬇️ ${tr('Save backup', 'Simpan salinan')}</button>
      <label class="btn">⬆️ ${tr('Restore backup', 'Pulihkan salinan')}<input id="import-file" type="file" accept="application/json,.json" hidden></label>
      <button class="btn danger" data-act="reset">${tr('Delete all progress', 'Padam semua kemajuan')}</button>
    </section>`;
}

// ---------------------------------------------------------------- reading companion
// Books hold pages in order. Anyone can add a book or a page; deleting needs the parent gate.

const BOOK_LANGS = [['ms', 'Bahasa Melayu', 'BM'], ['en', 'English', 'EN'], ['zh', '华文', '华']];
const langTag = (lang) => `<b class="lang-tag">${BOOK_LANGS.find(([v]) => v === lang)?.[2] ?? ''}</b>`;
const bookById = (id) => state.books.find((b) => b.id === id);
const pageCount = (b) => tr(`${b.pages.length} ${b.pages.length === 1 ? 'page' : 'pages'}`, `${b.pages.length} muka surat`);

// The page's words as written, each with its index among the words he must read
// (-1 for punctuation). Mandarin goes character by character.
function pageWords(lang, text) {
  let k = 0;
  if (lang === 'zh') return [...text].filter((ch) => ch.trim()).map((w) => ({ w, k: /\p{Script=Han}/u.test(w) ? k++ : -1 }));
  return text.split(/\s+/).filter(Boolean).map((w) => ({ w, k: tokens(w, LISTEN_LANG[lang]).length ? k++ : -1 }));
}

function booksScreen() {
  const cards = state.books.map((b) => `<button class="book-card" data-act="openBook" data-arg="${b.id}">
      ${langTag(b.lang)}<span class="book-title">${esc(b.title)}</span><small>${pageCount(b)}</small></button>`).join('');
  return `${topBar(`📚 ${tr('Books', 'Buku')}`)}
    <section class="shelf">${cards}
      <button class="book-card new" data-act="go" data-arg="newBook">➕<span class="book-title">${tr('New book', 'Buku baru')}</span></button>
    </section>
    <p class="muted center">${tr('He reads aloud and the tablet listens: a missed word turns orange (one more try), then red. Tap a red word to hear it. Needs internet; the audio goes to Google or Apple.', 'Dia baca dengan kuat dan tablet mendengar: perkataan tertinggal jadi jingga (cuba sekali lagi), kemudian merah. Tekan perkataan merah untuk dengar. Perlu internet; audio dihantar ke Google atau Apple.')}</p>`;
}

function newBookScreen() {
  const lang = view.lang ?? 'ms';
  return `${topBar(tr('New book', 'Buku baru'))}
    <section class="panel form">
      <label class="field">${tr('Book name', 'Nama buku')}<input id="book-title" maxlength="40" value="${esc(view.title ?? '')}" placeholder="${tr('My book', 'Buku saya')}"></label>
      <p class="field">${tr('Language', 'Bahasa')}</p>
      <div class="lang-pick">${BOOK_LANGS.map(([v, name]) => `<button class="big-btn ${v === lang ? 'on' : ''}" data-act="bookLang" data-arg="${v}">${name}</button>`).join('')}</div>
      <button class="big-btn primary" data-act="createBook">${tr('Next: add the first page', 'Seterusnya: tambah muka surat pertama')} ➡️</button>
    </section>`;
}

function bookScreen() {
  const b = bookById(view.bookId);
  const pages = b.pages.map((p, i) => {
    const r = state.reads[p.id];
    const mark = r ? (r.red ? `🔴 ${r.red}` : '⭐') : '';
    return `<div class="page-tile">
      <button class="big-btn page" data-act="read" data-arg="${i}">${i + 1}<small>${mark}</small></button>
      ${view.editing ? `<button class="btn danger" data-act="delPage" data-arg="${p.id}" aria-label="${tr('Delete page', 'Padam muka surat')} ${i + 1}">✕</button>` : ''}
    </div>`;
  }).join('');
  return `${topBar(`${langTag(b.lang)} ${esc(b.title)}`)}
    <section class="pages">${pages}</section>
    <button class="big-btn primary" data-act="addPage">➕ ${tr('Add a page', 'Tambah muka surat')}</button>
    ${view.editing
      ? `<button class="btn danger" data-act="delBook">🗑 ${tr('Delete the whole book', 'Padam seluruh buku')}</button>
         <button class="btn" data-act="openBook" data-arg="${b.id}">${tr('Done', 'Siap')}</button>`
      : `<button class="btn subtle" data-act="editBook">🗑 ${tr('Delete pages…', 'Padam muka surat…')}</button>`}`;
}

// Three steps on one screen: photo, words, save. The photo is optional: he can type or paste.
function addPageScreen() {
  const b = bookById(view.bookId);
  const step = (n, title, body) => `<section class="panel step"><h3><span class="step-num">${n}</span> ${title}</h3>${body}</section>`;
  return `${topBar(`${esc(b.title)} · ${tr('page', 'muka surat')} ${b.pages.length + 1}`)}
    ${step(1, tr('Take a photo of the page', 'Ambil gambar muka surat'), `
      <label class="big-btn photo-btn">${view.photoUrl ? `<img src="${view.photoUrl}" alt="">` : '📷'} ${view.photoUrl ? tr('Change photo', 'Tukar gambar') : tr('Photo', 'Gambar')}<input id="book-photo" type="file" accept="image/*" hidden></label>
      ${view.photoUrl ? `<div class="row">
        <button class="big-btn primary" data-act="shareAi">🤖 ${tr('Ask AI for the words', 'Minta AI salin perkataan')}</button>
        <button class="btn" data-act="ocr">🔍 ${tr('Or read it on this tablet', 'Atau baca dalam tablet ini')}</button></div>` : ''}`)}
    ${step(2, tr('Check the words', 'Semak perkataan'), `
      <p class="muted" id="ocr-status">${esc(view.note ?? tr('The AI\'s reply comes here: share it back to Belajar Ceria, or copy it and tap Paste. You can also type.', 'Jawapan AI masuk ke sini: kongsi semula ke Belajar Ceria, atau salin dan tekan Tampal. Boleh juga taip.'))}</p>
      <textarea id="book-text" rows="6" maxlength="2000" lang="${b.lang}" placeholder="${tr('The words on the page', 'Perkataan pada muka surat')}">${esc(view.draft ?? '')}</textarea>
      <button class="btn" data-act="pasteReply">📥 ${tr('Paste', 'Tampal')}</button>`)}
    ${step(3, tr('Save', 'Simpan'), `<button class="big-btn primary" data-act="savePage">✅ ${tr('Save page', 'Simpan muka surat')}</button>`)}`;
}

function readingScreen() {
  const b = bookById(view.bookId);
  const i = view.page;
  const words = pageWords(b.lang, b.pages[i].text).map(({ w, k }) => `<span${k >= 0 ? ` data-w="${k}"` : ''}>${esc(w)}</span>`).join(b.lang === 'zh' ? '' : ' ');
  const nav = (to, label) => (to >= 0 && to < b.pages.length ? `<button class="btn" data-act="read" data-arg="${to}">${label}</button>` : '<span></span>');
  return `${topBar(`${esc(b.title)} · ${i + 1}/${b.pages.length}`)}
    <section class="reading ${b.lang === 'zh' ? 'zh' : ''}" lang="${b.lang}">${words}</section>
    <p class="read-status" aria-live="polite">${canListen ? tr('Tap 🎤 and read the page aloud.', 'Tekan 🎤 dan baca dengan kuat.') : tr("This browser can't listen. Use Chrome or Edge.", 'Pelayar ini tak boleh mendengar. Guna Chrome atau Edge.')}</p>
    <button class="big-btn mic" data-act="mic" ${canListen ? '' : 'disabled'}>🎤 ${tr('Start reading', 'Mula baca')}</button>
    <nav class="page-nav">${nav(i - 1, `◀ ${tr('Page', 'Muka surat')} ${i}`)}${nav(i + 1, `${tr('Page', 'Muka surat')} ${i + 2} ▶`)}</nav>`;
}

const READ_ERRORS = {
  'not-allowed': ['The microphone is blocked. A grown-up can allow it in the browser settings.', 'Mikrofon disekat. Orang dewasa boleh benarkan dalam tetapan pelayar.'],
  'service-not-allowed': ['The microphone is blocked. A grown-up can allow it in the browser settings.', 'Mikrofon disekat. Orang dewasa boleh benarkan dalam tetapan pelayar.'],
  'audio-capture': ['No microphone found.', 'Mikrofon tidak dijumpai.'],
  'language-not-supported': ["This tablet can't listen in this language.", 'Tablet ini tak boleh mendengar bahasa ini.'],
  network: ['No internet: listening needs it.', 'Tiada internet: perlu internet untuk mendengar.'],
  'no-speech': ["I can't hear you. Read a bit louder!", 'Tak dengar. Baca kuat sikit!'],
};
const readStatus = (text) => { const el = app.querySelector('.read-status'); if (el) el.textContent = text; };

let stopMic = null;
function stopListening() {
  stopMic?.();
  stopMic = null;
}

// Stopping and starting again carries on from where he got to.
function toggleMic() {
  if (stopMic) { stopListening(); return updateReading(); }
  const b = bookById(view.bookId);
  const before = view.phrases ?? [];
  const stop = listen(LISTEN_LANG[b.lang], {
    onHeard: (phrases, interim) => {
      if (stopMic !== stop) return;
      view.phrases = [...before, ...phrases];
      view.interim = interim;
      updateReading();
    },
    onError: (err, still) => {
      if (stopMic !== stop) return;
      const msg = READ_ERRORS[err];
      if (msg) readStatus(tr(...msg));
      if (!still) { stopMic = null; updateReading(false); }
    },
  });
  stopMic = stop;
  updateReading();
}

function updateReading(status = true) {
  if (view.name !== 'reading' || view.finished) return;
  const b = bookById(view.bookId);
  const l = LISTEN_LANG[b.lang];
  const expected = tokens(b.pages[view.page].text, l);
  const { heard } = chooseGuesses(expected, (view.phrases ?? []).map((alts) => alts.map((a) => tokens(a, l))));
  const res = companion(expected, [...heard, ...tokens(view.interim ?? '', l)]);
  for (const el of app.querySelectorAll('.reading [data-w]')) {
    const k = Number(el.dataset.w);
    const s = res.state[k];
    el.className = [s ?? '', k === res.next && stopMic ? 'next' : ''].join(' ').trim();
    // Only red words can be tapped to hear, so he can't just tap every word.
    if (s === 'red') el.dataset.act = 'hear'; else delete el.dataset.act;
  }
  if (res.done) return finishPage(b, res);
  const mic = app.querySelector('.mic');
  mic.classList.toggle('on', !!stopMic);
  mic.textContent = stopMic ? `⏹ ${tr('Stop', 'Berhenti')}` : `🎤 ${view.phrases?.length ? tr('Carry on reading', 'Sambung baca') : tr('Start reading', 'Mula baca')}`;
  if (status && stopMic) {
    readStatus(res.state.includes('orange')
      ? tr('Try the orange word again!', 'Cuba baca perkataan jingga sekali lagi!')
      : tr('I’m listening…', 'Saya sedang dengar…'));
  }
}

function finishPage(b, res) {
  stopListening();
  view.finished = true;
  const red = res.state.filter((s) => s === 'red').length;
  state.reads[b.pages[view.page].id] = { date: todayKey(), red };
  persist();
  chime('right');
  say(tr('Well done! You read the whole page!', 'Hebat! Habis baca satu muka surat!'));
  readStatus(`🎉 ${tr('You read the whole page!', 'Habis baca satu muka surat!')}${red ? ` ${tr('Tap the red words to hear them.', 'Tekan perkataan merah untuk dengar.')}` : ''}`);
  // The big button becomes the next step: the next page, or reading this one again.
  const more = view.page + 1 < b.pages.length;
  const mic = app.querySelector('.mic');
  mic.classList.remove('on');
  mic.dataset.act = 'read';
  mic.dataset.arg = more ? view.page + 1 : view.page;
  mic.textContent = more ? `➡️ ${tr('Next page', 'Muka surat seterusnya')}` : `🔁 ${tr('Read again', 'Baca lagi')}`;
}

function createBook() {
  const title = (app.querySelector('#book-title').value.trim() || tr('My book', 'Buku saya')).slice(0, 40);
  const b = { id: `k${Date.now()}`, title, lang: view.lang ?? 'ms', pages: [] };
  state.books.push(b);
  persist();
  go('addPage', { bookId: b.id });
}

function savePage() {
  const b = bookById(view.bookId);
  const text = app.querySelector('#book-text').value.trim().slice(0, 2000);
  if (!tokens(text, LISTEN_LANG[b.lang]).length) return note(tr('Put the words on the page in the box first.', 'Masukkan perkataan muka surat dalam kotak dulu.'));
  b.pages.push({ id: `b${Date.now()}`, text });
  state.addingTo = null;
  persist();
  go('book', { bookId: b.id });
}

// For an AI chat app: just the page's words back, so the reply can be pasted straight in.
const AI_ASK = 'Copy the exact words printed on this book page, in reading order. Reply with only those words: no title of your own, no notes, no translation, no formatting. Keep the original language and spelling.';

let photo = null; // the page photo picked on the add-page screen

// AI replies may add markdown and links; keep just the words.
const tidyReply = (text, lang) => cleanText(text.replace(/https?:\/\/\S+/g, '').replace(/[*_#`>]/g, ''), lang).slice(0, 2000);
const note = (t) => { view.note = t; const el = app.querySelector('#ocr-status'); if (el) el.textContent = t; };

function pickPhoto(file) {
  if (!file) return;
  photo = file;
  if (view.photoUrl) URL.revokeObjectURL(view.photoUrl);
  view.photoUrl = URL.createObjectURL(file);
  render();
}

// The share sheet sends the photo and the question together, like sharing a receipt.
// The reply comes back through the manifest's share_target, to the book in state.addingTo.
async function shareAi() {
  const data = { files: [photo], text: AI_ASK };
  state.addingTo = view.bookId;
  persist();
  if (!navigator.canShare?.(data)) {
    try { await navigator.clipboard.writeText(AI_ASK); } catch {}
    return note(tr("This browser can't share photos. The question is copied: paste it in the AI app with the photo.", 'Pelayar ini tak boleh kongsi gambar. Soalan sudah disalin: tampal dalam aplikasi AI bersama gambar.'));
  }
  try {
    await navigator.share(data);
    note(tr('Sent! When the AI answers, share its reply to Belajar Ceria, or copy it and tap Paste.', 'Dihantar! Bila AI jawab, kongsi jawapannya ke Belajar Ceria, atau salin dan tekan Tampal.'));
  } catch {} // the share sheet was closed
}

async function pasteReply() {
  const box = app.querySelector('#book-text');
  try {
    box.value = view.draft = tidyReply(await navigator.clipboard.readText(), bookById(view.bookId).lang);
  } catch {
    box.focus(); // no clipboard access: paste with a long press instead
  }
}

// The photo's words go into the text box to check, not straight into a page.
async function photoToText() {
  const lang = bookById(view.bookId).lang;
  note(tr('Reading the photo…', 'Sedang baca gambar…'));
  try {
    const text = await readPhoto(photo, lang, (p) => note(`${tr('Reading the photo…', 'Sedang baca gambar…')} ${Math.round(p * 100)}%`));
    const box = app.querySelector('#book-text');
    if (!box) return;
    box.value = view.draft = text;
    note(text ? tr('Done. Fix any wrong words, then save.', 'Siap. Betulkan perkataan yang salah, kemudian simpan.') : tr('No words found. Try a clearer, closer photo.', 'Tiada perkataan dijumpai. Cuba gambar yang lebih jelas dan dekat.'));
  } catch {
    note(tr("Couldn't read the photo. Check the internet (needed the first time) and try again.", 'Tak dapat baca gambar. Semak internet (perlu kali pertama) dan cuba lagi.'));
  }
}

// ---------------------------------------------------------------- rounds

const currentQ = () => (view.name === 'play' ? view.qs[view.i] : view.q);
const currentLang = () => {
  const s = subjectById(view.subjectId);
  // A language subject (BM, English, 华文, Jawi) always asks in its own language.
  return s.lang ?? questionLang(state, s.levels[view.levelIdx].id, !!s.mandarin);
};
function sayQuestion() {
  // `say`: listening questions speak the word but don't print it (the prompt would give it away).
  const q = currentQ();
  say(q.say ?? q.prompt[currentLang()], currentLang());
}

// Mandarin shows characters, pinyin, and an English subtitle.
function promptHtml(p, lang) {
  if (lang !== 'zh') return esc(p[lang]);
  return `<span class="zh">${esc(p.zh)}</span><span class="py">${esc(p.py)}</span><span class="sub">${esc(p.en)}</span>`;
}

// A round he stopped halfway (or the rest timer stopped) carries on where it left off.
function startRound(subjectId, levelIdx) {
  const level = subjectById(subjectId).levels[levelIdx];
  const saved = state.paused?.[level.id];
  const round = saved
    ? { qs: saved.qs, i: saved.i, score: saved.score, retries: saved.retries, missed: saved.missed, mode: saved.mode, practice: saved.practice }
    : { qs: makeRound(level.gen, ROUND), i: 0, score: 0, retries: 0, missed: false, mode: answerMode(state, level), practice: practiceIds().includes(level.id) };
  const ok = go('play', { subjectId, levelIdx, ...round, busy: false, typed: '' });
  if (ok) sayQuestion();
}

// Saved after every answer, so quitting never loses a round (a wrong answer stays wrong).
function saveRound() {
  const v = view;
  const id = subjectById(v.subjectId).levels[v.levelIdx].id;
  state.paused ??= {};
  if (v.i === 0 && !v.missed) delete state.paused[id];
  else state.paused[id] = { qs: v.qs, i: v.i, score: v.score, retries: v.retries, missed: v.missed, mode: v.mode, practice: v.practice, ts: Date.now() };
  persist();
}

// The round stopped most recently, for the Continue button on home.
function lastPaused() {
  let best = null;
  for (const [id, p] of Object.entries(state.paused ?? {})) {
    const found = findLevel(id);
    const gate = found && practiceGate(found.subject.id);
    if (gate && !gate.has(id)) continue; // practice first still applies
    if (found && (!best || p.ts > best.p.ts)) best = { ...found, p };
  }
  return best;
}

// Placement feels like a normal game: no right/wrong feedback, it just climbs the
// main (probed) levels while the child answers both questions correctly.
function startPlacement(subjectId) {
  const first = subjectById(subjectId).levels[0];
  const ok = go('placement', { subjectId, levelIdx: 0, step: 0, correct: 0, q: first.gen(), busy: false });
  if (ok) sayQuestion();
}

function placementAnswer(right, el) {
  const v = view;
  v.busy = true;
  el.classList.add('picked');
  chime('tap');
  setTimeout(() => {
    if (view !== v) return;
    const s = subjectById(v.subjectId);
    v.correct += right ? 1 : 0;
    v.step++;
    if (v.step >= PLACEMENT_PER_LEVEL) {
      const next = s.levels.findIndex((l, j) => j > v.levelIdx && l.probe !== false);
      if (v.correct === PLACEMENT_PER_LEVEL && next !== -1) {
        v.levelIdx = next;
        v.step = 0;
        v.correct = 0;
      } else {
        state.placed[s.id] = true;
        openUpTo(state, s, v.levelIdx);
        persist();
        if (go('subject', { subjectId: s.id })) say(tr("Great! Let's start learning!", 'Hebat! Jom mula belajar!'));
        return;
      }
    }
    v.q = s.levels[v.levelIdx].gen();
    v.busy = false;
    render();
    sayQuestion();
  }, 600);
}

function markWrong() {
  view.missed = true;
  view.retries++;
  if (view.name === 'play') saveRound();
  chime('wrong');
  say(RETRY[currentLang()], currentLang());
}

function markRight(el) {
  const v = view;
  v.busy = true;
  el.classList.add('right');
  chime('right');
  say(pick(PRAISE[currentLang()]), currentLang());
  if (!v.missed) v.score++; // only first-try answers count toward the score
  setTimeout(() => {
    if (view !== v) return;
    v.i++;
    v.missed = false;
    v.busy = false;
    v.typed = '';
    if (v.i < v.qs.length) { saveRound(); render(); sayQuestion(); } else finishRound();
  }, 1000);
}

function answer(k, el) {
  if (view.busy) return;
  const q = currentQ();
  const right = q.choices[k].value === q.answer;
  if (view.name === 'placement') return placementAnswer(right, el);
  if (!right) {
    el.classList.add('wrong');
    el.disabled = true;
    return markWrong();
  }
  markRight(el);
}

// Number pad: up to 2 digits, then ✓.
function typeKey(d) {
  if (view.busy || view.typed.length >= 7) return;
  view.typed += d;
  app.querySelector('.typed').textContent = view.typed;
}

function typeDelete() {
  if (view.busy) return;
  view.typed = view.typed.slice(0, -1);
  app.querySelector('.typed').textContent = view.typed || '?';
}

function typeEnter() {
  if (view.busy || !view.typed) return;
  const box = app.querySelector('.typed');
  if (Number(view.typed) === currentQ().answer) return markRight(box);
  view.typed = '';
  box.textContent = '?';
  box.classList.remove('wrong');
  void box.offsetWidth; // restart the shake animation
  box.classList.add('wrong');
  markWrong();
}

// ---------------------------------------------------------------- whiteboard

// Strokes live on the canvas element: [[[x, y], ...], ...] in CSS pixels.
let stroke = null;
let readTimer = 0;

function padStart(e) {
  const c = e.target.closest('canvas.pad');
  if (!c || view.busy) return;
  e.preventDefault();
  if (!c.strokes) {
    const r = window.devicePixelRatio || 1;
    c.width = c.clientWidth * r;
    c.height = c.clientHeight * r;
    c.getContext('2d').scale(r, r);
    c.strokes = [];
  }
  c.setPointerCapture?.(e.pointerId);
  delete c.fixed; // writing again replaces a number set on the fix pad
  const p = padPoint(c, e);
  stroke = { c, pts: [p] };
  c.strokes.push(stroke.pts);
  const ctx = c.getContext('2d');
  const ink = c.classList.contains('scratch') ? '#1e88e5' : '#3b2f2f';
  ctx.lineWidth = c.classList.contains('scratch') ? 5 : c.classList.contains('work-pad') ? 4 : 7;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = ink;
  ctx.beginPath();
  ctx.arc(p[0], p[1], ctx.lineWidth / 2, 0, Math.PI * 2);
  ctx.fillStyle = ink;
  ctx.fill();
}

function padMove(e) {
  if (!stroke) return;
  e.preventDefault();
  const p = padPoint(stroke.c, e);
  const last = stroke.pts[stroke.pts.length - 1];
  stroke.pts.push(p);
  const ctx = stroke.c.getContext('2d');
  ctx.beginPath();
  ctx.moveTo(last[0], last[1]);
  ctx.lineTo(p[0], p[1]);
  ctx.stroke();
}

function padEnd() {
  if (!stroke) return;
  stroke = null;
  clearTimeout(readTimer);
  readTimer = setTimeout(showReads, 450);
}

const padPoint = (c, e) => {
  const r = c.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};

// What the app reads in each answer box, shown under it so he can fix it before ✓.
function readBoxes() {
  const out = {};
  for (const c of app.querySelectorAll('canvas.ans')) {
    const strokes = c.strokes ?? [];
    out[c.dataset.col] = c.fixed ?? (strokes.length ? (recognize(strokes, state.ink)?.digit ?? '?') : '');
  }
  return out;
}

function showReads() {
  const reads = readBoxes();
  for (const [col, v] of Object.entries(reads)) {
    const el = app.querySelector(`[data-read="${col}"]`);
    if (!el) continue;
    el.textContent = v === '' ? '🔢' : String(v);
    el.classList.toggle('fixed', app.querySelector(`canvas.ans[data-col="${col}"]`).fixed !== undefined);
  }
}

function clearPads(selector) {
  for (const c of app.querySelectorAll(selector)) {
    c.getContext('2d').clearRect(0, 0, c.width, c.height);
    c.strokes = c.strokes && [];
    delete c.fixed;
  }
  showFix(null);
  showReads();
}

// Fix pad: tap the number under a box, then the right digit; only that box changes.
let fixCol = null;
function showFix(col) {
  fixCol = col;
  const pad = app.querySelector('.fixpad');
  if (pad) pad.hidden = col === null;
  for (const b of app.querySelectorAll('.read-fix')) b.classList.toggle('fixing', b.dataset.arg === col);
}

function fixDigit(d) {
  const c = app.querySelector(`canvas.ans[data-col="${fixCol}"]`);
  if (!c || view.busy) return;
  c.fixed = Number(d);
  showFix(null);
  showReads();
}

// After a right answer the digits are known, so his writing becomes a template (newest 5 per digit).
const INK_PER_DIGIT = 5;
function learnInk(answer) {
  const truth = { t: answer >= 10 ? Math.floor(answer / 10) : null, o: answer % 10 };
  for (const c of app.querySelectorAll('canvas.ans')) {
    const d = truth[c.dataset.col];
    if (d === null || !c.strokes?.length) continue;
    state.ink ??= {};
    state.ink[d] = [...(state.ink[d] ?? []), toCloud(c.strokes)].slice(-INK_PER_DIGIT);
  }
}

function checkWritten() {
  if (view.busy) return;
  const { t, o } = readBoxes();
  if (o === '') return say(tr('Write your answer in the boxes.', 'Tulis jawapan dalam kotak.'));
  if (t === '?' || o === '?') return say(tr("I can't read that. Write it again.", 'Tak dapat baca. Tulis sekali lagi.'));
  const value = (t === '' ? 0 : t) * 10 + o;
  const board = app.querySelector('.colsum');
  if (value === currentQ().answer) {
    learnInk(value);
    return markRight(board);
  }
  clearPads('canvas.ans');
  board.classList.remove('wrong');
  void board.offsetWidth;
  board.classList.add('wrong');
  markWrong();
}

app.addEventListener('pointerdown', padStart);
app.addEventListener('pointermove', padMove);
app.addEventListener('pointerup', padEnd);
app.addEventListener('pointercancel', padEnd);

function finishRound() {
  const s = subjectById(view.subjectId);
  const level = s.levels[view.levelIdx];
  delete state.paused?.[level.id];
  const res = settleRound(state, level, view.score, view.qs.length, todayKey(), { typed: view.mode === 'type', practice: view.practice });
  if (res.passed) openUpTo(state, s, view.levelIdx + 1);
  persist();
  go('results', { subjectId: s.id, levelIdx: view.levelIdx, levelId: level.id, res, retries: view.retries });
  say(resultTitle(res));
}

// ---------------------------------------------------------------- shop

function shopTap(id) {
  const it = shopItem(id);
  if (owns(id)) {
    // Tapping a worn hat/extra/pet takes it off; a shirt and trousers are always worn.
    const wearing = state.equipped[it.cat] === id;
    state.equipped[it.cat] = wearing && !ALWAYS_WORN.includes(it.cat) ? null : id;
    persist();
    render();
    return;
  }
  view.pending = id;
  render();
  say(`${L(state, it.label)}. ${it.price} ${tr('coins', 'syiling')}.`);
}

function buy() {
  const it = shopItem(view.pending);
  view.pending = null;
  if (it && state.coins >= it.price && !owns(it.id)) {
    state.coins -= it.price;
    state.owned.push(it.id);
    state.equipped[it.cat] = it.id;
    persist();
    chime('right');
    say('Yeay!');
  }
  render();
}

// ---------------------------------------------------------------- parent tools

function exportData() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `belajar-ceria-${todayKey()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importFile(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!confirm(tr('Replace all current data with this backup?', 'Ganti semua data sekarang dengan salinan ini?'))) return;
    state = fromJson(data);
    persist();
    alert(tr('Data restored.', 'Data dipulihkan.'));
    render();
  } catch {
    alert(tr('Invalid file.', 'Fail tidak sah.'));
  }
}

// ---------------------------------------------------------------- events

const ACTIONS = {
  go: (name) => go(name),
  back: () => {
    if (['play', 'results'].includes(view.name)) go('subject', { subjectId: view.subjectId });
    else if (['reading', 'addPage'].includes(view.name)) go('book', { bookId: view.bookId });
    else if (['book', 'newBook'].includes(view.name)) go('books');
    else go('home');
  },
  subject: (id) => {
    const s = subjectById(id);
    if (!state.placed[id] && s.placement === false) {
      state.placed[id] = true;
      openUpTo(state, s, Math.max(0, s.levels.findIndex((l) => l.id === s.startAt)));
      persist();
    }
    return state.placed[id] ? go('subject', { subjectId: id }) : startPlacement(id);
  },
  play: (i) => startRound(view.subjectId, Number(i)),
  resume: () => {
    const c = lastPaused();
    if (c) startRound(c.subject.id, c.idx);
  },
  practice: () => {
    const p = practiceToday();
    if (p) startRound(p.next.subject.id, p.next.idx);
  },
  review: () => {
    const r = pickReview(state, SUBJECTS, todayKey());
    if (r) startRound(r.subjectId, r.levelIdx);
  },
  answer: (k, el) => answer(Number(k), el),
  wipe: () => clearPads('canvas.pad'),
  'wipe-work': () => clearPads('canvas.work-pad'),
  'wipe-box': (col) => clearPads(`canvas.ans[data-col="${col}"]`),
  fix: (col) => showFix(fixCol === col ? null : col),
  'fix-digit': (d) => fixDigit(d),
  'check-written': () => checkWritten(),
  peek: (_, el) => {
    el.outerHTML = `<div class="hint">${currentQ().hint}</div>`;
    say(currentQ().read, currentLang());
  },
  check: (k, el) => { if (view.busy) return; if (k === '1') markRight(el); else markWrong(); },
  key: (d) => typeKey(d),
  del: () => typeDelete(),
  enter: () => typeEnter(),
  say: () => sayQuestion(),
  openBook: (id) => go('book', { bookId: id }),
  read: (i) => go('reading', { bookId: view.bookId, page: Number(i) }),
  mic: () => toggleMic(),
  hear: (_, el) => speak(el.textContent, VOICE[bookById(view.bookId).lang]),
  bookLang: (lang) => { view.lang = lang; view.title = app.querySelector('#book-title').value; render(); },
  createBook: () => createBook(),
  addPage: () => { photo = null; go('addPage', { bookId: view.bookId }); },
  savePage: () => savePage(),
  shareAi: () => shareAi(),
  ocr: () => photoToText(),
  pasteReply: () => pasteReply(),
  // Deleting needs the parent gate, then comes back to this book in delete mode.
  editBook: () => go('gate', { a: 6 + Math.floor(Math.random() * 4), b: 6 + Math.floor(Math.random() * 4), then: { name: 'book', bookId: view.bookId, editing: true } }),
  delPage: (id) => {
    const b = bookById(view.bookId);
    if (!confirm(tr('Delete this page?', 'Padam muka surat ini?'))) return;
    b.pages = b.pages.filter((p) => p.id !== id);
    delete state.reads[id];
    persist();
    render();
  },
  delBook: () => {
    const b = bookById(view.bookId);
    if (!confirm(tr(`Delete "${b.title}" and all its pages?`, `Padam "${b.title}" dan semua muka suratnya?`))) return;
    for (const p of b.pages) delete state.reads[p.id];
    state.books = state.books.filter((x) => x !== b);
    persist();
    go('books');
  },
  shopItem: (id) => shopTap(id),
  buyYes: () => buy(),
  buyNo: () => { view.pending = null; render(); },
  gate: () => go('gate', { a: 6 + Math.floor(Math.random() * 4), b: 6 + Math.floor(Math.random() * 4) }),
  award: (id) => {
    if (!state.stickers.includes(id)) state.stickers.push(id);
    persist();
    render();
  },
  endRest: () => {
    endRest(state.session);
    persist();
    render();
  },
  exportData,
  reset: () => {
    if (!confirm(tr('Delete ALL progress, coins and stickers? This cannot be undone.', 'Padam SEMUA kemajuan, syiling dan pelekat? Ini tidak boleh dibatalkan.'))) return;
    state = fromJson({});
    persist();
    go('home');
  },
};

app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  ACTIONS[el.dataset.act]?.(el.dataset.arg, el);
});

app.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = e.target.querySelector('input');
  if (Number(input.value) === view.a * view.b) { const t = view.then; t ? go(t.name, t) : go('parent'); }
  else { input.value = ''; input.placeholder = tr('Try again', 'Cuba lagi'); }
});

// The add-page text box keeps its words when the screen re-renders (e.g. a new photo).
app.addEventListener('input', (e) => { if (e.target.id === 'book-text') view.draft = e.target.value; });

app.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.setting) {
    state.settings[t.dataset.setting] = t.type === 'checkbox' ? t.checked : t.dataset.kind === 'text' ? t.value : t.dataset.kind === 'bool' ? t.value === '1' : Number(t.value);
    persist();
    if (['lang', 'practiceAuto'].includes(t.dataset.setting)) render();
  } else if (t.dataset.practiceRounds !== undefined) {
    state.settings.practiceRounds = Number(t.value);
    persist();
    render();
  } else if (t.dataset.practice) {
    const picks = [...(state.settings.practice ?? [])];
    picks[Number(t.dataset.practice)] = t.value;
    state.settings.practice = [...new Set(picks.filter(Boolean))];
    persist();
    render();
  } else if (t.dataset.unlock) {
    // Parent override: open levels he already knows (never locks levels again).
    const sub = subjectById(t.dataset.unlock);
    openUpTo(state, sub, Number(t.value));
    state.placed[sub.id] = true;
    persist();
    render();
  } else if (t.id === 'child-name') {
    state.childName = t.value.trim().slice(0, 20);
    persist();
  } else if (t.id === 'book-photo') {
    pickPhoto(t.files[0]);
    t.value = '';
  } else if (t.id === 'import-file') {
    importFile(t.files[0]);
    t.value = '';
  }
});

// ---------------------------------------------------------------- boot

requestPersist();
// Text shared in from another app (an AI's reply) fills the page being added (Web Share Target).
const params = new URLSearchParams(location.search);
const sharedIn = params.get('text') || params.get('title');
const addingTo = bookById(state.addingTo);
const inRound = state.inRound && state.paused?.[state.inRound] && findLevel(state.inRound);
if (sharedIn) {
  history.replaceState(null, '', location.pathname + (params.has('test') ? '?test' : ''));
  if (addingTo) go('addPage', { bookId: addingTo.id, draft: tidyReply(sharedIn, addingTo.lang), note: tr('Words from the AI app: check them, then save.', 'Perkataan dari aplikasi AI: semak, kemudian simpan.') });
  else go('books');
} else if (inRound) startRound(inRound.subject.id, inRound.idx);
else go('home');

// Hook for the Playwright tests (only with ?test in the URL): exposes the correct answer.
if (new URLSearchParams(location.search).has('test')) {
  window.__test = {
    correctIndex: () => currentQ().choices.findIndex((c) => c.value === currentQ().answer),
    answer: () => currentQ().answer,
  };
}

// Offline support. Skipped on localhost so edits show up immediately while developing.
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
if ('serviceWorker' in navigator && window.isSecureContext && !isLocal) {
  // When a new version takes over, reload once so he sees it without closing the app.
  const hadOld = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadOld) location.reload(); });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update(); });
  });
}
