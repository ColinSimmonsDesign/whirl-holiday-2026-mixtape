// App root: wires the pure player machine to the note, the dock, the 3D scene and the
// audio engine. The note's visibility (noteOpen) is independent of the player phase, so
// reading the note never interrupts the music.

import { canUseTransport, createInitialState, formatTime, isBusy, otherSide, progress, reduce } from './player-machine.js';
import {
  audioSourceList,
  clearDraft,
  downloadConfig,
  fetchPublishedConfig,
  normalizeConfig,
  currentTrackIndex,
  noteParagraphs,
  synthDurations,
  readDraft,
  resolveMode,
  writeDraft,
} from './config.js';
import { AudioEngine } from './audio-engine.js';
import { track as trackEvent, trackOnce } from './analytics.js';
import { drawLabel, loadImage } from './label.js';

const $ = (selector) => document.querySelector(selector);
const WIDE_LAYOUT = matchMedia('(min-width: 1100px) and (min-height: 560px)');
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;

const ACTION_EVENTS = {
  play: 'PLAY',
  pause: 'PAUSE',
  toggle: 'TOGGLE_PLAY',
  rew: 'REWIND',
  ff: 'FAST_FORWARD',
  eject: 'EJECT',
};

/** Used when WebGL (or the 3D module) is unavailable: the card still plays without the 3D view. */
function createFallbackScene() {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const noop = () => {};
  return {
    update: noop,
    render: noop,
    playInsert: () => delay(900),
    playFlip: () => delay(900),
    setTransport: noop,
    pressKey: noop,
    setViewShift: noop,
    refreshLabels: noop,
    setBrand: noop,
    setVolume: noop,
    setLevel: noop,
  };
}

