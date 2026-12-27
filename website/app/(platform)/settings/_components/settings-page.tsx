"use client";

import DataExportButton from "@/app/(platform)/_components/DataExportButton";
import { reportDiagnostic } from '@/lib/security/diagnostics';

import Link from "next/link";
import { useActionState, useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useFormStatus } from "react-dom";

import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import TurnstileWidget from "@/components/auth/TurnstileWidget";
import { PASSWORD_RESET_EMAIL_HINT_KEY } from "@/lib/auth/auth-messages";
import AiAssistantSettings from "@/app/(platform)/settings/_components/ai-assistant-settings";
import ConnectAI from "@/app/connect-ai/connect-ai";
import ConnectAISaker from "@/app/connect-ai/connect-ai-saker";
import { SELF_HOSTED } from "@/lib/self-hosted.mjs";
import type { ConnectAiPanelProps } from "@/lib/connect-ai/settings-panel";
import {
  Ban,
  Bot,
  CalendarClock,
  CheckCircle,
  Download,
  Eye,
  EyeOff,
  FileText,
  Globe2,
  Lock,
  Mail,
  RadioTower,
  Search,
  Shield,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  UserRound,
  Users,
  XCircle,
  type LucideIcon,
} from "lucide-react";

import {
  acceptFriendRequestSettingsAction,
  blockUserSettingsAction,
  cancelFriendRequestSettingsAction,
  declineFriendRequestSettingsAction,
  removeFriendSettingsAction,
  removeProfileAvatarSettingsAction,
  requestEmailChangeSettingsAction,
  requestPasswordResetSettingsAction,
  searchFriendCandidatesSettingsAction,
  sendFriendRequestSettingsAction,
  unblockUserSettingsAction,
  updatePreferencesSettingsAction,
  updateProfileSettingsAction,
  updateSettingsPrivacyAction,
  uploadProfileAvatarSettingsAction,
} from "@/app/(platform)/settings/actions";
import type {
  SettingsActionResult,
  SettingsConnectionUser,
  SettingsData,
  SettingsFriendSearchCandidate,
  SettingsFriendSearchState,
} from "@/lib/settings/types";
import {
  SETTINGS_ACTION_INITIAL_STATE,
  SETTINGS_FRIEND_SEARCH_INITIAL_STATE,
  normalizeFriendSearchQuery,
  PROFILE_DISPLAY_NAME_MAX_LENGTH,
} from "@/lib/settings/validation";

const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";
const recoverableSaveSubmitFailureMessage =
  "Connection changed before the save finished. Your changes are still on screen; check your network and try again.";
const recoverableFriendSearchFailureMessage =
  "Friend search was interrupted. Search one exact @handle, for example @riley, and try again.";
const exactHandleSearchOnlyMessage =
  "Search one exact @handle, for example @riley. Display-name, email, location, and multi-name search are not enabled.";

const sectionLinks = [
  { href: "#account", label: "Account", icon: Mail },
  { href: "#public-profile", label: "Public Profile", icon: UserRound },
  { href: "#preferences", label: "Preferences", icon: CalendarClock },
  { href: "#privacy", label: "Privacy", icon: Shield },
  { href: "#connections", label: "Friends", icon: Users },
  { href: "#ai-assistant", label: "AI & connections", icon: Bot },
  { href: "#data-deletion", label: "Data", icon: FileText },
];

function getInitials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase() || "S"
  );
}

function getAttachmentFilename(response: Response) {
  const disposition = response.headers.get("Content-Disposition") ?? response.headers.get("content-disposition") ?? "";
  const quotedMatch = disposition.match(/filename="([^"]+)"/i);
  const bareMatch = disposition.match(/filename=([^;]+)/i);
  const filename = (quotedMatch?.[1] ?? bareMatch?.[1] ?? "").trim();
  return (filename || "saker-athlete-profile.json").replace(/[\\/]/g, "-");
}

function SubmitButton({
  idleLabel,
  pending: pendingOverride,
  pendingLabel = "Saving...",
  tone = "primary",
}: {
  idleLabel: string;
  pending?: boolean;
  pendingLabel?: string;
  tone?: "primary" | "secondary" | "danger";
}) {
  const formStatus = useFormStatus();
  const pending = pendingOverride ?? formStatus.pending;
  const toneClass =
    tone === "danger"
      ? "border-red-400/30 bg-red-500/15 text-red-100 hover:bg-red-500/25"
      : tone === "secondary"
        ? "border-white/10 bg-white/[0.04] text-zinc-100 hover:bg-white/10"
        : "border-blue-400/40 bg-blue-500 text-white hover:bg-blue-400";

  return (
    <button
      type="submit"
      disabled={pending}
      className={`inline-flex min-h-10 items-center justify-center rounded-md border px-4 text-sm font-semibold transition-colors disabled:cursor-wait disabled:opacity-70 ${focusRing} ${toneClass}`}
    >
      {pending ? pendingLabel : idleLabel}
    </button>
  );
}

function ActionMessage({ state }: { state: SettingsActionResult }) {
  if (!state.message) return null;
  return (
    <p
      className={`mt-3 text-sm ${state.ok ? "text-emerald-300" : "text-red-300"}`}
      role={state.ok ? "status" : "alert"}
    >
      {state.message}
    </p>
  );
}

function clientHandledSaveFailure<S extends SettingsActionResult>(previousState: S, _formData?: FormData): S {
  return {
    ...previousState,
    ok: false,
    message: recoverableSaveSubmitFailureMessage,
  };
}

function clientHandledFriendSearchFailure(
  previousState: SettingsFriendSearchState,
  formData: FormData,
): SettingsFriendSearchState {
  const query = formTextFromFormData(formData, "query") || previousState.query;
  return {
    ...previousState,
    ok: false,
    message: recoverableFriendSearchFailureMessage,
    query,
    results: [],
  };
}

