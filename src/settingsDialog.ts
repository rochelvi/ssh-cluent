import { getVersion } from "@tauri-apps/api/app";
import { errorMessage, Settings } from "./api";
import { clear, h } from "./dom";
import { showModal } from "./modal";
import {
  comboFromEvent,
  DEFAULT_SETTINGS,
  getSettings,
  isValidCombo,
  isValidGroupName,
  isValidUsername,
  saveSettings,
} from "./settings";
import { accentPicker, themeSelect } from "./themes";

/** Read-only input that records the next key combination pressed in it. */
function keyCapture(value: string) {
  const input = h("input", {
    class: "key-input",
    readOnly: true,
    value,
    title: "Кликните и нажмите сочетание клавиш",
    spellcheck: false,
  });
  input.dataset.keycapture = "1";
  input.addEventListener("keydown", (e) => {
    if (e.key === "Tab") return; // keep keyboard navigation
    e.preventDefault();
    e.stopPropagation();
    const combo = comboFromEvent(e);
    if (combo) input.value = combo;
  });
  return input;
}

export async function openSettings(knownGroups: string[] = []): Promise<boolean> {
  const s = getSettings();

  const copyOnSelect = h("input", { type: "checkbox", checked: s.copyOnSelect });
  const keyCopy = keyCapture(s.keyCopy);
  const keyPaste = keyCapture(s.keyPaste);
  const defaultUser = h("input", { value: s.defaultUsername, placeholder: "например, root", spellcheck: false });
  const globalTheme = themeSelect(s.theme);
  const accent = accentPicker(s.accent);
  const groupRows: Array<{ group: string; username: string; theme: string; accent: string }> = [
    ...new Set([...Object.keys(s.groupUsernames), ...Object.keys(s.groupThemes), ...Object.keys(s.groupAccents)]),
  ]
    .sort((a, b) => a.localeCompare(b))
    .map((group) => ({ group, username: s.groupUsernames[group] ?? "", theme: s.groupThemes[group] ?? "", accent: s.groupAccents[group] ?? "" }));

  const datalistId = "settings-groups-list";
  const suggestions = [...new Set([...knownGroups, ...Object.keys(s.groupUsernames), ...Object.keys(s.groupThemes)])]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  const groupList = h(
    "datalist",
    { id: datalistId },
    ...suggestions.map((g) => h("option", { value: g })),
  );

  const groupRowsEl = h("div", { class: "group-user-list" });
  const renderGroupRows = () => {
    clear(groupRowsEl);
    if (groupRows.length === 0) {
      groupRowsEl.append(
        h("p", { class: "muted small" }, "Не заданы. Пользователя группы можно также задать прямо в заголовке группы на вкладке «Хосты»."),
      );
      return;
    }
    groupRows.forEach((row, i) => {
      const gInput = h("input", {
        value: row.group,
        placeholder: "Группа",
        list: suggestions.length ? datalistId : undefined,
        spellcheck: false,
      });
      const uInput = h("input", {
        value: row.username,
        placeholder: "Пользователь",
        spellcheck: false,
      });
      const tSelect = themeSelect(row.theme, "Тема: как глобальная");
      tSelect.addEventListener("change", () => (row.theme = tSelect.value));
      gInput.addEventListener("input", () => (row.group = gInput.value));
      uInput.addEventListener("input", () => (row.username = uInput.value));
      groupRowsEl.append(
        h(
          "div",
          { class: "group-user-row" },
          gInput,
          uInput,
          tSelect,
          h(
            "button",
            {
              class: "icon-btn",
              title: "Удалить",
              type: "button",
              onclick: () => {
                groupRows.splice(i, 1);
                renderGroupRows();
              },
            },
            "✕",
          ),
        ),
      );
    });
  };
  renderGroupRows();

  const errorEl = h("p", { class: "error" });
  errorEl.hidden = true;
  const appVersion = await getVersion().catch(() => "");

  const body = h(
    "div",
    { class: "form settings" },
    suggestions.length ? groupList : null,
    h(
      "div",
      { class: "settings-cols" },
      h(
        "div",
        { class: "settings-col" },
          h("div", { class: "section-title first" }, h("span", {}, "Тема оформления")),
          h("label", { class: "field" }, h("span", {}, "Глобальная тема"), globalTheme),
          h(
            "p",
            { class: "muted small" },
            "Тема интерфейса. Группы и хосты могут переопределить её для своих сессий (терминал и SFTP): тема хоста → тема группы → глобальная тема.",
          ),

          h("div", { class: "field" }, h("span", {}, "Акцентный цвет"), accent.el),
          h("div", { class: "section-title" }, h("span", {}, "Терминал")),
          h(
            "label",
            { class: "toggle-row" },
            h(
              "span",
              {},
              h("span", { class: "toggle-title" }, "Копировать при выделении, вставлять правой кнопкой"),
              h("span", { class: "muted small block" }, "Выделенный текст сразу попадает в буфер обмена, а правая кнопка мыши вставляет его."),
            ),
            h("span", { class: "switch" }, copyOnSelect, h("span", { class: "slider" })),
          ),
          h(
            "div",
            { class: "section-title" },
            h("span", {}, "Сочетания клавиш"),
            h(
              "button",
              {
                class: "btn small ghost",
                type: "button",
                onclick: () => {
                  keyCopy.value = DEFAULT_SETTINGS.keyCopy;
                  keyPaste.value = DEFAULT_SETTINGS.keyPaste;
                },
              },
              "По умолчанию",
            ),
          ),
          h(
            "div",
            { class: "grid2" },
            h("label", { class: "field" }, h("span", {}, "Копировать"), keyCopy),
            h("label", { class: "field" }, h("span", {}, "Вставить"), keyPaste),
          ),
          h(
            "p",
            { class: "muted small" },
            "Кликните по полю и нажмите новое сочетание. Если копирование назначено на Ctrl+C, оно срабатывает только при выделенном тексте — без выделения Ctrl+C, как обычно, прерывает процесс.",
          ),
      ),
      h(
        "div",
        { class: "settings-col" },
          h("div", { class: "section-title first" }, h("span", {}, "Пользователи по умолчанию")),
          h("label", { class: "field" }, h("span", {}, "Глобальный пользователь"), defaultUser),
          h(
            "p",
            { class: "muted small" },
            "Приоритет: пользователь хоста → пользователь группы → глобальный пользователь. Также используется при импорте из ~/.ssh/config, если в конфиге не указан User.",
          ),
          h(
            "div",
            { class: "section-title" },
            h("span", {}, "Группы: пользователь и тема"),
            h(
              "button",
              {
                class: "btn small",
                type: "button",
                onclick: () => {
                  groupRows.push({ group: "", username: "", theme: "", accent: "" });
                  renderGroupRows();
                },
              },
              "+ Группа",
            ),
          ),
      groupRowsEl,
      h(
        "p",
        { class: "muted small settings-notes" },
        "Цвета: Flexoki, © 2023 Steph Ango (лицензия MIT), stephango.com/flexoki. Шрифт: JetBrains Mono (SIL OFL 1.1).",
      ),
      h("p", { class: "muted small build-info" }, `Cluent v${appVersion || "?"} build ${__BUILD_NUMBER__}`),
      ),
    ),
    errorEl,
  );

  const validate = async () => {
    const fail = (msg: string) => {
      errorEl.textContent = msg;
      errorEl.hidden = false;
      errorEl.scrollIntoView({ block: "nearest" });
      return false;
    };
    for (const [name, field] of [["копирования", keyCopy], ["вставки", keyPaste]] as const) {
      if (!isValidCombo(field.value)) {
        return fail(`Сочетание ${name} «${field.value}» должно включать Ctrl, Alt или Win (либо быть Insert / F1–F12).`);
      }
    }
    if (keyCopy.value === keyPaste.value) return fail("Копирование и вставка не могут использовать одно сочетание.");

    const defUser = defaultUser.value.trim();
    if (defUser && !isValidUsername(defUser)) {
      return fail("Глобальный пользователь содержит недопустимые символы.");
    }

    const groupUsernames: Record<string, string> = Object.create(null);
    const groupThemes: Record<string, string> = Object.create(null);
    const groupAccents: Record<string, string> = Object.create(null);
    const seen: Record<string, boolean> = Object.create(null);
    for (const row of groupRows) {
      const g = row.group.trim();
      const u = row.username.trim();
      if (!g && !u && !row.theme && !row.accent) continue;
      if (!g) return fail("Укажите название группы.");
      if (!u && !row.theme && !row.accent) return fail(`Укажите пользователя или тему для группы «${g}».`);
      if (!isValidGroupName(g)) return fail(`Название группы «${g}» содержит управляющие символы.`);
      if (u && !isValidUsername(u)) return fail(`Пользователь для группы «${g}» содержит недопустимые символы.`);
      if (Object.prototype.hasOwnProperty.call(seen, g)) {
        return fail(`Группа «${g}» указана более одного раза.`);
      }
      seen[g] = true;
      if (u) groupUsernames[g] = u;
      if (row.theme) groupThemes[g] = row.theme;
      if (row.accent) groupAccents[g] = row.accent;
    }

    const next: Settings = {
      copyOnSelect: copyOnSelect.checked,
      keyCopy: keyCopy.value,
      keyPaste: keyPaste.value,
      defaultUsername: defUser,
      groupUsernames,
      theme: globalTheme.value,
      accent: accent.value,
      groupThemes,
      groupAccents,
    };
    try {
      await saveSettings(next);
      return true;
    } catch (e) {
      return fail(errorMessage(e));
    }
  };

  const r = await showModal("Настройки", body, [{ label: "Сохранить", value: "save", kind: "primary" }], { validate, className: "settings-modal" });
  return r === "save";
}