async function boot() {
  const published = await fetchPublishedConfig();
  const mode = resolveMode(location.search, published);
  let config = mode.editable ? normalizeConfig({ ...published, ...(readDraft() || {}), locked: false }) : published;

  const el = {
    stage: $('#stage'),
    noteLayer: $('#note-layer'),
    note: $('#note'),
    noteTitle: $('#note-title'),
    noteBody: $('#note-body'),
    noteSender: $('#note-sender'),
    noteAction: $('#note-action'),
    hint: $('#hint'),
    tracks: $('#tracks'),
    tracksToggle: $('#tracks-toggle'),
    trackLists: { A: $('#tracks-A'), B: $('#tracks-B') },
    dock: $('#dock'),
    progressBar: $('#progress-bar'),
    side: $('#side-readout'),
    time: $('#time-readout'),
    title: $('#track-title'),
    readNote: $('#read-note'),
    dockToggle: $('#dock-toggle'),
    announcer: $('#announcer'),
    transport: [...document.querySelectorAll('.dock [data-action]')],
  };

  // --- State ----------------------------------------------------------------------------
  let state = createInitialState({
    durationA: synthDurations(config).A,
    durationB: synthDurations(config).B,
    endOfSide: config.endOfSide,
  });
  let scene = createFallbackScene();
  let audio = null;

  function dispatch(event) {
    const previous = state;
    state = reduce(previous, event);
    if (state !== previous) onChange(previous, state);
  }

  // --- Cassette labels --------------------------------------------------------------------
  const labels = { A: document.createElement('canvas'), B: document.createElement('canvas') };
  const artworkCache = new Map();
  const getArtwork = async (url) => {
    if (!url) return null;
    if (!artworkCache.has(url)) artworkCache.set(url, loadImage(url).catch(() => null));
    return artworkCache.get(url);
  };
  async function renderLabels() {
    const artA = await getArtwork(config.artworkDataUrl);
    const artB = (await getArtwork(config.artworkBDataUrl)) || artA;
    drawLabel(labels.A, { side: 'A', title: config.sideATitle, brand: config.brandName, artwork: artA, showText: config.artworkShowText });
    drawLabel(labels.B, { side: 'B', title: config.sideBTitle, brand: config.brandName, artwork: artB, showText: config.artworkShowText });
    scene.refreshLabels();
  }

  // --- Note text ----------------------------------------------------------------------------
  function renderNoteText() {
    el.noteTitle.textContent = config.greetingTitle;
    el.noteTitle.hidden = !config.greetingTitle.trim();
    if (el.noteTitle.hidden) el.note.setAttribute('aria-label', 'Holiday note');
    else el.note.removeAttribute('aria-label');
    el.noteBody.replaceChildren(
      ...noteParagraphs(config.noteBody).map((text) => {
        const paragraph = document.createElement('p');
        paragraph.textContent = text;
        return paragraph;
      }),
    );
    el.noteSender.textContent = config.senderName;
  }

  // --- 3D scene -----------------------------------------------------------------------------
  await renderLabels();
  renderNoteText();
  try {
    const { createScene } = await import('./scene.js');
    scene = createScene(el.stage, {
      labels,
      brand: config.brandName,
      reducedMotion: REDUCED_MOTION,
      onKey: (name) => transportAction(name),
      onCue: (name) => audio?.sfx(name),
      onVolume: (value) => setVolume(value),
    });
  } catch (error) {
    console.warn('[mixtape] 3D view unavailable; continuing without it.', error);
    el.stage.classList.add('is-fallback');
  }
  // Canvas text needs the web fonts; redraw once they have loaded.
  Promise.all(
    ['700 70px "Poppins"', '500 30px "Poppins"', '700 96px "JetBrains Mono"', '500 22px "JetBrains Mono"'].map((font) =>
      document.fonts.load(font),
    ),
  )
    .then(() => {
      renderLabels();
      scene.setBrand(config.brandName);
    })
    .catch(() => {});

  // --- Reacting to state changes --------------------------------------------------------------
  function announce(message) {
    el.announcer.textContent = message;
  }

  function onChange(previous, next) {
    if (previous.phase !== next.phase) {
      switch (next.phase) {
        case 'inserting':
          scene.playInsert().then(() => dispatch({ type: 'INSERT_DONE' }));
          break;
        case 'ejecting_flip':
          audio.shuttle(null);
          audio.stop();
          if (next.flipReason === 'auto') audio.sfx('stop');
          trackEvent('mixtape_side_flip', {
            to_side: otherSide(next.activeSide),
            trigger: next.flipReason === 'seek' ? 'track' : next.flipReason === 'user' ? 'eject' : 'auto',
          });
          announce(`Flipping the tape to Side ${otherSide(next.activeSide)}`);
          // Load the other side's audio during the flip, so it starts the moment the door shuts.
          audio.prepare(otherSide(next.activeSide), next.pendingSeek ?? 0);
          scene.playFlip(otherSide(next.activeSide)).then(() => dispatch({ type: 'FLIP_DONE' }));
          break;
        case 'playing':
          audio.shuttle(null);
          audio.play(next.activeSide, next.tapePositionSec);
          announce(`Playing Side ${next.activeSide}`);
          if (previous.phase === 'inserting') el.hint.hidden = false;
          break;
        case 'paused':
          audio.shuttle(null);
          audio.stop();
          if (next.stopReason !== 'user') audio.sfx('stop');
          announce(next.stopReason === 'tape_end' ? `End of Side ${next.activeSide}` : 'Paused');
          break;
        case 'rewinding':
          audio.stop();
          audio.shuttle('rew');
          if (next.seekTarget !== null) audio.prepare(next.activeSide, next.seekTarget);
          announce('Rewinding');
          break;
        case 'fast_forwarding':
          audio.stop();
          audio.shuttle('ff');
          if (next.seekTarget !== null) audio.prepare(next.activeSide, next.seekTarget);
          announce('Fast-forwarding');
          break;
        default:
          break;
      }
    }

    if (previous.noteOpen !== next.noteOpen) {
      if (next.noteOpen) el.note.focus({ preventScroll: true });
      else if (next.phase !== 'inserting') el.readNote.focus({ preventScroll: true });
    }
    render();
  }

  // --- Rendering the 2D interface ---------------------------------------------------------------
  let shownTime = '';
  let hasRendered = false;
  // On wide screens the note opens centred while the 3D player loads (set up in index.html),
  // then glides left as the player fades in beside it.
  const root = document.documentElement;
  let intro = root.classList.contains('is-intro');
  function endIntro() {
    if (!intro) return;
    intro = false;
    root.classList.add('is-settling');
    root.classList.remove('is-intro');
    render();
    setTimeout(() => root.classList.remove('is-settling'), 1300);
  }
  function renderClock() {
    const time = formatTime(state.tapePositionSec);
    if (time !== shownTime) {
      shownTime = time;
      el.time.textContent = time;
    }
    el.progressBar.style.transform = `scaleX(${progress(state).toFixed(4)})`;
    highlightTrack();
  }

  // --- Track list (the cassette's fold-out card) ---------------------------------------------
  let shownTrack = '';
  function renderTracks() {
    for (const side of ['A', 'B']) {
      el.trackLists[side].replaceChildren(
        ...config.tracks[side].map((track, index) => {
          const item = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'track';
          button.dataset.side = side;
          button.dataset.index = String(index);
          const name = document.createElement('span');
          name.className = 'track__name';
          name.textContent = track.title;
          const time = document.createElement('span');
          time.className = 'track__time';
          time.textContent = formatTime(track.start);
          button.append(name, time);
          button.setAttribute('aria-label', `${track.title}, Side ${side}, ${formatTime(track.start)}`);
          item.append(button);
          return item;
        }),
      );
    }
    shownTrack = '';
    highlightTrack();
  }
  function highlightTrack() {
    // While the tape winds to a track, mark the one it is heading for.
    const position = state.seekTarget ?? state.tapePositionSec;
    const side = state.phase === 'ejecting_flip' ? otherSide(state.activeSide) : state.activeSide;
    const index = state.hasInsertedOnce ? currentTrackIndex(config.tracks[side], state.pendingSeek ?? position) : -1;
    const key = `${side}${index}`;
    if (key === shownTrack) return;
    shownTrack = key;
    for (const button of el.tracks.querySelectorAll('.track')) {
      const current = button.dataset.side === side && Number(button.dataset.index) === index;
      button.classList.toggle('is-current', current);
      if (current) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }
  function setTracksOpen(open) {
    el.tracks.hidden = !open;
    el.tracksToggle.setAttribute('aria-expanded', String(open));
  }
  el.tracksToggle.addEventListener('click', () => setTracksOpen(el.tracks.hidden));
  $('#tracks-close').addEventListener('click', () => {
    setTracksOpen(false);
    el.tracksToggle.focus({ preventScroll: true });
  });
  el.tracks.addEventListener('click', (event) => {
    const button = event.target.closest('.track');
    if (!button) return;
    audio.unlock();
    const track = config.tracks[button.dataset.side][Number(button.dataset.index)];
    const before = state;
    dispatch({ type: 'SEEK', side: button.dataset.side, positionSec: track.start });
    if (state !== before) {
      audio.sfx('key');
      trackEvent('mixtape_track_jump', { side: button.dataset.side, track: track.title });
    }
  });

  // --- Volume (the thumbwheel on the player, or the arrow keys) ---------------------------------
  let volume = 1;
  function setVolume(value) {
    volume = Math.min(1, Math.max(0, value));
    audio?.setVolume(volume);
    scene.setVolume(volume);
  }

  function render() {
    const { noteOpen, hasInsertedOnce, phase, activeSide } = state;
    el.noteLayer.classList.toggle('is-open', noteOpen);
    el.noteLayer.inert = !noteOpen;
    el.noteAction.textContent = hasInsertedOnce ? 'Back to Player' : 'Insert mixtape';

    el.dock.hidden = !hasInsertedOnce;
    if (!hasInsertedOnce) el.tracks.hidden = true;
    document.body.classList.toggle('has-dock', hasInsertedOnce);
    el.dock.dataset.side = activeSide;
    el.dock.classList.toggle('is-playing', phase === 'playing');
    el.side.textContent = `SIDE ${activeSide}`;
    el.title.textContent = activeSide === 'A' ? config.sideATitle : config.sideBTitle;
    el.readNote.querySelector('span').textContent = noteOpen ? 'Close Note' : 'Read Note';
    el.readNote.setAttribute('aria-expanded', String(noteOpen));

    const usable = canUseTransport(state);
    for (const button of el.transport) {
      const action = button.dataset.action;
      button.disabled = !usable;
      if (action === 'toggle') button.setAttribute('aria-label', phase === 'playing' ? 'Pause' : 'Play');
      if (action === 'rew') button.setAttribute('aria-pressed', String(phase === 'rewinding'));
      if (action === 'ff') button.setAttribute('aria-pressed', String(phase === 'fast_forwarding'));
    }
    el.dock.setAttribute('aria-busy', String(isBusy(state)));

    // Keep the player in view: beside the note on wide screens, and clear of the dock.
    scene.setViewShift(noteOpen && WIDE_LAYOUT.matches && !intro ? -0.27 : 0, hasInsertedOnce ? 0.045 : 0, !hasRendered);
    hasRendered = true;
    renderClock();
  }
  WIDE_LAYOUT.addEventListener('change', render);

  // --- Input ----------------------------------------------------------------------------------
  function transportAction(action) {
    audio.unlock();
    if (!canUseTransport(state)) return;
    const before = state;
    dispatch({ type: ACTION_EVENTS[action] });
    if (state === before) return;
    audio.sfx('key');
    scene.pressKey(action === 'toggle' ? (state.phase === 'playing' ? 'play' : 'pause') : action);
  }

  el.noteAction.addEventListener('click', () => {
    if (state.hasInsertedOnce) {
      dispatch({ type: 'CLOSE_NOTE' });
      return;
    }
    audio.unlock(); // must happen inside this click for browsers to allow sound
    endIntro();
    dispatch({ type: 'INSERT' });
    trackEvent('mixtape_insert');
  });
  el.noteLayer.addEventListener('click', (event) => {
    if (event.target === el.noteLayer) dispatch({ type: 'CLOSE_NOTE' });
  });
  el.readNote.addEventListener('click', () => {
    if (!state.noteOpen) trackEvent('mixtape_note_reopen');
    dispatch({ type: state.noteOpen ? 'CLOSE_NOTE' : 'OPEN_NOTE' });
  });
  for (const button of el.transport) {
    button.addEventListener('click', () => transportAction(button.dataset.action));
  }
  el.dockToggle.addEventListener('click', () => {
    const collapsed = el.dock.classList.toggle('is-collapsed');
    el.dockToggle.setAttribute('aria-expanded', String(!collapsed));
    el.dockToggle.setAttribute('aria-label', collapsed ? 'Expand player controls' : 'Collapse player controls');
  });
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const typing = event.target.closest?.('input, textarea, select, button, a');
    if (event.key === 'Escape') {
      if (drawer && !drawer.hidden) setDrawer(false);
      else if (!el.tracks.hidden) setTracksOpen(false);
      else dispatch({ type: 'CLOSE_NOTE' });
    } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.target.closest?.('input, textarea, select')) {
      event.preventDefault();
      setVolume(volume + (event.key === 'ArrowUp' ? 0.1 : -0.1));
      announce(`Volume ${Math.round(volume * 100)} percent`);
    } else if ((event.key === ' ' || event.key === 'k') && !typing) {
      event.preventDefault();
      transportAction('toggle');
    }
  });

  // --- Main loop --------------------------------------------------------------------------------
  let lastTime = performance.now();
  // --- Listening analytics -------------------------------------------------------------------
  // Only real playback counts: winding the tape does not add minutes or reach milestones.
  let secondsListened = 0;
  const heardBySide = { A: 0, B: 0 };
  function measureListening(played, side) {
    secondsListened += played;
    const minute = Math.floor(secondsListened / 60);
    if (minute >= 1) trackOnce(`minute-${minute}`, 'mixtape_listen_minute', { minute });

    // Milestones count how much of each side was actually heard, so jumping ahead to a
    // track doesn't count as having listened to everything before it.
    heardBySide[side] += played;
    const duration = state.durations[side];
    const percent = duration > 0 ? (heardBySide[side] / duration) * 100 : 0;
    for (const mark of [25, 50, 75, 100]) {
      // 100% allows a couple of seconds' slack for the moment the tape stops.
      if (percent >= (mark === 100 ? 98 : mark)) trackOnce(`progress-${side}-${mark}`, 'mixtape_progress', { side, percent: mark });
    }
    if (state.phase === 'playing' && state.activeSide === side) {
      const index = currentTrackIndex(config.tracks[side], state.tapePositionSec);
      const current = config.tracks[side][index];
      if (current) trackOnce(`track-${side}-${index}`, 'mixtape_track_play', { side, track: current.title });
    }
  }

  function step(now, draw) {
    const dt = Math.min(1.5, Math.max(0, (now - lastTime) / 1000));
    lastTime = now;
    const wasPlaying = state.phase === 'playing';
    const playingSide = state.activeSide;
    const positionBefore = state.tapePositionSec;
    if (state.phase === 'playing') dispatch({ type: 'TICK', dt, positionSec: audio.getPosition() ?? undefined });
    else if (state.phase === 'rewinding' || state.phase === 'fast_forwarding') dispatch({ type: 'TICK', dt });
    // Count how far the tape actually played this step (jumps happen while winding, not here).
    if (wasPlaying) measureListening(Math.min(5, Math.max(0, state.tapePositionSec - positionBefore)), playingSide);
    scene.setTransport({ phase: state.phase, side: state.activeSide, progress: progress(state) });
    scene.setLevel(state.phase === 'playing' ? audio.getLevel() : 0);
    scene.update(dt);
    if (draw) scene.render();
    renderClock();
  }
  let framesDrawn = 0;
  const frame = (now) => {
    step(now, true);
    // A few frames in, the player is on screen: let the note make room for it.
    framesDrawn += 1;
    if (framesDrawn === 3 && intro) setTimeout(endIntro, 450);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // requestAnimationFrame stops in background tabs; keep the tape (and auto-flip) moving.
  setInterval(() => {
    if (document.hidden) step(performance.now(), false);
  }, 250);

  // --- Customize studio (only with ?edit=1 on an unlocked card) -----------------------------------
  const drawer = $('#drawer');
  const customizeOpen = $('#customize-open');
  function setDrawer(open) {
    drawer.hidden = !open;
    customizeOpen.hidden = open;
    (open ? $('#customize-close') : customizeOpen).focus({ preventScroll: true });
  }

  if (mode.editable) {
    const form = $('#customize-form');
    const draftStatus = $('#draft-status');
    const audioField = (value) => audioSourceList(value).join(', ');
    const fill = () => {
      for (const name of ['greetingTitle', 'noteBody', 'senderName', 'sideATitle', 'sideBTitle']) form.elements[name].value = config[name];
      form.elements.sideAAudioUrl.value = audioField(config.sideAAudioUrl);
      form.elements.sideBAudioUrl.value = audioField(config.sideBAudioUrl);
      form.elements.artworkShowText.checked = config.artworkShowText;
      form.elements.endOfSide.value = config.endOfSide;
      for (const side of ['A', 'B']) {
        form.elements[`tracks${side}`].value = config.tracks[side].map((track) => `${formatTime(track.start)} ${track.title}`).join('\n');
      }
    };
    let saveTimer = 0;
    const saveDraft = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        draftStatus.textContent = writeDraft(config)
          ? 'Draft saved in this browser. Export to publish it.'
          : 'This draft is too large to keep in the browser. Export it now so it is not lost.';
      }, 300);
    };
    const update = (patch) => {
      config = normalizeConfig({ ...config, ...patch });
      saveDraft();
    };

    form.addEventListener('input', (event) => {
      const { name, value, type } = event.target;
      if (['greetingTitle', 'noteBody', 'senderName'].includes(name)) {
        update({ [name]: value });
        renderNoteText();
      } else if (name === 'sideATitle' || name === 'sideBTitle') {
        update({ [name]: value });
        renderLabels();
        render();
      } else if (name === 'artworkShowText' && type === 'checkbox') {
        update({ artworkShowText: event.target.checked });
        renderLabels();
      }
    });
    form.addEventListener('change', async (event) => {
      const { name, value, files } = event.target;
      if (name === 'sideAAudioUrl' || name === 'sideBAudioUrl') {
        const side = name === 'sideAAudioUrl' ? 'A' : 'B';
        const list = value.split(',').map((item) => item.trim()).filter(Boolean);
        update({ [name]: list });
        audio.setSources(side, list);
      } else if (name === 'tracksA' || name === 'tracksB') {
        // One track per line: "01:00 Kelly"
        const list = value
          .split('\n')
          .map((line) => /^\s*(\d+):(\d{1,2})\s+(.+)$/.exec(line))
          .filter(Boolean)
          .map((match) => ({ start: Number(match[1]) * 60 + Number(match[2]), title: match[3] }));
        update({ tracks: { ...config.tracks, [name === 'tracksA' ? 'A' : 'B']: list } });
        renderTracks();
      } else if (name === 'endOfSide') {
        update({ endOfSide: value });
        dispatch({ type: 'SET_END_OF_SIDE', mode: config.endOfSide });
      } else if ((name === 'artworkA' || name === 'artworkB') && files[0]) {
        const dataUrl = await readArtwork(files[0]);
        update({ [name === 'artworkA' ? 'artworkDataUrl' : 'artworkBDataUrl']: dataUrl });
        renderLabels();
      } else if ((name === 'testAudioA' || name === 'testAudioB') && files[0]) {
        audio.setSources(name === 'testAudioA' ? 'A' : 'B', [URL.createObjectURL(files[0])]);
      }
    });
    $('#artwork-clear').addEventListener('click', () => {
      update({ artworkDataUrl: null, artworkBDataUrl: null });
      form.elements.artworkA.value = '';
      form.elements.artworkB.value = '';
      renderLabels();
    });
    $('#export-config').addEventListener('click', () => downloadConfig(config, { locked: form.elements.lockOnExport.checked }));
    $('#reset-draft').addEventListener('click', () => {
      clearDraft();
      location.reload();
    });
    customizeOpen.addEventListener('click', () => setDrawer(true));
    $('#customize-close').addEventListener('click', () => setDrawer(false));

    fill();
    customizeOpen.hidden = false;
    if (readDraft()) draftStatus.textContent = 'Showing a draft saved in this browser. Export to publish it.';
  }

  // --- Audio ----------------------------------------------------------------------------
  // Created last: a recorded file's length can arrive at any moment, and that dispatches.
  audio = new AudioEngine({
    sources: { A: audioSourceList(config.sideAAudioUrl), B: audioSourceList(config.sideBAudioUrl) },
    synthDurations: synthDurations(config),
    tapeEffects: config.tapeEffects,
    onDuration: (side, seconds) => dispatch({ type: 'SET_DURATION', side, seconds }),
    onSourceStatus: (side, message) => {
      const status = $(`#audio-status-${side}`);
      if (status) status.textContent = message;
    },
  });

  // Tape hiss switch (on the track list card). Off by default.
  const tapeToggle = $('#tape-toggle');
  const showTape = () => tapeToggle.setAttribute('aria-checked', String(audio.tapeEffects));
  tapeToggle.addEventListener('click', () => {
    audio.setTapeEffects(!audio.tapeEffects);
    showTape();
    trackEvent('mixtape_tape_hiss', { enabled: audio.tapeEffects });
  });
  showTape();

  renderTracks();
  render();

  // ?debug=1 exposes the internals for testing from the browser console.
  if (new URLSearchParams(location.search).has('debug')) {
    window.__mixtape = { audio, scene, dispatch, getState: () => state, getConfig: () => config };
  }
}

/** Reads uploaded label artwork as a data URL, downscaling very large images. */
function readArtwork(file) {
  const asDataUrl = () =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  if (file.type === 'image/svg+xml' || file.size < 1_500_000) return asDataUrl();
  return asDataUrl().then(
    (original) =>
      new Promise((resolve) => {
        const image = new Image();
        image.onload = () => {
          const scale = Math.min(1, 2760 / Math.max(image.width, image.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(image.width * scale);
          canvas.height = Math.round(image.height * scale);
          canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.9));
        };
        image.onerror = () => resolve(original);
        image.src = original;
      }),
  );
}

boot();
