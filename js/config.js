// Card configuration. The published card reads config.json from the server, so every
// visitor sees the same thing. In edit mode (?edit=1) a draft kept in this browser's
// localStorage is layered on top until it is exported back to config.json.

import { END_OF_SIDE_MODES } from './player-machine.js';

export const DRAFT_STORAGE_KEY = 'whirl-holiday-mixtape:draft:v1';

export const DEFAULT_NOTE_BODY = [
  'Baggy jeans are back. Headphones have cords again. And everything sounds cooler on cassette. Who knew?',
  "But some things never go out of style: creativity, collaboration, and connection. We're grateful to work with extraordinary people like you who remind us of that every day.",
  "On your behalf, we've made a donation to Ronald McDonald House Toronto and the Red Door Family Shelter this holiday season.",
  "And because we can't resist a good throwback, we made you a mixtape. Consider this our love letter to a fantastic year of working together.",
  'Happy Holidays!',
].join('\n\n');

export const DEFAULT_CONFIG = Object.freeze({
  greetingTitle: '', // optional heading above the note
  noteBody: DEFAULT_NOTE_BODY,
  senderName: '— Whirl',
  brandName: 'Whirl',
  sideATitle: 'Holiday Mixtape',
  sideBTitle: 'A Fantastic Year',
  // Cassette label artwork: an image URL or data URL. Side B falls back to Side A's art.
  artworkDataUrl: null,
  artworkBDataUrl: null,
  artworkShowText: false,
  // Audio: null (built-in synth), one URL, or an ordered list of URLs per side.
  sideAAudioUrl: null,
  sideBAudioUrl: null,
  // Length of the placeholder sides in seconds (Side B falls back to Side A's when null).
  synthDurationSec: 300,
  synthDurationSecB: 240,
  // Track list shown on the fold-out card: name plus start time in seconds.
  tracks: {
    A: [
      { title: 'Intro', start: 0 },
      { title: 'Kelly', start: 60 },
      { title: 'Stephen', start: 120 },
      { title: 'Brittany', start: 180 },
      { title: 'Suzanne', start: 240 },
    ],
    B: [
      { title: 'Leigha', start: 0 },
      { title: 'Emily', start: 60 },
      { title: 'Colin', start: 120 },
      { title: 'Outro', start: 180 },
    ],
  },
  endOfSide: 'flip_then_stop',
  // Tape hiss, wobble and warmth over the music. Off by default; visitors can switch it on.
  tapeEffects: false,
  locked: false,
});

const TEXT_LIMITS = {
  greetingTitle: 80,
  noteBody: 4000,
  senderName: 80,
  brandName: 24,
  sideATitle: 48,
  sideBTitle: 48,
};

function cleanText(value, fallback, limit) {
  if (typeof value !== 'string') return fallback;
  return value.replace(/\r\n?/g, '\n').slice(0, limit);
}

function cleanImage(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** null | "a.mp3" | ["a.mp3", "b.mp3"]  ->  always an array of non-empty strings. */
export function audioSourceList(value) {
  const list = Array.isArray(value) ? value : [value];
  return list.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim());
}

function cleanAudio(value) {
  const list = audioSourceList(value);
  if (list.length === 0) return null;
  return list.length === 1 ? list[0] : list;
}

function cleanTracks(value, fallback) {
  if (!Array.isArray(value)) return fallback.map((track) => ({ ...track }));
  return value
    .filter((track) => track && typeof track.title === 'string' && track.title.trim())
    .map((track) => ({ title: track.title.trim().slice(0, 40), start: Math.max(0, Number(track.start) || 0) }))
    .sort((a, b) => a.start - b.start)
    .slice(0, 16);
}

export function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const config = { ...DEFAULT_CONFIG };

  for (const [key, limit] of Object.entries(TEXT_LIMITS)) {
    config[key] = cleanText(input[key], DEFAULT_CONFIG[key], limit);
  }
  config.artworkDataUrl = cleanImage(input.artworkDataUrl);
  config.artworkBDataUrl = cleanImage(input.artworkBDataUrl);
  config.artworkShowText = input.artworkShowText === true;
  config.sideAAudioUrl = cleanAudio(input.sideAAudioUrl);
  config.sideBAudioUrl = cleanAudio(input.sideBAudioUrl);

  const synth = Number(input.synthDurationSec);
  config.synthDurationSec = Number.isFinite(synth) ? Math.min(3600, Math.max(20, synth)) : DEFAULT_CONFIG.synthDurationSec;
  const synthB = Number(input.synthDurationSecB);
  config.synthDurationSecB =
    'synthDurationSecB' in input
      ? input.synthDurationSecB !== null && Number.isFinite(synthB) ? Math.min(3600, Math.max(20, synthB)) : null
      : DEFAULT_CONFIG.synthDurationSecB;
  const tracks = input.tracks && typeof input.tracks === 'object' ? input.tracks : {};
  config.tracks = { A: cleanTracks(tracks.A, DEFAULT_CONFIG.tracks.A), B: cleanTracks(tracks.B, DEFAULT_CONFIG.tracks.B) };
  config.endOfSide = END_OF_SIDE_MODES.includes(input.endOfSide) ? input.endOfSide : DEFAULT_CONFIG.endOfSide;
  config.tapeEffects = input.tapeEffects === true;
  config.locked = input.locked === true;
  return config;
}

/**
 * Decides whether the Customize drawer may appear.
 * A locked card (config.locked or ?locked=1) never shows it; otherwise it needs ?edit=1.
 */
export function resolveMode(search, config) {
  const params = new URLSearchParams(search || '');
  const locked = config.locked === true || params.get('locked') === '1';
  const editable = !locked && params.get('edit') === '1';
  return { locked, editable };
}

export function synthDurations(config) {
  return { A: config.synthDurationSec, B: config.synthDurationSecB ?? config.synthDurationSec };
}

/** Index of the track playing at a position, or -1 before the first one. */
export function currentTrackIndex(tracks, positionSec) {
  let index = -1;
  tracks.forEach((track, i) => {
    if (track.start <= positionSec + 0.01) index = i;
  });
  return index;
}

export function noteParagraphs(noteBody) {
  return String(noteBody || '')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

export function serializeConfig(config, { locked } = {}) {
  const normalized = normalizeConfig({ ...config, locked: locked ?? config.locked });
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

// --- Browser-only helpers (not used by the unit tests) -------------------------------

export async function fetchPublishedConfig(url = 'config.json') {
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return normalizeConfig(await response.json());
  } catch (error) {
    console.warn(`[mixtape] Could not load ${url}; using built-in defaults.`, error);
    return normalizeConfig({});
  }
}

export function readDraft() {
  try {
    const stored = localStorage.getItem(DRAFT_STORAGE_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

export function writeDraft(config) {
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(config));
    return true;
  } catch {
    return false; // storage full (large artwork) or blocked; the export still works
  }
}

export function clearDraft() {
  try {
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function downloadConfig(config, { locked }) {
  const blob = new Blob([serializeConfig(config, { locked })], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'config.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
