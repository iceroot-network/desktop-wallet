import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { Flow } from "./Flow";
import { BackButton, LockNowButton } from "./HeaderNavigation";
import { ProfileFlowScreen } from "./ProfileScreens";
import { lockCount } from "./keys";
import { keystoresPersist, removeKeystore } from "./keystores";
import { afterPaint } from "./afterPaint";
import { errorText } from "./network";
import { useOnLock } from "./onLock";
import { PqError, discardPhrase, newPhrase, phraseProblem, pqErrorText } from "./pqKeys";
import { sealNewWithVault, sealTypedWithVault } from "./profileVault";
import { placementsComplete, placementsCorrect, verifyChallenge } from "./phraseCheck";
import type { Placements, VerifyChallenge } from "./phraseCheck";
import { RecoveryPhraseGuidance } from "./RecoveryPhraseDialog";
import { PhraseCard } from "./PhraseCard";
import { PhraseFields, unknownWords } from "./PhraseFields";
import { localNameInput, type WalletReference } from "./storage";
import "./create-wallet.css";

/** Only the profile save can identify a duplicate. A storage error may still be retried. */
export class DuplicateWalletError extends Error {
  constructor(readonly extraFile: boolean, readonly tracked: boolean) {
    super(tracked
      ? "This profile already tracks this address. To import it, remove the tracked wallet first, then import the recovery phrase again."
      : "This address is already a wallet of this profile.");
  }
}

/**
 * Create or import a signing wallet inside an already-unlocked profile.
 * Create: Backup -> Verify -> Name & save.
 * Import: Recovery phrase -> Name & save.
 * Sealing uses the unlocked profile's vault password in native memory with no extra password step.
 */
