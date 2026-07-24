# Living Transcript

Turn spoken audio into an expressive, caption-led video — with local Whisper
transcription, editable timed subtitles, audio-reactive Canvas animation, and
browser-based video export.

![Living Transcript social preview](public/og.png)

## Why this project

Podcast and voice content often loses its character when it becomes a plain
transcript. Living Transcript keeps the original audio at the center and adds a
visual layer that is useful for clips, social posts, explainers, and podcast
previews.

The speech model is not an OpenAI API integration. Transcription runs in a
separate Python service powered by
[faster-whisper](https://github.com/SYSTRAN/faster-whisper), locally on CPU or
on an NVIDIA GPU.

## Features

- Record with the browser microphone or upload an audio file
- Run multilingual Whisper locally without an API key
- Generate word-timed subtitle cues
- Edit one subtitle at a time without changing its timing
- Choose automatic, manual, or no word highlight for every caption
- Preview audio-reactive Canvas 2D animation
- Switch between portrait, square, and landscape formats
- Export the composition and original audio as a WebM video
- Accept long podcast uploads with a configurable size limit

## Quick start

### Requirements

- Node.js 22.13 or newer
- Python 3.9 or newer
- macOS, Linux, or Windows with a compatible Python environment

Docker and an NVIDIA GPU are optional.

### 1. Start local Whisper

From the repository root:

```bash
./whisper-service/run-local-cpu.sh
```

The default multilingual `small` model runs with CPU `int8` inference. For a
faster first test:

```bash
WHISPER_MODEL=tiny ./whisper-service/run-local-cpu.sh
```

The model is downloaded on the first transcription and then reused from the
local cache.

### 2. Start the web studio

In another terminal:

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The studio connects to
`http://127.0.0.1:8000` by default.

### 3. Create a clip

1. Upload audio or record a take.
2. Wait for local Whisper to generate timed captions.
3. Click any caption to edit it.
4. Select `Auto`, `None`, or a specific English word to highlight.
5. Click **Save caption**.
6. Choose a visual style, motion level, and aspect ratio.
7. Export the reactive preview.

## Configuration

Copy the root example if the Whisper service is not running on the default
address:

```bash
cp .env.example .env.local
```

```dotenv
NEXT_PUBLIC_WHISPER_SERVICE_URL=http://127.0.0.1:8000
```

The Python service has separate CPU and GPU configuration. See
[whisper-service/README.md](whisper-service/README.md) for models, CUDA,
CORS, upload limits, authentication, and production deployment.

## Architecture

```mermaid
flowchart LR
  Audio["Microphone or audio file"] --> Web["Next/Vinext studio"]
  Web --> Whisper["Python + faster-whisper"]
  Whisper --> Cues["Word-timed caption cues"]
  Cues --> Editor["Subtitle and highlight editor"]
  Audio --> Canvas["Web Audio + Canvas renderer"]
  Editor --> Canvas
  Canvas --> Export["MediaRecorder WebM export"]
```

The frontend and transcription service are intentionally independent. Audio is
sent only to the Whisper URL configured in the studio. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the complete data flow.

## Development

```bash
npm run lint
npm test
```

`npm test` builds the production site and runs frontend, recording,
transcription, subtitle-editing, visualization, and Whisper service contracts.

Additional documentation:

- [Development guide](docs/DEVELOPMENT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## Privacy and limitations

- The default service binds to `127.0.0.1`; audio stays on your computer.
- No OpenAI API key is used.
- A remote Whisper service should be protected with TLS, authentication, and
  rate limiting.
- Browser video encoding support varies. The current exporter prefers WebM and
  is best tested in Chromium-based browsers.
- Saved edits live in the current browser session. Changing the audio or
  re-transcribing creates a new caption set.

## Roadmap

Near-term work includes project persistence, SRT/VTT import and export,
speaker-aware captions, richer templates, MP4 rendering, and improved long-form
editing. See [docs/ROADMAP.md](docs/ROADMAP.md).

## License

[MIT](LICENSE)
