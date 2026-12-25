use crate::folder::{folder_walk, has_ignored_component};
use crate::paths;
use crate::registry::SharedRegistry;
use crate::settings::Folder;
use ignore::gitignore::GitignoreBuilder;
use notify_debouncer_full::{
    new_debouncer,
    notify::event::{AccessKind, AccessMode, ModifyKind},
    notify::{Event, EventKind, RecursiveMode, Watcher as _},
    DebounceEventResult,
    DebouncedEvent,
    Debouncer,
    RecommendedCache,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const WATCH_LIMIT: usize = 10_000;

#[derive(Clone, Serialize)]
struct WatchLimitPayload<'a> {
    folder_id: &'a str,
    folder_name: &'a str,
    watched: usize,
    limit: usize,
}

pub struct WatcherHandle {
    _inner: Arc<WatcherInner>,
}

struct WatcherInner {
    app: AppHandle,
    registry: SharedRegistry,
    folder_id: String,
    folder_name: String,
    root: PathBuf,
    debouncer: parking_lot::Mutex<Debouncer<notify::RecommendedWatcher, RecommendedCache>>,
    watched: parking_lot::Mutex<WatchedDirectories>,
}

#[derive(Default)]
struct WatchedDirectories {
    paths: HashSet<PathBuf>,
    limit_emitted: bool,
}

/// Create a non-recursive, ignore-aware watcher for one folder. Existing
/// directories are enumerated with the same walker used by tree hydration.
pub fn watch_folder(
    app: AppHandle,
    registry: SharedRegistry,
    folder_id: String,
    folder_name: String,
    root: PathBuf,
) -> anyhow::Result<WatcherHandle> {
    // Events repeat the spelling of the watched directory.
    let root = paths::verbatim(&root);
    let weak_slot = Arc::new(parking_lot::Mutex::new(Weak::<WatcherInner>::new()));
    let callback_slot = Arc::clone(&weak_slot);
    let debouncer = new_debouncer(
        Duration::from_millis(200),
        None,
        move |result: DebounceEventResult| {
            if let Ok(events) = result {
                if let Some(inner) = callback_slot.lock().upgrade() {
                    inner.handle_events(events);
                }
            }
        },
    )?;

    let inner = Arc::new(WatcherInner {
        app,
        registry,
        folder_id,
        folder_name,
        root: root.clone(),
        debouncer: parking_lot::Mutex::new(debouncer),
        watched: parking_lot::Mutex::new(WatchedDirectories::default()),
    });
    *weak_slot.lock() = Arc::downgrade(&inner);

    let (directories, capped) = watch_directories(&root, WATCH_LIMIT);
    inner.add_directories(directories, capped)?;
    Ok(WatcherHandle { _inner: inner })
}

impl WatcherInner {
    fn handle_events(&self, events: Vec<DebouncedEvent>) {
        let relevant_paths = folder_event_paths(&self.root, &events);
        if relevant_paths.is_empty() {
            return;
        }

        if relevant_paths.iter().any(|path| is_ignore_control_file(path)) {
            if let Err(error) = self.reconcile_directories() {
                eprintln!(
                    "marque: failed to reconcile watcher for {}: {error}",
                    self.root.display()
                );
            }
        }

        for path in &relevant_paths {
            if path.is_dir() {
                self.watch_new_subtree(path);
            }
        }

        self.registry.refresh_folder(&self.folder_id);
        let _ = self.app.emit("folder://changed", &self.folder_id);

        let paths = changed_files(&relevant_paths);
        if !paths.is_empty() {
            let _ = self.app.emit("file://changed", &paths);
        }
    }

    fn watch_new_subtree(&self, root: &Path) {
        let remaining = WATCH_LIMIT.saturating_sub(self.watched.lock().paths.len());
        if remaining == 0 {
            self.emit_limit_if_needed();
            return;
        }
        let (directories, capped) = watch_directories(root, remaining);
        if let Err(error) = self.add_directories(directories, capped) {
            eprintln!(
                "marque: failed to add watcher for {}: {error}",
                root.display()
            );
        }
    }

    fn add_directories(&self, directories: Vec<PathBuf>, source_was_capped: bool) -> notify::Result<()> {
        let mut hit_limit = source_was_capped;
        {
            let mut watched = self.watched.lock();
            for directory in directories {
                if watched.paths.contains(&directory) {
                    continue;
                }
                if watched.paths.len() == WATCH_LIMIT {
                    hit_limit = true;
                    break;
                }
                self.debouncer
                    .lock()
                    .watch(&directory, RecursiveMode::NonRecursive)?;
                watched.paths.insert(directory);
            }
        }
        if hit_limit {
            self.emit_limit_if_needed();
        }
        Ok(())
    }

