// Checks the chord loop: building it, its timing, tapping the tempo, and how it fits with keys, songs and stopping.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { HOME, answer } = require('./site');

const KEY = 'pro_live_pad_v1';
const ATTACK = 0.55; // the chord attack the app starts with
const step = (idx, beats, voicing = 'worship') => ({ voicing, idx, beats });

let browser;
test.before(async () => { browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] }); });
test.after(() => browser.close());

async function open(t, { saved, width = 390 } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 844 } });
  t.after(() => context.close());
  await context.route(/^https?:/, (r) => answer(r));
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(([key, state]) => {
    if (state && !sessionStorage.seeded) {
      localStorage.setItem(key, JSON.stringify(state));
      sessionStorage.seeded = '1';
    }
    window.starts = []; // every oscillator start: when, and at what pitch
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (at) {
      window.audio = this.context;
      window.starts.push({ at: at || this.context.currentTime, hz: this.frequency.value });
      return start.call(this, at);
    };
    const $ = (id) => document.getElementById(id);
    window.tap = (id) => $(id).click();
    window.text = (id) => $(id).textContent.trim().replace(/\s+/g, ' ');
    window.pad = (i) => document.querySelectorAll('.pad-btn')[i].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    window.pick = (i) => document.querySelectorAll('#loopPads button')[i].click();
    window.steps = () => [...document.querySelectorAll('.loop-step')].map((s) => s.textContent.trim().replace(/\s+/g, ' '));
    // When each chord began to rise, leaving out the drift oscillators and repeats within one chord.
    window.chordTimes = () => window.starts.filter((s) => s.hz > 30).map((s) => s.at).filter((at, i, all) => !i || at - all[i - 1] > 0.05);
    window.saved = () => JSON.parse(localStorage.getItem(key));
  }, [KEY, saved]);
  await page.goto(HOME);
  return page;
}

const withLoop = (chordLoop, loopBpm, more = {}) => ({ saved: { chordLoop, loopBpm, ...more } });
const waitForChords = (page, n) => page.waitForFunction((k) => window.chordTimes().length >= k, n, { polling: 20 });
const close = (a, b, by, why) => assert.ok(Math.abs(a - b) <= by, `${why}: ${a} should be within ${by} of ${b}`);

test('tapping the choices fills the loop, a new chord copies the last length, and eight is the most', async (t) => {
  const page = await open(t);
  const seen = await page.evaluate(() => {
    const out = {};
    out.barAtFirst = document.getElementById('loopBar').classList.contains('hidden');
    tap('tabLoopBtn');
    pick(0);
    tap('stepLongerBtn'); tap('stepLongerBtn');
    pick(4);
    out.two = steps().slice(0, 3);
    pick(4);
    out.sameTwice = steps()[2];
    for (let i = 0; i < 9; i++) pick(5);
    out.count = saved().chordLoop.length;
    return out;
  });
  assert.equal(seen.barAtFirst, true);
  assert.deepEqual(seen.two, ['1 C2 6 beats', '2 Gsus 6 beats', '3Empty']);
  assert.equal(seen.sameTwice, '3 Gsus 6 beats');
  assert.equal(seen.count, 8);
});

test('a chord can be made 1 to 16 beats, moved and removed', async (t) => {
  const page = await open(t, withLoop([step(0, 4), step(4, 2), step(5, 1)], 100));
  const seen = await page.evaluate(() => {
    const out = {};
    tap('tabLoopBtn');
    document.querySelectorAll('.loop-step')[1].click();
    tap('stepLaterBtn');
    out.moved = steps().slice(0, 3);
    for (let i = 0; i < 5; i++) tap('stepShorterBtn');
    out.shortest = steps()[2];
    for (let i = 0; i < 20; i++) tap('stepLongerBtn');
    out.longest = steps()[2];
    tap('stepRemoveBtn');
    out.left = steps().slice(0, 3);
    return out;
  });
  assert.deepEqual(seen.moved, ['1 C2 4 beats', '2 Am7 1 beat', '3 Gsus 2 beats']);
  assert.equal(seen.shortest, '3 Gsus 1 beat');
  assert.equal(seen.longest, '3 Gsus 16 beats');
  assert.deepEqual(seen.left, ['1 C2 4 beats', '2 Am7 1 beat', '3Empty']);
});

