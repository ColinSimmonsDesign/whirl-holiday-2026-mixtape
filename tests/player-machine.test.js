import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHUTTLE_SPEED,
  createInitialState,
  formatTime,
  isBusy,
  progress,
  reduce,
} from '../js/player-machine.js';

const run = (state, ...events) =>
  events.reduce((current, event) => reduce(current, typeof event === 'string' ? { type: event } : event), state);

const playing = (options) => run(createInitialState(options), 'INSERT', 'INSERT_DONE');

test('starts on the note with nothing inserted', () => {
  const state = createInitialState();
  assert.equal(state.phase, 'idle_closed');
  assert.equal(state.noteOpen, true);
  assert.equal(state.hasInsertedOnce, false);
  assert.equal(state.activeSide, 'A');
});

test('the first note cannot be dismissed without inserting the tape', () => {
  const state = createInitialState();
  assert.equal(reduce(state, { type: 'CLOSE_NOTE' }), state);
});

test('inserting closes the note, then plays Side A from the top', () => {
  const inserting = run(createInitialState(), 'INSERT');
  assert.equal(inserting.phase, 'inserting');
  assert.equal(inserting.noteOpen, false);
  assert.equal(inserting.hasInsertedOnce, true);
  assert.equal(isBusy(inserting), true);

  const done = run(inserting, 'INSERT_DONE');
  assert.equal(done.phase, 'playing');
  assert.equal(done.activeSide, 'A');
  assert.equal(done.tapePositionSec, 0);
});

test('inserting twice is ignored', () => {
  const state = playing();
  assert.equal(reduce(state, { type: 'INSERT' }), state);
});

test('transport input is ignored while the tape is being inserted', () => {
  const inserting = run(createInitialState(), 'INSERT');
  for (const type of ['PLAY', 'PAUSE', 'TOGGLE_PLAY', 'REWIND', 'FAST_FORWARD', 'EJECT']) {
    assert.equal(reduce(inserting, { type }), inserting, type);
  }
});

test('recalling the note never interrupts playback', () => {
  const before = run(playing(), { type: 'TICK', dt: 12 });
  const open = run(before, 'OPEN_NOTE');
  assert.equal(open.noteOpen, true);
  assert.equal(open.phase, 'playing');
  assert.equal(open.tapePositionSec, before.tapePositionSec);

  const ticking = run(open, { type: 'TICK', dt: 3 });
  assert.equal(ticking.tapePositionSec, 15);
  assert.equal(ticking.noteOpen, true);

  const closed = run(ticking, 'CLOSE_NOTE');
  assert.equal(closed.noteOpen, false);
  assert.equal(closed.phase, 'playing');
  assert.equal(closed.tapePositionSec, 15);
});

test('the note can be read during a flip without disturbing it', () => {
  const flipping = run(playing(), 'EJECT', 'OPEN_NOTE');
  assert.equal(flipping.phase, 'ejecting_flip');
  const done = run(flipping, 'FLIP_DONE');
  assert.equal(done.phase, 'playing');
  assert.equal(done.activeSide, 'B');
  assert.equal(done.noteOpen, true);
});

test('play and pause toggle and keep the tape position', () => {
  const paused = run(playing(), { type: 'TICK', dt: 5 }, 'TOGGLE_PLAY');
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.stopReason, 'user');
  assert.equal(run(paused, { type: 'TICK', dt: 5 }).tapePositionSec, 5);
  const resumed = run(paused, 'TOGGLE_PLAY');
  assert.equal(resumed.phase, 'playing');
  assert.equal(resumed.tapePositionSec, 5);
});

test('the tape clock follows the audio engine position when one is reported', () => {
  const state = run(playing(), { type: 'TICK', dt: 0.016, positionSec: 42.5 });
  assert.equal(state.tapePositionSec, 42.5);
});

test('fast-forward moves at shuttle speed; off the end it stops and flips the tape', () => {
  const ff = run(playing({ durationA: 60 }), 'FAST_FORWARD', { type: 'TICK', dt: 1 });
  assert.equal(ff.phase, 'fast_forwarding');
  assert.equal(ff.tapePositionSec, SHUTTLE_SPEED);
  const end = run(ff, { type: 'TICK', dt: 100 });
  assert.equal(end.phase, 'ejecting_flip');
  assert.equal(end.flipReason, 'auto');
  assert.equal(end.tapePositionSec, 60);
  const sideB = run(end, 'FLIP_DONE');
  assert.equal(sideB.activeSide, 'B');
  assert.equal(sideB.phase, 'playing');
  // ...and from Side B it flips back to A the same way.
  assert.equal(run(sideB, 'FAST_FORWARD', { type: 'TICK', dt: 100 }, 'FLIP_DONE').activeSide, 'A');
});

test('in stop mode, fast-forward just stops at the end of the tape', () => {
  const end = run(playing({ durationA: 60, endOfSide: 'stop' }), 'FAST_FORWARD', { type: 'TICK', dt: 100 });
  assert.equal(end.phase, 'paused');
  assert.equal(end.tapePositionSec, 60);
  assert.equal(end.stopReason, 'tape_end');
  assert.equal(reduce(end, { type: 'FAST_FORWARD' }), end);
});

test('jumping to a track winds the tape there, then plays', () => {
  const winding = run(playing({ durationA: 300 }), { type: 'SEEK', side: 'A', positionSec: 120 });
  assert.equal(winding.phase, 'fast_forwarding');
  assert.equal(winding.seekTarget, 120);
  const arrived = run(winding, { type: 'TICK', dt: 1 }, { type: 'TICK', dt: 5 });
  assert.equal(arrived.phase, 'playing');
  assert.equal(arrived.tapePositionSec, 120);
  assert.equal(arrived.seekTarget, null);

  const back = run(arrived, { type: 'SEEK', side: 'A', positionSec: 60 });
  assert.equal(back.phase, 'rewinding');
  const there = run(back, { type: 'TICK', dt: 10 });
  assert.equal(there.phase, 'playing');
  assert.equal(there.tapePositionSec, 60);
});

