// Capture orchestration: delay countdown on the toolbar badge, tab capture, region pick, hand-off to the editor tab
const EDITOR_URL = chrome.runtime.getURL('editor.html');
const BADGE_COLOR = '#0ea5e9';
const ERROR_COLOR = '#ef4444';
const ERROR_BADGE_MS = 3000;
const MODE = { VISIBLE: 'visible', REGION: 'region' };
const WHOLE_VIEW = { x: 0, y: 0, w: 1, h: 1 };
const pending = [];   // captures waiting for the editor: { dataUrl, name, crop (viewport fractions) | null }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const badge = (text, color = BADGE_COLOR) =>
  Promise.all([chrome.action.setBadgeBackgroundColor({ color }), chrome.action.setBadgeText({ text })]);

async function capture(mode, delay, windowId) {
  try {
    for (let s = delay; s > 0; s--) { await badge(String(s)); await sleep(1000); }
    await badge('');
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    let crop = null;
    if (mode === MODE.REGION) {
      // Pick on the frozen frame, so menus/hover states opened during the delay are kept
      crop = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pickRegion, args: [dataUrl] })
        .then(([r]) => r.result, () => WHOLE_VIEW);   // page can't be scripted (chrome://, Web Store): keep the whole view
      if (!crop) return;   // Esc
    }
    pending.push({ dataUrl, crop, name: `${tab.title || 'screenshot'}.png` });
    await openEditor({ type: 'captures-ready' });
  } catch (err) {
    console.error('Capture failed', err);
    await badge('!', ERROR_COLOR);
    await sleep(ERROR_BADGE_MS);
    await badge('');
  }
}

// Focus the open editor tab (and notify it), or open a new one
async function openEditor(message, hash = '') {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  const editor = contexts.find(c => c.documentUrl?.startsWith(EDITOR_URL));
  if (!editor) return chrome.tabs.create({ url: EDITOR_URL + hash });
  await chrome.tabs.update(editor.tabId, { active: true });
  await chrome.windows.update(editor.windowId, { focused: true });
  chrome.runtime.sendMessage(message).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'capture') capture(msg.mode, msg.delay, msg.windowId);
  else if (msg.type === 'open-editor') openEditor({ type: msg.request }, msg.request && `#${msg.request}`);   // e.g. capture-screen, record-video
  else if (msg.type === 'take-captures') reply(pending.splice(0));
});

// Keyboard shortcuts capture immediately (the popup's delay is for deliberate, timed captures)
chrome.commands.onCommand.addListener(async (command, tab) => {
  const windowId = tab?.windowId ?? (await chrome.windows.getLastFocused()).id;
  capture(command === 'capture-region' ? MODE.REGION : MODE.VISIBLE, 0, windowId);
});

// Injected into the page (must be self-contained): shows the frozen capture full-viewport and
// resolves the dragged rect as viewport fractions; a plain click keeps the whole view, Esc gives null
function pickRegion(dataUrl) {
  return new Promise(resolve => {
    const MIN_PX = 4;
    const root = document.createElement('div'), sel = document.createElement('div'), tip = document.createElement('div');
    root.style.cssText = `all:initial;position:fixed;left:0;top:0;width:${innerWidth}px;height:${innerHeight}px;z-index:2147483647;cursor:crosshair;background:url("${dataUrl}") 0 0/100% 100% no-repeat;`;
    sel.style.cssText = 'all:initial;position:absolute;left:0;top:0;width:0;height:0;outline:1px solid #38bdf8;box-shadow:0 0 0 200vmax rgba(2,6,23,.45);pointer-events:none;';
    tip.style.cssText = 'all:initial;position:absolute;left:50%;top:16px;transform:translateX(-50%);padding:6px 12px;border-radius:8px;background:#0f172a;color:#f1f5f9;font:600 13px system-ui,sans-serif;pointer-events:none;';
    tip.textContent = 'Drag to select a region • click for the whole view • Esc to cancel';
    root.append(sel, tip);
    document.documentElement.append(root);

    let start = null;
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); } };
    const finish = value => { root.remove(); removeEventListener('keydown', onKey, true); resolve(value); };
    addEventListener('keydown', onKey, true);
    root.addEventListener('pointerdown', e => { start = [e.clientX, e.clientY]; root.setPointerCapture(e.pointerId); tip.remove(); });
    root.addEventListener('pointermove', e => {
      if (!start) return;
      Object.assign(sel.style, {
        left: `${Math.min(start[0], e.clientX)}px`, top: `${Math.min(start[1], e.clientY)}px`,
        width: `${Math.abs(e.clientX - start[0])}px`, height: `${Math.abs(e.clientY - start[1])}px`,
      });
    });
    root.addEventListener('pointerup', () => {
      const r = sel.getBoundingClientRect();
      finish(r.width < MIN_PX || r.height < MIN_PX
        ? { x: 0, y: 0, w: 1, h: 1 }
        : { x: r.left / innerWidth, y: r.top / innerHeight, w: r.width / innerWidth, h: r.height / innerHeight });
    });
  });
}
