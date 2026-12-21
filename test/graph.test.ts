import { describe, expect, test } from "bun:test"
import { branchNote, compact, duration, explainRequest, explainStep, explainTool, languageOf, stepNote, tokenCells, toolSentence, toolStatusOf, waitingAction, waitingBanner } from "../gui/explain"
import { branchOf, buildRequests, holdForBranches, detailOf, layout, linkChildren, markWaiting, MAX_SHAPES, totalTokens, waitingOf } from "../gui/graph"
import type { ToolGroup } from "../gui/graph"

const brief = (tools: ToolGroup[]) => tools.map(({ name, detail, status, count }) => ({ name, detail, status, count }))

const tool = (name: string, status = "completed") => ({ type: "tool", id: name, name, state: { status } })
const assistant = (id: string, content: unknown[], extra: Record<string, unknown> = {}) => ({
  type: "assistant",
  id,
  agent: "build",
  model: { id: "some-model", providerID: "p" },
  content,
  finish: "stop",
  ...extra,
})

describe("buildRequests", () => {
  test("starts a request at each user message and gives it the steps that follow", () => {
    const requests = buildRequests([
      { type: "user", id: "u1", text: "first" },
      assistant("a1", [tool("read"), tool("read"), tool("edit")]),
      assistant("a2", [{ type: "text", text: "done" }]),
      { type: "idle", id: "i1", outcome: "succeeded" },
      { type: "user", id: "u2", text: "second" },
      assistant("a3", [tool("bash", "running")], { finish: undefined }),
    ])
    expect(requests.map((request) => [request.text, request.status, request.outcome, request.steps.length])).toEqual([
      ["first", "ok", "succeeded", 2],
      ["second", "running", undefined, 1],
    ])
    expect(brief(requests[0].steps[0].tools)).toEqual([
      { name: "read", detail: "", status: "ok", count: 2 },
      { name: "edit", detail: "", status: "ok", count: 1 },
    ])
    expect(requests[1].steps[0]).toMatchObject({ status: "running", tools: [{ name: "bash", detail: "", status: "running", count: 1 }] })
  })

  test("keeps a failed call apart from the successful calls of the same tool", () => {
    const [request] = buildRequests([
      { type: "user", id: "u1", text: "x" },
      assistant("a1", [tool("read"), tool("read", "error"), tool("read")], { error: { message: "boom" } }),
      { type: "idle", id: "i1", outcome: "failed" },
    ])
    expect(request.status).toBe("error")
    expect(request.steps[0].status).toBe("error")
    expect(request.steps[0].tools.map((group) => [group.status, group.count])).toEqual([
      ["ok", 1],
      ["error", 1],
      ["ok", 1],
    ])
  })

  test("shows the calls inside a Code Mode execute, live while it runs", () => {
    const execute = (status: string, metadata?: object) => ({ type: "tool", id: "c1", name: "execute", state: { status, metadata } })
    const read = { tool: "read", status: "completed" }
    const tools = (part: object, live = {}) =>
      brief(buildRequests([{ type: "user", id: "u", text: "x" }, assistant("a", [part])], live)[0].steps[0].tools)
    expect(tools(execute("completed", { toolCalls: [read, read, { tool: "bash", status: "error" }] }))).toEqual([
      { name: "read", detail: "", status: "ok", count: 2 },
      { name: "bash", detail: "", status: "error", count: 1 },
    ])
    expect(tools(execute("completed", { toolCalls: [{ tool: "bash", status: "interrupted" }] }))).toEqual([
      { name: "bash", detail: "", status: "error", count: 1 },
    ])
    expect(tools(execute("running", {}))).toEqual([{ name: "execute", detail: "", status: "running", count: 1 }])
    expect(tools(execute("running", {}), { c1: { toolCalls: [{ tool: "bash", status: "running" }] } })).toEqual([
      { name: "bash", detail: "", status: "running", count: 1 },
    ])
    expect(tools(execute("completed", { toolCalls: [read], error: true }))).toEqual([
      { name: "read", detail: "", status: "ok", count: 1 },
      { name: "execute", detail: "", status: "error", count: 1 },
    ])
  })

  test("ends a request without an idle message at its final step, but not at a step that called tools", () => {
    const user = { type: "user", id: "u1", text: "x" }
    const called = assistant("a1", [tool("read")], { finish: "tool-calls" })
    expect(buildRequests([user, called])[0].status).toBe("running")
    expect(buildRequests([user, called, assistant("a2", [])])[0].status).toBe("ok")
    expect(buildRequests([user, called, assistant("a2", [], { finish: undefined, error: {} })])[0].status).toBe("error")
    expect(buildRequests([user])[0].status).toBe("running")
  })

  test("gives steps cut off from their user message a request of their own, and closes superseded requests", () => {
    const requests = buildRequests([assistant("a0", []), { type: "user", id: "u1", text: "next" }])
    expect(requests.map((request) => [request.id, request.status])).toEqual([
      ["before-a0", "ok"],
      ["u1", "running"],
    ])
  })
})

