// Checks the recorded and ensemble sounds by listening to what the app really puts out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { ROOT, HOME, answer } = require('./site');

const SOUNDS = ['strings', 'aah', 'ooh', 'analog', 'pipe', 'glass'];
const TEXTURES = ['tex-rain', 'tex-waves', 'tex-wind'];
let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(() => browser.close());

async function open(t, saved = {}, { offlineAudio = false, noSounds = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  const page = await context.newPage();
  await context.route(/^https?:/, (r) => (noSounds && r.request().url().includes('/sounds/') ? r.abort() : answer(r)));
  await page.addInitScript(({ saved, offlineAudio }) => {
    localStorage.setItem('pro_live_pad_v1', JSON.stringify(saved));
    if (offlineAudio) {
      window.AudioContext = function () {
        const o = new OfflineAudioContext(2, 44100 * 12, 44100);
        o.resume = async () => {};
        window.offline = o;
        return o;
      };
    }
    window.playing = new Set();
    const start = AudioBufferSourceNode.prototype.start;
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.start = function (...a) { window.playing.add(this); return start.apply(this, a); };
    AudioBufferSourceNode.prototype.stop = function (...a) { window.playing.delete(this); return stop.apply(this, a); };
    window.pick = (id, value) => {
      const el = document.getElementById(id);
      el.value = value;
      el.dispatchEvent(new Event('change'));
    };
  }, { saved, offlineAudio });
  await page.goto(HOME);
  return page;
}

const playing = (page, count) => page.waitForFunction((n) => window.playing.size === n, count);

for (const sound of SOUNDS) {
  test(`${sound}: a held C is in tune, steady and does not clip`, async (t) => {
    const page = await open(t, { droneVoice: sound, chordVoice: sound }, { offlineAudio: true });
    const heard = await page.evaluate(async () => {
      masterVolSlider.value = '0.75'; // loud enough to show clipping
      masterVolSlider.dispatchEvent(new Event('input'));
      document.getElementById('fadeToggleBtn').click();
      while (window.playing.size < 3) await new Promise((r) => setTimeout(r, 20));
      const out = await window.offline.startRendering();
      const x = out.getChannelData(0).map((v, i) => (v + out.getChannelData(1)[i]) / 2);
      let peak = 0;
      for (let ch = 0; ch < 2; ch++) out.getChannelData(ch).forEach((v) => { peak = Math.max(peak, Math.abs(v)); });
      const rms = (a, b) => Math.sqrt(x.slice(a * 44100, b * 44100).reduce((s, v) => s + v * v, 0) / ((b - a) * 44100));
      // Centre of the energy within 40 cents of C3, over 6 seconds
      const from = 5 * 44100;
      const len = 6 * 44100;
      let sum = 0;
      let total = 0;
      for (let c = -40; c <= 40; c += 1) {
        const w = (2 * Math.PI * 130.8128 * 2 ** (c / 1200)) / 44100;
        let re = 0;
        let im = 0;
        for (let i = 0; i < len; i++) {
          const v = x[from + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / len));
          re += v * Math.cos(w * i);
          im += v * Math.sin(w * i);
        }
        const p = re * re + im * im;
        sum += p * c;
        total += p;
      }
      return { peak, cents: sum / total, early: rms(5, 8), late: rms(8, 11) };
    });
    assert.ok(Math.abs(heard.cents) < 4, `${heard.cents} cents`);
    assert.ok(heard.peak < 1, `peak ${heard.peak}`);
    assert.ok(heard.early > 0.05, `level ${heard.early}`);
    assert.ok(Math.abs(20 * Math.log10(heard.late / heard.early)) < 3);
  });
}

test('every new sound is on both menus, is remembered, and stops on Stop All', async (t) => {
  const page = await open(t);
  await page.evaluate(() => document.getElementById('fadeToggleBtn').click());
  for (const sound of SOUNDS) {
    await page.evaluate((s) => { window.pick('droneVoiceSelect', s); window.pick('chordVoiceSelect', s); }, sound);
    await playing(page, 3);
    assert.equal(await page.evaluate(() => droneVoiceSelect.value), sound);
    assert.equal(await page.evaluate(() => chordVoiceSelect.value), sound);
  }
  await page.evaluate(() => document.getElementById('stopAllBtn').click());
  await playing(page, 0);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('pro_live_pad_v1')).droneVoice), 'glass');
});

