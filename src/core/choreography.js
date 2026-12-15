/**
 * Voice-Locked Generator Choreography DSL
 * Deterministic synchronous generator combinators (all, chain, sequence, waitFor, waitUntil)
 * that compile flatly into Timeline ops with strict Vietnamese NFC cue/wordTimings resolution.
 */

export const CHOREO_EFFECT = Symbol.for('fremion.choreo.effect');

const TIME_EPS = 1e-9;
const VALID_CUE_SOURCES = new Set(['auto', 'marker', 'beat', 'chapter', 'voice']);
const VALID_CUE_EDGES = new Set(['start', 'end']);
const EDGE_PUNCT_RE = /^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu;

function isThenable(val) {
  return val !== null && (typeof val === 'object' || typeof val === 'function') && typeof val.then === 'function';
}

function isAsyncFunction(fn) {
  const ctorName = fn?.constructor?.name;
  return ctorName === 'AsyncFunction' || ctorName === 'AsyncGeneratorFunction';
}

function isAsyncOnlyIterable(val) {
  return (
    val !== null &&
    typeof val === 'object' &&
    typeof val[Symbol.asyncIterator] === 'function' &&
    typeof val[Symbol.iterator] !== 'function'
  );
}

function assertSyncTaskValue(val, contextLabel = 'Choreography task') {
  if (isThenable(val) || isAsyncFunction(val) || isAsyncOnlyIterable(val)) {
    throw new TypeError(
      `${contextLabel} must be a synchronous generator or function; async generators/Promises violate deterministic baking`
    );
  }
}

/**
 * Normalize Vietnamese/Unicode cue or word text while strictly preserving diacritics.
 */
export function normalizeCueText(text, opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  let s = String(text ?? '').normalize('NFC').trim();
  if (safeOpts.ignorePunctuation !== false) {
    s = s.replace(EDGE_PUNCT_RE, '').trim();
  }
  s = s.replace(/\s+/g, ' ');
  if (safeOpts.caseSensitive !== true) {
    s = s.toLocaleLowerCase('vi');
  }
  return s;
}

function trackOverlapsBeat(track, beat) {
  const tStart = track.time ?? track.start ?? 0;
  const dur = track.durationSec ?? track.adapterResult?.durationSec ?? 0;
  const tEnd = tStart + dur;
  if (dur > 0) {
    return tEnd > beat.start + TIME_EPS && tStart < beat.end - TIME_EPS;
  }
  return tStart >= beat.start - TIME_EPS && tStart <= beat.end + TIME_EPS;
}

/**
 * Resolve a marker, beat, chapter, or VoiceoverResult.wordTimings cue to a global timestamp (seconds).
 */
