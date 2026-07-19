# Living Transcript

Living Transcript is a voice-first video studio prototype. Record from the
microphone or upload audio, shape it with an audio-reactive visual language,
add phrase-based captions, and export a browser-rendered WebM preview.

## Current vertical slice

- Microphone recording and local audio upload
- Live Web Audio analysis
- Deterministic Canvas 2D rendering
- Voice Aura, Editorial, and Kinetic Quote styles
- Portrait, square, and landscape compositions
- Editable transcript draft with phrase pacing
- Audio playback and reactive WebM export

Automatic transcription and production MP4 rendering are intentionally left
for the next milestone.

## Run locally

Requires Node.js `>=22.13.0`.

```bash
npm install
npm run dev
```

Use `npm test` to build the site and run its rendered workspace smoke tests.
