import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { FormEvent, ReactNode } from "react";
import {
  Activity, ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, Bell, Check,
  ChevronDown, ChevronRight, CircleHelp, CodeXml, Copy, Download, FileKey, Flame,
  Globe2, IdCard, KeyRound, Layers3, LayoutDashboard, Megaphone, Menu, Network as NetworkIcon,
  PanelLeftClose, PanelLeftOpen, Plus, RotateCcw, Search, Server, Settings2, ShieldCheck, Signature, Tag, Trash2,
  Users, Vote, Wallet2, WalletMinimal, X
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { AssetIllustration, IceLandscape } from "./Illustrations";
import { emptyState, isPinDeclined, loadAppState, saveAppState } from "./storage";
import type { AppState, Contact, UserProfile, WalletReference } from "./storage";
import Brand from "./Brand";
import { VoteWarningBanner, type VoteWarning } from "./VoteWarningBanner";
import { Avatar } from "./Avatar";
import { BackgroundMotionToggle, WalletBackdrop, backgroundName } from "./Background";
import { AppearanceFlow } from "./AppearanceFlow";
import type { Network } from "./chainTypes";
import { formatAmount, historyOf, type WalletData } from "./walletData";
import { followWallets, identityChecked, identitySettled, keepConnecting, startInactivityLock, type FollowedWallets, type InactivityLock } from "./lifecycle";
import { MAX_SHOWN_ALERTS, alertTargets, alertToast, createAlertReader, readErrorText, ruleReports, savedName, shownAlert, type AlertReader, type ReadFailure, type ShownAlert } from "./alerts";
import { DEFAULT_LOCK_MINUTES, LOCK_MINUTES, LOCK_PERIOD_WORDS, lockMs, parseLockMinutes, readLockMinutes, writeLockMinutes, type LockMinutes } from "./autoLock";
import { clearDeviceSettings, readSetting, writeSetting, type DeviceSetting } from "./deviceSettings";
import { calendarTooltip, formatCalendarDate, readCalendarMode, writeCalendarMode, type CalendarMode } from "./calendar";
import { WalletOverview, WalletAssets, WalletActivity, WalletReceive } from "./WalletPages";
import { WalletGovernance } from "./GovernancePage";
import { ValidatorProfile } from "./ValidatorProfile";
import { defaultNetwork, errorText, changedIdentity, isNetworkChanged, isNodeFailure, type NetworkSetting } from "./network";
import { lockAll } from "./keys";
import { lockSettled, pqErrorText } from "./pqKeys";
import { listOrphanKeystores, removeAllKeystores, removeKeystore, removeProfileKeystores, saveKeystore } from "./keystores";
import { usePhraseOffer } from "./phraseOffer";
import { ProfileChooser, Onboarding } from "./ProfileScreens";
import { CreateWalletFlow, WalletWelcome } from "./CreateWallet";
import { NoWalletOverlay, WalletReminder, activityCopy, assetsCopy, markReminded, overviewCopy, reminderDue, type NoWalletCopy } from "./NoWallet";
import { ConnectionDetails, ConnectionRow, ConnectionStatesGuide } from "./ConnectionStatus";
import { HeadingNetworkButton, NetworkOptions, networkLabel as labelFor } from "./NetworkMenu";
import { NetworkFlow } from "./NetworkFlow";
import { networkNoun, notLiveNote } from "./networkText";
import { APP_VERSION } from "./appVersion";
import { canOpenPages } from "./openPage";
import { checkForUpdate, openDownloadsPage, type UpdateStatus } from "./updateCheck";
import { ConnectionNotes } from "./NetworkPicker";
import { heartwoodOf } from "./heartwoodNetwork";
import type { PickedNetwork } from "./networks";
import { WalletScopePicker, scopedWalletId, type WalletScope } from "./WalletScopePicker";
import { createConnection } from "./connection";
import { askedOnLock, subscribeOnLock } from "./onLock";
import { clearSendForm } from "./sendForm";
import { PqSendFlow } from "./PqSendFlow";
import { BurnPage } from "./BurnPage";
import { VotePage } from "./VotePage";
import { NamesPage } from "./NamesPage";
import { AssetPage } from "./AssetPage";
import { walletOperations } from "./walletOperations";
import { forgetUnresolved } from "./shared/wallet-ops/transferSession";
import { WalletActionFlow } from "./WalletFlows";
import type { WalletAction, WalletChange, SetupStep } from "./WalletFlows";
import { ShowPhraseFlow } from "./ShowPhraseFlow";
import { LocalDataRecovery, OrphanKeystores } from "./LocalDataRecovery";
import { firstAddressOf, indexOf } from "./accounts";
import { KIND_LABEL, SettingsWallets, initials, type SettingsWalletsProps } from "./SettingsWallets";
import { NotificationsPage } from "./NotificationsPage";
import { TrackWalletFlow } from "./TrackWalletFlow";
import { ClearSettingsFlow, type SettingReset } from "./ClearSettingsFlow";
import { deleteWallets, listsNoWallet, stillListed, type DeletionOutcome } from "./walletDeletion";
import { DeleteAllWalletsFlow, DeleteWalletFlow } from "./DeleteWalletFlows";
import { DESCRIPTION_DELAY_MS, keyboardFocused } from "./DescribedButton";
import { useDismiss } from "./useDismiss";

type Profile = WalletReference;
type WalletView = {
  theme: "light" | "dark"; profileName: string; avatarId: string | null; backgroundId: string; backgroundMotion: boolean; network: NetworkSetting;
  currency: "USD" | "EUR"; hideBalances: boolean; selectedWalletId: string | null;
  profiles: WalletReference[]; contacts: Contact[];
};
function viewFor(profile: UserProfile | null, theme: AppState["theme"]): WalletView {
  return profile ? { theme, profileName: profile.name, avatarId: profile.avatarId ?? null, backgroundId: profile.backgroundId ?? "roots", backgroundMotion: profile.backgroundMotion ?? false, network: profile.network, currency: profile.currency,
    hideBalances: profile.hideBalances, selectedWalletId: profile.selectedWalletId, profiles: profile.wallets, contacts: profile.contacts }
    : { theme, profileName: "", avatarId: null, backgroundId: "roots", backgroundMotion: false, network: defaultNetwork, currency: "USD", hideBalances: false,
      selectedWalletId: null, profiles: [], contacts: [] };
}

/** A flow opened from a wallet's row in Settings, for that row's own wallet. */
type RowFlow = { kind: "renameWallet" | "deleteWallet" | "showPhrase"; wallet: WalletReference };

type Page = "overview" | "wallets" | "assets" | "activity" | "send" | "burn" | "names" | "receive" | "contacts" | "governance" | "vote" | "settings" | "connection" | "notifications" | "validatorProfile";

/** Why the inactivity lock ended a wallet creation, after `minutes` without input. */
function creationStopped(minutes: LockMinutes): string {
  return `Wallet creation stopped after ${LOCK_PERIOD_WORDS[minutes]} without input, and its recovery phrase was discarded. Create again for a new one.`;
}
/** How long a profile without a wallet is open before the daily reminder to add one shows. */
const REMIND_AFTER_MS = 1500;
/** The toast of the inactivity lock. An alert's toast does not replace it while it shows. */
const LOCK_NOTICE = "Wallet keys locked after inactivity";


// An item without a page is a planned feature: it has a disabled look and no action, and appears
// only in dev mode unless it is `standard`, which shows it for every profile. An item that
// `needsKey` appears only once the profile holds a wallet that can sign. An item's `description` is
// its accessible description, shown in its own box below it (NavButton).
type NavItem = { label: string; icon: LucideIcon; page?: Page; needsKey?: boolean; standard?: true; description?: string };
// A `named` section's name comes before each item's label in the item's hint, and between the
// profile name and the page title in the breadcrumb of the item's page. Accessible names stay the
// item's label alone.
const navSections: { label: string; named?: true; items: NavItem[] }[] = [
  { label: "Wallet", items: [
    { page: "overview", label: "Overview", icon: LayoutDashboard },
    { page: "wallets", label: "Wallets", icon: Wallet2 },
    { label: "Multisig", icon: Signature },
    { page: "assets", label: "Assets", icon: Layers3 },
    { page: "activity", label: "Activity", icon: Activity }
  ] },
  { label: "Operations", items: [
    { page: "send", label: "Send", icon: ArrowUpRight, needsKey: true },
    { page: "receive", label: "Receive", icon: ArrowDownLeft, needsKey: true },
    { page: "burn", label: "Burn", icon: Flame, needsKey: true },
    { page: "names", label: "Names", icon: Tag },
    { page: "contacts", label: "Contacts", icon: Users }
  ] },
  { label: "Governance", items: [
    { page: "governance", label: "Validators", icon: Server },
    { page: "vote", label: "Vote", icon: Vote, needsKey: true }
  ] },
  { label: "My validator", named: true, items: [
    { label: "Proposal", icon: Megaphone, standard: true, description: "Validator proposals are made in the validator portal." },
    { page: "validatorProfile", label: "Profile", icon: IdCard, standard: true }
  ] },
  { label: "Network", items: [
    { label: "Peers", icon: NetworkIcon }
  ] }
];
const notificationsItem: NavItem = { page: "notifications", label: "Notifications", icon: Bell };

// Display preferences for this device only; without storage they last for the session.
function readPreference(setting: Extract<DeviceSetting, "sidebarLabels" | "devMode">): boolean {
  try { return readSetting(setting) === "1"; } catch { return false; }
}
function writePreference(setting: Extract<DeviceSetting, "sidebarLabels" | "devMode">, value: boolean) {
  try { writeSetting(setting, value ? "1" : "0"); } catch { return; }
}
const titles: Record<Page, { title: string; sub: string }> = {
  overview: { title: "Overview", sub: "Balances, recent activity and network status across your wallets." },
  wallets: { title: "Wallets", sub: "View your wallets and saved address references." },
  assets: { title: "Assets", sub: "Every asset. Its whole story." },
  activity: { title: "Activity", sub: "Your transactions, in order." },
  send: { title: "Send", sub: "Prepare a transfer and review every detail." },
  burn: { title: "Burn", sub: "Permanently remove ROOT from your wallet." },
  names: { title: "Names", sub: "Register, claim or transfer this wallet’s name." },
  receive: { title: "Receive", sub: "A place for your next transfer." },
  contacts: { title: "Contacts", sub: "Familiar names for the people you transact with." },
  governance: { title: "Validators", sub: "Follow the validators on the network." },
  vote: { title: "Vote", sub: "Set or withdraw this wallet’s vote for validators." },
  settings: { title: "Settings", sub: "Preferences, privacy, local data, and wallets." },
  connection: { title: "Connection", sub: "How this wallet reaches the IceRoot network." },
  notifications: { title: "Notifications", sub: "Alerts for transfers of your wallets and the wallets you track." },
  validatorProfile: { title: "Profile", sub: "What the network holds about this wallet's validator." }
};

function uid(): string { return crypto.randomUUID(); }
/** Whether an open flow submitted a transaction or signed a record (onLock.ts). */
const flowKeptNow = () => askedOnLock("keep");

export default function App() {
  const [appState, setAppState] = useState<AppState>(emptyState);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [creatingProfile, setCreatingProfile] = useState(false);
  // `from: "shell"`: the creation was opened from a profile's pages, and leaving it returns there.
  const [walletSetup, setWalletSetup] = useState<{ profileId: string; stage: "welcome" | "create"; mode?: "create" | "import"; notice?: string; from?: "shell" } | null>(null);
  const [ready, setReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // How many keystore files no saved wallet names, and whether their screen is open (LocalDataRecovery.tsx).
  const [orphanCount, setOrphanCount] = useState(0);
  const [showOrphans, setShowOrphans] = useState(false);
  const [persisting, setPersisting] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>("overview");
  const [data, setData] = useState<WalletData | null>(null);
  const [net, setNet] = useState<Network | null>(null);
  const [networkError, setNetworkError] = useState("");
  // A reset devnet: the pinned identity and the one the node serves now, and whether the holder is
  // at the second step of approving the new one.
  const [identityChange, setIdentityChange] = useState<{ pinned: string; served: string } | null>(null);
  const [confirmingIdentity, setConfirmingIdentity] = useState(false);
  // What the banner adds when the holder chose to pin the new identity but kept the old one in the
  // app's own dialog, and whether that save is still waiting for the answer.
  const [pinNote, setPinNote] = useState("");
  const [pinning, setPinning] = useState(false);
  // How the banner words `networkError` while the wallet recovers by itself, without a Retry: "node"
  // when the node did not answer, which reads as not connected, and "other" for any other failure,
  // whose own sentence it shows. A failed connect is followed by another (lifecycle.ts,
  // `keepConnecting`), and a failed read on a live connection by a check of the chain identity and
  // a read once it passes, without waiting for a block (lifecycle.ts, `followWallets`). Null when
  // nothing follows by itself.
  const [recovery, setRecovery] = useState<"node" | "other" | null>(null);
  // From a failed read on a live connection until a read checked against the pinned identity
  // succeeds (lifecycle.ts, `identityChecked`): the node may have come back serving another chain,
  // so nothing reads from or signs through the connection meanwhile (`checkedNet`).
  const [identityPending, setIdentityPending] = useState(false);
  // Whether the open flow submitted a transaction or signed a record, the last connection whose
  // identity was checked, and the last data read through a checked connection, with that
  // connection, each with the identity the profile pinned then: such a flow keeps them while the
  // gate is closed (`flowNet`, `flowProps`).
  const flowKept = useSyncExternalStore(subscribeOnLock, flowKeptNow);
  const lastCheckedNet = useRef<{ net: Network; pinned: string | undefined } | null>(null);
  // Whether the last render kept such a flow's screen (`keep`).
  const keptBefore = useRef(false);
  // The vote banner below. The check that filled it needed the SDK's WebAssembly vote library, which the page does
  // not ship; nothing sets the warnings now, and the banner stays for the post-quantum voting lane to feed.
  const [voteWarnings] = useState<readonly VoteWarning[]>([]);
  const [retry, setRetry] = useState(0);
  // Changes when the profile switches to another node, so the connection is made again without a restart.
  const networkKey = (() => { const found = appState.userProfiles.find(profile => profile.id === activeProfileId)?.network; return found ? `${found.kind}|${found.relay}|${found.indexer ?? ""}` : ""; })();
  const [backgroundPreview, setBackgroundPreview] = useState<{ backgroundId: string; backgroundMotion: boolean } | null>(null);
  const [action, setAction] = useState<WalletAction | LocalDataAction | { kind: "appearance" } | { kind: "network" } | { kind: "showPhrase"; wallet: WalletReference } | { kind: "track" } | null>(null);
  // The flow on screen when a wallet's row in Settings opened it, with that wallet's id; once that
  // flow closes, the id whose row takes focus when Settings shows again (`rowFocus`). Opening any
  // other flow, or another page through `navigate`, drops both.
  const rowFlow = useRef<{ action: RowFlow; walletId: string } | null>(null);
  const [rowFocus, setRowFocus] = useState<string | null>(null);
  const lastAction = useRef(action);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  // Set when a Local data flow closes through its own Cancel or Done: Settings then gives the Local
  // data panel's heading focus, where the flow was opened, and clears it.
  const [localDataFocus, setLocalDataFocus] = useState(false);
  // A notice, or alerts whose words are chosen as the toast shows: privacy mode turned on while it
  // shows masks them, and alerts that arrived in privacy mode stay masked.
  const [toast, setToast] = useState<string | { readonly alerts: readonly ShownAlert[]; readonly hidden: boolean }>("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [compactWindow, setCompactWindow] = useState(() => window.matchMedia("(max-width: 800px)").matches);
  const [walletMenu, setWalletMenu] = useState(false);
  const [networkMenu, setNetworkMenu] = useState(false);
  const [sidebarLabels, setSidebarLabels] = useState(() => readPreference("sidebarLabels"));
  const [devMode, setDevMode] = useState(() => readPreference("devMode"));
  // The auto-lock period of this device (autoLock.ts). The lock below reads it through the ref when
  // it fires, and a choice in Settings restarts it.
  const [lockMinutes, setLockMinutes] = useState(readLockMinutes);
  const [calendar, setCalendar] = useState<CalendarMode>(readCalendarMode);
  const lockMinutesNow = useRef(lockMinutes);
  lockMinutesNow.current = lockMinutes;
  const inactivityLock = useRef<InactivityLock | null>(null);
  const [navHint, setNavHint] = useState<{ label: string; top: number; left: number } | null>(null);
  const [reminding, setReminding] = useState(false);
  // Why the last creation opened from a profile's pages stopped, shown on the page's offer.
  const [creationNotice, setCreationNotice] = useState("");
  const [updateAvailable, setUpdateAvailable] = useState<string | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const navHintTarget = useRef<HTMLElement | null>(null);
  const latestState = useRef(appState);
  latestState.current = appState;
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const lastPersisted = useRef<AppState | null>(null);
  const persistingCount = useRef(0);
  const loadSucceeded = useRef(false);
  const skipInitialSave = useRef(true);
  // From the moment a deletion starts until its outcome shows, updateState, navigate, openSetup and
  // switchProfile return early, and the sidebar and top bar are inert, so its screen stays and says
  // what was and was not deleted. The identity banner stays live: its Retry reconnects, and a
  // connect may pin the identity on first contact meanwhile, while a Pin of a new identity goes
  // is dropped (pinNewIdentity), so the old identity stays pinned. Every save is built from
  // the newest state (persistState). Closing, reloading or ending the app is not stopped
  // (walletDeletion.ts).
  const [deleting, setDeleting] = useState(false);
  const deletingNow = useRef(false);

  // The Send page's half-filled form is kept only while that page stays open (sendForm.ts).
  useEffect(() => { if (page !== "send") clearSendForm(); }, [page]);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 800px)");
    const resize = () => setCompactWindow(query.matches);
    query.addEventListener("change", resize);
    return () => query.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    // A hint holds viewport coordinates, which a resize invalidates.
    const clearHint = () => setNavHint(null);
    window.addEventListener("resize", clearHint);
    return () => window.removeEventListener("resize", clearHint);
  }, []);
  useEffect(() => {
    if (!ready || loadFailed || activeProfileId) return;
    let cancelled = false;
    listOrphanKeystores().then(list => { if (!cancelled) setOrphanCount(list.length); }, () => {});
    return () => { cancelled = true; };
  }, [ready, loadFailed, activeProfileId, showOrphans]);
  useEffect(() => {
    if (!canOpenPages()) return;
    let cancelled = false;
    void checkForUpdate().then(result => {
      if (!cancelled && result.state === "available") setUpdateAvailable(result.version);
    });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    loadAppState().then(saved => { loadSucceeded.current = true; setAppState(saved); }).catch(error => {
      setStorageError(`Could not load local wallet data: ${String(error)}`);
      setLoadFailed(true);
    }).finally(() => setReady(true));
  }, []);
  useEffect(() => {
    if (!ready || !loadSucceeded.current || loadFailed) return;
    if (skipInitialSave.current) { skipInitialSave.current = false; return; }
    if (appState === lastPersisted.current) return;
    // Saves the newest state when its turn in the queue comes, not the state this render saw: a save
    // queued behind a newer one (persistState) would otherwise write the older state over it.
    saveQueue.current = saveQueue.current.catch(() => {}).then(() => saveAppState(latestState.current)).catch(error => {
      setStorageError(`Could not save local wallet data: ${String(error)}`);
    });
  }, [appState, ready, loadFailed]);
  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(""), 3600);
    return () => clearTimeout(timeout);
  }, [toast]);
  const activeProfile = appState.userProfiles.find(profile => profile.id === activeProfileId) ?? null;
  const state = viewFor(activeProfile, appState.theme);
  const selected = state.profiles.find(profile => profile.id === state.selectedWalletId) ?? state.profiles[0] ?? null;
  // Only a wallet from a recovery phrase signs; a tracked address is read, never signed for.
  const canSign = state.profiles.some(profile => profile.kind === "phrase");
  // Whether this device offers to show the recovery phrase of the wallet being deleted, as the
  // wallet's page and its line do (phraseOffer.ts).
  const deletionOffer = usePhraseOffer(activeProfile?.id ?? "", action?.kind === "deleteWallet" ? [action.wallet] : []);
  // A profile that opens without a wallet is asked whether to add one, once a day on this device
  // and at most once while the app runs: a moment after it opens, never over an open flow, and not
  // once a setup flow was opened, which answers the question. Removing a profile's last wallet
  // does not ask.
  const walletCount = state.profiles.length;
  const openedEmpty = useRef<string | null>(null);
  const remindedHere = useRef(false);
  // Read at the moment the profile opens only: a later count of zero does not make it "opened empty".
  useEffect(() => { openedEmpty.current = activeProfileId !== null && walletCount === 0 ? activeProfileId : null; }, [activeProfileId]);
  useEffect(() => {
    if (walletCount > 0) openedEmpty.current = null;
    if (action?.kind === "setup" || action?.kind === "track") remindedHere.current = true;
    if (!activeProfileId || openedEmpty.current !== activeProfileId || action || reminding || remindedHere.current || !reminderDue()) return;
    const timer = setTimeout(() => { remindedHere.current = true; markReminded(); setSidebarOpen(false); setReminding(true); }, REMIND_AFTER_MS);
    return () => clearTimeout(timer);
  }, [activeProfileId, walletCount, action, reminding]);
  // A signing page is left when the profile no longer holds a wallet that can sign.
  useEffect(() => { if (!canSign && (page === "send" || page === "receive" || page === "burn" || page === "vote")) setPage("overview"); }, [canSign, page]);
  const checkedNet = identityPending ? null : net;
  const pinned = activeProfile?.network.nethash;
  if (checkedNet) lastCheckedNet.current = { net: checkedNet, pinned };
  const checkPassed = identityPending && net !== null && identityChecked(net);
  const keep = flowKept || (keptBefore.current && checkPassed);
  keptBefore.current = keep;
  const keptNet = keep && lastCheckedNet.current && lastCheckedNet.current.pinned === pinned ? lastCheckedNet.current.net : null;
  const flowNet = checkedNet ?? keptNet;
  const operationNet = flowNet;
  const operationSetting = activeProfile?.network;
  const operationProfile = activeProfile?.id;
  const operations = useMemo(() => operationNet && operationSetting && operationProfile && selected
    ? walletOperations(operationNet, operationSetting, operationProfile, selected) : null,
  [operationNet, operationSetting, operationProfile, selected]);
  // The link to the chain, as the lifecycle below reports it (connection.ts): the chip and the
  // Connection page read it.
  const [connectionStore] = useState(() => createConnection());
  const connection = useSyncExternalStore(connectionStore.subscribe, connectionStore.getSnapshot);
  const chainName = net ? heartwoodOf(net)?.config.name ?? null : null;
  const networkLabel = labelFor(activeProfile?.network ?? null, chainName);
  /**
   * The network picker's choice, once the holder agreed to the switch, replaces the profile's network. It is saved first and
   * shown after, as one step: the saved identity of the old network (chain id and genesis hash) goes with it, and the wallet
   * pins the new network's on first contact. The app asks the person in a dialog of its own before it replaces a saved
   * pin (the pin check in src-tauri/src/lib.rs); if the old one is kept there, nothing was saved, the wallet stays on the
   * network it had, and the question says so.
   */
  async function switchNetwork(picked: PickedNetwork) {
    const current = state.network;
    const same = (current.kind as string) === picked.kind && current.relay === picked.relay && current.indexer === picked.indexer;
    const stalePin = identityChange !== null || (networkError !== "" && (current.nethash !== undefined || current.chainId !== undefined));
    if (!same || stalePin) {
      const profileId = activeProfileId;
      if (!profileId || persisting || deletingNow.current || !loadSucceeded.current || loadFailed) throw new Error("The network was not switched. Try again in a moment.");
      try {
        await persistState(latest => ({ ...latest, userProfiles: latest.userProfiles.map(profile => profile.id === profileId ? { ...profile, network: { ...picked } } : profile) }));
      } catch (error) {
        throw new Error(isPinDeclined(error) ? `The network was not switched. This profile stays on ${networkLabel}.` : `The network was not switched: could not save local wallet data: ${String(error)}`);
      }
      if (same) setRetry(value => value + 1);
    }
    setAction(null);
    setNetworkMenu(false);
  }
  function updateState(updater: (current: WalletView) => WalletView) {
    if (persisting || deletingNow.current) return;
    if (!loadSucceeded.current || loadFailed || !activeProfileId) return;
    setAppState(current => {
      const profile = current.userProfiles.find(item => item.id === activeProfileId);
      if (!profile) return current;
      const next = updater(viewFor(profile, current.theme));
      return { ...current, theme: next.theme, userProfiles: current.userProfiles.map(item => item.id === activeProfileId
        ? { ...item, name: next.profileName, avatarId: next.avatarId, backgroundId: next.backgroundId, backgroundMotion: next.backgroundMotion, network: next.network, currency: next.currency,
            hideBalances: next.hideBalances, selectedWalletId: next.selectedWalletId,
            wallets: next.profiles, contacts: next.contacts } : item) };
    });
    setStorageError(null);
  }
  // The SDK's lifecycle for an open profile (lifecycle.ts): connect, and again by itself after a
  // failure, read on every new block, check the kept vote selections once per connection, and
  // release every key on lock, profile switch, close and inactivity. Each effect only subscribes to
  // a step and turns its results into state.

  // Step 1, when a profile opens (or on the holder's Retry, or once the holder pins a new
  // identity): connect, pinning the node's identity on first contact, and connect again by itself
  // after a failure, waiting longer each time. Only the first connect reports `connecting`: later
  // ones leave the chip offline and the banner as it is, so neither changes while the node stays
  // away. A reset devnet fails with NetworkMismatch until the holder approves the new identity: the
  // link reads as untrusted, since the node serves another chain than the pinned one, and no
  // connect follows by itself.
  useEffect(() => {
    let stop = () => {};
    setNet(null); setData(null); setNetworkError(""); setIdentityChange(null); setConfirmingIdentity(false); setPinNote(""); setRecovery(null); setIdentityPending(false);
    if (activeProfile) lockAll();
    if (activeProfile) {
      connectionStore.connecting(activeProfile.network.relay, activeProfile.network.nethash ?? null);
      // Once `stop` is called, nothing more is pinned or reported, and no connect follows.
      stop = keepConnecting(activeProfile.network, async (nethash, chainId) => {
        // Built from the newest state once earlier saves are done, so a change saved meanwhile stays.
        const targetRelay = activeProfile.network.relay;
        const targetIndexer = activeProfile.network.indexer;
        await persistState(latest => ({
          ...latest,
          userProfiles: latest.userProfiles.map(profile =>
            profile.id === activeProfile.id && profile.network.relay === targetRelay && profile.network.indexer === targetIndexer && profile.network.nethash === undefined
              ? { ...profile, network: { ...profile.network, nethash, ...(chainId !== undefined ? { chainId } : {}) } }
              : profile
          ),
        }));
      }, {
        onConnected: connected => {
          setNet(connected); setNetworkError(""); setRecovery(null); setIdentityPending(!identityChecked(connected));
          connectionStore.connected(connected.chain.nethash, connected.height, connected.configuration.blockTime);
        },
        onFailed: (error, retrying) => {
          const message = errorText(error, "Could not connect to the network");
          setNetworkError(message); setIdentityChange(changedIdentity(error));
          setRecovery(retrying ? (isNodeFailure(error) ? "node" : "other") : null);
          connectionStore.failed(isNetworkChanged(error) ? "untrusted-rpc" : "offline", message);
        },
      });
    } else connectionStore.closed();
    return () => { stop(); lockAll(); };
  }, [activeProfileId, retry, networkKey]);
  useEffect(() => () => connectionStore.closed(), []);

  // Step 2: read the wallets now, after every new block and after a confirmed transaction
  // (`refreshData`). An error clears the data: old balances are never shown as current.
  const walletRefs = activeProfile?.wallets;
  const following = useRef<FollowedWallets | null>(null);
  useEffect(() => {
    if (!net || !walletRefs) return;
    const follow = followWallets(net, walletRefs, {
      onData: fresh => { setData(fresh); setNetworkError(""); setIdentityPending(!identityChecked(net)); connectionStore.answered(fresh.height); },
      onError: readFailed,
    });
    following.current = follow;
    return () => { following.current = null; follow.stop(); };
  }, [net, walletRefs]);
  /**
   * A failed read on a live connection. The watch goes on after a failed read or poll, and the
   * wallet checks the chain identity again and reads once it passes, by itself and without waiting
   * for a block (lifecycle.ts, `followWallets`), so the link is reconnecting and the banner offers
   * no Retry: a Retry runs step 1 again, which drops the connection and releases every key. A node
   * that came back serving another chain (lifecycle.ts, `readWallets`) is handled as a connect that
   * finds one: the connection is dropped, every key released, and the holder approves the new
   * identity or keeps the old one. Any other failure leaves the identity unchecked
   * (`identityPending`) until a read checked against it succeeds.
   */
  function readFailed(message: string, error: unknown) {
    setData(null); setNetworkError(message);
    if (isNetworkChanged(error)) {
      lockAll(); setNet(null); setIdentityChange(changedIdentity(error)); setRecovery(null);
      connectionStore.failed("untrusted-rpc", message);
      return;
    }
    setIdentityPending(true);
    setRecovery(isNodeFailure(error) ? "node" : "other");
    connectionStore.failed("reconnecting", message);
  }

  // The banner shows only the warnings of wallets the profile still holds, so a wallet's warnings
  // leave with it. A warning that names no wallet (`walletId` is empty) stays.
  const shownWarnings = voteWarnings.filter(warning => !warning.walletId || state.profiles.some(wallet => wallet.id === warning.walletId));

  // Step 4: release every key after the auto-lock period without input, and when the window goes
  // away. The lock always closes a flow that holds a recovery phrase or a password, or that signs
  // and has not submitted yet (onLock.ts, "close"), and goes to Overview saying so only when it
  // closed one or a key was open: with no key open, a page or flow that holds no secret stays as it
  // is, without a notice. A transaction submitted before the lock keeps its wait and outcome on
  // screen, and a signed link its record ("keep"): the key is released all the same, and signing
  // again asks for it. A transaction form that holds no secret ("stay") is not left: the key is
  // released, the form keeps what was typed and asks for the password to continue. A profile's first wallet creation renders outside the shell. Leaving it
  // unmounts it, which drops the phrase, the word check and any typed password: one opened from a
  // profile's pages returns there, with the reason on the page's offer; a new profile's returns to
  // its welcome step.
  const walletSetupNow = useRef(walletSetup);
  walletSetupNow.current = walletSetup;
  // The plugin's lock may fail (a bridge error that stays): the keys the page dropped may then still be held natively,
  // and the screen says so instead of reporting a lock that was not confirmed.
  const confirmLock = () => { void lockSettled().catch((reason: unknown) => setToast(pqErrorText(reason, "The wallet could not confirm that its keys were wiped. Close and reopen the app before signing."))); };
  const confirmLockNow = useRef(confirmLock);
  confirmLockNow.current = confirmLock;
  useEffect(() => {
    const lock = startInactivityLock(window, lockMs(lockMinutesNow.current), keysWereOpen => {
      confirmLockNow.current();
      const setup = walletSetupNow.current;
      const creating = setup?.stage === "create";
      const closing = creating || askedOnLock("close");
      if (!closing && !keysWereOpen) return;
      if (closing || !(askedOnLock("keep") || askedOnLock("stay"))) { setAction(null); setPage("overview"); }
      setToast(LOCK_NOTICE);
      if (!creating) return;
      const stopped = creationStopped(lockMinutesNow.current);
      if (setup.from === "shell") { setWalletSetup(null); setActiveProfileId(setup.profileId); setCreationNotice(stopped); }
      else setWalletSetup(current => current?.stage === "create" ? { ...current, stage: "welcome", notice: stopped } : current);
    });
    inactivityLock.current = lock;
    return () => { inactivityLock.current = null; lock.stop(); };
  }, []);

  // Step 5: alerts (alerts.ts). Every wallet read goes to the alert reader, which reads the history
  // of a wallet with an alert rule when its balance or nonce moved, only while the connection's
  // chain identity is checked, and uses an answer or a failure only once a check covers every
  // failure before it. New alerts go to the Notifications page and the toast for as long as the
  // profile is open. The reader learns of a changed rule at its next update, so each alert is
  // checked against its wallet's rule as saved now: an alert of a wallet the profile no longer
  // holds, or whose rule was turned off or no longer reports it, is not shown.
  const [shownAlerts, setShownAlerts] = useState<readonly ShownAlert[]>([]);
  const [alertFailure, setAlertFailure] = useState<ReadFailure | null>(null);
  const alertReader = useRef<AlertReader | null>(null);
  useEffect(() => { setShownAlerts([]); }, [activeProfileId]);
  useEffect(() => {
    setAlertFailure(null);
    if (!net) return;
    const profileId = activeProfileId;
    const reader = createAlertReader(address => historyOf(net, address).then(page => page.records),
      { checked: () => identityChecked(net), settled: () => identitySettled(net) }, {
        onAlerts: fresh => {
          const profile = latestState.current.userProfiles.find(item => item.id === profileId);
          if (!profile) return;
          const nameOf = (address: string) => savedName(address, profile.wallets, profile.contacts);
          const shown = fresh.flatMap(alert => {
            const wallet = profile.wallets.find(item => item.id === alert.walletId);
            return wallet?.alerts && ruleReports(wallet.alerts, alert) ? [shownAlert(alert, { net, walletName: wallet.name, nameOf })] : [];
          });
          if (shown.length === 0) return;
          setShownAlerts(current => [...[...shown].reverse(), ...current].slice(0, MAX_SHOWN_ALERTS));
          setToast(current => current === LOCK_NOTICE ? current : { alerts: shown, hidden: profile.hideBalances });
        },
        onError: setAlertFailure,
      });
    alertReader.current = reader;
    return () => { reader.stop(); alertReader.current = null; };
  }, [net]);
  useEffect(() => { if (data && walletRefs) alertReader.current?.update(data, alertTargets(walletRefs)); }, [data]);
  // The read-error line names the wallet whose read failed; a wallet the profile no longer holds,
  // or whose rule was turned off, leaves the reader at its next update, and its line is not shown
  // meanwhile.
  const failedWallet = alertFailure && state.profiles.find(wallet => wallet.id === alertFailure.walletId);
  const alertError = alertFailure && failedWallet?.alerts ? readErrorText(alertFailure, failedWallet.name) : "";
  // The page lists only the alerts of wallets the profile still holds, so a wallet's alerts leave
  // with it.
  const listedAlerts = shownAlerts.filter(alert => state.profiles.some(wallet => wallet.id === alert.walletId));

  /**
   * After a confirmed transaction: read again at once, never compute a balance locally. The read is
   * step 2's own, so a failure is followed by its identity check as any other is.
   */
  async function refreshData() {
    await following.current?.refresh();
  }
  function toggleSidebarLabels() { setNavHint(null); setSidebarLabels(!sidebarLabels); writePreference("sidebarLabels", !sidebarLabels); }
  function toggleDevMode() { setDevMode(!devMode); writePreference("devMode", !devMode); }
  /**
   * A new auto-lock period counts from this choice and releases no key. It holds for the session
   * even when this device cannot store it, and the holder is told so.
   */
  function chooseLockMinutes(minutes: LockMinutes) {
    lockMinutesNow.current = minutes;
    setLockMinutes(minutes);
    inactivityLock.current?.restart(lockMs(minutes));
    if (!writeLockMinutes(minutes)) setToast("Auto-lock changed for this session only: this device could not save it");
  }
  function chooseCalendar(mode: CalendarMode) {
    setCalendar(mode);
    if (!writeCalendarMode(mode)) setToast("Calendar changed for this session only: this device could not save it");
  }
  /**
   * Clear settings: each device preference returns to its first-setup value (deviceSettings.ts).
   * Profiles, wallets, contacts, keystores and every profile's network and preferences stay. The
   * screens read each preference again, so they show what this device now holds; the auto-lock
   * period counts from now and releases no key, as a choice in Settings does. Returns the names of
   * the preferences this device did not clear.
   */
  function clearSettings(): string[] {
    const kept = clearDeviceSettings();
    setNavHint(null);
    setSidebarLabels(readPreference("sidebarLabels"));
    setDevMode(readPreference("devMode"));
    setCalendar(readCalendarMode());
    const minutes = readLockMinutes();
    lockMinutesNow.current = minutes;
    setLockMinutes(minutes);
    inactivityLock.current?.restart(lockMs(minutes));
    return kept.map(setting => DEVICE_RESETS[setting].label);
  }
  function closeLocalData() { setAction(null); setLocalDataFocus(true); }
  function navigate(next: Page) { if (deletingNow.current) return; rowFlow.current = null; setRowFocus(null); setNavHint(null); setBackgroundPreview(null); setAction(null); setPage(next); setSidebarOpen(false); setWalletMenu(false); setNetworkMenu(false); }
  /**
   * Makes the wallet `id` the one in use, then opens `next` when given. Refused while a save is in
   * progress, when `updateState` would drop the change: nothing changes and no page opens.
   */
  function chooseWallet(id: string, next?: Page) {
    if (persisting) return;
    updateState(current => ({ ...current, selectedWalletId: id }));
    if (next) navigate(next);
  }
  /** Opens a flow for a wallet from its row in Settings: focus returns to that row once the flow closes. */
  function openRowFlow(next: RowFlow) {
    rowFlow.current = { action: next, walletId: next.wallet.id };
    setRowFocus(null);
    setAction(next);
  }
  /**
   * Leaves the deletion `from` for the reveal of its wallet. When a row in Settings opened that
   * deletion, the reveal takes the row over, so focus returns to the row once the reveal closes.
   */
  function showPhraseFrom(from: { kind: "deleteWallet"; wallet: WalletReference }) {
    const next = { kind: "showPhrase" as const, wallet: from.wallet };
    if (rowFlow.current?.action === from) openRowFlow(next); else setAction(next);
  }
  useEffect(() => {
    const closed = lastAction.current;
    lastAction.current = action;
    const row = rowFlow.current;
    if (!row) return;
    if (action === null) { rowFlow.current = null; if (row.action === closed) setRowFocus(row.walletId); }
    else if (row.action !== action) { rowFlow.current = null; setRowFocus(null); }
  }, [action]);
  // A row's flow that removed the profile's last wallet leaves Settings without its wallet list:
  // focus goes to the page's heading instead.
  useEffect(() => {
    if (rowFocus === null || page !== "settings" || action !== null || state.profiles.length > 0) return;
    pageHeading.current?.focus();
    setRowFocus(null);
  }, [rowFocus, page, action, state.profiles.length]);
  // Offline, setup opens at its chooser, which says why its options wait for the network.
  function openSetup(initial: SetupStep = "choose") {
    if (deletingNow.current) return;
    setWalletMenu(false);
    // A wallet with a key is made by the password-protected flow (CreateWallet.tsx), which needs no connection.
    if (initial === "create" || initial === "import") { createFirstWallet(initial); return; }
    setAction({ kind: "setup", initial: net ? initial : "choose" });
  }
  function openContact(contact?: Contact) { if (!net) { setToast("Connect to the network first"); return; } setAction({ kind: "contact", contact }); }
  /**
   * Saves a state after every save queued before it, then shows it. Given a function, it builds
   * that state from the newest one once those saves are done, so a change saved meanwhile is kept
   * rather than undone. Every change to a profile is given as a function: a save built from the
   * state of an earlier render would drop what was saved since, such as the identity a connect
   * pins on first contact.
   */
  async function persistState(next: AppState | ((latest: AppState) => AppState)) {
    persistingCount.current += 1;
    setPersisting(true);
    try {
      const saving = saveQueue.current.catch(() => {}).then(async () => {
        const state = typeof next === "function" ? next(latestState.current) : next;
        await saveAppState(state);
        // The newest state at once, before the next render, for a save queued behind this one.
        latestState.current = state;
        lastPersisted.current = state;
        setAppState(state); setStorageError(null);
      });
      saveQueue.current = saving;
      await saving;
    } finally {
      persistingCount.current -= 1;
      if (persistingCount.current === 0) setPersisting(false);
    }
  }
  /**
   * The holder approved the new identity: it is saved before the wallet connects to it. The app
   * asks again in a dialog of its own that the page cannot answer (the pin check in src-tauri/src/lib.rs); if
   * the old pin is kept there, nothing was saved, the banner stays and says so, and the state in
   * memory stays the saved one.
   */
  async function pinNewIdentity(served: string) {
    if (pinning) return;
    // While a deletion runs the Pin is dropped and the old identity stays pinned; Retry still reconnects.
    if (!activeProfileId || deletingNow.current) { setRetry(value => value + 1); return; }
    const profileId = activeProfileId;
    setPinning(true); setPinNote("");
    try {
      await persistState(latest => ({ ...latest, userProfiles: latest.userProfiles.map(profile => profile.id === profileId ? { ...profile, network: { ...profile.network, nethash: served } } : profile) }));
      setRetry(value => value + 1);
    } catch (error) {
      if (isPinDeclined(error)) setPinNote("The new network identity was not pinned. This wallet stays on the old one.");
      else setStorageError(`Could not save local wallet data: ${String(error)}`);
    } finally { setPinning(false); }
  }
  async function applyWalletChange(change: WalletChange) {
    if (!activeProfile) return;
    if (change.kind === "reset") {
      lockAll();
      forgetUnresolved();
      // Keystores go first: if they cannot be removed nothing else is, and if the metadata save
      // then fails, the wallets ask for their recovery phrase.
      await removeAllKeystores();
      await persistState(emptyState); setAction(null); setActiveProfileId(null); navigate("overview"); return;
    }
    if (change.kind === "addWallet" && change.wallet.address && activeProfile.wallets.some(wallet => wallet.address === change.wallet.address)) throw new Error("This address is already a wallet of this profile.");
    const profileId = activeProfile.id;
    /** The change, applied to the profile as the newest state holds it. */
    const changed = (next: UserProfile): UserProfile => {
      if (change.kind === "addWallet") next = { ...next, wallets: [...next.wallets, change.wallet], selectedWalletId: change.keepSelection ? next.selectedWalletId : change.wallet.id };
      // Wallets above index 0 saved without a first address, which the phrase just checked gives,
      // take the first address that phrase gave (AccountsPage.tsx, `linked`).
      const first = change.kind === "addWallet" ? change.wallet.firstAddress : undefined;
      const linked = change.kind === "addWallet" ? change.linked ?? [] : [];
      if (linked.length && first) next = { ...next, wallets: next.wallets.map(wallet => linked.includes(wallet.id) && wallet.kind === "phrase" && (wallet.index ?? 0) > 0
        && wallet.firstAddress === undefined && wallet.address !== first ? { ...wallet, firstAddress: first } : wallet) };
      if (change.kind === "saveContact") next = { ...next, contacts: next.contacts.some(contact => contact.id === change.contact.id) ? next.contacts.map(contact => contact.id === change.contact.id ? change.contact : contact) : [...next.contacts, change.contact] };
      if (change.kind === "renameWallet") next = { ...next, wallets: next.wallets.map(wallet => wallet.id === change.id ? { ...wallet, name: change.name } : wallet) };
      if (change.kind === "setAlerts") next = { ...next, wallets: next.wallets.map(wallet => {
        if (wallet.id !== change.id) return wallet;
        const { alerts: _previous, ...rest } = wallet;
        return change.alerts ? { ...rest, alerts: change.alerts } : rest;
      }) };
      if (change.kind === "removeContact") next = { ...next, contacts: next.contacts.filter(contact => contact.id !== change.id) };
      return next;
    };
    const saved = (latest: AppState): AppState => ({ ...latest, userProfiles: latest.userProfiles.map(profile => profile.id === profileId ? changed(profile) : profile) });
    await persistState(saved);
  }
  /**
   * Opens a deletion with `open`, unless a flow that signs or holds a secret is open (onLock.ts):
   * then nothing opens and the holder is told.
   */
  function openDeletion<T extends LocalDataAction>(next: T, open: (next: T) => void = setAction) {
    if (askedOnLock("close") || askedOnLock("keep") || askedOnLock("stay")) { setToast(DELETION_REFUSED); return; }
    open(next);
  }
  /**
   * Deletes exactly the wallets the holder confirmed (walletDeletion.ts), each still a wallet of the
   * open profile in the newest state. Refused while a flow that signs or holds a secret is open
   * (onLock.ts): such a flow may hold the wallet's keystore text and could still open it. Every open
   * key is released first, as clearing all data does, so the inactivity lock finds none and leaves
   * the deletion's screen as it is. What was deleted leaves the read data at once. With `all`, once
   * every wallet asked for is deleted, the profile's keystore folder goes too.
   */
  async function deleteWalletsNow(walletIds: readonly string[], all = false): Promise<DeletionOutcome> {
    if (!activeProfile || deletingNow.current || askedOnLock("close") || askedOnLock("keep") || askedOnLock("stay")) throw new Error(DELETION_REFUSED);
    const profileId = activeProfile.id;
    if (!stillListed(latestState.current, profileId, walletIds)) throw new Error("The wallet list changed since this screen opened. Nothing was deleted.");
    deletingNow.current = true; setDeleting(true);
    try {
      const outcome = await deleteWallets(walletIds, {
        releaseKeys: () => lockAll(),
        removeKeystore: id => removeKeystore(profileId, id),
        saveWithout: id => persistState(latest => ({ ...latest, userProfiles: latest.userProfiles.map(profile => profile.id === profileId ? profileWithout(profile, id) : profile) })),
        removeLeftovers: all ? async () => {
          // Only a profile left without any wallet loses its keystore folder, and with it any keystore no wallet lists.
          if (listsNoWallet(latestState.current, profileId)) await removeProfileKeystores(profileId);
        } : undefined,
      });
      const gone = new Set(outcome.deleted);
      if (gone.size) {
        forgetUnresolved();
        setData(current => current && { ...current, wallets: current.wallets.filter(wallet => !gone.has(wallet.ref.id)), unreadable: current.unreadable.filter(item => !gone.has(item.ref.id)) });
      }
      return outcome;
    } finally { deletingNow.current = false; setDeleting(false); }
  }
  async function saveAppearance(avatarId: string | null, backgroundId: string, backgroundMotion: boolean) {
    if (!activeProfile) return;
    const profileId = activeProfile.id;
    await persistState(latest => ({ ...latest, userProfiles: latest.userProfiles.map(profile => profile.id === profileId ? { ...profile, avatarId, backgroundId, backgroundMotion } : profile) }));
  }
  async function copy(value: string, label = "Copied") {
    try { await navigator.clipboard.writeText(value); setToast(label); }
    catch { setToast("Clipboard unavailable"); }
  }
  function exportLocalData() {
    const blob = new Blob([JSON.stringify(appState, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = "iceroot-wallet-metadata.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setToast("Local metadata exported");
  }
  async function finishOnboarding(profileName: string, network: NetworkSetting, avatarId: string, backgroundId: string, backgroundMotion: boolean) {
    const profile: UserProfile = { id: uid(), name: profileName.trim(), avatarId, backgroundId, backgroundMotion, createdAt: new Date().toISOString(),
      network, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] };
    await persistState(latest => ({ ...latest, userProfiles: [...latest.userProfiles, profile] }));
    setWalletSetup({ profileId: profile.id, stage: "welcome" });
    setCreatingProfile(false);
    setStorageError(null);
  }
  function openNewProfile(profileId: string, message: string) {
    setWalletSetup(null);
    setActiveProfileId(profileId);
    navigate("overview");
    setToast(message);
  }
  /**
   * Saves the first wallet of a new profile (CreateWallet.tsx): its keystore first, then the
   * metadata that names it, and opens the profile. A failed metadata save removes the keystore
   * again. If that removal fails too, the holder is told the keystore stays; another try comes with
   * the same wallet id and keystore text (CreateWallet.tsx, `sealed`), which the keystore save
   * accepts, so the file ends up named by the wallet.
   */
  async function finishWalletSetup(profileId: string, wallet: WalletReference, keystore: string) {
    const existing = latestState.current.userProfiles.find(item => item.id === profileId);
    if (existing?.wallets.some(item => item.address === wallet.address)) {
      throw new Error("This address is already a wallet of this profile.");
    }
    await saveKeystore(profileId, wallet.id, keystore);
    try {
      await persistState(latest => {
        const target = latest.userProfiles.find(item => item.id === profileId);
        if (target?.wallets.some(item => item.address === wallet.address)) {
          throw new Error("This address is already a wallet of this profile.");
        }
        return { ...latest, userProfiles: latest.userProfiles.map(item => item.id === profileId ? { ...item, wallets: [...item.wallets, wallet], selectedWalletId: wallet.id } : item) };
      });
    } catch (reason) {
      const removal = await removeKeystore(profileId, wallet.id).then(() => null, (error: unknown) => error);
      if (removal !== null) throw new Error(`${errorText(reason, "Could not save the wallet")} Its keystore could not be removed: the recovery phrase, encrypted under your password, stays on this device until you save the wallet or remove this profile.`);
      throw reason;
    }
    openNewProfile(profileId, "Wallet created");
  }

  /**
   * Opens the password-protected creation of a profile's first wallet (CreateWallet.tsx) from the
   * profile's pages. It renders outside the shell; leaving it returns to the profile.
   */
  function createFirstWallet(mode: "create" | "import" = "create") {
    if (!activeProfile) return;
    remindedHere.current = true;
    setCreationNotice("");
    setAction(null);
    setWalletSetup({ profileId: activeProfile.id, stage: "create", mode, from: "shell" });
    setActiveProfileId(null);
  }
  function returnToProfile(profileId: string) { setWalletSetup(null); setActiveProfileId(profileId); navigate("overview"); }

  function switchProfile() { if (deletingNow.current) return; setReminding(false); setCreationNotice(""); lockAll(); setNet(null); setData(null); setAction(null); setWalletMenu(false); setNetworkMenu(false); setActiveProfileId(null); navigate("overview"); }

  if (loadFailed) return <LocalDataRecovery theme={state.theme} error={storageError} />;
  if (!ready) return <div className="boot-screen" data-theme={state.theme}><Brand /><div className="loading-state"><div className="spinner" />Opening your wallet…</div></div>;
  const setupProfile = walletSetup && appState.userProfiles.find(profile => profile.id === walletSetup.profileId);
  if (!activeProfile && walletSetup && setupProfile) return walletSetup.stage === "welcome"
    ? <WalletWelcome theme={state.theme} name={setupProfile.name} notice={walletSetup.notice} onCreate={() => setWalletSetup({ profileId: walletSetup.profileId, stage: "create", mode: "create", from: walletSetup.from })}
        onImport={() => setWalletSetup({ profileId: walletSetup.profileId, stage: "create", mode: "import", from: walletSetup.from })} onSkip={() => { markReminded(); openNewProfile(setupProfile.id, "Profile ready. Welcome to IceRoot."); }} />
    : <CreateWalletFlow theme={state.theme} backgroundId={setupProfile.backgroundId} backgroundMotion={setupProfile.backgroundMotion} profileId={setupProfile.id} mode={walletSetup.mode ?? "create"} onFinish={(wallet, keystore) => finishWalletSetup(setupProfile.id, wallet, keystore)} onExit={() => walletSetup.from === "shell" ? returnToProfile(setupProfile.id) : setWalletSetup({ ...walletSetup, stage: "welcome" })} />;
  if (!activeProfile && showOrphans) return <OrphanKeystores theme={state.theme} onClose={() => setShowOrphans(false)} />;
  if (!activeProfile) return creatingProfile
    ? <Onboarding theme={state.theme} onFinish={finishOnboarding} onBack={() => setCreatingProfile(false)} />
    : <ProfileChooser theme={state.theme} profiles={appState.userProfiles} error={storageError} onSelect={profile => setActiveProfileId(profile.id)} onCreate={() => setCreatingProfile(true)} onOrphans={orphanCount > 0 ? () => setShowOrphans(true) : undefined}
        onRename={(id, name) => persistState(latest => ({ ...latest, userProfiles: latest.userProfiles.map(profile => profile.id === id ? { ...profile, name } : profile) }))}
        onRemove={async id => { forgetUnresolved(); await removeProfileKeystores(id); await persistState(latest => ({ ...latest, userProfiles: latest.userProfiles.filter(profile => profile.id !== id) })); }} />;

  const pageProps = (pageNet: Network, pageData: WalletData) => ({ net: pageNet, data: pageData, selectedWalletId: selected?.id ?? "", onSelectWallet: (id: string) => updateState(current => ({ ...current, selectedWalletId: id })), hideBalances: state.hideBalances, heldIds: new Set(state.profiles.filter(profile => profile.kind === "phrase").map(profile => profile.id)), calendar });
  const walletProps = checkedNet && data ? pageProps(checkedNet, data) : null;
  const operationProps = operations && selected ? {
    operations, walletName: selected.name, canSign: selected.kind === "phrase", height: data?.height,
    onChanged: refreshData, onActivity: () => navigate("activity"),
  } : null;
  const labelsShown = sidebarLabels && !compactWindow;
  // A profile without any wallet sees its pages behind a card that offers to add one.
  const withoutWallets = state.profiles.length === 0;
  // Pages that read a wallet also offer to track one, through the setup flow's address step.
  const noWallet = (content: ReactNode, copy: NoWalletCopy) => withoutWallets
    ? <NoWalletOverlay name={state.profileName} copy={copy} notice={creationNotice} onCreate={() => createFirstWallet()} onImport={() => createFirstWallet("import")} onTrack={copy.track && (() => openSetup("watch"))}>{content}</NoWalletOverlay>
    : content;
  // Hints are fixed to the viewport, so the scrolling nav cannot clip them.
  function showNavHint(target: HTMLElement, label: string) {
    if (labelsShown) return;
    navHintTarget.current = target;
    const rect = target.getBoundingClientRect();
    setNavHint({ label, top: rect.top + rect.height / 2, left: rect.right + 13 });
  }
  // Focus scrolls the nav to reveal the focused item, so a focused item's hint follows it; a hover hint ends.
  function followNavHint(event: { currentTarget: HTMLElement }) {
    const target = navHintTarget.current;
    if (!target || document.activeElement !== target) { setNavHint(null); return; }
    const rect = target.getBoundingClientRect();
    const bounds = event.currentTarget.getBoundingClientRect();
    if (rect.bottom < bounds.top || rect.top > bounds.bottom) { setNavHint(null); return; }
    setNavHint(current => current && { ...current, top: rect.top + rect.height / 2, left: rect.right + 13 });
  }
  const hint = { onHint: showNavHint, onHintEnd: () => setNavHint(null) };
  // The named section whose item opens this page, for the breadcrumb.
  const pageSection = navSections.find(section => section.named && section.items.some(item => item.page === page));
  const sidebar = <aside id="wallet-navigation" className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}${labelsShown ? " is-expanded" : ""}`} inert={persisting || deleting || (reminding && withoutWallets) || (compactWindow && !sidebarOpen)} aria-hidden={compactWindow && !sidebarOpen ? true : undefined}>
    <div className="sidebar-top"><Brand compact={!labelsShown} /><button className="icon-button sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu"><X size={18} /></button></div>
    <button className="network-select" type="button" onClick={() => setNetworkMenu(!networkMenu)} aria-expanded={networkMenu} aria-label={`${networkLabel}, choose network`} title="Choose network">
      <span className="network-avatar"><Globe2 size={18} /></span><span><strong>IceRoot</strong><small>{networkLabel}</small></span><ChevronDown size={15} />
    </button>
    {networkMenu && <NetworkOptions current={activeProfile?.network ?? null} name={chainName} onChoose={() => setAction({ kind: "network" })} onClose={() => setNetworkMenu(false)} />}
    <nav aria-label="Main navigation" onScroll={followNavHint}>
      {navSections.map(section => {
        const items = section.items.filter(item => (item.page || item.standard || devMode) && (!item.needsKey || canSign));
        return items.length > 0 && <div key={section.label} className="nav-section" role="group" aria-label={section.label}>
          <span className="nav-label" aria-hidden="true">{section.label}</span>
          {items.map(item => <NavButton key={item.label} item={item} hintText={section.named ? `${section.label}: ${item.label}` : item.label} active={page === item.page} onClick={() => item.page && navigate(item.page)} {...hint} />)}
        </div>;
      })}
    </nav>
    <div className="sidebar-bottom">
      <NavButton item={notificationsItem} active={page === "notifications"} onClick={() => navigate("notifications")} {...hint} />
      <NavButton item={{ page: "settings", label: "Settings", icon: Settings2 }} active={page === "settings"} onClick={() => navigate("settings")} {...hint} />
      <div className="sidebar-utilities">
        <button type="button" role="switch" aria-checked={devMode} aria-label="Dev mode" className={`sidebar-utility dev-mode-switch${devMode ? " is-on" : ""}`} onClick={() => { setNavHint(null); toggleDevMode(); }}
          onMouseEnter={event => showNavHint(event.currentTarget, `Dev mode: ${devMode ? "on" : "off"}`)} onFocus={event => showNavHint(event.currentTarget, `Dev mode: ${devMode ? "on" : "off"}`)} onMouseLeave={hint.onHintEnd} onBlur={hint.onHintEnd}>
          <CodeXml size={17} /><span className="sidebar-utility-label">Dev mode</span><span className="dev-switch-track" aria-hidden="true" />
        </button>
        {!compactWindow && <button type="button" className="sidebar-utility" aria-label={labelsShown ? "Hide labels" : "Show labels"} title={labelsShown ? "Hide labels" : undefined} onClick={toggleSidebarLabels}
          onMouseEnter={event => showNavHint(event.currentTarget, "Show labels")} onFocus={event => showNavHint(event.currentTarget, "Show labels")} onMouseLeave={hint.onHintEnd} onBlur={hint.onHintEnd}>
          {labelsShown ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
        </button>}
      </div>
      <div className="sidebar-version">v{APP_VERSION}</div>
    </div>
  </aside>;

  return <div className="app-shell" data-theme={state.theme}>
    <WalletBackdrop backgroundId={backgroundPreview?.backgroundId ?? state.backgroundId} motion={backgroundPreview?.backgroundMotion ?? state.backgroundMotion} />
    {sidebar}
    {navHint && <span className="nav-hint" style={{ top: navHint.top, left: navHint.left }} aria-hidden="true">{navHint.label}</span>}
    {sidebarOpen && <button className="mobile-scrim" onClick={() => setSidebarOpen(false)} aria-label="Close menu" />}
    <div className="app-main" inert={reminding && withoutWallets}>
      <header className="topbar" inert={persisting || deleting}>
        <div className="topbar-left"><button className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="Open menu" aria-expanded={sidebarOpen} aria-controls="wallet-navigation"><Menu size={20} /></button><ConnectionRow snapshot={connection} showBlock={devMode} onOpen={() => navigate("connection")} /><div className="breadcrumb"><span>{state.profileName}</span><ChevronRight size={13} />{pageSection && <><span>{pageSection.label}</span><ChevronRight size={13} /></>}<span>{titles[page].title}</span></div></div>
        <div className="topbar-actions">
          <button className="icon-button top-help" onClick={() => navigate("settings")} title="About the wallet" aria-label="About the wallet"><CircleHelp size={18} /></button>
          <button className="account-pill" onClick={() => { setWalletMenu(!walletMenu); }} aria-expanded={walletMenu} aria-label="Open profile and wallets"><Avatar avatarId={state.avatarId} name={state.profileName} /><strong>{state.profileName}</strong><ChevronDown size={14} /></button>
          {walletMenu && <div className="wallet-popover"><div className="popover-profile"><Avatar className="mini-avatar" avatarId={state.avatarId} name={state.profileName} /><span><strong>{state.profileName}</strong><small>Current profile</small></span></div><div className="popover-title">WALLETS</div>{state.profiles.map(profile => <button key={profile.id} onClick={() => { updateState(current => ({ ...current, selectedWalletId: profile.id })); setWalletMenu(false); navigate("wallets"); }}><span className="mini-avatar">{initials(profile.name)}</span>{profile.name}{selected?.id === profile.id && <Check size={15} />}</button>)}<button onClick={() => { setWalletMenu(false); openSetup(); }}><Plus size={15} /> Add wallet</button><button onClick={() => { lockAll(); navigate("overview"); setToast("Wallet keys locked"); confirmLock(); }}>Lock wallets</button><button onClick={switchProfile}><Users size={15} /> Switch profile</button></div>}
        </div>
      </header>
      <div className={`workspace-row ${page === "overview" && !action ? "with-rail" : ""}`}>
      <main className="content" data-page={page}><div key={page} className="page-frame">
        {updateAvailable && !updateDismissed && <div className="update-banner" role="status"><span><strong>IceRoot Wallet v{updateAvailable} is available.</strong></span><div className="update-banner-actions"><button type="button" className="button button-primary" onClick={() => { void openDownloadsPage(); }}>Download update ↗</button><button type="button" className="button button-ghost" onClick={() => setUpdateDismissed(true)}>Dismiss</button></div></div>}
        {!action && ((page !== "send" || !flowNet) && (page !== "burn" || !operations || selected?.kind !== "phrase")) && <div className="page-heading"><div><h1 ref={pageHeading} tabIndex={-1}>{titles[page].title}</h1><p>{titles[page].sub}</p></div>{page === "overview" && <HeadingNetworkButton current={activeProfile?.network ?? null} name={chainName} onChoose={() => setAction({ kind: "network" })} />}{page === "wallets" && <button className="button button-primary" onClick={() => openSetup()}><Plus size={16} /> Add wallet</button>}{page === "contacts" && <button className="button button-primary" onClick={() => openContact()}><Plus size={16} /> Add contact</button>}{page === "notifications" && net && state.profiles.some(wallet => wallet.alerts) && <button className="button button-primary" onClick={() => setAction({ kind: "track" })}><Plus size={16} /> Track a wallet</button>}</div>}
        {activeProfile && <ConnectionNotes setting={activeProfile.network} name={chainName ?? undefined} />}
        <VoteWarningBanner warnings={shownWarnings} />
        {networkError && <IdentityBanner name={networkNoun(networkLabel)} error={networkError} recovery={recovery} change={identityChange} confirming={confirmingIdentity} onRetry={() => setRetry(value => value + 1)} onReview={() => { setPinNote(""); setConfirmingIdentity(true); }} onKeep={() => setConfirmingIdentity(false)}
          note={pinNote} busy={pinning} onPin={pinNewIdentity} />}
        {storageError && <div className="error-banner"><ShieldCheck size={18} />{storageError}</div>}
        {action?.kind === "network" ? <NetworkFlow current={activeProfile.network} currentName={chainName} pinned={activeProfile.network.nethash !== undefined || activeProfile.network.chainId !== undefined} onSwitch={switchNetwork} onExit={() => setAction(null)} /> : action?.kind === "appearance" ? <AppearanceFlow name={state.profileName} avatarId={state.avatarId} backgroundId={state.backgroundId} backgroundMotion={state.backgroundMotion} onSave={saveAppearance} onPreview={setBackgroundPreview} onExit={() => { setBackgroundPreview(null); setAction(null); }} /> : action?.kind === "showPhrase" ? <ShowPhraseFlow key={`showPhrase-${action.wallet.id}`} profileId={activeProfile.id} wallet={action.wallet} onExit={() => setAction(null)} /> : action?.kind === "track" ? <TrackWalletFlow net={net} wallets={state.profiles} onSave={async wallet => {
            await applyWalletChange({ kind: "addWallet", wallet, keepSelection: true });
            setAction(null);
            setToast(`Tracking ${wallet.name}. Alerts are on.`);
          }} onExit={() => setAction(null)} /> : action?.kind === "deleteWallet" ? <DeleteWalletFlow key={`deleteWallet-${action.wallet.id}`} wallet={action.wallet} kindLabel={KIND_LABEL[action.wallet.kind]} privateMode={state.hideBalances} sharedFirstAddress={sharingFirstAddress(state.profiles, action.wallet)}
            phraseOffered={deletionOffer.has(action.wallet.id)} onShowPhrase={() => showPhraseFrom(action)} onDelete={ids => deleteWalletsNow(ids)} onExit={() => setAction(null)} />
          : action?.kind === "deleteAllWallets" ? <DeleteAllWalletsFlow profileName={state.profileName} wallets={state.profiles} kindLabel={kind => KIND_LABEL[kind]} privateMode={state.hideBalances} onDelete={ids => deleteWalletsNow(ids, true)} onExit={closeLocalData} /> : action?.kind === "clearSettings" ? <ClearSettingsFlow resets={Object.values(DEVICE_RESETS)} onClear={clearSettings} onExit={closeLocalData} /> : action ? <WalletActionFlow onWallet={mode => { setAction(null); createFirstWallet(mode); }} key={`${action.kind}-${"wallet" in action ? action.wallet.id : "contact" in action ? action.contact?.id ?? "new" : "new"}`} action={action} net={net} onSave={applyWalletChange} onExit={() => setAction(null)} /> : <>
          {page === "overview" && noWallet(walletProps ? <WalletOverview {...walletProps} onSend={() => navigate("send")} onReceive={() => navigate("receive")} onActivity={() => navigate("activity")} onGovernance={() => navigate("governance")} /> : <Overview state={state} onNavigate={navigate} onSelect={id => updateState(current => ({ ...current, selectedWalletId: id }))} />, overviewCopy)}
          {page === "wallets" && <Wallets profileId={activeProfile.id} networkName={networkLabel} data={data} net={checkedNet} state={state} selected={selected} calendar={calendar} onSetup={openSetup} onSelect={id => updateState(current => ({ ...current, selectedWalletId: id }))} onCopy={copy} onRename={wallet => setAction({ kind: "renameWallet", wallet })} onDelete={wallet => openDeletion({ kind: "deleteWallet", wallet })} onShowPhrase={wallet => setAction({ kind: "showPhrase", wallet })} onNavigate={navigate} />}
          {page === "assets" && noWallet(walletProps
            ? operationProps
              ? <AssetPage key={selected?.id} {...operationProps} privateMode={state.hideBalances}><WalletAssets {...walletProps} heading={walletProps.net.token.symbol} /></AssetPage>
              : <WalletAssets {...walletProps} />
            : <Assets />, assetsCopy)}
          {page === "activity" && noWallet(walletProps ? <WalletActivity {...walletProps} /> : <ActivityPage />, activityCopy)}
          {page === "send" && (flowNet
            ? <PqSendFlow key={selected?.id} profileId={activeProfile.id} selected={selected} contacts={state.contacts} privateMode={state.hideBalances} net={flowNet} setting={state.network} balance={data?.wallets.find(wallet => wallet.ref.id === selected?.id)?.balance} height={data?.height} operations={operationProps?.operations} onAssets={() => navigate("assets")} onChanged={refreshData} onActivity={() => navigate("activity")} onExit={() => navigate("overview")} />
            : <SendOffline selected={selected} onSetup={openSetup} />)}
          {page === "burn" && (operationProps?.canSign
            ? <BurnPage key={selected?.id} {...operationProps} onExit={() => navigate("overview")} />
            : <p>{selected?.kind === "watch" ? "Select a wallet that can sign to burn ROOT." : "Connect to the confirmed network to burn ROOT."}</p>)}
          {page === "names" && (operationProps
            ? <NamesPage key={selected?.id} {...operationProps} />
            : <p>{selected ? "Connect to the confirmed network to read the wallet’s name." : "Add a wallet to manage names."}</p>)}
          {page === "receive" && (walletProps ? <WalletReceive {...walletProps} /> : <Receive selected={selected} onSetup={openSetup} />)}
          {page === "contacts" && <Contacts contacts={state.contacts} privateMode={state.hideBalances} onAdd={() => openContact()} onEdit={openContact} onDelete={contact => setAction({ kind: "removeContact", contact })} onCopy={copy} />}
          {page === "governance" && walletProps && <WalletGovernance {...walletProps} selected={selected} />}
          {page === "vote" && (operationProps
            ? <VotePage key={selected?.id} {...operationProps} />
            : <p>Connect to the confirmed network to read the vote.</p>)}
          {page === "validatorProfile" && walletProps && <ValidatorProfile {...walletProps} selected={selected} />}
          {/* Send and Account link start over for each wallet through their key. Voting, Registration and Resignation start over below their Wallet selector, which keeps focus (WalletPanel, WalletPages.tsx). */}
          {page === "notifications" && <NotificationsPage net={net} wallets={state.profiles} alerts={listedAlerts} error={alertError} privacy={state.hideBalances}
            kindLabel={wallet => KIND_LABEL[wallet.kind]} onTrack={() => setAction({ kind: "track" })} onSave={(id, alerts) => applyWalletChange({ kind: "setAlerts", id, alerts })} />}
          {page === "connection" && <ConnectionDetails snapshot={connection} network={networkLabel} calendar={calendar} />}
          {page === "settings" && <Settings profileId={activeProfile.id} state={state} lockMinutes={lockMinutes} onLockMinutes={chooseLockMinutes} calendar={calendar} onCalendar={chooseCalendar} onAppearance={() => setAction({ kind: "appearance" })} onChange={updateState} onExport={exportLocalData} onClearSettings={() => setAction({ kind: "clearSettings" })} onDeleteAll={() => openDeletion({ kind: "deleteAllWallets" })} onReset={() => setAction({ kind: "reset" })} onSwitchProfile={switchProfile} onChangeNetwork={() => setAction({ kind: "network" })} networkText={`${networkLabel}: ${activeProfile.network.relay.replace(/^https?:\/\//, "").replace(/\/api$/, "")}. ${notLiveNote()}`.trim()}
            localDataFocus={localDataFocus} onLocalDataFocused={() => setLocalDataFocus(false)}
            wallets={{ selectedId: selected?.id ?? null, onChoose: id => chooseWallet(id), readIds: checkedNet && data ? new Set(data.wallets.map(wallet => wallet.ref.id)) : null,
              sendable: flowNet !== null, onReceive: id => chooseWallet(id, "receive"), onSend: id => chooseWallet(id, "send"),
              onRename: wallet => openRowFlow({ kind: "renameWallet", wallet }), onRemove: wallet => openDeletion({ kind: "deleteWallet", wallet }, openRowFlow),
              focusId: rowFocus, onFocusTaken: () => setRowFocus(null), onShowPhrase: wallet => openRowFlow({ kind: "showPhrase", wallet }) }} />}
        </>}
      </div></main>
      {page === "overview" && !action && <DashboardRail state={state} selected={selected} showActions={!withoutWallets} onSetup={openSetup} onNavigate={navigate} onSelect={id => { updateState(current => ({ ...current, selectedWalletId: id })); navigate("wallets"); }} />}
      </div>
    </div>
    {toast && <div className="toast" role="status"><Check size={16} />{typeof toast === "string" ? toast : alertToast(toast.alerts, toast.hidden || state.hideBalances)}</div>}
    {reminding && withoutWallets && <WalletReminder onCreate={() => { setReminding(false); createFirstWallet(); }} onImport={() => { setReminding(false); createFirstWallet("import"); }} onDismiss={() => setReminding(false)} />}

  </div>;
}

