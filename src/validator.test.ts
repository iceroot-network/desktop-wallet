import { beforeAll, expect, test } from "vitest";
import type { Network, ValidatorInfo } from "@iceroot-network/sdk";
import { ownValidator } from "./validator";
import { loadWalletData, type WalletData, type WalletView } from "./walletData";
import type { WalletReference } from "./storage";
import { recordedAddresses, recordedNetwork } from "./test/replay";

let net: Network;
// One wallet from a recovery phrase, read through the recorded network: an account that is no
// validator and does not vote.
let data: WalletData;
let phrase: WalletReference;
// The first validator of the recorded list.
let recorded: ValidatorInfo;
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  const [, address] = recordedAddresses();
  phrase = { id: "w", name: "Main", kind: "phrase", address, index: 0, createdAt: "2026-01-01" };
  data = await loadWalletData(net, [phrase]);
  [recorded] = data.validators;
});

const own = (): WalletView => data.wallets[0];
const withInfo = (info: Partial<WalletView["info"]>): WalletView => ({ ...own(), info: { ...own().info, ...info } });
// The account is the recorded validator: its name, and the list entry under this account's address.
const listed = (status: ValidatorInfo["status"], address = own().info.address): ValidatorInfo[] => [{ ...recorded, address, status }];
const validator = () => withInfo({ validatorName: recorded.name });

test("a listed validator of the account's name under another address is not the account's", () => {
  const other = data.validators.find(each => each.address !== own().info.address)!.address;
  expect(ownValidator(validator().info, listed("active", other))).toBeUndefined();
  expect(ownValidator(validator().info, listed("active"))).toMatchObject({ name: recorded.name, address: own().info.address });
});
