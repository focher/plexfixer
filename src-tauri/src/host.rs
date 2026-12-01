//! The filesystem and process primitives the webview reads through.
//!
//! These back `ProbeHost` on the TypeScript side: probing, MP4 box walking and
//! sidecar discovery are all written against that interface, so everything
//! above this file is shared with the Electron build and already tested. What
//! is here is only the part that has to be native.
//!
//! `exec` is deliberately not a general "run a command" door. The webview runs
//! our own code behind a strict CSP, but a command that takes any binary and
//! any arguments is a much wider capability than the job needs, and widening
//! it by accident is the kind of thing nobody notices. It runs the located
//! ffmpeg and ffprobe, the user's own ssh tools, and nothing else.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::locate::{locate, locate_dovi_tool, locate_mp4tags, locate_qt_faststart};
use crate::settings::Store;

/// Directories that never hold library media and cost time to walk.
const SKIP_DIRECTORIES: &[&str] = &[
    ".git",
    "node_modules",
    "@eaDir",
    ".AppleDouble",
    ".Trashes",
    "$RECYCLE.BIN",
    "System Volume Information",
    ".videofilefixer-backups",
];

const DEFAULT_MAX_DEPTH: usize = 24;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stat {
    pub size_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<u64>,
    pub is_directory: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub is_directory: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
}

/// The most `host_read_range` will read in one call.
///
/// The box walk asks for sixteen bytes at a time and a header for a few
/// kilobytes; the length is a number from the caller, and a buffer is
/// allocated for it before anything is read.
const LONGEST_READ: u32 = 64 * 1024 * 1024;

/// Whether `command` is one of the binaries this app runs.
///
/// Separate from where the answers come from so it can be tested: `chosen` is
/// what Settings names, `located` is what the app found by itself.
fn is_allowed(command: &str, chosen: &[Option<String>], located: &[PathBuf]) -> bool {
    // `ssh` and friends are the user's own, found on PATH: the whole point of
    // shelling out to them is that their config, keys and agent apply. They
    // are named here rather than left open.
    if matches!(command, "ssh" | "ssh-keyscan" | "ssh-keygen") {
        return true;
    }
    if chosen.iter().flatten().any(|path| path == command) {
        return true;
    }
    located.iter().any(|path| path == Path::new(command))
}

/// Only the binaries this app resolved may be run.
///
/// A path set in Settings is as legitimate as the bundled one, so it counts —
/// and it is read here, from the settings this side saved. It used to arrive
/// as an argument beside the command it was vouching for, which made the check
/// one the caller could pass by naming the same path twice.
///
/// `whisperPath` joins them for the same reason and on the same terms: a
/// transcription runs a Whisper build that this app does not ship and cannot
/// locate, so the only thing that can name it is a person typing it into
/// Settings. Nothing the caller says widens that either.
///
/// `qt-faststart` is resolved the same way the environment resolves it: beside
/// the ffmpeg in use (which is itself one of these), or bundled, or on PATH.
/// Nothing the caller says can widen that.
pub async fn allowed_binary(app: &AppHandle, command: &str) -> bool {
    let settings = app.state::<Store>().settings().await;
    let chosen = |key: &str| {
        settings
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(str::to_owned)
    };
    let mut located: Vec<PathBuf> = ["ffmpeg", "ffprobe"]
        .iter()
        .filter_map(|name| locate(app, name, None).map(|found| found.path))
        .collect();
    let ffmpeg = locate(app, "ffmpeg", chosen("ffmpegPath").as_deref()).map(|found| found.path);
    if let Some(qt) = ffmpeg.as_deref().and_then(|ffmpeg| locate_qt_faststart(app, ffmpeg)) {
        located.push(qt);
    }
    // `mp4tags`, which writes a file's own tags without rewriting the file.
    // Resolved here like the rest: beside the ffmpeg in use, bundled, or on
    // PATH. The caller never names it.
    if let Some(tags) = locate_mp4tags(app, ffmpeg.as_deref()) {
        located.push(tags);
    }
    // `dovi_tool`, which is the only thing that converts a Dolby Vision
    // profile 7 stream. Resolved here, like the rest, so the caller cannot
    // widen what runs by naming something else.
    if let Some(dovi) = locate_dovi_tool(app, ffmpeg.as_deref()) {
        located.push(dovi);
    }
    // A whisper.cpp build this app installed into its own folder, and one
    // already on PATH — a Homebrew install, say, on the platform upstream
    // publishes no binary for. Both are resolved here rather than named by the
    // caller, so neither widens anything the caller controls. Without them the
    // app would install a program and then refuse to run it.
    located.extend(crate::whisper::installed_binaries(app));
    located.extend(
        ["whisper-cli", "whisper", "main"]
            .iter()
            .filter_map(|name| locate(app, name, None).map(|found| found.path)),
    );

    is_allowed(
        command,
        &[chosen("ffmpegPath"), chosen("ffprobePath"), chosen("whisperPath")],
        &located,
    )
}

/* ------------------------------------------------------------------ *
 * known_hosts
 *
 * The one file outside the app's own directory that Video File Fixer writes to, and
 * only when the user answers SSH's first-connection question. It is addressed
 * by name rather than by a path the caller supplies, so this cannot become a
 * general "append to any file" command.
 * ------------------------------------------------------------------ */

