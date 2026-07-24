# Development Guide

## Repository layout

```text
app/                 React studio, metadata, and Canvas renderer
tests/               Node-based behavior and contract tests
whisper-service/     FastAPI and faster-whisper service
worker/              Cloudflare-compatible worker entry
docs/                Project documentation
```

## Frontend

```bash
npm install
npm run dev
```

Useful commands:

```bash
npm run lint
npm run build
npm test
```

The development server reads `NEXT_PUBLIC_WHISPER_SERVICE_URL` from
`.env.local`. Do not place service secrets in a browser-visible variable.

## Local CPU transcription

```bash
./whisper-service/run-local-cpu.sh
```

The launcher defaults to `small`, CPU, `int8`, one inference worker, and a
512 MB upload limit. Use `WHISPER_MODEL=tiny` when iterating quickly.

## GPU transcription

```bash
cd whisper-service
cp .env.example .env
docker compose up --build
```

See [the service README](../whisper-service/README.md) for CUDA prerequisites.

## Testing strategy

The suite covers:

- recorder lifecycle and WAV normalization;
- Whisper service API contracts;
- stale transcription response protection;
- cue timing and boundary selection;
- real caption editor state transitions through a minimal React hook driver;
- manual word emphasis;
- visualization style contracts;
- production build and server-rendered app structure.

For visual changes, include a screenshot in the pull request and test keyboard
focus, narrow screens, long captions, and an audio file with many cues.

## Coding notes

- Keep browser audio work inside client components.
- Preserve cue timing during manual edits.
- Use one canonical cue-at-time resolver.
- Never place a Whisper API key in `NEXT_PUBLIC_*`.
- Keep the Python service independently deployable.
- Avoid committing `dist`, `.next`, `.venv`, model caches, or recordings.
