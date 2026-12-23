// Checks the overall fader, the timed fade-out and the version number by measuring the real output.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const pkg = require('../package.json');

const PAGE = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;

let browser;
test.before(async () => { browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }); });
test.after(() => browser.close());

async function open(t, { seed = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.route(/^https?:/, (r) => r.fulfill({
    contentType: 'text/javascript',
    body: r.request().url().includes('tailwind') ? 'window.tailwind = {};' : '',
  }));
  await page.addInitScript((seeded) => {
    if (seeded) {
      localStorage.setItem('pro_live_pad_v1', JSON.stringify({ droneVoice: 'organ', droneAttack: 0.05, modAmt: 0 }));
    }
    // Listen in on whatever reaches the speakers.
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (to, ...rest) {
      if (to === this.context.destination) {
        window.meter = this.context.createAnalyser();
        window.meter.fftSize = 32768;
        connect.call(this, window.meter);
      }
      return connect.call(this, to, ...rest);
    };
    window.level = () => {
      const d = new Float32Array(window.meter.fftSize);
      window.meter.getFloatTimeDomainData(d);
      const mean = d.reduce((a, x) => a + x, 0) / d.length; // a constant offset is not audible
      return 20 * Math.log10(Math.max(1e-6, Math.sqrt(d.reduce((a, x) => a + (x - mean) ** 2, 0) / d.length)));
    };
    window.tap = (id) => document.getElementById(id).click();
    window.set = (id, value, type) => {
      const el = document.getElementById(id);
      el.value = value;
      el.dispatchEvent(new Event(type));
    };
    window.text = (id) => document.getElementById(id).textContent.trim();
  }, seed);
  await page.goto(PAGE);
  return page;
}
const level = (page) => page.evaluate(() => window.level());
const tap = (page, id) => page.evaluate((i) => window.tap(i), id);
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) < tol, `${what}: ${a.toFixed(1)} dB, expected about ${b.toFixed(1)} dB`);

async function startDrone(page) {
  await tap(page, 'fadeToggleBtn');
  await page.waitForTimeout(4500); // let the reverb settle
}

test('version number is shown and matches package.json', async (t) => {
  const page = await open(t);
  assert.equal(await page.evaluate(() => window.text('appVersion')), `v${pkg.version.replace(/\.0$/, '')}`);
});

test('overall fader opens at 100% and scales drone, chords and textures together', async (t) => {
  const page = await open(t);
  assert.equal(await page.evaluate(() => window.text('overallVolVal')), '100%');
  await page.evaluate(() => {
    window.tap('chordFadeBtn');
    window.set('texVolSlider', '1', 'input');
    window.set('textureSelect', 'rain', 'change');
  });
  await startDrone(page);
  const full = await level(page);
  await page.evaluate(() => window.set('overallVolSlider', '0.25', 'input'));
  await page.waitForTimeout(1200);
  near(await level(page), full - 12, 2.5, 'at 25%');
  assert.deepEqual(await page.evaluate(() => [window.text('overallVolVal'), window.text('masterVolVal'), window.text('chordVolVal')]), ['25%', '75%', '80%']);
  await page.evaluate(() => window.set('overallVolSlider', '0', 'input'));
  await page.waitForTimeout(1500);
  assert.ok(await level(page) < -70, 'silent at 0%');
});

test('fade-out falls steadily, stops everything, then is ready for the next song', async (t) => {
  const page = await open(t);
  await page.evaluate(() => window.set('fadeOutSelect', '5', 'change'));
  await startDrone(page);
  const full = await level(page);
  await tap(page, 'fadeOutBtn');
  assert.match(await page.evaluate(() => window.text('fadeOutBtn')), /^Cancel Fade • [45] s$/);
  await page.waitForTimeout(2850);
  const middle = await level(page);
  assert.ok(middle < full - 6 && middle > full - 20, `halfway: ${middle.toFixed(1)} from ${full.toFixed(1)} dB`);
  await page.waitForFunction(() => window.text('fadeOutBtn') === 'Fade Out', null, { timeout: 4000 });
  assert.deepEqual(await page.evaluate(() => [window.text('fadeBtnLabel'), window.text('nowPlayingLabel'), window.text('overallVolVal')]), ['Drone In', 'SILENT', '100%']);
  await page.waitForTimeout(1000);
  assert.ok(await level(page) < -70, 'silent after the fade');
  await startDrone(page);
  near(await level(page), full, 2.5, 'next song');
});

