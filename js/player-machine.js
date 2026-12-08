// Pure player state machine. No DOM, no audio, no Three.js: every transition is a
// plain function of (state, event), so it can be unit-tested with node:test.

export const SHUTTLE_SPEED = 16; // tape seconds per real second while rewinding / fast-forwarding
export const END_OF_SIDE_MODES = Object.freeze(['flip_then_stop', 'stop', 'loop']);

const TRANSPORT_PHASES = new Set(['playing', 'paused', 'rewinding', 'fast_forwarding']);

export function createInitialState(options = {}) {
  return {
    hasInsertedOnce: false,
    noteOpen: true,
    phase: 'idle_closed',
    activeSide: 'A',
    tapePositionSec: 0,
    durations: {
      A: validDuration(options.durationA) ?? 180,
      B: validDuration(options.durationB) ?? 180,
    },
    endOfSide: END_OF_SIDE_MODES.includes(options.endOfSide) ? options.endOfSide : 'flip_then_stop',
    // Why the current flip started ('user' pressed Eject, or 'auto' at end of side),
    // and why the transport last stopped ('user', 'tape_end', 'tape_start').
    flipReason: null,
    stopReason: null,
    // Jumping to a track: the tape shuttles until it reaches seekTarget, then plays.
    seekTarget: null,
    seekSpeed: SHUTTLE_SPEED,
    pendingSeek: null, // a target on the other side, used once the flip finishes
  };
}