test('the main chord pads only play, and never add to the loop', async (t) => {
  const page = await open(t);
  const count = await page.evaluate(() => {
    tap('tabLoopBtn'); pick(0); pad(3); tap('tabMixBtn'); pad(1);
    return saved().chordLoop.length;
  });
  assert.equal(count, 1);
});

test('chords change on the beat, early enough to be full by then, and the timing does not wander', async (t) => {
  const page = await open(t, withLoop([step(0, 4), step(4, 2), step(5, 2)], 160));
  await page.evaluate(() => tap('loopPlayBtn'));
  await waitForChords(page, 8);
  const times = await page.evaluate(() => chordTimes());
  const beat = 60 / 160;
  let due = 0;
  [4, 2, 2, 4, 2, 2, 4].forEach((beats, i) => {
    due += beats * beat;
    const rise = Math.min(ATTACK, beats * beat * 0.75);
    close(times[i + 1] - times[0], due - rise, 0.012, `chord ${i + 2}`);
  });
});

test('four taps set the tempo; fewer do not', async (t) => {
  const page = await open(t, withLoop([step(0, 4)], 72));
  const seen = await page.evaluate(() => {
    let now = 1000;
    performance.now = () => now;
    const out = [];
    for (const gap of [0, 510, 490, 505, 495, 500]) { now += gap; tap('tapTempoBtn'); out.push(text('tapTempoBtn')); }
    now += 5000; // a new count starts after a pause
    tap('tapTempoBtn');
    return { out, after: text('tapTempoBtn'), bpm: saved().loopBpm };
  });
  assert.deepEqual(seen.out.slice(0, 3), ['Tap 1 of 4', 'Tap 2 of 4', 'Tap 3 of 4']);
  assert.match(seen.out[3], /^Tap 1(19|20) BPM$/);
  assert.equal(seen.after, 'Tap 1 of 4');
  close(seen.bpm, 120, 1, 'tempo');
});

test('tapping along pulls a drifting loop back onto the beat', async (t) => {
  const page = await open(t, withLoop([step(0, 4), step(4, 4)], 120));
  await page.evaluate(() => tap('loopPlayBtn'));
  await waitForChords(page, 1);
  // Tap 0.2 s after the loop's own beats, on a clock tied to the audio clock.
  const lastTap = await page.evaluate(async () => {
    const t0 = chordTimes()[0];
    const latency = audio.outputLatency || audio.baseLatency || 0;
    while (audio.currentTime < t0 + 0.75) await new Promise((r) => setTimeout(r, 5));
    const real = performance.now.bind(performance);
    const base = real();
    for (let i = 0; i < 4; i++) { performance.now = () => base - (3 - i) * 500; if (i === 3) performance.now = real; tap('tapTempoBtn'); }
    return audio.currentTime - latency - t0;
  });
  await waitForChords(page, 2);
  const [first, second] = await page.evaluate(() => chordTimes());
  const beatsAfterTap = (second - first + ATTACK - lastTap) / 0.5;
  close(beatsAfterTap, Math.round(beatsAfterTap), 0.08, 'beats between the last tap and the next chord');
});

test('typing a tempo sets it, within 40 to 200', async (t) => {
  const page = await open(t, withLoop([step(0, 4)], 72));
  await page.evaluate(() => tap('tabLoopBtn'));
  for (const [typed, kept] of [['96', 96], ['900', 200], ['5', 40], ['', 40]]) {
    await page.fill('#loopBpmInput', typed);
    await page.press('#loopBpmInput', 'Enter');
    assert.equal(await page.evaluate(() => saved().loopBpm), kept);
  }
});