describe("tool details", () => {
  test("names the file, command or pattern, and nothing for an unknown or unfinished input", () => {
    expect(detailOf({ filePath: "C:\\work\\app\\render.yaml" })).toBe("render.yaml")
    expect(detailOf({ path: "/work/src/", pattern: "TODO" })).toBe("TODO")
    expect(detailOf({ path: "/work/src/" })).toBe("src")
    expect(detailOf({ command: "git  status\n&& ls", description: "d" })).toBe("git status && ls")
    expect(detailOf({ questions: [] })).toBe("")
    expect(detailOf('{"filePa')).toBe("")
    expect(detailOf(undefined)).toBe("")
    expect(detailOf({ command: "x".repeat(5000) }).length).toBe(120)
  })

  test("groups only calls on the same thing, also inside execute", () => {
    const read = (path: string) => ({ tool: "read", status: "completed", input: { path } })
    const part = { type: "tool", id: "c", name: "execute", state: { status: "completed", metadata: { toolCalls: [read("a.ts"), read("a.ts"), read("b.ts")] } } }
    const [request] = buildRequests([{ type: "user", id: "u", text: "x" }, assistant("a", [part])])
    expect(request.steps[0].tools.map((group) => [group.detail, group.count])).toEqual([["a.ts", 2], ["b.ts", 1]])
  })
})