test('stopping before a sound has loaded leaves nothing playing', async (t) => {
  const page = await open(t, { droneVoice: 'strings' });
  await page.evaluate(() => { fadeToggleBtn.click(); fadeToggleBtn.click(); window.pick('textureSelect', 'tex-rain'); window.pick('textureSelect', 'off'); });
  await page.waitForTimeout(1200);
  assert.equal(await page.evaluate(() => window.playing.size), 0);
});

test('recorded textures play one at a time and switch off', async (t) => {
  const page = await open(t);
  for (const name of TEXTURES) {
    await page.evaluate((n) => window.pick('textureSelect', n), name);
    await playing(page, 1);
  }
  await page.evaluate(() => window.pick('textureSelect', 'off'));
  await playing(page, 0);
});

test('if the string recordings cannot be read, another sound plays instead of silence', async (t) => {
  const page = await open(t, { droneVoice: 'strings' }, { noSounds: true });
  await page.evaluate(() => fadeToggleBtn.click());
  await playing(page, 3);
});

test('each recording the page can ask for is in the repo and in the offline copy', () => {
  const saved = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const loops = (pattern) => [...html.match(pattern)[1].matchAll(/(\d+):/g)].map((m) => m[1]);
  const notes = { strings: loops(/STRING_LOOPS = \{(.*?)\}/), aah: loops(/aah: \{ loops: \{(.*?)\}/), ooh: loops(/ooh: \{ loops: \{(.*?)\}/) };
  Object.values(notes).forEach((n) => assert.ok(saved.includes(`[${n.join(', ')}]`)));
  const files = fs.readdirSync(path.join(ROOT, 'sounds')).filter((f) => f.endsWith('.mp3')).sort();
  assert.deepEqual(files, [...Object.entries(notes).flatMap(([name, list]) => list.map((n) => `${name}-${n}.mp3`)), ...TEXTURES.map((n) => `${n}.mp3`)].sort());
});

test('rain and ocean recordings are credited on the Mix tab', async (t) => {
  const page = await open(t);
  await page.evaluate(() => document.getElementById('tabMixBtn').click());
  for (const text of ['alex36917', 'Luftrum', 'CC BY 4.0']) assert.ok(await page.getByText(text, { exact: true }).isVisible());
});

test('songs recall and crossfade between the new sounds', async (t) => {
  const page = await open(t);
  await page.evaluate(() => {
    fadeToggleBtn.click();
    window.pick('droneVoiceSelect', 'strings');
    window.pick('textureSelect', 'tex-rain');
  });
  await playing(page, 4); // three notes and the rain
  await page.evaluate(() => { document.querySelectorAll('.song-load')[0].click(); });
  await playing(page, 4);
  await page.evaluate(() => { songTitleInput.value = 'Strings'; addSongBtn.click(); });
  await page.evaluate(() => { window.pick('droneVoiceSelect', 'glass'); window.pick('textureSelect', 'off'); });
  await playing(page, 3);
  await page.evaluate(() => { songTitleInput.value = 'Glass'; addSongBtn.click(); });
  const load = (title) => page.evaluate((name) => [...document.querySelectorAll('.song-load')].find((b) => b.textContent.includes(name)).click(), title);
  await load('Strings');
  await playing(page, 4);
  assert.deepEqual(await page.evaluate(() => [droneVoiceSelect.value, textureSelect.value]), ['strings', 'tex-rain']);
  await load('Glass');
  await playing(page, 3);
  assert.deepEqual(await page.evaluate(() => [droneVoiceSelect.value, textureSelect.value]), ['glass', 'off']);
  await page.evaluate(() => stopAllBtn.click());
  await playing(page, 0);
});
