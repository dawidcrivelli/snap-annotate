'use strict';
/* Screen recording → MP4 (H.264 + AAC). The quality preset caps resolution, frame rate and bitrate while recording;
   mic and system audio are mixed into one track. Afterwards: preview, trim, download. Shares editor.js globals. */

const VIDEO_MIME = 'video/mp4;codecs=avc1,mp4a.40.2';
const VIDEO_QUALITY = {
  low: { height: 720, fps: 15, bps: 1e6 },
  med: { height: 1080, fps: 30, bps: 2.5e6 },
  high: { height: MAX_SCREEN_PX, fps: 30, bps: 6e6 },
};
const DEFAULT_QUALITY = 'med';
const AUDIO_BPS = 128e3;
const REC_BADGE = 'REC';   // the popup reads it to offer "Stop recording"
const DANGER = '#ef4444';
const TICK_MS = 250;
const MIN_CLIP_S = 0.1;
const TRIM = { START: 'start', END: 'end' };

let recorder = null;   // MediaRecorder while recording
let clip = null;       // last recording: { blob, url, secs, from, to, q, saved }

const clipVideo = $('clipVideo');
const clock = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;   // 75.25 → "1:15.3"
const stopAll = (...streams) => streams.forEach(s => s?.getTracks().forEach(t => t.stop()));

// Record a stream until stop() or its video ends (Chrome's "Stop sharing"); done resolves the MP4
function record(stream, q) {
  const chunks = [], rec = new MediaRecorder(stream, { mimeType: VIDEO_MIME, videoBitsPerSecond: q.bps, audioBitsPerSecond: AUDIO_BPS });
  rec.ondataavailable = e => chunks.push(e.data);
  const done = new Promise(r => rec.onstop = () => r(new Blob(chunks, { type: 'video/mp4' })));
  stream.getVideoTracks()[0].addEventListener('ended', () => rec.state !== 'inactive' && rec.stop());
  rec.start();
  return { rec, done };
}

// MediaRecorder takes one audio track: mix system audio + mic through Web Audio
function mixAudio(tracks) {
  if (tracks.length < 2) return { tracks, close: () => {} };
  const ac = new AudioContext(), out = ac.createMediaStreamDestination();
  tracks.forEach(t => ac.createMediaStreamSource(new MediaStream([t])).connect(out));
  return { tracks: out.stream.getAudioTracks(), close: () => ac.close() };
}

async function startRecording() {
  if (recorder) return;
  S.media = MEDIA.VIDEO;
  update();
  const q = VIDEO_QUALITY[S.videoQuality];
  const mic = S.mic ? await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => (toast('Microphone blocked: recording without it'), null)) : null;
  let screen;
  try {
    screen = await pickStream(q, SOUND.ON);
  } catch {
    stopAll(mic);
    return toast('Recording cancelled');
  }
  await countdown();
  const mix = mixAudio([...screen.getAudioTracks(), ...(mic?.getAudioTracks() ?? [])]);
  const { rec, done } = record(new MediaStream([...screen.getVideoTracks(), ...mix.tracks]), q);
  const t0 = performance.now(), elapsed = () => (performance.now() - t0) / 1000;
  const tick = setInterval(() => { $('btnRecord').textContent = `⏹ ${clock(elapsed())}`; }, TICK_MS);
  recorder = rec;
  badge(REC_BADGE, DANGER);
  const blob = await done, secs = elapsed();
  clearInterval(tick);
  recorder = null;
  $('btnRecord').textContent = '⏺ Record';
  stopAll(screen, mic);
  mix.close();
  badge('');
  focusEditor();
  openClip(blob, secs, q);
}

const stopRecording = () => recorder?.state === 'recording' && recorder.stop();

// ================= CLIP: preview, trim, save =================
function openClip(blob, secs, q) {
  closeClip();
  clip = { blob, url: URL.createObjectURL(blob), secs, from: 0, to: secs, q, saved: false };
  clipVideo.src = clip.url;
  syncClip();
}

