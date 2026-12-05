import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHOREO_EFFECT,
  normalizeCueText,
  resolveCueTimestamp,
  waitFor,
  waitUntil,
  all,
  chain,
  sequence,
  runChoreography,
} from '../src/core/choreography.js';
import { Timeline } from '../src/core/timeline.js';
import { Node } from '../src/core/node.js';
import { Camera } from '../src/core/camera.js';
import { EASINGS, cubicBezier, springEasing, resolveEasing, describeEasing } from '../src/core/easing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('choreography combinators: waitFor, chain, all, sequence, nested, and lazy c.* builders', () => {
  const tl = new Timeline({ fps: 60 });
  const a = new Node({ id: 'a', x: 0, opacity: 0 });
  const b = new Node({ id: 'b', y: 0, opacity: 0 });
  const cNode = new Node({ id: 'c', x: 0 });
  const dNode = new Node({ id: 'd', x: 0 });
  const cam = new Camera();
  tl.registerCamera(cam);

  // Verify lazy single-yield generators do NOT mutate timeline before runner consumes them
  const tlCheck = new Timeline({ fps: 60 });
  let ctxRef = null;
  let unconsumed = null;
  tlCheck.choreograph(function* (c) {
    ctxRef = c;
    unconsumed = c.to(a, { x: 50 }, { duration: 1 });
    assert.equal(tlCheck.tweens.length, 0);
    assert.equal(c.time, 0);
    assert.equal(c.fps, 60);
    assert.equal(c.timeline, tlCheck);
    const step = unconsumed.next();
    assert.equal(step.done, false);
    assert.equal(step.value[CHOREO_EFFECT], true);
    assert.equal(tlCheck.tweens.length, 0);
  });
  assert.ok(ctxRef);

  const times = {};
  tl.choreograph(function* (c) {
    times.t0 = c.time;
    yield* c.waitFor(0.5);
    times.afterWait = c.time;

    // all() forks from 0.5 and advances to max(0.5+1.0, 0.5+2.0) = 2.5
    yield* c.all(
      c.to(a, { x: 100 }, { duration: 1.0, ease: 'linear' }),
      function* (branch) {
        yield* branch.to(b, { y: 200 }, { duration: 2.0, ease: 'linear' });
      }
    );
    times.afterAll = c.time;

    // sequence(0.25, ...) starts branches at 2.5 + 0, 2.5 + 0.25, 2.5 + 0.5
    yield* c.sequence(
      0.25,
      c.to(cNode, { x: 10 }, { duration: 0.5, ease: 'linear' }),
      c.to(dNode, { x: 20 }, { duration: 0.5, ease: 'linear' }),
      c.set(a, { opacity: 1 })
    );
    times.afterSeq = c.time;

    // chain() runs sequentially
    yield* c.chain(
      c.waitFor(0.5),
      (branchCtx) => branchCtx.timeline.to(cNode, { x: 50 }, { duration: 0.5 })
    );
    times.afterChain = c.time;

    // Empty combinators leave cursor intact
    yield* all();
    yield* chain();
    yield* sequence(0.1);
    times.afterEmpty = c.time;

    yield* c.impact(cam, { trauma: 0.6, duration: 0.4 });
    times.afterImpact = c.time;
  });

  assert.equal(times.t0, 0);
  assert.equal(times.afterWait, 0.5);
  assert.equal(times.afterAll, 2.5);
  assert.equal(times.afterSeq, 3.25);
  assert.equal(times.afterChain, 4.25);
  assert.equal(times.afterEmpty, 4.25);
  assert.equal(times.afterImpact, 4.25); // impact does not advance cursor unless advance: true

  tl.bake();
  assert.equal(tl.cursor, 4.25);

  // Verify _choreoId and _choreoKey on all emitted ops
  for (const tw of tl.tweens) {
    assert.equal(tw._choreoId, 0);
    assert.match(tw._choreoKey, /^0:\d+$/);
  }
  for (const ev of tl.sfxEvents) {
    assert.equal(ev._choreoId, 0);
    assert.match(ev._choreoKey, /^0:\d+$/);
  }
});

