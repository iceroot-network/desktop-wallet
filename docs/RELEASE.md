# Releasing the desktop wallet

This page is for the people who cut a release. It says what the pipeline builds, what each platform needs, how to check what it produced, how to try it with throwaway keys before the real day, and how to take a release back. Nothing here publishes anything: building runs in CI on a `prod` push, and giving the files to the public is a separate, manual step that needs the maintainers' go.

## What exists

| Output | Built by | Signed with | Checked in CI |
| --- | --- | --- | --- |
| Universal macOS disk image (`.dmg`) | `macos-release` on `macos-15` | Developer ID Application certificate, notarized and stapled | signature, hardened runtime, stapled ticket, Gatekeeper assessment |
| Windows installers (NSIS `.exe`, `.msi`) | `windows-release` on `windows-2022` | Azure Artifact Signing, through the pinned `artifact-signing-cli` | Authenticode status `Valid` and a timestamp on the application and both installers |
| Linux `.deb`, `.rpm`, `.AppImage` | `linux-release` on `ubuntu-24.04` | detached GPG signature over `SHA256SUMS` | the signature verifies, `sha256sum --check` passes |

CI runs the release jobs only for a `prod` push whose exact commit is a merged `dev` to `prod` pull request of this repository (`.github/workflows/production.yml`). A job whose platform lacks any of its secrets is skipped with a warning in the run summary, and no unsigned installer is ever uploaded. Creating `prod`, changing `dev` and opening a pull request build nothing.

The wallet never installs a newer build: there is no updater, and a new version is a new download. The signed updater is deferred (`src/appVersion.ts`); nothing in the bundle settings turns it on. It does look for a newer version, though: once at startup (before any profile is opened) and when the holder presses Check for updates in Settings, it asks `api.github.com` for the latest published release of this repository (`check_latest_release` in `src-tauri/src/lib.rs`). That is one read-only HTTPS request to a fixed address with a product user agent, no redirects, a 5-second limit and a 256 KiB cap on the answer; it carries no profile, wallet, address or key. The request is made directly: it does not use the system or environment HTTP proxy (`.no_proxy()` in that command), so a holder who routes the wallet's traffic through a proxy sees this one connection outside it. The public privacy notice and the three end-user guides must say so; a change to this policy (for example honoring the proxy) is a change of that command and of those texts together.

The check looks at the repository's latest published release, while the "Download update" and "Downloads" buttons open the website's downloads page (`iceroot.com/downloads`), whose version label, installer addresses and verification files are written by hand in the website repository (`src/data/site-config.js`). The two are not one record: a release marked as the latest before the website lists it makes every installed wallet offer a version the page cannot serve. So the order of a release is fixed: first the website lists the new version and its files, then the release is published as the latest. Until one release record drives both, this order is the check, and the release is not announced before the downloads page shows the new version.

## The version

