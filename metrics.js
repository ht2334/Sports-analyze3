// metrics.js — turns raw pose landmarks into human-readable biomechanics metrics.
// All heuristics here are simplified estimates for training/reference use,
// not a clinical or diagnostic measurement. See README for details.

import { LM } from './pose.js';

function toPx(lm, w, h) {
  return lm.map((p) => ({ x: p.x * w, y: p.y * h, z: (p.z || 0) * w, v: p.visibility ?? 1 }));
}
function mid(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
// Angle at vertex b formed by rays b->a and b->c, in degrees [0,180]
function angleAt(a, b, c) {
  const v1 = { x: a.x - b.x, y: a.y - b.y };
  const v2 = { x: c.x - b.x, y: c.y - b.y };
  const dot = v1.x * v2.x + v1.y * v2.y;
  const m1 = Math.hypot(v1.x, v1.y), m2 = Math.hypot(v2.x, v2.y);
  if (m1 === 0 || m2 === 0) return null;
  let cos = dot / (m1 * m2);
  cos = Math.max(-1, Math.min(1, cos));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** Computes a single frame's metrics from raw normalized landmarks. */
export function computeFrameMetrics(landmarks, w, h) {
  if (!landmarks) return null;
  const p = toPx(landmarks, w, h);
  const L = LM;

  const angles = {
    leftElbow: angleAt(p[L.LEFT_SHOULDER], p[L.LEFT_ELBOW], p[L.LEFT_WRIST]),
    rightElbow: angleAt(p[L.RIGHT_SHOULDER], p[L.RIGHT_ELBOW], p[L.RIGHT_WRIST]),
    leftKnee: angleAt(p[L.LEFT_HIP], p[L.LEFT_KNEE], p[L.LEFT_ANKLE]),
    rightKnee: angleAt(p[L.RIGHT_HIP], p[L.RIGHT_KNEE], p[L.RIGHT_ANKLE]),
    leftHip: angleAt(p[L.LEFT_SHOULDER], p[L.LEFT_HIP], p[L.LEFT_KNEE]),
    rightHip: angleAt(p[L.RIGHT_SHOULDER], p[L.RIGHT_HIP], p[L.RIGHT_KNEE]),
    leftShoulder: angleAt(p[L.LEFT_ELBOW], p[L.LEFT_SHOULDER], p[L.LEFT_HIP]),
    rightShoulder: angleAt(p[L.RIGHT_ELBOW], p[L.RIGHT_SHOULDER], p[L.RIGHT_HIP]),
  };

  const shoulderMid = mid(p[L.LEFT_SHOULDER], p[L.RIGHT_SHOULDER]);
  const hipMid = mid(p[L.LEFT_HIP], p[L.RIGHT_HIP]);
  const kneeMid = mid(p[L.LEFT_KNEE], p[L.RIGHT_KNEE]);
  const ankleMid = mid(p[L.LEFT_ANKLE], p[L.RIGHT_ANKLE]);

  // Body axis tilt: angle between the shoulder->hip line and true vertical (0 = upright)
  const axisVec = { x: shoulderMid.x - hipMid.x, y: shoulderMid.y - hipMid.y };
  const axisTiltDeg = (Math.atan2(axisVec.x, -axisVec.y) * 180) / Math.PI;

  // Left/right balance signals
  const shoulderTiltDeg = (Math.atan2(p[L.RIGHT_SHOULDER].y - p[L.LEFT_SHOULDER].y, p[L.RIGHT_SHOULDER].x - p[L.LEFT_SHOULDER].x) * 180) / Math.PI;
  const hipTiltDeg = (Math.atan2(p[L.RIGHT_HIP].y - p[L.LEFT_HIP].y, p[L.RIGHT_HIP].x - p[L.LEFT_HIP].x) * 180) / Math.PI;
  const kneeAngleDiff = (angles.leftKnee ?? 0) - (angles.rightKnee ?? 0);
  const elbowAngleDiff = (angles.leftElbow ?? 0) - (angles.rightElbow ?? 0);
  const hipAngleDiff = (angles.leftHip ?? 0) - (angles.rightHip ?? 0);

  const torsoLen = dist(shoulderMid, hipMid) || 1;
  const asymmetryScore = Math.min(
    100,
    (Math.abs(shoulderTiltDeg) * 1.4 +
      Math.abs(hipTiltDeg) * 1.4 +
      Math.abs(kneeAngleDiff) * 0.35 +
      Math.abs(elbowAngleDiff) * 0.25 +
      Math.abs(hipAngleDiff) * 0.3)
  );

  // Approximate center of gravity via simplified segment-mass weighting
  // (head 8%, upper trunk 20%, pelvis 32%, thighs 20%, shank/feet 20% of total body "moment")
  const segments = [
    { pt: p[L.NOSE], w: 0.08 },
    { pt: shoulderMid, w: 0.2 },
    { pt: hipMid, w: 0.32 },
    { pt: kneeMid, w: 0.2 },
    { pt: ankleMid, w: 0.2 },
  ];
  const totalW = segments.reduce((s, seg) => s + seg.w, 0);
  const cog = segments.reduce(
    (acc, seg) => ({ x: acc.x + (seg.pt.x * seg.w) / totalW, y: acc.y + (seg.pt.y * seg.w) / totalW }),
    { x: 0, y: 0 }
  );

  // Base of support: polygon spanning heel/foot-index of both feet
  const baseXs = [p[L.LEFT_HEEL], p[L.LEFT_FOOT_INDEX], p[L.RIGHT_HEEL], p[L.RIGHT_FOOT_INDEX]].map((pt) => pt.x);
  const baseMin = Math.min(...baseXs), baseMax = Math.max(...baseXs);
  const baseCenter = (baseMin + baseMax) / 2;
  const baseWidth = Math.max(1, baseMax - baseMin);
  const cogOffsetPct = ((cog.x - baseCenter) / baseWidth) * 100; // + = toward right foot
  const withinBase = cog.x >= baseMin && cog.x <= baseMax;

  // Knee valgus proxy: horizontal deviation of knee from the hip-ankle line, normalized by leg length
  function valgusRatio(hip, knee, ankle) {
    const legLen = dist(hip, ankle) || 1;
    const t = (knee.y - hip.y) / ((ankle.y - hip.y) || 1);
    const lineX = hip.x + (ankle.x - hip.x) * t;
    return (knee.x - lineX) / legLen; // sign convention depends on facing direction
  }
  const leftValgus = valgusRatio(p[L.LEFT_HIP], p[L.LEFT_KNEE], p[L.LEFT_ANKLE]);
  const rightValgus = valgusRatio(p[L.RIGHT_HIP], p[L.RIGHT_KNEE], p[L.RIGHT_ANKLE]);

  return {
    points: p,
    angles,
    axisTiltDeg,
    shoulderTiltDeg,
    hipTiltDeg,
    asymmetryScore,
    cog,
    cogOffsetPct,
    withinBase,
    leftValgus,
    rightValgus,
    torsoLen,
  };
}

/** Runs computeFrameMetrics across every sampled frame. */
export function computeAllFrames(frames, width, height) {
  return frames.map((f) => ({ t: f.t, landmarks: f.landmarks, metrics: computeFrameMetrics(f.landmarks, width, height) }));
}

function mean(arr) {
  const v = arr.filter((x) => x !== null && x !== undefined && !Number.isNaN(x));
  if (!v.length) return null;
  return v.reduce((a, b) => a + b, 0) / v.length;
}
function stdev(arr) {
  const v = arr.filter((x) => x !== null && x !== undefined && !Number.isNaN(x));
  if (v.length < 2) return 0;
  const m = mean(v);
  return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
}
function maxAbs(arr) {
  const v = arr.filter((x) => x !== null && x !== undefined && !Number.isNaN(x));
  if (!v.length) return 0;
  return Math.max(...v.map(Math.abs));
}

/**
 * Builds a whole-clip summary: joint ROM, axis stability, symmetry, CoG sway,
 * pivot/driver joints, and heuristic injury-risk flags.
 */
export function summarizeClip(framesWithMetrics, { width, height, fps }) {
  const valid = framesWithMetrics.filter((f) => f.metrics);
  const torsoScale = mean(valid.map((f) => f.metrics.torsoLen)) || 1;

  const angleKeys = ['leftElbow', 'rightElbow', 'leftKnee', 'rightKnee', 'leftHip', 'rightHip', 'leftShoulder', 'rightShoulder'];
  const angleStats = {};
  angleKeys.forEach((k) => {
    const series = valid.map((f) => f.metrics.angles[k]);
    angleStats[k] = { min: Math.min(...series.filter((x) => x != null)), max: Math.max(...series.filter((x) => x != null)), mean: mean(series) };
  });

  const axisSeries = valid.map((f) => f.metrics.axisTiltDeg);
  const asymmetrySeries = valid.map((f) => f.metrics.asymmetryScore);
  const cogOffsetSeries = valid.map((f) => f.metrics.cogOffsetPct);

  // Joint stability (pivot candidates): normalized positional variance per joint across the clip
  const jointIdxs = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
  const jointNames = {
    11: '左肩', 12: '右肩', 13: '左肘', 14: '右肘', 15: '左手首', 16: '右手首',
    23: '左股関節', 24: '右股関節', 25: '左膝', 26: '右膝', 27: '左足首', 28: '右足首',
  };
  const jointVariance = jointIdxs.map((idx) => {
    const xs = valid.map((f) => f.metrics.points[idx].x);
    const ys = valid.map((f) => f.metrics.points[idx].y);
    const v = (stdev(xs) + stdev(ys)) / (torsoScale || 1);
    return { idx, name: jointNames[idx], variance: v };
  });
  jointVariance.sort((a, b) => a.variance - b.variance);
  const pivotCandidates = jointVariance.slice(0, 3);
  const driverCandidates = [...jointVariance].sort((a, b) => b.variance - a.variance).slice(0, 3);

  // Angular velocity peaks (deg/sec) for key angles, used both for motion analysis and risk flags
  function velocitySeries(key) {
    const out = [];
    for (let i = 1; i < valid.length; i++) {
      const a0 = valid[i - 1].metrics.angles[key];
      const a1 = valid[i].metrics.angles[key];
      const dt = valid[i].t - valid[i - 1].t || 1 / fps;
      if (a0 == null || a1 == null) continue;
      out.push({ t: valid[i].t, v: (a1 - a0) / dt });
    }
    return out;
  }
  const kneeVel = { left: velocitySeries('leftKnee'), right: velocitySeries('rightKnee') };
  const elbowVel = { left: velocitySeries('leftElbow'), right: velocitySeries('rightElbow') };
  const peakKneeVel = Math.max(maxAbs(kneeVel.left.map((v) => v.v)), maxAbs(kneeVel.right.map((v) => v.v)));
  const peakElbowVel = Math.max(maxAbs(elbowVel.left.map((v) => v.v)), maxAbs(elbowVel.right.map((v) => v.v)));

  // ---- Injury-risk heuristics (educational reference only, not a diagnosis) ----
  const risks = [];

  ['left', 'right'].forEach((side) => {
    const key = side === 'left' ? 'leftValgus' : 'rightValgus';
    const kneeKey = side === 'left' ? 'leftKnee' : 'rightKnee';
    const bentFrames = valid.filter((f) => f.metrics.angles[kneeKey] != null && f.metrics.angles[kneeKey] < 165);
    if (!bentFrames.length) return;
    const valgusVals = bentFrames.map((f) => f.metrics[key]);
    const meanValgus = mean(valgusVals);
    const worst = bentFrames.reduce((w, f) => (Math.abs(f.metrics[key]) > Math.abs(w?.metrics[key] ?? 0) ? f : w), null);
    if (Math.abs(meanValgus) > 0.12) {
      risks.push({
        part: side === 'left' ? '左膝' : '右膝',
        title: `${side === 'left' ? '左' : '右'}膝が内側/外側にぶれる傾向（ニーイン/ニーアウト）`,
        severity: Math.abs(meanValgus) > 0.22 ? 'high' : 'mid',
        detail: '膝が股関節と足首を結ぶ直線から横方向にずれています。着地・切り返し動作で靭帯(前十字靭帯など)に負担がかかりやすい動きです。',
        time: worst ? worst.t : null,
      });
    }
  });

  const meanAxisAbs = mean(axisSeries.map(Math.abs));
  const maxAxisAbs = maxAbs(axisSeries);
  if (maxAxisAbs > 25) {
    const worstIdx = axisSeries.reduce((wi, v, i) => (Math.abs(v) > Math.abs(axisSeries[wi]) ? i : wi), 0);
    risks.push({
      part: '体幹',
      title: '体幹の傾きが大きくなる場面がある',
      severity: maxAxisAbs > 35 ? 'high' : 'mid',
      detail: `体の軸(肩〜股関節)が最大 約${Math.round(maxAxisAbs)}°傾いています。過度な前後・左右の傾きは腰部への負担につながる可能性があります。`,
      time: valid[worstIdx]?.t ?? null,
    });
  }

  const meanAsym = mean(asymmetrySeries);
  if (meanAsym != null && meanAsym > 18) {
    risks.push({
      part: '左右差',
      title: '左右の負荷バランスに偏りがある',
      severity: meanAsym > 30 ? 'high' : 'mid',
      detail: `動作全体の左右非対称スコアは平均${meanAsym.toFixed(1)}でした。一方の側に負荷が偏ると、使い過ぎ(オーバーユース)障害のリスクが高まる可能性があります。`,
      time: null,
    });
  }

  if (peakKneeVel > 900) {
    risks.push({
      part: '膝',
      title: '膝関節が急激に伸展/屈曲する瞬間がある',
      severity: peakKneeVel > 1300 ? 'high' : 'mid',
      detail: `膝角度の変化速度が最大 約${Math.round(peakKneeVel)}°/秒に達しました。急激な動きは腱・靭帯への衝撃的な負荷につながりやすい傾向があります。`,
      time: null,
    });
  }

  const maxCogOffset = maxAbs(cogOffsetSeries);
  if (maxCogOffset > 60) {
    risks.push({
      part: '重心',
      title: '支持基底面から重心が大きく外れる場面がある',
      severity: maxCogOffset > 90 ? 'high' : 'mid',
      detail: '足の設置範囲(支持基底面)に対して推定重心が大きく外側にあるタイミングがあります。バランスを崩しやすく転倒・捻挫のリスクに注意が必要です。',
      time: null,
    });
  }

  if (!risks.length) {
    risks.push({
      part: '総合',
      title: '明確なリスク傾向は検出されませんでした',
      severity: 'low',
      detail: 'この解析範囲では、設定した基準を超える顕著な左右差・過伸展・バランス逸脱は見られませんでした。ただし本機能は簡易的な推定であり、痛みや違和感がある場合は専門家に相談してください。',
      time: null,
    });
  }

  const order = { high: 0, mid: 1, low: 2 };
  risks.sort((a, b) => order[a.severity] - order[b.severity]);

  return {
    angleStats,
    axis: { series: axisSeries, mean: mean(axisSeries), max: maxAxisAbs, meanAbs: meanAxisAbs },
    asymmetry: { series: asymmetrySeries, mean: meanAsym, max: maxAbs(asymmetrySeries) },
    cog: { offsetSeries: cogOffsetSeries, maxOffset: maxCogOffset, meanOffset: mean(cogOffsetSeries.map(Math.abs)) },
    pivotCandidates,
    driverCandidates,
    velocity: { peakKneeVel, peakElbowVel },
    risks,
    frameCount: valid.length,
    duration: valid.length ? valid[valid.length - 1].t : 0,
  };
}
