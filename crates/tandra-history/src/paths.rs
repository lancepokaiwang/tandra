use std::path::Path;

/// A form in which two spellings of the same folder are equal.
fn plain(path: &str) -> String {
    if !cfg!(windows) {
        return path.trim_end_matches('/').to_owned();
    }
    let path = path.replace('/', "\\").to_lowercase();
    let path = match path.strip_prefix(r"\\?\") {
        Some(rest) => {
            rest.strip_prefix(r"unc\").map_or(rest.to_owned(), |rest| format!(r"\\{rest}"))
        }
        None => path,
    };
    path.trim_end_matches('\\').to_owned()
}

/// Whether `path` is the project's folder or inside it.
pub fn inside(project: &Path, path: &str) -> bool {
    let (project, path) = (plain(&project.to_string_lossy()), plain(path));
    match path.strip_prefix(&project) {
        Some(rest) => rest.is_empty() || rest.starts_with(['/', '\\']),
        None => false,
    }
}

/// The path in a `file://` address, whose characters may be percent-encoded.
pub fn from_uri(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("file://")?.as_bytes();
    let mut bytes = Vec::with_capacity(rest.len());
    let mut i = 0;
    while i < rest.len() {
        let code = (rest[i] == b'%')
            .then(|| std::str::from_utf8(rest.get(i + 1..i + 3)?).ok())
            .flatten()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        bytes.push(code.unwrap_or(rest[i]));
        i += if code.is_some() { 3 } else { 1 };
    }
    let path = String::from_utf8(bytes).ok()?;
    // "/C:/folder"
    let drive = cfg!(windows) && path.as_bytes().get(2) == Some(&b':');
    Some(if drive { path[1..].to_owned() } else { path })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_with_a_longer_name_is_not_inside() {
        assert!(inside(Path::new("/a/web"), "/a/web"));
        assert!(inside(Path::new("/a/web/"), "/a/web/src"));
        assert!(!inside(Path::new("/a/web"), "/a/web-old"));
        assert!(!inside(Path::new("/a/web"), "/a"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_spellings_are_equal() {
        for path in [r"c:\demo\Web", r"\\?\C:\Demo\web", "C:/demo/web/"] {
            assert!(inside(Path::new(r"C:\demo\web"), path), "{path}");
        }
        assert!(inside(Path::new(r"\\server\share"), r"\\?\UNC\server\share\a"));
    }

    #[test]
    fn addresses_are_decoded() {
        assert_eq!(from_uri("file:///a%20b/%E7%AD%86").as_deref(), Some("/a b/筆"));
        assert_eq!(from_uri("file:///a%2").as_deref(), Some("/a%2"));
        assert_eq!(from_uri("https://example.com"), None);
        #[cfg(windows)]
        assert_eq!(from_uri("file:///C%3A/demo").as_deref(), Some("C:/demo"));
    }
}
