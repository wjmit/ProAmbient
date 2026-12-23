// Checks the notes that really sound against the chord names on the pads.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const PAGE = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const NATURAL = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const pc = (name) => (NATURAL[name[0]] + (name.match(/#/g) || []).length - (name.slice(1).match(/b/g) || []).length + 12) % 12;

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(() => browser.close());

async function open(t, saved = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.route(/^https?:/, (r) => r.fulfill({
    contentType: 'text/javascript',
    body: r.request().url().includes('tailwind') ? 'window.tailwind = {};' : '',
  }));
  await page.addInitScript((state) => {
    localStorage.setItem('pro_live_pad_v1', JSON.stringify(state));
    // Keep every oscillator, its note, and whether it was told to stop.
    window.oscs = [];
    const make = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      const o = make.call(this);
      const stop = o.stop;
      o.stop = function (at) { o.stopping = true; return stop.call(this, at); };
      // Notes are set with setValueAtTime; reading frequency.value back lags by a moment.
      const set = o.frequency.setValueAtTime;
      o.frequency.setValueAtTime = function (hz, at) { o.hz = hz; return set.call(this, hz, at); };
      window.oscs.push(o);
      return o;
    };
    // MIDI notes now sounding. The modulation oscillators never get a note.
    window.sounding = () => [...new Set(window.oscs
      .filter((o) => !o.stopping && o.hz)
      .map((o) => 69 + 12 * Math.log2(o.hz / 440)))].sort((a, b) => a - b);
    window.tapPad = (i) => document.querySelectorAll('#padGrid button')[i]
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    window.pick = (id, value) => {
      const el = document.getElementById(id);
      el.value = value;
      el.dispatchEvent(new Event('change'));
    };
    window.padNames = () => [...document.querySelectorAll('#padGrid button span:last-child')].map((s) => s.textContent);
  }, { chordVoice: 'gentle', droneVoice: 'gentle', ...saved });
  await page.goto(PAGE);
  return page;
}

const pcs = (midis) => [...new Set(midis.map((m) => ((Math.round(m) % 12) + 12) % 12))].sort((a, b) => a - b);
const setOf = (...names) => names.map(pc).sort((a, b) => a - b);

test('all notes sit exactly on equal temperament at A4 = 440 Hz', async (t) => {
  const page = await open(t);
  const notes = await page.evaluate(() => {
    const out = [];
    document.getElementById('fadeToggleBtn').click();
    for (let k = 0; k < 12; k++) {
      document.querySelectorAll('#keyButtons button')[k].click();
      out.push(window.sounding());
    }
    return out;
  });
  notes.forEach((midis, k) => {
    assert.deepEqual(pcs(midis), [k, (k + 7) % 12].sort((a, b) => a - b), `drone in ${KEYS[k]}`);
    midis.forEach((m) => assert.ok(Math.abs(m - Math.round(m)) * 100 < 0.01, `${m} is off pitch`));
  });
});

test('pitch drift stays within about 3 cents at the default modulation', async (t) => {
  const page = await open(t);
  const cents = await page.evaluate(async () => {
    const connect = AudioNode.prototype.connect;
    let drift;
    AudioNode.prototype.connect = function (to, ...rest) {
      if (to instanceof AudioParam && window.oscs.some((o) => o.detune === to)) drift = this;
      return connect.call(this, to, ...rest);
    };
    document.getElementById('fadeToggleBtn').click();
    const initial = drift.gain.value * 2; // two modulation oscillators add together
    const slider = document.getElementById('modSlider');
    slider.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 1000));
    return { initial, afterSlider: drift.gain.value * 2 };
  });
  for (const c of Object.values(cents)) assert.ok(c > 2.5 && c < 3.5, `drifts by ${c.toFixed(1)} cents`);
});

test('slash chords play the chord and bass note they name', async (t) => {
  const page = await open(t);
  const play = (voicing, i) => page.evaluate(([v, n]) => {
    window.pick('voicingSelect', v);
    document.getElementById('stopAllBtn').click();
    window.tapPad(n);
    return { name: window.padNames()[n], midis: window.sounding() };
  }, [voicing, i]);

  let c = await play('lush9', 6);
  assert.equal(c.name, 'C/E');
  assert.deepEqual(pcs(c.midis), setOf('C', 'E', 'G'));
  assert.equal(Math.round(c.midis[0]) % 12, pc('E'));

  c = await play('worship', 6);
  assert.equal(c.name, 'Cadd9/E');
  assert.deepEqual(pcs(c.midis), setOf('C', 'D', 'E', 'G'));
  assert.equal(Math.round(c.midis[0]) % 12, pc('E'));

  c = await play('worship', 7);
  assert.equal(c.name, 'G/B');
  assert.deepEqual(pcs(c.midis), setOf('G', 'B', 'D'));
  assert.equal(Math.round(c.midis[0]) % 12, pc('B'));
});

