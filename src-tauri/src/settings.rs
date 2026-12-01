//! Application settings, stored in settings.json in the app data directory.

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::PathBuf, sync::Mutex};

use crate::store::{validate_accent, validate_accent_optional, validate_group_name, validate_theme_optional, validate_username, Host};

pub const DEFAULT_THEME: &str = "flexoki-dark";
pub const DEFAULT_ACCENT: &str = "blue";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Copy text to the clipboard as soon as it is selected; right click pastes.
    pub copy_on_select: bool,
    /// Copy shortcut, e.g. "Ctrl+C" or "Ctrl+Shift+C".
    pub key_copy: String,
    /// Paste shortcut, e.g. "Ctrl+V" or "Shift+Insert".
    pub key_paste: String,
    /// Fallback user for hosts without an explicit or group user, and for
    /// imported hosts without `User`.
    pub default_username: String,
    /// Per-group fallback user, keyed by exact trimmed group name.
    pub group_usernames: BTreeMap<String, String>,
    /// Global theme id (e.g. "flexoki-dark").
    pub theme: String,
    /// Accent color name from the Flexoki palette (e.g. "blue").
    pub accent: String,
    /// Per-group theme override, keyed by exact trimmed group name.
    pub group_themes: BTreeMap<String, String>,
    /// Per-group accent color override, keyed by exact trimmed group name.
    pub group_accents: BTreeMap<String, String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: DEFAULT_THEME.into(),
            accent: DEFAULT_ACCENT.into(),
            group_themes: BTreeMap::new(),
            group_accents: BTreeMap::new(),
            copy_on_select: false,
            key_copy: "Ctrl+C".into(),
            key_paste: "Ctrl+V".into(),
            default_username: String::new(),
            group_usernames: BTreeMap::new(),
        }
    }
}

impl Settings {
    pub fn normalized(&self) -> Result<Self> {
        let default_username = self.default_username.trim().to_string();
        validate_username(&default_username)?;

        let mut group_usernames = BTreeMap::new();
        for (raw_group, raw_user) in &self.group_usernames {
            let group = raw_group.trim();
            let user = raw_user.trim();
            if group.is_empty() || user.is_empty() {
                continue;
            }
            validate_group_name(group)?;
            validate_username(user)?;
            if let Some(prev) = group_usernames.insert(group.to_string(), user.to_string()) {
                if prev != user {
                    bail!("Дублирующееся имя группы: {group}");
                }
            }
        }

        let theme = self.theme.trim();
        let theme = if theme.is_empty() { DEFAULT_THEME } else { theme };
        validate_theme_optional(theme)?;
        let accent = self.accent.trim();
        let accent = if accent.is_empty() { DEFAULT_ACCENT } else { accent };
        validate_accent(accent)?;
        let mut group_themes = BTreeMap::new();
        for (raw_group, raw_theme) in &self.group_themes {
            let group = raw_group.trim();
            let t = raw_theme.trim();
            if group.is_empty() || t.is_empty() {
                continue;
            }
            validate_group_name(group)?;
            validate_theme_optional(t)?;
            group_themes.insert(group.to_string(), t.to_string());
        }

        let mut group_accents = BTreeMap::new();
        for (raw_group, raw_accent) in &self.group_accents {
            let group = raw_group.trim();
            let a = raw_accent.trim();
            if group.is_empty() || a.is_empty() {
                continue;
            }
            validate_group_name(group)?;
            validate_accent_optional(a)?;
            group_accents.insert(group.to_string(), a.to_string());
        }

        Ok(Self {
            group_accents,
            theme: theme.to_string(),
            accent: accent.to_string(),
            group_themes,
            copy_on_select: self.copy_on_select,
            key_copy: self.key_copy.clone(),
            key_paste: self.key_paste.clone(),
            default_username,
            group_usernames,
        })
    }
}

/// Resolves the effective SSH username for `host` with precedence:
/// 1. host.username
/// 2. settings.group_usernames[host.group]
/// 3. settings.default_username
pub fn resolve_username(host: &Host, settings: &Settings) -> Result<String> {
    let host_user = host.username.trim();
    if !host_user.is_empty() {
        validate_username(host_user)?;
        return Ok(host_user.to_string());
    }
    let group = host.group.trim();
    if !group.is_empty() {
        if let Some(group_user) = settings.group_usernames.get(group) {
            let group_user = group_user.trim();
            if !group_user.is_empty() {
                validate_username(group_user)?;
                return Ok(group_user.to_string());
            }
        }
    }
    let default_user = settings.default_username.trim();
    if !default_user.is_empty() {
        validate_username(default_user)?;
        return Ok(default_user.to_string());
    }
    bail!("Не указано имя пользователя (задайте в хосте, в группе или в настройках)")
}

pub struct SettingsStore {
    path: PathBuf,
    lock: Mutex<()>,
}

