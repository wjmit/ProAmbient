// Checks the Chord Sound menu beside the chord fader.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { HOME, answer } = require('./site');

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
  return page;
}
const value = (page) => page.inputValue('#chordVoiceSelect');

// Holds the first chord, picks a sound, and returns the oscillators that change started.
async function changeWhileHeld(page, sound) {
  await page.evaluate(() => { window.started = []; });
  await page.evaluate((sound) => {
    const el = document.getElementById('chordVoiceSelect');
    el.value = sound;
    el.dispatchEvent(new Event('change'));
  }, sound);
  return page.evaluate(() => window.started.slice().sort());
}

test('it offers the same sounds as the Drone Sound menu', async (t) => {
  const page = await open(t);
  const [drone, chords] = await page.evaluate(() => ['droneVoiceSelect', 'chordVoiceSelect'].map((id) => [...document.getElementById(id).options].map((o) => `${o.value} ${o.text}`)));
  assert.equal(drone.length, 11);
  assert.deepEqual(chords, drone);
});

test('the choice is remembered', async (t) => {
  const page = await open(t);
  await page.selectOption('#chordVoiceSelect', 'organ');
  await page.reload();
  assert.equal(await value(page), 'organ');
});

test('a held chord switches to the new sound', async (t) => {
  const page = await open(t);
  await page.click('#padGrid button');
  const organ = await changeWhileHeld(page, 'organ');
  const warm = await changeWhileHeld(page, 'warm');
  assert.ok(organ.length > 0, 'the chord is replayed');
  assert.notDeepEqual(organ, warm);
});

test('changing the sound with no chord held plays nothing', async (t) => {
  const page = await open(t);
  assert.deepEqual(await changeWhileHeld(page, 'organ'), []);
});

test('loading a song shows its chord sound', async (t) => {
  const page = await open(t);
  await page.selectOption('#chordVoiceSelect', 'organ');
  await page.evaluate(() => {
    document.getElementById('songTitleInput').value = 'Organ Song';
    document.getElementById('addSongBtn').click();
  });
  await page.selectOption('#chordVoiceSelect', 'choir');
  await page.click('#tabSongsBtn');
  await page.locator('#setlistItems').getByText('Organ Song', { exact: true }).click();
  assert.equal(await value(page), 'organ');
});