export function resolveCueTimestamp(timeline, cueOrWord, opts = {}) {
  if (!timeline || typeof timeline !== 'object') {
    throw new TypeError('resolveCueTimestamp requires a Timeline instance');
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};

  const isRegex = cueOrWord instanceof RegExp;
  let rawNfc = '';
  if (!isRegex) {
    if (typeof cueOrWord !== 'string') {
      throw new TypeError('waitUntil / resolveCueTimestamp requires a non-empty string or RegExp');
    }
    rawNfc = cueOrWord.normalize('NFC').trim();
    if (rawNfc.length === 0) {
      throw new TypeError('waitUntil / resolveCueTimestamp requires a non-empty string or RegExp');
    }
  }

  const source = safeOpts.source ?? 'auto';
  if (!VALID_CUE_SOURCES.has(source)) {
    throw new RangeError(`Invalid cue source "${source}"`);
  }
  const edge = safeOpts.edge ?? 'start';
  if (!VALID_CUE_EDGES.has(edge)) {
    throw new RangeError(`Invalid cue edge "${edge}"`);
  }
  if (safeOpts.occurrence !== undefined) {
    if (!Number.isInteger(safeOpts.occurrence) || safeOpts.occurrence < 1) {
      throw new RangeError(`waitUntil occurrence must be a positive integer >= 1, got ${safeOpts.occurrence}`);
    }
  }
  if (safeOpts.after !== undefined && !Number.isFinite(safeOpts.after)) {
    throw new TypeError(`waitUntil after must be a finite number, got ${safeOpts.after}`);
  }
  if (safeOpts.trackIndex !== undefined) {
    if (!Number.isInteger(safeOpts.trackIndex) || safeOpts.trackIndex < 0) {
      throw new RangeError(`waitUntil trackIndex must be a non-negative integer, got ${safeOpts.trackIndex}`);
    }
  }

  const hasVoiceFilter = safeOpts.trackIndex !== undefined || (safeOpts.beatId !== undefined && safeOpts.beatId !== null);
  const safeRe = isRegex ? new RegExp(cueOrWord.source, cueOrWord.flags.replace(/[gy]/g, '')) : null;

  // 1. Timeline Markers
  if (source === 'marker' || (source === 'auto' && !hasVoiceFilter && !isRegex)) {
    if (!isRegex && timeline.markers instanceof Map && timeline.markers.has(rawNfc)) {
      const m = timeline.markers.get(rawNfc);
      return { time: m.time, matchedText: m.name, source: 'marker', trackIndex: null };
    }
    if (isRegex && source === 'marker' && timeline.markers instanceof Map) {
      for (const m of timeline.markers.values()) {
        if (safeRe.test(String(m.name).normalize('NFC'))) {
          return { time: m.time, matchedText: m.name, source: 'marker', trackIndex: null };
        }
      }
    }
  }

  // 2. Timeline Beats
  if (source === 'beat' || (source === 'auto' && !hasVoiceFilter && !isRegex)) {
    if (!isRegex && timeline.beats instanceof Map && timeline.beats.has(rawNfc)) {
      const b = timeline.beats.get(rawNfc);
      return {
        time: edge === 'end' ? b.end : b.start,
        matchedText: String(b.id),
        source: 'beat',
        trackIndex: null,
      };
    }
    if (isRegex && source === 'beat' && timeline.beats instanceof Map) {
      for (const b of timeline.beats.values()) {
        const idStr = String(b.id).normalize('NFC');
        if (safeRe.test(idStr)) {
          return {
            time: edge === 'end' ? b.end : b.start,
            matchedText: idStr,
            source: 'beat',
            trackIndex: null,
          };
        }
      }
    }
  }

  // 3. Timeline Chapters
  if (source === 'chapter' || (source === 'auto' && !hasVoiceFilter && !isRegex)) {
    if (Array.isArray(timeline.chapters)) {
      if (!isRegex) {
        const ch = timeline.chapters.find((c) => String(c.title).normalize('NFC') === rawNfc);
        if (ch) {
          return { time: ch.time, matchedText: ch.title, source: 'chapter', trackIndex: null };
        }
      } else if (source === 'chapter') {
        const ch = timeline.chapters.find((c) => safeRe.test(String(c.title).normalize('NFC')));
        if (ch) {
          return { time: ch.time, matchedText: ch.title, source: 'chapter', trackIndex: null };
        }
      }
    }
  }

  // 4. Voiceover wordTimings
  if (source === 'voice' || source === 'auto') {
    const rawTracks = Array.isArray(timeline.voiceTracks) ? timeline.voiceTracks : [];
    const indexedTracks = rawTracks.map((track, idx) => ({ track, idx }));
    indexedTracks.sort((a, b) => ((a.track.time ?? 0) - (b.track.time ?? 0)) || (a.idx - b.idx));

    const targetBeatId = safeOpts.beatId !== undefined && safeOpts.beatId !== null
      ? String(safeOpts.beatId).normalize('NFC')
      : null;
    const beatObj = targetBeatId !== null && timeline.beats instanceof Map
      ? (timeline.beats.get(targetBeatId) ?? null)
      : null;

    const filteredTracks = indexedTracks.filter(({ track, idx }) => {
      if (safeOpts.trackIndex !== undefined && idx !== safeOpts.trackIndex) {
        return false;
      }
      if (targetBeatId !== null) {
        if (track.beatId !== undefined && track.beatId !== null) {
          return String(track.beatId).normalize('NFC') === targetBeatId;
        }
        return beatObj ? trackOverlapsBeat(track, beatObj) : false;
      }
      return true;
    });

    const matches = [];
    if (isRegex) {
      for (const { track, idx } of filteredTracks) {
        const timings = track.wordTimings ?? track.adapterResult?.wordTimings ?? [];
        const baseTime = track.time ?? 0;
        for (const wt of timings) {
          if (!wt || typeof wt.word !== 'string') continue;
          const rawWordNfc = wt.word.normalize('NFC');
          if (safeRe.test(rawWordNfc)) {
            const localTime = edge === 'end' ? (wt.end ?? wt.start ?? 0) : (wt.start ?? 0);
            matches.push({
              time: Math.max(0, baseTime + localTime),
              matchedText: rawWordNfc,
              source: 'voice',
              trackIndex: idx,
            });
          }
        }
      }
    } else {
      const normOpts = {
        ignorePunctuation: safeOpts.ignorePunctuation,
        caseSensitive: safeOpts.caseSensitive,
      };
      const queryNorm = normalizeCueText(rawNfc, normOpts);
      const rawParts = queryNorm.length > 0 ? queryNorm.split(' ').filter(Boolean) : [];
      const queryTokens = rawParts.length > 1
        ? rawParts.map((p) => normalizeCueText(p, normOpts)).filter(Boolean)
        : rawParts;

      if (queryTokens.length === 1) {
        const q = queryTokens[0];
        for (const { track, idx } of filteredTracks) {
          const timings = track.wordTimings ?? track.adapterResult?.wordTimings ?? [];
          const baseTime = track.time ?? 0;
          for (const wt of timings) {
            if (!wt || typeof wt.word !== 'string') continue;
            if (normalizeCueText(wt.word, normOpts) === q) {
              const localTime = edge === 'end' ? (wt.end ?? wt.start ?? 0) : (wt.start ?? 0);
              matches.push({
                time: Math.max(0, baseTime + localTime),
                matchedText: wt.word.normalize('NFC'),
                source: 'voice',
                trackIndex: idx,
              });
            }
          }
        }
      } else if (queryTokens.length > 1) {
        const k = queryTokens.length;
        for (const { track, idx } of filteredTracks) {
          const timings = track.wordTimings ?? track.adapterResult?.wordTimings ?? [];
          if (timings.length < k) continue;
          const baseTime = track.time ?? 0;
          const normWords = timings.map((wt) =>
            wt && typeof wt.word === 'string' ? normalizeCueText(wt.word, normOpts) : ''
          );
          for (let i = 0; i <= timings.length - k; i++) {
            let ok = true;
            for (let j = 0; j < k; j++) {
              if (normWords[i + j] !== queryTokens[j]) {
                ok = false;
                break;
              }
            }
            if (ok) {
              const firstWt = timings[i];
              const lastWt = timings[i + k - 1];
              const localTime = edge === 'end'
                ? (lastWt.end ?? lastWt.start ?? 0)
                : (firstWt.start ?? 0);
              const phraseText = timings
                .slice(i, i + k)
                .map((w) => w.word.normalize('NFC'))
                .join(' ');
              matches.push({
                time: Math.max(0, baseTime + localTime),
                matchedText: phraseText,
                source: 'voice',
                trackIndex: idx,
              });
            }
          }
        }
      }
    }

    if (matches.length > 0) {
      matches.sort((a, b) => a.time - b.time);
      if (safeOpts.occurrence !== undefined) {
        if (safeOpts.occurrence > matches.length) {
          throw new RangeError(
            `waitUntil("${String(cueOrWord)}") requested occurrence ${safeOpts.occurrence}, but only ${matches.length} found`
          );
        }
        return matches[safeOpts.occurrence - 1];
      }
      if (safeOpts.after !== undefined) {
        const found = matches.find((m) => m.time >= safeOpts.after - TIME_EPS);
        if (!found) {
          throw new RangeError(
            `waitUntil("${String(cueOrWord)}") found ${matches.length} match(es), none at or after ${safeOpts.after}s`
          );
        }
        return found;
      }
      const cur = safeOpts.currentCursor ?? 0;
      const found = matches.find((m) => m.time >= cur - TIME_EPS);
      return found ?? matches[0];
    }
  }

  throw new Error(`waitUntil could not resolve cue or voice word "${String(cueOrWord)}" (source=${source})`);
}

