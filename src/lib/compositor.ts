import type { EditorProject, ZoomRegion } from "../types/studio";
import { BACKGROUND_SWATCHES } from "./projectPresets";

export interface CompositorSources {
  primaryVideo: HTMLVideoElement | null;
  secondaryVideo: HTMLVideoElement | null;
  peaksByTrack: number[][];
}

function activeZoomAt(
  regions: ZoomRegion[],
  t: number,
): { scale: number; focusX: number; focusY: number } {
  for (const r of regions) {
    if (t >= r.startSec && t <= r.startSec + r.durationSec) {
      const easeIn = Math.min(1, (t - r.startSec) / 0.35);
      const easeOut = Math.min(1, (r.startSec + r.durationSec - t) / 0.35);
      const weight = easeCubic(Math.min(easeIn, easeOut));
      return {
        scale: 1 + (r.scale - 1) * weight,
        focusX: r.focusX,
        focusY: r.focusY,
      };
    }
  }
  return { scale: 1, focusX: 0.5, focusY: 0.5 };
}

function easeCubic(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export function renderCompositeFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  project: EditorProject,
  timeSec: number,
  sources: CompositorSources,
): void {
  const { composition, colorGrade, annotations, zoomRegions, videoClips } = project;

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  // 1. Background Layer
  drawBackground(ctx, width, height, project);

  // 2. Content Frame Geometry
  const pad = (composition.padding / 100) * Math.min(width, height) * 0.14;
  const frameX = pad;
  const frameY = pad;
  const frameW = Math.max(80, width - pad * 2);
  const frameH = Math.max(60, height - pad * 2);
  const radius = Math.min(composition.cornerRadius, Math.min(frameW, frameH) / 6);

  // Shadow behind main stage frame
  if (composition.shadow > 0 && pad > 2) {
    ctx.save();
    ctx.shadowColor = `rgba(0, 0, 0, ${0.75 * composition.shadow})`;
    ctx.shadowBlur = 42 * composition.shadow;
    ctx.shadowOffsetY = 14 * composition.shadow;
    roundRectPath(ctx, frameX, frameY, frameW, frameH, radius);
    ctx.fillStyle = "#0b0d10";
    ctx.fill();
    ctx.restore();
  }

  // 3. Clip & Grade Filter
  ctx.save();
  roundRectPath(ctx, frameX, frameY, frameW, frameH, radius);
  ctx.clip();

  const zoom = activeZoomAt(zoomRegions, timeSec);
  const brightness = 1 + colorGrade.exposure;
  const contrast = colorGrade.contrast;
  const saturate = colorGrade.saturation;
  const sepia = colorGrade.temperature > 0 ? Math.min(0.35, colorGrade.temperature / 100) : 0;
  const hue = colorGrade.temperature < 0 ? colorGrade.temperature * 0.5 : 0;
  ctx.filter = `brightness(${brightness}) contrast(${contrast}) saturate(${saturate}) sepia(${sepia}) hue-rotate(${hue}deg)`;

  ctx.fillStyle = "#0e1116";
  ctx.fillRect(frameX, frameY, frameW, frameH);

  // Apply Zoom Transform around focus point
  ctx.save();
  const cx = frameX + frameW * zoom.focusX;
  const cy = frameY + frameH * zoom.focusY;
  ctx.translate(cx, cy);
  ctx.scale(zoom.scale, zoom.scale);
  ctx.translate(-cx, -cy);

  const activeClips = videoClips.filter(
    (c) => timeSec >= c.startSec && timeSec <= c.startSec + c.durationSec,
  );
  const v1 = sources.primaryVideo;
  const v2 = sources.secondaryVideo;
  const hasV1 = Boolean(v1 && v1.readyState >= 2 && v1.videoWidth > 0);
  const hasV2 = Boolean(v2 && v2.readyState >= 2 && v2.videoWidth > 0);

  if (composition.layoutMode === "split" && (activeClips.length > 1 || hasV2)) {
    const halfW = (frameW - 8) / 2;
    drawVideoOrStage(
      ctx,
      v1,
      hasV1,
      frameX,
      frameY,
      halfW,
      frameH,
      activeClips[0]?.label ?? "Host Feed",
      timeSec,
      sources.peaksByTrack[0] ?? [],
      composition.mirrorCamera,
      "#22c55e",
    );
    drawVideoOrStage(
      ctx,
      v2,
      hasV2,
      frameX + halfW + 8,
      frameY,
      halfW,
      frameH,
      activeClips[1]?.label ?? "Guest Feed",
      timeSec,
      sources.peaksByTrack[1] ?? [],
      false,
      "#7c5cff",
    );
  } else {
    // Primary full frame
    drawVideoOrStage(
      ctx,
      v1,
      hasV1,
      frameX,
      frameY,
      frameW,
      frameH,
      activeClips[0]?.label ?? "Main Stage",
      timeSec,
      sources.peaksByTrack[0] ?? [],
      composition.mirrorCamera,
      "#22c55e",
    );

    // Optional PiP webcam bubble (like OpenScreen Studio)
    if (composition.layoutMode === "pip" || (composition.layoutMode === "auto" && (hasV2 || activeClips.length > 1))) {
      const pipSize = Math.round(Math.min(frameW, frameH) * composition.pipSize);
      const margin = Math.round(pipSize * 0.18);
      let px = frameX + margin;
      let py = frameY + frameH - pipSize - margin;
      if (composition.pipCorner === "bottom-right") {
        px = frameX + frameW - pipSize - margin;
        py = frameY + frameH - pipSize - margin;
      } else if (composition.pipCorner === "top-left") {
        px = frameX + margin;
        py = frameY + margin;
      } else if (composition.pipCorner === "top-right") {
        px = frameX + frameW - pipSize - margin;
        py = frameY + margin;
      }

      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 18;
      if (composition.pipCircle) {
        ctx.beginPath();
        ctx.arc(px + pipSize / 2, py + pipSize / 2, pipSize / 2, 0, Math.PI * 2);
        ctx.clip();
      } else {
        roundRectPath(ctx, px, py, pipSize, pipSize, 14);
        ctx.clip();
      }
      drawVideoOrStage(
        ctx,
        hasV2 ? v2 : v1,
        hasV2 ? hasV2 : hasV1,
        px,
        py,
        pipSize,
        pipSize,
        activeClips[1]?.label ?? "Speaker",
        timeSec,
        sources.peaksByTrack[1] ?? sources.peaksByTrack[0] ?? [],
        composition.mirrorCamera,
        "#d6f25c",
      );
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 2;
      if (composition.pipCircle) {
        ctx.beginPath();
        ctx.arc(px + pipSize / 2, py + pipSize / 2, pipSize / 2, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        roundRectPath(ctx, px, py, pipSize, pipSize, 14);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  ctx.restore(); // zoom

  // Reset filter before overlays
  ctx.filter = "none";

  // Vignette pass (DaVinci Resolve style)
  if (colorGrade.vignette > 0.01) {
    const vig = ctx.createRadialGradient(
      frameX + frameW / 2,
      frameY + frameH / 2,
      frameW * 0.25,
      frameX + frameW / 2,
      frameY + frameH / 2,
      frameW * 0.72,
    );
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, `rgba(0,0,0,${colorGrade.vignette})`);
    ctx.fillStyle = vig;
    ctx.fillRect(frameX, frameY, frameW, frameH);
  }

  // 4. Annotations / Lower-Thirds
  for (const ann of annotations) {
    if (timeSec >= ann.startSec && timeSec <= ann.startSec + ann.durationSec) {
      drawAnnotation(ctx, frameX, frameY, frameW, frameH, ann);
    }
  }

  ctx.restore(); // frame clip

  // Subtle glass border on rounded frame
  if (pad > 2) {
    ctx.save();
    roundRectPath(ctx, frameX, frameY, frameW, frameH, radius);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  project: EditorProject,
): void {
  const { backgroundMode, backgroundId, backgroundColor } = project.composition;
  if (backgroundMode === "color") {
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, width, height);
    return;
  }
  const swatch =
    BACKGROUND_SWATCHES.find((s) => s.id === backgroundId) ?? BACKGROUND_SWATCHES[0];
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, swatch.stops[0]);
  grad.addColorStop(0.55, swatch.stops[1]);
  grad.addColorStop(1, swatch.stops[2] ?? swatch.stops[0]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle studio radial sheen for depth
  const sheen = ctx.createRadialGradient(
    width * 0.25,
    height * 0.2,
    20,
    width * 0.5,
    height * 0.5,
    width * 0.85,
  );
  sheen.addColorStop(0, "rgba(255,255,255,0.08)");
  sheen.addColorStop(1, "rgba(0,0,0,0.22)");
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, width, height);
}

function drawVideoOrStage(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement | null,
  hasVideo: boolean,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  timeSec: number,
  peaks: number[],
  mirror: boolean,
  accent: string,
): void {
  if (hasVideo && video) {
    const vw = video.videoWidth || 16;
    const vh = video.videoHeight || 9;
    const scale = Math.max(w / vw, h / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const dx = x + (w - dw) / 2;
    const dy = y + (h - dh) / 2;
    ctx.save();
    if (mirror) {
      ctx.translate(x + w, y);
      ctx.scale(-1, 1);
      ctx.drawImage(video, -(dx - x + dw) + w, dy - y, dw, dh);
    } else {
      ctx.drawImage(video, dx, dy, dw, dh);
    }
    ctx.restore();
    return;
  }

  // Fallback studio stage visualization for audio-only or pre-video takes
  const bg = ctx.createLinearGradient(x, y, x + w, y + h);
  bg.addColorStop(0, "#14171d");
  bg.addColorStop(1, "#0d0f13");
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);

  // Studio grid lines
  ctx.strokeStyle = "rgba(255,255,255,0.035)";
  ctx.lineWidth = 1;
  const step = 40;
  for (let gx = x; gx < x + w; gx += step) {
    ctx.beginPath();
    ctx.moveTo(gx, y);
    ctx.lineTo(gx, y + h);
    ctx.stroke();
  }
  for (let gy = y; gy < y + h; gy += step) {
    ctx.beginPath();
    ctx.moveTo(x, gy);
    ctx.lineTo(x + w, gy);
    ctx.stroke();
  }

  // Live animated audio spectrum bars synced to project peaks + playhead
  const barCount = Math.min(48, Math.max(16, Math.floor(w / 14)));
  const barAreaW = w * 0.72;
  const startX = x + (w - barAreaW) / 2;
  const centerY = y + h * 0.54;
  const gap = 4;
  const bw = Math.max(3, (barAreaW - gap * (barCount - 1)) / barCount);

  for (let i = 0; i < barCount; i++) {
    const pIdx = peaks.length > 0 ? Math.floor((i / barCount) * peaks.length) : 0;
    const base = peaks[pIdx] ?? 0.25;
    const pulse = 0.55 + 0.45 * Math.sin(timeSec * 4.5 + i * 0.45);
    const bh = Math.max(6, Math.min(h * 0.34, base * pulse * h * 0.36));
    const bx = startX + i * (bw + gap);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.75;
    roundRectPath(ctx, bx, centerY - bh / 2, bw, bh, bw / 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Label in corner
  ctx.fillStyle = "#eceae2";
  ctx.font = "600 15px Outfit, sans-serif";
  ctx.fillText(label, x + 22, y + 32);
}

function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  fx: number,
  fy: number,
  fw: number,
  fh: number,
  ann: { text: string; subtext?: string; x: number; y: number; accentColor: string },
): void {
  const ax = fx + fw * ann.x;
  const ay = fy + fh * ann.y;
  ctx.save();
  ctx.font = "600 16px Outfit, sans-serif";
  const textW = ctx.measureText(ann.text).width;
  ctx.font = "400 12px Outfit, sans-serif";
  const subW = ann.subtext ? ctx.measureText(ann.subtext).width : 0;
  const boxW = Math.max(textW, subW) + 34;
  const boxH = ann.subtext ? 54 : 36;

  ctx.fillStyle = "rgba(13, 15, 19, 0.86)";
  roundRectPath(ctx, ax, ay - boxH / 2, boxW, boxH, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = ann.accentColor;
  roundRectPath(ctx, ax + 10, ay - boxH / 2 + 10, 4, boxH - 20, 2);
  ctx.fill();

  ctx.fillStyle = "#eceae2";
  ctx.font = "600 15px Outfit, sans-serif";
  ctx.fillText(ann.text, ax + 22, ay + (ann.subtext ? -3 : 5));
  if (ann.subtext) {
    ctx.fillStyle = "#9ca3af";
    ctx.font = "400 12px Outfit, sans-serif";
    ctx.fillText(ann.subtext, ax + 22, ay + 15);
  }
  ctx.restore();
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}
