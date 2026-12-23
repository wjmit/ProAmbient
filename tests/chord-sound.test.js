// Checks that the Chord Sound menus on the Drone and Chords tabs act as one control.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { HOME, answer } = require('./site');

const MENUS = ['chordVoiceSelect', 'chordVoiceSelectPads'];
let browser;
test.before(async () => { browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }); });
test.after(() => browser.close());

async function open(t, width = 390) {
  const context = await browser.newContext({ viewport: { width, height: 844 } });
  t.after(() => context.close());
  const page = await context.newPage();
  await context.route(/^https?:/, (r) => answer(r));
  await page.addInitScript(() => {
    // Note every oscillator that starts, so a change of sound can be seen.
    window.started = [];
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...a) {
      window.started.push(`${this.type} ${this.frequency.value.toFixed(1)}`);
      return start.apply(this, a);
    };
  });
  await page.goto(HOME);
  await page.click('#tabChordsBtn');
  return page;
}
const values = (page) => page.evaluate((ids) => ids.map((id) => document.getElementById(id).value), MENUS);

// Holds the first chord, picks a sound, and returns the oscillators that change started.
async function changeWhileHeld(page, id, sound) {
  await page.evaluate(() => { window.started = []; });
  await page.evaluate(([menu, value]) => {
    const el = document.getElementById(menu);
    el.value = value;
    el.dispatchEvent(new Event('change'));
  }, [id, sound]);
  return page.evaluate(() => window.started.slice().sort());
}

test('both menus offer the same sounds', async (t) => {
  const page = await open(t);
  const [drone, chords] = await page.evaluate((ids) => ids.map((id) => [...document.getElementById(id).options].map((o) => `${o.value} ${o.text}`)), MENUS);
  assert.equal(drone.length, 11);
  assert.deepEqual(chords, drone);
});

test('either menu changes the other, and the choice is remembered', async (t) => {
  const page = await open(t);
  await page.selectOption('#chordVoiceSelectPads', 'organ');
  assert.deepEqual(await values(page), ['organ', 'organ']);
  await page.reload();
  assert.deepEqual(await values(page), ['organ', 'organ']);
  await page.selectOption('#chordVoiceSelect', 'choir');
  assert.deepEqual(await values(page), ['choir', 'choir']);
});

test('a held chord switches to the new sound from either menu', async (t) => {
  const page = await open(t);
  await page.click('#padGrid button');
  const fromChords = await changeWhileHeld(page, 'chordVoiceSelectPads', 'organ');
  const warm = await changeWhileHeld(page, 'chordVoiceSelect', 'warm');
  const fromDrone = await changeWhileHeld(page, 'chordVoiceSelect', 'organ');
  assert.ok(fromChords.length > 0, 'the chord is replayed');
  assert.deepEqual(fromChords, fromDrone);
  assert.notDeepEqual(fromChords, warm);
});

test('changing the sound with no chord held plays nothing', async (t) => {
  const page = await open(t);
  assert.deepEqual(await changeWhileHeld(page, 'chordVoiceSelectPads', 'organ'), []);
});

for (const width of [320, 390, 755]) {
  test(`the Chords tab fits at ${width} px`, async (t) => {
    const page = await open(t, width);
    assert.ok(await page.isVisible('#chordVoiceSelectPads'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  });
}

test('loading a song shows its chord sound in both menus', async (t) => {
  const page = await open(t);
  await page.selectOption('#chordVoiceSelectPads', 'organ');
  await page.evaluate(() => {
    document.getElementById('songTitleInput').value = 'Organ Song';
    document.getElementById('addSongBtn').click();
  });
  await page.selectOption('#chordVoiceSelectPads', 'choir');
  await page.click('#tabStageBtn');
  await page.getByText('Organ Song', { exact: true }).last().click();
  assert.deepEqual(await values(page), ['organ', 'organ']);
});
