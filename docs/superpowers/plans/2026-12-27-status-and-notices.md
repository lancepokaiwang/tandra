# Status and Notices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show at a glance which AI works, waits or is done, and make notices audible and meaningful.

**Architecture:** The chats already tell the window what they do through `Local` (agents.ts). It gets the last words and the progress of the to-do list. Pure helpers turn text and progress into what is shown; components only draw it.

**Tech Stack:** React, TypeScript, Vitest, plain CSS, Rust (tandra-core), Tauri.

**Spec:** docs/superpowers/specs/2026-12-27-status-and-notices-design.md

## Global Constraints

- All texts in both languages of `i18n.ts`. No new dependencies.
- States differ in shape, not only in colour, also with `data-motion='off'`.
- Notice text: no Markdown marks, at most 200 characters. Volume 0 to 100, default 70.
- Never commit `docs/ux-review`, `tmp`, `todo.md`.

## Review Focus

- A reply that is only a code block or a picture: the notice falls back to the state. (Task 1)
- An answer that streams: `chats.now()` must not change with every piece. (Task 1)
- Two attempts at the same task count once. (Task 3)
- Settings of an earlier version, without a volume or with a broken one: 70. (Task 2)
- The filter is on and the last unfinished one gets done: the list says that there is none, and the filter can still be turned off. (Task 3)

---

### Task 1: What a chat has said, in notices and titles

**Files:** Create `src/words.ts`, `src/words.test.ts`. Modify `src/agents.ts`, `src/chats.ts`, `src/notices.ts`, `src/App.tsx`, `src/components/Conversations.tsx`; test `src/features.test.tsx`, `src/chats.test.ts` (all in `apps/desktop`).

**Interfaces:** Produces `plain(markdown: string, most?: number): string`, `shortTitle(text: string): string`, `Local.said?: string`, `News.text?: string`.

- [ ] Tests for `plain`: `'## Done\n\n**All** [tests](x) pass in `a.ts`.'` gives `'Done All tests pass in a.ts.'`; only a fenced block gives `''`; 300 letters give 200 with `…` at the end.
- [ ] Tests for `shortTitle`: up to 60 characters stay; a long text gives its first sentence; a first sentence that is too long is cut to 60 with `…`; `'請幫我看一下登入頁。' + long` gives `'請幫我看一下登入頁'`.
- [ ] Test in chats.test.ts: `now()` has no `said` while busy, the reply after `idle`, and the question while something is asked.
- [ ] Change the test 'a chat that is over tells the user who is elsewhere': title `one · go`, body is the reply; without a reply the body is `Codex 已完成`.
- [ ] Run `npx vitest run`, see them fail, implement, see them pass, commit.

### Task 2: Louder sounds with a volume

**Files:** Modify `src/sound.ts`, `src/settings.ts`, `src/components/SettingsDialog.tsx`, `src/App.tsx`, `src/i18n.ts`; test `src/features.test.tsx`.

**Interfaces:** Produces `chime(kind: 'waiting' | 'done' | 'failed', volume: number)`, `Settings.volume: number`.

- [ ] Tests: the slider 音量 starts at 70 and is saved; a saved `'loud'` gives 70; the buttons 試聽「等你處理」 and 試聽「完成」 start a sound; at 0 none is made.
- [ ] Fail, implement (triangle tones through a compressor, peak 0.6 at 100), pass, commit.

### Task 3: Unfinished conversations

**Files:** Modify `crates/tandra-core/src/link.rs`, `src/api.ts`, `src/tree.ts`, `src/agents.ts`, `src/chats.ts`, `src/components/ProjectView.tsx`, `src/components/Conversations.tsx`, `src/i18n.ts`, `src/styles.css`. Create `src/progress.ts`, `src/progress.test.ts`; test `crates/tandra-core/tests/link.rs`, `src/App.test.tsx`.

**Interfaces:** Produces `DispatchLink.status` (Rust `Status`; TypeScript `Task['status'] | null`, null if guessed), `Local.todo?: Progress`, `type Progress = { done: number; total: number }`, `progressOf(node: Node, todo?: Progress): Progress | null` (null if nothing is unfinished).

- [ ] Rust test: the link says `InProgress` or the status that the task has, and `Done` after it is done.
- [ ] Tests for `progressOf`: own list first; dispatched tasks, each once; its own task gives 0/1; all done, or a guessed link, gives null.
- [ ] App test: the row shows `0/1`; 未完成 leaves only that one; with none left it says 沒有未完成的對話 and the filter stays.
- [ ] Fail, implement, pass, commit.

### Task 4: States in the sidebar

**Files:** Modify `src/App.tsx`, `src/components/ProjectList.tsx`, `src/styles.css`; test `src/features.test.tsx`.

- [ ] Test: a chat that ends while the user is elsewhere, and that no record knows, gives its project 已停下 in the sidebar; opening the project takes it away.
- [ ] Fail, implement (news of the kinds done and failed count, too), draw ring, mark and dot, pass, commit.

### Task 5: Subagents and the preview of the themes

**Files:** Modify `src/components/Helpers.tsx`, `src/styles.css`; test `src/App.test.tsx`.

- [ ] Test: a progress bar is there while a helper runs, and gone once all are over, while 已結束（1） stays.
- [ ] Fail, implement, pass. Give `.swatch i` its colours with `light-dark()` in place, not through variables.
- [ ] Commit.

### Task 6: Acceptance

- [ ] `npx vitest run`, `npm run build`, `cargo test --workspace`, `cargo clippy --workspace --all-targets`, `cargo fmt --check`.
- [ ] Look at the built page in a browser with a mocked backend, light and dark: sidebar, conversations, subagents, settings.
- [ ] Independent review of the branch; fix what is found.
- [ ] Write `docs/acceptance-status-and-notices.md`, commit, add a handoff.
