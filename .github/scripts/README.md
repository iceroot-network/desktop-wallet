# Production builds and signing

CI runs only for a `prod` push whose exact SHA belongs to a merged same-repository `dev` → `prod` pull request. Creating `prod`, changing `dev`, and opening a pull request do not run builds.

The frontend and native Rust checks run first. Release jobs start only when all credentials for their platform are present. Missing names appear in the workflow summary; no unsigned installer is uploaded. Verified artifacts are attached to the workflow run for 90 days, the longest a repository keeps them by default; the owner can set a longer period in the repository settings. Each platform's artifact holds its installers, a `SHA256SUMS` file and a `release-manifest.json` (version, commit, file sizes and hashes, the signer the signature check read from the signed file, and for Linux the GPG fingerprint), written by `release-manifest.mjs`. Nothing creates a public GitHub Release, joins the three platforms or publishes to an app store: `docs/RELEASE.md` describes how the owner does that, and how to try the whole pipeline with throwaway keys first.

## Required repository or organization secrets

| Output | Secrets |
| --- | --- |
| Universal macOS DMG | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_PRIVATE_KEY` |
| Windows NSIS and MSI | `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE` |
| Linux AppImage, DEB and RPM with signed checksum manifest | `LINUX_SIGNING_KEY`, `LINUX_SIGNING_PASSPHRASE`, `LINUX_SIGNING_FINGERPRINT` |

macOS uses a base64 Developer ID Application `.p12` certificate, its password and identity, and an App Store Connect API key for notarization. `APPLE_API_PRIVATE_KEY` is the private `.p8` text; `APPLE_API_KEY` is its key ID. Both the signature and stapled notarization ticket must verify before upload.

Windows uses Azure Artifact Signing with an authorized service principal and configured certificate profile. The account must have completed identity validation and the principal needs signing rights. The pinned `artifact-signing-cli` 0.11.0 is invoked by Tauri for executable and installer signatures. A valid Authenticode signature is required on each installer.

Linux uses an armored GPG private signing key, its passphrase and full fingerprint. The signed `SHA256SUMS` authenticates the packages; this is detached artifact signing, not an embedded package-manager signature. The public key is included, but users should verify its fingerprint through a trusted channel.

The Windows job checks that the checkout has no Windows line endings (`.gitattributes` keeps every text file on LF), that the application and both installers carry a valid Authenticode signature with a timestamp, and the macOS job that the app is signed with the hardened runtime, notarized and stapled; the macOS artifact also holds the verification report.

Signing verifies the publisher and build artifacts. It does not establish that the wallet's demo transactions are live network transactions. Application IDs and versions remain in the tracked Tauri configuration. Change the version on `dev` before a product release.

Sources: [Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/), [Windows signing](https://v2.tauri.app/distribute/sign/windows/), [Linux distribution](https://v2.tauri.app/distribute/).
