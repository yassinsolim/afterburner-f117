// Plays the built game in Chromium with real key presses.
//   npm run build && npm run e2e
//   URL=https://... npm run e2e     tests a deployed copy
//   SHOTS=dir                       where the screenshots go (default: shots)
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const SHOTS = process.env.SHOTS ?? 'shots';
const BASE = '/afterburner-f117/';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
await mkdir(SHOTS, { recursive: true });

let server;
let url = process.env.URL;
if (!url) {
  // Under a sub-path, as on GitHub Pages.
  server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    try {
      if (!path.startsWith(BASE)) throw new Error('outside');
      const file = normalize(path.slice(BASE.length) || 'index.html');
      const body = await readFile(join('dist', file));
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${server.address().port}${BASE}`;
}

let checks = 0;
const failures = [];
function check(name, ok, detail = '') {
  checks++;
  if (!ok) failures.push(name);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : ` (${detail})`}`);
}

const browser = await chromium.launch({
  channel: 'chromium',
  args: process.platform === 'win32' ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--enable-unsafe-swiftshader'],
});
const problems = [];
const requests = new Set();

async function open(options, settings = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(90000);
  page.on('console', (m) => {
    // The game never reads pixels back. Screenshots do, and the software driver warns about it.
    if (software && m.text().includes('GPU stall due to ReadPixels')) return;
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`console ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`page: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`request: ${r.url()}`));
  page.on('response', (r) => {
    if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  page.on('request', (r) => requests.add(new URL(r.url()).origin));
  await page.addInitScript((s) => {
    if (!localStorage.getItem('afterburner.settings.v1')) localStorage.setItem('afterburner.settings.v1', JSON.stringify(s));
  }, settings);
  await page.goto(url);
  await page.waitForSelector('body[data-screen=menu]');
  return page;
}

const gpu = await (async () => {
  const page = await browser.newPage();
  const name = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'none';
  });
  await page.close();
  return name;
})();
const software = /swiftshader|llvmpipe|software/i.test(gpu);
console.log(`${url}\n${gpu}`);

const data = (page) => page.evaluate(() => ({ ...document.querySelector('#hud').dataset }));
const screen = (page, name) => page.waitForSelector(`body[data-screen=${name}]`);

/** Spread of the picture on the WebGL canvas: a blank or single-colour frame gives about 0. */
async function spread(page, png) {
  return page.evaluate(async (src) => {
    const image = await createImageBitmap(await (await fetch(src)).blob());
    const c = new OffscreenCanvas(160, 90).getContext('2d');
    c.drawImage(image, 0, 0, 160, 90);
    const d = c.getImageData(0, 0, 160, 90).data;
    let sum = 0;
    let square = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = (d[i] + d[i + 1] + d[i + 2]) / 3;
      sum += v;
      square += v * v;
    }
    const n = d.length / 4;
    return Math.sqrt(square / n - (sum / n) ** 2);
  }, `data:image/png;base64,${png.toString('base64')}`);
}

/** How far ahead the steering looks, ms. */
const LEAD = 350;

/** Steers at the target or the next gate with W, A, S and D until `done` is true. */
async function fly(page, seconds, done, extra = () => []) {
  const down = new Set();
  const end = Date.now() + seconds * 1000 * (software ? 6 : 1);
  let d = await data(page);
  let last = { time: Date.now(), goal: '', right: 0, up: 0 };
  while (Date.now() < end && !done(d) && (await page.evaluate(() => document.body.dataset.screen)) === 'flying') {
    const want = new Set(extra(d));
    // Where the goal will be a moment from now, or the jet swings past it.
    const time = Date.now();
    const goal = d.target;
    const ahead = goal === last.goal ? LEAD / Math.max(time - last.time, 1) : 0;
    const seen = { time, goal, right: Number(d.turn || 0), up: Number(d.climb || 0) };
    const right = seen.right + (seen.right - last.right) * ahead;
    const up = seen.up + (seen.up - last.up) * ahead;
    last = seen;
    if (right > 1.5) want.add('d');
    if (right < -1.5) want.add('a');
    if (Math.abs(right) < 60 && up > 1.2) want.add('s');
    if (Math.abs(right) < 60 && up < -1.2) want.add('w');
    for (const k of down) if (!want.has(k)) await page.keyboard.up(k);
    for (const k of want) if (!down.has(k)) await page.keyboard.down(k);
    down.clear();
    for (const k of want) down.add(k);
    // The game publishes ten times a second.
    await page.waitForTimeout(100);
    d = await data(page);
  }
  for (const k of down) await page.keyboard.up(k);
  return d;
}

