//! Permission modes: the starting mode for new sessions, and the `--permission-mode` launch flag.
//!
//! Claude Code takes `--permission-mode <mode>` at launch. Shift+Tab then cycles, in this order
//! (verified live, Claude Code 2.1.340): `default` (the TUI calls it manual), `acceptEdits`,
//! `plan`, `bypassPermissions` (only when the session was launched with a bypass flag), `auto`,
//! and back to `default`.
//!
//! A mode string goes onto a command line, so only the names in [`PERMISSION_MODES`] pass.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::prefs::PrefsError;

/// Modes a new session can start in. `default` is what Claude Code's help now calls `manual`;
/// both names launch the same mode.
pub const PERMISSION_MODES: [&str; 5] = [
    "default",
    "acceptEdits",
    "plan",
    "auto",
    "bypassPermissions",
];

/// The bypass mode: no permission checks at all.
pub const BYPASS: &str = "bypassPermissions";

/// The launch flags that put bypass in the Shift+Tab cycle.
const BYPASS_FLAGS: [&str; 2] = [
    "--dangerously-skip-permissions",
    "--allow-dangerously-skip-permissions",
];

/// Most folder or section overrides kept.
pub const MAX_OVERRIDES: usize = 256;

/// Is `mode` one of [`PERMISSION_MODES`]?
#[must_use]
pub fn valid_permission_mode(mode: &str) -> bool {
    PERMISSION_MODES.contains(&mode)
}

/// The `--permission-mode` value in launch arguments, if any.
#[must_use]
pub fn launch_permission_mode(args: &[String]) -> Option<String> {
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == "--permission-mode" {
            return it.next().cloned();
        }
        if let Some(v) = a.strip_prefix("--permission-mode=") {
            return Some(v.to_owned());
        }
    }
    None
}

/// `args` with `--permission-mode` set to `mode` (replaced, or appended when missing).
#[must_use]
pub fn with_permission_mode(args: &[String], mode: &str) -> Vec<String> {
    let mut out = Vec::with_capacity(args.len() + 2);
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == "--permission-mode" {
            it.next();
        } else if !a.starts_with("--permission-mode=") {
            out.push(a.clone());
        }
    }
    out.push("--permission-mode".into());
    out.push(mode.to_owned());
    out
}

/// Does a session launched with `args` have bypass in its Shift+Tab cycle?
#[must_use]
pub fn bypass_allowed(args: &[String]) -> bool {
    args.iter().any(|a| BYPASS_FLAGS.contains(&a.as_str()))
        || launch_permission_mode(args).as_deref() == Some(BYPASS)
}

/// The starting permission mode: a default, with overrides per folder and per sidebar section.
/// Absent everywhere: Claude Code's own default applies and no flag is passed.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PermissionModes {
    /// Mode every new session starts in unless an override applies.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
    /// Mode per folder (absolute path).
    pub per_folder: BTreeMap<String, String>,
    /// Mode per sidebar section id.
    pub per_section: BTreeMap<String, String>,
}

impl PermissionModes {
    /// Check every mode name.
    ///
    /// # Errors
    /// An unknown mode, or too many overrides.
    pub fn validate(&self) -> Result<(), PrefsError> {
        if self
            .default
            .as_deref()
            .is_some_and(|m| !valid_permission_mode(m))
        {
            return Err(PrefsError(format!(
                "unknown permission mode {:?}",
                self.default
            )));
        }
        for map in [&self.per_folder, &self.per_section] {
            if map.len() > MAX_OVERRIDES {
                return Err(PrefsError(format!(
                    "at most {MAX_OVERRIDES} permission mode overrides"
                )));
            }
            if let Some((k, m)) = map.iter().find(|(k, m)| {
                k.is_empty() || k.chars().any(char::is_control) || !valid_permission_mode(m)
            }) {
                return Err(PrefsError(format!(
                    "bad permission mode override {k:?}: {m:?}"
                )));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn only_known_modes_pass() {
        for ok in PERMISSION_MODES {
            assert!(valid_permission_mode(ok), "{ok}");
        }
        for bad in [
            "",
            "Plan",
            "manual mode",
            "--dangerously-skip-permissions",
            "plan;id",
            "dontAsk",
        ] {
            assert!(!valid_permission_mode(bad), "{bad}");
        }
    }

    #[test]
    fn the_flag_is_set_once() {
        assert_eq!(
            with_permission_mode(&v(&["--model", "haiku"]), "plan"),
            v(&["--model", "haiku", "--permission-mode", "plan"])
        );
        assert_eq!(
            with_permission_mode(
                &v(&["--permission-mode", "auto", "--model", "haiku"]),
                "plan"
            ),
            v(&["--model", "haiku", "--permission-mode", "plan"])
        );
        assert_eq!(
            with_permission_mode(&v(&["--permission-mode=auto"]), "acceptEdits"),
            v(&["--permission-mode", "acceptEdits"])
        );
        assert_eq!(
            launch_permission_mode(&v(&["--model", "x", "--permission-mode", "plan"])).as_deref(),
            Some("plan")
        );
        assert_eq!(
            launch_permission_mode(&v(&["--permission-mode=auto"])).as_deref(),
            Some("auto")
        );
        assert_eq!(launch_permission_mode(&v(&["--model", "x"])), None);
    }

    #[test]
    fn bypass_is_allowed_only_by_a_bypass_flag() {
        assert!(!bypass_allowed(&v(&["--model", "haiku"])));
        assert!(!bypass_allowed(&v(&["--permission-mode", "auto"])));
        assert!(bypass_allowed(&v(&["--dangerously-skip-permissions"])));
        assert!(bypass_allowed(&v(&[
            "--allow-dangerously-skip-permissions"
        ])));
        assert!(bypass_allowed(&v(&[
            "--permission-mode",
            "bypassPermissions"
        ])));
        assert!(bypass_allowed(&v(&["--permission-mode=bypassPermissions"])));
    }

    #[test]
    fn prefs_validate_modes_and_keys() {
        let mut p = PermissionModes {
            default: Some("plan".into()),
            ..PermissionModes::default()
        };
        p.per_folder
            .insert("/Users/alex/work".into(), "auto".into());
        p.per_section.insert("s1".into(), BYPASS.into());
        p.validate().unwrap();
        let bad = PermissionModes {
            default: Some("yolo".into()),
            ..PermissionModes::default()
        };
        assert!(bad.validate().is_err());
        let mut bad = PermissionModes::default();
        bad.per_section.insert("s1".into(), "x y".into());
        assert!(bad.validate().is_err());
        let mut bad = PermissionModes::default();
        bad.per_folder.insert(String::new(), "plan".into());
        assert!(bad.validate().is_err());
    }
}
