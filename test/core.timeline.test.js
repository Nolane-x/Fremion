import test from 'node:test';
import assert from 'node:assert/strict';
import { Timeline } from '../src/core/timeline.js';
import { Node } from '../src/core/node.js';
import { Camera } from '../src/core/camera.js';

test('Timeline auto-registers targets, invalidates _baked on mutation, and freezes overlapping tween baselines', () => {
  const tl = new Timeline({ fps: 60 });
  const target = new Node({ id: 'box', x: 0, y: 0 });

  tl.to(target, { x: 100 }, { at: 0, duration: 2, ease: 'linear' });
  tl.evaluate(60); // 1s -> x = 50
  assert.equal(target.x, 50);

  // Add overlapping tween AFTER initial bake/evaluate; must invalidate _baked and freeze from=100
  tl.to(target, { x: 200 }, { at: 1, duration: 2, ease: 'linear' });
  assert.equal(tl._baked, false);

  // Evaluate at frame 90 (t = 1.5s):
  // Tween 2 has frozen from=100, to=200 -> 25% of [1, 3] = 125 (NOT mid-flight 50->200 = 87.5!)
  tl.evaluate(90);
  assert.equal(target.x, 125);

  // Seek backward to frame 30 (t = 0.5s): Tween 1 at 25% -> 25
  tl.evaluate(30);
  assert.equal(target.x, 25);

  // Seek back to frame 90 -> still exact 125
  tl.evaluate(90);
  assert.equal(target.x, 125);
});

test('Timeline interpolates CSS colors cleanly and holds discrete strings without transient 0', () => {
  const tl = new Timeline({ fps: 60 });
  const node = new Node({ id: 'label' });
  node.color = '#000000';
  node.mode = 'alpha';

  tl.to(node, { color: '#ffffff', mode: 'omega' }, { at: 0, duration: 1, ease: 'linear' });
  tl.bake();

  // At rawP = 0.25 (< 0.5): discrete string must hold 'alpha', NOT 0!
  tl.evaluate(15);
  assert.equal(node.mode, 'alpha');
  assert.equal(node.color, '#404040');

  // At rawP = 0.5: switches to 'omega' and mid-gray color
  tl.evaluate(30);
  assert.equal(node.mode, 'omega');
  assert.equal(node.color, '#808080');
});

test('Timeline interleaves tweens and actions chronologically and honors persist: true / false', () => {
  const tl = new Timeline({ fps: 60 });
  const obj = { val: 0, log: [] };

  // At t=0..1: tween val 0 -> 10
  tl.to(obj, { val: 10 }, { at: 0, duration: 1, ease: 'linear' });

  // Action at t=0.5..1.5 reading obj.val (demonstrating interleaved execution order!)
  const observed = [];
  tl.action((p, t) => {
    observed.push({ p, t, val: obj.val });
  }, { at: 0.5, duration: 1, persist: true });

  // Tween at t=1.5..2.5: val 10 -> 20
  tl.to(obj, { val: 20 }, { at: 1.5, duration: 1, ease: 'linear' });

  // Non-persisting action at t=0..0.5
  let tempCalls = 0;
  tl.action(() => {
    tempCalls++;
  }, { at: 0, duration: 0.5, persist: false });

  tl.bake();

  // At frame 180 (t = 3.0s >= end of both actions):
  // - persist: true MUST be called with progress = 1
  // - persist: false MUST NOT be called past its end
  tl.evaluate(180);
  assert.equal(tempCalls, 0);
  assert.equal(observed.length, 1);
  assert.equal(observed[0].p, 1);
  assert.equal(observed[0].t, 3);
  // Since op 1 (tween to 10) finished before action (start=0.5), obj.val was 10 when action ran (before tween at start=1.5)
  assert.equal(observed[0].val, 10);
});

