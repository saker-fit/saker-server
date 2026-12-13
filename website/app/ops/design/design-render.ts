import {
  CAPTION_OFFSET_MAX,
  CAPTION_OFFSET_MIN,
  getDeviceBackgroundPreset,
  getDeviceMockupPreset,
  getProductSnippetPreset,
} from "@/app/ops/design/design-config";
import type {
  DeviceBackgroundPreset,
  DeviceMockupPreset,
  DeviceMockupState,
  ProductSnippetPreset,
  ProductSnippetState,
  Rect,
} from "@/app/ops/design/design-types";

type CoveredPlacementInput = {
  imageWidth: number;
  imageHeight: number;
  frameWidth: number;
  frameHeight: number;
  scaleMultiplier: number;
  offsetX: number;
  offsetY: number;
};

type CoveredPlacement = {
  drawX: number;
  drawY: number;
  drawWidth: number;
  drawHeight: number;
  offsetX: number;
  offsetY: number;
  maxOffsetX: number;
  maxOffsetY: number;
};

type CaptionLayout = {
  lines: string[];
  fontSize: number;
  lineHeight: number;
  topInset: number;
  gapAfter: number;
  reservedHeight: number;
};

const CAPTION_FONT_STACK = '"Space Grotesk", "Inter", sans-serif';
const CAPTION_TEXT_DARK = "#0f172a";
const CAPTION_TEXT_LIGHT = "#f8fafc";