fn known_hosts_path() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .ok_or("could not work out your home directory")?;
    Ok(PathBuf::from(home).join(".ssh").join("known_hosts"))
}

#[tauri::command]
pub async fn known_hosts_read() -> Result<String, String> {
    let path = known_hosts_path()?;
    Ok(tokio::fs::read_to_string(path).await.unwrap_or_default())
}

#[tauri::command]
pub async fn known_hosts_append(line: String) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;

    let path = known_hosts_path()?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("could not create {}: {e}", parent.display()))?;
    }
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .await
        .map_err(|e| format!("could not open {}: {e}", path.display()))?;
    let existing = tokio::fs::read_to_string(&path).await.unwrap_or_default();
    let prefix = if existing.is_empty() || existing.ends_with('\n') { "" } else { "\n" };
    let text = format!("{prefix}{}\n", line.trim_end());
    file.write_all(text.as_bytes())
        .await
        .map_err(|e| format!("could not write {}: {e}", path.display()))
}

/// Where `known_hosts` is, for messages that name it.
#[tauri::command]
pub async fn known_hosts_location() -> Result<String, String> {
    Ok(known_hosts_path()?.to_string_lossy().into_owned())
}

/// What a failed command printed, bounded.
///
/// All of it, not the first line. ffmpeg and ffprobe print the reason a file
/// was refused *after* whatever their decoders grumbled about on the way, so
/// the first line is routinely the least useful one there is — a repair that
/// took a quarter of an hour was once reported as an AAC decoder warning while
/// the sentence naming the real fault sat on the line below, discarded here.
///
/// The tail rather than the head for the same reason: when there is more than
/// fits, the end is where the conclusion is.
fn stderr_tail(stderr: &str) -> String {
    const MAX_LINES: usize = 40;
    const MAX_CHARS: usize = 8000;

    let lines: Vec<&str> = stderr.lines().filter(|line| !line.trim().is_empty()).collect();
    if lines.is_empty() {
        return "no output".to_string();
    }

    let skipped = lines.len().saturating_sub(MAX_LINES);
    let mut text = lines[skipped..].join("\n");
    if skipped > 0 {
        text = format!("... {skipped} earlier line(s) omitted\n{text}");
    }

    // Char boundaries, not bytes: stderr carries file names, and cutting a
    // multi-byte one in half would panic.
    if text.chars().count() > MAX_CHARS {
        let cut: String = text.chars().skip(text.chars().count() - MAX_CHARS).collect();
        text = format!("... truncated\n{cut}");
    }
    text
}

#[tauri::command]
pub async fn host_exec(
    app: AppHandle,
    command: String,
    args: Vec<String>,
    timeout_ms: Option<u64>,
    input: Option<String>,
) -> Result<String, String> {
    if !allowed_binary(&app, &command).await {
        return Err(format!(
            "{command} is not one of the binaries Video File Fixer runs. Only the ffmpeg and ffprobe it resolved are."
        ));
    }

    let mut process = Command::new(&command);
    process
        .args(&args)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // A command that runs past its time is given up on below, and giving
        // up on it has to stop it: without this the wait is abandoned and the
        // process is not, so every probe that hangs leaves one behind.
        .kill_on_drop(true);

    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: a command run for the page must not flash a console.
        process.creation_flags(0x0800_0000);
    }

    let timeout = Duration::from_millis(timeout_ms.unwrap_or(120_000));

    let mut child = process
        .spawn()
        .map_err(|e| format!("{command} would not start: {e}"))?;

    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        use tokio::io::AsyncWriteExt;
        // Written alongside the read rather than before it. A command that
        // answers as it goes fills its output pipe while still being fed, and
        // writing everything first would leave each side waiting on the other.
        tokio::spawn(async move {
            let _ = stdin.write_all(input.as_bytes()).await;
            // Closing it is what tells the command the input has ended.
            drop(stdin);
        });
    }

    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| format!("{command} did not finish within {}s", timeout.as_secs()))?
        .map_err(|e| format!("{command} failed: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let code = output
            .status
            .code()
            .map(|code| code.to_string())
            .unwrap_or_else(|| "unknown".to_string());
        return Err(format!(
            "{command} exited with an error (exit {code}):\n{}",
            stderr_tail(&stderr)
        ));
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[tauri::command]
pub async fn host_stat(path: String) -> Result<Option<Stat>, String> {
    let Ok(meta) = tokio::fs::metadata(&path).await else {
        // Missing or unreadable is an answer, not a failure: the caller asks
        // about files that may well have gone.
        return Ok(None);
    };

    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);

    Ok(Some(Stat {
        size_bytes: meta.len(),
        modified_ms,
        is_directory: meta.is_dir(),
    }))
}

#[tauri::command]
pub async fn host_list(directory: String) -> Result<Vec<Entry>, String> {
    let mut reader = tokio::fs::read_dir(&directory)
        .await
        .map_err(|e| format!("could not read {directory}: {e}"))?;

    let mut entries = Vec::new();
    while let Ok(Some(entry)) = reader.next_entry().await {
        let meta = match entry.metadata().await {
            Ok(meta) => meta,
            Err(_) => continue,
        };
        entries.push(Entry {
            name: entry.file_name().to_string_lossy().into_owned(),
            is_directory: meta.is_dir(),
            size_bytes: (!meta.is_dir()).then(|| meta.len()),
        });
    }
    Ok(entries)
}

/// Bytes `[offset, offset + length)`, for walking an MP4's box chain.
#[tauri::command]
pub async fn host_read_range(path: String, offset: u64, length: u32) -> Result<Vec<u8>, String> {
    use tokio::io::AsyncSeekExt;

    if length > LONGEST_READ {
        return Err(format!("{length} bytes is more than Video File Fixer reads from a file at once"));
    }

    let mut file = tokio::fs::File::open(&path)
        .await
        .map_err(|e| format!("could not open {path}: {e}"))?;
    file.seek(std::io::SeekFrom::Start(offset))
        .await
        .map_err(|e| format!("could not seek {path}: {e}"))?;

    let mut buffer = vec![0u8; length as usize];
    let mut filled = 0usize;
    while filled < buffer.len() {
        match file.read(&mut buffer[filled..]).await {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) => return Err(format!("could not read {path}: {e}")),
        }
    }
    buffer.truncate(filled);
    Ok(buffer)
}

