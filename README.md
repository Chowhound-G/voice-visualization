# Living Transcript

Living Transcript is a voice-first video studio prototype. Record from the
microphone or upload audio, shape it with an audio-reactive visual language,
generate synchronized captions with your own local Whisper service, and export a
browser-rendered WebM preview.

## Current vertical slice

- Microphone recording and local audio upload
- Live Web Audio analysis
- Deterministic Canvas 2D rendering
- Voice Aura, Editorial, and Kinetic Quote styles
- Portrait, square, and landscape compositions
- Word-timed transcription from an independent Python/faster-whisper service
- Editable subtitle cues that retain their start and end times
- Audio playback and reactive WebM export

## Run locally

Requires Node.js `>=22.13.0` and Python `>=3.9`. Start the local CPU service
from the project root; Docker and an NVIDIA GPU are not required:

```bash
./whisper-service/run-local-cpu.sh
```

The default multilingual `small` model prioritizes caption quality. For the
fastest first test, use:

```bash
WHISPER_MODEL=tiny ./whisper-service/run-local-cpu.sh
```

The model downloads only when the first audio is transcribed and is reused
later.

In a second terminal, start the studio:

```bash
npm install
npm run dev
```

The studio defaults to `http://127.0.0.1:8000`. You can change the Python
service address in the interface or set `NEXT_PUBLIC_WHISPER_SERVICE_URL` in a
root `.env.local` file. See [`whisper-service/README.md`](whisper-service/README.md)
for CPU, CUDA/GPU, model, CORS, and optional access-key settings.

Use `npm test` to build the site and run all service/frontend contract tests.
