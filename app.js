import { DB, uid } from './db.js';
import { analyzeVideo, drawSkeleton } from './pose.js';
import { computeAllFrames, summarizeClip } from './metrics.js';
import { drawLineChart } from './charts.js';

/* ============================================================
   Global state
============================================================ */
const state = {
  view: 'record',
  stream: null,
  facingMode: 'environment',
  mediaRecorder: null,
  recordedChunks: [],
  recordStartTime: 0,
  recTimerInterval: null,
  pendingBlob: null,
  pendingDuration: 0,

  currentVideoId: null,
  currentMeta: null,
  currentFrames: null, // [{t, landmarks, metrics}]
  currentSummary: null,
  currentWidth: 0,
  currentHeight: 0,
  activeMetricTab: 'joints',
  playing: false,
  rafId: null,

  libraryItems: [],
  compareMode: false,
  compareSelection: [],
  compareData: null, // {a:{meta,frames,summary,width,height}, b:{...}}
  comparePlaying: false,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/* ============================================================
   Navigation
============================================================ */
function showView(name) {
  state.view = name;
  $$('.view').forEach((v) => v.classList.remove('active'));
  $(`#view-${name}`).classList.add('active');
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));

  const isAnalyze = name === 'analyze';
  $('#globalNav').classList.toggle('hidden', isAnalyze);
  $('#btnBack').classList.toggle('hidden', !isAnalyze);
  $('#btnShareHeader').classList.toggle('hidden', !isAnalyze);

  if (name === 'record') startCamera();
  else stopCamera();

  if (name === 'library') renderLibrary();
}

$$('.nav-btn').forEach((btn) => btn.addEventListener('click', () => showView(btn.dataset.view)));
$('#btnBack').addEventListener('click', () => {
  pauseAnalyzeVideo();
  showView('library');
});

/* ============================================================
   Toast
============================================================ */
let toastTimer = null;
function toast(msg, ms = 2400) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

/* ============================================================
   RECORD VIEW — camera + MediaRecorder
============================================================ */
const camPreview = $('#camPreview');
const recPreviewPlayback = $('#recPreviewPlayback');

async function startCamera() {
  if (state.stream) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: state.facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    state.stream = stream;
    camPreview.srcObject = stream;
    camPreview.classList.remove('hidden');
    recPreviewPlayback.classList.add('hidden');
  } catch (err) {
    $('#recHint').textContent = 'カメラにアクセスできません。設定でカメラ権限を許可してください。';
  }
}
function stopCamera() {
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
}

$('#btnSwitchCam').addEventListener('click', async () => {
  state.facingMode = state.facingMode === 'environment' ? 'user' : 'environment';
  stopCamera();
  await startCamera();
});

function pickMimeType() {
  const candidates = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  for (const c of candidates) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(c)) return c;
  }
  return '';
}

$('#btnRecord').addEventListener('click', () => {
  if (!state.mediaRecorder || state.mediaRecorder.state !== 'recording') startRecording();
  else stopRecording();
});

function startRecording() {
  if (!state.stream) return toast('カメラを準備しています…');
  state.recordedChunks = [];
  const mimeType = pickMimeType();
  const recorder = new MediaRecorder(state.stream, mimeType ? { mimeType } : undefined);
  recorder.ondataavailable = (e) => { if (e.data.size > 0) state.recordedChunks.push(e.data); };
  recorder.onstop = onRecordingStopped;
  recorder.start();
  state.mediaRecorder = recorder;
  state.recordStartTime = Date.now();

  $('#btnRecord').classList.add('recording');
  $('#recTimer').classList.remove('hidden');
  $('#recHint').classList.add('hidden');
  state.recTimerInterval = setInterval(updateRecTimer, 200);
}
function updateRecTimer() {
  const elapsed = (Date.now() - state.recordStartTime) / 1000;
  const m = Math.floor(elapsed / 60).toString().padStart(2, '0');
  const s = Math.floor(elapsed % 60).toString().padStart(2, '0');
  $('#recTimer').innerHTML = `<span class="dot"></span>${m}:${s}`;
}
function stopRecording() {
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') state.mediaRecorder.stop();
  clearInterval(state.recTimerInterval);
  $('#btnRecord').classList.remove('recording');
  $('#recTimer').classList.add('hidden');
}
function onRecordingStopped() {
  const mimeType = state.mediaRecorder.mimeType || 'video/webm';
  const blob = new Blob(state.recordedChunks, { type: mimeType });
  state.pendingBlob = blob;
  const url = URL.createObjectURL(blob);
  recPreviewPlayback.src = url;
  recPreviewPlayback.classList.remove('hidden');
  recPreviewPlayback.onloadedmetadata = () => { state.pendingDuration = recPreviewPlayback.duration; };
  recPreviewPlayback.loop = true;
  recPreviewPlayback.muted = true;
  recPreviewPlayback.play();
  camPreview.classList.add('hidden');
  $('#postRecordActions').classList.remove('hidden');
}