test('Timeline.impact uses 1/fps offset and getDuration accounts for finite audio tracks', () => {
  const tl = new Timeline({ fps: 30 });
  const cam = new Camera();
  tl.registerCamera(cam);

  tl.impact(cam, { at: 1, trauma: 0.8, duration: 0.5, sfx: 'impact' });
  const decayTween = tl.tweens.find((tw) => tw.duration > 0);
  assert.ok(Math.abs(decayTween.start - (1 + 1 / 30)) < 1e-12);

  // Looping open-ended BGM (end: null, loop: true) must NOT inflate duration or yield Infinity/NaN
  tl.addBgm({ audioPath: 'bgm.mp3', time: 0, end: null, loop: true });
  tl.addVoice({ audioPath: 'vo.wav', time: 2, adapterResult: { audioPath: 'vo.wav', durationSec: 4.5, sampleRate: 48000 } });
  tl.sfx({ preset: 'chime', duration: 0.8 }, 7.0);

  assert.equal(tl.getDuration(), 7.8);

  // Finite BGM end extends duration
  tl.addBgm({ audioPath: 'outro.wav', time: 7, end: 10.5, loop: false });
  assert.equal(tl.getDuration(), 10.5);
});

test('Timeline.loadBeats normalizes NFC Vietnamese & DirectorBrief chapters, and toAudioEventGraph emits canonical contract', () => {
  const tl = new Timeline({ fps: 60, seed: 55 });
  // Decomposed NFD string for "NGHỊCH LÝ" & "Định lý"
  const nfdTitle = 'NGHI\u0323CH LY\u0301'.normalize('NFD');
  const nfdNarration = 'Đi\u0323nh ly\u0301'.normalize('NFD');

  tl.loadBeats({
    chapters: [{ id: 'ch1', title: nfdTitle, startSec: 0 }],
    beats: [
      { id: 'b1', chapter: 'ch1', start: 0, end: 2.5, narration: nfdNarration },
      { id: 'b2', chapter: 'ch1', start: 2.5, end: 5.0, narration: 'Tiếp tục' },
    ],
  });

  // Chapter registered ONCE with resolved NFC title, not raw 'ch1' ID
  assert.equal(tl.chapters.length, 1);
  assert.equal(tl.chapters[0].title, nfdTitle.normalize('NFC'));
  assert.equal(tl.beat('b1').text, nfdNarration.normalize('NFC'));

  // Legacy sfx / voice / bgm inputs normalize cleanly in toAudioEventGraph()
  tl.sfx({ id: 'whoosh', gain: 0.6, pitch: 1.2, pan: -0.5 }, 1.0);
  tl.addVoice({ src: 'voice_01.wav', start: 0.5, gain: 0.9, durationSec: 2.0 });
  tl.addBgm({ src: 'music.mp3', start: 0, gain: 0.15, duckTo: 0.25, loop: true });

  const graph = tl.toAudioEventGraph();
  assert.equal(graph.sampleRate, 48000);
  assert.equal(graph.channels, 2);
  assert.equal(graph.sfxEvents[0].preset, 'whoosh');
  assert.equal(graph.sfxEvents[0].volume, 0.6);
  assert.equal(graph.sfxEvents[0].pan, -0.5);
  assert.ok(Number.isInteger(graph.sfxEvents[0].seed));
  assert.equal(graph.voiceTracks[0].audioPath, 'voice_01.wav');
  assert.equal(graph.voiceTracks[0].time, 0.5);
  assert.equal(graph.bgmTracks[0].audioPath, 'music.mp3');
  assert.equal(graph.bgmTracks[0].duckTo, 0.25);
});

test('Timeline.loadBeats normalizes NFD ch.id, chaptersMeta keys, and b.id without duplicate chapters', () => {
  const nfdId = 'chương_1'.normalize('NFD');
  const nfcId = nfdId.normalize('NFC');
  const nfdBeatId = 'nhịp_1'.normalize('NFD');

  const tl1 = new Timeline({ fps: 60 });
  tl1.loadBeats({
    chapters: [{ id: nfdId, title: 'CHƯƠNG 1: GIỚI HẠN', startSec: 0 }],
    beats: [{ id: nfdBeatId, chapter: nfdId, start: 0, end: 2, narration: 'Mở đầu' }],
  });
  assert.equal(tl1.chapters.length, 1);
  assert.equal(tl1.chapters[0].title, 'CHƯƠNG 1: GIỚI HẠN');
  assert.equal(tl1.beat(nfdBeatId).id, nfdBeatId.normalize('NFC'));
  assert.equal(tl1.beat(nfdBeatId.normalize('NFC')).start, 0);
  tl1.atBeat(nfdBeatId, 0.5);
  assert.equal(tl1.cursor, 0.5);

  const tl2 = new Timeline({ fps: 60 });
  tl2.loadBeats(
    [{ id: 'b1', chapter: nfcId, start: 1, end: 3, narration: 'Test' }],
    { [nfdId]: { title: 'CHƯƠNG MAP', startSec: 1 } }
  );
  assert.equal(tl2.chapters.length, 1);
  assert.equal(tl2.chapters[0].title, 'CHƯƠNG MAP');
});

