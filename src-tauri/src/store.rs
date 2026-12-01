//! Local host storage. Host metadata lives in a JSON file in the app data
//! directory. Passwords and key passphrases are never stored: they are asked
//! for on every connection and kept only in memory. Nothing ever leaves the machine.

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex};

use crate::{
    local_path::{expand_home, require_local_path},
    settings::{resolve_username, Settings},
};

/// Service name under which older versions saved secrets in Windows Credential
/// Manager. Used only to wipe those leftovers.
const LEGACY_KEYRING_SERVICE: &str = "ssh-cluent";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AuthMethod {
    Password,
    Key,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ForwardKind {
    /// -L: local port -> remote target through the server
    Local,
    /// -R: server port -> local target
    Remote,
    /// -D: local SOCKS5 proxy
    Dynamic,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Forward {
    #[serde(default)]
    pub id: String,
    pub kind: ForwardKind,
    pub bind_host: String,
    pub bind_port: u16,
    #[serde(default)]
    pub target_host: String,
    #[serde(default)]
    pub target_port: u16,
    /// Explicit consent to listen on a non-loopback address (reachable from the network).
    #[serde(default)]
    pub allow_external: bool,
}

/// `localhost` or a loopback IP literal.
pub fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().trim_start_matches('[').trim_end_matches(']');
    h.eq_ignore_ascii_case("localhost") || h.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

impl Forward {
    /// Local and dynamic forwards listen on this machine; binding them to a
    /// non-loopback address needs explicit consent. (-R binds on the server.)
    pub fn needs_consent(&self) -> bool {
        self.kind != ForwardKind::Remote && !is_loopback_host(&self.bind_host)
    }

    pub fn describe(&self) -> String {
        match self.kind {
            ForwardKind::Local => format!(
                "L {}:{} → {}:{}",
                self.bind_host, self.bind_port, self.target_host, self.target_port
            ),
            ForwardKind::Remote => format!(
                "R {}:{} → {}:{}",
                self.bind_host, self.bind_port, self.target_host, self.target_port
            ),
            ForwardKind::Dynamic => format!("D SOCKS5 {}:{}", self.bind_host, self.bind_port),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Host {
    #[serde(default)]
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub group: String,
    pub hostname: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthMethod,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub forwards: Vec<Forward>,
    /// Per-host theme override; empty means inherit from group / global.
    #[serde(default)]
    pub theme: String,
    /// Per-host accent color override; empty means inherit from group / global.
    #[serde(default)]
    pub accent: String,
    /// Card icon id; empty means the first letter of the name.
    #[serde(default)]
    pub icon: String,
}

pub struct Store {
    path: PathBuf,
    lock: Mutex<()>,
}

impl Store {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
        }
    }

    fn load(&self) -> Result<Vec<Host>> {
        if !self.path.exists() {
            return Ok(Vec::new());
        }
        let bytes = std::fs::read(&self.path).context("reading hosts file")?;
        serde_json::from_slice(&bytes).context("parsing hosts file")
    }

    fn save(&self, hosts: &[Host]) -> Result<()> {
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(hosts)?).context("writing hosts file")?;
        std::fs::rename(&tmp, &self.path).context("replacing hosts file")?;
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<Host>> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.load()
    }

    /// Removes passwords/passphrases that older versions saved in Windows
    /// Credential Manager for any of the known hosts.
    pub fn purge_legacy_secrets(&self) {
        if let Ok(hosts) = self.list() {
            for h in hosts {
                purge_legacy_secret(&h.id);
            }
        }
    }

    pub fn get(&self, id: &str) -> Result<Host> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.load()?
            .into_iter()
            .find(|h| h.id == id)
            .context("host not found")
    }

    pub fn upsert(&self, mut host: Host, settings: &Settings) -> Result<Host> {
        host.hostname = host.hostname.trim().to_string();
        host.username = host.username.trim().to_string();
        host.group = host.group.trim().to_string();
        host.label = host.label.trim().to_string();
        validate_hostname(&host.hostname)?;
        if host.port == 0 {
            bail!("Порт должен быть от 1 до 65535");
        }
        validate_username(&host.username)?;
        if host.username.is_empty() {
            resolve_username(&host, settings)?;
        }
        if host.label.chars().any(char::is_control) {
            bail!("Название содержит управляющие символы");
        }
        validate_group_name(&host.group)?;
        host.theme = host.theme.trim().to_string();
        validate_theme_optional(&host.theme)?;
        host.accent = host.accent.trim().to_string();
        validate_accent_optional(&host.accent)?;
        host.icon = host.icon.trim().to_string();
        validate_icon_optional(&host.icon)?;
        if let Some(path) = &host.key_path {
            require_local_path(&expand_home(path.trim()))?;
        }
        for f in &host.forwards {
            if !f.bind_host.trim().is_empty() {
                validate_hostname(f.bind_host.trim())?;
            }
            if f.kind != ForwardKind::Dynamic {
                validate_hostname(&f.target_host)?;
            }
        }
        if host.label.is_empty() {
            host.label = host.hostname.clone();
        }
        if host.id.is_empty() {
            host.id = uuid::Uuid::new_v4().to_string();
        }
        for f in &mut host.forwards {
            if f.id.is_empty() {
                f.id = uuid::Uuid::new_v4().to_string();
            }
            if f.bind_host.trim().is_empty() {
                f.bind_host = "127.0.0.1".into();
            }
            f.bind_host = f.bind_host.trim().to_string();
            if f.needs_consent() {
                if !f.allow_external {
                    bail!(
                        "Правило {} открывает порт для всей сети. Разрешите это явно в правиле проброса или используйте 127.0.0.1",
                        f.describe()
                    );
                }
            } else {
                f.allow_external = false;
            }
        }

        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut hosts = self.load()?;
        match hosts.iter_mut().find(|h| h.id == host.id) {
            Some(existing) => *existing = host.clone(),
            None => hosts.push(host.clone()),
        }
        self.save(&hosts)?;
        Ok(host)
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut hosts = self.load()?;
        hosts.retain(|h| h.id != id);
        self.save(&hosts)?;
        purge_legacy_secret(id);
        Ok(())
    }
}

pub fn validate_username(u: &str) -> Result<()> {
    if u.chars().any(|c| c.is_control() || c.is_whitespace()) {
        bail!("Имя пользователя содержит недопустимые символы");
    }
    Ok(())
}

pub const THEMES: &[&str] = &["flexoki-dark", "flexoki-light"];
pub const ACCENTS: &[&str] = &["red", "orange", "yellow", "green", "cyan", "blue", "purple", "magenta"];

pub const ICON_NAMES: &[&str] = &[
    "windows", "linux", "ubuntu", "debian", "macos", "freebsd", "redhat", "fileserver", "network", "cloud",
    "database", "gitlab", "wazuh", "zabbix",
];

/// Empty means default; otherwise a letter a-z or a known icon name.
pub fn validate_icon_optional(i: &str) -> Result<()> {
    let letter = i.len() == 1 && i.chars().all(|c| c.is_ascii_lowercase());
    if !i.is_empty() && !letter && !ICON_NAMES.contains(&i) {
        bail!("Неизвестная иконка: {i}");
    }
    Ok(())
}

pub fn validate_accent_optional(a: &str) -> Result<()> {
    if !a.is_empty() {
        validate_accent(a)?;
    }
    Ok(())
}

pub fn validate_accent(a: &str) -> Result<()> {
    if !ACCENTS.contains(&a) {
        bail!("Неизвестный акцентный цвет: {a}");
    }
    Ok(())
}

/// Empty means "inherit"; otherwise must be a known theme id.
pub fn validate_theme_optional(t: &str) -> Result<()> {
    if !t.is_empty() && !THEMES.contains(&t) {
        bail!("Неизвестная тема: {t}");
    }
    Ok(())
}

pub fn validate_group_name(g: &str) -> Result<()> {
    if g.chars().any(char::is_control) {
        bail!("Название группы содержит управляющие символы");
    }
    Ok(())
}

/// A host name / IP literal: no whitespace, control characters or the
/// characters that have meaning in known_hosts patterns and ssh syntax.
pub fn validate_hostname(h: &str) -> Result<()> {
    if h.is_empty() {
        bail!("Не указан адрес хоста");
    }
    if h.len() > 253
        || h.starts_with('-')
        || h.chars().any(|c| {
            c.is_whitespace()
                || c.is_control()
                || matches!(c, ',' | '[' | ']' | '/' | '\\' | '@' | '#' | '*' | '?' | '!' | '"' | '\'')
        })
    {
        bail!("Недопустимый адрес хоста: {h:?}");
    }
    Ok(())
}

fn purge_legacy_secret(id: &str) {
    if let Ok(e) = keyring::Entry::new(LEGACY_KEYRING_SERVICE, id) {
        let _ = e.delete_credential();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host_in(group: &str, username: &str) -> Host {
        Host {
            id: String::new(),
            label: "srv".into(),
            group: group.into(),
            hostname: "10.0.0.2".into(),
            port: 22,
            username: username.into(),
            auth: AuthMethod::Password,
            key_path: None,
            forwards: Vec::new(),
            theme: String::new(),
            accent: String::new(),
            icon: String::new(),
        }
    }

    #[test]
    fn non_loopback_forwards_need_consent() {
        for (host, loopback) in [("127.0.0.1", true), ("localhost", true), ("::1", true), ("[::1]", true), ("127.5.5.5", true), ("0.0.0.0", false), ("192.168.1.5", false), ("example.com", false)] {
            assert_eq!(is_loopback_host(host), loopback, "{host}");
        }
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path().join("hosts.json"));
        let fwd = |kind, bind: &str, allow| Forward {
            id: String::new(),
            kind,
            bind_host: bind.into(),
            bind_port: 8080,
            target_host: "db".into(),
            target_port: 5432,
            allow_external: allow,
        };
        let with = |f: Forward| {
            let mut h = host_in("", "root");
            h.forwards = vec![f];
            store.upsert(h, &Settings::default())
        };
        assert!(with(fwd(ForwardKind::Local, "0.0.0.0", false)).is_err());
        assert!(with(fwd(ForwardKind::Dynamic, "0.0.0.0", false)).is_err());
        assert!(with(fwd(ForwardKind::Remote, "0.0.0.0", false)).is_ok());
        assert!(with(fwd(ForwardKind::Local, "0.0.0.0", true)).unwrap().forwards[0].allow_external);
        assert!(!with(fwd(ForwardKind::Local, "127.0.0.1", true)).unwrap().forwards[0].allow_external);
    }

    #[test]
    fn upsert_validates_theme_accent_and_icon() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path().join("hosts.json"));
        let s = Settings::default();
        for (theme, accent, icon) in [("neon", "", ""), ("", "pink", ""), ("", "", "<svg>"), ("", "", "ab"), ("", "", "A")] {
            let mut h = host_in("", "root");
            (h.theme, h.accent, h.icon) = (theme.into(), accent.into(), icon.into());
            assert!(store.upsert(h, &s).is_err(), "{theme}/{accent}/{icon}");
        }
        let mut h = host_in("", "root");
        (h.theme, h.accent, h.icon) = (" flexoki-light ".into(), "red".into(), "gitlab".into());
        let saved = store.upsert(h, &s).unwrap();
        assert_eq!((saved.theme.as_str(), saved.accent.as_str(), saved.icon.as_str()), ("flexoki-light", "red", "gitlab"));
        let mut h = host_in("", "root");
        h.icon = "q".into();
        assert!(store.upsert(h, &s).is_ok());
    }

    #[test]
    fn upsert_supports_group_and_global_username_inheritance() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path().join("hosts.json"));

        let empty_settings = Settings::default();
        // No user anywhere -> rejected
        assert!(store.upsert(host_in("prod", ""), &empty_settings).is_err());

        // Group user configured -> empty host username allowed and group is trimmed
        let mut group_settings = Settings::default();
        group_settings
            .group_usernames
            .insert("prod".into(), "deploy".into());
        let saved = store
            .upsert(host_in("  prod  ", "   "), &group_settings)
            .unwrap();
        assert_eq!(saved.group, "prod");
        assert_eq!(saved.username, "");

        // Invalid explicit username is still rejected even when group has a user
        assert!(store
            .upsert(host_in("prod", "bad user"), &group_settings)
            .is_err());

        // Global user configured -> empty host username in another group allowed
        let global_settings = Settings {
            default_username: "ubuntu".into(),
            ..Default::default()
        };
        let saved_global = store
            .upsert(host_in("staging", ""), &global_settings)
            .unwrap();
        assert_eq!(saved_global.username, "");

        // Port 0 rejected
        let mut zero_port = host_in("", "root");
        zero_port.port = 0;
        assert!(store.upsert(zero_port, &empty_settings).is_err());

        // Control chars in group rejected
        assert!(store
            .upsert(host_in("prod\x07", "root"), &empty_settings)
            .is_err());
    }
}