function makeEffect(kind, payload) {
  return {
    [CHOREO_EFFECT]: true,
    kind,
    ...payload,
  };
}

export function* waitFor(durationSec) {
  return yield makeEffect('waitFor', { durationSec });
}

export function* waitUntil(cueOrWord, opts = {}) {
  return yield makeEffect('waitUntil', { cueOrWord, opts });
}

export function* all(...tasks) {
  return yield makeEffect('all', { tasks });
}

export function* chain(...tasks) {
  return yield makeEffect('chain', { tasks });
}

export function* sequence(stepSec, ...tasks) {
  return yield makeEffect('sequence', { stepSec, tasks });
}

function isTimelineLike(obj) {
  return Boolean(
    obj
    && typeof obj === 'object'
    && typeof obj.to === 'function'
    && typeof obj.action === 'function'
    && typeof obj.cursor === 'number'
  );
}

function measureAddedMaxEnd(timeline, prevTweenCount, prevActionCount, fallbackTime) {
  let maxEnd = Math.max(fallbackTime, timeline.cursor);
  if (Array.isArray(timeline.tweens)) {
    for (let i = prevTweenCount; i < timeline.tweens.length; i++) {
      const end = timeline.tweens[i]?.end;
      if (typeof end === 'number' && Number.isFinite(end) && end > maxEnd) {
        maxEnd = end;
      }
    }
  }
  if (Array.isArray(timeline.actions)) {
    for (let i = prevActionCount; i < timeline.actions.length; i++) {
      const end = timeline.actions[i]?.end;
      if (typeof end === 'number' && Number.isFinite(end) && end > maxEnd) {
        maxEnd = end;
      }
    }
  }
  return maxEnd;
}

