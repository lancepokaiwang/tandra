# GitHub, MCP and skills Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Inline, one final review.

**Goal:** Manage MCP servers and skills of all three tools in the settings, and guide the user to connect GitHub.

**Architecture:** `tandra extensions` (hidden) reads a JSON request on stdin and answers in JSON. `tandra-cli/src/servers.rs` plans and applies changes of configuration files, `skills.rs` handles folders. The window shows each plan before it is applied, by its digest.

**Spec:** docs/superpowers/specs/2026-12-27-extensions-design.md

## Global Constraints

- Only user-level files. Other settings, comments, order and unknown fields of an entry stay.
- No secret leaves `tandra`: values of `env` and headers, and what looks like a key in arguments and URLs, are `••••`.
- Nothing from GitHub runs while it is fetched: no hooks, no submodules, no links, only https://github.com.

## Review Focus

- A configuration file that is broken, has a byte order mark, CRLF, comments or unknown fields.
- Editing a server without touching its hidden values, also when an argument before a hidden one is removed.
- The same name in several tools with different settings; a disabled Claude server whose name was added again meanwhile.
- A skill from GitHub with links, a huge file, a name such as `..` or `CON`, or no front matter.
- The file changes between the preview and the write.

### Task 1: GitHub card — `github_account`, `terminal_github`, `GitHubAccount`
### Task 2: `servers.rs` — `list`, `plan(change)`, `apply(change, digest)`
### Task 3: `skills.rs` — `list`, `fetch`, `open`, `install`, `set_on`, `write`, `check`
### Task 4: `tandra extensions`, desktop command `extensions`, delete to the trash
### Task 5: `Extensions.tsx` in the settings
### Task 6: Checks, pictures, a run with the real tools in a temporary home, review, `docs/acceptance-extensions.md`, README, handoff