test('Restart goes to chord 1 straight away', async (t) => {
  const page = await open(t, withLoop([step(0, 2), step(4, 16)], 160));
  await page.evaluate(() => tap('loopPlayBtn'));
  await page.waitForFunction(() => /^Gsus/.test(text('loopNow')));
  const before = await page.evaluate(() => { const n = chordTimes().length; tap('loopRestartBtn'); return n; });
  await page.waitForFunction(() => /^C2 . Gsus Beat 1 of 2/.test(text('loopNow')));
  await waitForChords(page, before + 1);
});

test('a key change moves the loop to the new key and keeps its timing', async (t) => {
  const page = await open(t, withLoop([step(0, 4), step(4, 4)], 160));
  await page.evaluate(() => tap('loopPlayBtn'));
  await waitForChords(page, 1);
  await page.waitForTimeout(100);
  await page.evaluate(() => document.querySelectorAll('#keyButtons button')[2].click());
  assert.match(await page.evaluate(() => text('loopNow')), /^D2 . Asus/);
  await waitForChords(page, 3);
  const times = await page.evaluate(() => chordTimes());
  close(times.at(-1) - times[0], 4 * 60 / 160 - ATTACK, 0.012, 'next chord');
});

test('changing the chord type leaves the loop as it was built', async (t) => {
  const page = await open(t, withLoop([step(5, 4)], 72));
  assert.match(await page.evaluate(() => {
    const s = document.getElementById('voicingSelect');
    s.value = 'triads';
    s.dispatchEvent(new Event('change', { bubbles: true }));
    return text('loopNow');
  }), /^Am7/);
});

test('a pad takes over from the loop; Stop Loop, Chord Out, Stop All and a finished fade-out end it', async (t) => {
  const page = await open(t, withLoop([step(0, 1), step(4, 1)], 200, { fadeOutSec: 5 }));
  const state = () => page.evaluate(() => [text('loopPlayBtn').split(' ').slice(0, 2).join(' '), text('chordFadeLabel'), text('statusText').split(' ')[0]]);
  const start = async () => { await page.evaluate(() => tap('loopPlayBtn')); assert.deepEqual(await state(), ['Stop Loop', 'Chord Out', 'Live']); };
  await start();
  await page.evaluate(() => pad(3));
  assert.deepEqual(await state(), ['Start Loop', 'Chord Out', 'Live']);
  for (const id of ['loopPlayBtn', 'chordFadeBtn', 'stopAllBtn']) {
    await start();
    await page.evaluate((b) => tap(b), id);
    assert.deepEqual(await state(), ['Start Loop', 'Chord In', 'Standby'], id);
  }
  await start();
  await page.evaluate(() => tap('fadeOutBtn'));
  await page.waitForTimeout(1500);
  assert.equal((await state())[0], 'Stop Loop', 'keeps looping while it fades');
  await page.waitForFunction(() => /^Start Loop/.test(text('loopPlayBtn')));
  const n = await page.evaluate(() => starts.length);
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => starts.length), n, 'no more chords after it ends');
});

test('Lock stops editing but leaves Start, Tap and Restart working', async (t) => {
  const page = await open(t, withLoop([step(0, 4), step(4, 4)], 120));
  await page.evaluate(() => { tap('tabLoopBtn'); tap('stageLockBtn'); });
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('loopPanel').closest('.locked-section')).pointerEvents), 'none');
  await page.click('#loopPlayBtn');
  await page.click('#tapTempoBtn');
  assert.match(await page.evaluate(() => text('tapTempoBtn')), /1 of 4/);
  await page.click('#loopRestartBtn');
  assert.match(await page.evaluate(() => text('loopPlayBtn')), /^Stop Loop/);
});