$('#fileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  state.pendingBlob = file;
  const url = URL.createObjectURL(file);
  recPreviewPlayback.src = url;
  recPreviewPlayback.classList.remove('hidden');
  recPreviewPlayback.loop = true;
  recPreviewPlayback.muted = true;
  recPreviewPlayback.onloadedmetadata = () => { state.pendingDuration = recPreviewPlayback.duration; };
  recPreviewPlayback.play();
  camPreview.classList.add('hidden');
  $('#postRecordActions').classList.remove('hidden');
  e.target.value = '';
});

$('#btnRetake').addEventListener('click', resetRecordScreen);
function resetRecordScreen() {
  state.pendingBlob = null;
  recPreviewPlayback.pause();
  recPreviewPlayback.removeAttribute('src');
  recPreviewPlayback.classList.add('hidden');
  camPreview.classList.remove('hidden');
  $('#postRecordActions').classList.add('hidden');
  $('#recHint').classList.remove('hidden');
  startCamera();
}

$('#btnSaveAnalyze').addEventListener('click', async () => {
  if (!state.pendingBlob) return;
  const id = uid();
  const thumbnail = await makeThumbnail(state.pendingBlob);
  const video = {
    id,
    name: `セッション ${new Date().toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' })} ${new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`,
    blob: state.pendingBlob,
    createdAt: Date.now(),
    duration: state.pendingDuration || 0,
    thumbnail,
  };
  await DB.addVideo(video);
  toast('保存しました。解析を開始します…');
  resetRecordScreen();
  await openAnalyze(id);
});

function makeThumbnail(blob) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.src = URL.createObjectURL(blob);
    v.onloadeddata = async () => {
      try { v.currentTime = Math.min(0.3, (v.duration || 1) / 4); } catch { resolve(''); }
    };
    v.onseeked = () => {
      const c = document.createElement('canvas');
      c.width = 240; c.height = 320;
      const ctx = c.getContext('2d');
      const scale = Math.max(c.width / v.videoWidth, c.height / v.videoHeight);
      const w = v.videoWidth * scale, h = v.videoHeight * scale;
      ctx.drawImage(v, (c.width - w) / 2, (c.height - h) / 2, w, h);
      resolve(c.toDataURL('image/jpeg', 0.7));
    };
    v.onerror = () => resolve('');
  });
}

/* ============================================================
   ANALYZE VIEW
============================================================ */
const analyzeVideoEl = $('#analyzeVideo');
const overlayCanvas = $('#overlayCanvas');
const overlayCtx = overlayCanvas.getContext('2d');

async function openAnalyze(videoId) {
  showView('analyze');
  const video = await DB.getVideo(videoId);
  if (!video) return toast('動画が見つかりません');
  state.currentVideoId = videoId;
  state.currentMeta = video;

  const url = URL.createObjectURL(video.blob);
  analyzeVideoEl.src = url;
  await new Promise((r) => (analyzeVideoEl.onloadedmetadata = r));
  state.currentWidth = analyzeVideoEl.videoWidth;
  state.currentHeight = analyzeVideoEl.videoHeight;
  fitOverlayCanvas();

  const cached = await DB.getAnalysis(videoId);
  if (cached && cached.frames) {
    hydrateAnalysis(cached);
    renderActiveMetric();
    return;
  }

  $('#analyzeLoading').classList.remove('hidden');
  const raw = await analyzeVideo(url, {
    fps: 12,
    onProgress: (pct) => {
      if (typeof pct === 'number') $('#loadingPct').textContent = pct + '%';
    },
  });
  const framesWithMetrics = computeAllFrames(raw.frames, raw.width, raw.height);
  const summary = summarizeClip(framesWithMetrics, { width: raw.width, height: raw.height, fps: raw.fps });

  await DB.saveAnalysis(videoId, {
    frames: framesWithMetrics.map((f) => ({ t: f.t, landmarks: f.landmarks, metrics: f.metrics })),
    summary,
    width: raw.width,
    height: raw.height,
    fps: raw.fps,
  });
  await DB.updateVideoMeta(videoId, { analyzed: true });

  hydrateAnalysis({ frames: framesWithMetrics, summary, width: raw.width, height: raw.height, fps: raw.fps });
  $('#analyzeLoading').classList.add('hidden');
  renderActiveMetric();
}