export function CreateWalletFlow({
  theme,
  banner,
  backgroundId,
  backgroundMotion,
  profileId,
  existingNames = [],
  mode = "create",
  onFinish,
  onExit,
  onLock,
}: {
  theme: "light" | "dark";
  banner?: ReactNode;
  backgroundId?: string | null;
  backgroundMotion?: boolean;
  profileId: string;
  existingNames?: readonly string[];
  mode?: "create" | "import";
  onFinish: (wallet: WalletReference) => Promise<void>;
  onExit: () => void;
  onLock?: () => void;
}) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState(() => {
    if (!existingNames.length) return "Main wallet";
    const taken = new Set(existingNames.map(label => label.trim().replace(/\s+/g, " ").toLowerCase()));
    let index = 2;
    while (taken.has(`wallet ${index}`)) index++;
    return `Wallet ${index}`;
  });
  // A new phrase is made and held by the plugin (`handle`); this page holds its words only to show them.
  const [handle, setHandle] = useState<number | null>(null);
  const handleRef = useRef<number | null>(null);
  const [phrase, setPhrase] = useState("");
  const [typed, setTyped] = useState<string[]>(() => Array(24).fill(""));
  const [hidden, setHidden] = useState(false);
  const [valid, setValid] = useState(false);
  const [typedProblem, setTypedProblem] = useState<string | null>(null);
  // Whether Backup's card has shown its words since the step opened; "I've written it down" waits for it.
  const [phraseShown, setPhraseShown] = useState(false);
  const [challenge, setChallenge] = useState<VerifyChallenge | null>(null);
  const [placements, setPlacements] = useState<Placements>({});
  const [announcement, setAnnouncement] = useState("");
  const [checked, setChecked] = useState(false);
  // What sealing gave, kept for retry if saving the profile vault metadata fails.
  const [sealed, setSealed] = useState<{ id: string; address: string; publicKey: string } | null>(null);
  const sealedRef = useRef<{ id: string; address: string; publicKey: string } | null>(null);
  const finishedRef = useRef(false);
  // True while `onFinish` waits for the profile save: a save that is under way may still commit, so the sealed
  // keystore is not removed on close then; the save's own outcome decides (see `saveWallet`).
  const finishingRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [phraseAttempt, setPhraseAttempt] = useState(0);
  const [needsImport, setNeedsImport] = useState(false);
  const bankButtons = useRef(new Map<string, HTMLButtonElement>());
  const verifyButton = useRef<HTMLButtonElement>(null);
  const focusAfterPlacement = useRef<string | null>(null);
  const mounted = useRef(true);
  // Whether Verify has been opened with the challenge drawn with the phrase; each later move from Backup draws a new one.
  const verifyOpened = useRef(false);
  const drawing = useRef(false);

  useOnLock("close");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (sealedRef.current && !finishedRef.current && !finishingRef.current) {
        void removeKeystore(profileId, sealedRef.current.id).catch(() => undefined);
      }
    };
  }, [profileId]);

  // A new phrase, made natively, and the decoy words of the Verify step (another new phrase, dropped at once).
  // A phrase that is not sealed when this flow closes is dropped natively too.
  useEffect(() => {
    if (mode === "import") return;
    let cancelled = false;
    setError("");
    setHandle(null);
    setPhrase("");
    setChallenge(null);
    verifyOpened.current = false;
    Promise.allSettled([newPhrase(), newPhrase()]).then(([first, second]) => {
      if (first.status !== "fulfilled" || second.status !== "fulfilled") {
        if (first.status === "fulfilled") void discardPhrase(first.value.phrase);
        if (second.status === "fulfilled") void discardPhrase(second.value.phrase);
        if (cancelled) return;
        const reason = first.status === "rejected" ? first.reason : (second as PromiseRejectedResult).reason;
        setError(reason instanceof PqError && reason.code === "KeyReleased"
          ? "Could not prepare a new recovery phrase. Try again."
          : pqErrorText(reason, "Could not prepare a recovery phrase"));
        return;
      }
      const fresh = first.value;
      const decoy = second.value;
      void discardPhrase(decoy.phrase);
      if (cancelled) { void discardPhrase(fresh.phrase); return; }
      handleRef.current = fresh.phrase;
      setHandle(fresh.phrase); setPhrase(fresh.words); setChallenge(verifyChallenge(fresh.words.split(" "), decoy.words.split(" ")));
    });
    return () => {
      cancelled = true;
      if (handleRef.current !== null) { void discardPhrase(handleRef.current); handleRef.current = null; }
    };
  }, [mode, phraseAttempt]);

  const words = phrase ? phrase.split(" ") : [];
  const slots = challenge?.slots ?? [];
  const bank = challenge?.bank ?? [];
  const phraseReady = mode === "import" ? valid : words.length > 0;
  const nameReady = name.trim().length > 0;
  const complete = challenge !== null && placementsComplete(slots, placements);
  const answers = words.map((_, index) => placements[index] ?? "");
  const placedWords = new Set(slots.map(slot => placements[slot]));
  const mismatches = complete ? answers.flatMap((answer, index) =>
    answer && answer !== words[index] ? [index + 1] : []) : [];

  // Placing or returning a word removes the focused button, so focus moves to where the next action is.
  useEffect(() => {
    const target = focusAfterPlacement.current;
    focusAfterPlacement.current = null;
    if (target === "verify") verifyButton.current?.focus();
    else if (target) bankButtons.current.get(target)?.focus();
  }, [placements]);

  function changeStep(next: number) {
    if (busy) return;
    // Leaving Backup unmounts its card, which comes back covered, so its words count as unseen again.
    if (step === 0 && next !== 0) setPhraseShown(false);
    if (step === 1 && next === 0) { setPlacements({}); setAnnouncement(""); setChecked(false); }
    setError(""); setStep(next);
  }
  /**
   * From Backup to Verify. The first time, Verify uses the challenge drawn with the phrase; each later time it
   * draws a new one (new slots, and new decoys from another new phrase, dropped at once) with nothing placed
   * and nothing checked, so a return to Backup never brings back the same three words or a wrong placement.
   */
  async function toVerify() {
    if (!verifyOpened.current) { verifyOpened.current = true; changeStep(1); return; }
    if (drawing.current) return;
    drawing.current = true;
    try {
      const decoy = await newPhrase();
      void discardPhrase(decoy.phrase);
      if (!mounted.current) return;
      setChallenge(verifyChallenge(words, decoy.words.split(" ")));
      setPlacements({}); setChecked(false); setAnnouncement("");
      changeStep(1);
    } catch (reason) {
      if (!mounted.current) return;
      setError(reason instanceof PqError && reason.code === "KeyReleased"
        ? "Could not prepare a new recovery phrase. Try again."
        : pqErrorText(reason, "Could not prepare a recovery phrase"));
    } finally {
      drawing.current = false;
    }
  }
  function placeWord(word: string) {
    const slot = slots.find(item => placements[item] === undefined);
    if (slot === undefined) return;
    const next = { ...placements, [slot]: word };
    focusAfterPlacement.current = placementsComplete(slots, next) ? "verify" : bank.find(item => item !== word && !placedWords.has(item)) ?? null;
    setError(""); setAnnouncement(`Word ${slot + 1} filled.`); setPlacements(next);
  }
  function editAnswers(next: string[], problem?: string) {
    const placed: Placements = {};
    next.forEach((word, index) => { if (word) placed[index] = word; });
    setChecked(false);
    setPlacements(placed);
    setAnnouncement("");
    setError(problem ?? "");
  }

  // Invalidate the last result immediately, including on a rejected paste.
  const typedCheck = useRef(0);
  async function checkTyped(next: string[], issue?: string) {
    const ticket = ++typedCheck.current;
    setError("");
    setTyped(next);
    setValid(false);
    setTypedProblem(issue ?? null);
    if (issue || next.includes("") || unknownWords(next).length) return;
    try {
      const problem = await phraseProblem(next.join(" "));
      if (typedCheck.current !== ticket || !mounted.current) return;
      setTypedProblem(problem);
      setValid(problem === null);
    } catch {
      if (typedCheck.current === ticket && mounted.current) setTypedProblem("Could not check the phrase. Edit a word to try again.");
    }
  }

  function leave() {
    ++typedCheck.current;
    setValid(false);
    setTyped(Array(24).fill(""));
    setTypedProblem(null);
    setPlacements({});
    setAnnouncement("");
    onExit();
  }

  /** Checks the placed words. */
  function verify() {
    if (busy || !complete || error || mismatches.length) return;
    if (!placementsCorrect(words, slots, placements)) return;
    setChecked(true); setAnnouncement(""); changeStep(2);
  }

  async function saveWallet(event: FormEvent) {
    event.preventDefault();
    if (busy || (!sealed && ((mode === "create" && (handle === null || !checked)) || (mode === "import" && !phraseReady))) || !nameReady) return;
    setBusy(true); setError("");
    let result = sealed;
    if (!result) {
      const locksBefore = lockCount();
      await afterPaint();
      try {
        if (lockCount() !== locksBefore) throw new Error("The profile locked before this wallet was secured. Nothing was saved.");
        const walletId = crypto.randomUUID();
        const sealedInfo = mode === "import"
          ? await sealTypedWithVault(profileId, walletId, typed.join(" "))
          : await sealNewWithVault(profileId, walletId, handle!);
        result = { id: walletId, address: sealedInfo.address, publicKey: sealedInfo.publicKey };
        if (mode === "create") handleRef.current = null;
        if (!mounted.current || lockCount() !== locksBefore) {
          void removeKeystore(profileId, walletId).catch(() => undefined);
          return;
        }
      } catch (reason) {
        if (mode === "create" && reason instanceof PqError && reason.code === "NewWalletNotSaved") {
          handleRef.current = null;
          if (!mounted.current) return;
          setHandle(null);
          setPhrase("");
          setChallenge(null);
          setPlacements({});
          setChecked(false);
          setAnnouncement("");
          setNeedsImport(true);
        }
        if (mounted.current) { setError(pqErrorText(reason, "Could not protect the wallet")); setBusy(false); }
        return;
      }
      // Sealed and written to disk under the profile password: drop phrase and challenge state immediately.
      sealedRef.current = result;
      setSealed(result); setPhrase(""); setTyped(Array(24).fill("")); setValid(false); setHandle(null); setChallenge(null); setPlacements({}); setAnnouncement("");
    }
    finishingRef.current = true;
    try {
      await onFinish({ id: result.id, name: name.trim(), kind: "phrase", address: result.address, publicKey: result.publicKey, index: 0, createdAt: new Date().toISOString() });
      finishedRef.current = true;
    } catch (reason) {
      let message = errorText(reason, "Could not save the wallet");
      if (reason instanceof DuplicateWalletError) {
        if (mode === "import" && !reason.tracked) {
          message = `${reason.message} If you started removing this wallet, finish removal before importing it again.`;
        }
        // The flow owns disposal, including when it closes during the profile save.
        sealedRef.current = null;
        if (reason.extraFile) {
          try { await removeKeystore(profileId, result.id); }
          catch { message = `${reason.message} The extra encrypted file could not be removed.`; }
        }
        if (!mounted.current) return;
        setSealed(null);
        if (mode === "import") {
          // Sealing already cleared the words. A new import needs a fresh entry.
          setStep(0);
          setName("");
          setTypedProblem(null);
        }
      } else if (!mounted.current) {
        // The flow closed during a failed save. The sealed file is not referenced.
        if (!finishedRef.current) void removeKeystore(profileId, result.id).catch(() => undefined);
        return;
      }
      setError(message);
      setBusy(false);
    } finally {
      finishingRef.current = false;
    }
  }

  const controls = onLock && <div className="wallet-setup-controls">
    <BackButton onBack={busy ? undefined : leave} />
    <LockNowButton onLock={onLock} />
  </div>;
  return <ProfileFlowScreen theme={theme} backgroundId={backgroundId} backgroundMotion={backgroundMotion} banner={banner} controls={controls}>
    <Flow title={mode === "import" ? "Import a wallet" : "Create a new wallet"} steps={mode === "import" ? [
      { id: "phrase", title: "Recovery phrase", sensitive: true },
      { id: "save", title: "Name & save" }
    ] : [
      { id: "phrase", title: "Backup", summary: `${words.length || 24} words` },
      { id: "verify", title: "Verify", sensitive: true, summary: checked ? "Checked" : undefined },
      { id: "save", title: "Name & save" }
    ]} current={mode === "import" ? (step === 2 ? 1 : 0) : step} onStep={busy || sealed || needsImport ? undefined : mode === "import" ? (at => changeStep(at === 1 ? 2 : 0)) : changeStep} onExit={busy ? undefined : leave}>
      <div className="profile-flow-content" aria-busy={busy || (mode === "create" && !phrase && !sealed && !needsImport)}>
        {step === 0 && mode === "import" && <>
          <h2>Enter your recovery phrase</h2>
          <p className="profile-flow-lead">Enter one word per field in order. You can also paste the whole phrase into any field. Only import a phrase on a device you trust.</p>
          <PhraseFields words={typed} onChange={checkTyped} hidden={hidden} onHide={setHidden} message={typedProblem} />
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={leave}><ArrowLeft size={16} /> Back</button><button className="button button-primary" disabled={!phraseReady || busy} onClick={() => changeStep(2)}>Continue <ArrowRight size={16} /></button></div>
        </>}
        {step === 0 && mode === "create" && <>
          <h2>Save your recovery phrase</h2>
          <RecoveryPhraseGuidance className="profile-flow-lead" />
          <PhraseCard words={words} size={words.length || 24} pending={!error && <p className="profile-flow-note" role="status">Preparing a new recovery phrase…</p>} onReveal={() => setPhraseShown(true)} />
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={leave}><ArrowLeft size={16} /> Back</button>{error && !phraseReady && <button type="button" className="button button-secondary" onClick={() => setPhraseAttempt(count => count + 1)}>Try again</button>}<button className="button button-primary" disabled={!phraseReady || !phraseShown} onClick={() => void toVerify()}>I’ve written it down <ArrowRight size={16} /></button></div>
        </>}
        {step === 1 && mode === "create" && <>
          <h2>Verify recovery phrase</h2>
          <p className="profile-flow-lead">Type the three missing words or choose them below in order. The covered words are already filled. You can edit any field.</p>
          <PhraseFields words={answers} slots={slots} mismatches={mismatches} onChange={editAnswers} hidden={hidden} onHide={setHidden}
            message={error || (mismatches.length ? `Some words aren’t in the right place. Check ${mismatches.length === 1 ? "word" : "words"} ${mismatches.join(", ")}.` : null)}>
            <div className="word-bank" role="group" aria-label="Word bank">{bank.map(word => placedWords.has(word)
              ? <span key={word} className="word-chip is-used" aria-hidden="true">{word}</span>
              : <button key={word} ref={element => { if (element) bankButtons.current.set(word, element); else bankButtons.current.delete(word); }} type="button" className="word-chip" disabled={complete} onClick={() => placeWord(word)}>{word}</button>)}</div>
            <p className="create-wallet-sr" role="status">{announcement}</p>
          </PhraseFields>
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={() => changeStep(0)}><ArrowLeft size={16} /> Back</button><button ref={verifyButton} className="button button-primary" disabled={!complete || !!error || mismatches.length > 0} onClick={verify}>Verify phrase <Check size={16} /></button></div>
        </>}
        {step === 2 && needsImport && <>
          <h2>Name and save</h2>
          <p className="onboarding-error create-wallet-error" role="alert">{error}</p>
          <div className="profile-flow-actions">
            <button className="button button-ghost" type="button" onClick={leave}><ArrowLeft size={16} /> Back</button>
          </div>
        </>}
        {step === 2 && !needsImport && <form onSubmit={saveWallet}>
          <h2>Name and save</h2>
          <p className="profile-flow-lead">Give this wallet a name. Its recovery phrase is encrypted automatically under your profile password.</p>
          <div className="create-wallet-fields">
            <label className="field"><span>Wallet name</span><input required maxLength={80} disabled={busy} value={name} onChange={event => setName(localNameInput(event.target.value))} /></label>
          </div>
          <p className="profile-flow-note">{sealed
            ? "The recovery phrase is encrypted under your profile password. Save the wallet to finish."
            : "Kept on this device: the wallet’s name, address and public key inside your encrypted profile vault, and its recovery phrase encrypted under your profile password."}</p>
          {!keystoresPersist() && <p className="profile-flow-note">[preview] The browser preview keeps this wallet only until the page reloads.</p>}
          {busy && <p className="profile-flow-note" role="status">{sealed ? "Saving wallet…" : "Securing wallet…"}</p>}
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions">
            <button className="button button-ghost" type="button" disabled={busy || sealed !== null} onClick={() => changeStep(mode === "import" ? 0 : 1)}><ArrowLeft size={16} /> Back</button>
            <button className="button button-primary" type="submit" disabled={busy || !nameReady}>{busy ? (sealed ? "Saving…" : "Securing…") : sealed ? "Save wallet" : mode === "import" ? "Import wallet" : "Create wallet"} {!busy && <Check size={16} />}</button>
          </div>
        </form>}
      </div>
    </Flow>
  </ProfileFlowScreen>;
}
