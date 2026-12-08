import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  currentTrackIndex,
  synthDurations,
  audioSourceList,
  normalizeConfig,
  noteParagraphs,
  resolveMode,
  serializeConfig,
} from '../js/config.js';

test('defaults carry the Whirl greeting copy', () => {
  const config = normalizeConfig({});
  assert.deepEqual(config, structuredClone(DEFAULT_CONFIG));
  assert.equal(config.greetingTitle, '');
  const paragraphs = noteParagraphs(config.noteBody);
  assert.equal(paragraphs.length, 5);
  assert.match(paragraphs[0], /^Baggy jeans are back\./);
  assert.match(paragraphs[0], /everything sounds cooler on cassette/);
  assert.match(paragraphs[2], /Ronald McDonald House Toronto and the Red Door Family Shelter/);
  assert.equal(paragraphs[4], 'Happy Holidays!');
  assert.equal(config.senderName, '— Whirl');
});

test('unknown and malformed values fall back to defaults', () => {
  const config = normalizeConfig({
    greetingTitle: 42,
    endOfSide: 'explode',
    synthDurationSec: 'abc',
    locked: 'yes',
    artworkDataUrl: '   ',
    somethingElse: true,
  });
  assert.equal(config.greetingTitle, DEFAULT_CONFIG.greetingTitle);
  assert.equal(config.endOfSide, 'flip_then_stop');
  assert.equal(config.synthDurationSec, 300);
  assert.equal(config.locked, false);
  assert.equal(config.artworkDataUrl, null);
  assert.equal('somethingElse' in config, false);
});

test('audio accepts nothing, one file, or an ordered list', () => {
  assert.deepEqual(audioSourceList(null), []);
  assert.deepEqual(audioSourceList(' audio/side-a.mp3 '), ['audio/side-a.mp3']);
  assert.deepEqual(audioSourceList(['a.mp3', '', null, 'b.mp3']), ['a.mp3', 'b.mp3']);

  const config = normalizeConfig({ sideAAudioUrl: ['a.mp3'], sideBAudioUrl: ['b1.mp3', 'b2.mp3'] });
  assert.equal(config.sideAAudioUrl, 'a.mp3');
  assert.deepEqual(config.sideBAudioUrl, ['b1.mp3', 'b2.mp3']);
});

test('the Customize drawer only appears with ?edit=1 on an unlocked card', () => {
  const open = normalizeConfig({});
  const locked = normalizeConfig({ locked: true });
  assert.deepEqual(resolveMode('', open), { locked: false, editable: false });
  assert.deepEqual(resolveMode('?edit=1', open), { locked: false, editable: true });
  assert.deepEqual(resolveMode('?edit=1&locked=1', open), { locked: true, editable: false });
  assert.deepEqual(resolveMode('?edit=1', locked), { locked: true, editable: false });
});

test('export round-trips and can lock the card', () => {
  const draft = normalizeConfig({ sideATitle: 'Winter Jams', sideAAudioUrl: 'audio/side-a.mp3' });
  const exported = JSON.parse(serializeConfig(draft, { locked: true }));
  assert.equal(exported.locked, true);
  assert.equal(exported.sideATitle, 'Winter Jams');
  assert.deepEqual(normalizeConfig(exported), { ...draft, locked: true });
});

test('track list: placeholders by default, cleaned and sorted when supplied', () => {
  const config = normalizeConfig({});
  assert.deepEqual(config.tracks.A.map((t) => t.title), ['Intro', 'Kelly', 'Stephen', 'Brittany', 'Suzanne']);
  assert.deepEqual(config.tracks.B.map((t) => t.title), ['Leigha', 'Emily', 'Colin', 'Outro']);
  assert.deepEqual(synthDurations(config), { A: 300, B: 240 });

  const custom = normalizeConfig({ tracks: { A: [{ title: 'Two', start: 95 }, { title: ' One ', start: 0 }, { title: '' }, null], B: [] } });
  assert.deepEqual(custom.tracks.A, [{ title: 'One', start: 0 }, { title: 'Two', start: 95 }]);
  assert.deepEqual(custom.tracks.B, []);
});

test('the current track follows the tape position', () => {
  const { A } = normalizeConfig({}).tracks;
  assert.equal(currentTrackIndex(A, 0), 0);
  assert.equal(currentTrackIndex(A, 59.5), 0);
  assert.equal(currentTrackIndex(A, 60), 1);
  assert.equal(currentTrackIndex(A, 299), 4);
  assert.equal(currentTrackIndex([{ title: 'Late', start: 10 }], 3), -1);
});