test('sets meant to stay in the key do so, in all 24 keys', async (t) => {
  const page = await open(t);
  const all = await page.evaluate(() => {
    const out = [];
    for (const scale of ['major', 'minor']) {
      window.pick('scaleSelect', scale);
      for (let k = 0; k < 12; k++) {
        document.querySelectorAll('#keyButtons button')[k].click();
        for (const v of ['lush9', 'worship', 'lofi7', 'open', 'power', 'triads']) {
          window.pick('voicingSelect', v);
          for (let i = 0; i < 8; i++) {
            document.getElementById('stopAllBtn').click();
            window.oscs.length = 0;
            window.tapPad(i);
            out.push({ scale, k, v, i, name: window.padNames()[i], midis: window.sounding() });
          }
        }
      }
    }
    return out;
  });
  assert.equal(all.length, 2 * 12 * 6 * 8);
  for (const c of all) {
    const steps = c.scale === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10];
    const inKey = steps.map((s) => (s + c.k) % 12);
    const where = `${KEYS[c.k]} ${c.scale}, ${c.v}, pad ${c.i + 1} (${c.name})`;
    assert.ok(pcs(c.midis).every((p) => inKey.includes(p)), `${where} leaves the key`);
    const root = c.name.match(/^[A-G](#|b)?/)[0];
    assert.ok(pcs(c.midis).includes(pc(root)), `${where} does not contain its root`);
  }
});

test('chord names use one letter per scale step', async (t) => {
  const page = await open(t);
  const names = (scale, k) => page.evaluate(([s, n]) => {
    window.pick('voicingSelect', 'triads');
    window.pick('scaleSelect', s);
    document.querySelectorAll('#keyButtons button')[n].click();
    return window.padNames().slice(0, 7);
  }, [scale, k]);
  assert.deepEqual(await names('major', KEYS.indexOf('E')), ['E', 'F#m', 'G#m', 'A', 'B', 'C#m', 'D#dim']);
  assert.deepEqual(await names('major', KEYS.indexOf('Ab')), ['Ab', 'Bbm', 'Cm', 'Db', 'Eb', 'Fm', 'Gdim']);
  assert.deepEqual(await names('minor', KEYS.indexOf('F')), ['Fm', 'Gdim', 'Ab', 'Bbm', 'Cm', 'Db', 'Eb']);
});

test('names match the notes for sus, open, half-diminished and power pads', async (t) => {
  const page = await open(t);
  const name = (scale, v, i) => page.evaluate(([s, a, n]) => {
    window.pick('scaleSelect', s);
    window.pick('voicingSelect', a);
    return window.padNames()[n];
  }, [scale, v, i]);
  assert.equal(await name('major', 'lush9', 4), 'G7sus4');
  assert.equal(await name('major', 'open', 0), 'C');
  assert.equal(await name('major', 'power', 6), 'Bdim5');
  assert.equal(await name('minor', 'worship', 1), 'Dm7♭5');
});

test('a held chord follows a change of key, scale or chord set', async (t) => {
  const page = await open(t);
  const got = await page.evaluate(() => {
    window.pick('voicingSelect', 'triads');
    window.tapPad(0);
    const steps = [];
    document.querySelectorAll('#keyButtons button')[2].click();
    steps.push(window.sounding());
    window.pick('scaleSelect', 'minor');
    steps.push(window.sounding());
    window.pick('voicingSelect', 'power');
    steps.push(window.sounding());
    return { steps, droneLabel: document.getElementById('fadeBtnLabel').textContent };
  });
  assert.deepEqual(pcs(got.steps[0]), setOf('D', 'F#', 'A'));
  assert.deepEqual(pcs(got.steps[1]), setOf('D', 'F', 'A'));
  assert.deepEqual(pcs(got.steps[2]), setOf('D', 'A'));
  assert.equal(got.droneLabel, 'Drone In', 'the drone was never started');
});

test('changing chord octave while locked does not strand the chord', async (t) => {
  const page = await open(t);
  const left = await page.evaluate(() => {
    window.tapPad(0);
    document.getElementById('stageLockBtn').click();
    document.querySelector('.chord-oct-btn[data-oct="1"]').click();
    document.getElementById('chordFadeBtn').click();
    return window.sounding();
  });
  assert.deepEqual(left, []);
});

test('drone and chord together, at full volume, do not clip', async (t) => {
  for (const voice of ['warm', 'gentle', 'velvet', 'choir', 'organ']) {
    const page = await open(t, { droneVoice: voice, chordVoice: voice, chordVol: 1 });
    const peak = await page.evaluate(async () => {
      let offline;
      window.AudioContext = function () {
        offline = new OfflineAudioContext(2, 48000 * 8, 48000);
        offline.resume = () => Promise.resolve();
        return offline;
      };
      const vol = document.getElementById('masterVolSlider');
      vol.value = vol.max;
      vol.dispatchEvent(new Event('input'));
      document.getElementById('fadeToggleBtn').click();
      document.getElementById('chordFadeBtn').click();
      const buf = await offline.startRendering();
      let max = 0;
      for (let ch = 0; ch < 2; ch++) for (const s of buf.getChannelData(ch)) max = Math.max(max, Math.abs(s));
      return max;
    });
    assert.ok(peak > 0.3 && peak < 1, `${voice} peaks at ${peak.toFixed(2)}`);
  }
});
