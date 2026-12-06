// The banner for a kept vote selection whose picks no longer meet their criteria. Its markup and wording are the
// wallet's own and stay as designed. The check that fed it needed the SDK's WebAssembly vote library, which the
// page does not ship, so nothing feeds it now; the post-quantum voting lane supplies the warnings again.

/** One warning: the wallet it is about (empty when it names none) and its sentence. */
export type VoteWarning = { readonly walletId: string; readonly text: string };

export function VoteWarningBanner({ warnings }: { warnings: readonly VoteWarning[] }) {
  if (warnings.length === 0) return null;
  return <div className="error-banner" role="note"><div>{warnings.map((warning, index) => <p key={index}>{warning.text}</p>)}<p>Your vote stays as it is until you sign a new one.</p></div></div>;
}
