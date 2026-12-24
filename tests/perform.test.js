// Checks the performance page: its controls, the hold to exit, the screen staying on, and that everything fits.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { HOME, answer } = require('./site');

const step = (idx, beats) => ({ voicing: 'worship', idx, beats });
const song = (title, rootIdx, scale, toneFreq, sound) => ({ title, rootIdx, scale, toneFreq, sound });
const SONGS = [
  song('First Song', 7, 'major', 1100, { chordToneFreq: 1800, loopBpm: 72, chordLoop: [step(0, 4), step(6, 2), step(5, 2)] }),
  song('Second Song', 2, 'major', 1850, { chordToneFreq: 1500, loopBpm: 96, chordLoop: [step(0, 2), step(4, 2)] }),
  song('Third Song', 0, 'minor', 850, { chordToneFreq: 1200, chordLoop: [] }),
];

let browser;
test.before(async () => { browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }); });
test.after(() => browser.close());

async function open(t, { width = 390, height = 780, saved = {}, noWake } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  t.after(() => context.close());
  await context.route(/^https?:/, (r) => answer(r));
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(([state, none]) => {
    if (!sessionStorage.seeded) {
      localStorage.setItem('pro_live_pad_v1', JSON.stringify(state));
      sessionStorage.seeded = '1';
    }
    // The device's screen lock, as the browser gives it: asked for, let go, and lost when the app is out of sight.
    window.locks = [];
    const wakeLock = { request: async () => {
      const lock = Object.assign(new EventTarget(), { released: false, release: async () => { lock.released = true; lock.dispatchEvent(new Event('release')); } });
      window.locks.push(lock);
      return lock;
    } };
    delete Navigator.prototype.wakeLock;
    if (!none) Object.defineProperty(Navigator.prototype, 'wakeLock', { configurable: true, get: () => wakeLock });
    window.text = (id) => document.getElementById(id).innerText.trim().replace(/\s+/g, ' ');
    window.saved = () => JSON.parse(localStorage.getItem('pro_live_pad_v1'));
  }, [{ setlist: SONGS, ...saved }, !!noWake]);
  await page.goto(HOME);
  await page.click('#nextSongBtn');
  return page;
}

const perform = async (t, options) => {
  const page = await open(t, options);
  await page.click('#performBtn');
  return page;
};
const text = (page, id) => page.evaluate((x) => window.text(x), id);
const drag = async (page, id, from, to) => {
  const r = await page.locator(`#${id}`).boundingBox();
  const y = r.y + r.height / 2;
  await page.mouse.move(r.x + r.width * from, y);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * to, y, { steps: 4 });
  await page.mouse.up();
};

test('Perform opens the page over everything else, and shows the song, its key and its neighbours', async (t) => {
  const page = await open(t);
  assert.equal(await page.isVisible('#performPage'), false);
  await page.click('#performBtn');
  assert.equal(await page.isVisible('#performPage'), true);
  assert.equal(await page.evaluate(() => document.querySelector('.page').inert), true);
  assert.deepEqual([await text(page, 'performKey'), await text(page, 'performSong')], ['G', 'First Song']);
  assert.match(await text(page, 'performBackBtn'), /Back Cm Third Song/);
  assert.match(await text(page, 'performNextBtn'), /Next › D Second Song/);
  await page.click('#performNextBtn');
  assert.deepEqual([await text(page, 'performKey'), await text(page, 'performSong')], ['D', 'Second Song']);
  await page.click('#performBackBtn');
  assert.equal(await text(page, 'performSong'), 'First Song');
});

test('Exit needs half a second of holding; a tap does nothing', async (t) => {
  const page = await perform(t);
  await page.click('#performExitBtn');
  await page.click('#performExitBtn', { delay: 250 });
  await page.waitForTimeout(500);
  assert.equal(await page.isVisible('#performPage'), true);
  await page.click('#performExitBtn', { delay: 650 });
  assert.equal(await page.isVisible('#performPage'), false);
  assert.equal(await page.evaluate(() => document.querySelector('.page').inert), false);
  await page.click('#performBtn');
  await page.focus('#performExitBtn');
  await page.keyboard.down('Enter');
  await page.waitForTimeout(650);
  await page.keyboard.up('Enter');
  assert.equal(await page.isVisible('#performPage'), false);
});

