// Loads the unpacked extension in headless Chrome and drives captures + editor tools via CDP
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const EXT_DIR = new URL('..', import.meta.url).pathname;
const PORT = 9334, HTTP = 8765;
const http = spawn('python3', ['-m', 'http.server', String(HTTP), '--bind', '127.0.0.1'], { cwd: new URL('.', import.meta.url).pathname, stdio: 'ignore' });
// Branded Chrome ignores --load-extension: load via CDP Extensions.loadUnpacked over the debugging pipe (fd 3 in, fd 4 out)
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  `--user-data-dir=${mkdtempSync(tmpdir() + '/e2e-ext-')}`, '--window-size=1400,900', '--auto-select-desktop-capture-source=Entire screen',`http://127.0.0.1:${HTTP}/testpage.html`],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const loaded = await new Promise(res => {
  let buf = '';
  chrome.stdio[4].on('data', d => { buf += d; const msgs = buf.split('\0'); buf = msgs.pop(); for (const m of msgs) { const j = JSON.parse(m); if (j.id === 1) res(j); } });
  chrome.stdio[3].write(JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: EXT_DIR } }) + '\0');
});
if (!loaded.result) { console.log('loadUnpacked failed', loaded); process.exit(1); }
const EXT_ID = loaded.result.id;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const targets = () => fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json()).catch(() => []);
async function waitTarget(pred, ms = 15000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(200)) { const t = (await targets()).find(pred); if (t) return t; }
  throw new Error('target not found: ' + JSON.stringify((await targets()).map(t => [t.type, t.url])) + ' want ' + EXT_ID);
}
const errors = [];
async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let id = 0; const pending = {};
  ws.onmessage = m => { const d = JSON.parse(m.data);
    if (d.id) pending[d.id](d);
    else if (d.method === 'Runtime.exceptionThrown') errors.push(t.type + ': ' + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text));
    else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(t.type + ': ' + d.params.args.map(a => a.value ?? a.description).join(' ')); };
  const send = (method, params = {}) => new Promise(r => { pending[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable');
  const run = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(expr.slice(0, 80) + ' → ' + JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
  const mouse = (type, x, y, buttons = 0) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
  const dragTo = async ([x1, y1], [x2, y2]) => { await mouse('mousePressed', x1, y1, 1); for (let i = 1; i <= 5; i++) await mouse('mouseMoved', x1 + (x2 - x1) * i / 5, y1 + (y2 - y1) * i / 5, 1); await mouse('mouseReleased', x2, y2); };
  const click = async ([x, y]) => { await mouse('mousePressed', x, y, 1); await mouse('mouseReleased', x, y); };
  const key = (key, code, vk, modifiers = 0, text) => send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text })
    .then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers }));
  return { send, run, dragTo, click, key, ws };
}
const out = {};
try {
  const sw = await connect(await waitTarget(t => t.type === 'service_worker' && t.url === `chrome-extension://${EXT_ID}/background.js`));
  const extId = EXT_ID;
  const pageT = await waitTarget(t => t.url.includes('testpage.html'));
  const page = await connect(pageT);

  // 1) visible capture from the service worker → editor opens with 1 image
    const ids = await sw.run(`chrome.tabs.query({}).then(t => { const p = t.find(x => x.url?.includes('testpage')); return [p.id, p.windowId]; })`);
  await sw.run(`capture('visible', 0, ${ids[1]})`);
  const ed = await connect(await waitTarget(t => t.url.startsWith(`chrome-extension://${extId}/editor.html`)));
  for (let i = 0; i < 50 && !(await ed.run('typeof items !== "undefined" && items.length').catch(() => 0)); i++) await sleep(200);
  out.afterVisible = await ed.run('items.map(i => [i.img.naturalWidth, i.img.naturalHeight, i.crop])');
  out.panelsAfterCapture = await ed.run('S.panels');   // a capture opens in focus (edit) mode

  // 2) region capture: overlay on the test page, real drag, crop arrives as fractions
  await sw.run(`chrome.tabs.update(${ids[0]}, { active: true })`); await sleep(300);
  sw.run(`capture('region', 1, ${ids[1]})`);   // 1 s delay exercises the badge countdown
  await sleep(1300);
  for (let i = 0; i < 30 && !(await page.run('document.documentElement.lastElementChild.style.cursor === "crosshair"')); i++) await sleep(100);
  await page.dragTo([100, 100], [700, 500]);
  for (let i = 0; i < 50 && (await ed.run('items.length')) < 2; i++) await sleep(200);
  out.afterRegion = await ed.run('items.map(i => i.crop)');
  out.vp = await page.run('[innerWidth, innerHeight, devicePixelRatio]');
  // captures are auto-copied: clipboard holds the result, nothing to lose on close
  const leaveBlocked = `(e => (dispatchEvent(e), e.defaultPrevented))(new Event('beforeunload', { cancelable: true }))`;
  for (let i = 0; i < 25 && (await ed.run('dirty')); i++) await sleep(200);
  out.autoCopy = { clean: !(await ed.run('dirty')), leaveBlocked: await ed.run(leaveBlocked) };

  // 3) annotate in the editor with real input
  const R = async () => ed.run(`(() => { const r = canvas.getBoundingClientRect(); return cells.map(c => { const [x, y, w, h] = c.box, s = r.width / canvas.width; return [r.left + x * s, r.top + y * s, w * s, h * s]; }); })()`);
  const at = (b, fx, fy) => [b[0] + b[2] * fx, b[1] + b[3] * fy];
  let boxes = await R();
  await ed.run(`setTool('arrow')`); await ed.dragTo(at(boxes[0], .2, .2), at(boxes[0], .5, .5));
  await ed.run(`setTool('rect')`); await ed.dragTo(at(boxes[0], .6, .2), at(boxes[0], .9, .6));
  await ed.run(`setTool('highlight')`); await ed.dragTo(at(boxes[1], .1, .3), at(boxes[1], .8, .34));   // slightly diagonal
  await ed.run(`setTool('step')`); await ed.click(at(boxes[1], .2, .7)); await ed.click(at(boxes[1], .3, .7));
  await ed.run(`setTool('text');`); await ed.click(at(boxes[0], .1, .8)); await sleep(100);
  await ed.send('Input.insertText', { text: 'Hello there' });
  await ed.key('Enter', 'Enter', 13, 0, '\r');
  out.textSelectedAfterTyping = await ed.run('selected?.a.type');
  out.leaveAfterEdits = await ed.run(leaveBlocked);
  // text with a box (default): swatches pick the box, the text stays auto (black on yellow)
  const txt = `(a => [a.bg, a.color, inkOf(a)])(items[0].anns.find(a => a.type === 'text'))`;
  const swatch = (attr, c) => ed.run(`document.querySelector('[data-${attr}="${c}"]').click()`);
  await swatch('color', '#fde047');
  out.textBox = { swatch: await ed.run(txt), autoOff: await ed.run(`document.querySelector('[data-color="auto"]').disabled`) };
  // text color popover (box only): opens, applies, closes
  const popOpen = `!$('inkPopover').classList.contains('hidden')`;
  await ed.run(`$('btnTextInk').click()`);
  out.textBox.opened = await ed.run(popOpen);
  await sleep(300);   // button colors transition
  out.textBox.inkBtn = await ed.run(`(s => [s.backgroundColor, s.color])(getComputedStyle($('btnTextInk')))`);
  writeFileSync('e2e_ext_text.png', Buffer.from((await ed.send('Page.captureScreenshot')).result.data, 'base64'));
  await swatch('textink', '#3b82f6');
  Object.assign(out.textBox, { ink: await ed.run(txt), closed: !(await ed.run(popOpen)) });
  await ed.run(`$('btnTextInk').click()`); await swatch('textink', 'auto');
  // box off: swatches pick the text color; box on again restores its color
  await ed.run(`$('btnTextBox').click()`);
  await swatch('color', '#ef4444');
  out.textPlain = { swatch: await ed.run(txt), inkBtnOff: await ed.run(`$('btnTextInk').disabled`) };
  await swatch('color', 'auto');
  await ed.run(`$('btnTextBox').click()`);
  out.textPlain.boxBack = await ed.run(txt);
  await swatch('color', '#ef4444');
  out.autoInk = await ed.run(`['#ef4444', '#111827', '#fde047', '#ffffff'].map(bg => inkOf({ color: 'auto', bg }))`);
  out.autoInkBackdrop = await ed.run(`(() => {
    const mk = fill => { const c = document.createElement('canvas'); c.width = c.height = 40; const x = c.getContext('2d'); x.fillStyle = fill; x.fillRect(0, 0, 40, 40); return { img: c }; };
    const a = { type: 'text', color: 'auto', bg: 'none', x: 5, y: 5, w: 20, h: 10 };
    return [inkOf(a, mk('#000')), inkOf(a, mk('#fff'))]; })()`);

  // free size: slider drag = one undo step, number box, [ ] keys, presets follow the active kind
  const textSize = 'Math.round((a => a.size * cellOfItem(items[0]).k)(items[0].anns.find(a => a.type === "text")))';
  const undo0 = await ed.run('undoStack.length');
  await ed.run(`(() => { const r = $('sizeRange'); for (const v of [30, 40, 48]) { r.value = v; r.dispatchEvent(new Event('input')); } r.dispatchEvent(new Event('change')); })()`);
  out.slider = { label: await ed.run(`$('sizeLabel').textContent`), size: await ed.run(textSize), undoSteps: (await ed.run('undoStack.length')) - undo0 };
  await ed.run(`$('sizeNum').focus(); $('sizeNum').select()`);
  await ed.send('Input.insertText', { text: '60' });
  await ed.key('Enter', 'Enter', 13, 0, '\r');
  out.sizeNum = await ed.run(textSize);
  await ed.key(']', 'BracketRight', 221, 0, ']');
  out.sizeKey = await ed.run(textSize);
  await ed.run(`setTool('arrow')`);
  out.arrowKind = await ed.run(`[$('sizeLabel').textContent, $('sizeRange').max, S.sizes.stroke]`);

  // opening the editor shows the panels (tiling); focus mode hides sidebar and tray, canvas grows
  await sw.run(`openEditor({ type: 'editor' })`); await sleep(200);
  out.panelsOnOpen = await ed.run('S.panels');
  const cw = 'Math.round(canvas.getBoundingClientRect().width)';
  const w0 = await ed.run(cw);
  await ed.key('f', 'KeyF', 70, 0, 'f');
  out.focus = { sidebar: await ed.run(`getComputedStyle(document.querySelector('.sidebar')).display`), tray: await ed.run(`getComputedStyle($('thumbsBar')).display`), w0, w1: await ed.run(cw) };
  await sleep(200);
  writeFileSync('e2e_ext_focus.png', Buffer.from((await ed.send('Page.captureScreenshot')).result.data, 'base64'));
  await ed.run('togglePanels()');
  out.unfocus = await ed.run(`getComputedStyle(document.querySelector('.sidebar')).display`);
  out.anns = await ed.run('items.map(i => i.anns.map(a => a.type === "highlight" ? [a.type, Math.abs(a.y1 - a.y2) < 1e-6] : a.type === "step" ? [a.type, a.n] : a.type === "text" ? [a.type, a.text] : [a.type]))');

  // select + move arrow, delete, undo (panels are back: the canvas moved)
  boxes = await R();
  await ed.run(`setTool('select')`);
  const before = await ed.run('JSON.stringify(items[0].anns[0])');
  await ed.dragTo(at(boxes[0], .35, .35), at(boxes[0], .45, .35));
  out.arrowMoved = before !== (await ed.run('JSON.stringify(items[0].anns[0])'));
  await ed.key('Delete', 'Delete', 46);
  out.afterDelete = await ed.run('items[0].anns.length');
  await ed.key('z', 'KeyZ', 90, 4 /* meta */);
  out.afterUndo = await ed.run('items[0].anns.length');

  // crop tool on image 0 (anns survive, layout updates)
  await ed.run(`setTool('crop')`); boxes = await R();
  await ed.dragTo(at(boxes[0], .05, .05), at(boxes[0], .95, .9));
  out.crop0 = await ed.run('items[0].crop');
  out.suggestion = await ed.run('suggestion');

  // just-drawn element stays current: color + size clicks restyle it and the next one
  await ed.run(`setTool('arrow')`); boxes = await R();
  await ed.dragTo(at(boxes[1], .2, .2), at(boxes[1], .6, .4));
  await ed.run(`document.querySelector('[data-color="#22c55e"]').click(); document.querySelector('[data-size="L"]').click()`);
  const lastArrow = 'items[1].anns.at(-1)';
  out.restyleNew = await ed.run(`[${lastArrow}.type, ${lastArrow}.color, Math.round(${lastArrow}.width * cellOfItem(items[1]).k), S.ink, S.sizes.stroke]`);
  await ed.dragTo(at(boxes[1], .2, .5), at(boxes[1], .6, .6));
  out.nextArrow = await ed.run(`[${lastArrow}.color, Math.round(${lastArrow}.width * cellOfItem(items[1]).k), items[1].anns.at(-2).color]`);
  // drawing tools grab existing elements: click selects, drag moves, no new element
  const n0 = await ed.run('items[1].anns.length');
  await ed.click(at(boxes[1], .4, .55));
  out.grab = { selectedIsLast: await ed.run('selected?.a === items[1].anns.at(-1)'), tool: await ed.run('S.tool'), added: (await ed.run('items[1].anns.length')) - n0 };
  const y0 = await ed.run('items[1].anns.at(-1).y1');
  await ed.dragTo(at(boxes[1], .4, .55), at(boxes[1], .4, .75));
  out.grab.moved = (await ed.run('items[1].anns.at(-1).y1')) > y0;
  out.grab.added2 = (await ed.run('items[1].anns.length')) - n0;
  out.toolIcons = await ed.run(`[...document.querySelectorAll('[data-tool]')].map(b => !!b.querySelector('svg') && [...b.childNodes].every(n => n.nodeType !== Node.TEXT_NODE || !n.textContent.trim()))`);
  out.toolbarH = {};
  for (const panels of ['shown', 'hidden']) for (const tool of ['arrow', 'text']) {
    await ed.run(`S.panels = '${panels}'; selected = null; setTool('${tool}')`);
    out.toolbarH[panels + ':' + tool] = await ed.run(`document.querySelector('.toolbar').offsetHeight`);
  }
  await ed.run(`S.panels = 'shown'; setTool('arrow')`);
  out.readouts = await ed.run(`[...document.querySelectorAll('[data-info]')].map(n => n.dataset.info + ': ' + n.textContent)`);

  // freehand pen: real drag → smooth path with several points, selected
  await ed.run(`setTool('pen')`); boxes = await R();
  await ed.dragTo(at(boxes[1], .1, .9), at(boxes[1], .5, .8));
  out.pen = await ed.run(`(a => [a.type, a.pts.length, selected?.a === a])(items[1].anns.at(-1))`);

  // handles: real drags on the selection's handles (screen position from handlesOf)
  const handleXY = filter => ed.run(`(() => { const r = canvas.getBoundingClientRect(), s = r.width / canvas.width;
    const h = handlesOf(cellOfItem(selected.it), selected.a).find(${filter}); return [r.left + h.x * s, r.top + h.y * s]; })()`);
  const nudge = ([x, y], dx, dy) => [x + dx, y + dy];
  const pick = (i, type) => ed.run(`setTool('select'); selected = { it: items[${i}], a: items[${i}].anns.find(a => a.type === '${type}') }; syncUI(); compose()`);
  const rect = 'items[0].anns.find(a => a.type === "rect")';
  await pick(0, 'rect');
  const r0 = await ed.run(`(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 }))(${rect})`);
  let hp = await handleXY(`h => h.hx === 1 && h.hy === 1`);
  await ed.dragTo(hp, nudge(hp, 40, 30));
  const r1 = await ed.run(`(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 }))(${rect})`);
  out.resizeCorner = { anchorKept: Math.abs(r1.x1 - Math.min(r0.x1, r0.x2)) < 0.5 && Math.abs(r1.y1 - Math.min(r0.y1, r0.y2)) < 0.5,
    grew: r1.x2 - r1.x1 > Math.abs(r0.x2 - r0.x1) && r1.y2 - r1.y1 > Math.abs(r0.y2 - r0.y1) };
  hp = await handleXY(`h => h.hx === 0 && h.hy === 1`);   // bottom edge: height only
  await ed.dragTo(hp, nudge(hp, 25, 20));
  const r2 = await ed.run(`(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 }))(${rect})`);
  out.resizeEdge = { widthSame: Math.abs((r2.x2 - r2.x1) - (r1.x2 - r1.x1)) < 0.5, taller: r2.y2 > r1.y2 };
  // rotate: knob dragged to the right of center → 90° (sticks), then 45°-ish free
  const ctr = await ed.run(`(() => { const r = canvas.getBoundingClientRect(), s = r.width / canvas.width, a = ${rect}, c = toCanvasPt(cellOfItem(items[0]), { x: (a.x1 + a.x2) / 2, y: (a.y1 + a.y2) / 2 }); return [r.left + c.x * s, r.top + c.y * s]; })()`);
  hp = await handleXY(`h => h.kind === 'rotate'`);
  await ed.dragTo(hp, nudge(ctr, 150, 1));
  out.rotate90 = await ed.run(`+(${rect}.angle * 180 / Math.PI).toFixed(2)`);
  hp = await handleXY(`h => h.kind === 'rotate'`);
  await ed.dragTo(hp, nudge(ctr, 100, -100));
  out.rotate45 = { angle: await ed.run(`+(${rect}.angle * 180 / Math.PI).toFixed(1)`), knobOnCanvas: await ed.run(`(h => h.x >= 0 && h.y >= 0 && h.x <= canvas.width && h.y <= canvas.height)(handlesOf(cellOfItem(items[0]), ${rect}).find(h => h.kind === 'rotate'))`) };
  // resize the rotated box: opposite corner stays fixed in image space
  const corner = (hx, hy) => `(f => local(f, ${hx}, ${hy}))(frame(${rect}))`;
  const fixed0 = await ed.run(corner(-1, -1));
  hp = await handleXY(`h => h.hx === 1 && h.hy === 1`);
  await ed.dragTo(hp, nudge(hp, 30, 10));
  const fixed1 = await ed.run(corner(-1, -1));
  out.rotatedResizeAnchor = +Math.hypot(fixed1.x - fixed0.x, fixed1.y - fixed0.y).toFixed(3);
  out.rotatedHit = await ed.run(`(() => { const a = ${rect}, f = frame(a), q = local(f, 1, 0); return [hits(a, q, 1), hits(a, { x: f.cx, y: f.cy }, 1)]; })()`);
  // text scale handle, arrow end handle, step radius
  await pick(0, 'text');
  const size0 = await ed.run('items[0].anns.find(a => a.type === "text").size');
  hp = await handleXY(`h => h.kind === 'scale'`);
  await ed.dragTo(hp, nudge(hp, 60, 20));
  out.textScale = +((await ed.run('items[0].anns.find(a => a.type === "text").size')) / size0).toFixed(2);
  await pick(1, 'arrow');
  const arr0 = await ed.run('(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 }))(selected.a)');
  hp = await handleXY(`h => h.end === 2`);
  await ed.dragTo(hp, nudge(hp, 30, 30));
  const arr1 = await ed.run('(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 }))(selected.a)');
  out.arrowEnd = { startKept: arr0.x1 === arr1.x1 && arr0.y1 === arr1.y1, endMoved: arr1.x2 > arr0.x2 };
  await pick(1, 'step');
  const rad0 = await ed.run('selected.a.r');
  hp = await handleXY(`h => h.kind === 'radius'`);
  await ed.dragTo(hp, nudge(hp, 15, 0));
  out.stepRadius = (await ed.run('selected.a.r')) > rad0;
  await ed.key('z', 'KeyZ', 90, 4);
  out.undoResize = (await ed.run('selected?.a.r ?? items[1].anns.find(a => a.type === "step").r')) === rad0;
  await pick(0, 'rect');
  await sleep(150);
  writeFileSync('e2e_ext_handles.png', Buffer.from((await ed.send('Page.captureScreenshot')).result.data, 'base64'));

  // PNG-8 via worker
  await ed.run(`window.__workers = 0; const W0 = Worker; window.Worker = class extends W0 { constructor(...a) { super(...a); window.__workers++; } }; S.format = 'png8'; update();`);
  await ed.send('Page.setDownloadBehavior', { behavior: 'deny' });   // keep ~/Downloads clean
  await ed.run('download()');
  out.leaveAfterDownload = await ed.run(leaveBlocked);
  out.png8 = await ed.run(`getBlob().then(async r => { const b = await createImageBitmap(r.blob); return { note: r.note, kb: Math.round(r.blob.size / 1024), dims: [b.width, b.height], canvas: [canvas.width, canvas.height], workers: window.__workers }; })`);
  await ed.run(`S.format = 'png'; update(); setTool('select')`);
  await sleep(500);
  writeFileSync('e2e_ext_editor.png', Buffer.from((await ed.send('Page.captureScreenshot')).result.data, 'base64'));

  // popup → Screen / window: the picker opens straight away (no second click in the editor).
  // Headless can't answer the real picker: stub it with a 320x200 canvas (changing color) + a tone as system audio
  await ed.run(`(() => { const c = Object.assign(document.createElement('canvas'), { width: 320, height: 200 }), g = c.getContext('2d');
    let n = 0; setInterval(() => { g.fillStyle = \`hsl(\${n++ * 7} 80% 50%)\`; g.fillRect(0, 0, 320, 200); }, 33);
    chrome.desktopCapture.chooseDesktopMedia = (sources, cb) => cb('stub', { canRequestAudioTrack: sources.includes('audio') });
    navigator.mediaDevices.getUserMedia = async () => { const ac = new AudioContext(), o = ac.createOscillator(), d = ac.createMediaStreamDestination();
      o.connect(d); o.start(); return new MediaStream([...c.captureStream(30).getVideoTracks(), ...d.stream.getAudioTracks()]); }; })()`);
  const nScreen = await ed.run('items.length');
  await sw.run(`openEditor({ type: 'capture-screen' })`);
  for (let i = 0; i < 25 && (await ed.run('items.length')) === nScreen; i++) await sleep(200);
  out.screen = await ed.run('[items.length - ' + nScreen + ', items.at(-1).img.naturalWidth, items.at(-1).img.naturalHeight]');

  // record ~2 s, stop from the service worker (as the popup does), then trim 0.5–1.5 s
  await ed.run('S.delay = 0');
  await sw.run(`openEditor({ type: 'record-video' })`);
  await sleep(2200);
  out.recBadge = await sw.run('chrome.action.getBadgeText({})');
  await sw.run(`openEditor({ type: 'stop-recording' })`);
  for (let i = 0; i < 25 && !(await ed.run('!!clip')); i++) await sleep(200);
  await sleep(500);
  const durationOf = blob => `(async b => { const v = Object.assign(document.createElement('video'), { src: URL.createObjectURL(b), muted: true });
    await new Promise(r => v.onloadedmetadata = r); if (!isFinite(v.duration)) { v.currentTime = 1e9; await new Promise(r => v.ondurationchange = r); }
    return [v.videoWidth, v.videoHeight, +v.duration.toFixed(2)]; })(${blob})`;
  out.clip = await ed.run(`(async () => ({ type: clip.blob.type, aac: (await clip.blob.text()).includes('mp4a'), kb: Math.round(clip.blob.size / 1024), secs: +clip.secs.toFixed(2),
    shown: !$('clipPanel').classList.contains('empty'), media: document.body.dataset.media, toolbarHidden: getComputedStyle($$('.toolbar')[0]).display === 'none', ready: clipVideo.readyState, badgeAfter: await chrome.action.getBadgeText({}), media: await ${durationOf('clip.blob')} }))()`);
  await ed.run("$('videoQuality').scrollIntoView()");
  writeFileSync('e2e_ext_clip.png', Buffer.from((await ed.send('Page.captureScreenshot')).result.data, 'base64'));
  await ed.run('clip.from = 0.5; clip.to = 1.5');
  out.trimmed = await ed.run(`saveClip().then(async b => [...await ${durationOf('b')}, (await b.text()).includes('mp4a')])`);
  await ed.run('closeClip()');
  await sw.run(`openEditor({ type: 'capture-screen' })`);   // a new image switches back to image mode
  for (let i = 0; i < 25 && (await ed.run('document.body.dataset.media')) !== 'image'; i++) await sleep(200);
  out.backToImage = await ed.run(`[document.body.dataset.media, getComputedStyle($('clipPanel')).display, getComputedStyle($$('.toolbar')[0]).display]`);
  out.panelsAfterScreen = await ed.run('S.panels');
  // pasting an image shows the panels (tiling)
  await ed.run(`(async () => { const dt = new DataTransfer(); dt.items.add(new File([await toBlob(canvas, 'image/png')], 'p.png', { type: 'image/png' }));
    dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true })); })()`);
  await sleep(500);
  out.panelsAfterPaste = await ed.run('S.panels');

  // popup renders with shortcuts
  await sw.run(`chrome.tabs.create({ url: 'popup.html' })`);
  const pop = await connect(await waitTarget(t => t.url.endsWith('popup.html')));
  await sleep(300);
  out.popup = await pop.run('[...document.querySelectorAll("button")].map(b => b.textContent.trim().replace(/\\s+/g, " "))');
} catch (e) { out.error = String(e); }
console.log(JSON.stringify(out, null, 1), '\nerrors:', errors);
chrome.kill(); http.kill(); process.exit(0);
