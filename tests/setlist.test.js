// Checks what a song saves and recalls, the crossfade between songs, and that older setlists still work.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { HOME, answer } = require('./site');

const KEY = 'pro_live_pad_v1';
const OLD = [
  { title: 'Old One', rootIdx: 7, scale: 'major', toneFreq: 1100 },
  { title: 'Old <b>Two</b>', rootIdx: 0, scale: 'minor', toneFreq: 850 },
];

let browser;
test.before(async () => { browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }); });
test.after(() => browser.close());

async function open(t, { saved, width = 390 } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 844 } });
  t.after(() => context.close());
  await context.route(/^https?:/, (r) => answer(r));
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  t.after(() => assert.deepEqual(page.errors, []));
  await page.addInitScript(([key, state]) => {
    if (state && !sessionStorage.seeded) {
      localStorage.setItem(key, JSON.stringify(state));
      sessionStorage.seeded = '1';
    }
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (to, ...rest) {
      if (to === this.context.destination) {
        window.meter = this.context.createAnalyser();
        window.meter.fftSize = 16384;
        connect.call(this, window.meter);
      }
      return connect.call(this, to, ...rest);
    };
    window.oscs = [];
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      const o = create.call(this);
      o.endAt = Infinity;
      const stop = o.stop.bind(o);
      o.stop = (at = this.currentTime) => { o.endAt = at; stop(at); };
      o.born = this.currentTime;
      window.oscs.push(o);
      return o;
    };
    window.level = () => {
      const d = new Float32Array(window.meter.fftSize);
      window.meter.getFloatTimeDomainData(d);
      const mean = d.reduce((a, x) => a + x, 0) / d.length;
      return 20 * Math.log10(Math.max(1e-6, Math.sqrt(d.reduce((a, x) => a + (x - mean) ** 2, 0) / d.length)));
    };
    const $ = (id) => document.getElementById(id);
    window.tap = (id) => $(id).click();
    window.set = (id, value) => {
      $(id).value = value;
      $(id).dispatchEvent(new Event($(id).tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    };
    window.text = (id) => $(id).textContent.trim().replace(/\s+/g, ' ');
    window.rows = () => [...$('setlistItems').children].map((r) => r.textContent.trim().replace(/\s+/g, ' '));
    window.songs = () => JSON.parse(localStorage.getItem(key)).setlist;
    // Every sound control as the user sees it.
    window.controls = () => ({
      ...Object.fromEntries(['droneVoiceSelect', 'chordVoiceSelect', 'scaleSelect', 'voicingSelect', 'textureSelect', 'masterVolSlider',
        'chordVolSlider', 'lowCutSlider', 'highCutSlider', 'shimmerSlider', 'reverbSlider', 'modSlider', 'modRateSlider', 'texVolSlider']
        .map((id) => [id, $(id).value])),
      ...Object.fromEntries(['masterVolVal', 'chordVolVal', 'lowCutVal', 'highCutVal', 'shimmerVal', 'reverbVal', 'modVal', 'modRateVal', 'texVolVal',
        'droneXyReadout', 'droneEnvReadout', 'droneCharReadout', 'chordXyReadout', 'chordEnvReadout', 'chordCharReadout', 'liveKeyBadge']
        .map((id) => [id, window.text(id)])),
      eq: [...document.querySelectorAll('#droneEqGrid input, #chordEqGrid input')].map((i) => i.value).join(),
      octaves: [...document.querySelectorAll('.drone-oct-btn, .chord-oct-btn')].map((b) => +b.className.includes('bg-emerald-500')).join(''),
      layers: [...document.querySelectorAll('.layer-btn')].map((b) => +b.className.includes('emerald')).join(''),
    });
    window.save = (title) => { $('songTitleInput').value = title; window.tap('addSongBtn'); };
    window.load = (i) => document.querySelectorAll('.song-load')[i].click();
  }, [KEY, saved]);
  await page.goto(HOME);
  return page;
}

