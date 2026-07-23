// charts.js — minimal dependency-free canvas line chart, styled for MotionLab.

export function drawLineChart(canvas, series, opts = {}) {
  const {
    height = 120,
    colors = ['#17C7D4', '#FF9B57'],
    zeroLine = false,
    yMin = null,
    yMax = null,
    fillOpacity = 0.12,
  } = opts;

  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.clientWidth || canvas.parentElement.clientWidth || 300;
  canvas.width = cssWidth * dpr;
  canvas.height = height * dpr;
  canvas.style.width = cssWidth + 'px';
  canvas.style.height = height + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssWidth, height);

  const allVals = series.flatMap((s) => s.data.filter((v) => v != null));
  if (!allVals.length) return;
  let min = yMin != null ? yMin : Math.min(...allVals);
  let max = yMax != null ? yMax : Math.max(...allVals);
  if (zeroLine) {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }
  if (min === max) { min -= 1; max += 1; }
  const pad = (max - min) * 0.12;
  min -= pad; max += pad;

  const padL = 6, padR = 6, padT = 8, padB = 8;
  const plotW = cssWidth - padL - padR;
  const plotH = height - padT - padB;

  const xOf = (i, len) => padL + (i / Math.max(1, len - 1)) * plotW;
  const yOf = (v) => padT + plotH - ((v - min) / (max - min)) * plotH;

  // grid
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for (let g = 0; g <= 3; g++) {
    const gy = padT + (g / 3) * plotH;
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(cssWidth - padR, gy);
    ctx.stroke();
  }
  if (zeroLine && min < 0 && max > 0) {
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath();
    ctx.moveTo(padL, yOf(0));
    ctx.lineTo(cssWidth - padR, yOf(0));
    ctx.stroke();
  }

  series.forEach((s, si) => {
    const color = s.color || colors[si % colors.length];
    const pts = s.data.map((v, i) => ({ x: xOf(i, s.data.length), y: v == null ? null : yOf(v) })).filter((p) => p.y != null);
    if (pts.length < 2) return;

    // fill
    ctx.beginPath();
    ctx.moveTo(pts[0].x, yOf(min));
    pts.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(pts[pts.length - 1].x, yOf(min));
    ctx.closePath();
    ctx.fillStyle = hexToRgba(color, fillOpacity);
    ctx.fill();

    // line
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();
  });
}

function hexToRgba(hex, alpha) {
  const h = hex.replace('#', '');
  const bigint = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  const r = (bigint >> 16) & 255, g = (bigint >> 8) & 255, b = bigint & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}