const size = software ? { width: 640, height: 360 } : { width: 1600, height: 900 };
const quality = software ? 'low' : 'high';
const RUNS = [
  ['dogfight', 'raptor'],
  ['canyon', 'nighthawk'],
  ['naval', 'felon'],
];

const page = await open({ viewport: size }, { quality });
for (const [mission, jet] of RUNS) {
  const at = `${mission}, ${jet}:`;
  await page.check(`#jets input[value=${jet}]`, { force: true });
  await page.check(`#missions input[value=${mission}]`, { force: true });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(SHOTS, `menu-${jet}.png`) });
  await page.click('#launch');
  await screen(page, 'flying');
  await page.waitForFunction(() => Number(document.querySelector('#hud').dataset.speed) > 50);
  const start = await data(page);

  // Cannon and flares.
  await page.keyboard.down('Space');
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, `${mission}-cannon.png`) });
  await page.waitForFunction((n) => Number(document.querySelector('#hud').dataset.rounds) < n, Number(start.rounds));
  await page.keyboard.up('Space');
  await page.keyboard.press('x');
  await page.waitForFunction((n) => Number(document.querySelector('#hud').dataset.flares) < n, Number(start.flares));
  const fired = await data(page);
  check(`${at} cannon and flares`, true, `rounds ${start.rounds} to ${fired.rounds}, flares ${start.flares} to ${fired.flares}`);
  await page.screenshot({ path: join(SHOTS, `${mission}-flares.png`) });

  if (mission === 'canyon') {
    const gates = (d) => Number(/GATE (\d+)/.exec(d.progress)?.[1] ?? 0);
    // Without a GPU the game runs below 1 FPS, and the whole course would take a quarter of an hour.
    const goal = software ? 5 : 18;
    const d = await fly(page, 80, (x) => gates(x) >= goal, (x) => (Number(x.mach) < 1.05 ? ['Shift'] : []));
    check(`${at} flies through gates`, gates(d) >= goal, `${d.progress}${software ? ', software rendering, first four gates only' : ''}`);
    check(`${at} over Mach 1`, Number(d.mach) > 1, d.mach);
    await page.screenshot({ path: join(SHOTS, `${mission}-gates.png`) });
  } else {
    // Lock, fire, and keep the nose on the target until something is destroyed.
    let d = await fly(page, 60, (x) => x.lock === 'LOCKED');
    check(`${at} lock`, d.lock === 'LOCKED', `${d.target} at ${d.range} m`);
    d = await fly(page, 30, (x) => Number(x.missiles) < Number(start.missiles), (x) => (x.lock === 'LOCKED' ? ['f'] : []));
    check(`${at} missile away`, Number(d.missiles) < Number(start.missiles), `${start.missiles} to ${d.missiles}`);
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(SHOTS, `${mission}-missile.png`) });
    let shots = 0;
    d = await fly(page, 90, (x) => Number(x.score) > 0, (x) => {
      if (x.lock === 'LOCKED' && ++shots % 40 === 0) return ['f'];
      return Number(x.range) < 900 ? [' '] : [];
    });
    check(`${at} score after a kill`, Number(d.score) > 0, `score ${d.score}, hull ${d.hull}`);
    await page.screenshot({ path: join(SHOTS, `${mission}-kill.png`) });
  }

  if ((await page.evaluate(() => document.body.dataset.screen)) === 'flying') {
    const now = await data(page);
    check(
      `${at} HUD data is live`,
      now.speed !== start.speed && now.altitude !== start.altitude && now.g !== undefined,
      `${start.speed} to ${now.speed} m/s, ${start.altitude} to ${now.altitude} m, ${now.g} G`,
    );
    await page.keyboard.press('c');
    await page.waitForFunction(() => document.querySelector('#hud').dataset.view === 'cockpit');
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(SHOTS, `${mission}-cockpit.png`) });
    await page.keyboard.press('c');
    await page.keyboard.press('p');
    await screen(page, 'photo');
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(SHOTS, `${mission}-photo.png`) });
    // The middle of the frame, where photo mode has no text or buttons.
    const clip = { x: size.width * 0.2, y: size.height * 0.2, width: size.width * 0.6, height: size.height * 0.5 };
    const value = await spread(page, await page.screenshot({ clip }));
    check(`${at} the picture is not blank`, value > 8, `spread ${value.toFixed(0)}`);
    await page.keyboard.press('p');
    await screen(page, 'flying');
    await page.waitForTimeout(1500);
    const fps = Number((await data(page)).fps);
    check(`${at} frame rate`, software || fps > 57, `${fps} FPS${software ? ', software rendering, not judged' : ''}`);
    if ((await page.evaluate(() => document.body.dataset.screen)) === 'flying') await page.keyboard.press('Escape');
  } else check(`${at} still flying`, false, 'shot down or crashed during the test');
  await page.waitForFunction(() => ['paused', 'debrief'].includes(document.body.dataset.screen));
  await page.click('.screen:visible [data-do=quit]');
  await screen(page, 'menu');
}