    fn reconcile_directories(&self) -> notify::Result<()> {
        let (directories, capped) = watch_directories(&self.root, WATCH_LIMIT);
        let desired: HashSet<PathBuf> = directories.into_iter().collect();
        let mut watched = self.watched.lock();
        let (to_remove, to_add) = watch_set_diff(&watched.paths, &desired);

        for directory in to_remove {
            // Best-effort: a directory deleted since enumeration is already gone
            // from the OS watch set, so unwatch may return WatchNotFound.
            if let Err(error) = self.debouncer.lock().unwatch(&directory) {
                eprintln!(
                    "marque: failed to unwatch {}: {error}",
                    directory.display()
                );
            }
            watched.paths.remove(&directory);
        }
        for directory in to_add {
            self.debouncer
                .lock()
                .watch(&directory, RecursiveMode::NonRecursive)?;
            watched.paths.insert(directory);
        }
        if watched.paths.len() < WATCH_LIMIT {
            watched.limit_emitted = false;
        }
        drop(watched);

        if capped {
            self.emit_limit_if_needed();
        }
        Ok(())
    }

    fn emit_limit_if_needed(&self) {
        let watched = {
            let mut state = self.watched.lock();
            if state.paths.len() < WATCH_LIMIT || state.limit_emitted {
                return;
            }
            state.limit_emitted = true;
            state.paths.len()
        };
        let payload = WatchLimitPayload {
            folder_id: &self.folder_id,
            folder_name: &self.folder_name,
            watched,
            limit: WATCH_LIMIT,
        };
        let _ = self.app.emit("folder://watch-limit", payload);
    }
}

/// Start background hydration for all registered folders. It deliberately runs
/// after Tauri state has been managed, keeping setup free of tree walks and
/// watcher installation.
pub fn hydrate_folders(app: AppHandle, registry: SharedRegistry, watchers: SharedWatchers) {
    std::thread::spawn(move || {
        for folder in registry.folders() {
            hydrate_folder_sync(&app, &registry, &watchers, folder);
        }
    });
}

/// Schedule a newly-added folder through the same background path used at
/// startup. Existing folders are not rehydrated or given duplicate watchers.
pub fn hydrate_folder(app: AppHandle, registry: SharedRegistry, watchers: SharedWatchers, folder: Folder) {
    std::thread::spawn(move || hydrate_folder_sync(&app, &registry, &watchers, folder));
}

fn hydrate_folder_sync(
    app: &AppHandle,
    registry: &SharedRegistry,
    watchers: &SharedWatchers,
    folder: Folder,
) {
    registry.refresh_folder(&folder.id);
    if !registry.contains_folder(&folder.id) {
        return;
    }
    match watch_folder(
        app.clone(),
        Arc::clone(registry),
        folder.id.clone(),
        folder.name.clone(),
        PathBuf::from(&folder.path),
    ) {
        Ok(handle) => watchers.insert(folder.id.clone(), handle),
        Err(error) => eprintln!(
            "marque: failed to watch folder {}: {error}",
            folder.path
        ),
    }
    let _ = app.emit("folder://changed", &folder.id);
}

/// Enumerate directory watches with the tree's full ignore policy. `capped`
/// indicates that at least one otherwise eligible directory exceeded `limit`.
fn watch_directories(root: &Path, limit: usize) -> (Vec<PathBuf>, bool) {
    let mut directories = Vec::new();
    for entry in folder_walk(root).flatten() {
        if !entry.file_type().is_some_and(|file_type| file_type.is_dir()) {
            continue;
        }
        if directories.len() == limit {
            return (directories, true);
        }
        directories.push(entry.into_path());
    }
    (directories, false)
}

fn watch_set_diff(
    current: &HashSet<PathBuf>,
    desired: &HashSet<PathBuf>,
) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut to_remove: Vec<PathBuf> = current.difference(desired).cloned().collect();
    let mut to_add: Vec<PathBuf> = desired.difference(current).cloned().collect();
    to_remove.sort();
    to_add.sort();
    (to_remove, to_add)
}

/// Whether an event can mean that content changed. Linux also reports every
/// open of a watched file or directory, marque's own reads included: reacting
/// to those makes each reload and tree walk trigger the next one, without end.
fn changes_content(kind: &EventKind) -> bool {
    match kind {
        EventKind::Access(access) => matches!(access, AccessKind::Close(AccessMode::Write)),
        _ => true,
    }
}