fn is_media(path: &Path, extensions: &[String]) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_lowercase())
        .map(|ext| extensions.iter().any(|wanted| *wanted == ext))
        .unwrap_or(false)
}

/// Walk a directory, collecting the media files under it.
///
/// `entered` holds the canonical path of every directory already walked, which
/// is what makes it safe to follow links. A library keeps seasons, whole
/// drives or a second copy of a collection behind a link as a matter of
/// course — and on Windows a junction is a link too, so refusing to follow one
/// silently loses whole folders someone has asked to scan. Following them
/// needs only that nowhere is entered twice: a link pointing back up the tree
/// stops on its second arrival rather than looping, and a cross-linked season
/// folder is walked once rather than reported under both paths.
fn walk(
    dir: &Path,
    extensions: &[String],
    recursive: bool,
    depth: usize,
    found: &mut Vec<PathBuf>,
    entered: &mut HashSet<PathBuf>,
) {
    if depth > DEFAULT_MAX_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        // Unreadable directory — a permissions problem, or a share that went
        // away. Skipped quietly; the scan reports per-file errors, not
        // per-directory ones.
        return;
    };

    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // macOS resource forks.
        if name.starts_with("._") {
            continue;
        }
        let path = entry.path();

        // `metadata` rather than `symlink_metadata`: a link is followed to
        // whatever it points at, and judged on that. A linked folder full of
        // films is a folder full of films.
        let Ok(meta) = std::fs::metadata(&path) else {
            // A link with nothing at the end of it, or an entry that went away
            // between being listed and being asked about.
            continue;
        };

        if meta.is_dir() {
            if !recursive || SKIP_DIRECTORIES.contains(&name.as_str()) {
                continue;
            }
            // Where this really is, so that arriving by two different routes
            // counts as arriving once. A directory that cannot be resolved is
            // left alone rather than guessed at.
            let Ok(real) = std::fs::canonicalize(&path) else {
                continue;
            };
            if !entered.insert(real) {
                continue;
            }
            walk(&path, extensions, recursive, depth + 1, found, entered);
        } else if meta.is_file() && is_media(&path, extensions) {
            found.push(path);
        }
    }
}

/// Expand files and folders into a sorted, de-duplicated list of media files.
#[tauri::command]
pub async fn find_media(
    roots: Vec<String>,
    extensions: Vec<String>,
    recursive: bool,
) -> Result<Vec<String>, String> {
    let extensions: Vec<String> = extensions
        .iter()
        .map(|ext| ext.trim_start_matches('.').to_lowercase())
        .collect();

    // The walk is synchronous and can touch tens of thousands of entries, so
    // it goes to the blocking pool rather than stalling the async runtime.
    let found = tokio::task::spawn_blocking(move || {
        let mut found: Vec<PathBuf> = Vec::new();
        // Shared across the roots: two chosen folders that overlap, or one
        // that is reachable from inside another, are walked once between them.
        let mut entered: HashSet<PathBuf> = HashSet::new();
        for root in &roots {
            let path = PathBuf::from(root);
            match std::fs::metadata(&path) {
                Ok(meta) if meta.is_dir() => {
                    if let Ok(real) = std::fs::canonicalize(&path) {
                        if !entered.insert(real) {
                            continue;
                        }
                    }
                    walk(&path, &extensions, recursive, 0, &mut found, &mut entered)
                }
                Ok(meta) if meta.is_file() && is_media(&path, &extensions) => found.push(path),
                // A path that is gone or unreadable is reported by the scan as
                // an input that contributed nothing.
                _ => {}
            }
        }
        found
    })
    .await
    .map_err(|e| format!("the scan could not be run: {e}"))?;

    let mut paths: Vec<String> = found
        .into_iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
    paths.sort();
    paths.dedup();
    Ok(paths)
}

