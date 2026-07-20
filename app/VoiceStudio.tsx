"use client";

import {
  ChangeEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AudioLines,
  Check,
  ChevronRight,
  CircleStop,
  Download,
  FileAudio,
  LoaderCircle,
  Mic,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Upload,
} from "lucide-react";
import {
  AudioFeatures,
  drawVoiceFrame,
  VisualStyle,
} from "./lib/voice-bloom";

type AspectRatio = "portrait" | "square" | "landscape";
type MotionLevel = "calm" | "balanced" | "energetic";
type ExportState = "idle" | "preparing" | "recording" | "done";
type TranscriptionState =
  | "idle"
  | "transcribing"
  | "ready"
  | "error";

interface TranscriptWord {
  word: string;
  start: number;
  end: number;
}

interface TranscriptCue {
  id: string;
  start: number;
  end: number;
  text: string;
}

interface LocalWhisperChunk {
  text: string;
  timestamp: [number, number];
}

interface LocalWhisperStatusMessage {
  type: "status";
  requestId: number;
  phase: "loading" | "transcribing" | "fallback";
  message: string;
  progress?: number;
  device?: "webgpu" | "wasm";
}

interface LocalWhisperResultMessage {
  type: "result";
  requestId: number;
  text: string;
  language?: string;
  chunks: LocalWhisperChunk[];
  duration: number;
  device: "webgpu" | "wasm";
}

interface LocalWhisperErrorMessage {
  type: "error";
  requestId: number;
  error: string;
}

type LocalWhisperMessage =
  | LocalWhisperStatusMessage
  | LocalWhisperResultMessage
  | LocalWhisperErrorMessage;

interface TranscriptionProgress {
  message: string;
  progress: number | null;
  device: "webgpu" | "wasm" | null;
}

const DEFAULT_TRANSCRIPT =
  "The most powerful stories often begin as nothing more than a voice. Give an idea room to breathe, and people will lean in to hear what comes next.";
const INVISIBLE_CAPTION = "\u200C";
const WHISPER_SAMPLE_RATE = 16_000;

const ASPECTS: Array<{
  id: AspectRatio;
  label: string;
  dimensions: string;
}> = [
  { id: "portrait", label: "9:16", dimensions: "1080 × 1920" },
  { id: "square", label: "1:1", dimensions: "1080 × 1080" },
  { id: "landscape", label: "16:9", dimensions: "1920 × 1080" },
];

const STYLE_OPTIONS: Array<{
  id: VisualStyle;
  name: string;
  description: string;
}> = [
  { id: "aura", name: "Aurora field", description: "Layered & luminous" },
  { id: "editorial", name: "Editorial", description: "Clear & considered" },
  { id: "quote", name: "Kinetic quote", description: "Angular & cinematic" },
];

const MOTION_OPTIONS: Array<{ id: MotionLevel; label: string; value: number }> = [
  { id: "calm", label: "Calm", value: 0.62 },
  { id: "balanced", label: "Balanced", value: 1 },
  { id: "energetic", label: "Energetic", value: 1.42 },
];

const canvasSizes: Record<AspectRatio, { width: number; height: number }> = {
  portrait: { width: 540, height: 960 },
  square: { width: 800, height: 800 },
  landscape: { width: 960, height: 540 },
};

function formatTime(value: number) {
  if (!Number.isFinite(value) || value < 0) return "0:00";
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function countTranscriptWords(text: string) {
  const content = text.trim();
  if (!content) return 0;

  if ("Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
    return Array.from(segmenter.segment(content)).filter(
      (segment) => segment.isWordLike,
    ).length;
  }

  return content.split(/\s+/).filter(Boolean).length;
}

function chunkTranscript(text: string) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return ["Your words will live here."];

  const phrases: string[] = [];
  let phrase: string[] = [];

  words.forEach((word, index) => {
    phrase.push(word);
    const endsThought = /[.!?,;:]$/.test(word);
    const isLast = index === words.length - 1;
    if ((phrase.length >= 4 && endsThought) || phrase.length >= 7 || isLast) {
      phrases.push(phrase.join(" "));
      phrase = [];
    }
  });

  return phrases;
}

function buildEvenCues(
  text: string,
  durationHint = 0,
  idPrefix = "fallback",
): TranscriptCue[] {
  const phrases = chunkTranscript(text);
  const duration =
    durationHint > 0 ? durationHint : Math.max(phrases.length * 4.2, 12);

  return phrases.map((phrase, index) => ({
    id: `${idPrefix}-${index}`,
    start: (duration * index) / phrases.length,
    end: (duration * (index + 1)) / phrases.length,
    text: phrase,
  }));
}

function buildTimedCues(
  words: TranscriptWord[] | undefined,
  fallbackText: string,
  durationHint = 0,
): TranscriptCue[] {
  const timedWords = (words ?? []).filter(
    (word) =>
      word.word.trim() &&
      Number.isFinite(word.start) &&
      Number.isFinite(word.end) &&
      word.end >= word.start,
  );

  if (!timedWords.length) {
    if (!fallbackText.trim()) return [];
    return buildEvenCues(fallbackText, durationHint);
  }

  const cues: TranscriptCue[] = [];
  let buffer: TranscriptWord[] = [];

  timedWords.forEach((word, index) => {
    buffer.push(word);
    const cueDuration = word.end - buffer[0].start;
    const endsThought = /[.!?…,:;]$/.test(word.word.trim());
    const isLast = index === timedWords.length - 1;
    const shouldClose =
      (buffer.length >= 4 && endsThought) ||
      buffer.length >= 7 ||
      cueDuration >= 3.2 ||
      isLast;

    if (!shouldClose) return;

    const cueText = joinTimedWords(buffer);
    cues.push({
      id: `timed-${cues.length}`,
      start: Math.max(0, buffer[0].start),
      end: Math.max(buffer[0].start + 0.2, word.end),
      text: cueText,
    });
    buffer = [];
  });

  return cues;
}

function joinTimedWords(words: TranscriptWord[]) {
  const cjkCharacter = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
  const attachingPunctuation =
    /^[,.!?;:，。！？；：、…)}\]》」』”’%]/;

  return words.reduce((text, item) => {
    const word = item.word.trim();
    if (!word) return text;
    if (!text) return word;

    const previousCharacter = text.at(-1) ?? "";
    const shouldAttach =
      attachingPunctuation.test(word) ||
      (cjkCharacter.test(previousCharacter) && cjkCharacter.test(word[0]));

    return `${text}${shouldAttach ? "" : " "}${word}`;
  }, "");
}