/// The files among `paths`, once each, spelled as the frontend knows them: a
/// folder is watched under its verbatim path on Windows.
fn changed_files(paths: &[&Path]) -> Vec<String> {
    paths
        .iter()
        .filter(|path| path.is_file())
        .filter_map(|path| path.to_str().map(paths::plain))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect()
}

/// The paths of a batch of events that the folder watcher reacts to.
fn folder_event_paths<'a>(root: &Path, events: &'a [DebouncedEvent]) -> Vec<&'a Path> {
    events
        .iter()
        .filter(|event| changes_content(&event.kind))
        .flat_map(|event| event.paths.iter())
        .filter(|path| !event_path_is_ignored(root, path))
        .map(PathBuf::as_path)
        .collect()
}

fn event_path_is_ignored(root: &Path, path: &Path) -> bool {
    if is_ignore_control_file(path) {
        return false;
    }
    has_ignored_component(root, path) || path_is_gitignored(path, path.is_dir())
}

fn is_ignore_control_file(path: &Path) -> bool {
    matches!(path.file_name().and_then(|name| name.to_str()), Some(".gitignore" | ".ignore"))
}

/// Check `.gitignore` files on the ancestor chain without walking the whole
/// folder on every watcher event. The initial and subtree enumerations remain
/// authoritative because they use `WalkBuilder` directly.
fn path_is_gitignored(path: &Path, is_dir: bool) -> bool {
    let mut ancestor = path.parent();
    let mut matchers = Vec::new();
    let mut found_git_root = false;

    while let Some(directory) = ancestor {
        let ignore_file = directory.join(".gitignore");
        if ignore_file.is_file() {
            let mut builder = GitignoreBuilder::new(directory);
            let _ = builder.add(&ignore_file);
            if let Ok(matcher) = builder.build() {
                matchers.push(matcher);
            }
        }
        if directory.join(".git").exists() {
            found_git_root = true;
            break;
        }
        ancestor = directory.parent();
    }

    if !found_git_root {
        return false;
    }
    for matcher in matchers {
        let matched = matcher.matched_path_or_any_parents(path, is_dir);
        if matched.is_ignore() {
            return true;
        }
        if matched.is_whitelist() {
            return false;
        }
    }
    false
}

/// Lifetime holder for active watchers, keyed by folder id.
#[derive(Default)]
pub struct Watchers {
    inner: parking_lot::Mutex<HashMap<String, WatcherHandle>>,
}

impl Watchers {
    pub fn insert(&self, id: String, handle: WatcherHandle) {
        self.inner.lock().insert(id, handle);
    }

    pub fn remove(&self, id: &str) {
        self.inner.lock().remove(id);
    }
}

pub type SharedWatchers = Arc<Watchers>;

/// Watches the documents open in tabs, so that they reload whether or not a
/// folder watcher covers them: files opened on their own, and files that a
/// folder leaves unwatched (hidden or ignored directories, the watch limit).
///
/// It watches the directory of each file, not the file: editors and agents
/// often save by renaming a new file over the old one.
///
/// It takes the events as the system sends them, not through the debouncer.
/// That one reports the net change of a tree: a file it saw created or saved
/// and then renamed is reported under the new name only, and one then removed
/// is not reported at all.
pub struct OpenFileWatcher {
    inner: Arc<OpenFiles>,
}

/// What happened to open files, each named by the path it was opened by.
#[derive(Debug, PartialEq, Eq)]
pub enum OpenFileEvent {
    Changed(Vec<String>),
    /// Deleted or moved away. Reported once; a file that comes back is
    /// `Changed`.
    Removed(Vec<String>),
}

struct OpenFiles {
    report: Box<dyn Fn(OpenFileEvent) + Send + Sync>,
    state: parking_lot::Mutex<OpenFileState>,
}

struct OpenFileState {
    watcher: notify::RecommendedWatcher,
    /// Each open path, as the frontend spells it, with the paths under which
    /// a change to it is reported.
    files: HashMap<String, Vec<PathBuf>>,
    directories: HashSet<PathBuf>,
    /// The open paths reported as removed and not back since.
    removed: HashSet<String>,
}

