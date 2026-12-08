// Three.js viewport: an original 80s-style cassette player in Whirl's colours, resting in
// a snowdrift. Everything is procedural geometry, so each moving part (door, keys, reels,
// cassette) can be animated and nothing is fetched at runtime.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BRAND, LABEL, drawFaceplate, drawKeyIcon } from './label.js';

// Dimensions in centimetres.
const BODY = { w: 14.6, h: 10.6, d: 3.4 }; // landscape, a little larger than the cassette it holds
const BAY = { w: 10.8, h: 7, y: -1.4 };
const CASSETTE = { w: 10, h: 6.4, d: 1.1, reelX: 2.125, reelY: 0.3 };
const DOOR_OPEN = THREE.MathUtils.degToRad(32);
const SINK = 0.3; // how deep the player sits in the snow
const SEAT = new THREE.Vector3(0, BAY.h / 2 + 0.2, -0.82); // cassette pose inside the door, in door-hinge space
const ENTRY = new THREE.Vector3(0, SEAT.y + 7.6, SEAT.z);
const FLIP = new THREE.Vector3(0, ENTRY.y + 0.6, 1.9);
const PACK = { min: 1.15, max: 2.35 }; // tape pack radius, empty and full
const TAPE_SPEED = 4.76; // cm per second, the real cassette standard
const KEYS = ['rew', 'play', 'ff', 'pause', 'eject'];

const easeInOut = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
const easeOut = (k) => 1 - (1 - k) ** 3;
const easeIn = (k) => k * k * k;
const easeOutBack = (k) => 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2;

function snowHeight(x, z) {
  const rolling =
    Math.sin(x * 0.07 + 1.3) * Math.cos(z * 0.06 - 0.4) * 1.3 +
    Math.sin(x * 0.19 + z * 0.13) * 0.32 +
    Math.cos(x * 0.045 - z * 0.11) * 0.9;
  const settle = 1 - Math.exp(-((x / 10) ** 2 + (z / 8) ** 2)); // flatter where the player rests
  const driftBehind = 6 * Math.exp(-(((x + 4) / 17) ** 2 + ((z + 13) / 7) ** 2));
  const driftRight = 2.6 * Math.exp(-(((x - 24) / 12) ** 2 + ((z + 6) / 9) ** 2));
  // A low bank pushed up around the base of the player.
  const bank = 0.18 * Math.exp(-(((x - 0.6) / 9) ** 2 + ((z - 3.4) / 1.5) ** 2)) + 0.5 * Math.exp(-((x / 9) ** 2 + ((z + 2.6) / 1.6) ** 2));
  // The drift the headphones lean against, off to the right.
  const propDrift = 4.4 * Math.exp(-(((x - 21.6) / 6.5) ** 2 + ((z + 3.6) / 4.2) ** 2));
  return rolling * settle + driftBehind + driftRight + bank + propDrift;
}
const SNOW_ZERO = snowHeight(0, 0);
const groundAt = (x, z) => snowHeight(x, z) - SNOW_ZERO;

function roundedRect(target, w, h, r, cx = 0, cy = 0) {
  const x = cx - w / 2;
  const y = cy - h / 2;
  target.moveTo(x + r, y);
  target.lineTo(x + w - r, y);
  target.quadraticCurveTo(x + w, y, x + w, y + r);
  target.lineTo(x + w, y + h - r);
  target.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  target.lineTo(x + r, y + h);
  target.quadraticCurveTo(x, y + h, x, y + h - r);
  target.lineTo(x, y + r);
  target.quadraticCurveTo(x, y, x + r, y);
  return target;
}

/**
 * A flat ribbon following a path of [z, y] points with mitred corners, so it reads as one
 * unbroken line. It lies in the YZ plane, `thickness` deep and centred on x = 0.
 */
function stripeRibbon(points, halfWidth, thickness) {
  const path = points.map(([z, y]) => new THREE.Vector2(z, y));
  const left = [];
  const right = [];
  path.forEach((point, i) => {
    const before = i > 0 ? point.clone().sub(path[i - 1]).normalize() : null;
    const after = i < path.length - 1 ? path[i + 1].clone().sub(point).normalize() : null;
    const direction = (before && after ? before.clone().add(after) : before || after).normalize();
    const normal = new THREE.Vector2(-direction.y, direction.x);
    // At a bend the offset lengthens so both edges stay parallel to their segments.
    const reference = before || after;
    const stretch = halfWidth / Math.max(0.3, normal.dot(new THREE.Vector2(-reference.y, reference.x)));
    left.push(point.clone().addScaledVector(normal, stretch));
    right.push(point.clone().addScaledVector(normal, -stretch));
  });
  const shape = new THREE.Shape([...left, ...right.reverse()]);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geometry.rotateY(-Math.PI / 2); // shape x becomes z; the extrusion runs along x
  geometry.translate(thickness / 2, 0, 0);
  return geometry;
}

/** A bevelled rounded slab lying in XY, spanning z = 0..t, with optional rectangular holes. */
function slab({ w, h, t, r, bevel = 0.06, holes = [] }) {
  const shape = roundedRect(new THREE.Shape(), w - bevel * 2, h - bevel * 2, Math.max(0.01, r - bevel));
  for (const hole of holes) {
    shape.holes.push(roundedRect(new THREE.Path(), hole.w + bevel * 2, hole.h + bevel * 2, hole.r ?? 0.2, hole.x ?? 0, hole.y ?? 0));
  }
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: t - bevel * 2,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 10,
  });
  geometry.translate(0, 0, bevel);
  return geometry;
}

function canvasTexture(canvas) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function brushedTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#8c8c8c';
  ctx.fillRect(0, 0, size, size);
  // Thousands of hair-fine horizontal strokes: a clean, even satin grain.
  for (let i = 0; i < 5200; i += 1) {
    const shade = 130 + Math.floor(Math.random() * 55);
    ctx.fillStyle = `rgba(${shade},${shade},${shade},0.22)`;
    ctx.fillRect(Math.random() * size - 60, Math.random() * size, 60 + Math.random() * 380, 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(0.35, 1.1);
  texture.anisotropy = 8;
  return texture;
}

/** Porous open-cell foam: densely packed dark pits of varying size. */
function foamTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#b0b0b0';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 5200; i += 1) {
    const shade = Math.random() < 0.7 ? 40 + Math.random() * 70 : 190 + Math.random() * 60;
    ctx.fillStyle = `rgba(${shade},${shade},${shade},0.55)`;
    ctx.beginPath();
    ctx.arc(Math.random() * size, Math.random() * size, 0.8 + Math.random() * 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2.2, 2.2);
  return texture;
}

/** Soft, low-contrast mottling that breaks up the snow's surface. */
function snowTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);
  ctx.filter = 'blur(5px)';
  for (let i = 0; i < 420; i += 1) {
    const shade = 90 + Math.random() * 90;
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.beginPath();
    ctx.arc(Math.random() * size, Math.random() * size, 5 + Math.random() * 12, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(24, 16);
  return texture;
}

function softDotTexture(inner, outer) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, inner);
  gradient.addColorStop(1, outer);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

