import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const studioSourcePromise = readFile(
  new URL("../app/VoiceStudio.tsx", import.meta.url),
  "utf8",
);
const rendererSourcePromise = readFile(
  new URL("../app/lib/voice-bloom.ts", import.meta.url),
  "utf8",
);

function between(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);

  assert.notEqual(start, -1, `Missing source marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing source marker: ${endMarker}`);
  return source.slice(start, end);
}

function topLevelCallback(source, namePattern, description) {
  const declarations = [...source.matchAll(/^  const\s+(\w+)\s*=\s*useCallback\(/gm)];
  const declaration = declarations.find((candidate) =>
    namePattern.test(candidate[1]),
  );

  assert.ok(declaration, `Expected a dedicated ${description} callback`);

  const start = declaration.index;
  const nextDeclaration = source.indexOf(
    "\n  const ",
    start + declaration[0].length,
  );
  return {
    name: declaration[1],
    block: source.slice(
      start,
      nextDeclaration === -1 ? source.length : nextDeclaration,
    ),
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const emphasisField = String.raw`(?:emphasizedWord|highlightedWord|highlightWord)`;

test("TC-CAP-EDIT-001 controlled caption edits keep cue identity and timestamps stable", async () => {
  const source = await studioSourcePromise;
  const editor = topLevelCallback(
    source,
    /(?:update|edit).*cue|cue.*(?:update|edit)/i,
    "cue-text edit",
  );

  assert.match(editor.block, /set(?:Transcript|Caption)Cues\s*\(\s*\(\w+\)\s*=>/);
  assert.match(editor.block, /\.map\s*\(/);
  assert.match(
    editor.block,
    /\{\s*\.\.\.\w+\s*,[\s\S]*?\btext\s*:/,
    "The edit must copy the existing cue and replace its text",
  );
  assert.doesNotMatch(
    editor.block,
    /\b(?:start|end)\s*:/,
    "Typing must never recalculate or overwrite cue timestamps",
  );
  assert.doesNotMatch(
    editor.block,
    /transcribeAudio\s*\(|buildTimedCues\s*\(/,
    "Typing must not restart transcription or rebuild cue timing",
  );
  const editorComponent = between(
    source,
    "function CaptionCueEditor",
    "function formatCueTime",
  );
  assert.match(source, /key=\{\s*cue\.id\s*\}/);
  assert.match(
    editorComponent,
    /useState\(\s*cue\.text\s*\)/,
    "The editor needs a local draft so playback renders cannot replace text while typing",
  );
  assert.match(editorComponent, /<textarea[\s\S]{0,260}?value=\{\s*draft\s*\}/);
  assert.match(editorComponent, /onChange=\{[\s\S]{0,140}?setDraft\s*\(/);
  assert.match(editorComponent, /onBlur=\{[\s\S]{0,180}?commitDraft\s*\(/);
  assert.match(
    editorComponent,
    /onCommitText\s*\(\s*cue\.id\s*,\s*nextText\s*\)/,
    "Committing the draft must update the same cue by its stable id",
  );
  assert.match(
    source,
    new RegExp(`onCommitText=\\{${escapeRegExp(editor.name)}\\}`),
    "The cue editor must commit through the timing-preserving update callback",
  );
});

test("TC-CAP-EDIT-002 Escape cancels the draft, while Ctrl/Cmd+Enter saves exactly once", async () => {
  const source = await studioSourcePromise;
  const editorComponent = between(
    source,
    "function CaptionCueEditor",
    "function formatCueTime",
  );
  const blurHandler = between(
    editorComponent,
    "onBlur={() => {",
    "onChange={(event) => {",
  );
  const escapeBranch = between(
    editorComponent,
    'if (event.key === "Escape")',
    "} else if (",
  );

  assert.match(editorComponent, /const\s+skipNextBlurRef\s*=\s*useRef\(false\)/);
  const skipCheckIndex = blurHandler.indexOf("skipNextBlurRef.current");
  const resetSkipIndex = blurHandler.indexOf("skipNextBlurRef.current = false");
  const earlyReturnIndex = blurHandler.indexOf("return;");
  const blurCommitIndex = blurHandler.indexOf("commitDraft()");
  assert.ok(
    skipCheckIndex >= 0 &&
      resetSkipIndex >= skipCheckIndex &&
      earlyReturnIndex > resetSkipIndex &&
      blurCommitIndex > earlyReturnIndex,
    "Blur must consume the skip flag before it can commit a draft",
  );

  assert.match(escapeBranch, /skipNextBlurRef\.current\s*=\s*true/);
  assert.match(escapeBranch, /setDraft\(\s*cue\.text\s*\)/);
  assert.match(escapeBranch, /\.blur\(\)/);
  assert.doesNotMatch(
    escapeBranch,
    /commitDraft\s*\(/,
    "Escape must restore the saved cue instead of committing the draft",
  );

  assert.match(
    editorComponent,
    /event\.key\s*===\s*["']Enter["'][\s\S]{0,180}?event\.metaKey\s*\|\|\s*event\.ctrlKey[\s\S]{0,240}?commitDraft\(\)[\s\S]{0,140}?skipNextBlurRef\.current\s*=\s*true[\s\S]{0,140}?\.blur\(\)/,
    "Ctrl/Cmd+Enter must save, then suppress the blur-triggered duplicate commit",
  );
});

test("TC-CAP-SYNC-001 overlapping cue boundaries prefer the later cue and every consumer shares that resolver", async () => {
  const source = await studioSourcePromise;
  const resolverSource = between(
    source,
    "function cueAtTime",
    "function captionAtTime",
  );
  const executableResolver = resolverSource.replace(
    /function cueAtTime\(cues:\s*TranscriptCue\[\],\s*time:\s*number\)/,
    "function cueAtTime(cues, time)",
  );
  const resolveCue = new Function(
    `${executableResolver}\nreturn cueAtTime;`,
  )();
  const cues = [
    { id: "earlier", start: 0, end: 2, text: "first" },
    { id: "later", start: 2.08, end: 4, text: "second" },
  ];

  assert.equal(
    resolveCue(cues, 2.04)?.id,
    "later",
    "At the shared 2.04-second tolerance boundary, the newly starting cue wins",
  );
  const captionSelector = between(
    source,
    "function captionAtTime",
    "function normalizeCaptionWord",
  );
  assert.match(
    captionSelector,
    /cueAtTime\(\s*cues\s*,\s*time\s*\)\?\.text/,
    "Caption text must use the canonical cue resolver",
  );
  assert.match(
    source,
    /const\s+activeCueId\s*=\s*useMemo\([\s\S]{0,180}?cueAtTime\(\s*transcriptCues\s*,\s*currentTime\s*\)\?\.id/,
    "Timeline highlighting must use the same canonical cue resolver",
  );
});

test("TC-CAP-HIGHLIGHT-001 each timed cue owns an explicit manual highlight selection", async () => {
  const source = await studioSourcePromise;
  const cueInterface = between(
    source,
    "interface TranscriptCue",
    "interface WhisperServicePayload",
  );

  assert.match(
    cueInterface,
    new RegExp(`${emphasisField}\\??\\s*:\\s*string\\s*\\|\\s*null`),
    "A highlight belongs to its cue and needs an explicit null (no highlight) state",
  );
  assert.match(source, /\bemphasizedWord\s*===\s*undefined[\s\S]{0,180}>\s*Auto\s*</);
  assert.match(source, /\bemphasizedWord\s*===\s*null[\s\S]{0,180}>\s*None\s*</);
});

test("TC-CAP-HIGHLIGHT-002 English words can be selected per cue and the selection can be cleared", async () => {
  const source = await studioSourcePromise;
  const highlighter = topLevelCallback(
    source,
    /(?:highlight|emphasi)/i,
    "cue-highlight edit",
  );
  const editorComponent = between(
    source,
    "function CaptionCueEditor",
    "function formatCueTime",
  );

  assert.match(highlighter.block, /set(?:Transcript|Caption)Cues\s*\(/);
  assert.match(highlighter.block, /\.map\s*\(/);
  assert.match(highlighter.block, /\.\.\.\w+/);
  assert.match(highlighter.block, new RegExp(`${emphasisField}\\s*:`));
  assert.match(
    editorComponent,
    /captionWordOptions\s*\(\s*(?:draft|cue\.text)\s*\)/,
    "The picker must derive selectable English words from each cue's current text",
  );
  assert.match(editorComponent, /wordOptions\.map\s*\(/);
  const selectionHelper = editorComponent.match(
    /const\s+(\w*(?:Emphasis|Highlight)\w*)\s*=\s*\([^)]*\)\s*=>\s*\{[\s\S]{0,220}?onSetEmphasis\(\s*cue\.id\s*,\s*\w+\s*\)/i,
  );
  const wordSelectionIsWired =
    /onClick=\{\s*\(\)\s*=>\s*onSetEmphasis\(\s*cue\.id\s*,\s*(?:word|token)\s*\)\s*\}/i.test(
      editorComponent,
    ) ||
    Boolean(
      selectionHelper &&
        new RegExp(
          `onClick=\\{\\s*\\(\\)\\s*=>\\s*${escapeRegExp(selectionHelper[1])}\\(\\s*(?:word|token)\\s*\\)\\s*\\}`,
          "i",
        ).test(editorComponent),
    );
  assert.ok(
    wordSelectionIsWired,
    "A word control must save that word on the matching cue",
  );
  const clearSelectionIsWired =
    /onSetEmphasis\(\s*cue\.id\s*,\s*(?:null|["']{2})\s*\)/.test(
      editorComponent,
    ) ||
    Boolean(
      selectionHelper &&
        new RegExp(
          `${escapeRegExp(selectionHelper[1])}\\(\\s*(?:null|["']{2})\\s*\\)`,
        ).test(editorComponent),
    );
  assert.ok(
    clearSelectionIsWired,
    "Every cue needs a control that explicitly removes its highlight",
  );
  assert.match(
    editorComponent,
    /aria-(?:label|pressed)=[\s\S]{0,120}?(?:highlight|background|emphasi)/i,
    "Highlight controls must expose their selected purpose/state accessibly",
  );
  assert.match(
    source,
    new RegExp(`onSetEmphasis=\\{${escapeRegExp(highlighter.name)}\\}`),
    "The per-cue controls must use the immutable cue-highlight callback",
  );
});

test("TC-CAP-HIGHLIGHT-003 editing text reconciles a highlight that is no longer a word in the cue", async () => {
  const source = await studioSourcePromise;
  const editor = topLevelCallback(
    source,
    /(?:update|edit).*cue|cue.*(?:update|edit)/i,
    "cue-text edit",
  );

  assert.match(
    editor.block,
    new RegExp(emphasisField),
    "Text editing must also consider the cue's selected highlight",
  );
  assert.match(
    editor.block,
    /\bnull\b|["']{2}/,
    "An invalid selection must be cleared to the explicit no-highlight state",
  );
  assert.match(
    editor.block,
    /normaliz|reconcil|valid|retain|includes\s*\(|some\s*\(|has\w*Word/i,
    "The selected word must be compared with the edited English words",
  );
});

test("TC-CAP-RENDER-001 preview and captured export pass the active cue's manual highlight to the renderer", async () => {
  const source = await studioSourcePromise;
  const canvasEffect = between(
    source,
    "useEffect(() => {\n    const canvas = canvasRef.current",
    "useEffect(() => {\n    return () => {",
  );
  const exportVideo = between(
    source,
    "const exportVideo = useCallback",
    "useEffect(() => {\n    if (!isRecording)",
  );
  const drawCall = between(
    canvasEffect,
    "drawVoiceFrame(context, {",
    "animationFrame = requestAnimationFrame(render)",
  );

  assert.match(
    canvasEffect,
    /(?:active|current|timed)(?:Transcript|Caption)?Cue|(?:cue|caption)AtTime\s*\(\s*transcriptCues\s*,\s*visualTime\s*\)/i,
    "The render loop must retain the active cue object, not only its text",
  );
  assert.match(
    drawCall,
    new RegExp(`${emphasisField}\\s*:`),
    "drawVoiceFrame must receive the active cue's manual highlight",
  );
  assert.match(
    drawCall,
    new RegExp(`(?:active|current|timed)[\\w]*(?:Cue|Caption)[\\s\\S]{0,100}?${emphasisField}|${emphasisField}[\\s\\S]{0,100}?(?:active|current|timed)[\\w]*(?:Cue|Caption)`, "i"),
    "The highlight sent to the renderer must come from the currently timed cue",
  );
  assert.match(
    exportVideo,
    /canvas\.captureStream\s*\(/,
    "Export must capture the same highlighted preview canvas",
  );
});

test("TC-CAP-RENDER-002 an explicit no-highlight choice disables automatic word backgrounds", async () => {
  const source = await rendererSourcePromise;
  const renderOptions = between(
    source,
    "export interface RenderFrameOptions",
    "interface NormalizedFeatures",
  );
  const emphasisPicker = between(
    source,
    "function findEmphasizedWordIndexes",
    "function captionFont",
  );

  const nullableOption = new RegExp(
    `${emphasisField}\\??\\s*:\\s*(?:string\\s*\\|\\s*null|null\\s*\\|\\s*string)`,
  ).test(renderOptions);
  const nullDisablesAuto =
    /requested\w*\s*!==\s*undefined/.test(emphasisPicker) &&
    /requested\w*\s*\?\?\s*["']{2}/.test(emphasisPicker) &&
    /if\s*\(\s*!requestedWords\.length\s*\)\s*return\s+\w+/.test(
      emphasisPicker,
    );
  const emptyDisablesAuto =
    /requested\w*\s*!==\s*undefined/.test(emphasisPicker) &&
    /return\s+(?:normalizeWord\([^)]*\)|["']{2})/.test(emphasisPicker);

  assert.ok(
    (nullableOption && nullDisablesAuto) || emptyDisablesAuto,
    "Manual 'none' must remain empty; it must not fall back to automatic highlighting",
  );
});