impl OpenFileWatcher {
    /// `report` receives the open paths, spelled as they were given.
    pub fn new(report: impl Fn(OpenFileEvent) + Send + Sync + 'static) -> anyhow::Result<Self> {
        let (sender, events) = channel();
        let inner = Arc::new(OpenFiles {
            report: Box::new(report),
            state: parking_lot::Mutex::new(OpenFileState {
                watcher: notify::recommended_watcher(sender)?,
                files: HashMap::new(),
                directories: HashSet::new(),
                removed: HashSet::new(),
            }),
        });
        let weak = Arc::downgrade(&inner);
        // Ends with the watcher: dropping it closes the channel.
        std::thread::Builder::new()
            .name("open-files".into())
            .spawn(move || {
                while let Ok(first) = events.recv() {
                    let batch = gather(first, &events);
                    let Some(inner) = weak.upgrade() else { break };
                    inner.handle_events(batch);
                }
            })?;
        Ok(Self { inner })
    }

    /// Watch exactly `paths`. A newly watched file is reported once, so that
    /// an edit or a removal made between its first read and the watch is not
    /// lost.
    pub fn set(&self, paths: Vec<String>) {
        let events = {
            let mut state = self.inner.state.lock();
            let added: Vec<String> = paths
                .iter()
                .filter(|path| !state.files.contains_key(*path))
                .cloned()
                .collect();
            state.files = paths.into_iter().map(|path| (path, Vec::new())).collect();
            let OpenFileState { files, removed, .. } = &mut *state;
            removed.retain(|path| files.contains_key(path));
            state.resync();
            state.look_at(added)
        };
        self.inner.send(events);
    }
}

impl OpenFiles {
    fn handle_events(&self, events: Vec<Event>) {
        let mut state = self.state.lock();
        let mut changed = HashSet::new();
        for event in events.iter().filter(|event| changes_content(&event.kind)) {
            // An entry that appeared, left or was renamed: it may be one of
            // the directories above an open file.
            let moved = matches!(
                event.kind,
                EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
            );
            let structural = moved || matches!(event.kind, EventKind::Create(_));
            for path in &event.paths {
                // The OS watch follows the old directory, not its path: drop
                // it, `resync` watches whatever is at the path now.
                if moved && state.directories.remove(path) {
                    let _ = state.watcher.unwatch(path);
                }
                for (file, locations) in &state.files {
                    if locations.iter().any(|location| {
                        location == path || (structural && location.starts_with(path))
                    }) {
                        changed.insert(file.clone());
                    }
                }
            }
        }
        if changed.is_empty() {
            return;
        }
        // A directory may have come back, or a symlink may point elsewhere.
        state.resync();
        let events = state.look_at(changed.into_iter().collect());
        drop(state);
        self.send(events);
    }

    fn send(&self, events: Vec<OpenFileEvent>) {
        for event in events {
            (self.report)(event);
        }
    }
}

impl OpenFileState {
    /// What to report about open `paths` that something happened to.
    fn look_at(&mut self, paths: Vec<String>) -> Vec<OpenFileEvent> {
        let mut changed = Vec::new();
        let mut removed = Vec::new();
        for path in paths {
            if Path::new(&path).is_file() {
                self.removed.remove(&path);
                changed.push(path);
            } else if is_gone(Path::new(&path)) && self.removed.insert(path.clone()) {
                removed.push(path);
            }
        }
        changed.sort();
        removed.sort();
        [
            (!changed.is_empty()).then_some(OpenFileEvent::Changed(changed)),
            (!removed.is_empty()).then_some(OpenFileEvent::Removed(removed)),
        ]
        .into_iter()
        .flatten()
        .collect()
    }

    /// Bring the OS watches in line with the open files.
    fn resync(&mut self) {
        for (path, locations) in &mut self.files {
            *locations = change_locations(Path::new(path));
        }
        let desired: HashSet<PathBuf> = self
            .files
            .values()
            .flatten()
            .filter_map(|location| directory_to_watch(location))
            .collect();
        let (to_remove, to_add) = watch_set_diff(&self.directories, &desired);
        for directory in to_remove {
            // Best-effort: a deleted directory has left the OS watch set.
            let _ = self.watcher.unwatch(&directory);
            self.directories.remove(&directory);
        }
        for directory in to_add {
            match self.watcher.watch(&directory, RecursiveMode::NonRecursive) {
                Ok(()) => {
                    self.directories.insert(directory);
                }
                Err(error) => eprintln!(
                    "marque: failed to watch {}: {error}",
                    directory.display()
                ),
            }
        }
    }
}

/// How long events are gathered before the open files are looked at.
const GATHER: Duration = Duration::from_millis(200);