describe("layout", () => {
  const request = buildRequests([
    { type: "user", id: "u1", text: "do   it\nnow" },
    assistant("a1", [tool("read"), tool("edit"), tool("bash"), tool("grep")]),
    assistant("a2", []),
    { type: "idle", id: "i1", outcome: "succeeded" },
  ])[0]

  test("draws the request, each step, each tool group and the outcome, inside the given width", () => {
    const graph = layout(request, 600)
    expect(graph.nodes.map((node) => node.kind)).toEqual(["request", "model", "step", "tool", "tool", "tool", "tool", "step", "end"])
    expect(graph.nodes[0].label).toBe("do it now")
    expect(graph.nodes[1].label).toBe("some-model")
    expect(graph.nodes[2].label).toBe("1 · build")
    for (const node of graph.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(0)
      expect(node.x + node.w).toBeLessThanOrEqual(graph.width)
      expect(node.y + node.h).toBeLessThanOrEqual(graph.height)
    }
    // One edge into each step, each tool and the outcome.
    expect(graph.edges.length).toBe(graph.nodes.filter((node) => node.kind !== "model").length - 1)
  })

  test("names the model without its vendor, and only where it changes", () => {
    const model = (id: string) => ({ model: { id } })
    const [mixed] = buildRequests([
      { type: "user", id: "u", text: "x" },
      assistant("a", [], model("deepseek/v4")),
      assistant("b", [], model("deepseek/v4")),
      assistant("c", [], model("other")),
    ])
    expect(layout(mixed, 600).nodes.slice(1).map((node) => node.label)).toEqual(["v4", "1 · build", "2 · build", "other", "3 · build"])
  })

  test("puts no two boxes on top of each other, in a wide and in a narrow pane", () => {
    for (const width of [900, 600, 300]) {
      const { nodes } = layout(request, width)
      for (let a = 0; a < nodes.length; a++)
        for (let b = a + 1; b < nodes.length; b++) {
          const apart =
            nodes[a].x + nodes[a].w <= nodes[b].x ||
            nodes[b].x + nodes[b].w <= nodes[a].x ||
            nodes[a].y + nodes[a].h <= nodes[b].y ||
            nodes[b].y + nodes[b].h <= nodes[a].y
          expect(apart).toBe(true)
        }
    }
  })

  test("stays under the canvas shape limit for a very long request and says it was cut", () => {
    const long = buildRequests([
      { type: "user", id: "u1", text: "long" },
      ...Array.from({ length: 400 }, (_, index) => assistant(`a${index}`, [tool("read"), tool("edit"), tool("bash")])),
    ])[0]
    const graph = layout(long, 800)
    expect(graph.truncated).toBe(true)
    expect(graph.nodes.length + graph.edges.length).toBeLessThanOrEqual(MAX_SHAPES + 2)
    expect(graph.nodes[graph.nodes.length - 1].label).toBe("400")
  })

  test("folds the tools past the per-step limit into one box", () => {
    const many = buildRequests([
      { type: "user", id: "u1", text: "many" },
      assistant("a1", Array.from({ length: 30 }, (_, index) => tool(`t${index}`))),
    ])[0]
    const graph = layout(many, 800)
    expect(graph.nodes.filter((node) => node.kind === "tool").length).toBe(24)
    expect(graph.nodes.find((node) => node.kind === "more")?.label).toBe("6")
  })
})