test('cancelling a fade brings the sound back', async (t) => {
  const page = await open(t);
  await page.evaluate(() => window.set('fadeOutSelect', '5', 'change'));
  await startDrone(page);
  const full = await level(page);
  await tap(page, 'fadeOutBtn');
  await page.waitForTimeout(3000);
  await tap(page, 'fadeOutBtn');
  assert.equal(await page.evaluate(() => window.text('fadeOutBtn')), 'Fade Out');
  await page.waitForTimeout(4000); // past the time the fade would have ended
  near(await level(page), full, 2.5, 'after cancel');
  assert.equal(await page.evaluate(() => window.text('fadeBtnLabel')), 'Drone Out');
});

test('Stop All or loading a song during a fade ends the fade', async (t) => {
  for (const action of ['Stop All', 'load song']) {
    const page = await open(t);
    await page.evaluate(() => window.set('fadeOutSelect', '5', 'change'));
    // Load the same song before and during the fade, so the two levels can be compared.
    const loadSong = () => page.evaluate(() => document.querySelector('.song-load').click());
    await loadSong();
    await page.waitForTimeout(5000);
    const full = await level(page);
    await tap(page, 'fadeOutBtn');
    await page.waitForTimeout(3000);
    if (action === 'Stop All') await tap(page, 'stopAllBtn');
    else await loadSong();
    assert.equal(await page.evaluate(() => window.text('fadeOutBtn')), 'Fade Out', action);
    if (action === 'Stop All') {
      await page.waitForTimeout(1500);
      assert.ok(await level(page) < -70, 'Stop All is silent');
      await tap(page, 'fadeToggleBtn');
    }
    await page.waitForTimeout(5000);
    near(await level(page), full, 3, action);
    assert.equal(await page.evaluate(() => window.text('fadeBtnLabel')), 'Drone Out', action);
  }
});

test('the last song does not ring on when the next one starts after a stop', async (t) => {
  const page = await open(t);
  await startDrone(page);
  await tap(page, 'stopAllBtn');
  await page.waitForTimeout(900);
  // Start again with every drone layer off: anything heard is left over in the reverb.
  await page.evaluate(() => {
    document.querySelectorAll('.layer-btn').forEach((b) => { if (['sub', 'root', 'fifth'].includes(b.dataset.layer)) b.click(); });
    window.tap('fadeToggleBtn');
  });
  await page.waitForTimeout(900);
  const left = await level(page);
  assert.ok(left < -40, `old reverb at ${left.toFixed(1)} dB`);
});

test('fade time starts at 10 seconds and is remembered', async (t) => {
  // Reading storage this early, on a reload, sometimes finds it empty in Chromium's test mode.
  const page = await open(t, { seed: false });
  const get = () => page.evaluate(() => document.getElementById('fadeOutSelect').value);
  assert.equal(await get(), '10');
  await page.evaluate(() => window.set('fadeOutSelect', '20', 'change'));
  await page.reload();
  assert.equal(await get(), '20');
});

test('Fade Out is off when nothing plays, and stays usable when the pads are locked', async (t) => {
  const page = await open(t);
  const off = () => page.evaluate(() => document.getElementById('fadeOutBtn').disabled);
  assert.equal(await off(), true);
  await tap(page, 'fadeToggleBtn');
  assert.equal(await off(), false);
  await tap(page, 'stageLockBtn');
  assert.equal(await page.evaluate(() => ['overallVolSlider', 'fadeOutBtn', 'fadeOutSelect', 'stopAllBtn']
    .some((id) => document.getElementById('lockableArea').contains(document.getElementById(id)))), false);
  await tap(page, 'fadeToggleBtn');
  assert.equal(await off(), true);
});