/**
 * `text` with a final period when it ends with none of ".", "!" or "?", as many SDK failures
 * worded "<fallback>: <message>" do (network.ts, `errorText`), so a sentence can follow it.
 */
function endSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * A connection error, or a devnet whose chain identity changed. While the wallet recovers by itself
 * (`recovery`: a failed connect is followed by another, and a failed read on a live connection by
 * an identity check and a read), the banner offers no Retry: "node" says the wallet is not
 * connected, "other" shows the failure's own sentence and then that the wallet keeps trying.
 * Approving a new identity takes two steps and names both identities (rules.md, rule 14), and the
 * wallet pins exactly the identity the holder approved, so a node that changes again meanwhile is
 * refused again. The approval exists only because a devnet is reset routinely and its tokens have
 * no value; on a network with real funds a changed identity means a wrong or hostile relay, never a
 * reset.
 */
function IdentityBanner({ name, error, recovery, change, confirming, note, busy, onRetry, onReview, onKeep, onPin }: { name: string; error: string; note: string; busy: boolean; recovery: "node" | "other" | null; change: { pinned: string; served: string } | null; confirming: boolean; onRetry: () => void; onReview: () => void; onKeep: () => void; onPin: (served: string) => void }) {
  if (!change && recovery === "node") return <div className="error-banner" role="alert"><div>
    <p><strong>Not connected</strong></p>
    <p>The wallet couldn't connect to the IceRoot network. Check that the IceRoot node is running and your network connection is active. The wallet reconnects automatically when it responds.</p>
  </div></div>;
  if (!change && recovery === "other") return <div className="error-banner" role="alert">{`${endSentence(error)} The wallet keeps trying.`}</div>;
  if (!change) return <div className="error-banner" role="alert">{error}<button onClick={onRetry}>Retry</button></div>;
  if (!confirming) return <div className="error-banner" role="alert">The {name} identity changed: the node now serves another chain.<button onClick={onRetry}>Retry</button><button onClick={onReview}>Review the new identity</button></div>;
  return <div className="error-banner" role="alert"><div>
    <p>Pin the new {name} identity? Your wallets keep their addresses, but balances, history and votes will be those of the new chain.</p>
    <p>Pinned now: <code>{change.pinned}</code></p>
    <p>The node serves: <code>{change.served}</code></p>
    {note && <p>{note}</p>}
    <button disabled={busy} onClick={() => onPin(change.served)}>Pin the new identity</button><button onClick={onKeep}>Keep the old one</button>
  </div></div>;
}

