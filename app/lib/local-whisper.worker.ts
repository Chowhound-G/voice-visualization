import { pipeline } from "@huggingface/transformers";

const MODEL_ID = "onnx-community/whisper-base_timestamped";
const WHISPER_SAMPLE_RATE = 16_000;

type Device = "webgpu" | "wasm";
type Phase = "loading" | "transcribing" | "fallback";

export type LocalWhisperRequest = {
  type: "transcribe";
  requestId: number;
  /** Mono, 16 kHz PCM. Transfer with `worker.postMessage(message, [audio.buffer])`. */
  audio: Float32Array;
  duration: number;
};

export type LocalWhisperStatus = {
  type: "status";
  requestId: number;
  phase: Phase;
  message: string;
  /** Download progress normalized to the 0–100 range. */
  progress?: number;
  device?: Device;
};

export type LocalWhisperResult = {
  type: "result";
  requestId: number;
  text: string;
  language?: string;
  chunks: Array<{ text: string; timestamp: [number, number] }>;
  duration: number;
  device: Device;
};

export type LocalWhisperError = {
  type: "error";
  requestId: number;
  error: string;
};

export type LocalWhisperResponse =
  | LocalWhisperStatus
  | LocalWhisperResult
  | LocalWhisperError;

type WhisperOutput = {
  text?: unknown;
  language?: unknown;
  chunks?: unknown;
};

type WhisperPipeline = {
  (
    audio: Float32Array,
    options: {
      task: "transcribe";
      return_timestamps: "word";
      chunk_length_s: number;
    },
  ): Promise<WhisperOutput | WhisperOutput[]>;
  dispose?: () => void | Promise<void>;
};

type LoadedPipeline = {
  device: Device;
  transcriber: WhisperPipeline;
};

type WorkerScope = {
  navigator?: {
    gpu?: {
      requestAdapter(): Promise<unknown>;
    };
  };
  postMessage(message: LocalWhisperResponse): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
};

const workerScope = globalThis as unknown as WorkerScope;

const DEVICE_CONFIG = {
  webgpu: {
    device: "webgpu",
    dtype: {
      encoder_model: "fp32",
      decoder_model_merged: "q4",
    },
  },
  wasm: {
    device: "wasm",
    dtype: "q8",
  },
} as const;

let loadedPipelinePromise: Promise<LoadedPipeline> | null = null;
let webGpuDisabled = false;
let requestQueue = Promise.resolve();

function postStatus(
  requestId: number,
  phase: Phase,
  message: string,
  device?: Device,
  progress?: number,
) {
  const response: LocalWhisperStatus = {
    type: "status",
    requestId,
    phase,
    message,
  };

  if (device) response.device = device;
  if (progress !== undefined) response.progress = progress;
  workerScope.postMessage(response);
}

function errorMessage(error: unknown) {
  return error instanceof Error && error.message.trim()
    ? error.message
    : "Local transcription failed. Please try again.";
}

function progressFromEvent(event: unknown) {
  if (!event || typeof event !== "object") return undefined;

  const progressEvent = event as Record<string, unknown>;
  const reportedProgress =
    typeof progressEvent.progress === "number"
      ? progressEvent.progress
      : undefined;

  if (reportedProgress !== undefined && Number.isFinite(reportedProgress)) {
    return Math.min(100, Math.max(0, reportedProgress));
  }

  if (
    typeof progressEvent.loaded === "number" &&
    typeof progressEvent.total === "number" &&
    progressEvent.total > 0
  ) {
    return Math.min(
      100,
      Math.max(0, (progressEvent.loaded / progressEvent.total) * 100),
    );
  }

  return undefined;
}

function progressMessage(event: unknown, progress?: number) {
  if (!event || typeof event !== "object") {
    return "Loading the local Whisper model…";
  }

  const progressEvent = event as Record<string, unknown>;
  const file =
    typeof progressEvent.file === "string"
      ? progressEvent.file.split("/").at(-1)
      : undefined;
  const status =
    typeof progressEvent.status === "string" ? progressEvent.status : "";

  if (status === "progress" && progress !== undefined) {
    return `Downloading Whisper model… ${Math.round(progress)}%`;
  }
  if (status === "done") return file ? `Loaded ${file}` : "Model file loaded";
  if (status === "ready") return "Local Whisper model ready";
  return file ? `Loading ${file}` : "Loading the local Whisper model…";
}

