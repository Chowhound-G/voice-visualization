import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptUrl = new URL(
  "../whisper-service/run-local-cpu.sh",
  import.meta.url,
);
const scriptPromise = readFile(scriptUrl, "utf8");
const mainPromise = readFile(
  new URL("../whisper-service/app/main.py", import.meta.url),
  "utf8",
);
const serviceReadmePromise = readFile(
  new URL("../whisper-service/README.md", import.meta.url),
  "utf8",
);
const rootReadmePromise = readFile(
  new URL("../README.md", import.meta.url),
  "utf8",
);
const studioPromise = readFile(
  new URL("../app/VoiceStudio.tsx", import.meta.url),
  "utf8",
);
const cpuEnvExamplePromise = readFile(
  new URL("../whisper-service/cpu.env.example", import.meta.url),
  "utf8",
);

test("TC-CPU-001 local startup script is executable, valid shell, and infrastructure-free", async () => {
  const [script, scriptStat] = await Promise.all([
    scriptPromise,
    stat(scriptUrl),
  ]);

  assert.match(script, /^#!\/usr\/bin\/(?:env\s+)?bash\b/);
  assert.match(script, /set\s+-euo\s+pipefail/);
  assert.notEqual(
    scriptStat.mode & 0o111,
    0,
    "run-local-cpu.sh must be executable",
  );
  assert.doesNotThrow(() => {
    execFileSync("/bin/bash", ["-n", fileURLToPath(scriptUrl)], {
      stdio: "pipe",
    });
  }, "run-local-cpu.sh must pass bash syntax validation");

  assert.doesNotMatch(script, /^(?!\s*#)\s*(?:docker|docker-compose|nvidia-smi)\b/im);
  assert.doesNotMatch(script, /WHISPER_DEVICE[^\n]*cuda/i);
  assert.doesNotMatch(script, /OPENAI_API_KEY|api\.openai\.com/i);
});

test("TC-CPU-002 script defaults to CPU/int8/small on loopback and permits overrides", async () => {
  const script = await scriptPromise;

  assert.match(
    script,
    /WHISPER_DEVICE\s*=\s*["']?\$\{WHISPER_DEVICE:-cpu\}["']?/,
  );
  assert.match(
    script,
    /WHISPER_COMPUTE_TYPE\s*=\s*["']?\$\{WHISPER_COMPUTE_TYPE:-int8\}["']?/,
  );
  assert.match(
    script,
    /WHISPER_MODEL\s*=\s*["']?\$\{WHISPER_MODEL:-small\}["']?/,
  );
  assert.match(
    script,
    /(?:WHISPER_HOST|HOST)\s*=\s*["']?\$\{(?:WHISPER_HOST|HOST):-127\.0\.0\.1\}["']?/,
  );
  assert.match(
    script,
    /(?:WHISPER_PORT|PORT)\s*=\s*["']?\$\{(?:WHISPER_PORT|PORT):-8000\}["']?/,
  );
  assert.match(script, /-m\s+uvicorn/i);
  assert.match(script, /app\.main:app/);
  assert.match(script, /--host\s+["']?\$\{?(?:WHISPER_HOST|HOST)/);
  assert.match(script, /--port\s+["']?\$\{?(?:WHISPER_PORT|PORT)/);
  assert.match(script, /--workers\s+1/);
});

test("TC-CPU-003 service derives int8 for CPU without any OpenAI credential", async () => {
  const main = await mainPromise;

  assert.match(main, /device\s+not\s+in\s+\{["']cuda["']\s*,\s*["']cpu["']\}/);
  assert.match(
    main,
    /default_compute_type\s*=\s*["']float16["']\s+if\s+device\s*==\s*["']cuda["']\s+else\s+["']int8["']/,
  );
  assert.match(main, /WHISPER_CPU_THREADS/);
  assert.doesNotMatch(main, /OPENAI_API_KEY|api\.openai\.com/i);
});

test("TC-CPU-004 docs present CPU startup as a no-Docker one-command path", async () => {
  const [serviceReadme, rootReadme] = await Promise.all([
    serviceReadmePromise,
    rootReadmePromise,
  ]);
  const docs = `${serviceReadme}\n${rootReadme}`;

  assert.match(serviceReadme, /\.\/run-local-cpu\.sh/);
  assert.match(rootReadme, /\.\/whisper-service\/run-local-cpu\.sh/);
  assert.match(docs, /CPU/i);
  assert.match(docs, /int8/i);
  assert.match(docs, /127\.0\.0\.1:8000/);
  assert.match(docs, /(?:without|no|does not require)[^\n]{0,50}Docker/i);
  assert.doesNotMatch(docs, /OPENAI_API_KEY|api\.openai\.com/i);
});

test("TC-CPU-005 studio defaults to the loopback service", async () => {
  const studio = await studioPromise;

  assert.match(
    studio,
    /process\.env\.NEXT_PUBLIC_WHISPER_SERVICE_URL(?:\?\.trim\(\))?\s*(?:\?\?|\|\|)\s*["']http:\/\/127\.0\.0\.1:8000["']/,
  );
  assert.doesNotMatch(studio, /OPENAI_API_KEY|api\.openai\.com/i);
});

test("TC-CPU-006 local CPU launcher defaults to 512 MB without defeating overrides", async () => {
  const [script, cpuEnvExample] = await Promise.all([
    scriptPromise,
    cpuEnvExamplePromise,
  ]);

  assert.match(
    script,
    /(?:export\s+)?MAX_UPLOAD_MB\s*=\s*["']?(?:\$\{MAX_UPLOAD_MB:-512\}|512)["']?/,
    "The local CPU launcher must raise its default upload limit to 512 MB",
  );
  assert.match(
    script,
    /\$\{MAX_UPLOAD_MB(?::-512|\+x)\}/,
    "An explicitly supplied MAX_UPLOAD_MB value must take precedence",
  );
  assert.match(
    script,
    /grep[\s\S]{0,180}MAX_UPLOAD_MB[\s\S]{0,260}(?:export\s+)?MAX_UPLOAD_MB\s*=\s*["']?512/,
    "A MAX_UPLOAD_MB value in .env.cpu must also take precedence over the launcher default",
  );
  assert.match(
    cpuEnvExample,
    /^MAX_UPLOAD_MB=512\s*$/m,
    "The local CPU environment example must match the launcher's 512 MB default",
  );
});