// Gravity wins: straight into the sea gives the debrief.
await page.check('#missions input[value=dogfight]', { force: true });
await page.click('#launch');
await screen(page, 'flying');
await page.waitForTimeout(300);
await page.keyboard.down('w');
await page.waitForSelector('body[data-screen=debrief]', { timeout: software ? 300000 : 60000 });
await page.keyboard.up('w');
check('a crash ends in the debrief', true, await page.textContent('#debrief-reason'));
await page.screenshot({ path: join(SHOTS, 'debrief.png') });
await page.close();

// Gamepad: a stand-in for the browser's pad object, since a headless browser has none.
const pad = await open({ viewport: size }, { quality, scheme: 'expert' });
await pad.evaluate(() => {
  window.pad = { axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), connected: true, mapping: 'standard', index: 0, id: 'test' };
  navigator.getGamepads = () => [window.pad];
});
await pad.click('#launch');
await screen(pad, 'flying');
await pad.waitForFunction(() => document.querySelector('#hud').dataset.rounds !== undefined);
const before = await data(pad);
const press = (i, on) => pad.evaluate(([n, v]) => (window.pad.buttons[n] = { pressed: v, value: v ? 1 : 0 }), [i, on]);
await press(7, true);
await press(4, true);
await press(0, true);
await pad.evaluate(() => (window.pad.axes[1] = 1));
await pad.waitForFunction(
  (b) => {
    const d = document.querySelector('#hud').dataset;
    return Number(d.rounds) < b.r && Number(d.flares) < b.f && Number(d.burner) > 0.5 && Math.abs(Number(d.g) - 1) > 1;
  },
  { r: Number(before.rounds), f: Number(before.flares) },
);
check('gamepad: stick, burner, cannon and flares', true);
await pad.close();

// Touch on a phone held sideways.
const phone = await open({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, { quality: 'low' });
await phone.screenshot({ path: join(SHOTS, 'phone-menu.png') });
await phone.tap('#launch');
await screen(phone, 'flying');
await phone.waitForFunction(() => document.querySelector('#hud').dataset.flares !== undefined);
const phoneStart = await data(phone);
check('touch: controls are on screen', await phone.isVisible('#stick'));
await phone.tap('[data-tap=flares]');
await phone.waitForFunction((n) => Number(document.querySelector('#hud').dataset.flares) < n, Number(phoneStart.flares));
check('touch: flares', true);
await phone.screenshot({ path: join(SHOTS, 'phone-flight.png') });
await phone.close();

await browser.close();
server?.close();
check('no console, page or HTTP errors', problems.length === 0, problems.slice(0, 8).join(' | '));
check('nothing loaded from another site', [...requests].every((o) => o === new URL(url).origin || o === 'null'), [...requests].join(', '));
console.log(`${checks - failures.length} of ${checks} checks passed`);
process.exitCode = failures.length > 0 ? 1 : 0;