/** The room between an item and its description's box below it. */
export const DESCRIPTION_GAP_PX = 8;

/**
 * A sidebar item. `hintText`: what the hint shows, the item's label unless given.
 *
 * An item with a `description` has it as its accessible description at all times, read from a
 * `role="tooltip"` element that stays in the page with `hidden` until it shows. It shows in its
 * own box below the item, apart from the hint, `DESCRIPTION_DELAY_MS` after a mouse pointer rests
 * on the item or keyboard focus reaches it, never from touch or a pen and never from the focus a
 * click gives. The box is part of the item for hovering: the pointer can move from the item onto
 * it across the gap between them (a strip of the box covers it, styles.css) and back. It hides
 * once the pointer has left both, when focus leaves while the pointer rests on neither, and on
 * Escape or a press outside both; a press inside the box keeps it. It appears without animation.
 * The box is rendered in the document's body and fixed to the viewport below the item, so neither
 * the scrolling nav nor the sidebar can clip it. As with the hint, a scroll of the nav moves it with a
 * focused item and hides it once the item leaves the nav's visible area or when focus is
 * elsewhere, and a resize hides it.
 */
function NavButton({ item, hintText = item.label, active, onClick, onHint, onHintEnd }: { item: NavItem; hintText?: string; active: boolean; onClick: () => void; onHint: (target: HTMLElement, label: string) => void; onHintEnd: () => void }) {
  const Icon = item.icon;
  const planned = !item.page;
  const descriptionId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Whether a mouse pointer rests on the item, and on its box. A box that hides under the pointer
  // leaves the pointer on neither.
  const hovered = useRef(false);
  const onBox = useRef(false);
  const [pending, setPending] = useState(false);
  const [shownAt, setShownAt] = useState<{ top: number; left: number } | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
    setPending(false);
  }, []);
  const hide = useCallback(() => { cancel(); onBox.current = false; setShownAt(null); }, [cancel]);
  /** Whether `target`, which the pointer moved onto, is the item or its box. */
  const inside = (target: EventTarget | null) => target instanceof Node && (button.current?.contains(target) === true || box.current?.contains(target) === true);
  function start() {
    if (!item.description || timer.current !== null) return;
    setPending(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setPending(false);
      const rect = button.current?.getBoundingClientRect();
      if (rect) setShownAt({ top: rect.bottom + DESCRIPTION_GAP_PX, left: rect.left });
    }, DESCRIPTION_DELAY_MS);
  }
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
  const open = shownAt !== null || pending;
  // The box holds viewport coordinates, which a scroll of the nav or a resize makes stale.
  useEffect(() => {
    if (!open) return;
    const nav = button.current?.closest("nav") ?? null;
    function follow() {
      const target = button.current;
      if (!target || !nav || document.activeElement !== target) { hide(); return; }
      const rect = target.getBoundingClientRect();
      const bounds = nav.getBoundingClientRect();
      if (rect.bottom < bounds.top || rect.top > bounds.bottom) { hide(); return; }
      setShownAt(current => current && { top: rect.bottom + DESCRIPTION_GAP_PX, left: rect.left });
    }
    nav?.addEventListener("scroll", follow);
    window.addEventListener("resize", hide);
    return () => { nav?.removeEventListener("scroll", follow); window.removeEventListener("resize", hide); };
  }, [open, hide]);
  useDismiss(open, hide, button, box);
  return <>
    <button ref={button} className={`nav-link${active ? " active" : ""}${planned ? " is-planned" : ""}`} onClick={planned ? undefined : onClick} aria-disabled={planned || undefined} aria-label={item.label} aria-current={active ? "page" : undefined}
      aria-describedby={item.description ? descriptionId : undefined}
      onMouseEnter={event => onHint(event.currentTarget, hintText)} onMouseLeave={onHintEnd}
      onPointerEnter={event => { if (event.pointerType !== "mouse") return; hovered.current = true; start(); }}
      onPointerLeave={event => { if (event.pointerType !== "mouse") return; hovered.current = false; if (!inside(event.relatedTarget)) hide(); }}
      onFocus={event => { onHint(event.currentTarget, hintText); if (keyboardFocused(event.currentTarget)) start(); }}
      onBlur={() => { onHintEnd(); if (!hovered.current && !onBox.current) hide(); }}>
      <Icon size={18} strokeWidth={active ? 2 : 1.75} /><span>{item.label}</span>{active && <span className="nav-indicator" />}
    </button>
    {item.description && createPortal(<span ref={box} role="tooltip" id={descriptionId} className="nav-description" hidden={shownAt === null} style={shownAt ?? undefined}
      onPointerEnter={event => { if (event.pointerType === "mouse") onBox.current = true; }}
      onPointerLeave={event => { if (event.pointerType !== "mouse") return; onBox.current = false; if (!inside(event.relatedTarget)) hide(); }}>{item.description}</span>, document.body)}
  </>;
}

