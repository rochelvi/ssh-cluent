import "@xterm/xterm/css/xterm.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import "@fontsource/jetbrains-mono/latin-700.css";
import "@fontsource/jetbrains-mono/cyrillic-400.css";
import "@fontsource/jetbrains-mono/cyrillic-500.css";
import "@fontsource/jetbrains-mono/cyrillic-600.css";
import "@fontsource/jetbrains-mono/cyrillic-700.css";
import "./styles.css";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, errorMessage, Host } from "./api";
import { clear, h } from "./dom";
import { editHost } from "./hostForm";
import { importSshConfig } from "./importDialog";
import { alertDialog, confirmDialog, showModal } from "./modal";
import { SessionTab } from "./session";
import {
  getGroupAccent,
  getGroupTheme,
  getGroupUsername,
  getSettings,
  isValidUsername,
  loadSettings,
  resolveAccent,
  resolveUsername,
  saveSettings,
} from "./settings";
import { renderIcon } from "./icons";
import { createLogo, renderLogoPng } from "./logo";
import { accentPicker, applyAccent, applyTheme, themeLabel, themeSelect } from "./themes";
import { openSettings } from "./settingsDialog";

const tabbar = document.getElementById("tabbar")!;
const views = document.getElementById("views")!;
const home = document.getElementById("view-home")!;
const statusbar = document.getElementById("statusbar")!;
const appWindow = getCurrentWindow();

let hosts: Host[] = [];
const tabs: SessionTab[] = [];
let active = "home";
let filter = "";
let appVersion = "";

// Disable the WebView's own context menu outside inputs (it would offer "Reload" etc.).
document.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest("input, textarea")) e.preventDefault();
});

// The WebView's browser shortcuts must not act on the app: a reload (F5 / Ctrl+R) would drop
// every open SSH session; find, print, caret browsing and view-source have no place here.
// Only the default action is cancelled, so the terminal and shortcut capture still see the key.
window.addEventListener(
  "keydown",
  (e) => {
    const ctrl = e.ctrlKey && !e.altKey;
    if (
      e.key === "F5" ||
      e.key === "F3" ||
      e.key === "F7" ||
      (ctrl && ["KeyR", "KeyF", "KeyG", "KeyP", "KeyU"].includes(e.code))
    ) {
      e.preventDefault();
    }
  },
  true,
);

function refreshThemes() {
  applyAccent(document.documentElement, getSettings().accent);
  applyTheme(document.documentElement, getSettings().theme);
  renderLogoPng()
    .then((png) => appWindow.setIcon(png))
    .catch(() => {});
  for (const t of tabs) t.refreshTheme();
}

