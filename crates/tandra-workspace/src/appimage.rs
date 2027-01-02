//! An AppImage points PATH, `LD_LIBRARY_PATH`, `PYTHONHOME` and others into
//! itself. Programs of the system must not see that: they would load the wrong
//! libraries, and Python would not start at all.

/// Tells `set` what to change for a program outside: a new value, or `None` to
/// remove the variable.
#[cfg(target_os = "linux")]
pub(crate) fn leave(mut set: impl FnMut(&str, Option<&str>)) {
    let Ok(inside) = std::env::var("APPDIR") else { return };
    let vars = std::env::vars_os()
        .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)));
    for (name, value) in without(&inside, vars) {
        set(&name, value.as_deref());
    }
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn leave(_set: impl FnMut(&str, Option<&str>)) {}

/// For a program that is not a part of Tandra.
pub fn leave_std(command: &mut std::process::Command) {
    leave(|name, value| {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    });
}

/// The variables that have an entry inside the folder `inside`, without it.
#[cfg(any(test, target_os = "linux"))]
fn without(
    inside: &str,
    vars: impl IntoIterator<Item = (String, String)>,
) -> Vec<(String, Option<String>)> {
    let is_inside = |entry: &&str| std::path::Path::new(entry).starts_with(inside);
    vars.into_iter()
        .filter(|(_, value)| value.split(':').any(|entry| is_inside(&entry)))
        .map(|(name, value)| {
            let rest: Vec<_> =
                value.split(':').filter(|entry| !entry.is_empty() && !is_inside(entry)).collect();
            (name, (!rest.is_empty()).then(|| rest.join(":")))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_appimage_out_of_the_variables() {
        let vars = [
            ("PATH", "/tmp/.mount_T/usr/bin/:/tmp/.mount_T/bin/:/usr/bin:/bin"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_T/usr/lib/:/tmp/.mount_T/lib/:"),
            ("PYTHONHOME", "/tmp/.mount_T/usr/"),
            ("HOME", "/home/me"),
            ("NEAR", "/tmp/.mount_T2/usr"),
            ("EMPTY", ""),
        ];
        let vars = vars.map(|(name, value)| (name.to_owned(), value.to_owned()));
        assert_eq!(
            without("/tmp/.mount_T", vars),
            [
                ("PATH".to_owned(), Some("/usr/bin:/bin".to_owned())),
                ("LD_LIBRARY_PATH".to_owned(), None),
                ("PYTHONHOME".to_owned(), None),
            ]
        );
    }
}