/// `first` and the events that follow it within `GATHER`.
fn gather(first: notify::Result<Event>, events: &Receiver<notify::Result<Event>>) -> Vec<Event> {
    let deadline = Instant::now() + GATHER;
    let mut batch: Vec<Event> = first.into_iter().collect();
    // The clock is read too: a file written without pause would never yield.
    while Instant::now() < deadline {
        let left = deadline.saturating_duration_since(Instant::now());
        let Ok(event) = events.recv_timeout(left) else { break };
        batch.extend(event);
    }
    batch
}

/// Whether there is no file at `path` any more. An error that does not say so
/// (a share that dropped, a permission) is not taken for a removal.
fn is_gone(path: &Path) -> bool {
    use std::io::ErrorKind::{NotADirectory, NotFound};
    match std::fs::metadata(path) {
        Ok(metadata) => !metadata.is_file(),
        Err(error) => matches!(error.kind(), NotFound | NotADirectory),
    }
}

/// Where a change to the open file `path` shows up, spelled the way events
/// spell it: the path itself and, when it is a symlink, its target.
fn change_locations(path: &Path) -> Vec<PathBuf> {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Vec::new();
    };
    let direct = real_path(parent).join(name);
    let target = std::fs::canonicalize(path).ok().or_else(|| {
        // A link whose target is gone for now still names where to look.
        std::fs::read_link(path)
            .ok()
            .map(|link| real_path(&parent.join(link)))
    });
    let target = target.filter(|target| *target != direct);
    std::iter::once(direct).chain(target).collect()
}

/// `path` with symlinks resolved as far as it exists.
fn real_path(path: &Path) -> PathBuf {
    if let Ok(real) = std::fs::canonicalize(path) {
        return real;
    }
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => real_path(parent).join(name),
        _ => path.to_path_buf(),
    }
}