function hydrateAnalysis(data) {
  state.currentFrames = data.frames;
  state.currentSummary = data.summary;
  state.currentWidth = data.width;
  state.currentHeight = data.height;
  $('#analyzeLoading').classList.add('hidden');
  $('#scrubber').max = 1000;
  $('#scrubber').value = 0;
}

function fitOverlayCanvas() {
  const rect = analyzeVideoEl.getBoundingClientRect();
  overlayCanvas.width = rect.width * (window.devicePixelRatio || 1);
  overlayCanvas.height = rect.height * (window.devicePixelRatio || 1);
}
window.addEventListener('resize', fitOverlayCanvas);

function nearestFrame(t) {
  if (!state.currentFrames?.length) return null;
  let lo = 0, hi = state.currentFrames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (state.currentFrames[mid].t < t) lo = mid + 1; else hi = mid;
  }
  return state.currentFrames[lo];
}

function renderOverlayAt(t) {
  const rect = analyzeVideoEl.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  overlayCtx.scale(dpr, dpr);

  const frame = nearestFrame(t);
  if (!frame || !frame.landmarks) return;

  // letterbox math: video is object-fit:contain inside rect
  const vw = state.currentWidth, vh = state.currentHeight;
  const scale = Math.min(rect.width / vw, rect.height / vh);
  const dw = vw * scale, dh = vh * scale;
  const ox = (rect.width - dw) / 2, oy = (rect.height - dh) / 2;

  overlayCtx.save();
  overlayCtx.translate(ox, oy);

  let highlightIdx = [];
  if (state.activeMetricTab === 'motion' && state.currentSummary) {
    highlightIdx = state.currentSummary.pivotCandidates.map((p) => p.idx);
  }
  drawSkeleton(overlayCtx, frame.landmarks, dw, dh, { highlightIdx });

  if (state.activeMetricTab === 'axis' && frame.metrics) {
    const L = frame.metrics.points;
    const sm = { x: (L[11].x + L[12].x) / 2, y: (L[11].y + L[12].y) / 2 };
    const hm = { x: (L[23].x + L[24].x) / 2, y: (L[23].y + L[24].y) / 2 };
    overlayCtx.save();
    overlayCtx.strokeStyle = '#FF6A3D';
    overlayCtx.lineWidth = 3;
    overlayCtx.setLineDash([6, 5]);
    overlayCtx.beginPath();
    overlayCtx.moveTo(sm.x * (dw / vw), sm.y * (dh / vh) - 40);
    overlayCtx.lineTo(hm.x * (dw / vw), hm.y * (dh / vh) + 40);
    overlayCtx.stroke();
    overlayCtx.restore();
  }

  if (state.activeMetricTab === 'cog' && frame.metrics) {
    const c = frame.metrics.cog;
    const cx = c.x * (dw / vw), cy = c.y * (dh / vh);
    overlayCtx.save();
    overlayCtx.fillStyle = '#F2B441';
    overlayCtx.strokeStyle = '#0B1220';
    overlayCtx.lineWidth = 2;
    overlayCtx.beginPath();
    overlayCtx.arc(cx, cy, 9, 0, Math.PI * 2);
    overlayCtx.fill();
    overlayCtx.stroke();
    overlayCtx.beginPath();
    overlayCtx.moveTo(cx - 14, cy);
    overlayCtx.lineTo(cx + 14, cy);
    overlayCtx.moveTo(cx, cy - 14);
    overlayCtx.lineTo(cx, cy + 14);
    overlayCtx.strokeStyle = '#0B1220';
    overlayCtx.lineWidth = 1.5;
    overlayCtx.stroke();
    overlayCtx.restore();
  }

  overlayCtx.restore();
}