function invalidFriendSearchState(rawQuery: string): SettingsFriendSearchState {
  return {
    ok: false,
    message: exactHandleSearchOnlyMessage,
    query: rawQuery,
    results: [],
  };
}

function formTextFromFormData(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function logClientActionFailure(error: unknown) {
  reportDiagnostic('settings.submit', 'failed', error);
}

function useClientHandledSettingsAction<S extends SettingsActionResult>(
  action: (previousState: S, formData: FormData) => Promise<S>,
  initialState: S,
  onFailure: (previousState: S, formData: FormData) => S = clientHandledSaveFailure,
) {
  const [state, setState] = useState(initialState);
  const [pending, setPending] = useState(false);

  const runAction = useCallback(
    (formData: FormData) => {
      setPending(true);
      void action(state, formData)
        .then((nextState) => {
          setState(nextState);
        })
        .catch((error: unknown) => {
          logClientActionFailure(error);
          setState((previousState) => onFailure(previousState, formData));
        })
        .finally(() => {
          setPending(false);
        });
    },
    [action, onFailure, state],
  );

  return [state, runAction, pending, setState] as const;
}

function submitClientHandledForm(
  event: FormEvent<HTMLFormElement>,
  action: (formData: FormData) => void,
) {
  event.preventDefault();
  action(new FormData(event.currentTarget));
}

function submitFriendSearchForm(
  event: FormEvent<HTMLFormElement>,
  action: (formData: FormData) => void,
  setState: (state: SettingsFriendSearchState) => void,
) {
  event.preventDefault();
  const formData = new FormData(event.currentTarget);
  const rawQuery = formTextFromFormData(formData, "query");

  if (!normalizeFriendSearchQuery(rawQuery)) {
    setState(invalidFriendSearchState(rawQuery));
    return;
  }

  action(formData);
}

function SaveState({
  dirty,
  state,
}: {
  dirty: boolean;
  state: SettingsActionResult;
}) {
  if (dirty) {
    return (
      <span className="inline-flex min-h-8 items-center rounded-md border border-amber-300/20 bg-amber-300/10 px-2.5 text-xs font-semibold text-amber-100">
        Unsaved changes
      </span>
    );
  }

  if (!state.message) return null;

  return (
    <span
      className={[
        "inline-flex min-h-8 items-center rounded-md border px-2.5 text-xs font-semibold",
        state.ok
          ? "border-emerald-300/20 bg-emerald-300/10 text-emerald-100"
          : "border-red-300/20 bg-red-300/10 text-red-100",
      ].join(" ")}
    >
      {state.ok ? "Saved" : "Error"}
    </span>
  );
}

function ConnectAiPanel(props: ConnectAiPanelProps) {
  if (!props.onConnectionHost) {
    // Linking needs this account's sign-in on the connection site.
    return (
      <div>
        <h3 id="ai-connections-title" className="text-base font-semibold text-white">Connected assistants</h3>
        <p className="mt-1 text-sm leading-6 text-zinc-400">
          ChatGPT, Claude and other assistants are connected and managed on the main Saker app.
        </p>
        <a
          href={props.manageHref}
          className="mt-3 inline-flex min-h-11 items-center rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-white hover:bg-white/10"
        >
          Manage connected assistants
        </a>
      </div>
    );
  }
  if (props.mode === "saker") {
    return <ConnectAISaker embedded enabled={props.enabled} endpoint={props.endpoint} />;
  }
  return (
    <ConnectAI
      embedded
      enabled={props.enabled}
      targets={props.targets}
      endpoint={props.endpoint}
      status={props.status}
      reason={props.reason}
      initialClientId={props.initialClientId}
    />
  );
}

function Section({
  children,
  description,
  id,
  title,
}: {
  children: React.ReactNode;
  description?: string;
  id: string;
  title: string;
}) {
  return (
    <section id={id} className="scroll-mt-24 py-3">
      <div className="grid gap-5 xl:grid-cols-[260px_minmax(0,1fr)]">
        <div>
          <h2 className="text-lg font-semibold text-white">{title}</h2>
          {description ? <p className="mt-2 text-sm leading-6 text-zinc-500">{description}</p> : null}
        </div>
        <div className="min-w-0 rounded-lg border border-white/10 bg-[linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.02))] p-4">
          {children}
        </div>
      </div>
    </section>
  );
}

function Field({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-2 block text-xs uppercase text-zinc-500">{label}</span>
      {children}
    </label>
  );
}

function inputClass() {
  return `min-h-10 w-full rounded-md border border-white/10 bg-black/20 px-3 text-sm text-white placeholder:text-zinc-600 ${focusRing}`;
}

function selectClass() {
  return `min-h-10 w-full rounded-md border border-white/10 bg-black/20 px-3 text-sm text-white ${focusRing}`;
}

function textareaClass() {
  return `w-full rounded-md border border-white/10 bg-black/20 px-3 py-2 text-sm leading-6 text-white placeholder:text-zinc-600 ${focusRing}`;
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-b border-white/10 py-3 last:border-b-0">
      <span className="block text-xs uppercase text-zinc-500">{label}</span>
      <span className="mt-1 block break-words text-sm font-medium text-zinc-100">{value}</span>
    </div>
  );
}

function AvatarPreview({ avatarUrl, displayName }: { avatarUrl: string | null; displayName: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (avatarUrl && failedUrl !== avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={avatarUrl}
        onError={() => setFailedUrl(avatarUrl)}
        alt=""
        className="size-20 rounded-lg border border-white/10 object-cover"
      />
    );
  }

  return (
    <span className="grid size-20 place-items-center rounded-lg border border-white/10 bg-white/[0.06] text-xl font-bold text-white">
      {getInitials(displayName)}
    </span>
  );
}