/**
 * @param {HTMLElement} container
 * @param {object} options
 * @param {{A: HTMLCanvasElement, B: HTMLCanvasElement}} options.labels  cassette label canvases
 * @param {string} options.brand
 * @param {boolean} options.reducedMotion
 * @param {(key: string) => void} options.onKey   a 3D transport key was clicked
 * @param {(name: string) => void} options.onCue  a mechanical moment worth a sound effect
 */
export function createScene(container, { labels, brand, reducedMotion = false, onKey, onCue, onVolume }) {
  const cue = onCue || (() => {});
  const coarse = matchMedia('(pointer: coarse)').matches;

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping; // keeps the brand colours true
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.append(renderer.domElement);

  const scene = new THREE.Scene();
  const mist = new THREE.Color('#CCDAE9'); // distant snow fades to this cool blue-grey, which is what makes the flakes readable
  // A soft winter sky: a little deeper overhead so the falling snow reads against it,
  // easing down to the mist colour that the snowdrift fades into.
  const skyCanvas = document.createElement('canvas');
  skyCanvas.width = 4;
  skyCanvas.height = 256;
  const skyContext = skyCanvas.getContext('2d');
  const skyGradient = skyContext.createLinearGradient(0, 0, 0, 256);
  skyGradient.addColorStop(0, '#B7C9DD');
  skyGradient.addColorStop(0.6, '#CCDAE9');
  skyGradient.addColorStop(1, '#CCDAE9');
  skyContext.fillStyle = skyGradient;
  skyContext.fillRect(0, 0, 4, 256);
  scene.background = canvasTexture(skyCanvas);
  scene.fog = new THREE.FogExp2(mist, 0.0105);
  const pmrem = new THREE.PMREMGenerator(renderer);
  // A small photo-studio environment for reflections: a warm softbox, a cool strip, a rim
  // strip, white bounce from the snow below, and a broad pale panel behind the camera.
  const studio = new THREE.Scene();
  const card = (color, strength, w, h, x, y, z) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(strength), side: THREE.DoubleSide }),
    );
    mesh.position.set(x, y, z);
    mesh.lookAt(0, 0, 0);
    studio.add(mesh);
  };
  studio.add(new THREE.Mesh(new THREE.SphereGeometry(50), new THREE.MeshBasicMaterial({ color: '#8FA6C4', side: THREE.BackSide })));
  card('#FFF1DE', 9, 22, 12, -20, 18, 16);
  card('#DCE9FF', 3, 6, 30, 26, 6, 10);
  card('#FFFFFF', 5, 30, 4, 4, 14, -24);
  card('#FFFFFF', 1.6, 90, 90, 0, -12, 0);
  card('#E4EBF5', 1.5, 46, 30, 0, 8, 34); // broad soft panel behind the camera lights the front
  card('#56627A', 1, 9, 16, 14, 2, 30); // a slim darker card keeps some contrast in the silver
  scene.environment = pmrem.fromScene(studio, 0.02).texture;
  scene.environmentIntensity = 0.95;

  const camera = new THREE.PerspectiveCamera(32, 1, 1, 400);
  const TARGET = new THREE.Vector3(0, 6.6, 0);
  const VIEW_DIRECTION = new THREE.Vector3(Math.sin(-0.1) * Math.cos(0.4), Math.sin(0.4), Math.cos(-0.1) * Math.cos(0.4));
  let baseDistance = 50;

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(TARGET);
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed = 0.6;
  controls.minPolarAngle = THREE.MathUtils.degToRad(38);
  controls.maxPolarAngle = THREE.MathUtils.degToRad(87);
  controls.minAzimuthAngle = THREE.MathUtils.degToRad(-62);
  controls.maxAzimuthAngle = THREE.MathUtils.degToRad(62);

  // --- Lighting: warm key, cool fill, rim -------------------------------------------------
  // A low, warm key from the front-left gives the top, front and side three distinct values;
  // a cool sky keeps the shadows blue.
  scene.add(new THREE.HemisphereLight('#DCE7FF', '#F4F6FB', 0.85));
  const key = new THREE.DirectionalLight('#FFEEDB', 2.5);
  key.position.set(-26, 22, 26);
  key.castShadow = true;
  key.shadow.mapSize.setScalar(coarse ? 1024 : 2048);
  Object.assign(key.shadow.camera, { left: -17, right: 27, top: 18, bottom: -12, near: 8, far: 90 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  scene.add(key);
  const fill = new THREE.DirectionalLight('#CBDCFF', 0.6);
  fill.position.set(26, 12, 18);
  scene.add(fill);
  const rim = new THREE.DirectionalLight('#FFFFFF', 1.8); // crisp highlight along the top edges
  rim.position.set(10, 16, -30);
  scene.add(rim);

  // --- Materials ------------------------------------------------------------------------
  const brushed = brushedTexture();
  const mat = {
    // Anodized metal: coloured highlights, no lacquer.
    blue: new THREE.MeshStandardMaterial({ color: BRAND.blue, metalness: 0.85, roughness: 0.36, envMapIntensity: 1.3 }),
    // Open-cell foam: fully rough, with a soft fuzzy sheen at grazing angles and a porous bump.
    foam: new THREE.MeshPhysicalMaterial({
      color: '#1E6A9C',
      metalness: 0,
      roughness: 1,
      sheen: 1,
      sheenRoughness: 0.75,
      sheenColor: new THREE.Color('#9CCBEA'),
      bumpMap: foamTexture(),
      bumpScale: 1.6,
      envMapIntensity: 0.4,
    }),

    silver: new THREE.MeshPhysicalMaterial({ color: '#DDE2EA', metalness: 1, roughness: 0.42, roughnessMap: brushed, anisotropy: 0.7 }),
    keyMetal: new THREE.MeshStandardMaterial({ color: '#E6EAF0', metalness: 1, roughness: 0.22 }),
    charcoal: new THREE.MeshStandardMaterial({ color: '#1D222A', metalness: 0.2, roughness: 0.7 }),
    shell: new THREE.MeshStandardMaterial({ color: '#262B33', metalness: 0.05, roughness: 0.42 }),
    blue2: new THREE.MeshStandardMaterial({ color: '#35A6F2', metalness: 0.2, roughness: 0.4 }),
    red: new THREE.MeshStandardMaterial({ color: BRAND.red, metalness: 0.1, roughness: 0.35 }),
    purple: new THREE.MeshStandardMaterial({ color: BRAND.purple, metalness: 0.05, roughness: 0.5 }),
    white: new THREE.MeshStandardMaterial({ color: '#F4F2EC', metalness: 0, roughness: 0.45 }),
    tape: new THREE.MeshStandardMaterial({ color: '#2E1F18', metalness: 0.35, roughness: 0.32 }),
    // Clear acrylic without a costly transmission pass: a black, additive layer shows only
    // its reflections, so highlights slide across the window as the view turns.
    glass: new THREE.MeshPhysicalMaterial({
      color: '#000000',
      metalness: 0,
      roughness: 0.04,
      ior: 1.49,
      specularIntensity: 1,
      envMapIntensity: 2.2,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    }),
    tint: new THREE.MeshBasicMaterial({ color: '#0B1220', transparent: true, opacity: 0.06, depthWrite: false }),
    // Slightly below white so drifts keep a lit and a shaded side; the sheen gives a soft,
    // cool glow at grazing angles.
    snow: new THREE.MeshPhysicalMaterial({
      color: '#ECF0F5',
      roughness: 0.95,
      metalness: 0,
      envMapIntensity: 0.35,
      sheen: 0.45,
      sheenRoughness: 0.55,
      sheenColor: new THREE.Color('#DCE8FF'),
      bumpMap: snowTexture(),
      bumpScale: 0.4,
    }),
  };
  // Only the snow fades into the mist; the hardware keeps its true brand colours.
  for (const [name, material] of Object.entries(mat)) material.fog = name === 'snow';
  const solid = (geometry, material, { cast = true, receive = true } = {}) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    return mesh;
  };

  // --- Snowdrift ------------------------------------------------------------------------
  const groundGeometry = new THREE.PlaneGeometry(280, 190, 240, 170);
  groundGeometry.rotateX(-Math.PI / 2);
  const groundPositions = groundGeometry.attributes.position;
  const ground = solid(groundGeometry, mat.snow, { cast: false });
  ground.position.z = -20;
  // The plane sits 20 cm back, so sample the snow height in world space.
  for (let i = 0; i < groundPositions.count; i += 1) {
    groundPositions.setY(i, groundAt(groundPositions.getX(i), groundPositions.getZ(i) - 20));
  }
  groundGeometry.computeVertexNormals();
  scene.add(ground);

  const contactGeometry = new THREE.PlaneGeometry(18, 6.5, 24, 10);
  contactGeometry.rotateX(-Math.PI / 2);
  contactGeometry.translate(0.4, 0, 0.3);
  for (let i = 0; i < contactGeometry.attributes.position.count; i += 1) {
    const p = contactGeometry.attributes.position;
    p.setY(i, groundAt(p.getX(i), p.getZ(i)) + 0.07);
  }
  const contact = new THREE.Mesh(
    contactGeometry,
    new THREE.MeshBasicMaterial({
      map: softDotTexture('rgba(70,92,130,0.35)', 'rgba(70,92,130,0)'),
      transparent: true,
      depthWrite: false,
      fog: false,
    }),
  );
  contact.renderOrder = 1;
  scene.add(contact);

  // --- Player ---------------------------------------------------------------------------
  const playerRoot = new THREE.Group();
  playerRoot.rotation.y = 0.2;
  const tilt = new THREE.Group();
  tilt.rotation.x = -0.06; // near upright, so the keys along the top stay in view
  const player = new THREE.Group();
  player.position.y = BODY.h / 2 - SINK;
  scene.add(playerRoot.add(tilt.add(player)));
  const front = BODY.d / 2;

  const body = solid(
    slab({ w: BODY.w, h: BODY.h, t: BODY.d, r: 0.6, bevel: 0.2, holes: [{ w: BAY.w, h: BAY.h, y: BAY.y, r: 0.3 }] }),
    mat.blue,
  );
  body.position.z = -front;
  player.add(body);

  const bayBack = solid(new THREE.BoxGeometry(BAY.w + 0.6, BAY.h + 0.6, 0.1), mat.charcoal, { cast: false });
  bayBack.position.set(0, BAY.y, 0.25);
  player.add(bayBack);
  for (const side of [-1, 1]) {
    const spindle = solid(new THREE.CylinderGeometry(0.34, 0.34, 1, 20), mat.keyMetal, { cast: false });
    spindle.rotation.x = Math.PI / 2;
    spindle.position.set(side * CASSETTE.reelX, BAY.y + CASSETTE.reelY, 0.8);
    player.add(spindle);
  }

  // Creative Red pinstripe wrapping the body, above a brushed faceplate with the wordmark.
  const EDGE = 0.2; // the body's rounded edge; the stripe stops short of it and a small piece carries it round
  const stripe = solid(new THREE.BoxGeometry(BODY.w - EDGE * 2, 0.22, 0.08), mat.red, { cast: false });
  stripe.position.set(0, 4.52, front);
  player.add(stripe);
  const STRIPE_KINK = 3.3; // height where the side stripe turns toward the front
  for (const sx of [-1, 1]) {
    const x = sx * (BODY.w / 2);
    // One continuous ribbon: up the middle of the side, diagonally forward, then level for
    // a short run so it meets the corner pieces at the same height and width.
    const sideStripe = solid(
      stripeRibbon(
        [
          [0, -BODY.h / 2],
          [0, STRIPE_KINK],
          [front - EDGE - 0.3, 4.52],
          [front - EDGE + 0.02, 4.52],
        ],
        0.11,
        0.08,
      ),
      mat.red,
      { cast: false },
    );
    sideStripe.position.x = x;
    player.add(sideStripe);
    // Short facets carry the stripe round the rounded corner between the side and the front.
    for (let i = 0; i < 5; i += 1) {
      const turn = ((i + 0.5) / 5) * (Math.PI / 2);
      const facet = solid(new THREE.BoxGeometry(0.085, 0.22, 0.08), mat.red, { cast: false });
      facet.position.set(sx * (BODY.w / 2 - EDGE + Math.cos(turn) * EDGE), 4.52, front - EDGE + Math.sin(turn) * EDGE);
      facet.rotation.y = sx * (Math.PI / 2 - turn);
      player.add(facet);
    }

    // Side details: two ribbed grip panels, a battery-door seam and a screw.
    for (const panel of [
      { y: -3.75, z0: 0.3, z1: 1.2 },
      { y: 3.2, z0: -1.2, z1: -0.3 },
    ]) {
      for (let i = 0; i < 8; i += 1) {
        const rib = solid(new THREE.BoxGeometry(0.06, 1.7, 0.045), mat.blue, { cast: false });
        rib.position.set(x, panel.y, panel.z0 + ((panel.z1 - panel.z0) * i) / 7);
        player.add(rib);
      }
    }
    const seam = solid(new THREE.BoxGeometry(0.03, 0.05, front - 0.45), mat.charcoal, { cast: false });
    seam.position.set(x, -2.65, (front - 0.2 + 0.14) / 2);
    const sideScrew = solid(new THREE.CylinderGeometry(0.15, 0.15, 0.06, 16), mat.silver, { cast: false });
    sideScrew.rotation.z = Math.PI / 2;
    sideScrew.position.set(x, -4.4, -0.9);
    player.add(seam, sideScrew);
  }
  const strip = solid(slab({ w: 13.6, h: 1.75, t: 0.1, r: 0.25, bevel: 0.03 }), mat.silver, { cast: false });
  strip.position.set(0, 3.3, front);
  player.add(strip);
  const faceplateCanvas = document.createElement('canvas');
  const faceplateTexture = canvasTexture(faceplateCanvas);
  const faceplate = new THREE.Mesh(
    new THREE.PlaneGeometry(11.6, 1.657),
    new THREE.MeshStandardMaterial({ map: faceplateTexture, transparent: true, roughness: 0.6, depthWrite: false, fog: false }),
  );
  faceplate.position.set(-0.75, 3.3, front + 0.105);
  player.add(faceplate);

  const led = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 20, 12),
    new THREE.MeshStandardMaterial({ color: '#5a0d10', emissive: BRAND.red, emissiveIntensity: 0, roughness: 0.3, fog: false }),
  );
  led.scale.z = 0.5;
  led.position.set(6.05, 3.3, front + 0.12);
  player.add(led);

  // Five silver transport keys along the top edge.
  const keyGeometry = slab({ w: 1.75, h: 2.6, t: 0.6, r: 0.3, bevel: 0.1 });
  const keys = {};
  const pickable = [];
  KEYS.forEach((name, index) => {
    const group = new THREE.Group();
    group.position.set(-5.4 + index * 2.15, BODY.h / 2 - 0.08, 0);
    group.rotation.x = -Math.PI / 2; // the slab's thickness now points up
    const cap = solid(keyGeometry, mat.keyMetal);
    const iconCanvas = document.createElement('canvas');
    drawKeyIcon(iconCanvas, name);
    const icon = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 1.5),
      new THREE.MeshBasicMaterial({ map: canvasTexture(iconCanvas), transparent: true, depthWrite: false, fog: false }),
    );
    icon.position.z = 0.605;
    group.add(cap, icon);
    cap.userData.key = name;
    icon.userData.key = name;
    pickable.push(cap, icon);
    player.add(group);
    keys[name] = { group, restY: group.position.y, depth: 0, target: 0, pulse: 0 };
  });

  // Volume thumbwheel on the left side; drag it to change the volume.
  const wheelGroup = new THREE.Group();
  wheelGroup.position.set(-BODY.w / 2 + 0.3, 0.55, -0.85);
  const wheel = solid(new THREE.CylinderGeometry(0.95, 0.95, 0.5, 40), mat.charcoal);
  wheel.rotation.x = Math.PI / 2;
  wheelGroup.add(wheel);
  for (let i = 0; i < 20; i += 1) {
    const ridge = solid(new THREE.BoxGeometry(0.1, 0.12, 0.52), i === 0 ? mat.red : mat.silver, { cast: false });
    const angle = (i / 20) * Math.PI * 2 + Math.PI;
    ridge.position.set(Math.cos(angle) * 0.95, Math.sin(angle) * 0.95, 0);
    ridge.rotation.z = angle + Math.PI / 2;
    wheelGroup.add(ridge);
  }
  player.add(wheelGroup);
  const wheelHit = new THREE.Mesh(
    new THREE.BoxGeometry(2.4, 3, 1.6),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }),
  );
  wheelHit.position.set(-BODY.w / 2 - 0.3, 0.55, -0.85);
  player.add(wheelHit);

  const jack = { x: 6, z: 0 };
  const plugCollar = solid(new THREE.CylinderGeometry(0.34, 0.34, 0.3, 24), mat.silver);
  plugCollar.position.set(jack.x, BODY.h / 2 + 0.15, jack.z);
  const plugBody = solid(new THREE.CylinderGeometry(0.44, 0.44, 1.3, 24), mat.purple);
  plugBody.position.set(jack.x, BODY.h / 2 + 0.95, jack.z);
  const plugRelief = solid(new THREE.CylinderGeometry(0.17, 0.44, 0.9, 24), mat.purple);
  plugRelief.position.set(jack.x, BODY.h / 2 + 2.05, jack.z);
  player.add(plugCollar, plugBody, plugRelief);

  // Hinged cassette door.
  const doorPivot = new THREE.Group();
  doorPivot.position.set(0, BAY.y - BAY.h / 2 - 0.2, front + 0.04);
  player.add(doorPivot);
  const doorFrame = solid(
    slab({ w: BAY.w + 0.5, h: BAY.h + 0.4, t: 0.3, r: 0.4, bevel: 0.06, holes: [{ w: 9.5, h: 5, y: 0.45, r: 1.35 }] }),
    mat.silver,
  );
  doorFrame.position.set(0, SEAT.y, 0);
  // The window: a gently crowned, bevelled acrylic lens sitting slightly proud of the frame,
  // with a dark gasket so its bright edge has contrast, and a faint smoke tint behind.
  const lensGeometry = slab({ w: 9.36, h: 4.86, t: 0.14, r: 1.28, bevel: 0.05 });
  for (let i = 0; i < lensGeometry.attributes.position.count; i += 1) {
    const p = lensGeometry.attributes.position;
    p.setZ(i, p.getZ(i) - 0.07 * ((p.getX(i) / 4.7) ** 2 + (p.getY(i) / 2.45) ** 2));
  }
  lensGeometry.computeVertexNormals();
  const doorGlass = new THREE.Mesh(lensGeometry, mat.glass);
  doorGlass.position.set(0, SEAT.y + 0.45, 0.2);
  doorGlass.renderOrder = 4;
  const doorTint = new THREE.Mesh(new THREE.PlaneGeometry(9.4, 4.9), mat.tint);
  doorTint.position.set(0, SEAT.y + 0.45, 0.12);
  doorTint.renderOrder = 3;
  const gasket = solid(
    slab({ w: 9.56, h: 5.06, t: 0.3, r: 1.38, bevel: 0.02, holes: [{ w: 9.36, h: 4.86, r: 1.28 }] }),
    mat.charcoal,
    { cast: false },
  );
  gasket.position.set(0, SEAT.y + 0.45, 0.012);
  doorPivot.add(doorFrame, doorGlass, doorTint, gasket);
  for (const sx of [-1, 1]) {
    const screw = solid(new THREE.CylinderGeometry(0.16, 0.16, 0.08, 16), mat.charcoal, { cast: false });
    screw.rotation.x = Math.PI / 2;
    screw.position.set(sx * 4.9, 1.05, 0.32);
    doorPivot.add(screw);
  }
  const entryMarker = new THREE.Object3D();
  entryMarker.position.copy(ENTRY);
  doorPivot.add(entryMarker);

  // --- Cassette -------------------------------------------------------------------------
  const cassette = new THREE.Group();
  const shell = solid(
    slab({
      w: CASSETTE.w,
      h: CASSETTE.h,
      t: CASSETTE.d,
      r: 0.35,
      bevel: 0.07,
      holes: [{ w: LABEL.window.width, h: LABEL.window.height, y: LABEL.window.centerY, r: LABEL.window.radius }],
    }),
    mat.shell,
  );
  shell.position.z = -CASSETTE.d / 2;
  cassette.add(shell);

  const labelTextures = { A: canvasTexture(labels.A), B: canvasTexture(labels.B) };
  for (const side of ['A', 'B']) {
    const sign = side === 'A' ? 1 : -1;
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(LABEL.width, LABEL.height),
      new THREE.MeshStandardMaterial({ map: labelTextures[side], roughness: 0.82, alphaTest: 0.5, alphaToCoverage: true, fog: false }),
    );
    label.position.set(0, LABEL.centerY, sign * (CASSETTE.d / 2 + 0.012));
    if (side === 'B') label.rotation.y = Math.PI;
    label.receiveShadow = true;
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(LABEL.window.width, LABEL.window.height), mat.glass);
    pane.position.set(0, LABEL.window.centerY, sign * (CASSETTE.d / 2 - 0.05));
    if (side === 'B') pane.rotation.y = Math.PI;
    pane.renderOrder = 2;
    // Raised trapezoid around the head opening, plus corner screws.
    const ridgeShape = new THREE.Shape();
    ridgeShape.moveTo(-3.6, -3.05);
    ridgeShape.lineTo(3.6, -3.05);
    ridgeShape.lineTo(3.1, -1.75);
    ridgeShape.lineTo(-3.1, -1.75);
    ridgeShape.closePath();
    const ridge = solid(new THREE.ExtrudeGeometry(ridgeShape, { depth: 0.06, bevelEnabled: false }), mat.shell, { cast: false });
    ridge.position.z = sign === 1 ? CASSETTE.d / 2 : -CASSETTE.d / 2 - 0.06;
    cassette.add(label, pane, ridge);
    for (const [x, y] of [
      [-4.55, 2.8],
      [4.55, 2.8],
      [-4.55, -2.8],
      [4.55, -2.8],
      [0, -2.45],
    ]) {
      const screw = solid(new THREE.CylinderGeometry(0.13, 0.13, 0.05, 12), mat.silver, { cast: false });
      screw.rotation.x = Math.PI / 2;
      screw.position.set(x, y, sign * (CASSETTE.d / 2 + (y === -2.45 ? 0.07 : 0.01)));
      cassette.add(screw);
    }
  }
  const ribbon = solid(new THREE.BoxGeometry(5.6, 0.06, 0.4), mat.tape, { cast: false });
  ribbon.position.set(0, -CASSETTE.h / 2 - 0.01, 0);
  cassette.add(ribbon);

  const hubShape = new THREE.Shape().absarc(0, 0, 1.1, 0, Math.PI * 2);
  hubShape.holes.push(new THREE.Path().absarc(0, 0, 0.62, 0, Math.PI * 2, true));
  const hubGeometry = new THREE.ExtrudeGeometry(hubShape, { depth: 0.72, bevelEnabled: false, curveSegments: 28 });
  hubGeometry.translate(0, 0, -0.36);
  const packGeometry = new THREE.CylinderGeometry(1, 1, 0.5, 48);
  packGeometry.rotateX(Math.PI / 2);
  const reels = [-1, 1].map((sx) => {
    const reel = new THREE.Group();
    reel.position.set(sx * CASSETTE.reelX, CASSETTE.reelY, 0);
    const hub = new THREE.Group();
    hub.add(solid(hubGeometry, mat.white, { cast: false }));
    for (let i = 0; i < 6; i += 1) {
      const tooth = solid(new THREE.BoxGeometry(0.2, 0.3, 0.72), mat.white, { cast: false });
      const angle = (i / 6) * Math.PI * 2;
      tooth.position.set(Math.cos(angle) * 0.5, Math.sin(angle) * 0.5, 0);
      tooth.rotation.z = angle + Math.PI / 2;
      hub.add(tooth);
    }
    for (let i = 0; i < 3; i += 1) {
      // Dark marks on the hub face make the rotation readable.
      const mark = solid(new THREE.BoxGeometry(0.34, 0.1, 0.74), mat.charcoal, { cast: false });
      const angle = (i / 3) * Math.PI * 2 + 0.5;
      mark.position.set(Math.cos(angle) * 0.86, Math.sin(angle) * 0.86, 0);
      mark.rotation.z = angle;
      hub.add(mark);
    }
    const pack = solid(packGeometry, mat.tape, { cast: false });
    reel.add(pack, hub);
    cassette.add(reel);
    return { hub, pack };
  });

  // The cassette starts out resting in the snow beside the player.
  const REST = { position: new THREE.Vector3(-10.6, 0, 8), rotation: new THREE.Euler(-0.78, 0.42, 0.1) };
  REST.position.y = groundAt(REST.position.x, REST.position.z) + 1.75;
  cassette.position.copy(REST.position);
  cassette.rotation.copy(REST.rotation);
  scene.add(cassette);
  let inserted = false;

  // --- Corded headphone plug, cable and headphones ------------------------------------------
  scene.updateMatrixWorld(true);
  const cablePoints = [];
  const local = (x, y, z) => player.localToWorld(new THREE.Vector3(x, y, z));
  cablePoints.push(local(jack.x, BODY.h / 2 + 2.4, jack.z), local(jack.x + 0.5, BODY.h / 2 + 3.8, jack.z - 0.3));
  cablePoints.push(new THREE.Vector3(10.4, 11.6, -1.6), new THREE.Vector3(12.8, 7, 0.4), new THREE.Vector3(13.4, 2.6, 2.4));
  // Foam-pad headphones at true scale (the band is about as wide as the player), resting in
  // the snow at the edge of the scene.
  const headphonesRest = new THREE.Group(); // where they lie, and which way they face
  const headphones = new THREE.Group();
  headphonesRest.add(headphones);
  const BAND = 7.2;
  const CUP_DROP = 3.1;
  const band = solid(new THREE.TorusGeometry(BAND, 0.07, 8, 72, Math.PI), mat.silver);
  band.scale.z = 9; // a flat sprung-steel strip rather than a wire
  const bandSleeve = solid(new THREE.TorusGeometry(BAND + 0.02, 0.11, 8, 40, Math.PI * 0.5), mat.silver);
  bandSleeve.scale.z = 7.5;
  bandSleeve.rotation.z = Math.PI * 0.25;
  headphones.add(band, bandSleeve);
  // Foam pad: a soft-edged puck, so the rim catches light the way open-cell foam does.
  const PAD = { r: 2.5, half: 0.72 };
  const padProfile = [new THREE.Vector2(0, -PAD.half)];
  for (let i = 0; i <= 14; i += 1) {
    const angle = -Math.PI / 2 + (i / 14) * Math.PI;
    padProfile.push(new THREE.Vector2(PAD.r - PAD.half + Math.cos(angle) * PAD.half, Math.sin(angle) * PAD.half));
  }
  padProfile.push(new THREE.Vector2(0, PAD.half));
  const padGeometry = new THREE.LatheGeometry(padProfile, 48);
  // Flat-project the texture coordinates so the foam's pores stay even across the face
  // instead of pinching toward the centre.
  for (let i = 0; i < padGeometry.attributes.position.count; i += 1) {
    const p = padGeometry.attributes.position;
    padGeometry.attributes.uv.setXY(i, p.getX(i) / PAD.r + p.getY(i) * 0.35, p.getZ(i) / PAD.r + p.getY(i) * 0.35);
  }
  const pads = [];
  for (const sx of [-1, 1]) {
    const cup = new THREE.Group();
    cup.position.set(sx * BAND, -CUP_DROP, 0);
    const slider = solid(new THREE.BoxGeometry(0.16, 1.5, 0.7), mat.silver);
    slider.position.y = CUP_DROP - 0.6;
    const yoke = solid(new THREE.CylinderGeometry(0.07, 0.07, CUP_DROP - 1, 10), mat.silver);
    yoke.position.y = (CUP_DROP - 1) / 2 + 0.2;
    const driver = solid(new THREE.CylinderGeometry(1.45, 1.45, 0.42, 36), mat.silver);
    driver.rotation.z = Math.PI / 2;
    driver.position.x = sx * 0.55;
    const grille = solid(new THREE.CylinderGeometry(0.95, 0.95, 0.46, 28), mat.charcoal, { cast: false });
    grille.rotation.z = Math.PI / 2;
    grille.position.x = sx * 0.56;
    const pad = solid(padGeometry, mat.foam);
    pad.rotation.z = Math.PI / 2;
    pad.position.x = -sx * 0.25;
    cup.rotation.y = sx * 0.75; // cups swivelled so the foam faces forward
    cup.add(slider, yoke, driver, grille, pad);
    headphones.add(cup);
    pads.push(pad);
  }
  // Propped against a snowdrift: the cups sit in the snow in front and the band leans back
  // until it rests on the drift. The lean is solved from the snow's actual shape.
  const REST_AT = { x: 21.3, z: 3.4 };
  headphonesRest.position.set(REST_AT.x, 0, REST_AT.z);
  headphonesRest.rotation.set(0, -0.22, 0.1);
  scene.add(headphonesRest);
  const settleHeadphones = (lean) => {
    headphones.rotation.x = -lean;
    headphonesRest.position.y = 0;
    headphonesRest.updateMatrixWorld(true);
    // Lift the pair until the lower cup's foam sits a little way into the snow.
    let lift = -Infinity;
    for (const sx of [-1, 1]) {
      const cupAt = headphones.localToWorld(new THREE.Vector3(sx * BAND, -CUP_DROP, 0));
      lift = Math.max(lift, groundAt(cupAt.x, cupAt.z) + PAD.r * 0.62 - cupAt.y);
    }
    headphonesRest.position.y = lift;
    headphonesRest.updateMatrixWorld(true);
    // Smallest clearance between the band and the snow anywhere along its arc.
    let gap = Infinity;
    for (let angle = 0.25; angle <= Math.PI - 0.25; angle += 0.1) {
      const point = headphones.localToWorld(new THREE.Vector3(Math.cos(angle) * BAND, Math.sin(angle) * BAND, 0));
      gap = Math.min(gap, point.y - groundAt(point.x, point.z));
    }
    return gap - 0.3; // zero when the band just rests on the drift
  };
  let bestLean = 1;
  let bestGap = Infinity;
  for (let lean = 0.3; lean <= 1.5; lean += 0.01) {
    const gap = Math.abs(settleHeadphones(lean));
    if (gap < bestGap) {
      bestGap = gap;
      bestLean = lean;
    }
  }
  settleHeadphones(bestLean);
  scene.updateMatrixWorld(true);
  const cupEnd = headphones.localToWorld(new THREE.Vector3(-BAND - 0.55, -CUP_DROP - 1.3, 0));

  // Snow banked up under the raised right cup, so it is resting on something. It is a
  // patch laid over the ground, swelling smoothly out of the main drift and fading to
  // nothing at its edges. Keeping it out of the ground shape leaves the cord untouched.
  const raisedCup = headphones.localToWorld(new THREE.Vector3(BAND, -CUP_DROP, 0));
  const toDrift = new THREE.Vector2(21.6 - raisedCup.x, -3.6 - raisedCup.z).normalize();
  const bankCentre = new THREE.Vector2(raisedCup.x, raisedCup.z).addScaledVector(toDrift, 2.2);
  const bankShape = (x, z) => {
    const dx = x - bankCentre.x;
    const dz = z - bankCentre.y;
    const along = dx * toDrift.x + dz * toDrift.y; // toward the main drift: long and gentle
    const across = -dx * toDrift.y + dz * toDrift.x; // across it: narrow, so it stays clear of the cord
    return Math.exp(-((along / 7.5) ** 2 + (across / 3.3) ** 2));
  };
  const bankRise = (raisedCup.y - PAD.r * 0.15 - groundAt(raisedCup.x, raisedCup.z)) / bankShape(raisedCup.x, raisedCup.z);
  const bankGeometry = new THREE.PlaneGeometry(40, 40, 80, 80);
  bankGeometry.rotateX(-Math.PI / 2);
  bankGeometry.translate(bankCentre.x, 0, bankCentre.y);
  for (let i = 0; i < bankGeometry.attributes.position.count; i += 1) {
    const p = bankGeometry.attributes.position;
    const swell = bankRise * bankShape(p.getX(i), p.getZ(i));
    // As the swell dies away, ease the patch just under the ground so no edge shows.
    const tuck = 0.3 * (1 - THREE.MathUtils.smoothstep(swell, 0.03, 0.5));
    p.setY(i, groundAt(p.getX(i), p.getZ(i)) + swell - tuck);
  }
  bankGeometry.computeVertexNormals();
  scene.add(solid(bankGeometry, mat.snow, { cast: false }));

  // The cord drops from the jack, wanders across the snow in loose curves, runs out of
  // frame toward the viewer, and comes back in to the left cup.
  const onSnow = (x, z) => new THREE.Vector3(x, groundAt(x, z) + 0.17, z);
  cablePoints.push(
    onSnow(13.3, 3.6),
    onSnow(11.6, 6),
    onSnow(8.6, 8.2),
    onSnow(7.4, 11),
    onSnow(9.4, 14.5),
    onSnow(13, 18),
    onSnow(17.5, 20.5),
    onSnow(22, 19),
    onSnow(23.5, 15),
    onSnow(21, 11.6),
    onSnow(18, 10.6),
    onSnow(cupEnd.x - 0.6, cupEnd.z + 2.4),
    onSnow(cupEnd.x + 0.2, cupEnd.z + 0.7),
    cupEnd,
  );
  const cable = solid(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cablePoints, false, 'centripetal'), 640, 0.13, 8),
    mat.purple,
  );
  scene.add(cable);

  // --- Snow sparkle: a scattering of glints that twinkle slowly -----------------------------
  const glints = [0, 1].map((group) => {
    const count = 220;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const x = (Math.random() * 2 - 1) * 42;
      const z = -18 + Math.random() * 42;
      positions.set([x, groundAt(x, z) + 0.08, z], i * 3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const points = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({ map: softDotTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)'), size: 0.16, transparent: true, depthWrite: false }),
    );
    points.userData.phase = group * Math.PI;
    scene.add(points);
    return points;
  });

  // --- Falling snow ---------------------------------------------------------------------
  const FLAKES = reducedMotion ? 180 : coarse ? 380 : 620;
  const flakeBox = { x: 46, top: 44, bottom: -3, zNear: 30, zFar: -40 };
  const flakePositions = new Float32Array(FLAKES * 3);
  const flakeSeeds = new Float32Array(FLAKES * 3); // fall speed, sway phase, sway width
  for (let i = 0; i < FLAKES; i += 1) {
    flakePositions[i * 3] = (Math.random() * 2 - 1) * flakeBox.x;
    flakePositions[i * 3 + 1] = flakeBox.bottom + Math.random() * (flakeBox.top - flakeBox.bottom);
    flakePositions[i * 3 + 2] = flakeBox.zFar + Math.random() * (flakeBox.zNear - flakeBox.zFar);
    flakeSeeds[i * 3] = 1.6 + Math.random() * 2.2;
    flakeSeeds[i * 3 + 1] = Math.random() * Math.PI * 2;
    flakeSeeds[i * 3 + 2] = 0.3 + Math.random() * 0.9;
  }
  const flakeGeometry = new THREE.BufferGeometry();
  flakeGeometry.setAttribute('position', new THREE.BufferAttribute(flakePositions, 3));
  const flakes = new THREE.Points(
    flakeGeometry,
    new THREE.PointsMaterial({
      map: softDotTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)'),
      size: 0.95,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      fog: false,
    }),
  );
  flakes.frustumCulled = false;
  scene.add(flakes);

  // --- Tweens -----------------------------------------------------------------------------
  const tweens = new Set();
  const tween = (duration, update, ease = easeInOut) =>
    new Promise((resolve) => {
      tweens.add({ elapsed: 0, duration: Math.max(0.0001, duration), update, ease, resolve });
    });
  const wait = (duration) => tween(duration, () => {});
  const setDoor = (k) => {
    doorPivot.rotation.x = DOOR_OPEN * k;
  };

  // --- Camera framing -------------------------------------------------------------------
  let width = 1;
  let height = 1;
  let viewShift = { x: 0, y: 0 };
  let viewShiftTarget = { x: 0, y: 0 };
  const applyViewShift = () => {
    camera.setViewOffset(width, height, viewShift.x * width, viewShift.y * height, width, height);
  };
  function resize() {
    width = Math.max(1, container.clientWidth);
    height = Math.max(1, container.clientHeight);
    renderer.setSize(width, height);
    camera.aspect = width / height;
    const fitWidth = 12.5 / (Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
    const nextDistance = Math.max(50, fitWidth);
    const direction = camera.position.lengthSq() > 0 ? camera.position.clone().sub(controls.target).normalize() : VIEW_DIRECTION;
    baseDistance = nextDistance;
    camera.position.copy(controls.target).addScaledVector(direction, baseDistance * (inserted ? 1 : 1.1));
    controls.minDistance = baseDistance * 0.62;
    controls.maxDistance = baseDistance * 1.3;
    applyViewShift();
    camera.updateProjectionMatrix();
  }
  camera.position.set(0, 0, 0);
  resize();
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);

  // --- Picking the 3D keys ----------------------------------------------------------------
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const pickKey = (event) => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(pickable, false)[0];
    return hit ? hit.object.userData.key : null;
  };
  const pickWheel = (event) => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects([wheelHit, body], false);
    return hits.length > 0 && hits[0].object === wheelHit;
  };
  let down = null;
  let lastHover = 0;
  let sequenceRunning = false;
  let volume = 1;
  let wheelDrag = null;
  renderer.domElement.addEventListener('pointerdown', (event) => {
    down = { x: event.clientX, y: event.clientY, time: performance.now() };
    if (pickWheel(event)) {
      wheelDrag = { y: event.clientY, volume };
      controls.enabled = false; // the drag turns the wheel instead of the camera
      renderer.domElement.setPointerCapture?.(event.pointerId);
    }
  });
  const endWheelDrag = () => {
    if (!wheelDrag) return;
    wheelDrag = null;
    controls.enabled = !sequenceRunning;
  };
  renderer.domElement.addEventListener('pointercancel', endWheelDrag);
  renderer.domElement.addEventListener('pointerup', (event) => {
    if (wheelDrag) {
      endWheelDrag();
      down = null;
      return;
    }
    if (!down) return;
    const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
    const quick = performance.now() - down.time < 600;
    down = null;
    if (moved > 7 || !quick) return; // that was an orbit drag, not a press
    const name = pickKey(event);
    if (name) onKey?.(name);
  });
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (wheelDrag) {
      onVolume?.(Math.min(1, Math.max(0, wheelDrag.volume + (wheelDrag.y - event.clientY) / 150)));
      return;
    }
    const now = performance.now();
    if (now - lastHover < 70 || event.buttons) return;
    lastHover = now;
    renderer.domElement.style.cursor = pickKey(event) ? 'pointer' : pickWheel(event) ? 'ns-resize' : 'grab';
  });

  // --- Per-frame state ----------------------------------------------------------------------
  const transport = { phase: 'idle_closed', side: 'A', progress: 0 };
  let ledLevel = 0;
  let clock = 0;
  let musicLevel = 0;
  let padPulse = 0;

  function update(dt) {
    clock += dt;
    for (const item of [...tweens]) {
      item.elapsed += dt;
      const k = Math.min(1, item.elapsed / item.duration);
      item.update(item.ease(k));
      if (k >= 1) {
        tweens.delete(item);
        item.resolve();
      }
    }
    const frame = Math.min(dt, 0.05);
    controls.update();

    const follow = 1 - Math.exp(-frame * 5);
    if (Math.abs(viewShiftTarget.x - viewShift.x) > 0.0005 || Math.abs(viewShiftTarget.y - viewShift.y) > 0.0005) {
      viewShift.x += (viewShiftTarget.x - viewShift.x) * follow;
      viewShift.y += (viewShiftTarget.y - viewShift.y) * follow;
      applyViewShift();
    }

    // Reels: angular speed follows the real physics, so the fuller reel turns more slowly.
    const moving = transport.phase === 'playing' ? 1 : transport.phase === 'fast_forwarding' ? 9 : transport.phase === 'rewinding' ? -9 : 0;
    const supplyIndex = transport.side === 'A' ? 0 : 1;
    const direction = transport.side === 'A' ? 1 : -1;
    const supplyRadius = Math.sqrt(PACK.max ** 2 - (PACK.max ** 2 - PACK.min ** 2) * transport.progress);
    const takeupRadius = Math.sqrt(PACK.min ** 2 + (PACK.max ** 2 - PACK.min ** 2) * transport.progress);
    reels.forEach((reel, index) => {
      const radius = index === supplyIndex ? supplyRadius : takeupRadius;
      reel.pack.scale.set(radius, radius, 1);
      if (inserted && moving) reel.hub.rotation.z += (TAPE_SPEED / radius) * moving * direction * frame;
    });

    for (const name of KEYS) {
      const keyState = keys[name];
      keyState.pulse = Math.max(0, keyState.pulse - frame);
      const target = Math.max(keyState.target, keyState.pulse > 0 ? 1 : 0);
      keyState.depth += (target - keyState.depth) * (1 - Math.exp(-frame * 30));
      keyState.group.position.y = keyState.restY - keyState.depth * 0.32;
    }

    const ledTarget = transport.phase === 'playing' ? 1 : moving ? 0.5 + 0.5 * Math.sin(clock * 18) : 0.06;
    ledLevel += (ledTarget - ledLevel) * (1 - Math.exp(-frame * 12));
    led.material.emissiveIntensity = ledLevel * 2.6;

    // Volume wheel eases to its setting; the headphone pads breathe with the music.
    const wheelAngle = (0.5 - volume) * 2.6; // the rim follows the finger: push up for louder
    wheelGroup.rotation.z += (wheelAngle - wheelGroup.rotation.z) * (1 - Math.exp(-frame * 18));
    padPulse += (musicLevel * volume - padPulse) * (1 - Math.exp(-frame * 14));
    for (const pad of pads) pad.scale.setScalar(1 + (reducedMotion ? 0 : padPulse * 0.025));

    for (const points of glints) points.material.opacity = 0.3 + 0.3 * Math.sin(clock * 1.1 + points.userData.phase);

    const drift = reducedMotion ? 0.35 : 1;
    for (let i = 0; i < FLAKES; i += 1) {
      const fall = flakeSeeds[i * 3];
      flakePositions[i * 3 + 1] -= fall * frame * drift;
      flakePositions[i * 3] += Math.sin(clock * 0.6 + flakeSeeds[i * 3 + 1]) * flakeSeeds[i * 3 + 2] * frame * drift;
      if (flakePositions[i * 3 + 1] < flakeBox.bottom) {
        flakePositions[i * 3 + 1] = flakeBox.top;
        flakePositions[i * 3] = (Math.random() * 2 - 1) * flakeBox.x;
      }
    }
    flakeGeometry.attributes.position.needsUpdate = true;
  }

  function render() {
    renderer.render(scene, camera);
  }

  // --- Sequences -----------------------------------------------------------------------------
  async function playInsert() {
    sequenceRunning = true;
    controls.enabled = false;
    const cameraFrom = camera.position.clone();
    const cameraTo = controls.target.clone().addScaledVector(VIEW_DIRECTION, baseDistance);
    const dolly = tween(reducedMotion ? 0.01 : 2.4, (k) => camera.position.lerpVectors(cameraFrom, cameraTo, k));

    cue('doorOpen');
    const liftFrom = cassette.position.clone();
    const liftTo = liftFrom.clone().add(new THREE.Vector3(1.5, 7.5, 2.5));
    await Promise.all([
      tween(0.6, setDoor, easeOutBack),
      tween(0.75, (k) => cassette.position.lerpVectors(liftFrom, liftTo, k), easeOut),
    ]);

    scene.updateMatrixWorld(true);
    const entryPosition = entryMarker.getWorldPosition(new THREE.Vector3());
    const entryQuaternion = entryMarker.getWorldQuaternion(new THREE.Quaternion());
    const fromQuaternion = cassette.quaternion.clone();
    await tween(0.95, (k) => {
      cassette.position.lerpVectors(liftTo, entryPosition, k);
      cassette.quaternion.slerpQuaternions(fromQuaternion, entryQuaternion, k);
    });

    doorPivot.add(cassette);
    cassette.position.copy(ENTRY);
    cassette.rotation.set(0, 0, 0);
    inserted = true;
    cue('cassetteIn');
    await tween(0.6, (k) => cassette.position.lerpVectors(ENTRY, SEAT, k));
    await wait(0.1);
    await tween(0.38, (k) => setDoor(1 - k), easeIn);
    cue('doorClose');
    await Promise.all([wait(0.28), dolly]);
    sequenceRunning = false;
    controls.enabled = true;
  }

  async function playFlip(toSide) {
    cue('doorOpen');
    await tween(0.45, setDoor, easeOutBack);
    cue('cassetteOut');
    await tween(0.55, (k) => cassette.position.lerpVectors(SEAT, ENTRY, k));
    const fromAngle = toSide === 'B' ? 0 : Math.PI;
    await tween(1.35, (k) => {
      cassette.position.lerpVectors(ENTRY, FLIP, Math.sin(Math.PI * k));
      cassette.rotation.y = fromAngle + Math.PI * k;
    });
    cassette.rotation.y = toSide === 'B' ? Math.PI : 0;
    transport.side = toSide;
    transport.progress = 0;
    cue('cassetteIn');
    await tween(0.55, (k) => cassette.position.lerpVectors(ENTRY, SEAT, k));
    await wait(0.08);
    await tween(0.36, (k) => setDoor(1 - k), easeIn);
    cue('doorClose');
    await wait(0.22);
  }

  drawFaceplate(faceplateCanvas, { brand });
  faceplateTexture.needsUpdate = true;

  return {
    update,
    render,
    playInsert,
    playFlip,
    /** Mirror the player machine: drives reels, latched keys and the power LED. */
    setTransport({ phase, side, progress }) {
      transport.phase = phase;
      if (phase !== 'ejecting_flip') {
        transport.side = side;
        transport.progress = progress;
      }
      keys.play.target = phase === 'playing' ? 1 : 0;
      keys.pause.target = phase === 'paused' ? 1 : 0;
      keys.rew.target = phase === 'rewinding' ? 1 : 0;
      keys.ff.target = phase === 'fast_forwarding' ? 1 : 0;
    },
    pressKey(name) {
      if (keys[name]) keys[name].pulse = 0.16;
    },
    /** Shift the framing so the player stays visible beside the note card / above the dock. */
    setViewShift(x, y, immediate = false) {
      viewShiftTarget = { x, y };
      if (immediate) {
        viewShift = { x, y };
        applyViewShift();
      }
    },
    setVolume(value) {
      volume = value;
    },
    setLevel(value) {
      musicLevel = value;
    },
    refreshLabels() {
      labelTextures.A.needsUpdate = true;
      labelTextures.B.needsUpdate = true;
    },
    setBrand(text) {
      drawFaceplate(faceplateCanvas, { brand: text });
      faceplateTexture.needsUpdate = true;
    },
  };
}