test('choreography supports 2-arg & 4-arg c.action, 3-arg c.sfx, c.staggerTo, c.marker, c.chapter', () => {
  const tl = new Timeline({ fps: 60 });
  const targets = [new Node({ id: 'n0', x: 0 }), new Node({ id: 'n1', x: 0 }), new Node({ id: 'n2', x: 0 })];
  const actLog = [];

  tl.choreograph(function* (c) {
    yield* c.chapter('Mở đầu');
    yield* c.marker('intro_start');

    // 4-arg action: explicit start -> does NOT advance cursor unless advance: true
    yield* c.action(0.2, 0.5, (p) => actLog.push({ kind: '4arg', p }), { persist: false });
    assert.equal(c.time, 0);

    // 2-arg action without `at` -> advances cursor by duration
    yield* c.action((p) => actLog.push({ kind: '2arg', p }), { duration: 1.0 });
    assert.equal(c.time, 1.0);

    // 4-arg action with advance: true
    yield* c.action(1.0, 0.5, () => {}, { advance: true });
    assert.equal(c.time, 1.5);

    // staggerTo advances to 1.5 + (3-1)*0.1 + 0.5 = 2.2
    yield* c.staggerTo(targets, { x: 100 }, { stagger: 0.1, duration: 0.5 });
    assert.ok(Math.abs(c.time - 2.2) < 1e-12);

    // 3-arg sfx forms
    yield* c.sfx('whoosh'); // at current cursor 2.2
    yield* c.sfx('chime', 3.0, { pan: -0.4, volume: 0.5 });
    yield* c.sfx('pop', { at: 3.5, duration: 0.2, advance: true });
    assert.ok(Math.abs(c.time - 3.7) < 1e-12);

    yield* c.marker('done', { offset: 0.3, locked: true, metadata: { tag: 'end' } });
    yield* c.chapter('Kết luận', { offset: 0.3 });
  });

  assert.equal(tl.getMarker('intro_start').time, 0);
  assert.equal(tl.getMarker('done').time, 4.0);
  assert.equal(tl.getMarker('done').locked, true);
  assert.equal(tl.chapters.length, 2);
  assert.equal(tl.chapters[1]._choreoId, 0);
  assert.match(tl.chapters[1]._choreoKey, /^0:\d+$/);
  assert.equal(tl.actions.length, 3);
  assert.equal(tl.actions[0]._choreoId, 0);
  assert.equal(tl.sfxEvents.length, 3);
  assert.equal(tl.sfxEvents[0].time, 2.2);
  assert.equal(tl.sfxEvents[1].time, 3.0);
  assert.equal(tl.sfxEvents[1].pan, -0.4);
  assert.equal(tl.sfxEvents[2].time, 3.5);
});

