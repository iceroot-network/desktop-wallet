# Retired guards

Guards that a later guard replaced, kept unchanged:

- `capabilities.test.ts.txt`, `nativeSources.test.ts.txt` and `nativeBuild.test.ts.txt`, which held their expected values in code, were replaced by `nativeGuard.test.ts.txt`;
- `nativeGuard.test.ts.txt`, which reads its values from `src/native-pins.json`, was replaced by `nativeGuard.v2.test.ts.txt`;
- `focusRing.guard.test.ts.txt`, which compared the declarations that remove an outline with the selectors of their rules, was replaced by `focusRing.v2.guard.test.ts.txt`;
- `keyReleaseGuard.test.ts.txt`, which also read the files of other checkouts below the root, such as worktrees, was replaced by `src/keyReleaseGuard.v2.test.ts`;
- `focusRing.v2.guard.test.ts.txt`, which paired an `!important` removal with a ring that is not `!important` and did not count an `outline` shorthand without a line style as a removal, was replaced by `src/focusRing.v3.guard.test.ts`;
- `walletPagesStyle.test.ts.txt`, which read `wallet-pages.css` as text, so it did not see the first rule of an `@media` block or a rule after a comment, and which checked the page sources rather than the rendered markup, was replaced by `src/walletPagesStyle.v2.test.ts`;
- `nativeGuard.v2.test.ts.txt`, which could not allow the webview permission handler in `run()` while the pins forbid its name, and required an exact version only for the opener plugin, was replaced by `nativeGuard.v3.test.ts.txt`;
- `nativeGuard.v3.test.ts.txt`, which refused every response header in `tauri.conf.json`, was replaced by `src/nativeGuard.v4.test.ts`, which requires the Permissions-Policy header there;
- `httpPluginGuard.test.ts.txt`, which let `src/network.ts` name the Tauri HTTP plugin's module, was replaced by `src/httpPluginGuard.v2.test.ts`, which holds that no source names it and that the app installs, builds, registers and grants no HTTP plugin.

The check of the relay URL against `src/network.ts` stays only in `src/config.test.ts`.

They do not run: Vitest's default `include` matches no `.txt` file, and `tsconfig.json` does not include `docs/`.
