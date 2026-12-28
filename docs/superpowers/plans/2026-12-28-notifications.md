# Notifications and Sounds Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Messages of the system come from Tandra and open what they are about, and the user picks one of 20 sounds for each moment.

**Architecture:** On Windows, `toast.rs` registers Tandra's name and icon under `HKCU\Software\Classes\AppUserModelId` and shows the toast itself. The window passes a `Channel` with each message, which gets a click. Sounds are data in `sound.ts`: a voice and its notes.

**Tech Stack:** Tauri, Rust, tauri-winrt-notification, windows-sys, React, TypeScript, Vitest.

**Spec:** docs/superpowers/specs/2026-12-28-notifications-design.md

## Global Constraints

- All texts in both languages of `i18n.ts`. No new crates in `Cargo.lock`, and no sound files.
- macOS and Linux keep `tauri-plugin-notification`.
- The three sounds of today stay the defaults, unchanged.
- Never commit `docs/ux-review`, `tmp`, `todo.md`.

## Review Focus

- A click long after the message, when the user is in another project: opens the right chat, with the state of now. (Task 2)
- A click while the settings or another dialog is open: the chat is not hidden behind it. (Task 2)
- The project was removed since the message: the window comes up, and nothing else happens. (Task 2)
- Saved sounds that are unknown, or belong to another moment: the default. (Task 3)
- Walking through the list quickly: the sounds do not pile up. (Task 3)

---

### Task 1: The toast of Windows

**Files:** Create `src-tauri/src/toast.rs`. Modify `src-tauri/Cargo.toml`, `main.rs`, `commands.rs` (all in `apps/desktop`).

**Interfaces:** Produces the command `notify(title, body, clicked: Channel<()>)`, and `toast::show(id: &str, icon_folder: &Path, title: &str, body: &str, clicked: impl Fn() + Send + 'static) -> Result<(), String>`.

- [ ] Test `registers_name_and_icon`: after `register("io.github.lancepokaiwang.tandra.test", folder)`, the registry has `DisplayName` = `Tandra` and `IconUri` = a file that exists. The test deletes the key again.
- [ ] Implement. A click restores, shows and focuses the window, then sends on the channel.
- [ ] An ignored test shows a real toast and waits for the click. Run it once by hand: the name and the icon are Tandra's, and the click arrives.

### Task 2: A click opens the chat or the task

**Files:** Modify `src/api.ts`, `src/App.tsx`; test `src/features.test.tsx`.

**Interfaces:** `notify(title: string, body: string, onClick?: () => void): Promise<void>`.

- [ ] Tests: a click opens the chat (its composer is not hidden) from another project, also with the settings open; with the project gone, nothing opens.
- [ ] Implement `openNotice(one: News)`, used by the list and by the click, through a ref to the newest one.

### Task 3: 20 sounds for each moment

**Files:** Modify `src/sound.ts`, `src/settings.ts`, `src/i18n.ts`, `src/components/SettingsDialog.tsx`, `src/styles.css`, `src/App.tsx`; create `src/sound.test.ts`; test `src/features.test.tsx`.

**Interfaces:** Produces `SOUNDS: Record<SoundKind, Record<string, Sound>>`, `SOUND_KINDS`, `SoundId`, `DEFAULT_SOUNDS: Record<SoundKind, SoundId>`, `chime(id: SoundId, volume: number, context?: BaseAudioContext)`, `Settings.sounds`, `t.soundNames[id]`.

- [ ] Tests: 20 for each moment, all ids and all names of a language differ, each is at most 3 seconds long; unknown saved sounds give the default; a choice is saved and played at once.
- [ ] Implement. A new sound ends the one before.
- [ ] Render all 60 in a browser with `OfflineAudioContext`: none is silent, clips, or is far louder than the others.

### Task 4: Words and checks

- [ ] Update `README.md`, `src/guide.ts`. Run `npm test`, `npm run build`, `cargo test -p tandra-desktop --locked`, `cargo clippy -p tandra-desktop --all-targets --locked -- -D warnings`. Commit.
