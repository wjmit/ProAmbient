// Runs the real app faster than real time, with taps at exact moments, and inspects every sample that comes out.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { HOME, answer } = require('./site.js');

const RATE = 48000;
let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(() => browser.close());

// steps: [seconds, what to do]. Timers on the page run on the audio clock too.
async function render(t, seconds, steps, saved = {}) {
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await context.route(/^https?:/, (route) => answer(route));
  await page.addInitScript(({ seconds, RATE, saved }) => {
    localStorage.setItem('pro_live_pad_v1', JSON.stringify(saved));
    let seed = 7;
    Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const realTimeout = window.setTimeout.bind(window);
    window.pause = (ms) => new Promise((done) => realTimeout(done, ms));
    window.AudioContext = function () {
      const ctx = new OfflineAudioContext(2, RATE * seconds, RATE);
      window.go = ctx.resume.bind(ctx);
      ctx.resume = async () => {};
      const waiting = new Map();
      let id = 1e6;
      window.setTimeout = (f, ms = 0) => { waiting.set(++id, { f, at: ctx.currentTime + ms / 1000 }); return id; };
      window.clearTimeout = (i) => waiting.delete(i);
      window.runTimers = () => waiting.forEach((w, i) => { if (w.at <= ctx.currentTime) { waiting.delete(i); w.f(); } });
      window.offline = ctx;
      return ctx;
    };
    window.pad = (i) => document.querySelectorAll('#padGrid button')[i].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    window.put = (id, value) => {
      const el = document.getElementById(id);
      el.value = value;
      el.dispatchEvent(new Event('input'));
      el.dispatchEvent(new Event('change'));
    };
  }, { seconds, RATE, saved });
  await page.goto(HOME);
  return page.evaluate(async ({ seconds, RATE, steps }) => {
    const run = (code) => new Function(code)();
    run(steps[0][1]);
    await window.pause(1500); // recordings load
    const later = steps.slice(1);
    const next = (at) => {
      if (at > seconds - 0.05) return;
      window.offline.suspend(at).then(async () => {
        window.runTimers();
        while (later.length && later[0][0] <= window.offline.currentTime) run(later.shift()[1]);
        next(at + 0.01);
        window.go();
      });
    };
    next(0.01);
    const out = await window.offline.startRendering();
    const sound = out.getChannelData(0);
    // Loudest sharp edge in each hundredth of a second: the fourth difference, where a jump stands far above a soft pad.
    const edges = [];
    let peak = 0;
    for (let ch = 0; ch < 2; ch++) out.getChannelData(ch).forEach((v) => { peak = Math.max(peak, Math.abs(v)); });
    for (let from = 4; from + 480 < sound.length; from += 480) {
      let most = 0;
      for (let i = from; i < from + 480; i++) {
        most = Math.max(most, Math.abs(sound[i] - 4 * sound[i - 1] + 6 * sound[i - 2] - 4 * sound[i - 3] + sound[i - 4]));
      }
      edges.push(most);
    }
    return { peak, edges, rate: RATE };
  }, { seconds, RATE, steps });
}

for (const wait of [0.1, 0.3, 0.6]) {
  test(`starting again ${wait} s after Stop All makes no tick`, async (t) => {
    const { edges } = await render(t, 5.5, [
      [0, "fadeToggleBtn.click(); pad(1);"],
      [3, "stopAllBtn.click();"],
      [3 + wait, "fadeToggleBtn.click();"],
    ]);
    const playing = Math.max(...edges.slice(100, 295));
    const restart = Math.max(...edges.slice(295, 420));
    assert.ok(restart < playing * 1.5, `sharpest edge: ${playing.toExponential(1)} while playing, ${restart.toExponential(1)} around the restart`);
  });
}

test('drone, chords and Real Rain all at full volume stay inside the limit', async (t) => {
  const { peak } = await render(t, 11, [
    [0, "['masterVolSlider', 'chordVolSlider', 'texVolSlider'].forEach((id) => put(id, 1)); put('textureSelect', 'tex-rain'); fadeToggleBtn.click(); pad(0);"],
  ]);
  assert.ok(peak < 1, `peak ${peak.toFixed(3)}`);
  assert.ok(peak > 0.85, `still loud: peak ${peak.toFixed(3)}`);
});