/** `showActions`: off while the page itself offers to add a wallet, so the offer is made once. */
function DashboardRail({ state, selected, showActions, onSetup, onSelect }: { state: WalletView; selected: Profile | null; showActions: boolean; onSetup: (step?: SetupStep) => void; onNavigate: (page: Page) => void; onSelect: (id: string) => void }) {
  return <aside className="context-rail" aria-label="Wallet shortcuts">
    {showActions && <div className="rail-actions"><button onClick={() => onSetup("create")}><span><WalletMinimal size={19} /></span>Create wallet</button><button onClick={() => onSetup("import")}><span><KeyRound size={19} /></span>Import wallet</button></div>}
    <div className="rail-section-head"><span className="eyebrow">MY WALLETS</span><span>{state.profiles.length}</span></div>
    {state.profiles.length ? <div className="rail-wallets">{state.profiles.map(profile => <button key={profile.id} onClick={() => onSelect(profile.id)} className={selected?.id === profile.id ? "active" : ""}><span className="rail-wallet-avatar">{initials(profile.name)}</span><span><strong>{profile.name}</strong><small>{KIND_LABEL[profile.kind]}</small></span><ChevronRight size={15} /></button>)}</div> : <div className="rail-empty"><span className="rail-empty-icon"><Wallet2 size={23} /></span><strong>No wallets yet</strong></div>}
  </aside>;
}

