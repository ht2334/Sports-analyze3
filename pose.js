// pose.js — MediaPipe Tasks Vision PoseLandmarker wrapper.
// Runs fully client-side (WASM/CPU) so it works on iPhone/iPad Safari without a backend.

import {
  PoseLandmarker,
  FilesetResolver,
} from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';

const WASM_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

// 33-point MediaPipe Pose topology (indices used throughout the app)
export const LM = {
  NOSE: 0, LEFT_EYE: 2, RIGHT_EYE: 5, LEFT_EAR: 7, RIGHT_EAR: 8,
  LEFT_SHOULDER: 11, RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13, RIGHT_ELBOW: 14,
  LEFT_WRIST: 15, RIGHT_WRIST: 16,
  LEFT_HIP: 23, RIGHT_HIP: 24,
  LEFT_KNEE: 25, RIGHT_KNEE: 26,
  LEFT_ANKLE: 27, RIGHT_ANKLE: 28,
  LEFT_HEEL: 29, RIGHT_HEEL: 30,
  LEFT_FOOT_INDEX: 31, RIGHT_FOOT_INDEX: 32,
};

export const SKELETON_EDGES = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [12, 14], [14, 16],
  [23, 25], [25, 27], [27, 29], [27, 31], [29, 31],
  [24, 26], [26, 28], [28, 30], [28, 32], [30, 32],
  [0, 11], [0, 12],
];

let landmarker = null;
let initPromise = null;

export async function ensurePoseLandmarker(onProgress) {
  if (landmarker) return landmarker;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    onProgress?.('モデルを読み込み中…');
    const vision = await FilesetResolver.forVisionTasks(WASM_BASE);
    landmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
    return landmarker;
  })();
  return initPromise;
}

function seekTo(video, t) {
  return new Promise((resolve) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = t;
  });
}

/**
 * Samples a recorded video at `fps`, running pose detection on each sampled frame.
 * Returns { frames: [{t, landmarks, worldLandmarks}], width, height, duration, fps }
 */
export async function analyzeVideo(videoUrl, { fps = 12, onProgress } = {}) {
  const pl = await ensurePoseLandmarker(onProgress);

  const video = document.createElement('video');
  video.src = videoUrl;
  video.muted = true;
  video.playsInline = true;
  await new Promise((resolve, reject) => {
    video.onloadedmetadata = resolve;
    video.onerror = reject;
  });

  const duration = video.duration;
  const width = video.videoWidth;
  const height = video.videoHeight;
  const step = 1 / fps;
  const frames = [];
  let t = 0;
  let i = 0;
  const totalSteps = Math.max(1, Math.ceil(duration / step));

  while (t < duration) {
    await seekTo(video, t);
    const result = pl.detectForVideo(video, performance.now());
    if (result.landmarks && result.landmarks.length > 0) {
      frames.push({
        t,
        landmarks: result.landmarks[0],
        worldLandmarks: result.worldLandmarks?.[0] || null,
      });
    } else {
      frames.push({ t, landmarks: null, worldLandmarks: null });
    }
    i++;
    onProgress?.(Math.min(99, Math.round((i / totalSteps) * 100)));
    t += step;
  }
  onProgress?.(100);

  return { frames, width, height, duration, fps };
}

/** Draws the skeleton + joint dots onto a canvas sized to match the video element. */
export function drawSkeleton(ctx, landmarks, w, h, opts = {}) {
  if (!landmarks) return;
  const {
    lineColor = 'rgba(23,199,212,0.9)',
    jointColor = '#F3F1EA',
    highlightIdx = [],
    highlightColor = '#FF6A3D',
    lineWidth = 3,
  } = opts;

  ctx.save();
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = lineColor;
  ctx.lineCap = 'round';
  for (const [a, b] of SKELETON_EDGES) {
    const pa = landmarks[a], pb = landmarks[b];
    if (!pa || !pb) continue;
    ctx.beginPath();
    ctx.moveTo(pa.x * w, pa.y * h);
    ctx.lineTo(pb.x * w, pb.y * h);
    ctx.stroke();
  }
  landmarks.forEach((p, idx) => {
    if (idx > 32) return;
    const isHi = highlightIdx.includes(idx);
    ctx.beginPath();
    ctx.fillStyle = isHi ? highlightColor : jointColor;
    ctx.arc(p.x * w, p.y * h, isHi ? 6 : 3.4, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.restore();
}