function ConnectionAvatar({ user }: { user: SettingsConnectionUser }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (user.avatarUrl && failedUrl !== user.avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={user.avatarUrl} onError={() => setFailedUrl(user.avatarUrl)} alt="" className="size-10 rounded-md object-cover" />
    );
  }
  return (
    <span className="grid size-10 place-items-center rounded-md bg-white/[0.06] text-xs font-bold text-white">
      {getInitials(user.displayName)}
    </span>
  );
}

function ConnectionRow({
  actions,
  user,
}: {
  actions: React.ReactNode;
  user: SettingsConnectionUser;
}) {
  return (
    <li className="flex min-w-0 items-center justify-between gap-3 border-b border-white/10 py-3 last:border-b-0">
      <div className="flex min-w-0 items-center gap-3">
        <ConnectionAvatar user={user} />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">{user.displayName}</p>
          <p className="truncate text-xs text-zinc-500">
            {user.username ? `@${user.username}` : user.userId}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-2">{actions}</div>
    </li>
  );
}

function EmptyList({ label }: { label: string }) {
  return <p className="py-4 text-sm text-zinc-500">{label}</p>;
}

function SmallActionButton({
  children,
  icon: Icon,
  name,
  value,
  tone = "secondary",
}: {
  children: React.ReactNode;
  icon?: LucideIcon;
  name?: string;
  value?: string;
  tone?: "secondary" | "danger" | "primary";
}) {
  const { pending } = useFormStatus();
  const toneClass =
    tone === "danger"
      ? "border-red-400/30 text-red-100 hover:bg-red-500/15"
      : tone === "primary"
        ? "border-emerald-400/30 text-emerald-100 hover:bg-emerald-400/10"
        : "border-white/10 text-zinc-200 hover:bg-white/10";

  return (
    <button
      type="submit"
      name={name}
      value={value}
      disabled={pending}
      className={`inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border bg-white/[0.03] px-3 text-xs font-semibold transition-colors disabled:cursor-wait disabled:opacity-70 ${focusRing} ${toneClass}`}
    >
      {Icon ? <Icon className="size-3.5" aria-hidden={true} /> : null}
      {children}
    </button>
  );
}

function relationshipLabel(value: SettingsFriendSearchCandidate["relationshipState"]) {
  if (value === "friend") return "Friend";
  if (value === "incoming_request") return "Request received";
  if (value === "outgoing_request") return "Request sent";
  return "Available";
}

