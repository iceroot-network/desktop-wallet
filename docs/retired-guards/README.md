# Retired guards

Guards that a later guard replaced, kept unchanged:

- `capabilities.test.ts.txt`, `nativeSources.test.ts.txt` and `nativeBuild.test.ts.txt`, which held their expected values in code, were replaced by `nativeGuard.test.ts.txt`;
- `nativeGuard.test.ts.txt`, which reads its values from `src/native-pins.json`, was replaced by `src/nativeGuard.v2.test.ts`;
- `focusRing.guard.test.ts.txt`, which compared the declarations that remove an outline with the selectors of their rules, was replaced by `src/focusRing.v2.guard.test.ts`;
- `keyReleaseGuard.test.ts.txt`, which also read the files of other checkouts below the root, such as worktrees, was replaced by `src/keyReleaseGuard.v2.test.ts`.

The check of the relay URL against `src/network.ts` stays only in `src/config.test.ts`.

They do not run: Vitest's default `include` matches no `.txt` file, and `tsconfig.json` does not include `docs/`.