function validDuration(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function otherSide(side) {
  return side === 'A' ? 'B' : 'A';
}

export function sideDuration(state) {
  return state.durations[state.activeSide];
}

export function progress(state) {
  const duration = sideDuration(state);
  return duration > 0 ? Math.min(1, Math.max(0, state.tapePositionSec / duration)) : 0;
}

/** True while a 3D sequence owns the tape and transport input is ignored. */
export function isBusy(state) {
  return state.phase === 'inserting' || state.phase === 'ejecting_flip';
}

export function canUseTransport(state) {
  return TRANSPORT_PHASES.has(state.phase);
}

export function formatTime(seconds) {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function startPlaying(state) {
  // Pressing Play at the very end of a side starts that side over.
  const atEnd = state.tapePositionSec >= sideDuration(state);
  return { ...state, phase: 'playing', stopReason: null, tapePositionSec: atEnd ? 0 : state.tapePositionSec };
}

function reachEndOfSide(state) {
  const duration = sideDuration(state);
  const shouldFlip =
    state.endOfSide === 'loop' || (state.endOfSide === 'flip_then_stop' && state.activeSide === 'A');
  if (shouldFlip) {
    return { ...state, tapePositionSec: duration, phase: 'ejecting_flip', flipReason: 'auto', stopReason: null };
  }
  return { ...state, tapePositionSec: duration, phase: 'paused', stopReason: 'tape_end' };
}

const INTERRUPTS_SEEK = new Set(['PLAY', 'PAUSE', 'TOGGLE_PLAY', 'REWIND', 'FAST_FORWARD', 'EJECT', 'SEEK']);

function shuttleTo(state, target) {
  const distance = target - state.tapePositionSec;
  if (Math.abs(distance) < 0.05) return { ...startPlaying(state), tapePositionSec: target };
  return {
    ...state,
    phase: distance > 0 ? 'fast_forwarding' : 'rewinding',
    stopReason: null,
    seekTarget: target,
    // Long jumps wind faster so no jump takes much more than two seconds.
    seekSpeed: Math.max(SHUTTLE_SPEED, Math.abs(distance) / 2),
  };
}

export function reduce(current, event) {
  // Any transport input cancels a jump that is still winding.
  const state =
    current.seekTarget !== null && INTERRUPTS_SEEK.has(event.type) && canUseTransport(current)
      ? { ...current, seekTarget: null }
      : current;
  switch (event.type) {
    // --- Note card: never touches phase, side or tape position. ---------------
    case 'OPEN_NOTE':
      return state.noteOpen ? state : { ...state, noteOpen: true };

    case 'CLOSE_NOTE':
      // Before the first insert the only way past the note is "Insert mixtape".
      if (!state.noteOpen || !state.hasInsertedOnce) return state;
      return { ...state, noteOpen: false };

    // --- Insertion ------------------------------------------------------------
    case 'INSERT':
      if (state.phase !== 'idle_closed') return state;
      return { ...state, hasInsertedOnce: true, noteOpen: false, phase: 'inserting' };

    case 'INSERT_DONE':
      if (state.phase !== 'inserting') return state;
      return { ...state, phase: 'playing', tapePositionSec: 0, stopReason: null };

    // --- Transport --------------------------------------------------------------
    case 'PLAY':
      if (state.phase === 'playing' || !canUseTransport(state)) return state;
      return startPlaying(state);

    case 'PAUSE':
      if (state.phase === 'paused' || !canUseTransport(state)) return state;
      return { ...state, phase: 'paused', stopReason: 'user' };

    case 'TOGGLE_PLAY':
      if (!canUseTransport(state)) return state;
      return state.phase === 'playing'
        ? { ...state, phase: 'paused', stopReason: 'user' }
        : startPlaying(state);

    case 'REWIND':
      if (!canUseTransport(state)) return state;
      if (state.phase === 'rewinding') return { ...state, phase: 'paused', stopReason: 'user' };
      if (state.tapePositionSec <= 0) return state;
      return { ...state, phase: 'rewinding', stopReason: null };

    case 'FAST_FORWARD':
      if (!canUseTransport(state)) return state;
      if (state.phase === 'fast_forwarding') return { ...state, phase: 'paused', stopReason: 'user' };
      if (state.tapePositionSec >= sideDuration(state)) return state;
      return { ...state, phase: 'fast_forwarding', stopReason: null };

    case 'EJECT':
      if (!canUseTransport(state)) return state;
      return { ...state, phase: 'ejecting_flip', flipReason: 'user', stopReason: null };

    case 'SEEK': {
      if (!canUseTransport(state) || (event.side !== 'A' && event.side !== 'B')) return state;
      const limit = Math.max(0, state.durations[event.side] - 0.5);
      const target = Math.min(limit, Math.max(0, Number(event.positionSec) || 0));
      if (event.side === state.activeSide) return shuttleTo(state, target);
      return { ...state, phase: 'ejecting_flip', flipReason: 'seek', stopReason: null, pendingSeek: target };
    }

    case 'FLIP_DONE': {
      if (state.phase !== 'ejecting_flip') return state;
      const flipped = {
        ...state,
        phase: 'playing',
        activeSide: otherSide(state.activeSide),
        tapePositionSec: 0,
        flipReason: null,
        stopReason: null,
        pendingSeek: null,
      };
      return state.pendingSeek ? shuttleTo(flipped, state.pendingSeek) : flipped;
    }

    // --- Configuration ------------------------------------------------------------
    case 'SET_DURATION': {
      const seconds = validDuration(event.seconds);
      if (!seconds || (event.side !== 'A' && event.side !== 'B')) return state;
      if (state.durations[event.side] === seconds) return state;
      const durations = { ...state.durations, [event.side]: seconds };
      const tapePositionSec =
        event.side === state.activeSide ? Math.min(state.tapePositionSec, seconds) : state.tapePositionSec;
      return { ...state, durations, tapePositionSec };
    }

    case 'SET_END_OF_SIDE':
      if (!END_OF_SIDE_MODES.includes(event.mode) || event.mode === state.endOfSide) return state;
      return { ...state, endOfSide: event.mode };

    // --- Time -------------------------------------------------------------------
    case 'TICK': {
      const dt = Number.isFinite(event.dt) && event.dt > 0 ? event.dt : 0;
      const duration = sideDuration(state);

      if (state.phase === 'playing') {
        // When the audio engine reports its own clock, trust it over wall time.
        const measured = Number.isFinite(event.positionSec) ? event.positionSec : null;
        const next = Math.max(0, measured ?? state.tapePositionSec + dt);
        if (next >= duration) return reachEndOfSide(state);
        return next === state.tapePositionSec ? state : { ...state, tapePositionSec: next };
      }

      if (state.phase === 'rewinding') {
        const seeking = state.seekTarget !== null;
        const next = state.tapePositionSec - dt * (seeking ? state.seekSpeed : SHUTTLE_SPEED);
        if (seeking && next <= state.seekTarget) {
          return { ...state, tapePositionSec: state.seekTarget, phase: 'playing', seekTarget: null };
        }
        if (next <= 0) return { ...state, tapePositionSec: 0, phase: 'paused', stopReason: 'tape_start' };
        return { ...state, tapePositionSec: next };
      }

      if (state.phase === 'fast_forwarding') {
        const seeking = state.seekTarget !== null;
        const next = state.tapePositionSec + dt * (seeking ? state.seekSpeed : SHUTTLE_SPEED);
        if (seeking && next >= state.seekTarget) {
          return { ...state, tapePositionSec: state.seekTarget, phase: 'playing', seekTarget: null };
        }
        if (next >= duration) {
          // Fast-forwarding off the end of a side clunks to a stop, then flips the tape.
          if (state.endOfSide === 'stop') return { ...state, tapePositionSec: duration, phase: 'paused', stopReason: 'tape_end' };
          return { ...state, tapePositionSec: duration, phase: 'ejecting_flip', flipReason: 'auto', stopReason: null };
        }
        return { ...state, tapePositionSec: next };
      }

      return state;
    }

    default:
      return state;
  }
}
