import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import {
  branchNote,
  compact,
  count,
  duration,
  explainRequest,
  explainStep,
  explainTool,
  fill,
  languageOf,
  requestFacts,
  statusWord,
  stepNote,
  tokenCells,
  toolNote,
  toolStatusOf,
  waitingBanner,
  wordsOf,
} from "./explain"
import type { Explanation, Section } from "./explain"
import { branchOf, buildRequests, holdForBranches, layout, linkChildren, markWaiting, SUBAGENT_TOOLS, totalTokens, waitingOf } from "./graph"
import type { ChildSession, Graph, Live, Node, Pending, Request, Status, Step, Tokens } from "./graph"

const PANEL = "graph"
/** One page of the newest messages: enough for the latest requests of a long session. */
const PAGE = 200

// Events that only carry streamed text. They change nothing the graph shows, and there are many of them.
const NOISE = [".delta", "session.usage.updated", "session.text.", "session.reasoning."]

const DETAILS = "details"
const POPOVER_W = 460

const ink: Record<Status, Color> = { running: "status-info", ok: "status-success", error: "status-danger" }
const tint: Record<Status, Color> = { running: "status-info-bg", ok: "surface-1", error: "status-danger-bg" }
const statusIcon: Record<Status, IconName> = { running: "refresh", ok: "circle-check", error: "circle-x" }

const toolIcon: Record<string, IconName> = {
  read: "eye",
  write: "file-document",
  edit: "pencil-line",
  patch: "pencil-line",
  apply_patch: "pencil-line",
  bash: "console",
  shell: "console",
  execute: "code",
  grep: "magnifying-glass",
  glob: "magnifying-glass",
  webfetch: "globe",
  websearch: "globe",
  question: "help",
  skill: "graduation-cap",
  subagent: "fork",
  task: "fork",
  agent: "fork",
  todowrite: "checklist",
}

/** Which box a popover explains. It is looked up again at each render, so an open popover follows a running call. */
interface Target {
  /** The session whose panel it is, and the one drawn, which is a subagent's when the panel opened one. */
  root: string
  sessionId: string
  request: string
  step?: string
  tool?: number
}

