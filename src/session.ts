import { Terminal } from "@xterm/xterm";
import { CanvasAddon } from "@xterm/addon-canvas";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { api, errorMessage, ForwardStatus, HostKeyError, Host, isCmdError, ShellEvent } from "./api";
import { clear, h } from "./dom";
import { confirmDialog, promptText } from "./modal";
import { comboFromEvent, getSettings, isValidUsername, resolveAccent, resolveTheme, resolveUsername } from "./settings";
import { SftpPanel } from "./sftp";
import { applyAccent, applyTheme, terminalTheme } from "./themes";

export type SessionStatus = "connecting" | "connected" | "closed";

const encoder = new TextEncoder();

/** The preview box scrolls, so show enough for the user to actually review the paste. */
const PASTE_PREVIEW_LINES = 500;

/** Makes zero-width and bidi-control characters visible, so a preview can't hide or reorder text. */
function revealInvisible(text: string): string {
  return text.replace(
    /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g,
    (c) => `⟦U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}⟧`,
  );
}

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const SOFTWARE_RENDERER_RE =
  /swiftshader|microsoft basic render driver|llvmpipe|softpipe|software rasterizer|d3d11 warp/i;

/**
 * Software WebGL2 (Microsoft Basic Render Driver / WARP on Windows Server,
 * SwiftShader on older Windows 10 GPUs or over RDP) is slower than 2D canvas
 * for full-screen TUIs. Probe with failIfMajorPerformanceCaveat first.
 */
function hasHardwareWebgl2(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2", {
      antialias: false,
      depth: false,
      failIfMajorPerformanceCaveat: true,
    });
    if (!gl) return false;
    try {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      const renderer = String(
        (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null) ??
          gl.getParameter(gl.RENDERER) ??
          "",
      );
      return !SOFTWARE_RENDERER_RE.test(renderer);
    } finally {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    return false;
  }
}

export class SessionTab {
  readonly id = crypto.randomUUID();
  readonly el: HTMLElement;
  status: SessionStatus = "closed";

  private readonly term: Terminal;
  private readonly fit = new FitAddon();
  private readonly termEl: HTMLElement;
  private readonly sftpEl: HTMLElement;
  private readonly fwdEl: HTMLElement;
  private readonly endpointEl: HTMLElement;
  /** SSH / SFTP switcher; mounted in the top bar while this tab is active. */
  readonly switcher: HTMLElement;
  /** Endpoint, tunnels and reconnect; mounted in the bottom status bar while this tab is active. */
  readonly statusEl: HTMLElement;
  private readonly modeBtns: Record<"terminal" | "sftp", HTMLButtonElement>;
  private readonly reconnectBtn: HTMLButtonElement;
  private readonly resizeObserver: ResizeObserver;
  private sessionId: string | null = null;
  private sftp: SftpPanel | null = null;
  private mode: "terminal" | "sftp" = "terminal";
  private opened = false;
  private pending: number[] = [];
  private writing = false;
  private connecting = false;
  private disposed = false;
  private selectionTimer = 0;
  private latest: Host | null = null;