function Overview({ state, onNavigate, onSelect }: { state: WalletView; onNavigate: (page: Page) => void; onSelect: (id: string) => void }) {
  const [scope, setScope] = useState<WalletScope>("all");
  const wallets = state.profiles.map(profile => ({ id: profile.id, name: profile.name, detail: KIND_LABEL[profile.kind] }));
  const scoped = wallets.some(wallet => wallet.id === scopedWalletId(scope));
  const pick = (next: WalletScope) => { setScope(next); const id = scopedWalletId(next); if (id) onSelect(id); };
  return <div className="dashboard-view">
    <section className="portfolio-hero">
      <div className="portfolio-copy">{wallets.length > 0 && <WalletScopePicker wallets={wallets} scope={scope} onScope={pick} />}<span className="eyebrow">{scoped ? "WALLET BALANCE" : "TOTAL PORTFOLIO"}</span><span className="connection-note"><span />Network connection unavailable</span>{state.profiles.some(profile => profile.kind === "phrase") && <div className="portfolio-actions"><button className="button button-primary" onClick={() => onNavigate("send")}><ArrowUpRight size={17} />Send</button><button className="button button-secondary" onClick={() => onNavigate("receive")}><ArrowDownLeft size={17} />Receive</button></div>}</div>
      <IceLandscape />
    </section>
    <div className="overview-summary"><button onClick={() => onNavigate("wallets")}><span className="summary-icon"><Wallet2 size={19} /></span><span><strong>{state.profiles.length} {state.profiles.length === 1 ? "wallet" : "wallets"}</strong><small>In this profile</small></span><ArrowRight size={16} /></button><button onClick={() => onNavigate("contacts")}><span className="summary-icon"><Users size={19} /></span><span><strong>{state.contacts.length} {state.contacts.length === 1 ? "contact" : "contacts"}</strong><small>In your address book</small></span><ArrowRight size={16} /></button></div>
  </div>;
}

