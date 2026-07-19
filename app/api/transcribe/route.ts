const OPENAI_TRANSCRIPTIONS_URL =
  "https://api.openai.com/v1/audio/transcriptions";
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const SUPPORTED_AUDIO_TYPES = new Set([
  "audio/flac",
  "audio/m4a",
  "audio/mp3",
  "audio/mp4",
  "audio/mpeg",
  "audio/mpga",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "audio/x-m4a",
  "audio/x-wav",
  "video/mp4",
  "video/webm",
]);

const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  "flac",
  "m4a",
  "mp3",
  "mp4",
  "mpeg",
  "mpga",
  "ogg",
  "wav",
  "webm",
]);

type OpenAIWord = {
  word?: unknown;
  start?: unknown;
  end?: unknown;
};

type OpenAITranscript = {
  text?: unknown;
  language?: unknown;
  duration?: unknown;
  words?: unknown;
};

function jsonError(error: string, status: number) {
  return Response.json({ error }, { status });
}

async function getApiKey() {
  let workerKey: unknown;

  try {
    const { env } = await import("cloudflare:workers");
    workerKey = (env as unknown as Record<string, unknown>).OPENAI_API_KEY;
  } catch {
    // Plain Node test runners do not implement Cloudflare's module scheme.
  }

  const processKey =
    typeof process !== "undefined" ? process.env.OPENAI_API_KEY : undefined;
  const key = typeof workerKey === "string" ? workerKey : processKey;

  return key?.trim() ?? "";
}

function isFile(value: FormDataEntryValue | null): value is File {
  return (
    value !== null &&
    typeof value !== "string" &&
    typeof value.name === "string" &&
    typeof value.size === "number" &&
    typeof value.arrayBuffer === "function"
  );
}

function isSupportedAudioFile(file: File) {
  const mimeType = file.type.toLowerCase().split(";", 1)[0].trim();

  if (SUPPORTED_AUDIO_TYPES.has(mimeType)) return true;
  if (mimeType && mimeType !== "application/octet-stream") return false;

  const extension = file.name.toLowerCase().split(".").pop();
  return extension ? SUPPORTED_AUDIO_EXTENSIONS.has(extension) : false;
}

function finiteNumber(value: unknown, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

function normalizeWords(value: unknown) {
  if (!Array.isArray(value)) return [];

  return value.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];

    const word = candidate as OpenAIWord;
    if (typeof word.word !== "string") return [];

    const start = finiteNumber(word.start, Number.NaN);
    const end = finiteNumber(word.end, Number.NaN);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return [];

    return [{ word: word.word, start, end }];
  });
}

function normalizeTranscript(payload: OpenAITranscript) {
  return {
    text: typeof payload.text === "string" ? payload.text : "",
    language: typeof payload.language === "string" ? payload.language : "",
    duration: finiteNumber(payload.duration),
    words: normalizeWords(payload.words),
  };
}

async function openAIErrorMessage(response: Response) {
  try {
    const payload = (await response.json()) as {
      error?: { message?: unknown };
    };
    const message = payload.error?.message;

    if (typeof message === "string" && message.trim()) return message.trim();
  } catch {
    // The upstream response may not be JSON. Use a stable fallback below.
  }

  return "The transcription service could not process this audio.";
}

export async function POST(request: Request) {
  const apiKey = await getApiKey();
  if (!apiKey) {
    return jsonError(
      "Transcription is temporarily unavailable because the service is not configured.",
      503,
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonError(
      "Send the audio as multipart form data in a field named \"file\".",
      400,
    );
  }

  const file = formData.get("file");
  if (!isFile(file)) {
    return jsonError(
      "An audio file is required in the \"file\" form field.",
      400,
    );
  }

  if (file.size === 0) {
    return jsonError("The uploaded audio file is empty.", 400);
  }

  if (file.size > MAX_AUDIO_BYTES) {
    return jsonError("Audio files must be 25 MB or smaller.", 413);
  }

  if (!isSupportedAudioFile(file)) {
    return jsonError(
      "Unsupported audio format. Upload FLAC, M4A, MP3, MP4, MPEG, OGG, WAV, or WebM audio.",
      415,
    );
  }

  const upstreamForm = new FormData();
  upstreamForm.append("file", file, file.name || "audio.webm");
  upstreamForm.append("model", "whisper-1");
  upstreamForm.append("response_format", "verbose_json");
  upstreamForm.append("timestamp_granularities[]", "word");

  let response: Response;
  try {
    response = await fetch(OPENAI_TRANSCRIPTIONS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: upstreamForm,
    });
  } catch {
    return jsonError(
      "The transcription service could not be reached. Please try again.",
      502,
    );
  }

  if (!response.ok) {
    const message = (await openAIErrorMessage(response)).replaceAll(
      apiKey,
      "[redacted]",
    );
    const status = response.status === 429 ? 429 : 502;
    return jsonError(message, status);
  }

  let payload: OpenAITranscript;
  try {
    payload = (await response.json()) as OpenAITranscript;
  } catch {
    return jsonError(
      "The transcription service returned an unreadable response.",
      502,
    );
  }

  if (!payload || typeof payload !== "object") {
    return jsonError(
      "The transcription service returned an unreadable response.",
      502,
    );
  }

  return Response.json(normalizeTranscript(payload));
}
