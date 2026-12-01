import { h } from "./dom";

export type ThemeId = "flexoki-dark" | "flexoki-light";

export const DEFAULT_THEME: ThemeId = "flexoki-dark";

export const THEMES: Array<{ id: ThemeId; label: string }> = [
  { id: "flexoki-dark", label: "Flexoki Dark" },
  { id: "flexoki-light", label: "Flexoki Light" },
];

/** `<select>` of themes; with `inheritLabel` an extra empty option means "inherit". */
export function themeSelect(value: string, inheritLabel?: string) {
  const sel = h(
    "select",
    {},
    ...(inheritLabel !== undefined ? [h("option", { value: "" }, inheritLabel)] : []),
    ...THEMES.map((t) => h("option", { value: t.id }, t.label)),
  );
  sel.value = isThemeId(value) ? value : inheritLabel !== undefined ? "" : DEFAULT_THEME;
  return sel;
}

export const DEFAULT_ACCENT = "blue";

export const ACCENTS: Array<{ id: string; label: string }> = [
  { id: "red", label: "Красный" },
  { id: "orange", label: "Оранжевый" },
  { id: "yellow", label: "Жёлтый" },
  { id: "green", label: "Зелёный" },
  { id: "cyan", label: "Бирюзовый" },
  { id: "blue", label: "Синий" },
  { id: "purple", label: "Фиолетовый" },
  { id: "magenta", label: "Пурпурный" },
];

export function isAccent(v: unknown): v is string {
  return typeof v === "string" && ACCENTS.some((a) => a.id === v);
}

export function applyAccent(el: HTMLElement, id: string) {
  el.dataset.accent = isAccent(id) ? id : DEFAULT_ACCENT;
}

export function isLetterIcon(v: unknown): v is string {
  return typeof v === "string" && /^[a-z]$/.test(v);
}

/** Row of accent swatches. With `inherit`, an extra "—" swatch means "inherit" (value ""). */
export function accentPicker(value: string, inherit?: { hint: string }) {
  let current = isAccent(value) ? value : inherit ? "" : DEFAULT_ACCENT;
  const buttons: HTMLButtonElement[] = [];
  const mk = (id: string, title: string) => {
    const el = h("button", { class: "swatch" + (id ? "" : " inherit"), type: "button", title }, id ? "" : "—");
    if (id) el.dataset.accent = id;
    el.setAttribute("aria-label", title);
    el.addEventListener("click", () => {
      current = id;
      buttons.forEach((b) => b.classList.toggle("selected", b === el));
    });
    el.classList.toggle("selected", id === current);
    buttons.push(el);
    return el;
  };
  const el = h(
    "div",
    { class: "swatches" },
    ...(inherit ? [mk("", inherit.hint)] : []),
    ...ACCENTS.map((a) => mk(a.id, a.label)),
  );
  return { el, get value() { return current; } };
}

export function isThemeId(v: unknown): v is ThemeId {
  return typeof v === "string" && THEMES.some((t) => t.id === v);
}

export function themeLabel(id: string): string {
  return THEMES.find((t) => t.id === id)?.label ?? id;
}

export function applyTheme(el: HTMLElement, id: string) {
  el.dataset.theme = isThemeId(id) ? id : DEFAULT_THEME;
}

const DARK = {
  background: "#100F0F",
  foreground: "#CECDC3",
  cursor: "#CECDC3",
  cursorAccent: "#100F0F",
  selectionBackground: "#403E3C",
  black: "#100F0F",
  red: "#D14D41",
  green: "#879A39",
  yellow: "#D0A215",
  blue: "#4385BE",
  magenta: "#CE5D97",
  cyan: "#3AA99F",
  white: "#CECDC3",
  brightBlack: "#575653",
  brightRed: "#E8705F",
  brightGreen: "#A0AF54",
  brightYellow: "#DFB431",
  brightBlue: "#66A0C8",
  brightMagenta: "#E47DA8",
  brightCyan: "#5ABDAC",
  brightWhite: "#FFFCF0",
};

const LIGHT = {
  background: "#FFFCF0",
  foreground: "#100F0F",
  cursor: "#100F0F",
  cursorAccent: "#FFFCF0",
  selectionBackground: "#CECDC3",
  black: "#100F0F",
  red: "#AF3029",
  green: "#66800B",
  yellow: "#AD8301",
  blue: "#205EA6",
  magenta: "#A02F6F",
  cyan: "#24837B",
  white: "#6F6E69",
  brightBlack: "#575653",
  brightRed: "#D14D41",
  brightGreen: "#879A39",
  brightYellow: "#D0A215",
  brightBlue: "#4385BE",
  brightMagenta: "#CE5D97",
  brightCyan: "#3AA99F",
  brightWhite: "#B7B5AC",
};

export function terminalTheme(id: string) {
  return id === "flexoki-light" ? LIGHT : DARK;
}