test('Timeline.evaluateTime fires persist: false actions reliably on IEEE-754 exact end frames', () => {
  const tl = new Timeline({ fps: 60 });
  let calls = 0;
  let lastProgress = null;
  tl.action((p) => {
    calls++;
    lastProgress = p;
  }, { at: 0.3, duration: 0.6, persist: false });

  // Frame 54 -> t = 54/60 = 0.9, whereas 0.3 + 0.6 = 0.8999999999999999
  tl.evaluateFrame(54);
  assert.equal(calls, 1);
  assert.equal(lastProgress, 1);

  calls = 0;
  tl.evaluateFrame(55);
  assert.equal(calls, 0);
});

test('Timeline normalizes scale into scaleX/scaleY on Node targets without frame-60 reset/snap', () => {
  const tl = new Timeline({ fps: 60 });
  const node = new Node({ id: 'hero', scale: 1 });

  tl.to(node, { scaleX: 3 }, { at: 0, duration: 1, ease: 'linear' });
  tl.to(node, { scale: 1 }, { at: 1, duration: 1, ease: 'linear' });
  tl.bake();

  tl.evaluateFrame(60);
  assert.equal(node.scaleX, 3);
  assert.equal(node.scaleY, 1);

  tl.evaluateFrame(90);
  assert.equal(node.scaleX, 2);
  assert.equal(node.scaleY, 1);

  tl.evaluateFrame(120);
  assert.equal(node.scaleX, 1);
  assert.equal(node.scaleY, 1);

  // Reverse direction: scale -> scaleX
  const tl2 = new Timeline({ fps: 60 });
  const node2 = new Node({ id: 'hero2', scale: 1 });
  tl2.to(node2, { scale: 2 }, { at: 0, duration: 1, ease: 'linear' });
  tl2.to(node2, { scaleX: 4 }, { at: 1, duration: 1, ease: 'linear' });
  tl2.evaluateFrame(90);
  assert.equal(node2.scaleX, 3);
  assert.equal(node2.scaleY, 2);

  // Timeline.set({ scale }) on Node and plain object { scale } remain intact
  const tl3 = new Timeline({ fps: 60 });
  const node3 = new Node({ id: 'hero3' });
  const plain = { scale: 1 };
  tl3.set(node3, { scale: 2.5 }, { at: 0.5 });
  tl3.to(plain, { scale: 5 }, { at: 0, duration: 1, ease: 'linear' });
  tl3.evaluateFrame(30);
  assert.equal(node3.scaleX, 2.5);
  assert.equal(node3.scaleY, 2.5);
  assert.equal(plain.scale, 3);
});

