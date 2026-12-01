// Addresses and public keys of the recorded network for tests that need many wallets: made from fixed text, so a
// phrase and an index always give the same ones. They are valid addresses (the network's `tice` prefix, a bech32m
// checksum, 52 digits) and belong to no key; the public keys are plain hex constants of the length storage accepts.

const ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const HRP = "tice";

function polymod(values: readonly number[]): number {
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    GENERATORS.forEach((generator, bit) => { if ((top >>> bit) & 1) checksum ^= generator; });
  }
  return checksum >>> 0;
}

/** 32 bytes taken from `seed` by a fixed generator (not a hash; the bytes only have to differ between seeds). */
function bytesOf(seed: string): number[] {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619) >>> 0;
  const bytes: number[] = [];
  for (let index = 0; index < 32; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes.push(state >>> 24);
  }
  return bytes;
}

/** The address of the recorded network for `seed`. */
export function addressFor(seed: string): string {
  let bits = bytesOf(seed).map(byte => byte.toString(2).padStart(8, "0")).join("");
  bits = bits.padEnd(260, "0");
  const data = Array.from({ length: 52 }, (_, index) => parseInt(bits.slice(index * 5, index * 5 + 5), 2));
  const prefix = [...HRP].map(char => char.charCodeAt(0) >> 5).concat([0], [...HRP].map(char => char.charCodeAt(0) & 31));
  const check = polymod([...prefix, ...data, 0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3;
  const tail = Array.from({ length: 6 }, (_, index) => (check >>> (5 * (5 - index))) & 31);
  return `${HRP}1${[...data, ...tail].map(value => ALPHABET[value]).join("")}`;
}

/** A public key (hex) for `seed`: a constant of the length a saved wallet may hold. */
export function publicKeyFor(seed: string): string {
  return bytesOf(seed).slice(0, 16).map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** The address and public key of the wallet at `index` of `phrase`. */
export function keyOf(phrase: string, index: number): { address: string; publicKey: string } {
  return { address: addressFor(`${phrase}#${index}`), publicKey: publicKeyFor(`${phrase}#${index}`) };
}
