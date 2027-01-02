use std::fs;
use std::path::Path;

use tandra_workspace::{Error, find_icon, forget_icon, keep_drawing, keep_icon, own_icon};

fn put(root: &Path, rel: &str, content: &[u8]) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

#[test]
fn finds_the_icon_at_the_usual_places() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert_eq!(find_icon(root), None);
    put(root, "docs/screenshot.png", b"no");
    put(root, "node_modules/x/logo.png", b"no");
    assert_eq!(find_icon(root), None);
    put(root, "apps/web/public/favicon.ico", b"a");
    assert_eq!(find_icon(root).unwrap(), "data:image/x-icon;base64,YQ==");
    // One of the whole project says more than one of a part.
    put(root, "public/favicon.ico", b"b");
    put(root, "public/Logo.svg", b"c");
    assert_eq!(find_icon(root).unwrap(), "data:image/svg+xml;base64,Yw==");
    put(root, "icon.png", b"d");
    assert_eq!(find_icon(root).unwrap(), "data:image/png;base64,ZA==");
}

#[test]
fn an_icon_that_is_empty_or_too_large_is_left_out() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), "icon.png", b"");
    put(dir.path(), "logo.png", &vec![0; 600 * 1024]);
    assert_eq!(find_icon(dir.path()), None);
    put(dir.path(), "favicon.png", b"a");
    assert!(find_icon(dir.path()).is_some());
}

#[test]
fn a_link_does_not_lead_out_of_the_project() {
    let (inside, outside) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    put(outside.path(), "logo.png", b"secret");
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.path(), inside.path().join("assets")).unwrap();
    #[cfg(windows)]
    assert!(
        std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([&inside.path().join("assets"), outside.path()])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(find_icon(inside.path()), None);
}

#[test]
fn an_own_icon_is_a_copy_that_can_be_replaced_and_forgotten() {
    let (data, pictures) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let folder = data.path().join("icons");
    put(pictures.path(), "a.png", b"a");
    put(pictures.path(), "b.JPG", b"b");
    put(pictures.path(), "c.txt", b"c");
    assert_eq!(own_icon(&folder, 1), None);
    keep_icon(&folder, 1, &pictures.path().join("a.png")).unwrap();
    keep_icon(&folder, 11, &pictures.path().join("a.png")).unwrap();
    fs::remove_file(pictures.path().join("a.png")).unwrap();
    assert_eq!(own_icon(&folder, 1).unwrap(), "data:image/png;base64,YQ==");
    // A failure leaves the old one.
    assert!(keep_icon(&folder, 1, &pictures.path().join("c.txt")).is_err());
    assert!(keep_icon(&folder, 1, &pictures.path().join("gone.png")).is_err());
    assert!(own_icon(&folder, 1).is_some());
    keep_icon(&folder, 1, &pictures.path().join("b.JPG")).unwrap();
    assert_eq!(own_icon(&folder, 1).unwrap(), "data:image/jpeg;base64,Yg==");
    forget_icon(&folder, 1).unwrap();
    forget_icon(&folder, 1).unwrap();
    assert_eq!(own_icon(&folder, 1), None);
    assert!(own_icon(&folder, 11).is_some());
}

#[test]
fn a_drawing_takes_the_place_of_the_earlier_icon() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("icons");
    let picture = dir.path().join("a.png");
    fs::write(&picture, "png").unwrap();
    keep_icon(&folder, 7, &picture).unwrap();
    assert!(keep_drawing(&folder, 7, "<html>").is_err());
    assert!(own_icon(&folder, 7).unwrap().starts_with("data:image/png"));
    keep_drawing(&folder, 7, "<svg></svg>").unwrap();
    assert!(own_icon(&folder, 7).unwrap().starts_with("data:image/svg+xml"));
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
}

