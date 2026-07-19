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
  emphasizedWord?: string;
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
      background: "#100E1B",
      backgroundEnd: "#241743",
      surface: "#302552",
      text: "#FFF9EF",
      muted: "#BDB3D2",
      accent: customAccent || "#FFB35C",
      accentTwo: "#E381FF",
      inkOnAccent: "#17101E",
    };
  }

  return {
    background: "#070813",
    backgroundEnd: "#171027",
    surface: "#28243C",
    text: "#F8F7FF",
    muted: "#AAA6BC",
    accent: customAccent || "#B895FF",
    accentTwo: "#62E7D1",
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
) {
  const spacing = Math.max(28, Math.min(width, height) * 0.055);
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.022)";
  ctx.lineWidth = 1;
  for (let x = ((time * 2.2) % spacing) - spacing; x <= width; x += spacing) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = 0; y <= height; y += spacing) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  ctx.globalCompositeOperation = "screen";
  const glow = ctx.createRadialGradient(
    width * 0.24,
    height * 0.45,
    0,
    width * 0.24,
    height * 0.45,
    Math.min(width, height) * 0.55,
  );
  glow.addColorStop(0, rgba(palette.accentTwo, 0.08));
  glow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);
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
  ctx.translate(width * 0.82, height * 0.2);
  ctx.rotate(-0.18 + Math.sin(time * 0.12) * 0.025);
  ctx.fillStyle = rgba(palette.accent, 0.1);
  roundedRect(ctx, -unit * 0.22, -unit * 0.12, unit * 0.48, unit * 0.22, unit * 0.04);
  ctx.fill();
  ctx.strokeStyle = rgba(palette.accentTwo, 0.2);
  ctx.lineWidth = Math.max(1, unit * 0.002);
  roundedRect(ctx, -unit * 0.16, -unit * 0.17, unit * 0.39, unit * 0.34, unit * 0.05);
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.fillStyle = "rgba(255, 255, 255, 0.028)";
  ctx.font = `800 ${unit * 0.42}px Georgia, serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("“", width * 0.045, height * 0.19);
  ctx.restore();
}

function organicPath(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  radius: number,
  time: number,
  features: NormalizedFeatures,
  seed: number,
  motion: number,
  phaseOffset: number,
) {
  const points = 112;
  ctx.beginPath();
  for (let index = 0; index <= points; index += 1) {
    const position = index / points;
    const angle = position * Math.PI * 2;
    const sampledWave = waveformAt(
      features,
      (position + phaseOffset * 0.031) % 1,
      time,
      seed,
    );
    const organic =
      Math.sin(angle * 3 + time * 0.62 * motion + phaseOffset) * 0.045 +
      Math.sin(angle * 7 - time * 0.41 * motion + seed) * 0.018 +
      deterministicNoise(index * 0.08 + phaseOffset, seed) * 0.008;
    const audio = sampledWave * (0.035 + features.amplitude * 0.16) * motion;
    const pointRadius = radius * (1 + organic * motion + audio);
    const x = centerX + Math.cos(angle) * pointRadius;
    const y = centerY + Math.sin(angle) * pointRadius;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawAuraBloom(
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
  const centerX = width * 0.5;
  const centerY = height * (portrait ? 0.37 : 0.43);
  const baseRadius =
    unit * (0.125 + features.bass * 0.055 + features.onset * 0.028);

  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let layer = 3; layer >= 0; layer -= 1) {
    const expansion = 1 + layer * 0.18;
    organicPath(
      ctx,
      centerX,
      centerY,
      baseRadius * expansion,
      time,
      features,
      seed + layer * 0.83,
      motion,
      layer,
    );
    const layerGradient = ctx.createRadialGradient(
      centerX - baseRadius * 0.32,
      centerY - baseRadius * 0.38,
      baseRadius * 0.05,
      centerX,
      centerY,
      baseRadius * expansion,
    );
    layerGradient.addColorStop(0, rgba(palette.text, layer === 0 ? 0.82 : 0.14));
    layerGradient.addColorStop(
      0.38,
      rgba(layer % 2 ? palette.accentTwo : palette.accent, 0.38 - layer * 0.055),
    );
    layerGradient.addColorStop(1, rgba(palette.accent, layer === 0 ? 0.09 : 0.015));
    ctx.fillStyle = layerGradient;
    ctx.shadowColor = rgba(palette.accent, 0.32);
    ctx.shadowBlur = unit * (0.035 + features.amplitude * 0.03);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.lineWidth = Math.max(1, unit * (0.0015 + (3 - layer) * 0.0007));
    ctx.strokeStyle = rgba(
      layer % 2 ? palette.accentTwo : palette.accent,
      0.12 + (3 - layer) * 0.09,
    );
    ctx.stroke();
  }

  const coreRadius = baseRadius * (0.34 + features.amplitude * 0.14);
  const core = ctx.createRadialGradient(
    centerX - coreRadius * 0.3,
    centerY - coreRadius * 0.36,
    0,
    centerX,
    centerY,
    coreRadius,
  );
  core.addColorStop(0, "rgba(255, 255, 255, 0.95)");
  core.addColorStop(0.32, rgba(palette.accentTwo, 0.82));
  core.addColorStop(1, rgba(palette.accent, 0.04));
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(centerX, centerY, coreRadius, 0, Math.PI * 2);
  ctx.fill();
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

function drawQuotePulse(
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
  const centerX = width * (portrait ? 0.76 : 0.78);
  const centerY = height * (portrait ? 0.34 : 0.4);
  const baseRadius =
    unit * (0.1 + features.bass * 0.055 + features.onset * 0.035);

  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let ring = 0; ring < 5; ring += 1) {
    const pulse = Math.sin(time * (0.72 + ring * 0.04) + ring + seed) * 0.025;
    const radius = baseRadius * (1 + ring * 0.28 + pulse * motion);
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(
      ring % 2 ? palette.accentTwo : palette.accent,
      0.24 - ring * 0.035,
    );
    ctx.lineWidth = Math.max(1, unit * (0.004 - ring * 0.00045));
    ctx.stroke();
  }

  organicPath(
    ctx,
    centerX,
    centerY,
    baseRadius * (0.78 + features.amplitude * 0.22),
    time,
    features,
    seed,
    motion,
    1,
  );
  const fill = ctx.createRadialGradient(
    centerX - baseRadius * 0.3,
    centerY - baseRadius * 0.3,
    0,
    centerX,
    centerY,
    baseRadius,
  );
  fill.addColorStop(0, rgba(palette.text, 0.88));
  fill.addColorStop(0.25, rgba(palette.accent, 0.75));
  fill.addColorStop(1, rgba(palette.accentTwo, 0.08));
  ctx.fillStyle = fill;
  ctx.shadowColor = rgba(palette.accentTwo, 0.42);
  ctx.shadowBlur = unit * 0.04;
  ctx.fill();
  ctx.restore();
}

function normalizeWord(value: string): string {
  return value.toLocaleLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function pickEmphasizedWord(phrase: string, requested?: string): string {
  const requestedWord = requested?.trim().split(/\s+/)[0];
  if (requestedWord) return normalizeWord(requestedWord);

  const words = phrase.trim().split(/\s+/).filter(Boolean);
  let best = "";
  let score = -Infinity;
  words.forEach((word, index) => {
    const normalized = normalizeWord(word);
    if (!normalized) return;
    const contentBonus = STOP_WORDS.has(normalized) ? -8 : 0;
    const lengthScore = Math.min(normalized.length, 14);
    const centerBonus = 1 - Math.abs(index / Math.max(1, words.length - 1) - 0.5);
    const candidateScore = lengthScore + contentBonus + centerBonus;
    if (candidateScore > score) {
      score = candidateScore;
      best = normalized;
    }
  });
  return best;
}

function captionFont(weight: number, size: number) {
  return `${weight} ${size}px ${FONT_STACK}`;
}

function makeCaptionLines(
  ctx: CanvasRenderingContext2D,
  phrase: string,
  emphasizedWord: string,
  fontSize: number,
  maxWidth: number,
): CaptionLine[] {
  const rawWords = phrase.trim().split(/\s+/).filter(Boolean);
  const spaceWidth = (() => {
    ctx.font = captionFont(560, fontSize);
    return ctx.measureText(" ").width;
  })();
  const measured = rawWords.map((text) => {
    const emphasized = normalizeWord(text) === emphasizedWord;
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
  emphasizedWord: string,
  initialSize: number,
  minimumSize: number,
  maxWidth: number,
  maxLines: number,
  maxHeight: number,
) {
  let fontSize = initialSize;
  let lines = makeCaptionLines(ctx, phrase, emphasizedWord, fontSize, maxWidth);
  while (
    fontSize > minimumSize &&
    (lines.length > maxLines || lines.length * fontSize * 1.3 > maxHeight)
  ) {
    fontSize -= Math.max(1, initialSize * 0.025);
    lines = makeCaptionLines(ctx, phrase, emphasizedWord, fontSize, maxWidth);
  }
  return { fontSize, lines };
}

function drawCaption(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  phrase: string,
  requestedEmphasis: string | undefined,
  style: VisualStyle,
  palette: Palette,
) {
  const unit = Math.min(width, height);
  const portrait = height > width * 1.18;
  const emphasizedWord = pickEmphasizedWord(phrase, requestedEmphasis);
  const initialSize = unit * (style === "quote" ? 0.073 : style === "editorial" ? 0.048 : 0.052);
  const minimumSize = Math.max(14, unit * (style === "quote" ? 0.041 : 0.032));
  const maxWidth = width * (portrait ? 0.84 : style === "quote" ? 0.72 : 0.69);
  const maxLines = style === "quote" ? (portrait ? 5 : 4) : 3;
  const maxHeight = height * (style === "quote" ? 0.34 : 0.19);
  const { fontSize, lines } = fitCaption(
    ctx,
    phrase,
    emphasizedWord,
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
    drawQuotePulse(ctx, width, height, time, features, palette, seed, motion);
  } else {
    drawAuraBackdrop(ctx, width, height, time, palette);
    drawAuraBloom(ctx, width, height, time, features, palette, seed, motion);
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