test('Vietnamese NFC/NFD wordTimings cue matching, diacritics preservation, and RegExp /g/y safety', () => {
  const tl = new Timeline({ fps: 60 });

  // Mix NFC and NFD words with punctuation, repeated words, and tone minimal pairs
  const wordTimingsNfd = [
    { word: 'ma', start: 0.1, end: 0.25 },
    { word: 'mà', start: 0.3, end: 0.45 },
    { word: 'má', start: 0.5, end: 0.65 },
    { word: 'Đa\u0323o'.normalize('NFD'), start: 1.0, end: 1.3 },
    { word: 'ha\u0300m,'.normalize('NFD'), start: 1.32, end: 1.75 },
    { word: 'tiếp', start: 2.0, end: 2.3 },
    { word: 'tục', start: 2.32, end: 2.6 },
    { word: 'Đạo', start: 3.0, end: 3.25 },
    { word: 'hàm.', start: 3.28, end: 3.6 },
  ];

  // addVoice preserves track.wordTimings directly (and beatId) normalized to NFC
  tl.addVoice({
    time: 0.5,
    beatId: 'nhip_1',
    durationSec: 4.0,
    wordTimings: wordTimingsNfd,
  });
  assert.equal(tl.voiceTracks[0].beatId, 'nhip_1');
  assert.equal(tl.voiceTracks[0].wordTimings[3].word, 'Đạo');
  assert.equal(tl.voiceTracks[0].wordTimings[4].word, 'hàm,');

  // Strict diacritic preservation in normalizeCueText
  assert.notEqual(normalizeCueText('ma'), normalizeCueText('mà'));
  assert.notEqual(normalizeCueText('mà'), normalizeCueText('má'));
  assert.notEqual(normalizeCueText('má'), normalizeCueText('mả'));
  assert.notEqual(normalizeCueText('mả'), normalizeCueText('mã'));
  assert.notEqual(normalizeCueText('mã'), normalizeCueText('mạ'));
  assert.equal(normalizeCueText('Đa\u0323o ha\u0300m,'.normalize('NFD')), 'đạo hàm');

  // Tone-sensitive lookup
  assert.ok(Math.abs(resolveCueTimestamp(tl, 'ma').time - 0.6) < 1e-9);
  assert.ok(Math.abs(resolveCueTimestamp(tl, 'mà').time - 0.8) < 1e-9);
  assert.ok(Math.abs(resolveCueTimestamp(tl, 'má').time - 1.0) < 1e-9);

  // Multi-word phrase NFC vs NFD with punctuation and start/end edge
  const phraseStart = resolveCueTimestamp(tl, 'đạo hàm', { edge: 'start' });
  assert.ok(Math.abs(phraseStart.time - 1.5) < 1e-9);
  assert.equal(phraseStart.source, 'voice');

  const phraseEnd = resolveCueTimestamp(tl, 'đa\u0323o ha\u0300m'.normalize('NFD'), { edge: 'end' });
  assert.ok(Math.abs(phraseEnd.time - 2.25) < 1e-9);

  // Occurrence & after disambiguation
  const secondPhrase = resolveCueTimestamp(tl, 'đạo hàm', { occurrence: 2, edge: 'start' });
  assert.ok(Math.abs(secondPhrase.time - 3.5) < 1e-9);

  const afterMatch = resolveCueTimestamp(tl, 'đạo hàm', { after: 2.0 });
  assert.ok(Math.abs(afterMatch.time - 3.5) < 1e-9);

  // RegExp with /g and /y flags must NEVER skip tokens due to lastIndex mutation
  const stickyGlobalRe = /^tiếp$/gy;
  stickyGlobalRe.lastIndex = 5;
  const reRes = resolveCueTimestamp(tl, stickyGlobalRe);
  assert.ok(Math.abs(reRes.time - 2.5) < 1e-9);
  assert.equal(stickyGlobalRe.lastIndex, 5); // original RegExp untouched

  // Also test global RegExp matching multiple words consecutively
  const multiRe = /hàm/g;
  const re2 = resolveCueTimestamp(tl, multiRe, { occurrence: 2 });
  assert.ok(Math.abs(re2.time - 3.78) < 1e-9);
});