function closeClip() {
  if (clip) URL.revokeObjectURL(clip.url);
  clip = null;
  clipVideo.removeAttribute('src');
  clipVideo.load();
  syncClip();
}

function syncClip() {
  $('clipPanel').classList.toggle('empty', !clip);
  if (!clip) return;
  const { from, to, secs, blob } = clip;
  $('clipInfo').textContent = `${clock(from)} – ${clock(to)} · ${clock(to - from)} · ~${fileSize(blob.size * (to - from) / secs)}`;
}

const isTrimmed = ({ from, to, secs }) => from > 0 || to < secs - MIN_CLIP_S;

// Trim = replay the kept span into a new recorder (takes as long as the span);
// the audio is routed to the recorder only, so playback stays silent
async function reencode({ url, from, to, q }) {
  const v = Object.assign(document.createElement('video'), { src: url });
  await new Promise(r => v.onloadedmetadata = r);
  v.currentTime = from;
  await new Promise(r => v.onseeked = r);
  const ac = new AudioContext(), out = ac.createMediaStreamDestination();
  ac.createMediaElementSource(v).connect(out);
  const { rec, done } = record(new MediaStream([...v.captureStream().getVideoTracks(), ...out.stream.getAudioTracks()]), q);
  const stop = () => { v.pause(); if (rec.state !== 'inactive') rec.stop(); };
  let timer;
  v.onended = stop;
  v.ontimeupdate = () => {   // re-aim the stop timer at `to` on every update (timeupdate alone is ~250 ms coarse)
    clearTimeout(timer);
    timer = setTimeout(stop, Math.max(0, to - v.currentTime) * 1000);
    toast(`Trimming… ${Math.round(100 * (v.currentTime - from) / (to - from))}%`);
  };
  await v.play();
  const blob = await done;
  clearTimeout(timer);
  ac.close();
  return blob;
}

async function saveClip() {
  if (!clip) return;
  const c = clip;
  $('btnClipSave').disabled = true;
  try {
    const blob = isTrimmed(c) ? await reencode(c) : c.blob;
    saveAs(blob, 'recording', 'mp4');
    c.saved = true;
    return blob;
  } finally {
    $('btnClipSave').disabled = false;
  }
}

// Trim points from the preview's current frame
function setTrim(end) {
  const t = clipVideo.currentTime;
  if (end === TRIM.END) clip.to = Math.max(t, clip.from + MIN_CLIP_S);
  else clip.from = Math.min(t, clip.to - MIN_CLIP_S);
  syncClip();
}

// MediaRecorder MP4s may report no duration until played through: keep the measured one then
clipVideo.onloadedmetadata = () => {
  if (clip && isFinite(clipVideo.duration)) clip.to = clip.secs = clipVideo.duration;
  syncClip();
};

if (!VIDEO_QUALITY[S.videoQuality]) S.videoQuality = DEFAULT_QUALITY;
$('videoQuality').append(...Object.entries(VIDEO_QUALITY).map(([k, q]) => Object.assign(
  new Option(`${q.height >= MAX_SCREEN_PX ? 'Native' : `${q.height}p`} · ${q.fps} fps`, k),
  { title: `${q.bps / 1e6} Mbit/s ≈ ${fileSize((q.bps + AUDIO_BPS) / 8 * 60)} per minute` })));
syncUI();

$('btnRecord').onclick = () => recorder ? stopRecording() : startRecording();
$('btnClipStart').onclick = () => setTrim(TRIM.START);
$('btnClipEnd').onclick = () => setTrim(TRIM.END);
$('btnClipReset').onclick = () => { Object.assign(clip, { from: 0, to: clip.secs }); syncClip(); };
$('btnClipSave').onclick = saveClip;
$('btnClipDiscard').onclick = closeClip;
Object.assign(REMOTE, { 'record-video': startRecording, 'stop-recording': stopRecording });
window.addEventListener('beforeunload', e => { if (recorder || (clip && !clip.saved)) e.preventDefault(); });
