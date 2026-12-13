"use client";

import Link from "next/link";
import { SELF_HOSTED } from "@/lib/self-hosted.mjs";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

import {
  ACTIVITY_OPTIONS,
  DEFAULT_TRAINING_START,
  DISPLAY_NAME_MAX_LENGTH,
  SEX_OPTIONS,
  USERNAME_PATTERN,
  estimateMaxHeartRate,
  languageForLocale,
  unitSystemForLocale,
  type PrivacyPreset,
} from "@/lib/onboarding/rules";
import type { OnboardingModules, OnboardingProfile } from "@/lib/onboarding/state";
import {
  checkUsernameAvailability,
  completeOnboarding,
  saveAboutStep,
  saveModulesStep,
  savePrivacyStep,
  saveProfileStep,
  type OnboardingStepResult,
  type UsernameCheck,
} from "./actions";

const initial: OnboardingStepResult = { message: "" };
const inputClass = "w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm";
const labelClass = "block text-sm font-medium text-builder-text";
const hintClass = "mt-1 block text-xs text-builder-muted";

function Intro({ children }: { children: React.ReactNode }) {
  return <p className="text-sm leading-6 text-builder-muted">{children}</p>;
}

function ErrorText({ result }: { result: OnboardingStepResult }) {
  return result.message ? (
    <p role="alert" className="text-sm text-red-400">
      {result.message}
    </p>
  ) : null;
}

function Actions({ primary, skipLabel }: { primary: string; skipLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
      {skipLabel ? (
        <button
          type="submit"
          name="intent"
          value="skip"
          formNoValidate
          disabled={pending}
          className="rounded-xl border border-builder-border px-4 py-2 text-sm font-semibold text-builder-muted hover:text-white disabled:opacity-60"
        >
          {skipLabel}
        </button>
      ) : null}
      <button
        type="submit"
        name="intent"
        value="save"
        disabled={pending}
        className="rounded-xl bg-builder-accent px-5 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
      >
        {pending ? "Saving..." : primary}
      </button>
    </div>
  );
}

function Choice({
  name,
  value,
  title,
  subtitle,
  type = "checkbox",
  defaultChecked,
  disabled,
}: {
  name: string;
  value?: string;
  title: string;
  subtitle: string;
  type?: "checkbox" | "radio";
  defaultChecked?: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-builder-border bg-builder-bg/60 p-4 has-[:checked]:border-builder-accent has-[:disabled]:cursor-default">
      <input
        type={type}
        name={name}
        value={value ?? "on"}
        defaultChecked={defaultChecked}
        disabled={disabled}
        className="mt-1 size-4 accent-[var(--color-builder-accent,#3b82f6)]"
      />
      <span>
        <span className="block text-sm font-semibold">{title}</span>
        <span className="block text-xs leading-5 text-builder-muted">{subtitle}</span>
      </span>
    </label>
  );
}

