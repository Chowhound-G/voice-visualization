# Architecture

Living Transcript has two primary runtimes: a browser studio and an independent
Python transcription service.

## Components

### Web studio

The web application is built with React, Next-compatible Vinext, Vite, and
Cloudflare Workers-compatible output.

Responsibilities:

- microphone recording and audio upload;
- audio playback and Web Audio analysis;
- synchronized subtitle state;
- manual caption and highlighted-word editing;
- Canvas 2D visualization;
- MediaRecorder-based WebM export.

### Whisper service

The FastAPI service uses faster-whisper and CTranslate2.

Responsibilities:

- streaming multipart upload validation;
- temporary file lifecycle;
- lazy model loading;
- Silero voice activity detection;
- language detection;
- word timestamps and probabilities;
- concurrency and upload-size controls.

## Data flow

1. The browser records or receives an audio file.
2. The file is posted to the configured `/transcribe` endpoint.
3. The service returns text, duration, language, and word timestamps.
4. The browser groups words into readable timed cues.
5. A shared cue resolver selects the active subtitle from playback time.
6. Manual text edits preserve the original cue timing.
7. The same caption state feeds both live preview and exported video.

## Caption model

Each cue contains:

```ts
{
  id: string;
  start: number;
  end: number;
  text: string;
  emphasizedWord: string | null | undefined;
}
```

`undefined` selects automatic emphasis, `null` disables emphasis, and a string
selects a word or contiguous phrase. Text and emphasis are saved atomically.

## Trust boundaries

- The browser treats the configured Whisper URL as an external service.
- The default URL is loopback and requires no secret.
- A remote deployment should terminate TLS before FastAPI.
- CORS uses exact origins rather than a wildcard.
- Audio, transcripts, and access keys are not committed or stored in Sites
  configuration files.

## Export pipeline

The Canvas renderer produces video frames while a Web Audio destination
provides the original audio track. MediaRecorder combines them into a WebM
download. Caption selection uses the audio element's current time, so preview
and export share the same timing source.