test('each song keeps its own loop and tempo, and a loaded song waits when nothing is playing', async (t) => {
  const page = await open(t, withLoop([step(0, 2), step(4, 2)], 90));
  const seen = await page.evaluate(() => {
    const load = (i) => document.querySelectorAll('.song-load')[i].click();
    const save = (name) => { document.getElementById('songTitleInput').value = name; tap('addSongBtn'); };
    const out = {};
    const n = saved().setlist ? saved().setlist.length : 3;
    tap('tabLoopBtn');
    save('With loop');
    document.querySelectorAll('.loop-step')[0].click(); tap('stepRemoveBtn'); tap('stepRemoveBtn');
    save('No loop');
    load(n);
    out.back = [steps()[0], steps()[1], saved().loopBpm];
    tap('loopPlayBtn');
    out.playing = text('loopPlayBtn');
    tap('stopAllBtn');
    load(n + 1);
    out.none = saved().chordLoop.length;
    load(n);
    out.waits = text('loopPlayBtn');
    out.changed = document.querySelectorAll('.song-save').length;
    return out;
  });
  assert.deepEqual(seen.back, ['1 C2 2 beats', '2 Gsus 2 beats', 90]);
  assert.match(seen.playing, /^Stop Loop/);
  assert.equal(seen.none, 0);
  assert.match(seen.waits, /^Start Loop/);
  assert.equal(seen.changed, 0);
});

const song = (title, rootIdx, chordLoop, loopBpm) => ({ title, rootIdx, scale: 'major', toneFreq: 1500, sound: { chordLoop, loopBpm } });
const SONGS = [song('One', 0, [step(0, 4), step(4, 4)], 80), song('Two', 2, [step(0, 2), step(5, 2), step(3, 2)], 120), song('Three', 5, [], 72)];

test('a playing loop carries on as the next song\'s loop, from its first chord and at its own tempo', async (t) => {
  const page = await open(t, { saved: { setlist: SONGS, crossfadeSec: 2 } });
  await page.evaluate(() => { tap('nextSongBtn'); tap('loopPlayBtn'); });
  await page.waitForTimeout(700);
  const at = await page.evaluate(() => { window.starts.length = 0; tap('nextSongBtn'); return window.audio.currentTime; });
  assert.deepEqual(await page.evaluate(() => [text('loopPlayBtn').slice(0, 9), text('loopNow').slice(0, 8), text('fadeBtnLabel')]), ['Stop Loop', 'D2 › Bm7', 'Drone In']);
  await waitForChords(page, 3);
  const times = await page.evaluate(() => chordTimes());
  close(times[0], at, 0.05, 'first chord');
  close(times[2] - times[1], 1, 0.03, 'two beats at 120'); // the old song's tempo would give 1.5
});

test('the new loop fades in over the crossfade, while the old one fades out', async (t) => {
  const page = await open(t, { saved: { setlist: SONGS, crossfadeSec: 4 } });
  await page.evaluate(() => {
    window.curves = []; // where each long volume curve ends: 1 is a song coming in, 0 one going out
    const ramp = AudioParam.prototype.linearRampToValueAtTime;
    AudioParam.prototype.linearRampToValueAtTime = function (v, at) { window.curves.push({ v, at }); return ramp.call(this, v, at); };
    tap('nextSongBtn'); tap('loopPlayBtn');
  });
  await page.waitForTimeout(700);
  const ends = await page.evaluate(() => {
    window.curves.length = 0;
    tap('nextSongBtn');
    const last = window.curves.filter((c) => c.at > window.audio.currentTime + 3.9).map((c) => +c.v.toFixed(3));
    return [last.filter((v) => v === 1).length, last.filter((v) => v === 0).length];
  });
  assert.deepEqual(ends, [2, 2]); // the chords and their shimmer, for each song
});

test('a playing loop becomes the held home chord in a song with no loop, and going back starts that song\'s loop', async (t) => {
  const page = await open(t, { saved: { setlist: SONGS, crossfadeSec: 2 } });
  const seen = await page.evaluate(() => {
    document.querySelectorAll('.song-load')[1].click();
    tap('loopPlayBtn');
    tap('nextSongBtn');
    const held = [text('chordFadeLabel'), text('nowPlayingLabel')];
    tap('prevSongBtn');
    return [...held, text('loopPlayBtn')];
  });
  assert.equal(seen[0], 'Chord Out');
  assert.match(seen[1], /F2/);
  assert.match(seen[2], /^Stop Loop/);
});