test('Drone and Chord start and stop separately, also while the main screen is locked', async (t) => {
  const page = await open(t);
  await page.click('#stageLockBtn');
  await page.click('#performBtn');
  const both = () => page.evaluate(() => [window.text('performDroneBtn'), window.text('performChordBtn')]);
  const lit = () => page.evaluate(() => document.getElementById('performPage').classList.contains('on'));
  assert.deepEqual(await both(), ['Drone In Drone off', 'Chord In Loop, 3 chords']);
  assert.equal(await lit(), false);
  await page.click('#performChordBtn');
  assert.deepEqual(await both(), ['Drone In Drone off', 'Chord Out Loop playing']);
  assert.equal(await lit(), true);
  await page.click('#performDroneBtn');
  assert.deepEqual(await both(), ['Drone Out Drone on', 'Chord Out Loop playing']);
  await page.click('#performChordBtn');
  assert.deepEqual(await both(), ['Drone Out Drone on', 'Chord In Loop, 3 chords']);
  await page.click('#performDroneBtn');
  assert.deepEqual(await both(), ['Drone In Drone off', 'Chord In Loop, 3 chords']);
  assert.equal(await text(page, 'performState'), 'Stopped');
  await page.click('#performBackBtn'); // no loop: the held chord must work while locked too
  await page.click('#performChordBtn');
  assert.equal(await text(page, 'performChordBtn'), 'Chord Out Holding Cm7');
});

test('a song with no loop hides the tempo and the chords, and Chord In holds its home chord', async (t) => {
  const page = await perform(t);
  assert.equal(await page.isVisible('#performTempo'), true);
  await page.click('#performBackBtn');
  assert.equal(await page.isVisible('#performTempo'), false);
  assert.equal(await page.isVisible('#performSeq'), false);
  assert.equal(await text(page, 'performChordBtn'), 'Chord In Holds Cm7');
  await page.click('#performChordBtn');
  assert.equal(await text(page, 'performChordBtn'), 'Chord Out Holding Cm7');
});

test('the chord list is for reading only, and marks the chord playing now', async (t) => {
  const quick = { ...SONGS[0], sound: { ...SONGS[0].sound, loopBpm: 200, chordLoop: [step(0, 2), step(6, 8), step(5, 4)] } };
  const page = await perform(t, { saved: { setlist: [quick] } });
  const list = () => page.evaluate(() => [...document.querySelectorAll('#performSeq li')].map((li) => li.textContent + (li.classList.contains('on') ? '*' : '')));
  assert.deepEqual(await list(), ['G2', 'Gadd9/B', 'Em7']);
  assert.equal(await page.locator('#performSeq button').count(), 0);
  await page.click('#performChordBtn');
  assert.deepEqual(await list(), ['G2*', 'Gadd9/B', 'Em7']);
  await page.waitForTimeout(1100);
  assert.deepEqual(await list(), ['G2', 'Gadd9/B*', 'Em7']);
});

test('the beat light pulses once a beat while the loop plays, and not otherwise', async (t) => {
  const page = await perform(t);
  await page.evaluate(() => {
    window.beats = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...a) { if (this.id === 'performBeat') window.beats.push(performance.now()); return animate.apply(this, a); };
  });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.beats.length), 0);
  await page.click('#performChordBtn');
  await page.waitForTimeout(4500);
  const gaps = await page.evaluate(() => window.beats.slice(1).map((b, i) => b - window.beats[i]));
  assert.ok(gaps.length >= 4 && gaps.every((g) => Math.abs(g - 833) < 200), `gaps ${gaps.map(Math.round)}`);
  // Changing the tempo redraws the loop mid-beat, which must not add a pulse.
  const extra = await page.evaluate(() => { const n = window.beats.length; document.getElementById('performFasterBtn').click(); return window.beats.length - n; });
  assert.equal(extra, 0);
});

test('tempo can be nudged and tapped, and is not saved into the song', async (t) => {
  const page = await perform(t);
  assert.equal(await text(page, 'performTapBtn'), 'Tap 72 BPM');
  await page.click('#performFasterBtn');
  await page.click('#performFasterBtn');
  await page.click('#performSlowerBtn');
  assert.equal(await text(page, 'performTapBtn'), 'Tap 73 BPM');
  await page.evaluate(async () => {
    for (let i = 0; i < 5; i++) {
      document.getElementById('performTapBtn').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      if (!i) window.first = window.text('performTapBtn');
      await new Promise((r) => setTimeout(r, 500));
    }
  });
  assert.equal(await page.evaluate(() => window.first), 'Tap 1 of 4');
  const bpm = Number((await text(page, 'performTapBtn')).match(/\d+/)[0]);
  assert.ok(bpm > 100 && bpm < 130, `${bpm} BPM`);
  await page.click('#performNextBtn');
  assert.equal(await text(page, 'performTapBtn'), 'Tap 96 BPM');
  await page.click('#performBackBtn');
  assert.equal(await text(page, 'performTapBtn'), 'Tap 72 BPM');
});

