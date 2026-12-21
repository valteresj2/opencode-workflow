// Turns a session's messages into one workflow per user request, and lays a workflow out as boxes and edges.
// Pure: no host API, so it runs under `bun test` as well as inside OpenCode Desktop.

export type Status = "running" | "ok" | "error"

/** As the provider counted them. `input` leaves out what came from or went to the cache; `output` includes reasoning. */
export interface Tokens {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

export interface ToolGroup {
  name: string
  /** What the call worked on: a file name, a command, a pattern. Empty when its input names nothing known. */
  detail: string
  status: Status
  /** Consecutive calls that would read the same are one group; what follows is the newest one's, save the time. */
  count: number
  input?: any
  /** What the call answered, as text. Calls inside `execute` do not store theirs. */
  output?: string
  error?: string
  metadata?: any
  /** How long the calls took together. */
  ms?: number
  /** For a call that started a subagent: its session, and what that session did once it was read. */
  child?: string
  branch?: Branch
  /** The tool parts the group came from. A call inside `execute` has the part of the `execute` that ran it. */
  parts?: string[]
  /** Set while opencode waits for the user to allow this call. */
  waiting?: Waiting
  /** Run by a program in `execute`, which stores neither its output nor why it failed. */
  inner?: boolean
}

/** A permission opencode asked the user for, as `GET /api/session/:id/permission` lists it. */
export interface Waiting {
  /** Which session asked: a subagent's, when its call waits. */
  sessionId: string
  /** What the call wants to do, as in `read`, `edit` or `bash`, and on what. */
  action: string
  resources: string[]
}

/** The pending permission list, as the server returns it. */
export interface Pending {
  sessionID?: string
  action?: string
  resources?: string[]
  source?: { type?: string; id?: string }
}

/** A subagent's own session, read for the call that started it. */
export interface Branch {
  id: string
  title: string
  status: Status
  requests: Request[]
  /** What the subagent, or one it started, waits for the user to allow. */
  waiting: Waiting[]
}

/** A session the server lists as a child of another. */
export interface ChildSession {
  id: string
  title?: string
}

/** The tools that start a subagent: `subagent` (`task` in older versions), and `agent()` inside `execute`. */
export const SUBAGENT_TOOLS = new Set(["subagent", "task", "agent"])

export interface Step {
  id: string
  agent: string
  model: string
  status: Status
  /** The model stopped here rather than to run tools, so no step has to follow. */
  final: boolean
  tools: ToolGroup[]
  /** What the model said, and what it thought, in this step. */
  text: string
  reasoning: string
  error?: string
  ms?: number
  /** Unset while the step runs. Counted for the whole step: no call has a count of its own. */
  tokens?: Tokens
}

export interface Request {
  id: string
  text: string
  status: Status
  /** Set once the session went idle after this request. */
  outcome?: "succeeded" | "failed" | "interrupted"
  steps: Step[]
  created?: number
  ms?: number
  /** What the request waits for the user to allow, in its own calls and in the subagents they started. */
  waiting?: Waiting[]
}

export interface Node {
  /** `model` is a caption without a box. */
  kind: "request" | "model" | "step" | "tool" | "end" | "more"
  label: string
  /** The step this box belongs to, and the tool group within it. */
  step?: number
  tool?: number
  status: Status
  x: number
  y: number
  w: number
  h: number
}

export interface Edge {
  /** Points of a polyline, as `[x, y]`. */
  points: number[][]
}

export interface Graph {
  nodes: Node[]
  edges: Edge[]
  width: number
  height: number
  /** The canvas limits cut the drawing short. */
  truncated: boolean
}

type Message = Record<string, any>
/** The latest progress metadata of each running tool call, by call id. */
export type Live = Record<string, any>

const toolStatus = (state: any): Status =>
  state?.status === "completed" ? "ok" : state?.status === "error" || state?.status === "interrupted" ? "error" : "running"

const stepStatus = (message: Message): Status => {
  if (message.error) return "error"
  if (message.finish || message.time?.completed) return "ok"
  return "running"
}

/** Times are epoch milliseconds; a step still running has no end. */
const elapsed = (from: unknown, to: unknown) => (typeof from === "number" && typeof to === "number" ? to - from : undefined)

const tokensOf = (tokens: any): Tokens | undefined =>
  tokens
    ? {
        input: tokens.input ?? 0,
        output: (tokens.output ?? 0) + (tokens.reasoning ?? 0),
        reasoning: tokens.reasoning ?? 0,
        cacheRead: tokens.cache?.read ?? 0,
        cacheWrite: tokens.cache?.write ?? 0,
      }
    : undefined

/** What the steps counted so far add up to. */
export function totalTokens(steps: readonly Step[]): Tokens | undefined {
  const counted = steps.flatMap((step) => (step.tokens ? [step.tokens] : []))
  if (counted.length === 0) return undefined
  const sum = (key: keyof Tokens) => counted.reduce((total, tokens) => total + tokens[key], 0)
  return { input: sum("input"), output: sum("output"), reasoning: sum("reasoning"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite") }
}

const errorOf = (error: any): string | undefined =>
  error ? (typeof error === "string" ? error : typeof error.message === "string" ? error.message : String(error.type ?? "")) || undefined : undefined

function textOf(content: unknown, type = "text"): string {
  if (!Array.isArray(content)) return ""
  return content
    .filter((part) => part?.type === type && typeof part.text === "string")
    .map((part) => part.text.trim())
    .filter((text) => text !== "")
    .join("\n\n")
}

const DETAIL_MAX = 120
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/** The part of a call's input that tells it from the next one. Older sessions spell some names differently. */
export function detailOf(input: any): string {
  // While the model is still writing the call, its input is a piece of JSON text.
  if (!input || typeof input !== "object") return ""
  const text = (...keys: string[]) => keys.map((key) => input[key]).find((value) => typeof value === "string" && value.trim() !== "")
  const file = text("filePath", "path")
  const found = text("command", "pattern", "url", "query") ?? (file && basename(file)) ?? text("description", "label", "name", "id")
  return found ? found.trim().replace(/\s+/g, " ").slice(0, DETAIL_MAX) : ""
}

/**
 * The calls a tool part stands for. Code Mode runs tools inside one `execute` call and lists them in its metadata, so
 * those are shown instead of it. `live` holds the metadata of calls still running, which the stored message lacks.
 */
function callsOf(part: any, live: Live): Omit<ToolGroup, "count">[] {
  const state = part.state
  const name = typeof part.name === "string" ? part.name : "tool"
  const own: Omit<ToolGroup, "count"> = {
    name,
    detail: detailOf(state?.input),
    status: toolStatus(state),
    input: state?.input,
    output: textOf(state?.content) || (typeof state?.metadata?.output === "string" ? state.metadata.output : ""),
    error: errorOf(state?.error),
    metadata: state?.metadata,
    ms: elapsed(part.time?.ran ?? part.time?.created, part.time?.completed),
    child: SUBAGENT_TOOLS.has(name) ? childOf(state?.metadata) : undefined,
    parts: typeof part.id === "string" ? [part.id] : undefined,
  }
  const metadata = (own.status === "running" ? live[part.id] : undefined) ?? part.state?.metadata
  if (name !== "execute" || !Array.isArray(metadata?.toolCalls)) return [own]
  const inner = metadata.toolCalls.map((call: any) => ({
    name: typeof call?.tool === "string" ? call.tool : "tool",
    detail: detailOf(call?.input),
    status: toolStatus(call),
    input: call?.input,
    metadata: call?.metadata,
    child: SUBAGENT_TOOLS.has(call?.tool) ? childOf(call?.metadata) : undefined,
    parts: own.parts,
    inner: true,
  }))
  // A program that failed outside its calls completes with `error` set, and no call shows it.
  const failed = own.status === "error" || metadata.error === true
  if (failed) return [...inner, { ...own, detail: "", status: "error" as const }]
  return inner.length === 0 ? [own] : inner
}

const childOf = (metadata: any) => (typeof metadata?.sessionID === "string" && metadata.sessionID !== "" ? metadata.sessionID : undefined)

function groupTools(content: unknown, live: Live): ToolGroup[] {
  const groups: ToolGroup[] = []
  if (!Array.isArray(content)) return groups
  for (const call of content.filter((part) => part?.type === "tool").flatMap((part) => callsOf(part, live))) {
    const last = groups[groups.length - 1]
    // Each subagent is a session of its own, so two of them are never one group.
    if (last && last.name === call.name && last.detail === call.detail && last.status === call.status && !SUBAGENT_TOOLS.has(call.name)) {
      const ms = last.ms === undefined ? call.ms : last.ms + (call.ms ?? 0)
      const parts = [...new Set([...(last.parts ?? []), ...(call.parts ?? [])])]
      Object.assign(last, call, { count: last.count + 1, ms, parts })
      continue
    }
    groups.push({ ...call, count: 1 })
  }
  return groups
}

/** `messages` in the order they happened. Every user message starts a request; the steps after it belong to it. */
export function buildRequests(messages: readonly Message[], live: Live = {}): Request[] {
  const requests: Request[] = []
  for (const message of messages) {
    if (!message || typeof message !== "object") continue
    const current = requests[requests.length - 1]
    if (message.type === "user") {
      requests.push({
        id: String(message.id),
        text: typeof message.text === "string" ? message.text : "",
        status: "running",
        steps: [],
        created: typeof message.time?.created === "number" ? message.time.created : undefined,
      })
      continue
    }
    if (message.type === "assistant") {
      // Steps before the first user message in the page (an older request cut by paging) get a request of their own.
      const target = current ?? requests[requests.push({ id: `before-${message.id}`, text: "", status: "running", steps: [] }) - 1]
      target.steps.push({
        id: String(message.id),
        agent: typeof message.agent === "string" ? message.agent : "",
        model: typeof message.model?.id === "string" ? message.model.id : "",
        status: stepStatus(message),
        final: Boolean(message.error) || (typeof message.finish === "string" && message.finish !== "tool-calls"),
        tools: groupTools(message.content, live),
        text: textOf(message.content),
        reasoning: textOf(message.content, "reasoning"),
        error: errorOf(message.error),
        ms: elapsed(message.time?.created, message.time?.completed),
        tokens: tokensOf(message.tokens),
      })
      const ended = message.time?.completed
      target.ms = elapsed(target.created ?? message.time?.created, ended) ?? target.ms
      target.created ??= message.time?.created
      continue
    }
    if (message.type === "idle" && current && !current.outcome) {
      current.outcome = message.outcome
      current.status = message.outcome === "succeeded" ? "ok" : "error"
    }
  }
  // Only the last request can still be running: a newer user message means the earlier ones ended.
  requests.forEach((request, index) => {
    if (request.status !== "running") return
    const last = request.steps[request.steps.length - 1]
    // Sessions from older versions have no idle message, so a final step ends a request too.
    if (last?.final) request.status = last.status
    else if (index < requests.length - 1) request.status = "ok"
  })
  return requests
}

/**
 * Gives each call that started a subagent the id of its session. A `subagent` call stores it; `agent()` inside
 * `execute` does not, so its session is found by the label it was given, which becomes the session's title, else
 * by order: the children are listed oldest first, as their calls were made.
 */
export function linkChildren(requests: readonly Request[], children: readonly ChildSession[]): void {
  const calls = requests.flatMap((request) => request.steps.flatMap((step) => step.tools)).filter((tool) => SUBAGENT_TOOLS.has(tool.name))
  const known = new Set(calls.flatMap((tool) => (tool.child ? [tool.child] : [])))
  const free = children.filter((child) => !known.has(child.id))
  const take = (index: number) => (index === -1 ? undefined : free.splice(index, 1)[0]?.id)
  for (const tool of calls.filter((tool) => !tool.child)) {
    const label = typeof tool.input?.label === "string" ? tool.input.label : undefined
    // A call still being written has not started its session.
    if (tool.status === "running" && !tool.input) continue
    tool.child = take(label ? free.findIndex((child) => child.title === label) : -1) ?? take(free.length > 0 ? 0 : -1)
  }
}

/**
 * A request is not over while a subagent it started still works: the session goes idle after starting one, and
 * goes on when its answer comes back.
 */
export function holdForBranches(requests: Request[]): void {
  for (const request of requests) {
    const waiting = request.steps.some((step) => step.tools.some((tool) => tool.branch?.status === "running"))
    if (!waiting) continue
    request.status = "running"
    request.outcome = undefined
  }
}

/** Where a subagent's session stands: running while its last request runs. */
export function branchOf(child: ChildSession, requests: Request[]): Branch {
  const last = requests[requests.length - 1]
  return { id: child.id, title: child.title ?? "", status: last ? last.status : "running", requests, waiting: last?.waiting ?? [] }
}

/** What a box waits for: its own call's permission, else the first one its subagent waits for. */
export const waitingOf = (tool: ToolGroup): Waiting | undefined => tool.waiting ?? tool.branch?.waiting[0]

/**
 * Puts each pending permission of a session on the call that asked for it, and sums up on each request what its
 * calls and their subagents wait for. Run it after the subagents' branches are set: a branch brings its own.
 * A permission whose call is not found, as when it is still being written, goes on the newest request.
 */
export function markWaiting(requests: readonly Request[], sessionId: string, pending: readonly Pending[]): void {
  const tools = requests.flatMap((request) => request.steps.flatMap((step) => step.tools))
  for (const item of pending) {
    if (typeof item?.action !== "string") continue
    const waiting: Waiting = { sessionId: item.sessionID ?? sessionId, action: item.action, resources: Array.isArray(item.resources) ? item.resources : [] }
    const id = item.source?.id
    const found = id ? tools.filter((tool) => tool.parts?.includes(id)) : []
    // Inside `execute`, the call that asks is the one still running.
    const tool = found.findLast((tool) => tool.status === "running") ?? found[found.length - 1]
    if (tool) tool.waiting = waiting
    if (!tool && requests.length > 0) {
      const last = requests[requests.length - 1]
      last.waiting = [...(last.waiting ?? []), waiting]
    }
  }
  for (const request of requests) {
    const own = request.steps.flatMap((step) => step.tools.flatMap((tool) => (tool.waiting ? [tool.waiting] : tool.branch?.waiting ?? [])))
    const all = [...(request.waiting ?? []), ...own]
    request.waiting = all.length > 0 ? all : undefined
    // A session that waits for the user has not finished, whatever its last message says.
    if (request.waiting) {
      request.status = "running"
      request.outcome = undefined
    }
  }
}

const PAD = 16
const GAP = 10
const ROW_GAP = 20
const REQUEST_H = 88
const NODE_H = 80
const STEP_W = 290
const TOOL_W = 220
const MODEL_H = 16
const TOOL_H = 44
const END_H = 28
const TOOL_GAP = 8
/** Boxes and edges together. `ui.canvas` allows 2,048 shapes, and each box is several elements of its own. */
export const MAX_SHAPES = 800
const MAX_TOOLS_PER_STEP = 24

export const stepLabel = (step: Step, index: number) =>
  [`${index + 1}`, step.agent].filter((part) => part !== "").join(" · ")

/** A model id can carry its vendor, as in "deepseek/deepseek-v4": the name is what tells models apart. */
export const modelLabel = (model: string) => model.slice(model.lastIndexOf("/") + 1)

/** Lays one request out top to bottom: the request, its steps down a spine, each step's tools beside it. */
export function layout(request: Request, width: number): Graph {
  const nodes: Node[] = []
  const edges: Edge[] = []
  const full = Math.max(width, 240)
  const inner = full - PAD * 2
  // In a narrow pane the tools go under their step instead of beside it.
  const beside = inner >= STEP_W + 28 + TOOL_W
  const toolsX = beside ? PAD + STEP_W + 28 : PAD + 28
  const room = full - PAD - toolsX
  const perRow = Math.max(1, Math.floor((room + TOOL_GAP) / (TOOL_W + TOOL_GAP)))
  const toolW = Math.min(TOOL_W, room)
  const spine = PAD + 20
  const shapes = () => nodes.length + edges.length
  let truncated = false

  nodes.push({
    kind: "request",
    label: request.text.trim() === "" ? "(no prompt text)" : request.text.trim().replace(/\s+/g, " "),
    status: request.status,
    x: PAD,
    y: PAD,
    w: inner,
    h: REQUEST_H,
  })
  let y = PAD + REQUEST_H
  let from = y
  let model = ""

  for (let index = 0; index < request.steps.length; index++) {
    const step = request.steps[index]
    const shown = step.tools.slice(0, MAX_TOOLS_PER_STEP)
    const hidden = step.tools.length - shown.length
    const cells = shown.length + (hidden > 0 ? 1 : 0)
    // The model is named where it changes, not on every step.
    const changed = step.model !== "" && step.model !== model
    // A step costs its box, its edge, its model's caption, and a box and an edge for each tool.
    if (shapes() + 3 + cells * 2 > MAX_SHAPES) {
      truncated = true
      break
    }
    const top = y + ROW_GAP + (changed ? MODEL_H : 0)
    edges.push({ points: [[spine, from], [spine, top]] })
    if (changed) {
      model = step.model
      nodes.push({ kind: "model", label: modelLabel(model), status: "ok", x: spine + 10, y: top - MODEL_H - 5, w: full - PAD - spine - 10, h: MODEL_H })
    }
    nodes.push({ kind: "step", label: stepLabel(step, index), step: index, status: step.status, x: PAD, y: top, w: Math.min(STEP_W, inner), h: NODE_H })

    const toolsTop = beside ? top : top + NODE_H + TOOL_GAP
    for (let cell = 0; cell < cells; cell++) {
      const tool = shown[cell]
      const column = cell % perRow
      const row = Math.floor(cell / perRow)
      const x = toolsX + column * (toolW + TOOL_GAP)
      const ty = toolsTop + row * (TOOL_H + TOOL_GAP)
      const middle = ty + TOOL_H / 2
      nodes.push({
        kind: tool ? "tool" : "more",
        label: tool ? tool.name : String(hidden),
        step: index,
        tool: tool ? cell : undefined,
        status: tool ? tool.status : "ok",
        x,
        y: ty,
        w: toolW,
        h: TOOL_H,
      })
      if (column > 0) {
        edges.push({ points: [[x - TOOL_GAP, middle], [x, middle]] })
        continue
      }
      // The first tool of a row hangs off the step: straight across on the step's own row, an elbow below it.
      const elbow = toolsX - 14
      edges.push(
        beside && row === 0
          ? { points: [[PAD + Math.min(STEP_W, inner), middle], [x, middle]] }
          : beside
            ? { points: [[elbow, toolsTop + TOOL_H / 2], [elbow, middle], [x, middle]] }
            : { points: [[spine, top + NODE_H], [spine, middle], [x, middle]] },
      )
    }
    const rows = Math.ceil(cells / perRow)
    const toolsBottom = rows === 0 ? top : toolsTop + rows * (TOOL_H + TOOL_GAP) - TOOL_GAP
    from = top + NODE_H
    y = Math.max(top + NODE_H, toolsBottom)
  }

  if (truncated || request.outcome) {
    const top = y + ROW_GAP
    edges.push({ points: [[spine, from], [spine, top]] })
    nodes.push({
      kind: truncated ? "more" : "end",
      label: truncated ? String(request.steps.length) : String(request.outcome),
      status: truncated ? "ok" : request.status,
      x: PAD,
      y: top,
      w: Math.min(truncated ? TOOL_W : STEP_W, inner),
      h: END_H,
    })
    y = top + END_H
  }

  return { nodes, edges, width: full, height: y + PAD + GAP, truncated }
}