test('Next brings a fading song\'s chords back with the new song, early or late in the fade-out', async (t) => {
  for (const wait of [500, 3500]) {
    const page = await open(t, { saved: { setlist: SONGS, crossfadeSec: 2, fadeOutSec: 5 } });
    await page.evaluate(() => { tap('nextSongBtn'); tap('loopPlayBtn'); });
    await page.waitForTimeout(300);
    await page.evaluate(() => tap('fadeOutBtn'));
    await page.waitForTimeout(wait);
    await page.evaluate(() => tap('nextSongBtn'));
    assert.equal(await page.evaluate(() => text('fadeOutBtn')), 'Fade Out');
    assert.match(await page.evaluate(() => text('loopPlayBtn')), /^Stop Loop/, `after ${wait} ms`);
  }
});

test('a song saved before loops existed does not show as changed', async (t) => {
  const page = await open(t);
  const count = await page.evaluate(() => {
    document.getElementById('songTitleInput').value = 'Older';
    tap('addSongBtn');
    const state = saved();
    delete state.setlist.at(-1).sound.chordLoop;
    delete state.setlist.at(-1).sound.loopBpm;
    state.loopBpm = 133;
    localStorage.setItem('pro_live_pad_v1', JSON.stringify(state));
    return state.setlist.length;
  });
  await page.reload();
  const seen = await page.evaluate((n) => {
    document.querySelectorAll('.song-load')[n - 1].click();
    return document.querySelectorAll('.song-save').length;
  }, count);
  assert.equal(seen, 0);
});

test('the loop comes back after the app is reopened, and damaged data is ignored', async (t) => {
  const page = await open(t, withLoop([step(0, 3), { voicing: 'gone', idx: 1, beats: 4 }, { voicing: 'worship', idx: 99, beats: 4 }, step(1, 400), null], 'fast'));
  assert.deepEqual(await page.evaluate(() => steps().slice(0, 2)), ['1 C2 3 beats', '2Empty']);
  assert.match(await page.evaluate(() => text('tapTempoBtn')), /72 BPM/);
});

test('chords can be added from the Loop tab itself, and are heard only briefly', async (t) => {
  const page = await open(t);
  await page.evaluate(() => tap('tabLoopBtn'));
  const pads = page.locator('#loopPads button');
  await pads.nth(3).click();
  await pads.nth(0).click();
  assert.deepEqual(await page.evaluate(() => steps().slice(0, 3)), ['1 Fmaj7 4 beats', '2 C2 4 beats', '3Empty']);
  assert.equal(await page.evaluate(() => text('chordFadeLabel')), 'Chord Out');
  await page.waitForFunction(() => text('chordFadeLabel') === 'Chord In');
  for (let i = 0; i < 6; i++) await pads.nth(1).click();
  assert.equal((await order(page)).length, 8);
  await pads.nth(2).click();
  assert.equal((await order(page)).length, 8, 'no ninth chord');
});

test('adding from the Loop tab leaves a chord you are holding, and a playing loop, alone', async (t) => {
  const page = await open(t);
  await page.evaluate(() => { tap('tabLoopBtn'); pad(4); });
  await page.locator('#loopPads button').nth(0).click();
  await page.waitForTimeout(1700);
  assert.match(await page.evaluate(() => text('nowPlayingLabel')), /Gsus$/);
  await page.evaluate(() => tap('loopPlayBtn'));
  await page.locator('#loopPads button').nth(3).click();
  assert.match(await page.evaluate(() => text('loopNow')), /^C2 . Fmaj7/);
});

