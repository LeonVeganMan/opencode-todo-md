# Announcement draft

Post to Reddit (r/opencode and any CLI/agent community you follow) and reuse as the GitHub release notes.

## Titles

- A project TODO.md for OpenCode: priorities, due dates, tags and a clickable list
- One TODO.md shared by every session, with priorities, status and due dates
- Your agent's todo list should survive the session
- I built a todo list for OpenCode that lives in your repo

## Body

OpenCode keeps a todo list per session. I wanted one per **project**, in a file I can see, grep and commit.

`opencode-todo-md` stores the list in `TODO.md` at the project root:

```markdown
- [ ] Fix login redirect <!-- id=1 priority=high due=2026-11-05 created=2026-10-30 -->
- [x] Add screenshot <!-- id=3 done=2026-10-31 created=2026-10-28 -->
```

The agent gets `todo_write` / `todo_read`, with stable ids so it can patch a single item instead of resending the list.
The TUI gets a sidebar strip and `/todo`: filter tabs with counters, tag and priority filters, sortable columns, search,
paging, and click actions on every cell.

Two things I liked while building it:

- the checklist is rewritten **in place**, so headings and notes in the file survive untouched;
- dates and priority live in an invisible HTML comment, so the markdown renders cleanly on GitHub.

Install from npm:

```json
{ "plugins": ["opencode-todo-md"] }
```

Installing registers the tools, but nothing forces the model to use them. If you want the file to be the source of
truth, one line in `AGENTS.md` (project or global) does the trick:

```markdown
If the project has a TODO.md at the root, keep it updated with todo_write (run todo_read first, then send the whole
list). Do not edit the checkboxes by hand: the metadata lives in the trailing HTML comment.
```

Feedback welcome, especially on the dialog layout in narrow terminals.

## First comment (optional)

Repo: https://github.com/LeonVeganMan/opencode-todo-md
npm: https://www.npmjs.com/package/opencode-todo-md

## What's new in 0.1.13

- Rounded borders on the list, the editor, the settings and the help; `borderStyle` picks `rounded`, `single` or `none`.
- The border turns red while a delete is armed, and cyan while the search box has the keyboard.
- The list scrolls instead of paging: the cursor walks every task and the view follows it.
- Settings values are clipped to their column, `Save to` shows `global` or `project`, and the dialog centres itself at mount.

## What's new in 0.2.0

- Desktop gets a GUI panel (`./gui-experimental`): the same `TODO.md` and `opencode-notes.md` in a side panel,
  with toggle, add-task and add/remove-note. The TUI dialogs stay the full editor.
- The panel rows gained a `...` actions menu on the text line (edit, priority cycle, due dates), text clipped to two
  lines with double-click opening a multiline editor, a confirmed Renumber in the TUI order, and an
  All/Open/Done/Overdue filter bar, inline @tag chips, task sorting, and note snooze/remind actions.

## What's new in 0.1.21

- The notes dialog gives the note column room to breathe: 68 characters instead of 40, in a dialog wide enough to show it.

## What's new in 0.1.20

- `todo_write` closes a task with `completed: true` (or a `done` value) and reopens it with `completed: false`, as
  aliases for `status: "completed"`/`"pending"`; the `done` date is written automatically.

## What's new in 0.1.19

- `note_add` appends a note; `note_write` patches one by `id`, so the two operations no longer share a single tool.
- `todo_write` accepts `id: 0` as a new task, the same as omitting `id`.

## What's new in 0.1.18

- `opencode-notes.md` keeps project ideas and reminders with stable ids, `@tags` and an optional time.
- `/note` captures a note, `/note` opens the list: filters by due date and tag, `/` search, `s` snooze 5/30/60 minutes,
  `ctrl+n`/`ctrl+e`/`ctrl+d` to add, edit and delete.
- `note_read`, `note_write` and `note_delete` give the agent the same notes across sessions.
- The sidebar lists the notes above the todo list, collapsible, with due reminders in red; reminders fire a toast every
  30 seconds while the TUI is open.

## What's new in 0.1.17

- `ctrl+z` restores the last deleted task at its original position, and `ctrl+g` renumbers the ids without leaving the list.
- `/todo renumber` orders ids by priority and then due date, with completed and cancelled tasks last.
- The default list order follows the same rule, so the panel and the ids agree.
- Every column sort keeps open tasks on top and closed ones at the bottom; `prio` breaks ties on the nearest due date.

## What's new in 0.1.16

- Clicking the description opens the editor, like clicking `#id`; only the state cell cycles a task.
- The row order stays put while the dialog is open, so a state or priority click no longer moves the row under the
  pointer. The list re-sorts on every reopen.

## What's new in 0.1.15

- Clicking a task's state cell or description cycles pending → in progress → completed; `space` cycles the selection.
- The state tabs include an `in progress` filter.
- The editor shows the description in a seven-line box that wraps long text, and keeps a task on one line when a
  newline is pasted.
- Due chips read `today`, `+7d`, `+30d`, and the editor hint fits the dialog.

## What's new in 0.1.14

- `todo_write` in `mode: "replace"` now defaults a missing `status` to `pending`, the same as merge.
- The sidebar shows `[·]` for tasks due today or within two days, `[!]` only for overdue, and no longer prints `!` for
  high priority: the colour already says it.
- The help dialog carries the symbol legend.
- Render errors in the sidebar and dialogs go to `~/.local/state/opencode/todo-md-errors.log` instead of vanishing.

Status: v0.3.0, 80 unit tests. The TUI half (sidebar strip and `/todo`) loads at TUI startup and the Desktop half
(Todo panel) on Desktop start: restart `opencode`, or
run `/reload`, after installing or updating.
