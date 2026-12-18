// Toolbar popup: pick a delay and a capture mode; the service worker (or the editor, for screens and video) does the rest
const STORE_KEY = 'snap-annotate-settings';   // shared with the editor (same extension origin)
const DELAYS = [0, 1, 3, 5, 10];
const CAPTURE_MODES = ['visible', 'region'];
const REC_BADGE = 'REC';   // set by the editor while recording

const load = () => { try { return JSON.parse(localStorage.getItem(STORE_KEY)) ?? {}; } catch { return {}; } };
let delay = load().delay ?? 0;

const delays = document.getElementById('delays');
delays.append(...DELAYS.map(d => Object.assign(document.createElement('button'), { type: 'button', textContent: d ? `${d}s` : 'none', value: d })));
const sync = () => delays.querySelectorAll('button').forEach(b => b.classList.toggle('active', +b.value === delay));
delays.onclick = e => {
  if (e.target.tagName !== 'BUTTON') return;
  delay = +e.target.value;
  localStorage.setItem(STORE_KEY, JSON.stringify({ ...load(), delay }));
  sync();
};
sync();

document.querySelectorAll('[data-mode]').forEach(b => b.onclick = async () => {
  const mode = b.dataset.mode;
  const message = CAPTURE_MODES.includes(mode)
    ? { type: 'capture', mode, delay, windowId: (await chrome.windows.getCurrent()).id }
    : { type: 'open-editor', request: mode };
  await chrome.runtime.sendMessage(message).catch(() => {});
  window.close();
});

// While recording, the record button stops it
chrome.action.getBadgeText({}).then(text => {
  if (text !== REC_BADGE) return;
  const rec = document.querySelector('[data-mode="record-video"]');
  rec.dataset.mode = 'stop-recording';
  rec.firstChild.textContent = '⏹ Stop recording';
});

// Show the real shortcuts (they can be changed at chrome://extensions/shortcuts)
chrome.commands.getAll(cmds => cmds.forEach(c => {
  const k = document.querySelector(`[data-command="${c.name}"]`);
  if (k) k.textContent = c.shortcut || '';
}));
