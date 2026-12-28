# Project Icons Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An AI draws icons for projects without one, and the dialog for a new project shows its icon, which moves.

**Architecture:** `design.rs` runs an official tool once in an empty folder, gives it the prompt on its input, and takes the SVG documents out of the answer. `IconDesigner.tsx` shows them; both the menu of a project and the dialog for a new one use it.

**Tech Stack:** Rust (tandra-workspace), Tauri, React, TypeScript, Vitest, plain CSS.

**Spec:** docs/superpowers/specs/2026-12-28-project-icons-design.md

## Global Constraints

- All texts in both languages of `i18n.ts`. No new dependencies.
- Words of the user or of a README never become arguments of a program.
- Never commit `docs/ux-review`, `tmp`, `todo.md`.

## Review Focus

- An answer with words or Markdown around the pictures, or the same picture twice. (Task 1)
- An SVG without `xmlns`, which an `img` does not draw. (Task 1)
- The dialog is closed while the AI still draws: the answer changes nothing. (Task 2)
- The icon cannot be saved for a new project: the project is there, and the reason is shown. (Task 3)
- An empty name, or one that starts with an emoji. (Task 3)

---

### Task 1: Ask a tool for icons

**Files:** Create `crates/tandra-workspace/src/design.rs`. Modify its `lib.rs`, `icon.rs`, and `apps/desktop/src-tauri/src/{commands,main}.rs`.

**Interfaces:** `design_icons(program: Program, folder: &Path, brief: &Brief) -> Result<Vec<String>>` with `Brief { name, purpose, style }`; `keep_drawing(folder: &Path, project: i64, svg: &str) -> Result<()>`. Commands `design_icons(program, project_id: Option, name, purpose, style)` and `keep_drawing(project_id, svg)`.

- [ ] Tests: pictures are found between other words, without doubles, at most 4, with `xmlns`; the answer of Antigravity is read from its `result` event; the prompt holds name, purpose and style; a kept drawing is the own icon and replaces an earlier PNG; what is no SVG is refused.
- [ ] Implement, run `cargo test -p tandra-workspace`.

### Task 2: The dialog to design an icon

**Files:** Create `src/components/IconDesigner.tsx`, `src/icons.test.tsx`. Modify `api.ts`, `i18n.ts`, `styles.css`, `ProjectIcons.tsx`, `ProjectActions.tsx`, `Dialogs.tsx`.

**Interfaces:** `IconDesigner(props: { project?: number; name: string; purpose?: string; onPick: (svg: string) => unknown; onClose: () => void })`.

- [ ] Tests: the menu offers it only without an icon; 4 pictures come, one is picked and kept; again asks again; an error is shown.

### Task 3: The icon of a new project

**Files:** Modify `Dialogs.tsx`, `App.tsx`, `styles.css`, `README.md`.

- [ ] Tests: the letter follows the name; a picked icon is kept for the new project; if that fails, the project is open and the reason is shown.
- [ ] All checks as in CI, and a picture of both dialogs in a browser.