test('waitUntil strict, allowRewind, monotonic clamp, source precedence, and loud errors', () => {
  const tl = new Timeline({ fps: 60 });
  tl.loadBeats({
    chapters: [{ id: 'ch1', title: 'Chương 1', startSec: 0 }],
    beats: [{ id: 'b1', chapter: 'ch1', start: 0.5, end: 2.0, narration: 'Xin chào' }],
  });
  tl.addMarker('b1', 1.2); // marker shares name with beat 'b1' -> marker wins in 'auto'
  tl.addVoice({
    time: 0,
    beatId: 'b1',
    durationSec: 2.0,
    wordTimings: [{ word: 'chào', start: 0.8, end: 1.1 }],
  });

  // Precedence: marker > beat > chapter > voice
  assert.equal(resolveCueTimestamp(tl, 'b1').source, 'marker');
  assert.equal(resolveCueTimestamp(tl, 'b1').time, 1.2);
  assert.equal(resolveCueTimestamp(tl, 'b1', { source: 'beat', edge: 'end' }).time, 2.0);
  assert.equal(resolveCueTimestamp(tl, 'Chương 1').source, 'chapter');
  assert.equal(resolveCueTimestamp(tl, 'chào', { beatId: 'b1' }).time, 0.8);

  const observed = {};
  tl.choreograph(function* (c) {
    yield* c.waitFor(2.5);
    // Default monotonic clamp: cue at 1.2 < cursor 2.5 -> stays at 2.5
    yield* c.waitUntil('b1');
    observed.clamped = c.time;

    // allowRewind: true rewinds cursor to 1.2
    yield* c.waitUntil('b1', { allowRewind: true });
    observed.rewound = c.time;

    // Offset
    yield* c.waitUntil('b1', { offset: 0.5 });
    observed.withOffset = c.time;
  });

  assert.equal(observed.clamped, 2.5);
  assert.equal(observed.rewound, 1.2);
  assert.equal(observed.withOffset, 1.7);

  // strict: true throws RangeError when cue resolves before cursor
  assert.throws(
    () =>
      runChoreography(tl, function* (c) {
        yield* c.waitFor(2.0);
        yield* c.waitUntil('b1', { strict: true });
      }),
    RangeError
  );

  // Loud errors for invalid inputs and missing cues
  assert.throws(() => runChoreography(tl, function* () { yield* waitFor(-0.1); }), RangeError);
  assert.throws(() => runChoreography(tl, function* () { yield* waitFor(NaN); }), TypeError);
  assert.throws(() => runChoreography(tl, function* () { yield* sequence(-1); }), RangeError);
  assert.throws(() => runChoreography(tl, function* () { yield* sequence('1'); }), TypeError);
  assert.throws(() => runChoreography(tl, function* () { yield* waitUntil('không_tồn_tại'); }), Error);
  assert.throws(() => runChoreography(tl, function* () { yield* waitUntil(''); }), TypeError);
  assert.throws(() => runChoreography(tl, function* () { yield* waitUntil('b1', { source: 'bogus' }); }), RangeError);
  assert.throws(() => runChoreography(tl, function* () { yield* waitUntil('b1', { edge: 'mid' }); }), RangeError);
  assert.throws(() => runChoreography(tl, function* () { yield* waitUntil('chào', { occurrence: 5 }); }), RangeError);

  // Reject Promises, thenables, async functions, async generators, and invalid tasks
  assert.throws(() => runChoreography(tl, async function* () {}), TypeError);
  assert.throws(() => runChoreography(tl, async () => {}), TypeError);
  assert.throws(() => runChoreography(tl, Promise.resolve()), TypeError);
  assert.throws(() => runChoreography(tl, { then() {} }), TypeError);
  assert.throws(() => runChoreography(tl, 42), TypeError);
  assert.throws(() => runChoreography(tl, function* () { yield Promise.resolve(); }), TypeError);
  assert.throws(() => runChoreography(tl, function* () { yield* all(Promise.resolve()); }), TypeError);
  assert.throws(() => runChoreography(tl, function* () { yield 123; }), TypeError);
});

