import { api, Host, Settings } from "./api";
import { DEFAULT_ACCENT, DEFAULT_THEME, isAccent, isThemeId } from "./themes";

export const DEFAULT_SETTINGS: Settings = {
  copyOnSelect: false,
  keyCopy: "Ctrl+C",
  keyPaste: "Ctrl+V",
  defaultUsername: "",
  groupUsernames: {},
  theme: DEFAULT_THEME,
  accent: DEFAULT_ACCENT,
  groupThemes: {},
  groupAccents: {},
};

const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/;
const INVALID_USERNAME_CHARS = /[\s\x00-\x1f\x7f-\x9f]/;

export function isValidUsername(username: string): boolean {
  return !INVALID_USERNAME_CHARS.test(username);
}

export function isValidGroupName(group: string): boolean {
  return !CONTROL_CHARS.test(group);
}

export function sanitizeGroupUsernames(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") continue;
    const group = k.trim();
    const user = v.trim();
    if (group && user) out[group] = user;
  }
  return out;
}

function normalizeSettings(raw: Partial<Settings> | null | undefined): Settings {
  return {
    copyOnSelect: typeof raw?.copyOnSelect === "boolean" ? raw.copyOnSelect : DEFAULT_SETTINGS.copyOnSelect,
    keyCopy: typeof raw?.keyCopy === "string" ? raw.keyCopy : DEFAULT_SETTINGS.keyCopy,
    keyPaste: typeof raw?.keyPaste === "string" ? raw.keyPaste : DEFAULT_SETTINGS.keyPaste,
    defaultUsername: typeof raw?.defaultUsername === "string" ? raw.defaultUsername.trim() : "",
    groupUsernames: sanitizeGroupUsernames(raw?.groupUsernames),
    theme: isThemeId(raw?.theme) ? raw.theme : DEFAULT_THEME,
    accent: isAccent(raw?.accent) ? raw.accent : DEFAULT_ACCENT,
    groupThemes: sanitizeGroupThemes(raw?.groupThemes),
    groupAccents: sanitizeGroupAccents(raw?.groupAccents),
  };
}

export function sanitizeGroupThemes(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const group = k.trim();
    if (group && isThemeId(v)) out[group] = v;
  }
  return out;
}

export function sanitizeGroupAccents(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const group = k.trim();
    if (group && isAccent(v)) out[group] = v;
  }
  return out;
}

export function getGroupAccent(group: string, settings: Settings = current): string {
  const g = group.trim();
  const map = settings.groupAccents;
  if (!g || !map || !Object.prototype.hasOwnProperty.call(map, g)) return "";
  return isAccent(map[g]) ? map[g] : "";
}

export function resolveInheritedAccent(
  group: string,
  settings: Settings = current,
): { accent: string; source: "group" | "global" } {
  const groupAccent = getGroupAccent(group, settings);
  if (groupAccent) return { accent: groupAccent, source: "group" };
  return { accent: isAccent(settings.accent) ? settings.accent : DEFAULT_ACCENT, source: "global" };
}

export function resolveAccent(
  host: Pick<Host, "accent" | "group">,
  settings: Settings = current,
): { accent: string; source: "host" | "group" | "global" } {
  if (isAccent(host.accent)) return { accent: host.accent, source: "host" };
  return resolveInheritedAccent(host.group, settings);
}

export function getGroupTheme(group: string, settings: Settings = current): string {
  const g = group.trim();
  const map = settings.groupThemes;
  if (!g || !map || !Object.prototype.hasOwnProperty.call(map, g)) return "";
  return isThemeId(map[g]) ? map[g] : "";
}

export function resolveInheritedTheme(
  group: string,
  settings: Settings = current,
): { theme: string; source: "group" | "global" } {
  const groupTheme = getGroupTheme(group, settings);
  if (groupTheme) return { theme: groupTheme, source: "group" };
  return { theme: isThemeId(settings.theme) ? settings.theme : DEFAULT_THEME, source: "global" };
}

export function resolveTheme(
  host: Pick<Host, "theme" | "group">,
  settings: Settings = current,
): { theme: string; source: "host" | "group" | "global" } {
  if (isThemeId(host.theme)) return { theme: host.theme, source: "host" };
  return resolveInheritedTheme(host.group, settings);
}

export async function setGroupTheme(group: string, theme: string) {
  const g = group.trim();
  if (!g) return;
  const groupThemes = sanitizeGroupThemes(current.groupThemes);
  if (isThemeId(theme)) groupThemes[g] = theme;
  else delete groupThemes[g];
  await saveSettings({ ...current, groupThemes });
}

let current: Settings = normalizeSettings(DEFAULT_SETTINGS);

export function getSettings(): Settings {
  return current;
}

export function getGroupUsername(group: string, settings: Settings = current): string {
  const g = group.trim();
  if (!g) return "";
  const map = settings.groupUsernames;
  if (!map || !Object.prototype.hasOwnProperty.call(map, g)) return "";
  const val = map[g];
  return typeof val === "string" ? val.trim() : "";
}

export type UsernameSource = "host" | "group" | "global" | "none";

export function resolveInheritedUsername(
  group: string,
  settings: Settings = current,
): { username: string; source: "group" | "global" | "none" } {
  const groupUser = getGroupUsername(group, settings);
  if (groupUser) return { username: groupUser, source: "group" };
  const globalUser = settings.defaultUsername.trim();
  if (globalUser) return { username: globalUser, source: "global" };
  return { username: "", source: "none" };
}

export function resolveUsername(
  host: Pick<Host, "username" | "group">,
  settings: Settings = current,
): { username: string; source: UsernameSource } {
  const hostUser = host.username.trim();
  if (hostUser) return { username: hostUser, source: "host" };
  return resolveInheritedUsername(host.group, settings);
}

export async function loadSettings() {
  try {
    current = normalizeSettings(await api.getSettings());
  } catch {
    current = normalizeSettings(DEFAULT_SETTINGS);
  }
}

export async function saveSettings(next: Settings) {
  const saved = await api.setSettings(next);
  current = normalizeSettings(saved);
}

export async function setGroupUsername(group: string, username: string) {
  const g = group.trim();
  if (!g) return;
  const u = username.trim();
  const groupUsernames = sanitizeGroupUsernames(current.groupUsernames);
  if (u) groupUsernames[g] = u;
  else delete groupUsernames[g];
  await saveSettings({ ...current, groupUsernames });
}

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph"]);

/**
 * Normalizes a keydown into "Ctrl+Shift+C". Uses the physical key (e.code) for
 * letters and digits so shortcuts work the same in any keyboard layout.
 * Returns null for a bare modifier press.
 */
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  let key: string;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (e.code) key = e.code;
  else key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Win");
  parts.push(key);
  return parts.join("+");
}

/** A shortcut must not swallow ordinary typing: it needs Ctrl/Alt/Win, or be Insert / F1–F12. */
export function isValidCombo(combo: string): boolean {
  const parts = combo.split("+");
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  if (mods.some((m) => m === "Ctrl" || m === "Alt" || m === "Win")) return true;
  return key === "Insert" || /^F([1-9]|1[0-2])$/.test(key);
}
