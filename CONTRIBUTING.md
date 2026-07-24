# Contributing to Living Transcript

Thanks for helping make voice content more expressive and accessible.

## Before you start

- Search existing issues before opening a new one.
- Keep changes focused. Separate unrelated fixes into different pull requests.
- Do not commit audio recordings, downloaded Whisper models, credentials, or
  generated build output.

## Local setup

```bash
npm install
./whisper-service/run-local-cpu.sh
npm run dev
```

The CPU launcher creates its own ignored Python virtual environment. For Python
service changes, you can also create a manual environment from
`whisper-service/requirements.txt`.

## Making a change

1. Create a branch from the default branch.
2. Add or update tests for behavior changes.
3. Keep user-facing controls keyboard accessible.
4. Preserve caption start and end times when editing text.
5. Avoid sending audio to a third party without explicit user configuration.

Run before opening a pull request:

```bash
npm run lint
npm test
```

## Commit and pull request guidance

Use a short imperative commit message, for example:

```text
Improve caption editor spacing
```

Pull requests should explain:

- what changed;
- why the change is needed;
- how it affects users;
- how it was tested;
- screenshots or recordings when the visual result changed.

## Reporting a bug

Include the operating system, browser, audio format, Whisper model, CPU/GPU
mode, and exact reproduction steps. Do not attach private recordings unless you
have permission to share them.

By participating, you agree to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).