function SearchSubmitButton({ pending: pendingOverride }: { pending?: boolean }) {
  const formStatus = useFormStatus();
  const pending = pendingOverride ?? formStatus.pending;
  return (
    <button
      type="submit"
      disabled={pending}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-blue-400/40 bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-400 disabled:cursor-wait disabled:opacity-70 ${focusRing}`}
    >
      <Search className="size-4" aria-hidden={true} />
      {pending ? "Searching..." : "Search"}
    </button>
  );
}

export default function SakerSettingsPage({
  data,
  connectAi,
}: {
  data: SettingsData;
  connectAi?: ConnectAiPanelProps;
}) {
  const arenaEnabled = isArenaEnabled();
  const [profileState, profileAction, profilePending] = useClientHandledSettingsAction(
    updateProfileSettingsAction,
    SETTINGS_ACTION_INITIAL_STATE,
  );
  const [avatarState, uploadAvatarAction] = useActionState(uploadProfileAvatarSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [removeAvatarState, removeAvatarAction] = useActionState(removeProfileAvatarSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [preferencesState, preferencesAction, preferencesPending] = useClientHandledSettingsAction(
    updatePreferencesSettingsAction,
    SETTINGS_ACTION_INITIAL_STATE,
  );
  const [privacyState, privacyAction, privacyPending] = useClientHandledSettingsAction(
    updateSettingsPrivacyAction,
    SETTINGS_ACTION_INITIAL_STATE,
  );
  const [passwordState, passwordAction] = useActionState(requestPasswordResetSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [emailState, emailAction] = useActionState(requestEmailChangeSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [friendSearchState, friendSearchAction, friendSearchPending, setFriendSearchState] = useClientHandledSettingsAction(
    searchFriendCandidatesSettingsAction,
    SETTINGS_FRIEND_SEARCH_INITIAL_STATE,
    clientHandledFriendSearchFailure,
  );
  const [sendFriendState, sendFriendAction] = useActionState(sendFriendRequestSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [acceptFriendState, acceptFriendAction] = useActionState(acceptFriendRequestSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [declineFriendState, declineFriendAction] = useActionState(declineFriendRequestSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [cancelFriendState, cancelFriendAction] = useActionState(cancelFriendRequestSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [removeFriendState, removeFriendAction] = useActionState(removeFriendSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [blockState, blockAction] = useActionState(blockUserSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [unblockState, unblockAction] = useActionState(unblockUserSettingsAction, SETTINGS_ACTION_INITIAL_STATE);
  const [exportState, setExportState] = useState<SettingsActionResult>(SETTINGS_ACTION_INITIAL_STATE);
  const [exporting, setExporting] = useState(false);
  const [profileDirty, setProfileDirty] = useState(false);
  const [preferencesDirty, setPreferencesDirty] = useState(false);
  const [privacyDirty, setPrivacyDirty] = useState(false);
  // One security check at a time: each form shows its own check only once
  // the person starts using that form, not two stacked boxes on page load.
  const [emailChangeStarted, setEmailChangeStarted] = useState(false);
  const [passwordResetStarted, setPasswordResetStarted] = useState(false);

  const connectionState = useMemo(
    () =>
      [
        sendFriendState,
        acceptFriendState,
        declineFriendState,
        cancelFriendState,
        removeFriendState,
        blockState,
        unblockState,
      ].find((state) => state.message) ?? SETTINGS_ACTION_INITIAL_STATE,
    [
      sendFriendState,
      acceptFriendState,
      declineFriendState,
      cancelFriendState,
      removeFriendState,
      blockState,
      unblockState,
    ],
  );

  useEffect(() => {
    if (profileState.message && profileState.ok) setProfileDirty(false);
  }, [profileState]);

  useEffect(() => {
    if (preferencesState.message && preferencesState.ok) setPreferencesDirty(false);
  }, [preferencesState]);

  useEffect(() => {
    if (privacyState.message && privacyState.ok) setPrivacyDirty(false);
  }, [privacyState]);

  async function exportAthleteProfile() {
    setExporting(true);
    setExportState(SETTINGS_ACTION_INITIAL_STATE);
    try {
      const response = await fetch("/api/athlete-profile/export", {
        method: "POST",
        credentials: "include",
      });

      if (!response.ok) {
        throw new Error("Export failed");
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = getAttachmentFilename(response);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      const partial = response.headers.get("X-Saker-Export-Status") === "partial";
      setExportState({ ok: !partial, message: partial
        ? "Downloaded an incomplete profile. Some data could not be loaded; check data_quality notes or retry the export."
        : "Athlete profile export downloaded." });
    } catch {
      setExportState({ ok: false, message: "Unable to export athlete profile right now." });
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="hidden xl:block">
        <nav className="sticky top-24 space-y-1" aria-label="Settings sections">
          {sectionLinks.map(({ href, label, icon: Icon }) => (
            <a
              key={href}
              href={href}
              className={`flex min-h-10 items-center gap-3 rounded-md px-3 text-sm font-medium text-zinc-400 transition-colors hover:bg-white/5 hover:text-white ${focusRing}`}
            >
              <Icon className="size-4" aria-hidden="true" />
              <span>{label}</span>
            </a>
          ))}
        </nav>
      </aside>

      <div className="min-w-0">
        <header className="mb-8">
          <p className="text-xs uppercase text-blue-300">Settings</p>
          <h1 className="mt-2 text-3xl font-semibold text-white">Account and privacy controls</h1>
        </header>

        <Section id="account" title="Account" description="Email, password recovery, and account status.">
          <div className="grid gap-5 2xl:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
            <div className="space-y-4">
              <form
                action={emailAction}
                className="space-y-4"
                onFocus={() => {
                  setEmailChangeStarted(true);
                  setPasswordResetStarted(false);
                }}
              >
                <Field label="Email">
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    defaultValue={data.account.pendingEmail ?? data.account.email ?? ""}
                    className={inputClass()}
                  />
                </Field>
                <Field label="Current password">
                  <input
                    name="current_password"
                    type="password"
                    autoComplete="current-password"
                    required
                    maxLength={256}
                    className={inputClass()}
                  />
                </Field>
                {emailChangeStarted ? <TurnstileWidget /> : null}
                <div className="flex flex-wrap gap-3">
                  <SubmitButton idleLabel="Send verification" pendingLabel="Sending..." />
                </div>
                <ActionMessage state={emailState} />
              </form>

              <form action={passwordAction} className="space-y-3">
                {passwordResetStarted ? (
                  <>
                    <TurnstileWidget />
                    <div className="flex flex-wrap gap-3">
                      <SubmitButton idleLabel="Send reset code" pendingLabel="Sending..." tone="secondary" />
                      <button
                        type="button"
                        onClick={() => setPasswordResetStarted(false)}
                        className={`inline-flex min-h-10 items-center rounded-md px-3 text-sm font-medium text-zinc-400 hover:text-white ${focusRing}`}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setPasswordResetStarted(true);
                      setEmailChangeStarted(false);
                    }}
                    className={`inline-flex min-h-10 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 ${focusRing}`}
                  >
                    Reset password
                  </button>
                )}
                <ActionMessage state={passwordState} />
                {passwordState.ok ? (
                  <Link
                    href="/auth/reset-password?mode=code"
                    prefetch={false}
                    onClick={() => {
                      try {
                        if (data.account.email) window.sessionStorage.setItem(PASSWORD_RESET_EMAIL_HINT_KEY, data.account.email);
                      } catch { /* The code page asks for the address instead. */ }
                    }}
                    className={`inline-flex min-h-10 items-center rounded-md bg-blue-500 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-400 ${focusRing}`}
                  >
                    Enter reset code
                  </Link>
                ) : null}
              </form>
            </div>

            <div className="rounded-lg border border-white/10 bg-white/[0.03] px-4">
              <StatRow label="Current email" value={data.account.email ?? "Not available"} />
              <StatRow label="Pending email" value={data.account.pendingEmail ?? "None"} />
              <StatRow label="Email status" value={data.account.emailConfirmedAt ? "Verified" : "Unverified"} />
              <StatRow label="Member since" value={data.account.createdAtLabel} />
              <StatRow label="Last sign in" value={data.account.lastSignInAtLabel} />
            </div>
          </div>
        </Section>

        <Section id="public-profile" title="Public Profile" description="Profile identity, visibility, and athlete details.">
          <div className="space-y-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
              <AvatarPreview avatarUrl={data.profile.avatarUrl} displayName={data.profile.displayName} />
              <div className="min-w-0 flex-1 space-y-3">
                <form action={uploadAvatarAction} className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <input
                    type="file"
                    name="avatar"
                    aria-label="Choose a new avatar picture"
                    accept="image/png,image/jpeg,image/webp"
                    className={`min-h-10 min-w-0 flex-1 rounded-md border border-white/10 bg-black/20 px-3 py-2 text-sm text-zinc-300 file:mr-3 file:rounded-md file:border-0 file:bg-white/10 file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-white ${focusRing}`}
                  />
                  <SubmitButton idleLabel="Upload" pendingLabel="Uploading..." />
                </form>
                <form action={removeAvatarAction}>
                  <SubmitButton idleLabel="Remove avatar" pendingLabel="Removing..." tone="secondary" />
                </form>
                <ActionMessage state={avatarState.message ? avatarState : removeAvatarState} />
              </div>
            </div>

            <form
              className="space-y-5"
              onChange={() => setProfileDirty(true)}
              onSubmit={(event) => submitClientHandledForm(event, profileAction)}
            >
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Display name">
                  <input name="display_name" defaultValue={data.profile.displayName} maxLength={PROFILE_DISPLAY_NAME_MAX_LENGTH} className={inputClass()} />
                </Field>
                <Field label="Username">
                  <input name="username" defaultValue={data.profile.username ?? ""} pattern="[a-z0-9_]{3,24}" className={inputClass()} />
                </Field>
              </div>

              <Field label="Bio">
                <textarea name="bio" defaultValue={data.profile.bio} maxLength={300} rows={4} className={textareaClass()} />
              </Field>

              <div className="rounded-lg border border-white/10 bg-black/15 p-4">
                <p className="text-sm font-semibold text-white">Athlete details</p>
                <p className="mt-1 text-xs leading-5 text-zinc-500">
                  Optional profile context. Leave blank unless it is useful for your account.
                </p>
                <div className="mt-4 grid gap-4 md:grid-cols-3">
                  <Field label="Sex">
                    <select name="sex" defaultValue={data.profile.sex ?? ""} className={selectClass()}>
                      <option value="">Not set</option>
                      <option value="male">Male</option>
                      <option value="female">Female</option>
                      <option value="other">Other</option>
                      <option value="prefer_not_to_say">Prefer not to say</option>
                    </select>
                  </Field>
                  <Field label="Date of birth">
                    <input name="date_of_birth" type="date" defaultValue={data.profile.dateOfBirth ?? ""} className={inputClass()} />
                  </Field>
                  <Field label="Location">
                    <input name="location" defaultValue={data.profile.location} maxLength={120} className={inputClass()} />
                  </Field>
                  <Field label="Height (cm)">
                    <input
                      name="height_cm"
                      type="number"
                      min={50}
                      max={260}
                      step="0.1"
                      defaultValue={data.profile.heightCm ?? ""}
                      className={inputClass()}
                    />
                  </Field>
                </div>
              </div>

              <div className="rounded-lg border border-white/10 bg-black/15 p-4">
                <p className="text-sm font-semibold text-white">Training context</p>
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <Field label="Goals">
                    <textarea
                      name="manual_goals"
                      defaultValue={data.profile.manualContext.goals}
                      maxLength={2000}
                      rows={3}
                      className={textareaClass()}
                    />
                  </Field>
                  <Field label="Injuries / limitations">
                    <textarea
                      name="manual_injuries_limitations"
                      defaultValue={data.profile.manualContext.injuriesLimitations}
                      maxLength={2000}
                      rows={3}
                      className={textareaClass()}
                    />
                  </Field>
                  <Field label="Schedule constraints">
                    <textarea
                      name="manual_training_schedule_constraints"
                      defaultValue={data.profile.manualContext.trainingScheduleConstraints}
                      maxLength={2000}
                      rows={3}
                      className={textareaClass()}
                    />
                  </Field>
                  <Field label="Equipment constraints">
                    <textarea
                      name="manual_equipment_constraints"
                      defaultValue={data.profile.manualContext.equipmentConstraints}
                      maxLength={2000}
                      rows={3}
                      className={textareaClass()}
                    />
                  </Field>
                  <Field label="Coach notes">
                    <textarea
                      name="manual_coach_notes"
                      defaultValue={data.profile.manualContext.coachNotes}
                      maxLength={2000}
                      rows={3}
                      className={textareaClass()}
                    />
                  </Field>
                  <Field label="Experience level">
                    <input
                      name="manual_experience_level"
                      defaultValue={data.profile.manualContext.experienceLevel}
                      maxLength={80}
                      className={inputClass()}
                    />
                  </Field>
                </div>
              </div>

              <label className="flex items-center justify-between gap-4 rounded-lg border border-white/10 bg-white/[0.03] p-4">
                <span className="flex min-w-0 items-center gap-3">
                  {data.profile.isPublic ? (
                    <Eye className="size-5 text-emerald-300" aria-hidden="true" />
                  ) : (
                    <EyeOff className="size-5 text-zinc-400" aria-hidden="true" />
                  )}
                  <span>
                    <span className="block text-sm font-semibold text-white">Public profile</span>
                    <span className="block text-xs text-zinc-500">Friends (people you follow who also follow you back) can still see a private profile. Off by default.</span>
                  </span>
                </span>
                <input
                  type="checkbox"
                  name="is_public"
                  defaultChecked={data.profile.isPublic}
                  className="size-5 rounded border-white/20 bg-black/30 text-blue-500"
                />
              </label>

              <div className="flex flex-wrap items-center gap-3">
                <SubmitButton idleLabel="Save profile" pending={profilePending} />
                <SaveState dirty={profileDirty} state={profileState} />
              </div>
              <ActionMessage state={profileState} />
            </form>
          </div>
        </Section>

        <Section id="preferences" title="Preferences" description="Units, timezone, and display format.">
          <form
            className="space-y-5"
            onChange={() => setPreferencesDirty(true)}
            onSubmit={(event) => submitClientHandledForm(event, preferencesAction)}
          >
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Timezone">
                <input name="timezone" defaultValue={data.preferences.timezone} className={inputClass()} />
              </Field>
              <Field label="Unit system">
                <select name="unit_system" defaultValue={data.preferences.unitSystem} className={selectClass()}>
                  <option value="imperial">Imperial</option>
                  <option value="metric">Metric</option>
                </select>
              </Field>
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Weight">
                <select name="weight_unit" defaultValue={data.preferences.weightUnit} className={selectClass()}>
                  <option value="lbs">Pounds</option>
                  <option value="kg">Kilograms</option>
                </select>
              </Field>
              <Field label="Distance">
                <select name="distance_unit" defaultValue={data.preferences.distanceUnit} className={selectClass()}>
                  <option value="mi">Miles</option>
                  <option value="km">Kilometers</option>
                </select>
              </Field>
              <Field label="Height">
                <select name="height_unit" defaultValue={data.preferences.heightUnit} className={selectClass()}>
                  <option value="ft_in">Feet/inches</option>
                  <option value="cm">Centimeters</option>
                </select>
              </Field>
            </div>

            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Temperature">
                <select name="temperature_unit" defaultValue={data.preferences.temperatureUnit} className={selectClass()}>
                  <option value="F">Fahrenheit</option>
                  <option value="C">Celsius</option>
                </select>
              </Field>
              <Field label="Date format">
                <select name="date_format" defaultValue={data.preferences.dateFormat} className={selectClass()}>
                  <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                  <option value="MM/DD/YYYY">MM/DD/YYYY</option>
                  <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                </select>
              </Field>
              <Field label="Effort mode">
                <select name="preferred_effort_mode" defaultValue={data.preferences.preferredEffortMode} className={selectClass()}>
                  <option value="none">None</option>
                  <option value="rpe">RPE</option>
                  <option value="rir">RIR</option>
                </select>
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton idleLabel="Save preferences" pending={preferencesPending} />
              <SaveState dirty={preferencesDirty} state={preferencesState} />
            </div>
            <ActionMessage state={preferencesState} />
          </form>
        </Section>

        <Section id="privacy" title="Privacy" description={arenaEnabled ? "Activity, Performance, and Arena visibility controls." : "Activity and Performance visibility controls."}>
          <form
            className="space-y-5"
            onChange={() => setPrivacyDirty(true)}
            onSubmit={(event) => submitClientHandledForm(event, privacyAction)}
          >
            <div>
              <h3 className="text-sm font-semibold text-white">Activity details</h3>
              <p className="mt-1 text-xs leading-5 text-zinc-500">
                Who else sees the distance, duration, calories, best efforts and PR badges of your activities.
                Private: only you. Friends: people you follow who also follow you back. Followers: anyone
                whose follow is accepted (pending requests and blocked accounts never count). Public: anyone
                signed in to Saker. New accounts start on Followers.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { value: "private", label: "Private", icon: Lock },
                { value: "friends", label: "Friends", icon: Users },
                { value: "followers", label: "Followers", icon: UserCheck },
                { value: "public", label: "Public", icon: Globe2 },
              ].map(({ value, label, icon: Icon }) => (
                <label key={value} className="flex min-h-14 items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-4">
                  <input
                    type="radio"
                    name="activity_visibility"
                    value={value}
                    defaultChecked={data.privacy.activityVisibility === value}
                    className="size-4 border-white/20 bg-black/30 text-blue-500"
                  />
                  <Icon className="size-4 text-zinc-400" aria-hidden="true" />
                  <span className="text-sm font-semibold text-white">{label}</span>
                </label>
              ))}
            </div>

            <div className="rounded-lg border border-white/10 bg-white/[0.03] p-4">
              <div>
                <h3 className="text-sm font-semibold text-white">Athlete stats visibility</h3>
                <p className="mt-1 text-xs leading-5 text-zinc-500">
                  Who can see the categories you switch on below: Private (only you), Friends (people you
                  follow who also follow you back), Followers (anyone whose follow is accepted) or Public. A
                  category is shown to others only when its switch is on and the viewer is in this audience;
                  hidden values are left out of your posts, profile, comparisons and leaderboards. New accounts
                  start on Followers with only Heart-rate data switched on. You always see all of your own data.
                </p>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  { value: "private", label: "Private", icon: Lock },
                  { value: "friends", label: "Friends", icon: Users },
                  { value: "followers", label: "Followers", icon: UserCheck },
                  { value: "public", label: "Public", icon: Globe2 },
                ].map(({ value, label, icon: Icon }) => (
                  <label key={`athlete-${value}`} className="flex min-h-12 items-center gap-3 rounded-lg border border-white/10 bg-black/20 px-4">
                    <input
                      type="radio"
                      name="athlete_stats_visibility"
                      value={value}
                      defaultChecked={data.privacy.athleteStatsVisibility === value}
                      className="size-4 border-white/20 bg-black/30 text-blue-500"
                    />
                    <Icon className="size-4 text-zinc-400" aria-hidden="true" />
                    <span className="text-sm font-semibold text-white">{label}</span>
                  </label>
                ))}
              </div>
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {[
                  ["share_attribute_ratings", "Attribute ratings", data.privacy.shareAttributeRatings],
                  ["share_run_performances", "Run performances", data.privacy.shareRunPerformances],
                  ["share_lift_numbers", "Lift numbers", data.privacy.shareLiftNumbers],
                  ["share_bodyweight", "Bodyweight", data.privacy.shareBodyweight],
                  ["share_heart_rate", "Heart-rate data", data.privacy.shareHeartRate],
                  ["share_training_history", "Training history", data.privacy.shareTrainingHistory],
                ].map(([name, label, checked]) => (
                  <label key={String(name)} className="flex items-center justify-between gap-3 rounded-md border border-white/10 bg-black/20 px-3 py-3">
                    <span className="text-sm text-zinc-300">{String(label)}</span>
                    <input
                      type="checkbox"
                      name={String(name)}
                      defaultChecked={Boolean(checked)}
                      className="size-5 rounded border-white/20 bg-black/30 text-blue-500"
                    />
                  </label>
                ))}
              </div>
            </div>

            {arenaEnabled ? (
              <>
                <label className="flex items-center justify-between gap-4 rounded-lg border border-white/10 bg-white/[0.03] p-4">
                  <span className="flex min-w-0 items-center gap-3">
                    <RadioTower className="size-5 text-emerald-300" aria-hidden="true" />
                    <span>
                      <span className="block text-sm font-semibold text-white">Show Arena active status to friends</span>
                      <span className="block text-xs leading-5 text-zinc-500">Off by default. No high-frequency presence is stored here.</span>
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    name="arena_presence_visible"
                    defaultChecked={data.privacy.arenaPresenceVisible}
                    className="size-5 rounded border-white/20 bg-black/30 text-blue-500"
                  />
                </label>

                <label className="flex items-center justify-between gap-4 rounded-lg border border-white/10 bg-white/[0.03] p-4">
                  <span className="flex min-w-0 items-center gap-3">
                    <Users className="size-5 text-blue-300" aria-hidden="true" />
                    <span>
                      <span className="block text-sm font-semibold text-white">Allow friends to invite me to Arena rooms</span>
                      <span className="block text-xs leading-5 text-zinc-500">Arena quick invites will use this in the P1-B room flow.</span>
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    name="allow_friends_arena_invites"
                    defaultChecked={data.privacy.allowFriendsArenaInvites}
                    className="size-5 rounded border-white/20 bg-black/30 text-blue-500"
                  />
                </label>
              </>
            ) : null}

            <label className="flex items-center justify-between gap-4 rounded-lg border border-white/10 bg-white/[0.03] p-4">
              <span className="flex min-w-0 items-center gap-3">
                <Search className="size-5 text-zinc-300" aria-hidden="true" />
                <span>
                  <span className="block text-sm font-semibold text-white">Allow friend search by handle</span>
                  <span className="block text-xs leading-5 text-zinc-500">
                    Anyone signed in to Saker can find you in the app by your exact @handle. With this on, people
                    can also find you here by your exact @handle, and you appear when they search part of a name
                    or handle (public profiles always do). Off by default. Email lookup is not enabled.
                  </span>
                </span>
              </span>
              <input
                type="checkbox"
                name="allow_friend_search_by_handle"
                defaultChecked={data.privacy.allowFriendSearchByHandle}
                className="size-5 rounded border-white/20 bg-black/30 text-blue-500"
              />
            </label>

            <p className="text-xs leading-5 text-zinc-500">
              Performance visibility is enforced independently for each data category. Defaults stay private and off until you opt in.
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton idleLabel="Save privacy" pending={privacyPending} />
              <SaveState dirty={privacyDirty} state={privacyState} />
            </div>
            <ActionMessage state={privacyState} />
          </form>
        </Section>

        <Section id="connections" title="Friends & Safety" description="Find people, follow requests, friends, and blocked accounts.">
          <div className="space-y-6">
            <ActionMessage state={connectionState} />

            <div className="rounded-lg border border-white/10 bg-black/15 p-4">
              <h3 className="text-sm font-semibold text-white">Find people</h3>
              <form
                className="mt-3 flex flex-col gap-3 sm:flex-row"
                onSubmit={(event) => submitFriendSearchForm(event, friendSearchAction, setFriendSearchState)}
              >
                <input
                  name="query"
                  aria-label="Friend search"
                  defaultValue={friendSearchState.query}
                  placeholder="@handle"
                  className={inputClass()}
                />
                <SearchSubmitButton pending={friendSearchPending} />
              </form>
              <ActionMessage state={friendSearchState} />

              {friendSearchState.results.length > 0 ? (
                <ul className="mt-4 border-t border-white/10">
                  {friendSearchState.results.map((candidate) => (
                    <ConnectionRow
                      key={candidate.userId}
                      user={{
                        requestId: candidate.requestId,
                        userId: candidate.userId,
                        username: candidate.username,
                        displayName: candidate.displayName,
                        avatarUrl: candidate.avatarUrl,
                        createdAt: null,
                      }}
                      actions={
                        <>
                          <span className="inline-flex min-h-9 items-center rounded-md border border-white/10 bg-white/[0.03] px-3 text-xs font-semibold text-zinc-300">
                            {relationshipLabel(candidate.relationshipState)}
                          </span>
                          {candidate.relationshipState === "none" ? (
                            <form action={sendFriendAction}>
                              <input type="hidden" name="target_id" value={candidate.userId} />
                              <SmallActionButton tone="primary" icon={UserPlus}>Add</SmallActionButton>
                            </form>
                          ) : null}
                          {candidate.relationshipState === "incoming_request" && candidate.requestId ? (
                            <form action={acceptFriendAction}>
                              <input type="hidden" name="request_id" value={candidate.requestId} />
                              <SmallActionButton tone="primary" icon={CheckCircle}>Accept</SmallActionButton>
                            </form>
                          ) : null}
                          {candidate.relationshipState === "outgoing_request" && candidate.requestId ? (
                            <form action={cancelFriendAction}>
                              <input type="hidden" name="request_id" value={candidate.requestId} />
                              <SmallActionButton icon={XCircle}>Cancel</SmallActionButton>
                            </form>
                          ) : null}
                          {candidate.relationshipState === "friend" ? (
                            <form action={removeFriendAction}>
                              <input type="hidden" name="target_id" value={candidate.userId} />
                              <SmallActionButton icon={UserMinus}>Remove</SmallActionButton>
                            </form>
                          ) : null}
                          <form action={blockAction}>
                            <input type="hidden" name="target_id" value={candidate.userId} />
                            <SmallActionButton tone="danger" icon={Ban}>Block</SmallActionButton>
                          </form>
                        </>
                      }
                    />
                  ))}
                </ul>
              ) : null}
            </div>

            <div>
              <h3 className="text-sm font-semibold text-white">Follow requests</h3>
              <ul className="mt-2 border-t border-white/10">
                {data.connections.incomingRequests.length === 0 ? (
                  <EmptyList label="No incoming follow requests." />
                ) : (
                  data.connections.incomingRequests.map((user) => (
                    <ConnectionRow
                      key={user.requestId ?? user.userId}
                      user={user}
                      actions={
                        <>
                          <form action={acceptFriendAction}>
                            <input type="hidden" name="request_id" value={user.requestId ?? ""} />
                            <SmallActionButton tone="primary" icon={CheckCircle}>Accept</SmallActionButton>
                          </form>
                          <form action={declineFriendAction}>
                            <input type="hidden" name="request_id" value={user.requestId ?? ""} />
                            <SmallActionButton icon={XCircle}>Decline</SmallActionButton>
                          </form>
                          <form action={blockAction}>
                            <input type="hidden" name="target_id" value={user.userId} />
                            <SmallActionButton tone="danger" icon={Ban}>Block</SmallActionButton>
                          </form>
                        </>
                      }
                    />
                  ))
                )}
              </ul>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <div>
                <h3 className="text-sm font-semibold text-white">Requests you sent</h3>
                <ul className="mt-2 border-t border-white/10">
                  {data.connections.outgoingRequests.length === 0 ? (
                    <EmptyList label="No outgoing follow requests." />
                  ) : (
                    data.connections.outgoingRequests.map((user) => (
                      <ConnectionRow
                        key={user.requestId ?? user.userId}
                        user={user}
                        actions={
                          <>
                            <form action={cancelFriendAction}>
                              <input type="hidden" name="request_id" value={user.requestId ?? ""} />
                              <SmallActionButton icon={XCircle}>Cancel</SmallActionButton>
                            </form>
                            <form action={blockAction}>
                              <input type="hidden" name="target_id" value={user.userId} />
                              <SmallActionButton tone="danger" icon={Ban}>Block</SmallActionButton>
                            </form>
                          </>
                        }
                      />
                    ))
                  )}
                </ul>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-white">Current friends</h3>
                <ul className="mt-2 border-t border-white/10">
                  {data.connections.friends.length === 0 ? (
                    <EmptyList label="No friends yet." />
                  ) : (
                    data.connections.friends.map((user) => (
                      <ConnectionRow
                        key={user.followId ?? user.userId}
                        user={user}
                        actions={
                          <>
                            <form action={removeFriendAction}>
                              <input type="hidden" name="target_id" value={user.userId} />
                              <SmallActionButton icon={UserMinus}>Remove</SmallActionButton>
                            </form>
                            <form action={blockAction}>
                              <input type="hidden" name="target_id" value={user.userId} />
                              <SmallActionButton tone="danger" icon={Ban}>Block</SmallActionButton>
                            </form>
                          </>
                        }
                      />
                    ))
                  )}
                </ul>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-semibold text-white">Blocked accounts</h3>
              <ul className="mt-2 border-t border-white/10">
                {data.connections.blockedUsers.length === 0 ? (
                  <EmptyList label="No blocked accounts." />
                ) : (
                  data.connections.blockedUsers.map((user) => (
                    <ConnectionRow
                      key={user.userId}
                      user={user}
                      actions={
                        <form action={unblockAction}>
                          <input type="hidden" name="target_id" value={user.userId} />
                          <SmallActionButton icon={CheckCircle}>Unblock</SmallActionButton>
                        </form>
                      }
                    />
                  ))
                )}
              </ul>
            </div>
          </div>
        </Section>

        <Section
          id="ai-assistant"
          title="AI & connections"
          description={
            SELF_HOSTED
              ? "Chat in Saker with your own OpenAI, Anthropic or Gemini key, or this server's built-in AI when it has one."
              : "Chat in Saker with your own OpenAI, Anthropic or Gemini key, or connect ChatGPT, Claude or another assistant to your Saker account."
          }
        >
          <div className="space-y-6">
            <div>
              <h3 className="mb-3 text-base font-semibold text-white">In-app assistant</h3>
              <AiAssistantSettings />
            </div>
            {connectAi && !SELF_HOSTED ? (
              <div id="ai-connections" aria-labelledby="ai-connections-title" className="scroll-mt-24 border-t border-white/10 pt-6">
                <ConnectAiPanel {...connectAi} />
              </div>
            ) : null}
          </div>
        </Section>

        <Section id="data-deletion" title="Data & Deletion" description="Download your data, review policy pages, or delete the account.">
          <div className="space-y-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <button
                type="button"
                disabled={exporting}
                onClick={() => void exportAthleteProfile()}
                className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 disabled:cursor-wait disabled:opacity-70 ${focusRing}`}
              >
                <Download className="size-4" aria-hidden="true" />
                {exporting ? "Exporting..." : "Export athlete profile"}
              </button>
              {SELF_HOSTED ? (
              <Link
                href="/about-server"
                className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 ${focusRing}`}
              >
                <FileText className="size-4" aria-hidden="true" />
                About this server
              </Link>
              ) : (
              <>
              <Link
                href="/privacy-policy"
                className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 ${focusRing}`}
              >
                <FileText className="size-4" aria-hidden="true" />
                Privacy policy
              </Link>
              <Link
                href="/terms-of-service"
                className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 ${focusRing}`}
              >
                <CheckCircle className="size-4" aria-hidden="true" />
                Terms
              </Link>
              </>
              )}
            </div>
            <ActionMessage state={exportState} />
            <DataExportButton
              className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 disabled:cursor-wait disabled:opacity-70 ${focusRing}`}
            />
            <p className="text-sm text-zinc-500">
              The athlete profile is a summary for coaches and AI assistants. &quot;Download all my data&quot; is every record your account holds and your photos, as one ZIP file.
            </p>

            <div className="rounded-lg border border-red-400/30 bg-red-500/10 p-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-red-100">
                <Trash2 className="size-4" aria-hidden="true" />
                Danger zone
              </h3>
              <Link
                href="/delete-account"
                className={`mt-4 inline-flex min-h-10 items-center justify-center rounded-md border border-red-400/30 bg-red-500/15 px-4 text-sm font-semibold text-red-50 transition-colors hover:bg-red-500/25 ${focusRing}`}
              >
                Delete account
              </Link>
            </div>
          </div>
        </Section>
      </div>
    </div>
  );
}
