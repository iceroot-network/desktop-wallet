import type { Phase } from './pqSentences.ts';

/** Host access to the SDK. The host keeps its own profile store and unlocked key handles. */
export interface WalletPlatform {
  /** Invoke an IceRoot SDK command. Report failures as PqError, preserving structured details. */
  command<T>(name: string, args: Record<string, unknown>, phase?: Phase): Promise<T>;
  /** Wait for any pending wallet lock before a command can use drafts or keys. */
  lockSettled(): Promise<void>;
}
