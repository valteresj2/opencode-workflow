import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import {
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
  wordsOf,
} from "./explain"
import type { Explanation, Section } from "./explain"
import { buildRequests, layout, totalTokens } from "./graph"
import type { Graph, Live, Node, Request, Status, Tokens } from "./graph"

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
  todowrite: "checklist",
}

/** Which box a popover explains. It is looked up again at each render, so an open popover follows a running call. */
interface Target {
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

  const open = () => Layout.OpenPanel(PANEL)
  const language = () => languageOf(App.Locale())

  function load(sessionId: string) {
    const version = (events[sessionId] ?? 0) + (events["*"] ?? 0)
    return Server.Resource(`/api/session/${Server.EncodeUri(sessionId)}/message?limit=${PAGE}&order=desc`, version)
  }
  // The server answers newest first.
  const requestsOf = (messages: any[]) => buildRequests(messages.slice().reverse(), live)

  ctx.AddPopover<Target>({
    id: DETAILS,
    title: "Workflow",
    width: POPOVER_W,
    render: (_view, props) => {
      const target = props.data
      if (!target) return null
      const messages = load(target.sessionId).json?.data
      const request = Array.isArray(messages) ? requestsOf(messages).find((item) => item.id === target.request) : undefined
      const found = request && explain(request, target)
      return card(found ? details(found) : [ui.text(wordsOf(language()).gone, { size: 12, color: "text-weak" })])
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
      const sessionId = props.sessionId
      const read = load(sessionId)
      const key = `${sessionId}:${read.generation}:${read.status}:${picked[sessionId] ?? ""}:${progress}:${Math.round(props.width)}:${language()}`
      const words = wordsOf(language())
      return view.Memo("workflow", key, () => {
        const messages = read.json?.data
        if (!Array.isArray(messages)) return notice(read.error ?? words.loading)
        const requests = requestsOf(messages)
        if (requests.length === 0) return notice(words.empty)
        const found = requests.findIndex((request) => request.id === picked[sessionId])
        const index = found === -1 ? requests.length - 1 : found
        const pick = (next: number) =>
          view.Handler(() => {
            // Picking the newest request goes back to following the session.
            picked[sessionId] = next >= requests.length - 1 ? undefined : requests[next].id
            changed.Fire()
          })
        return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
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
          ui.col({ w: "full", grow: 1, scrollY: true, scrollX: true }, [draw(layout(requests[index], props.width), requests[index], sessionId)]),
          ui.divider(),
          ui.row({ w: "full", px: 14, py: 6 }, [ui.text(words.hint, { size: 11, color: "text-weaker" })]),
        ])
      })
    },
  })

  function notice(text: string) {
    return ui.col({ w: "full", pad: 16 }, [ui.text(text, { size: 12, color: "text-weak" })])
  }

  function draw(graph: Graph, request: Request, sessionId: string) {
    return ui.canvas(
      {
        w: graph.width,
        h: graph.height,
        shapes: graph.edges.map((edge): CanvasOp => ({ kind: "polyline", points: edge.points, color: "border-strong", width: 1 })),
      },
      graph.nodes.map((node) => box(node, request, sessionId)),
    )
  }

  const mark = (status: Status) => ui.icon(statusIcon[status], { size: 14, color: ink[status], spin: status === "running" })

  function box(node: Node, request: Request, sessionId: string) {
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
    const target: Target = { sessionId, request: request.id, step: step?.id, tool: node.tool }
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
    const note = tool ? toolNote(tool, language()) : step ? stepNote(step, language()) : requestFacts(request, language()).join(" · ")
    const time = duration(tool ? tool.ms : step?.ms, language())
    const isRequest = node.kind === "request"
    return ui.row(
      {
        ...frame,
        label: `${title}, ${statusWord(node.status, language())}`,
        fill: isRequest ? "accent-subtle" : tint[node.status],
        hover: "surface-hover",
        border: node.status === "ok" ? "border-base" : ink[node.status],
      },
      [
        tool ? ui.icon(toolIcon[tool.name] ?? "cube", { size: 14, color: ink[node.status] }) : isRequest ? ui.icon("speech-bubble", { size: 16, color: "icon-strong" }) : mark(node.status),
        ui.col({ grow: 1, shrink: true, gap: 1 }, [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.text(title, { grow: 1, shrink: true, size: 12, weight: isRequest ? "semibold" : "medium", truncate: true, color: "text-strong" }),
            time && !isRequest ? ui.text(time, { size: 10, tabular: true, noWrap: true, color: "text-weaker" }) : null,
          ]),
          note ? ui.text(note, { w: "full", size: 11, mono: Boolean(tool), truncate: true, color: isRequest ? "text-base" : "text-weak" }) : null,
          tool ? null : tokenRow(isRequest ? totalTokens(request.steps) : step?.tokens, (value) => compact(value, language()), isRequest ? "text-base" : "text-weak"),
        ]),
        (tool && node.status === "running") || isRequest ? mark(node.status) : null,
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
        mark(found.status),
        ui.text(found.title, { grow: 1, shrink: true, size: 13, weight: "semibold", truncate: true, color: "text-strong" }),
        ui.text(statusWord(found.status, language()), { size: 11, weight: "medium", noWrap: true, color: ink[found.status] }),
      ]),
      ui.text(found.summary, { w: "full", size: 13, wrap: true, selectable: true }),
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
