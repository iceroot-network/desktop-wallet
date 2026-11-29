// What the wallet reads of a validator that belongs to an account: the entry of the network's validator list that
// the account's own validator name and address point to. Nothing here signs or builds a transaction.

import type { AccountInfo, ValidatorInfo } from "@iceroot-network/sdk";

/**
 * The account's validator in the network's list: the entry with the account's validator name and
 * the account's own address, or undefined. An entry of that name under another address is not the
 * account's.
 */
export function ownValidator(info: AccountInfo, validators: readonly ValidatorInfo[]): ValidatorInfo | undefined {
  const name = info.validatorName;
  return name === undefined ? undefined : validators.find(validator => validator.name === name && validator.address === info.address);
}