test('Timeline.choreograph defer/idempotent bake, shiftAfter, recompileChoreographies, durationOverride & easing persistence', () => {
  const tl = new Timeline({ fps: 60, duration: 5.0 });
  const box = new Node({ id: 'box', x: 0 });
  const manualBox = new Node({ id: 'manual', x: 0 });

  tl.addMarker('m1', 1.5);
  tl.addMarker('locked_end', 4.0, { locked: true });
  tl.loadBeats([{ id: 'b1', start: 2.0, end: 3.0, narration: 'Beat 1' }]);
  tl.addVoice({ time: 2.0, durationSec: 1.5, text: 'Hello' });
  tl.addBgm({ time: 2.0, end: 4.5, loop: false, audioPath: 'bgm.mp3' });
  tl.addChapter('Manual Ch', 2.0);

  // Manual non-choreo op at 2.0..3.0
  tl.to(manualBox, { x: 100 }, { at: 2.0, duration: 1.0, ease: 'linear' });

  // Deferred choreography
  let compileCount = 0;
  tl.choreograph(
    function* (c) {
      compileCount++;
      yield* c.waitUntil('m1');
      yield* c.to(box, { x: 200 }, { duration: 1.0, ease: 'linear' });
    },
    { defer: true }
  );

  // Not compiled yet because defer: true
  assert.equal(compileCount, 0);
  assert.equal(tl.tweens.length, 1);

  // First bake compiles once; second bake is idempotent
  tl.bake();
  assert.equal(compileCount, 1);
  assert.equal(tl.tweens.length, 2);
  tl.bake();
  assert.equal(compileCount, 1);
  assert.equal(tl.tweens.length, 2);

  const choreoTween = tl.tweens.find((t) => t._choreoKey != null);
  assert.equal(choreoTween._choreoKey, '0:0');

  // Override easing on choreo tween before ripple shift
  tl.setTweenEasing('0:0', 'cubic-bezier(0.2, 0.8, 0.2, 1)');
  assert.equal(choreoTween.easeName, 'cubic-bezier(0.2, 0.8, 0.2, 1)');

  // Ripple update m1 from 1.5 -> 4.0 (delta = +2.5)
  tl.updateMarker('m1', 4.0, { ripple: true });
  assert.equal(compileCount, 2);

  // Non-choreo op shifted 2.0..3.0 -> 4.5..5.5
  const manualTween = tl.tweens.find((t) => t._choreoId == null);
  assert.ok(Math.abs(manualTween.start - 4.5) < 1e-9);
  assert.ok(Math.abs(manualTween.end - 5.5) < 1e-9);

  // Locked marker did NOT shift
  assert.equal(tl.getMarker('locked_end').time, 4.0);

  // Beat, voice, bgm, chapter shifted by +2.5
  assert.ok(Math.abs(tl.beat('b1').start - 4.5) < 1e-9);
  assert.ok(Math.abs(tl.voiceTracks[0].time - 4.5) < 1e-9);
  assert.ok(Math.abs(tl.bgmTracks[0].time - 4.5) < 1e-9);
  assert.ok(Math.abs(tl.bgmTracks[0].end - 7.0) < 1e-9);
  assert.ok(Math.abs(tl.chapters[0].time - 4.5) < 1e-9);

  // Choreo tween re-locked to m1 = 4.0..5.0 AND preserved easing override!
  const recompiledChoreoTween = tl.tweens.find((t) => t._choreoKey === '0:0');
  assert.ok(Math.abs(recompiledChoreoTween.start - 4.0) < 1e-9);
  assert.ok(Math.abs(recompiledChoreoTween.end - 5.0) < 1e-9);
  assert.equal(recompiledChoreoTween.easeName, 'cubic-bezier(0.2, 0.8, 0.2, 1)');

  // durationOverride expanded automatically past original 5.0!
  assert.ok(tl.durationOverride >= 7.0);

  // shiftAfter before t = 0 throws RangeError
  assert.throws(() => tl.shiftAfter(1.0, -2.0), RangeError);
  assert.throws(() => tl.updateMarker('nonexistent', 1.0), RangeError);

  // Marker management helpers
  assert.equal(tl.hasMarker('m1'), true);
  assert.equal(tl.listMarkers().length, 2);
  assert.equal(tl.removeMarker('m1'), true);
  assert.equal(tl.hasMarker('m1'), false);
});

test('exportTimings / loadTimings round-trip and setTweenEasing validation', () => {
  const buildTl = () => {
    const tl = new Timeline({ fps: 60 });
    const box = new Node({ id: 'box', x: 0 });
    tl.addMarker('cue_a', 1.0);
    tl.loadBeats([{ id: 'b1', start: 0, end: 2, narration: 'Xin chào' }]);
    tl.addChapter('Phần 1', 0);
    tl.choreograph(function* (c) {
      yield* c.waitUntil('cue_a');
      yield* c.to(box, { x: 100 }, { duration: 1.0, ease: 'linear' });
    });
    tl.bake();
    return { tl, box };
  };

  const { tl: tl1 } = buildTl();
  tl1.updateMarker('cue_a', 2.0, { ripple: false });
  tl1.setTweenEasing('0:0', 'spring(320, 22, 1)');
  const patch = tl1.exportTimings();
  const serialized = JSON.parse(JSON.stringify(patch));

  assert.equal(serialized.version, 1);
  assert.equal(serialized.markers[0].time, 2.0);
  assert.equal(serialized.tweens[0].choreoKey, '0:0');
  assert.equal(serialized.tweens[0].easeSpec.kind, 'spring');

  // Apply patch to a fresh timeline
  const { tl: tl2, box: box2 } = buildTl();
  tl2.loadTimings(serialized);

  assert.equal(tl2.getMarker('cue_a').time, 2.0);
  assert.equal(tl2.tweens[0].start, 2.0);
  assert.equal(tl2.tweens[0].easeName, 'spring(320, 22, 1)');
  tl2.evaluateFrame(150); // t = 2.5 -> midpoint of spring(320, 22, 1)
  assert.ok(box2.x > 50);

  assert.throws(() => tl2.setTweenEasing('missing:0', 'linear'), RangeError);
  assert.throws(() => tl2.setTweenEasing(999, 'linear'), RangeError);
  assert.throws(() => tl2.setTweenEasing({}, 'linear'), TypeError);
});

