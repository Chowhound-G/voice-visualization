# Living Transcript Whisper Service

Independent FastAPI service for multilingual speech-to-text with
[faster-whisper](https://github.com/SYSTRAN/faster-whisper). It returns editable
word-level timestamps for the Living Transcript video renderer.

The model is loaded lazily: `/health` starts immediately, and the first
`/transcribe` request downloads and initializes the model. Later requests reuse
the same in-memory model and local cache.

## macOS / local CPU quick start

This path does not require Docker, CUDA, an NVIDIA GPU, or a system FFmpeg
installation. It uses faster-whisper with CPU `int8` inference and binds only to
the local loopback interface.

Prerequisite: Python 3.9 or newer. On macOS with Homebrew:

```bash
brew install python@3.12
```

Start the service from this directory:

```bash
./run-local-cpu.sh
```

The first run creates `.venv`, installs the pinned Python dependencies, and
starts the API at `http://127.0.0.1:8000`. It does **not** download a speech
model during startup. Confirm that it is running with:

```bash
curl http://127.0.0.1:8000/health
```

The multilingual `small` model is downloaded into
`~/Library/Caches/LivingTranscript/faster-whisper` only when the first audio
file is submitted to `/transcribe`. Stop the service with `Ctrl-C`; later starts
reuse both the virtual environment and model cache.

For optional settings, copy the CPU example before starting:

```bash
cp cpu.env.example .env.cpu
./run-local-cpu.sh
```

The launcher defaults to `WHISPER_DEVICE=cpu`, `WHISPER_COMPUTE_TYPE=int8`, and
the `small` model. Local CPU uploads default to 512 MB so that long podcast
recordings are accepted. CPU threads, VAD, CORS, the upload limit, and the
optional API key can be changed in `.env.cpu`. Launcher settings can be
overridden for one run; for example, use `tiny` for the quickest first test,
select another port, or allow a larger local upload:

```bash
WHISPER_MODEL=tiny WHISPER_PORT=8001 ./run-local-cpu.sh
MAX_UPLOAD_MB=1024 ./run-local-cpu.sh
```

The 512 MB default applies only to `run-local-cpu.sh`. Docker and remote
deployments retain the service's safer 100 MB default unless `MAX_UPLOAD_MB` is
set explicitly.

On an Apple Silicon Mac, the default remains CPU inference—faster-whisper does
not use Metal through this path. `tiny` or `base` is useful for a faster trial;
multilingual `small` retains better accuracy but takes longer. Override
`WHISPER_DOWNLOAD_ROOT` to put the model cache somewhere else.

## GPU quick start

Prerequisites:

- Docker Engine with Docker Compose
- NVIDIA Container Toolkit
- An NVIDIA driver compatible with CUDA 12

```bash
cp .env.example .env
docker compose up --build
```

The API is then available at `http://127.0.0.1:8000`; interactive documentation
is at `http://127.0.0.1:8000/docs`.

The Dockerfile follows the current faster-whisper requirement of CUDA 12,
cuBLAS 12, and cuDNN 9 by using the officially recommended
`nvidia/cuda:12.3.2-cudnn9-runtime-ubuntu22.04` base image. The image does not
download a Whisper model during the build.

## API

### `GET /health`

This endpoint does not load the model.

```json
{
  "status": "ok",
  "model": "small",
  "device": "cuda",
  "compute_type": "float16",
  "model_loaded": false,
  "word_timestamps": true,
  "max_upload_mb": 100
}
```

### `POST /transcribe`

Send a multipart request with a `file` field. Omit `language` for automatic
language detection, or pass a Whisper language code such as `en`, `zh`, or
`es`.

```bash
curl --fail-with-body \
  -F "file=@podcast.m4a" \
  -F "language=zh" \
  http://127.0.0.1:8000/transcribe
```

Response schema:

```json
{
  "text": "Welcome to the show.",
  "language": "en",
  "language_probability": 0.98,
  "duration": 2.4,
  "duration_after_vad": 2.1,
  "words": [
    { "word": "Welcome", "start": 0.1, "end": 0.62, "probability": 0.97 },
    { "word": "to", "start": 0.64, "end": 0.78, "probability": 0.99 }
  ],
  "model": "small",
  "device": "cuda"
}
```

Word timestamps and probabilities come from faster-whisper. Silero VAD is
enabled by default to remove long silent sections. API errors use FastAPI's
standard `{"detail": "..."}` shape.

Supported uploads include common audio/container formats such as WAV, MP3,
M4A, MP4, FLAC, OGG, Opus, and WebM. Uploads are streamed to a private temporary
file, limited by `MAX_UPLOAD_MB`, and deleted after every successful or failed
request.

## Configuration

Copy `.env.example` to `.env` and change values as needed.

| Variable | Default | Purpose |
| --- | --- | --- |
| `WHISPER_MODEL` | `small` | Model name or local CTranslate2 model path |
| `WHISPER_DEVICE` | `cuda` | `cuda` or `cpu` |
| `WHISPER_DEVICE_INDEX` | `0` | CUDA device index |
| `WHISPER_COMPUTE_TYPE` | `float16` on CUDA | CTranslate2 precision |
| `WHISPER_MULTILINGUAL` | `true` | Enable multilingual per-segment behavior |
| `WHISPER_BEAM_SIZE` | `5` | Decoding beam size |
| `WHISPER_VAD_FILTER` | `true` | Enable Silero VAD |
| `WHISPER_VAD_MIN_SILENCE_MS` | `500` | Silence threshold used by VAD |
| `WHISPER_CPU_THREADS` | `0` | CTranslate2 CPU threads; `0` lets it choose |
| `WHISPER_NUM_WORKERS` | `1` | CTranslate2 inference workers |
| `MAX_CONCURRENT_TRANSCRIPTIONS` | `1` | Parallel requests admitted to inference |
| `MAX_UPLOAD_MB` | `100` (`512` via local CPU launcher) | Per-upload size limit |
| `WHISPER_DOWNLOAD_ROOT` | unset | Persistent model directory |
| `WHISPER_LOCAL_FILES_ONLY` | `false` | Refuse model network downloads when `true` |
| `WHISPER_TEMP_DIR` | system temp | Temporary upload directory |
| `CORS_ALLOW_ORIGINS` | three app/local origins | Comma-separated allowed browser origins |
| `WHISPER_API_KEY` | unset | Optional Bearer token required by `/transcribe` |
| `LOG_LEVEL` | `INFO` | Python log level |

The built-in CORS defaults are:

- `http://localhost:3000`
- `http://127.0.0.1:3000`
- `https://living-transcript-studio.gguoxingg.chatgpt.site`

Wildcard CORS is rejected. If `WHISPER_API_KEY` is set, send it as an
authorization header; leaving it empty keeps local development unauthenticated:

```bash
curl --fail-with-body \
  -H "Authorization: Bearer $WHISPER_API_KEY" \
  -F "file=@podcast.m4a" \
  http://127.0.0.1:8000/transcribe
```

### Calling localhost from the hosted studio

Modern browsers generally treat loopback origins as potentially trustworthy,
so the HTTPS studio can call `http://127.0.0.1:8000`. Browser security still
applies:

- CORS permits only the configured exact origins.
- Legacy Chromium Private Network Access preflights receive
  `Access-Control-Allow-Private-Network: true` only when their `Origin` is on
  that allowlist.
- Newer browsers may ask the user for local-network access. Enterprise policy,
  browser settings, or extensions can still deny the request.

Keep the service on loopback and let the browser connect to it directly. Do not
publish the unauthenticated port to a public interface merely to avoid a local
network prompt.

## Manual CPU mode

If a managed virtual environment is preferred, the equivalent manual setup is:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
export WHISPER_DEVICE=cpu
export WHISPER_COMPUTE_TYPE=int8
export WHISPER_DOWNLOAD_ROOT="$PWD/.models"
uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

The CUDA image can also run in CPU mode without `--gpus`; build it and start it
with the same two CPU environment overrides. The provided Compose file requests
all available NVIDIA GPUs because CUDA is the default deployment mode.

## Production notes

- Keep one Uvicorn process per container. Each process loads its own model and
  consumes separate GPU memory; scale with additional containers when needed.
- `MAX_CONCURRENT_TRANSCRIPTIONS=1` is conservative for a single GPU. Increase
  it only after measuring VRAM usage.
- Persist `/models` so restarts do not download the model again.
- Place the service behind TLS, authentication, and request-rate limiting when
  it is reachable outside a trusted network. The optional service API key is a
  shared secret, not a replacement for user authentication.
- Docker Compose publishes the API only on `127.0.0.1:8000` by default. Put a
  controlled reverse proxy in front of it instead of binding it directly to all
  interfaces.
- `/health` is a liveness endpoint. `model_loaded` shows whether the first model
  initialization has completed.

faster-whisper decodes media through PyAV, whose wheels bundle the FFmpeg
libraries; a separate `ffmpeg` system package is not required.
