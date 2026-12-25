use crate::paths;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum InitialTarget {
    /// `path` is the file, `name` what the user called it: they differ when
    /// the call named a link to the file.
    File { path: String, name: String },
    Folder { path: String },
    None,
}

/// Resolve a CLI argv into an InitialTarget.
///
/// - `marque FILE.md` → File
/// - `marque DIR/`     → Folder
/// - `marque` (none)   → None
/// - missing path     → None (we don't error; user gets empty state)
pub fn resolve(args: &[String]) -> InitialTarget {
    path_argument(args).map_or(InitialTarget::None, |raw| open(Path::new(raw)))
}

/// `resolve` for the argv of a later `marque` call, forwarded to the running
/// app: a relative path is relative to `cwd`, that call's working directory,
/// never to the app's. Without a usable `cwd` it resolves to nothing.
pub fn resolve_from(args: &[String], cwd: &Path) -> InitialTarget {
    path_argument(args)
        // Joined to `cwd`, an empty argument would name the folder itself.
        .filter(|raw| !raw.is_empty())
        .map(|raw| cwd.join(raw))
        .filter(|path| path.is_absolute())
        .map_or(InitialTarget::None, |path| open(&path))
}

fn path_argument(args: &[String]) -> Option<&String> {
    args.iter().skip(1).find(|a| !a.starts_with("--"))
}

fn open(typed: &Path) -> InitialTarget {
    match std::fs::canonicalize(typed) {
        Ok(abs) => classify(&abs, typed),
        Err(_) => InitialTarget::None,
    }
}

/// `typed` is the path the user gave for `path`.
pub(crate) fn classify(path: &Path, typed: &Path) -> InitialTarget {
    let s = match path.to_str() {
        Some(s) => paths::plain(s),
        None => return InitialTarget::None,
    };
    if path.is_dir() {
        InitialTarget::Folder { path: s }
    } else if path.is_file() {
        let name = typed.file_name().or_else(|| path.file_name()).unwrap_or_default();
        InitialTarget::File {
            path: s,
            name: name.to_string_lossy().into_owned(),
        }
    } else {
        InitialTarget::None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn resolves_no_args_to_none() {
        let args = vec!["marque".to_string()];
        assert_eq!(resolve(&args), InitialTarget::None);
    }

    #[test]
    fn resolves_missing_path_to_none() {
        let args = vec!["marque".into(), "/nonexistent/path/xyz123".into()];
        assert_eq!(resolve(&args), InitialTarget::None);
    }

    #[test]
    fn resolves_file_to_file() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("a.md");
        fs::write(&p, "# hi").unwrap();
        let args = vec!["marque".into(), p.to_string_lossy().into_owned()];
        match resolve(&args) {
            InitialTarget::File { path, .. } => assert!(path.ends_with("a.md")),
            other => panic!("expected file, got {:?}", other),
        }
    }

    #[test]
    fn resolves_dir_to_folder() {
        let dir = tempdir().unwrap();
        let args = vec!["marque".into(), dir.path().to_string_lossy().into_owned()];
        matches!(resolve(&args), InitialTarget::Folder { .. });
    }

    #[test]
    fn skips_flag_args() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("b.md");
        fs::write(&p, "x").unwrap();
        let args = vec![
            "marque".into(),
            "--debug".into(),
            p.to_string_lossy().into_owned(),
        ];
        matches!(resolve(&args), InitialTarget::File { .. });
    }

    fn argv(path: &str) -> Vec<String> {
        vec!["marque".into(), path.into()]
    }

    /// The spelling `resolve` gives for an existing path.
    fn resolved(path: &Path) -> String {
        paths::plain(fs::canonicalize(path).unwrap().to_str().unwrap())
    }

    #[test]
    fn a_later_call_resolves_relative_paths_against_its_own_directory() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("second")).unwrap();
        // The tests run in the crate directory, which has a `Cargo.toml` too.
        let file = dir.path().join("second/Cargo.toml");
        fs::write(&file, "x").unwrap();
        let cwd = dir.path().join("second");

        assert_eq!(
            resolve_from(&argv("Cargo.toml"), &cwd),
            InitialTarget::File { path: resolved(&file), name: "Cargo.toml".into() }
        );
        assert_eq!(
            resolve_from(&argv("."), &cwd),
            InitialTarget::Folder { path: resolved(&cwd) }
        );
        // An absolute argument does not depend on the directory.
        assert_eq!(
            resolve_from(&argv(file.to_str().unwrap()), dir.path()),
            InitialTarget::File { path: resolved(&file), name: "Cargo.toml".into() }
        );
    }

    #[test]
    fn a_later_call_never_resolves_against_the_app_directory() {
        let dir = tempdir().unwrap();
        assert_eq!(resolve_from(&argv("Cargo.toml"), dir.path()), InitialTarget::None);
        // The plugin sends an empty string when it cannot read the directory.
        assert_eq!(resolve_from(&argv("Cargo.toml"), Path::new("")), InitialTarget::None);
        assert_eq!(resolve_from(&argv(""), dir.path()), InitialTarget::None);
    }

    #[test]
    fn resolved_paths_are_never_verbatim() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("a.md");
        fs::write(&file, "x").unwrap();
        for target in [
            resolve(&argv(file.to_str().unwrap())),
            resolve_from(&argv("a.md"), dir.path()),
        ] {
            let InitialTarget::File { path, .. } = target else { panic!("expected a file") };
            assert!(!path.starts_with(r"\\?\"), "{path}");
        }
    }

    /// A link opens the file it leads to, under the name the user typed.
    #[cfg(unix)]
    #[test]
    fn a_linked_file_keeps_the_name_it_was_called_by() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("plan-v3.md");
        fs::write(&file, "x").unwrap();
        let link = dir.path().join("latest.md");
        std::os::unix::fs::symlink(&file, &link).unwrap();
        let expected = InitialTarget::File { path: resolved(&file), name: "latest.md".into() };

        assert_eq!(resolve(&argv(link.to_str().unwrap())), expected);
        assert_eq!(resolve_from(&argv("latest.md"), dir.path()), expected);
    }
}
