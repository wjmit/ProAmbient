// Checks that Presence and Smooth change the tone clearly, without big changes in volume.
// The real page is rendered faster than real time, then measured.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { HOME, answer } = require('./site');

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(() => browser.close());

const START = { drone: 0.55, chord: 0.5 };

// `at` is where each box is touched: [Presence 0..1, Smooth 0..1]. Returns loudness and brightness in dB.
async function render(play, { voice = 'warm', drone, chord, saved = {} } = {}) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await context.route(/^https?:/, (r) => answer(r));
    await page.addInitScript((state) => {
      let seed = 7;
      Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647; // the same reverb each time
      localStorage.setItem('pro_live_pad_v1', JSON.stringify(state));
      window.AudioContext = function () {
        window.offline = new OfflineAudioContext(2, 44100 * 8, 44100);
        window.offline.resume = async () => {};
        return window.offline;
      };
    }, { droneVoice: voice, chordVoice: voice, ...saved });
    await page.goto(HOME);
    return await page.evaluate(async ({ play: what, touches }) => {
      const fire = (el, type, x = 0, y = 0) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: y }));
      Element.prototype.setPointerCapture = () => {};
      if (what === 'drone') document.getElementById('fadeToggleBtn').click();
      else fire(document.querySelector('#padGrid button'), 'pointerdown');
      for (const [id, at] of Object.entries(touches)) {
        if (!at) continue;
        const el = document.getElementById(id);
        const r = el.getBoundingClientRect();
        const [x, y] = [r.left + at[0] * r.width, r.bottom - at[1] * r.height];
        fire(el, 'pointerdown', x, y);
        fire(el, 'pointerup', x, y);
      }
      await new Promise((ok) => setTimeout(ok, 1500)); // recordings load
      const out = await window.offline.startRendering();
      const measure = async (cut) => {
        const o = new OfflineAudioContext(2, out.length, 44100);
        const src = o.createBufferSource();
        src.buffer = out;
        let last = src;
        for (let i = 0; i < 2; i++) {
          const f = o.createBiquadFilter();
          f.type = 'highpass';
          f.frequency.value = cut;
          last.connect(f);
          last = f;
        }
        last.connect(o.destination);
        src.start();
        const d = (await o.startRendering()).getChannelData(0).subarray(44100 * 4);
        return 10 * Math.log10(d.reduce((a, x) => a + x * x, 0) / d.length + 1e-12);
      };
      const loud = await measure(60);
      const peak = Math.max(...[0, 1].map((c) => out.getChannelData(c).reduce((a, x) => Math.max(a, Math.abs(x)), 0)));
      return { loud, bright: (await measure(700)) - loud, peak };
    }, { play, touches: { droneCharPad: drone, chordCharPad: chord } });
  } finally {
    await context.close();
  }
}

for (const side of ['drone', 'chord']) {
  for (const voice of ['warm', 'strings']) {
    test(`${side}, ${voice}: Presence and Smooth each change the tone clearly, at a steady volume`, async () => {
      const s = START[side];
      const touch = (at) => render(side, { voice, [side]: at });
      const [start, bright, dark, raw, smooth] = await Promise.all([touch(null), touch([1, s]), touch([0, s]), touch([0.5, 0]), touch([0.5, 1])]);
      const presence = bright.bright - dark.bright;
      const smoothness = raw.bright - smooth.bright;
      assert.ok(presence > 7, `Presence moves the highs by ${presence.toFixed(1)} dB`);
      assert.ok(smoothness > 6, `Smooth moves the highs by ${smoothness.toFixed(1)} dB`);
      for (const [name, r] of Object.entries({ bright, dark, raw, smooth })) {
        assert.ok(Math.abs(r.loud - start.loud) < 3.5, `${name} changes the volume by ${(r.loud - start.loud).toFixed(1)} dB`);
        assert.ok(r.peak < 1, `${name} peaks at ${r.peak.toFixed(2)}`);
      }
    });
  }
}

test('Smooth on the drone does not change how loud the chords are', async () => {
  const [raw, smooth] = await Promise.all([render('chord', { drone: [0.5, 0] }), render('chord', { drone: [0.5, 1] })]);
  assert.ok(Math.abs(raw.loud - smooth.loud) < 1.5, `chords move by ${(raw.loud - smooth.loud).toFixed(1)} dB`);
});

test('both at their brightest with every volume full does not clip', async () => {
  const saved = { masterVol: 1, chordVol: 1 };
  const [drone, chord] = await Promise.all(['drone', 'chord'].map((side) => render(side, { voice: 'strings', saved, [side]: [1, 0] })));
  assert.ok(drone.peak < 1 && chord.peak < 1, `peaks ${drone.peak.toFixed(2)} and ${chord.peak.toFixed(2)}`);
});
