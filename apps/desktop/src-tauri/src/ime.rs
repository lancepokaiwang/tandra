//! Which input method the user types with. The web page cannot know this.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InputMethod {
    Chinese,
    Japanese,
    Korean,
    /// Latin letters, also from an input method that is set to them.
    Latin,
}

/// From the language of the keyboard and the state of its input method.
#[cfg_attr(not(windows), allow(dead_code))]
fn method(language: u16, open: bool, native: bool) -> InputMethod {
    // The lower ten bits are the language, the others the region.
    match language & 0x3ff {
        0x04 if open && native => InputMethod::Chinese,
        0x11 if open && native => InputMethod::Japanese,
        0x12 if open && native => InputMethod::Korean,
        _ => InputMethod::Latin,
    }
}

/// `None` where the system does not tell.
#[cfg(windows)]
pub fn input_method() -> Option<InputMethod> {
    use windows_sys::Win32::UI::Input::Ime::{IME_CMODE_NATIVE, ImmGetDefaultIMEWnd};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GUITHREADINFO, GetGUIThreadInfo, GetWindowThreadProcessId, SMTO_ABORTIFHUNG,
        SendMessageTimeoutW, WM_IME_CONTROL,
    };
    // From imm.h. The crate does not have them.
    const IMC_GETCONVERSIONMODE: u32 = 0x0001;
    const IMC_GETOPENSTATUS: u32 = 0x0005;
    /// The window asks several times a second.
    const PATIENCE_MS: u32 = 50;

    // SAFETY: Every pointer is to a local that lives until the call returns,
    // and a window that is gone only makes the calls fail.
    unsafe {
        // The page belongs to another process, so this asks for whatever has
        // the focus and not for a window of our own.
        let mut info: GUITHREADINFO = std::mem::zeroed();
        info.cbSize = size_of::<GUITHREADINFO>() as u32;
        if GetGUIThreadInfo(0, &mut info) == 0 || info.hwndFocus.is_null() {
            return None;
        }
        let thread = GetWindowThreadProcessId(info.hwndFocus, std::ptr::null_mut());
        let language = GetKeyboardLayout(thread) as usize as u16;
        let ime = ImmGetDefaultIMEWnd(info.hwndFocus);
        let ask = |what: u32| {
            let mut answer = 0;
            let sent = !ime.is_null()
                && SendMessageTimeoutW(
                    ime,
                    WM_IME_CONTROL,
                    what as usize,
                    0,
                    SMTO_ABORTIFHUNG,
                    PATIENCE_MS,
                    &mut answer,
                ) != 0;
            if sent { answer as u32 } else { 0 }
        };
        let native = ask(IMC_GETCONVERSIONMODE) & IME_CMODE_NATIVE != 0;
        Some(method(language, ask(IMC_GETOPENSTATUS) != 0, native))
    }
}

#[cfg(not(windows))]
pub fn input_method() -> Option<InputMethod> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_input_method_that_is_off_types_latin() {
        assert_eq!(method(0x0404, true, true), InputMethod::Chinese);
        assert_eq!(method(0x0404, true, false), InputMethod::Latin);
        assert_eq!(method(0x0411, false, true), InputMethod::Latin);
        assert_eq!(method(0x0409, true, true), InputMethod::Latin);
    }
}
