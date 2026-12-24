//! The spelling of the paths that marque stores and sends to the frontend.
//!
//! On Windows, `std::fs::canonicalize` returns the verbatim form
//! (`\\?\C:\…`, `\\?\UNC\server\share\…`), while file dialogs, drag and drop
//! and links give the plain one. Tabs, highlights, pins and recents are keyed
//! by the path string, so one file in both forms was two documents.
//!
//! Everything here works on the string alone, on every platform. A path that
//! is not a Windows one is returned as it is.

use std::path::{Path, PathBuf};

const VERBATIM: &str = r"\\?\";
const VERBATIM_UNC: &str = r"\\?\UNC\";

/// `path` without the verbatim prefix. The prefix stays where only it can name
/// the file: a reserved device name, or a name ending in a dot or a space
/// (the rules of the `dunce` crate). There is no length limit: the standard
/// library adds the prefix itself for a long path.
pub fn plain(path: &str) -> String {
    if let Some(share) = path.strip_prefix(VERBATIM_UNC) {
        if can_drop_prefix(share) {
            return format!(r"\\{share}");
        }
    } else if let Some(rest) = path.strip_prefix(VERBATIM) {
        if below_drive(rest).is_some_and(can_drop_prefix) {
            return rest.to_string();
        }
    }
    path.to_string()
}

/// The verbatim form of a plain Windows path. For walking and watching a
/// folder: `notify` hands paths to Windows as they are, and without the prefix
/// Windows stops at 260 characters.
pub fn verbatim(path: &Path) -> PathBuf {
    let prefixed = path
        .to_str()
        // The prefix turns off the reading of `/` as a separator.
        .filter(|path| !path.starts_with(VERBATIM) && !path.contains('/'))
        .and_then(|path| {
            if below_drive(path).is_some() {
                Some(format!("{VERBATIM}{path}"))
            } else {
                path.strip_prefix(r"\\")
                    .filter(|share| !share.starts_with(r".\"))
                    .map(|share| format!("{VERBATIM_UNC}{share}"))
            }
        });
    prefixed.map_or_else(|| path.to_path_buf(), PathBuf::from)
}

/// Whether `path` is spelled the Windows way: on a drive or on a share.
pub fn is_windows(path: &str) -> bool {
    below_drive(path).is_some() || path.starts_with(r"\\")
}

/// What follows `C:\`, when `path` starts that way.
fn below_drive(path: &str) -> Option<&str> {
    match path.as_bytes() {
        [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic() => Some(&path[3..]),
        _ => None,
    }
}

/// Whether every name in `names` means the same file without the prefix. The
/// last one may be empty (the path of a drive or share root).
fn can_drop_prefix(names: &str) -> bool {
    let names = names.strip_suffix('\\').unwrap_or(names);
    names.is_empty() || names.split('\\').all(is_ordinary_name)
}

fn is_ordinary_name(name: &str) -> bool {
    const DEVICES: [&str; 22] = [
        "AUX", "NUL", "PRN", "CON", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    let stem = name.split('.').next().unwrap_or_default().trim_end_matches(' ');
    !name.is_empty()
        && name.encode_utf16().count() <= 255
        && !name.ends_with(['.', ' '])
        && !name.contains(|c: char| c.is_control() || "<>:\"/|?*".contains(c))
        && !DEVICES.iter().any(|device| stem.eq_ignore_ascii_case(device))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_drops_the_verbatim_prefix_of_drives_and_shares() {
        assert_eq!(plain(r"\\?\C:\Users\me\plan.md"), r"C:\Users\me\plan.md");
        assert_eq!(plain(r"\\?\d:\"), r"d:\");
        assert_eq!(plain(r"\\?\UNC\server\share\plan.md"), r"\\server\share\plan.md");
        assert_eq!(plain(r"\\?\UNC\server\share\"), r"\\server\share\");
        let long = format!(r"C:\{}\plan.md", ["directory"; 40].join(r"\"));
        assert_eq!(plain(&format!(r"\\?\{long}")), long);
    }

    #[test]
    fn plain_leaves_every_other_path_alone() {
        for path in [
            "/home/u/notes/plan.md",
            r"/home/u/a\b.md",
            r"C:\Users\me\plan.md",
            r"\\server\share\plan.md",
            // Only the verbatim form names these.
            r"\\?\C:\docs\con.md",
            r"\\?\C:\docs\Lpt1 .txt",
            r"\\?\C:\docs\notes.\plan.md",
            r"\\?\C:\docs\plan.md ",
            r"\\?\C:\docs\..\plan.md",
            r"\\?\UNC\server\share\aux\plan.md",
            // Not a drive.
            r"\\?\Volume{b75e2c83-0000-0000-0000-602f00000000}\plan.md",
            r"\\?\C:",
        ] {
            assert_eq!(plain(path), path);
        }
    }

    #[test]
    fn verbatim_is_the_inverse_for_windows_paths_only() {
        for (plain_path, prefixed) in [
            (r"C:\Users\me\docs", r"\\?\C:\Users\me\docs"),
            (r"\\server\share\docs", r"\\?\UNC\server\share\docs"),
        ] {
            assert_eq!(verbatim(Path::new(plain_path)), PathBuf::from(prefixed));
            assert_eq!(verbatim(Path::new(prefixed)), PathBuf::from(prefixed));
            assert_eq!(plain(prefixed), plain_path);
        }
        for path in ["/home/u/docs", r"\\.\pipe\x", "C:/Users/me/docs", "docs"] {
            assert_eq!(verbatim(Path::new(path)), PathBuf::from(path));
        }
    }

    #[test]
    fn is_windows_reads_the_drive_or_share() {
        assert!(is_windows(r"C:\docs"));
        assert!(is_windows(r"\\server\share"));
        assert!(!is_windows(r"/home/u/a\b.md"));
    }
}
