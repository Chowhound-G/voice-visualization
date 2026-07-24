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
  Server,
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
  emphasizedWord: string | null | undefined;
}

interface WhisperServicePayload {
  text: string;
  language?: string;
  duration: number;
  duration_after_vad?: number;
  words?: Array<TranscriptWord & { probability?: number }>;
  model?: string;
  device?: string;
  detail?: string;
}

interface WhisperServiceHealth {
  status?: string;
  model?: string;
  device?: string;
  compute_type?: string;
  model_loaded?: boolean;
  word_timestamps?: boolean;
  max_upload_mb?: number;
}

type WhisperServiceState = "unknown" | "checking" | "ready" | "offline";

interface TranscriptionProgress {
  message: string;
  detail: string;
}

interface NormalizedRecording {
  file: File;
  duration: number;
  peak: number;
  rms: number;
}

const DEFAULT_TRANSCRIPT =
  "The most powerful stories often begin as nothing more than a voice. Give an idea room to breathe, and people will lean in to hear what comes next.";
const INVISIBLE_CAPTION = "\u200C";
const WHISPER_SERVICE_STORAGE_KEY = "living-transcript-whisper-service";
const WHISPER_SERVICE_KEY_STORAGE_KEY = "living-transcript-whisper-key";
const MIN_RECORDING_PEAK = 0.005;
const MIN_RECORDING_RMS = 0.001;
const MIN_RECORDING_SPEECH_RATIO = 0.06;
const WHISPER_RECORDING_SAMPLE_RATE = 16_000;
const CONFIGURED_WHISPER_SERVICE_URL =
  process.env.NEXT_PUBLIC_WHISPER_SERVICE_URL?.trim() ||
  "http://127.0.0.1:8000";
const DEFAULT_WHISPER_SERVICE_URL = (() => {
  try {
    return normalizeWhisperServiceUrl(CONFIGURED_WHISPER_SERVICE_URL);
  } catch {
    return "http://127.0.0.1:8000";
  }
})();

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
    emphasizedWord: undefined,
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
      emphasizedWord: undefined,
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

function cueAtTime(cues: TranscriptCue[], time: number) {
  for (let index = cues.length - 1; index >= 0; index -= 1) {
    const cue = cues[index];
    if (time >= cue.start - 0.04 && time <= cue.end + 0.1) return cue;
  }
  return null;
}

function captionAtTime(cues: TranscriptCue[], time: number) {
  return cueAtTime(cues, time)?.text || INVISIBLE_CAPTION;
}