describe("explanations", () => {
  const call = (name: string, state: object, time = { created: 1000, completed: 3500 }) => ({ type: "tool", id: name, name, state, time })
  const request = buildRequests([
    { type: "user", id: "u", text: "arruma o deploy", time: { created: 0 } },
    assistant(
      "a",
      [
        { type: "reasoning", text: "preciso ver o arquivo" },
        { type: "text", text: "**Vou ler** o arquivo.\nDepois edito." },
        call("read", { status: "completed", input: { filePath: "/w/render.yaml" }, content: [{ type: "text", text: "services:" }], metadata: { display: { lineStart: 1, lineEnd: 80, totalLines: 80 } } }),
        call("edit", { status: "completed", input: { filePath: "/w/render.yaml" }, content: [{ type: "text", text: "ok" }], metadata: { diff: "-a\n+b", filediff: { additions: 2, deletions: 1 } } }),
        call("bash", { status: "completed", input: { command: "npm test" }, content: [{ type: "text", text: "\u001b[31mfail\u001b[0m" }], metadata: { exit: 1 } }),
        call("webfetch", { status: "error", input: { url: "https://x.dev" }, error: { type: "unknown", message: "404" } }),
        call("bash", { status: "running", input: { command: "npm run build" }, metadata: {} }, { created: 1 } as any),
      ],
      { finish: "tool-calls", time: { created: 500, completed: 65_500 }, tokens: { input: 1000, output: 20, reasoning: 5, cache: { read: 201_234, write: 7 } } },
    ),
    assistant("b", [{ type: "text", text: "Pronto." }], { time: { created: 65_500, completed: 70_000 } }),
  ])[0]
  const [read, edit, bash, fetch, build] = request.steps[0].tools

  test("say what each call did, is doing or failed to do, in both languages", () => {
    expect(toolSentence(read, "pt")).toBe("Leu render.yaml, linhas 1 a 80 de 80")
    expect(toolSentence(read, "en")).toBe("Read render.yaml, lines 1 to 80 of 80")
    expect(toolSentence(edit, "pt")).toBe("Editou render.yaml, +2 −1 linhas")
    expect(toolSentence(build, "pt")).toBe("Está executando um comando no terminal")
    expect(toolSentence(fetch, "pt")).toBe("Tentou abrir a página https://x.dev e falhou")
    expect(toolSentence({ name: "constructor", detail: "", status: "ok", count: 2 }, "en")).toBe("Used the tool constructor, 2 times in a row")
  })

  test("carry the command, its output without colors, a bad exit code, the change and the error", () => {
    const ran = explainTool(bash, "pt")
    expect(ran.summary).toContain("código 1")
    expect(ran.facts).toEqual(["2,5 s"])
    expect(ran.sections.map((section) => section.text)).toEqual(["npm test", "fail"])
    expect(explainTool(edit, "pt").sections.map((section) => section.text)).toEqual(["/w/render.yaml", "-a\n+b"])
    expect(explainTool(fetch, "pt").sections[0]).toEqual({ label: "Erro", text: "404", kind: "error" })
  })

  test("keep the end of a long output", () => {
    const long = explainTool({ name: "bash", detail: "x", status: "ok", count: 1, output: `${"a".repeat(9000)}END` }, "en").sections[0].text
    expect(long.length).toBeLessThan(4100)
    expect(long.endsWith("END")).toBe(true)
  })

  test("explain a step and a request from what the model said and did", () => {
    expect(stepNote(request.steps[0], "pt")).toBe("Está executando um comando no terminal")
    expect(stepNote({ ...request.steps[0], tools: [read] }, "pt")).toBe("Vou ler o arquivo.")
    const step = explainStep(request.steps[0], 0, "pt")
    expect(step.title).toBe("Etapa 1 · build")
    expect(step.summary).toBe("O modelo chamou 5 ferramentas nesta etapa.")
    expect(step.facts).toEqual(["1 min 5 s", "some-model"])
    expect(step.sections.map((section) => section.label)).toEqual(["O que o modelo disse", "O que foi feito", "O que o modelo pensou"])
    const whole = explainRequest(request, "pt")
    expect(whole.summary).toBe("Terminou: 2 etapas, 5 chamadas de ferramentas.")
    expect(whole.facts).toEqual(["1 min 10 s"])
    expect(whole.sections.map((section) => section.text)).toEqual(["arruma o deploy", "- render.yaml", "Pronto."])
  })

  test("count input, output and cache of a step, its calls and the whole request", () => {
    const first = { input: 1000, output: 25, reasoning: 5, cacheRead: 201_234, cacheWrite: 7 }
    expect(request.steps[0].tokens).toEqual(first)
    expect(tokenCells(request.steps[0].tokens)).toEqual([["Input", 1000], ["Output", 25], ["Cache read", 201_234], ["Cache write", 7]])
    expect(explainStep(request.steps[0], 0, "pt").tokens).toEqual({ label: "Tokens desta etapa", counts: first, note: "5 do output foram de raciocínio." })
    expect(explainTool(read, "pt", request.steps[0]).tokens?.counts).toEqual(first)
    expect(explainTool(read, "pt").tokens).toBeUndefined()
    // The second step has no count, as while it runs: the total is what is known so far.
    expect(explainRequest(request, "pt").tokens?.counts).toEqual(first)
    expect(totalTokens([request.steps[0], request.steps[0]])).toEqual({ input: 2000, output: 50, reasoning: 10, cacheRead: 402_468, cacheWrite: 14 })
    expect(totalTokens([])).toBeUndefined()
    expect([0, 950, 1234, 9_960, 201_472, 999_700, 3_400_000].map((value) => compact(value, "pt"))).toEqual(["0", "950", "1,2k", "10k", "201k", "1,0M", "3,4M"])
  })

  test("formats times and picks the language", () => {
    expect([undefined, 40, 59_700, 3_720_000].map((ms) => duration(ms, "en"))).toEqual(["", "40 ms", "1 min 0 s", "1 h 2 min"])
    expect(["br", "pt-BR", "en", "de"].map(languageOf)).toEqual(["pt", "pt", "en", "en"])
  })
})