export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Server = ctx.GetService("Server")
  const Popover = ctx.GetService("Popover")
  const App = ctx.GetService("App")
  const changed = ctx.CreateSignal()

  /** Counts the events of each session, so a session's messages are read again only after one of its own. */
  const events: Record<string, number> = {}
  /** The request shown in each session. Unset follows the newest one. */
  const picked: Record<string, string | undefined> = {}
  /** The subagents opened in each panel, outermost first. Empty shows the session itself. */
  const opened: Record<string, ChildSession[]> = {}

  /** What running calls reported: it is never stored, so reading the messages again would not show it. */
  const live: Live = {}
  let progress = 0

  Server.OnEvent("session.").Connect((event) => {
    if (event.type === "session.tool.progress") {
      if (!Array.isArray(event.data?.metadata?.toolCalls)) return
      live[event.data.id] = event.data.metadata
      progress += 1
      changed.Fire()
      return
    }
    if (event.type === "session.tool.success" || event.type === "session.tool.failed") delete live[event.data?.id]
    if (NOISE.some((part) => event.type.includes(part))) return
    const sessionId = event.data?.sessionID
    const key = typeof sessionId === "string" ? sessionId : "*"
    events[key] = (events[key] ?? 0) + 1
    changed.Fire()
  })

  // A permission asked or answered changes which boxes wait, and brings no session event of its own.
  Server.OnEvent("permission.").Connect((event) => {
    const sessionId = event.data?.sessionID
    const key = typeof sessionId === "string" ? sessionId : "*"
    events[key] = (events[key] ?? 0) + 1
    changed.Fire()
  })

  const open = () => Layout.OpenPanel(PANEL)
  const language = () => languageOf(App.Locale())

  function load(sessionId: string) {
    const version = (events[sessionId] ?? 0) + (events["*"] ?? 0)
    return Server.Resource(`/api/session/${Server.EncodeUri(sessionId)}/message?limit=${PAGE}&order=desc`, version)
  }
  /** The sessions a session started, oldest first. A new one also brings an event of the session that started it. */
  function children(sessionId: string) {
    const version = (events[sessionId] ?? 0) + (events["*"] ?? 0)
    return Server.Resource(`/api/session?parentID=${Server.EncodeUri(sessionId)}&order=asc&limit=${PAGE}`, version)
  }

  /** What a session waits for the user to allow. The server keeps it in memory only, so it is read, never stored. */
  function permissions(sessionId: string) {
    const version = (events[sessionId] ?? 0) + (events["*"] ?? 0)
    return Server.Resource(`/api/session/${Server.EncodeUri(sessionId)}/permission`, version)
  }

  const listOf = (json: any): any[] => (Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : Array.isArray(json?.data?.items) ? json.data.items : [])

  /**
   * A session's requests, each subagent call with its session read too. `versions` lists what was read, so a memo
   * built from it is rebuilt when any of those reads changes.
   */
  function readSession(sessionId: string) {
    const read = load(sessionId)
    const versions = [`${sessionId}:${read.generation}:${read.status}`]
    const messages = read.json?.data
    if (!Array.isArray(messages)) return { read, versions, requests: undefined }
    // The server answers newest first.
    const requests = buildRequests(messages.slice().reverse(), live)
    const calls = requests.flatMap((request) => request.steps.flatMap((step) => step.tools)).filter((tool) => SUBAGENT_TOOLS.has(tool.name))
    if (calls.length > 0) {
      const kids = children(sessionId)
      versions.push(`kids:${kids.generation}`)
      const list: ChildSession[] = listOf(kids.json).flatMap((item) => (typeof item?.id === "string" ? [{ id: item.id, title: typeof item.title === "string" ? item.title : undefined }] : []))
      linkChildren(requests, list)
      for (const tool of calls) {
        const child = list.find((item) => item.id === tool.child) ?? (tool.child ? { id: tool.child } : undefined)
        if (!child) continue
        const inner = load(child.id)
        versions.push(`${child.id}:${inner.generation}`)
        const data = inner.json?.data
        if (!Array.isArray(data)) continue
        const asks = permissions(child.id)
        versions.push(`${child.id}:asks:${asks.generation}`)
        const built = buildRequests(data.slice().reverse(), live)
        markWaiting(built, child.id, listOf(asks.json) as Pending[])
        tool.branch = branchOf(child, built)
      }
      holdForBranches(requests)
    }
    const asks = permissions(sessionId)
    versions.push(`asks:${asks.generation}`)
    markWaiting(requests, sessionId, listOf(asks.json) as Pending[])
    return { read, versions, requests }
  }

  ctx.AddPopover<Target>({
    id: DETAILS,
    title: "Workflow",
    width: POPOVER_W,
    render: (_view, props) => {
      const target = props.data
      if (!target) return null
      const request = readSession(target.sessionId).requests?.find((item) => item.id === target.request)
      const found = request && explain(request, target)
      if (!found) return card([ui.text(wordsOf(language()).gone, { size: 12, color: "text-weak" })])
      const tool = target.step === undefined || target.tool === undefined ? undefined : request.steps.find((step) => step.id === target.step)?.tools[target.tool]
      const branch = tool?.branch
      const enter = branch
        ? ui.button({
            key: "workflow-open-branch",
            text: wordsOf(language()).openBranch,
            icon: "fork",
            size: "small",
            onPress: _view.Handler(() => {
              opened[target.root] = [...(opened[target.root] ?? []), { id: branch.id, title: branch.title || tool.detail }]
              Popover.Close()
              changed.Fire()
            }),
          })
        : null
      // Above the sections, which can be long enough to scroll it out of sight.
      const parts = details(found)
      return card([...parts.slice(0, 3), enter, ...parts.slice(3)])
    },
  })

  function explain(request: Request, target: Target): Explanation | undefined {
    if (target.step === undefined) return explainRequest(request, language())
    const index = request.steps.findIndex((step) => step.id === target.step)
    const step = request.steps[index]
    if (!step) return undefined
    if (target.tool === undefined) return explainStep(step, index, language())
    const tool = step.tools[target.tool]
    return tool && explainTool(tool, language(), step)
  }

  ctx.AddCommand({ id: "open", title: "Workflow: Show this session's workflow", slash: { name: "workflow" }, run: open })

  ctx.AddSlot({
    id: "open",
    at: "session.header",
    render: (view, props) =>
      props.sessionId
        ? ui.button({
            text: props.compact ? undefined : "Workflow",
            icon: "branch",
            label: "Workflow",
            size: "small",
            variant: "ghost",
            onPress: view.Handler(open),
          })
        : null,
  })

  ctx.AddPanel({
    id: PANEL,
    title: "Workflow",
    icon: "branch",
    description: "Each request as a graph of steps and tool calls",
    render: (view, props) => {
      const root = props.sessionId
      const trail = opened[root] ?? []
      const inside = trail[trail.length - 1]
      const sessionId = inside?.id ?? root
      const session = readSession(sessionId)
      const read = session.read
      const key = `${session.versions.join(",")}:${trail.map((item) => item.id).join(">")}:${picked[sessionId] ?? ""}:${progress}:${Math.round(props.width)}:${language()}`
      const words = wordsOf(language())
      const back = inside
        ? ui.row({ w: "full", px: 12, py: 6, gap: 8, align: "center", fill: "surface-1" }, [
            ui.button({
              key: "workflow-back",
              text: `‹ ${words.back}`,
              size: "small",
              onPress: view.Handler(() => {
                opened[root] = trail.slice(0, -1)
                changed.Fire()
              }),
            }),
            ui.icon("fork", { size: 14, color: "icon-weak" }),
            ui.text(fill(words.subagentOf, { x: inside.title || inside.id }), { grow: 1, shrink: true, size: 12, weight: "medium", truncate: true, color: "text-strong" }),
          ])
        : null
      return view.Memo("workflow", key, () => {
        const requests = session.requests
        if (!requests) return ui.col({ w: "full" }, [back, notice(read.error ?? words.loading)])
        if (requests.length === 0) return ui.col({ w: "full" }, [back, notice(words.empty)])
        const found = requests.findIndex((request) => request.id === picked[sessionId])
        const index = found === -1 ? requests.length - 1 : found
        const pick = (next: number) =>
          view.Handler(() => {
            // Picking the newest request goes back to following the session.
            picked[sessionId] = next >= requests.length - 1 ? undefined : requests[next].id
            changed.Fire()
          })
        return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
          back,
          back ? ui.divider() : null,
          ui.row({ w: "full", px: 12, py: 8, gap: 8, align: "center" }, [
            ui.button({ key: "workflow-previous", text: "‹", label: words.of, size: "small", disabled: index === 0, onPress: pick(index - 1) }),
            ui.text(fill(words.position, { a: index + 1, n: requests.length }), { size: 12, color: "text-weak" }),
            ui.button({
              key: "workflow-next",
              text: "›",
              label: words.next,
              size: "small",
              disabled: index === requests.length - 1,
              onPress: pick(index + 1),
            }),
            ui.spacer(),
            found === -1 ? ui.text(words.following, { size: 12, color: "status-info" }) : null,
          ]),
          ui.divider(),
          banner(requests[index], sessionId),
          ui.col({ w: "full", grow: 1, scrollY: true, scrollX: true }, [draw(layout(requests[index], props.width), requests[index], sessionId, root)]),
          ui.divider(),
          ui.row({ w: "full", px: 14, py: 6 }, [ui.text(words.hint, { size: 11, color: "text-weaker" })]),
        ])
      })
    },
  })

  /** Above the graph while the request waits for the user: the graph alone would show it as running. */
  function banner(request: Request, sessionId: string) {
    const first = request.waiting?.[0]
    if (!first) return null
    return ui.row({ key: "workflow-waiting", w: "full", px: 12, py: 8, gap: 8, align: "center", fill: "status-warning-bg", role: "status" }, [
      ui.icon("lock", { size: 14, color: "status-warning" }),
      ui.text(waitingBanner(first, sessionId, language()), { grow: 1, shrink: true, size: 12, weight: "medium", wrap: true, color: "text-strong" }),
      request.waiting && request.waiting.length > 1 ? ui.text(`+${request.waiting.length - 1}`, { size: 11, color: "text-weak" }) : null,
    ])
  }

  function notice(text: string) {
    return ui.col({ w: "full", pad: 16 }, [ui.text(text, { size: 12, color: "text-weak" })])
  }

  function draw(graph: Graph, request: Request, sessionId: string, root: string) {
    return ui.canvas(
      {
        w: graph.width,
        h: graph.height,
        shapes: graph.edges.map((edge): CanvasOp => ({ kind: "polyline", points: edge.points, color: "border-strong", width: 1 })),
      },
      graph.nodes.map((node) => box(node, request, sessionId, root)),
    )
  }

  const mark = (status: Status) => ui.icon(statusIcon[status], { size: 14, color: ink[status], spin: status === "running" })
  /** Shown for a box that waits for the user, in place of its running mark. */
  const lock = () => ui.icon("lock", { size: 14, color: "status-warning" })
  const stepWaits = (step: Step) => step.tools.some((tool) => waitingOf(tool))

  function box(node: Node, request: Request, sessionId: string, root: string) {
    const words = wordsOf(language())
    const pin = { left: node.x, top: node.y }
    const step = node.step === undefined ? undefined : request.steps[node.step]
    const tool = step && node.tool !== undefined ? step.tools[node.tool] : undefined
    if (node.kind === "model") return ui.text(node.label, { pin, w: node.w, size: 11, truncate: true, color: "text-weak" })
    if (node.kind === "end") {
      const word = request.outcome === "interrupted" ? words.interrupted : statusWord(node.status, language())
      return ui.row({ pin, h: node.h, px: 10, gap: 6, align: "center", radius: 14, fill: node.status === "ok" ? "status-success-bg" : tint[node.status] }, [
        mark(node.status),
        ui.text(word, { size: 11, weight: "medium", color: ink[node.status] }),
      ])
    }
    const target: Target = { root, sessionId, request: request.id, step: step?.id, tool: node.tool }
    // The call that started a subagent returns at once: its box shows how the subagent's own session is doing.
    const status = tool ? toolStatusOf(tool) : node.status
    const key = ["workflow", request.id, step?.id, node.tool].filter((part) => part !== undefined).join(":")
    const press = () => Popover.Toggle({ id: DETAILS, anchorKey: key, triggerKey: key, side: "left", align: "center", gap: 8, data: target })
    const frame = { key, pin, w: node.w, h: node.h, px: 10, gap: 8, align: "center", radius: 8, clip: true, role: "button", focusable: true, onPress: press } as const
    if (node.kind === "more") {
      // Opens the step, whose explanation lists every call.
      const text = step ? fill(words.more, { n: node.label }) : fill(words.cut, { n: node.label })
      return ui.row({ ...frame, key: `${key}:more`, fill: "surface-1", hover: "surface-hover", border: "border-weak", label: text, onPress: step ? () => Popover.Toggle({ id: DETAILS, anchorKey: `${key}:more`, side: "left", align: "center", gap: 8, data: target }) : undefined }, [
        ui.text(text, { size: 11, color: "text-weak" }),
      ])
    }
    const title = tool ? (tool.count > 1 ? `${tool.name} ×${tool.count}` : tool.name) : node.label
    const note = tool ? (SUBAGENT_TOOLS.has(tool.name) ? branchNote(tool, language()) : toolNote(tool, language())) : step ? stepNote(step, language()) : requestFacts(request, language()).join(" · ")
    const time = duration(tool ? (tool.branch ? undefined : tool.ms) : step?.ms, language())
    const isRequest = node.kind === "request"
    const waits = tool ? Boolean(waitingOf(tool)) : isRequest ? Boolean(request.waiting) : step ? stepWaits(step) : false
    const right = waits ? lock() : (tool && status === "running") || isRequest ? mark(status) : tool?.branch ? ui.icon("chevron-right", { size: 12, color: "icon-weak" }) : null
    return ui.row(
      {
        ...frame,
        label: `${title}, ${waits ? words.waiting : statusWord(status, language())}`,
        fill: isRequest ? "accent-subtle" : waits ? "status-warning-bg" : tint[status],
        hover: "surface-hover",
        border: waits ? "status-warning" : status === "ok" ? "border-base" : ink[status],
      },
      [
        tool ? ui.icon(toolIcon[tool.name] ?? "cube", { size: 14, color: waits ? "status-warning" : ink[status] }) : isRequest ? ui.icon("speech-bubble", { size: 16, color: "icon-strong" }) : waits ? lock() : mark(node.status),
        ui.col({ grow: 1, shrink: true, gap: 1 }, [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.text(title, { grow: 1, shrink: true, size: 12, weight: isRequest ? "semibold" : "medium", truncate: true, color: "text-strong" }),
            time && !isRequest ? ui.text(time, { size: 10, tabular: true, noWrap: true, color: "text-weaker" }) : null,
          ]),
          note ? ui.text(note, { w: "full", size: 11, mono: Boolean(tool), truncate: true, color: isRequest ? "text-base" : "text-weak" }) : null,
          tool ? null : tokenRow(isRequest ? totalTokens(request.steps) : step?.tokens, (value) => compact(value, language()), isRequest ? "text-base" : "text-weak"),
        ]),
        isRequest || tool ? right : null,
      ],
    )
  }

  /** A dash stands for a count that is not there yet. */
  function tokenRow(tokens: Tokens | undefined, format: (value: number) => string, labels: Color = "text-weak") {
    return ui.row(
      { w: "full", gap: 8, pt: 4 },
      tokenCells(tokens).map(([label, value]) =>
        ui.col({ minW: 52 }, [
          ui.text(label, { size: 9, noWrap: true, color: labels }),
          ui.text(value === undefined ? "–" : format(value), { size: 11, weight: "medium", tabular: true, noWrap: true, color: "text-strong" }),
        ]),
      ),
    )
  }

  // The host places a popover and draws nothing behind it.
  const card = (children: (UiNode | null)[]) =>
    ui.col({ w: POPOVER_W, fill: "bg-base", border: "border-base", radius: 10, shadow: "floating", clip: true }, [
      ui.col({ w: "full", maxH: 440, scrollY: true, pad: 14, gap: 12 }, children),
    ])

  function details(found: Explanation) {
    return [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        found.waiting ? lock() : mark(found.status),
        ui.text(found.title, { grow: 1, shrink: true, size: 13, weight: "semibold", truncate: true, color: "text-strong" }),
        ui.text(found.waiting ? wordsOf(language()).waiting : statusWord(found.status, language()), { size: 11, weight: "medium", noWrap: true, color: found.waiting ? "status-warning" : ink[found.status] }),
      ]),
      ui.text(found.summary, { w: "full", size: 13, wrap: true, selectable: true }),
      found.waiting
        ? ui.row({ w: "full", pad: 8, gap: 8, radius: 6, fill: "status-warning-bg", role: "alert" }, [
            ui.icon("lock", { size: 14, color: "status-warning" }),
            ui.text(found.waiting, { grow: 1, shrink: true, size: 12, wrap: true, selectable: true, color: "text-strong" }),
          ])
        : null,
      found.facts.length > 0 ? ui.text(found.facts.join("  ·  "), { w: "full", size: 11, wrap: true, color: "text-weak" }) : null,
      found.tokens
        ? ui.col({ w: "full", gap: 2 }, [
            ui.text(found.tokens.label, { w: "full", size: 11, wrap: true, weight: "semibold", color: "text-weak" }),
            tokenRow(found.tokens.counts, (value) => count(value, language())),
            found.tokens.note ? ui.text(found.tokens.note, { w: "full", size: 11, wrap: true, color: "text-weak" }) : null,
          ])
        : null,
      ...found.sections.map(section),
    ]
  }

  function section(part: Section) {
    const body =
      part.kind === "markdown"
        ? ui.markdown({ source: part.text, size: "small" })
        : part.kind === "code"
          ? ui.code({ w: "full", content: part.text, language: part.language, wrap: true })
          : ui.box({ w: "full", pad: 8, radius: 6, fill: "status-danger-bg" }, [
              ui.text(part.text, { w: "full", size: 12, wrap: true, selectable: true, color: "status-danger" }),
            ])
    return ui.col({ w: "full", gap: 4 }, [ui.text(part.label, { size: 11, weight: "semibold", color: "text-weak" }), body])
  }
})
