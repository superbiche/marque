/**
 * Helpers for the file paths that the backend sends. They are spelled the way
 * the operating system spells them: on Windows `C:\dir\file.md`,
 * `\\server\share\file.md`, or the `\\?\C:\…` form that canonicalization
 * returns. A backslash is an ordinary character in a POSIX file name, so it
 * separates segments in Windows paths only.
 */

/** `\\?\UNC\server\share`, `\\?\C:`, `\\server\share` or `C:`. */
const WINDOWS_ROOT =
  /^(?:[\\/]{2}\?[\\/]UNC[\\/][^\\/]+[\\/][^\\/]+|[\\/]{2}\?[\\/][a-z]:|[\\/]{2}[^\\/?]+[\\/][^\\/]+|[a-z]:)/i;

export function isWindowsPath(path: string): boolean {
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
}

function lastSeparator(path: string): number {
  const slash = path.lastIndexOf("/");
  return isWindowsPath(path) ? Math.max(slash, path.lastIndexOf("\\")) : slash;
}

/** The last segment of a path: the file's name. */
export function basename(path: string): string {
  return path.slice(lastSeparator(path) + 1);
}

export function dirname(path: string): string {
  const slash = lastSeparator(path);
  if (slash < 0) return ".";
  if (slash === 0) return "/";
  return path.slice(0, slash);
}

/**
 * Whether `path` is `directory` or lies below it. Both as the backend spells
 * them, but Windows names a file in any case (`C:\Docs` is `c:\docs`).
 */
export function isWithin(path: string, directory: string): boolean {
  const windows = isWindowsPath(directory);
  const fold = (value: string) => (windows ? value.toLowerCase() : value);
  if (fold(path) === fold(directory)) return true;
  const separator = windows ? "\\" : "/";
  const prefix = directory.endsWith(separator) ? directory : directory + separator;
  return fold(path).startsWith(fold(prefix));
}

/** Normalize a POSIX path without using Node APIs in the webview bundle. */
export function normalizePosixPath(path: string): string {
  const absolute = path.startsWith("/");
  const segments: string[] = [];

  for (const segment of path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") {
        segments.pop();
      } else if (!absolute) {
        segments.push(segment);
      }
      continue;
    }
    segments.push(segment);
  }

  const normalized = segments.join("/");
  if (absolute) return normalized ? `/${normalized}` : "/";
  return normalized || ".";
}

function windowsRoot(path: string): string {
  return WINDOWS_ROOT.exec(path)?.[0] ?? "";
}

/** `..` stops at the drive or share. */
function normalizeWindowsPath(path: string): string {
  const root = windowsRoot(path);
  const segments: string[] = [];
  for (const segment of path.slice(root.length).split(/[\\/]/)) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `${root.replace(/\//g, "\\")}\\${segments.join("\\")}`;
}

/**
 * The path that a reference written in a document points at. In a document on
 * Windows the result is spelled with `\`, like the paths the backend sends, so
 * that both name the same tab.
 *
 * Returns `null` for a relative reference without a document, and, on Windows,
 * for a reference that names a server (`\\host\share`): following it would
 * send the user's Windows credentials to that host.
 */
export function resolveReference(reference: string, documentPath?: string): string | null {
  if (documentPath === undefined || !isWindowsPath(documentPath)) {
    if (reference.startsWith("/")) return normalizePosixPath(reference);
    if (documentPath === undefined) return null;
    const directory = dirname(documentPath);
    return normalizePosixPath(reference ? `${directory}/${reference}` : directory);
  }

  const target = reference.replace(/\\/g, "/");
  if (target.startsWith("//")) return null;
  // `C:/…`, or `/C:/…` as in a file URL.
  const drive = /^\/?([a-z]:\/.*)$/i.exec(target);
  if (drive) return normalizeWindowsPath(drive[1]);
  // `C:name` is relative to a working directory that a document does not have.
  if (/^[a-z]:/i.test(target)) return null;
  if (target.startsWith("/")) return normalizeWindowsPath(windowsRoot(documentPath) + target);
  return normalizeWindowsPath(`${dirname(documentPath)}/${target}`);
}
