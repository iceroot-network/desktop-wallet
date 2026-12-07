# Security Policy

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Report vulnerabilities privately using either of the following channels:

1. **GitHub Private Vulnerability Reporting (preferred):** Open a private report on this repository via **Security → Advisories → Report a vulnerability**.
2. **Email:** Send details to **legal@mono-labs.org**.

Please include:

- A clear description of the vulnerability and its potential impact
- Step-by-step reproduction instructions or a minimal proof of concept
- Affected version(s), platform (macOS, Windows, Linux), and relevant logs

## Response & Disclosure Process

This repository follows the IceRoot Security Policy published at [iceroot.com/security-policy](https://iceroot.com/security-policy) and [iceroot-network/.github/SECURITY.md](https://github.com/iceroot-network/.github/blob/prod/SECURITY.md):

- **Acknowledgment:** Within 3 working days
- **Severity assessment:** Within 14 days
- **Progress updates:** At least every 14 days until resolution
- **Coordinated disclosure:** Keep vulnerability details private until a fix and GitHub Security Advisory are published (target fix windows: 30 days for Critical/High, 90 days for Medium/Low)

Eligible private reports with a working reproduction may qualify under the IceRoot security and bug bounty program described in the organization security policy.

## Verifying Official Downloads

Before running a downloaded desktop wallet installer, verify its cryptographic signature and SHA-256 checksum following [iceroot.com/verify-download](https://iceroot.com/verify-download):

- **Release GPG Fingerprint (Linux packages & combined `SHA256SUMS.asc`):**
  `53D3 9696 212A C109 D478 F9E1 F97F 54EA DC7E A44B`
  (`53D39696212AC109D478F9E1F97F54EADC7EA44B`)
- **macOS:** Signed with an Apple Developer ID Application certificate, hardened runtime enabled, notarized and stapled.
- **Windows:** Authenticode-signed (`.exe` and `.msi`) with a trusted timestamp by **Mono Labs R&D LLC**.

## Supported Versions

Security fixes are released for the latest `0.1.x` release on the `prod` branch.