function round(value: number) {
  return Number(value.toFixed(3));
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function buildExportFilename(sourceFileName: string, suffix: string) {
  const base = sourceFileName
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const normalizedSuffix = suffix
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return `${base || "saker-asset"}-${normalizedSuffix || "export"}.png`;
}

function getBaseDeviceRect(preset: DeviceMockupPreset): Rect {
  return {
    x: round((preset.outputWidth - preset.deviceWidth) / 2),
    y: round((preset.outputHeight - preset.deviceHeight) / 2),
    width: preset.deviceWidth,
    height: preset.deviceHeight,
  };
}

function estimateLineWidth(text: string, fontSize: number) {
  return text.length * fontSize * 0.56;
}

function normalizeCaptionText(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

function wrapCaptionLines(
  text: string,
  maxWidth: number,
  fontSize: number,
) {
  const words = normalizeCaptionText(text).split(" ").filter(Boolean);
  if (words.length === 0) return [];

  const maxCharsPerLine = Math.max(8, Math.floor(maxWidth / Math.max(1, fontSize * 0.56)));
  const lines: string[] = [];
  let currentLine = words[0];

  for (let index = 1; index < words.length; index += 1) {
    const candidate = `${currentLine} ${words[index]}`;

    if (
      candidate.length <= maxCharsPerLine ||
      estimateLineWidth(candidate, fontSize) <= maxWidth
    ) {
      currentLine = candidate;
      continue;
    }

    lines.push(currentLine);
    currentLine = words[index];
  }

  lines.push(currentLine);

  if (lines.length <= 3) return lines;

  const truncated = lines.slice(0, 2);
  const remainder = lines.slice(2).join(" ").trim();
  const clippedRemainder = remainder.slice(0, Math.max(0, maxCharsPerLine - 1)).trimEnd();
  truncated.push(`${clippedRemainder || remainder}…`);
  return truncated;
}

function getCaptionLayout(
  canvasWidth: number,
  captionText: string,
  captionSize: number,
  captionOffsetY: number,
): CaptionLayout | null {
  const resolvedText = normalizeCaptionText(captionText);
  if (!resolvedText) return null;

  const fontSize = clamp(captionSize, 20, 84);
  const lines = wrapCaptionLines(resolvedText, canvasWidth * 0.82, fontSize);
  if (lines.length === 0) return null;

  const lineHeight = round(fontSize * 1.08);
  const topInset = round(
    Math.max(12, Math.max(24, fontSize * 0.48) + clamp(captionOffsetY, CAPTION_OFFSET_MIN, CAPTION_OFFSET_MAX)),
  );
  const gapAfter = round(Math.max(30, fontSize * 0.72));

  return {
    lines,
    fontSize,
    lineHeight,
    topInset,
    gapAfter,
    reservedHeight: round(topInset + lineHeight * lines.length + gapAfter),
  };
}

function getDeviceScale(preset: DeviceMockupPreset, deviceRect: Rect) {
  return deviceRect.width / preset.deviceWidth;
}

function parseHexColor(hex: string) {
  const normalized = hex.trim().replace("#", "");
  if (normalized.length !== 6) return null;

  const red = Number.parseInt(normalized.slice(0, 2), 16);
  const green = Number.parseInt(normalized.slice(2, 4), 16);
  const blue = Number.parseInt(normalized.slice(4, 6), 16);

  if ([red, green, blue].some((value) => Number.isNaN(value))) {
    return null;
  }

  return { red, green, blue };
}

function getRelativeLuminance(red: number, green: number, blue: number) {
  const channels = [red, green, blue].map((value) => {
    const normalized = value / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });

  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function getDeviceCaptionColor(background: DeviceBackgroundPreset) {
  const sampledColors = background.colors
    .map(parseHexColor)
    .filter((value): value is NonNullable<ReturnType<typeof parseHexColor>> => value !== null);

  if (sampledColors.length === 0) {
    return CAPTION_TEXT_LIGHT;
  }

  const averageLuminance =
    sampledColors.reduce((sum, color) => {
      return sum + getRelativeLuminance(color.red, color.green, color.blue);
    }, 0) / sampledColors.length;

  return averageLuminance > 0.42 ? CAPTION_TEXT_DARK : CAPTION_TEXT_LIGHT;
}

export function getDeviceRect(
  preset: DeviceMockupPreset,
  state?: Pick<DeviceMockupState, "captionText" | "captionSize" | "captionOffsetY">,
): Rect {
  const baseRect = getBaseDeviceRect(preset);
  const captionLayout = state
    ? getCaptionLayout(
        preset.outputWidth,
        state.captionText,
        state.captionSize,
        state.captionOffsetY,
      )
    : null;

  if (!captionLayout) {
    return baseRect;
  }

  const sideMargin = baseRect.x;
  const bottomMargin = preset.outputHeight - (baseRect.y + baseRect.height);
  const reservedTop = baseRect.y + captionLayout.reservedHeight;
  const availableWidth = Math.max(1, preset.outputWidth - sideMargin * 2);
  const availableHeight = Math.max(1, preset.outputHeight - reservedTop - bottomMargin);
  const scale = Math.min(
    1,
    availableWidth / preset.deviceWidth,
    availableHeight / preset.deviceHeight,
  );
  const width = round(preset.deviceWidth * scale);
  const height = round(preset.deviceHeight * scale);

  return {
    x: round(sideMargin + (availableWidth - width) / 2),
    y: round(reservedTop + Math.max(0, (availableHeight - height) / 2)),
    width,
    height,
  };
}

export function getDeviceViewportRect(
  preset: DeviceMockupPreset,
  state: Pick<
    DeviceMockupState,
    "captionText" | "captionSize" | "captionOffsetY" | "showBorder" | "showTopBar"
  >,
): Rect {
  const device = getDeviceRect(preset, state);
  const deviceScale = getDeviceScale(preset, device);
  const chromeInset = state.showBorder
    ? (preset.borderWidth + preset.innerInset) * deviceScale
    : Math.max(10 * deviceScale, preset.innerInset * 0.6 * deviceScale);
  const topInset = chromeInset + (state.showTopBar ? preset.topBarHeight * deviceScale : 0);

  return {
    x: round(device.x + chromeInset),
    y: round(device.y + topInset),
    width: round(device.width - chromeInset * 2),
    height: round(device.height - chromeInset - topInset),
  };
}

export function getSnippetContentRect(
  preset: ProductSnippetPreset,
  state: Pick<ProductSnippetState, "padding" | "captionText" | "captionSize" | "captionOffsetY">,
): Rect {
  const padding = clamp(state.padding, 0, preset.maxPadding);
  const captionLayout = getCaptionLayout(
    preset.outputWidth,
    state.captionText,
    state.captionSize,
    state.captionOffsetY,
  );
  const availableX = padding;
  const availableY = padding + (captionLayout?.reservedHeight ?? 0);
  const availableWidth = Math.max(1, preset.outputWidth - padding * 2);
  const availableHeight = Math.max(1, preset.outputHeight - availableY - padding);
  const aspectRatio = preset.aspectWidth / preset.aspectHeight;

  let width = availableWidth;
  let height = width / aspectRatio;

  if (height > availableHeight) {
    height = availableHeight;
    width = height * aspectRatio;
  }

  return {
    x: round(availableX + (availableWidth - width) / 2),
    y: round(availableY + Math.max(0, (availableHeight - height) / 2)),
    width: round(Math.max(1, width)),
    height: round(Math.max(1, height)),
  };
}

export function resolveCoveredPlacement(input: CoveredPlacementInput): CoveredPlacement {
  const baseScale = Math.max(
    input.frameWidth / input.imageWidth,
    input.frameHeight / input.imageHeight,
  );
  const resolvedScale = baseScale * Math.max(1, input.scaleMultiplier);
  const drawWidth = input.imageWidth * resolvedScale;
  const drawHeight = input.imageHeight * resolvedScale;
  const maxOffsetX = Math.max(0, (drawWidth - input.frameWidth) / 2);
  const maxOffsetY = Math.max(0, (drawHeight - input.frameHeight) / 2);
  const offsetX = clamp(input.offsetX, -maxOffsetX, maxOffsetX);
  const offsetY = clamp(input.offsetY, -maxOffsetY, maxOffsetY);

  return {
    drawX: round((input.frameWidth - drawWidth) / 2 + offsetX),
    drawY: round((input.frameHeight - drawHeight) / 2 + offsetY),
    drawWidth: round(drawWidth),
    drawHeight: round(drawHeight),
    offsetX: round(offsetX),
    offsetY: round(offsetY),
    maxOffsetX: round(maxOffsetX),
    maxOffsetY: round(maxOffsetY),
  };
}

export function clampOffsetsToViewport(
  imageWidth: number,
  imageHeight: number,
  frameWidth: number,
  frameHeight: number,
  scaleMultiplier: number,
  offsetX: number,
  offsetY: number,
) {
  const placement = resolveCoveredPlacement({
    imageWidth,
    imageHeight,
    frameWidth,
    frameHeight,
    scaleMultiplier,
    offsetX,
    offsetY,
  });

  return {
    offsetX: placement.offsetX,
    offsetY: placement.offsetY,
  };
}

function beginRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  radius: number,
) {
  const resolvedRadius = clamp(radius, 0, Math.min(rect.width / 2, rect.height / 2));

  ctx.beginPath();
  ctx.moveTo(rect.x + resolvedRadius, rect.y);
  ctx.lineTo(rect.x + rect.width - resolvedRadius, rect.y);
  ctx.quadraticCurveTo(rect.x + rect.width, rect.y, rect.x + rect.width, rect.y + resolvedRadius);
  ctx.lineTo(rect.x + rect.width, rect.y + rect.height - resolvedRadius);
  ctx.quadraticCurveTo(
    rect.x + rect.width,
    rect.y + rect.height,
    rect.x + rect.width - resolvedRadius,
    rect.y + rect.height,
  );
  ctx.lineTo(rect.x + resolvedRadius, rect.y + rect.height);
  ctx.quadraticCurveTo(rect.x, rect.y + rect.height, rect.x, rect.y + rect.height - resolvedRadius);
  ctx.lineTo(rect.x, rect.y + resolvedRadius);
  ctx.quadraticCurveTo(rect.x, rect.y, rect.x + resolvedRadius, rect.y);
  ctx.closePath();
}

function fillRoundedRect(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  radius: number,
  fillStyle: string,
) {
  beginRoundedRectPath(ctx, rect, radius);
  ctx.fillStyle = fillStyle;
  ctx.fill();
}

function strokeRoundedRect(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  radius: number,
  strokeStyle: string,
  lineWidth: number,
) {
  beginRoundedRectPath(ctx, rect, radius);
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

function clipRoundedRect(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  radius: number,
) {
  beginRoundedRectPath(ctx, rect, radius);
  ctx.clip();
}

function paintDeviceBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  background: DeviceBackgroundPreset,
) {
  if (background.kind === "solid") {
    ctx.fillStyle = background.colors[0];
    ctx.fillRect(0, 0, width, height);
    return;
  }

  if (background.kind === "grid") {
    ctx.fillStyle = background.colors[0];
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = background.colors[1] ?? "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;

    for (let x = 0; x <= width; x += 44) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    for (let y = 0; y <= height; y += 44) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    return;
  }

  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, background.colors[0]);
  gradient.addColorStop(1, background.colors[1] ?? background.colors[0]);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
}

function paintSnippetStageBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
) {
  ctx.fillStyle = "#0b1120";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
  ctx.lineWidth = 1;

  for (let x = 0; x <= width; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  for (let y = 0; y <= height; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
}

function paintImageIntoRect(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  targetRect: Rect,
  scaleMultiplier: number,
  offsetX: number,
  offsetY: number,
) {
  const placement = resolveCoveredPlacement({
    imageWidth,
    imageHeight,
    frameWidth: targetRect.width,
    frameHeight: targetRect.height,
    scaleMultiplier,
    offsetX,
    offsetY,
  });

  ctx.drawImage(
    image,
    targetRect.x + placement.drawX,
    targetRect.y + placement.drawY,
    placement.drawWidth,
    placement.drawHeight,
  );
}

function paintCaption(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  captionLayout: CaptionLayout | null,
  textColor: string,
) {
  if (!captionLayout) return;

  ctx.fillStyle = textColor;
  ctx.font = `700 ${captionLayout.fontSize}px ${CAPTION_FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  captionLayout.lines.forEach((line, index) => {
    const lineY =
      captionLayout.topInset + captionLayout.lineHeight * index + captionLayout.lineHeight / 2;
    ctx.fillText(line, canvasWidth / 2, lineY);
  });
}

export function renderDeviceMockupCanvas(
  canvas: HTMLCanvasElement,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  state: DeviceMockupState,
) {
  const preset = getDeviceMockupPreset(state.presetId);
  const background = getDeviceBackgroundPreset(state.backgroundId);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  canvas.width = preset.outputWidth;
  canvas.height = preset.outputHeight;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  paintDeviceBackground(ctx, canvas.width, canvas.height, background);

  const captionLayout = getCaptionLayout(
    canvas.width,
    state.captionText,
    state.captionSize,
    state.captionOffsetY,
  );
  const deviceRect = getDeviceRect(preset, state);
  const deviceScale = getDeviceScale(preset, deviceRect);
  const viewport = getDeviceViewportRect(preset, state);
  const deviceRadius = round(preset.deviceRadius * deviceScale);
  const viewportRadius = Math.max(18 * deviceScale, deviceRadius - (viewport.x - deviceRect.x));
  const shadowBlur = round(Math.max(28, preset.outerShadowBlur * Math.max(deviceScale, 0.72)));

  ctx.save();
  ctx.shadowBlur = shadowBlur;
  ctx.shadowColor = preset.outerShadowColor;
  ctx.shadowOffsetY = Math.round(shadowBlur * 0.25);
  fillRoundedRect(
    ctx,
    deviceRect,
    deviceRadius,
    state.showBorder ? "#111827" : "rgba(15, 23, 42, 0.18)",
  );
  ctx.restore();

  if (state.showBorder) {
    fillRoundedRect(ctx, deviceRect, deviceRadius, "#0f172a");
    strokeRoundedRect(ctx, deviceRect, deviceRadius, "rgba(255,255,255,0.12)", Math.max(1, 2 * deviceScale));
  }

  ctx.save();
  clipRoundedRect(ctx, viewport, viewportRadius);
  paintImageIntoRect(
    ctx,
    image,
    imageWidth,
    imageHeight,
    viewport,
    state.scale,
    state.offsetX,
    state.offsetY,
  );
  ctx.restore();

  strokeRoundedRect(
    ctx,
    viewport,
    viewportRadius,
    state.showBorder ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.18)",
    Math.max(1, (state.showBorder ? 2 : 3) * deviceScale),
  );

  if (state.showTopBar) {
    const pillWidth = round(Math.min(184 * deviceScale, viewport.width * 0.34));
    const pillHeight = round(Math.max(18, 30 * deviceScale));
    const pillRect: Rect = {
      x: round(deviceRect.x + deviceRect.width / 2 - pillWidth / 2),
      y: round(deviceRect.y + preset.borderWidth * deviceScale + 24 * deviceScale),
      width: pillWidth,
      height: pillHeight,
    };

    fillRoundedRect(ctx, pillRect, pillHeight / 2, "rgba(2, 6, 23, 0.92)");

    ctx.fillStyle = "rgba(255,255,255,0.68)";
    ctx.beginPath();
    ctx.arc(
      deviceRect.x + deviceRect.width - 102 * deviceScale,
      pillRect.y + pillHeight / 2,
      Math.max(2, 5 * deviceScale),
      0,
      Math.PI * 2,
    );
    ctx.fill();

    ctx.fillStyle = "rgba(255,255,255,0.4)";
    ctx.fillRect(
      deviceRect.x + 82 * deviceScale,
      pillRect.y + pillHeight / 2 - 2 * deviceScale,
      44 * deviceScale,
      Math.max(2, 4 * deviceScale),
    );
  }

  paintCaption(ctx, canvas.width, captionLayout, getDeviceCaptionColor(background));
}

export function renderProductSnippetCanvas(
  canvas: HTMLCanvasElement,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  state: ProductSnippetState,
) {
  const preset = getProductSnippetPreset(state.presetId);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  canvas.width = preset.outputWidth;
  canvas.height = preset.outputHeight;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const captionLayout = getCaptionLayout(
    canvas.width,
    state.captionText,
    state.captionSize,
    state.captionOffsetY,
  );
  const contentRect = getSnippetContentRect(preset, state);
  const radius = clamp(state.cornerRadius, 0, Math.min(contentRect.width, contentRect.height) / 2);

  if (state.shadow) {
    ctx.save();
    ctx.shadowBlur = 40;
    ctx.shadowColor = "rgba(15, 23, 42, 0.28)";
    ctx.shadowOffsetY = 18;
    fillRoundedRect(ctx, contentRect, radius, "rgba(15, 23, 42, 0.18)");
    ctx.restore();
  }

  ctx.save();
  clipRoundedRect(ctx, contentRect, radius);
  paintImageIntoRect(
    ctx,
    image,
    imageWidth,
    imageHeight,
    contentRect,
    state.scale,
    state.offsetX,
    state.offsetY,
  );
  ctx.restore();

  strokeRoundedRect(ctx, contentRect, radius, "rgba(255,255,255,0.12)", 2);
  paintCaption(ctx, canvas.width, captionLayout, CAPTION_TEXT_LIGHT);
}

export function renderSnippetStageCanvas(
  canvas: HTMLCanvasElement,
  image: CanvasImageSource,
  imageWidth: number,
  imageHeight: number,
  state: ProductSnippetState,
) {
  const preset = getProductSnippetPreset(state.presetId);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  canvas.width = preset.outputWidth;
  canvas.height = preset.outputHeight;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  paintSnippetStageBackground(ctx, canvas.width, canvas.height);

  const captionLayout = getCaptionLayout(
    canvas.width,
    state.captionText,
    state.captionSize,
    state.captionOffsetY,
  );
  const contentRect = getSnippetContentRect(preset, state);
  const radius = clamp(state.cornerRadius, 0, Math.min(contentRect.width, contentRect.height) / 2);

  fillRoundedRect(ctx, contentRect, radius, "rgba(15, 23, 42, 0.32)");

  ctx.save();
  clipRoundedRect(ctx, contentRect, radius);
  paintImageIntoRect(
    ctx,
    image,
    imageWidth,
    imageHeight,
    contentRect,
    state.scale,
    state.offsetX,
    state.offsetY,
  );
  ctx.restore();

  strokeRoundedRect(ctx, contentRect, radius, "rgba(255,255,255,0.4)", 4);
  paintCaption(ctx, canvas.width, captionLayout, CAPTION_TEXT_LIGHT);
}

export function exportCanvasToBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("PNG export failed."));
        return;
      }

      resolve(blob);
    }, "image/png");
  });
}
