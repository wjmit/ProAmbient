// Checks the control layout: equal boxes, every control in reach, nothing overlapping, and the lock.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { HOME, answer } = require('./site');

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(() => browser.close());

async function open(t, width) {
  const context = await browser.newContext({ viewport: { width, height: 820 } });
  t.after(() => context.close());
  await context.route(/^https?:/, (r) => answer(r));
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(HOME);
  return page;
}

const TABS = { tabMixBtn: 'mixPanel', tabEqBtn: 'eqPanel', tabSongsBtn: 'songsPanel' };
const frames = (page) => page.evaluate(() => [...document.querySelectorAll('.deck')].map((deck) =>
  [...deck.querySelectorAll('.xy-pad, .control-box')].map((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return { left, top: top + scrollY, width, height };
  })));

const near = (a, b) => Math.abs(a - b) < 1;

for (const width of [640, 755, 1099, 1100, 1280]) {
  test(`at ${width} px each deck has four equal, lined-up boxes`, async (t) => {
    const decks = await frames(await open(t, width));
    assert.equal(decks.length, 2);
    for (const boxes of decks) {
      assert.equal(boxes.length, 4);
      const [a, b, c, d] = boxes;
      for (const box of boxes) {
        assert.ok(near(box.height, decks[0][0].height), 'same height');
        assert.ok(near(box.width, decks[0][0].width), 'same width');
      }
      assert.ok(near(a.top, b.top) && near(c.top, d.top) && near(a.left, c.left) && near(b.left, d.left), 'lined up');
    }
    const sideBySide = near(decks[0][0].top, decks[1][0].top);
    assert.equal(sideBySide, width >= 1100);
  });
}

for (const width of [320, 390]) {
  test(`at ${width} px three equal boxes share a row above a full-width one`, async (t) => {
    const decks = await frames(await open(t, width));
    assert.equal(decks.length, 2);
    for (const [a, b, c, d] of decks) {
      assert.ok(near(a.top, b.top) && near(b.top, c.top) && near(a.height, b.height) && near(b.height, c.height));
      assert.ok(d.top > a.top + a.height && near(d.width, c.left + c.width - a.left));
    }
  });
}

test('the tabs run Mix, EQ, Songs, Loop, with songs before the loop as in the pinned rows', async (t) => {
  const page = await open(t, 390);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[role=tab]')].map((b) => b.textContent.trim())), ['Mix', 'EQ', 'Songs', 'Loop']);
  assert.ok(await page.evaluate(() => !!(document.getElementById('songBar').compareDocumentPosition(document.getElementById('loopBar')) & Node.DOCUMENT_POSITION_FOLLOWING)));
});

test('one section switches between Mix, EQ and Songs, opening on Mix', async (t) => {
  const page = await open(t, 755);
  const shown = () => page.evaluate((ids) => ids.filter((id) => document.getElementById(id).offsetParent), Object.values(TABS));
  assert.deepEqual(await shown(), ['mixPanel']);
  for (const [tab, panel] of Object.entries(TABS)) {
    await page.click(`#${tab}`);
    assert.deepEqual(await shown(), [panel]);
    assert.equal(await page.getAttribute(`#${tab}`, 'aria-selected'), 'true');
  }
});

test('keys, chord pads and sound menus are in view on every tab', async (t) => {
  const page = await open(t, 390);
  for (const tab of Object.keys(TABS)) {
    await page.click(`#${tab}`);
    for (const id of ['keyButtons', 'padGrid', 'droneVoiceSelect', 'chordVoiceSelect', 'scaleSelect', 'voicingSelect', 'holdToggleBtn', 'droneOctaveBtns', 'chordOctaveBtns', 'uploadLabel']) {
      assert.ok(await page.isVisible(`#${id}`), `${id} on ${tab}`);
    }
    assert.equal(await page.locator('.layer-btn:visible').count(), 4);
  }
});

for (const width of [320, 360, 390, 640, 755, 1100, 1280]) {
  test(`nothing overlaps or is cut off at ${width} px`, async (t) => {
    const page = await open(t, width);
    const faults = new Set();
    const look = async () => (await page.evaluate(() => {
      const out = [];
      if (document.documentElement.scrollWidth > innerWidth) out.push('page too wide');
      const name = (e) => e.id || e.getAttribute('aria-label') || e.textContent.trim().slice(0, 20);
      const seen = [...document.querySelectorAll('.deck button, .deck select, .deck input, .deck .xy-pad, .deck span, .deck label, #lockableArea button, #lockableArea select, #lockableArea input, #lockableArea span')]
        .filter((e) => e.offsetParent && e.type !== 'file' && !e.closest('.xy-pad .absolute'));
      for (const e of seen) {
        if (e.tagName !== 'INPUT' && !e.matches('.xy-pad, .truncate, .truncate *') && e.clientWidth && e.scrollWidth > e.clientWidth + 1) out.push(`cut off: ${name(e)}`);
      }
      for (const [slider, label] of [['masterVolSlider', 'Drone Volume'], ['chordVolSlider', 'Chord Volume']]) {
        const track = document.getElementById(slider).getBoundingClientRect();
        const text = document.querySelector(`label[for=${slider}]`).getBoundingClientRect();
        if ((track.top + track.bottom) / 2 - 14 < text.bottom) out.push(`the ${label} handle covers its label`); // the handle is 28 px tall
      }
      const boxes = seen.map((e) => e.getBoundingClientRect());
      for (let i = 0; i < seen.length; i++) {
        for (let j = i + 1; j < seen.length; j++) {
          if (seen[i].contains(seen[j]) || seen[j].contains(seen[i])) continue;
          const [a, b] = [boxes[i], boxes[j]];
          if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) out.push(`overlap: ${name(seen[i])} / ${name(seen[j])}`);
        }
      }
      return out;
    })).forEach((f) => faults.add(f));
    for (const tab of Object.keys(TABS)) {
      await page.click(`#${tab}`);
      await look();
    }
    const voicings = await page.$$eval('#voicingSelect option', (all) => all.map((o) => o.value));
    await page.click('#tabMixBtn');
    for (const voicing of voicings) {
      await page.selectOption('#voicingSelect', voicing);
      for (const scale of ['major', 'minor']) {
        await page.selectOption('#scaleSelect', scale);
        for (const key of [1, 6, 10]) { // the longest names: C#, F#, Bb
          await page.locator('#keyButtons button').nth(key).click();
          await look();
        }
      }
    }
    assert.deepEqual([...faults], []);
  });
}

test('Lock covers keys, chord pads, sounds and the lower section, not volumes, boxes or octaves', async (t) => {
  const page = await open(t, 755);
  await page.click('#stageLockBtn');
  const locked = (id) => page.evaluate((x) => !!document.getElementById(x).closest('.locked-section'), id);
  for (const id of ['keyButtons', 'padGrid', 'scaleSelect', 'voicingSelect', 'holdToggleBtn', 'droneVoiceSelect', 'chordVoiceSelect', 'mixPanel', 'eqPanel', 'songsPanel']) assert.equal(await locked(id), true, id);
  for (const id of ['masterVolSlider', 'chordVolSlider', 'fadeToggleBtn', 'chordFadeBtn', 'droneXyPad', 'droneEnvPad', 'droneCharPad', 'chordXyPad', 'droneOctaveBtns', 'chordOctaveBtns']) assert.equal(await locked(id), false, id);
  await page.click('#stageLockBtn');
  assert.equal(await page.locator('.locked-section').count(), 0);
});
