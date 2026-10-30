// A keystore made by the SDK (`encrypt` with the web preset, then `armor`, from
// `@iceroot-network/sdk/keystore`), for tests that need a real one. It seals the 24-word recovery
// phrase of all-zero entropy ("abandon" 23 times, then "art") under the password
// "correct horse battery", so a test can open it.

/** The keystore's text form (`irks:`). */
export const KEYSTORE = "irks:SVJLUwEBAAEAAAAAAAQAAAAEaoX_YeAvVhXm8qbgE2kIS_G5XsxPB_-hAFlhyTNP0KbdeFytUYNtegEgldsml-zDvGuyUdLyZQYej3jUaFJqPj9rzyZtKCkN8DOEnUclVk_tsGfkUieeVWYy";