/* ---- playback / scrubber sync ---- */
$('#btnPlayPause').addEventListener('click', () => {
  if (analyzeVideoEl.paused) playAnalyzeVideo(); else pauseAnalyzeVideo();
});
function playAnalyzeVideo() {
  analyzeVideoEl.play();
  $('#iconPlay').classList.add('hidden');
  $('#iconPause').classList.remove('hidden');
  loopSync();
}
function pauseAnalyzeVideo() {
  analyzeVideoEl.pause();
  $('#iconPlay').classList.remove('hidden');
  $('#iconPause').classList.add('hidden');
  cancelAnimationFrame(state.rafId);
}
function loopSync() {
  if (analyzeVideoEl.paused || analyzeVideoEl.ended) return;
  const t = analyzeVideoEl.currentTime;
  const dur = analyzeVideoEl.duration || 1;
  $('#scrubber').value = Math.round((t / dur) * 1000);
  $('#scrubTime').textContent = t.toFixed(1) + 's';
  renderOverlayAt(t);
  state.rafId = requestAnimationFrame(loopSync);
}
$('#scrubber').addEventListener('input', (e) => {
  pauseAnalyzeVideo();
  const dur = analyzeVideoEl.duration || 1;
  const t = (e.target.value / 1000) * dur;
  analyzeVideoEl.currentTime = t;
  $('#scrubTime').textContent = t.toFixed(1) + 's';
  requestAnimationFrame(() => renderOverlayAt(t));
});
analyzeVideoEl.addEventListener('ended', pauseAnalyzeVideo);
analyzeVideoEl.addEventListener('loadeddata', () => renderOverlayAt(0));

/* ---- metric tabs ---- */
$$('.metric-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('.metric-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.activeMetricTab = btn.dataset.metric;
    renderActiveMetric();
    renderOverlayAt(analyzeVideoEl.currentTime || 0);
  });
});

function renderActiveMetric() {
  if (!state.currentSummary) return;
  const panel = $('#metricPanel');
  const fns = {
    joints: renderJointsPanel,
    axis: renderAxisPanel,
    balance: renderBalancePanel,
    cog: renderCogPanel,
    motion: renderMotionPanel,
    risk: renderRiskPanel,
  };
  panel.innerHTML = '';
  fns[state.activeMetricTab]?.(panel);
}

function statBox(label, value, unit = '', cls = '') {
  return `<div class="stat-box ${cls}"><div class="stat-label">${label}</div><div class="stat-value">${value}<small>${unit}</small></div></div>`;
}

function renderJointsPanel(panel) {
  const s = state.currentSummary;
  const rows = [
    ['leftElbow', 'rightElbow', '肘'],
    ['leftShoulder', 'rightShoulder', '肩'],
    ['leftHip', 'rightHip', '股関節'],
    ['leftKnee', 'rightKnee', '膝'],
  ];
  const card = document.createElement('div');
  card.className = 'metric-card';
  card.innerHTML = `
    <h2>関節可動域 (ROM)</h2>
    <p class="card-sub">動画全体を通じた各関節の可動範囲（最小〜最大角度）。オレンジの点は再生位置での支点候補です。</p>
    ${rows.map(([lk, rk, label]) => {
      const l = s.angleStats[lk], r = s.angleStats[rk];
      return `
      <div class="bar-row"><span class="bar-label">${label} L</span>
        <div class="bar-track"><div class="bar-fill" style="width:${clampPct(l.mean, 0, 180)}%;background:var(--left)"></div></div>
        <span class="bar-value">${fmt(l.mean)}°</span>
      </div>
      <div class="bar-row"><span class="bar-label">${label} R</span>
        <div class="bar-track"><div class="bar-fill" style="width:${clampPct(r.mean, 0, 180)}%;background:var(--right)"></div></div>
        <span class="bar-value">${fmt(r.mean)}°</span>
      </div>`;
    }).join('')}
  `;
  panel.appendChild(card);

  const card2 = document.createElement('div');
  card2.className = 'metric-card';
  card2.innerHTML = `<h2>可動域の詳細（最小° 〜 最大°）</h2><div class="stat-grid">
    ${rows.flatMap(([lk, rk, label]) => [
      `<div class="stat-box left"><div class="stat-label">${label} L</div><div class="stat-value">${fmt(s.angleStats[lk].min)}<small>〜${fmt(s.angleStats[lk].max)}°</small></div></div>`,
      `<div class="stat-box right"><div class="stat-label">${label} R</div><div class="stat-value">${fmt(s.angleStats[rk].min)}<small>〜${fmt(s.angleStats[rk].max)}°</small></div></div>`,
    ]).join('')}
  </div>`;
  panel.appendChild(card2);
}

