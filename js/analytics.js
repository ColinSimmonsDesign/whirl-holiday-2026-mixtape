// Listening analytics. The card runs inside a frame on the Whirl site, so it can't reach the
// site's Google tag directly. It posts each event to the page around it, and a few lines of
// custom code on that Webflow page pass them on to Google Analytics (see README).
//
// Events (GA4 names):
//   mixtape_insert          pressed "Insert mixtape"
//   mixtape_track_play      a track started playing          { side, track }   once per track per visit
//   mixtape_track_jump      picked a track from the list     { side, track }
//   mixtape_side_flip       the tape was turned over         { to_side, trigger: eject | auto | track }
//   mixtape_progress        heard this share of a side       { side, percent: 25 | 50 | 75 | 100 }
//   mixtape_listen_minute   one more minute actually played  { minute }   count these for total minutes
//   mixtape_note_reopen     reopened the note while listening
//   mixtape_tape_hiss       switched tape hiss on or off     { enabled }

const MESSAGE_SOURCE = 'whirl-mixtape';
const debug = typeof location !== 'undefined' && new URLSearchParams(location.search).has('debug');

export function track(event, params = {}) {
  if (debug) console.debug('[mixtape] event', event, params);
  try {
    if (window.parent && window.parent !== window) {
      // Nothing private is sent: only which side, track or milestone was reached.
      window.parent.postMessage({ source: MESSAGE_SOURCE, event, params }, '*');
    }
  } catch {
    /* analytics must never get in the way of the card */
  }
}

/** Fires an event only the first time its key is seen during this visit. */
export function trackOnce(key, event, params) {
  if (trackOnce.seen.has(key)) return;
  trackOnce.seen.add(key);
  track(event, params);
}
trackOnce.seen = new Set();
