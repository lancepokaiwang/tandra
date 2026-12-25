use std::path::{Path, PathBuf};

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

/// A project's folder as the user named it, and where it really is if a link
/// leads there. Tools record either of them.
pub struct Project(Vec<PathBuf>);

impl Project {
    pub fn new(path: &Path) -> Self {
        let mut folders = vec![path.to_owned()];
        if let Ok(real) = path.canonicalize()
            && plain(&real.to_string_lossy()) != plain(&path.to_string_lossy())
        {
            folders.push(real);
        }
        Self(folders)
    }

    /// Whether `path` is the project's folder or inside it.
    pub fn holds(&self, path: &str) -> bool {
        self.0.iter().any(|folder| inside(folder, path))
    }

    /// Each folder in its plain form.
    pub fn folders(&self) -> impl Iterator<Item = String> {
        self.0.iter().map(|folder| plain(&folder.to_string_lossy()))
    }
}

fn inside(project: &Path, path: &str) -> bool {
    let (project, path) = (plain(&project.to_string_lossy()), plain(path));
    match path.strip_prefix(&project) {
        Some(rest) => rest.is_empty() || rest.starts_with(['/', '\\']),
        None => false,
    }
}

/// Finds the project that a folder belongs to.
pub struct Owners(Vec<(i64, Project)>);

impl Owners {
    pub fn new(projects: &[(i64, PathBuf)]) -> Self {
        let mut projects: Vec<_> = projects.iter().collect();
        // Of a project inside another one, the inner one counts.
        projects.sort_by_key(|(_, path)| std::cmp::Reverse(path.as_os_str().len()));
        Self(projects.into_iter().map(|(id, path)| (*id, Project::new(path))).collect())
    }

    pub fn of(&self, folder: &str) -> Option<i64> {
        self.0.iter().find(|(_, project)| project.holds(folder)).map(|(id, _)| *id)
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
    if drive {
        return Some(path[1..].to_owned());
    }
    // "server/share", a network folder
    Some(if cfg!(windows) && !path.starts_with('/') { format!("//{path}") } else { path })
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
        {
            assert_eq!(from_uri("file:///C%3A/demo").as_deref(), Some("C:/demo"));
            assert_eq!(from_uri("file://server/share").as_deref(), Some("//server/share"));
        }
    }
}