const centre = (page, i, what = '.loop-step') => page.locator(what).nth(i).evaluate((e) => {
  document.getElementById('loopStepsEl').scrollIntoView({ block: 'center' });
  const b = e.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
});
const order = (page) => page.evaluate(() => saved().chordLoop.map((s) => s.idx).join(''));
const FIVE = [0, 1, 2, 3, 4].map((i) => step(i, 1));

test('a chord can be dragged with the mouse, even while the loop plays', async (t) => {
  const page = await open(t, withLoop(FIVE, 200));
  await page.evaluate(() => { tap('tabLoopBtn'); tap('loopPlayBtn'); });
  const a = await centre(page, 0);
  const b = await centre(page, 3);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.waitForTimeout(700); // several chord changes happen mid-drag
  await page.mouse.up();
  assert.equal(await order(page), '12304');
  assert.match(await page.evaluate(() => text('stepName')), /^4 . C2$/, 'the moved chord stays chosen');
  assert.match(await page.evaluate(() => text('loopPlayBtn')), /^Stop Loop/);
});

test('with a finger, hold then drag moves a chord, and a quick swipe does not', async (t) => {
  const page = await open(t, withLoop(FIVE, 72));
  await page.evaluate(() => tap('tabLoopBtn'));
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
  const swipe = async (from, to, hold) => {
    const a = await centre(page, from);
    const b = await centre(page, to);
    await touch('touchStart', a);
    await page.waitForTimeout(hold);
    for (let i = 1; i <= 5; i++) await touch('touchMove', { x: a.x + ((b.x - a.x) * i) / 5, y: a.y + ((b.y - a.y) * i) / 5 });
    await touch('touchEnd');
  };
  await swipe(4, 0, 20);
  assert.equal(await order(page), '01234');
  await page.waitForTimeout(600); // while a page still glides from a swipe, the browser keeps the next touch for scrolling
  await swipe(4, 0, 350);
  assert.equal(await order(page), '40123');
});

test('Tone and Release on the Loop tab are the chord controls, both ways round', async (t) => {
  const page = await open(t);
  const seen = await page.evaluate(() => {
    const set = (id, v) => { const e = document.getElementById(id); e.value = v; ['input', 'change'].forEach((x) => e.dispatchEvent(new Event(x, { bubbles: true }))); };
    tap('tabLoopBtn');
    set('loopToneSlider', 1000);
    set('loopReleaseSlider', 4);
    return [text('chordXyReadout'), text('chordEnvReadout'), Math.round(saved().chordToneFreq), saved().chordRelease];
  });
  assert.deepEqual(seen, ['6.50 kHz • Q 0.7', '0.55s • 4.0s', 6500, 4]);
  await page.locator('#chordEnvPad').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const box = await page.locator('#chordEnvPad').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 2);
  assert.match(await page.evaluate(() => text('loopReleaseVal')), /^0\.[12]s$/);
});

test('"Ends on chord 1" plays the loop out, then chord 1 once more, and stops; a second press stops now', async (t) => {
  const page = await open(t, withLoop([step(0, 2), step(4, 2), step(5, 2)], 160, { loopEnd: 'finish' }));
  await page.evaluate(() => tap('loopPlayBtn'));
  await page.waitForFunction(() => /^Gsus/.test(text('loopNow')));
  await page.evaluate(() => tap('loopPlayBtn'));
  assert.equal(await page.evaluate(() => text('loopPlayBtn')), 'Stop Now Ending');
  await page.waitForFunction(() => /^C2 . End/.test(text('loopNow')), null, { polling: 20 });
  await page.waitForFunction(() => /^Start Loop/.test(text('loopPlayBtn')), null, { polling: 20 });
  assert.equal((await page.evaluate(() => chordTimes())).length, 4);
  await page.evaluate(() => { tap('loopPlayBtn'); tap('loopPlayBtn'); tap('loopPlayBtn'); });
  assert.match(await page.evaluate(() => text('loopPlayBtn')), /^Start Loop/);
});

const dragPad = async (page, padIdx, box, off = 0) => {
  const a = await centre(page, padIdx, '#loopPads button');
  const b = await centre(page, box);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y + off, { steps: 5 });
  await page.waitForTimeout(300);
  await page.mouse.up();
};