#[test]
fn a_drawing_that_does_more_than_draw_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("icons");
    let refused = [
        "<script>alert(1)</script>",
        "<SVG:Script href='a.js'/>",
        "<foreignObject><p>a</p></foreignObject>",
        "<path onload='a()'/>",
        "<g ONCLICK=\"a()\"></g>",
        "<a href='javascript:a()'><path/></a>",
        "<a xlink:href=' java&#115;cript:a()'><path/></a>",
        "<a href='java\n script&#58;a()'><path/></a>",
        "<animate attributeName='href' to='javascript:a()'/>",
        "<image href='https://example.com/a.png'/>",
        "<image xlink:href='//example.com/a.png'/>",
        "<use href='other.svg#a'/>",
        "<feImage href='file:///a.png'/>",
        "<use href='&secret;'/>",
        "<path fill='&secret;'/>",
        "<link xmlns='http://www.w3.org/1999/xhtml' href='https://example.com/a.css'/>",
        "<img xmlns='http://www.w3.org/1999/xhtml' src='https://example.com/a.png'/>",
        "<object xmlns='http://www.w3.org/1999/xhtml' data='https://example.com/a'/>",
        "<h:video xmlns:h=' http://www.w3.org/1999/xhtml' poster='https://example.com/a.png'/>",
        "<iframe xmlns='http://www.w3.org/1999/xhtml' srcdoc='a'/>",
        "<g xml:base='https://example.com/'/>",
        "<set attributeName='href' to='https://example.com/a.png'/>",
        "<animate attributeName=' xlink:href' values='#a;b.svg#c'/>",
        "<handler type='text/ecmascript'>a()</handler>",
        "<?xml-stylesheet href='https://example.com/a.css'?>",
        "<style>@import 'https://example.com/a.css';</style>",
        "<style>@IMP<!-- a -->ORT 'a.css';</style>",
        "<style>.a { fill: url(#b); mask: URL( \"https://example.com/a.svg#b\") }</style>",
        "<style><![CDATA[.a { background: url(a.png) }]]></style>",
        "<style>.a { background: image-set('a.png' 1x) }</style>",
        "<style>.a { background: u\\72l(a.png) }</style>",
        "<style>&#64;import 'a.css';</style>",
        "<style>&secret;</style>",
        "<style>@imp<g>a</g>ort 'a.css';</style>",
        "<path fill='url(a.svg#b)'/>",
        "<path style='fill: url(&quot;//example.com/a.svg#b&quot;)'/>",
        "<path style='mask: u\\72l(a.svg#b)'/>",
        "<set attributeName='fill' to='url(a.svg#b)'/>",
        // Nobody can say what is in a broken one.
        "<path",
        "<g></path>",
    ];
    for part in refused {
        let svg = format!("<svg xmlns='http://www.w3.org/2000/svg'>{part}</svg>");
        assert!(matches!(keep_drawing(&folder, 1, &svg), Err(Error::Icon)), "{part}");
        let file = dir.path().join("a.svg");
        fs::write(&file, &svg).unwrap();
        assert!(matches!(keep_icon(&folder, 1, &file), Err(Error::Icon)), "{part}");
    }
    let hidden = "<!DOCTYPE svg [<!ENTITY a '<script>a()</script>'>]><svg>&a;</svg>";
    let file = dir.path().join("a.svg");
    fs::write(&file, hidden).unwrap();
    assert!(keep_icon(&folder, 1, &file).is_err());
    let page = "<!DOCTYPE svg [<!ENTITY h 'http://www.w3.org/1999/xhtml'>]>\
                <svg><meta xmlns='&h;' http-equiv='refresh' content='0;url=a'/></svg>";
    fs::write(&file, page).unwrap();
    assert!(keep_icon(&folder, 1, &file).is_err());
    // Browsers add what stands there to the tags.
    let added = "<!DOCTYPE svg [<!ATTLIST svg onload CDATA 'a()'>]><svg></svg>";
    fs::write(&file, added).unwrap();
    assert!(keep_icon(&folder, 1, &file).is_err());
    assert_eq!(own_icon(&folder, 1), None);
}

#[test]
fn a_usual_drawing_is_kept_as_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("icons");
    let svg = r##"<?xml version="1.0" encoding="UTF-8"?>
<!-- Made by <script> in a tool -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
  <!ENTITY ns_svg "http://www.w3.org/2000/svg">
]>
<svg xmlns="&ns_svg;" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 9 9">
  <title>One & only</title>
  <style><![CDATA[ .a > .b { fill: url(#g) } ]]></style>
  <style>.a &gt; .c { fill: url( '#g' ); src: url("data:font/woff2;base64,YQ==") }</style>
  <metadata xmlns:cc="http://creativecommons.org/ns#" cc:from="C:\pictures\a.svg"/>
  <path fill="url(#g)" style="mask: url(&quot;#m&quot;)"/>
  <defs><linearGradient id="g" gradientUnits="userSpaceOnUse"/><path id="p" d="M0 0"/></defs>
  <use xlink:href="#p"/><image href="data:image/png;base64,YQ=="/>
  <a href="https://example.com"><text class="only">A</text></a>
</svg>
"##
    .replace("One & only", "One &amp; only");
    let file = dir.path().join("a.svg");
    fs::write(&file, format!("\u{feff}{svg}")).unwrap();
    keep_icon(&folder, 1, &file).unwrap();
    assert!(own_icon(&folder, 1).is_some());
    assert_eq!(fs::read(folder.join("1.svg")).unwrap(), fs::read(&file).unwrap());
}