test('seek invariance (0 -> 500 -> 120 -> 500) executes zero generators during frame evaluation', () => {
  const tl = new Timeline({ fps: 60 });
  const box = new Node({ id: 'seekBox', x: 0, y: 0 });
  let generatorInvocations = 0;

  tl.addVoice({
    time: 0,
    durationSec: 10,
    wordTimings: [
      { word: 'bắt', start: 1.0, end: 1.2 },
      { word: 'đầu', start: 1.2, end: 1.5 },
      { word: 'biến', start: 3.0, end: 3.3 },
      { word: 'đổi', start: 3.3, end: 3.6 },
    ],
  });

  tl.choreograph(function* (c) {
    generatorInvocations++;
    yield* c.waitUntil('bắt đầu');
    yield* c.to(box, { x: 300 }, { duration: 1.5, ease: 'power2.out' });
    yield* c.waitUntil('biến đổi');
    yield* c.to(box, { y: 400 }, { duration: 2.0, ease: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
  });

  tl.bake();
  assert.equal(generatorInvocations, 1);

  tl.evaluateFrame(0);
  const f0 = { x: box.x, y: box.y };

  tl.evaluateFrame(500);
  const f500First = { x: box.x, y: box.y };

  tl.evaluateFrame(120);
  const f120 = { x: box.x, y: box.y };

  tl.evaluateFrame(500);
  const f500Second = { x: box.x, y: box.y };

  assert.deepEqual(f0, { x: 0, y: 0 });
  assert.ok(f120.x > 0 && f120.x < 300 && f120.y === 0);
  assert.deepEqual(f500First, { x: 300, y: 400 });
  assert.deepEqual(f500Second, f500First);
  assert.equal(generatorInvocations, 1);
  assert.equal(tl._evalCount, 4);
});

test('easing _easeSpec metadata, resolveEasing CSS/spring/object parsing, strict whitespace rejection, and describeEasing round-trip', () => {
  // Non-enumerable & frozen _easeSpec
  const cb = cubicBezier(0.2, 0.8, 0.2, 1);
  const cbDesc = Object.getOwnPropertyDescriptor(cb, '_easeSpec');
  assert.equal(cbDesc.enumerable, false);
  assert.equal(cbDesc.writable, false);
  assert.ok(Object.isFrozen(cb._easeSpec));
  assert.deepEqual(cb._easeSpec, { kind: 'cubicBezier', x1: 0.2, y1: 0.8, x2: 0.2, y2: 1 });

  const sp = springEasing({ stiffness: 300, damping: 24, mass: 1.2, overshootClamping: true });
  const spDesc = Object.getOwnPropertyDescriptor(sp, '_easeSpec');
  assert.equal(spDesc.enumerable, false);
  assert.ok(Object.isFrozen(sp._easeSpec));
  assert.equal(sp._easeSpec.kind, 'spring');
  assert.equal(sp._easeSpec.stiffness, 300);

  // Preset metadata
  assert.equal(EASINGS.smooth._easeSpec.kind, 'preset');
  assert.equal(EASINGS.smooth._easeSpec.name, 'smooth');
  assert.equal(EASINGS.smooth._easeSpec.x1, 0.42);
  assert.equal(EASINGS.spring._easeSpec.kind, 'preset');
  assert.equal(EASINGS.spring._easeSpec.stiffness, 280);
  assert.equal(EASINGS['power3.inOut']._easeSpec.kind, 'preset');

  // CSS string & descriptor object parsing
  const cbParsed = resolveEasing('cubic-bezier(0.2, 0.8, 0.2, 1)');
  assert.ok(Math.abs(cbParsed(0.5) - cb(0.5)) < 1e-12);
  const cbCamel = resolveEasing('cubicBezier(0.2, 0.8, 0.2, 1)');
  assert.ok(Math.abs(cbCamel(0.5) - cb(0.5)) < 1e-12);

  const spParsed2 = resolveEasing('spring(300, 24)');
  assert.equal(spParsed2._easeSpec.mass, 1);
  const spParsed3 = resolveEasing('spring(300, 24, 1.5)');
  assert.equal(spParsed3._easeSpec.mass, 1.5);

  const objCb = resolveEasing({ type: 'cubicBezier', x1: 0.2, y1: 0.8, x2: 0.2, y2: 1 });
  assert.ok(Math.abs(objCb(0.5) - cb(0.5)) < 1e-12);
  const objSp = resolveEasing({ kind: 'spring', stiffness: 300, damping: 24 });
  assert.equal(objSp._easeSpec.stiffness, 300);
  const objPreset = resolveEasing({ kind: 'preset', name: 'snappy' });
  assert.equal(objPreset, EASINGS.snappy);

  // Strict whitespace / empty capture rejection + RangeError / Error checks
  for (const badExpr of [
    'cubic-bezier( , 0.8, 0.2, 1)',
    'cubic-bezier(, 0.8, 0.2, 1)',
    'cubic-bezier(0.2, 0.8, 0.2, )',
    'cubic-bezier(0.2, abc, 0.2, 1)',
    'cubic-bezier(-0.1, 0, 0.2, 1)',
    'cubic-bezier(0.2, 0, 1.2, 1)',
    'spring(280, )',
    'spring(280, 20, )',
    'spring(0, 20)',
    'spring(280, -5)',
  ]) {
    assert.throws(() => resolveEasing(badExpr), RangeError, `Expected RangeError for "${badExpr}"`);
  }
  assert.throws(() => resolveEasing('totally_unknown'), /Unknown easing preset/);
  assert.throws(() => resolveEasing({ kind: 'unknown' }), TypeError);

  // describeEasing round-trip
  for (const input of [
    'power3.inOut',
    'smooth',
    'spring',
    'cubic-bezier(0.25, 0.1, 0.25, 1)',
    'spring(310, 18, 1.2)',
    cubicBezier(0.1, 0.9, 0.2, 1),
    springEasing({ stiffness: 250, damping: 16 }),
  ]) {
    const desc = describeEasing(input);
    const roundTripped = resolveEasing(desc);
    assert.ok(Math.abs(roundTripped(0.4) - resolveEasing(input)(0.4)) < 1e-12);
  }
  assert.deepEqual(describeEasing((t) => t * t), { kind: 'custom', name: 'custom' });
});

test('Constitutional Laws 1, 4, 6 static hygiene on choreography.js, timeline.js, and easing.js', () => {
  for (const relPath of ['src/core/choreography.js', 'src/core/timeline.js', 'src/core/easing.js']) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.equal(/\bMath\.random\s*\(/.test(src), false, `${relPath} must not call Math.random()`);
    assert.equal(/\bDate\.now\s*\(/.test(src), false, `${relPath} must not call Date.now()`);
    assert.equal(/\bGeorgia\b/.test(src), false, `${relPath} must not reference Georgia`);
    assert.equal(/['"]node:/.test(src), false, `${relPath} must remain browser-safe (zero static node:* imports)`);
  }
});

test('negative deltaSec shiftAfter, captureTimingSnapshot/restoreTimingSnapshot zero-drift + _sfxTargets, and waitUntil beatId track-overlap fallback', () => {
  const tl = new Timeline({ fps: 60, duration: 6.0, autoSpatialPan: true });
  const targetA = new Node({ id: 'targetA', x: -720, y: 0 });
  const manual = new Node({ id: 'manual', x: 0 });
  const voiceNode = new Node({ id: 'voiceNode', opacity: 0 });

  tl.addMarker('pivot', 2.0);
  tl.addMarker('later_m', 3.0);
  tl.addMarker('locked_m', 4.5, { locked: true });
  tl.loadBeats([
    { id: 'b1', start: 0.5, end: 1.5, narration: 'Đầu' },
    { id: 'b2', start: 2.5, end: 4.0, narration: 'Sau' },
  ]);
  // Track WITHOUT explicit track.beatId: must match b2 via trackOverlapsBeat
  tl.addVoice({
    time: 2.6,
    durationSec: 1.2,
    wordTimings: [
      { word: 'điểm'.normalize('NFC'), start: 0.1, end: 0.35 },
      { word: 'cực'.normalize('NFC'), start: 0.4, end: 0.58 },
      { word: 'trị'.normalize('NFC'), start: 0.6, end: 0.8 },
    ],
  });
  tl.addBgm({ time: 2.5, end: 5.0, loop: false, audioPath: 'pad.mp3' });
  tl.addChapter('Phần hai'.normalize('NFC'), 2.8);
  tl.to(manual, { x: 120 }, { at: 2.5, duration: 1.0, ease: 'linear' });
  tl.sfx('chime', 2.4, { target: targetA });

  tl.choreograph(function* (c) {
    yield* c.waitUntil('cực trị', { beatId: 'b2' });
    yield* c.to(voiceNode, { opacity: 1 }, { duration: 0.5, ease: 'linear' });
  });

  // Verify beatId track-overlap resolved 2.6 + 0.4 = 3.0s
  const choreoTweenBefore = tl.tweens.find((t) => t._choreoKey != null);
  assert.ok(Math.abs(choreoTweenBefore.start - 3.0) < 1e-9, `Expected waitUntil beatId overlap at 3.0s, got ${choreoTweenBefore.start}`);

  // Capture snapshot prior to simulated multi-step drag (left then right then forward)
  const snap = tl.captureTimingSnapshot();
  tl.updateMarker('pivot', 1.2, { ripple: true }); // negative delta -0.8s
  assert.ok(Math.abs(tl.getMarker('later_m').time - 2.2) < 1e-9);
  assert.equal(tl.getMarker('locked_m').time, 4.5, 'locked marker must not shift on negative deltaSec');
  assert.ok(Math.abs(tl.beat('b2').start - 1.7) < 1e-9);
  assert.ok(Math.abs(tl.voiceTracks[0].time - 1.8) < 1e-9);
  assert.ok(Math.abs(tl.bgmTracks[0].time - 1.7) < 1e-9);
  assert.ok(Math.abs(tl.chapters[0].time - 2.0) < 1e-9);
  const manualAfterNeg = tl.tweens.find((t) => t._choreoId == null);
  assert.ok(Math.abs(manualAfterNeg.start - 1.7) < 1e-9);
  assert.ok(Math.abs(tl.sfxEvents[0].time - 1.6) < 1e-9);
  const choreoAfterNeg = tl.tweens.find((t) => t._choreoKey != null);
  assert.ok(Math.abs(choreoAfterNeg.start - 2.2) < 1e-9);

  // Drag right (+0.5 from original) then back to original: restoreTimingSnapshot prevents cumulative drift & durationOverride inflation
  tl.restoreTimingSnapshot(snap);
  tl.updateMarker('pivot', 2.8, { ripple: true });
  tl.restoreTimingSnapshot(snap);
  tl.updateMarker('pivot', 2.0, { ripple: true });
  tl.bake();

  assert.ok(Math.abs(tl.getMarker('pivot').time - 2.0) < 1e-9);
  assert.ok(Math.abs(tl.getMarker('later_m').time - 3.0) < 1e-9);
  assert.ok(Math.abs(tl.beat('b2').start - 2.5) < 1e-9);
  assert.equal(tl.durationOverride, 6.0, 'durationOverride must not inflate after restoring snapshot and returning to original time');

  // Verify _sfxTargets WeakMap survived capture/restore
  assert.equal(tl._sfxTargets.get(tl.sfxEvents[0]), targetA);
  const graph = tl.toAudioEventGraph();
  assert.equal(graph.sfxEvents.length, 1);
  assert.ok(Math.abs(graph.sfxEvents[0].time - 2.4) < 1e-9);
  assert.ok(graph.sfxEvents[0].pan < -0.1, `Expected preserved _sfxTargets spatial pan < -0.1, got ${graph.sfxEvents[0].pan}`);
});