function runImperativeGroup(timeline, anims, opts = {}, defaultLagRatio = 0) {
  if (!Array.isArray(anims)) {
    throw new TypeError(`animationGroup/laggedStart expects an array of animation functions, got ${typeof anims}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const lagRatio = safeOpts.lagRatio ?? defaultLagRatio;
  if (typeof lagRatio !== 'number' || !Number.isFinite(lagRatio) || lagRatio < 0) {
    throw new RangeError(`lagRatio must be a finite number >= 0, got ${lagRatio}`);
  }
  if (safeOpts.stepSec !== undefined && (typeof safeOpts.stepSec !== 'number' || !Number.isFinite(safeOpts.stepSec) || safeOpts.stepSec < 0)) {
    throw new RangeError(`stepSec must be a finite number >= 0, got ${safeOpts.stepSec}`);
  }
  if (safeOpts.runTime !== undefined && (typeof safeOpts.runTime !== 'number' || !Number.isFinite(safeOpts.runTime) || safeOpts.runTime <= 0)) {
    throw new RangeError(`runTime must be a finite number > 0, got ${safeOpts.runTime}`);
  }

  const prevCursor = timeline.cursor;
  let baseStart = prevCursor;
  if (safeOpts.at !== undefined) {
    if (typeof safeOpts.at !== 'number' || !Number.isFinite(safeOpts.at) || safeOpts.at < 0) {
      throw new RangeError(`at must be a finite number >= 0, got ${safeOpts.at}`);
    }
    baseStart = safeOpts.at;
  }

  let curStart = baseStart;
  let maxEnd = baseStart;
  const shouldAdvance = safeOpts.advance !== undefined ? Boolean(safeOpts.advance) : safeOpts.at === undefined;

  try {
    for (let i = 0; i < anims.length; i++) {
      const fn = anims[i];
      if (typeof fn !== 'function') {
        throw new TypeError(`Animation entry [${i}] must be a function(timeline, startAt, opts), got ${typeof fn}`);
      }
      const prevTweens = Array.isArray(timeline.tweens) ? timeline.tweens.length : 0;
      const prevActions = Array.isArray(timeline.actions) ? timeline.actions.length : 0;
      timeline.cursor = curStart;
      fn(timeline, curStart, { ...safeOpts, index: i, at: curStart });
      const itemEnd = measureAddedMaxEnd(timeline, prevTweens, prevActions, curStart);
      if (itemEnd > maxEnd) maxEnd = itemEnd;
      const itemDur = Math.max(0, itemEnd - curStart);
      if (safeOpts.stepSec !== undefined) {
        curStart += safeOpts.stepSec;
      } else if (lagRatio > 0) {
        const refDur = safeOpts.runTime ?? (itemDur > 0 ? itemDur : 0.65);
        curStart += lagRatio * refDur;
      }
    }
  } finally {
    timeline.cursor = shouldAdvance ? Math.max(prevCursor, maxEnd) : prevCursor;
  }

  return timeline;
}

function runImperativeSuccession(timeline, anims, opts = {}) {
  if (!Array.isArray(anims)) {
    throw new TypeError(`succession expects an array of animation functions, got ${typeof anims}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const gap = safeOpts.gap ?? 0;
  if (typeof gap !== 'number' || !Number.isFinite(gap) || gap < 0) {
    throw new RangeError(`succession gap must be a finite number >= 0, got ${gap}`);
  }
  const prevCursor = timeline.cursor;
  let baseStart = prevCursor;
  if (safeOpts.at !== undefined) {
    if (typeof safeOpts.at !== 'number' || !Number.isFinite(safeOpts.at) || safeOpts.at < 0) {
      throw new RangeError(`succession at must be a finite number >= 0, got ${safeOpts.at}`);
    }
    baseStart = safeOpts.at;
  }
  const shouldAdvance = safeOpts.advance !== undefined ? Boolean(safeOpts.advance) : safeOpts.at === undefined;

  let curStart = baseStart;
  try {
    for (let i = 0; i < anims.length; i++) {
      const fn = anims[i];
      if (typeof fn !== 'function') {
        throw new TypeError(`succession entry [${i}] must be a function(timeline, startAt, opts), got ${typeof fn}`);
      }
      const prevTweens = Array.isArray(timeline.tweens) ? timeline.tweens.length : 0;
      const prevActions = Array.isArray(timeline.actions) ? timeline.actions.length : 0;
      timeline.cursor = curStart;
      fn(timeline, curStart, { ...safeOpts, index: i, at: curStart });
      const itemEnd = measureAddedMaxEnd(timeline, prevTweens, prevActions, curStart);
      curStart = itemEnd + (i < anims.length - 1 ? gap : 0);
    }
  } finally {
    timeline.cursor = shouldAdvance ? Math.max(prevCursor, curStart) : prevCursor;
  }

  return timeline;
}

/**
 * Dual-mode Manim `AnimationGroup`:
 * - Imperative: `animationGroup(timeline, [fn1, fn2, ...], { lagRatio?, at?, advance? })`
 * - Choreography generator: `yield* animationGroup([task1, task2], opts)` or `yield* animationGroup(t1, t2)`
 */
export function animationGroup(first, ...rest) {
  if (isTimelineLike(first)) {
    const [animsOrFirst, maybeOpts] = rest;
    if (Array.isArray(animsOrFirst)) {
      return runImperativeGroup(first, animsOrFirst, maybeOpts ?? {}, 0);
    }
    return runImperativeGroup(first, rest, {}, 0);
  }
  let tasks;
  let opts = {};
  if (Array.isArray(first)) {
    tasks = first;
    opts = rest[0] && typeof rest[0] === 'object' ? rest[0] : {};
  } else {
    tasks = [first, ...rest].filter((x) => x !== undefined);
  }
  return makeLazyEffectGen('animationGroup', { tasks, opts });
}

/**
 * Dual-mode Manim `LaggedStart`:
 * - Imperative: `laggedStart(timeline, [fn1, fn2, ...], { lagRatio = 0.2, at?, advance? })`
 * - Choreography generator: `yield* laggedStart([t1, t2], { lagRatio = 0.2 })` or `yield* laggedStart(0.2, t1, t2)`
 */
export function laggedStart(first, ...rest) {
  if (isTimelineLike(first)) {
    const [animsOrFirst, maybeOpts] = rest;
    if (Array.isArray(animsOrFirst)) {
      return runImperativeGroup(first, animsOrFirst, maybeOpts ?? {}, 0.2);
    }
    return runImperativeGroup(first, rest, {}, 0.2);
  }
  let tasks;
  let opts = {};
  if (typeof first === 'number') {
    opts = { lagRatio: first };
    tasks = Array.isArray(rest[0]) ? rest[0] : rest;
  } else if (Array.isArray(first)) {
    tasks = first;
    opts = rest[0] && typeof rest[0] === 'object' ? rest[0] : {};
  } else {
    tasks = [first, ...rest].filter((x) => x !== undefined);
  }
  return makeLazyEffectGen('laggedStart', { tasks, opts });
}

/**
 * Dual-mode Manim `LaggedStartMap`:
 * - Imperative: `laggedStartMap(timeline, animFn, items, { lagRatio = 0.2, ... })`
 *   (also accepts `(timeline, items, animFn, opts)`)
 * - Choreography generator: `yield* laggedStartMap(items, taskFactory, opts)`
 *   (also accepts `(taskFactory, items, opts)`)
 */
export function laggedStartMap(first, second, third, fourth) {
  if (isTimelineLike(first)) {
    const timeline = first;
    let animFn;
    let items;
    let opts;
    let itemFirst = false;
    if (typeof second === 'function' && Array.isArray(third)) {
      animFn = second;
      items = third;
      opts = fourth && typeof fourth === 'object' ? fourth : {};
    } else if (Array.isArray(second) && typeof third === 'function') {
      items = second;
      animFn = third;
      opts = fourth && typeof fourth === 'object' ? fourth : {};
      itemFirst = true;
    } else {
      throw new TypeError('laggedStartMap(timeline, animFn, items, opts) requires a function and an array of items');
    }

    const { lagRatio = 0.2, stepSec, runTime, at, advance, ...innerOpts } = opts;
    const anims = items.map((item, idx) => (tl, startAt) => {
      const callOpts = { ...innerOpts, at: startAt, advance: true, index: idx };
      if (itemFirst) {
        return animFn(item, idx, tl, callOpts);
      }
      return animFn(tl, item, callOpts);
    });
    return runImperativeGroup(timeline, anims, { lagRatio, stepSec, runTime, at, advance }, 0.2);
  }

  let items;
  let taskFactory;
  let opts;
  if (Array.isArray(first) && typeof second === 'function') {
    items = first;
    taskFactory = second;
    opts = third && typeof third === 'object' ? third : {};
  } else if (typeof first === 'function' && Array.isArray(second)) {
    taskFactory = first;
    items = second;
    opts = third && typeof third === 'object' ? third : {};
  } else {
    throw new TypeError('laggedStartMap requires an items array and a taskFactory function');
  }
  return makeLazyEffectGen('laggedStartMap', { items, taskFactory, opts });
}

/**
 * Dual-mode Manim `Succession`:
 * - Imperative: `succession(timeline, [fn1, fn2, ...], { gap?, at?, advance? })`
 * - Choreography generator: `yield* succession(t1, t2, ...)` or `yield* succession([t1, t2], opts)`
 */
export function succession(first, ...rest) {
  if (isTimelineLike(first)) {
    const [animsOrFirst, maybeOpts] = rest;
    if (Array.isArray(animsOrFirst)) {
      return runImperativeSuccession(first, animsOrFirst, maybeOpts ?? {});
    }
    return runImperativeSuccession(first, rest, {});
  }
  let tasks;
  let opts = {};
  if (Array.isArray(first)) {
    tasks = first;
    opts = rest[0] && typeof rest[0] === 'object' ? rest[0] : {};
  } else {
    tasks = [first, ...rest].filter((x) => x !== undefined);
  }
  return makeLazyEffectGen('succession', { tasks, opts });
}

function makeLazyEffectGen(kind, payload) {
  return (function* () {
    return yield makeEffect(kind, payload);
  })();
}

function createChoreoContext(timeline, branchState) {
  return {
    get timeline() {
      return timeline;
    },
    get time() {
      return branchState.cursor;
    },
    get fps() {
      return timeline.fps;
    },
    to(target, props, opts = {}) {
      return makeLazyEffectGen('to', { target, props, opts });
    },
    set(target, props, opts = {}) {
      return makeLazyEffectGen('set', { target, props, opts });
    },
    staggerTo(targets, propsOrFn, opts = {}) {
      return makeLazyEffectGen('staggerTo', { targets, propsOrFn, opts });
    },
    action(startOrFn, durationOrOpts, maybeFn, maybeOpts) {
      return makeLazyEffectGen('action', { args: [startOrFn, durationOrOpts, maybeFn, maybeOpts] });
    },
    impact(camera, opts = {}) {
      return makeLazyEffectGen('impact', { camera, opts });
    },
    sfx(cue, timeOrOpts, maybeOpts) {
      return makeLazyEffectGen('sfx', { cue, timeOrOpts, maybeOpts });
    },
    marker(name, opts = {}) {
      return makeLazyEffectGen('marker', { name, opts });
    },
    chapter(title, opts = {}) {
      return makeLazyEffectGen('chapter', { title, opts });
    },
    waitFor(durationSec) {
      return waitFor(durationSec);
    },
    waitUntil(cueOrWord, opts = {}) {
      return waitUntil(cueOrWord, opts);
    },
    all(...tasks) {
      return all(...tasks);
    },
    chain(...tasks) {
      return chain(...tasks);
    },
    sequence(stepSec, ...tasks) {
      return sequence(stepSec, ...tasks);
    },
    animationGroup(...args) {
      return animationGroup(...args);
    },
    laggedStart(...args) {
      return laggedStart(...args);
    },
    laggedStartMap(a, b, c) {
      return laggedStartMap(a, b, c);
    },
    succession(...args) {
      return succession(...args);
    },
  };
}

function executeEffect(effect, branchState, runnerState) {
  const { timeline } = runnerState;

  switch (effect.kind) {
    case 'waitFor': {
      const d = effect.durationSec;
      if (typeof d !== 'number' || !Number.isFinite(d)) {
        throw new TypeError(`waitFor duration must be a finite number, got ${d}`);
      }
      if (d < 0) {
        throw new RangeError(`waitFor duration must be >= 0, got ${d}`);
      }
      branchState.cursor += d;
      return branchState.cursor;
    }

    case 'waitUntil': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const resolved = resolveCueTimestamp(timeline, effect.cueOrWord, {
        ...opts,
        currentCursor: branchState.cursor,
      });
      const offset = opts.offset ?? 0;
      if (typeof offset !== 'number' || !Number.isFinite(offset)) {
        throw new TypeError(`waitUntil offset must be a finite number, got ${offset}`);
      }
      const desired = Math.max(0, resolved.time + offset);
      if (desired < branchState.cursor - TIME_EPS) {
        if (opts.strict === true) {
          throw new RangeError(
            `waitUntil("${String(effect.cueOrWord)}") resolved at ${desired.toFixed(4)}s before current cursor ${branchState.cursor.toFixed(4)}s`
          );
        }
        if (opts.allowRewind === true) {
          branchState.cursor = desired;
        }
        // Default: monotonic clamp keeps branchState.cursor unchanged
      } else {
        branchState.cursor = desired;
      }
      return branchState.cursor;
    }

    case 'chain': {
      for (const task of effect.tasks) {
        runTask(task, branchState, runnerState);
      }
      return branchState.cursor;
    }

    case 'all': {
      const forkStart = branchState.cursor;
      let maxEnd = forkStart;
      for (const task of effect.tasks) {
        const childState = { cursor: forkStart };
        runTask(task, childState, runnerState);
        if (childState.cursor > maxEnd) {
          maxEnd = childState.cursor;
        }
      }
      branchState.cursor = maxEnd;
      return branchState.cursor;
    }

    case 'sequence': {
      const stepSec = effect.stepSec;
      if (typeof stepSec !== 'number' || !Number.isFinite(stepSec)) {
        throw new TypeError(`sequence stepSec must be a finite number, got ${stepSec}`);
      }
      if (stepSec < 0) {
        throw new RangeError(`sequence stepSec must be >= 0, got ${stepSec}`);
      }
      const seqStart = branchState.cursor;
      let maxEnd = seqStart;
      for (let i = 0; i < effect.tasks.length; i++) {
        const childState = { cursor: seqStart + i * stepSec };
        runTask(effect.tasks[i], childState, runnerState);
        if (childState.cursor > maxEnd) {
          maxEnd = childState.cursor;
        }
      }
      branchState.cursor = maxEnd;
      return branchState.cursor;
    }

    case 'animationGroup':
    case 'laggedStart': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const defaultLag = effect.kind === 'laggedStart' ? 0.2 : 0;
      const lagRatio = opts.lagRatio ?? defaultLag;
      if (typeof lagRatio !== 'number' || !Number.isFinite(lagRatio) || lagRatio < 0) {
        throw new RangeError(`${effect.kind} lagRatio must be a finite number >= 0, got ${lagRatio}`);
      }
      if (opts.stepSec !== undefined && (typeof opts.stepSec !== 'number' || !Number.isFinite(opts.stepSec) || opts.stepSec < 0)) {
        throw new RangeError(`${effect.kind} stepSec must be a finite number >= 0, got ${opts.stepSec}`);
      }
      if (opts.runTime !== undefined && (typeof opts.runTime !== 'number' || !Number.isFinite(opts.runTime) || opts.runTime <= 0)) {
        throw new RangeError(`${effect.kind} runTime must be a finite number > 0, got ${opts.runTime}`);
      }
      const tasks = Array.isArray(effect.tasks) ? effect.tasks : [];
      let curStart = branchState.cursor;
      let maxEnd = curStart;
      for (let i = 0; i < tasks.length; i++) {
        const childState = { cursor: curStart };
        runTask(tasks[i], childState, runnerState);
        const taskDur = Math.max(0, childState.cursor - curStart);
        if (childState.cursor > maxEnd) {
          maxEnd = childState.cursor;
        }
        if (opts.stepSec !== undefined) {
          curStart += opts.stepSec;
        } else if (lagRatio > 0) {
          const refDur = opts.runTime ?? (taskDur > 0 ? taskDur : 0.65);
          curStart += lagRatio * refDur;
        }
      }
      branchState.cursor = maxEnd;
      return branchState.cursor;
    }

    case 'laggedStartMap': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const items = Array.isArray(effect.items) ? effect.items : [];
      const taskFactory = effect.taskFactory;
      if (typeof taskFactory !== 'function') {
        throw new TypeError('laggedStartMap requires a taskFactory function');
      }
      const lagRatio = opts.lagRatio ?? 0.2;
      if (typeof lagRatio !== 'number' || !Number.isFinite(lagRatio) || lagRatio < 0) {
        throw new RangeError(`laggedStartMap lagRatio must be a finite number >= 0, got ${lagRatio}`);
      }
      if (opts.stepSec !== undefined && (typeof opts.stepSec !== 'number' || !Number.isFinite(opts.stepSec) || opts.stepSec < 0)) {
        throw new RangeError(`laggedStartMap stepSec must be a finite number >= 0, got ${opts.stepSec}`);
      }
      if (opts.runTime !== undefined && (typeof opts.runTime !== 'number' || !Number.isFinite(opts.runTime) || opts.runTime <= 0)) {
        throw new RangeError(`laggedStartMap runTime must be a finite number > 0, got ${opts.runTime}`);
      }
      let curStart = branchState.cursor;
      let maxEnd = curStart;
      for (let i = 0; i < items.length; i++) {
        const childState = { cursor: curStart };
        runTask((ctx) => taskFactory(items[i], i, ctx), childState, runnerState);
        const taskDur = Math.max(0, childState.cursor - curStart);
        if (childState.cursor > maxEnd) {
          maxEnd = childState.cursor;
        }
        if (opts.stepSec !== undefined) {
          curStart += opts.stepSec;
        } else if (lagRatio > 0) {
          const refDur = opts.runTime ?? (taskDur > 0 ? taskDur : 0.65);
          curStart += lagRatio * refDur;
        }
      }
      branchState.cursor = maxEnd;
      return branchState.cursor;
    }

    case 'succession': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const gap = opts.gap ?? 0;
      if (typeof gap !== 'number' || !Number.isFinite(gap) || gap < 0) {
        throw new RangeError(`succession gap must be a finite number >= 0, got ${gap}`);
      }
      const tasks = Array.isArray(effect.tasks) ? effect.tasks : [];
      for (let i = 0; i < tasks.length; i++) {
        runTask(tasks[i], branchState, runnerState);
        if (gap > 0 && i < tasks.length - 1) {
          branchState.cursor += gap;
        }
      }
      return branchState.cursor;
    }

    case 'to': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const duration = Math.max(0.0001, opts.duration ?? 0.65);
      const startTime = opts.at !== undefined ? opts.at : branchState.cursor;
      timeline.to(effect.target, effect.props, { ...opts, at: startTime, advance: false });
      const shouldAdvance = opts.advance !== undefined ? Boolean(opts.advance) : opts.at === undefined;
      if (shouldAdvance) {
        branchState.cursor = Math.max(branchState.cursor, startTime + duration);
      }
      return branchState.cursor;
    }

    case 'set': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const startTime = opts.at !== undefined ? opts.at : branchState.cursor;
      timeline.set(effect.target, effect.props, { ...opts, at: startTime });
      if (opts.advance === true) {
        branchState.cursor = Math.max(branchState.cursor, startTime);
      }
      return branchState.cursor;
    }

    case 'staggerTo': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const stagger = opts.stagger ?? 0.1;
      const baseStart = opts.at !== undefined ? opts.at : branchState.cursor;
      const duration = opts.duration ?? 0.55;
      timeline.staggerTo(effect.targets, effect.propsOrFn, { ...opts, at: baseStart, advance: false });
      const shouldAdvance = opts.advance !== undefined ? Boolean(opts.advance) : opts.at === undefined;
      if (shouldAdvance) {
        const count = Array.isArray(effect.targets) ? effect.targets.length : 0;
        const totalEnd = baseStart + Math.max(0, count - 1) * stagger + duration;
        branchState.cursor = Math.max(branchState.cursor, totalEnd);
      }
      return branchState.cursor;
    }

    case 'action': {
      const [startOrFn, durationOrOpts, maybeFn, maybeOpts] = effect.args;
      if (typeof startOrFn === 'number') {
        const rawOpts = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
        const start = rawOpts.at !== undefined ? rawOpts.at : Math.max(0, startOrFn);
        const duration = Math.max(0.0001, rawOpts.duration ?? durationOrOpts);
        timeline.action(startOrFn, durationOrOpts, maybeFn, { ...rawOpts, at: start, advance: false });
        if (rawOpts.advance === true) {
          branchState.cursor = Math.max(branchState.cursor, start + duration);
        }
      } else {
        const rawOpts = durationOrOpts && typeof durationOrOpts === 'object' ? durationOrOpts : {};
        const hasExplicitStart = rawOpts.at !== undefined;
        const start = hasExplicitStart ? rawOpts.at : branchState.cursor;
        const duration = Math.max(0.0001, rawOpts.duration ?? 1);
        timeline.action(startOrFn, { ...rawOpts, at: start, advance: false });
        const shouldAdvance = rawOpts.advance !== undefined ? Boolean(rawOpts.advance) : !hasExplicitStart;
        if (shouldAdvance) {
          branchState.cursor = Math.max(branchState.cursor, start + duration);
        }
      }
      return branchState.cursor;
    }

    case 'impact': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const startTime = opts.at !== undefined ? opts.at : branchState.cursor;
      timeline.impact(effect.camera, { ...opts, at: startTime });
      if (opts.advance === true) {
        branchState.cursor = Math.max(branchState.cursor, startTime + (opts.duration ?? 0.42));
      }
      return branchState.cursor;
    }

    case 'sfx': {
      const { cue, timeOrOpts, maybeOpts } = effect;
      let time = branchState.cursor;
      let opts = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
      if (typeof timeOrOpts === 'object' && timeOrOpts !== null) {
        opts = timeOrOpts;
        time = timeOrOpts.at ?? timeOrOpts.time ?? branchState.cursor;
      } else if (timeOrOpts !== undefined) {
        time = timeOrOpts;
      }
      timeline.sfx(cue, time, opts);
      if (opts.advance === true) {
        branchState.cursor = Math.max(branchState.cursor, time + (opts.duration ?? 0));
      }
      return branchState.cursor;
    }

    case 'marker': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const offset = opts.offset ?? 0;
      if (typeof offset !== 'number' || !Number.isFinite(offset)) {
        throw new TypeError(`marker offset must be a finite number, got ${offset}`);
      }
      const baseTime = opts.at !== undefined ? opts.at : branchState.cursor;
      const time = Math.max(0, baseTime + offset);
      timeline.addMarker(effect.name, time, { ...opts, source: opts.source ?? 'choreography' });
      return time;
    }

    case 'chapter': {
      const opts = effect.opts && typeof effect.opts === 'object' ? effect.opts : {};
      const offset = opts.offset ?? 0;
      if (typeof offset !== 'number' || !Number.isFinite(offset)) {
        throw new TypeError(`chapter offset must be a finite number, got ${offset}`);
      }
      const baseTime = opts.at !== undefined ? opts.at : branchState.cursor;
      const time = Math.max(0, baseTime + offset);
      timeline.addChapter(effect.title, time);
      return time;
    }

    default:
      throw new TypeError(`Unknown choreography effect kind: ${String(effect.kind)}`);
  }
}