/// Milliseconds since the epoch, for naming things that must not collide.
#[allow(dead_code)]
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A small library tree, built fresh for each test.
    fn tree(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "videofilefixer-walk-{}-{name}-{}",
            std::process::id(),
            now_ms()
        ));
        std::fs::create_dir_all(root.join("Movies")).unwrap();
        std::fs::create_dir_all(root.join(".videofilefixer-backups")).unwrap();
        std::fs::create_dir_all(root.join("@eaDir")).unwrap();

        std::fs::write(root.join("Top.mkv"), b"x").unwrap();
        std::fs::write(root.join("Movies/Alien.M4V"), b"x").unwrap();
        std::fs::write(root.join("Movies/notes.txt"), b"x").unwrap();
        std::fs::write(root.join("Movies/._Alien.m4v"), b"x").unwrap();
        std::fs::write(root.join(".videofilefixer-backups/Old.mkv"), b"x").unwrap();
        std::fs::write(root.join("@eaDir/Thumb.mkv"), b"x").unwrap();
        root
    }

    fn walk_of(root: &Path, recursive: bool) -> Vec<String> {
        let extensions = vec!["mkv".to_string(), "m4v".to_string()];
        let mut found = Vec::new();
        let mut entered = HashSet::new();
        walk(root, &extensions, recursive, 0, &mut found, &mut entered);
        let mut names: Vec<String> = found
            .iter()
            .map(|p| p.strip_prefix(root).unwrap().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn finds_media_whatever_case_the_extension_is_in() {
        let root = tree("case");
        let found = walk_of(&root, true);
        assert!(found.contains(&"Top.mkv".to_string()));
        assert!(found.contains(&"Movies/Alien.M4V".to_string()));
    }

    #[test]
    fn leaves_out_files_that_are_not_media() {
        let root = tree("other");
        assert!(!walk_of(&root, true).contains(&"Movies/notes.txt".to_string()));
    }

    #[test]
    fn leaves_out_macos_resource_forks() {
        // `._Alien.m4v` has a media extension and is not a media file.
        let root = tree("forks");
        assert!(!walk_of(&root, true).iter().any(|name| name.contains("._")));
    }

    #[test]
    fn does_not_walk_into_backups_or_system_folders() {
        let root = tree("skips");
        let found = walk_of(&root, true);
        assert!(!found.iter().any(|name| name.contains(".videofilefixer-backups")));
        assert!(!found.iter().any(|name| name.contains("@eaDir")));
    }

    #[test]
    fn stays_at_the_top_when_not_recursive() {
        let root = tree("flat");
        assert_eq!(walk_of(&root, false), vec!["Top.mkv".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn follows_a_linked_folder() {
        // A library keeps a season, a second drive or a whole collection
        // behind a link routinely, and on Windows a junction is a link too.
        // Skipping them lost entire folders someone had asked to scan.
        let root = tree("symlink");
        let elsewhere = root.parent().unwrap().join(format!(
            "videofilefixer-linked-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("Linked.mkv"), b"x").unwrap();
        std::os::unix::fs::symlink(&elsewhere, root.join("Linked")).unwrap();

        let found = walk_of(&root, true);
        assert!(
            found.contains(&"Linked/Linked.mkv".to_string()),
            "a linked folder's media should be found: {found:?}"
        );
        std::fs::remove_dir_all(&elsewhere).ok();
    }

    #[cfg(unix)]
    #[test]
    fn walks_a_cross_linked_folder_only_once() {
        // Following links is only safe because nowhere is entered twice. The
        // film under `Movies` must not also be reported under the link.
        let root = tree("crosslink");
        std::os::unix::fs::symlink(root.join("Movies"), root.join("AlsoMovies")).unwrap();
        let found = walk_of(&root, true);
        let films: Vec<&String> = found.iter().filter(|name| name.ends_with("Alien.M4V")).collect();
        assert_eq!(films.len(), 1, "expected one copy of the film, got {films:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_pointing_up_the_tree_terminates() {
        // The case the old skip existed to prevent: without the record of
        // where it has been, this walks until the depth limit stops it.
        let root = tree("loop");
        std::os::unix::fs::symlink(&root, root.join("Movies/Up")).unwrap();
        let found = walk_of(&root, true);
        assert!(found.contains(&"Top.mkv".to_string()));
        assert!(
            !found.iter().any(|name| name.matches("Up").count() > 1),
            "the walk went round the loop: {found:?}"
        );
    }

    #[test]
    fn a_binary_nobody_resolved_is_refused() {
        // The check this replaces took the "path from Settings" from the same
        // caller that named the command, so naming it twice passed.
        assert!(!is_allowed("/bin/sh", &[None, None], &[PathBuf::from("/app/bin/ffmpeg")]));
    }

    #[test]
    fn the_located_binaries_are_allowed() {
        let located = [PathBuf::from("/app/bin/ffmpeg"), PathBuf::from("/app/bin/ffprobe")];
        assert!(is_allowed("/app/bin/ffmpeg", &[None, None], &located));
        assert!(is_allowed("/app/bin/ffprobe", &[None, None], &located));
    }

    #[test]
    fn a_path_saved_in_settings_is_allowed() {
        let chosen = [Some("/opt/ffmpeg/bin/ffmpeg".to_string()), None];
        assert!(is_allowed("/opt/ffmpeg/bin/ffmpeg", &chosen, &[]));
        assert!(!is_allowed("/opt/ffmpeg/bin/ffprobe", &chosen, &[]));
    }

    #[test]
    fn the_ssh_tools_are_allowed_by_name_only() {
        assert!(is_allowed("ssh", &[None, None], &[]));
        assert!(is_allowed("ssh-keygen", &[None, None], &[]));
        assert!(!is_allowed("/tmp/ssh", &[None, None], &[]));
    }

    #[tokio::test]
    async fn a_single_file_is_accepted_as_a_root() {
        let root = tree("single");
        let file = root.join("Top.mkv").to_string_lossy().into_owned();
        let found = find_media(vec![file.clone()], vec!["mkv".into()], true)
            .await
            .unwrap();
        assert_eq!(found, vec![file]);
    }

    #[tokio::test]
    async fn overlapping_roots_report_each_file_once() {
        let root = tree("dedupe");
        let found = find_media(
            vec![
                root.to_string_lossy().into_owned(),
                root.join("Movies").to_string_lossy().into_owned(),
            ],
            vec!["mkv".into(), "m4v".into()],
            true,
        )
        .await
        .unwrap();

        let alien: Vec<_> = found.iter().filter(|p| p.contains("Alien")).collect();
        assert_eq!(alien.len(), 1, "a file under two roots is still one file");
        let mut sorted = found.clone();
        sorted.sort();
        assert_eq!(found, sorted, "results come back sorted");
    }
}

/* ------------------------------------------------------------------ *
 * Writing
 * ------------------------------------------------------------------ */

/// Flush a file as far as the filesystem it sits on will go.
///
/// `File::sync_all` on macOS is not `fsync`. It is `fcntl(F_FULLFSYNC)`, which
/// asks the drive to empty its own write cache as well — the strongest barrier
/// the platform offers, and the reason a local disk can promise that a file
/// survives the power going out. A network share has no platter to speak for.
/// SMB answers ENOTSUP, Rust reports that as a failed flush, and the caller
/// throws away a copy whose every byte had already arrived. That is how a
/// finished six-gigabyte copy back into an SMB library died with "Operation
/// not supported (os error 45)".
///
/// So ask for the strongest barrier, fall back to the ordinary one, and if the
/// filesystem has neither, take the write as it stands. Settling costs nothing
/// that was ever on offer: every byte has been handed over, and what is given
/// up is a promise about hardware that this filesystem was not in a position
/// to make. What is not given up is the part the callers rely on — the bytes
/// have left this process, so a read back sees the file and not the page cache.
async fn flush_to_disk(file: tokio::fs::File, path: &str) -> Result<(), String> {
    let file = file.into_std().await;
    tokio::task::spawn_blocking(move || sync_as_far_as_it_goes(&file))
        .await
        .map_err(|e| format!("could not flush {path}: {e}"))?
        .map_err(|e| format!("could not flush {path}: {e}"))
}

/// True when the error means "this filesystem does not do that", rather than
/// "that did not work" — the one case where carrying on is honest.
fn cannot_flush_at_all(error: &std::io::Error) -> bool {
    if error.kind() == std::io::ErrorKind::Unsupported {
        return true;
    }
    let code = error.raw_os_error();
    #[cfg(unix)]
    {
        // Listed separately rather than as one pattern: several of these are
        // the same number on some platforms and different numbers on others.
        code == Some(libc::ENOTSUP)
            || code == Some(libc::EOPNOTSUPP)
            || code == Some(libc::EINVAL)
            || code == Some(libc::ENOSYS)
            || code == Some(libc::ENOTTY)
    }
    #[cfg(windows)]
    {
        // ERROR_INVALID_FUNCTION is what a redirector returns for a flush it
        // has no answer for; ERROR_NOT_SUPPORTED is the plainer refusal.
        code == Some(1) || code == Some(50)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = code;
        false
    }
}

#[cfg(unix)]
fn sync_as_far_as_it_goes(file: &std::fs::File) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    let fd = file.as_raw_fd();

    // Apple is the only platform where the strongest barrier is something
    // other than `fsync`. Everywhere else the first step has nothing to add,
    // so it stands aside and the ordinary one is taken.
    #[cfg(target_vendor = "apple")]
    let strongest = || outcome(unsafe { libc::fcntl(fd, libc::F_FULLFSYNC) });
    #[cfg(not(target_vendor = "apple"))]
    let strongest = || Err(std::io::Error::from(std::io::ErrorKind::Unsupported));

    settle_for_what_there_is(strongest, || outcome(unsafe { libc::fsync(fd) }))
}

/// Take the strongest barrier the filesystem offers, then the ordinary one,
/// then the file as it stands — stepping down only when the answer is "there
/// is no such thing here", never when a flush was tried and failed.
fn settle_for_what_there_is(
    strongest: impl FnMut() -> std::io::Result<()>,
    ordinary: impl FnMut() -> std::io::Result<()>,
) -> std::io::Result<()> {
    match retrying(strongest) {
        Ok(()) => return Ok(()),
        Err(error) if !cannot_flush_at_all(&error) => return Err(error),
        Err(_) => {}
    }

    match retrying(ordinary) {
        Ok(()) => Ok(()),
        Err(error) if cannot_flush_at_all(&error) => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(not(unix))]
fn sync_as_far_as_it_goes(file: &std::fs::File) -> std::io::Result<()> {
    match file.sync_all() {
        Err(error) if cannot_flush_at_all(&error) => Ok(()),
        other => other,
    }
}

/// What a libc call that answers -1 on failure just said.
#[cfg(unix)]
fn outcome(answer: libc::c_int) -> std::io::Result<()> {
    if answer == -1 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

/// A signal can cut either call short, which is not a failure to flush.
fn retrying(mut call: impl FnMut() -> std::io::Result<()>) -> std::io::Result<()> {
    loop {
        match call() {
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            other => return other,
        }
    }
}

#[cfg(test)]
mod flushing {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "videofilefixer-flush-{}-{name}-{}",
            std::process::id(),
            now_ms()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    /// The ordinary case, on whatever disk the tests are running from: the
    /// strong barrier is there and is taken.
    #[test]
    fn a_normal_disk_flushes() {
        let file = scratch("normal").join("film.m4v");
        std::fs::write(&file, b"bytes").unwrap();
        let handle = std::fs::OpenOptions::new().write(true).open(&file).unwrap();
        sync_as_far_as_it_goes(&handle).expect("a local file can be flushed");
    }

    /// The bug this guards: a share that answers "no such thing" must not turn
    /// a finished copy into a failed repair.
    #[test]
    fn a_filesystem_without_a_barrier_is_not_a_failure() {
        for code in [libc::ENOTSUP, libc::EOPNOTSUPP, libc::EINVAL, libc::ENOSYS] {
            let error = std::io::Error::from_raw_os_error(code);
            assert!(
                cannot_flush_at_all(&error),
                "errno {code} means the filesystem has no flush, not that the flush failed"
            );
        }
        assert!(cannot_flush_at_all(&std::io::Error::from(
            std::io::ErrorKind::Unsupported
        )));
    }

    /// And the other half of it: a share that is full, or gone, or refusing,
    /// must still fail loudly rather than be mistaken for one that cannot.
    #[test]
    fn a_real_failure_is_still_a_failure() {
        for code in [libc::EIO, libc::ENOSPC, libc::EACCES, libc::EBADF, libc::ENXIO] {
            let error = std::io::Error::from_raw_os_error(code);
            assert!(
                !cannot_flush_at_all(&error),
                "errno {code} is a flush that failed and must be reported"
            );
        }
    }

    /// `retrying` exists for EINTR alone; everything else comes straight back.
    #[test]
    fn a_signal_is_waited_out_but_an_error_is_not() {
        let mut attempts = 0;
        let answer = retrying(|| {
            attempts += 1;
            if attempts < 3 {
                Err(std::io::Error::from_raw_os_error(libc::EINTR))
            } else {
                Ok(())
            }
        });
        assert!(answer.is_ok());
        assert_eq!(attempts, 3, "it waits the signal out rather than giving up");

        let mut tries = 0;
        let answer = retrying(|| {
            tries += 1;
            Err(std::io::Error::from_raw_os_error(libc::EIO))
        });
        assert_eq!(answer.unwrap_err().raw_os_error(), Some(libc::EIO));
        assert_eq!(tries, 1, "a real error is not retried");
    }

    /// The share that started this: the strongest barrier is refused, the
    /// ordinary one works, and the copy stands.
    #[test]
    fn a_refused_barrier_steps_down_to_the_ordinary_one() {
        let mut ordinary_tried = 0;
        let answer = settle_for_what_there_is(
            || Err(std::io::Error::from_raw_os_error(libc::ENOTSUP)),
            || {
                ordinary_tried += 1;
                Ok(())
            },
        );
        assert!(answer.is_ok(), "the copy must survive a share with no F_FULLFSYNC");
        assert_eq!(ordinary_tried, 1);
    }

    /// A filesystem with neither is still not a reason to throw bytes away.
    #[test]
    fn neither_barrier_is_still_not_a_failure() {
        let answer = settle_for_what_there_is(
            || Err(std::io::Error::from_raw_os_error(libc::ENOTSUP)),
            || Err(std::io::Error::from_raw_os_error(libc::ENOTSUP)),
        );
        assert!(answer.is_ok());
    }

    /// The step down is only ever taken for "no such thing". A share that is
    /// full, or gone, fails here and the repair is discarded, as it must be.
    #[test]
    fn a_flush_that_failed_is_reported_either_way() {
        let mut ordinary_tried = 0;
        let answer = settle_for_what_there_is(
            || Err(std::io::Error::from_raw_os_error(libc::EIO)),
            || {
                ordinary_tried += 1;
                Ok(())
            },
        );
        assert_eq!(answer.unwrap_err().raw_os_error(), Some(libc::EIO));
        assert_eq!(ordinary_tried, 0, "a failure is not retried as a fallback");

        let answer = settle_for_what_there_is(
            || Err(std::io::Error::from_raw_os_error(libc::ENOTSUP)),
            || Err(std::io::Error::from_raw_os_error(libc::ENOSPC)),
        );
        assert_eq!(answer.unwrap_err().raw_os_error(), Some(libc::ENOSPC));
    }

    /// When the strong barrier works, nothing else is asked for.
    #[test]
    fn a_disk_that_can_do_it_is_not_asked_twice() {
        let mut ordinary_tried = 0;
        let answer = settle_for_what_there_is(
            || Ok(()),
            || {
                ordinary_tried += 1;
                Ok(())
            },
        );
        assert!(answer.is_ok());
        assert_eq!(ordinary_tried, 0);
    }

    /// The copy back itself, end to end: every byte arrives and the flush that
    /// follows does not throw it away.
    #[tokio::test]
    async fn a_copy_back_keeps_its_bytes() {
        let folder = scratch("copy");
        let from = folder.join("scratch-copy.m4v");
        let to = folder.join("Alien Earth S1E2.m4v");
        let payload: Vec<u8> = (0..200_000u32).map(|n| (n % 251) as u8).collect();
        std::fs::write(&from, &payload).unwrap();

        host_copy_file(
            from.to_string_lossy().into_owned(),
            to.to_string_lossy().into_owned(),
        )
        .await
        .expect("the copy back must finish");

        assert_eq!(std::fs::read(&to).unwrap(), payload);
    }
}

/// Overwrite the bytes at `offset`, durably, leaving the rest alone.
///
/// This is how an MP4 header is corrected without rewriting a forty-gigabyte
/// file. The flush matters: the caller verifies what it wrote, and an
/// unflushed write would be verified out of the page cache and prove nothing.
#[tauri::command]
pub async fn host_write_range(path: String, offset: u64, bytes: Vec<u8>) -> Result<(), String> {
    use tokio::io::{AsyncSeekExt, AsyncWriteExt};

    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .await
        .map_err(|e| format!("could not open {path} for writing: {e}"))?;
    file.seek(std::io::SeekFrom::Start(offset))
        .await
        .map_err(|e| format!("could not seek {path}: {e}"))?;
    file.write_all(&bytes)
        .await
        .map_err(|e| format!("could not write {path}: {e}"))?;
    flush_to_disk(file, &path).await?;
    Ok(())
}

#[tauri::command]
pub async fn host_mkdirp(path: String) -> Result<(), String> {
    tokio::fs::create_dir_all(&path)
        .await
        .map_err(|e| format!("could not create {path}: {e}"))
}

#[tauri::command]
pub async fn host_rename(from: String, to: String) -> Result<(), String> {
    tokio::fs::rename(&from, &to)
        .await
        .map_err(|e| format!("could not move {from} to {to}: {e}"))
}

/// A real copy, for the one move that cannot be a rename.
///
/// A repair written into a scratch folder is deliberately on the wrong
/// volume, so bringing it back to the library costs every byte. The flush at
/// the end is the point of doing this here rather than shelling out to `cp`:
/// the destination takes the original's name, and a copy still sitting in the
/// page cache is not yet a file that survives a power cut.
///
/// The bytes are streamed rather than handed to `std::fs::copy`, which on
/// macOS is `fcopyfile` with `COPYFILE_ALL` — data *and* permissions, ACLs,
/// extended attributes and flags. A library on a share or on anything that is
/// not APFS refuses most of that, and the copy then fails with "Operation not
/// permitted" having already written every byte. None of that metadata is
/// wanted here anyway: what belongs on the new file is what the library
/// folder gives a new file, not what the scratch disk gave a temporary.
///
/// A failed copy leaves the partial destination behind for the caller to
/// remove — which it does, before it puts the original back.
#[tauri::command]
pub async fn host_copy_file(from: String, to: String) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;

    let mut source = tokio::fs::File::open(&from)
        .await
        .map_err(|e| format!("could not open {from} to copy it: {e}"))?;
    let mut destination = tokio::fs::File::create(&to)
        .await
        .map_err(|e| format!("could not create {to}: {e}"))?;

    tokio::io::copy(&mut source, &mut destination)
        .await
        .map_err(|e| format!("could not copy {from} to {to}: {e}"))?;

    // Two different failures, so two different sentences: this one is a write
    // that did not land, and the one below is a write that landed and could
    // not be made durable. A report that says "flush" for both cannot be read.
    destination
        .flush()
        .await
        .map_err(|e| format!("could not finish writing {to}: {e}"))?;
    flush_to_disk(destination, &to).await?;
    Ok(())
}

#[tauri::command]
pub async fn host_remove(path: String) -> Result<(), String> {
    tokio::fs::remove_file(&path)
        .await
        .map_err(|e| format!("could not remove {path}: {e}"))
}

/// Remove a directory only if it is empty; a folder with anything left stays.
#[tauri::command]
pub async fn host_remove_empty_directory(path: String) -> Result<(), String> {
    tokio::fs::remove_dir(&path)
        .await
        .map_err(|e| format!("could not remove the folder {path}: {e}"))
}

#[tauri::command]
pub async fn host_exists(path: String) -> Result<bool, String> {
    Ok(tokio::fs::metadata(&path).await.is_ok())
}

/// An APFS clone: an instant copy that shares the original's data.
///
/// Only attempted where it is certain to work — both ends on the same APFS
/// volume, which a backup folder beside its file always is. `cp -c` quietly
/// falls back to a full copy when it cannot clone, and a real copy of a
/// multi-gigabyte file is exactly what this exists to avoid.
#[tauri::command]
pub async fn host_clone_file(from: String, to: String) -> Result<bool, String> {
    if std::env::consts::OS != "macos" {
        return Ok(false);
    }

    let same_apfs = match (volume_of(&from).await, volume_of(&to).await) {
        (Some(source), Some(target)) => {
            source.fs_type.as_deref() == Some("apfs") && source.device.is_some() && source.device == target.device
        }
        _ => false,
    };
    if !same_apfs {
        return Ok(false);
    }

    // `--` so a path is a path whatever it begins with.
    let status = Command::new("/bin/cp")
        .args(["-c", "-p", "--", &from, &to])
        .stdin(Stdio::null())
        .status()
        .await
        .map_err(|e| format!("could not clone {from}: {e}"))?;
    Ok(status.success())
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VolumeFacts {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device: Option<u64>,
    /// Raw `df -P` output, parsed on the TypeScript side where the tests are.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub df: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fs_type: Option<String>,
}

async fn volume_of(path: &str) -> Option<VolumeFacts> {
    let directory = Path::new(path)
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from(path));

    #[cfg(unix)]
    let device = tokio::fs::metadata(&directory).await.ok().map(|meta| {
        use std::os::unix::fs::MetadataExt;
        meta.dev()
    });
    // Windows metadata carries no device number. Reporting 0 for every path,
    // as this did, makes every pair of paths compare equal — so a repair
    // writing from C: to D: would have been diagnosed as staying on one
    // volume. `None` is the truthful answer, and leaves `sameVolume`
    // undefined rather than confidently wrong.
    #[cfg(not(unix))]
    let device: Option<u64> = None;

    let df = Command::new("df")
        .args(["-P", "--", &directory.to_string_lossy()])
        .stdin(Stdio::null())
        .output()
        .await
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).into_owned());

    let fs_type = if std::env::consts::OS == "macos" {
        Command::new("/usr/sbin/diskutil")
            .args(["info", "-plist", &directory.to_string_lossy()])
            .stdin(Stdio::null())
            .output()
            .await
            .ok()
            .filter(|out| out.status.success())
            .and_then(|out| {
                let text = String::from_utf8_lossy(&out.stdout).into_owned();
                // The plist is XML; the one key wanted is a string value, so
                // the surrounding structure does not need parsing.
                let at = text.find("<key>FilesystemType</key>")?;
                let rest = &text[at..];
                let start = rest.find("<string>")? + "<string>".len();
                let end = rest[start..].find("</string>")? + start;
                Some(rest[start..end].to_string())
            })
    } else {
        None
    };

    Some(VolumeFacts { device, df, fs_type })
}

/// What a path is sitting on, in the pieces the TypeScript side parses.
#[tauri::command]
pub async fn host_volume(path: String) -> Result<VolumeFacts, String> {
    Ok(volume_of(&path).await.unwrap_or(VolumeFacts {
        device: None,
        df: None,
        fs_type: None,
    }))
}

#[cfg(test)]
mod stderr_tail_tests {
    use super::stderr_tail;

    /// The case this was written for: ffprobe grumbles about a decoder first
    /// and names the real fault afterwards. Reporting the first line called a
    /// discarded 13 GB remux an "AAC decoder warning".
    #[test]
    fn keeps_the_line_after_the_decoder_noise() {
        let stderr = "[aac @ 000001bbc3e450c0] skip_data_stream_element: Input buffer exhausted before END element found\n\
                      Z:\\Movies\\film.m4v: Invalid data found when processing input\n";
        let tail = stderr_tail(stderr);
        assert!(tail.contains("Invalid data found when processing input"));
        assert!(tail.contains("skip_data_stream_element"));
    }

    #[test]
    fn says_so_when_nothing_was_printed() {
        assert_eq!(stderr_tail(""), "no output");
        assert_eq!(stderr_tail("\n  \n\t\n"), "no output");
    }

    #[test]
    fn drops_blank_lines_but_keeps_order() {
        assert_eq!(stderr_tail("first\n\nsecond\n"), "first\nsecond");
    }

    #[test]
    fn keeps_the_end_when_there_is_more_than_fits() {
        let many: String = (0..100).map(|n| format!("line {n}\n")).collect();
        let tail = stderr_tail(&many);
        assert!(tail.contains("line 99"), "the conclusion must survive");
        assert!(!tail.contains("line 0\n"), "the opening is what gets dropped");
        assert!(tail.starts_with("... 60 earlier line(s) omitted"));
        assert_eq!(tail.lines().count(), 41);
    }

    /// stderr carries file names, and cutting one mid-character would panic.
    #[test]
    fn cuts_on_character_boundaries() {
        let wide: String = std::iter::repeat("Train Dreams — é日本\n").take(400).collect();
        let tail = stderr_tail(&wide);
        assert!(tail.chars().count() <= 8000 + "... truncated\n".chars().count());
    }
}