function renderAxisPanel(panel) {
  const s = state.currentSummary;
  const card = document.createElement('div');
  card.className = 'metric-card';
  card.innerHTML = `
    <h2>体軸の傾き</h2>
    <p class="card-sub">肩の中心と股関節の中心を結ぶラインが、垂直からどれだけ傾いているか（0°=直立）。オレンジの破線が動画上の軸です。</p>
    <div class="stat-grid">
      ${statBox('平均の傾き', fmt(s.axis.meanAbs), '°')}
      ${statBox('最大の傾き', fmt(s.axis.max), '°')}
    </div>
    <canvas class="chart-canvas" id="axisChart"></canvas>
  `;
  panel.appendChild(card);
  drawLineChart($('#axisChart'), [{ data: s.axis.series, color: '#FF6A3D' }], { zeroLine: true });
}

function renderBalancePanel(panel) {
  const s = state.currentSummary;
  const score = s.asymmetry.mean || 0;
  const needlePos = 50 + Math.max(-45, Math.min(45, (score / 60) * 45));
  const card = document.createElement('div');
  card.className = 'metric-card';
  card.innerHTML = `
    <h2>左右バランス</h2>
    <p class="card-sub">肩・股関節の傾き、肘/膝/股関節の角度差から算出した非対称スコア（0=完全対称、値が大きいほど左右差が大きい）。</p>
    <div class="stat-grid">
      ${statBox('平均スコア', fmt(score), '/100')}
      ${statBox('最大スコア', fmt(s.asymmetry.max), '/100')}
    </div>
    <div class="symmetry-meter">
      <div class="half l"></div><div class="half r"></div>
      <div class="center-mark"></div>
      <div class="needle" style="left:${needlePos}%"></div>
    </div>
    <canvas class="chart-canvas" id="balanceChart"></canvas>
  `;
  panel.appendChild(card);
  drawLineChart($('#balanceChart'), [{ data: s.asymmetry.series, color: '#17C7D4' }], { yMin: 0 });
}

function renderCogPanel(panel) {
  const s = state.currentSummary;
  const card = document.createElement('div');
  card.className = 'metric-card';
  card.innerHTML = `
    <h2>推定重心（COG）</h2>
    <p class="card-sub">主要な体節の位置を重み付けして推定した重心位置。支持基底面（両足の設置範囲）に対する左右オフセット(%)を表示します。黄色い十字が動画上の重心位置です。</p>
    <div class="stat-grid">
      ${statBox('平均オフセット', fmt(s.cog.meanOffset), '%')}
      ${statBox('最大オフセット', fmt(s.cog.maxOffset), '%')}
    </div>
    <canvas class="chart-canvas" id="cogChart"></canvas>
    <p class="disclaimer">※ 体節質量の簡易モデルによる推定値です。医療・研究グレードの計測値ではありません。</p>
  `;
  panel.appendChild(card);
  drawLineChart($('#cogChart'), [{ data: s.cog.offsetSeries, color: '#F2B441' }], { zeroLine: true });
}

function renderMotionPanel(panel) {
  const s = state.currentSummary;
  const card = document.createElement('div');
  card.className = 'metric-card';
  card.innerHTML = `
    <h2>支点・動作の推進部位</h2>
    <p class="card-sub">動画全体で位置の変動が最も小さい関節ほど「支点」として機能している可能性が高く、変動が最も大きい関節が動作の主動部位（ドライバー）候補です。</p>
    <div class="stat-grid" style="grid-template-columns:1fr;gap:8px;">
      <div class="stat-box"><div class="stat-label">支点候補（動きが小さい）</div><div class="stat-value" style="font-size:15px;">${s.pivotCandidates.map((p) => p.name).join(' / ')}</div></div>
      <div class="stat-box"><div class="stat-label">主動部位候補（動きが大きい）</div><div class="stat-value" style="font-size:15px;color:var(--right)">${s.driverCandidates.map((p) => p.name).join(' / ')}</div></div>
    </div>
    <div class="stat-grid" style="margin-top:10px;">
      ${statBox('膝の最大角速度', fmt(s.velocity.peakKneeVel), '°/秒')}
      ${statBox('肘の最大角速度', fmt(s.velocity.peakElbowVel), '°/秒')}
    </div>
  `;
  panel.appendChild(card);
}