function wordsFromWhisperChunks(chunks: LocalWhisperChunk[]) {
  return chunks.flatMap((chunk) => {
    const [start, end] = chunk.timestamp;
    if (
      !chunk.text.trim() ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end < start
    ) {
      return [];
    }

    return [{ word: chunk.text, start, end }];
  });
}

function buildBlankCues(durationHint: number): TranscriptCue[] {
  const duration = Math.max(4, durationHint || 12);
  const cueCount = Math.min(24, Math.max(1, Math.ceil(duration / 4)));

  return Array.from({ length: cueCount }, (_, index) => ({
    id: `manual-${index}`,
    start: (duration * index) / cueCount,
    end: (duration * (index + 1)) / cueCount,
    text: "",
  }));
}

function captionAtTime(cues: TranscriptCue[], time: number) {
  return (
    cues.find((cue) => time >= cue.start - 0.04 && time <= cue.end + 0.1)
      ?.text || INVISIBLE_CAPTION
  );
}

function formatCueTime(value: number) {
  const rounded = Math.round(Math.max(0, value) * 10) / 10;
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded - minutes * 60;
  return `${minutes}:${seconds.toFixed(1).padStart(4, "0")}`;
}

function audioExtensionForType(type: string) {
  if (type.includes("mp4") || type.includes("m4a")) return "m4a";
  if (type.includes("ogg")) return "ogg";
  if (type.includes("wav")) return "wav";
  if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
  return "webm";
}

async function decodeAudioForWhisper(file: File) {
  const AudioContextClass =
    window.AudioContext ||
    (window as typeof window & { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioContextClass) {
    throw new Error("Audio decoding is not supported in this browser.");
  }

  const decodingContext = new AudioContextClass();
  let decoded: AudioBuffer;
  try {
    decoded = await decodingContext.decodeAudioData(await file.arrayBuffer());
  } finally {
    await decodingContext.close().catch(() => undefined);
  }

  const frameCount = Math.max(
    1,
    Math.ceil(decoded.duration * WHISPER_SAMPLE_RATE),
  );
  const resamplingContext = new OfflineAudioContext(
    1,
    frameCount,
    WHISPER_SAMPLE_RATE,
  );
  const source = resamplingContext.createBufferSource();
  source.buffer = decoded;
  source.connect(resamplingContext.destination);
  source.start();
  const rendered = await resamplingContext.startRendering();

  return {
    audio: new Float32Array(rendered.getChannelData(0)),
    duration: rendered.duration,
  };
}

function getSupportedAudioMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  return (
    [
      "audio/webm;codecs=opus",
      "audio/mp4",
      "audio/webm",
    ].find((type) => MediaRecorder.isTypeSupported(type)) ?? ""
  );
}

function getSupportedVideoMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  return (
    [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ].find((type) => MediaRecorder.isTypeSupported(type)) ?? ""
  );
}

function microphonePolicyAllows() {
  const policyDocument = document as Document & {
    featurePolicy?: { allowsFeature: (feature: string) => boolean };
    permissionsPolicy?: { allowsFeature: (feature: string) => boolean };
  };
  const policy =
    policyDocument.permissionsPolicy ?? policyDocument.featurePolicy;
  try {
    return policy?.allowsFeature("microphone") ?? true;
  } catch {
    return true;
  }
}