test('dragging a chord from the choices replaces the one it lands on, or fills the next empty box', async (t) => {
  const page = await open(t, withLoop([step(0, 3), step(1, 2)], 200));
  await page.evaluate(() => { tap('tabLoopBtn'); tap('loopPlayBtn'); });
  await dragPad(page, 5, 0);
  assert.deepEqual(await page.evaluate(() => steps().slice(0, 3)), ['1 Am7 3 beats', '2 Dm7 2 beats', '3Empty'], 'keeps the length');
  await dragPad(page, 3, 7);
  assert.equal(await order(page), '513', 'no gaps');
  await dragPad(page, 4, 0, 400);
  assert.equal(await order(page), '513', 'dropped outside');
  assert.equal(await page.locator('.loop-ghost').count(), 0);
  await page.waitForFunction(() => /^Am7/.test(text('loopNow')));
});

test('replacing works by finger when the loop is full', async (t) => {
  const page = await open(t, withLoop([0, 0, 0, 0, 0, 0, 0, 0].map((i) => step(i, 1)), 72));
  await page.evaluate(() => tap('tabLoopBtn'));
  const cdp = await page.context().newCDPSession(page);
  const a = await centre(page, 6, '#loopPads button');
  const b = await centre(page, 7);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] });
  await page.waitForTimeout(350);
  for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x + ((b.x - a.x) * i) / 5, y: a.y + ((b.y - a.y) * i) / 5 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await order(page), '00000006');
});

test('choosing 4 boxes keeps chords 5 to 8 for later, through a reload and in songs', async (t) => {
  const page = await open(t, withLoop([0, 1, 2, 3, 4, 5].map((i) => step(i, 1)), 200));
  const size = (n) => page.evaluate((k) => document.querySelector(`.loop-size[data-size="${k}"]`).click(), n);
  await page.evaluate(() => { tap('tabLoopBtn'); tap('loopPlayBtn'); });
  await page.waitForFunction(() => /^Am7/.test(text('loopNow')), null, { polling: 20 });
  await size(4);
  assert.equal(await page.evaluate(() => steps().length), 4);
  await page.waitForFunction(() => /^C2/.test(text('loopNow')), null, { polling: 20 });
  assert.equal(await order(page), '0123');
  await page.evaluate(() => { document.getElementById('songTitleInput').value = 'Four'; tap('addSongBtn'); });
  await size(8);
  assert.equal(await order(page), '012345');
  assert.equal(await page.evaluate(() => { const all = document.querySelectorAll('.song-load'); all[all.length - 1].click(); return document.querySelectorAll('.song-save').length; }), 0);
  await page.reload();
  assert.equal(await order(page), '0123');
  await size(8);
  assert.equal(await order(page), '012345');
});

for (const width of [320, 390, 755, 1100]) {
  test(`nothing in the loop controls is cut off or overlaps at ${width} px`, async (t) => {
    const page = await open(t, { ...withLoop([0, 6, 7, 3, 4, 5, 1, 2].map((i) => step(i, 16)), 200, { rootIdx: 6 }), width });
    await page.evaluate(() => { tap('tabLoopBtn'); tap('loopPlayBtn'); document.querySelectorAll('.loop-step')[6].click(); });
    const bad = await page.evaluate(() => {
      const items = [...document.querySelectorAll('#loopBar > *, #loopPanel button, #loopPanel input, #loopPanel select')];
      const out = items.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => `cut: ${e.textContent.trim()}`);
      const boxes = items.map((e) => e.getBoundingClientRect());
      boxes.forEach((a, i) => {
        if (a.right > innerWidth || a.height < (items[i].type === 'range' ? 1 : 36)) out.push(`edge or size: ${items[i].id}`);
        boxes.slice(i + 1).forEach((b) => { if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push('overlap'); });
      });
      return out;
    });
    assert.deepEqual(bad, []);
  });
}