function renderRiskPanel(panel) {
  const s = state.currentSummary;
  const card = document.createElement('div');
  card.className = 'metric-card';
  const sevLabel = { high: '要注意', mid: '注意', low: '良好' };
  card.innerHTML = `
    <h2>怪我予防チェック</h2>
    <p class="card-sub">動作パターンから見た負担の偏り・過負荷の可能性を簡易的にフラグ化したものです。</p>
    <div>
      ${s.risks.map((r) => `
        <div class="risk-item">
          <span class="risk-dot ${r.severity}"></span>
          <div class="risk-body">
            <div class="risk-title">[${r.part}] ${r.title} <span style="color:var(--muted);font-weight:400;font-size:11px;">（${sevLabel[r.severity]}）</span></div>
            <div class="risk-detail">${r.detail}</div>
            ${r.time != null ? `<span class="risk-time">@ ${r.time.toFixed(1)}s</span>` : ''}
          </div>
        </div>
      `).join('')}
    </div>
    <p class="disclaimer">これは簡易的な動作分析に基づく参考情報であり、医学的診断ではありません。痛み・違和感がある場合や既往歴がある場合は、医師・理学療法士・athletic trainer等の専門家に相談してください。</p>
  `;
  panel.appendChild(card);
}

function fmt(v) { return v == null || Number.isNaN(v) ? '–' : (Math.round(v * 10) / 10).toFixed(1); }
function clampPct(v, min, max) { return Math.max(4, Math.min(100, ((v - min) / (max - min)) * 100)); }

/* ============================================================
   SHARE
============================================================ */
$('#btnShareHeader').addEventListener('click', shareCurrentAnalysis);

async function shareCurrentAnalysis() {
  if (!state.currentSummary) return toast('解析が完了してから共有できます');
  const canvas = document.createElement('canvas');
  canvas.width = 1080; canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0B1220';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // draw current video frame + skeleton as hero image
  const t = analyzeVideoEl.currentTime || 0;
  const frame = nearestFrame(t);
  const vw = state.currentWidth, vh = state.currentHeight;
  const heroH = 820;
  const scale = Math.min(canvas.width / vw, heroH / vh);
  const dw = vw * scale, dh = vh * scale;
  const ox = (canvas.width - dw) / 2, oy = 40;
  try { ctx.drawImage(analyzeVideoEl, ox, oy, dw, dh); } catch {}
  if (frame?.landmarks) {
    ctx.save();
    ctx.translate(ox, oy);
    drawSkeleton(ctx, frame.landmarks, dw, dh, { lineWidth: 5 });
    ctx.restore();
  }

  ctx.fillStyle = '#F3F1EA';
  ctx.font = '600 40px Oswald, sans-serif';
  ctx.fillText('MOTIONLAB — 動作解析レポート', 40, oy + dh + 60);

  const s = state.currentSummary;
  ctx.font = '400 28px Inter, sans-serif';
  const lines = [
    `体軸の傾き（平均）: ${fmt(s.axis.meanAbs)}°　最大: ${fmt(s.axis.max)}°`,
    `左右非対称スコア（平均）: ${fmt(s.asymmetry.mean)} / 100`,
    `重心オフセット（最大）: ${fmt(s.cog.maxOffset)}%`,
    `支点候補: ${s.pivotCandidates.map((p) => p.name).join(' / ')}`,
    `主要リスク: ${s.risks[0]?.title || '-'}`,
  ];
  lines.forEach((line, i) => ctx.fillText(line, 40, oy + dh + 110 + i * 44));

  ctx.fillStyle = '#5E6A82';
  ctx.font = '400 20px Inter, sans-serif';
  ctx.fillText(state.currentMeta?.name || '', 40, canvas.height - 30);

  canvas.toBlob(async (blob) => {
    const file = new File([blob], 'motionlab-report.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'MotionLab 解析レポート', text: 'MotionLabで生成した動作解析レポートです。' });
        return;
      } catch (e) { /* user cancelled or unsupported, fall through to download */ }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'motionlab-report.png'; a.click();
    toast('画像として保存しました');
  }, 'image/png', 0.92);
}

