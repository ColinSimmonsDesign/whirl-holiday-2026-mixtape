// Draws the cassette label sticker for one side onto a canvas, which the 3D scene uses
// as a texture. The label is 92 × 39 mm with a window cut out for the reels, so
// designer artwork should be supplied at that ratio (for example 2760 × 1170 px).

export const BRAND = Object.freeze({
  blue: '#0083d9',
  red: '#ff1d25',
  purple: '#662c91',
  paper: '#fbf7ee',
  ink: '#1d222a',
});

// Physical sizes in centimetres, shared with the 3D cassette model.
export const LABEL = Object.freeze({
  width: 9.2,
  height: 3.9,
  centerY: 0.9, // label centre relative to the cassette centre
  window: { width: 6.2, height: 1.9, centerY: 0.3, radius: 0.28 },
});

const PX_PER_CM = 150;
export const LABEL_PIXELS = Object.freeze({
  width: Math.round(LABEL.width * PX_PER_CM),
  height: Math.round(LABEL.height * PX_PER_CM),
});

const SANS = '"Poppins", "Helvetica Neue", Arial, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, Menlo, monospace';

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (/^https?:/i.test(url)) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Label artwork could not be loaded'));
    image.src = url;
  });
}

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth, weight, startSize, minSize) {
  let size = startSize;
  do {
    ctx.font = `${weight} ${size}px ${SANS}`;
    if (ctx.measureText(text).width <= maxWidth) break;
    size -= 2;
  } while (size > minSize);
  return size;
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {object} options
 * @param {'A'|'B'} options.side
 * @param {string} options.title       cassette title for this side
 * @param {string} options.brand       brand wordmark text
 * @param {HTMLImageElement|null} options.artwork  full-bleed designer artwork
 * @param {boolean} options.showText   overlay the side badge and title on top of artwork
 */
export function drawLabel(canvas, { side, title, brand, artwork, showText }) {
  const W = LABEL_PIXELS.width;
  const H = LABEL_PIXELS.height;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const isB = side === 'B';
  const paper = isB ? BRAND.purple : BRAND.paper;
  const ink = isB ? '#ffffff' : BRAND.ink;
  const accent = isB ? '#ffffff' : BRAND.blue;

  ctx.clearRect(0, 0, W, H);
  ctx.save();
  roundedRect(ctx, 0, 0, W, H, 34);
  ctx.clip();

  const win = {
    w: LABEL.window.width * PX_PER_CM,
    h: LABEL.window.height * PX_PER_CM,
    r: LABEL.window.radius * PX_PER_CM,
  };
  win.x = (W - win.w) / 2;
  win.y = (LABEL.centerY + LABEL.height / 2 - (LABEL.window.centerY + LABEL.window.height / 2)) * PX_PER_CM;

  if (artwork) {
    // Cover-fit the artwork across the whole sticker.
    const scale = Math.max(W / artwork.width, H / artwork.height);
    const w = artwork.width * scale;
    const h = artwork.height * scale;
    ctx.drawImage(artwork, (W - w) / 2, (H - h) / 2, w, h);
  } else {
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, W, H);

    // The 80s tri-stripe, running behind the reel window.
    const stripes = isB ? [BRAND.blue, BRAND.red, BRAND.paper] : [BRAND.blue, BRAND.red, BRAND.purple];
    const stripeH = 46;
    const gap = 12;
    const top = win.y + win.h / 2 - (stripeH * 3 + gap * 2) / 2;
    stripes.forEach((color, index) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, top + index * (stripeH + gap), W, stripeH);
    });

    // Write-on lines under the title.
    ctx.strokeStyle = isB ? 'rgba(255,255,255,0.28)' : 'rgba(29,34,42,0.16)';
    ctx.lineWidth = 2;
    for (const y of [150, 204]) {
      ctx.beginPath();
      ctx.moveTo(228, y);
      ctx.lineTo(W - 60, y);
      ctx.stroke();
    }

    // Hardware-style markings along the bottom edge.
    ctx.fillStyle = isB ? 'rgba(255,255,255,0.78)' : 'rgba(29,34,42,0.7)';
    ctx.font = `500 22px ${MONO}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(`SIDE ${side}  ·  NORMAL POSITION  ·  TYPE I`, 60, H - 30);
    ctx.textAlign = 'right';
    ctx.fillText('C-60  ·  STEREO', W - 60, H - 30);
  }

  if (!artwork || showText) {
    // Side badge.
    ctx.fillStyle = artwork ? 'rgba(20,24,31,0.82)' : accent;
    roundedRect(ctx, 60, 54, 132, 132, 26);
    ctx.fill();
    ctx.fillStyle = artwork ? '#ffffff' : isB ? BRAND.purple : '#ffffff';
    ctx.font = `700 96px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(side, 126, 126);

    // Title and brand.
    const maxWidth = W - 228 - 70;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    if (artwork) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 14;
    }
    ctx.fillStyle = artwork ? '#ffffff' : ink;
    fitText(ctx, title, maxWidth, 700, 70, 34);
    ctx.fillText(title, 228, 128);
    ctx.font = `500 30px ${SANS}`;
    ctx.fillStyle = artwork ? 'rgba(255,255,255,0.9)' : isB ? 'rgba(255,255,255,0.85)' : 'rgba(29,34,42,0.72)';
    ctx.fillText(`${brand} · Side ${side}`, 228, 188);
    ctx.shadowBlur = 0;
  }

  // Punch the reel window through the sticker.
  ctx.globalCompositeOperation = 'destination-out';
  roundedRect(ctx, win.x, win.y, win.w, win.h, win.r);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  ctx.strokeStyle = artwork ? 'rgba(20,24,31,0.35)' : isB ? 'rgba(255,255,255,0.5)' : 'rgba(29,34,42,0.3)';
  ctx.lineWidth = 5;
  roundedRect(ctx, win.x - 2, win.y - 2, win.w + 4, win.h + 4, win.r + 2);
  ctx.stroke();
  ctx.restore();
}

