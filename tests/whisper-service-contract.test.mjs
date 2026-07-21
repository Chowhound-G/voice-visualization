import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const mainPromise = readFile(
  new URL("../whisper-service/app/main.py", import.meta.url),
  "utf8",
);
const requirementsPromise = readFile(
  new URL("../whisper-service/requirements.txt", import.meta.url),
  "utf8",
);
const dockerfilePromise = readFile(
  new URL("../whisper-service/Dockerfile", import.meta.url),
  "utf8",
);
const composePromise = readFile(
  new URL("../whisper-service/docker-compose.yml", import.meta.url),
  "utf8",
);
const envExamplePromise = readFile(
  new URL("../whisper-service/.env.example", import.meta.url),
  "utf8",
);
const studioPromise = readFile(
  new URL("../app/VoiceStudio.tsx", import.meta.url),
  "utf8",
);
const packagePromise = readFile(
  new URL("../package.json", import.meta.url),
  "utf8",
).then(JSON.parse);

test("TC-WHISPER-SVC-001 transcription runs in FastAPI/faster-whisper, not the browser or Next", async () => {
  const [main, requirements, studio, packageJson] = await Promise.all([
    mainPromise,
    requirementsPromise,
    studioPromise,
    packagePromise,
  ]);

  assert.match(main, /from\s+fastapi\s+import[\s\S]*\bFastAPI\b/);
  assert.match(main, /from\s+faster_whisper\s+import\s+WhisperModel/);
  assert.match(requirements, /^fastapi(?:\[standard\])?\b/im);
  assert.match(requirements, /^faster-whisper\b/im);
  assert.match(requirements, /^python-multipart\b/im);
  assert.match(requirements, /^uvicorn(?:\[standard\])?\b/im);

  assert.equal(
    packageJson.dependencies?.["@huggingface/transformers"],
    undefined,
    "The web bundle must not ship a browser Whisper runtime",
  );
  assert.doesNotMatch(studio, /new\s+Worker\s*\(|local-whisper\.worker/i);
  assert.doesNotMatch(studio, /@huggingface\/transformers/i);

  await assert.rejects(
    readFile(new URL("../app/api/transcribe/route.ts", import.meta.url), "utf8"),
    (error) => error?.code === "ENOENT",
    "The frontend must call the independent service without a Next API proxy",
  );
});

test("TC-WHISPER-SVC-002 service exposes health and multipart transcription endpoints with CORS", async () => {
  const [main, studio] = await Promise.all([mainPromise, studioPromise]);

  assert.match(main, /app\s*=\s*FastAPI\s*\(/);
  assert.match(main, /@app\.get\(\s*["']\/health["']/);
  assert.match(main, /@app\.post\(\s*["']\/transcribe["']/);
  assert.match(main, /\bUploadFile\b/);
  assert.match(main, /\bFile\s*\(/);
  assert.match(main, /CORSMiddleware/);
  assert.match(main, /add_middleware\(\s*CORSMiddleware/);
  assert.match(main, /allow_origins\s*=/);
  assert.match(
    main,
    /CORS_(?:ALLOW_)?ORIGINS|ALLOWED_ORIGINS/,
    "Allowed browser origins must be configurable for local and hosted clients",
  );
  assert.match(
    main,
    /["'](?:status|ready)["']\s*:|\bstatus\s*:\s*str/,
    "The health response must expose readiness",
  );
  assert.match(main, /\bword_timestamps\s*:\s*bool/);
  assert.match(studio, /health\.word_timestamps\s*!==\s*true/);
});

test("TC-WHISPER-SVC-003 faster-whisper returns normalized word timestamps on CUDA", async () => {
  const main = await mainPromise;

  assert.match(main, /WhisperModel\s*\(/);
  assert.match(main, /WHISPER_(?:MODEL|MODEL_SIZE)/);
  assert.match(main, /WHISPER_DEVICE/);
  assert.match(main, /["']cuda["']/i);
  assert.match(main, /device\s*=\s*\w+/);
  assert.match(main, /compute_type\s*=/);
  assert.match(
    main,
    /\.transcribe\([\s\S]*?word_timestamps\s*=\s*True/,
    "The GPU model must request word-level timestamps",
  );
  assert.match(main, /segment\.words|segments[\s\S]*\.words/);
  assert.match(main, /word\.word/);
  assert.match(main, /word\.start/);
  assert.match(main, /word\.end/);
  assert.match(main, /["']words["']\s*:|\bwords\s*:\s*list/);
  assert.match(main, /["']text["']\s*:|\btext\s*:\s*str/);
});

test("TC-WHISPER-SVC-004 Docker deployment reserves an NVIDIA GPU and exposes port 8000", async () => {
  const [dockerfile, compose, envExample] = await Promise.all([
    dockerfilePromise,
    composePromise,
    envExamplePromise,
  ]);

  assert.match(
    dockerfile,
    /^FROM\s+(?:nvidia\/cuda:[^\n]+|pytorch\/pytorch:[^\n]*cuda[^\n]*)/im,
  );
  assert.match(
    dockerfile,
    /pip\s+install[^\n]*(?:-r|--requirement)\s+requirements\.txt/i,
  );
  assert.match(dockerfile, /EXPOSE\s+8000/i);
  assert.match(
    dockerfile,
    /uvicorn\s+app\.main:app|["']uvicorn["'][\s\S]{0,80}["']app\.main:app["']/i,
  );

  assert.match(
    compose,
    /ports\s*:[\s\S]{0,160}(?:8000:8000|\$\{WHISPER_PORT:-8000\}:8000)/,
  );
  const usesGpuShorthand = /gpus\s*:\s*(?:all|["']all["'])/i.test(compose);
  const usesDeviceReservation =
    /deploy\s*:[\s\S]*?resources\s*:[\s\S]*?reservations\s*:[\s\S]*?devices\s*:/i.test(
      compose,
    ) &&
    /driver\s*:\s*nvidia/i.test(compose) &&
    /capabilities\s*:\s*(?:\[[^\]]*gpu[^\]]*\]|[\r\n\s-]*gpu\b)/i.test(
      compose,
    );
  assert.ok(
    usesGpuShorthand || usesDeviceReservation,
    "Compose must request an NVIDIA GPU",
  );
  assert.match(`${compose}\n${envExample}`, /WHISPER_DEVICE\s*[:=]\s*cuda/i);
});

test("TC-WHISPER-SVC-005 browser posts audio to a configurable standalone service", async () => {
  const studio = await studioPromise;

  assert.match(
    studio,
    /process\.env\.NEXT_PUBLIC_WHISPER_SERVICE_URL(?:\?\.trim\(\))?\s*(?:\?\?|\|\|)\s*["']http:\/\/127\.0\.0\.1:8000["']/,
  );
  assert.match(studio, /const\s+formData\s*=\s*new\s+FormData\s*\(\s*\)/);
  assert.match(studio, /formData\.append\(\s*["']file["']\s*,\s*file/);
  assert.match(
    studio,
    /(?:fetch|whisperServiceFetch)\(\s*`\$\{[^}]*whisper[^}]*\}\/transcribe`/i,
    "Audio must be posted directly to the configured Python service",
  );
  assert.doesNotMatch(
    studio,
    /(?:fetch|whisperServiceFetch)\(\s*["']\/api\/transcribe/,
  );
  assert.match(studio, /new\s+AbortController\s*\(\s*\)/);
  assert.match(studio, /signal\s*:\s*\w+\.signal/);
  assert.match(studio, /localStorage\.setItem\(\s*WHISPER_SERVICE_STORAGE_KEY/);
  assert.match(studio, /localStorage\.getItem\(\s*WHISPER_SERVICE_STORAGE_KEY/);
});

test("TC-WHISPER-SVC-006 health reports the effective upload limit to the studio", async () => {
  const [main, studio] = await Promise.all([mainPromise, studioPromise]);
  const healthModelStart = main.indexOf("class HealthResponse");
  const healthEndpointStart = main.indexOf('@app.get("/health"');

  assert.notEqual(healthModelStart, -1, "Missing health response model");
  assert.notEqual(healthEndpointStart, -1, "Missing health endpoint");

  const healthModel = main.slice(
    healthModelStart,
    main.indexOf("\n\nclass ", healthModelStart + 1),
  );
  const healthEndpoint = main.slice(
    healthEndpointStart,
    main.indexOf("\n\nasync def ", healthEndpointStart + 1),
  );

  assert.match(healthModel, /max_upload_mb\s*:\s*int/);
  assert.match(
    healthEndpoint,
    /max_upload_mb\s*=\s*settings\.max_upload_bytes\s*\/\/\s*\(\s*1024\s*\*\s*1024\s*\)/,
    "Health must return the configured limit, including local overrides",
  );
  assert.match(
    studio,
    /interface\s+WhisperServiceHealth[\s\S]{0,320}max_upload_mb\?\s*:\s*number/,
  );
  assert.match(
    studio,
    /whisperServiceHealth\?\.max_upload_mb[\s\S]{0,180}up to \$\{whisperServiceHealth\.max_upload_mb\} MB/,
    "The connection status must show users the effective upload ceiling",
  );
});
