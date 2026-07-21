/**
 * Deterministic Canvas 2D renderer for the Living Transcript visual language.
 *
 * The same inputs always produce the same frame. That makes this module safe to
 * share between a realtime browser preview and a frame-by-frame video export.
 */

export type VisualStyle = "aura" | "editorial" | "quote";

export interface AudioFeatures {
  /** Root-mean-square signal level from the live analyser, normalized to 0..1. */
  rms: number;
  /** Low, middle, and high frequency bands, normalized to 0..1. */
  low: number;
  mid: number;
  high: number;
  /** Short transient / syllable attack strength, normalized to 0..1. */
  onset: number;
  /** Overall signal energy, normalized to 0..1. */
  amplitude?: number;
  /** Aliases accepted for audio pipelines that use different terminology. */
  energy?: number;
  volume?: number;
  /** Low-frequency energy, normalized to 0..1. */
  bass?: number;
  /** High-frequency energy, normalized to 0..1. */
  treble?: number;
  /** Time-domain values. Both -1..1 and Web Audio's 0..255 format work. */
  waveform?: ArrayLike<number>;
  /** Optional frequency-domain values, normalized to 0..1 or 0..255. */
  spectrum?: ArrayLike<number>;
  isSilent?: boolean;
}

export interface RenderFrameOptions {
  width: number;
  height: number;
  /** Current composition time in seconds. */
  time: number;
  duration?: number;
  /** Explicit 0..1 playhead position. Takes precedence over time / duration. */
  progress?: number;
  features?: AudioFeatures;
  style?: VisualStyle;
  /** Canonical phrase field plus convenient aliases for different callers. */
  phrase?: string;
  currentPhrase?: string;
  caption?: string;
  transcript?: string;
  /**
   * Manual caption emphasis. `undefined` keeps automatic emphasis, while
   * `null` or a blank string explicitly disables it. A non-blank value may be
   * either one word or a contiguous phrase; surrounding punctuation is ignored.
   */
  emphasizedWord?: string | null;
  speaker?: string;
  title?: string;
  accent?: string;
  accentColor?: string;
  /** 0 is nearly still, 1 is the default, and values up to 2 are supported. */
  intensity?: number;
  motionIntensity?: number;
  /** Changes the deterministic organic variation without introducing randomness. */
  seed?: number;
}

interface NormalizedFeatures {
  amplitude: number;
  bass: number;
  mid: number;
  treble: number;
  onset: number;
  waveform?: ArrayLike<number>;
  spectrum?: ArrayLike<number>;
}

interface Palette {
  background: string;
  backgroundEnd: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  accentTwo: string;
  inkOnAccent: string;
}

interface CaptionWord {
  text: string;
  width: number;
  emphasized: boolean;
}

interface CaptionLine {
  words: CaptionWord[];
  width: number;
}

const FONT_STACK =
  'Inter, "SF Pro Display", "Segoe UI", Helvetica, Arial, sans-serif';

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "but",
  "by",
  "for",
  "from",
  "had",
  "has",
  "have",
  "he",
  "her",
  "his",
  "i",
  "if",
  "in",
  "is",
  "it",
  "its",
  "me",
  "my",
  "of",
  "on",
  "or",
  "our",
  "she",
  "so",
  "that",
  "the",
  "their",
  "they",
  "this",
  "to",
  "was",
  "we",
  "were",
  "with",
  "you",
  "your",
]);

const clamp = (value: number, min = 0, max = 1) =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));

const lerp = (from: number, to: number, amount: number) =>
  from + (to - from) * amount;

const fract = (value: number) => value - Math.floor(value);

const deterministicNoise = (value: number, seed: number) =>
  fract(Math.sin(value * 12.9898 + seed * 78.233) * 43758.5453123) * 2 - 1;

const normalizeBand = (value: number | undefined, fallback: number) => {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return clamp(value > 1 ? value / 255 : value);
};

function normalizeFeatures(features: AudioFeatures | undefined): NormalizedFeatures {
  const amplitude = features?.isSilent
    ? 0
    : normalizeBand(
        features?.rms ?? features?.amplitude ?? features?.energy ?? features?.volume,
        0.18,
      );

  return {
    amplitude,
    bass: normalizeBand(features?.bass ?? features?.low, amplitude * 0.92),
    mid: normalizeBand(features?.mid, amplitude * 0.76),
    treble: normalizeBand(
      features?.treble ?? features?.high,
      amplitude * 0.58,
    ),
    onset: normalizeBand(features?.onset, 0),
    waveform: features?.waveform,
    spectrum: features?.spectrum,
  };
}

function paletteFor(style: VisualStyle, customAccent?: string): Palette {
  if (style === "editorial") {
    return {
      background: "#11100E",
      backgroundEnd: "#24201B",
      surface: "#332E27",
      text: "#F4EFE6",
      muted: "#A9A096",
      accent: customAccent || "#EFA764",
      accentTwo: "#D6CF8C",
      inkOnAccent: "#17120D",
    };
  }

  if (style === "quote") {
    return {
      background: "#120A11",
      backgroundEnd: "#321322",
      surface: "#482234",
      text: "#FFF9EF",
      muted: "#C6ABB8",
      accent: customAccent || "#FFB45E",
      accentTwo: "#FF668E",
      inkOnAccent: "#1B0D12",
    };
  }

  return {
    background: "#060B14",
    backgroundEnd: "#17142B",
    surface: "#242A42",
    text: "#F8F7FF",
    muted: "#A9B1C8",
    accent: customAccent || "#A78BFA",
    accentTwo: "#5FE3CF",
    inkOnAccent: "#0C0B14",
  };
}