describe("subagents", () => {
  // As OpenCode stores them: a `subagent` call keeps its session's id and returns while the session still runs.
  const parent = buildRequests([
    { type: "user", id: "u1", text: "Find the greeting", time: { created: 0 } },
    {
      type: "assistant",
      id: "a1",
      finish: "tool-calls",
      time: { created: 0, completed: 1500 },
      content: [
        { type: "tool", id: "t1", name: "subagent", state: { status: "completed", input: { agent: "explore", description: "Find the greeting", prompt: "Look in a.txt" }, metadata: { sessionID: "ses_child1", status: "running" } } },
        { type: "tool", id: "t2", name: "subagent", state: { status: "completed", input: { agent: "general", description: "Find the greeting", prompt: "Again" }, metadata: { sessionID: "ses_child2" } } },
        {
          type: "tool",
          id: "t3",
          name: "execute",
          state: {
            status: "completed",
            input: { code: "await agent(...)" },
            metadata: { toolCalls: [
              { tool: "agent", status: "completed", input: { prompt: "first", agent: "explore" } },
              { tool: "agent", status: "completed", input: { prompt: "second", label: "reader", agent: "explore" } },
            ] },
          },
        },
      ],
    },
  ])
  const calls = parent[0].steps[0].tools
  const child = buildRequests([
    { type: "user", id: "c-u", text: "Look in a.txt", time: { created: 2000 } },
    { type: "assistant", id: "c-a", finish: "tool-calls", time: { created: 2000, completed: 3000 }, tokens: { input: 100, output: 10, cache: { read: 50, write: 0 } }, content: [{ type: "tool", id: "c-t", name: "read", state: { status: "completed", input: { path: "a.txt" } } }] },
    { type: "assistant", id: "c-b", finish: "stop", time: { created: 3000, completed: 4500 }, tokens: { input: 20, output: 5, cache: { read: 150, write: 0 } }, content: [{ type: "text", text: "The greeting is in a.txt." }] },
    { type: "idle", id: "c-i", outcome: "succeeded" },
  ])

  test("link each call to its session: stored, else by label, else by order", () => {
    expect(calls.map((tool) => tool.name)).toEqual(["subagent", "subagent", "agent", "agent"])
    expect(calls[2].detail).toBe("")
    expect(calls[3].detail).toBe("reader")
    // The labelled child was made last, yet the label finds it; the other takes the oldest one left.
    linkChildren(parent, [{ id: "ses_child1", title: "Find the greeting" }, { id: "ses_child2" }, { id: "ses_first", title: "first" }, { id: "ses_reader", title: "reader" }])
    expect(calls.map((tool) => tool.child)).toEqual(["ses_child1", "ses_child2", "ses_first", "ses_reader"])
    const fresh = buildRequests([{ type: "user", id: "u", text: "x" }, { type: "assistant", id: "a", content: [{ type: "tool", id: "t", name: "execute", state: { status: "completed", metadata: { toolCalls: [{ tool: "agent", status: "completed", input: { prompt: "p", label: "reader" } }] } } }] }])
    linkChildren(fresh, [{ id: "ses_other", title: "other" }, { id: "ses_reader", title: "reader" }])
    expect(fresh[0].steps[0].tools[0].child).toBe("ses_reader")
  })

  test("show how the subagent's session is doing, not the call that started it", () => {
    const tool = calls[0]
    expect(toolStatusOf(tool)).toBe("ok")
    tool.branch = branchOf({ id: "ses_child1", title: "Find the greeting" }, child.slice(0, 1).map((request) => ({ ...request, status: "running" as const })))
    expect(toolStatusOf(tool)).toBe("running")
    expect(explainTool(tool, "pt").summary).toBe("Um subagente está trabalhando em: Find the greeting.")
    tool.branch = branchOf({ id: "ses_child1", title: "Find the greeting" }, child)
    expect(toolStatusOf(tool)).toBe("ok")
    expect(branchNote(tool, "pt")).toBe("explore · 2 etapas · Find the greeting")
    const said = explainTool(tool, "pt")
    expect(said.title).toBe("subagent · agente explore")
    expect(said.summary).toBe("Passou uma tarefa a um subagente: Find the greeting.")
    expect(said.facts).toEqual(["O subagente fez 2 etapas e 1 chamada de ferramenta", "2,5 s"])
    expect(said.tokens?.counts).toEqual({ input: 120, output: 15, reasoning: 0, cacheRead: 200, cacheWrite: 0 })
    expect(said.sections.map((section) => section.label)).toEqual(["Objetivo", "Tarefa", "O que o subagente fez", "Resposta do subagente"])
    expect(said.sections[2].text).toBe("- Leu a.txt")
    expect(said.sections[3].text).toBe("The greeting is in a.txt.")
    expect(explainTool(calls[1], "en").facts).toEqual(["Its session has not been found yet"])
  })

  test("keep the request running while a subagent works, and leave out the call's own answer", () => {
    const requests = buildRequests([
      { type: "user", id: "u", text: "x" },
      { type: "assistant", id: "a", finish: "stop", content: [{ type: "tool", id: "t", name: "subagent", state: { status: "completed", input: { description: "d" }, content: [{ type: "text", text: "The subagent is working in the background" }], metadata: { sessionID: "ses_1" } } }] },
      { type: "idle", id: "i", outcome: "succeeded" },
    ])
    expect(requests[0].status).toBe("ok")
    const tool = requests[0].steps[0].tools[0]
    tool.branch = { id: "ses_1", title: "d", status: "running", requests: [] }
    holdForBranches(requests)
    expect(requests[0].status).toBe("running")
    expect(requests[0].outcome).toBeUndefined()
    expect(explainTool(tool, "en").sections.map((section) => section.label)).toEqual(["Purpose"])
  })

  test("never fold two subagents into one box", () => {
    const twice = buildRequests([{ type: "user", id: "u", text: "x" }, { type: "assistant", id: "a", content: [1, 2].map((n) => ({ type: "tool", id: `t${n}`, name: "subagent", state: { status: "completed", input: { description: "Same" }, metadata: { sessionID: `ses_${n}` } } })) }])
    expect(twice[0].steps[0].tools.map((tool) => tool.count)).toEqual([1, 1])
  })
})