function stepGenerator(gen, branchState, runnerState) {
  assertSyncTaskValue(gen, 'Choreography generator');
  let nextArg;
  while (true) {
    const step = gen.next(nextArg);
    if (isThenable(step)) {
      throw new TypeError(
        'Choreography tasks must be synchronous generators; async generators/Promises violate deterministic baking'
      );
    }
    if (step.done) {
      return step.value;
    }
    const val = step.value;
    assertSyncTaskValue(val, 'Yielded choreography effect');
    if (val && typeof val === 'object' && val[CHOREO_EFFECT] === true) {
      nextArg = executeEffect(val, branchState, runnerState);
    } else if (val && typeof val.next === 'function') {
      nextArg = stepGenerator(val, branchState, runnerState);
    } else if (typeof val === 'function') {
      nextArg = runTask(val, branchState, runnerState);
    } else {
      throw new TypeError(
        `Invalid yielded choreography value: expected CHOREO_EFFECT, Generator, or Function, got ${val === null ? 'null' : typeof val}`
      );
    }
  }
}

function runTask(task, branchState, runnerState) {
  assertSyncTaskValue(task, 'Choreography task');

  if (task && typeof task === 'object' && typeof task.next === 'function') {
    return stepGenerator(task, branchState, runnerState);
  }

  if (typeof task === 'function') {
    const { timeline } = runnerState;
    const branchCtx = createChoreoContext(timeline, branchState);
    const prevTlCursor = timeline.cursor;
    timeline.cursor = branchState.cursor;
    let res;
    try {
      res = task(branchCtx);
      assertSyncTaskValue(res, 'Choreography task return value');
      if (res && typeof res === 'object' && typeof res.next === 'function') {
        timeline.cursor = prevTlCursor;
        return stepGenerator(res, branchState, runnerState);
      }
      if (res !== undefined && res !== timeline) {
        if (res && typeof res === 'object' && res[CHOREO_EFFECT] === true) {
          timeline.cursor = prevTlCursor;
          return executeEffect(res, branchState, runnerState);
        }
        throw new TypeError(
          `Choreography task function must return a Generator, undefined, or Timeline; got ${res === null ? 'null' : typeof res}`
        );
      }
      // Imperative wrapper (e.g. () => timeline.to(...))
      branchState.cursor = Math.max(0, timeline.cursor);
      return branchState.cursor;
    } finally {
      timeline.cursor = prevTlCursor;
    }
  }

  throw new TypeError(
    `Invalid choreography task: expected Generator or Function, got ${task === null ? 'null' : typeof task}`
  );
}

