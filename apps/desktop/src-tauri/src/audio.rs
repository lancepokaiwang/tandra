//! Where the sounds of Windows come out.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AudioOutput {
    /// Stays the same for the same device.
    pub id: String,
    pub name: String,
    /// What the driver says, which can be wrong.
    pub headphones: bool,
}

#[cfg(not(windows))]
pub fn output() -> Result<Option<AudioOutput>, String> {
    Ok(None)
}

/// The device that Windows uses for new sounds, or `None` without one.
#[cfg(windows)]
pub fn output() -> Result<Option<AudioOutput>, String> {
    use windows::Win32::Foundation::ERROR_NOT_FOUND;
    use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};

    /// Ends COM on this thread when everything that uses it is gone.
    struct Com;
    impl Drop for Com {
        fn drop(&mut self) {
            // SAFETY: Only made after `CoInitializeEx` has succeeded on this thread.
            unsafe { CoUninitialize() }
        }
    }

    // SAFETY: Plain call. An error means that the thread already uses COM in
    // another way, which is good enough, but must not be ended here.
    let _com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok().then_some(Com);
    match ask() {
        Ok(output) => Ok(Some(output)),
        Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(windows)]
fn ask() -> windows::core::Result<AudioOutput> {
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Media::Audio::{
        Headphones, Headset, IMMDeviceEnumerator, MMDeviceEnumerator, PKEY_AudioEndpoint_FormFactor,
        eConsole, eRender,
    };
    use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance, CoTaskMemFree, STGM_READ};

    // SAFETY: COM is ready on this thread. The id is freed once, after it was copied.
    unsafe {
        let all: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = all.GetDefaultAudioEndpoint(eRender, eConsole)?;
        let raw = device.GetId()?;
        let id = String::from_utf16_lossy(raw.as_wide());
        CoTaskMemFree(Some(raw.as_ptr().cast()));
        let about = device.OpenPropertyStore(STGM_READ)?;
        let name = about.GetValue(&PKEY_Device_FriendlyName)?.to_string();
        // A device without a form is one that does not say.
        let form = about.GetValue(&PKEY_AudioEndpoint_FormFactor)?;
        let form = u32::try_from(&form).unwrap_or_default() as i32;
        Ok(AudioOutput { id, name, headphones: [Headphones.0, Headset.0].contains(&form) })
    }
}

#[cfg(all(test, windows))]
mod tests {
    /// Build servers have no device, which is no error either.
    #[test]
    fn names_the_device_of_now() {
        let first = super::output().unwrap();
        if let Some(output) = &first {
            assert!(!output.id.is_empty() && !output.name.is_empty(), "{output:?}");
        }
        assert_eq!(super::output().unwrap(), first);
        println!("{first:?}");
    }
}