export function VoiceStudio() {
  const [style, setStyle] = useState<VisualStyle>("aura");
  const [aspect, setAspect] = useState<AspectRatio>("portrait");
  const [motion, setMotion] = useState<MotionLevel>("balanced");
  const [transcriptCues, setTranscriptCues] = useState<TranscriptCue[]>([]);
  const [transcriptionState, setTranscriptionState] =
    useState<TranscriptionState>("idle");
  const [transcriptionError, setTranscriptionError] = useState<string | null>(
    null,
  );
  const [transcriptionLanguage, setTranscriptionLanguage] = useState<
    string | null
  >(null);
  const [transcriptionProgress, setTranscriptionProgress] =
    useState<TranscriptionProgress>({
      message: "Preparing local Whisper",
      progress: null,
      device: null,
    });
  const [isEditingTranscript, setIsEditingTranscript] = useState(false);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [sourceName, setSourceName] = useState("Sample thought");
  const [sourceKind, setSourceKind] = useState<"demo" | "upload" | "recording">(
    "demo",
  );
  const [isRecording, setIsRecording] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isRequestingMic, setIsRequestingMic] = useState(false);
  const [isFinalizingRecording, setIsFinalizingRecording] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [recordingTime, setRecordingTime] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showMicrophoneHelp, setShowMicrophoneHelp] = useState(false);
  const [exportState, setExportState] = useState<ExportState>("idle");
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const mediaDestinationRef = useRef<MediaStreamAudioDestinationNode | null>(
    null,
  );
  const micStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const sourceFileRef = useRef<File | null>(null);
  const transcriptionRequestRef = useRef(0);
  const transcriptionWorkerRef = useRef<Worker | null>(null);
  const transcriptionBusyRef = useRef(false);
  const transcriptionCancelRef = useRef<(() => void) | null>(null);
  const microphoneRequestRef = useRef(0);
  const microphoneWaitTimerRef = useRef<number | null>(null);
  const recordingSessionRef = useRef(0);
  const recordingStartedRef = useRef(0);
  const previousMediaUrlRef = useRef<string | null>(null);
  const previousRmsRef = useRef(0);

  const demoCues = useMemo(
    () => buildEvenCues(DEFAULT_TRANSCRIPT, 18, "demo"),
    [],
  );
  const transcriptWordCount = useMemo(
    () =>
      transcriptCues.reduce(
        (total, cue) => total + countTranscriptWords(cue.text),
        0,
      ),
    [transcriptCues],
  );
  const activeCueId = useMemo(
    () =>
      transcriptCues.find(
        (cue) =>
          currentTime >= cue.start - 0.04 && currentTime <= cue.end + 0.1,
      )?.id ?? null,
    [currentTime, transcriptCues],
  );
  const selectedMotion =
    MOTION_OPTIONS.find((option) => option.id === motion)?.value ?? 1;
  const selectedAspect = ASPECTS.find((item) => item.id === aspect)!;

  const closeAudioGraph = useCallback(async () => {
    analyserRef.current = null;
    mediaSourceRef.current = null;
    mediaDestinationRef.current = null;
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context && context.state !== "closed") {
      await context.close().catch(() => undefined);
    }
  }, []);

  const ensureBaseAudioGraph = useCallback(() => {
    if (!audioContextRef.current || audioContextRef.current.state === "closed") {
      const AudioContextClass =
        window.AudioContext ||
        (window as typeof window & { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioContextClass) {
        throw new Error("Live audio analysis is not supported in this browser.");
      }

      const context = new AudioContextClass();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.84;
      const destination = context.createMediaStreamDestination();

      audioContextRef.current = context;
      analyserRef.current = analyser;
      mediaDestinationRef.current = destination;
    }

    return audioContextRef.current;
  }, []);

  const ensurePlaybackGraph = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) throw new Error("The audio player is not ready yet.");

    const context = ensureBaseAudioGraph();
    if (!mediaSourceRef.current) {
      const source = context.createMediaElementSource(audio);
      source.connect(analyserRef.current!);
      source.connect(context.destination);
      source.connect(mediaDestinationRef.current!);
      mediaSourceRef.current = source;
    }

    await context.resume();
  }, [ensureBaseAudioGraph]);

  const stopPlayback = useCallback(() => {
    const audio = audioRef.current;
    if (audio) audio.pause();
    setIsPlaying(false);
  }, []);

  const applyMediaUrl = useCallback(
    async (
      url: string,
      name: string,
      kind: "upload" | "recording",
      durationHint = 0,
    ) => {
      stopPlayback();
      if (previousMediaUrlRef.current) {
        URL.revokeObjectURL(previousMediaUrlRef.current);
      }
      previousMediaUrlRef.current = url;
      setMediaUrl(url);
      setSourceName(name);
      setSourceKind(kind);
      setCurrentTime(0);
      setDuration(durationHint);
      setExportNotice(null);
      setExportState("idle");
    },
    [stopPlayback],
  );

  const transcribeAudio = useCallback(async (file: File) => {
    sourceFileRef.current = file;
    const requestId = transcriptionRequestRef.current + 1;
    transcriptionRequestRef.current = requestId;

    transcriptionCancelRef.current?.();
    transcriptionCancelRef.current = null;
    if (transcriptionBusyRef.current) {
      transcriptionWorkerRef.current?.terminate();
      transcriptionWorkerRef.current = null;
    }
    transcriptionBusyRef.current = true;

    setTranscriptCues([]);
    setTranscriptionLanguage(null);
    setTranscriptionError(null);
    setTranscriptionProgress({
      message: "Decoding audio on this device",
      progress: null,
      device: null,
    });
    setIsEditingTranscript(false);
    setExportNotice(null);
    setTranscriptionState("transcribing");

    let stage: "decoding" | "model" = "decoding";
    let activeWorker: Worker | null = null;

    try {
      const decoded = await decodeAudioForWhisper(file);
      if (transcriptionRequestRef.current !== requestId) return;

      if (decoded.duration < 0.2) {
        throw new Error("The audio clip is empty or too short to transcribe.");
      }

      setDuration(decoded.duration);
      setTranscriptionProgress({
        message: "Starting local Whisper",
        progress: null,
        device: null,
      });
      stage = "model";

      activeWorker = transcriptionWorkerRef.current;
      if (!activeWorker) {
        activeWorker = new Worker(
          new URL("./lib/local-whisper.worker.ts", import.meta.url),
          { type: "module" },
        );
        transcriptionWorkerRef.current = activeWorker;
      }

      const result = await new Promise<LocalWhisperResultMessage>(
        (resolve, reject) => {
          let cancelRequest: (() => void) | null = null;
          const handleMessage = (event: MessageEvent<LocalWhisperMessage>) => {
            const message = event.data;
            if (message.requestId !== requestId) return;

            if (message.type === "status") {
              const progress =
                typeof message.progress === "number"
                  ? Math.max(0, Math.min(100, message.progress))
                  : null;
              setTranscriptionProgress({
                message: message.message,
                progress,
                device: message.device ?? null,
              });
              return;
            }

            cleanup();
            if (message.type === "result") resolve(message);
            else reject(new Error(message.error));
          };
          const handleError = (event: ErrorEvent) => {
            cleanup();
            reject(new Error(event.message || "The local Whisper worker stopped."));
          };
          const cleanup = () => {
            activeWorker?.removeEventListener("message", handleMessage);
            activeWorker?.removeEventListener("error", handleError);
            if (transcriptionCancelRef.current === cancelRequest) {
              transcriptionCancelRef.current = null;
            }
          };

          cancelRequest = () => {
            cleanup();
            reject(new DOMException("Local transcription cancelled.", "AbortError"));
          };
          transcriptionCancelRef.current = cancelRequest;

          activeWorker?.addEventListener("message", handleMessage);
          activeWorker?.addEventListener("error", handleError);
          activeWorker?.postMessage(
            {
              type: "transcribe",
              requestId,
              audio: decoded.audio,
              duration: decoded.duration,
            },
            [decoded.audio.buffer],
          );
        },
      );

      if (transcriptionRequestRef.current !== requestId) return;
      const cues = buildTimedCues(
        wordsFromWhisperChunks(result.chunks),
        result.text,
        result.duration,
      );
      if (!cues.length) {
        setTranscriptionState("error");
        setTranscriptionError(
          "No speech was detected. Try a clearer recording or another audio file.",
        );
        return;
      }

      setTranscriptCues(cues);
      setTranscriptionLanguage(result.language ?? null);
      setDuration(result.duration);
      setTranscriptionProgress({
        message: "Local transcription complete",
        progress: 100,
        device: result.device,
      });
      setTranscriptionState("ready");
      setExportNotice(
        "Timed captions are synced. Your audio was transcribed on this device.",
      );
    } catch (transcriptionFailure) {
      if (transcriptionRequestRef.current !== requestId) return;
      if (
        transcriptionFailure instanceof DOMException &&
        transcriptionFailure.name === "AbortError"
      ) {
        return;
      }
      if (
        activeWorker &&
        transcriptionWorkerRef.current === activeWorker
      ) {
        activeWorker.terminate();
        transcriptionWorkerRef.current = null;
      }
      setTranscriptionState("error");
      setTranscriptionError(
        stage === "decoding"
          ? "This browser could not decode the audio. Try MP3, WAV, M4A, or WebM."
          : "Local Whisper could not finish. On the first run, stay online while the model downloads, then try again.",
      );
      if (transcriptionFailure instanceof Error) {
        console.error("Local Whisper transcription failed:", transcriptionFailure);
      }
    } finally {
      if (transcriptionRequestRef.current === requestId) {
        transcriptionBusyRef.current = false;
      }
    }
  }, []);

  const stopRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      setIsFinalizingRecording(true);
      recorder.stop();
    }
    setIsRecording(false);
  }, []);

  const startRecording = useCallback(async () => {
    const previousSourceName = sourceName;
    const previousSourceKind = sourceKind;
    setError(null);
    setShowMicrophoneHelp(false);
    setExportNotice(null);
    if (!window.isSecureContext) {
      setError(
        "Microphone recording requires a secure browser page. Open the published HTTPS site, or upload an audio file.",
      );
      setShowMicrophoneHelp(true);
      return;
    }
    if (!microphonePolicyAllows()) {
      setError(
        "This embedded preview blocks microphone access. Open the studio in a new tab, then start recording there.",
      );
      setShowMicrophoneHelp(true);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(
        "This browser view cannot access a microphone. Open the studio in a new browser tab, or upload an audio file instead.",
      );
      setShowMicrophoneHelp(true);
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      setError(
        "Audio recording is not supported in this browser. You can still upload an audio file.",
      );
      return;
    }

    setIsRequestingMic(true);
    setIsFinalizingRecording(false);
    stopPlayback();
    const microphoneRequestId = microphoneRequestRef.current + 1;
    microphoneRequestRef.current = microphoneRequestId;
    if (microphoneWaitTimerRef.current !== null) {
      window.clearTimeout(microphoneWaitTimerRef.current);
    }
    microphoneWaitTimerRef.current = window.setTimeout(() => {
      if (microphoneRequestRef.current !== microphoneRequestId) return;
      setError(
        "Still waiting for microphone permission. Check for a browser or macOS prompt, open the studio in a new tab, or upload an audio file.",
      );
      setShowMicrophoneHelp(true);
    }, 8_000);

    try {
      let visualizationContext: AudioContext | null = null;
      try {
        visualizationContext = ensureBaseAudioGraph();
        void visualizationContext.resume().catch(() => undefined);
      } catch {
        // Recording still works when this browser cannot run the live visualizer.
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          autoGainControl: true,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      if (microphoneRequestRef.current !== microphoneRequestId) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      setError(null);
      setShowMicrophoneHelp(false);
      micStreamRef.current = stream;
      transcriptionRequestRef.current += 1;
      transcriptionCancelRef.current?.();
      transcriptionCancelRef.current = null;
      if (transcriptionBusyRef.current) {
        transcriptionWorkerRef.current?.terminate();
        transcriptionWorkerRef.current = null;
        transcriptionBusyRef.current = false;
      }
      sourceFileRef.current = null;
      setTranscriptCues([]);
      setTranscriptionState("idle");
      setTranscriptionError(null);
      setTranscriptionLanguage(null);
      setIsEditingTranscript(false);

      const mimeType = getSupportedAudioMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      const chunks: Blob[] = [];
      const startedAt = performance.now();
      const sessionId = recordingSessionRef.current + 1;
      let failed = false;
      let microphoneSource: MediaStreamAudioSourceNode | null = null;

      if (visualizationContext && analyserRef.current) {
        try {
          microphoneSource =
            visualizationContext.createMediaStreamSource(stream);
          microphoneSource.connect(analyserRef.current);
        } catch {
          // Keep recording even if real-time audio analysis is unavailable.
        }
      }

      recordingSessionRef.current = sessionId;
      recorderRef.current = recorder;
      recordingStartedRef.current = startedAt;
      setRecordingTime(0);

      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size) chunks.push(event.data);
      });

      recorder.addEventListener("stop", async () => {
        const capturedDuration = Math.max(
          0,
          (performance.now() - startedAt) / 1000,
        );
        stream.getTracks().forEach((track) => track.stop());
        microphoneSource?.disconnect();
        if (recordingSessionRef.current !== sessionId) return;
        micStreamRef.current = null;
        recorderRef.current = null;
        setIsRecording(false);
        if (failed) {
          setIsFinalizingRecording(false);
          return;
        }
        const type =
          chunks.find((chunk) => chunk.type)?.type ||
          recorder.mimeType ||
          mimeType;
        const blob = type ? new Blob(chunks, { type }) : new Blob(chunks);
        if (blob.size < 128) {
          setIsFinalizingRecording(false);
          setError(
            "The browser created an empty recording. Check that the microphone is active, then try again—or upload an audio file.",
          );
          setSourceName(previousSourceName);
          setSourceKind(previousSourceKind);
          return;
        }
        const url = URL.createObjectURL(blob);
        const recordingFile = new File(
          [blob],
          `voice-recording.${audioExtensionForType(type)}`,
          { type: type || "audio/webm" },
        );
        await applyMediaUrl(
          url,
          "Fresh recording",
          "recording",
          capturedDuration,
        );
        setIsFinalizingRecording(false);
        setExportNotice("Recording ready. Creating timed captions…");
        await transcribeAudio(recordingFile);
      });

      recorder.addEventListener("error", () => {
        failed = true;
        stream.getTracks().forEach((track) => track.stop());
        microphoneSource?.disconnect();
        if (recordingSessionRef.current !== sessionId) return;
        micStreamRef.current = null;
        recorderRef.current = null;
        setIsRecording(false);
        setIsFinalizingRecording(false);
        setError(
          "Recording stopped unexpectedly. Your transcript and visual settings are still here, so you can try again.",
        );
        setSourceName(previousSourceName);
        setSourceKind(previousSourceKind);
      });

      recorder.start();
      setSourceKind("recording");
      setSourceName("Recording live");
      setIsRecording(true);
    } catch (recordingError) {
      if (microphoneRequestRef.current !== microphoneRequestId) return;
      const errorName =
        recordingError instanceof DOMException ? recordingError.name : "";
      const message =
        errorName === "NotAllowedError" || errorName === "SecurityError"
          ? "Microphone access is blocked in this browser view. Allow microphone access, or open the studio in a new tab and try again."
          : errorName === "NotFoundError"
            ? "No microphone was found. Connect an input device, or upload an audio file."
            : errorName === "NotReadableError" || errorName === "AbortError"
              ? "The microphone is busy or unavailable. Close other apps using it, then try again."
              : "I couldn’t start the microphone. Check your input device and try again.";
      setError(message);
      setShowMicrophoneHelp(
        errorName === "NotAllowedError" || errorName === "SecurityError",
      );
      micStreamRef.current?.getTracks().forEach((track) => track.stop());
      micStreamRef.current = null;
      recorderRef.current = null;
      setIsRecording(false);
      setIsFinalizingRecording(false);
    } finally {
      if (microphoneRequestRef.current === microphoneRequestId) {
        if (microphoneWaitTimerRef.current !== null) {
          window.clearTimeout(microphoneWaitTimerRef.current);
          microphoneWaitTimerRef.current = null;
        }
        setIsRequestingMic(false);
      }
    }
  }, [
    applyMediaUrl,
    ensureBaseAudioGraph,
    sourceKind,
    sourceName,
    stopPlayback,
    transcribeAudio,
  ]);

  const handleFile = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      microphoneRequestRef.current += 1;
      if (microphoneWaitTimerRef.current !== null) {
        window.clearTimeout(microphoneWaitTimerRef.current);
        microphoneWaitTimerRef.current = null;
      }
      setIsRequestingMic(false);
      setError(null);
      setShowMicrophoneHelp(false);
      const url = URL.createObjectURL(file);
      await applyMediaUrl(url, file.name, "upload");
      event.target.value = "";
      await transcribeAudio(file);
    },
    [applyMediaUrl, transcribeAudio],
  );

  const togglePlayback = useCallback(async () => {
    if (!mediaUrl || exportState === "recording") return;
    const audio = audioRef.current;
    if (!audio) return;

    if (!audio.paused) {
      audio.pause();
      return;
    }

    setError(null);
    setShowMicrophoneHelp(false);
    setIsFinalizingRecording(false);
    try {
      await ensurePlaybackGraph();
      if (audio.ended) audio.currentTime = 0;
      await audio.play();
    } catch {
      setError("This audio could not be played. Try another MP3, WAV, or M4A file.");
    }
  }, [ensurePlaybackGraph, exportState, mediaUrl]);

  const resetMedia = useCallback(async () => {
    transcriptionRequestRef.current += 1;
    transcriptionCancelRef.current?.();
    transcriptionCancelRef.current = null;
    transcriptionWorkerRef.current?.terminate();
    transcriptionWorkerRef.current = null;
    transcriptionBusyRef.current = false;
    sourceFileRef.current = null;
    microphoneRequestRef.current += 1;
    if (microphoneWaitTimerRef.current !== null) {
      window.clearTimeout(microphoneWaitTimerRef.current);
      microphoneWaitTimerRef.current = null;
    }
    recordingSessionRef.current += 1;
    stopRecording();
    stopPlayback();
    if (previousMediaUrlRef.current) {
      URL.revokeObjectURL(previousMediaUrlRef.current);
      previousMediaUrlRef.current = null;
    }
    setMediaUrl(null);
    setSourceKind("demo");
    setSourceName("Sample thought");
    setDuration(0);
    setCurrentTime(0);
    setRecordingTime(0);
    setError(null);
    setShowMicrophoneHelp(false);
    setTranscriptCues([]);
    setTranscriptionState("idle");
    setTranscriptionError(null);
    setTranscriptionLanguage(null);
    setTranscriptionProgress({
      message: "Preparing local Whisper",
      progress: null,
      device: null,
    });
    setIsEditingTranscript(false);
    setIsRequestingMic(false);
    setIsFinalizingRecording(false);
    setExportState("idle");
    setExportNotice(null);
  }, [stopPlayback, stopRecording]);

  const updateTranscriptCue = useCallback((cueId: string, text: string) => {
    setTranscriptCues((currentCues) =>
      currentCues.map((cue) =>
        cue.id === cueId ? { ...cue, text: text.slice(0, 180) } : cue,
      ),
    );
  }, []);

  const seekToCue = useCallback((cue: TranscriptCue) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = cue.start;
    setCurrentTime(cue.start);
  }, []);

  const retryTranscription = useCallback(() => {
    const file = sourceFileRef.current;
    if (file) void transcribeAudio(file);
  }, [transcribeAudio]);

  const createManualCueTrack = useCallback(() => {
    setTranscriptCues(buildBlankCues(duration));
    setTranscriptionState("ready");
    setTranscriptionError(null);
    setTranscriptionLanguage(null);
    setIsEditingTranscript(true);
    setExportNotice(
      "A manual cue track is ready. Add corrections without changing its timing.",
    );
  }, [duration]);

  const exportVideo = useCallback(async () => {
    const audio = audioRef.current;
    const canvas = canvasRef.current;
    if (!mediaUrl || !audio || !canvas) return;

    setError(null);
    setExportNotice(null);
    setExportState("preparing");

    try {
      if (!("captureStream" in canvas)) {
        throw new Error("Canvas recording is unavailable.");
      }
      await ensurePlaybackGraph();
      const audioTrack = mediaDestinationRef.current?.stream.getAudioTracks()[0];
      if (!audioTrack) throw new Error("The audio export track is unavailable.");

      const canvasStream = canvas.captureStream(30);
      const combinedStream = new MediaStream([
        ...canvasStream.getVideoTracks(),
        audioTrack,
      ]);
      const mimeType = getSupportedVideoMimeType();
      const recorder = mimeType
        ? new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: 8_000_000 })
        : new MediaRecorder(combinedStream);
      const chunks: Blob[] = [];

      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size) chunks.push(event.data);
      });

      const finished = new Promise<void>((resolve, reject) => {
        recorder.addEventListener(
          "stop",
          () => {
            try {
              const blob = new Blob(chunks, {
                type: recorder.mimeType || "video/webm",
              });
              const url = URL.createObjectURL(blob);
              const link = document.createElement("a");
              link.href = url;
              link.download = `living-transcript-${aspect}.webm`;
              document.body.appendChild(link);
              link.click();
              link.remove();
              window.setTimeout(() => URL.revokeObjectURL(url), 2_000);
              resolve();
            } catch (downloadError) {
              reject(downloadError);
            }
          },
          { once: true },
        );
      });

      const stopRecorder = () => {
        if (recorder.state !== "inactive") recorder.stop();
      };

      audio.pause();
      audio.currentTime = 0;
      audio.addEventListener("ended", stopRecorder, { once: true });
      recorder.start(250);
      setExportState("recording");
      await audio.play();
      await finished;
      canvasStream.getTracks().forEach((track) => track.stop());
      setExportState("done");
      setExportNotice("Your reactive WebM preview is ready.");
      window.setTimeout(() => setExportState("idle"), 2_500);
    } catch {
      audio.pause();
      setExportState("idle");
      setError(
        "Video export is not supported by this browser yet. Your audio and design are still safe in the editor.",
      );
    }
  }, [aspect, ensurePlaybackGraph, mediaUrl]);

  useEffect(() => {
    if (!isRecording) return;
    const timer = window.setInterval(() => {
      setRecordingTime((performance.now() - recordingStartedRef.current) / 1000);
    }, 100);
    return () => window.clearInterval(timer);
  }, [isRecording]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height } = canvasSizes[aspect];
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return;
    const prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    let frame = 0;
    let animationFrame = 0;
    const frequencyData = new Uint8Array(256);
    const timeData = new Uint8Array(512);
    const smoothed: AudioFeatures = {
      rms: 0.12,
      low: 0.2,
      mid: 0.16,
      high: 0.1,
      onset: 0,
    };

    const averageRange = (data: Uint8Array, start: number, end: number) => {
      let sum = 0;
      const safeEnd = Math.min(end, data.length);
      for (let index = start; index < safeEnd; index += 1) sum += data[index];
      return sum / Math.max(1, safeEnd - start) / 255;
    };

    const render = (timestamp: number) => {
      frame += 1;
      const analyser = analyserRef.current;
      let features: AudioFeatures;

      if (analyser) {
        analyser.getByteFrequencyData(frequencyData);
        analyser.getByteTimeDomainData(timeData);
        let squareSum = 0;
        for (const sample of timeData) {
          const normalized = (sample - 128) / 128;
          squareSum += normalized * normalized;
        }
        const rms = Math.sqrt(squareSum / timeData.length);
        const low = averageRange(frequencyData, 1, 22);
        const mid = averageRange(frequencyData, 22, 88);
        const high = averageRange(frequencyData, 88, 180);
        const onset = Math.max(0, rms - previousRmsRef.current) * 5;
        previousRmsRef.current = rms;
        features = { rms, low, mid, high, onset };
      } else {
        const seconds = prefersReducedMotion ? 0 : timestamp / 1000;
        const pulse = 0.5 + 0.5 * Math.sin(seconds * 2.15);
        features = {
          rms: 0.09 + pulse * 0.055,
          low: 0.15 + Math.sin(seconds * 1.3) * 0.035,
          mid: 0.13 + Math.sin(seconds * 1.9 + 1.2) * 0.04,
          high: 0.08 + Math.sin(seconds * 2.8 + 0.4) * 0.025,
          onset: frame % 110 === 0 ? 0.18 : 0,
        };
      }

      const smoothing = analyser ? 0.22 : 0.08;
      smoothed.rms += (features.rms - smoothed.rms) * smoothing;
      smoothed.low += (features.low - smoothed.low) * smoothing;
      smoothed.mid += (features.mid - smoothed.mid) * smoothing;
      smoothed.high += (features.high - smoothed.high) * smoothing;
      smoothed.onset += (features.onset - smoothed.onset) * 0.3;

      const audio = audioRef.current;
      const visualTime = isRecording
        ? (timestamp - recordingStartedRef.current) / 1000
        : audio && mediaUrl
          ? audio.currentTime
          : prefersReducedMotion
            ? 0
            : timestamp / 1000;
      const demoDuration = demoCues.at(-1)?.end ?? 18;
      const visualDuration = duration || demoDuration;
      const progress = mediaUrl
        ? Math.min(1, visualTime / Math.max(visualDuration, 0.1))
        : (visualTime % visualDuration) / visualDuration;
      const caption = isRecording
        ? "Listening to your voice…"
        : mediaUrl
          ? transcriptionState === "transcribing"
            ? "Transcribing your voice…"
            : captionAtTime(transcriptCues, visualTime)
          : captionAtTime(demoCues, visualTime % demoDuration);

      drawVoiceFrame(context, {
        width,
        height,
        time: visualTime,
        duration: mediaUrl ? duration : demoDuration,
        features: smoothed,
        style,
        intensity: prefersReducedMotion
          ? Math.min(0.28, selectedMotion)
          : selectedMotion,
        caption,
        speaker:
          sourceKind === "demo"
            ? "MAYA CHEN · THE OPEN ROOM"
            : sourceKind === "recording"
              ? "YOUR VOICE · LIVE TAKE"
              : "YOUR VOICE · IMPORTED AUDIO",
        title: sourceName,
        progress,
      });

      animationFrame = requestAnimationFrame(render);
    };

    animationFrame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animationFrame);
  }, [
    aspect,
    duration,
    demoCues,
    isRecording,
    mediaUrl,
    selectedMotion,
    sourceKind,
    sourceName,
    style,
    transcriptCues,
    transcriptionState,
  ]);

  useEffect(() => {
    return () => {
      transcriptionRequestRef.current += 1;
      transcriptionCancelRef.current?.();
      transcriptionCancelRef.current = null;
      transcriptionWorkerRef.current?.terminate();
      transcriptionWorkerRef.current = null;
      transcriptionBusyRef.current = false;
      microphoneRequestRef.current += 1;
      if (microphoneWaitTimerRef.current !== null) {
        window.clearTimeout(microphoneWaitTimerRef.current);
      }
      recordingSessionRef.current += 1;
      micStreamRef.current?.getTracks().forEach((track) => track.stop());
      if (previousMediaUrlRef.current) {
        URL.revokeObjectURL(previousMediaUrlRef.current);
      }
      void closeAudioGraph();
    };
  }, [closeAudioGraph]);

  const displayTime = isRecording ? recordingTime : currentTime;
  const displayDuration = isRecording ? 0 : duration;
  const playbackProgress = displayDuration
    ? Math.min(100, (displayTime / displayDuration) * 100)
    : 0;
  const localTranscriptionDeviceLabel =
    transcriptionProgress.device === "webgpu"
      ? "WebGPU"
      : transcriptionProgress.device === "wasm"
        ? "WASM"
        : "browser";

  return (
    <main className="studio-shell">
      <header className="studio-header">
        <a className="brand" href="#studio" aria-label="Living Transcript home">
          <span className="brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>
            LIVING <strong>TRANSCRIPT</strong>
          </span>
        </a>

        <nav className="studio-nav" aria-label="Primary navigation">
          <a className="is-active" href="#studio">
            Studio
          </a>
          <a href="#how-it-works">How it works</a>
        </nav>

        <div className="prototype-badge">
          <span aria-hidden="true" /> Prototype 01
        </div>
      </header>

      <section className="studio-workspace" id="studio">
        <div className="preview-column">
          <div className="preview-toolbar">
            <div>
              <span className="toolbar-kicker">Live composition</span>
              <strong>{selectedAspect.dimensions}</strong>
            </div>
            <div className="aspect-picker" aria-label="Video aspect ratio">
              {ASPECTS.map((item) => (
                <button
                  className={aspect === item.id ? "is-selected" : ""}
                  key={item.id}
                  onClick={() => setAspect(item.id)}
                  type="button"
                  aria-pressed={aspect === item.id}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className={`canvas-stage is-${aspect}`}>
            <canvas
              ref={canvasRef}
              aria-label={`Animated ${STYLE_OPTIONS.find((item) => item.id === style)?.name} voice visualization with transcript captions`}
            />
            {isRecording && (
              <div className="recording-pill">
                <span aria-hidden="true" /> REC {formatTime(recordingTime)}
              </div>
            )}
            {sourceKind === "demo" && !isRecording && (
              <div className="demo-pill">Sample scene</div>
            )}
          </div>

          <div className="transport" aria-label="Audio playback controls">
            <button
              className="transport-play"
              type="button"
              onClick={togglePlayback}
              disabled={
                !mediaUrl ||
                isRecording ||
                isFinalizingRecording ||
                exportState === "recording"
              }
              aria-label={isPlaying ? "Pause audio" : "Play audio"}
            >
              {isPlaying ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
            </button>
            <span className="transport-time">{formatTime(displayTime)}</span>
            <label className="transport-track">
              <span className="visually-hidden">Playback position</span>
              <i aria-hidden="true" style={{ width: `${playbackProgress}%` }} />
              <input
                type="range"
                min="0"
                max={displayDuration || 0}
                step="0.01"
                value={Math.min(displayTime, displayDuration || 0)}
                disabled={
                  !mediaUrl ||
                  !displayDuration ||
                  isRecording ||
                  isFinalizingRecording ||
                  exportState === "recording"
                }
                onChange={(event) => {
                  const audio = audioRef.current;
                  if (!audio) return;
                  audio.currentTime = Number(event.target.value);
                  setCurrentTime(audio.currentTime);
                }}
              />
            </label>
            <span className="transport-time">
              {displayDuration ? formatTime(displayDuration) : "—:—"}
            </span>
            <div className="source-status">
              <AudioLines size={15} />
              <span>{sourceName}</span>
            </div>
          </div>
        </div>

        <aside className="control-panel" aria-label="Voice video controls">
          <div className="control-intro">
            <span className="section-number">01 / Shape your voice</span>
            <h1>Make your words visible.</h1>
            <p>
              Record a thought or bring your own audio. The frame responds to
              every pause, pulse, and phrase.
            </p>
          </div>

          <section className="control-section source-section" aria-labelledby="source-heading">
            <div className="section-heading">
              <h2 id="source-heading">Start with audio</h2>
              {mediaUrl && !isRecording && !isFinalizingRecording && (
                <button className="text-button" type="button" onClick={resetMedia}>
                  <RotateCcw size={13} /> Reset
                </button>
              )}
            </div>

            <div className="source-actions">
              <button
                className={`record-button ${isRecording ? "is-recording" : ""}`}
                type="button"
                onClick={isRecording ? stopRecording : startRecording}
                disabled={
                  isRequestingMic ||
                  isFinalizingRecording ||
                  exportState === "recording"
                }
              >
                <span className="action-icon">
                  {isRecording ? <CircleStop size={20} /> : <Mic size={20} />}
                </span>
                <span>
                  <strong>
                    {isRequestingMic
                      ? "Opening mic…"
                      : isFinalizingRecording
                        ? "Preparing clip…"
                      : isRecording
                        ? "Stop recording"
                        : "Start recording"}
                  </strong>
                  <small>
                    {isFinalizingRecording
                      ? "Saving the final audio"
                      : isRecording
                        ? formatTime(recordingTime)
                        : "Use your microphone"}
                  </small>
                </span>
              </button>

              <button
                className="upload-button"
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={
                  isRecording ||
                  isFinalizingRecording ||
                  exportState === "recording"
                }
              >
                <span className="action-icon">
                  <Upload size={20} />
                </span>
                <span>
                  <strong>Upload audio</strong>
                  <small>Common audio formats</small>
                </span>
              </button>
              <input
                ref={fileInputRef}
                className="visually-hidden"
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg"
                onChange={handleFile}
              />
            </div>

            {!mediaUrl && !isRecording && !isFinalizingRecording && (
              <p className="microphone-hint">
                Your browser will ask for microphone access. Recording and
                transcription stay on this device.
              </p>
            )}

            {isFinalizingRecording && (
              <div className="capture-status" role="status">
                <span aria-hidden="true" /> Preparing your recorded clip…
              </div>
            )}

            {mediaUrl && !isRecording && (
              <div className="loaded-source" role="status">
                <span className="loaded-source-icon">
                  <FileAudio size={15} />
                </span>
                <span>
                  <strong>{sourceName}</strong>
                  <small>
                    {transcriptionState === "transcribing"
                      ? "Running local Whisper…"
                      : duration
                        ? formatTime(duration)
                        : "Reading audio…"}
                  </small>
                </span>
                <Check size={16} aria-label="Audio ready" />
              </div>
            )}
          </section>

          <section className="control-section" aria-labelledby="style-heading">
            <div className="section-heading">
              <h2 id="style-heading">Visual language</h2>
              <span>3 directions</span>
            </div>
            <div className="style-grid">
              {STYLE_OPTIONS.map((option) => (
                <button
                  type="button"
                  key={option.id}
                  className={`style-card style-${option.id} ${style === option.id ? "is-selected" : ""}`}
                  onClick={() => setStyle(option.id)}
                  aria-pressed={style === option.id}
                >
                  <span className="style-swatch" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <strong>{option.name}</strong>
                  <small>{option.description}</small>
                  {style === option.id && <Check className="style-check" size={13} />}
                </button>
              ))}
            </div>

            <div className="motion-row">
              <span>Motion</span>
              <div className="motion-picker" aria-label="Motion intensity">
                {MOTION_OPTIONS.map((option) => (
                  <button
                    type="button"
                    key={option.id}
                    onClick={() => setMotion(option.id)}
                    className={motion === option.id ? "is-selected" : ""}
                    aria-pressed={motion === option.id}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="control-section transcript-section" aria-labelledby="transcript-heading">
            <div className="section-heading">
              <h2 id="transcript-heading">Timed transcript</h2>
              {transcriptionState === "ready" ? (
                <button
                  className="text-button"
                  type="button"
                  onClick={() => setIsEditingTranscript((current) => !current)}
                >
                  <Pencil size={12} />
                  {isEditingTranscript ? "Done editing" : "Edit captions"}
                </button>
              ) : (
                <span>
                  {transcriptionState === "transcribing"
                    ? "Listening…"
                    : mediaUrl
                      ? "Awaiting captions"
                      : "Audio first"}
                </span>
              )}
            </div>

            {!mediaUrl && !isRecording && (
              <div className="transcript-empty">
                <span className="transcript-state-icon" aria-hidden="true">
                  <Sparkles size={17} />
                </span>
                <div>
                  <strong>Captions arrive with your audio</strong>
                  <p>
                    Upload or record first. Local Whisper creates word-timed
                    cues without uploading your audio. The first run downloads
                    the model; later runs use the browser cache.
                  </p>
                </div>
              </div>
            )}

            {isRecording && (
              <div className="transcript-processing" role="status">
                <span className="live-listening-dot" aria-hidden="true" />
                <div>
                  <strong>Listening to your take</strong>
                  <p>Timed captions will be generated when you stop.</p>
                </div>
              </div>
            )}

            {!isRecording && transcriptionState === "transcribing" && (
              <div className="transcript-processing" role="status">
                <LoaderCircle className="is-spinning" size={18} aria-hidden="true" />
                <div>
                  <strong>{transcriptionProgress.message}</strong>
                  <p>
                    {transcriptionProgress.progress !== null
                      ? `${Math.round(transcriptionProgress.progress)}% · `
                      : ""}
                    Local {localTranscriptionDeviceLabel} · audio stays on this
                    device
                  </p>
                  <span
                    className={`local-model-progress ${transcriptionProgress.progress === null ? "is-indeterminate" : ""}`}
                    aria-hidden="true"
                  >
                    <i
                      style={{
                        width: `${transcriptionProgress.progress ?? 36}%`,
                      }}
                    />
                  </span>
                </div>
              </div>
            )}

            {!isRecording && transcriptionState === "error" && (
                <div className="transcript-empty is-warning" role="status">
                  <span className="transcript-state-icon" aria-hidden="true">
                    <AudioLines size={17} />
                  </span>
                  <div>
                    <strong>Local Whisper needs another pass</strong>
                    <p>{transcriptionError}</p>
                    {mediaUrl && (
                      <div className="transcript-fallback-actions">
                        <button
                          className="text-button transcript-retry"
                          type="button"
                          onClick={retryTranscription}
                        >
                          <RefreshCw size={12} /> Try transcription again
                        </button>
                        <button
                          className="text-button transcript-retry"
                          type="button"
                          onClick={createManualCueTrack}
                        >
                          <Pencil size={12} /> Create manual cue track
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

            {!isRecording &&
              mediaUrl &&
              transcriptionState === "idle" && (
                <div className="transcript-processing" role="status">
                  <LoaderCircle className="is-spinning" size={18} aria-hidden="true" />
                  <div>
                    <strong>Preparing audio locally</strong>
                    <p>The local Whisper worker will begin in a moment.</p>
                  </div>
                </div>
              )}

            {transcriptionState === "ready" && transcriptCues.length > 0 && (
              <>
                <div
                  className={`caption-timeline ${isEditingTranscript ? "is-editing" : ""}`}
                  aria-label="Synced subtitle cues"
                >
                  {transcriptCues.map((cue, index) => (
                    <div
                      className={`caption-cue ${activeCueId === cue.id ? "is-active" : ""}`}
                      key={cue.id}
                    >
                      <button
                        className="cue-time"
                        type="button"
                        onClick={() => seekToCue(cue)}
                        aria-label={`Jump to caption ${index + 1} at ${formatCueTime(cue.start)}`}
                      >
                        <span>{formatCueTime(cue.start)}</span>
                        <i aria-hidden="true" />
                        <span>{formatCueTime(cue.end)}</span>
                      </button>
                      {isEditingTranscript ? (
                        <textarea
                          value={cue.text}
                          rows={2}
                          maxLength={180}
                          aria-label={`Edit caption ${index + 1}`}
                          onFocus={() => seekToCue(cue)}
                          onChange={(event) =>
                            updateTranscriptCue(cue.id, event.target.value)
                          }
                        />
                      ) : (
                        <button
                          className="cue-text"
                          type="button"
                          onClick={() => seekToCue(cue)}
                        >
                          {cue.text || <em>Empty caption</em>}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="transcript-meta">
                  <span>
                    <Sparkles size={11} /> {transcriptWordCount} words ·{" "}
                    {transcriptCues.length} timed cues
                    {transcriptionLanguage
                      ? ` · ${transcriptionLanguage.toUpperCase()}`
                      : ""}
                    {` · Local ${localTranscriptionDeviceLabel}`}
                  </span>
                  <button
                    className="text-button"
                    type="button"
                    onClick={retryTranscription}
                  >
                    <RefreshCw size={11} /> Re-transcribe
                  </button>
                </div>
              </>
            )}
          </section>

          {error && (
            <div className="inline-message is-error" role="alert">
              <span>{error}</span>
              {showMicrophoneHelp && (
                <a
                  href="/"
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => {
                    microphoneRequestRef.current += 1;
                    if (microphoneWaitTimerRef.current !== null) {
                      window.clearTimeout(microphoneWaitTimerRef.current);
                      microphoneWaitTimerRef.current = null;
                    }
                    setIsRequestingMic(false);
                  }}
                >
                  Open in a new tab
                </a>
              )}
            </div>
          )}
          {exportNotice && (
            <div className="inline-message is-success" role="status">
              <Check size={15} /> {exportNotice}
            </div>
          )}

          <button
            className="export-button"
            type="button"
            onClick={exportVideo}
            disabled={
              !mediaUrl ||
              isRecording ||
              isFinalizingRecording ||
              transcriptionState === "transcribing" ||
              exportState === "preparing" ||
              exportState === "recording"
            }
          >
            <span>
              {exportState === "preparing"
                ? "Preparing preview…"
                : exportState === "recording"
                  ? `Rendering ${Math.round(playbackProgress)}%`
                  : exportState === "done"
                    ? "Preview exported"
                    : "Export reactive preview"}
            </span>
            {exportState === "done" ? <Check size={18} /> : <Download size={18} />}
          </button>
          <p className="export-note">
            Word-timed captions and reactive motion are rendered together into
            the browser-generated WebM preview.
          </p>
        </aside>
      </section>

      <section className="promise-strip" id="how-it-works" aria-label="Prototype capabilities">
        <div>
          <span className="promise-index">01</span>
          <span>
            <strong>Voice-reactive</strong>
            <small>Real audio shapes every frame</small>
          </span>
        </div>
        <ChevronRight size={17} aria-hidden="true" />
        <div>
          <span className="promise-index">02</span>
          <span>
            <strong>Word-timed</strong>
            <small>Captions stay synchronized and editable</small>
          </span>
        </div>
        <ChevronRight size={17} aria-hidden="true" />
        <div>
          <span className="promise-index">03</span>
          <span>
            <strong>Ready to share</strong>
            <small>One composition, every format</small>
          </span>
        </div>
      </section>

      <audio
        ref={audioRef}
        src={mediaUrl ?? undefined}
        preload="metadata"
        onLoadedMetadata={(event) => {
          const audioDuration = event.currentTarget.duration;
          if (Number.isFinite(audioDuration) && audioDuration > 0) {
            setDuration(audioDuration);
          }
        }}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
      />
    </main>
  );
}
