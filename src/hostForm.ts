import { open } from "@tauri-apps/plugin-dialog";
import { homeDir } from "@tauri-apps/api/path";
import { api, errorMessage, Forward, ForwardKind, Host } from "./api";
import { clear, h } from "./dom";
import { showModal } from "./modal";
import { getSettings, isValidGroupName, isValidUsername, resolveInheritedTheme, resolveInheritedUsername } from "./settings";
import { ICON_GROUPS, ICON_LABELS, renderIcon } from "./icons";
import { accentPicker, themeLabel, themeSelect } from "./themes";

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i;

const KIND_LABEL: Record<ForwardKind, string> = {
  local: "Локальный (-L)",
  remote: "Удалённый (-R)",
  dynamic: "SOCKS5 (-D)",
};

/**
 * Opens the host editor. Resolves true if the host was saved.
 * With `duplicate`, the form is pre-filled from `existing` but saves a new host
 * (same name — the user renames it).
 */
export async function editHost(
  existing?: Host,
  opts: { duplicate?: boolean; groups?: string[] } = {},
): Promise<boolean> {
  const duplicate = !!opts.duplicate && !!existing;
  const forwards: Forward[] = structuredClone(existing?.forwards ?? []);
  if (duplicate) for (const f of forwards) f.id = "";

  const settings = getSettings();
  const groupSuggestions = [...new Set([...(opts.groups ?? []), ...Object.keys(settings.groupUsernames), ...Object.keys(settings.groupThemes)])]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  const datalistId = "host-groups-list";
  const groupList = h(
    "datalist",
    { id: datalistId },
    ...groupSuggestions.map((g) => h("option", { value: g })),
  );

  const label = h("input", { value: existing?.label ?? "", placeholder: "Например: prod-web" });
  const group = h("input", {
    value: existing?.group ?? "",
    placeholder: "Без группы",
    list: groupSuggestions.length ? datalistId : undefined,
  });
  const hostname = h("input", { value: existing?.hostname ?? "", placeholder: "192.168.1.10 или example.com", spellcheck: false });
  const port = h("input", { type: "number", min: 1, max: 65535, value: String(existing?.port ?? 22) });
  const username = h("input", {
    value: existing?.username ?? "",
    placeholder: "например, root",
    spellcheck: false,
  });
  const syncUserPlaceholder = () => {
    const inherited = resolveInheritedUsername(group.value.trim(), settings);
    if (inherited.source === "group") {
      username.placeholder = `Из группы: ${inherited.username}`;
    } else if (inherited.source === "global") {
      username.placeholder = `Глобальный: ${inherited.username}`;
    } else {
      username.placeholder = "например, root";
    }
  };
  const theme = themeSelect(existing?.theme ?? "", "Наследовать");
  const syncThemeInherit = () => {
    const inherited = resolveInheritedTheme(group.value.trim(), settings);
    theme.options[0].textContent = `Наследовать (${inherited.source === "group" ? "группа" : "глобальная"}: ${themeLabel(inherited.theme)})`;
  };
  group.addEventListener("input", () => {
    syncUserPlaceholder();
    syncThemeInherit();
  });
  syncUserPlaceholder();
  syncThemeInherit();
  const auth = h(
    "select",
    {},
    h("option", { value: "password" }, "Пароль"),
    h("option", { value: "key" }, "Приватный ключ"),
  );
  auth.value = existing?.auth ?? "password";

  const keyPath = h("input", { value: existing?.keyPath ?? "", placeholder: "~/.ssh/id_ed25519", spellcheck: false });
  const browse = h(
    "button",
    {
      class: "btn",
      type: "button",
      onclick: async () => {
        let defaultPath: string | undefined;
        try {
          defaultPath = `${await homeDir()}\\.ssh`;
        } catch {
          /* ignore */
        }
        const picked = await open({ multiple: false, directory: false, defaultPath, title: "Приватный ключ" });
        if (typeof picked === "string") keyPath.value = picked;
      },
    },
    "Обзор…",
  );

  const keyRow = h("div", { class: "field" }, h("span", {}, "Файл ключа"), h("div", { class: "row" }, keyPath, browse));

  const syncAuth = () => {
    keyRow.hidden = auth.value !== "key";
  };
  auth.addEventListener("change", syncAuth);
  syncAuth();

  let icon = existing?.icon ?? "";
  const iconBtns: Array<[string, HTMLButtonElement]> = [];
  const iconOption = (id: string, title: string, text?: string) => {
    const btn = h("button", { class: "icon-opt", type: "button", title });
    if (text !== undefined) btn.textContent = text;
    else renderIcon(btn, id);
    btn.addEventListener("click", () => {
      icon = id;
      for (const [i, b] of iconBtns) b.classList.toggle("selected", i === id);
    });
    btn.classList.toggle("selected", id === icon);
    iconBtns.push([id, btn]);
    return btn;
  };
  const iconPicker = h(
    "div",
    { class: "icon-picker" },
    h("div", { class: "icon-grid" }, iconOption("", "По умолчанию: первая буква названия", "Aa")),
    ...ICON_GROUPS.flatMap((g) => [
      h("div", { class: "icon-group-title" }, g.title),
      h("div", { class: "icon-grid" }, ...g.ids.map((id) => iconOption(id, ICON_LABELS[id] ?? id.toUpperCase()))),
    ]),
  );
  const accent = accentPicker(existing?.accent ?? "", { hint: "Наследовать" });

  const fwdList = h("div", { class: "fwd-list" });
  const renderForwards = () => {
    clear(fwdList);
    if (forwards.length === 0) {
      fwdList.append(h("p", { class: "muted small" }, "Нет правил. Туннели поднимаются автоматически при подключении."));
    }
    forwards.forEach((f, i) => {
      const kind = h("select", {}, ...(Object.keys(KIND_LABEL) as ForwardKind[]).map((k) => h("option", { value: k }, KIND_LABEL[k])));
      kind.value = f.kind;
      const bindHost = h("input", { value: f.bindHost, placeholder: "127.0.0.1", class: "w-host" });
      const bindPort = h("input", { type: "number", value: f.bindPort ? String(f.bindPort) : "", placeholder: "порт", class: "w-port" });
      const tHost = h("input", { value: f.targetHost, placeholder: f.kind === "remote" ? "localhost" : "хост за сервером", class: "w-host" });
      const tPort = h("input", { type: "number", value: f.targetPort ? String(f.targetPort) : "", placeholder: "порт", class: "w-port" });
      const target = h("span", { class: "row tight" }, h("span", { class: "arrow" }, "→"), tHost, tPort);
      target.hidden = f.kind === "dynamic";
      const external = h("input", { type: "checkbox", checked: f.allowExternal });
      const externalRow = h(
        "label",
        { class: "check fwd-external" },
        external,
        "Открыть порт для сети: он станет доступен всем устройствам в вашей сети",
      );
      const sync = () => {
        f.kind = kind.value as ForwardKind;
        f.bindHost = bindHost.value.trim();
        f.bindPort = Number(bindPort.value) || 0;
        f.targetHost = tHost.value.trim();
        f.targetPort = Number(tPort.value) || 0;
        target.hidden = f.kind === "dynamic";
        const exposed = f.kind !== "remote" && !LOOPBACK.test(f.bindHost || "127.0.0.1");
        externalRow.hidden = !exposed;
        f.allowExternal = exposed && external.checked;
      };
      sync();
      for (const el of [kind, bindHost, bindPort, tHost, tPort, external]) el.addEventListener("input", sync);
      fwdList.append(
        h(
          "div",
          { class: "fwd-item" },
          h(
            "div",
            { class: "fwd-row" },
            kind,
            bindHost,
            bindPort,
            target,
            h("button", { class: "icon-btn", title: "Удалить", type: "button", onclick: () => { forwards.splice(i, 1); renderForwards(); } }, "✕"),
          ),
          externalRow,
        ),
      );
    });
  };
  renderForwards();

  const errorEl = h("p", { class: "error" });
  errorEl.hidden = true;

  const body = h(
    "div",
    { class: "form" },
    groupSuggestions.length ? groupList : null,
    h("div", { class: "grid2" },
      h("label", { class: "field" }, h("span", {}, "Название"), label),
      h("label", { class: "field" }, h("span", {}, "Группа"), group),
    ),
    h("div", { class: "grid-host" },
      h("label", { class: "field" }, h("span", {}, "Адрес"), hostname),
      h("label", { class: "field" }, h("span", {}, "Порт"), port),
    ),
    h("div", { class: "grid2" },
      h("label", { class: "field" }, h("span", {}, "Пользователь"), username),
      h("label", { class: "field" }, h("span", {}, "Аутентификация"), auth),
    ),
    keyRow,
    h("label", { class: "field" }, h("span", {}, "Тема"), theme),
    h("div", { class: "field" }, h("span", {}, "Цвет (— наследовать от группы / глобального)"), accent.el),
    h("div", { class: "field" }, h("span", {}, "Иконка"), iconPicker),
    h("div", { class: "section-title" },
      h("span", {}, "Проброс портов"),
      h("button", {
        class: "btn small",
        type: "button",
        onclick: () => {
          forwards.push({ id: "", kind: "local", bindHost: "127.0.0.1", bindPort: 0, targetHost: "", targetPort: 0, allowExternal: false });
          renderForwards();
        },
      }, "+ Правило"),
    ),
    fwdList,
    errorEl,
  );

  const validate = async () => {
    const showError = (msg: string) => {
      errorEl.textContent = msg;
      errorEl.hidden = false;
      errorEl.scrollIntoView({ block: "nearest" });
      return false;
    };
    const p = Number(port.value);
    const grp = group.value.trim();
    const rawUser = username.value.trim();
    const inherited = resolveInheritedUsername(grp, settings);
    if (!hostname.value.trim()) return showError("Укажите адрес хоста");
    if (!isValidGroupName(grp)) return showError("Название группы содержит управляющие символы");
    if (rawUser && !isValidUsername(rawUser)) return showError("Имя пользователя содержит недопустимые символы");
    if (!rawUser && !inherited.username) {
      return showError("Укажите пользователя (или задайте его для группы / в настройках)");
    }
    if (!(p >= 1 && p <= 65535)) return showError("Порт должен быть от 1 до 65535");
    if (auth.value === "key" && !keyPath.value.trim()) return showError("Укажите файл приватного ключа");
    for (const f of forwards) {
      if (!f.bindPort && f.kind !== "remote") return showError("У правила проброса не указан локальный порт");
      if (f.kind !== "dynamic" && (!f.targetHost || !f.targetPort)) return showError("У правила проброса не указан целевой хост/порт");
    }

    const host: Host = {
      id: duplicate ? "" : (existing?.id ?? ""),
      label: label.value.trim(),
      group: grp,
      hostname: hostname.value.trim(),
      port: p,
      username: rawUser,
      auth: auth.value as Host["auth"],
      keyPath: auth.value === "key" ? keyPath.value.trim() : null,
      forwards,
      theme: theme.value,
      accent: accent.value,
      icon,
    };
    try {
      await api.saveHost(host);
      return true;
    } catch (e) {
      return showError(errorMessage(e));
    }
  };

  const title = duplicate ? "Дублировать хост" : existing ? "Редактировать хост" : "Новый хост";
  const r = await showModal(title, body, [{ label: "Сохранить", value: "save", kind: "primary" }], {
    wide: true,
    validate,
  });
  return r === "save";
}
