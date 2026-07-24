# Security Policy

## Supported versions

Security fixes are applied to the latest version on the default branch.

## Reporting a vulnerability

Please do not open a public issue for an undisclosed vulnerability. Use
GitHub's private vulnerability reporting feature after the repository is
published. Include:

- the affected component and version;
- reproduction steps or a minimal proof of concept;
- expected and actual behavior;
- possible impact;
- any suggested mitigation.

Do not include real API keys, private audio, or personal transcripts.

## Security model

- The default Whisper launcher binds to loopback only.
- The hosted frontend may connect to a user-configured service address.
- Remote services must use HTTPS, authentication, rate limiting, and a strict
  CORS allowlist.
- `WHISPER_API_KEY` is optional for local use and must never be committed.
- Uploaded audio is written to a temporary file and removed after processing.

This project is provided under the MIT License without warranty. Responsible
reports are still welcomed and will be handled as promptly as possible.