function rgba(color: string, alpha: number): string {
  const hex = color.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    const red = Number.parseInt(hex[0] + hex[0], 16);
    const green = Number.parseInt(hex[1] + hex[1], 16);
    const blue = Number.parseInt(hex[2] + hex[2], 16);
    return `rgba(${red}, ${green}, ${blue}, ${clamp(alpha)})`;
  }
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    const red = Number.parseInt(hex.slice(0, 2), 16);
    const green = Number.parseInt(hex.slice(2, 4), 16);
    const blue = Number.parseInt(hex.slice(4, 6), 16);
    return `rgba(${red}, ${green}, ${blue}, ${clamp(alpha)})`;
  }
  return color;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const safeRadius = Math.min(Math.max(radius, 0), width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + safeRadius, y);
  ctx.lineTo(x + width - safeRadius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + safeRadius);
  ctx.lineTo(x + width, y + height - safeRadius);
  ctx.quadraticCurveTo(
    x + width,
    y + height,
    x + width - safeRadius,
    y + height,
  );
  ctx.lineTo(x + safeRadius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - safeRadius);
  ctx.lineTo(x, y + safeRadius);
  ctx.quadraticCurveTo(x, y, x + safeRadius, y);
  ctx.closePath();
}

function normalizedSample(values: ArrayLike<number>, index: number): number {
  if (!values.length) return 0;
  const value = Number(values[Math.min(values.length - 1, Math.max(0, index))]);
  if (!Number.isFinite(value)) return 0;
  if (value >= 0 && value > 1) return clamp((value - 128) / 128, -1, 1);
  return clamp(value, -1, 1);
}

function waveformAt(
  features: NormalizedFeatures,
  position: number,
  time: number,
  seed: number,
): number {
  const waveform = features.waveform;
  if (waveform?.length) {
    const offset = clamp(position) * (waveform.length - 1);
    const lower = Math.floor(offset);
    const upper = Math.min(waveform.length - 1, lower + 1);
    return lerp(
      normalizedSample(waveform, lower),
      normalizedSample(waveform, upper),
      offset - lower,
    );
  }

  const phase = position * Math.PI * 2;
  const low = Math.sin(phase * 2 + time * 1.35 + seed) * features.bass;
  const mid = Math.sin(phase * 5 - time * 2.1 + seed * 0.7) * features.mid;
  const high =
    Math.sin(phase * 11 + time * 3.2 + seed * 1.7) * features.treble;
  return clamp((low * 0.52 + mid * 0.3 + high * 0.18) * 1.35, -1, 1);
}

function spectrumAt(
  features: NormalizedFeatures,
  position: number,
  time: number,
  seed: number,
): number {
  const spectrum = features.spectrum;
  if (spectrum?.length) {
    const index = Math.floor(clamp(position) * (spectrum.length - 1));
    const value = Number(spectrum[index]);
    if (Number.isFinite(value)) return clamp(value > 1 ? value / 255 : value);
  }

  const slopedEnergy = lerp(features.bass, features.treble, position);
  const formant = 0.7 + Math.sin(position * 21 + time * 1.4 + seed) * 0.3;
  return clamp(slopedEnergy * formant + features.mid * 0.14);
}

function drawBaseBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  style: VisualStyle,
  palette: Palette,
  seed: number,
) {
  const background = ctx.createLinearGradient(0, 0, width, height);
  background.addColorStop(0, palette.background);
  background.addColorStop(1, palette.backgroundEnd);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);

  const size = Math.min(width, height);
  const glowX = width * (0.72 + Math.sin(time * 0.09 + seed) * 0.035);
  const glowY = height * (0.2 + Math.cos(time * 0.07 + seed) * 0.025);
  const glow = ctx.createRadialGradient(
    glowX,
    glowY,
    0,
    glowX,
    glowY,
    size * 0.68,
  );
  glow.addColorStop(0, rgba(palette.accent, style === "quote" ? 0.18 : 0.12));
  glow.addColorStop(0.45, rgba(palette.accentTwo, 0.055));
  glow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  const vignette = ctx.createRadialGradient(
    width / 2,
    height * 0.45,
    size * 0.2,
    width / 2,
    height * 0.48,
    Math.max(width, height) * 0.78,
  );
  vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
  vignette.addColorStop(1, "rgba(0, 0, 0, 0.34)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);
}

function drawAuraBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  palette: Palette,
  seed: number,
) {
  const unit = Math.min(width, height);
  const spacing = Math.max(34, unit * 0.075);

  ctx.save();
  ctx.translate(-height * 0.08, 0);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.026)";
  ctx.lineWidth = 1;
  for (
    let x = ((time * 1.25) % spacing) - spacing;
    x <= width + height * 0.28;
    x += spacing
  ) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x - height * 0.2, height);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.globalCompositeOperation = "screen";
  const glow = ctx.createRadialGradient(
    width * 0.22,
    height * 0.48,
    0,
    width * 0.22,
    height * 0.48,
    unit * 0.7,
  );
  glow.addColorStop(0, rgba(palette.accentTwo, 0.105));
  glow.addColorStop(0.42, rgba(palette.accent, 0.035));
  glow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  const starCount = width > height ? 42 : 32;
  for (let index = 0; index < starCount; index += 1) {
    const x = fract(
      deterministicNoise(index * 0.91 + 4.1, seed) * 2.17 + index * 0.618,
    );
    const y = fract(
      deterministicNoise(index * 1.37 + 7.8, seed + 2.4) * 1.73 + index * 0.381,
    );
    const shimmer =
      0.5 + 0.5 * Math.sin(time * 0.42 + index * 1.73 + seed * 0.3);
    const size = Math.max(1, unit * (0.0012 + shimmer * 0.0011));
    ctx.fillStyle = rgba(
      index % 4 === 0 ? palette.accentTwo : palette.text,
      0.045 + shimmer * 0.13,
    );
    ctx.fillRect(x * width, (0.13 + y * 0.48) * height, size, size);
  }
  ctx.restore();
}

function drawEditorialBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  palette: Palette,
) {
  const unit = Math.min(width, height);
  const margin = Math.max(22, unit * 0.06);

  ctx.save();
  ctx.strokeStyle = "rgba(244, 239, 230, 0.055)";
  ctx.lineWidth = 1;
  const columns = width > height ? 12 : 6;
  const columnWidth = (width - margin * 2) / columns;
  for (let index = 0; index <= columns; index += 1) {
    const x = margin + index * columnWidth;
    ctx.beginPath();
    ctx.moveTo(x, margin);
    ctx.lineTo(x, height - margin);
    ctx.stroke();
  }

  ctx.fillStyle = palette.accent;
  ctx.fillRect(margin, margin, Math.max(2, unit * 0.004), height * 0.09);
  ctx.fillStyle = rgba(palette.accent, 0.08);
  ctx.fillRect(0, height * 0.405, width, height * 0.14);
  ctx.restore();
}

function drawQuoteBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  palette: Palette,
) {
  const unit = Math.min(width, height);

  ctx.save();
  ctx.translate(width * 0.5, height * 0.34);
  ctx.rotate(-0.14 + Math.sin(time * 0.1) * 0.012);
  const plateWidth = width * 1.08;
  const plateHeight = unit * 0.19;
  const plate = ctx.createLinearGradient(-plateWidth / 2, 0, plateWidth / 2, 0);
  plate.addColorStop(0, "rgba(0, 0, 0, 0)");
  plate.addColorStop(0.24, rgba(palette.accentTwo, 0.035));
  plate.addColorStop(0.7, rgba(palette.accent, 0.105));
  plate.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = plate;
  ctx.fillRect(-plateWidth / 2, -plateHeight / 2, plateWidth, plateHeight);
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = rgba(palette.text, 0.055);
  ctx.lineWidth = Math.max(1, unit * 0.0015);
  const railGap = Math.max(30, unit * 0.075);
  for (let offset = -height; offset < width + height; offset += railGap) {
    ctx.beginPath();
    ctx.moveTo(offset + time * 0.8, 0);
    ctx.lineTo(offset - height * 0.28 + time * 0.8, height);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.fillStyle = rgba(palette.text, 0.035);
  ctx.font = `800 ${unit * 0.38}px Georgia, serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("“", width * 0.035, height * 0.14);

  ctx.strokeStyle = rgba(palette.accent, 0.48);
  ctx.lineWidth = Math.max(2, unit * 0.004);
  const corner = unit * 0.055;
  const right = width - Math.max(22, width * 0.06);
  const top = Math.max(22, height * 0.075);
  ctx.beginPath();
  ctx.moveTo(right - corner, top);
  ctx.lineTo(right, top);
  ctx.lineTo(right, top + corner);
  ctx.stroke();
  ctx.restore();
}

function auraRibbonY(
  position: number,
  layer: number,
  unit: number,
  time: number,
  features: NormalizedFeatures,
  seed: number,
  motion: number,
) {
  const phase = layer * 0.72 + seed * 0.37;
  const edge = Math.pow(Math.sin(position * Math.PI), 0.72);
  const sampledWave = waveformAt(
    features,
    fract(position + layer * 0.027),
    time,
    seed + layer * 0.51,
  );
  const slowFlow =
    Math.sin(position * Math.PI * (2.1 + layer * 0.13) + time * 0.28 * motion + phase) *
    unit *
    (0.017 + features.bass * 0.026);
  const detail =
    Math.sin(position * Math.PI * 6.5 - time * 0.22 * motion + phase * 1.8) *
    unit *
    (0.004 + features.mid * 0.011);
  const voice =
    sampledWave *
    edge *
    unit *
    (0.018 + features.amplitude * 0.105) *
    motion;
  return slowFlow + detail + voice;
}

function traceAuraRibbon(
  ctx: CanvasRenderingContext2D,
  startX: number,
  endX: number,
  centerY: number,
  thickness: number,
  layer: number,
  unit: number,
  time: number,
  features: NormalizedFeatures,
  seed: number,
  motion: number,
) {
  const points = 128;
  ctx.beginPath();
  for (let index = 0; index <= points; index += 1) {
    const position = index / points;
    const edge = Math.pow(Math.sin(position * Math.PI), 0.62);
    const energy = spectrumAt(
      features,
      fract(position + layer * 0.044),
      time,
      seed,
    );
    const halfWidth = thickness * edge * (0.58 + energy * 0.62);
    const x = lerp(startX, endX, position);
    const y =
      centerY +
      auraRibbonY(position, layer, unit, time, features, seed, motion) -
      halfWidth;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (let index = points; index >= 0; index -= 1) {
    const position = index / points;
    const edge = Math.pow(Math.sin(position * Math.PI), 0.62);
    const energy = spectrumAt(
      features,
      fract(position + layer * 0.044),
      time,
      seed,
    );
    const halfWidth = thickness * edge * (0.58 + energy * 0.62);
    const x = lerp(startX, endX, position);
    const y =
      centerY +
      auraRibbonY(position, layer, unit, time, features, seed, motion) +
      halfWidth;
    ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawAuraRibbons(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  features: NormalizedFeatures,
  palette: Palette,
  seed: number,
  motion: number,
) {
  const unit = Math.min(width, height);
  const portrait = height > width * 1.18;
  const startX = width * (portrait ? 0.025 : 0.045);
  const endX = width * (portrait ? 0.975 : 0.955);
  const centerY = height * (portrait ? 0.37 : 0.4);
  const layerCount = 7;

  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let layer = layerCount - 1; layer >= 0; layer -= 1) {
    const centeredLayer = layer - (layerCount - 1) / 2;
    const layerY =
      centerY +
      centeredLayer * unit * 0.021 +
      Math.sin(time * 0.16 * motion + layer + seed) * unit * 0.006;
    const thickness =
      unit *
      (0.009 + features.bass * 0.012 + features.onset * 0.008) *
      (1 + Math.abs(centeredLayer) * 0.06);
    traceAuraRibbon(
      ctx,
      startX,
      endX,
      layerY,
      thickness,
      layer,
      unit,
      time,
      features,
      seed,
      motion,
    );
    const layerGradient = ctx.createLinearGradient(startX, 0, endX, 0);
    layerGradient.addColorStop(0, "rgba(0, 0, 0, 0)");
    layerGradient.addColorStop(
      0.19,
      rgba(layer % 2 ? palette.accentTwo : palette.accent, 0.065),
    );
    layerGradient.addColorStop(
      0.5,
      rgba(
        layer % 2 ? palette.accent : palette.accentTwo,
        0.11 + features.amplitude * 0.16,
      ),
    );
    layerGradient.addColorStop(
      0.82,
      rgba(layer % 2 ? palette.accentTwo : palette.accent, 0.05),
    );
    layerGradient.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = layerGradient;
    ctx.shadowColor = rgba(
      layer % 2 ? palette.accentTwo : palette.accent,
      0.16 + features.amplitude * 0.12,
    );
    ctx.shadowBlur = unit * (0.018 + features.amplitude * 0.025);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(0.75, unit * (0.0011 + (layer % 3) * 0.00035));
    ctx.strokeStyle = rgba(
      layer % 2 ? palette.accentTwo : palette.accent,
      0.11 + features.treble * 0.18,
    );
    ctx.stroke();
  }

  const filament = ctx.createLinearGradient(startX, 0, endX, 0);
  filament.addColorStop(0, "rgba(0, 0, 0, 0)");
  filament.addColorStop(0.28, rgba(palette.accent, 0.7));
  filament.addColorStop(0.58, rgba(palette.text, 0.82));
  filament.addColorStop(0.82, rgba(palette.accentTwo, 0.54));
  filament.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.strokeStyle = filament;
  ctx.lineWidth = Math.max(1.25, unit * 0.0026);
  ctx.shadowColor = rgba(palette.accentTwo, 0.42);
  ctx.shadowBlur = unit * (0.012 + features.amplitude * 0.02);
  ctx.beginPath();
  const filamentPoints = 144;
  for (let index = 0; index <= filamentPoints; index += 1) {
    const position = index / filamentPoints;
    const x = lerp(startX, endX, position);
    const y =
      centerY +
      auraRibbonY(position, 3, unit, time, features, seed + 1.7, motion) * 0.84;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.shadowBlur = 0;
  const glintCount = width > height ? 18 : 13;
  for (let index = 0; index < glintCount; index += 1) {
    const position = fract(index * 0.618 + seed * 0.071 + time * 0.008 * motion);
    const x = lerp(startX, endX, position);
    const layer = index % layerCount;
    const y =
      centerY +
      (layer - 3) * unit * 0.021 +
      auraRibbonY(position, layer, unit, time, features, seed, motion);
    const size = unit * (0.002 + features.treble * 0.005 + (index % 3) * 0.0008);
    ctx.fillStyle = rgba(
      index % 3 === 0 ? palette.text : palette.accentTwo,
      0.12 + features.treble * 0.5,
    );
    ctx.beginPath();
    ctx.moveTo(x, y - size * 1.8);
    ctx.lineTo(x + size, y);
    ctx.lineTo(x, y + size * 1.8);
    ctx.lineTo(x - size, y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawEditorialWaveform(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  features: NormalizedFeatures,
  palette: Palette,
  seed: number,
  motion: number,
) {
  const unit = Math.min(width, height);
  const startX = width * 0.08;
  const endX = width * 0.92;
  const centerY = height * (height > width * 1.18 ? 0.43 : 0.48);
  const waveHeight =
    unit * (0.035 + features.amplitude * 0.105 + features.onset * 0.045) * motion;

  ctx.save();
  ctx.strokeStyle = "rgba(244, 239, 230, 0.13)";
  ctx.lineWidth = Math.max(1, unit * 0.0015);
  ctx.beginPath();
  ctx.moveTo(startX, centerY);
  ctx.lineTo(endX, centerY);
  ctx.stroke();

  const lineGradient = ctx.createLinearGradient(startX, 0, endX, 0);
  lineGradient.addColorStop(0, rgba(palette.accent, 0.12));
  lineGradient.addColorStop(0.24, palette.accent);
  lineGradient.addColorStop(0.74, palette.accentTwo);
  lineGradient.addColorStop(1, rgba(palette.accentTwo, 0.12));
  ctx.strokeStyle = lineGradient;
  ctx.lineWidth = Math.max(2, unit * 0.004);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.shadowColor = rgba(palette.accent, 0.36);
  ctx.shadowBlur = unit * 0.018;
  ctx.beginPath();
  const points = 144;
  for (let index = 0; index <= points; index += 1) {
    const position = index / points;
    const edgeFade = Math.sin(Math.PI * position);
    const x = lerp(startX, endX, position);
    const sample = waveformAt(features, position, time, seed);
    const y = centerY + sample * waveHeight * edgeFade;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.shadowBlur = 0;
  const barCount = width > height ? 52 : 34;
  const gap = (endX - startX) / (barCount - 1);
  for (let index = 0; index < barCount; index += 1) {
    const position = index / (barCount - 1);
    const energy = spectrumAt(features, position, time, seed);
    const barHeight = unit * (0.008 + energy * 0.036) * motion;
    const x = startX + index * gap;
    ctx.strokeStyle = rgba(
      position < 0.55 ? palette.accent : palette.accentTwo,
      0.25 + energy * 0.4,
    );
    ctx.lineWidth = Math.max(1, unit * 0.002);
    ctx.beginPath();
    ctx.moveTo(x, centerY - barHeight - unit * 0.016);
    ctx.lineTo(x, centerY - unit * 0.014);
    ctx.stroke();
  }
  ctx.restore();
}

function traceKineticBlade(
  ctx: CanvasRenderingContext2D,
  x: number,
  centerY: number,
  width: number,
  top: number,
  bottom: number,
  slant: number,
) {
  ctx.beginPath();
  ctx.moveTo(x, centerY - top);
  ctx.lineTo(x + width, centerY - top - slant);
  ctx.lineTo(x + width, centerY + bottom - slant);
  ctx.lineTo(x, centerY + bottom);
  ctx.closePath();
}

function drawKineticQuote(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  features: NormalizedFeatures,
  palette: Palette,
  seed: number,
  motion: number,
) {
  const unit = Math.min(width, height);
  const portrait = height > width * 1.18;
  const startX = width * (portrait ? 0.075 : 0.1);
  const endX = width * (portrait ? 0.925 : 0.9);
  const centerY = height * (portrait ? 0.35 : 0.37);
  const bladeCount = portrait ? 23 : 31;
  const step = (endX - startX) / bladeCount;
  const bladeWidth = Math.max(2, step * 0.46);
  const slant = unit * 0.014;

  ctx.save();
  ctx.globalCompositeOperation = "screen";

  for (let echo = 2; echo >= 0; echo -= 1) {
    const echoOffset = echo * unit * 0.016;
    ctx.beginPath();
    ctx.moveTo(startX - echoOffset, centerY + unit * (0.085 + echo * 0.012));
    ctx.lineTo(startX + unit * 0.11, centerY - unit * (0.105 + echo * 0.018));
    ctx.lineTo(endX + echoOffset, centerY - unit * (0.085 + echo * 0.012));
    ctx.lineTo(endX - unit * 0.11, centerY + unit * (0.105 + echo * 0.018));
    ctx.closePath();
    ctx.strokeStyle = rgba(
      echo % 2 ? palette.accentTwo : palette.accent,
      0.045 + (2 - echo) * 0.025,
    );
    ctx.lineWidth = Math.max(1, unit * 0.0015);
    ctx.stroke();
  }

  const sweepPosition = fract(time * 0.075 * motion + seed * 0.11);
  for (let index = 0; index < bladeCount; index += 1) {
    const position = (index + 0.5) / bladeCount;
    const spectrum = spectrumAt(features, position, time, seed + 0.7);
    const waveform = waveformAt(features, position, time, seed);
    const voice = Math.abs(waveform);
    const edge = Math.pow(Math.sin(position * Math.PI), 0.43);
    const sweepDistance = Math.abs(position - sweepPosition);
    const wrappedSweepDistance = Math.min(sweepDistance, 1 - sweepDistance);
    const sweep = Math.max(0, 1 - wrappedSweepDistance * bladeCount * 0.34);
    const totalHeight =
      unit *
      (0.032 +
        spectrum * 0.13 +
        voice * (0.025 + features.amplitude * 0.07) +
        features.onset * 0.055) *
      edge *
      motion;
    const balance = clamp(0.5 + waveform * 0.22, 0.28, 0.72);
    const top = totalHeight * balance;
    const bottom = totalHeight * (1 - balance);
    const x = startX + index * step + (step - bladeWidth) / 2;

    traceKineticBlade(
      ctx,
      x,
      centerY,
      bladeWidth,
      top,
      bottom,
      slant * (0.45 + position * 0.55),
    );
    const blade = ctx.createLinearGradient(x, centerY - top, x, centerY + bottom);
    const bladeColor = index % 5 === 0 ? palette.accentTwo : palette.accent;
    blade.addColorStop(0, rgba(palette.text, 0.7 + sweep * 0.22));
    blade.addColorStop(0.22, rgba(bladeColor, 0.66 + spectrum * 0.25));
    blade.addColorStop(0.78, rgba(bladeColor, 0.2 + features.bass * 0.28));
    blade.addColorStop(1, rgba(palette.accentTwo, 0.035));
    ctx.fillStyle = blade;
    ctx.shadowColor = rgba(bladeColor, 0.24 + sweep * 0.38);
    ctx.shadowBlur = unit * (0.006 + sweep * 0.018);
    ctx.fill();

    if (spectrum > 0.18 || index % 4 === 0) {
      const capWidth = bladeWidth * (0.58 + features.treble * 0.35);
      ctx.fillStyle = rgba(
        index % 5 === 0 ? palette.accentTwo : palette.text,
        0.24 + features.treble * 0.48 + sweep * 0.18,
      );
      ctx.fillRect(
        x + (bladeWidth - capWidth) / 2,
        centerY - top - slant * (0.45 + position * 0.55) - unit * 0.008,
        capWidth,
        Math.max(1, unit * 0.0022),
      );
    }
  }

  ctx.shadowBlur = 0;
  const axis = ctx.createLinearGradient(startX, 0, endX, 0);
  axis.addColorStop(0, "rgba(0, 0, 0, 0)");
  axis.addColorStop(0.18, rgba(palette.accent, 0.4));
  axis.addColorStop(0.52, rgba(palette.text, 0.68));
  axis.addColorStop(0.82, rgba(palette.accentTwo, 0.42));
  axis.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.strokeStyle = axis;
  ctx.lineWidth = Math.max(1, unit * 0.0021);
  ctx.beginPath();
  ctx.moveTo(startX, centerY);
  ctx.lineTo(endX, centerY - slant);
  ctx.stroke();
  ctx.restore();
}

function normalizeWord(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function normalizedWordSequence(value: string): string[] {
  return value
    .trim()
    .split(/\s+/)
    .map(normalizeWord)
    .filter(Boolean);
}

function findEmphasizedWordIndexes(
  phrase: string,
  requested: string | null | undefined,
): Set<number> {
  const words = phrase.trim().split(/\s+/).filter(Boolean);
  const searchableWords = words
    .map((text, index) => ({ index, normalized: normalizeWord(text) }))
    .filter((word) => Boolean(word.normalized));

  // An explicit null or blank string means "no emphasis". Importantly, a
  // manual value that is not present in this caption also stays unhighlighted
  // instead of unexpectedly falling back to the automatic choice.
  if (requested !== undefined) {
    const requestedWords = normalizedWordSequence(requested ?? "");
    const matchingIndexes = new Set<number>();
    if (!requestedWords.length) return matchingIndexes;

    for (
      let start = 0;
      start <= searchableWords.length - requestedWords.length;
      start += 1
    ) {
      const matches = requestedWords.every(
        (word, offset) => searchableWords[start + offset]?.normalized === word,
      );
      if (!matches) continue;
      requestedWords.forEach((_, offset) => {
        matchingIndexes.add(searchableWords[start + offset].index);
      });
    }
    return matchingIndexes;
  }

  let bestIndex = -1;
  let score = -Infinity;
  searchableWords.forEach((word, index) => {
    const contentBonus = STOP_WORDS.has(word.normalized) ? -8 : 0;
    const lengthScore = Math.min(word.normalized.length, 14);
    const centerBonus =
      1 - Math.abs(index / Math.max(1, searchableWords.length - 1) - 0.5);
    const candidateScore = lengthScore + contentBonus + centerBonus;
    if (candidateScore > score) {
      score = candidateScore;
      bestIndex = word.index;
    }
  });
  return bestIndex >= 0 ? new Set([bestIndex]) : new Set();
}

function captionFont(weight: number, size: number) {
  return `${weight} ${size}px ${FONT_STACK}`;
}

function makeCaptionLines(
  ctx: CanvasRenderingContext2D,
  phrase: string,
  emphasizedWordIndexes: ReadonlySet<number>,
  fontSize: number,
  maxWidth: number,
): CaptionLine[] {
  const rawWords = phrase.trim().split(/\s+/).filter(Boolean);
  const spaceWidth = (() => {
    ctx.font = captionFont(560, fontSize);
    return ctx.measureText(" ").width;
  })();
  const measured = rawWords.map((text, index) => {
    const emphasized = emphasizedWordIndexes.has(index);
    ctx.font = captionFont(emphasized ? 760 : 560, fontSize);
    return { text, emphasized, width: ctx.measureText(text).width };
  });

  const lines: CaptionLine[] = [];
  let current: CaptionWord[] = [];
  let currentWidth = 0;
  measured.forEach((word) => {
    const candidateWidth = current.length
      ? currentWidth + spaceWidth + word.width
      : word.width;
    if (current.length && candidateWidth > maxWidth) {
      lines.push({ words: current, width: currentWidth });
      current = [word];
      currentWidth = word.width;
    } else {
      current.push(word);
      currentWidth = candidateWidth;
    }
  });
  if (current.length) lines.push({ words: current, width: currentWidth });
  return lines;
}

function fitCaption(
  ctx: CanvasRenderingContext2D,
  phrase: string,
  emphasizedWordIndexes: ReadonlySet<number>,
  initialSize: number,
  minimumSize: number,
  maxWidth: number,
  maxLines: number,
  maxHeight: number,
) {
  let fontSize = initialSize;
  let lines = makeCaptionLines(
    ctx,
    phrase,
    emphasizedWordIndexes,
    fontSize,
    maxWidth,
  );
  while (
    fontSize > minimumSize &&
    (lines.length > maxLines || lines.length * fontSize * 1.3 > maxHeight)
  ) {
    fontSize -= Math.max(1, initialSize * 0.025);
    lines = makeCaptionLines(
      ctx,
      phrase,
      emphasizedWordIndexes,
      fontSize,
      maxWidth,
    );
  }
  return { fontSize, lines };
}

function drawCaption(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  phrase: string,
  requestedEmphasis: string | null | undefined,
  style: VisualStyle,
  palette: Palette,
) {
  const unit = Math.min(width, height);
  const portrait = height > width * 1.18;
  const emphasizedWordIndexes = findEmphasizedWordIndexes(
    phrase,
    requestedEmphasis,
  );
  const initialSize = unit * (style === "quote" ? 0.073 : style === "editorial" ? 0.048 : 0.052);
  const minimumSize = Math.max(14, unit * (style === "quote" ? 0.041 : 0.032));
  const maxWidth = width * (portrait ? 0.84 : style === "quote" ? 0.72 : 0.69);
  const maxLines = style === "quote" ? (portrait ? 5 : 4) : 3;
  const maxHeight = height * (style === "quote" ? 0.34 : 0.19);
  const { fontSize, lines } = fitCaption(
    ctx,
    phrase,
    emphasizedWordIndexes,
    initialSize,
    minimumSize,
    maxWidth,
    maxLines,
    maxHeight,
  );
  const lineHeight = fontSize * (style === "quote" ? 1.23 : 1.31);
  const captionCenterY =
    style === "quote"
      ? height * (portrait ? 0.57 : 0.61)
      : style === "editorial"
        ? height * (portrait ? 0.67 : 0.69)
        : height * (portrait ? 0.69 : 0.72);
  const startBaseline =
    captionCenterY - ((lines.length - 1) * lineHeight) / 2 + fontSize * 0.33;

  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.shadowColor = "rgba(0, 0, 0, 0.32)";
  ctx.shadowBlur = fontSize * 0.24;
  ctx.shadowOffsetY = fontSize * 0.08;

  lines.forEach((line, lineIndex) => {
    const spaceWidth = (() => {
      ctx.font = captionFont(560, fontSize);
      return ctx.measureText(" ").width;
    })();
    let x = (width - line.width) / 2;
    const baseline = startBaseline + lineIndex * lineHeight;

    line.words.forEach((word, wordIndex) => {
      ctx.font = captionFont(word.emphasized ? 760 : 560, fontSize);
      if (word.emphasized) {
        const paddingX = fontSize * 0.16;
        const paddingY = fontSize * 0.12;
        ctx.shadowColor = rgba(palette.accent, 0.28);
        ctx.shadowBlur = fontSize * 0.34;
        ctx.fillStyle = palette.accent;
        roundedRect(
          ctx,
          x - paddingX,
          baseline - fontSize * 0.82 - paddingY,
          word.width + paddingX * 2,
          fontSize * 1.02 + paddingY * 2,
          fontSize * 0.2,
        );
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = palette.inkOnAccent;
      } else {
        ctx.shadowColor = "rgba(0, 0, 0, 0.34)";
        ctx.shadowBlur = fontSize * 0.22;
        ctx.fillStyle = palette.text;
      }
      ctx.fillText(word.text, x, baseline);
      x += word.width + (wordIndex === line.words.length - 1 ? 0 : spaceWidth);
    });
  });
  ctx.restore();
}

function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  tracking: number,
) {
  let cursor = x;
  Array.from(text).forEach((character) => {
    ctx.fillText(character, cursor, y);
    cursor += ctx.measureText(character).width + tracking;
  });
}

function drawHeader(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  title: string,
  speaker: string,
  style: VisualStyle,
  palette: Palette,
) {
  const unit = Math.min(width, height);
  const marginX = Math.max(20, width * 0.065);
  const marginY = Math.max(20, height * 0.045);
  const labelSize = Math.max(10, unit * 0.014);
  const speakerSize = Math.max(12, unit * 0.019);

  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.font = `700 ${labelSize}px ${FONT_STACK}`;
  ctx.fillStyle = style === "editorial" ? palette.accent : palette.muted;
  drawTrackedText(
    ctx,
    title.toLocaleUpperCase(),
    marginX,
    marginY,
    labelSize * 0.17,
  );

  const badgeTop = marginY + labelSize * 2.15;
  const dotRadius = Math.max(2.5, unit * 0.0042);
  ctx.fillStyle = palette.accent;
  ctx.beginPath();
  ctx.arc(marginX + dotRadius, badgeTop + speakerSize * 0.48, dotRadius, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = `560 ${speakerSize}px ${FONT_STACK}`;
  ctx.fillStyle = palette.text;
  ctx.fillText(speaker, marginX + dotRadius * 3.3, badgeTop);

  ctx.textAlign = "right";
  ctx.font = `650 ${labelSize}px ${FONT_STACK}`;
  ctx.fillStyle = palette.muted;
  ctx.fillText(style === "quote" ? "KEY MOMENT" : "NOW SPEAKING", width - marginX, marginY);
  ctx.restore();
}

function formatTime(seconds: number) {
  const safeSeconds = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const wholeSeconds = Math.floor(safeSeconds);
  const minutes = Math.floor(wholeSeconds / 60);
  return `${minutes}:${String(wholeSeconds % 60).padStart(2, "0")}`;
}

function drawProgress(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  duration: number | undefined,
  progress: number,
  palette: Palette,
) {
  const unit = Math.min(width, height);
  const marginX = Math.max(20, width * 0.065);
  const baselineY = height - Math.max(22, height * 0.047);
  const labelSize = Math.max(9, unit * 0.0125);
  const lineY = baselineY - labelSize * 1.15;
  const lineHeight = Math.max(2, unit * 0.0032);
  const availableWidth = width - marginX * 2;

  ctx.save();
  ctx.fillStyle = "rgba(255, 255, 255, 0.13)";
  roundedRect(ctx, marginX, lineY, availableWidth, lineHeight, lineHeight / 2);
  ctx.fill();

  const completedWidth = availableWidth * clamp(progress);
  if (completedWidth > 0) {
    const gradient = ctx.createLinearGradient(marginX, 0, width - marginX, 0);
    gradient.addColorStop(0, palette.accent);
    gradient.addColorStop(1, palette.accentTwo);
    ctx.fillStyle = gradient;
    roundedRect(ctx, marginX, lineY, completedWidth, lineHeight, lineHeight / 2);
    ctx.fill();
    ctx.fillStyle = palette.text;
    ctx.shadowColor = rgba(palette.accent, 0.5);
    ctx.shadowBlur = unit * 0.012;
    ctx.beginPath();
    ctx.arc(marginX + completedWidth, lineY + lineHeight / 2, lineHeight * 1.55, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.shadowBlur = 0;
  ctx.font = `600 ${labelSize}px ${FONT_STACK}`;
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  ctx.fillStyle = palette.muted;
  ctx.fillText(formatTime(time), marginX, baselineY);
  ctx.textAlign = "right";
  ctx.fillText(duration && duration > 0 ? formatTime(duration) : "LIVE", width - marginX, baselineY);
  ctx.restore();
}

/**
 * Paints one complete visualizer frame into an existing Canvas 2D context.
 */
export function drawVoiceFrame(
  ctx: CanvasRenderingContext2D,
  options: RenderFrameOptions,
): void {
  const width = Math.max(1, options.width);
  const height = Math.max(1, options.height);
  const time = Math.max(0, Number.isFinite(options.time) ? options.time : 0);
  const duration = options.duration;
  const progress = clamp(
    options.progress ?? (duration && duration > 0 ? time / duration : 0),
  );
  const style = options.style ?? "aura";
  const palette = paletteFor(style, options.accent ?? options.accentColor);
  const features = normalizeFeatures(options.features);
  const seed = Number.isFinite(options.seed) ? (options.seed as number) : 1;
  const motion = clamp(options.intensity ?? options.motionIntensity ?? 1, 0.05, 2);
  const phrase =
    options.phrase?.trim() ||
    options.currentPhrase?.trim() ||
    options.caption?.trim() ||
    options.transcript?.trim() ||
    "Your voice becomes the story.";
  const title = options.title?.trim() || "Living Transcript";
  const speaker = options.speaker?.trim() || "Voice session";

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  drawBaseBackground(ctx, width, height, time, style, palette, seed);

  if (style === "editorial") {
    drawEditorialBackdrop(ctx, width, height, palette);
    drawEditorialWaveform(
      ctx,
      width,
      height,
      time,
      features,
      palette,
      seed,
      motion,
    );
  } else if (style === "quote") {
    drawQuoteBackdrop(ctx, width, height, time, palette);
    drawKineticQuote(ctx, width, height, time, features, palette, seed, motion);
  } else {
    drawAuraBackdrop(ctx, width, height, time, palette, seed);
    drawAuraRibbons(ctx, width, height, time, features, palette, seed, motion);
  }

  drawHeader(ctx, width, height, title, speaker, style, palette);
  drawCaption(
    ctx,
    width,
    height,
    phrase,
    options.emphasizedWord,
    style,
    palette,
  );
  drawProgress(ctx, width, height, time, duration, progress, palette);
  ctx.restore();
}
