# Retired native guards

The three `.test.ts.txt` files are the native guards that `src/nativeGuard.test.ts` replaced, unchanged. They held their expected values in code; the new guard keeps the rules in code and reads the values from `src/native-pins.json`. The check of the relay URL against `src/network.ts` stays only in `src/config.test.ts`.

They do not run: Vitest's default `include` matches no `.txt` file, and `tsconfig.json` does not include `docs/`.