// Whirl's WHIRLMAN wordmark, as supplied (viewBox units; each glyph has its own x offset).
const WORDMARK = {
  width: 1378.5,
  height: 196,
  glyphs: [
    [0, 'M0 0H42V135C42 164 94 164 94 135V0H136V135C136 164 188 164 188 135V0H230V135C230 198 157 218 115 182C73 218 0 198 0 135Z'],
    [0, 'M252 0H294V76H363V0H405V196H363V118H294V196H252Z'],
    [25.5, 'M404 78H446V196H404Z M455 30A30 30 0 1 1 395 30A30 30 0 1 1 455 30Z'],
    [32, 'M464 196V0H534C618 0 635 94 578 121L623 196H574L533 128H506V196ZM506 42V86H533C566 86 566 42 533 42Z', 'evenodd'],
    [34.5, 'M640 0H682V151Q682 154 686 154H750V196H683Q640 196 640 153Z'],
    [34.5, 'M766 196V69C766 8 834 -25 881 18C928 -25 996 8 996 69V196H954V69C954 34 902 34 902 69V196H860V69C860 34 808 34 808 69V196Z'],
    [34.5, 'M1014 196V76C1014 -28 1170 -28 1170 76V196H1128V76C1128 28 1056 28 1056 76V196Z M1122 104A30 30 0 1 1 1062 104A30 30 0 1 1 1122 104Z'],
    [34.5, 'M1188 196V76C1188 -28 1344 -28 1344 76V196H1302V76C1302 28 1230 28 1230 76V196Z'],
  ],
};

/** Printed faceplate on the player: the WHIRLMAN wordmark plus hardware markings. */
export function drawFaceplate(canvas) {
  const W = 1400;
  const H = 200;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  const markHeight = 104;
  const scale = markHeight / WORDMARK.height;
  ctx.save();
  ctx.translate(40, (H - markHeight) / 2);
  ctx.scale(scale, scale);
  ctx.fillStyle = '#000000';
  for (const [offset, d, rule] of WORDMARK.glyphs) {
    ctx.save();
    ctx.translate(offset, 0);
    ctx.fill(new Path2D(d), rule || 'nonzero');
    ctx.restore();
  }
  ctx.restore();

  ctx.fillStyle = 'rgba(29,34,42,0.82)';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  ctx.font = `700 30px ${MONO}`;
  ctx.fillText('STEREO CASSETTE PLAYER', W - 40, 72);
  ctx.font = `700 40px ${MONO}`;
  ctx.fillText('WH-26', W - 40, 124);
}

/** Icon printed on a transport key cap. */
export function drawKeyIcon(canvas, key) {
  const S = 128;
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, S, S);
  ctx.fillStyle = key === 'eject' ? BRAND.red : BRAND.ink;
  const tri = (x1, y1, x2, y2, x3, y3) => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.closePath();
    ctx.fill();
  };
  switch (key) {
    case 'play':
      tri(44, 34, 44, 94, 94, 64);
      break;
    case 'pause':
      ctx.fillRect(40, 36, 18, 56);
      ctx.fillRect(70, 36, 18, 56);
      break;
    case 'rew':
      tri(64, 36, 64, 92, 22, 64);
      tri(106, 36, 106, 92, 64, 64);
      break;
    case 'ff':
      tri(22, 36, 22, 92, 64, 64);
      tri(64, 36, 64, 92, 106, 64);
      break;
    case 'eject':
      tri(30, 72, 98, 72, 64, 32);
      ctx.fillRect(30, 82, 68, 14);
      break;
    default:
      break;
  }
}