test('volume moves by how far you drag, never to where you touch', async (t) => {
  const page = await perform(t);
  assert.equal(await text(page, 'performVolVal'), '100%');
  await page.locator('#performVol').click({ position: { x: 20, y: 20 } });
  assert.equal(await text(page, 'performVolVal'), '100%');
  await drag(page, 'performVol', 0.5, 0.2);
  assert.equal(await text(page, 'performVolVal'), '70%');
  assert.equal(await page.evaluate(() => document.getElementById('overallVolVal').textContent), '70%');
  await page.focus('#performVol');
  await page.keyboard.press('ArrowRight');
  assert.equal(await text(page, 'performVolVal'), '72%');
});

const tones = (page) => page.evaluate(() => { const s = window.saved(); return [s.toneFreq, s.chordToneFreq].map(Math.round); });

test('Tone moves the drone and chords together, and each song starts at its own tone', async (t) => {
  const page = await perform(t);
  assert.equal(await text(page, 'performToneVal'), 'As set');
  await page.locator('#performTone').click({ position: { x: 20, y: 20 } });
  assert.equal(await text(page, 'performToneVal'), 'As set');
  await drag(page, 'performTone', 0.3, 0.55);
  assert.equal(await text(page, 'performToneVal'), '+5');
  const [drone, chord] = await tones(page);
  assert.ok(drone > 1900 && drone < 2200 && Math.abs(chord / drone - 1800 / 1100) < 0.02, `${drone} and ${chord} Hz`);
  await drag(page, 'performTone', 0.55, 0.3);
  assert.equal(await text(page, 'performToneVal'), 'As set');
  assert.deepEqual(await tones(page), [1100, 1800]);
  await drag(page, 'performTone', 0.5, 0.35);
  assert.equal(await text(page, 'performToneVal'), '−3');
  await page.click('#performNextBtn');
  assert.equal(await text(page, 'performToneVal'), 'As set');
  await page.click('#performBackBtn');
  assert.deepEqual(await tones(page), [1100, 1800]);
  assert.equal(await page.evaluate(() => window.saved().setlist[0].toneFreq), 1100);
});

test('a tone change does not leak into older songs that only store key and drone tone', async (t) => {
  const page = await perform(t, { saved: { setlist: [SONGS[0], { title: 'Old', rootIdx: 0, scale: 'major', toneFreq: 900 }] } });
  await drag(page, 'performTone', 0.3, 0.55);
  await page.click('#performNextBtn');
  assert.deepEqual(await tones(page), [900, 1800]);
});

test('setting a tone on the main screen, or saving the song, makes that the new "As set"', async (t) => {
  const page = await perform(t);
  await drag(page, 'performTone', 0.3, 0.55);
  await page.click('#performExitBtn', { delay: 650 });
  await page.click('#tabSongsBtn');
  await page.click('.song-save');
  const saved = await tones(page);
  await page.click('#performBtn');
  assert.equal(await text(page, 'performToneVal'), 'As set');
  await drag(page, 'performTone', 0.3, 0.55);
  await page.click('#performExitBtn', { delay: 650 });
  await page.locator('#droneXyPad').click({ position: { x: 30, y: 30 } });
  await page.click('#performBtn');
  assert.equal(await text(page, 'performToneVal'), 'As set');
  await page.click('#performExitBtn', { delay: 650 });
  await page.click('#nextSongBtn');
  await page.click('#prevSongBtn');
  assert.deepEqual(await tones(page), saved);
});

test('Fade Out counts down from the chosen time, never above it, and can be cancelled', async (t) => {
  const page = await perform(t, { saved: { setlist: SONGS, fadeOutSec: 5 } });
  assert.equal(await page.isDisabled('#performFadeBtn'), true);
  await page.click('#performDroneBtn');
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    window.counts = [];
    new MutationObserver(() => { const n = window.text('performFadeBtn').match(/^(\d+) s/); if (n) window.counts.push(+n[1]); })
      .observe(document.getElementById('performFadeBtn'), { childList: true, subtree: true, characterData: true });
  });
  await page.click('#performFadeBtn');
  assert.equal(await text(page, 'performFadeBtn'), '5 s Cancel Fade');
  await page.waitForTimeout(1600);
  const counts = await page.evaluate(() => window.counts);
  assert.ok(Math.max(...counts) <= 5 && counts.at(-1) <= 4, counts.join());
  await page.click('#performFadeBtn');
  assert.equal(await text(page, 'performFadeBtn'), 'Fade Out');
  assert.equal(await text(page, 'performState'), 'Playing');
});