/// The directory whose watch reports changes to `location`: its parent or,
/// while that is missing, the nearest directory that would see it come back
/// (never the filesystem root in that case).
fn directory_to_watch(location: &Path) -> Option<PathBuf> {
    let parent = location.parent()?;
    parent
        .ancestors()
        .find(|directory| directory.is_dir())
        .filter(|directory| *directory == parent || directory.parent().is_some())
        .map(Path::to_path_buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;
    use tempfile::tempdir;

    #[test]
    fn watch_directories_respects_ignores_and_cap() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join(".git")).unwrap();
        fs::write(dir.path().join(".gitignore"), "ignored/\n").unwrap();
        fs::create_dir_all(dir.path().join("included/nested")).unwrap();
        fs::create_dir_all(dir.path().join("ignored/nested")).unwrap();
        fs::create_dir_all(dir.path().join("node_modules/nested")).unwrap();
        fs::create_dir_all(dir.path().join(".hidden/nested")).unwrap();

        let (directories, capped) = watch_directories(dir.path(), 2);
        assert_eq!(directories.len(), 2);
        assert!(capped);
        assert!(directories.iter().all(|path| {
            !path.components().any(|component| {
                matches!(component.as_os_str().to_str(), Some("ignored" | "node_modules" | ".hidden"))
            })
        }));

        let (directories, capped) = watch_directories(dir.path(), WATCH_LIMIT);
        assert!(!capped);
        assert!(directories.iter().any(|path| path.ends_with("included/nested")));
        assert!(!directories.iter().any(|path| path.ends_with("ignored")));
    }

    #[test]
    fn event_filter_skips_ignored_components_and_gitignored_paths() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join(".git")).unwrap();
        fs::write(dir.path().join(".gitignore"), "generated/\n").unwrap();
        fs::create_dir_all(dir.path().join("generated")).unwrap();

        assert!(event_path_is_ignored(dir.path(), &dir.path().join(".git/config")));
        assert!(event_path_is_ignored(dir.path(), &dir.path().join("generated/output.md")));
        assert!(!event_path_is_ignored(dir.path(), &dir.path().join("docs/readme.md")));
        assert!(!event_path_is_ignored(dir.path(), &dir.path().join(".gitignore")));
    }

    /// Meaningful on Windows, where the watch reports verbatim paths.
    #[test]
    fn changed_files_are_listed_once_and_never_spelled_verbatim() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("a.md"), "x").unwrap();
        let reported = dir.path().join("a.md").canonicalize().unwrap();

        let changed = changed_files(&[&reported, &reported, dir.path()]);

        assert_eq!(changed, [paths::plain(reported.to_str().unwrap())]);
        assert!(!changed[0].starts_with(r"\\?\"), "{}", changed[0]);
    }

    #[test]
    fn reading_or_walking_a_folder_is_not_a_change_to_it() {
        let dir = tempdir().unwrap();
        let docs = dir.path().canonicalize().unwrap().join("docs");
        fs::create_dir(&docs).unwrap();
        let file = docs.join("a.md");
        fs::write(&file, "one").unwrap();
        let root = docs.parent().unwrap().to_path_buf();

        let (sender, batches) = channel();
        let mut debouncer = new_debouncer(
            Duration::from_millis(200),
            None,
            move |result: DebounceEventResult| {
                if let Ok(events) = result {
                    let _ = sender.send(events);
                }
            },
        )
        .unwrap();
        debouncer.watch(&root, RecursiveMode::NonRecursive).unwrap();
        debouncer.watch(&docs, RecursiveMode::NonRecursive).unwrap();
        // macOS may still report the files written just before the watch.
        while batches.recv_timeout(Duration::from_millis(700)).is_ok() {}

        // What a reload of the open document and a tree rebuild do.
        fs::read(&file).unwrap();
        crate::folder::build_tree(&root).unwrap();
        while let Ok(events) = batches.recv_timeout(Duration::from_secs(1)) {
            assert_eq!(folder_event_paths(&root, &events), Vec::<&Path>::new());
        }

        // A writer slower than the debounce, as a loaded machine can make any:
        // on Linux the open is then a batch of its own, ahead of the change.
        let mut writer = fs::OpenOptions::new().write(true).open(&file).unwrap();
        std::thread::sleep(Duration::from_millis(600));
        writer.write_all(b"two").unwrap();
        drop(writer);
        let deadline = Instant::now() + WAIT;
        loop {
            let events = batches
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .expect("the write was never reported");
            if folder_event_paths(&root, &events).contains(&file.as_path()) {
                break;
            }
        }
    }

    /// Generous: filesystem events are slow on loaded CI runners.
    const WAIT: Duration = Duration::from_secs(10);

    fn open_file_watcher() -> (OpenFileWatcher, Receiver<OpenFileEvent>) {
        let (sender, reports) = channel();
        let watcher = OpenFileWatcher::new(move |event| {
            let _ = sender.send(event);
        })
        .unwrap();
        (watcher, reports)
    }

    /// Drop the reports still on their way (the debounce is 200 ms).
    fn settle(reports: &Receiver<OpenFileEvent>) {
        while reports.recv_timeout(Duration::from_millis(700)).is_ok() {}
    }

    fn assert_quiet(reports: &Receiver<OpenFileEvent>) {
        assert!(reports.recv_timeout(Duration::from_secs(1)).is_err());
    }

    fn string(path: &Path) -> String {
        path.to_str().unwrap().to_owned()
    }

    fn changed(path: &Path) -> OpenFileEvent {
        OpenFileEvent::Changed(vec![string(path)])
    }

    fn removed(path: &Path) -> OpenFileEvent {
        OpenFileEvent::Removed(vec![string(path)])
    }

    #[test]
    fn open_file_is_reported_on_an_external_edit() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("plan.md");
        fs::write(&file, "one").unwrap();
        let (watcher, reports) = open_file_watcher();

        watcher.set(vec![string(&file)]);
        // Once at the start: the file may have changed since it was read.
        assert_eq!(reports.try_recv().unwrap(), changed(&file));
        settle(&reports);
        watcher.set(vec![string(&file)]);
        assert_quiet(&reports);

        fs::write(&file, "two").unwrap();
        assert_eq!(reports.recv_timeout(WAIT).unwrap(), changed(&file));
    }

    #[test]
    fn open_file_stays_watched_after_an_atomic_save() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("plan.md");
        fs::write(&file, "one").unwrap();
        let (watcher, reports) = open_file_watcher();
        watcher.set(vec![string(&file)]);
        settle(&reports);

        for text in ["two", "three"] {
            let temporary = dir.path().join(".plan.md.swp");
            fs::write(&temporary, text).unwrap();
            fs::rename(&temporary, &file).unwrap();
            assert_eq!(reports.recv_timeout(WAIT).unwrap(), changed(&file));
            settle(&reports);
        }
    }

    #[test]
    fn reading_an_open_file_or_editing_its_neighbour_reports_nothing() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("plan.md");
        fs::write(&file, "one").unwrap();
        let (watcher, reports) = open_file_watcher();
        watcher.set(vec![string(&file)]);
        settle(&reports);

        fs::read(&file).unwrap();
        fs::write(dir.path().join("other.md"), "x").unwrap();
        assert_quiet(&reports);
    }

    #[test]
    fn closing_a_file_drops_its_watch() {
        let first = tempdir().unwrap();
        let second = tempdir().unwrap();
        let closed = first.path().join("closed.md");
        let kept = second.path().join("kept.md");
        fs::write(&closed, "one").unwrap();
        fs::write(&kept, "one").unwrap();
        let (watcher, reports) = open_file_watcher();
        watcher.set(vec![string(&closed), string(&kept)]);
        settle(&reports);

        watcher.set(vec![string(&kept)]);
        assert_eq!(
            watcher.inner.state.lock().directories,
            HashSet::from([second.path().canonicalize().unwrap()])
        );
        fs::write(&closed, "two").unwrap();
        assert_quiet(&reports);
        fs::write(&kept, "two").unwrap();
        assert_eq!(reports.recv_timeout(WAIT).unwrap(), changed(&kept));

        watcher.set(Vec::new());
        assert!(watcher.inner.state.lock().directories.is_empty());
    }

    #[test]
    fn a_deleted_open_file_is_reported_once_and_again_when_it_is_back() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("plan.md");
        fs::write(&file, "one").unwrap();
        let (watcher, reports) = open_file_watcher();
        watcher.set(vec![string(&file)]);
        settle(&reports);

        fs::remove_file(&file).unwrap();
        assert_eq!(reports.recv_timeout(WAIT).unwrap(), removed(&file));
        settle(&reports);
        // The tabs changed; this file was already reported.
        watcher.set(vec![string(&file)]);
        assert_quiet(&reports);

        fs::write(&file, "two").unwrap();
        assert_eq!(reports.recv_timeout(WAIT).unwrap(), changed(&file));
    }

    #[test]
    fn an_open_file_that_is_moved_away_is_reported_as_removed() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("plan.md");
        fs::write(&file, "one").unwrap();
        let (watcher, reports) = open_file_watcher();
        watcher.set(vec![string(&file)]);
        settle(&reports);

        fs::rename(&file, dir.path().join("done.md")).unwrap();
        assert_eq!(reports.recv_timeout(WAIT).unwrap(), removed(&file));
    }

    /// Saved and moved away at once: a debouncer that reports the net change
    /// names the new file only.
    #[test]
    fn an_open_file_moved_away_right_after_a_save_is_reported_as_removed() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("plan.md");
        fs::write(&file, "one").unwrap();
        let (watcher, reports) = open_file_watcher();
        watcher.set(vec![string(&file)]);
        settle(&reports);

        let temporary = dir.path().join(".plan.md.swp");
        fs::write(&temporary, "two").unwrap();
        fs::rename(&temporary, &file).unwrap();
        fs::rename(&file, dir.path().join("done.md")).unwrap();
        // The save may be seen on its own first.
        while reports.recv_timeout(WAIT).unwrap() != removed(&file) {}
    }

    /// Deleted between its first read and the watch.
    #[test]
    fn a_file_already_gone_when_it_is_watched_is_reported_as_removed() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("plan.md");
        let (watcher, reports) = open_file_watcher();
        watcher.set(vec![string(&file)]);
        assert_eq!(reports.try_recv().unwrap(), removed(&file));
    }

    /// TEMPORARY: what the system sends for a move and a removal of a file
    /// just written, raw and debounced. Printed past the test capture, so that
    /// the CI log of each system shows it. Removed in the next commit.
    #[test]
    fn diagnostic_events_of_a_move_and_a_removal() {
        for scenario in ["move", "remove"] {
            let dir = tempdir().unwrap();
            let root = dir.path().canonicalize().unwrap();
            let file = root.join("plan.md");
            fs::write(&file, "one").unwrap();
            let (raw_sender, raw) = channel();
            let mut watcher = notify::recommended_watcher(raw_sender).unwrap();
            watcher.watch(&root, RecursiveMode::NonRecursive).unwrap();
            let (sender, batches) = channel();
            let mut debouncer = new_debouncer(GATHER, None, move |result: DebounceEventResult| {
                if let Ok(events) = result {
                    let _ = sender.send(events);
                }
            })
            .unwrap();
            debouncer.watch(&root, RecursiveMode::NonRecursive).unwrap();
            std::thread::sleep(Duration::from_millis(700));
            while raw.try_recv().is_ok() {}
            while batches.try_recv().is_ok() {}

            if scenario == "move" {
                fs::rename(&file, root.join("done.md")).unwrap();
            } else {
                fs::remove_file(&file).unwrap();
            }
            std::thread::sleep(Duration::from_secs(2));

            let names = |event: &Event| {
                let names: Vec<_> = event.paths.iter().filter_map(|p| p.file_name()).collect();
                format!("{:?} {names:?}", event.kind)
            };
            let mut log = std::io::stderr();
            for event in raw.try_iter().flatten() {
                writeln!(log, "DIAG {scenario} raw       {}", names(&event)).unwrap();
            }
            for event in batches.try_iter().flatten() {
                writeln!(log, "DIAG {scenario} debounced {}", names(&event)).unwrap();
            }
            writeln!(log, "DIAG {scenario} end").unwrap();
        }
    }

    #[test]
    fn only_a_missing_file_is_gone() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("plan.md");
        assert!(is_gone(&file));
        fs::write(&file, "x").unwrap();
        assert!(!is_gone(&file));
        // The folder it was in is a file now.
        assert!(is_gone(&file.join("below.md")));
        // A folder has taken its place.
        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        assert!(is_gone(&file));
    }

    /// An error other than "not found" says nothing about the file.
    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_be_looked_at_is_not_gone() {
        let dir = tempdir().unwrap();
        let cycle = dir.path().join("cycle.md");
        std::os::unix::fs::symlink(&cycle, &cycle).unwrap();
        assert!(fs::metadata(&cycle).is_err());
        assert!(!is_gone(&cycle));
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_file_is_reported_under_the_path_that_was_opened() {
        let target_dir = tempdir().unwrap();
        let link_dir = tempdir().unwrap();
        let target = target_dir.path().join("plan.md");
        let link = link_dir.path().join("current.md");
        fs::write(&target, "one").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let (watcher, reports) = open_file_watcher();
        watcher.set(vec![string(&link)]);
        settle(&reports);

        fs::write(&target, "two").unwrap();
        assert_eq!(reports.recv_timeout(WAIT).unwrap(), changed(&link));
    }

    /// An inotify watch stays with its directory, not with the path.
    #[cfg(target_os = "linux")]
    #[test]
    fn open_file_is_watched_again_after_its_directory_is_replaced() {
        let dir = tempdir().unwrap();
        let plans = dir.path().join("docs/plans");
        fs::create_dir_all(&plans).unwrap();
        let file = plans.join("plan.md");
        fs::write(&file, "one").unwrap();
        let (watcher, reports) = open_file_watcher();
        watcher.set(vec![string(&file)]);
        settle(&reports);
        let assert_edit_reported = |text: &str| {
            fs::write(&file, text).unwrap();
            assert_eq!(reports.recv_timeout(WAIT).unwrap(), changed(&file));
            settle(&reports);
        };

        // Renamed away, with a new one in its place at once.
        fs::rename(&plans, dir.path().join("docs/old")).unwrap();
        fs::create_dir(&plans).unwrap();
        fs::write(&file, "two").unwrap();
        settle(&reports);
        assert_edit_reported("three");

        // Removed, and back only later.
        fs::remove_dir_all(dir.path().join("docs")).unwrap();
        assert_eq!(reports.recv_timeout(WAIT).unwrap(), removed(&file));
        settle(&reports);
        fs::create_dir_all(&plans).unwrap();
        settle(&reports);
        assert_edit_reported("four");
        assert_edit_reported("five");
    }

    #[test]
    fn watch_set_diff_reconciles_gitignore_changes() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join(".git")).unwrap();
        fs::write(dir.path().join(".gitignore"), "previously-ignored/\n").unwrap();
        fs::create_dir(dir.path().join("previously-ignored")).unwrap();
        fs::create_dir(dir.path().join("newly-ignored")).unwrap();

        let (current, capped) = watch_directories(dir.path(), WATCH_LIMIT);
        assert!(!capped);
        fs::write(dir.path().join(".gitignore"), "newly-ignored/\n").unwrap();
        let (desired, capped) = watch_directories(dir.path(), WATCH_LIMIT);
        assert!(!capped);

        let current: HashSet<PathBuf> = current.into_iter().collect();
        let desired: HashSet<PathBuf> = desired.into_iter().collect();
        let (to_remove, to_add) = watch_set_diff(&current, &desired);

        assert_eq!(to_remove, vec![dir.path().join("newly-ignored")]);
        assert_eq!(to_add, vec![dir.path().join("previously-ignored")]);
    }
}