/**
 * Compile/unwind a choreography generator or task synchronously onto a Timeline.
 */
export function runChoreography(timeline, generatorFn, opts = {}) {
  if (!timeline || typeof timeline !== 'object') {
    throw new TypeError('runChoreography requires a Timeline instance');
  }
  assertSyncTaskValue(generatorFn, 'runChoreography task');
  const safeOpts = opts && typeof opts === 'object' ? opts : {};

  const startTime = safeOpts.at !== undefined ? Math.max(0, safeOpts.at) : Math.max(0, timeline.cursor ?? 0);
  if (!Number.isFinite(startTime)) {
    throw new RangeError(`runChoreography start time must be finite, got ${startTime}`);
  }

  const prevChoreoId = timeline._activeChoreoId ?? null;
  const prevChoreoOpSeq = timeline._activeChoreoOpSeq ?? 0;
  const prevCursor = timeline.cursor ?? 0;

  const choreoId = safeOpts._choreoId ?? (typeof timeline._choreoSeq === 'number' ? timeline._choreoSeq++ : 0);
  timeline._activeChoreoId = choreoId;
  timeline._activeChoreoOpSeq = 0;

  const rootState = { cursor: startTime };
  let returnValue;
  let succeeded = false;
  try {
    returnValue = runTask(generatorFn, rootState, { timeline, choreoId });
    succeeded = true;
  } finally {
    timeline._activeChoreoId = prevChoreoId;
    timeline._activeChoreoOpSeq = prevChoreoOpSeq;
    const shouldAdvance = safeOpts.advance !== undefined ? Boolean(safeOpts.advance) : safeOpts.at === undefined;
    if (succeeded && shouldAdvance) {
      timeline.cursor = rootState.cursor;
    } else {
      timeline.cursor = prevCursor;
    }
  }

  return {
    choreoId,
    startTime,
    endTime: rootState.cursor,
    value: returnValue,
  };
}
