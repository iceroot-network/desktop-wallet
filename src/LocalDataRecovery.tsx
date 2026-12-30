import { useEffect, useRef, useState } from "react";
import { LockKeyhole } from "lucide-react";
import Brand from "./Brand";
import { listOrphanKeystores, revealOrphanPhrase, startOver, type OrphanKeystore } from "./keystores";
import { errorText } from "./network";
import { ProfileFlowScreen } from "./ProfileScreens";
import { ShowPhraseFlow } from "./ShowPhraseFlow";

type Theme = "light" | "dark";

/**
 * The keystores no saved wallet names, each with a way to show its recovery phrase behind its
 * password (ShowPhraseFlow.tsx: asked every time, hidden on blur, lock or print, never copied or
 * saved). The words come from the keystore alone: no saved address exists to match them to.
 */
export function OrphanKeystores({ theme, onClose }: { theme: Theme; onClose: () => void }) {
  const [found, setFound] = useState<OrphanKeystore[] | null>(null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<OrphanKeystore | null>(null);
  useEffect(() => {
    let cancelled = false;
    listOrphanKeystores().then(
      list => { if (!cancelled) setFound(list); },
      reason => { if (!cancelled) setError(errorText(reason, "The keystores could not be listed")); });
    return () => { cancelled = true; };
  }, []);
  if (chosen) return <ProfileFlowScreen theme={theme}>
    <ShowPhraseFlow profileId={chosen.profileId} wallet={{ id: chosen.walletId, name: "an unused keystore" }}
      revealOrphan={password => revealOrphanPhrase(chosen.profileId, chosen.walletId, password)} onExit={() => setChosen(null)} />
  </ProfileFlowScreen>;
  return <div className="load-failure" data-theme={theme}><Brand /><div className="load-failure-card">
    <LockKeyhole size={28} /><span className="eyebrow">UNUSED KEYSTORES</span>
    <h1>Keystores no wallet uses.</h1>
    <p>These keystore files are on this device, but no wallet in the current wallet data points to them. Enter the password a keystore was made with to show its recovery phrase.</p>
    {error && <p role="alert">{error}</p>}
    {found === null && !error && <p role="status">Looking for keystores…</p>}
    {found?.length === 0 && <p role="status">There are none.</p>}
    {found?.map(item => <p key={`${item.profileId}/${item.walletId}`}>
      <button className="button button-ghost" onClick={() => setChosen(item)}>Show the recovery phrase of keystore {item.walletId}</button>
    </p>)}
    <p><button className="button button-primary" onClick={onClose}>Back</button></p>
  </div></div>;
}

/**
 * The screen for wallet data that was refused. The file is left as it is. "Start over" asks first,
 * then sets the file aside under a new name (never deleting it) and keeps every keystore.
 */
export function LocalDataRecovery({ theme, error }: { theme: Theme; error: string | null }) {
  const [stage, setStage] = useState<"error" | "confirm" | "busy" | "done" | "keystores">("error");
  const [aside, setAside] = useState("");
  const [failure, setFailure] = useState("");
  const confirmTitle = useRef<HTMLParagraphElement>(null);
  const startOverButton = useRef<HTMLButtonElement>(null);
  // Where the focus goes: into the confirmation when it opens, and back to the button that opened it when it is cancelled.
  const previous = useRef(stage);
  useEffect(() => {
    if (stage === "confirm" && previous.current === "error") confirmTitle.current?.focus();
    if (stage === "error" && previous.current === "confirm") startOverButton.current?.focus();
    previous.current = stage;
  }, [stage]);
  async function start() {
    setStage("busy"); setFailure("");
    try { setAside(await startOver()); setStage("done"); }
    catch (reason) { setFailure(errorText(reason, "Could not start over")); setStage("confirm"); }
  }
  if (stage === "keystores") return <OrphanKeystores theme={theme} onClose={() => setStage("done")} />;
  return <div className="load-failure" data-theme={theme}><Brand /><div className="load-failure-card"><LockKeyhole size={28} />
    <span className="eyebrow">LOCAL DATA ERROR</span>
    {stage === "done" ? <>
      <h1>The old wallet data was set aside.</h1>
      <p>It was renamed to {aside} in the same folder and was not deleted. Your keystores were not touched. The wallet opens empty; the keystores of earlier wallets stay on this device, and you can show their recovery phrases with their passwords.</p>
      <p><button className="button button-primary" onClick={() => window.location.reload()}>Open the wallet</button> <button className="button button-ghost" onClick={() => setStage("keystores")}>Show unused keystores</button></p>
    </> : <>
      <h1>Wallet data could not be opened.</h1>
      <p>{error}</p>
      <p>Your existing local file has been left untouched. The wallet is locked until the read error is resolved.</p>
      {stage === "error" && <p>To see unused keystores, choose Start over and set the old wallet data file aside first.</p>}
      {stage !== "error" && <div role="alertdialog" aria-labelledby="start-over-title" onKeyDown={event => { if (event.key === "Escape" && stage === "confirm") setStage("error"); }}>
        <p id="start-over-title" ref={confirmTitle} tabIndex={-1}><strong>Start over?</strong></p>
        <p>The old wallet data file is renamed, not deleted, and the wallet opens empty. Your keystores stay as they are. Wallets and contacts in the old file will not show until you add them again; a wallet that has a keystore can show its recovery phrase from the list of unused keystores.</p>
        {failure && <p role="alert">{failure}</p>}
        <p><button className="button button-danger" disabled={stage === "busy"} onClick={start}>{stage === "busy" ? "Setting it aside…" : "Set the file aside and start over"}</button> <button className="button button-ghost" disabled={stage === "busy"} onClick={() => setStage("error")}>Cancel</button></p>
      </div>}
      {stage === "error" && <p>
        <button className="button button-primary" onClick={() => window.location.reload()}>Try again</button>{" "}
        <button className="button button-ghost" ref={startOverButton} onClick={() => setStage("confirm")}>Start over</button>
      </p>}
    </>}
  </div></div>;
}