async function supportsWebGpu() {
  const gpu = workerScope.navigator?.gpu;
  if (!gpu) return false;

  try {
    return Boolean(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function loadOnDevice(
  device: Device,
  requestId: number,
): Promise<LoadedPipeline> {
  postStatus(
    requestId,
    "loading",
    device === "webgpu"
      ? "Loading Whisper with WebGPU acceleration…"
      : "Loading Whisper with the compatible WASM engine…",
    device,
    0,
  );

  const transcriber = (await pipeline(
    "automatic-speech-recognition",
    MODEL_ID,
    {
      ...DEVICE_CONFIG[device],
      progress_callback: (event: unknown) => {
        const progress = progressFromEvent(event);
        postStatus(
          requestId,
          "loading",
          progressMessage(event, progress),
          device,
          progress,
        );
      },
    },
  )) as unknown as WhisperPipeline;

  postStatus(
    requestId,
    "loading",
    "Local Whisper model ready",
    device,
    100,
  );
  return { device, transcriber };
}

async function loadPreferredPipeline(requestId: number) {
  if (!webGpuDisabled && (await supportsWebGpu())) {
    try {
      return await loadOnDevice("webgpu", requestId);
    } catch {
      webGpuDisabled = true;
      postStatus(
        requestId,
        "fallback",
        "WebGPU could not start, so transcription is switching to WASM.",
        "wasm",
      );
    }
  } else {
    webGpuDisabled = true;
    postStatus(
      requestId,
      "fallback",
      "WebGPU is unavailable in this browser; using WASM instead.",
      "wasm",
    );
  }

  return loadOnDevice("wasm", requestId);
}

async function getPipeline(requestId: number) {
  loadedPipelinePromise ??= loadPreferredPipeline(requestId);

  try {
    return await loadedPipelinePromise;
  } catch (error) {
    loadedPipelinePromise = null;
    throw error;
  }
}

function normalizedDuration(duration: number, audio: Float32Array) {
  return Number.isFinite(duration) && duration > 0
    ? duration
    : audio.length / WHISPER_SAMPLE_RATE;
}

function normalizeChunks(output: WhisperOutput, duration: number) {
  if (!Array.isArray(output.chunks)) return [];

  const parsed = output.chunks.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];

    const chunk = candidate as { text?: unknown; timestamp?: unknown };
    if (typeof chunk.text !== "string" || !chunk.text.trim()) return [];
    if (!Array.isArray(chunk.timestamp)) return [];

    const start = chunk.timestamp[0];
    const end = chunk.timestamp[1];
    if (typeof start !== "number" || !Number.isFinite(start)) return [];

    return [
      {
        text: chunk.text.trim(),
        start: Math.max(0, start),
        end:
          typeof end === "number" && Number.isFinite(end)
            ? Math.max(0, end)
            : undefined,
      },
    ];
  });

  return parsed.map((chunk, index) => {
    const nextStart = parsed[index + 1]?.start;
    const fallbackEnd = nextStart ?? duration;
    const unclampedEnd = chunk.end ?? fallbackEnd;
    const start = duration > 0 ? Math.min(chunk.start, duration) : chunk.start;
    const boundedEnd =
      duration > 0 ? Math.min(unclampedEnd, duration) : unclampedEnd;
    const end = Math.max(start, boundedEnd);

    return {
      text: chunk.text,
      timestamp: [start, end] as [number, number],
    };
  });
}

async function runTranscription(
  loaded: LoadedPipeline,
  audio: Float32Array,
) {
  return loaded.transcriber(audio, {
    task: "transcribe",
    return_timestamps: "word",
    chunk_length_s: 30,
  });
}

async function fallBackAfterInferenceFailure(
  requestId: number,
  loaded: LoadedPipeline,
) {
  webGpuDisabled = true;
  loadedPipelinePromise = null;

  try {
    await loaded.transcriber.dispose?.();
  } catch {
    // A failed WebGPU session may also reject disposal; WASM can still retry.
  }

  postStatus(
    requestId,
    "fallback",
    "WebGPU transcription failed, so this audio is being retried with WASM.",
    "wasm",
  );
  loadedPipelinePromise = loadOnDevice("wasm", requestId);
  return getPipeline(requestId);
}

async function transcribe(request: LocalWhisperRequest) {
  const { requestId, audio } = request;

  try {
    if (!(audio instanceof Float32Array) || audio.length === 0) {
      throw new Error(
        "Expected a non-empty Float32Array containing mono 16 kHz PCM audio.",
      );
    }

    const duration = normalizedDuration(request.duration, audio);
    let loaded = await getPipeline(requestId);

    postStatus(
      requestId,
      "transcribing",
      "Creating word-level timestamps locally…",
      loaded.device,
    );

    let rawOutput: WhisperOutput | WhisperOutput[];
    try {
      rawOutput = await runTranscription(loaded, audio);
    } catch (error) {
      if (loaded.device !== "webgpu") throw error;

      loaded = await fallBackAfterInferenceFailure(requestId, loaded);
      postStatus(
        requestId,
        "transcribing",
        "Creating word-level timestamps locally with WASM…",
        loaded.device,
      );
      rawOutput = await runTranscription(loaded, audio);
    }

    const output = Array.isArray(rawOutput) ? rawOutput[0] : rawOutput;
    if (!output || typeof output !== "object") {
      throw new Error("Whisper returned an unreadable transcription.");
    }

    const response: LocalWhisperResult = {
      type: "result",
      requestId,
      text: typeof output.text === "string" ? output.text.trim() : "",
      chunks: normalizeChunks(output, duration),
      duration,
      device: loaded.device,
    };

    if (typeof output.language === "string" && output.language.trim()) {
      response.language = output.language.trim();
    }

    workerScope.postMessage(response);
  } catch (error) {
    const response: LocalWhisperError = {
      type: "error",
      requestId,
      error: errorMessage(error),
    };
    workerScope.postMessage(response);
  }
}

function isTranscriptionRequest(value: unknown): value is LocalWhisperRequest {
  if (!value || typeof value !== "object") return false;
  const request = value as Partial<LocalWhisperRequest>;
  return (
    request.type === "transcribe" &&
    typeof request.requestId === "number" &&
    Number.isFinite(request.requestId)
  );
}

workerScope.addEventListener("message", (event) => {
  if (!isTranscriptionRequest(event.data)) return;

  // Whisper inference is intentionally serialized to cap browser memory usage.
  requestQueue = requestQueue.then(() => transcribe(event.data));
});