describe("permissions", () => {
  // As `GET /api/session/:id/permission` lists them: the call that asks is named by its tool part's id.
  const ask = (sessionID: string, id: string, action = "read", resources = [".env"]) => ({ id: `per_${id}`, sessionID, action, resources, save: ["*"], source: { type: "tool", messageID: "m", id } })
  const waitingSession = () =>
    buildRequests([
      { type: "user", id: "u1", text: "Read the env", time: { created: 0 } },
      { type: "assistant", id: "a1", time: { created: 0 }, content: [
        { type: "tool", id: "p1", name: "read", state: { status: "completed", input: { path: "a.txt" } } },
        { type: "tool", id: "p8", name: "read", state: { status: "running", input: { path: ".env" } } },
      ] },
      // opencode writes no idle message while it waits, but an older session could end on one.
      { type: "idle", id: "i1", outcome: "succeeded" },
    ])

  test("mark the call that asked, the step and the request, and keep the request running", () => {
    const requests = waitingSession()
    markWaiting(requests, "ses_p", [ask("ses_p", "p8")])
    const [first, second] = requests[0].steps[0].tools
    expect(first.waiting).toBeUndefined()
    expect(second.waiting).toEqual({ sessionId: "ses_p", action: "read", resources: [".env"] })
    expect(requests[0].waiting).toHaveLength(1)
    expect(requests[0].status).toBe("running")
    expect(requests[0].outcome).toBeUndefined()
  })

  test("nothing pending changes nothing", () => {
    const requests = waitingSession()
    markWaiting(requests, "ses_p", [])
    expect(requests[0].waiting).toBeUndefined()
    expect(requests[0].status).toBe("ok")
  })

  test("a call inside execute: the one still running waits", () => {
    const requests = buildRequests([
      { type: "user", id: "u1", text: "x" },
      { type: "assistant", id: "a1", content: [{ type: "tool", id: "e1", name: "execute", state: { status: "running", input: { code: "" }, metadata: { toolCalls: [
        { tool: "read", status: "completed", input: { path: "a.txt" } },
        { tool: "read", status: "running", input: { path: ".env" } },
      ] } } }] },
    ])
    markWaiting(requests, "s", [ask("s", "e1")])
    const tools = requests[0].steps[0].tools
    expect(tools.map((tool) => Boolean(tool.waiting))).toEqual([false, true])
  })

  test("a permission whose call is not found still waits on the request", () => {
    const requests = waitingSession()
    markWaiting(requests, "s", [{ sessionID: "s", action: "bash", resources: ["ls"] }])
    expect(requests[0].steps[0].tools.some((tool) => tool.waiting)).toBe(false)
    expect(requests[0].waiting?.[0].action).toBe("bash")
  })

  test("a subagent that waits makes its call and the parent's request wait", () => {
    const child = waitingSession()
    markWaiting(child, "ses_c", [ask("ses_c", "p8")])
    const parent = buildRequests([
      { type: "user", id: "u", text: "x" },
      { type: "assistant", id: "a", finish: "tool-calls", content: [{ type: "tool", id: "t", name: "subagent", state: { status: "completed", input: { agent: "explore", prompt: "p" }, metadata: { sessionID: "ses_c" } } }] },
      { type: "idle", id: "i", outcome: "succeeded" },
    ])
    const call = parent[0].steps[0].tools[0]
    call.branch = branchOf({ id: "ses_c" }, child)
    holdForBranches(parent)
    markWaiting(parent, "ses_p", [])
    expect(waitingOf(call)?.sessionId).toBe("ses_c")
    expect(parent[0].waiting?.[0].sessionId).toBe("ses_c")
    expect(parent[0].status).toBe("running")
    expect(waitingBanner(parent[0].waiting![0], "ses_p", "pt")).toBe("O subagente aguarda sua permissão: ler .env")
    expect(waitingBanner(parent[0].waiting![0], "ses_c", "en")).toBe("Waiting for your permission: read .env")
    expect(explainTool(call, "pt").waiting).toContain("O subagente está esperando você permitir ler .env.")
    expect(explainRequest(parent[0], "pt").waiting).toContain("Responda o pedido na conversa")
  })

  test("name actions in words, and an unknown one as it is", () => {
    expect(waitingAction({ sessionId: "s", action: "bash", resources: ["git push"] }, "pt")).toBe("rodar git push")
    expect(waitingAction({ sessionId: "s", action: "external_directory", resources: ["C:/x/*"] }, "en")).toBe("work outside the project, in C:/x/*")
    expect(waitingAction({ sessionId: "s", action: "mcp_tool", resources: ["*"] }, "en")).toBe("mcp_tool")
  })

  test("say why a call failed when the user declined it, a rule blocked it, or execute does not tell", () => {
    const failed = (error: unknown) => buildRequests([{ type: "user", id: "u", text: "x" }, { type: "assistant", id: "a", content: [{ type: "tool", id: "t", name: "read", state: { status: "error", input: { path: ".env" }, error } }] }])[0].steps[0].tools[0]
    expect(explainTool(failed({ type: "aborted", message: "The user declined this tool call" }), "pt").summary).toContain("Você negou esta chamada")
    expect(explainTool(failed({ message: "Permission denied: read" }), "en").summary).toContain("A permission rule")
    expect(explainTool(failed({ message: "ENOENT" }), "en").summary).not.toContain("permission")
    const inner = buildRequests([{ type: "user", id: "u", text: "x" }, { type: "assistant", id: "a", content: [{ type: "tool", id: "e", name: "execute", state: { status: "completed", metadata: { toolCalls: [{ tool: "read", status: "error", input: { path: ".env" } }] } } }] }])[0].steps[0].tools[0]
    expect(explainTool(inner, "pt").summary).toContain("O opencode não grava por que")
  })
})
