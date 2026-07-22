import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { transform } from "esbuild";

const sourcePromise = readFile(
  new URL("../app/VoiceStudio.tsx", import.meta.url),
  "utf8",
);

function between(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);

  assert.notEqual(start, -1, `Missing source marker: ${startMarker}`);
  assert.notEqual(end, -1, `Missing source marker: ${endMarker}`);
  return source.slice(start, end);
}

const compiledRuntimePromise = sourcePromise.then(async (source) => {
  const editorAndWordHelpers = between(
    source,
    "function normalizeCaptionWord",
    "function formatCueTime",
  );
  const saveCueCallback = between(
    source,
    "  const saveTranscriptCue = useCallback",
    "  const seekToCue = useCallback",
  );
  const testModule = `
${editorAndWordHelpers}

function makeSaveTranscriptCue(
  setTranscriptCues,
  setEditingCueId,
  setExportNotice,
) {
  const useCallback = (callback) => callback;
${saveCueCallback}
  return saveTranscriptCue;
}

module.exports = {
  CaptionCueEditor,
  captionContainsWord,
  captionWordOptions,
  makeSaveTranscriptCue,
};
`;
  const transformed = await transform(testModule, {
    format: "cjs",
    jsx: "transform",
    jsxFactory: "h",
    loader: "tsx",
    target: "es2022",
  });
  return transformed.code;
});

function createHookRuntime() {
  const slots = [];
  let hookIndex = 0;

  const useState = (initialValue) => {
    const slot = hookIndex;
    hookIndex += 1;
    if (!(slot in slots)) {
      slots[slot] =
        typeof initialValue === "function" ? initialValue() : initialValue;
    }
    const setValue = (nextValue) => {
      slots[slot] =
        typeof nextValue === "function" ? nextValue(slots[slot]) : nextValue;
    };
    return [slots[slot], setValue];
  };

  const useRef = (initialValue) => {
    const slot = hookIndex;
    hookIndex += 1;
    if (!(slot in slots)) slots[slot] = { current: initialValue };
    return slots[slot];
  };

  const useMemo = (factory) => {
    hookIndex += 1;
    return factory();
  };

  const h = (type, props, ...children) => ({
    type,
    props: {
      ...(props ?? {}),
      children,
    },
  });

  return {
    hooks: { h, useMemo, useRef, useState },
    resetHooks() {
      hookIndex = 0;
    },
  };
}

async function loadProductionRuntime(hooks) {
  const runtimeModule = { exports: {} };
  const compiledCode = await compiledRuntimePromise;
  const evaluate = new Function(
    "module",
    "exports",
    "useState",
    "useMemo",
    "useRef",
    "h",
    "Check",
    `${compiledCode}\nreturn module.exports;`,
  );
  return evaluate(
    runtimeModule,
    runtimeModule.exports,
    hooks.useState,
    hooks.useMemo,
    hooks.useRef,
    hooks.h,
    (props) => hooks.h("svg", props),
  );
}

function descendants(node) {
  if (node === null || node === undefined || typeof node === "boolean") {
    return [];
  }
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (typeof node !== "object") return [];
  return [node, ...descendants(node.props?.children)];
}

function textContent(node) {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  return textContent(node.props?.children);
}

async function createEditorDriver(overrides = {}) {
  const hookRuntime = createHookRuntime();
  const productionRuntime = await loadProductionRuntime(hookRuntime.hooks);
  const calls = {
    cancels: 0,
    saves: [],
  };
  let props = {
    cue: {
      id: "timed-0",
      start: 1.25,
      end: 3.75,
      text: "Original caption text.",
      emphasizedWord: undefined,
    },
    index: 0,
    onCancel: () => {
      calls.cancels += 1;
    },
    onSave: (cueId, value, emphasizedWord) =>
      calls.saves.push([cueId, value, emphasizedWord]),
    ...overrides,
  };
  let tree;

  const render = (nextProps = props) => {
    props = nextProps;
    hookRuntime.resetHooks();
    tree = productionRuntime.CaptionCueEditor(props);
    return tree;
  };
  const textarea = () => {
    const match = descendants(tree).find((node) => node.type === "textarea");
    assert.ok(match, "The production editor must render a textarea");
    return match;
  };
  const button = (label) => {
    const match = descendants(tree).find(
      (node) => node.type === "button" && textContent(node).trim() === label,
    );
    assert.ok(match, `Missing editor button: ${label}`);
    return match;
  };

  render();
  return {
    button,
    calls,
    get props() {
      return props;
    },
    productionRuntime,
    render,
    textarea,
  };
}

function changeTextarea(driver, value) {
  driver.textarea().props.onChange({ target: { value } });
  driver.render();
}

