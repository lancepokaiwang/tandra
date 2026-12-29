# Quiet, Two Volumes and Review Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The user can silence Tandra for a time, has one volume for headphones and one for speakers, and the 7 defects of the review are gone.

**Architecture:** `quiet.ts` holds the rules for the end of the silence, and `announce` in `App.tsx` asks it. `audio.rs` reads the default output of Windows, and `output.ts` chooses the volume. The MCP fixes are in `tandra-core`, so that they happen in one transaction.

**Tech Stack:** Rust, rusqlite, rmcp, Tauri, `windows` 0.62, React, TypeScript, Vitest.

**Spec:** docs/superpowers/specs/2026-12-29-quiet-and-review-fixes-design.md

## Global Constraints

- All texts in both languages of `i18n.ts`. `windows` stays at 0.62, which is already in `Cargo.lock`.
- Programs of an earlier version still read the settings and the database: `volume` stays the one of the speakers, and no table changes.
- Never commit `docs/ux-review`, `tmp`, `todo.md`.

## Review Focus

- The silence ends while Tandra is closed: it is over at the next start. (Task 1)
- A broken or far end of the silence in the settings: none. (Task 1)
- The device cannot be asked, or never answers: the sound still comes. (Task 2)
- An agent changes only the status of a task that has a description: no `updated_at` needed. (Task 4)
- A repeated message after a question: the question stays, however often it comes. (Task 5)

---

### Task 1: Quiet

**Files:** Create `apps/desktop/src/quiet.ts`, `quiet.test.ts`, `quiet.test.tsx`. Modify `settings.ts`, `App.tsx`, `components/Notices.tsx`, `components/ProjectList.tsx`, `components/Icon.tsx`, `i18n.ts`, `guide.ts`, `styles.css`.

**Interfaces:** `type Quiet = number | 'always' | null`; `isQuiet(quiet: Quiet, now?: number): boolean`; `readQuiet(saved: unknown): Quiet`; `useQuiet(quiet: Quiet): Quiet`, which is `null` as soon as it is over. `Settings.quiet: Quiet`.

- [ ] Tests: the end is exact; `'always'` never ends; `readQuiet` drops the past, `NaN` and more than 7 days; in the window, each choice stops `notify` and sound but not the list, and it ends by itself.
- [ ] Implement, run `npx vitest run src/quiet`, commit.

### Task 2: Two volumes

**Files:** Create `src-tauri/src/audio.rs`, `src/output.ts`, `src/output.test.ts`. Modify `src-tauri/Cargo.toml`, `main.rs`, `commands.rs`, `api.ts`, `settings.ts`, `App.tsx`, `SettingsDialog.tsx`, `i18n.ts`, `README.md`.

**Interfaces:** Command `audio_output() -> Option<AudioOutput { id, name, headphones }>`. `kindOf(output, outputs): 'speakers' | 'headphones'`; `volumeFor(settings, output): number`; `currentOutput(): Promise<AudioOutput | null>`, which never fails and answers within 500 ms. `Settings.headphoneVolume: number`, `Settings.outputs: Record<string, 'speakers' | 'headphones'>`, where `''` is a device that is not known.

- [ ] Tests as in the spec; a Rust test reads the real device without an error.
- [ ] Implement, commit.

### Task 3: Reading records in full

**Files:** Modify `crates/tandra-core/src/memory.rs`, `record.rs`, `lib.rs`, `crates/tandra-mcp/src/tools.rs`, `apps/desktop/src/agents.ts`, and their tests.

**Interfaces:** `Store::task_details(project_id, task_id) -> Result<TaskDetails>` with `task`, `handoffs`, `progress`, `dispatches`, `earlier_handoffs: Vec<i64>`, `earlier_progress: Vec<i64>`. Tool `get_task(project_path, task_id)`, read only.

- [ ] Tests: 7 handoffs of 1000 characters give 5 whole ones and 2 ids; `handoff:<id>`, `progress:<id>` and `decision:<id>` give the whole text.
- [ ] Implement, commit.

### Task 4: Agents do not overwrite each other

**Files:** Modify `crates/tandra-core/src/task.rs`, `lib.rs`, `crates/tandra-mcp/src/tools.rs`, and their tests.

**Interfaces:** `Store::update_task_as_agent(project_id, task_id, patch, seen: Option<&str>) -> Result<Updated>`, where `Updated` is the task with `warning: Option<String>`.

- [ ] Tests: a second start warns and names the first agent; an old `updated_at` is refused with the text of now; an empty description needs none.
- [ ] Implement, commit.

### Task 5: Nothing that waits or fails is silent

**Files:** Modify `chats.ts`, `notices.ts`, `App.tsx`, `components/ProjectView.tsx`, `components/Notices.tsx`, `i18n.ts`, and their tests.

**Interfaces:** `ChatState.owed: boolean`; `News.kind` also `'schedule'`; `ProjectView` gets `onMissed(title: string, text: string)`.

- [ ] Tests for the points 5 to 7 of the spec.
- [ ] Implement, commit.

### Task 6: All checks

- [ ] `npm test`, `npm run build`, `cargo test`, `cargo test -p tandra-desktop`, both clippy runs of CI, a look at the window in both themes, a review of the whole branch, `docs/acceptance-quiet.md`.
