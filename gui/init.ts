import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { applyChecklist, isOverdue, patchTodos, readTodos, renumberChecklist, renumberOrder, today, type Todo } from "./checklist.ts"
import { appendNote, deleteNote, isNoteDue, parseNotes, type Note } from "./notes.ts"

// Desktop counterpart of the TUI todo/notes dialogs (v1): a side panel over
// the same TODO.md / opencode-notes.md files, with toggle, add and note
// operations. Editing priority/due, renumber, import and settings stay in
// the TUI for now; the files are shared, so either client sees the changes.
export default plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions")
  const Workspace = ctx.GetService("Workspace")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const changed = ctx.CreateSignal()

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

  async function editContent(index: number) {
    const todo = todos[index]
    if (!todo) return
    const text = await Dialog.PromptAsync({ title: "Edit task", initial: todo.content })
    if (!text?.trim() || text.trim() === todo.content) return
    await editFields(index, { content: text.trim() })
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

  async function addTask() {
    if (!directory) return
    const text = await Dialog.PromptAsync({ title: "New task", placeholder: "Task text" })
    if (!text?.trim()) return
    const id = Math.max(0, ...todos.map((todo) => todo.id ?? 0)) + 1
    await saveTodos([...todos, { id, content: text.trim(), status: "pending", created: today() }])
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
        return ui.col({ gap: 10, pad: 12 }, [
          ui.row({ gap: 8 }, [
            ui.text("Todo", { weight: "semibold" }),
            ui.badge({ text: `${open} open` }),
            ui.spacer(),
            ui.button({ text: "Renumber", size: "small", variant: "ghost", onPress: view.Handler(() => void renumberAll()) }),
            ui.button({ text: "+ Task", size: "small", onPress: view.Handler(() => void addTask()) }),
          ]),
          ...(todos.length
            ? todos.map((todo, i) =>
                ui.col({ gap: 2 }, [
                  ui.row({ gap: 8 }, [
                    ui.checkbox({
                      text: "",
                      checked: todo.status === "completed",
                      disabled: todo.status === "cancelled" || todo.status === "in_progress",
                      onChange: view.Handler(() => void toggleAt(i)),
                    }),
                    ui.text(todo.content, { color: todo.status === "completed" ? "text-weak" : undefined }),
                    ...(todo.priority
                      ? [
                          ui.badge({
                            text: todo.priority,
                            variant: todo.priority === "high" ? "danger" : todo.priority === "medium" ? "warning" : "neutral",
                          }),
                        ]
                      : []),
                    ...(todo.due
                      ? [ui.badge({ text: `${isOverdue(todo) ? "overdue" : "due"} ${todo.due}`, variant: isOverdue(todo) ? "danger" : "neutral" })]
                      : []),
                  ]),
                  ui.row({ gap: 6 }, [
                    ui.spacer(),
                    ui.button({ text: "Edit", size: "small", variant: "ghost", onPress: view.Handler(() => void editContent(i)) }),
                    ui.button({ text: "Prio", size: "small", variant: "ghost", onPress: view.Handler(() => void cyclePriority(i)) }),
                    ui.button({ text: todo.due ? "Due" : "+Due", size: "small", variant: "ghost", onPress: view.Handler(() => void changeDue(i)) }),
                  ]),
                ]),
              )
            : [ui.text("No tasks yet", { color: "text-weak" })]),
          ui.divider(),
          ui.row({ gap: 8 }, [
            ui.text("Notes", { weight: "semibold" }),
            ui.spacer(),
            ui.button({ text: "+ Note", size: "small", onPress: view.Handler(() => void addNote()) }),
          ]),
          ...(notes.length
            ? notes.map((note) =>
                ui.row({ gap: 8 }, [
                  ui.text(`#${note.id} ${note.content}`, { color: isNoteDue(note) ? undefined : "text-weak" }),
                  ...(note.remind
                    ? [ui.badge({ text: `${isNoteDue(note) ? "due" : "remind"} ${note.remind}`, variant: isNoteDue(note) ? "danger" : "neutral" })]
                    : []),
                  ui.spacer(),
                  ui.button({ text: "×", size: "small", variant: "ghost", onPress: view.Handler(() => void removeNote(note.id)) }),
                ]),
              )
            : [ui.text("No notes", { color: "text-weak" })]),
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