  constructor(
    public host: Host,
    private readonly onChange: () => void,
  ) {
    this.term = new Terminal({
      fontFamily: '"JetBrains Mono", "Cascadia Mono", Consolas, "Courier New", monospace',
      fontSize: 14,
      lineHeight: 1.15,
      cursorBlink: true,
      scrollback: 10000,
      allowProposedApi: true,
      // OSC 8 hyperlinks are server-controlled: xterm's default handler would offer to
      // open them in a new browser window. This app never opens URLs.
      linkHandler: { activate: () => {} },
      theme: terminalTheme(resolveTheme(host, getSettings()).theme),
    });
    this.term.loadAddon(this.fit);

    this.termEl = h("div", { class: "term" });
    this.sftpEl = h("div", { class: "sftp-host" });
    this.sftpEl.hidden = true;
    this.fwdEl = h("div", { class: "fwd-chips" });
    this.modeBtns = {
      terminal: h("button", { class: "seg active", onclick: () => this.setMode("terminal") }, "SSH"),
      sftp: h("button", { class: "seg", onclick: () => this.setMode("sftp") }, "SFTP"),
    };
    this.reconnectBtn = h("button", { class: "btn small", onclick: () => this.start() }, "Переподключить");
    this.reconnectBtn.hidden = true;
    this.endpointEl = h("span", { class: "muted small" }, `${this.effectiveUsername || "?"}@${host.hostname}:${host.port}`);

    this.switcher = h("div", { class: "segmented" }, this.modeBtns.terminal, this.modeBtns.sftp);
    this.statusEl = h("div", { class: "status-session" }, this.endpointEl, this.fwdEl, this.reconnectBtn);
    this.el = h("div", { class: "view session" }, h("div", { class: "session-body" }, this.termEl, this.sftpEl));
    this.el.hidden = true;
    applyTheme(this.el, resolveTheme(host, getSettings()).theme);
    applyAccent(this.el, resolveAccent(host, getSettings()).accent);

    this.term.onData((d) => {
      if (this.status === "connected") this.send(encoder.encode(d));
      else if (this.status === "closed" && d === "\r") this.start();
    });
    this.term.onBinary((d) => {
      if (this.status !== "connected") return;
      const bytes = new Uint8Array(d.length);
      for (let i = 0; i < d.length; i++) bytes[i] = d.charCodeAt(i) & 0xff;
      this.send(bytes);
    });
    this.term.onResize(({ cols, rows }) => {
      if (this.sessionId) api.resize(this.sessionId, cols, rows).catch(() => {});
    });
    // Copy / paste shortcuts from the settings (rebindable).
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const combo = comboFromEvent(e);
      if (!combo) return true;
      const { keyCopy, keyPaste } = getSettings();

      if (combo === keyCopy) {
        if (this.term.hasSelection()) {
          writeText(this.term.getSelection()).catch(() => {});
          this.term.clearSelection();
          e.preventDefault();
          return false;
        }
        // Nothing selected: plain Ctrl+C keeps its terminal meaning (SIGINT);
        // any other copy shortcut is swallowed so it doesn't send a stray control code.
        if (combo === "Ctrl+C") return true;
        e.preventDefault();
        return false;
      }
      if (combo === keyPaste) {
        // Stop the browser's own paste event so the text isn't inserted twice.
        e.preventDefault();
        this.paste();
        return false;
      }
      return true;
    });

    // Copy on select (debounced: the selection changes continuously while dragging).
    this.term.onSelectionChange(() => {
      if (!getSettings().copyOnSelect) return;
      window.clearTimeout(this.selectionTimer);
      this.selectionTimer = window.setTimeout(() => {
        const sel = this.term.getSelection();
        if (sel) writeText(sel).catch(() => {});
      }, 150);
    });

    // Right click pastes when "copy on select" is on; otherwise it does nothing
    // (the WebView's own context menu is never shown in the terminal).
    this.termEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (getSettings().copyOnSelect) this.paste();
    });

    // Native paste events (Shift+Insert, Ctrl+Shift+V, …) would reach xterm's own handler,
    // which pastes the raw clipboard. Route them through the same checks as the paste shortcut.
    this.termEl.addEventListener(
      "paste",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.paste();
      },
      true,
    );

    this.resizeObserver = new ResizeObserver(() => this.fitNow());
    this.resizeObserver.observe(this.termEl);
  }

  /**
   * Picks up host edits. Cosmetic fields (name, group, icon, theme, color) apply at once;
   * the address, port and user shown for a live connection stay as they are and the full
   * record is adopted on the next (re)connect, which always uses the stored host.
   */
  updateAppearance(h: Host) {
    this.latest = { ...h };
    this.host = { ...this.host, label: h.label, group: h.group, icon: h.icon, theme: h.theme, accent: h.accent };
    this.refreshTheme();
  }

  /** Re-resolves host -> group -> global theme (after settings changed). */
  refreshTheme() {
    const { theme } = resolveTheme(this.host, getSettings());
    applyTheme(this.el, theme);
    applyAccent(this.el, resolveAccent(this.host, getSettings()).accent);
    this.term.options.theme = terminalTheme(theme);
  }

  get title() {
    return this.host.label || this.host.hostname;
  }

  setVisible(visible: boolean) {
    this.el.hidden = !visible;
    if (visible && this.mode === "terminal") {
      requestAnimationFrame(() => {
        this.fitNow();
        this.term.focus();
      });
    }
  }

  async handleDrop(paths: string[]) {
    if (this.mode === "sftp" && this.sftp) await this.sftp.upload(paths);
  }

  /**
   * Pastes the clipboard into the terminal, defensively:
   *  - control characters (ESC, C1 codes…) are stripped, so clipboard content
   *    can't inject escape sequences or break out of bracketed paste;
   *  - text containing a line break is confirmed first unless the remote side
   *    has bracketed paste on — otherwise it would be executed immediately
   *    (classic "copied a command from a web page" attack).
   */
  private async paste() {
    let text: string;
    try {
      text = await readText();
    } catch {
      return;
    }
    // eslint-disable-next-line no-control-regex
    text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x80-\x9f]/g, "");
    if (!text || this.status !== "connected") return;

    if (/[\r\n]/.test(text) && !this.term.modes.bracketedPasteMode) {
      const lines = text.replace(/\r\n?/g, "\n").split("\n");
      const shown = lines.slice(0, PASTE_PREVIEW_LINES);
      const preview =
        revealInvisible(shown.join("\n")) +
        (lines.length > shown.length ? `\n… и ещё строк: ${lines.length - shown.length} (не показаны)` : "");
      const ok = await confirmDialog(
        "Вставить несколько строк?",
        h(
          "div",
          { class: "form" },
          h("p", {}, `Текст содержит перевод строки — команды будут выполнены сразу после вставки. Проверьте, что именно вставляется (строк: ${lines.length}):`),
          h("pre", { class: "paste-preview" }, preview),
        ),
        "Вставить",
      );
      this.term.focus();
      if (!ok) return;
    }
    this.term.paste(text);
  }

  private enableCanvasRenderer() {
    try {
      this.term.loadAddon(new CanvasAddon());
    } catch {
      /* keep the DOM renderer as a last resort */
    }
  }

  /**
   * Prefer hardware WebGL2; fall back to the 2D canvas renderer when WebGL2 is
   * unavailable, software-emulated (Windows 10 / Server / RDP), or loses context.
   */
  private enableRenderer() {
    if (hasHardwareWebgl2()) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webgl.dispose();
          if (this.disposed) return;
          this.enableCanvasRenderer();
          // Switching renderers can change cell metrics, so re-fit the grid.
          requestAnimationFrame(() => this.fitNow());
        });
        this.term.loadAddon(webgl);
        return;
      } catch {
        /* WebGL2 init failed: fall back to 2D canvas */
      }
    }
    this.enableCanvasRenderer();
  }

  private fitNow() {
    if (this.el.hidden || this.mode !== "terminal" || !this.opened) return;
    try {
      this.fit.fit();
    } catch {
      /* not laid out yet */
    }
  }

  private setStatus(s: SessionStatus) {
    this.status = s;
    this.reconnectBtn.hidden = s !== "closed";
    this.onChange();
  }

  private setMode(mode: "terminal" | "sftp") {
    this.mode = mode;
    this.modeBtns.terminal.classList.toggle("active", mode === "terminal");
    this.modeBtns.sftp.classList.toggle("active", mode === "sftp");
    this.termEl.hidden = mode !== "terminal";
    this.sftpEl.hidden = mode !== "sftp";
    if (mode === "terminal") {
      requestAnimationFrame(() => {
        this.fitNow();
        this.term.focus();
      });
      return;
    }
    if (!this.sessionId) {
      clear(this.sftpEl);
      this.sftpEl.append(h("div", { class: "empty" }, "Нет подключения. Переподключитесь, чтобы открыть SFTP."));
      this.sftp = null;
      return;
    }
    if (!this.sftp) {
      this.sftp = new SftpPanel(this.sessionId);
      clear(this.sftpEl);
      this.sftpEl.append(this.sftp.el);
      this.sftp.load("");
    }
  }

  private send(bytes: Uint8Array) {
    for (const b of bytes) this.pending.push(b);
    if (!this.writing) this.flush();
  }

  /** Writes are serialized so keystrokes never get reordered. */
  private async flush() {
    this.writing = true;
    while (this.pending.length && this.sessionId) {
      const chunk = this.pending;
      this.pending = [];
      try {
        await api.write(this.sessionId, chunk);
      } catch {
        break;
      }
    }
    this.pending = [];
    this.writing = false;
  }

  private onEvent(ev: ShellEvent) {
    switch (ev.type) {
      case "data":
        this.term.write(b64ToBytes(ev.data));
        break;
      case "exit":
        break;
      case "closed": {
        const id = this.sessionId;
        this.sessionId = null;
        this.sftp = null;
        if (id) api.disconnect(id).catch(() => {});
        this.term.write(
          `\r\n\x1b[90m── Соединение закрыто${ev.reason ? `: ${ev.reason}` : ""}. Нажмите Enter, чтобы переподключиться ──\x1b[0m\r\n`,
        );
        this.renderForwards([]);
        this.setStatus("closed");
        if (this.mode === "sftp") this.setMode("sftp");
        break;
      }
    }
  }

  private renderForwards(list: ForwardStatus[]) {
    clear(this.fwdEl);
    for (const f of list) {
      this.fwdEl.append(
        h("span", { class: "chip " + (f.ok ? "ok" : "bad"), title: f.error ?? "Туннель активен" }, `${f.ok ? "●" : "✕"} ${f.description}`),
      );
    }
  }

  private async confirmHostKey(err: HostKeyError): Promise<boolean> {
    const mismatch = err.kind === "hostKeyMismatch";
    const body = h(
      "div",
      { class: "form" },
      mismatch
        ? h(
            "p",
            { class: "warn" },
            "ВНИМАНИЕ: ключ сервера изменился! Это может означать атаку «человек посередине» — или сервер просто переустановили. Продолжайте, только если уверены.",
          )
        : h("p", {}, `Подключение к ${err.host}:${err.port} впервые. Проверьте отпечаток ключа сервера:`),
      h("code", { class: "fingerprint" }, err.fingerprint),
      h("p", { class: "muted small" }, err.keyLine.split(" ")[0]),
    );
    return confirmDialog(
      mismatch ? "Ключ хоста изменился" : "Неизвестный хост",
      body,
      mismatch ? "Заменить ключ и подключиться" : "Доверять и подключиться",
      mismatch,
    );
  }

  get effectiveUsername(): string {
    return resolveUsername(this.host, getSettings()).username;
  }

  private async askSecret(reason: string | null): Promise<string | null> {
    const isKey = this.host.auth === "key";
    const user = this.effectiveUsername;
    const r = await promptText(isKey ? "Парольная фраза ключа" : `Пароль для ${user}@${this.host.hostname}`, isKey ? "Парольная фраза" : "Пароль", {
      password: true,
      hint: reason ?? undefined,
    });
    return r ? r.value : null;
  }

  async start() {
    if (this.disposed || this.connecting || this.status === "connected") return;
    this.connecting = true;
    try {
      await this.connectLoop();
    } finally {
      this.connecting = false;
    }
  }

  private async connectLoop() {
    if (!this.opened) {
      await document.fonts.load('14px "JetBrains Mono"').catch(() => {});
      if (this.disposed) return;
      this.term.open(this.termEl);
      this.opened = true;
      this.enableRenderer();
    }
    if (this.latest) {
      this.host = this.latest;
      this.latest = null;
    }
    const user = this.effectiveUsername;
    this.endpointEl.textContent = `${user || "?"}@${this.host.hostname}:${this.host.port}`;
    this.setStatus("connecting");
    this.fitNow();
    if (!user) {
      return this.fail("Не указано имя пользователя (задайте в хосте, в группе или в настройках)");
    }
    if (!isValidUsername(user)) {
      return this.fail("Имя пользователя содержит недопустимые символы");
    }
    this.term.write(`\x1b[90mПодключение к ${user}@${this.host.hostname}:${this.host.port}…\x1b[0m\r\n`);

    let secret: string | null = null;
    if (this.host.auth === "password") {
      secret = await this.askSecret(null);
      if (this.disposed) return;
      if (secret === null) return this.fail("Отменено");
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      let active = true;
      try {
        this.fitNow();
        const res = await api.connect(this.host.id, this.term.cols, this.term.rows, secret, (ev) => {
          if (this.disposed || !active) return;
          if (ev.type === "closed") active = false;
          this.onEvent(ev);
        });
        if (this.disposed || !active) {
          await api.disconnect(res.sessionId).catch(() => {});
          return;
        }
        this.sessionId = res.sessionId;
        this.renderForwards(res.forwards);
        this.setStatus("connected");
        if (this.mode === "sftp") this.setMode("sftp");
        else this.term.focus();
        return;
      } catch (e) {
        active = false;
        if (this.disposed) return;
        if (isCmdError(e) && (e.kind === "hostKeyUnknown" || e.kind === "hostKeyMismatch")) {
          const trusted = await this.confirmHostKey(e);
          if (this.disposed) return;
          if (!trusted) return this.fail("Ключ хоста не принят");
          try {
            await api.trustHostKey(e.host, e.port, e.keyLine);
          } catch (err) {
            if (this.disposed) return;
            return this.fail(errorMessage(err));
          }
          if (this.disposed) return;
          continue;
        }
        if (isCmdError(e) && e.kind === "authFailed") {
          this.term.write(`\x1b[33m${e.message}\x1b[0m\r\n`);
          secret = await this.askSecret(e.message);
          if (this.disposed) return;
          if (secret === null) return this.fail("Отменено");
          continue;
        }
        return this.fail(errorMessage(e));
      }
    }
    this.fail("Слишком много попыток");
  }

  private fail(message: string) {
    this.term.write(`\x1b[31m✕ ${message}\x1b[0m\r\n\x1b[90mНажмите Enter, чтобы попробовать снова.\x1b[0m\r\n`);
    this.setStatus("closed");
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.resizeObserver.disconnect();
    if (this.sessionId) {
      const id = this.sessionId;
      this.sessionId = null;
      await api.disconnect(id).catch(() => {});
    }
    this.term.dispose();
  }
}
