import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { applyChecklist, importBullets, isOverdue, patchTodos, readTodos, removeChecklistItem, renumberChecklist, renumberOrder, today, type Todo } from "./checklist.ts"
import { appendNote, deleteNote, isNoteDue, parseNotes, parseRemind, snoozeNote, tagsOf, updateNote, type Note } from "./notes.ts"

// Desktop counterpart of the TUI todo/notes dialogs: a side panel over the
// same TODO.md / opencode-notes.md files, with toggle, a per-row actions
// menu (edit, priority, due, delete), filters, renumber, import, notes
// add/edit/remove, and a settings page. Both clients share the files.
export default plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions")
  const Workspace = ctx.GetService("Workspace")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const Process = ctx.GetService("Process")
  const changed = ctx.CreateSignal()
  const textEditor = ctx.CreateEditor("")
  // Quick-add dialog fields: separate editors so an abandoned edit keeps its text.
  const addEditor = ctx.CreateEditor("")
  const dueEditor = ctx.CreateEditor("")
  const tagsEditor = ctx.CreateEditor("")
  let addSeq = 0
  let addPriority = ""
  let editTarget: { kind: "todo"; index: number } | { kind: "note"; id: number } | undefined
  let editSeq = 0
  let lastTextPress: { key: string; at: number } | undefined
  let lastTagLinkAt = 0

  let directory = ""
  let todos: Todo[] = []
  let notes: Note[] = []
  let notesText = ""
  let loadSeq = 0

  const todoPath = () => `${directory}/TODO.md`
  const notesPath = () => `${directory}/opencode-notes.md`

  async function refresh(dir: string) {
    if (!dir) return
    const seq = ++loadSeq
    directory = dir
    const [td, nt] = await Promise.all([
      Workspace.ReadFileAsync(todoPath()),
      Workspace.ReadFileAsync(notesPath()),
    ])
    if (seq !== loadSeq) return
    todos = readTodos(td?.text ?? "")
    notesText = nt?.text ?? ""
    notes = parseNotes(notesText).notes
    changed.Fire()
  }

  async function saveTodos(next: Todo[]) {
    const cur = await Workspace.ReadFileAsync(todoPath())
    const res = (await Workspace.WriteFileAsync(todoPath(), applyChecklist(cur?.text ?? "", next))) as {
      error?: string
    }
    if (res?.error) {
      Toast.Error("Todo: save failed", res.error)
      return
    }
    todos = next
    changed.Fire()
  }

  async function saveNotesText(text: string) {
    const res = (await Workspace.WriteFileAsync(notesPath(), text)) as { error?: string }
    if (res?.error) {
      Toast.Error("Note: save failed", res.error)
      return false
    }
    notesText = text
    notes = parseNotes(text).notes
    changed.Fire()
    return true
  }

  async function toggleAt(index: number) {
    const todo = todos[index]
    if (!todo) return
    const status = todo.status === "completed" ? "pending" : "completed"
    const next =
      todo.id !== undefined
        ? patchTodos(todos, [{ id: todo.id, status }])
        : todos.map((item, i) => (i === index ? { ...item, status } : item))
    await saveTodos(next)
  }

  async function editFields(
    index: number,
    patch: { content?: string; priority?: Todo["priority"]; due?: string },
  ) {
    const todo = todos[index]
    if (!todo) return
    await saveTodos(todos.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  function openTextEditor(target: NonNullable<typeof editTarget>) {
    const content =
      target.kind === "todo" ? todos[target.index]?.content : notes.find((entry) => entry.id === target.id)?.content
    if (content === undefined) return
    editTarget = target
    editSeq++
    textEditor.SetText(content)
    Dialog.Open("edit-text")
    textEditor.Focus()
  }

  async function saveTextEditor() {
    const target = editTarget
    // Checklist and note lines are single-line formats: fold editor line breaks back to spaces.
    const text = textEditor.Text().replace(/\s*\n\s*/g, " ").trim()
    Dialog.Close()
    if (!target || !text) return
    if (target.kind === "todo") {
      if (todos[target.index]?.content !== text) await editFields(target.index, { content: text })
    } else {
      const before = notes.find((entry) => entry.id === target.id)
      const updated = updateNote(notesText, target.id, { content: text })
      if (updated.note && before && updated.note.content !== before.content) await saveNotesText(updated.text)
    }
  }

  // The host has no double-press handler: a second press on the same text within 500ms opens the editor.
  function textPress(key: string, open: () => void) {
    const now = Date.now()
    if (lastTextPress?.key === key && now - lastTextPress.at < 500) {
      lastTextPress = undefined
      // A click on a linked @tag segment sets the filter instead of opening the editor on the second press.
      if (now - lastTagLinkAt < 600) return
      open()
      return
    }
    lastTextPress = { key, at: now }
  }

  const TAG_COLORS = ["#F87171", "#FBBF24", "#4ADE80", "#60A5FA", "#C084FC", "#2DD4BF"]

  function coloredTagSegments(content: string): Array<string | { text: string; color: string; bold: boolean; href: string }> {
    let seen = 0
    return content
      .split(/(@[\w-]+)/g)
      .filter(Boolean)
      .map((part) => {
        if (!part.startsWith("@")) return part
        const colored = seen < 4
        seen++
        if (!colored) return part
        let hash = 0
        for (const ch of part) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
        return { text: part, color: TAG_COLORS[hash % TAG_COLORS.length], bold: true, href: part }
      })
  }

  function applyTagFilter(href: unknown) {
    if (typeof href !== "string" || !href.startsWith("@")) return
    tagFilter = href
    lastTagLinkAt = Date.now()
    lastTextPress = undefined
    changed.Fire()
  }

  function editContent(index: number) {
    if (todos[index]) openTextEditor({ kind: "todo", index })
  }

  async function cyclePriority(index: number) {
    const todo = todos[index]
    if (!todo) return
    const order: Array<Todo["priority"]> = [undefined, "low", "medium", "high"]
    const next = order[(order.indexOf(todo.priority) + 1) % order.length]
    await editFields(index, { priority: next })
  }

  async function changeDue(index: number) {
    const todo = todos[index]
    if (!todo) return
    const text = await Dialog.PromptAsync({
      title: "Due date",
      placeholder: "YYYY-MM-DD (empty clears)",
      initial: todo.due ?? "",
    })
    if (text === null || text === undefined) return
    const value = text.trim()
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      Toast.Error("Todo: invalid due date", "Use YYYY-MM-DD, or empty to clear.")
      return
    }
    await editFields(index, { due: value || undefined })
  }

  async function deleteTodo(index: number) {
    const todo = todos[index]
    if (!todo) return
    const ok = await Dialog.ConfirmAsync({
      title: "Delete task",
      body: `Remove this line from TODO.md?\n\n${todo.content}`,
      confirmLabel: "Delete",
    })
    if (!ok) return
    const cur = await Workspace.ReadFileAsync(todoPath())
    const res = (await Workspace.WriteFileAsync(todoPath(), removeChecklistItem(cur?.text ?? "", index))) as {
      error?: string
    }
    if (res?.error) {
      Toast.Error("Todo: delete failed", res.error)
      return
    }
    Toast.Success("Task deleted")
    await refresh(directory)
  }

  async function rowActions(index: number) {
    const todo = todos[index]
    if (!todo) return
    const choice = await Dialog.SelectAsync({
      title: "Task actions",
      body: todo.content,
      options: [
        { value: "edit", label: "Edit text" },
        { value: "priority", label: `Priority: ${todo.priority ?? "none"}`, description: "Cycle none → low → medium → high" },
        { value: "due", label: `Due: ${todo.due ?? "none"}`, description: "Set or clear the due date" },
        { value: "delete", label: "Delete task", description: "Removes this line from TODO.md" },
      ],
    })
    if (choice === "edit") await editContent(index)
    else if (choice === "priority") await cyclePriority(index)
    else if (choice === "due") await changeDue(index)
    else if (choice === "delete") await deleteTodo(index)
  }

  async function renumberAll() {
    if (!directory || todos.length === 0) return
    const ok = await Dialog.ConfirmAsync({
      title: "Renumber ids",
      body: `Rewrite every id as 1..${todos.length}? Old references to ids will point at different tasks.`,
      confirmLabel: "Renumber",
    })
    if (!ok) return
    const cur = await Workspace.ReadFileAsync(todoPath())
    const res = (await Workspace.WriteFileAsync(
      todoPath(),
      renumberChecklist(cur?.text ?? "", renumberOrder(todos)),
    )) as { error?: string }
    if (res?.error) {
      Toast.Error("Todo: renumber failed", res.error)
      return
    }
    Toast.Success("Todo ids renumbered")
    await refresh(directory)
  }

  async function importBulletsNow() {
    if (!directory) return
    const cur = await Workspace.ReadFileAsync(todoPath())
    const { text, converted } = importBullets(cur?.text ?? "")
    if (converted === 0) {
      Toast.Info("Todo: nothing to import", "No plain bullet lines found in TODO.md.")
      return
    }
    const ok = await Dialog.ConfirmAsync({
      title: "Import bullets",
      body: `Convert ${converted} plain bullet${converted === 1 ? "" : "s"} in TODO.md into checklist items?`,
      confirmLabel: "Import",
    })
    if (!ok) return
    const res = (await Workspace.WriteFileAsync(todoPath(), text)) as { error?: string }
    if (res?.error) {
      Toast.Error("Todo: import failed", res.error)
      return
    }
    Toast.Success(`Imported ${converted} item${converted === 1 ? "" : "s"}`)
    await refresh(directory)
  }

  // Settings live in todo-md.json: global (~/.config/opencode/, outside the
  // workspace, written via a supervised process) or per-project
  // (<directory>/.opencode/, inside the workspace). Defaults mirror
  // src/settings.ts DEFAULT_SETTINGS; unknown keys in the file are kept.
  const SETTING_DEFAULTS: Record<string, unknown> = {
    padding: 1, palette: "theme", borderStyle: "rounded",
    showCreated: true, showDone: true, showTags: true, showHints: true,
    descriptionWidth: 50, stripMax: 30, stripCollapse: 3,
    stripCompleted: false, stripHeaderColor: true, pageRows: 0,
    initialFilter: "all", initialSort: "status", deleteMode: "double",
    renumberAfterDone: false, autoInit: false, saveTo: "global",
  }
  type FieldDef =
    | { key: string; label: string; kind: "bool" }
    | { key: string; label: string; kind: "choice"; values: Array<string> }
  const SETTING_FIELDS: FieldDef[] = [
    { key: "padding", label: "Padding", kind: "choice", values: ["0", "1", "2"] },
    { key: "borderStyle", label: "Border", kind: "choice", values: ["rounded", "single", "none"] },
    { key: "palette", label: "Palette", kind: "choice", values: ["theme", "fixed"] },
    { key: "showCreated", label: "Column created", kind: "bool" },
    { key: "showDone", label: "Column done", kind: "bool" },
    { key: "showTags", label: "Column tag", kind: "bool" },
    { key: "descriptionWidth", label: "Description width", kind: "choice", values: ["50", "60", "70", "80"] },
    { key: "stripMax", label: "Strip width", kind: "choice", values: ["20", "30", "40", "50"] },
    { key: "stripCollapse", label: "Strip collapse after", kind: "choice", values: ["3", "5", "8"] },
    { key: "stripCompleted", label: "Strip shows completed", kind: "bool" },
    { key: "stripHeaderColor", label: "Strip header colour", kind: "bool" },
    { key: "pageRows", label: "List rows", kind: "choice", values: ["0", "4", "6", "8", "10", "12"] },
    { key: "initialFilter", label: "Start filter", kind: "choice", values: ["all", "open", "closed", "overdue"] },
    { key: "initialSort", label: "Start sort", kind: "choice", values: ["status", "due", "priority", "created", "done", "id"] },
    { key: "deleteMode", label: "Delete", kind: "choice", values: ["double", "dialog"] },
    { key: "renumberAfterDone", label: "Renumber after done", kind: "bool" },
    { key: "autoInit", label: "Create TODO.md automatically", kind: "bool" },
    { key: "showHints", label: "Show shortcut bar", kind: "bool" },
    { key: "saveTo", label: "Save to", kind: "choice", values: ["global", "project"] },
  ]

  let settingsState: Record<string, unknown> | undefined
  let settingsDir = ""

  async function readJsonFile(path: string): Promise<Record<string, unknown>> {
    try {
      const res = (await Workspace.ReadFileAsync(path)) as { text?: string }
      return res?.text ? (JSON.parse(res.text) as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  async function loadSettingsNow() {
    const dir = (Sessions.Routed() as { directory?: string } | null | undefined)?.directory ?? directory
    if (!dir && !settingsState) return
    if (dir) settingsDir = dir
    const globalRaw = await Process.RunAsync({
      program: "sh",
      args: ["-c", "cat ~/.config/opencode/todo-md.json 2>/dev/null"],
      timeout: 10,
    })
    let globalParsed: Record<string, unknown> = {}
    try {
      globalParsed = JSON.parse(globalRaw.stdout || "{}") as Record<string, unknown>
    } catch {}
    const projectRaw = settingsDir ? await readJsonFile(`${settingsDir}/.opencode/todo-md.json`) : {}
    settingsState = { ...SETTING_DEFAULTS, ...globalParsed, ...projectRaw }
    changed.Fire()
  }

  async function setSetting(key: string, value: unknown) {
    if (!settingsState) return
    settingsState = { ...settingsState, [key]: value }
    const merged = settingsState
    const targetProject = merged.saveTo === "project"
    const json = `${JSON.stringify(merged, null, 2)}\n`
    if (targetProject) {
      const res = (await Workspace.WriteFileAsync(`${settingsDir}/.opencode/todo-md.json`, json)) as { error?: string }
      if (res?.error) Toast.Error("Todo settings: save failed", res.error)
    } else {
      const quoted = `'${json.replaceAll("'", "'\\''")}'`
      const res = await Process.RunAsync({
        program: "sh",
        args: ["-c", `mkdir -p ~/.config/opencode && printf %s ${quoted} > ~/.config/opencode/todo-md.json`],
        timeout: 10,
      })
      if (!res.ok) Toast.Error("Todo settings: save failed", res.stderr || res.error || "process failed")
    }
    changed.Fire()
  }

  function recentTags(): Array<string> {
    const seen: Array<string> = []
    for (const item of [...todos].reverse()) {
      for (const tag of tagsOf(item.content)) if (!seen.includes(tag)) seen.push(tag)
      if (seen.length >= 5) return seen.slice(0, 5)
    }
    for (const item of [...notes].reverse()) {
      for (const tag of tagsOf(item.content)) if (!seen.includes(tag)) seen.push(tag)
      if (seen.length >= 5) return seen.slice(0, 5)
    }
    return seen.slice(0, 5)
  }

  function addTask() {
    if (!directory) return
    addEditor.SetText("")
    dueEditor.SetText("")
    tagsEditor.SetText("")
    addPriority = ""
    addSeq++
    Dialog.Open("add-task")
    addEditor.Focus()
  }

  async function saveAddTask() {
    if (!directory) return
    const text = addEditor.Text().replace(/\s*\n\s*/g, " ").trim()
    if (!text) {
      Toast.Error("Todo: task text is empty", "Write the task first.")
      return
    }
    const due = dueEditor.Text().trim()
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
      Toast.Error("Todo: invalid due date", "Use YYYY-MM-DD, or leave the field empty.")
      return
    }
    const extra = tagsEditor
      .Text()
      .split(/[\s,]+/)
      .map((tag) => tag.replace(/^@/, "").trim())
      .filter((tag) => /^[\w-]+$/.test(tag))
      .filter((tag, i, all) => all.indexOf(tag) === i)
      .filter((tag) => !tagsOf(text).includes(`@${tag}`))
    const content = extra.length ? `${text} ${extra.map((tag) => `@${tag}`).join(" ")}` : text
    Dialog.Close()
    const id = Math.max(0, ...todos.map((todo) => todo.id ?? 0)) + 1
    await saveTodos([
      ...todos,
      {
        id,
        content,
        status: "pending",
        created: today(),
        ...(addPriority ? { priority: addPriority as Todo["priority"] } : {}),
        ...(due ? { due } : {}),
      },
    ])
  }

  async function addNote() {
    if (!directory) return
    const text = await Dialog.PromptAsync({ title: "New note", placeholder: "Note text; @tags are allowed" })
    if (!text?.trim()) return
    const added = appendNote(notesText, text.trim(), {})
    await saveNotesText(added.text)
  }

  async function removeNote(id: number) {
    const removed = deleteNote(notesText, id)
    if (!removed.note) return
    await saveNotesText(removed.text)
  }

  function editNote(id: number) {
    if (notes.some((entry) => entry.id === id)) openTextEditor({ kind: "note", id })
  }

  async function openTagSelect(tags: Array<string>) {
    const choice = await Dialog.SelectAsync({
      title: "Filter by tag",
      options: [{ value: "", label: "All tags" }, ...tags.map((tag) => ({ value: tag, label: tag }))],
    })
    if (choice === null || choice === undefined) return
    tagFilter = choice || undefined
    changed.Fire()
  }

  async function setRemind(id: number) {
    const note = notes.find((entry) => entry.id === id)
    if (!note) return
    const text = await Dialog.PromptAsync({
      title: "Remind",
      placeholder: "15m, 2h, 1d or 2026-12-25T09:00 (empty clears)",
      initial: note.remind ?? "",
    })
    if (text === null || text === undefined) return
    const parsed = parseRemind(text)
    if (!parsed.ok) {
      Toast.Error("Note: invalid remind", "Use 15m, 2h, 1d or YYYY-MM-DDTHH:MM.")
      return
    }
    const updated = updateNote(notesText, id, { remind: parsed.remind ?? null })
    if (!updated.note) return
    await saveNotesText(updated.text)
    Toast.Success(parsed.remind ? "Remind set" : "Remind cleared")
  }

  async function snoozeNoteMinutes(id: number, minutes: number) {
    const snoozed = snoozeNote(notesText, id, minutes)
    if (!snoozed.note) return
    await saveNotesText(snoozed.text)
    Toast.Success(minutes === 60 ? "Snoozed +1h" : "Snoozed +1d")
  }

  async function noteActions(id: number) {
    const note = notes.find((entry) => entry.id === id)
    if (!note) return
    const choice = await Dialog.SelectAsync({
      title: "Note actions",
      body: note.content,
      options: [
        { value: "edit", label: "Edit text" },
        { value: "remind", label: note.remind ? `Remind: ${note.remind}` : "Set remind", description: "15m, 2h, 1d or 2026-12-25T09:00; empty clears" },
        { value: "snooze1h", label: "Snooze +1h" },
        { value: "snooze1d", label: "Snooze +1d" },
        { value: "delete", label: "Delete note", description: "Removes this line from opencode-notes.md" },
      ],
    })
    if (choice === "edit") editNote(id)
    else if (choice === "remind") await setRemind(id)
    else if (choice === "snooze1h") await snoozeNoteMinutes(id, 60)
    else if (choice === "snooze1d") await snoozeNoteMinutes(id, 1440)
    else if (choice === "delete") {
      const ok = await Dialog.ConfirmAsync({
        title: "Delete note",
        body: `Remove this line from opencode-notes.md?\n\n${note.content}`,
        confirmLabel: "Delete",
      })
      if (!ok) return
      await removeNote(id)
      Toast.Success("Note deleted")
    }
  }

  let filter: "all" | "open" | "done" | "overdue" = "all"
  let tagFilter: string | undefined
  type SortMode = "status" | "priority" | "due" | "created" | "done" | "id"
  const SORT_LABELS: Record<SortMode, string> = { status: "Status", priority: "Priority", due: "Due", created: "Created", done: "Done", id: "Id" }
  let sortMode: SortMode = "status"

  async function openSortSelect() {
    const choice = await Dialog.SelectAsync({
      title: "Sort tasks",
      options: (Object.keys(SORT_LABELS) as SortMode[]).map((key) => ({ value: key, label: SORT_LABELS[key] })),
      value: sortMode,
    })
    if (choice === null || choice === undefined) return
    sortMode = choice as SortMode
    changed.Fire()
  }

  ctx.AddDialog({
    id: "edit-text",
    title: "Edit text",
    size: "normal",
    render: (view: any) =>
      view.Memo("edit-text", `${editSeq}`, () =>
        ui.col({ gap: 10, pad: 12, h: "full" }, [
          ui.field({ editor: textEditor, multiline: true, w: "full", placeholder: "Text" }),
          ui.row({ gap: 8 }, [
            ui.spacer(),
            ui.button({ text: "Cancel", variant: "ghost", onPress: view.Handler(() => Dialog.Close()) }),
            ui.button({ text: "Save", onPress: view.Handler(() => void saveTextEditor()) }),
          ]),
        ]),
      ),
  })

  ctx.AddDialog({
    id: "add-task",
    title: "New task",
    size: "normal",
    render: (view: any) =>
      view.Memo("add-task", `${addSeq}:${addPriority}`, () => {
        const recent = recentTags()
        return ui.col({ gap: 10, pad: 12, h: "full" }, [
          ui.field({ editor: addEditor, multiline: true, w: "full", placeholder: "Task text" }),
          ui.text("Priority", { color: "text-weak" }),
          ui.segmented({
            items: [
              { id: "", label: "None" },
              { id: "low", label: "Low" },
              { id: "medium", label: "Medium" },
              { id: "high", label: "High" },
            ],
            value: addPriority,
            showLabels: true,
            onChange: view.Handler((event: any) => {
              addPriority = event.value
            }),
          }),
          ui.text("Due date (optional)", { color: "text-weak" }),
          ui.field({ editor: dueEditor, w: "full", placeholder: "YYYY-MM-DD" }),
          ui.text("Tags (optional)", { color: "text-weak" }),
          ui.field({
            editor: tagsEditor,
            w: "full",
            placeholder: recent.length ? `e.g. ${recent.join(" ")}` : "@tag1 @tag2",
          }),
          ui.row({ gap: 8 }, [
            ui.spacer(),
            ui.button({ text: "Cancel", variant: "ghost", onPress: view.Handler(() => Dialog.Close()) }),
            ui.button({ text: "Add task", onPress: view.Handler(() => void saveAddTask()) }),
          ]),
        ])
      }),
  })

  ctx.AddPanel({
    id: "todo",
    title: "Todo",
    description: "Project TODO.md and notes",
    onFocus: (props: { directory: string }) => {
      void refresh(props.directory)
    },
    render: (view: any, props: { sessionId: string }) =>
      view.Memo("todo-panel", `${props.sessionId}:${changed.Version()}`, () => {
        const open = todos.filter((todo) => todo.status !== "completed" && todo.status !== "cancelled").length
        const visible = todos
          .map((todo, index) => ({ todo, index }))
          .filter(({ todo }) =>
            filter === "all"
              ? true
              : filter === "open"
                ? todo.status !== "completed" && todo.status !== "cancelled"
                : filter === "done"
                  ? todo.status === "completed" || todo.status === "cancelled"
                  : isOverdue(todo),
          )
          .filter(({ todo }) => !tagFilter || tagsOf(todo.content).includes(tagFilter))
        const FAR_DATE = "9999-99-99"
        const isClosed = (todo: Todo) => todo.status === "completed" || todo.status === "cancelled"
        if (sortMode === "status") {
          const order = new Map(renumberOrder(todos).map((itemIndex, position) => [itemIndex, position]))
          visible.sort((a, b) => (order.get(a.index) ?? 0) - (order.get(b.index) ?? 0))
        } else {
          const rank = (todo: Todo) => (todo.priority ? { high: 0, medium: 1, low: 2 }[todo.priority] : 3)
          visible.sort((a, b) => {
            const state = Number(isClosed(a.todo)) - Number(isClosed(b.todo))
            if (state !== 0) return state
            let cmp = 0
            if (sortMode === "id") cmp = (a.todo.id ?? 1e9) - (b.todo.id ?? 1e9)
            else if (sortMode === "due") cmp = (a.todo.due ?? FAR_DATE).localeCompare(b.todo.due ?? FAR_DATE)
            else if (sortMode === "priority")
              cmp = rank(a.todo) - rank(b.todo) || (a.todo.due ?? FAR_DATE).localeCompare(b.todo.due ?? FAR_DATE)
            else if (sortMode === "created") cmp = (a.todo.created ?? FAR_DATE).localeCompare(b.todo.created ?? FAR_DATE)
            else cmp = (a.todo.done ?? FAR_DATE).localeCompare(b.todo.done ?? FAR_DATE)
            return cmp || a.index - b.index
          })
        }
        const visibleNotes = tagFilter ? notes.filter((note) => tagsOf(note.content).includes(tagFilter)) : notes
        const allTags = [...new Set([...todos.flatMap((todo) => tagsOf(todo.content)), ...notes.flatMap((note) => tagsOf(note.content))])].sort()
        const tagCounts = new Map<string, number>()
        for (const item of [...todos, ...notes]) for (const tag of tagsOf(item.content)) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
        const topTags = [...tagCounts.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, 4)
          .map(([tag]) => tag)
        return ui.col({ gap: 10, pad: 12, h: "full", scrollY: true }, [
          ui.row({ gap: 8 }, [
            ui.text("Todo", { weight: "semibold" }),
            ui.badge({ text: `${open} open` }),
            ui.spacer(),
            ui.button({
              text: `Sort: ${SORT_LABELS[sortMode]}`,
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => void openSortSelect()),
            }),
            ui.button({ text: "Renumber", size: "small", variant: "ghost", onPress: view.Handler(() => void renumberAll()) }),
            ui.button({ text: "Import", size: "small", variant: "ghost", onPress: view.Handler(() => void importBulletsNow()) }),
            ui.button({ text: "+ Task", size: "small", onPress: view.Handler(() => void addTask()) }),
          ]),
          ui.row({ gap: 6 }, [
            ...(allTags.length
              ? [
                  ui.button({
                    text: "All",
                    size: "small",
                    ...(tagFilter ? { variant: "ghost" as const } : {}),
                    onPress: view.Handler(() => {
                      tagFilter = undefined
                      changed.Fire()
                    }),
                  }),
                  ...topTags.map((tag) =>
                    ui.button({
                      text: tag,
                      size: "small",
                      ...(tagFilter === tag ? {} : { variant: "ghost" as const }),
                      onPress: view.Handler(() => {
                        tagFilter = tagFilter === tag ? undefined : tag
                        changed.Fire()
                      }),
                    }),
                  ),
                  ...(allTags.length > 4
                    ? [ui.button({ text: "More", size: "small", variant: "ghost", onPress: view.Handler(() => void openTagSelect(allTags)) })]
                    : []),
                ]
              : []),
          ]),
          ui.segmented({
            items: [
              { id: "all", label: "All" },
              { id: "open", label: "Open" },
              { id: "done", label: "Done" },
              { id: "overdue", label: "Overdue" },
            ],
            value: filter,
            showLabels: true,
            onChange: view.Handler((event: any) => {
              filter = event.value
              changed.Fire()
            }),
          }),
          ...(todos.length === 0
            ? [ui.text("No tasks yet", { color: "text-weak" })]
            : visible.length === 0
              ? [ui.text(tagFilter ? `No tasks with ${tagFilter}` : `No ${filter} tasks`, { color: "text-weak" })]
              : visible.map(({ todo, index: i }) =>
                  ui.row({ gap: 8 }, [
                    ui.checkbox({
                      text: "",
                      checked: todo.status === "completed",
                      disabled: todo.status === "cancelled" || todo.status === "in_progress",
                      onChange: view.Handler(() => void toggleAt(i)),
                    }),
                    ui.col({ gap: 2, grow: 1, shrink: true, minW: 0 }, [
                      ui.rich([todo.id ? `#${todo.id} ` : "", ...coloredTagSegments(todo.content)], {
                        color: todo.status === "completed" ? "text-weak" : undefined,
                        wrap: true,
                        maxLines: 2,
                        onPress: view.Handler(() => textPress(`todo:${i}`, () => editContent(i))),
                        onLink: view.Handler((event: any) => applyTagFilter(event.href)),
                      }),
                      ...(todo.priority || todo.due
                        ? [
                            ui.row({ gap: 6 }, [
                              ...(todo.priority
                                ? [
                                    ui.badge({
                                      text: `● ${todo.priority.toUpperCase()}`,
                                      variant: todo.priority === "high" ? "danger" : todo.priority === "medium" ? "warning" : "neutral",
                                    }),
                                  ]
                                : []),
                              ...(todo.due
                                ? [
                                    ui.badge({
                                      text: isOverdue(todo) ? `overdue ${todo.due}` : todo.due,
                                      variant: isOverdue(todo) ? "danger" : "neutral",
                                    }),
                                  ]
                                : []),
                            ]),
                          ]
                        : []),
                    ]),
                    ui.button({ text: "...", size: "small", variant: "ghost", onPress: view.Handler(() => void rowActions(i)) }),
                  ]),
                )),
          ui.divider(),
          ui.row({ gap: 8 }, [
            ui.text("Notes", { weight: "semibold" }),
            ui.spacer(),
            ui.button({ text: "+ Note", size: "small", onPress: view.Handler(() => void addNote()) }),
          ]),
          ...(visibleNotes.length
            ? visibleNotes.map((note) =>
                ui.row({ gap: 6 }, [
                  ui.col({ gap: 2, grow: 1, shrink: true, minW: 0 }, [
                    ui.rich([`#${note.id} `, ...coloredTagSegments(note.content)], {
                      color: isNoteDue(note) ? undefined : "text-weak",
                      wrap: true,
                      maxLines: 2,
                      onPress: view.Handler(() => textPress(`note:${note.id}`, () => editNote(note.id))),
                      onLink: view.Handler((event: any) => applyTagFilter(event.href)),
                    }),
                    ...(note.remind
                      ? [ui.row({ gap: 6 }, [ui.badge({ text: `${isNoteDue(note) ? "due" : "remind"} ${note.remind}`, variant: isNoteDue(note) ? "danger" : "neutral" })])]
                      : []),
                  ]),
                  ui.button({ text: "...", size: "small", variant: "ghost", onPress: view.Handler(() => void noteActions(note.id)) }),
                ]),
              )
            : [ui.text(notes.length ? `No notes with ${tagFilter ?? ""}` : "No notes", { color: "text-weak" })]),
        ])
      }),
  })

  ctx.AddCommand({
    id: "open",
    title: "Todo: Toggle panel",
    group: "Todo",
    slash: { name: "todo" },
    run: () => Layout.TogglePanel("todo"),
  })
  ctx.AddCommand({
    id: "add",
    title: "Todo: Add task",
    group: "Todo",
    slash: { name: "todo-add" },
    run: () => addTask(),
  })
  ctx.AddCommand({
    id: "add-note",
    title: "Note: Add note",
    group: "Todo",
    slash: { name: "note-add" },
    run: () => addNote(),
  })
  ctx.AddCommand({
    id: "renumber",
    title: "Todo: Renumber ids",
    group: "Todo",
    slash: { name: "todo-renumber" },
    run: () => void renumberAll(),
  })
  ctx.AddCommand({
    id: "import",
    title: "Todo: Import bullets",
    group: "Todo",
    slash: { name: "todo-import" },
    run: () => void importBulletsNow(),
  })

  const NUMERIC_KEYS = new Set(["padding", "descriptionWidth", "stripMax", "stripCollapse", "pageRows"])
  ctx.AddSettingsPage({
    id: "settings",
    title: "Todo settings",
    render: (view: any) => {
      if (!settingsState) {
        void loadSettingsNow()
        return ui.text("Loading settings…", { color: "text-weak" })
      }
      const current = settingsState
      return view.Memo("todo-settings", `${changed.Version()}`, () =>
        ui.col({ gap: 10, pad: 12 }, [
          ui.text("Todo settings", { weight: "semibold" }),
          ...SETTING_FIELDS.map((field) => {
            const value = current[field.key] ?? SETTING_DEFAULTS[field.key]
            const control =
              field.kind === "bool"
                ? ui.switch({
                    checked: value === true,
                    onChange: view.Handler((event: any) => void setSetting(field.key, event.checked === true)),
                  })
                : ui.segmented({
                    items: field.values.map((option) => ({
                      id: option,
                      label: field.key === "pageRows" && option === "0" ? "auto" : option,
                    })),
                    value: String(value),
                    showLabels: true,
                    onChange: view.Handler((event: any) =>
                      void setSetting(field.key, NUMERIC_KEYS.has(field.key) ? Number(event.value) : event.value),
                    ),
                  })
            return ui.settingsRow({ id: field.key, title: field.label }, control)
          }),
        ]),
      )
    },
  })

  Sessions.RoutedChanged.Connect((session: { directory: string } | undefined) => {
    if (session) void refresh(session.directory)
  })
  Workspace.FileChanged.Connect((path: string) => {
    if (directory && path.startsWith(directory) && (path.endsWith("/TODO.md") || path.endsWith("/opencode-notes.md"))) {
      void refresh(directory)
    }
  })

  const routed = Sessions.Routed() as { directory: string } | null | undefined
  if (routed?.directory) void refresh(routed.directory)
})
