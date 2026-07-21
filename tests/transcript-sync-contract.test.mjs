import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const sourcePromise = readFile(
  new URL("../app/VoiceStudio.tsx", import.meta.url),
  "utf8",
);

function between(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);

  assert.notEqual(start, -1, `Missing source marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing source marker: ${endMarker}`);
  return source.slice(start, end);
}

function topLevelCallback(source, namePattern, description) {
  const declarations = [...source.matchAll(/^  const\s+(\w+)\s*=\s*useCallback\(/gm)];
  const declaration = declarations.find((candidate) =>
    namePattern.test(candidate[1]),
  );

  assert.ok(
    declaration,
    `Expected a dedicated ${description} callback`,
  );

  const start = declaration.index;
  const nextDeclaration = source.indexOf("\n  const ", start + declaration[0].length);
  return {
    name: declaration[1],
    block: source.slice(start, nextDeclaration === -1 ? source.length : nextDeclaration),
  };
}

function transcriptWorker(source) {
  return topLevelCallback(source, /transcrib/i, "audio transcription");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("TC-TRX-001 transcript state is a timed cue list, not a prefilled freeform draft", async () => {
  const source = await sourcePromise;

  assert.match(
    source,
    /(?:type|interface)\s+(?:Transcript|Caption)Cue\b[\s\S]*?\bstart\s*:\s*number[\s\S]*?\bend\s*:\s*number[\s\S]*?\btext\s*:\s*string/,
    "Caption data must retain start/end timestamps from transcription",
  );
  assert.match(
    source,
    /const\s*\[\s*(?:transcript|caption)Cues\s*,\s*set(?:Transcript|Caption)Cues\s*\]\s*=\s*useState<[^;\n]*\[\]>/,
    "Expected cue-array state for generated subtitles",
  );
  assert.doesNotMatch(
    source,
    /placeholder=["']Paste the words|>Transcript draft</i,
    "The empty studio must not begin with a manually entered transcript draft",
  );
  assert.doesNotMatch(
    source,
    /onChange=\{\(event\)\s*=>\s*setTranscript\(event\.target\.value\)\}/,
    "A whole freeform transcript would discard cue timing",
  );
});

test("TC-TRX-002 both uploaded and finalized recorded audio enter the transcription pipeline", async () => {
  const source = await sourcePromise;
  const handleFile = between(
    source,
    "const handleFile = useCallback",
    "const togglePlayback = useCallback",
  );
  const startRecording = between(
    source,
    "const startRecording = useCallback",
    "const handleFile = useCallback",
  );
  const stopEvent = between(
    startRecording,
    'recorder.addEventListener("stop"',
    'recorder.addEventListener("error"',
  );
  const worker = transcriptWorker(source);
  const workerCall = new RegExp(`${escapeRegExp(worker.name)}\\s*\\(`);

  const uploadedFileIndex = handleFile.search(/const\s+file\s*=/);
  const uploadCallIndex = handleFile.search(workerCall);
  assert.ok(
    uploadedFileIndex >= 0 && uploadCallIndex > uploadedFileIndex,
    "Uploading a file must start transcription with the newly selected File",
  );
  const recordedBlobIndex = stopEvent.search(/const\s+blob\s*=/);
  const recordingCallIndex = stopEvent.search(workerCall);
  assert.ok(
    recordedBlobIndex >= 0 && recordingCallIndex > recordedBlobIndex,
    "A recording must start transcription only after its final Blob is assembled",
  );
  assert.match(worker.block, /async|await/);
  assert.match(
    worker.block,
    /new\s+FormData\s*\(\s*\)/,
    "The transcription entrypoint must prepare multipart audio for the GPU service",
  );
  assert.match(worker.block, /(?:fetch|whisperServiceFetch)\s*\(/);
  assert.match(
    worker.block,
    /whisperServiceUrl|NEXT_PUBLIC_WHISPER_SERVICE_URL|WHISPER_SERVICE_URL/,
  );
  assert.doesNotMatch(worker.block, /\.postMessage\s*\(|new\s+Worker\s*\(/);
  assert.match(
    source,
    /isTranscribing|transcriptionState/,
    "The UI must expose a transcription-in-progress state",
  );
});

test("TC-TRX-003 canvas captions are selected from cue timestamps at media time", async () => {
  const source = await sourcePromise;
  const selector = source.includes("function cueAtTime")
    ? between(source, "function cueAtTime", "function normalizeCaptionWord")
    : between(source, "function captionAtTime", "function formatCueTime");
  const canvasEffect = between(
    source,
    "useEffect(() => {\n    const canvas = canvasRef.current",
    "useEffect(() => {\n    return () => {",
  );

  assert.match(
    canvasEffect,
    /(?:transcript|caption)Cues/,
    "The renderer must consume timed cues rather than evenly chunked phrases",
  );
  assert.match(
    selector,
    /time\s*>=?\s*\w+\.(?:start|startTime)|\w+\.(?:start|startTime)\s*<=?\s*time/,
    "The active caption must begin according to its timestamp",
  );
  assert.match(
    selector,
    /time\s*<?=\s*\w+\.(?:end|endTime)|\w+\.(?:end|endTime)\s*>?=?\s*time/,
    "The active caption must end according to its timestamp",
  );
  assert.match(
    canvasEffect,
    /captionAtTime\(\s*\w+\s*,\s*visualTime\s*\)/,
    "The render loop must select a caption using the media's current visual time",
  );
  assert.match(
    canvasEffect,
    /\bcaption\s*(?:,|:\s*(?:captionAtTime\(|(?:active|current|timed)Caption))/,
    "drawVoiceFrame must receive the selected timed caption",
  );
  assert.doesNotMatch(
    canvasEffect,
    /Math\.floor\(progress\s*\*\s*phrases\.length\)/,
    "Evenly dividing playback by phrase count is not transcript synchronization",
  );
});

test("TC-TRX-004 manual subtitle corrections preserve each cue's timestamps", async () => {
  const source = await sourcePromise;
  const editor = topLevelCallback(
    source,
    /(?:update|edit).*cue|cue.*(?:update|edit)/i,
    "cue-text edit",
  );

  assert.match(editor.block, /set(?:Transcript|Caption)Cues\s*\(/);
  assert.match(editor.block, /\.map\s*\(/);
  assert.match(
    editor.block,
    /\{\s*\.\.\.\w+\s*,\s*text\s*[:,]/,
    "Editing must spread the existing cue and replace only text, preserving start/end",
  );
  if (source.includes("function CaptionCueEditor")) {
    const cueEditor = between(
      source,
      "function CaptionCueEditor",
      "function formatCueTime",
    );
    assert.match(cueEditor, /useState\(\s*cue\.text\s*\)/);
    assert.match(
      cueEditor,
      /<textarea[\s\S]{0,260}?value=\{\s*draft\s*\}/,
      "Generated cue text must be editable through a stable local draft",
    );
    assert.match(
      cueEditor,
      /onCommitText\s*\(\s*cue\.id\s*,\s*nextText\s*\)/,
      "The draft must commit by stable cue id",
    );
    assert.match(
      source,
      new RegExp(`onCommitText=\\{${escapeRegExp(editor.name)}\\}`),
      "Cue inputs must commit through the timing-preserving edit callback",
    );
  } else {
    assert.match(
      source,
      /value=\{\s*(?:cue|caption)\.text\s*\}/,
      "Generated cue text must be editable in the transcript surface",
    );
    assert.match(
      source,
      new RegExp(`onChange=\\{[\\s\\S]{0,220}${escapeRegExp(editor.name)}\\s*\\(`),
      "Cue inputs must use the timing-preserving edit callback",
    );
  }
});

test("TC-TRX-005 a stale transcription response cannot overwrite a newer source", async () => {
  const source = await sourcePromise;
  const worker = transcriptWorker(source);
  const resetMedia = between(
    source,
    "const resetMedia = useCallback",
    "const exportVideo = useCallback",
  );

  assert.match(
    source,
    /const\s+transcription(?:Request|Session)Ref\s*=\s*useRef\(0\)/,
    "Expected a monotonic transcription request/session ref",
  );
  assert.match(
    source,
    /const\s+transcriptionAbortRef\s*=\s*useRef<AbortController\s*\|\s*null>/,
    "Expected an AbortController ref for superseded service requests",
  );
  assert.match(
    worker.block,
    /const\s+(?:request|session)Id\s*=\s*(?:transcription(?:Request|Session)Ref\.current\s*\+\s*1|\+\+transcription(?:Request|Session)Ref\.current)/,
    "Each source must capture a new transcription identity",
  );
  assert.match(
    worker.block,
    /transcription(?:Request|Session)Ref\.current\s*=\s*(?:request|session)Id|\+\+transcription(?:Request|Session)Ref\.current/,
  );
  assert.match(worker.block, /transcriptionAbortRef\.current\?\.abort\(\)/);
  assert.match(worker.block, /const\s+controller\s*=\s*new\s+AbortController\(\)/);
  assert.match(worker.block, /signal\s*:\s*controller\.signal/);
  assert.match(
    source,
    /if\s*\(\s*transcription(?:Request|Session)Ref\.current\s*!==\s*(?:request|session)Id\s*\)\s*return/,
    "The identity must be checked after awaiting model output and before setting cues",
  );

  const guardIndex = source.search(
    /if\s*\(\s*transcription(?:Request|Session)Ref\.current\s*!==/,
  );
  const setterIndex = source
    .slice(Math.max(0, guardIndex))
    .search(/set(?:Transcript|Caption)Cues\s*\(/);
  assert.ok(
    guardIndex >= 0 && setterIndex >= 0,
    "Stale-response guard must run before applying transcript cues",
  );
  assert.match(
    resetMedia,
    /transcription(?:Request|Session)Ref\.current\s*\+=\s*1/,
    "Reset must invalidate any transcription still in flight",
  );
  assert.match(
    resetMedia,
    /transcriptionAbortRef\.current\?\.abort\(\)/,
    "Reset must abort any service request still in flight",
  );
});

test("TC-TRX-006 low VAD speech ratio cannot create misleading captions", async () => {
  const source = await sourcePromise;
  const worker = transcriptWorker(source);

  assert.match(source, /duration_after_vad\??:\s*number/);
  assert.match(
    source,
    /MIN_(?:(?:VAD|RECORDING)_)?SPEECH_RATIO|MIN_SPEECH_(?:RATIO|FRACTION)|speechRatio\s*<\s*0?\.\d+/,
  );
  assert.match(worker.block, /result\.duration_after_vad/);
  assert.match(worker.block, /(?:vad|speech)Ratio/i);

  const vadGuardIndex = worker.block.search(
    /if\s*\([^)]*(?:vad|speech)(?:Ratio|Fraction)[^)]*\)/i,
  );
  const cueBuildIndex = worker.block.indexOf("buildTimedCues(");
  assert.ok(
    vadGuardIndex >= 0 && cueBuildIndex > vadGuardIndex,
    "VAD speech ratio must be checked before subtitle cues are built",
  );

  const vadGuard = worker.block.slice(vadGuardIndex, cueBuildIndex);
  assert.match(vadGuard, /setTranscriptionError\s*\(/);
  assert.match(vadGuard, /return;/);
  assert.match(vadGuard, /silence|speech|voice/i);
});

test("TC-TRX-007 HTTP 422 is a media error, not a service outage", async () => {
  const source = await sourcePromise;
  const worker = transcriptWorker(source);
  const nonOkBranch = between(
    worker.block,
    "if (!response.ok)",
    "const cues = buildTimedCues(",
  );
  const mediaErrorMatch = nonOkBranch.match(
    /if\s*\(\s*response\.status\s*===\s*422\s*\)\s*\{([\s\S]*?)\n\s*\}/,
  );

  if (mediaErrorMatch) {
    assert.match(mediaErrorMatch[1], /setTranscriptionError\s*\(/);
    assert.match(mediaErrorMatch[1], /return;/);
    assert.doesNotMatch(
      mediaErrorMatch[1],
      /setWhisperServiceState\(\s*["']offline["']\s*\)/,
      "A responding service must not be marked offline for undecodable media",
    );
  } else {
    assert.match(
      nonOkBranch,
      /setWhisperServiceState\(\s*response\.status\s*>=\s*500\s*\?\s*["']offline["']\s*:\s*["']ready["']\s*\)/,
      "Only server failures may mark the service offline; HTTP 422 must remain ready",
    );
    assert.match(nonOkBranch, /setTranscriptionError\s*\(/);
    assert.match(nonOkBranch, /return;/);
  }
});