/* ============================================================
   LIBRARY VIEW
============================================================ */
async function renderLibrary() {
  const items = await DB.listVideos();
  state.libraryItems = items;
  const list = $('#libraryList');
  $('#libraryEmpty').classList.toggle('hidden', items.length > 0);
  list.innerHTML = '';
  items.forEach((v) => {
    const el = document.createElement('div');
    el.className = 'library-item';
    el.dataset.id = v.id;
    if (state.compareMode) el.classList.add('compare-mode');
    if (state.compareSelection.includes(v.id)) el.classList.add('selected');
    const durTxt = v.duration ? `${v.duration.toFixed(1)}s` : '';
    el.innerHTML = `
      <img class="lib-thumb" src="${v.thumbnail || ''}" alt="">
      <div class="lib-info">
        <div class="lib-name">${escapeHtml(v.name)}</div>
        <div class="lib-meta">${new Date(v.createdAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${durTxt}</div>
        <div class="lib-tags">${v.analyzed ? '<span class="lib-tag">解析済み</span>' : '<span class="lib-tag">未解析</span>'}</div>
      </div>
      <div class="lib-actions">
        <button class="btnOpen" title="開く"><svg viewBox="0 0 24 24"><path d="M6 4l14 8-14 8z" fill="currentColor"/></svg></button>
        <button class="btnDelete" title="削除"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2m2 0v13a1 1 0 01-1 1H8a1 1 0 01-1-1V7" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg></button>
      </div>
      <div class="lib-check"></div>
    `;
    el.addEventListener('click', (e) => {
      if (e.target.closest('.btnDelete')) return;
      if (state.compareMode) toggleCompareSelect(v.id);
      else if (e.target.closest('.btnOpen') || true) openAnalyze(v.id);
    });
    el.querySelector('.btnDelete').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm(`「${v.name}」を削除しますか？`)) {
        await DB.deleteVideo(v.id);
        renderLibrary();
      }
    });
    list.appendChild(el);
  });
}

$('#btnCompareMode').addEventListener('click', () => {
  state.compareMode = !state.compareMode;
  state.compareSelection = [];
  $('#btnCompareMode').textContent = state.compareMode ? 'キャンセル' : '比較を選ぶ';
  $('#compareBar').classList.toggle('hidden', !state.compareMode);
  renderLibrary();
});
function toggleCompareSelect(id) {
  const idx = state.compareSelection.indexOf(id);
  if (idx >= 0) state.compareSelection.splice(idx, 1);
  else if (state.compareSelection.length < 2) state.compareSelection.push(id);
  $('#compareSelectedLabel').textContent = `${state.compareSelection.length}/2 選択中`;
  $('#btnGoCompare').disabled = state.compareSelection.length !== 2;
  renderLibrary();
}
$('#btnGoCompare').addEventListener('click', () => openCompare(state.compareSelection[0], state.compareSelection[1]));

