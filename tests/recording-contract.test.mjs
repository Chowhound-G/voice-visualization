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

function assertOrdered(source, markers) {
  let previous = -1;

  for (const marker of markers) {
    const current = source.indexOf(marker, previous + 1);
    assert.notEqual(current, -1, `Missing recording contract step: ${marker}`);
    assert.ok(
      current > previous,
      `Expected ${marker} to occur after the preceding recording step`,
    );
    previous = current;
  }
}

test("TC-REC-001 stop waits for MediaRecorder finalization before releasing the microphone", async () => {
  const source = await sourcePromise;
  const stopRecording = between(
    source,
    "const stopRecording = useCallback",
    "const startRecording = useCallback",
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

  assertOrdered(stopRecording, [
    "setIsFinalizingRecording(true)",
    "recorder.stop()",
    "setIsRecording(false)",
  ]);
  assert.doesNotMatch(stopRecording, /requestData\(/);
  assert.doesNotMatch(
    stopRecording,
    /getTracks\(\).*track\.stop/s,
    "Tracks must remain live until MediaRecorder emits its final data and stop event",
  );

  assertOrdered(stopEvent, [
    "const capturedDuration",
    "stream.getTracks()",
    "microphoneSource?.disconnect()",
    "if (recordingSessionRef.current !== sessionId) return",
    "micStreamRef.current = null",
    "recorderRef.current = null",
    "setIsRecording(false)",
    "if (failed)",
    "chunks.find((chunk) => chunk.type)",
    "new Blob(chunks",
    "if (blob.size < 128)",
    "URL.createObjectURL(recordingFile)",
    "await applyMediaUrl(",
    "setIsFinalizingRecording(false)",
    "await transcribeAudio(recordingFile)",
  ]);
  assert.match(stopEvent, /capturedDuration/);
  assert.match(stopEvent, /empty recording/i);
});

test("TC-REC-002 recorder failures release hardware and restore actionable UI state", async () => {
  const source = await sourcePromise;
  const startRecording = between(
    source,
    "const startRecording = useCallback",
    "const handleFile = useCallback",
  );
  const errorEvent = between(
    startRecording,
    'recorder.addEventListener("error"',
    "recorder.start();",
  );

  assertOrdered(errorEvent, [
    "failed = true",
    "stream.getTracks()",
    "microphoneSource?.disconnect()",
    "if (recordingSessionRef.current !== sessionId) return",
    "micStreamRef.current = null",
    "recorderRef.current = null",
    "setIsRecording(false)",
    "setIsFinalizingRecording(false)",
    "setError(",
  ]);
  assert.match(errorEvent, /try again/i);

  assert.match(startRecording, /NotAllowedError/);
  assert.match(startRecording, /SecurityError/);
  assert.match(startRecording, /NotFoundError/);
  assert.match(startRecording, /NotReadableError/);
  assert.match(startRecording, /AbortError/);
  assert.match(startRecording, /upload an audio file/i);
  assert.doesNotMatch(startRecording, /recorder\.start\([^)]/);
  assert.doesNotMatch(startRecording, /requestData\(/);
});

test("TC-REC-003 unsupported or blocked microphone paths exit with recovery guidance", async () => {
  const source = await sourcePromise;
  const startRecording = between(
    source,
    "const startRecording = useCallback",
    "const handleFile = useCallback",
  );

  assert.match(startRecording, /!navigator\.mediaDevices\?\.getUserMedia/);
  assert.match(startRecording, /typeof MediaRecorder === "undefined"/);
  assert.match(startRecording, /!window\.isSecureContext/);
  assert.match(startRecording, /!microphonePolicyAllows\(\)/);
  assert.match(startRecording, /setShowMicrophoneHelp\(true\)/);
  assert.match(startRecording, /open the studio in a new browser tab/i);
  assert.match(startRecording, /you can still upload an audio file/i);
  assert.match(startRecording, /Still waiting for microphone permission/i);
  assert.match(startRecording, /microphoneRequestRef\.current !== microphoneRequestId/);
});

test("TC-REC-004 finalization is visible and prevents competing capture actions", async () => {
  const source = await sourcePromise;
  const sourceSection = between(
    source,
    '<section className="control-section source-section"',
    '<section className="control-section" aria-labelledby="style-heading">',
  );

  assert.match(sourceSection, /isFinalizingRecording\s*\|\|\s*exportState/);
  assert.match(sourceSection, /isRecording\s*\|\|\s*isFinalizingRecording/);
  assert.match(sourceSection, /Preparing clip/);
  assert.match(sourceSection, /Preparing your recorded clip/);
  assert.match(sourceSection, /role="status"/);
});

test("TC-REC-005 each capture owns its chunks, MIME type, and analyser connection", async () => {
  const source = await sourcePromise;
  const startRecording = between(
    source,
    "const startRecording = useCallback",
    "const handleFile = useCallback",
  );

  assert.match(startRecording, /const chunks: Blob\[\] = \[\]/);
  assert.match(startRecording, /let failed = false/);
  assert.match(startRecording, /const sessionId = recordingSessionRef\.current \+ 1/);
  assert.match(
    startRecording,
    /chunks\.find\(\(chunk\) => chunk\.type\)\?\.type\s*\|\|\s*recorder\.mimeType\s*\|\|\s*mimeType/,
  );
  assert.equal(
    startRecording.match(/createMediaStreamSource\(stream\)/g)?.length,
    1,
    "A take must connect only one microphone source to the analyser",
  );
});

test("TC-REC-006 reset and unmount invalidate late recorder callbacks", async () => {
  const source = await sourcePromise;
  const resetMedia = between(
    source,
    "const resetMedia = useCallback",
    "const exportVideo = useCallback",
  );
  const cleanup = between(
    source,
    "useEffect(() => {\n    return () => {",
    "  }, [closeAudioGraph]);",
  );

  assertOrdered(resetMedia, [
    "microphoneRequestRef.current += 1",
    "recordingSessionRef.current += 1",
    "stopRecording()",
  ]);
  assert.match(cleanup, /microphoneRequestRef\.current \+= 1/);
  assert.match(cleanup, /recordingSessionRef\.current \+= 1/);
  assert.match(cleanup, /micStreamRef\.current\?\.getTracks\(\)/);
});

test("TC-REC-007 finalized browser audio is decoded and normalized to PCM WAV", async () => {
  const source = await sourcePromise;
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

  assert.match(source, /decodeAudioData\s*\(/);
  assert.match(source, /new\s+DataView\s*\(/);
  assert.match(source, /["']RIFF["']/);
  assert.match(source, /["']WAVE["']/);
  assert.match(source, /["']fmt ["']/);
  assert.match(source, /["']data["']/);
  assert.match(source, /setInt16\s*\(/);
  assert.match(source, /["']audio\/wav["']/);

  const blobIndex = stopEvent.search(/const\s+blob\s*=/);
  const normalizeIndex = stopEvent.search(
    /await\s+\w*(?:recording|wav|decode|normaliz|prepare)\w*\(\s*blob\b/i,
  );
  const objectUrlIndex = stopEvent.indexOf("URL.createObjectURL(recordingFile)");
  const transcriptionIndex = stopEvent.indexOf(
    "await transcribeAudio(recordingFile)",
  );

  assert.ok(blobIndex >= 0, "Expected the finalized MediaRecorder Blob");
  assert.ok(
    normalizeIndex > blobIndex,
    "The finalized Blob must be decoded and converted to WAV before use",
  );
  assert.ok(
    objectUrlIndex > normalizeIndex && transcriptionIndex > objectUrlIndex,
    "The same normalized recordingFile must power playback and transcription",
  );
  const applyIndex = stopEvent.indexOf("await applyMediaUrl(");
  const applyMediaCall = stopEvent.slice(applyIndex, transcriptionIndex);
  assert.doesNotMatch(
    applyMediaCall,
    /capturedDuration/,
    "Wall-clock recording time is not proof of decoded media duration",
  );
  assert.match(
    applyMediaCall,
    /(?:decoded|normalized|wav)\w*\.duration|\b(?:decoded|normalized|wav|audio)Duration\b/i,
    "Playback duration must come from decoded audio",
  );
});

test("TC-REC-008 near-silent recordings stop before playback and transcription", async () => {
  const source = await sourcePromise;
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

  assert.match(
    source,
    /MIN_(?:AUDIBLE|RECORDING)_RMS|(?:RMS|SILENCE)_THRESHOLD|\.peak\s*<\s*0?\.\d+[\s\S]{0,120}\.rms\s*<\s*0?\.\d+/,
  );
  assert.match(source, /Math\.sqrt\s*\(/);
  assert.match(source, /near(?:ly)?Silent|isSilent|\.peak[\s\S]{0,120}\.rms/i);
  assert.match(
    stopEvent,
    /if\s*\([^)]*(?:silent|rms)[^)]*\)\s*\{[\s\S]{0,700}setError\s*\([\s\S]{0,350}return;/i,
    "Near-silent PCM must produce an actionable error and return early",
  );

  const silenceGuardIndex = stopEvent.search(/if\s*\([^)]*(?:silent|rms)/i);
  const objectUrlIndex = stopEvent.indexOf("URL.createObjectURL(recordingFile)");
  const transcriptionIndex = stopEvent.indexOf("transcribeAudio(recordingFile)");
  assert.ok(
    silenceGuardIndex >= 0 &&
      objectUrlIndex > silenceGuardIndex &&
      transcriptionIndex > silenceGuardIndex,
    "Silence guard must prevent playback and misleading transcription",
  );
});

test("TC-REC-009 audio decode failures are surfaced by the player", async () => {
  const source = await sourcePromise;
  const audioElement = between(source, "      <audio", "      />");

  assert.match(audioElement, /onError=\{/);
  assert.match(audioElement, /setIsPlaying\(false\)/);
  assert.match(audioElement, /setError\s*\(/);
  assert.match(audioElement, /play|decode|audio/i);
});

test("TC-REC-010 recorded WAV is genuinely resampled to 16 kHz mono PCM", async () => {
  const source = await sourcePromise;
  const resampler = between(
    source,
    "async function resampleRecordingForWhisper",
    "async function normalizeRecordingAsWave",
  );
  const normalizer = between(
    source,
    "async function normalizeRecordingAsWave",
    "function getSupportedVideoMimeType",
  );
  const encoder = between(
    source,
    "function encodeAudioBufferAsWave",
    "async function resampleRecordingForWhisper",
  );

  assert.match(
    source,
    /const\s+WHISPER_RECORDING_SAMPLE_RATE\s*=\s*16_?000\b/,
    "Whisper recordings must have one canonical 16 kHz sample rate",
  );
  assert.match(
    resampler,
    /new\s+OfflineAudioContext\s*\(\s*1\s*,[\s\S]*?WHISPER_RECORDING_SAMPLE_RATE\s*,?\s*\)/,
    "The decoded recording must be rendered as one 16 kHz channel",
  );
  assert.match(
    resampler,
    /audioBuffer\.duration\s*\*\s*WHISPER_RECORDING_SAMPLE_RATE/,
    "The resampled frame count must preserve the decoded duration",
  );
  assert.match(resampler, /offlineContext\.startRendering\s*\(\s*\)/);
  assert.match(
    normalizer,
    /await\s+resampleRecordingForWhisper\s*\(\s*decodedAudio\s*\)[\s\S]*encodeAudioBufferAsWave\s*\(\s*\w+\s*\)/,
    "The WAV encoder must receive the rendered 16 kHz mono buffer",
  );

  assert.match(
    encoder,
    /setUint16\s*\(\s*22\s*,\s*1\s*,\s*true\s*\)/,
    "The WAV header must declare one channel",
  );
  assert.match(
    encoder,
    /setUint32\s*\(\s*24\s*,\s*audioBuffer\.sampleRate\s*,\s*true\s*\)/,
    "The WAV header sample rate must come from the resampled buffer",
  );
  assert.match(
    encoder,
    /setUint16\s*\(\s*34\s*,\s*16\s*,\s*true\s*\)/,
    "The WAV payload must remain 16-bit PCM",
  );
});
