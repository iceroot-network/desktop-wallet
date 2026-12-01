// A keystore made once by the SDK's keystore tool (the web preset, armored), before the package was removed from
// this repository, for tests that need a real one. It seals the 24-word recovery
// phrase of all-zero entropy ("abandon" 23 times, then "art") under the password
// "correct horse battery", so a test can open it.

/** The keystore's text form (`irks:`). */
export const KEYSTORE = "irks:SVJLUwEBAAEAAAAAAAQAAAAEaoX_YeAvVhXm8qbgE2kIS_G5XsxPB_-hAFlhyTNP0KbdeFytUYNtegEgldsml-zDvGuyUdLyZQYej3jUaFJqPj9rzyZtKCkN8DOEnUclVk_tsGfkUieeVWYy";

/** The recovery phrase `KEYSTORE` seals: 24 words of all-zero entropy. A public test constant, never a wallet's. */
export const KEYSTORE_PHRASE = `${"abandon ".repeat(23)}art`;
/** The password `KEYSTORE` opens with. */
export const KEYSTORE_PASSWORD = "correct horse battery";