test('jumping to a track on the other side flips first', () => {
  const flipping = run(playing({ durationA: 300, durationB: 240 }), { type: 'SEEK', side: 'B', positionSec: 120 });
  assert.equal(flipping.phase, 'ejecting_flip');
  const winding = run(flipping, 'FLIP_DONE');
  assert.equal(winding.activeSide, 'B');
  assert.equal(winding.phase, 'fast_forwarding');
  const arrived = run(winding, { type: 'TICK', dt: 10 });
  assert.equal(arrived.phase, 'playing');
  assert.equal(arrived.tapePositionSec, 120);

  const first = run(arrived, { type: 'SEEK', side: 'A', positionSec: 0 }, 'FLIP_DONE');
  assert.equal(first.activeSide, 'A');
  assert.equal(first.phase, 'playing');
  assert.equal(first.tapePositionSec, 0);
});

test('pressing a key cancels a jump in progress', () => {
  const winding = run(playing({ durationA: 300 }), { type: 'SEEK', side: 'A', positionSec: 200 }, { type: 'TICK', dt: 0.5 });
  const stopped = run(winding, 'PAUSE');
  assert.equal(stopped.phase, 'paused');
  assert.equal(stopped.seekTarget, null);
  assert.equal(run(stopped, { type: 'TICK', dt: 5 }).tapePositionSec, stopped.tapePositionSec);
});

test('rewind stops cleanly at the start of the tape', () => {
  const state = run(playing(), { type: 'TICK', dt: 40 }, 'REWIND', { type: 'TICK', dt: 1 });
  assert.equal(state.phase, 'rewinding');
  assert.equal(state.tapePositionSec, 40 - SHUTTLE_SPEED);
  const start = run(state, { type: 'TICK', dt: 30 });
  assert.equal(start.phase, 'paused');
  assert.equal(start.tapePositionSec, 0);
  assert.equal(start.stopReason, 'tape_start');
  assert.equal(reduce(start, { type: 'REWIND' }), start);
});

test('pressing a shuttle key again stops it; Play resumes from a shuttle', () => {
  const rewinding = run(playing(), { type: 'TICK', dt: 40 }, 'REWIND');
  assert.equal(run(rewinding, 'REWIND').phase, 'paused');
  assert.equal(run(rewinding, 'PLAY').phase, 'playing');
  assert.equal(run(rewinding, 'FAST_FORWARD').phase, 'fast_forwarding');
});

test('eject flips to Side B, restarts the counter, and flips back again', () => {
  const flipping = run(playing(), { type: 'TICK', dt: 30 }, 'EJECT');
  assert.equal(flipping.phase, 'ejecting_flip');
  assert.equal(flipping.flipReason, 'user');
  assert.equal(reduce(flipping, { type: 'PLAY' }), flipping);

  const sideB = run(flipping, 'FLIP_DONE');
  assert.equal(sideB.activeSide, 'B');
  assert.equal(sideB.phase, 'playing');
  assert.equal(sideB.tapePositionSec, 0);

  assert.equal(run(sideB, 'EJECT', 'FLIP_DONE').activeSide, 'A');
});

test('flip_then_stop: Side A auto-flips, Side B stops at the end', () => {
  const endA = run(playing({ durationA: 10, durationB: 8 }), { type: 'TICK', dt: 11 });
  assert.equal(endA.phase, 'ejecting_flip');
  assert.equal(endA.flipReason, 'auto');

  const endB = run(endA, 'FLIP_DONE', { type: 'TICK', dt: 9 });
  assert.equal(endB.activeSide, 'B');
  assert.equal(endB.phase, 'paused');
  assert.equal(endB.stopReason, 'tape_end');
  assert.equal(endB.tapePositionSec, 8);
  assert.equal(progress(endB), 1);
});

test('stop mode halts at the end of Side A; loop mode keeps flipping', () => {
  const stop = run(playing({ durationA: 10, endOfSide: 'stop' }), { type: 'TICK', dt: 11 });
  assert.equal(stop.phase, 'paused');
  assert.equal(stop.activeSide, 'A');

  const loop = run(
    playing({ durationA: 10, durationB: 10, endOfSide: 'loop' }),
    { type: 'TICK', dt: 11 },
    'FLIP_DONE',
    { type: 'TICK', dt: 11 },
  );
  assert.equal(loop.phase, 'ejecting_flip');
  assert.equal(loop.activeSide, 'B');
});

test('Play at the end of a side starts that side over', () => {
  const end = run(playing({ durationA: 10, endOfSide: 'stop' }), { type: 'TICK', dt: 11 });
  const again = run(end, 'PLAY');
  assert.equal(again.phase, 'playing');
  assert.equal(again.tapePositionSec, 0);
});

test('a recorded track can replace the placeholder duration mid-play', () => {
  const state = run(playing(), { type: 'TICK', dt: 100 }, { type: 'SET_DURATION', side: 'A', seconds: 60 });
  assert.equal(state.durations.A, 60);
  assert.equal(state.tapePositionSec, 60);
  assert.equal(reduce(state, { type: 'SET_DURATION', side: 'A', seconds: -1 }), state);
  assert.equal(reduce(state, { type: 'SET_DURATION', side: 'C', seconds: 5 }), state);
});

test('formatTime renders mm:ss', () => {
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(65.9), '01:05');
  assert.equal(formatTime(-3), '00:00');
  assert.equal(formatTime(NaN), '00:00');
});