function escapeHtml(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

/* ============================================================
   COMPARE VIEW
============================================================ */
async function loadForCompare(videoId) {
  const meta = await DB.getVideo(videoId);
  let cached = await DB.getAnalysis(videoId);
  if (!cached) {
    const url = URL.createObjectURL(meta.blob);
    toast(`「${meta.name}」を解析中…`);
    const raw = await analyzeVideo(url, { fps: 12 });
    const framesWithMetrics = computeAllFrames(raw.frames, raw.width, raw.height);
    const summary = summarizeClip(framesWithMetrics, { width: raw.width, height: raw.height, fps: raw.fps });
    cached = { frames: framesWithMetrics, summary, width: raw.width, height: raw.height, fps: raw.fps };
    await DB.saveAnalysis(videoId, cached);
    await DB.updateVideoMeta(videoId, { analyzed: true });
  }
  return { meta, ...cached };
}

async function openCompare(idA, idB) {
  showView('compare');
  $('#compareLabelA').textContent = '読み込み中…';
  $('#compareLabelB').textContent = '読み込み中…';
  const [a, b] = await Promise.all([loadForCompare(idA), loadForCompare(idB)]);
  state.compareData = { a, b };
  $('#compareLabelA').textContent = a.meta.name;
  $('#compareLabelB').textContent = b.meta.name;

  const videoA = $('#compareVideoA'), videoB = $('#compareVideoB');
  videoA.src = URL.createObjectURL(a.meta.blob);
  videoB.src = URL.createObjectURL(b.meta.blob);
  await Promise.all([
    new Promise((r) => (videoA.onloadedmetadata = r)),
    new Promise((r) => (videoB.onloadedmetadata = r)),
  ]);

  renderCompareTable();
  syncCompareOverlay(0);
}

$('#compareScrubber').addEventListener('input', (e) => {
  const { a, b } = state.compareData;
  const videoA = $('#compareVideoA'), videoB = $('#compareVideoB');
  const pct = e.target.value / 1000;
  videoA.currentTime = pct * (videoA.duration || 1);
  videoB.currentTime = pct * (videoB.duration || 1);
  syncCompareOverlay(pct);
});

function syncCompareOverlay(pct) {
  const { a, b } = state.compareData;
  drawCompareCanvas($('#compareCanvasA'), $('#compareVideoA'), a, pct);
  drawCompareCanvas($('#compareCanvasB'), $('#compareVideoB'), b, pct);
}
function drawCompareCanvas(canvas, videoEl, data, pct) {
  const rect = videoEl.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  const t = pct * (data.frames[data.frames.length - 1]?.t || 0);
  let lo = 0, hi = data.frames.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (data.frames[mid].t < t) lo = mid + 1; else hi = mid; }
  const frame = data.frames[lo];
  if (!frame?.landmarks) return;
  const scale = Math.min(rect.width / data.width, rect.height / data.height);
  const dw = data.width * scale, dh = data.height * scale;
  ctx.save();
  ctx.translate((rect.width - dw) / 2, (rect.height - dh) / 2);
  drawSkeleton(ctx, frame.landmarks, dw, dh);
  ctx.restore();
}

$('#btnComparePlay').addEventListener('click', () => {
  const videoA = $('#compareVideoA'), videoB = $('#compareVideoB');
  if (state.comparePlaying) {
    videoA.pause(); videoB.pause();
    state.comparePlaying = false;
  } else {
    videoA.currentTime = 0; videoB.currentTime = 0;
    videoA.play(); videoB.play();
    state.comparePlaying = true;
    compareLoop();
  }
});
function compareLoop() {
  const videoA = $('#compareVideoA'), videoB = $('#compareVideoB');
  if (videoA.paused || videoA.ended) { state.comparePlaying = false; return; }
  const pct = videoA.currentTime / (videoA.duration || 1);
  $('#compareScrubber').value = Math.round(pct * 1000);
  syncCompareOverlay(pct);
  requestAnimationFrame(compareLoop);
}

function renderCompareTable() {
  const { a, b } = state.compareData;
  const sa = a.summary, sb = b.summary;
  const rows = [
    ['体軸の傾き（平均）', fmt(sa.axis.meanAbs) + '°', fmt(sb.axis.meanAbs) + '°'],
    ['左右非対称スコア', fmt(sa.asymmetry.mean), fmt(sb.asymmetry.mean)],
    ['重心オフセット（最大）', fmt(sa.cog.maxOffset) + '%', fmt(sb.cog.maxOffset) + '%'],
    ['膝 最大角速度', fmt(sa.velocity.peakKneeVel) + '°/s', fmt(sb.velocity.peakKneeVel) + '°/s'],
    ['検出リスク件数', String(sa.risks.filter(r=>r.severity!=='low').length), String(sb.risks.filter(r=>r.severity!=='low').length)],
  ];
  const container = $('#compareTable');
  container.innerHTML = rows.map((r) => `
    <div class="compare-row">
      <div class="label">${r[0]}</div>
      <div class="compare-val a">${r[1]}</div>
      <div class="compare-delta">vs</div>
      <div class="compare-val b">${r[2]}</div>
    </div>
  `).join('');
}

/* ============================================================
   Init
============================================================ */
showView('record');

if ('serviceWorker' in navigator) {
  // Best-effort; ignored if sw.js is absent or registration fails (e.g. file:// or unsupported host).
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