function normalizeCaptionWord(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function captionWordOptions(text: string) {
  const seen = new Set<string>();

  return text.trim().split(/\s+/).filter((word) => {
    const normalized = normalizeCaptionWord(word);
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
}

function captionContainsWord(text: string, requestedWord: string) {
  const normalizedRequested = normalizeCaptionWord(requestedWord);
  return captionWordOptions(text).some(
    (word) => normalizeCaptionWord(word) === normalizedRequested,
  );
}

function CaptionCueEditor({
  cue,
  index,
  onCancel,
  onSave,
}: {
  cue: TranscriptCue;
  index: number;
  onCancel: () => void;
  onSave: (
    cueId: string,
    text: string,
    emphasizedWord: string | null | undefined,
  ) => void;
}) {
  const [draft, setDraft] = useState(cue.text);
  const [draftEmphasis, setDraftEmphasis] = useState(cue.emphasizedWord);
  const wordOptions = useMemo(() => captionWordOptions(draft), [draft]);
  const selectedWord =
    typeof draftEmphasis === "string"
      ? normalizeCaptionWord(draftEmphasis)
      : null;
  const isDirty =
    draft !== cue.text || draftEmphasis !== cue.emphasizedWord;
  const editorId = `caption-editor-${cue.id}`;
  const editorStatusId = `${editorId}-status`;

  const saveDraft = () => {
    const nextText = draft.slice(0, 180);
    const nextEmphasis =
      typeof draftEmphasis === "string" &&
      !captionContainsWord(nextText, draftEmphasis)
        ? null
        : draftEmphasis;
    onSave(cue.id, nextText, nextEmphasis);
  };

  return (
    <div className="cue-editor">
      <div className="cue-editor-heading">
        <div>
          <span>Editing caption {String(index + 1).padStart(2, "0")}</span>
          <strong>
            {cue.start.toFixed(1)}s <i aria-hidden="true">→</i>{" "}
            {cue.end.toFixed(1)}s
          </strong>
        </div>
        <button
          className="cue-editor-close"
          type="button"
          onClick={onCancel}
          aria-label={`Cancel editing caption ${index + 1}`}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <label className="cue-editor-label" htmlFor={editorId}>
        Caption text
      </label>
      <textarea
        id={editorId}
        autoFocus
        value={draft}
        rows={6}
        maxLength={180}
        spellCheck
        aria-describedby={editorStatusId}
        aria-label={`Edit caption ${index + 1}`}
        placeholder="Type the words that should appear in this part of the video…"
        onChange={(event) => {
          const nextText = event.target.value;
          setDraft(nextText);
          setDraftEmphasis((currentEmphasis) =>
            typeof currentEmphasis === "string" &&
            !captionContainsWord(nextText, currentEmphasis)
              ? null
              : currentEmphasis,
          );
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          } else if (
            event.key === "Enter" &&
            (event.metaKey || event.ctrlKey)
          ) {
            event.preventDefault();
            saveDraft();
          }
        }}
      />
      <div
        className="cue-editor-status"
        id={editorStatusId}
        aria-live="polite"
      >
        <span>{isDirty ? "Unsaved changes" : "Ready to edit"}</span>
        <span>{draft.length}/180 · ⌘/Ctrl + Enter to save</span>
      </div>
      <div
        className="cue-emphasis"
        role="group"
        aria-label={`Highlighted word for caption ${index + 1}`}
      >
        <div className="cue-emphasis-heading">
          <span>Highlighted word</span>
          <small>Choose one word, let Auto decide, or use None.</small>
        </div>
        <div className="cue-emphasis-options">
          <button
            type="button"
            className={draftEmphasis === undefined ? "is-selected" : ""}
            aria-pressed={draftEmphasis === undefined}
            onClick={() => setDraftEmphasis(undefined)}
          >
            Auto
          </button>
          <button
            type="button"
            className={draftEmphasis === null ? "is-selected" : ""}
            aria-pressed={draftEmphasis === null}
            onClick={() => setDraftEmphasis(null)}
          >
            None
          </button>
          {wordOptions.map((word) => {
            const normalizedWord = normalizeCaptionWord(word);
            const isSelected = selectedWord === normalizedWord;
            return (
              <button
                type="button"
                key={normalizedWord}
                className={isSelected ? "is-selected" : ""}
                aria-pressed={isSelected}
                onClick={() => setDraftEmphasis(word)}
              >
                {word}
              </button>
            );
          })}
        </div>
      </div>
      <div className="cue-editor-actions">
        <button type="button" className="cue-cancel-button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="cue-save-button" onClick={saveDraft}>
          <Check size={12} aria-hidden="true" /> Save caption
        </button>
      </div>
    </div>
  );
}

function formatCueTime(value: number) {
  const rounded = Math.round(Math.max(0, value) * 10) / 10;
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded - minutes * 60;
  return `${minutes}:${seconds.toFixed(1).padStart(4, "0")}`;
}

function normalizeWhisperServiceUrl(value: string) {
  const url = new URL(value.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Use an http:// or https:// service address.");
  }
  if (url.username || url.password) {
    throw new Error("Do not put credentials inside the service address.");
  }
  if (url.search || url.hash) {
    throw new Error("The service address cannot contain a query or fragment.");
  }
  url.pathname = url.pathname.replace(/\/$/, "");
  return url.toString().replace(/\/$/, "");
}

function isLoopbackService(url: URL) {
  return (
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]"
  );
}

function whisperServiceFetch(url: string, init?: RequestInit) {
  const serviceUrl = new URL(url);
  const requestInit = {
    ...init,
    mode: "cors",
    credentials: "omit",
    ...(isLoopbackService(serviceUrl)
      ? { targetAddressSpace: "loopback" as const }
      : {}),
  } as RequestInit;

  return fetch(serviceUrl, requestInit);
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

function writeWaveText(view: DataView, offset: number, value: string) {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

function encodeAudioBufferAsWave(audioBuffer: AudioBuffer) {
  const frameCount = audioBuffer.length;
  const channelCount = Math.max(1, audioBuffer.numberOfChannels);
  const bytesPerSample = 2;
  const dataBytes = frameCount * bytesPerSample;
  const waveBuffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(waveBuffer);
  const channels = Array.from({ length: channelCount }, (_, index) =>
    audioBuffer.getChannelData(index),
  );

  writeWaveText(view, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeWaveText(view, 8, "WAVE");
  writeWaveText(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, audioBuffer.sampleRate, true);
  view.setUint32(28, audioBuffer.sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeWaveText(view, 36, "data");
  view.setUint32(40, dataBytes, true);

  let peak = 0;
  let squareSum = 0;
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sample = 0;
    for (const channel of channels) sample += channel[frame] ?? 0;
    sample = Math.max(-1, Math.min(1, sample / channelCount));
    peak = Math.max(peak, Math.abs(sample));
    squareSum += sample * sample;
    view.setInt16(
      44 + frame * bytesPerSample,
      sample < 0 ? sample * 0x8000 : sample * 0x7fff,
      true,
    );
  }

  return {
    blob: new Blob([waveBuffer], { type: "audio/wav" }),
    peak,
    rms: Math.sqrt(squareSum / Math.max(1, frameCount)),
  };
}

async function resampleRecordingForWhisper(audioBuffer: AudioBuffer) {
  const outputFrameCount = Math.max(
    1,
    Math.round(audioBuffer.duration * WHISPER_RECORDING_SAMPLE_RATE),
  );
  const offlineContext = new OfflineAudioContext(
    1,
    outputFrameCount,
    WHISPER_RECORDING_SAMPLE_RATE,
  );
  const source = offlineContext.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(offlineContext.destination);
  source.start();

  return offlineContext.startRendering();
}

async function normalizeRecordingAsWave(
  recordingBlob: Blob,
  audioContext: AudioContext,
): Promise<NormalizedRecording> {
  const encodedBytes = await recordingBlob.arrayBuffer();
  const decodedAudio = await audioContext.decodeAudioData(encodedBytes.slice(0));
  if (
    decodedAudio.length === 0 ||
    !Number.isFinite(decodedAudio.duration) ||
    decodedAudio.duration <= 0
  ) {
    throw new Error("The recording contains no decodable audio frames.");
  }

  const whisperAudio = await resampleRecordingForWhisper(decodedAudio);
  const { blob, peak, rms } = encodeAudioBufferAsWave(whisperAudio);
  return {
    file: new File([blob], "voice-recording.wav", {
      type: "audio/wav",
      lastModified: Date.now(),
    }),
    duration: whisperAudio.duration,
    peak,
    rms,
  };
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
      message: "Preparing Whisper transcription",
      detail: "Waiting for audio",
    });
  const [transcriptionBackend, setTranscriptionBackend] = useState<string | null>(
    null,
  );
  const [whisperServiceUrl, setWhisperServiceUrl] = useState(
    DEFAULT_WHISPER_SERVICE_URL,
  );
  const [whisperServiceDraft, setWhisperServiceDraft] = useState(
    DEFAULT_WHISPER_SERVICE_URL,
  );
  const [whisperServiceApiKey, setWhisperServiceApiKey] = useState("");
  const [whisperServiceApiKeyDraft, setWhisperServiceApiKeyDraft] =
    useState("");
  const [whisperServiceState, setWhisperServiceState] =
    useState<WhisperServiceState>("unknown");
  const [whisperServiceHealth, setWhisperServiceHealth] =
    useState<WhisperServiceHealth | null>(null);
  const [whisperServiceMessage, setWhisperServiceMessage] = useState(
    "Not checked yet",
  );
  const [showWhisperService, setShowWhisperService] = useState(false);
  const [editingCueId, setEditingCueId] = useState<string | null>(null);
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
  const transcriptionAbortRef = useRef<AbortController | null>(null);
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
    () => cueAtTime(transcriptCues, currentTime)?.id ?? null,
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

  useEffect(() => {
    const restoreSettings = window.setTimeout(() => {
      const storedServiceUrl = window.localStorage.getItem(
        WHISPER_SERVICE_STORAGE_KEY,
      );
      if (storedServiceUrl) {
        try {
          const normalized = normalizeWhisperServiceUrl(storedServiceUrl);
          setWhisperServiceUrl(normalized);
          setWhisperServiceDraft(normalized);
        } catch {
          window.localStorage.removeItem(WHISPER_SERVICE_STORAGE_KEY);
        }
      }

      const sessionKey = window.sessionStorage.getItem(
        WHISPER_SERVICE_KEY_STORAGE_KEY,
      );
      if (sessionKey) {
        setWhisperServiceApiKey(sessionKey);
        setWhisperServiceApiKeyDraft(sessionKey);
      }
    }, 0);

    return () => window.clearTimeout(restoreSettings);
  }, []);

  const checkWhisperService = useCallback(
    async (candidateUrl = whisperServiceUrl) => {
      let endpoint: string;
      try {
        endpoint = normalizeWhisperServiceUrl(candidateUrl);
        const parsed = new URL(endpoint);
        if (
          window.location.protocol === "https:" &&
          parsed.protocol === "http:" &&
          !isLoopbackService(parsed)
        ) {
          throw new Error("Remote Whisper services need an HTTPS address.");
        }
      } catch (serviceError) {
        setWhisperServiceState("offline");
        setWhisperServiceHealth(null);
        setWhisperServiceMessage(
          serviceError instanceof Error
            ? serviceError.message
            : "Enter a valid service address.",
        );
        return false;
      }

      setWhisperServiceState("checking");
      setWhisperServiceMessage("Checking the Python service…");
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 7_000);

      try {
        const response = await whisperServiceFetch(`${endpoint}/health`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Health check failed (${response.status}).`);
        const health = (await response.json()) as WhisperServiceHealth;
        if (health.status !== "ok") {
          throw new Error("The service responded, but it is not ready.");
        }
        if (health.word_timestamps !== true) {
          throw new Error("This service does not provide word-timed captions.");
        }

        setWhisperServiceState("ready");
        setWhisperServiceHealth(health);
        setWhisperServiceMessage(
          `${(health.device ?? "service").toUpperCase()} · ${health.model ?? "Whisper"}${health.model_loaded ? " loaded" : " ready"}`,
        );
        return true;
      } catch {
        setWhisperServiceState("offline");
        setWhisperServiceHealth(null);
        setWhisperServiceMessage(
          "Could not reach the service. Start the local service or check the address.",
        );
        return false;
      } finally {
        window.clearTimeout(timeout);
      }
    },
    [whisperServiceUrl],
  );

  const saveWhisperService = useCallback(async () => {
    try {
      const normalized = normalizeWhisperServiceUrl(whisperServiceDraft);
      setWhisperServiceUrl(normalized);
      setWhisperServiceDraft(normalized);
      setWhisperServiceApiKey(whisperServiceApiKeyDraft.trim());
      window.localStorage.setItem(WHISPER_SERVICE_STORAGE_KEY, normalized);
      if (whisperServiceApiKeyDraft.trim()) {
        window.sessionStorage.setItem(
          WHISPER_SERVICE_KEY_STORAGE_KEY,
          whisperServiceApiKeyDraft.trim(),
        );
      } else {
        window.sessionStorage.removeItem(WHISPER_SERVICE_KEY_STORAGE_KEY);
      }
      await checkWhisperService(normalized);
    } catch (serviceError) {
      setWhisperServiceState("offline");
      setWhisperServiceMessage(
        serviceError instanceof Error
          ? serviceError.message
          : "Enter a valid service address.",
      );
    }
  }, [checkWhisperService, whisperServiceApiKeyDraft, whisperServiceDraft]);

  const transcribeAudio = useCallback(async (file: File) => {
    sourceFileRef.current = file;
    const requestId = transcriptionRequestRef.current + 1;
    transcriptionRequestRef.current = requestId;
    transcriptionAbortRef.current?.abort();
    const controller = new AbortController();
    transcriptionAbortRef.current = controller;

    setTranscriptCues([]);
    setTranscriptionLanguage(null);
    setTranscriptionBackend(null);
    setTranscriptionError(null);
    setTranscriptionProgress({
      message: "Sending audio to your Whisper service",
      detail: new URL(whisperServiceUrl).host,
    });
    setEditingCueId(null);
    setExportNotice(null);
    setTranscriptionState("transcribing");
    setWhisperServiceState("checking");
    setWhisperServiceMessage("Transcribing on the Python service…");

    try {
      const formData = new FormData();
      formData.append("file", file, file.name);
      const response = await whisperServiceFetch(
        `${whisperServiceUrl}/transcribe`,
        {
          method: "POST",
          body: formData,
          headers: whisperServiceApiKey
            ? { Authorization: `Bearer ${whisperServiceApiKey}` }
            : undefined,
          signal: controller.signal,
        },
      );
      const result = (await response
        .json()
        .catch(() => ({}))) as WhisperServicePayload;

      if (transcriptionRequestRef.current !== requestId) return;
      if (!response.ok) {
        setTranscriptionState("error");
        setWhisperServiceState(response.status >= 500 ? "offline" : "ready");
        setWhisperServiceMessage(
          result.detail || `The service returned ${response.status}.`,
        );
        setTranscriptionError(
          result.detail ||
            "The Whisper service could not transcribe this audio. Check the service and try again.",
        );
        return;
      }

      const speechDuration = result.duration_after_vad;
      const speechRatio =
        typeof speechDuration === "number" && result.duration > 0
          ? speechDuration / result.duration
          : null;
      if (
        file.name === "voice-recording.wav" &&
        result.duration >= 8 &&
        speechRatio !== null &&
        speechRatio < MIN_RECORDING_SPEECH_RATIO
      ) {
        setTranscriptionState("error");
        setWhisperServiceState("ready");
        setWhisperServiceMessage(
          `${(result.device ?? "service").toUpperCase()} · ${result.model ?? "Whisper"} loaded`,
        );
        setTranscriptionError(
          "Almost all of this recording is silent. Check the selected microphone and input level, then record again.",
        );
        return;
      }

      const cues = buildTimedCues(
        result.words,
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
      setTranscriptionBackend(
        [result.device, result.model].filter(Boolean).join(" · ") ||
          "Python Whisper",
      );
      setDuration(result.duration);
      setTranscriptionProgress({
        message: "Whisper transcription complete",
        detail: [result.device, result.model].filter(Boolean).join(" · "),
      });
      setWhisperServiceState("ready");
      setWhisperServiceHealth((current) => ({
        ...current,
        status: "ok",
        model: result.model ?? current?.model,
        device: result.device ?? current?.device,
        model_loaded: true,
      }));
      setWhisperServiceMessage(
        `${(result.device ?? "service").toUpperCase()} · ${result.model ?? "Whisper"} loaded`,
      );
      setTranscriptionState("ready");
      setExportNotice(
        "Timed captions are synced from your private Whisper service.",
      );
    } catch (transcriptionFailure) {
      if (
        transcriptionFailure instanceof DOMException &&
        transcriptionFailure.name === "AbortError"
      ) {
        return;
      }
      if (transcriptionRequestRef.current !== requestId) return;
      setTranscriptionState("error");
      setWhisperServiceState("offline");
      setWhisperServiceMessage(
        "Could not reach the service. Start the local service or check the address.",
      );
      setTranscriptionError(
        "The Python Whisper service is unreachable. Start the local service, then try transcription again.",
      );
    } finally {
      if (transcriptionRequestRef.current === requestId) {
        transcriptionAbortRef.current = null;
      }
    }
  }, [whisperServiceApiKey, whisperServiceUrl]);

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
          autoGainControl: false,
          channelCount: { ideal: 1 },
          echoCancellation: false,
          noiseSuppression: false,
          sampleRate: { ideal: 48_000 },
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
      transcriptionAbortRef.current?.abort();
      transcriptionAbortRef.current = null;
      sourceFileRef.current = null;
      setTranscriptCues([]);
      setTranscriptionState("idle");
      setTranscriptionError(null);
      setTranscriptionLanguage(null);
      setTranscriptionBackend(null);
      setEditingCueId(null);

      const mimeType = getSupportedAudioMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, {
            mimeType,
            audioBitsPerSecond: 128_000,
          })
        : new MediaRecorder(stream, { audioBitsPerSecond: 128_000 });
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

        let normalizedRecording: NormalizedRecording;
        try {
          const audioContext = ensureBaseAudioGraph();
          normalizedRecording = await normalizeRecordingAsWave(
            blob,
            audioContext,
          );
        } catch {
          setIsFinalizingRecording(false);
          setError(
            "The browser could not finalize a playable recording. Check the microphone and try again—or upload an audio file.",
          );
          setSourceName(previousSourceName);
          setSourceKind(previousSourceKind);
          return;
        }

        const durationDrift =
          capturedDuration > 0
            ? Math.abs(normalizedRecording.duration - capturedDuration) /
              capturedDuration
            : 0;
        if (capturedDuration >= 1 && durationDrift > 0.45) {
          setIsFinalizingRecording(false);
          setError(
            "The browser produced a recording with invalid timing. Record again in a standalone browser tab, or upload an audio file.",
          );
          setSourceName(previousSourceName);
          setSourceKind(previousSourceKind);
          return;
        }

        const recordingFile = normalizedRecording.file;
        if (
          normalizedRecording.peak < MIN_RECORDING_PEAK &&
          normalizedRecording.rms < MIN_RECORDING_RMS
        ) {
          setIsFinalizingRecording(false);
          setTranscriptionState("error");
          setTranscriptionError(
            "The microphone signal is nearly silent. Check the selected input and its level, then record again.",
          );
          setError(
            "The recorded file is almost silent. Check the microphone input level before recording again.",
          );
          setSourceName(previousSourceName);
          setSourceKind(previousSourceKind);
          return;
        }

        const url = URL.createObjectURL(recordingFile);
        await applyMediaUrl(
          url,
          "Fresh recording",
          "recording",
          normalizedRecording.duration,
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
    transcriptionAbortRef.current?.abort();
    transcriptionAbortRef.current = null;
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
    setTranscriptionBackend(null);
    setTranscriptionProgress({
      message: "Preparing Whisper transcription",
      detail: "Waiting for audio",
    });
    setEditingCueId(null);
    setIsRequestingMic(false);
    setIsFinalizingRecording(false);
    setExportState("idle");
    setExportNotice(null);
  }, [stopPlayback, stopRecording]);

  const saveTranscriptCue = useCallback(
    (
      cueId: string,
      text: string,
      emphasizedWord: string | null | undefined,
    ) => {
      const nextText = text.slice(0, 180);
      const nextEmphasis =
        typeof emphasizedWord === "string" &&
        !captionContainsWord(nextText, emphasizedWord)
          ? null
          : emphasizedWord;
      setTranscriptCues((currentCues) =>
        currentCues.map((cue) =>
          cue.id === cueId
            ? { ...cue, text: nextText, emphasizedWord: nextEmphasis }
            : cue,
        ),
      );
      setEditingCueId((currentCueId) =>
        currentCueId === cueId ? null : currentCueId,
      );
      setExportNotice(
        "Caption saved. The preview and exported video now use your edit.",
      );
    },
    [],
  );

  const seekToCue = useCallback((cue: TranscriptCue) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = cue.start;
    setCurrentTime(cue.start);
  }, []);

  const openTranscriptCueEditor = useCallback(
    (cue: TranscriptCue) => {
      stopPlayback();
      seekToCue(cue);
      setEditingCueId(cue.id);
      setExportNotice(null);
    },
    [seekToCue, stopPlayback],
  );

  const cancelTranscriptCueEditing = useCallback(() => {
    setEditingCueId(null);
  }, []);

  const retryTranscription = useCallback(() => {
    const file = sourceFileRef.current;
    if (file) void transcribeAudio(file);
  }, [transcribeAudio]);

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
      const activeCaptionCue = mediaUrl
        ? cueAtTime(transcriptCues, visualTime)
        : cueAtTime(demoCues, visualTime % demoDuration);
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
        emphasizedWord:
          isRecording || transcriptionState === "transcribing"
            ? undefined
            : activeCaptionCue?.emphasizedWord,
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
      transcriptionAbortRef.current?.abort();
      transcriptionAbortRef.current = null;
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
  const whisperServiceParsedUrl = new URL(whisperServiceUrl);
  const whisperServiceHost = whisperServiceParsedUrl.host;
  const whisperServiceIsLoopback = isLoopbackService(whisperServiceParsedUrl);
  const whisperServiceStatusLabel =
    whisperServiceState === "ready"
      ? "Connected"
      : whisperServiceState === "checking"
        ? "Checking…"
        : whisperServiceState === "offline"
          ? "Offline"
          : "Configure";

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
          <span aria-hidden="true" /> Local AI studio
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

            <div
              className={`whisper-service-card is-${whisperServiceState}`}
            >
              <button
                className="whisper-service-summary"
                type="button"
                onClick={() => setShowWhisperService((current) => !current)}
                aria-expanded={showWhisperService}
              >
                <span className="whisper-service-icon" aria-hidden="true">
                  <Server size={15} />
                </span>
                <span>
                  <strong>Python Whisper service</strong>
                  <small>
                    {whisperServiceState === "ready"
                      ? `${whisperServiceMessage}${whisperServiceHealth?.compute_type ? ` · ${whisperServiceHealth.compute_type}` : ""}`
                      : whisperServiceHost}
                  </small>
                </span>
                <span className="whisper-service-state">
                  <i aria-hidden="true" /> {whisperServiceStatusLabel}
                </span>
              </button>

              {showWhisperService && (
                <form
                  className="whisper-service-settings"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveWhisperService();
                  }}
                >
                  <label htmlFor="whisper-service-url">Service address</label>
                  <div>
                    <input
                      id="whisper-service-url"
                      type="url"
                      inputMode="url"
                      value={whisperServiceDraft}
                      onChange={(event) =>
                        setWhisperServiceDraft(event.target.value)
                      }
                      placeholder="http://127.0.0.1:8000"
                      spellCheck={false}
                      disabled={transcriptionState === "transcribing"}
                    />
                    <button
                      type="submit"
                      disabled={
                        whisperServiceState === "checking" ||
                        transcriptionState === "transcribing"
                      }
                    >
                      {whisperServiceState === "checking"
                        ? "Checking…"
                        : "Connect"}
                    </button>
                  </div>
                  <label htmlFor="whisper-service-key">
                    Private access key <span>(optional)</span>
                  </label>
                  <input
                    id="whisper-service-key"
                    type="password"
                    value={whisperServiceApiKeyDraft}
                    onChange={(event) =>
                      setWhisperServiceApiKeyDraft(event.target.value)
                    }
                    placeholder="Leave blank for a localhost service"
                    autoComplete="off"
                    disabled={transcriptionState === "transcribing"}
                  />
                  <p>{whisperServiceMessage}</p>
                  <small>
                    Use localhost for CPU transcription on this computer, or an
                    HTTPS URL for a remote server. Localhost works best in a
                    separate browser tab. Audio goes only to this address
                    {whisperServiceHealth?.max_upload_mb
                      ? ` (up to ${whisperServiceHealth.max_upload_mb} MB)`
                      : ""}
                    .
                  </small>
                </form>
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
                Your browser will ask for microphone access. Audio is sent only
                to {whisperServiceIsLoopback ? "Whisper on this computer" : whisperServiceHost},
                never to OpenAI.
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
                      ? "Transcribing with Whisper…"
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
                  className="text-button caption-edit-button"
                  type="button"
                  onClick={() => {
                    if (editingCueId) {
                      cancelTranscriptCueEditing();
                      return;
                    }
                    const cue =
                      cueAtTime(transcriptCues, currentTime) ??
                      transcriptCues[0];
                    if (cue) openTranscriptCueEditor(cue);
                  }}
                >
                  <Pencil size={12} />
                  {editingCueId ? "Cancel edit" : "Edit captions"}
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
                    Upload or record first. Your Python Whisper service returns
                    word-timed cues automatically; nothing is sent to OpenAI.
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
                  <p>{transcriptionProgress.detail}</p>
                  <span className="local-model-progress is-indeterminate" aria-hidden="true">
                    <i />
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
                    <strong>Whisper service needs attention</strong>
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
                          onClick={() => {
                            setShowWhisperService(true);
                            void checkWhisperService();
                          }}
                        >
                          <Server size={12} /> Check service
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
                    <strong>Preparing audio for Whisper</strong>
                    <p>Your Python service will begin in a moment.</p>
                  </div>
                </div>
              )}

            {transcriptionState === "ready" && transcriptCues.length > 0 && (
              <>
                <p className="transcript-helper">
                  Click any caption to edit it. Timing stays locked, and saved
                  changes flow directly into the preview and exported video.
                </p>
                <div
                  className={`caption-timeline ${editingCueId ? "is-editing" : ""}`}
                  aria-label="Synced subtitle cues"
                >
                  {transcriptCues.map((cue, index) => (
                    <div
                      className={`caption-cue ${activeCueId === cue.id ? "is-active" : ""} ${editingCueId === cue.id ? "is-editing" : ""}`}
                      key={cue.id}
                    >
                      <button
                        className="cue-time"
                        type="button"
                        disabled={
                          editingCueId !== null && editingCueId !== cue.id
                        }
                        onClick={() => seekToCue(cue)}
                        aria-label={`Jump to caption ${index + 1} at ${formatCueTime(cue.start)}`}
                      >
                        <span>{formatCueTime(cue.start)}</span>
                        <i aria-hidden="true" />
                        <span>{formatCueTime(cue.end)}</span>
                      </button>
                      {editingCueId === cue.id ? (
                        <CaptionCueEditor
                          cue={cue}
                          index={index}
                          onCancel={cancelTranscriptCueEditing}
                          onSave={saveTranscriptCue}
                        />
                      ) : (
                        <button
                          className="cue-text"
                          type="button"
                          disabled={editingCueId !== null}
                          onClick={() => openTranscriptCueEditor(cue)}
                          aria-label={`Edit caption ${index + 1}`}
                        >
                          <span className="cue-text-copy">
                            {cue.text || <em>Empty caption</em>}
                          </span>
                          <span className="cue-edit-hint" aria-hidden="true">
                            <Pencil size={10} /> Edit
                          </span>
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
                    {transcriptionBackend ? ` · ${transcriptionBackend}` : ""}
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
        onError={() => {
          setIsPlaying(false);
          setError(
            "This recording could not be played. Record again in a standalone browser tab, or upload an audio file.",
          );
        }}
      />
    </main>
  );
}