test('Timeline.action supports 4-arg overload (start, duration, fn, opts) alongside (fn, opts)', () => {
  const tl = new Timeline({ fps: 60 });
  const node = new Node({ id: 'act_target', x: 0 });
  tl.registerTarget(node);

  // 4-arg overload: explicit start & duration should not advance cursor unless advance: true
  tl.action(0, 59 / 60, (p) => {
    node.x = p * 100;
  }, { persist: true });
  assert.equal(tl.cursor, 0);
  assert.ok(tl.getDuration() >= 1);

  // Interleaved 2-arg overload advances cursor normally
  const log = [];
  tl.action((p, t) => {
    log.push({ p, t });
  }, { duration: 0.5, persist: false });
  assert.equal(tl.cursor, 0.5);

  tl.bake();
  tl.evaluateFrame(0);
  assert.equal(node.x, 0);

  tl.evaluateFrame(59);
  assert.equal(node.x, 100);

  // Backward seek invariance
  tl.evaluateFrame(0);
  assert.equal(node.x, 0);
  tl.evaluateFrame(59);
  assert.equal(node.x, 100);

  // Explicit advance: true on 4-arg overload
  const tl2 = new Timeline({ fps: 60 });
  tl2.action(0.5, 1.5, () => {}, { advance: true });
  assert.equal(tl2.cursor, 2.0);

  // Validation errors on invalid 4-arg calls
  assert.throws(() => tl2.action(NaN, 1, () => {}), RangeError);
  assert.throws(() => tl2.action(0, 'bad', () => {}), TypeError);
  assert.throws(() => tl2.action(0, 1, 'not-a-fn'), TypeError);
  assert.throws(() => tl2.action('bad'), TypeError);
});

test('Timeline exportTimings/loadTimings support fps & voiceTracks, preserve action.label, and honor sfx opts', () => {
  const tl = new Timeline({ fps: 60, duration: 4.0 });
  tl.loadBeats([
    { id: 'b1', start: 0, end: 1.5, text: 'Nhịp một'.normalize('NFC') },
    { id: 'b2', start: 2.0, end: 3.5, text: 'Nhịp hai'.normalize('NFC') },
  ]);
  tl.addVoice({ beatId: 'b1', time: 0.1, durationSec: 1.1, volume: 0.9, audioPath: 'vo1.wav' });
  tl.addVoice({ beatId: 'b2', time: 2.1, durationSec: 1.0, volume: 0.85, audioPath: 'vo2.wav' });

  const target = new Node({ id: 'vo_synced', x: 0 });
  tl.action(0, 1.0, () => {}, { label: 'wp_01_dwell', target });
  assert.equal(tl.actions[0].label, 'wp_01_dwell');

  tl.sfx('chime', 0.5, { offset: 0.25, volume: 0.42, duration: 0.6 });
  const graph = tl.toAudioEventGraph();
  assert.equal(graph.sfxEvents[0].time, 0.75);
  assert.equal(graph.sfxEvents[0].volume, 0.42);
  assert.equal(graph.sfxEvents[0].sfxDuration, 0.6);
  assert.equal(graph.voiceTracks[0].durationSec, 1.1);
  assert.equal(graph.voiceTracks[0].beatId, 'b1');

  const exported = tl.exportTimings();
  assert.equal(exported.fps, 60);
  assert.equal(exported.voiceTracks.length, 2);
  assert.equal(exported.voiceTracks[0].beatId, 'b1');
  assert.equal(exported.voiceTracks[0].time, 0.1);

  assert.throws(() => tl.loadTimings({ fps: 0 }), RangeError);
  assert.throws(() => tl.loadTimings({ voiceTracks: 'bad' }), TypeError);
  assert.throws(() => tl.loadTimings({ voiceTracks: [{ time: -1 }] }), RangeError);

  const snap = tl.captureTimingSnapshot();
  tl.loadTimings({
    fps: 30,
    voiceTracks: [
      { beatId: 'b1', time: 0.35, durationSec: 1.25, volume: 0.8 },
    ],
  });
  assert.equal(tl.fps, 30);
  assert.equal(tl.voiceTracks[0].time, 0.35);
  assert.equal(tl.voiceTracks[0].durationSec, 1.25);
  assert.equal(tl.voiceTracks[0].volume, 0.8);

  tl.restoreTimingSnapshot(snap);
  assert.equal(tl.fps, 60);
  assert.equal(tl.voiceTracks[0].time, 0.1);

  // Positive durationSec must not be masked by 0 on the sibling field
  const tlDur = new Timeline({ fps: 60 });
  tlDur.addVoice({ time: 1.5, durationSec: 2.0, adapterResult: { audioPath: 'vo.wav', durationSec: 0 } });
  assert.equal(tlDur.getDuration(), 3.5);
  assert.equal(tlDur.toAudioEventGraph().voiceTracks[0].durationSec, 2.0);
});
