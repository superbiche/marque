import { isWindowsPath, resolveReference } from "./paths";

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const FILE_URL = /^file:\/\/(?:localhost)?(?=\/)/i;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Drop a `?query` or `#fragment` suffix from a relative or absolute file reference. */
function stripSuffix(value: string): string {
  const cut = value.search(/[?#]/);
  return cut < 0 ? value : value.slice(0, cut);
}

/**
 * Resolve an image `src` found in a document to an absolute filesystem path.
 *
 * Returns the normalized absolute path for `file://` URLs, absolute paths
 * and document-relative paths (resolved against the directory of
 * `documentPath`). Returns `null` for anything the filesystem cannot serve:
 * remote URLs, `data:`/`blob:` URIs, other schemes, empty values, relative
 * paths when the document location is unknown, and on Windows references to
 * a server share.
 */
export function resolveLocalImagePath(src: string, documentPath?: string): string | null {
  const trimmed = src.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return null;
  const windows = documentPath !== undefined && isWindowsPath(documentPath);

  let pathPart: string;
  if (FILE_URL.test(trimmed)) {
    pathPart = decode(stripSuffix(trimmed.replace(FILE_URL, "")));
  } else if (SCHEME.test(trimmed) && !(windows && /^[a-z]:/i.test(trimmed))) {
    // In a document on Windows, `C:` is a drive, not a URL scheme.
    return null;
  } else {
    pathPart = decode(stripSuffix(trimmed));
  }
  if (!pathPart) return null;

  if (!pathPart.startsWith("/") && !windows && !documentPath?.startsWith("/")) return null;
  return resolveReference(pathPart, documentPath);
}
