/**
 * Where a holder reads how to get test ROOT: the one address to set once the way to obtain it is
 * decided. While it is null the zero-balance line below says there is no test ROOT yet and gives no
 * address. It is shown as text to copy, since the wallet opens no web page.
 */
export const TEST_ROOT_URL: string | null = null;

/** Whether `chainName`, the name a network's configuration gives itself, is a test network: a devnet or a testnet. */
export function isTestNetwork(chainName: string | undefined): boolean {
  return /^(dev|test)net/i.test(chainName ?? "");
}
