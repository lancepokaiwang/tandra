//! Shows web pages of a project in a frame. The frame is a sandbox without an
//! origin, and Tauri refuses requests from there. On Windows its scripts also run
//! in frames, but their messages do not arrive. On macOS and Linux messages may
//! arrive, but without the key of those scripts: never add a script for all
//! frames that knows it.

use percent_encoding::percent_decode_str;
use serde::Serialize;
use tandra_workspace::{Pages, Part, TOP};
use tauri::http::{Request, Response, StatusCode, Uri, header};
use tauri::utils::mime_type::MimeType;
use tauri::{AppHandle, Manager, State, UriSchemeContext, UriSchemeResponder, Url, Wry};

use crate::commands::{App, Result};

pub const SCHEME: &str = "tandra-page";

#[derive(Serialize)]
pub struct Shown {
    url: String,
    version: u32,
}

/// Each page has a host of its own, so that a path which starts with `/` still
/// says which page it is for.
#[tauri::command(async)]
pub fn page_open(
    app: State<App>,
    pages: State<Pages>,
    project_id: i64,
    path: String,
) -> Result<Shown> {
    let (key, version) = pages.open(&app.root(project_id)?, &path)?;
    Ok(Shown { url: address(&key, &path), version })
}

fn address(key: &str, path: &str) -> String {
    // WebView2 knows no schemes of its own.
    let start = if cfg!(windows) { format!("http://{SCHEME}.") } else { format!("{SCHEME}://") };
    let mut url = Url::parse(&format!("{start}{key}.localhost{TOP}")).expect("an address");
    if let Ok(mut parts) = url.path_segments_mut() {
        parts.pop_if_empty().extend(path.split('/'));
    }
    url.into()
}

/// The key of the page, and the path that it asks for.
fn asked(uri: &Uri) -> Option<(String, String)> {
    let host = uri.host()?;
    let key = host.strip_prefix(&format!("{SCHEME}.")).unwrap_or(host);
    let key = key.strip_suffix(".localhost")?.to_owned();
    Some((key, percent_decode_str(uri.path()).decode_utf8().ok()?.into_owned()))
}

pub fn answer(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let handle: AppHandle = context.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let part = asked(request.uri())
            .and_then(|(key, path)| handle.state::<Pages>().load(&key, &path).ok());
        responder.respond(response(part));
    });
}

fn response(part: Option<Part>) -> Response<Vec<u8>> {
    let answer = Response::builder()
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        // Other places must not learn the names of the files.
        .header(header::REFERRER_POLICY, "no-referrer");
    let Some(part) = part else {
        let missing = answer.status(StatusCode::NOT_FOUND).body(Vec::new());
        return missing.expect("a valid answer");
    };
    // Tauri does not know the short ending.
    let name = part.name.strip_suffix(".htm").map(|name| format!("{name}.html"));
    let name = name.as_ref().unwrap_or(&part.name);
    let mut kind = MimeType::parse_with_fallback(&part.data, name, MimeType::OctetStream);
    if kind == "text/html" && part.utf8 {
        kind += "; charset=utf-8";
    }
    let answer = answer.header(header::CONTENT_TYPE, kind);
    let answer = if part.readable {
        answer.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
    } else {
        answer
    };
    answer.body(part.data).expect("a valid answer")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_leads_back_to_its_page() {
        let path = "my site/100%/a#b?.html";
        let uri: Uri = address("3f", path).parse().unwrap();
        assert_eq!(asked(&uri), Some(("3f".into(), format!("/~/{path}"))));
        // On Windows, Tauri gives the scheme back its own form.
        let uri: Uri = "tandra-page://12.localhost/a/%E4%B8%AD.js?v=1".parse().unwrap();
        assert_eq!(asked(&uri), Some(("12".into(), "/a/中.js".into())));
        assert_eq!(asked(&"http://tauri/a".parse().unwrap()), None);
    }

    #[test]
    fn answers_say_what_they_are() {
        let part = |name: &str, readable| Part {
            name: name.into(),
            data: b"x".to_vec(),
            readable,
            utf8: true,
        };
        let of = |answer: &Response<Vec<u8>>, name| {
            answer.headers().get(name).map(|value| value.to_str().unwrap().to_owned())
        };
        for (name, kind) in [
            ("a.html", "text/html; charset=utf-8"),
            ("a.htm", "text/html; charset=utf-8"),
            ("a.css", "text/css"),
            ("a.mjs", "text/javascript"),
            ("a.svg", "image/svg+xml"),
        ] {
            assert_eq!(of(&response(Some(part(name, true))), "content-type").unwrap(), kind);
        }
        let origin = "access-control-allow-origin";
        assert_eq!(of(&response(Some(part("a.js", true))), origin).unwrap(), "*");
        assert_eq!(of(&response(Some(part("a.json", false))), origin), None);
        assert_eq!(response(None).status(), 404);
    }
}