function knownGroups(): string[] {
  const s = getSettings();
  return [...new Set([...hosts.map((x) => x.group.trim()), ...Object.keys(s.groupUsernames), ...Object.keys(s.groupThemes)])]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

async function editGroup(groupName: string) {
  const s = getSettings();
  const currentUser = getGroupUsername(groupName, s);
  const globalUser = s.defaultUsername.trim();
  const input = h("input", {
    value: currentUser,
    placeholder: globalUser ? `Глобальный: ${globalUser}` : "например, deploy",
    spellcheck: false,
  });
  const theme = themeSelect(getGroupTheme(groupName, s), `Наследовать (глобальная: ${themeLabel(s.theme)})`);
  const accent = accentPicker(getGroupAccent(groupName, s), { hint: `Наследовать (глобальный)` });
  const errorEl = h("p", { class: "error" });
  errorEl.hidden = true;

  const body = h(
    "div",
    { class: "form" },
    h("label", { class: "field" }, h("span", {}, "Пользователь группы"), input),
    h(
      "p",
      { class: "muted small" },
      `Используется для всех хостов в группе «${groupName}», у которых не указан собственный пользователь. Оставьте поле пустым, чтобы использовать глобального пользователя.`,
    ),
    h("label", { class: "field" }, h("span", {}, "Тема группы"), theme),
    h(
      "p",
      { class: "muted small" },
      "Тема применяется к сессиям хостов группы, у которых не задана собственная тема.",
    ),
    h("div", { class: "field" }, h("span", {}, "Цвет группы"), accent.el),
    errorEl,
  );

  const validate = async () => {
    const val = input.value.trim();
    if (val && !isValidUsername(val)) {
      errorEl.textContent = "Имя пользователя содержит недопустимые символы";
      errorEl.hidden = false;
      return false;
    }
    try {
      const cur = getSettings();
      const groupUsernames = Object.assign(Object.create(null), cur.groupUsernames) as Record<string, string>;
      const groupThemes = Object.assign(Object.create(null), cur.groupThemes) as Record<string, string>;
      if (val) groupUsernames[groupName] = val;
      else delete groupUsernames[groupName];
      if (theme.value) groupThemes[groupName] = theme.value;
      else delete groupThemes[groupName];
      const groupAccents = Object.assign(Object.create(null), cur.groupAccents) as Record<string, string>;
      if (accent.value) groupAccents[groupName] = accent.value;
      else delete groupAccents[groupName];
      await saveSettings({ ...cur, groupUsernames, groupThemes, groupAccents });
      return true;
    } catch (e) {
      errorEl.textContent = errorMessage(e);
      errorEl.hidden = false;
      return false;
    }
  };

  const r = await showModal(`Группа «${groupName}»`, body, [{ label: "Сохранить", value: "save", kind: "primary" }], {
    validate,
  });
  if (r === "save") {
    refreshThemes();
    renderGrid();
    renderTabs();
  }
}

function displayVersion(v: string): string {
  return v.endsWith("-pre") ? `pre-${v.slice(0, -4)}` : v;
}

const WIN_ICONS = {
  min: '<path d="M3 8h10"/>',
  max: '<rect x="3.5" y="3.5" width="9" height="9" rx="1.5"/>',
  close: '<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>',
};

function winBtn(cls: keyof typeof WIN_ICONS, title: string, onclick: () => void) {
  const btn = h("button", { class: "win-btn " + cls, title, tabindex: -1, onclick });
  btn.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${WIN_ICONS[cls]}</svg>`;
  return btn;
}

function homeBtn() {
  const btn = h("button", { class: "tab home-tab" + (active === "home" ? " active" : ""), title: "Хосты", onclick: () => activate("home") });
  btn.innerHTML =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path transform="translate(0 -0.5)" d="M2.5 7.5L8 2.5l5.5 5M4 6.5v7h3v-3.5h2v3.5h3v-7"/></svg>';
  return btn;
}

/** Placeholder shown on the home screen, so the bar layout doesn't shift between tabs. */
function disabledSwitcher() {
  return h(
    "div",
    { class: "segmented disabled" },
    h("button", { class: "seg", disabled: true }, "SSH"),
    h("button", { class: "seg", disabled: true }, "SFTP"),
  );
}

function closeBtn(t: SessionTab) {
  const btn = h("button", {
    class: "tab-close",
    title: "Закрыть",
    onclick: (e: MouseEvent) => {
      e.stopPropagation();
      closeTab(t);
    },
  });
  btn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
  return btn;
}

const STATUS_LABEL = { connecting: "Подключение…", connected: "Подключено", closed: "Отключено" };

function tabIcon(t: SessionTab) {
  const el = h("span", { class: "tab-icon" });
  renderIcon(el, t.host.icon, (t.host.label || t.host.hostname).charAt(0).toUpperCase());
  applyTheme(el, getSettings().theme);
  applyAccent(el, resolveAccent(t.host, getSettings()).accent);
  return el;
}

function renderStatus() {
  clear(statusbar);
  const t = tabs.find((x) => x.id === active);
  statusbar.append(
    ...(t ? [t.statusEl] : []),
    h("div", { class: "spacer" }),
    h("span", { class: "version", title: "Cluent" }, appVersion ? displayVersion(appVersion) : ""),
  );
}

function renderTabs() {
  clear(tabbar);
  renderStatus();
  const activeTab = tabs.find((x) => x.id === active);
  tabbar.append(
    h("div", { class: "brand", title: "Cluent" }, createLogo("logo")),
    h("div", { class: "bar-sep", "data-tauri-drag-region": true }),
    homeBtn(),
  );
  for (const t of tabs) {
    tabbar.append(
      h(
        "div",
        {
          class: "tab" + (active === t.id ? " active" : ""),
          title: `${t.effectiveUsername || "?"}@${t.host.hostname}`,
          onclick: () => activate(t.id),
          onauxclick: (e: MouseEvent) => e.button === 1 && closeTab(t),
        },
        tabIcon(t),
        h("span", { class: "tab-title" }, t.title),
        h("span", { class: "dot " + t.status, title: STATUS_LABEL[t.status] }),
        closeBtn(t),
      ),
    );
  }
  tabbar.append(
    h("div", { class: "spacer", "data-tauri-drag-region": true }),
    activeTab ? activeTab.switcher : disabledSwitcher(),
    h(
      "button",
      {
        class: "icon-btn gear",
        title: "Настройки",
        onclick: async () => {
          if (await openSettings(knownGroups())) {
            refreshThemes();
            renderGrid();
            renderTabs();
          }
        },
      },
      "⚙",
    ),
    h(
      "div",
      { class: "win-controls" },
      winBtn("min", "Свернуть", () => appWindow.minimize()),
      winBtn("max", "Развернуть", () => appWindow.toggleMaximize()),
      winBtn("close", "Закрыть", () => appWindow.close()),
    ),
  );
}

function activate(id: string) {
  active = id;
  home.hidden = id !== "home";
  for (const t of tabs) t.setVisible(t.id === id);
  renderTabs();
}

async function openHost(host: Host) {
  const eff = resolveUsername(host, getSettings());
  if (!eff.username) {
    await alertDialog(
      "Не указан пользователь",
      `Для хоста «${host.label}» не задан пользователь ни в хосте, ни в группе, ни в настройках.`,
    );
    return;
  }
  const tab = new SessionTab({ ...host }, renderTabs);
  tabs.push(tab);
  views.append(tab.el);
  activate(tab.id);
  await tab.start();
}

async function closeTab(t: SessionTab) {
  if (t.status === "connected" && !(await confirmDialog("Закрыть сессию", `Отключиться от ${t.title}?`, "Отключить"))) return;
  await t.dispose();
  const index = tabs.indexOf(t);
  if (index < 0) return; // already closed by a concurrent call
  tabs.splice(index, 1);
  t.el.remove();
  activate(active === t.id ? (tabs[tabs.length - 1]?.id ?? "home") : active);
}

// ---------- home ----------

const grid = h("div", { class: "host-groups" });
const search = h("input", {
  class: "search",
  placeholder: "Поиск хостов…",
  spellcheck: false,
  oninput: () => {
    filter = search.value;
    renderGrid();
  },
});

home.append(
  h(
    "div",
    { class: "home-toolbar" },
    search,
    h(
      "button",
      {
        class: "btn",
        title: "Импортировать хосты из ~/.ssh/config",
        onclick: async () => {
          if ((await importSshConfig(hosts)) > 0) refreshHosts();
        },
      },
      "Импорт из SSH config",
    ),
    h(
      "button",
      {
        class: "btn primary",
        onclick: async () => {
          if (await editHost(undefined, { groups: knownGroups() })) refreshHosts();
        },
      },
      "+ Новый хост",
    ),
  ),
  grid,
);

async function refreshHosts() {
  try {
    hosts = await api.listHosts();
  } catch (e) {
    await alertDialog("Не удалось загрузить хосты", errorMessage(e));
  }
  for (const t of tabs) {
    const fresh = hosts.find((x) => x.id === t.host.id);
    if (fresh) t.updateAppearance(fresh);
  }
  renderTabs();
  renderGrid();
}

function renderGrid() {
  clear(grid);
  const settings = getSettings();
  const q = filter.trim().toLowerCase();
  const list = hosts.filter((x) => {
    if (!q) return true;
    const effUser = resolveUsername(x, settings).username;
    return [x.label, x.hostname, x.username, effUser, x.group].some((s) => s.toLowerCase().includes(q));
  });

  if (hosts.length === 0) {
    grid.append(
      h(
        "div",
        { class: "empty big" },
        createLogo("logo empty-logo"),
        h("h2", {}, "Добро пожаловать в Cluent"),
        h("p", { class: "muted" }, "Полностью офлайн SSH-клиент: данные хранятся только на этом компьютере, никакой телеметрии."),
        h("button", { class: "btn primary", onclick: async () => (await editHost(undefined, { groups: knownGroups() })) && refreshHosts() }, "Добавить первый хост"),
      ),
    );
    return;
  }
  if (list.length === 0) {
    grid.append(h("div", { class: "empty" }, "Ничего не найдено"));
    return;
  }

  const groups = new Map<string, Host[]>();
  for (const x of list) {
    const g = x.group || "";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(x);
  }
  const names = [...groups.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));

  for (const name of names) {
    const items = groups.get(name)!.sort((a, b) => a.label.localeCompare(b.label));
    const groupUser = name ? getGroupUsername(name, settings) : "";
    const groupTheme = name ? getGroupTheme(name, settings) : "";
    const groupUserBtn = name
      ? h(
          "button",
          {
            class: "group-user-btn" + (groupUser ? " is-set" : ""),
            type: "button",
            title: groupUser
              ? `Пользователь группы: ${groupUser} (нажмите, чтобы изменить)`
              : "Задать пользователя и тему для группы",
            onclick: () => editGroup(name),
          },
          groupUser ? `${groupUser} ✎` : "+ пользователь / тема",
        )
      : null;

    grid.append(
      h(
        "section",
        { class: "group" },
        h("h3", {}, name || "Без группы", h("span", { class: "count" }, String(items.length)), groupUserBtn, groupTheme ? h("span", { class: "badge", title: "Тема группы" }, themeLabel(groupTheme)) : null),
        h("div", { class: "cards" }, ...items.map((x) => card(x, settings))),
      ),
    );
  }
}

function card(x: Host, settings = getSettings()) {
  const eff = resolveUsername(x, settings);
  const subTitle =
    eff.source === "group"
      ? `Пользователь из группы «${x.group}»`
      : eff.source === "global"
        ? "Глобальный пользователь"
        : eff.source === "none"
          ? "Пользователь не задан"
          : undefined;

  const avatar = h("div", { class: "avatar" });
  renderIcon(avatar, x.icon, (x.label || x.hostname).charAt(0).toUpperCase());
  const cardEl = h(
    "div",
    { class: "host-card", title: "Подключиться", onclick: () => openHost(x) },
    avatar,
    h(
      "div",
      { class: "info" },
      h("div", { class: "label" }, x.label),
      h(
        "div",
        { class: "sub", title: subTitle },
        `${eff.username || "?"}@${x.hostname}${x.port !== 22 ? `:${x.port}` : ""}`,
      ),
      h(
        "div",
        { class: "badges" },
        h("span", { class: "badge" }, x.auth === "key" ? "ключ" : "пароль"),
        x.forwards.length ? h("span", { class: "badge" }, `туннели: ${x.forwards.length}`) : null,
        eff.source === "none" ? h("span", { class: "badge warn-badge" }, "нет пользователя") : null,
      ),
    ),
    h(
      "div",
      { class: "card-actions" },
      h(
        "button",
        {
          class: "icon-btn",
          title: "Редактировать",
          onclick: async (e: MouseEvent) => {
            e.stopPropagation();
            if (await editHost(x, { groups: knownGroups() })) refreshHosts();
          },
        },
        "✎",
      ),
      h(
        "button",
        {
          class: "icon-btn",
          title: "Дублировать",
          onclick: async (e: MouseEvent) => {
            e.stopPropagation();
            if (await editHost(x, { duplicate: true, groups: knownGroups() })) refreshHosts();
          },
        },
        "⧉",
      ),
      h(
        "button",
        {
          class: "icon-btn",
          title: "Удалить",
          onclick: async (e: MouseEvent) => {
            e.stopPropagation();
            if (await confirmDialog("Удалить хост", `Удалить «${x.label}»?`, "Удалить", true)) {
              await api.deleteHost(x.id).catch((err) => alertDialog("Ошибка", errorMessage(err)));
              refreshHosts();
            }
          },
        },
        "🗑",
      ),
    ),
  );
  applyTheme(cardEl, settings.theme);
  applyAccent(cardEl, resolveAccent(x, settings).accent);
  return cardEl;
}

// Drag files from Explorer into an SFTP view to upload them.
getCurrentWebview()
  .onDragDropEvent((e) => {
    if (e.payload.type !== "drop") return;
    tabs.find((t) => t.id === active)?.handleDrop(e.payload.paths);
  })
  .catch(() => {});

renderTabs();
// Sessions left over from a previous page load have no tab — close them (frees forwarded ports).
api.disconnectAll().catch(() => {});
getVersion()
  .then((v) => {
    appVersion = v;
    renderTabs();
  })
  .catch(() => {
    /* version is cosmetic */
  });
loadSettings().finally(() => {
  refreshThemes();
  refreshHosts();
});
