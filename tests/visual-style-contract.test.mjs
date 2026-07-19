import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const rendererPath = new URL("../app/lib/voice-bloom.ts", import.meta.url);

async function rendererSource() {
  return readFile(rendererPath, "utf8");
}

function between(source, start, end) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.notEqual(startIndex, -1, `Missing ${start}`);
  assert.notEqual(endIndex, -1, `Missing ${end}`);
  return source.slice(startIndex, endIndex);
}

test("TC-VIS-001 Aura is a waveform-driven ribbon field, not a circular bloom", async () => {
  const source = await rendererSource();
  const aura = between(
    source,
    "function drawAuraRibbons(",
    "function drawEditorialWaveform(",
  );

  assert.match(aura, /traceAuraRibbon\(/);
  assert.match(aura, /auraRibbonY\(/);
  assert.match(aura, /features\.(?:bass|amplitude|treble|onset)/);
  assert.doesNotMatch(aura, /ctx\.arc\(/);
});

test("TC-VIS-002 Kinetic Quote is an audio-reactive blade composition, not radar rings", async () => {
  const source = await rendererSource();
  const quote = between(
    source,
    "function drawKineticQuote(",
    "function normalizeWord(",
  );

  assert.match(quote, /traceKineticBlade\(/);
  assert.match(quote, /spectrumAt\(/);
  assert.match(quote, /waveformAt\(/);
  assert.match(quote, /features\.(?:amplitude|bass|treble|onset)/);
  assert.doesNotMatch(quote, /ctx\.arc\(/);
});

test("TC-VIS-003 Editorial retains its line waveform and spectral tick treatment", async () => {
  const source = await rendererSource();
  const editorial = between(
    source,
    "function drawEditorialWaveform(",
    "function traceKineticBlade(",
  );

  assert.match(editorial, /const points = 144/);
  assert.match(editorial, /waveformAt\(/);
  assert.match(editorial, /spectrumAt\(/);
  assert.match(editorial, /lineCap = "round"/);
});