function pressKey(driver, key, modifiers = {}) {
  const textarea = driver.textarea();
  let prevented = false;
  textarea.props.onKeyDown({
    key,
    ctrlKey: false,
    metaKey: false,
    ...modifiers,
    currentTarget: {},
    preventDefault() {
      prevented = true;
    },
  });
  driver.render();
  return { prevented };
}

test("TC-CAP-RUNTIME-001 real input/change state survives parent renders and saves explicitly", async () => {
  const driver = await createEditorDriver();
  const editedText = "A genuinely editable caption — take two!";
  const originalCue = driver.props.cue;

  assert.equal(driver.textarea().props.value, originalCue.text);
  changeTextarea(driver, editedText);
  assert.equal(
    driver.textarea().props.value,
    editedText,
    "The controlled value must show what the user just typed",
  );

  driver.render({
    ...driver.props,
    cue: { ...originalCue },
  });
  assert.equal(
    driver.textarea().props.value,
    editedText,
    "An unrelated parent render must not replace an in-progress draft",
  );

  driver.button("Save caption").props.onClick();
  driver.render();
  assert.deepEqual(driver.calls.saves, [
    [originalCue.id, editedText, originalCue.emphasizedWord],
  ]);
  assert.equal(originalCue.start, 1.25);
  assert.equal(originalCue.end, 3.75);
});

test("TC-CAP-RUNTIME-002 Escape cancels, while Ctrl and Command Enter each save once", async (t) => {
  await t.test("Escape cancels without saving the draft", async () => {
    const driver = await createEditorDriver();
    changeTextarea(driver, "This draft should be discarded.");
    const result = pressKey(driver, "Escape");

    assert.deepEqual(result, { prevented: true });
    assert.equal(driver.calls.cancels, 1);
    assert.deepEqual(driver.calls.saves, []);
  });

  for (const [label, modifiers] of [
    ["Ctrl+Enter", { ctrlKey: true }],
    ["Command+Enter", { metaKey: true }],
  ]) {
    await t.test(`${label} saves exactly once`, async () => {
      const driver = await createEditorDriver();
      const editedText = `Saved with ${label}`;
      changeTextarea(driver, editedText);
      const result = pressKey(driver, "Enter", modifiers);

      assert.deepEqual(result, { prevented: true });
      assert.deepEqual(driver.calls.saves, [
        [driver.props.cue.id, editedText, undefined],
      ]);
    });
  }
});

test("TC-CAP-RUNTIME-003 highlight controls follow the live English draft", async () => {
  const driver = await createEditorDriver();
  changeTextarea(driver, "Alpha revised focus.");

  driver.button("revised").props.onClick();
  driver.render();
  assert.equal(driver.button("revised").props["aria-pressed"], true);
  driver.button("Save caption").props.onClick();

  driver.button("None").props.onClick();
  driver.render();
  assert.equal(driver.button("None").props["aria-pressed"], true);
  driver.button("Save caption").props.onClick();

  assert.deepEqual(driver.calls.saves, [
    [driver.props.cue.id, "Alpha revised focus.", "revised"],
    [driver.props.cue.id, "Alpha revised focus.", null],
  ]);
});

test("TC-CAP-RUNTIME-004 the executed save callback preserves timing and reconciles manual emphasis", async () => {
  const hookRuntime = createHookRuntime();
  const productionRuntime = await loadProductionRuntime(hookRuntime.hooks);
  const untouchedCue = {
    id: "timed-0",
    start: 0,
    end: 1.4,
    text: "Keep this cue.",
    emphasizedWord: undefined,
  };
  const editedCue = {
    id: "timed-1",
    start: 1.45,
    end: 3.8,
    text: "Make WORLD matter.",
    emphasizedWord: "world",
  };
  let cues = [untouchedCue, editedCue];
  let editingCueId = editedCue.id;
  let exportNotice = null;
  const saveCue = productionRuntime.makeSaveTranscriptCue(
    (updater) => {
      cues = updater(cues);
    },
    (updater) => {
      editingCueId =
        typeof updater === "function" ? updater(editingCueId) : updater;
    },
    (notice) => {
      exportNotice = notice;
    },
  );

  saveCue(editedCue.id, "WORLD still matters.", editedCue.emphasizedWord);
  assert.equal(cues[0], untouchedCue, "Unedited cues retain object identity");
  assert.deepEqual(cues[1], {
    ...editedCue,
    text: "WORLD still matters.",
  });

  editingCueId = editedCue.id;
  saveCue(editedCue.id, "That keyword is gone.", editedCue.emphasizedWord);
  assert.equal(cues[1].start, editedCue.start);
  assert.equal(cues[1].end, editedCue.end);
  assert.equal(cues[1].text, "That keyword is gone.");
  assert.equal(
    cues[1].emphasizedWord,
    null,
    "Removing the selected word from text must clear its stale background",
  );
  assert.equal(editingCueId, null, "Saving closes only the active cue editor");
  assert.match(exportNotice, /saved/i);
});