The version lives in three files, `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml` (and `src-tauri/Cargo.lock` for the app's own entry). `src/appVersion.test.ts` keeps the first three equal, and the wallet shows that version. Change all of them in one commit on `dev`, before the pull request to `prod`.

## Secrets

Names only; values are set in the repository's or organization's secrets and never appear in a file, a log or an artifact.

| Platform | Secrets | Held until |
| --- | --- | --- |
| macOS | `APPLE_CERTIFICATE` (base64 `.p12`), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_PRIVATE_KEY` | an Apple Developer ID certificate and an App Store Connect API key exist |
| Windows | `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE` | the Azure Artifact Signing account has passed identity validation and the principal may sign |
| Linux | `LINUX_SIGNING_KEY` (armored private key), `LINUX_SIGNING_PASSPHRASE`, `LINUX_SIGNING_FINGERPRINT` (40 hex digits) | a release GPG key exists and its fingerprint is published through a trusted channel |

The publisher name in `src-tauri/tauri.conf.json` (`bundle.publisher`) is `Mono Labs R&D LLC`, matching the download verification page and the subject of the Windows signing certificate. The copyright line (`bundle.copyright`) is still held: set it in `src-tauri/tauri.conf.json` once decided. The native guard (`src/nativeGuard.v4.test.ts`) accepts only the bundle keys it lists, so adding `copyright` is a reviewed change of the guard and of `src/native-pins.json` together with the configuration.

## What a release holds

Each platform's artifact (`desktop-<platform>-signed-<commit>`) is a folder that is kept for 90 days, the longest a repository keeps artifacts by default. A longer period is a repository setting, which the maintainers decide. The artifact is held, not published.

- the installers or packages;
- `SHA256SUMS`: one `<sha256>  <file name>` line per file, sorted, in the format `sha256sum -c`, `shasum -a 256 -c` and `Get-FileHash` read;
- `release-manifest.json`: the product, the version, the commit, the platform, each file's size and hash, the signer the signature check read from the signed file (macOS and Windows), and the GPG fingerprint (Linux);
- Linux only: `SHA256SUMS.asc` (the detached signature) and `signing-key.asc` (the public key);
- macOS only: `macos-verification.txt`, the output of `codesign -dvv`, `stapler validate` and `spctl --assess` for the signed app. Apple's notarization submission log is not kept by the build tool; fetch it with `xcrun notarytool log <submission id>` when a submission is questioned.

`.github/scripts/release-manifest.mjs` writes the checksum file and the manifest, and joins the three platforms:

```sh
# the three artifacts, each downloaded into its own folder
node .github/scripts/release-manifest.mjs combine --out release \
  desktop-macos-signed-<commit> desktop-windows-signed-<commit> desktop-linux-signed-manifest-<commit>
```

`combine` checks every file against its platform's manifest, refuses a platform given twice, another commit or version, and a name that two platforms share, copies the files flat into `release/`, and writes one `SHA256SUMS` and one `release-manifest.json` for all of them. It does not sign or upload anything. The combined `SHA256SUMS` is the file a download page links to; signing it with the release GPG key is the maintainers' step (`gpg --armor --detach-sign SHA256SUMS`).

## How a person checks a download

Always check the checksum, and the signature of the platform:

- **Linux.** Get the public key from `signing-key.asc` and compare its fingerprint with the one the project publishes through a channel you trust (the key file in the artifact is not that channel):

  ```sh
  gpg --show-keys --fingerprint signing-key.asc
  gpg --import signing-key.asc
  gpg --verify SHA256SUMS.asc SHA256SUMS
  sha256sum --check --ignore-missing SHA256SUMS
  ```

- **Windows.** In PowerShell, in the folder of the installer:

  ```powershell
  Get-AuthenticodeSignature .\IceRoot*.exe, .\IceRoot*.msi | Format-List Path, Status, SignerCertificate, TimeStamperCertificate
  Get-FileHash -Algorithm SHA256 .\IceRoot*.exe, .\IceRoot*.msi
  ```

  `Status` must be `Valid`, the signer must be the publisher named on the download page, and each hash must equal its line in `SHA256SUMS`.

- **macOS.**

  ```sh
  shasum -a 256 -c SHA256SUMS --ignore-missing
  spctl --assess --type open --context context:primary-signature --verbose=4 IceRoot*.dmg
  codesign -dvv "/Applications/IceRoot Wallet.app"    # Authority=Developer ID Application, flags include runtime
  xcrun stapler validate "/Applications/IceRoot Wallet.app"
  ```

## Linux notes

The `.deb` and `.rpm` packages take their desktop entry from `scripts/linux/iceroot-wallet.desktop` (named in `bundle.linux.deb` and `bundle.linux.rpm` of `src-tauri/tauri.conf.json`, so the release workflow needs no flag for it). The entry starts the wallet with `WEBKIT_DISABLE_DMABUF_RENDERER=1`, which keeps its window from staying blank on a GPU stack whose DMA-BUF path the web view cannot use.

The `.AppImage` carries the same desktop entry, but running the file directly does not read it. The bundle settings cannot place a start-up hook inside the AppImage (only files under `usr/` are copied), so run it as `WEBKIT_DISABLE_DMABUF_RENDERER=1 ./IceRoot_Wallet_*.AppImage` on such a machine, and with `APPIMAGE_EXTRACT_AND_RUN=1` where FUSE is missing. An AppImage launcher that builds a menu entry from the embedded desktop file passes the variable on.

## Windows notes

Windows builds start from a checkout with LF line endings: `.gitattributes` holds every text file on LF, and the first step after the checkout fails the job if `git ls-files --eol` shows a file with CRLF or mixed endings, since the pinned files and the recovery-phrase word list are read as LF. The application executable and both installers must carry a valid Authenticode signature with a timestamp. The installer is per user (`bundle.windows.nsis.installMode`), and its web-view runtime is downloaded by Microsoft's bootstrapper when it is missing.

## Trying the pipeline with throwaway keys

A real release is always preceded by a dry run on a scratch copy, with keys that are thrown away afterwards. The steps that need no secret run anywhere; the signing steps run in the scratch repository.

1. **Without any secret, on Linux.** From a clean checkout of `dev`:

   ```sh
   npm ci --no-audit --no-fund
   npx vitest run --no-file-parallelism                       # the whole suite, native guard included
   node src/design-system/verify.mjs wallet
   cargo fmt --manifest-path src-tauri/Cargo.toml --check
   CARGO_BUILD_JOBS=8 cargo test --locked --manifest-path src-tauri/Cargo.toml
   npm run tauri -- build --ci --bundles deb,rpm              # add appimage on Ubuntu 24.04 with the packages of the workflow
   actionlint .github/workflows/production.yml
   ```

2. **The Linux signing step with a throwaway GPG key.** Make a key with no passphrase in a temporary `GNUPGHOME` (`gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key dry-run@example.invalid ed25519 sign 1d`), export it with `gpg --armor --export-secret-keys`, and run the step's script of `linux-release` with `LINUX_SIGNING_KEY`, `LINUX_SIGNING_PASSPHRASE` (empty) and `LINUX_SIGNING_FINGERPRINT` set to it, `GITHUB_SHA` set to the commit, and `RUNNER_TEMP` to a scratch folder. The artifacts folder then holds the packages, `SHA256SUMS`, `SHA256SUMS.asc`, `release-manifest.json` and `signing-key.asc`. Delete the key and the folder afterwards.

3. **Windows signing, on a Windows machine.** Create a self-signed code-signing certificate, sign a copy of the installer with `signtool`, trust the certificate on that machine only, and check what CI checks:

   ```powershell
   $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=IceRoot dry run' -CertStoreLocation Cert:\CurrentUser\My
   # sign with signtool (/fd SHA256 /tr <timestamp server> /td SHA256), then import the certificate into Cert:\CurrentUser\Root
   Get-AuthenticodeSignature .\setup.exe | Format-List Status, SignerCertificate, TimeStamperCertificate
   ```

   The real signing path through Azure Artifact Signing cannot be tried with a throwaway certificate: it needs the account. Its first run is the dry run below.

4. **The whole workflow in a scratch repository.** Push a copy of the repository to a private scratch repository, set the Linux secrets from the throwaway key, create `dev` and `prod`, merge a `dev` to `prod` pull request there, and read the run. macOS and Windows jobs are skipped (with a warning) until their secrets exist; give them the real credentials only in the scratch repository, never a production secret in a repository that anyone else can push to. Check that each artifact has the files listed above, run `combine` on them, and verify the downloads as described in the section on checking a download. Delete the scratch repository, the key and the artifacts when done.

Three checks run only in the real jobs and have not been seen to pass yet: the hardened-runtime flag in `codesign -dv` output, the Windows timestamp (`TimeStamperCertificate`), and the application executable being signed in place. Treat the first dry run on the real credentials as their test; if one fails, correct the check or the signing option and re-run, never remove the check.

## Taking a release back

There is no updater, so a withdrawn release stays on every machine that installed it. To withdraw:

1. Take the download links and the checksum file off the public page, and say on that page which versions are withdrawn and why.
2. Publish a fixed version under a new, higher version number (the same version number is never reused for different files).
3. If a signing credential is compromised: revoke the Windows certificate profile in Azure Artifact Signing; revoke the Developer ID certificate in the Apple Developer account; revoke the GPG key (`gpg --gen-revoke`) and publish the revocation certificate where the key fingerprint is published. Then rotate the repository secrets.
4. Keep the artifacts and manifests of the withdrawn release; they show what was shipped.

## Held until decided

- The copyright line and any custom licence text of the installers (`bundle.publisher` is `Mono Labs R&D LLC`, `bundle.copyright` is unset).
- The signing accounts and keys above, and the channel that publishes the Linux key fingerprint.
- Where the three platforms' files are published, and the signing of the combined `SHA256SUMS`.
- Any longer artifact retention than 90 days.
- A Mac run of the macOS job, and a Windows run of the Windows job with the real Azure account.
- macOS entitlements: none are set. The system web view needs none for this app today; add them only when a run on a Mac shows a need.