type WalletTab = "activity" | "governance" | "assets";
/**
 * A wallet detail tab's label. The governance tab is named after the page its panel opens: Voting
 * for a wallet from a recovery phrase, Validators for any other.
 */
function walletTabLabel(tab: WalletTab, kind: WalletReference["kind"]): string {
  if (tab === "governance") return kind === "phrase" ? "Voting" : "Validators";
  return tab[0].toUpperCase() + tab.slice(1);
}

function Wallets({ profileId, networkName, data, net, state, selected, calendar, onSetup, onSelect, onCopy, onRename, onDelete, onShowPhrase, onNavigate }: { profileId: string; networkName: string; data: WalletData | null; net: Network | null; state: WalletView; selected: Profile | null; calendar: CalendarMode; onSetup: (step?: SetupStep) => void; onSelect: (id: string) => void; onCopy: (value: string, label?: string) => void; onRename: (profile: Profile) => void; onDelete: (profile: Profile) => void; onShowPhrase: (profile: Profile) => void; onNavigate: (page: Page) => void }) {
  const [view, setView] = useState<"list" | "detail">("list");
  const [tab, setTab] = useState<WalletTab>("activity");
  // Whether the selected wallet's page offers to show its recovery phrase again (phraseOffer.ts),
  // checked for the wallet on screen in the detail view only.
  const offered = usePhraseOffer(profileId, view === "detail" && selected ? [selected] : []);
  const displayBalance = (id?: string) => {
    if (state.hideBalances) return "••••";
    if (!net || !data) return "Balance unavailable";
    if (id && data.unreadable.some(item => item.ref.id === id)) return "Not an address of this network";
    const wallets = id ? data.wallets.filter(wallet => wallet.ref.id === id) : data.wallets;
    // Amounts stay bigint base units: the total is a bigint sum, formatted once.
    return wallets.length ? formatAmount(net, wallets.reduce((total, wallet) => total + wallet.balance, 0n)) : "No wallet balance";
  };
  const pageProps = net && data ? { net, data, selectedWalletId: selected?.id ?? "", onSelectWallet: onSelect, hideBalances: state.hideBalances } : null;
  if (view === "detail" && selected) return <div className="wallet-detail-shell"><div className="wallet-detail-band"><button className="wallet-back" onClick={() => setView("list")}><ArrowLeft size={15} /> My wallets</button><div className="wallet-detail-band-main"><span className="wallet-avatar large">{initials(selected.name)}</span><div><span className="eyebrow">{KIND_LABEL[selected.kind].toUpperCase()}</span><h2>{selected.name}</h2><div className="wallet-band-address"><code>{state.hideBalances ? "••••••••••••" : selected.address}</code><button className="icon-button" onClick={() => onCopy(selected.address, "Address reference copied")} aria-label="Copy address reference"><Copy size={15} /></button></div><strong>{displayBalance(selected.id)}</strong></div><div className="wallet-band-actions"><span className="wallet-band-status"><span className="tiny-dot" /> {networkName}</span>{state.profiles.some(profile => profile.kind === "phrase") && <><button onClick={() => onNavigate("send")}><ArrowUpRight size={16} /> Send</button><button onClick={() => onNavigate("receive")}><ArrowDownLeft size={16} /> Receive</button></>}{offered.has(selected.id) && <button onClick={() => onShowPhrase(selected)} title="Show recovery phrase" aria-label="Show recovery phrase"><FileKey size={17} /></button>}<button onClick={() => onRename(selected)} title="Rename wallet" aria-label="Rename wallet"><Settings2 size={17} /></button><button onClick={() => onDelete(selected)} title="Delete this wallet" aria-label="Delete this wallet"><Trash2 size={17} /></button></div></div></div>
    <div className="wallet-detail-body"><div className="wallet-detail-primary"><nav className="wallet-tabs" aria-label="Wallet sections">{(["activity", "governance", "assets"] as const).map(item => <button key={item} aria-pressed={tab === item} className={tab === item ? "active" : ""} onClick={() => setTab(item)}>{walletTabLabel(item, selected.kind)}</button>)}</nav><div className="wallet-tab-content" key={tab}>{tab === "activity" ? (pageProps ? <WalletActivity {...pageProps} /> : <p>Connect to read history.</p>) : tab === "governance" ? (<div className="wallet-tab-empty"><Server size={23} /><strong>Validators</strong><p>Review this wallet's vote. A tracked wallet cannot vote.</p><button className="text-link" onClick={() => onNavigate("governance")}>Open Validators <ArrowRight size={14} /></button></div>) : pageProps ? <WalletAssets {...pageProps} /> : <p>Connect to read balances.</p>}</div><div className="wallet-detail-meta"><div><span>TYPE</span><strong>{KIND_LABEL[selected.kind]}</strong></div><div><span>CREATED</span><strong><time dateTime={selected.createdAt} title={calendarTooltip(selected.createdAt, calendar, "date")}>{formatCalendarDate(selected.createdAt, calendar)}</time></strong></div><div><span>NETWORK</span><strong>{networkName}</strong></div></div></div><aside className="wallet-detail-side" aria-label="Your wallets">{state.profiles.map(profile => <button key={profile.id} className={selected.id === profile.id ? "active" : ""} onClick={() => onSelect(profile.id)}><span className="wallet-avatar">{initials(profile.name)}</span><strong>{profile.name}</strong></button>)}<button className="wallet-side-add" onClick={() => onSetup()}><Plus size={18} /> Add wallet</button></aside></div>
  </div>;
  return <div className="wallet-index-view"><section className="wallet-greeting"><span className="profile-preview-avatar">{initials(state.profileName)}</span><div><h2>Hello, {state.profileName}.</h2><p>Total balance <strong>{displayBalance()}</strong></p></div><div className="wallet-greeting-actions"><button onClick={() => onSetup("create")}><span><Plus size={19} /></span>Create wallet</button><button onClick={() => onSetup("import")}><span><Download size={18} /></span>Import wallet</button></div></section><section className="wallet-index-card"><div className="wallet-index-heading"><h2>My wallets</h2><span>{state.profiles.length}</span></div>{state.profiles.length ? <div className="wallet-card-grid">{state.profiles.map(profile => <button key={profile.id} className="wallet-card" onClick={() => { onSelect(profile.id); setView("detail"); setTab("activity"); }}><span className="wallet-avatar large">{initials(profile.name)}</span><span className="wallet-card-copy"><strong>{profile.name}</strong><small>{KIND_LABEL[profile.kind]}</small><em>{displayBalance(profile.id)}</em></span><ChevronRight size={18} /></button>)}</div> : <div className="wallet-card-empty"><span className="wallet-avatar large"><Wallet2 size={22} /></span><div><strong>No wallets yet</strong><p>Create a wallet or import a recovery phrase with the buttons above.</p></div></div>}</section></div>;
}

function Assets() {
  return <section className="simple-empty-page"><AssetIllustration /><span className="eyebrow">A HOME FOR YOUR ASSETS</span><h2>More than a balance.</h2><p>Connect to read asset balances.</p><span className="preview-badge">Network connection unavailable</span></section>;
}

function ActivityPage() {
  return <section className="simple-empty-page"><div className="activity-illustration" role="img" aria-label="Transaction timeline illustration"><span /><span /><span /><i><Activity size={25} /></i></div><h2>History appears once the wallet connects.</h2><p>Connect to read account history.</p><span className="preview-badge">History not read yet</span></section>;
}

function SendOffline({ selected, onSetup }: { selected: Profile | null; onSetup: (step?: SetupStep) => void }) {
  return <section className="simple-empty-page"><span className="simple-empty-icon"><ArrowUpRight size={27} /></span><h2>Send unavailable</h2><p>Connect to the confirmed network to send a transfer.</p>{!selected && <button className="button button-secondary" onClick={() => onSetup()}>Add wallet</button>}</section>;
}

function Receive({ selected, onSetup }: { selected: Profile | null; onSetup: (step?: SetupStep) => void }) {
  return <section className="simple-empty-page receive-simple"><span className="simple-empty-icon"><ArrowDownLeft size={27} /></span><h2>Receive address unavailable</h2><p>Connect to verify the saved address against the network.</p>{!selected && <button className="button button-secondary" onClick={() => onSetup()}>Add wallet</button>}</section>;
}

function Contacts({ contacts, privateMode, onAdd, onEdit, onDelete, onCopy }: { contacts: Contact[]; privateMode: boolean; onAdd: () => void; onEdit: (contact: Contact) => void; onDelete: (contact: Contact) => void; onCopy: (value: string, label?: string) => void }) {
  const [query, setQuery] = useState("");
  const matches = contacts.filter(contact => `${contact.name} ${contact.address} ${contact.note}`.toLowerCase().includes(query.toLowerCase()));
  return <section className="contact-index"><div className="contact-index-head"><h2>Address book <span className="count-badge">{contacts.length}</span></h2><span className="eyebrow">SAVED ON THIS DEVICE</span></div>{contacts.length > 0 && <label className="search-field contact-search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search contacts" aria-label="Search contacts" /></label>}{matches.length ? <div className="contact-card-grid">{matches.map(contact => <article className="contact-card" key={contact.id}><span className="contact-avatar">{initials(contact.name)}</span><div className="contact-card-main"><strong>{contact.name}</strong><code title={privateMode ? "Hidden in privacy mode" : undefined}>{privateMode ? "••••••••••••" : contact.address}</code>{contact.note && <small>{contact.note}</small>}</div><div className="contact-card-actions"><button className="icon-button" onClick={() => onCopy(contact.address, "Address reference copied")} title="Copy reference" aria-label={`Copy ${contact.name} address reference`}><Copy size={15} /></button><button className="icon-button" onClick={() => onEdit(contact)} title="Edit contact" aria-label={`Edit ${contact.name}`}><Settings2 size={15} /></button><button className="icon-button" onClick={() => onDelete(contact)} title="Remove contact" aria-label={`Remove ${contact.name}`}><Trash2 size={15} /></button></div></article>)}</div> : <div className="contact-empty-card"><span className="contact-empty-mark"><Users size={23} /></span><div><strong>{query ? "No matching contacts" : "Create a contact"}</strong><p>{query ? "Try another name or address reference." : "Save names and address references for future transfers."}</p>{!query && <button className="text-link" onClick={onAdd}>Add your first contact <ArrowRight size={14} /></button>}</div></div>}</section>;
}

/** The auto-lock periods as Settings offers them. */
const LOCK_CHOICES: Readonly<Record<LockMinutes, string>> = { 1: "1 minute", 5: "5 minutes", 15: "15 minutes", 30: "30 minutes" };

/** The flows the Local data panel opens, and the deletion of one wallet (ClearSettingsFlow.tsx, DeleteWalletFlows.tsx). */
type LocalDataAction = { kind: "clearSettings" } | { kind: "deleteWallet"; wallet: WalletReference } | { kind: "deleteAllWallets" };

/** Why a deletion did not start: a flow that signs or holds a recovery phrase is open. */
const DELETION_REFUSED = "Finish or close the open signing or recovery-phrase step first. Nothing was deleted.";

/** `profile` without the wallet `walletId`; a deleted selection moves to the first wallet left, or to none. */
function profileWithout(profile: UserProfile, walletId: string): UserProfile {
  const wallets = profile.wallets.filter(wallet => wallet.id !== walletId);
  return { ...profile, wallets, selectedWalletId: profile.selectedWalletId === walletId ? wallets[0]?.id ?? null : profile.selectedWalletId };
}

/** How many other wallets keep `wallet`'s address as their phrase's first address (accounts.ts). */
function sharingFirstAddress(wallets: readonly WalletReference[], wallet: WalletReference): number {
  return wallet.kind === "phrase" && indexOf(wallet) === 0 ? wallets.filter(other => other.id !== wallet.id && firstAddressOf(other) === wallet.address).length : 0;
}

/**
 * What Clear settings returns each device preference to, in the words the app uses for it. A
 * preference added to deviceSettings.ts needs its line here before the type check passes.
 */
const DEVICE_RESETS: Readonly<Record<DeviceSetting, SettingReset>> = {
  sidebarLabels: { label: "Show labels", value: "Off" },
  devMode: { label: "Dev mode", value: "Off" },
  lockMinutes: { label: "Lock wallet keys after", value: LOCK_CHOICES[DEFAULT_LOCK_MINUTES] },
  walletReminder: { label: "Reminder to add a wallet", value: "Shown again once a day" },
  calendar: { label: "Calendar", value: "ISO" },
};

/**
 * `wallets`: what the Wallets section shows of the profile's wallets and what its lines do. The
 * lines' Recovery phrase follows the shared check (phraseOffer.ts), asked for every wallet of the
 * profile while Settings shows. `localDataFocus`: a Local data flow just closed, so the Local data
 * panel's heading takes focus; `onLocalDataFocused` is called once it has.
 */
function Settings({ profileId, state, lockMinutes, onLockMinutes, calendar, onCalendar, onChange, onExport, onClearSettings, onDeleteAll, onReset, onSwitchProfile, onAppearance, onChangeNetwork, networkText, localDataFocus, onLocalDataFocused, wallets }: { onChangeNetwork: () => void; networkText: string; profileId: string; state: WalletView; lockMinutes: LockMinutes; onLockMinutes: (minutes: LockMinutes) => void; calendar: CalendarMode; onCalendar: (mode: CalendarMode) => void; onAppearance: () => void; onChange: (updater: (current: WalletView) => WalletView) => void; onExport: () => void; onClearSettings: () => void; onDeleteAll: () => void; onReset: () => void; onSwitchProfile: () => void; localDataFocus: boolean; onLocalDataFocused: () => void; wallets: Omit<SettingsWalletsProps, "wallets" | "offered"> }) {
  const [profileDraft, setProfileDraft] = useState(state.profileName ?? "");
  const [updateCheck, setUpdateCheck] = useState<"idle" | "checking" | UpdateStatus>("idle");
  const offered = usePhraseOffer(profileId, state.profiles);
  const lockId = useId();
  const localDataHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => setProfileDraft(state.profileName ?? ""), [state.profileName]);
  useEffect(() => {
    if (!localDataFocus) return;
    localDataHeading.current?.focus();
    onLocalDataFocused();
  }, [localDataFocus, onLocalDataFocused]);
  async function runUpdateCheck() {
    setUpdateCheck("checking");
    setUpdateCheck(await checkForUpdate());
  }
  function saveProfile(event: FormEvent) {
    event.preventDefault();
    const name = profileDraft.trim();
    if (!name || name.length > 80) return;
    onChange(current => ({ ...current, profileName: name }));
  }
  return <div className="settings-grid">
    <section className="panel settings-panel"><div className="panel-head"><h2>Profile</h2><button className="text-link" onClick={onSwitchProfile}>Switch profile <ArrowRight size={14} /></button></div><form className="profile-edit" onSubmit={saveProfile}><label className="field"><span>Name</span><input maxLength={80} required value={profileDraft} onChange={event => setProfileDraft(event.target.value)} /></label><button className="button button-secondary" disabled={!profileDraft.trim() || profileDraft.trim() === state.profileName} type="submit">Save</button></form></section>
    <section className="panel settings-panel"><div className="panel-head"><h2>Appearance</h2></div><div className="profile-appearance-row"><Avatar avatarId={state.avatarId} name={state.profileName} /><span><strong>{state.profileName}</strong><small>{backgroundName(state.backgroundId)} background</small></span><button className="button button-secondary" onClick={onAppearance}>Customize</button></div>{state.backgroundId !== "plain" && <BackgroundMotionToggle value={state.backgroundMotion} onChange={backgroundMotion => onChange(current => ({ ...current, backgroundMotion }))} />}</section>
    <section className="panel settings-panel"><div className="panel-head"><h2>Network</h2><button className="text-link" onClick={onChangeNetwork}>Select network <ArrowRight size={14} /></button></div><p className="settings-copy">{networkText}</p></section>
    <section className="panel settings-panel"><div className="panel-head"><h2>Display & privacy</h2></div><div className="setting-row"><strong>Theme</strong><div className="segmented theme-choice" role="group" aria-label="Appearance"><button className={state.theme === "light" ? "selected" : ""} aria-pressed={state.theme === "light"} onClick={() => onChange(current => ({ ...current, theme: "light" }))}>Light</button><button className={state.theme === "dark" ? "selected" : ""} aria-pressed={state.theme === "dark"} onClick={() => onChange(current => ({ ...current, theme: "dark" }))}>Dark</button></div></div><div className="setting-row"><strong>Privacy mode</strong><button className={`toggle ${state.hideBalances ? "on" : ""}`} role="switch" aria-checked={state.hideBalances} aria-label="Privacy mode" onClick={() => onChange(current => ({ ...current, hideBalances: !current.hideBalances }))}><span /></button></div><div className="setting-row"><strong>Calendar</strong><div className="segmented" role="group" aria-label="Calendar"><button type="button" className={calendar === "iso" ? "selected" : ""} aria-pressed={calendar === "iso"} onClick={() => onCalendar("iso")}>ISO</button><button type="button" className={calendar === "ifc" ? "selected" : ""} aria-pressed={calendar === "ifc"} onClick={() => onCalendar("ifc")}>IFC</button></div></div></section>
    <section className="panel settings-panel" aria-labelledby="settings-security"><div className="panel-head"><h2 id="settings-security">Security</h2></div>
      <div className="setting-row"><span className="setting-label"><strong id={`${lockId}-label`}>Lock wallet keys after</strong><small id={`${lockId}-hint`}>After this long without a click or key press, open wallet keys are released, any signing or wallet creation stops, and a shown recovery phrase is hidden. Addresses and balances stay visible. Applies to every profile on this device.</small></span>
        <select value={lockMinutes} aria-labelledby={`${lockId}-label`} aria-describedby={`${lockId}-hint`} onChange={event => { const minutes = parseLockMinutes(event.target.value); if (minutes) onLockMinutes(minutes); }}>
          {LOCK_MINUTES.map(minutes => <option key={minutes} value={minutes}>{LOCK_CHOICES[minutes]}</option>)}
        </select></div>
      <div className="settings-guide"><strong>Connection states</strong><p className="settings-copy">What each connection status in the top bar means.</p><ConnectionStatesGuide /></div></section>
    <section className="panel settings-panel"><div className="panel-head"><h2 ref={localDataHeading} tabIndex={-1}>Local data</h2></div><p className="settings-copy">Metadata is stored unencrypted on this device. Export includes all profiles, wallet references and notes, and no keystore. A wallet with a password keeps its recovery phrase in a separate file, encrypted under that password; no key or password is stored.</p><div className="data-actions"><button className="button button-secondary" onClick={onExport}><Download size={16} /> Export all metadata</button><button className="button button-secondary" onClick={onClearSettings}><RotateCcw size={16} /> Clear settings</button><button className="button button-ghost danger-text" disabled={!state.profiles.length} onClick={onDeleteAll}><Trash2 size={16} /> Delete all wallets</button><button className="button button-ghost danger-text" onClick={onReset}><Trash2 size={16} /> Clear all data</button></div></section>
    <section className="panel settings-panel" aria-labelledby="settings-about"><div className="panel-head"><h2 id="settings-about">About</h2></div><div className="setting-row"><strong>IceRoot Wallet</strong><span className="settings-version">Version {APP_VERSION}</span></div><div className="data-actions"><button type="button" className="button button-secondary" disabled={updateCheck === "checking"} onClick={() => { void runUpdateCheck(); }}>{updateCheck === "checking" ? "Checking…" : "Check for updates"}</button>{canOpenPages() && <button type="button" className="button button-ghost" onClick={() => { void openDownloadsPage(); }}>Downloads ↗</button>}</div>{updateCheck !== "idle" && updateCheck !== "checking" && <p className="settings-copy" role="status">{updateCheck.state === "current" ? `You're up to date (v${APP_VERSION}).` : updateCheck.state === "available" ? <>Update available: v{updateCheck.version}. <button type="button" className="text-link" onClick={() => { void openDownloadsPage(); }}>Download update ↗</button></> : "Could not check for updates right now."}</p>}</section>
    <SettingsWallets {...wallets} wallets={state.profiles} offered={offered} />
  </div>;
}