impl SettingsStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
        }
    }

    pub fn get(&self) -> Settings {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        std::fs::read(&self.path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn set(&self, settings: &Settings) -> Result<Settings> {
        let normalized = settings.normalized()?;
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&normalized)?).context("writing settings")?;
        std::fs::rename(&tmp, &self.path).context("replacing settings")?;
        Ok(normalized)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::AuthMethod;

    fn sample_host(group: &str, username: &str) -> Host {
        Host {
            id: String::new(),
            label: "web".into(),
            group: group.into(),
            hostname: "10.0.0.1".into(),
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
    fn resolve_username_precedence() {
        let mut settings = Settings {
            default_username: "global-user".into(),
            ..Default::default()
        };
        settings
            .group_usernames
            .insert("prod".into(), "prod-user".into());

        assert_eq!(
            resolve_username(&sample_host("prod", "host-user"), &settings).unwrap(),
            "host-user"
        );
        assert_eq!(
            resolve_username(&sample_host("prod", ""), &settings).unwrap(),
            "prod-user"
        );
        assert_eq!(
            resolve_username(&sample_host(" prod ", "   "), &settings).unwrap(),
            "prod-user"
        );
        assert_eq!(
            resolve_username(&sample_host("staging", ""), &settings).unwrap(),
            "global-user"
        );
        assert_eq!(
            resolve_username(&sample_host("", ""), &settings).unwrap(),
            "global-user"
        );

        let empty = Settings::default();
        assert!(resolve_username(&sample_host("prod", ""), &empty).is_err());
    }

    #[test]
    fn resolve_username_rejects_invalid_values_from_disk() {
        let mut settings = Settings::default();
        settings
            .group_usernames
            .insert("prod".into(), "bad user".into());
        assert!(resolve_username(&sample_host("prod", ""), &settings).is_err());

        let bad_global = Settings {
            default_username: "root\nadmin".into(),
            ..Default::default()
        };
        assert!(resolve_username(&sample_host("", ""), &bad_global).is_err());
        assert!(resolve_username(&sample_host("", "root\x00"), &Settings::default()).is_err());
    }

    #[test]
    fn settings_normalize_and_persist() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));

        let mut raw = Settings {
            default_username: "  ubuntu  ".into(),
            ..Default::default()
        };
        raw.group_usernames
            .insert("  prod  ".into(), "  deploy ".into());
        raw.group_usernames.insert("empty-user".into(), "   ".into());
        raw.group_usernames.insert("   ".into(), "orphan".into());

        let saved = store.set(&raw).unwrap();
        assert_eq!(saved.default_username, "ubuntu");
        assert_eq!(saved.group_usernames.len(), 1);
        assert_eq!(
            saved.group_usernames.get("prod").map(String::as_str),
            Some("deploy")
        );
        assert_eq!(store.get(), saved);

        // Reject invalid usernames and group names.
        let mut bad_user = Settings::default();
        bad_user
            .group_usernames
            .insert("prod".into(), "bad user".into());
        assert!(store.set(&bad_user).is_err());

        let mut bad_group = Settings::default();
        bad_group
            .group_usernames
            .insert("prod\nops".into(), "deploy".into());
        assert!(store.set(&bad_group).is_err());

        let bad_default = Settings {
            default_username: "a\tb".into(),
            ..Default::default()
        };
        assert!(store.set(&bad_default).is_err());

        // Reject conflicting duplicates after trimming.
        let mut dup = Settings::default();
        dup.group_usernames.insert("prod".into(), "alice".into());
        dup.group_usernames.insert(" prod ".into(), "bob".into());
        assert!(store.set(&dup).is_err());
    }

    #[test]
    fn validates_theme_accent_and_group_overrides() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));

        let defaults = store.set(&Settings { theme: "  ".into(), accent: "".into(), ..Default::default() }).unwrap();
        assert_eq!((defaults.theme.as_str(), defaults.accent.as_str()), ("flexoki-dark", "blue"));

        for bad in [
            Settings { theme: "neon".into(), ..Default::default() },
            Settings { accent: "pink".into(), ..Default::default() },
            Settings { group_themes: [("prod".into(), "neon".into())].into(), ..Default::default() },
            Settings { group_accents: [("prod".into(), "<b>".into())].into(), ..Default::default() },
        ] {
            assert!(store.set(&bad).is_err());
        }

        let ok = Settings {
            group_themes: [(" prod ".into(), "flexoki-light".into()), ("empty".into(), " ".into())].into(),
            group_accents: [(" prod ".into(), "red".into())].into(),
            ..Default::default()
        };
        let saved = store.set(&ok).unwrap();
        assert_eq!(saved.group_themes.len(), 1);
        assert_eq!(saved.group_themes["prod"], "flexoki-light");
        assert_eq!(saved.group_accents["prod"], "red");
    }

    #[test]
    fn loads_legacy_settings_without_group_usernames() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(
            &path,
            r#"{"copyOnSelect":true,"keyCopy":"Ctrl+Shift+C","keyPaste":"Ctrl+Shift+V","defaultUsername":"admin"}"#,
        )
        .unwrap();
        let store = SettingsStore::new(path);
        let loaded = store.get();
        assert!(loaded.copy_on_select);
        assert_eq!(loaded.default_username, "admin");
        assert!(loaded.group_usernames.is_empty());
    }
}
