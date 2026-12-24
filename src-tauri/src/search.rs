use crate::folder::IndexedFile;
use crate::paths;
use nucleo::pattern::{CaseMatching, Normalization, Pattern};
use nucleo::{Config, Matcher};
use serde::Serialize;
use std::sync::Arc;

#[derive(Debug, Clone, Serialize)]
pub struct SearchResult {
    #[serde(flatten)]
    pub file: IndexedFile,
    pub score: u32,
}

/// Fuzzy-match the query against `vault_name/relative_path` for every file.
/// Returns up to `limit` results sorted by descending score.
/// An empty query returns the first `limit` files in their original order with score 0.
pub fn search(
    files: &[Arc<Vec<IndexedFile>>],
    query: &str,
    limit: usize,
) -> Vec<SearchResult> {
    if query.is_empty() {
        return files
            .iter()
            .flat_map(|slice| slice.iter())
            .take(limit)
            .cloned()
            .map(|f| SearchResult { file: f, score: 0 })
            .collect();
    }

    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);

    let mut scored: Vec<SearchResult> = files
        .iter()
        .flat_map(|slice| slice.iter())
        .filter_map(|f| {
            let haystack = format!("{}/{}", f.folder_name, f.relative_path);
            let mut score = score_of(&haystack, &pattern, &mut matcher);
            // Windows spells nested files with `\`; a query typed with `/`
            // finds them too. Elsewhere `\` is part of a file's name.
            if paths::is_windows(&f.absolute_path) && f.relative_path.contains('\\') {
                score = score.max(score_of(&haystack.replace('\\', "/"), &pattern, &mut matcher));
            }
            score.map(|score| SearchResult {
                file: f.clone(),
                score,
            })
        })
        .collect();

    scored.sort_by_key(|r| std::cmp::Reverse(r.score));
    scored.truncate(limit);
    scored
}

fn score_of(haystack: &str, pattern: &Pattern, matcher: &mut Matcher) -> Option<u32> {
    let mut buf = Vec::new();
    pattern.score(nucleo::Utf32Str::new(haystack, &mut buf), matcher)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slices(files: Vec<IndexedFile>) -> Vec<Arc<Vec<IndexedFile>>> {
        vec![Arc::new(files)]
    }

    fn file(folder: &str, rel: &str) -> IndexedFile {
        IndexedFile {
            folder_id: "f".into(),
            folder_name: folder.into(),
            absolute_path: format!("/root/{rel}"),
            relative_path: rel.into(),
        }
    }

    #[test]
    fn empty_query_returns_all_up_to_limit() {
        let files = vec![file("v", "a.md"), file("v", "b.md"), file("v", "c.md")];
        let r = search(&slices(files), "", 2);
        assert_eq!(r.len(), 2);
    }

    #[test]
    fn matches_substring_in_path() {
        let files = vec![
            file("vault", "docs/intro.md"),
            file("vault", "notes/scratch.md"),
            file("vault", "docs/guide/setup.md"),
        ];
        let r = search(&slices(files), "intro", 10);
        assert!(!r.is_empty());
        assert!(r[0].file.relative_path.contains("intro"));
    }

    #[test]
    fn ranks_better_matches_higher() {
        let files = vec![
            file("vault", "release-2026.md"),
            file("vault", "release-notes.md"),
            file("vault", "unrelated.md"),
        ];
        let r = search(&slices(files), "rel", 10);
        assert!(r.len() >= 2);
        assert!(r.iter().all(|x| x.file.relative_path.contains("rel")));
    }

    #[test]
    fn no_matches_returns_empty() {
        let files = vec![file("v", "alpha.md")];
        let r = search(&slices(files), "zzzzzz_no_match", 10);
        assert!(r.is_empty());
    }

    #[test]
    fn a_slash_query_finds_nested_files_of_a_windows_folder() {
        let windows = IndexedFile {
            absolute_path: r"C:\vault\docs\guide\setup.md".into(),
            ..file("vault", r"docs\guide\setup.md")
        };
        let files = slices(vec![windows]);
        for query in ["docs/guide", "guide/setup", r"docs\guide", "vault/docs/setup"] {
            assert_eq!(search(&files, query, 10).len(), 1, "{query}");
        }
        assert!(search(&files, "setup/docs", 10).is_empty());
    }

    #[test]
    fn a_backslash_in_a_posix_file_name_is_not_a_separator() {
        let files = slices(vec![file("v", r"a\b.md")]);
        assert!(search(&files, "a/b", 10).is_empty());
    }

    #[test]
    fn respects_limit() {
        let files: Vec<_> = (0..50).map(|i| file("v", &format!("file{i}.md"))).collect();
        let r = search(&slices(files), "file", 10);
        assert!(r.len() <= 10);
    }
}