// Changes every sound control away from its starting value.
const changeEverything = async (page) => {
  await page.evaluate(() => {
    document.querySelectorAll('#keyButtons button')[4].click();
    const v = { droneVoiceSelect: 'choir', chordVoiceSelect: 'organ', scaleSelect: 'minor', voicingSelect: 'open', textureSelect: 'ocean',
      masterVolSlider: '0.4', chordVolSlider: '0.33', lowCutSlider: '200', highCutSlider: '500', shimmerSlider: '0.6', reverbSlider: '0.2',
      modSlider: '0.7', modRateSlider: '0.9', texVolSlider: '0.5' };
    for (const [id, value] of Object.entries(v)) window.set(id, value);
    document.querySelectorAll('#droneEqGrid input, #chordEqGrid input').forEach((el, i) => {
      el.value = String(i - 4.5);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    document.querySelector('.drone-oct-btn[data-oct="1"]').click();
    document.querySelector('.chord-oct-btn[data-oct="-1"]').click();
    document.querySelector('.layer-btn[data-layer="fifth"]').click();
  });
  for (const id of ['droneXyPad', 'droneEnvPad', 'droneCharPad', 'chordXyPad', 'chordEnvPad', 'chordCharPad']) {
    await page.locator(`#${id}`).click({ position: { x: 30, y: 30 } });
  }
};

test('a song brings back every sound control, also after closing the app', async (t) => {
  const page = await open(t);
  await page.evaluate(() => window.save('Plain'));
  const plain = await page.evaluate(() => window.controls());
  await changeEverything(page);
  const changed = await page.evaluate(() => { window.save('Changed'); return window.controls(); });
  for (const k of Object.keys(plain)) assert.notEqual(changed[k], plain[k], `the test did not change ${k}`);
  const n = await page.evaluate(() => window.songs().length);
  const recall = (i) => page.evaluate((k) => { window.load(k); return window.controls(); }, i);
  assert.deepEqual(await recall(n - 2), plain);
  assert.deepEqual(await recall(n - 1), changed);
  await page.reload();
  assert.deepEqual(await recall(n - 2), plain);
  assert.deepEqual(await recall(n - 1), changed);
});

test('Overall Volume stays where it is when the song changes', async (t) => {
  const page = await open(t);
  assert.equal(await page.evaluate(() => {
    window.save('A');
    window.set('overallVolSlider', '0.6');
    window.tap('nextSongBtn');
    return window.text('overallVolVal');
  }), '60%');
});

test('older songs keep working, leave other settings alone, and are not rewritten', async (t) => {
  const page = await open(t, { saved: { setlist: OLD } });
  const r = await page.evaluate(() => {
    window.set('droneVoiceSelect', 'organ');
    window.set('reverbSlider', '0.3');
    window.load(0);
    return { rows: window.rows(), c: window.controls(), songs: window.songs(), bold: document.querySelectorAll('#setlistItems b').length };
  });
  assert.match(r.rows[1], /Minor • Key and tone only/);
  assert.match(r.rows[0], /Save Settings/);
  assert.deepEqual([r.c.liveKeyBadge, r.c.droneVoiceSelect, r.c.reverbVal], ['G', 'organ', '30%']);
  assert.match(r.c.droneXyReadout, /^1\.10 kHz/);
  assert.deepEqual(r.songs, OLD);
  assert.equal(r.bold, 0, 'a title is shown as plain text');
  const after = await page.evaluate(() => {
    document.querySelector('.song-save').click();
    window.set('reverbSlider', '0.9');
    window.load(0);
    return { rows: window.rows(), reverb: window.text('reverbVal'), song: window.songs()[0] };
  });
  assert.match(after.rows[0], /Major • Deep Organ • Ambient \/ Worship$/);
  assert.equal(after.reverb, '30%');
  // The original fields stay, so an older copy of the app can still read the song.
  assert.deepEqual({ ...after.song, ...OLD[0] }, after.song);
});

test('changes are kept only with Save Settings', async (t) => {
  const page = await open(t);
  const has = () => page.evaluate(() => /Changed since you saved it/.test(window.rows().join()));
  await page.evaluate(() => window.save('Mine'));
  const n = await page.evaluate(() => window.songs().length);
  assert.equal(await has(), false);
  await page.evaluate(() => window.set('shimmerSlider', '0.8'));
  assert.equal(await has(), true);
  await page.evaluate(() => window.set('shimmerSlider', '0.35'));
  assert.equal(await has(), false, 'back to the saved value');
  await page.evaluate(() => window.set('shimmerSlider', '0.8'));
  await page.evaluate((i) => window.load(i), n - 1);
  assert.equal(await page.evaluate(() => window.text('shimmerVal')), '35%', 'unsaved change is dropped');
  await page.evaluate(() => { window.set('shimmerSlider', '0.8'); document.querySelector('.song-save').click(); });
  assert.equal(await has(), false);
  await page.evaluate((i) => { window.set('shimmerSlider', '0.1'); window.load(i); }, n - 1);
  assert.equal(await page.evaluate(() => window.text('shimmerVal')), '80%');
});

test('stopping a song does not count as changing its texture', async (t) => {
  const page = await open(t);
  const r = await page.evaluate(() => {
    window.set('textureSelect', 'rain');
    window.save('Rainy');
    window.tap('stopAllBtn');
    const dirty = !!document.querySelector('.song-save');
    window.set('shimmerSlider', '0.8');
    document.querySelector('.song-save').click();
    return { dirty, tex: window.songs().at(-1).sound.texMode };
  });
  assert.deepEqual(r, { dirty: false, tex: 'rain' });
});

test('the song bar names the previous, current and next songs with their keys, and works while locked and from any tab', async (t) => {
  const songs = [...OLD, { title: 'Third', rootIdx: 2, scale: 'major', toneFreq: 1000 }];
  const page = await open(t, { saved: { setlist: songs, crossfadeSec: 2 } });
  const bar = () => page.evaluate(() => ['prevSongBtn', 'currentSong', 'nextSongBtn'].map(window.text).join(' | '));
  const [one, two] = ['Old One', 'Old <b>Two</b>'];
  assert.equal(await bar(), `Back D Third | Stopped C No song | G Next ${one}`);
  await page.click('#tabEqBtn');
  await page.click('#stageLockBtn');
  await page.click('#nextSongBtn');
  await page.click('#fadeToggleBtn');
  assert.equal(await bar(), `Back D Third | Playing G ${one} | Cm Next ${two}`);
  await page.click('#nextSongBtn');
  assert.equal(await bar(), `Back G ${one} | Changing Cm ${two} | D Next Third`);
  await page.waitForTimeout(2300);
  assert.equal(await bar(), `Back G ${one} | Playing Cm ${two} | D Next Third`);
  await page.click('#currentSong'); // display only
  assert.equal(await bar(), `Back G ${one} | Playing Cm ${two} | D Next Third`);
  await page.evaluate(() => { document.querySelectorAll('#keyButtons button')[9].click(); window.set('scaleSelect', 'major'); });
  assert.equal(await bar(), `Back G ${one} | Playing A ${two} | D Next Third`, 'shows the key sounding now');
  await page.click('#prevSongBtn');
  assert.equal(await bar(), `Back D Third | Changing G ${one} | Cm Next ${two}`);
  await page.click('#prevSongBtn'); // wraps around to the last song
  assert.equal(await bar(), `Back Cm ${two} | Changing D Third | G Next ${one}`);
  await page.click('#stopAllBtn');
  assert.equal(await bar(), `Back Cm ${two} | Stopped D Third | G Next ${one}`);
  await page.evaluate(() => { while (document.querySelector('.song-del')) document.querySelector('.song-del').click(); });
  assert.equal(await page.locator('#songBar').isVisible(), false);
});

test('choosing a song never starts sound that was not started', async (t) => {
  const songs = [{ ...OLD[0], sound: { texMode: 'vinyl', texVol: 0.8 } }, OLD[1]];
  const page = await open(t, { saved: { setlist: songs, crossfadeSec: 2 } });
  const state = () => page.evaluate(() => [window.text('currentSongState'), window.text('liveKeyBadge'), window.text('fadeBtnLabel')]);
  const quiet = async (what) => {
    await page.waitForTimeout(600);
    assert.ok(await page.evaluate(() => !window.meter || window.level() < -70), what);
  };
  await page.click('#nextSongBtn');
  assert.deepEqual(await state(), ['Stopped', 'G', 'Drone In']);
  assert.equal(await page.evaluate(() => document.getElementById('textureSelect').value), 'vinyl');
  await quiet('Next');
  await page.click('#prevSongBtn');
  assert.deepEqual(await state(), ['Stopped', 'C', 'Drone In']);
  await page.evaluate(() => window.load(0));
  assert.deepEqual(await state(), ['Stopped', 'G', 'Drone In']);
  await quiet('Back and the list');

  // Starting the drone plays the loaded song, and then Next carries on playing.
  await page.click('#fadeToggleBtn');
  assert.deepEqual(await state(), ['Playing', 'G', 'Drone Out']);
  await page.waitForTimeout(1500);
  assert.ok(await page.evaluate(() => window.level()) > -60);
  await page.click('#nextSongBtn');
  assert.deepEqual(await state(), ['Changing', 'C', 'Drone Out']);

  // Stopped again: still silent.
  await page.click('#stopAllBtn');
  await page.waitForTimeout(800);
  await page.click('#nextSongBtn');
  assert.deepEqual(await state(), ['Stopped', 'G', 'Drone In']);
  await quiet('after Stop All');

  // With only a chord held, the new song's chord takes over and the drone stays off.
  await page.evaluate(() => window.tap('chordFadeBtn'));
  await page.waitForTimeout(300);
  await page.click('#nextSongBtn');
  assert.deepEqual(await state(), ['Changing', 'C', 'Drone In']);
  assert.equal(await page.evaluate(() => window.text('chordFadeLabel')), 'Chord Out');
});

test('a song\'s texture waits for the drone, then plays', async (t) => {
  const songs = [{ ...OLD[0], sound: { texMode: 'vinyl', texVol: 1, masterVol: 0 } }];
  const page = await open(t, { saved: { setlist: songs } });
  await page.click('#nextSongBtn');
  await page.click('#fadeToggleBtn');
  await page.waitForTimeout(2000);
  assert.ok(await page.evaluate(() => window.level()) > -60, 'texture is heard with the drone volume at 0');
});

test('drone volume starts at 25% and chords at 40%, but a saved chord volume is kept', async (t) => {
  const vols = (page) => page.evaluate(() => ['masterVolVal', 'masterVolSlider', 'chordVolVal', 'chordVolSlider'].map((id) => window.text(id) || document.getElementById(id).value));
  assert.deepEqual(await vols(await open(t)), ['25%', '0.25', '40%', '0.4']);
  assert.deepEqual(await vols(await open(t, { saved: { chordVol: 0.8 } })), ['25%', '0.25', '80%', '0.8']);
});

test('the crossfade overlaps both songs with no dip, carries a held chord on, and ends on time', async (t) => {
  const sound = { droneVoice: 'organ', chordVoice: 'gentle', modAmt: 0, droneAttack: 0.05 };
  const page = await open(t, { saved: { setlist: OLD.map((s) => ({ ...s, toneFreq: 1500, sound })), crossfadeSec: 4 } });
  await page.evaluate(() => { window.load(0); window.tap('fadeToggleBtn'); });
  await page.waitForTimeout(3500);
  const steady = await page.evaluate(() => window.level());
  await page.evaluate(() => window.tap('chordFadeBtn'));
  await page.waitForTimeout(500);
  const ends = await page.evaluate(() => {
    const before = window.oscs.filter((o) => o.endAt === Infinity && o.born > 0.2);
    window.tap('nextSongBtn');
    const now = window.meter.context.currentTime;
    return { fades: before.map((o) => o.endAt - now), chord: window.text('chordFadeLabel') };
  });
  assert.equal(ends.chord, 'Chord Out');
  assert.ok(ends.fades.length && ends.fades.every((s) => s > 3.9 && s < 4.3), `old notes end after ${ends.fades.map((s) => s.toFixed(1))}`);
  const levels = [];
  for (let i = 0; i < 9; i++) {
    await page.waitForTimeout(500);
    levels.push(await page.evaluate(() => window.level()));
  }
  assert.ok(Math.min(...levels) > steady - 5, `steady ${steady.toFixed(1)}, crossfade ${levels.map((l) => l.toFixed(1))}`);
});

test('pressing Next again during a crossfade cuts the oldest song, so no more than two overlap', async (t) => {
  const page = await open(t, { saved: { setlist: [...OLD, { ...OLD[0], title: 'Three' }], crossfadeSec: 8 } });
  await page.evaluate(() => { window.load(0); window.tap('fadeToggleBtn'); });
  await page.waitForTimeout(400); // the wobble oscillators, which never stop, are made in this time
  await page.evaluate(() => { window.tap('fadeToggleBtn'); window.tap('fadeToggleBtn'); window.tap('chordFadeBtn'); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.first = window.oscs.filter((o) => o.endAt === Infinity && o.born > 0.2); window.tap('nextSongBtn'); });
  await page.waitForTimeout(600);
  const left = await page.evaluate(() => {
    window.tap('nextSongBtn');
    const now = window.meter.context.currentTime;
    return window.first.map((o) => o.endAt - now);
  });
  assert.ok(left.length && Math.max(...left) < 0.4, `the first song runs ${Math.max(...left).toFixed(1)} s more`);
});

test('Stop All during a crossfade silences the old song too', async (t) => {
  const page = await open(t, { saved: { setlist: OLD, crossfadeSec: 12 } });
  const left = await page.evaluate(() => {
    window.set('textureSelect', 'rain');
    window.load(0);
    window.tap('fadeToggleBtn');
    window.load(1);
    window.tap('stopAllBtn');
    const now = window.meter.context.currentTime;
    return Math.max(...window.oscs.filter((o) => o.endAt !== Infinity).map((o) => o.endAt - now));
  });
  assert.ok(left < 1, `old notes run ${left.toFixed(1)} s more`);
});

test('crossfade time starts at 4 seconds and is remembered', async (t) => {
  const page = await open(t);
  const get = () => page.evaluate(() => document.getElementById('crossfadeSelect').value);
  assert.equal(await get(), '4');
  await page.evaluate(() => window.set('crossfadeSelect', '8'));
  await page.reload();
  assert.equal(await get(), '8');
});

test('long song names fit at 320, 390 and 755 px', async (t) => {
  const long = { ...OLD[0], title: 'A very long song name that goes on and on without stopping' };
  for (const width of [320, 390, 755]) {
    const page = await open(t, { width, saved: { setlist: [long, long] } });
    await page.evaluate(() => { window.load(0); window.set('voicingSelect', 'worship'); document.querySelector('.song-save').click(); window.set('shimmerSlider', '0.8'); });
    const r = await page.evaluate(() => {
      const over = [...document.querySelectorAll('#setlistItems button, #songBar > *, #crossfadeSelect')].filter((b) => b.getBoundingClientRect().right > innerWidth - 8);
      return [document.documentElement.scrollWidth, over.length];
    });
    assert.deepEqual(r, [width, 0], `${width} px`);
  }
});
