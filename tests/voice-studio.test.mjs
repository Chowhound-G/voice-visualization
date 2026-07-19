import assert from "node:assert/strict";
import test from "node:test";

const PRODUCT_NAME = /Living Transcript/i;
const STARTER_PREVIEW_META =
  /<meta(?=[^>]*\bname=["']codex-preview["'])(?=[^>]*\bcontent=["']development["'])[^>]*>/i;

let workerPromise;

function loadWorker() {
  workerPromise ??= import(
    new URL(
      `../dist/server/index.js?voice-studio-test=${process.pid}-${Date.now()}`,
      import.meta.url,
    ).href
  ).then(({ default: worker }) => worker);

  return workerPromise;
}

async function renderHome() {
  const worker = await loadWorker();
  const response = await worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );

  return { response, html: await response.text() };
}

function textContent(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#x20;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function accessibleNamesFor(html, element) {
  const tags =
    html.match(new RegExp(`<${element}\\b[\\s\\S]*?<\\/${element}>`, "gi")) ??
    [];

  return tags.map((tag) => {
    const ariaLabel = tag.match(/\baria-label=["']([^"']+)["']/i)?.[1];
    return `${ariaLabel ?? ""} ${textContent(tag)}`.trim();
  });
}

function assertHasNamedButton(html, name) {
  const buttonNames = accessibleNamesFor(html, "button");
  assert.ok(
    buttonNames.some((accessibleName) => name.test(accessibleName)),
    `Expected a button named ${name}; found: ${buttonNames.join(", ") || "none"}`,
  );
}

test("TC-STUDIO-001 server-renders the Living Transcript workspace", async () => {
  const { response, html } = await renderHome();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  assert.match(html, /<title>[^<]*Living Transcript[^<]*<\/title>/i);
  assert.match(html, /<main\b/i);
  assert.match(textContent(html), PRODUCT_NAME);
  assert.ok(
    accessibleNamesFor(html, "h1").some(Boolean),
    "Expected the workspace to have a visible level-one heading",
  );
  assert.doesNotMatch(html, STARTER_PREVIEW_META);
  assert.doesNotMatch(textContent(html), /Your site is taking shape|Codex is working/i);
});

test("TC-STUDIO-002 exposes the core audio creation actions", async () => {
  const { html } = await renderHome();

  assertHasNamedButton(html, /record/i);
  assertHasNamedButton(html, /upload|import/i);
  assertHasNamedButton(html, /export|render/i);
});

test("TC-STUDIO-003 labels the visualization and transcript surfaces", async () => {
  const { html } = await renderHome();
  const visibleText = textContent(html);
  const visualizationNames = accessibleNamesFor(html, "canvas").join(" ");

  assert.match(
    visualizationNames,
    /Voice Bloom|voice (?:animation|visuali[sz](?:ation|er))/i,
  );
  assert.match(visibleText, /Transcript/i);
  assert.match(visibleText, /9:16/);
  assert.match(visibleText, /16:9/);

  const namedRegions = [
    ...accessibleNamesFor(html, "section"),
    ...accessibleNamesFor(html, "aside"),
  ].join(" ");
  assert.match(namedRegions, /preview|visuali[sz](?:ation|er)|voice bloom/i);
  assert.match(namedRegions, /transcript/i);
});