function UnitsToggle({ value, onChange }: { value: "imperial" | "metric"; onChange: (value: "imperial" | "metric") => void }) {
  return (
    <fieldset>
      <legend className={labelClass}>Units</legend>
      <div className="mt-2 inline-flex rounded-xl border border-builder-border p-1">
        {(["imperial", "metric"] as const).map((option) => (
          <label key={option} className="cursor-pointer rounded-lg px-4 py-1.5 text-sm has-[:checked]:bg-builder-accent has-[:checked]:text-white">
            <input
              type="radio"
              name="unit_system"
              value={option}
              checked={value === option}
              onChange={() => onChange(option)}
              className="sr-only"
            />
            {option === "imperial" ? "Imperial (lb, mi, ft)" : "Metric (kg, km, cm)"}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// ── Step 1: Your profile ────────────────────────────────────────────────

export function ProfileStep({ next, profile }: { next: string; profile: OnboardingProfile }) {
  const [result, action] = useActionState(saveProfileStep, initial);
  const locked = Boolean(profile.username);
  const [username, setUsername] = useState(profile.username);
  const [status, setStatus] = useState<UsernameCheck | "idle" | "checking">("idle");
  const [device, setDevice] = useState({ timezone: "", language: "" });
  const [unitSystem, setUnitSystem] = useState(profile.unitSystem);
  const check = useRef(0);

  useEffect(() => {
    const locale = navigator.language;
    setDevice({
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
      language: languageForLocale(locale) ?? "",
    });
    // "imperial" is the column default; suggest the browser's units over it.
    if (profile.unitSystem === "imperial") setUnitSystem(unitSystemForLocale(locale));
  }, [profile.unitSystem]);

  useEffect(() => {
    if (locked) return;
    const value = username.trim().toLowerCase();
    const id = ++check.current;
    if (!value) {
      setStatus("idle");
      return;
    }
    if (!USERNAME_PATTERN.test(value)) {
      setStatus("invalid");
      return;
    }
    setStatus("checking");
    const timer = window.setTimeout(async () => {
      const outcome = await checkUsernameAvailability(value).catch(() => "unknown" as const);
      if (id === check.current) setStatus(outcome === "unknown" ? "idle" : outcome);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [username, locked]);

  const statusText = locked
    ? "Already set. You can change it later in Settings."
    : status === "checking"
      ? "Checking…"
      : status === "available"
        ? "Available"
        : status === "taken"
          ? "Already taken"
          : status === "invalid"
            ? "3-24 chars: lowercase letters, numbers, underscores."
            : "Optional. A handle people can search for.";

  return (
    <form action={action} className="space-y-5">
      <Intro>This is how you appear in Saker and how it shows your numbers. Only your name is needed.</Intro>
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="device_timezone" value={device.timezone} />
      <input type="hidden" name="device_language" value={device.language} />
      <label className={labelClass}>
        Display name
        <input
          name="display_name"
          defaultValue={profile.displayName}
          autoComplete="name"
          placeholder="Your name"
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          required
          autoFocus
          aria-invalid={result.field === "display_name" || undefined}
          className={`${inputClass} mt-2`}
        />
      </label>
      <div>
        <label className={labelClass}>
          Username (optional)
          <span className="mt-2 flex items-center rounded-xl border border-builder-border bg-builder-bg px-3">
            <span aria-hidden="true" className="text-sm text-builder-muted">@</span>
            <input
              name="username"
              value={username}
              onChange={(event) => setUsername(event.target.value.toLowerCase())}
              disabled={locked}
              autoComplete="username"
              maxLength={24}
              aria-invalid={result.field === "username" || status === "taken" || undefined}
              aria-describedby="username-status"
              className="w-full bg-transparent px-1 py-2 text-sm outline-none disabled:text-builder-muted"
            />
          </span>
        </label>
        <span
          id="username-status"
          aria-live="polite"
          className={`${hintClass} ${status === "taken" || status === "invalid" ? "text-red-400" : status === "available" ? "text-green-300" : ""}`}
        >
          {statusText}
        </span>
      </div>
      <UnitsToggle value={unitSystem} onChange={setUnitSystem} />
      <ErrorText result={result} />
      <Actions primary="Next" />
    </form>
  );
}

// ── Step 2: What will you use Saker for? ────────────────────────────────

export function ModulesStep({ next, modules }: { next: string; modules: OnboardingModules }) {
  const [result, action] = useActionState(saveModulesStep, initial);
  return (
    <form action={action} className="space-y-3">
      <Intro>Pick what you want to see. Everything can be changed later in Settings.</Intro>
      <input type="hidden" name="next" value={next} />
      <Choice name="training" title="Training" subtitle="Workouts, plans and recovery. Always on." defaultChecked disabled />
      <Choice name="food" title="Food" subtitle="Food logging, macros and nutrition goals." defaultChecked={modules.food} />
      <Choice name="water" title="Water" subtitle="Water logging and hydration cards." defaultChecked={modules.water} />
      <Choice name="fasting" title="Fasting" subtitle="Fast tracking and fast-aware food logs." defaultChecked={modules.fasting} />
      <Choice name="social" title="Social" subtitle="Follow friends, share workouts and see their posts." defaultChecked={modules.social} />
      <ErrorText result={result} />
      <Actions primary="Next" skipLabel="Skip" />
    </form>
  );
}

// ── Step 3: Privacy ─────────────────────────────────────────────────────

export function PrivacyStep({ next, preset, dailyRecap }: { next: string; preset: PrivacyPreset; dailyRecap: boolean }) {
  const [result, action] = useActionState(savePrivacyStep, initial);
  return (
    <form action={action} className="space-y-3">
      <Intro>
        Who can see your workouts, routines and Event Passport? Nutrition and sleep stay private. You can change this
        any time in Settings.
      </Intro>
      <input type="hidden" name="next" value={next} />
      <fieldset className="space-y-3">
        <legend className="sr-only">Who can see your activity</legend>
        <Choice type="radio" name="preset" value="private" title="Private" subtitle="Only you see your activity. Your Saker Level stays hidden." defaultChecked={preset === "private"} />
        <Choice type="radio" name="preset" value="followers" title="Followers" subtitle="People you approve can follow you and see your activity. Recommended." defaultChecked={preset === "followers"} />
        <Choice type="radio" name="preset" value="public" title="Public" subtitle="Anyone can see your profile and activity, and anyone can follow you without asking." defaultChecked={preset === "public"} />
      </fieldset>
      <Choice name="daily_recap" title="Post a daily recap to my feed" subtitle="A short summary of yesterday's activity, shared with the people chosen above." defaultChecked={dailyRecap} />
      <ErrorText result={result} />
      <Actions primary="Next" />
    </form>
  );
}

// ── Step 4: About you ───────────────────────────────────────────────────

function localToday() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function AboutStep({ next, profile }: { next: string; profile: OnboardingProfile }) {
  const [result, action] = useActionState(saveAboutStep, initial);
  const unitSystem = profile.unitSystem;
  const [dateOfBirth, setDateOfBirth] = useState(profile.dateOfBirth);
  const [maxEdited, setMaxEdited] = useState(profile.maxHeartRate !== null);
  const [maxHeartRate, setMaxHeartRate] = useState(profile.maxHeartRate?.toString() ?? "");
  const today = useMemo(localToday, []);
  const estimate = estimateMaxHeartRate(dateOfBirth || null, today);
  const shownMax = maxEdited ? maxHeartRate : estimate?.toString() ?? "";
  const totalInches = profile.heightCm ? Math.round(profile.heightCm / 2.54) : null;

  return (
    <form action={action} className="space-y-5">
      <Intro>Optional. These improve calorie and heart-rate estimates. Skip anything you like; you can add it later.</Intro>
      <input type="hidden" name="next" value={next} />
      <div>
        <label className={labelClass}>
          Date of birth
          <input
            type="date"
            name="date_of_birth"
            value={dateOfBirth}
            onChange={(event) => setDateOfBirth(event.target.value)}
            min="1920-01-01"
            max={today}
            aria-invalid={result.field === "date_of_birth" || undefined}
            className={`${inputClass} mt-2`}
          />
        </label>
        <span className={hintClass}>Used for calorie and heart-rate estimates.</span>
      </div>
      <div>
        <label className={labelClass}>
          Max heart rate
          <input
            name="max_heart_rate"
            inputMode="numeric"
            value={shownMax}
            onChange={(event) => {
              setMaxEdited(true);
              setMaxHeartRate(event.target.value.replace(/\D/g, "").slice(0, 3));
            }}
            placeholder="Max heart rate in bpm"
            aria-invalid={result.field === "max_heart_rate" || undefined}
            className={`${inputClass} mt-2`}
          />
        </label>
        <span className={hintClass}>
            {shownMax
              ? `Max heart rate: ${shownMax} bpm${maxEdited ? "" : " (estimated from your age)"}`
              : "Max heart rate: set a birth date or enter it"}
          </span>
      </div>
      <label className={labelClass}>
        Sex
        <select name="sex" defaultValue={profile.sex} className={`${inputClass} mt-2`}>
          <option value="">Not set</option>
          {SEX_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend className={labelClass}>Height</legend>
        {unitSystem === "metric" ? (
          <input
            name="height_cm"
            inputMode="decimal"
            aria-label="Height in cm"
            placeholder="Height in cm"
            defaultValue={profile.heightCm ? String(Math.round(profile.heightCm)) : ""}
            className={`${inputClass} mt-2`}
          />
        ) : (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <input name="height_ft" inputMode="numeric" aria-label="Feet" placeholder="ft" defaultValue={totalInches ? String(Math.floor(totalInches / 12)) : ""} className={inputClass} />
            <input name="height_in" inputMode="numeric" aria-label="Inches" placeholder="in" defaultValue={totalInches ? String(totalInches % 12) : ""} className={inputClass} />
          </div>
        )}
      </fieldset>
      <label className={labelClass}>
        Everyday activity
        <select name="activity" defaultValue={profile.activityTier} className={`${inputClass} mt-2`}>
          <option value="">Not set</option>
          {ACTIVITY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <ErrorText result={result} />
      <Actions primary="Next" skipLabel="Skip for now" />
    </form>
  );
}

// ── Step 5: Finish setting up ───────────────────────────────────────────

function timeZoneOptions(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    zones = [];
  }
  return zones.includes(current) || !current ? zones : [current, ...zones];
}

export function FinishStep({ next, profile }: { next: string; profile: OnboardingProfile }) {
  const [result, action] = useActionState(completeOnboarding, initial);
  const [timezone, setTimezone] = useState(profile.timezone ?? "");
  const [zones, setZones] = useState<string[]>(() => (profile.timezone ? [profile.timezone] : []));
  const [endMode, setEndMode] = useState<"sunset" | "custom">(profile.trainingEnd ? "custom" : "sunset");
  const [start, setStart] = useState(profile.trainingStart || DEFAULT_TRAINING_START);
  const [end, setEnd] = useState(profile.trainingEnd);
  const windowValid = endMode === "sunset" || (Boolean(end) && end > start);

  useEffect(() => {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    setTimezone((current) => current || detected);
    setZones(timeZoneOptions(profile.timezone ?? detected));
  }, [profile.timezone]);

  return (
    <form action={action} className="space-y-5">
      <Intro>You&apos;re ready. These are optional; each one is also in Settings later.</Intro>
      <input type="hidden" name="next" value={next} />
      <section className="space-y-4 rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
        <h2 className="text-sm font-semibold">Training times and location</h2>
        <label className={labelClass}>
          Time zone
          <select name="timezone" value={timezone} onChange={(event) => setTimezone(event.target.value)} className={`${inputClass} mt-2`}>
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <div>
          <label className={labelClass}>
            Location
            <input name="location" defaultValue={profile.location} maxLength={120} placeholder="City name or zip code" className={`${inputClass} mt-2`} />
          </label>
          <span className={hintClass}>For weather and outdoor guidance.</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className={labelClass}>
              Earliest
              <input type="time" name="training_start" value={start} onChange={(event) => setStart(event.target.value)} className={`${inputClass} mt-2`} />
            </label>
            <span className={hintClass}>Default is 6:00 AM.</span>
          </div>
          <div className={labelClass}>
            Latest
            <select
              aria-label="Latest"
              name="training_end_mode"
              value={endMode}
              onChange={(event) => setEndMode(event.target.value === "custom" ? "custom" : "sunset")}
              className={`${inputClass} mt-2`}
            >
              <option value="sunset">Sunset (follows daylight)</option>
              <option value="custom">Custom time</option>
            </select>
            {endMode === "custom" ? (
              <input type="time" name="training_end" aria-label="Latest time" value={end} onChange={(event) => setEnd(event.target.value)} className={`${inputClass} mt-2`} />
            ) : null}
            <span className={`${hintClass} ${windowValid ? "" : "text-red-400"}`}>
              {windowValid ? (endMode === "sunset" ? "Follows daylight." : "Custom cutoff time.") : "Latest must be after earliest."}
            </span>
          </div>
        </div>
      </section>
      {SELF_HOSTED ? null : (
      <Link href="/connect-ai" prefetch={false} target="_blank" rel="noopener" className="block rounded-2xl border border-builder-border p-4 hover:border-builder-accent">
        <span className="block text-sm font-semibold">AI assistant</span>
        <span className="block text-xs leading-5 text-builder-muted">Connect Claude or ChatGPT to your training and food. Opens in a new tab.</span>
      </Link>
      )}
      <ErrorText result={result} />
      <Actions primary="Finish setup" />
    </form>
  );
}
