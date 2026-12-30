import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { FormEvent, KeyboardEvent } from "react";
import {
  Activity, ArrowDownLeft, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, Bell, Check,
  ChevronDown, ChevronRight, ChevronUp, CircleHelp, CodeXml, Copy, Download, FileKey, Flame,
  Gauge, Globe2, IdCard, KeyRound, Layers3, LayoutDashboard, LayoutGrid, List, Lock, Megaphone, Menu, Network as NetworkIcon,
  PanelLeftClose, PanelLeftOpen, Plus, RotateCcw, Server, Settings2, ShieldCheck, Tag, Trash2,
  Users, Vote, Wallet2, WalletMinimal, X, Moon, Palette, Sun, WifiOff
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { nextNavItem, scrollItemIntoNav, useNavMore } from "./navScroll";
import { AssetIllustration, IceLandscape } from "./Illustrations";
import { contactsAfterRemoval, emptyProfileIndex, isPinDeclined, localDisplayNames, localNameInput, MAX_DEVICE_PROFILES, MAX_PROFILE_CONTACTS, MAX_PROFILE_WALLETS, networkDisplayLabel, PROFILE_LIMIT_NOTICE } from "./storage";
import type { Contact, ProfileIndex, ProfileSummary, UnlockedProfileData, UserProfile, WalletReference } from "./storage";
import {
  changeProfilePassword,
  createProfileVault,
  loadProfileIndex,
  lockProfileVault,
  removeProfileVault,
  renameLockedProfile,
  resetAllProfiles,
  resetNeedsRecovery,
  saveAppTheme,
  saveUnlockedProfile,
  unlockProfileVault,
  verifyProfilePassword,
} from "./profileVault";
import Brand from "./Brand";
import { VoteWarningBanner, type VoteWarning } from "./VoteWarningBanner";
import { Avatar } from "./Avatar";
import { BackgroundMotionToggle, WalletBackdrop, backgroundName } from "./Background";
import { AppearanceFlow } from "./AppearanceFlow";
import { ChangePasswordFlow } from "./ChangePasswordFlow";
import { MigrateProfileFlow } from "./MigrateProfileFlow";
import { ProfileUnlockScreen } from "./ProfileUnlock";
import type { Network } from "./chainTypes";
import { formatAmount, historyOf, type WalletData } from "./walletData";
import { followWallets, identityChecked, identitySettled, keepConnecting, startInactivityLock, type FollowedWallets, type InactivityLock } from "./lifecycle";
import { MAX_SHOWN_ALERTS, alertTargets, alertToast, createAlertReader, readErrorText, ruleReports, savedName, shownAlert, type AlertReader, type ReadFailure, type ShownAlert } from "./alerts";
import { DEFAULT_LOCK_MINUTES, LOCK_CHOICES, LOCK_PERIOD_WORDS, lockMs, readLockMinutes, readSystemLock, writeLockMinutes, writeSystemLock, type LockMinutes, type LockPeriod } from "./autoLock";
import { LockSettings } from "./LockSettings";
import { configureSystemLock } from "./systemLock";
import { clearDeviceSettings, readSetting, writeSetting, type DeviceSetting } from "./deviceSettings";
import { calendarTooltip, formatCalendarDate, readCalendarMode, writeCalendarMode, type CalendarMode } from "./calendar";
import { WalletVoteSplit } from "./WalletVoteSplit";
import { WalletOverview, WalletAssets, WalletActivity, WalletReceive } from "./WalletPages";
import { NetworkStatusPanel } from "./NetworkStatusPanel";
import { ValidatorVotingHint, WalletGovernance } from "./GovernancePage";
import { ValidatorProfile } from "./ValidatorProfile";
import { ValidatorDashboard, type ValidatorSection } from "./ValidatorDashboard";
import { ownValidator } from "./validator";
import { defaultNetwork, errorText, changedIdentity, isNetworkChanged, isNodeFailure, type NetworkSetting } from "./network";
import { lockAll, subscribeLocks } from "./keys";
import { lockSettled, PqError, pqErrorText, updateLocalWallet } from "./pqKeys";
import { listOrphanKeystores, removeKeystore, removeProfileKeystores } from "./keystores";
import { usePhraseOffer } from "./phraseOffer";
import { ProfileChooser, Onboarding, type RemoveProfileAuth } from "./ProfileScreens";
import { CreateWalletFlow, DuplicateWalletError } from "./CreateWallet";
import { EmptyWalletCard, SigningWalletPrompt, activityCopy, assetsCopy, overviewCopy, receiveCopy } from "./NoWallet";
import { ConnectionDetails, ConnectionRow, ConnectionStatesGuide } from "./ConnectionStatus";
import { HeadingNetworkButton, NetworkOptions, networkLabel as labelFor } from "./NetworkMenu";
import { NetworkFlow } from "./NetworkFlow";
import { networkNoun, notLiveNote } from "./networkText";
import { APP_VERSION } from "./appVersion";
import { canOpenPages } from "./openPage";
import { checkForUpdate, openDownloadsReporting, openReleaseAssetReporting, primaryInstaller, type UpdateStatus, type VerifiedRelease } from "./updateCheck";
import { ConnectionNotes } from "./NetworkPicker";
import { accountDetails, canVote, heartwoodOf } from "./heartwoodNetwork";
import type { PickedNetwork, SelectableNetwork } from "./networks";
import { WalletScopePicker, scopedWalletId, type WalletScope } from "./WalletScopePicker";
import { createConnection } from "./connection";
import { askedOnLock, subscribeOnLock, useOnLock } from "./onLock";
import { clearSendForm } from "./sendForm";
import { PqSendFlow } from "./PqSendFlow";
import { AccountPage } from "./AccountPage";
import { BurnPage } from "./BurnPage";
import { VotePage } from "./VotePage";
import { NamesPage } from "./NamesPage";
import { AssetPage } from "./AssetPage";
import { walletOperations } from "./walletOperations";
import { forgetReminders } from "./transactionReminders";
import { forgetUnresolved } from "./shared/wallet-ops/transferSession";
import { WalletActionFlow } from "./WalletFlows";
import { RecipientSession } from "./recipientNames";
import type { WalletAction, WalletChange, SetupStep } from "./WalletFlows";
import { ShowPhraseFlow } from "./ShowPhraseFlow";
import { LocalDataRecovery, OrphanKeystores } from "./LocalDataRecovery";
import { firstAddressOf, indexOf } from "./accounts";
import { EditableIcon, WalletIcon, type SaveIcon } from "./WalletIcon";
import { KIND_LABEL, SettingsWallets, type SettingsWalletsProps } from "./SettingsWallets";
import { NotificationsPage } from "./NotificationsPage";
import { TrackWalletFlow } from "./TrackWalletFlow";
import { Contacts } from "./ContactIndex";
import { ClearSettingsFlow, type SettingReset } from "./ClearSettingsFlow";
import { deleteWallets, listsNoWallet, stillListed, type DeletionOutcome } from "./walletDeletion";
import { DeleteAllWalletsFlow, DeleteWalletFlow, sameWalletChoices } from "./DeleteWalletFlows";
import { DESCRIPTION_DELAY_MS, keyboardFocused } from "./DescribedButton";
import { useDismiss } from "./useDismiss";
import { Flow } from "./Flow";
import { BackButton, LockNowButton, ReportFlowReturn, type FlowReturn } from "./HeaderNavigation";
import { afterPaint } from "./afterPaint";

import { nativeTicker } from "./shared/wallet-ops/ticker";
import "./settings-page.css";
type Profile = WalletReference;
type WalletView = {
  theme: "light" | "dark"; profileName: string; avatarId: string | null; backgroundId: string; backgroundMotion: boolean; network: NetworkSetting;
  currency: "USD" | "EUR"; hideName: boolean; hideBalances: boolean; selectedWalletId: string | null;
  profiles: WalletReference[]; contacts: Contact[];
};
function viewFor(profile: UserProfile | null, theme: ProfileIndex["theme"]): WalletView {
  return profile ? { theme, profileName: profile.name, avatarId: profile.avatarId ?? null, backgroundId: profile.backgroundId ?? "roots", backgroundMotion: profile.backgroundMotion ?? false, network: profile.network, currency: profile.currency,
    hideName: profile.hideName ?? false, hideBalances: profile.hideBalances, selectedWalletId: profile.selectedWalletId, profiles: profile.wallets, contacts: profile.contacts }
    : { theme, profileName: "", avatarId: null, backgroundId: "roots", backgroundMotion: false, network: defaultNetwork, currency: "USD", hideName: false, hideBalances: false,
      selectedWalletId: null, profiles: [], contacts: [] };
}

function summaryFromProfile(profile: UserProfile): ProfileSummary {
  return {
    id: profile.id,
    name: profile.name,
    ...(profile.hideName ? { hideName: true } : {}),
    avatarId: profile.avatarId ?? null,
    backgroundId: profile.backgroundId ?? "roots",
    backgroundMotion: profile.backgroundMotion === true,
    createdAt: profile.createdAt,
    networkLabel: networkDisplayLabel(profile.network),
    requiresMigration: false,
  };
}

/** A flow opened from a wallet's row in Settings, for that row's own wallet. */
type RowFlow = { kind: "renameWallet" | "deleteWallet" | "showPhrase"; wallet: WalletReference };

type Page = "profile" | "walletDetail" | "overview" | "wallets" | "assets" | "activity" | "send" | "burn" | "locks" | "swap" | "keys" | "names" | "receive" | "contacts" | "governance" | "vote" | "settings" | "connection" | "notifications" | "validatorProfile" | "validatorDashboard";

// History holds only destinations in this unlocked profile. Returning to a
// wallet page requires the exact wallet that was open when the user left it.
type Visit = { page: Page; walletId: string | null; tab: WalletTab };
const HISTORY_LIMIT = 100;
const WALLET_LIMIT_NOTICE = `This profile already has ${MAX_PROFILE_WALLETS} wallets.`;
const CONTACT_LIMIT_NOTICE = `This profile already has ${MAX_PROFILE_CONTACTS.toLocaleString("en-US")} contacts. Remove a contact before adding another.`;

/** Why the inactivity lock ended a wallet creation, after `minutes` without input. */
function creationStopped(minutes: LockMinutes): string {
  return `Profile locked after ${LOCK_PERIOD_WORDS[minutes]} without input. Wallet creation stopped and its recovery phrase was discarded.`;
}
/** The toast of the inactivity lock. An alert's toast does not replace it while it shows. */
const LOCK_NOTICE = "Profile locked after inactivity";

// Every operation starts inside the wallet whose account it uses.
const walletPages = new Set<Page>([
  "walletDetail", "assets", "activity", "send", "receive", "burn", "locks", "swap", "keys", "names",
  "vote", "validatorProfile", "validatorDashboard"
]);
type NavItem = { label: string; icon: LucideIcon; page?: Page; description?: string };
const navSections: { label: string; items: NavItem[] }[] = [
  { label: "Wallet", items: [
    { page: "overview", label: "Overview", icon: LayoutDashboard },
    { page: "wallets", label: "Wallets", icon: Wallet2 },
    { page: "contacts", label: "Contacts", icon: Users }
  ] },
  { label: "Governance", items: [
    { page: "governance", label: "Validators", icon: Server }
  ] },
  { label: "Network", items: [
    { label: "Peers", icon: NetworkIcon, description: "Peer management is not available yet." }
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
  overview: { title: "Overview", sub: "Portfolio balances and network status." },
  walletDetail: { title: "Wallets", sub: "" },
  wallets: { title: "Wallets", sub: "View your wallets and saved address references." },
  assets: { title: "Assets", sub: "See what you hold and manage the assets you’ve created." },
  activity: { title: "Activity", sub: "Follow your transfers, votes and other transactions. Open a row to see the details." },
  send: { title: "Send", sub: "Choose a recipient and check the details before you sign." },
  burn: { title: "Burn", sub: "Permanently remove coins from your wallet." },
  locks: { title: "Locks", sub: "Set the conditions for someone to collect a payment." },
  swap: { title: "Swap", sub: "Make an offer or see what someone wants to trade with you." },
  keys: { title: "Account keys", sub: "Decide who can move funds from this wallet." },
  names: { title: "Names", sub: "" },
  receive: { title: "Receive", sub: "Share this wallet’s address with the person sending you funds." },
  contacts: { title: "Contacts", sub: "Familiar names for the people you transact with." },
  governance: { title: "Validators", sub: "Follow the validators on the network." },
  vote: { title: "Vote", sub: "Choose who to support. Your vote splits as evenly as possible." },
  profile: { title: "Profile", sub: "Your name and appearance on this device." },
  settings: { title: "Settings", sub: "Preferences, privacy, security, local data, and wallets." },
  connection: { title: "Connection", sub: "How this wallet reaches the IceRoot network." },
  notifications: { title: "Notifications", sub: "Alerts for transfers of your wallets and the wallets you track." },
  validatorProfile: { title: "Validator profile", sub: "See where this wallet stands and what it takes to sign blocks." },
  validatorDashboard: { title: "Validator", sub: "Follow the blocks you sign, the rewards you earn and the people voting for you." }
};

function uid(): string { return crypto.randomUUID(); }
const flowKeptNow = () => askedOnLock("keep");

type AppAction =
  | WalletAction
  | LocalDataAction
  | { kind: "appearance" }
  | { kind: "network"; choice?: SelectableNetwork }
  | { kind: "showPhrase"; wallet: WalletReference }
  | { kind: "track" }
  | { kind: "changePassword" }
  | { kind: "exportData" };

export default function App() {
  const [profileIndex, setProfileIndex] = useState<ProfileIndex>(emptyProfileIndex);
  const [unlocked, setUnlocked] = useState<UnlockedProfileData | null>(null);
  const [lockedProfileId, setLockedProfileId] = useState<string | null>(null);
  const [lockNotice, setLockNotice] = useState("");
  const [passwordResult, setPasswordResult] = useState<{ id: string; epoch: number; message: string } | null>(null);
  const [resumePage, setResumePage] = useState<Page>("overview");
  const [migratingProfileId, setMigratingProfileId] = useState<string | null>(null);
  const [creatingProfile, setCreatingProfile] = useState(false);
  // Create/Import wallet flow rendered inside an already-unlocked profile (never clears `unlocked`).
  const [walletSetup, setWalletSetup] = useState<{ mode: "create" | "import" } | null>(null);
  const [ready, setReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [settingsPending, setSettingsPending] = useState(false);
  const [orphanCount, setOrphanCount] = useState(0);
  const [showOrphans, setShowOrphans] = useState(false);
  const [persisting, setPersisting] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [requestedPage, setPage] = useState<Page>("overview");
  const [backStack, setBackStack] = useState<Visit[]>([]);
  const [walletTab, setWalletTab] = useState<WalletTab>("activity");
  const [assetTarget, setAssetTarget] = useState<{ scope: string; id: string } | null>(null);
  const [flowReturn, setFlowReturn] = useState<FlowReturn | null>(null);
  const [openedWallet, setOpenedWallet] = useState<{ profileId: string; walletId: string } | null>(null);
  const [readData, setData] = useState<WalletData | null>(null);
  const [net, setNet] = useState<Network | null>(null);
  const [networkError, setNetworkError] = useState("");
  const [identityChange, setIdentityChange] = useState<{ pinned: string; served: string } | null>(null);
  const [confirmingIdentity, setConfirmingIdentity] = useState(false);
  const [pinNote, setPinNote] = useState("");
  const [pinning, setPinning] = useState(false);
  const [recovery, setRecovery] = useState<"node" | "other" | null>(null);
  const [identityPending, setIdentityPending] = useState(false);
  const flowKept = useSyncExternalStore(subscribeOnLock, flowKeptNow);
  const lastCheckedNet = useRef<{ net: Network; scope: string } | null>(null);
  const keptBefore = useRef(false);
  const [voteWarnings] = useState<readonly VoteWarning[]>([]);
  const [retry, setRetry] = useState(0);
  const activeProfile = unlocked?.profile ?? null;
  const activeProfileId = activeProfile?.id ?? null;
  const walletRefs = activeProfile?.wallets;
  const accounts = JSON.stringify(walletRefs?.map(({ id, address }) => [id, address]));
  // An in-flight read may still hold the labels from before a local edit.
  const data = useMemo<WalletData | null>(() => {
    if (!readData || !walletRefs) return null;
    const current = new Map(walletRefs.map(ref => [ref.id, ref]));
    function withCurrentLabel<T extends { ref: { id: string; address: string } }>(row: T) {
      const ref = current.get(row.ref.id);
      return ref?.address === row.ref.address ? [{ ...row, ref }] : [];
    }
    return { ...readData, wallets: readData.wallets.flatMap(withCurrentLabel), unreadable: readData.unreadable.flatMap(withCurrentLabel) };
  }, [readData, walletRefs]);
  const networkKey = activeProfile ? `${activeProfile.network.kind}|${activeProfile.network.relay}|${activeProfile.network.indexer ?? ""}` : "";
  const [backgroundPreview, setBackgroundPreview] = useState<{ backgroundId: string; backgroundMotion: boolean } | null>(null);
  const [action, setAction] = useState<AppAction | null>(null);
  const rowFlow = useRef<{ action: RowFlow; walletId: string } | null>(null);
  const [rowFocus, setRowFocus] = useState<string | null>(null);
  const lastAction = useRef(action);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const [navList, setNavList] = useState<HTMLElement | null>(null);
  const contentArea = useRef<HTMLElement>(null);
  const [localDataFocus, setLocalDataFocus] = useState(false);
  const [toast, setToast] = useState<string | { readonly alerts: readonly ShownAlert[]; readonly hidden: boolean }>("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [compactWindow, setCompactWindow] = useState(() => window.matchMedia("(max-width: 800px)").matches);
  const [walletMenu, setWalletMenu] = useState(false);
  const profileMenuButton = useRef<HTMLButtonElement>(null);
  const profileMenu = useRef<HTMLDivElement>(null);
  const dismissProfileMenu = useCallback(() => setWalletMenu(false), []);
  useDismiss(walletMenu, dismissProfileMenu, profileMenuButton, profileMenu);
  const [networkMenu, setNetworkMenu] = useState(false);
  const networkButton = useRef<HTMLButtonElement>(null);
  const networkOptions = useRef<HTMLDivElement>(null);
  const dismissNetworkMenu = useCallback(() => setNetworkMenu(false), []);
  useDismiss(networkMenu, dismissNetworkMenu, networkButton, networkOptions, networkButton);
  const [sidebarLabels, setSidebarLabels] = useState(() => readPreference("sidebarLabels"));
  const [devMode, setDevMode] = useState(() => readPreference("devMode"));
  const [lockMinutes, setLockMinutes] = useState(readLockMinutes);
  const [systemLock, setSystemLock] = useState(readSystemLock);
  const [systemLockError, setSystemLockError] = useState(false);
  const systemChange = useRef(0);
  const [setupNotice, setSetupNotice] = useState("");
  const openingProfile = useRef<"upgrade" | "setup" | null>(null);
  openingProfile.current = migratingProfileId ? "upgrade" : creatingProfile ? "setup" : null;
  const [promptEpoch, setPromptEpoch] = useState(0);
  const lockAfterDeletion = useRef(false);
  const [calendar, setCalendar] = useState<CalendarMode>(readCalendarMode);
  const lockMinutesNow = useRef(lockMinutes);
  lockMinutesNow.current = lockMinutes;
  const inactivityLock = useRef<InactivityLock | null>(null);
  const [navHint, setNavHint] = useState<{ label: string; top: number; left: number } | null>(null);
  const [creationNotice, setCreationNotice] = useState("");
  const [updateAvailable, setUpdateAvailable] = useState<VerifiedRelease | null>(null);
  const [downloadsFailure, setDownloadsFailure] = useState("");
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const navHintTarget = useRef<HTMLElement | null>(null);
  const latestUnlocked = useRef<UnlockedProfileData | null>(unlocked);
  latestUnlocked.current = unlocked;
  // A default wallet is not permission to use it. Losing the open wallet (e.g.
  // on deletion) returns to the list instead of falling through to the next one.
  const hasOpenWallet = openedWallet !== null && activeProfile?.id === openedWallet.profileId
    && activeProfile.selectedWalletId === openedWallet.walletId
    && activeProfile.wallets.some(wallet => wallet.id === openedWallet.walletId);
  const page = walletPages.has(requestedPage) && !hasOpenWallet ? "wallets" : requestedPage;
  const inWallet = walletPages.has(page);
  const currentWalletId = inWallet && openedWallet ? openedWallet.walletId : null;
  useEffect(() => { setBackStack([]); setWalletTab("activity"); }, [activeProfileId, networkKey]);
  const pageNow = useRef<Page>(page);
  pageNow.current = page;
  // Counts the times the open profile session ended or began (lock, switch, reset, unlock, create): a save that
  // finishes after the count moved on belongs to a session that is gone and must not bring its profile back.
  const sessionEpoch = useRef(0);
  // Bind callbacks to this opening of the profile, even if they reach the queue after a lock.
  const profileEpoch = sessionEpoch.current;
  const currentSession = useCallback(() => {
    const current = latestUnlocked.current;
    return sessionEpoch.current === profileEpoch && current?.profile.id === activeProfileId ? current : null;
  }, [profileEpoch, activeProfileId]);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const lastPersistedProfile = useRef<UserProfile | null>(null);
  const persistingCount = useRef(0);
  const loadSucceeded = useRef(false);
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
    const clearHint = () => setNavHint(null);
    window.addEventListener("resize", clearHint);
    return () => window.removeEventListener("resize", clearHint);
  }, []);
  useEffect(() => {
    if (!ready || loadFailed || activeProfileId || lockedProfileId || migratingProfileId) return;
    let cancelled = false;
    listOrphanKeystores().then(list => { if (!cancelled) setOrphanCount(list.length); }, () => {});
    return () => { cancelled = true; };
  }, [ready, loadFailed, activeProfileId, lockedProfileId, migratingProfileId, showOrphans]);
  useEffect(() => {
    if (!canOpenPages()) return;
    let cancelled = false;
    void checkForUpdate().then(result => {
      if (!cancelled && result.state === "available") setUpdateAvailable(result.verified);
    });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    loadProfileIndex().then(saved => { loadSucceeded.current = true; setProfileIndex(saved); }).catch(error => {
      if (resetNeedsRecovery(error)) {
        if (error.code === "ResetCleanupPending") clearSettings("reset");
        setResetError(error.message);
      } else setStorageError(`Could not load local wallet data: ${String(error)}`);
      setLoadFailed(true);
    }).finally(() => setReady(true));
  }, []);

  // Auto-save profile edits made through `updateState` (privacy mode, rename, selected wallet, motion).
  useEffect(() => {
    if (!ready || !loadSucceeded.current || loadFailed || !unlocked) return;
    if (unlocked.profile === lastPersistedProfile.current) return;
    saveQueue.current = saveQueue.current.catch(() => {}).then(async () => {
      const current = currentSession();
      if (!current || current.profile === lastPersistedProfile.current) return;
      const saved = await saveUnlockedProfile(current.profile);
      if (!currentSession()) return;
      lastPersistedProfile.current = saved.profile;
      setProfileIndex(idx => ({
        ...idx,
        profiles: idx.profiles.map(entry => entry.id === saved.profile.id ? summaryFromProfile(saved.profile) : entry),
      }));
    }).catch(error => {
      if (currentSession()) setStorageError(`Could not save local wallet data: ${pqErrorText(error, String(error))}`);
    });
  }, [unlocked, ready, loadFailed, currentSession]);

  useEffect(() => {
    if (!toast) return;
    const timeout = setTimeout(() => setToast(""), 3600);
    return () => clearTimeout(timeout);
  }, [toast]);

  // Only mask the rendered view. Edits always start from the underlying, unmasked profile.
  const view = viewFor(activeProfile, profileIndex.theme);
  const state = view.hideName ? { ...view, profileName: "Hidden profile" } : view;
  const selected = state.profiles.find(profile => profile.id === state.selectedWalletId) ?? state.profiles[0] ?? null;
  const signingWallets = state.profiles.filter(profile => profile.kind === "phrase");
  const walletLimit = state.profiles.length >= MAX_PROFILE_WALLETS;
  const contactLimit = state.contacts.length >= MAX_PROFILE_CONTACTS;
  // The Validator page is for a wallet whose account is a registered validator; the data of the connected network says so, with no read of its own.
  const selectedView = data?.wallets.find(wallet => wallet.ref.id === selected?.id);
  const isValidator = data !== null && selectedView !== undefined && ownValidator(selectedView.info, data.validators) !== undefined;
  // A refresh can remove a validator from the directory while its dashboard is open.
  useEffect(() => {
    if (page === "validatorDashboard" && data !== null && !data.directoryUnavailable && !isValidator) setPage("validatorProfile");
  }, [page, data, isValidator]);
  const { more: navMore, onScroll: readNavMore } = useNavMore(navList, [devMode, sidebarLabels, compactWindow, sidebarOpen]);
  // The page opens at its top, and the sidebar scrolls the open page's item into view.
  useEffect(() => { if (contentArea.current) contentArea.current.scrollTop = 0; }, [page]);
  useEffect(() => {
    const item = navList?.querySelector<HTMLElement>(".nav-link.active");
    if (navList && item) scrollItemIntoNav(navList, item);
  }, [navList, page, devMode, sidebarLabels, compactWindow, sidebarOpen]);
  const deletionOffer = usePhraseOffer(activeProfile?.id ?? "", action?.kind === "deleteWallet" ? [action.wallet] : []);
  const checkedNet = identityPending ? null : net;
  const flowScope = JSON.stringify([activeProfile?.id, selected?.id, selected?.address,
    activeProfile?.network.chainId, activeProfile?.network.nethash]);
  const walletViewKey = JSON.stringify([profileEpoch, flowScope, state.network.kind, state.network.relay, state.network.indexer]);
  // Keep only the selected section while the dashboard has to unmount for a network check.
  const [dashboardTab, setDashboardTab] = useState<{ scope: string; section: ValidatorSection } | null>(null);
  useEffect(() => {
    if (page !== "validatorDashboard" || dashboardTab?.scope !== walletViewKey || identityChange) setDashboardTab(null);
  }, [page, walletViewKey, dashboardTab, identityChange]);
  // An Activity link applies only to this visit, on the wallet and network that opened it.
  useEffect(() => {
    if (assetTarget && (page !== "assets" || assetTarget.scope !== walletViewKey)) setAssetTarget(null);
  }, [assetTarget, page, walletViewKey]);
  const openAuthority = selected?.kind === "phrase" ? (id: string) => {
    if (deletingNow.current || !currentSession()) return;
    setAssetTarget({ scope: walletViewKey, id });
    navigate("assets");
  } : undefined;
  if (checkedNet) lastCheckedNet.current = { net: checkedNet, scope: flowScope };
  const checkPassed = identityPending && net !== null && identityChecked(net);
  const keep = flowKept || (keptBefore.current && checkPassed);
  keptBefore.current = keep;
  const keptNet = keep && lastCheckedNet.current?.scope === flowScope && lastCheckedNet.current.net === net ? net : null;
  const flowNet = checkedNet ?? keptNet;
  const operationNet = flowNet;
  const operationSetting = activeProfile?.network;
  const operationProfile = activeProfile?.id;
  // A refusal can outlive the page, but never the opening of the profile or a change of network.
  const refusalScope = useMemo(() => Symbol(), [currentSession, networkKey, operationSetting?.chainId, operationSetting?.nethash, identityChange]);
  const visibleScope = useRef<symbol | null>(null);
  const [lateRefusal, setLateRefusal] = useState<{ scope: symbol; detail: string } | null>(null);
  useLayoutEffect(() => {
    visibleScope.current = identityChange ? null : refusalScope;
    setLateRefusal(null);
    return () => { visibleScope.current = null; };
  }, [refusalScope, identityChange]);
  const showLateRefusal = useCallback((detail: string) => {
    const session = currentSession();
    if (!session || visibleScope.current !== refusalScope) return;
    setLateRefusal({ scope: refusalScope, detail: session.profile.hideBalances ? "" : detail });
  }, [currentSession, refusalScope]);
  // The wallets of this profile, read when an operation asks (another wallet's key can be a second key or a member).
  const peerWallets = useRef<readonly WalletReference[]>([]);
  peerWallets.current = state.profiles;
  const operations = useMemo(() => operationNet && operationSetting && operationProfile && selected
    ? walletOperations(operationNet, operationSetting, operationProfile, selected, () => peerWallets.current, showLateRefusal) : null,
  [operationNet, operationSetting, operationProfile, selected, showLateRefusal]);
  const [connectionStore] = useState(() => createConnection());
  const connection = useSyncExternalStore(connectionStore.subscribe, connectionStore.getSnapshot);
  const chainName = net ? heartwoodOf(net)?.config.name ?? null : null;
  /** What the network's coin is shown as: "tROOT" on the test network (decided by its chain id), "ROOT" elsewhere. */
  const ticker = nativeTicker(net, state.network);
  const networkLabel = labelFor(activeProfile?.network ?? null, chainName);

  async function flushPendingSaves() {
    await saveQueue.current.catch(() => {});
  }
  function requireProfileSession() {
    const current = currentSession();
    if (!current) throw new Error(latestUnlocked.current ? "The profile changed." : "This profile is locked.");
    return current;
  }

  /** Apply to the latest version in this session only, after earlier saves settle. */
  async function persistProfile(updater: (latest: UserProfile) => UserProfile): Promise<boolean> {
    requireProfileSession();
    persistingCount.current += 1;
    setPersisting(true);
    let applied = false;
    try {
      const saving = saveQueue.current.catch(() => {}).then(async () => {
        const current = requireProfileSession();
        const nextProfile = updater(current.profile);
        if (nextProfile.id !== current.profile.id) throw new Error("The profile changed.");
        const saved = await saveUnlockedProfile(nextProfile);
        if (!currentSession()) {
          // Keep a committed change in the locked chooser, never in a newer session.
          if (latestUnlocked.current) return;
          setProfileIndex(idx => ({
            ...idx,
            profiles: idx.profiles.map(entry => entry.id === saved.profile.id ? summaryFromProfile(saved.profile) : entry),
          }));
          return;
        }
        applied = true;
        lastPersistedProfile.current = saved.profile;
        latestUnlocked.current = saved;
        setUnlocked(saved);
        setProfileIndex(idx => ({
          ...idx,
          profiles: idx.profiles.map(entry => entry.id === saved.profile.id ? summaryFromProfile(saved.profile) : entry),
        }));
        setStorageError(null);
      });
      saveQueue.current = saving;
      await saving;
      return applied;
    } finally {
      persistingCount.current -= 1;
      if (persistingCount.current === 0) setPersisting(false);
    }
  }

  async function switchNetwork(picked: PickedNetwork) {
    const current = state.network;
    const same = (current.kind as string) === picked.kind && current.relay === picked.relay && current.indexer === picked.indexer;
    const stalePin = identityChange !== null || (networkError !== "" && (current.nethash !== undefined || current.chainId !== undefined));
    if (!same || stalePin) {
      if (!activeProfileId || persisting || deletingNow.current || !loadSucceeded.current || loadFailed) throw new Error("The network was not switched. Try again in a moment.");
      try {
        const applied = await persistProfile(latest => ({ ...latest, network: { ...picked } }));
        if (!applied) return;
      } catch (error) {
        throw new Error(isPinDeclined(error) ? `The network was not switched. This profile stays on ${networkLabel}.` : `The network was not switched: ${pqErrorText(error, String(error))}`);
      }
      if (same) setRetry(value => value + 1);
    }
    setAction(null);
    setNetworkMenu(false);
  }

  function updateState(updater: (current: WalletView) => WalletView) {
    if (persisting || deletingNow.current) return;
    if (!loadSucceeded.current || loadFailed || !activeProfile) return;
    const before = viewFor(activeProfile, profileIndex.theme);
    const next = updater(before);
    if (next.theme !== profileIndex.theme) {
      setProfileIndex(idx => ({ ...idx, theme: next.theme }));
      void saveAppTheme(next.theme).catch(error => {
        setStorageError(`Could not save theme: ${pqErrorText(error, String(error))}`);
      });
    }
    const profileChanged =
      next.profileName !== before.profileName ||
      next.avatarId !== before.avatarId ||
      next.backgroundId !== before.backgroundId ||
      next.backgroundMotion !== before.backgroundMotion ||
      next.network !== before.network ||
      next.currency !== before.currency ||
      next.hideName !== before.hideName ||
      next.hideBalances !== before.hideBalances ||
      next.selectedWalletId !== before.selectedWalletId ||
      next.profiles !== before.profiles ||
      next.contacts !== before.contacts;
    if (profileChanged) {
      setUnlocked(current => {
        if (!current || sessionEpoch.current !== profileEpoch || current.profile.id !== activeProfile.id) return current;
        const updatedProfile: UserProfile = {
          ...current.profile,
          name: next.profileName,
          avatarId: next.avatarId,
          ...(next.backgroundId !== before.backgroundId ? { backgroundId: next.backgroundId } : {}),
          ...(next.backgroundMotion !== before.backgroundMotion ? { backgroundMotion: next.backgroundMotion } : {}),
          network: next.network,
          currency: next.currency,
          hideBalances: next.hideBalances,
          selectedWalletId: next.selectedWalletId,
          wallets: next.profiles,
          contacts: next.contacts,
        };
        if (next.hideName) updatedProfile.hideName = true;
        else delete updatedProfile.hideName;
        return { ...current, profile: updatedProfile };
      });
    }
    setStorageError(null);
  }

  // Step 1: connect to the active unlocked profile's network. Note `lockAll()` locks wallet keys only,
  // keeping the profile vault unlocked across reconnects and retries.
  useEffect(() => {
    let stop = () => {};
    setNet(null); setData(null); setNetworkError(""); setIdentityChange(null); setConfirmingIdentity(false); setPinNote(""); setRecovery(null); setIdentityPending(false);
    if (activeProfile) lockAll();
    if (activeProfile) {
      const targetId = activeProfile.id;
      const targetRelay = activeProfile.network.relay;
      const targetIndexer = activeProfile.network.indexer;
      connectionStore.connecting(activeProfile.network.relay, activeProfile.network.nethash ?? null);
      stop = keepConnecting(activeProfile.network, async (nethash, chainId) => {
        await persistProfile(latest =>
          latest.id === targetId && latest.network.relay === targetRelay && latest.network.indexer === targetIndexer && latest.network.nethash === undefined
            ? { ...latest, network: { ...latest.network, nethash, ...(chainId !== undefined ? { chainId } : {}) } }
            : latest,
        );
      }, {
        onConnected: connected => {
          setNet(connected); setNetworkError(""); setRecovery(null); setIdentityPending(!identityChecked(connected));
          connectionStore.connected(connected.chain.nethash, connected.height, connected.configuration.blockTime, connected.synced ?? null);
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

  // Keep automatic reads paced while prioritizing the sender after a transaction.
  const following = useRef<{ net: Network; watch: FollowedWallets } | null>(null);
  // A vault save copies the array. Only a new session, network or account list needs a fresh read.
  useEffect(() => {
    if (!net || !walletRefs) return;
    const follow = followWallets(net, walletRefs, {
      onData: fresh => { setData(fresh); setNetworkError(""); setIdentityPending(!identityChecked(net)); connectionStore.answered(fresh.height, fresh.synced ?? null); },
      onSync: connectionStore.syncChanged,
      onError: readFailed,
    });
    following.current = { net, watch: follow };
    return () => { following.current = null; follow.stop(); };
  }, [net, currentSession, accounts]);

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

  const shownWarnings = voteWarnings.filter(warning => !warning.walletId || state.profiles.some(wallet => wallet.id === warning.walletId));

  // Step 4: lock the entire profile vault after the auto-lock period without input.
  const walletSetupNow = useRef(walletSetup);
  walletSetupNow.current = walletSetup;
  const confirmLock = () => {
    void lockSettled().catch((reason: unknown) => {
      const msg = pqErrorText(reason, "The wallet could not confirm that its keys were wiped. Close and reopen the app before signing.");
      setToast(msg);
      if (!latestUnlocked.current) setLockNotice(msg);
    });
  };
  const confirmLockNow = useRef(confirmLock);
  confirmLockNow.current = confirmLock;
  useEffect(() => {
    const lock = startInactivityLock(window, lockMs(lockMinutesNow.current), (_, reason) => {
      // A keystore deletion needs its matching metadata write. The UI is inert
      // until it finishes. Native system locks and session exit always win.
      if (reason === "idle" && deletingNow.current) {
        lockAfterDeletion.current = true;
        return;
      }
      const current = latestUnlocked.current;
      void lockProfileVault().finally(() => confirmLockNow.current());
      if (!current) {
        sessionEpoch.current += 1;
        setPromptEpoch(epoch => epoch + 1);
        setCreatingProfile(false);
        setMigratingProfileId(null);
        // Migration can have saved an encrypted vault before the last
        // wallet is updated. Re-read the chooser without opening that vault.
        if (openingProfile.current) {
          const minutes = lockMinutesNow.current;
          if (reason === "system") {
            setSetupNotice(openingProfile.current === "upgrade"
              ? "Profile upgrade closed because the device went to sleep or the screen locked. Select the profile to continue."
              : "Profile setup closed because the device went to sleep or the screen locked. Please start again.");
          } else if (reason === "idle" && minutes !== "session") {
            const period = LOCK_PERIOD_WORDS[minutes];
            setSetupNotice(openingProfile.current === "upgrade"
              ? `Profile upgrade closed after ${period} without input. Select the profile to continue.`
              : `Profile setup closed after ${period} without input. Please start again.`);
          }
          void loadProfileIndex().then(setProfileIndex, () => setStorageError("Reopen the app to reload your profiles."));
        }
        return;
      }
      const wasCreating = walletSetupNow.current !== null;
      const stoppedProfileId = current.profile.id;
      const stoppedPage = pageNow.current;
      lastPersistedProfile.current = null;
      latestUnlocked.current = null;
      sessionEpoch.current += 1;
      setUnlocked(null);
      setNet(null);
      setData(null);
      setAction(null);
      setAssetTarget(null);
      setWalletSetup(null);
      setWalletMenu(false);
      setNetworkMenu(false);
      setResumePage(stoppedPage);
      setLockedProfileId(stoppedProfileId);
      const minutes = lockMinutesNow.current;
      const notice = reason === "system" ? "Profile locked because the device went to sleep or the screen locked."
        : reason === "pagehide" ? "Profile locked."
        : wasCreating && minutes !== "session" ? creationStopped(minutes) : "Profile locked after inactivity.";
      setLockNotice(askedOnLock("keep") ? notice + " Check Activity before repeating a transaction." : notice);
      setToast(reason === "idle" ? LOCK_NOTICE : "");
    });
    inactivityLock.current = lock;
    return () => { inactivityLock.current = null; lock.stop(); };
  }, []);

  async function applySystemLock(enabled: boolean, save: boolean) {
    const change = ++systemChange.current;
    try {
      await configureSystemLock(enabled, () => inactivityLock.current?.systemLock());
      if (change !== systemChange.current) return;
      setSystemLockError(false);
      setSystemLock(enabled);
      if (save && !writeSystemLock(enabled)) setToast("Sleep and screen lock changed for this session only. This device could not save the setting.");
    } catch {
      if (change !== systemChange.current) return;
      setSystemLockError(true);
      setToast("Could not apply the sleep and screen lock setting. Use Lock now before leaving this device.");
    }
  }
  useEffect(() => { void applySystemLock(systemLock, false); }, []);

  // Step 5: alerts (alerts.ts).
  const [shownAlerts, setShownAlerts] = useState<readonly ShownAlert[]>([]);
  const [alertFailure, setAlertFailure] = useState<ReadFailure | null>(null);
  const alertReader = useRef<AlertReader | null>(null);
  useEffect(() => { setShownAlerts([]); }, [activeProfileId]);
  useEffect(() => {
    setAlertFailure(null);
    if (!net) return;
    const profileId = activeProfileId;
    const reader = createAlertReader((address, page) => historyOf(net, address, page),
      { checked: () => identityChecked(net), settled: () => identitySettled(net) }, {
        onAlerts: fresh => {
          const profile = latestUnlocked.current?.profile;
          if (!profile || profile.id !== profileId) return;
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
  const failedWallet = alertFailure && state.profiles.find(wallet => wallet.id === alertFailure.walletId);
  const alertError = alertFailure && failedWallet?.alerts ? readErrorText(alertFailure, failedWallet.name) : "";
  const listedAlerts = shownAlerts.filter(alert => state.profiles.some(wallet => wallet.id === alert.walletId));

  async function refreshData() {
    await following.current?.watch.refresh();
  }
  async function refreshSender() {
    const target = following.current;
    if (!target || target.net !== operationNet || !selected || !currentSession()) return;
    await target.watch.refresh(selected.address);
  }
  function toggleSidebarLabels() { setNavHint(null); setSidebarLabels(!sidebarLabels); writePreference("sidebarLabels", !sidebarLabels); }
  function toggleDevMode() { setDevMode(!devMode); writePreference("devMode", !devMode); }
  function chooseLockMinutes(minutes: LockPeriod) {
    lockMinutesNow.current = minutes;
    setLockMinutes(minutes);
    inactivityLock.current?.restart(lockMs(minutes));
    if (!writeLockMinutes(minutes)) setToast("Auto-lock changed for this session only: this device could not save it");
  }
  function chooseCalendar(mode: CalendarMode) {
    setCalendar(mode);
    if (!writeCalendarMode(mode)) setToast("Calendar changed for this session only: this device could not save it");
  }
  function clearSettings(mode: "settings" | "reset" | "retry" = "settings"): string[] {
    const kept = clearDeviceSettings(mode);
    if (mode !== "settings" || !kept.length) setSettingsPending(kept.length > 0);
    setNavHint(null);
    setSidebarLabels(readPreference("sidebarLabels"));
    setDevMode(readPreference("devMode"));
    setCalendar(readCalendarMode());
    void applySystemLock(readSystemLock(), false);
    const minutes = readLockMinutes();
    lockMinutesNow.current = minutes;
    setLockMinutes(minutes);
    inactivityLock.current?.restart(lockMs(minutes));
    return kept.map(setting => DEVICE_RESETS[setting].label);
  }
  function closeLocalData() { setAction(null); setLocalDataFocus(true); }
  function navigate(next: Page, walletId = currentWalletId) {
    if (deletingNow.current) return;
    // A sender change edits the same Send form. Selecting another wallet's
    // detail page, on the other hand, is a separate destination.
    if (next !== page || (next === "walletDetail" && walletId !== currentWalletId)) {
      const here = { page, walletId: currentWalletId, tab: walletTab };
      setBackStack(stack => [...stack, here].slice(-HISTORY_LIMIT));
      setWalletTab("activity");
    }
    showPage(next);
  }
  function showPage(next: Page) {
    if (!walletPages.has(next)) setOpenedWallet(null);
    rowFlow.current = null;
    setRowFocus(null);
    setNavHint(null);
    setBackgroundPreview(null);
    setAction(null);
    setPage(next);
    setSidebarOpen(false);
    setWalletMenu(false);
    setNetworkMenu(false);
  }
  function chooseWallet(id: string) {
    updateState(current => ({ ...current, selectedWalletId: id }));
  }
  function openWallet(id: string, destination: "walletDetail" | "walletVote" | "send" = "walletDetail") {
    if (persisting || deletingNow.current || !activeProfile) return;
    const wallet = activeProfile.wallets.find(wallet => wallet.id === id);
    if (!wallet || (destination === "send" && wallet.kind !== "phrase")) return;
    chooseWallet(id);
    setOpenedWallet({ profileId: activeProfile.id, walletId: id });
    navigate(destination === "walletVote" ? "walletDetail" : destination, id);
    if (destination === "walletVote") setWalletTab("governance");
  }
  function openRowFlow(next: RowFlow) {
    rowFlow.current = { action: next, walletId: next.wallet.id };
    setRowFocus(null);
    setAction(next);
  }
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
  useEffect(() => {
    if (rowFocus === null || page !== "settings" || action !== null || state.profiles.length > 0) return;
    pageHeading.current?.focus();
    setRowFocus(null);
  }, [rowFocus, page, action, state.profiles.length]);

  function openSetup(initial: SetupStep = "choose") {
    if (deletingNow.current || walletLimit) return;
    setWalletMenu(false);
    if (initial === "create" || initial === "import") { openCreateWallet(initial); return; }
    setAction({ kind: "setup", initial: net ? initial : "choose" });
  }
  function openContact(contact?: Contact) {
    if (!contact && contactLimit) return;
    if (!net) { setToast("Connect to the network first"); return; }
    setAction({ kind: "contact", contact });
  }

  async function pinNewIdentity(served: string) {
    if (pinning) return;
    if (!activeProfileId || deletingNow.current) { setRetry(value => value + 1); return; }
    setPinning(true); setPinNote("");
    try {
      const applied = await persistProfile(latest => ({ ...latest, network: { ...latest.network, nethash: served } }));
      if (applied) setRetry(value => value + 1);
    } catch (error) {
      if (!currentSession()) return;
      if (isPinDeclined(error)) setPinNote("The new network identity was not pinned. This wallet stays on the old one.");
      else setStorageError(`Could not save local wallet data: ${pqErrorText(error, String(error))}`);
    } finally { setPinning(false); }
  }

  async function applyWalletChange(change: WalletChange) {
    if (!activeProfile) return;
    if (change.kind === "reset") {
      await flushPendingSaves();
      lockAll();
      let empty: ProfileIndex;
      let cleared = false;
      try {
        empty = await resetAllProfiles({ profileId: activeProfile.id, password: change.password, confirmReset: true });
        cleared = true;
      } catch (error) {
        if (!resetNeedsRecovery(error)) throw error;
        cleared = error.code === "ResetCleanupPending";
        // The native session is locked. Never offer Start over or reuse a stale chooser.
        empty = emptyProfileIndex;
        loadSucceeded.current = false;
        setResetError(error.message);
        setLoadFailed(true);
      }
      if (cleared) {
        forgetReminders();
        forgetUnresolved();
        clearSettings("reset");
      }
      lastPersistedProfile.current = null;
      latestUnlocked.current = null;
      sessionEpoch.current += 1;
      setProfileIndex(empty);
      setUnlocked(null);
      setLockedProfileId(null);
      setLockNotice("");
      setNet(null);
      setData(null);
      setAction(null);
      setAssetTarget(null);
      setWalletSetup(null);
      setPage("overview");
      return;
    }
    if (change.kind === "addWallet" && change.wallet.address && activeProfile.wallets.some(wallet => wallet.address === change.wallet.address)) throw new Error("This address is already a wallet of this profile.");
    const changed = (next: UserProfile): UserProfile => {
      if (change.kind === "addWallet") {
        if (next.wallets.length >= MAX_PROFILE_WALLETS) throw new Error(WALLET_LIMIT_NOTICE);
        next = { ...next, wallets: [...next.wallets, change.wallet], selectedWalletId: change.keepSelection ? next.selectedWalletId : change.wallet.id };
      }
      const first = change.kind === "addWallet" ? change.wallet.firstAddress : undefined;
      const linked = change.kind === "addWallet" ? change.linked ?? [] : [];
      if (linked.length && first) next = { ...next, wallets: next.wallets.map(wallet => linked.includes(wallet.id) && wallet.kind === "phrase" && (wallet.index ?? 0) > 0
        && wallet.firstAddress === undefined && wallet.address !== first ? { ...wallet, firstAddress: first } : wallet) };
      if (change.kind === "saveContact") {
        const entry = change.contact;
        const previous = next.contacts.find(contact => contact.id === entry.id);
        if (!previous && next.contacts.length >= MAX_PROFILE_CONTACTS) throw new Error(CONTACT_LIMIT_NOTICE);
        // Recheck after queued writes, using the resolved address rather than a typed name.
        if (previous?.address !== entry.address && next.contacts.some(contact =>
          contact.id !== entry.id && contact.address.toLowerCase() === entry.address.toLowerCase())) {
          throw new Error("This address is already in Contacts.");
        }
        next = { ...next, contacts: previous
          ? next.contacts.map(contact => contact.id === entry.id ? entry : contact)
          : [...next.contacts, entry] };
      }
      if (change.kind === "renameWallet") next = { ...next, wallets: next.wallets.map(wallet => wallet.id === change.id ? { ...wallet, name: change.name } : wallet) };
      if (change.kind === "setAlerts") next = { ...next, wallets: next.wallets.map(wallet => {
        if (wallet.id !== change.id) return wallet;
        const { alerts: _previous, ...rest } = wallet;
        return change.alerts ? { ...rest, alerts: change.alerts } : rest;
      }) };
      if (change.kind === "removeContact") next = { ...next, contacts: contactsAfterRemoval(next.contacts, change.reviewed, change.id) };
      return next;
    };
    await persistProfile(changed);
  }

  function openDeletion<T extends LocalDataAction>(next: T, open: (next: T) => void = setAction) {
    if (askedOnLock("close") || askedOnLock("keep") || askedOnLock("stay")) { setToast(DELETION_REFUSED); return; }
    open(next);
  }

  async function deleteWalletsNow(walletIds: readonly string[], all = false): Promise<DeletionOutcome> {
    if (!activeProfile || deletingNow.current || askedOnLock("close") || askedOnLock("keep") || askedOnLock("stay")) throw new Error(DELETION_REFUSED);
    const profileId = activeProfile.id;
    const listing = () => {
      const current = currentSession();
      return { userProfiles: current ? [current.profile] : [] };
    };
    if (!stillListed(listing(), profileId, walletIds) || (!all && !sameWalletChoices(state.profiles, currentSession()?.profile.wallets ?? []))) {
      throw new Error("The wallet list changed since this screen opened. Nothing was deleted.");
    }
    deletingNow.current = true; setDeleting(true);
    try {
      const outcome = await deleteWallets(walletIds, {
        releaseKeys: () => lockAll(),
        removeKeystore: id => {
          requireProfileSession();
          return removeKeystore(profileId, id);
        },
        saveWithout: async id => { await persistProfile(latest => profileWithout(latest, id)); },
        removeLeftovers: all ? async () => {
          if (listsNoWallet(listing(), profileId)) await removeProfileKeystores(profileId);
        } : undefined,
      });
      const gone = new Set(outcome.deleted);
      if (gone.size && currentSession()) {
        setData(current => current && { ...current, wallets: current.wallets.filter(wallet => !gone.has(wallet.ref.id)), unreadable: current.unreadable.filter(item => !gone.has(item.ref.id)) });
      }
      return outcome;
    } finally {
      deletingNow.current = false;
      setDeleting(false);
      if (lockAfterDeletion.current) {
        lockAfterDeletion.current = false;
        if (currentSession()) await lockActiveProfile("Profile locked after inactivity.");
      }
    }
  }

  // An icon edit applies only to the latest saved entry, never to a stale copy of its address or name.
  const saveIcon = (collection: "wallets" | "contacts"): SaveIcon => async (id, value) => {
    const saved = await persistProfile(latest => {
      if (latest.id !== activeProfileId) throw new Error("The profile changed.");
      const update = <T extends WalletReference | Contact>(entries: T[]): T[] => {
        if (!entries.some(item => item.id === id)) throw new Error("The entry changed.");
        return entries.map(item => {
          if (item.id !== id) return item;
          const next = { ...item };
          if (value === undefined) delete next.icon;
          else next.icon = value;
          return next;
        });
      };
      return collection === "wallets"
        ? { ...latest, wallets: update(latest.wallets) }
        : { ...latest, contacts: update(latest.contacts) };
    });
    if (!saved) throw new Error("The profile closed.");
  };

  async function saveAppearance(avatarId: string | null, backgroundId: string | null | undefined, backgroundMotion: boolean) {
    if (!activeProfile) return;
    const saved = await persistProfile(latest => ({
      ...latest,
      ...(avatarId !== (activeProfile.avatarId ?? null) ? { avatarId } : {}),
      ...(backgroundId !== activeProfile.backgroundId ? { backgroundId } : {}),
      ...(backgroundMotion !== (activeProfile.backgroundMotion ?? false) ? { backgroundMotion } : {}),
    }));
    if (!saved) throw new Error("The profile closed.");
  }

  async function copy(value: string, label = "Copied") {
    try { await navigator.clipboard.writeText(value); setToast(label); }
    catch { setToast("Clipboard unavailable"); }
  }

  function downloadProfileMetadata(profile: UserProfile) {
    const payload = { version: 3, exportedAt: new Date().toISOString(), profile };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const releaseUrl = () => {
      try { URL.revokeObjectURL(url); } catch { /* The webview can also discard it on close. */ }
    };
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = "iceroot-wallet-metadata.json";
      link.click();
    } catch (error) {
      releaseUrl();
      throw error;
    }
    setTimeout(releaseUrl, 1000);
    setToast("Download requested. Check your downloads for the metadata file.");
  }

  async function finishOnboarding(profileName: string, network: NetworkSetting, avatarId: string, backgroundId: string, backgroundMotion: boolean, password: string) {
    if (profileIndex.profiles.length >= MAX_DEVICE_PROFILES) throw new Error(PROFILE_LIMIT_NOTICE);
    const profile: UserProfile = {
      id: uid(), name: profileName.trim(), avatarId, backgroundId, backgroundMotion, createdAt: new Date().toISOString(),
      network, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: []
    };
    const epoch = sessionEpoch.current;
    const created = await createProfileVault(profile, password);
    if (sessionEpoch.current !== epoch) {
      await lockProfileVault();
      setProfileIndex(await loadProfileIndex());
      return;
    }
    lastPersistedProfile.current = created.profile;
    latestUnlocked.current = created;
    sessionEpoch.current += 1;
    setProfileIndex(idx => ({ ...idx, profiles: [...idx.profiles, summaryFromProfile(created.profile)] }));
    setUnlocked(created);
    setCreatingProfile(false);
    setLockedProfileId(null);
    setLockNotice("");
    setStorageError(null);
    setPage("overview");
    setToast("Profile ready. Welcome to IceRoot.");
  }

  /** Check against the latest saved wallets, including any that arrived while this save waited. */
  async function finishWalletSetup(wallet: WalletReference) {
    const applied = await persistProfile(latest => {
      const matches = latest.wallets.filter(item => item.address === wallet.address);
      if (matches.length) {
        const tracked = walletSetup?.mode === "import" && matches.every(item => item.kind === "watch");
        // Only a new, unreferenced file can be discarded by the setup flow.
        throw new DuplicateWalletError(!latest.wallets.some(item => item.id === wallet.id), tracked);
      }
      if (latest.wallets.length >= MAX_PROFILE_WALLETS) throw new Error(WALLET_LIMIT_NOTICE);
      return { ...latest, wallets: [...latest.wallets, wallet], selectedWalletId: wallet.id };
    });
    // A lock that came while the save was under way left the sealed wallet saved in the profile; the locked screen stays.
    if (!applied) return;
    setWalletSetup(null);
    navigate("overview");
    setToast(walletSetup?.mode === "import" ? "Wallet imported" : "Wallet created");
  }

  function openCreateWallet(mode: "create" | "import" = "create") {
    if (!activeProfile || walletLimit) return;
    setCreationNotice("");
    setAction(null);
    setWalletSetup({ mode });
  }

  function selectedUpdate(wallet: Profile) {
    const current = currentSession();
    if (!current || !current.legacyPasswordWalletIds.includes(wallet.id)) return null;
    const account = current.profile.wallets.find(item => item.id === wallet.id);
    return account?.kind === "phrase" && !!account.address && account.address === wallet.address &&
      account.index === wallet.index && current.profile.selectedWalletId === wallet.id ? current : null;
  }

  function finishUpdate(wallet: Profile) {
    const current = selectedUpdate(wallet);
    if (!current) return;
    const next = { ...current, legacyPasswordWalletIds: current.legacyPasswordWalletIds.filter(id => id !== wallet.id) };
    latestUnlocked.current = next;
    setUnlocked(next);
  }

  async function updateProfilePassword(oldPassword: string, newPassword: string) {
    const current = currentSession();
    if (!current) throw new Error("Your profile password did not change.");
    const id = current.profile.id;
    const notifyLock = (message: string) => {
      // Only the lock immediately following this session can receive its result.
      if (latestUnlocked.current || sessionEpoch.current !== profileEpoch + 1) return;
      setPasswordResult({ id, epoch: profileEpoch + 1, message });
    };
    try {
      await changeProfilePassword(id, oldPassword, newPassword);
      notifyLock("Your profile password changed. Use the new password.");
    } catch (reason) {
      // A locked vault refuses the change before writing any files.
      const declined = reason instanceof PqError && ["WrongPassword", "InvalidPassword", "TooManyAttempts", "VaultLocked"].includes(reason.code);
      notifyLock(declined ? "Your profile password did not change." : "The password change could not be confirmed.");
      throw reason;
    }
  }

  async function lockActiveProfile(notice = "Profile locked.") {
    if (deletingNow.current) return;
    const currentId = latestUnlocked.current?.profile.id ?? null;
    const currentPage = pageNow.current;
    await flushPendingSaves();
    await lockProfileVault();
    confirmLock();
    lastPersistedProfile.current = null;
    latestUnlocked.current = null;
    sessionEpoch.current += 1;
    setUnlocked(null);
    setNet(null);
    setData(null);
    setAction(null);
    setWalletSetup(null);
    setWalletMenu(false);
    setNetworkMenu(false);
    if (currentId) {
      setResumePage(currentPage);
      setLockedProfileId(currentId);
      setLockNotice(notice);
    }
  }

  async function switchProfile() {
    if (deletingNow.current) return;
    setCreationNotice("");
    await flushPendingSaves();
    await lockProfileVault();
    confirmLock();
    lastPersistedProfile.current = null;
    latestUnlocked.current = null;
    sessionEpoch.current += 1;
    setUnlocked(null);
    setLockedProfileId(null);
    setLockNotice("");
    setMigratingProfileId(null);
    setNet(null);
    setData(null);
    setAction(null);
    setWalletSetup(null);
    setWalletMenu(false);
    setNetworkMenu(false);
    setResumePage("overview");
    setPage("overview");
  }

  async function handleUnlockProfile(profileId: string, password: string) {
    const epoch = sessionEpoch.current;
    const opened = await unlockProfileVault(profileId, password);
    if (sessionEpoch.current !== epoch) {
      await lockProfileVault();
      return;
    }
    lastPersistedProfile.current = opened.profile;
    latestUnlocked.current = opened;
    sessionEpoch.current += 1;
    setUnlocked(opened);
    setLockedProfileId(null);
    setLockNotice("");
    setPage(resumePage);
    setResumePage("overview");
    setStorageError(null);
  }

  function handleSelectProfile(summary: ProfileSummary) {
    setStorageError(null);
    if (summary.requiresMigration) {
      setMigratingProfileId(summary.id);
      return;
    }
    setResumePage("overview");
    setLockedProfileId(summary.id);
    setLockNotice("");
  }

  function handleMigrationComplete(opened: UnlockedProfileData) {
    lastPersistedProfile.current = opened.profile;
    latestUnlocked.current = opened;
    sessionEpoch.current += 1;
    setProfileIndex(idx => ({
      ...idx,
      profiles: idx.profiles.map(entry => entry.id === opened.profile.id ? summaryFromProfile(opened.profile) : entry),
    }));
    setMigratingProfileId(null);
    setLockedProfileId(null);
    setLockNotice("");
    setUnlocked(opened);
    setPage("overview");
    setToast("Profile upgraded");
  }

  const settingsWarning = settingsPending && <p className="onboarding-error" role="alert">
    Wallet data was cleared, but some device settings could not be reset. Please try again.{" "}
    <button type="button" className="text-link" onClick={() => clearSettings("retry")}>Retry</button>
  </p>;
  if (resetError) return <div className="load-failure" data-theme={profileIndex.theme}><Brand />
    <div className="load-failure-card">
      <p role="alert">{resetError}</p>
      {settingsWarning}
      <button className="button button-primary" onClick={() => window.location.reload()}>Try again</button>
    </div>
  </div>;
  if (loadFailed) return <LocalDataRecovery theme={profileIndex.theme} error={storageError} />;
  if (!ready) return <div className="boot-screen" data-theme={profileIndex.theme}><Brand /><div className="loading-state"><div className="spinner" />Opening your wallet…</div></div>;

  // Create/Import wallet inside an already-unlocked profile (keeps vault & network alive!).
  if (activeProfile && walletSetup) {
    return <CreateWalletFlow
      theme={state.theme}
      backgroundId={activeProfile.backgroundId}
      backgroundMotion={activeProfile.backgroundMotion}
      profileId={activeProfile.id}
      existingNames={activeProfile.wallets.map(wallet => wallet.name)}
      mode={walletSetup.mode}
      onFinish={finishWalletSetup}
      onExit={() => setWalletSetup(null)}
      onLock={() => { void lockActiveProfile(); }}
    />;
  }

  // Legacy v2 -> v3 migration flow.
  const migratingSummary = migratingProfileId ? profileIndex.profiles.find(p => p.id === migratingProfileId) ?? null : null;
  if (!activeProfile && migratingSummary) {
    return <MigrateProfileFlow
      key={migratingSummary.id}
      theme={profileIndex.theme}
      profile={migratingSummary}
      onComplete={handleMigrationComplete}
      onCancel={() => setMigratingProfileId(null)}
    />;
  }

  // Locked profile unlock screen.
  const lockedSummary = lockedProfileId ? profileIndex.profiles.find(p => p.id === lockedProfileId) ?? null : null;
  if (!activeProfile && lockedSummary) {
    const passwordNotice = passwordResult?.id === lockedSummary.id && passwordResult.epoch === sessionEpoch.current
      ? passwordResult.message : "";
    return <ProfileUnlockScreen
      key={promptEpoch}
      theme={profileIndex.theme}
      profile={lockedSummary}
      notice={[lockNotice, passwordNotice].filter(Boolean).join(" ") || undefined}
      onUnlock={password => handleUnlockProfile(lockedSummary.id, password)}
      onSwitchProfile={() => {
        sessionEpoch.current += 1;
        setPasswordResult(null);
        setLockedProfileId(null); setLockNotice(""); setResumePage("overview");
      }}
    />;
  }

  if (!activeProfile && showOrphans) return <OrphanKeystores theme={profileIndex.theme} onClose={() => setShowOrphans(false)} />;
  if (!activeProfile) return creatingProfile && profileIndex.profiles.length < MAX_DEVICE_PROFILES
    ? <Onboarding devMode={devMode} onToggleDevMode={toggleDevMode} theme={profileIndex.theme} onFinish={finishOnboarding} onBack={() => setCreatingProfile(false)} />
    : <ProfileChooser
      key={promptEpoch}
      theme={profileIndex.theme}
      profiles={profileIndex.profiles}
      banner={settingsWarning}
      error={storageError}
      setupNotice={setupNotice ? { text: setupNotice, dismiss: () => setSetupNotice("") } : undefined}
      onSelect={handleSelectProfile}
      onCreate={() => setCreatingProfile(true)}
      onOrphans={orphanCount > 0 ? () => setShowOrphans(true) : undefined}
      onRename={async (id, name, password) => {
        const next = await renameLockedProfile(id, name, password);
        setProfileIndex(next);
      }}
      onRemove={async (id, auth: RemoveProfileAuth) => {
        const next = await removeProfileVault(id, auth);
        forgetReminders(id);
        setProfileIndex(next);
      }}
    />;

  // The network view may omit unreadable entries. Use the order of the entire profile.
  const walletLabels = localDisplayNames(state.profiles, "Wallet");
  const pageProps = <T extends WalletData | null>(pageNet: Network, pageData: T) => ({
    walletLabels,
    net: pageNet,
    data: pageData,
    selectedWalletId: selected?.id ?? "",
    fixedWallet: inWallet,
    onSelectWallet: openWallet,
    retryDirectory: refreshData,
    hideBalances: state.hideBalances,
    heldIds: new Set(signingWallets.map(profile => profile.id)),
    calendar,
  });
  const walletProps = checkedNet && data ? pageProps(checkedNet, data) : null;
  // Keep the existing operation mounted, without bringing back balances or validator data.
  const retained = !walletProps && flowKept ? keptNet : null;
  const validatorProps = walletProps ?? (retained ? pageProps(retained, null) : null);
  const operationProps = operations && selected ? {
    operations, walletName: selected.name, canSign: selected.kind === "phrase", height: data?.height, privateMode: state.hideBalances,
    onChanged: refreshSender, onActivity: () => navigate("activity"),
  } : null;
  const withoutWallets = state.profiles.length === 0;
  const renderSigningPrompt = (actionLabel: string) => (
    <SigningWalletPrompt
      actionLabel={actionLabel}
      trackedWalletName={selected?.kind === "watch" ? selected.name : undefined}
      signingWallets={signingWallets}
      onSelectWallet={openWallet}
      limitNotice={walletLimit ? WALLET_LIMIT_NOTICE : undefined}
      onCreate={() => openCreateWallet("create")}
      onImport={() => openCreateWallet("import")}
    />
  );

  function showNavHint(target: HTMLElement, label: string) {
    if (sidebarLabels) return;
    navHintTarget.current = target;
    const rect = target.getBoundingClientRect();
    setNavHint({ label, top: rect.top + rect.height / 2, left: rect.right + 13 });
  }
  function followNavHint(event: { currentTarget: HTMLElement }) {
    const target = navHintTarget.current;
    if (!target || document.activeElement !== target) { setNavHint(null); return; }
    const rect = target.getBoundingClientRect();
    const bounds = event.currentTarget.getBoundingClientRect();
    if (rect.bottom < bounds.top || rect.top > bounds.bottom) { setNavHint(null); return; }
    setNavHint(current => current && { ...current, top: rect.top + rect.height / 2, left: rect.right + 13 });
  }
  const hint = { onHint: showNavHint, onHintEnd: () => setNavHint(null) };
  /** The arrow keys, Home and End move between the items of the list, which scrolls to the one reached (Tab does the same). */
  function moveInNav(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = nextNavItem(Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button.nav-link")), document.activeElement, event.key);
    if (!target) return;
    event.preventDefault();
    target.focus();
  }
  const navPage = inWallet ? "wallets" : page;
  const labelAction = sidebarLabels ? "Hide labels" : "Show labels";
  const sidebar = <aside id="wallet-navigation" className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}${sidebarLabels ? " is-expanded" : ""}`} inert={persisting || deleting || (compactWindow && !sidebarOpen)} aria-hidden={compactWindow && !sidebarOpen ? true : undefined}>
    <div className="sidebar-top">
      <Brand compact={!sidebarLabels} />
      <button type="button" className="icon-button sidebar-label-toggle" aria-label={labelAction}
        title={labelAction} aria-controls="wallet-navigation-items" aria-expanded={sidebarLabels} onClick={toggleSidebarLabels}>
        {sidebarLabels ? <PanelLeftClose size={19} /> : <PanelLeftOpen size={19} />}
      </button>
      <button className="icon-button sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu"><X size={18} /></button>
    </div>
    <button ref={networkButton} className="network-select" type="button" onClick={() => setNetworkMenu(!networkMenu)} aria-expanded={networkMenu} aria-label={`${networkLabel}, choose network`} title="Choose network">
      <span className="network-avatar"><Globe2 size={18} /></span><span><strong>IceRoot</strong><small>{networkLabel}</small></span><ChevronDown size={15} />
    </button>
    {networkMenu && <NetworkOptions box={networkOptions} devMode={devMode} current={activeProfile.network} name={chainName} onChoose={choice => setAction({ kind: "network", choice })} onClose={dismissNetworkMenu} />}
    <div className="sidebar-nav" data-more-above={navMore.above || undefined} data-more-below={navMore.below || undefined}>
      <nav id="wallet-navigation-items" ref={setNavList} aria-label="Main navigation" onScroll={event => { followNavHint(event); readNavMore(); }} onKeyDown={moveInNav}>
        {navSections.map(section => {
          const items = section.items.filter(item => item.page || devMode);
          return items.length > 0 && <div key={section.label} className="nav-section" role="group" aria-label={section.label}>
            <span className="nav-label" aria-hidden="true">{section.label}</span>
            {items.map(item => <NavButton key={item.label} item={item} hintText={item.label} active={navPage === item.page} onClick={() => item.page && navigate(item.page)} {...hint} />)}
          </div>;
        })}
      </nav>
      <span className="nav-fade nav-fade-top" aria-hidden="true"><ChevronUp size={14} /></span>
      <span className="nav-fade nav-fade-bottom" aria-hidden="true"><ChevronDown size={14} /></span>
    </div>
    <div className="sidebar-bottom">
      <NavButton item={notificationsItem} active={page === "notifications"} onClick={() => navigate("notifications")} {...hint} />
      <NavButton item={{ page: "profile", label: "Profile", icon: IdCard }} active={page === "profile"} onClick={() => navigate("profile")} {...hint} />
      <NavButton item={{ page: "settings", label: "Settings", icon: Settings2 }} active={page === "settings"} onClick={() => navigate("settings")} {...hint} />
      <div className="sidebar-utilities">
        <button type="button" role="switch" aria-checked={devMode} aria-label="Dev mode" className={`sidebar-utility dev-mode-switch${devMode ? " is-on" : ""}`} onClick={() => { setNavHint(null); toggleDevMode(); }}
          onMouseEnter={event => showNavHint(event.currentTarget, `Dev mode: ${devMode ? "on" : "off"}`)} onFocus={event => showNavHint(event.currentTarget, `Dev mode: ${devMode ? "on" : "off"}`)} onMouseLeave={hint.onHintEnd} onBlur={hint.onHintEnd}>
          <CodeXml size={17} /><span className="sidebar-utility-label">Dev mode</span><span className="dev-switch-track" aria-hidden="true" />
        </button>
      </div>
      <div className="sidebar-version">v{APP_VERSION}</div>
    </div>
  </aside>;

  // Skip deleted wallets and a page already shown by a fallback (for
  // example when its validator dashboard is no longer available).
  let previous = backStack.length - 1;
  while (previous >= 0) {
    const visit = backStack[previous];
    if ((visit.page !== page || visit.walletId !== currentWalletId) &&
        (visit.walletId === null || activeProfile.wallets.some(wallet => wallet.id === visit.walletId))) break;
    previous--;
  }
  function goBack() {
    if (previous < 0 || !activeProfile || persisting || deletingNow.current) return;
    const visit = backStack[previous];
    setBackStack(backStack.slice(0, previous));
    setWalletTab(visit.tab);
    if (visit.walletId !== null) {
      chooseWallet(visit.walletId);
      setOpenedWallet({ profileId: activeProfile.id, walletId: visit.walletId });
    }
    showPage(visit.page);
  }
  // Send and Burn are full pages. Other flows close onto their own page.
  const nested = action !== null || (page !== "send" && page !== "burn");
  const back = flowReturn && nested ? flowReturn.exit : previous >= 0 ? goBack : undefined;
  const subpage = inWallet && page !== "walletDetail" && !action && selected;
  const hidePageHeading = action !== null || page === "walletDetail"
    || (page === "send" && flowNet !== null && selected?.kind === "phrase")
    || (page === "burn" && operationProps !== null && selected?.kind === "phrase");

  const notes = <ConnectionNotes setting={activeProfile.network} name={chainName ?? undefined} />;

  return <RecipientSession network={net} profile={activeProfile.id}><div className="app-shell" data-theme={state.theme}>
    <WalletBackdrop backgroundId={backgroundPreview?.backgroundId ?? state.backgroundId} motion={backgroundPreview?.backgroundMotion ?? state.backgroundMotion} />
    {sidebar}
    {navHint && <span className="nav-hint" style={{ top: navHint.top, left: navHint.left }} aria-hidden="true">{navHint.label}</span>}
    {sidebarOpen && <button className="mobile-scrim" onClick={() => setSidebarOpen(false)} aria-label="Close menu" />}
    <div className="app-main">
      <header className="topbar" inert={persisting || deleting}>
        <div className="topbar-left">
          {compactWindow && <button className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="Open menu"
            aria-expanded={sidebarOpen} aria-controls="wallet-navigation"><Menu size={20} /></button>}
          <BackButton onBack={persisting || deleting || (flowReturn && !flowReturn.exit) ? undefined : back} />
          <ConnectionRow snapshot={connection} showBlock={devMode} onOpen={() => navigate("connection")} />
          <div className="breadcrumb">
            <span>{inWallet && !action ? "Wallets" : state.profileName}</span><ChevronRight size={13} />
            <span>{page === "walletDetail" && !action && selected ? walletLabels.get(selected.id) ?? selected.name : titles[page].title}</span>
          </div>
        </div>
        <div className="topbar-actions">
          <LockNowButton onLock={() => { void lockActiveProfile(); }} />
          <button className="icon-button theme-toggle" title={state.theme === "dark" ? "Use light theme" : "Use dark theme"}
            aria-label={state.theme === "dark" ? "Use light theme" : "Use dark theme"}
            onClick={() => updateState(current => ({ ...current, theme: current.theme === "dark" ? "light" : "dark" }))}>
            {state.theme === "dark" ? <Sun size={19} /> : <Moon size={19} />}
          </button>
          <button ref={profileMenuButton} className="account-pill" onClick={() => { setWalletMenu(!walletMenu); }} aria-expanded={walletMenu} aria-label="Open profile menu"><Avatar avatarId={state.avatarId} name={state.profileName} hideName={state.hideName} /><strong>{state.profileName}</strong><ChevronDown size={14} /></button>
          {walletMenu && <div ref={profileMenu} className="wallet-popover">
            <div className="menu-privacy">
              <PrivacySwitches state={state} onChange={updateState} />
            </div>
            <button onClick={() => navigate("profile")}><IdCard size={16} /> View profile</button>
            <button onClick={() => { void switchProfile(); }}><Users size={16} /> Switch profile</button>
            <button onClick={() => { void lockActiveProfile("Profile locked."); }}><Lock size={16} /> Lock profile</button>
          </div>}
        </div>
      </header>
      {lateRefusal?.scope === refusalScope && <div className="error-banner" role="alert">
        <div><strong>The network rejected your transaction.</strong>
          {!state.hideBalances && lateRefusal.detail && <div>{lateRefusal.detail}</div>}
        </div>
        <button type="button" className="button button-ghost" onClick={() => setLateRefusal(null)}>Dismiss</button>
      </div>}
      <div className={`workspace-row ${page === "overview" && !action ? "with-rail" : ""}`}>
      <ReportFlowReturn.Provider value={setFlowReturn}>
      <main ref={contentArea} className="content" data-page={page}><div key={requestedPage} className="page-frame">
        {updateAvailable && !updateDismissed && (() => {
          const primary = primaryInstaller(updateAvailable);
          return <div className="update-banner" role="status">
            <span><strong>IceRoot Wallet v{updateAvailable.version} is available.</strong></span>
            <div className="update-banner-actions">
              <button type="button" className="button button-primary" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting(primary, setDownloadsFailure); }}>Download update ↗</button>
              <button type="button" className="button button-ghost" onClick={() => setUpdateDismissed(true)}>Dismiss</button>
            </div>
            <details className="update-banner-files">
              <summary>Installers &amp; verification files ({updateAvailable.tag})</summary>
              <div className="update-banner-links">
                {updateAvailable.installers.map(asset => <button key={asset.name} type="button" className="text-link" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting(asset, setDownloadsFailure); }}>{asset.name} ↗</button>)}
                <button type="button" className="text-link" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting(updateAvailable.manifest, setDownloadsFailure); }}>{updateAvailable.manifest.name} ↗</button>
                {updateAvailable.verification.map(asset => <button key={asset.name} type="button" className="text-link" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting(asset, setDownloadsFailure); }}>{asset.name} ↗</button>)}
                <button type="button" className="text-link" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting({ name: "release", url: updateAvailable.releaseUrl }, setDownloadsFailure); }}>Release notes ↗</button>
              </div>
              <small>Manifest SHA-256: <code>{updateAvailable.manifestSha256}</code>{updateAvailable.gpgFingerprint ? <> · GPG <code>{updateAvailable.gpgFingerprint}</code></> : updateAvailable.signingIdentity ? <> · Signer {updateAvailable.signingIdentity}</> : null}</small>
            </details>
            {downloadsFailure && <p className="update-banner-failure" role="alert">{downloadsFailure}</p>}
          </div>;
        })()}
        {subpage && <div className="wallet-trail">
          <button type="button" className="wallet-return" title={`Back to ${subpage.name}`} disabled={persisting || deleting}
            onClick={() => navigate("walletDetail")}><ArrowLeft size={16} aria-hidden="true" />Back to wallet</button>
          <span className="wallet-trail-identity">
            <span className="wallet-trail-icon"><WalletIcon name={subpage.name} value={subpage.icon} /></span>
            <strong>{subpage.name}</strong>
            {!state.hideBalances && <code>{subpage.address.slice(0, 9)}…{subpage.address.slice(-6)}</code>}
          </span>
          {notes}
        </div>}
        {hidePageHeading ? (!subpage && notes) : <div className="page-heading">
          <div>
            <div className="page-title-line">
              <h1 ref={pageHeading} tabIndex={-1}>{titles[page].title}</h1>
              {!subpage && notes}
            </div>
            {titles[page].sub && <p>{page === "burn" ? `Burning permanently removes ${ticker} from circulation.` : titles[page].sub}</p>}
          </div>
          {page === "overview" && <HeadingNetworkButton devMode={devMode} current={activeProfile.network} name={chainName} onChoose={choice => setAction({ kind: "network", choice })} />}
          {page === "wallets" && !walletLimit && <button className="button button-primary" onClick={() => openSetup()}><Plus size={16} /> Add wallet</button>}
          {page === "contacts" && !contactLimit && <button className="button button-primary" onClick={() => openContact()}><Plus size={16} /> Add contact</button>}
          {page === "notifications" && !walletLimit && net && state.profiles.some(wallet => wallet.alerts) && <button className="button button-primary" onClick={() => setAction({ kind: "track" })}><Plus size={16} /> Track a wallet</button>}
        </div>}
        <VoteWarningBanner warnings={shownWarnings} />
        {walletLimit && !action && (page === "overview" || page === "wallets" || page === "walletDetail" || page === "notifications") &&
          <p className="flow-note" role="status">{WALLET_LIMIT_NOTICE}</p>}
        {page === "contacts" && !action && contactLimit && <p className="flow-note" role="status">{CONTACT_LIMIT_NOTICE}</p>}
        {networkError && <IdentityBanner name={networkNoun(networkLabel)} error={networkError} recovery={recovery} change={identityChange} confirming={confirmingIdentity} onRetry={() => setRetry(value => value + 1)} onReview={() => { setPinNote(""); setConfirmingIdentity(true); }} onKeep={() => setConfirmingIdentity(false)}
          note={pinNote} busy={pinning} onPin={pinNewIdentity} />}
        {storageError && <div className="error-banner"><ShieldCheck size={18} />{storageError}</div>}
        {action?.kind === "network" ? <NetworkFlow key={`${devMode}:${action.choice}`} devMode={devMode} initialChoice={action.choice} current={activeProfile.network} currentName={chainName} pinned={activeProfile.network.nethash !== undefined || activeProfile.network.chainId !== undefined} onSwitch={switchNetwork} onExit={() => setAction(null)} />
          : action?.kind === "appearance" ? <AppearanceFlow name={state.profileName} avatarId={state.avatarId} backgroundId={activeProfile.backgroundId} backgroundMotion={activeProfile.backgroundMotion} onSave={saveAppearance} onPreview={setBackgroundPreview} onExit={() => { setBackgroundPreview(null); setAction(null); }} />
          : action?.kind === "changePassword" ? <ChangePasswordFlow profileName={state.profileName} onChangePassword={updateProfilePassword} onExit={() => setAction(null)} />
          : action?.kind === "exportData" ? <ExportMetadataFlow profileName={state.profileName} onVerify={password => verifyProfilePassword(activeProfile.id, password)} onExport={() => { if (currentSession()) { downloadProfileMetadata(activeProfile); closeLocalData(); } }} onExit={closeLocalData} />
          : action?.kind === "showPhrase" ? <ShowPhraseFlow key={`showPhrase-${action.wallet.id}`} profileId={activeProfile.id} wallet={action.wallet} onExit={() => setAction(null)} />
          : action?.kind === "track" ? <TrackWalletFlow net={net} wallets={state.profiles} onSave={async wallet => {
            await applyWalletChange({ kind: "addWallet", wallet, keepSelection: true });
            setAction(null);
            setToast(`Tracking ${wallet.name}. Alerts are on.`);
          }} onExit={() => setAction(null)} />
          : action?.kind === "deleteWallet" ? <DeleteWalletFlow profileId={activeProfile.id} key={`deleteWallet-${action.wallet.id}`} wallet={action.wallet} wallets={state.profiles} kindLabel={KIND_LABEL[action.wallet.kind]} privateMode={state.hideBalances} sharedFirstAddress={sharingFirstAddress(state.profiles, action.wallet)}
            phraseOffered={deletionOffer.has(action.wallet.id)} onShowPhrase={() => showPhraseFrom(action)} onVerifyPassword={password => verifyProfilePassword(activeProfile.id, password)} onDelete={ids => deleteWalletsNow(ids)} onExit={() => setAction(null)} />
          : action?.kind === "deleteAllWallets" ? <DeleteAllWalletsFlow profileId={activeProfile.id} profileName={state.profileName} wallets={state.profiles} kindLabel={kind => KIND_LABEL[kind]} privateMode={state.hideBalances} onVerifyPassword={password => verifyProfilePassword(activeProfile.id, password)} onDelete={ids => deleteWalletsNow(ids, true)} onExit={closeLocalData} />
          : action?.kind === "clearSettings" ? <ClearSettingsFlow resets={Object.values(DEVICE_RESETS)} onClear={clearSettings} onExit={closeLocalData} />
          : action ? <WalletActionFlow theme={state.theme} onWallet={mode => { setAction(null); openCreateWallet(mode); }} key={`${action.kind}-${"wallet" in action ? action.wallet.id : "contact" in action ? action.contact?.id ?? "new" : "new"}`} action={action} net={net} requireResetPassword={action.kind === "reset"} onSave={applyWalletChange} onExit={() => setAction(null)} /> : <>
          {page === "overview" && (withoutWallets
            ? <div className="dashboard-view">
              <EmptyWalletCard name={state.hideName ? null : state.profileName} copy={overviewCopy} notice={creationNotice} onCreate={() => openCreateWallet("create")} onImport={() => openCreateWallet("import")} onTrack={() => openSetup("watch")} />
              {walletProps ? <NetworkStatusPanel net={walletProps.net} height={walletProps.data.height} calendar={calendar} /> : <Overview state={state} onNavigate={navigate} onSelect={openWallet} />}
            </div>
            : walletProps
              ? <WalletOverview {...walletProps} onOpenWallet={openWallet} onWallets={() => navigate("wallets")} onGovernance={() => navigate("governance")} />
              : <Overview state={state} onNavigate={navigate} onSelect={openWallet} />)}
          {(page === "wallets" || page === "walletDetail") && <Wallets key={selected?.id} tab={walletTab} onTab={setWalletTab} onSaveIcon={saveIcon("wallets")} detail={page === "walletDetail"} isValidator={isValidator} profileId={activeProfile.id} networkName={networkLabel} data={data} net={checkedNet} state={state} selected={selected} calendar={calendar} onSetup={openSetup} onSelect={openWallet} onCopy={copy} onRename={wallet => setAction({ kind: "renameWallet", wallet })} onDelete={wallet => openDeletion({ kind: "deleteWallet", wallet })} onShowPhrase={wallet => setAction({ kind: "showPhrase", wallet })} onNavigate={navigate} onManageAsset={openAuthority}
            localUpdate={page === "walletDetail" && selected?.kind === "phrase" && !!selected.address &&
              <LocalWalletUpdate key={JSON.stringify([profileEpoch, selected.id, selected.address, selected.index])}
                profileId={activeProfile.id} wallet={selected} hidden={state.hideBalances} needed={!!unlocked?.legacyPasswordWalletIds.includes(selected.id)}
                active={() => !!selectedUpdate(selected)} done={() => finishUpdate(selected)} />} />}
          {page === "assets" && (withoutWallets
            ? <EmptyWalletCard name={state.hideName ? null : state.profileName} copy={assetsCopy} notice={creationNotice} onCreate={() => openCreateWallet("create")} onImport={() => openCreateWallet("import")} onTrack={() => openSetup("watch")} />
            : operationProps && (walletProps || retained)
              ? <AssetPage key={walletViewKey} {...operationProps} account={operationProps.operations} connectionPending={!walletProps}
                  initialAssetId={assetTarget?.scope === walletViewKey ? assetTarget.id : null} onClearInitialAsset={() => setAssetTarget(null)}>
                  {walletProps && <WalletAssets {...walletProps} heading={nativeTicker(walletProps.net)} />}
                </AssetPage>
              : walletProps ? <WalletAssets {...walletProps} /> : <Assets />)}
          {page === "activity" && (withoutWallets
            ? <EmptyWalletCard name={state.hideName ? null : state.profileName} copy={activityCopy} notice={creationNotice} onCreate={() => openCreateWallet("create")} onImport={() => openCreateWallet("import")} onTrack={() => openSetup("watch")} />
            : walletProps ? <WalletActivity {...walletProps} onManageAsset={openAuthority} /> : <ActivityPage />)}
          {page === "send" && (!selected || selected.kind !== "phrase"
            ? renderSigningPrompt("send a transfer")
            : flowNet && operationProps
              ? <PqSendFlow key={walletViewKey} profileId={activeProfile.id} selected={selected}
                  wallets={state.profiles} onFrom={id => openWallet(id, "send")} fromPending={persisting} contacts={state.contacts} privateMode={state.hideBalances} net={flowNet} setting={state.network} balance={selectedView?.awaitingRefresh ? null : selectedView?.balance} height={data?.height} operations={operationProps.operations} signer={() => operationProps.operations.signingKey()} onAssets={() => navigate("assets")} onChanged={refreshSender} onActivity={() => navigate("activity")} onExit={() => navigate("walletDetail")} />
              : <SendOffline selected={selected} onSetup={openSetup} />)}
          {page === "burn" && (!selected || selected.kind !== "phrase"
            ? renderSigningPrompt(`burn ${ticker}`)
            : operationProps
              ? <BurnPage key={selected.id} {...operationProps} onExit={() => navigate("walletDetail")} />
              : <WalletOffline>Connect to the confirmed network to burn {ticker}.</WalletOffline>)}
          {(page === "locks" || page === "swap" || page === "keys") && (!selected || selected.kind !== "phrase"
            ? renderSigningPrompt(page === "locks" ? "lock units" : page === "swap" ? "swap assets" : "change how this account is signed")
            : operationProps
              ? <AccountPage key={`${page}-${selected.id}`} page={page} {...operationProps} onExit={() => navigate("walletDetail")} />
              : <WalletOffline>Connect to the confirmed network to use this page.</WalletOffline>)}
          {page === "names" && (!selected
            ? renderSigningPrompt("manage names")
            : operationProps
              ? <NamesPage key={selected.id} walletIcon={selected.icon} {...operationProps} signingPrompt={selected.kind !== "phrase" ? renderSigningPrompt("manage names") : undefined} />
              : <WalletOffline>Connect to the confirmed network to read the wallet’s name.</WalletOffline>)}
          {page === "receive" && (!selected
            ? <EmptyWalletCard name={state.hideName ? null : state.profileName} copy={receiveCopy} notice={creationNotice} onCreate={() => openCreateWallet("create")} onImport={() => openCreateWallet("import")} onTrack={() => openSetup("watch")} />
            : walletProps ? <WalletReceive {...walletProps} /> : <Receive selected={selected} onSetup={openSetup} />)}
          {page === "contacts" && <Contacts contacts={state.contacts} theme={state.theme} onSaveIcon={saveIcon("contacts")} privateMode={state.hideBalances} onAdd={() => openContact()} onEdit={openContact} onDelete={contact => setAction({ kind: "removeContact", contact, reviewed: state.contacts })} onCopy={copy} />}
          {page === "governance" && (walletProps
            ? <WalletGovernance {...walletProps} selected={null} directoryOnly />
            : <p>Connect to read the validator directory.</p>)}
          {page === "vote" && (!selected
            ? renderSigningPrompt("vote")
            : operationProps
              ? <VotePage key={selected.id} {...operationProps} wallet={walletProps} signingPrompt={selected.kind !== "phrase" ? renderSigningPrompt("vote") : undefined} />
              : <WalletOffline>Connect to the confirmed network to read the vote.</WalletOffline>)}
          {((page === "validatorProfile" && !validatorProps) || (page === "validatorDashboard" && !walletProps)) && <WalletOffline>Connect to read validator details.</WalletOffline>}
          {page === "validatorProfile" && validatorProps && <ValidatorProfile key={flowScope} {...validatorProps} selected={selected} onOpenDashboard={() => navigate("validatorDashboard")}
            actions={operationProps ? { operations: operationProps.operations, account: operationProps.operations, canSign: operationProps.canSign, onVote: () => navigate("vote"), onActivity: operationProps.onActivity, onChanged: operationProps.onChanged } : undefined} />}
          {page === "validatorDashboard" && walletProps && <ValidatorDashboard {...walletProps} selected={selected}
            initialSection={dashboardTab?.scope === walletViewKey ? dashboardTab.section : undefined}
            onSection={section => setDashboardTab({ scope: walletViewKey, section })} onProfile={() => navigate("validatorProfile")} />}
          {page === "notifications" && <NotificationsPage net={net} wallets={state.profiles} alerts={listedAlerts} error={alertError} privacy={state.hideBalances}
            kindLabel={wallet => KIND_LABEL[wallet.kind]} onTrack={walletLimit ? undefined : () => setAction({ kind: "track" })} onSave={(id, alerts) => applyWalletChange({ kind: "setAlerts", id, alerts })} />}
          {page === "connection" && <ConnectionDetails snapshot={connection} network={networkLabel} calendar={calendar} />}
          {page === "profile" && <PersonalProfile state={state} onChange={updateState}
            onSwitchProfile={() => { void switchProfile(); }} onAppearance={() => setAction({ kind: "appearance" })} />}
          {page === "settings" && <Settings profileId={activeProfile.id} state={state} lockMinutes={lockMinutes} onLockMinutes={chooseLockMinutes} systemLock={systemLock} systemLockError={systemLockError} onSystemLock={enabled => void applySystemLock(enabled, true)} calendar={calendar} onCalendar={chooseCalendar} onChange={updateState} onChangePassword={() => setAction({ kind: "changePassword" })} onLockProfile={() => { void lockActiveProfile("Profile locked."); }} onExport={() => setAction({ kind: "exportData" })} onClearSettings={() => setAction({ kind: "clearSettings" })} onDeleteAll={() => openDeletion({ kind: "deleteAllWallets" })} onReset={() => setAction({ kind: "reset" })} onChangeNetwork={() => setAction({ kind: "network" })} networkLabel={networkLabel}
            localDataFocus={localDataFocus} onLocalDataFocused={() => setLocalDataFocus(false)}
            wallets={{ selectedId: selected?.id ?? null, onChoose: chooseWallet, onOpen: openWallet,
              onRename: wallet => openRowFlow({ kind: "renameWallet", wallet }), onRemove: wallet => openDeletion({ kind: "deleteWallet", wallet }, openRowFlow),
              focusId: rowFocus, onFocusTaken: () => setRowFocus(null), onShowPhrase: wallet => openRowFlow({ kind: "showPhrase", wallet }) }} />}
        </>}
      </div></main>
      </ReportFlowReturn.Provider>
      {page === "overview" && !action && <DashboardRail state={state} selected={selected} showActions={!withoutWallets && !walletLimit} onSetup={openSetup} onSelect={openWallet} />}
      </div>
    </div>
    {toast && <div className="toast" role="status"><Check size={16} />{typeof toast === "string" ? toast : alertToast(toast.alerts, toast.hidden || state.hideBalances)}</div>}
  </div></RecipientSession>;
}

/** Password-gated confirmation for exporting an unencrypted JSON copy of the active profile's metadata. */
function ExportMetadataFlow({
  profileName,
  onVerify,
  onExport,
  onExit,
}: {
  profileName: string;
  onVerify: (password: string) => Promise<void>;
  onExport: () => void;
  onExit: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const passwordField = useRef<HTMLInputElement>(null);
  useOnLock("close");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const password = passwordField.current?.value ?? "";
    if (!password) {
      setError("Enter your profile password to export metadata.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await afterPaint();
      if (!passwordField.current) return;
      await onVerify(password);
      // A successful check can finish after this confirmation closed.
      if (!passwordField.current) return;
      try { onExport(); }
      catch { setError("Could not start the download. Please try again."); }
    } catch (reason) {
      setError(pqErrorText(reason, "Could not verify your profile password."));
    } finally {
      if (passwordField.current) passwordField.current.value = "";
      setBusy(false);
    }
  }

  return (
    <Flow title="Export profile metadata" steps={[{ id: "confirm", title: "Confirm password" }]} current={0} onExit={busy ? undefined : onExit}>
      <form className="flow-form" onSubmit={submit} aria-busy={busy}>
        <p className="flow-intro">
          Enter your profile password to download an unencrypted JSON file containing the names, addresses, contacts, and settings of {profileName}. No keystores or recovery phrases are included.
        </p>
        <label className="field">
          <span>Profile password</span>
          <input ref={passwordField} type="password" autoComplete="current-password" disabled={busy} />
        </label>
        {error && <p className="flow-error" role="alert">{error}</p>}
        <div className="flow-actions">
          <button type="button" className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button>
          <button type="submit" className="button button-primary" disabled={busy}>
            <Download size={16} /> {busy ? "Verifying…" : "Export metadata"}
          </button>
        </div>
      </form>
    </Flow>
  );
}

function endSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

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

export const DESCRIPTION_GAP_PX = 8;

function NavButton({ item, hintText = item.label, active, onClick, onHint, onHintEnd }: { item: NavItem; hintText?: string; active: boolean; onClick: () => void; onHint: (target: HTMLElement, label: string) => void; onHintEnd: () => void }) {
  const Icon = item.icon;
  const planned = !item.page;
  const descriptionId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hovered = useRef(false);
  const onBox = useRef(false);
  const [pending, setPending] = useState(false);
  const [shownAt, setShownAt] = useState<{ top: number; left: number } | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
    setPending(false);
  }, []);
  const hide = useCallback(() => { cancel(); onBox.current = false; setShownAt(null); }, [cancel]);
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

/** Keep the generated number readable even when only part of the local name fits. */
function WalletSideName({ profile, names }: { profile: Profile; names: ReadonlyMap<string, string> }) {
  const label = names.get(profile.id) ?? profile.name;
  if (label === profile.name) return <strong title={label}>{label}</strong>;
  return <strong className="numbered-wallet-name" title={label}>
    <span>{profile.name}</span>{" "}<span>{label.slice(profile.name.length).trimStart()}</span>
  </strong>;
}

function DashboardRail({ state, selected, showActions, onSetup, onSelect }: { state: WalletView; selected: Profile | null; showActions: boolean; onSetup: (step?: SetupStep) => void; onSelect: (id: string) => void }) {
  const names = localDisplayNames(state.profiles, "Wallet");
  return <aside className="context-rail" aria-label="Wallet shortcuts">
    {showActions && <div className="rail-actions"><button onClick={() => onSetup("create")}><span><WalletMinimal size={19} /></span>Create wallet</button><button onClick={() => onSetup("import")}><span><KeyRound size={19} /></span>Import wallet</button></div>}
    <div className="rail-section-head"><span className="eyebrow">MY WALLETS</span><span>{state.profiles.length}</span></div>
    {state.profiles.length ? <div className="rail-wallets">{state.profiles.map(profile => <button key={profile.id} onClick={() => onSelect(profile.id)} className={selected?.id === profile.id ? "active" : ""}><span className="rail-wallet-avatar"><WalletIcon name={profile.name} value={profile.icon} /></span><span><WalletSideName profile={profile} names={names} /><small>{KIND_LABEL[profile.kind]}</small></span><ChevronRight size={15} /></button>)}</div> : <div className="rail-empty"><span className="rail-empty-icon"><Wallet2 size={23} /></span><strong>No wallets yet</strong></div>}
  </aside>;
}

function Overview({ state, onNavigate, onSelect }: { state: WalletView; onNavigate: (page: Page) => void; onSelect: (id: string) => void }) {
  const [scope, setScope] = useState<WalletScope>("all");
  const wallets = state.profiles.map(profile => ({ id: profile.id, name: profile.name, icon: profile.icon, detail: KIND_LABEL[profile.kind] }));
  const scoped = wallets.find(wallet => wallet.id === scopedWalletId(scope));
  return <div className="dashboard-view">
    <section className="portfolio-hero">
      <div className="portfolio-copy">{wallets.length > 0 && <WalletScopePicker wallets={wallets} scope={scope} onScope={setScope} />}<span className="eyebrow">{scoped ? "WALLET BALANCE" : "TOTAL PORTFOLIO"}</span><span className="connection-note"><span />Network connection unavailable</span>{state.profiles.length > 0 && <div className="portfolio-actions">
        <button className="button button-primary" onClick={() => scoped ? onSelect(scoped.id) : onNavigate("wallets")}>
          <Wallet2 size={17} />{scoped ? "Open wallet" : "View wallets"}
        </button></div>}</div>
      <IceLandscape />
    </section>
    <div className="overview-summary"><button onClick={() => onNavigate("wallets")}><span className="summary-icon"><Wallet2 size={19} /></span><span><strong>{state.profiles.length} {state.profiles.length === 1 ? "wallet" : "wallets"}</strong><small>In this profile</small></span><ArrowRight size={16} /></button><button onClick={() => onNavigate("contacts")}><span className="summary-icon"><Users size={19} /></span><span><strong>{state.contacts.length} {state.contacts.length === 1 ? "contact" : "contacts"}</strong><small>In your address book</small></span><ArrowRight size={16} /></button></div>
  </div>;
}

type WalletTab = "activity" | "governance" | "assets";
function walletTabLabel(tab: WalletTab, kind: WalletReference["kind"]): string {
  if (tab === "governance") return kind === "phrase" ? "Voting" : "Validators";
  return tab[0].toUpperCase() + tab.slice(1);
}

function WalletBalance({ value }: { value: string }) {
  // Keep the formatted string intact, including grouping, fractional precision and the native ticker.
  const units = /^[0-9,]+(?=\.| )/.exec(value)?.[0];
  return <em>{units ? <><b>{units}</b>{value.slice(units.length)}</> : value}</em>;
}

function LocalWalletUpdate({ profileId, wallet, hidden, needed, active, done }: {
  profileId: string; wallet: Profile; hidden: boolean; needed: boolean; active: () => boolean; done: () => void;
}) {
  const [step, setStep] = useState<"start" | "previous" | "done">("start");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const pending = useRef(false);
  useOnLock(step === "previous" || busy ? "close" : null);
  useEffect(() => {
    const clear = () => {
      generation.current++;
      if (input.current) input.current.value = "";
      pending.current = false;
    };
    const stop = subscribeLocks(() => {
      clear();
      setStep("start"); setBusy(false); setError("");
    });
    return () => { stop(); clear(); };
  }, []);
  useEffect(() => { if (step === "previous" && !busy) input.current?.focus(); }, [step, busy]);

  if (step === "done") return <p className="flow-note" role="status">This wallet now uses your profile password.</p>;
  if (!needed || wallet.kind !== "phrase" || !wallet.address) return null;

  async function run(event: FormEvent) {
    event.preventDefault();
    if (pending.current || !active()) return;
    const previous = step === "previous" ? input.current?.value : undefined;
    if (step === "previous" && !previous) return;
    if (input.current) input.current.value = "";
    pending.current = true;
    setBusy(true);
    setError("");
    const attempt = ++generation.current;
    const current = () => generation.current === attempt && active();
    try {
      const place = { index: wallet.index ?? 0, address: wallet.address };
      await updateLocalWallet(profileId, wallet.id, place, current, previous);
      if (!current()) return;
      setStep("done");
      done();
    } catch (reason) {
      if (!current()) return;
      if (previous === undefined && reason instanceof PqError && reason.code === "LegacyWalletPasswordRequired") {
        setStep("previous");
      } else {
        setError(pqErrorText(reason, "The wallet could not do that."));
      }
    } finally {
      if (generation.current === attempt) { pending.current = false; setBusy(false); }
    }
  }
  return <form className="flow-form" aria-label="Update this wallet" onSubmit={run} aria-busy={busy}>
    {step === "previous" && <>
      <code className="address">{hidden ? "••••••••••••" : wallet.address}</code>
      <label className="field"><span>Previous password of {wallet.name}</span>
        <input ref={input} type="password" autoComplete="off" disabled={busy} required />
        <small>Enter this wallet’s previous password once to update it to your profile password.</small>
      </label>
    </>}
    {error && <p className="flow-error" role="alert">{error}</p>}
    <div className="flow-actions">
      <button type="submit" className="button button-secondary" disabled={busy}>Update this wallet</button>
      {step === "previous" && <button type="button" className="button button-ghost" disabled={busy}
        onClick={() => { if (input.current) input.current.value = ""; setError(""); setStep("start"); }}>Cancel</button>}
    </div>
  </form>;
}

function Wallets({ tab, onTab, onSaveIcon, detail, isValidator, profileId, networkName, data, net, state, selected, calendar, onSetup, onSelect, onCopy, onRename, onDelete, onShowPhrase, onNavigate, onManageAsset, localUpdate }: { localUpdate?: React.ReactNode; tab: WalletTab; onTab: (item: WalletTab) => void; onSaveIcon: SaveIcon; detail: boolean; isValidator: boolean; profileId: string; networkName: string; data: WalletData | null; net: Network | null; state: WalletView; selected: Profile | null; calendar: CalendarMode; onSetup: (step?: SetupStep) => void; onSelect: (id: string, destination?: "walletVote") => void; onCopy: (value: string, label?: string) => void; onRename: (profile: Profile) => void; onDelete: (profile: Profile) => void; onShowPhrase: (profile: Profile) => void; onNavigate: (page: Page) => void; onManageAsset?: (id: string) => void }) {
  const [showMore, setShowMore] = useState(false);
  const names = localDisplayNames(state.profiles, "Wallet");
  const canAdd = state.profiles.length < MAX_PROFILE_WALLETS;
  const [layout, setLayout] = useState<"grid" | "list">(() => {
    try { return readSetting("walletLayout") === "list" ? "list" : "grid"; }
    catch { return "grid"; }
  });
  function chooseLayout(next: "grid" | "list") {
    setLayout(next);
    try { writeSetting("walletLayout", next); }
    catch { /* The current view still works when device preferences cannot be saved. */ }
  }
  const proposalReason = useId();
  const offered = usePhraseOffer(profileId, detail && selected ? [selected] : []);
  const held = new Set(state.profiles.filter(profile => profile.kind === "phrase").map(profile => profile.id));
  const accounts = new Map(data?.wallets.map(row => [row.ref.id, row]));
  const unreadable = new Set(data?.unreadable.map(item => item.ref.id));
  const displayBalance = (id?: string) => {
    if (state.hideBalances) return "••••";
    if (!net || !data) return "Balance unavailable";
    if (id) {
      if (unreadable.has(id)) return "Not an address of this network";
      const row = accounts.get(id);
      return row?.awaitingRefresh ? "Updating…" : row ? formatAmount(net, row.balance) : "No wallet balance";
    }
    // The total counts the wallets from a recovery phrase only, as the Overview does: a tracked address is not the holder's money.
    const wallets = data.wallets.filter(wallet => held.has(wallet.ref.id));
    if (wallets.some(wallet => wallet.awaitingRefresh)) return "Updating…";
    return wallets.length ? formatAmount(net, wallets.reduce((total, wallet) => total + wallet.balance, 0n)) : "No wallet balance";
  };
  const account = selected && accounts.get(selected.id);
  const voteUnavailable = account && accountDetails(account.info)?.voteUnavailable;
  const registeredName = net && account && !state.hideBalances ? accountDetails(account.info)?.registeredName : undefined;
  const readable = !data || !!account;
  const canSign = selected?.kind === "phrase";
  const pageProps = net && data ? { net, data, fixedWallet: true, selectedWalletId: selected?.id ?? "", onSelectWallet: onSelect, hideBalances: state.hideBalances } : null;
  if (detail && selected) return <div className="wallet-detail-shell">
    <div className="wallet-detail-band">
      <button className="wallet-back" onClick={() => onNavigate("wallets")}><ArrowLeft size={15} /> My wallets</button>
      <div className="wallet-detail-band-main">
        <EditableIcon name={names.get(selected.id) ?? selected.name} value={selected.icon} theme={state.theme} onSave={value => onSaveIcon(selected.id, value)} />
        <div>
          <div className="wallet-band-title"><h2>{names.get(selected.id) ?? selected.name}</h2><span>{networkName}</span>{!canSign && <span>View only</span>}</div>
          {registeredName && <div className="wallet-band-name"><Tag size={16} aria-hidden="true" />Registered name <strong>{registeredName}</strong></div>}
          <div className="wallet-band-address">
            <code>{state.hideBalances ? "••••••••••••" : selected.address}</code>
            <button className="icon-button" onClick={() => onCopy(selected.address, "Address reference copied")} aria-label="Copy address reference"><Copy size={15} /></button>
          </div>
          <div className="wallet-band-balance"><small>Available balance</small><strong>{displayBalance(selected.id)}</strong></div>
          {canSign && net && data && account && <ValidatorVotingHint data={data} info={account.info} />}
        </div>
        <div className="wallet-band-actions">
          {canSign && readable && <button onClick={() => onNavigate("send")}><ArrowUpRight size={16} /> Send</button>}
          {readable && <button onClick={() => onNavigate("receive")}><ArrowDownLeft size={16} /> Receive</button>}
          {canSign && net && account && canVote(account.info) &&
            <button onClick={() => onNavigate("vote")}><Vote size={16} />{voteUnavailable ? "Vote" : account.info.vote.length ? "Change Vote" : "Start voting"}</button>}
          {readable && <button onClick={() => onNavigate("names")}><Tag size={16} /> Names</button>}
          {readable && <button aria-label="More wallet actions" aria-expanded={showMore} aria-controls="wallet-actions"
            onClick={() => setShowMore(value => !value)}>More <ChevronDown size={15} /></button>}
          <div className="wallet-edit-actions">
            {offered.has(selected.id) && <button onClick={() => onShowPhrase(selected)} title="Show recovery phrase" aria-label="Show recovery phrase"><FileKey size={17} /></button>}
            <button onClick={() => onRename(selected)} title="Rename wallet" aria-label="Rename wallet"><Settings2 size={17} /></button>
            <button onClick={() => onDelete(selected)} title="Delete this wallet" aria-label="Delete this wallet"><Trash2 size={17} /></button>
          </div>
        </div>
      </div>
      {readable && <div className="wallet-actions" id="wallet-actions" hidden={!showMore}>
        {canSign && <>
          <button onClick={() => onNavigate("locks")}><Lock size={16} /> Locks</button>
          <button onClick={() => onNavigate("swap")}><ArrowLeftRight size={16} /> Swap</button>
          <button onClick={() => onNavigate("keys")}><KeyRound size={16} /> Account keys</button>
        </>}
        <button onClick={() => onNavigate("validatorProfile")}><IdCard size={16} /> Validator profile</button>
        {isValidator && <button onClick={() => onNavigate("validatorDashboard")}><Gauge size={16} /> Validator dashboard</button>}
        {canSign && <button type="button" aria-disabled="true" aria-describedby={proposalReason}><Megaphone size={16} /> Proposal</button>}
        {canSign && <button className="wallet-burn" onClick={() => onNavigate("burn")}><Flame size={16} /> Burn</button>}
        {canSign && <small className="wallet-action-note" id={proposalReason}>Validator proposals are made in the validator portal.</small>}
      </div>}
    </div>
    <div className="wallet-detail-body"><div className="wallet-detail-primary">
      {localUpdate}
      <nav className="wallet-tabs" aria-label="Wallet sections">
        {(["activity", "governance", "assets"] as const).map(item => {
          const Icon = item === "activity" ? Activity : item === "governance" ? Vote : Layers3;
          return <button key={item} aria-pressed={tab === item} className={tab === item ? "active" : ""} onClick={() => item === "assets" ? onNavigate("assets") : onTab(item)}>
            <Icon size={16} aria-hidden="true" />{walletTabLabel(item, selected.kind)}
          </button>;
        })}
      </nav>
      <div className="wallet-tab-content" key={tab}>
        {tab === "activity" && (pageProps ? <WalletActivity {...pageProps} embedded calendar={calendar} onManageAsset={onManageAsset} /> : <p>Connect to read history.</p>)}
        {tab === "governance" && <section className="wallet-vote">
          <div className="panel-head"><h2>This wallet's vote</h2>
            <button className="text-link" onClick={() => onNavigate("governance")}>Open Validators <ArrowRight size={14} /></button>
          </div>
          {selected.kind !== "phrase" && <p>A tracked wallet cannot vote.</p>}
          {account ? voteUnavailable ? <p>Vote status unavailable</p> : <WalletVoteSplit entries={account.info.vote} />
            : <p>{data ? "Select a wallet that can be read on this network." : "Connect to read this wallet's vote."}</p>}
        </section>}
      </div>
      <div className="wallet-detail-meta">
        <div><span>TYPE</span><strong>{KIND_LABEL[selected.kind]}</strong></div>
        <div><span>CREATED</span><strong><time dateTime={selected.createdAt} title={calendarTooltip(selected.createdAt, calendar, "date")}>{formatCalendarDate(selected.createdAt, calendar)}</time></strong></div>
        <div><span>NETWORK</span><strong>{networkName}</strong></div>
      </div>
    </div>
    {state.profiles.length > 1 && <aside className="wallet-detail-side" aria-label="Your wallets">
      {state.profiles.map(profile => <button key={profile.id} className={selected.id === profile.id ? "active" : ""} onClick={() => onSelect(profile.id)}>
        <span className="wallet-avatar"><WalletIcon name={profile.name} value={profile.icon} /></span><WalletSideName profile={profile} names={names} />
      </button>)}
      {canAdd && <button className="wallet-side-add" onClick={() => onSetup()}><Plus size={18} /> Add wallet</button>}
    </aside>}
    </div>
  </div>;
  return <div className="wallet-index-view">
    <section className="wallet-greeting">
      <Avatar avatarId={state.avatarId} name={state.profileName} hideName={state.hideName} />
      <div>
        <h2>{state.hideName ? "Welcome back" : `Hello, ${state.profileName}.`}</h2>
        <p>Total balance <strong>{displayBalance()}</strong>{!state.hideBalances && state.profiles.some(profile => profile.kind !== "phrase") && <small> Tracked addresses are not counted.</small>}</p>
      </div>
      {canAdd && <div className="wallet-greeting-actions">
        <button onClick={() => onSetup("create")}><span><Plus size={19} /></span>Create wallet</button>
        <button onClick={() => onSetup("import")}><span><Download size={18} /></span>Import wallet</button>
      </div>}
    </section>
    <section className="wallet-index-card">
      <div className="wallet-index-heading">
        <h2>My wallets</h2><span>{state.profiles.length}</span>
        {state.profiles.length > 0 && <div className="wallet-layout" role="group" aria-label="Wallets layout">
          <button type="button" className="icon-button" aria-label="Grid view" title="Grid view" aria-pressed={layout === "grid"} onClick={() => chooseLayout("grid")}><LayoutGrid size={17} /></button>
          <button type="button" className="icon-button" aria-label="List view" title="List view" aria-pressed={layout === "list"} onClick={() => chooseLayout("list")}><List size={18} /></button>
        </div>}
      </div>
      {state.profiles.length ? <div className={layout === "grid" ? "wallet-card-grid" : "wallet-card-list"}>
        {state.profiles.map(wallet => {
          const name = names.get(wallet.id) ?? wallet.name;
          const balance = displayBalance(wallet.id);
          const info = net && accounts.get(wallet.id)?.info;
          const votes = info && !accountDetails(info)?.voteUnavailable ? info.vote.length : null;
          const status = votes === null ? "Vote status unavailable" : votes === 0 ? "Not voting"
            : `Voting for ${votes} ${votes === 1 ? "validator" : "validators"}`;
          return <div key={wallet.id} className="wallet-card-item">
            <EditableIcon name={name} value={wallet.icon} theme={state.theme} onSave={value => onSaveIcon(wallet.id, value)} />
            <button type="button" className="wallet-card" onClick={() => onSelect(wallet.id)}
              aria-label={`${name} · ${KIND_LABEL[wallet.kind]} · ${balance}`}>
              <span className="wallet-card-copy">
                <strong>{name}</strong><small>{KIND_LABEL[wallet.kind]}</small>
                <WalletBalance value={balance} />
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
            {votes ? <button type="button" className="wallet-vote-status" aria-label={`${status} · ${name}`}
              onClick={() => onSelect(wallet.id, "walletVote")}>
              <Vote size={15} aria-hidden="true" />{status}<ArrowRight size={14} aria-hidden="true" />
            </button> : <span className="wallet-vote-status">{status}</span>}
          </div>;
        })}
        {canAdd && <button type="button" className="wallet-create" onClick={() => onSetup("create")}>
          <span><Plus size={19} aria-hidden="true" /></span>Create wallet
        </button>}
      </div> : <div className="wallet-card-empty">
        <span className="wallet-avatar large"><Wallet2 size={22} /></span>
        <div><strong>No wallets yet</strong><p>Create a wallet or import a recovery phrase with the buttons above.</p></div>
      </div>}
    </section>
  </div>;
}

function WalletOffline({ children }: { children: React.ReactNode }) {
  return <section className="simple-empty-page">
    <span className="simple-empty-icon"><WifiOff size={26} aria-hidden="true" /></span>
    <h2>Waiting for your network</h2>
    <p>{children}</p>
  </section>;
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

type LocalDataAction = { kind: "clearSettings" } | { kind: "deleteWallet"; wallet: WalletReference } | { kind: "deleteAllWallets" };

const DELETION_REFUSED = "Finish or close the open signing or recovery-phrase step first. Nothing was deleted.";

function profileWithout(profile: UserProfile, walletId: string): UserProfile {
  const wallets = profile.wallets.filter(wallet => wallet.id !== walletId);
  return { ...profile, wallets, selectedWalletId: profile.selectedWalletId === walletId ? wallets[0]?.id ?? null : profile.selectedWalletId };
}

function sharingFirstAddress(wallets: readonly WalletReference[], wallet: WalletReference): number {
  return wallet.kind === "phrase" && indexOf(wallet) === 0 ? wallets.filter(other => other.id !== wallet.id && firstAddressOf(other) === wallet.address).length : 0;
}

const DEVICE_RESETS: Readonly<Record<DeviceSetting, SettingReset>> = {
  sidebarLabels: { label: "Show labels", value: "Off" },
  devMode: { label: "Dev mode", value: "Off" },
  lockMinutes: { label: "Lock profile after", value: LOCK_CHOICES[DEFAULT_LOCK_MINUTES] },
  lockOnSleep: { label: "Lock on sleep or screen lock", value: "On" },
  calendar: { label: "Calendar", value: "ISO" },
  contactLayout: { label: "Contacts layout", value: "Grid" },
  walletLayout: { label: "Wallets layout", value: "Grid" },
};

function PersonalProfile({ state, onChange, onAppearance, onSwitchProfile }: {
  state: WalletView;
  onChange: (updater: (current: WalletView) => WalletView) => void;
  onAppearance: () => void;
  onSwitchProfile: () => void;
}) {
  const [profileDraft, setProfileDraft] = useState(state.profileName);
  useEffect(() => setProfileDraft(state.profileName), [state.profileName]);
  function saveProfile(event: FormEvent) {
    event.preventDefault();
    const name = profileDraft.trim();
    if (!name || name.length > 80) return;
    onChange(current => ({ ...current, profileName: name }));
  }
  return <section className="panel personal-profile" aria-labelledby="profile-title">
    <div className="profile-cover" aria-hidden="true" />
    <div className="personal-identity">
      <Avatar avatarId={state.avatarId} name={state.profileName} hideName={state.hideName} />
      <h2 id="profile-title">{state.profileName}</h2>
      <button className="text-link" onClick={onSwitchProfile}><Users size={16} /> Switch profile</button>
    </div>
    {state.hideName ? <p className="profile-name-hidden">Turn off Hide name in the profile menu to edit your name.</p>
      : <form className="profile-edit" onSubmit={saveProfile}>
      <label className="field"><span>Name</span><input maxLength={80} required value={profileDraft} onChange={event => setProfileDraft(localNameInput(event.target.value))} /></label>
      <button className="button button-secondary" disabled={!profileDraft.trim() || profileDraft.trim() === state.profileName} type="submit">Save</button>
    </form>}
    <div className="personal-appearance">
      <div><h3>Appearance</h3><p>{backgroundName(state.backgroundId)} background</p></div>
      <button className="button button-secondary" onClick={onAppearance}><Palette size={16} /> Customize</button>
    </div>
    {state.backgroundId !== "plain" && <BackgroundMotionToggle value={state.backgroundMotion} onChange={backgroundMotion => onChange(current => ({ ...current, backgroundMotion }))} />}
  </section>;
}

function PrivacySwitches({ state, onChange }: {
  state: WalletView;
  onChange: (updater: (current: WalletView) => WalletView) => void;
}) {
  return <>{(["hideName", "hideBalances"] as const).map(key =>
    <button key={key} type="button" role="switch" className="setting-row privacy-switch"
      aria-checked={state[key]} onClick={() => onChange(current => ({ ...current, [key]: !current[key] }))}>
      <strong>{key === "hideName" ? "Hide name" : "Hide balances"}</strong>
      <span className={`toggle${state[key] ? " on" : ""}`} aria-hidden="true"><span /></span>
    </button>)}</>;
}

function Settings({
  profileId,
  state,
  lockMinutes,
  onLockMinutes,
  systemLock,
  systemLockError,
  onSystemLock,
  calendar,
  onCalendar,
  onChange,
  onChangePassword,
  onLockProfile,
  onExport,
  onClearSettings,
  onDeleteAll,
  onReset,
  onChangeNetwork,
  networkLabel,
  localDataFocus,
  onLocalDataFocused,
  wallets,
}: {
  onChangeNetwork: () => void;
  networkLabel: string;
  profileId: string;
  state: WalletView;
  lockMinutes: LockPeriod;
  onLockMinutes: (minutes: LockPeriod) => void;
  systemLock: boolean;
  systemLockError: boolean;
  onSystemLock: (enabled: boolean) => void;
  calendar: CalendarMode;
  onCalendar: (mode: CalendarMode) => void;
  onChange: (updater: (current: WalletView) => WalletView) => void;
  onChangePassword: () => void;
  onLockProfile: () => void;
  onExport: () => void;
  onClearSettings: () => void;
  onDeleteAll: () => void;
  onReset: () => void;
  localDataFocus: boolean;
  onLocalDataFocused: () => void;
  wallets: Omit<SettingsWalletsProps, "wallets" | "offered">;
}) {
  const [updateCheck, setUpdateCheck] = useState<"idle" | "checking" | UpdateStatus>("idle");
  const [downloadsFailure, setDownloadsFailure] = useState("");
  const offered = usePhraseOffer(profileId, state.profiles);
  const localDataHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!localDataFocus) return;
    localDataHeading.current?.focus();
    onLocalDataFocused();
  }, [localDataFocus, onLocalDataFocused]);
  async function runUpdateCheck() {
    setUpdateCheck("checking");
    setUpdateCheck(await checkForUpdate());
  }
  const availability = notLiveNote();
  const relay = state.network.relay.replace(/^https?:\/\//, "").replace(/\/api$/, "");
  return <div className="settings-grid">
    <section className="panel settings-panel settings-display" aria-labelledby="settings-display">
      <div className="panel-head"><h2 id="settings-display"><Settings2 aria-hidden="true" size={19} /> Display &amp; privacy</h2></div>
      <div className="setting-row">
        <strong>Theme</strong>
        <div className="segmented" role="group" aria-label="Appearance">
          <button className={state.theme === "light" ? "selected" : ""} aria-pressed={state.theme === "light"} onClick={() => onChange(current => ({ ...current, theme: "light" }))}><Sun size={15} /> Light</button>
          <button className={state.theme === "dark" ? "selected" : ""} aria-pressed={state.theme === "dark"} onClick={() => onChange(current => ({ ...current, theme: "dark" }))}><Moon size={15} /> Dark</button>
        </div>
      </div>
      <div className="setting-row">
        <strong>Calendar</strong>
        <div className="segmented" role="group" aria-label="Calendar">
          <button type="button" className={calendar === "iso" ? "selected" : ""} aria-pressed={calendar === "iso"} onClick={() => onCalendar("iso")}>ISO</button>
          <button type="button" className={calendar === "ifc" ? "selected" : ""} aria-pressed={calendar === "ifc"} onClick={() => onCalendar("ifc")}>IFC</button>
        </div>
      </div>
      <PrivacySwitches state={state} onChange={onChange} />
    </section>

    <section className="panel settings-panel settings-security" aria-labelledby="settings-security">
      <div className="panel-head"><h2 id="settings-security"><ShieldCheck aria-hidden="true" size={19} /> Security</h2></div>
      {systemLockError && <p role="alert" className="flow-error">Sleep and screen lock could not be confirmed. Use Lock now before leaving this device.</p>}
      <LockSettings period={lockMinutes} onPeriod={onLockMinutes} systemLock={systemLock} onSystemLock={onSystemLock} />
      <div className="data-actions">
        <button type="button" className="button button-secondary" onClick={onChangePassword}><KeyRound size={16} /> Change profile password</button>
        <button type="button" className="button button-secondary" onClick={onLockProfile}><Lock size={16} /> Lock profile</button>
      </div>
    </section>

    <section className="panel settings-panel settings-network" aria-labelledby="settings-network">
      <div className="panel-head">
        <h2 id="settings-network"><Globe2 aria-hidden="true" size={19} /> Network</h2>
        <button className="text-link" onClick={onChangeNetwork}>Select network <ArrowRight size={15} /></button>
      </div>
      <div className="setting-row">
        <span className="setting-label"><strong>Current network</strong>{availability && <small>{availability}</small>}</span>
        <span className="settings-badge">{networkLabel}</span>
      </div>
      <div className="setting-row"><strong>Relay</strong><code>{relay}</code></div>
      <details className="settings-states">
        <summary><span className="setting-label"><strong>Connection states</strong><small>What each connection status in the top bar means.</small></span><ChevronDown size={17} aria-hidden="true" /></summary>
        <ConnectionStatesGuide />
      </details>
    </section>

    <section className="panel settings-panel settings-local" aria-labelledby="settings-local">
      <div className="panel-head"><h2 id="settings-local" ref={localDataHeading} tabIndex={-1}><Server aria-hidden="true" size={19} /> Local data</h2></div>
      <div className="settings-data-groups">
        <div>
          <h3>Export &amp; preferences</h3>
          <p className="settings-copy">Your profile password encrypts metadata and recovery phrases on this device. Enter it to export an unencrypted JSON file of this profile’s wallet references and contacts. Keystores and recovery phrases stay private.</p>
          <div className="data-actions">
            <button className="button button-secondary" onClick={onExport}><Download size={16} /> Export metadata</button>
            <button className="button button-secondary" onClick={onClearSettings}><RotateCcw size={16} /> Clear settings</button>
          </div>
        </div>
        <div className="settings-delete">
          <h3>Remove local data</h3>
          <p className="settings-copy">You can delete the wallets in this profile or clear every profile and its saved keys from this device. Back up your recovery phrases before continuing.</p>
          <div className="data-actions">
            <button className="button button-ghost danger-text" disabled={!state.profiles.length} onClick={onDeleteAll}><Trash2 size={16} /> Delete all wallets</button>
            <button className="button button-ghost danger-text" onClick={onReset}><Trash2 size={16} /> Clear all data</button>
          </div>
        </div>
      </div>
    </section>

    <section className="panel settings-panel settings-about" aria-labelledby="settings-about">
      <div className="panel-head"><h2 id="settings-about"><CircleHelp aria-hidden="true" size={19} /> About</h2></div>
      <div className="settings-version"><strong>IceRoot Wallet</strong><span>Version {APP_VERSION}</span></div>
      <div className="data-actions">
        <button type="button" className="button button-secondary" disabled={updateCheck === "checking"} onClick={() => { void runUpdateCheck(); }}>{updateCheck === "checking" ? "Checking…" : "Check for updates"}</button>
        {canOpenPages() && <button type="button" className="button button-ghost" onClick={() => { setDownloadsFailure(""); void openDownloadsReporting(setDownloadsFailure); }}>Downloads ↗</button>}
      </div>
      {downloadsFailure && <p className="settings-copy" role="alert">{downloadsFailure}</p>}
      {updateCheck !== "idle" && updateCheck !== "checking" && <div className="settings-copy" role="status">
        {updateCheck.state === "current" ? <p>You're up to date (v{APP_VERSION}).</p>
          : updateCheck.state === "available" ? (() => {
            const rel = updateCheck.verified;
            const primary = primaryInstaller(rel);
            return <>
              <p>Update available: v{updateCheck.version}. <button type="button" className="text-link" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting(primary, setDownloadsFailure); }}>Download update ↗</button></p>
              <details>
                <summary>Installers &amp; verification files ({rel.tag})</summary>
                <div className="data-actions">
                  {rel.installers.map(asset => <button key={asset.name} type="button" className="text-link" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting(asset, setDownloadsFailure); }}>{asset.name} ↗</button>)}
                  <button type="button" className="text-link" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting(rel.manifest, setDownloadsFailure); }}>{rel.manifest.name} ↗</button>
                  {rel.verification.map(asset => <button key={asset.name} type="button" className="text-link" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting(asset, setDownloadsFailure); }}>{asset.name} ↗</button>)}
                  <button type="button" className="text-link" onClick={() => { setDownloadsFailure(""); void openReleaseAssetReporting({ name: "release", url: rel.releaseUrl }, setDownloadsFailure); }}>Release notes ↗</button>
                </div>
                <small>Manifest SHA-256: <code>{rel.manifestSha256}</code></small>
              </details>
            </>;
          })()
          : <p>Could not check for updates right now.</p>}
      </div>}
    </section>
    <SettingsWallets {...wallets} wallets={state.profiles} offered={offered} />
  </div>;
}
