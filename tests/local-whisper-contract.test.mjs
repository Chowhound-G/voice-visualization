import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const packagePromise = readFile(
  new URL("../package.json", import.meta.url),
  "utf8",
).then(JSON.parse);
const studioPromise = readFile(
  new URL("../app/VoiceStudio.tsx", import.meta.url),
  "utf8",
);
const workerPromise = readFile(
  new URL("../app/lib/local-whisper.worker.ts", import.meta.url),
  "utf8",
);

test("TC-LOCAL-WHISPER-001 browser code owns transcription with no API route or secret", async () => {
  const [packageJson, studio, worker] = await Promise.all([
    packagePromise,
    studioPromise,
    workerPromise,
  ]);

  assert.ok(
    packageJson.dependencies?.["@huggingface/transformers"],
    "The local Whisper runtime must be a production dependency",
  );
  assert.match(worker, /from\s+["']@huggingface\/transformers["']/);
  assert.match(
    studio,
    /new\s+Worker\(\s*new\s+URL\(\s*["']\.\/lib\/local-whisper\.worker\.ts["']\s*,\s*import\.meta\.url\s*\)\s*,\s*\{[^}]*\btype:\s*["']module["'][^}]*\}\s*,?\s*\)/,
    "VoiceStudio must load the module worker directly from the browser bundle",
  );

  const browserTranscription = `${studio}\n${worker}`;
  assert.doesNotMatch(browserTranscription, /OPENAI_API_KEY/i);
  assert.doesNotMatch(browserTranscription, /api\.openai\.com/i);
  assert.doesNotMatch(browserTranscription, /Authorization\s*:\s*["'`]Bearer/i);
  assert.doesNotMatch(browserTranscription, /["'`]\/api\/transcribe["'`]/i);

  await assert.rejects(
    readFile(new URL("../app/api/transcribe/route.ts", import.meta.url), "utf8"),
    (error) => error?.code === "ENOENT",
    "The obsolete server transcription route must be removed",
  );
});

test("TC-LOCAL-WHISPER-002 worker runs a Whisper ASR model with word timestamps", async () => {
  const worker = await workerPromise;

  assert.match(worker, /pipeline\s*\(/);
  assert.match(worker, /["']automatic-speech-recognition["']/);
  assert.match(worker, /["'][^"']*whisper[^"']*["']/i);
  assert.match(
    worker,
    /return_timestamps\s*:\s*["']word["']/,
    "Whisper must return word-level timestamps for synchronized subtitles",
  );
  assert.match(
    worker,
    /\.chunks\b|\bchunks\s*:/,
    "The worker must consume or return Transformers.js timestamp chunks",
  );
  assert.match(
    worker,
    /\.timestamp\b|\btimestamp\s*:/,
    "Timestamp tuples must be preserved when creating subtitle words",
  );
  assert.match(worker, /\bpostMessage\s*\(/);
  assert.match(worker, /\b(?:result|complete|completed)\b/i);
});

test("TC-LOCAL-WHISPER-003 worker prefers WebGPU and falls back to WASM", async () => {
  const worker = await workerPromise;

  assert.match(
    worker,
    /navigator\??\.gpu|["']gpu["']\s+in\s+navigator/,
    "WebGPU availability must be detected inside the browser worker",
  );
  assert.match(worker, /["']webgpu["']/i);
  assert.match(worker, /["']wasm["']/i);
  assert.match(
    worker,
    /(?:try\s*\{[\s\S]*?["']webgpu["'][\s\S]*?catch[\s\S]*?["']wasm["']|\[\s*["']webgpu["']\s*,\s*["']wasm["']\s*\])/i,
    "WASM initialization must follow a failed WebGPU attempt",
  );
  assert.match(
    worker,
    /pipeline\([\s\S]*?\{[\s\S]*?\bdevice\b[\s\S]*?\}/,
    "The selected WebGPU/WASM device must be passed to Transformers.js",
  );
});

test("TC-LOCAL-WHISPER-004 worker protocol reports progress and correlates results", async () => {
  const [studio, worker] = await Promise.all([studioPromise, workerPromise]);

  const studioRequestIdType = studio.match(
    /interface\s+LocalWhisperStatusMessage\s*\{[\s\S]*?requestId\s*:\s*(string|number)/,
  )?.[1];
  const workerRequestIdType = worker.match(
    /(?:type|interface)\s+LocalWhisperRequest\s*(?:=\s*)?\{[\s\S]*?requestId\s*:\s*(string|number)/,
  )?.[1];

  assert.ok(studioRequestIdType, "VoiceStudio must type its worker request identity");
  assert.ok(workerRequestIdType, "The worker must type its request identity");
  assert.equal(
    studioRequestIdType,
    workerRequestIdType,
    "The client and worker must agree on requestId type or every message is ignored",
  );

  assert.match(worker, /\bself\.onmessage\b|addEventListener\(\s*["']message["']/);
  assert.match(worker, /progress_callback|\bprogress\b/i);
  assert.match(worker, /\brequestId\b/);
  assert.match(studio, /\.postMessage\s*\(/);
  assert.match(studio, /\brequestId\b/);
  assert.match(
    studio,
    /transcriptionRequestRef\.current\s*!==\s*requestId/,
    "Late worker results must not replace subtitles for a newer audio source",
  );
  assert.match(studio, /transcriptionState|isTranscribing/);

  if (/Math\.min\(1\s*,\s*Math\.max\(0\s*,\s*progress\)\)/.test(worker)) {
    assert.match(
      studio,
      /message\.progress\s*\*\s*100/,
      "Worker progress normalized to 0–1 must be converted to a UI percentage",
    );
  }
});