test('the screen stays on while the page is open, also after switching apps, and is let go on exit', async (t) => {
  const page = await perform(t);
  const held = () => page.evaluate(() => window.locks.filter((l) => !l.released).length);
  const look = async (state) => {
    await page.evaluate(async (s) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
      if (s === 'hidden') for (const l of window.locks) if (!l.released) await l.release(); // what browsers do
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await page.waitForTimeout(50);
  };
  assert.equal(await held(), 1);
  assert.equal(await page.isVisible('#performAwake'), true);
  await look('hidden');
  assert.equal(await held(), 0);
  assert.equal(await page.isVisible('#performAwake'), false);
  await look('visible');
  assert.equal(await held(), 1);
  assert.equal(await page.isVisible('#performAwake'), true);
  await page.click('#performExitBtn', { delay: 650 });
  await page.waitForTimeout(50);
  assert.equal(await held(), 0);
  await look('hidden');
  await look('visible');
  assert.equal(await held(), 0);
});

test('"Screen stays on" is not claimed where the browser cannot do it', async (t) => {
  const page = await perform(t, { noWake: true });
  assert.equal(await page.isVisible('#performPage'), true);
  assert.equal(await page.isVisible('#performAwake'), false);
});

test('with no songs saved the page still works, without Back and Next', async (t) => {
  const page = await perform(t);
  await page.click('#performExitBtn', { delay: 650 });
  await page.click('#tabSongsBtn');
  for (let i = 0; i < 3; i++) await page.locator('.song-del').first().click();
  await page.click('#performBtn');
  assert.equal(await page.isVisible('#performNav'), false);
  assert.equal(await text(page, 'performSong'), 'No song');
  await page.click('#performDroneBtn');
  assert.equal(await text(page, 'performState'), 'Playing');
});

for (const [width, height] of [[320, 568], [344, 740], [390, 780], [755, 800], [780, 340], [800, 1180], [1280, 750]]) {
  test(`everything fits at ${width} x ${height}, with 8 chords and long names`, async (t) => {
    const chordLoop = [0, 6, 5, 3, 4, 6, 1, 6].map((i) => step(i, 4));
    const long = SONGS.map((s) => ({ ...s, title: `${s.title} with a very long name to fit in`, sound: { ...s.sound, chordLoop } }));
    const page = await perform(t, { width, height, saved: { setlist: long, fadeOutSec: 30 } });
    await page.click('#performDroneBtn');
    await page.click('#performChordBtn');
    await page.click('#performFadeBtn');
    const bad = await page.evaluate(() => {
      const root = document.getElementById('performPage');
      const box = (e) => e.getBoundingClientRect();
      const out = [...root.querySelectorAll('*')].filter((e) => e.offsetParent && !e.closest('#performVol, #performTone')).filter((e) => {
        const r = box(e);
        return r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1 || (!e.matches('.pf-nav span') && e.clientWidth && e.scrollWidth > e.clientWidth + 1); // long names end in ...
      }).map((e) => `out: ${e.id || e.textContent}`);
      const blocks = [...root.children].filter((e) => e.offsetParent);
      blocks.forEach((a, i) => blocks.slice(i + 1).forEach((b) => {
        const r = box(a), q = box(b);
        if (r.left < q.right - 1 && q.left < r.right - 1 && r.top < q.bottom - 1 && q.top < r.bottom - 1) out.push(`${a.className} over ${b.className}`);
      }));
      root.querySelectorAll('button').forEach((e) => { if (e.offsetParent && box(e).height < 40) out.push(`small: ${e.id}`); });
      const card = box(document.getElementById('performSong').parentElement);
      root.querySelectorAll('.pf-nav button').forEach((e) => { if (box(e.lastElementChild).bottom > box(e).bottom - 4 || box(e.firstElementChild).top < box(e).top + 3) out.push(`cut off: ${e.id}`); });
      if (box(document.getElementById('performSong')).bottom > card.bottom + 1 || box(document.getElementById('performKey')).top < card.top - 1) out.push('song name cut off');
      return out;
    });
    assert.deepEqual(bad, []);
  });
}

for (const width of [320, 344, 390, 755]) {
  test(`the Perform button fits in the header at ${width} px`, async (t) => {
    const page = await open(t, { width });
    const box = await page.locator('#performBtn').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.height >= 34);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width >= 344) assert.ok(await page.evaluate(() => document.querySelector('header').offsetHeight) < 60, 'one row');
  });
}
