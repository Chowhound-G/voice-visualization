import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

let workerPromise;

function loadWorker() {
  workerPromise ??= import(
    new URL(
      `../dist/server/index.js?transcribe-route-test=${process.pid}-${Date.now()}`,
      import.meta.url,
    ).href
  ).then(({ default: worker }) => worker);

  return workerPromise;
}

const workerEnv = {
  ASSETS: {
    fetch: async () => new Response("Not found", { status: 404 }),
  },
};

const workerContext = {
  waitUntil() {},
  passThroughOnException() {},
};

async function postTranscription(body) {
  const worker = await loadWorker();
  return worker.fetch(
    new Request("http://localhost/api/transcribe", {
      method: "POST",
      body,
    }),
    workerEnv,
    workerContext,
  );
}

test("TC-API-TRANSCRIBE-001 reports missing server configuration without exposing details", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;

  try {
    const response = await postTranscription(new FormData());
    const payload = await response.json();

    assert.equal(response.status, 503);
    assert.deepEqual(payload, {
      error:
        "Transcription is temporarily unavailable because the service is not configured.",
    });
    assert.doesNotMatch(JSON.stringify(payload), /OPENAI_API_KEY|Bearer/i);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test("TC-API-TRANSCRIBE-002 validates the multipart file before calling OpenAI", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousFetch = globalThis.fetch;
  let upstreamCalls = 0;
  process.env.OPENAI_API_KEY = "test-secret";
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return new Response();
  };

  try {
    const missingResponse = await postTranscription(new FormData());
    assert.equal(missingResponse.status, 400);

    const unsupportedForm = new FormData();
    unsupportedForm.append(
      "file",
      new File(["not audio"], "notes.txt", { type: "text/plain" }),
    );
    const unsupportedResponse = await postTranscription(unsupportedForm);
    assert.equal(unsupportedResponse.status, 415);

    const emptyForm = new FormData();
    emptyForm.append(
      "file",
      new File([], "empty.wav", { type: "audio/wav" }),
    );
    const emptyResponse = await postTranscription(emptyForm);
    assert.equal(emptyResponse.status, 400);

    const routeSource = await readFile(
      new URL("../app/api/transcribe/route.ts", import.meta.url),
      "utf8",
    );
    assert.match(routeSource, /MAX_AUDIO_BYTES\s*=\s*25\s*\*\s*1024\s*\*\s*1024/);
    assert.match(routeSource, /file\.size\s*>\s*MAX_AUDIO_BYTES/);
    assert.match(routeSource, /413/);
    assert.equal(upstreamCalls, 0);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test("TC-API-TRANSCRIBE-003 sends Whisper word timestamps and normalizes the response", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = "test-secret";

  globalThis.fetch = async (input, init) => {
    assert.equal(input, "https://api.openai.com/v1/audio/transcriptions");
    assert.equal(init?.method, "POST");
    assert.equal(init?.headers?.Authorization, "Bearer test-secret");
    assert.ok(init?.body instanceof FormData);
    assert.equal(init.body.get("model"), "whisper-1");
    assert.equal(init.body.get("response_format"), "verbose_json");
    assert.equal(init.body.get("timestamp_granularities[]"), "word");
    assert.ok(init.body.get("file") instanceof File);

    return Response.json({
      text: "Hello world",
      language: "english",
      duration: 1.25,
      words: [
        { word: "Hello", start: 0, end: 0.5 },
        { word: " world", start: 0.55, end: 1.25 },
        { word: "invalid", start: "soon", end: 2 },
      ],
      segments: [{ ignored: true }],
    });
  };

  try {
    const form = new FormData();
    form.append(
      "file",
      new File(["audio bytes"], "sample.webm", { type: "audio/webm" }),
    );

    const response = await postTranscription(form);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      text: "Hello world",
      language: "english",
      duration: 1.25,
      words: [
        { word: "Hello", start: 0, end: 0.5 },
        { word: " world", start: 0.55, end: 1.25 },
      ],
    });
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});
