// Says in words what each box of a workflow did or is doing. Pure, like graph.ts.
// Everything comes from what the session stored: no model is asked.
import { SUBAGENT_TOOLS, totalTokens } from "./graph"
import type { Branch, Request, Status, Step, Tokens, ToolGroup, Waiting } from "./graph"

export type Language = "en" | "pt"
/** The app's ids for Portuguese are `br` and, in other builds, `pt` or `pt-BR`. */
export const languageOf = (locale: string): Language => (/^(br|pt)/i.test(locale) ? "pt" : "en")

export interface Section {
  label: string
  text: string
  kind: "markdown" | "code" | "error"
  language?: string
}

export interface Explanation {
  title: string
  status: Status
  /** One or two sentences: what it did, is doing, or failed to do. */
  summary: string
  /** Short facts, such as how long it took. */
  facts: string[]
  /** A step's count, also shown for its calls, which have none of their own. */
  tokens?: { label: string; counts: Tokens; note?: string }
  sections: Section[]
  /** Set while opencode waits for the user to allow something it does. */
  waiting?: string
}

/** Done, doing, tried. `{x}` is what the call worked on. */
type Verbs = [done: string, doing: string, tried: string]

const VERBS: Record<Language, Record<string, Verbs>> = {
  en: {
    read: ["Read {x}", "Reading {x}", "Tried to read {x}"],
    create: ["Created {x}", "Creating {x}", "Tried to create {x}"],
    write: ["Wrote {x}", "Writing {x}", "Tried to write {x}"],
    edit: ["Edited {x}", "Editing {x}", "Tried to edit {x}"],
    patch: ["Applied changes to the files", "Applying changes to the files", "Tried to apply changes to the files"],
    shell: ["Ran a command in the terminal", "Running a command in the terminal", "Tried to run a command in the terminal"],
    grep: ["Searched the files for {x}", "Searching the files for {x}", "Tried to search the files for {x}"],
    glob: ["Looked for files matching {x}", "Looking for files matching {x}", "Tried to look for files matching {x}"],
    webfetch: ["Opened the page {x}", "Opening the page {x}", "Tried to open the page {x}"],
    websearch: ["Searched the web for {x}", "Searching the web for {x}", "Tried to search the web for {x}"],
    question: ["Asked you a question", "Waiting for your answer to a question", "Tried to ask you a question"],
    skill: ["Loaded the skill {x}", "Loading the skill {x}", "Tried to load the skill {x}"],
    subagent: ["Handed a task to a subagent: {x}", "A subagent is working on: {x}", "Tried to hand a task to a subagent: {x}"],
    todowrite: ["Updated the task list", "Updating the task list", "Tried to update the task list"],
    execute: ["Ran a program that can call other tools", "Running a program that can call other tools", "Ran a program that can call other tools"],
    other: ["Used the tool {name}", "Using the tool {name}", "Tried to use the tool {name}"],
  },
  pt: {
    read: ["Leu {x}", "Está lendo {x}", "Tentou ler {x}"],
    create: ["Criou {x}", "Está criando {x}", "Tentou criar {x}"],
    write: ["Gravou {x}", "Está gravando {x}", "Tentou gravar {x}"],
    edit: ["Editou {x}", "Está editando {x}", "Tentou editar {x}"],
    patch: ["Aplicou alterações nos arquivos", "Está aplicando alterações nos arquivos", "Tentou aplicar alterações nos arquivos"],
    shell: ["Executou um comando no terminal", "Está executando um comando no terminal", "Tentou executar um comando no terminal"],
    grep: ["Procurou {x} nos arquivos", "Está procurando {x} nos arquivos", "Tentou procurar {x} nos arquivos"],
    glob: ["Procurou arquivos com o padrão {x}", "Está procurando arquivos com o padrão {x}", "Tentou procurar arquivos com o padrão {x}"],
    webfetch: ["Abriu a página {x}", "Está abrindo a página {x}", "Tentou abrir a página {x}"],
    websearch: ["Pesquisou na web por {x}", "Está pesquisando na web por {x}", "Tentou pesquisar na web por {x}"],
    question: ["Fez uma pergunta a você", "Está esperando sua resposta a uma pergunta", "Tentou fazer uma pergunta a você"],
    skill: ["Carregou a skill {x}", "Está carregando a skill {x}", "Tentou carregar a skill {x}"],
    subagent: ["Passou uma tarefa a um subagente: {x}", "Um subagente está trabalhando em: {x}", "Tentou passar uma tarefa a um subagente: {x}"],
    todowrite: ["Atualizou a lista de tarefas", "Está atualizando a lista de tarefas", "Tentou atualizar a lista de tarefas"],
    execute: ["Rodou um programa que pode chamar outras ferramentas", "Está rodando um programa que pode chamar outras ferramentas", "Rodou um programa que pode chamar outras ferramentas"],
    other: ["Usou a ferramenta {name}", "Está usando a ferramenta {name}", "Tentou usar a ferramenta {name}"],
  },
}

/** The same tool under the names older and newer versions give it. */
const ALIAS: Record<string, string> = { bash: "shell", task: "subagent", agent: "subagent", apply_patch: "patch", multiedit: "edit" }

const WORDS = {
  en: {
    failed: "and it failed", times: "{n} times in a row", lines: "lines {a} to {b} of {n}", changed: "+{a} −{d} lines",
    exit: "The command ended with code {n}, which usually means an error", shortExit: "code {n}",
    command: "Command", output: "Result", error: "Error", program: "Program", question: "Question", task: "Task", change: "Change", target: "Full path or address", purpose: "Purpose",
    step: "Step {n}", request: "Request", running: "Running", ok: "Done", failedStatus: "Failed", interrupted: "Interrupted",
    said: "What the model said", thought: "What the model thought", did: "What it did", asked: "What you asked", files: "Files changed", answer: "Final answer",
    stepTools: ["The model called 1 tool in this step", "The model called {n} tools in this step"], stepRunning: "The model is working on this step", stepAnswer: "The model answered without calling any tool",
    stepFailed: "This step stopped with an error", requestOk: "Finished", requestRunning: "Still working", requestFailed: "Ended before finishing",
    steps: ["1 step", "{n} steps"], calls: ["1 tool call", "{n} tool calls"], stepTokens: "Tokens of this step", toolTokens: "Tokens of the whole step, as calls are not counted one by one", requestTokens: "Tokens of all steps", reasoning: "{n} of the output went to reasoning", noText: "(no prompt text)",
    branchTokens: "Tokens of the subagent, all its steps", branchDid: "What the subagent did", branchAnswer: "The subagent's answer", branchSteps: "The subagent took {a} and made {b}", branchWaiting: "Its session has not been found yet", openBranch: "Open the subagent's workflow", back: "Back", subagentOf: "Subagent: {x}", agentKind: "{x} agent",
    waiting: "Waiting for you", waitingFor: "opencode is waiting for you to allow it to {x}.", waitingSub: "The subagent is waiting for you to allow it to {x}.", waitingMore: "{n} more requests wait too.", reply: "Answer the request in the conversation, and the work goes on.", bannerOne: "Waiting for your permission: {x}", bannerSub: "The subagent is waiting for your permission: {x}", declined: "You declined this call when opencode asked for permission.", blocked: "A permission rule in your opencode settings blocked this call.", innerFailed: "opencode does not store why a call inside execute failed: a declined permission is one reason.",
    of: "Previous request", next: "Next request", position: "Request {a} of {n}", following: "Following", loading: "Loading the session…", empty: "No requests in this session yet.",
    more: "+{n} more", cut: "{n} steps, drawing cut short", gone: "This box is no longer in the graph.", hint: "Click a box to see what it did.",
  },
  pt: {
    failed: "e falhou", times: "{n} vezes seguidas", lines: "linhas {a} a {b} de {n}", changed: "+{a} −{d} linhas",
    exit: "O comando terminou com o código {n}, o que normalmente indica erro", shortExit: "código {n}",
    command: "Comando", output: "Resultado", error: "Erro", program: "Programa", question: "Pergunta", task: "Tarefa", change: "Alteração", target: "Caminho ou endereço completo", purpose: "Objetivo",
    step: "Etapa {n}", request: "Pedido", running: "Em execução", ok: "Concluído", failedStatus: "Falhou", interrupted: "Interrompido",
    said: "O que o modelo disse", thought: "O que o modelo pensou", did: "O que foi feito", asked: "O que você pediu", files: "Arquivos alterados", answer: "Resposta final",
    stepTools: ["O modelo chamou 1 ferramenta nesta etapa", "O modelo chamou {n} ferramentas nesta etapa"], stepRunning: "O modelo está trabalhando nesta etapa", stepAnswer: "O modelo respondeu sem chamar ferramentas",
    stepFailed: "Esta etapa parou com um erro", requestOk: "Terminou", requestRunning: "Ainda está trabalhando", requestFailed: "Parou antes de terminar",
    steps: ["1 etapa", "{n} etapas"], calls: ["1 chamada de ferramenta", "{n} chamadas de ferramentas"], stepTokens: "Tokens desta etapa", toolTokens: "Tokens da etapa inteira, pois não são contados por ferramenta", requestTokens: "Tokens de todas as etapas", reasoning: "{n} do output foram de raciocínio", noText: "(pedido sem texto)",
    branchTokens: "Tokens do subagente, em todas as etapas", branchDid: "O que o subagente fez", branchAnswer: "Resposta do subagente", branchSteps: "O subagente fez {a} e {b}", branchWaiting: "A sessão dele ainda não foi encontrada", openBranch: "Abrir o fluxo do subagente", back: "Voltar", subagentOf: "Subagente: {x}", agentKind: "agente {x}",
    waiting: "Aguardando você", waitingFor: "O opencode está esperando você permitir {x}.", waitingSub: "O subagente está esperando você permitir {x}.", waitingMore: "Outros {n} pedidos também esperam.", reply: "Responda o pedido na conversa para o trabalho continuar.", bannerOne: "Aguardando sua permissão: {x}", bannerSub: "O subagente aguarda sua permissão: {x}", declined: "Você negou esta chamada quando o opencode pediu permissão.", blocked: "Uma regra de permissão nas suas configurações do opencode bloqueou esta chamada.", innerFailed: "O opencode não grava por que uma chamada dentro do execute falhou: uma permissão negada é um dos motivos.",
    of: "Pedido anterior", next: "Próximo pedido", position: "Pedido {a} de {n}", following: "Acompanhando", loading: "Carregando a sessão…", empty: "Esta sessão ainda não tem pedidos.",
    more: "+{n} outras", cut: "{n} etapas, desenho cortado", gone: "Esta caixa não está mais no grafo.", hint: "Clique em uma caixa para ver o que ela fez.",
  },
} as const

export const wordsOf = (language: Language) => WORDS[language]
export const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (whole, key) => (key in values ? String(values[key]) : whole))
const plural = (forms: readonly [string, string], n: number) => fill(forms[n === 1 ? 0 : 1], { n })

const LIMIT = 4000
/** Long text keeps its start. A command's output keeps its end, where the outcome is. */
const head = (text: string) => (text.length > LIMIT ? `${text.slice(0, LIMIT)}\n…` : text)
/** A request can hold a whole pasted log, which would push its outcome out of sight. */
const short = (text: string) => (text.length > 600 ? `${text.slice(0, 600)}…` : text)
const tail = (text: string) => (text.length > LIMIT ? `…\n${text.slice(-LIMIT)}` : text)
const plain = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r\n?/g, "\n").trim()
const string = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : undefined)

export function duration(ms: number | undefined, language: Language): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return ""
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 10_000) return `${language === "pt" ? (ms / 1000).toFixed(1).replace(".", ",") : (ms / 1000).toFixed(1)} s`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes} min ${seconds % 60} s` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

export const statusWord = (status: Status, language: Language) =>
  status === "ok" ? WORDS[language].ok : status === "error" ? WORDS[language].failedStatus : WORDS[language].running

/** One sentence, without its full stop: "Read render.yaml, lines 1 to 80 of 80". */
export function toolSentence(tool: ToolGroup, language: Language): string {
  const words = WORDS[language]
  const kind = ALIAS[tool.name] ?? tool.name
  const metadata = tool.metadata ?? {}
  const known = VERBS[language]
  const verbs = (kind === "write" && metadata.exists === false ? known.create : Object.hasOwn(known, kind) ? known[kind] : undefined) ?? known.other
  const phrase = verbs[tool.status === "ok" ? 0 : tool.status === "running" ? 1 : 2]
  // A call still being written has no target yet.
  const parts = [fill(phrase, { x: tool.detail || "…", name: tool.name })]
  const lines = metadata.display
  if (tool.status === "ok" && kind === "read" && typeof lines?.totalLines === "number")
    parts.push(fill(words.lines, { a: lines.lineStart, b: lines.lineEnd, n: lines.totalLines }))
  const diff = metadata.filediff
  if (tool.status === "ok" && typeof diff?.additions === "number") parts.push(fill(words.changed, { a: diff.additions, d: diff.deletions ?? 0 }))
  if (tool.count > 1) parts.push(fill(words.times, { n: tool.count }))
  return parts.join(", ") + (tool.status === "error" ? ` ${words.failed}` : "")
}

const exitOf = (tool: ToolGroup) => (typeof tool.metadata?.exit === "number" && tool.metadata.exit !== 0 ? tool.metadata.exit : undefined)

/** The second line of a tool's box. */
export const toolNote = (tool: ToolGroup, language: Language) =>
  [exitOf(tool) === undefined ? "" : fill(WORDS[language].shortExit, { n: exitOf(tool)! }), tool.detail].filter(Boolean).join(" · ")

/** The path is shown above the change, so a diff starts at its first hunk. */
const withoutHeader = (diff: string) => (diff.includes("@@") ? diff.slice(diff.indexOf("@@")) : diff)

/** A line of a step's list. A command is named too, since its sentence does not say which one it was. */
const listed = (tool: ToolGroup, language: Language) =>
  toolSentence(tool, language) + ((ALIAS[tool.name] ?? tool.name) === "shell" && tool.detail ? `: ${tool.detail}` : "")

/** The four counts in the order the boxes show them. These names are the same in both languages. */
export const tokenCells = (tokens: Tokens | undefined): [label: string, count: number | undefined][] => [
  ["Input", tokens?.input],
  ["Output", tokens?.output],
  ["Cache read", tokens?.cacheRead],
  ["Cache write", tokens?.cacheWrite],
]

/** 950, 1.2k, 202k, 3.4M: short enough for a box. */
export function compact(value: number, language: Language): string {
  const short = (n: number, unit: string) => `${n < 9.95 ? n.toFixed(1) : Math.round(n)}${unit}`
  const text = value < 1000 ? String(value) : value < 999_500 ? short(value / 1000, "k") : short(value / 1_000_000, "M")
  return language === "pt" ? text.replace(".", ",") : text
}

function tokensFact(label: string, counts: Tokens | undefined, language: Language): Explanation["tokens"] {
  if (!counts) return undefined
  return { label, counts, note: counts.reasoning > 0 ? `${fill(WORDS[language].reasoning, { n: count(counts.reasoning, language) })}.` : undefined }
}

/** The second line of a subagent's box: its kind and how far it got. */
export function branchNote(tool: ToolGroup, language: Language): string {
  const words = WORDS[language]
  const kind = typeof tool.input?.agent === "string" ? tool.input.agent : ""
  const steps = tool.branch ? tool.branch.requests.reduce((sum, request) => sum + request.steps.length, 0) : 0
  return [kind, tool.branch ? plural(words.steps, steps) : "", tool.detail].filter(Boolean).join(" · ")
}

/** A subagent's status is its session's, since the call that started it returns at once. */
export const toolStatusOf = (tool: ToolGroup): Status => tool.branch?.status ?? tool.status

function explainBranch(tool: ToolGroup, branch: Branch | undefined, language: Language): Pick<Explanation, "facts" | "tokens" | "sections"> {
  const words = WORDS[language]
  if (!branch) return { facts: [words.branchWaiting], sections: [] }
  const steps = branch.requests.flatMap((request) => request.steps)
  const calls = steps.reduce((sum, step) => sum + callCount(step), 0)
  const first = branch.requests[0]?.created
  const last = branch.requests[branch.requests.length - 1]
  const ended = last && last.status !== "running" && last.created !== undefined && last.ms !== undefined ? last.created + last.ms : undefined
  const sections: Section[] = []
  const did = steps.flatMap((step) => step.tools)
  if (did.length > 0) sections.push({ label: words.branchDid, text: did.slice(0, 40).map((call) => `- ${escape(listed(call, language))}`).join("\n"), kind: "markdown" })
  const answer = [...steps].reverse().find((step) => step.final && step.text)
  if (answer) sections.push({ label: words.branchAnswer, text: head(answer.text), kind: "markdown" })
  return {
    facts: [fill(words.branchSteps, { a: plural(words.steps, steps.length), b: plural(words.calls, calls) }), duration(first !== undefined && ended !== undefined ? ended - first : undefined, language)].filter(Boolean),
    tokens: tokensFact(words.branchTokens, totalTokens(steps), language),
    sections,
  }
}

export function explainTool(tool: ToolGroup, language: Language, step?: Step): Explanation {
  const words = WORDS[language]
  const input = tool.input && typeof tool.input === "object" ? tool.input : {}
  const sections: Section[] = []
  const add = (label: string, value: unknown, kind: Section["kind"], cut = head) => {
    const text = string(value)
    if (text) sections.push({ label, text: cut(plain(text)), kind, ...(label === words.change && { language: "diff" }) })
  }
  const exit = exitOf(tool)
  add(words.purpose, input.description, "markdown")
  add(words.error, tool.error, "error")
  add(words.command, input.command, "code")
  add(words.program, input.code, "code")
  add(words.target, input.filePath ?? input.path ?? input.url, "code")
  add(words.task, input.prompt, "markdown")
  if (Array.isArray(input.questions)) add(words.question, input.questions.map((item: any) => item?.question).filter(string).join("\n\n"), "markdown")
  add(words.change, typeof tool.metadata?.diff === "string" ? withoutHeader(tool.metadata.diff) : input.patchText, "code")
  // What an edit answers only repeats that it worked: the change above says more. A subagent's call only answers
  // that it started; the subagent's own answer is shown instead.
  if (!tool.metadata?.diff && !SUBAGENT_TOOLS.has(tool.name)) add(words.output, tool.output, "code", tail)
  const kind = typeof input.agent === "string" ? ` · ${fill(words.agentKind, { x: input.agent })}` : ""
  if (SUBAGENT_TOOLS.has(tool.name)) {
    const branch = explainBranch(tool, tool.branch, language)
    const status = toolStatusOf(tool)
    return {
      title: `${tool.name}${kind}`,
      status,
      summary: `${toolSentence({ ...tool, status }, language)}.`,
      facts: branch.facts,
      tokens: branch.tokens,
      sections: [...sections, ...branch.sections],
      waiting: tool.waiting ? waitingText([tool.waiting], false, language) : waitingText(tool.branch?.waiting ?? [], true, language),
    }
  }
  const why = tool.status !== "error" ? undefined : DECLINED.test(tool.error ?? "") ? words.declined : BLOCKED.test(tool.error ?? "") ? words.blocked : !tool.error && tool.inner ? words.innerFailed : undefined
  return {
    title: tool.name,
    status: tool.status,
    summary: `${toolSentence(tool, language)}.${exit === undefined ? "" : ` ${fill(words.exit, { n: exit })}.`}${why ? ` ${why}` : ""}`,
    facts: [duration(tool.ms, language)].filter(Boolean),
    tokens: tokensFact(words.toolTokens, step?.tokens, language),
    sections,
    waiting: tool.waiting && waitingText([tool.waiting], false, language),
  }
}

const firstLine = (text: string) => {
  const line = plain(text).split("\n").find((part) => part.trim() !== "") ?? ""
  return line.replace(/^[#>\-*\s]+/, "").replace(/[*_`]/g, "").slice(0, 160)
}

/** The second line of a step's box: the call running now, else what the model said, thought or did. */
export function stepNote(step: Step, language: Language): string {
  const words = WORDS[language]
  const now = step.tools.find((tool) => tool.status === "running")
  if (now) return toolSentence(now, language)
  if (step.text || step.reasoning) return firstLine(step.text || step.reasoning)
  if (step.tools.length > 0) return toolSentence(step.tools[0], language)
  return step.status === "running" ? words.stepRunning : step.status === "error" ? words.stepFailed : ""
}

const callCount = (step: Step) => step.tools.reduce((sum, tool) => sum + tool.count, 0)

export function explainStep(step: Step, index: number, language: Language): Explanation {
  const words = WORDS[language]
  const calls = callCount(step)
  const sections: Section[] = []
  if (step.error) sections.push({ label: words.error, text: head(plain(step.error)), kind: "error" })
  if (step.text) sections.push({ label: words.said, text: head(step.text), kind: "markdown" })
  if (calls > 0) sections.push({ label: words.did, text: step.tools.map((tool) => `- ${escape(listed(tool, language))}`).join("\n"), kind: "markdown" })
  if (step.reasoning) sections.push({ label: words.thought, text: head(step.reasoning), kind: "markdown" })
  const lead = step.status === "running" ? words.stepRunning : step.status === "error" ? words.stepFailed : undefined
  const did = calls > 0 ? plural(words.stepTools, calls) : lead ? undefined : words.stepAnswer
  return {
    title: `${fill(words.step, { n: index + 1 })}${step.agent ? ` · ${step.agent}` : ""}`,
    status: step.status,
    summary: [lead, did].filter(Boolean).map((part) => `${part}.`).join(" "),
    facts: [duration(step.ms, language), step.model.slice(step.model.lastIndexOf("/") + 1)].filter(Boolean),
    tokens: tokensFact(words.stepTokens, step.tokens, language),
    sections,
    waiting: waitingText(step.tools.flatMap((tool) => (tool.waiting ? [tool.waiting] : [])), false, language) ?? waitingText(step.tools.flatMap((tool) => tool.branch?.waiting ?? []), true, language),
  }
}

export const count = (value: number, language: Language) => String(value).replace(/\B(?=(\d{3})+$)/g, language === "pt" ? "." : ",")
/** File names and commands are not Markdown. */
const escape = (text: string) => text.replace(/([\\`*_[\]<>#|~])/g, "\\$1")

export function requestFacts(request: Request, language: Language): string[] {
  const words = WORDS[language]
  const calls = request.steps.reduce((sum, step) => sum + callCount(step), 0)
  return [plural(words.steps, request.steps.length), plural(words.calls, calls), duration(request.ms, language)].filter(Boolean)
}

export function explainRequest(request: Request, language: Language): Explanation {
  const words = WORDS[language]
  const tools = request.steps.flatMap((step) => step.tools)
  const changed = new Set(tools.filter((tool) => tool.status === "ok" && ["write", "edit", "multiedit"].includes(tool.name)).map((tool) => tool.detail))
  const last = request.steps[request.steps.length - 1]
  const sections: Section[] = [{ label: words.asked, text: short(request.text.trim() || words.noText), kind: "markdown" }]
  if (changed.size > 0) sections.push({ label: words.files, text: [...changed].map((file) => `- ${escape(file)}`).join("\n"), kind: "markdown" })
  if (last?.final && last.text) sections.push({ label: words.answer, text: head(last.text), kind: "markdown" })
  const facts = requestFacts(request, language)
  return {
    title: words.request,
    status: request.status,
    summary: `${request.status === "ok" ? words.requestOk : request.status === "running" ? words.requestRunning : words.requestFailed}: ${facts.slice(0, 2).join(", ")}.`,
    facts: facts.slice(2),
    tokens: tokensFact(words.requestTokens, totalTokens(request.steps), language),
    sections,
    waiting: waitingText(request.waiting ?? [], false, language),
  }
}

/** How opencode words a call the user declined, and one a permission rule blocked. */
const DECLINED = /declined this tool call|rejected permission/i
const BLOCKED = /^Permission denied:/i

const ACTIONS: Record<Language, Record<string, string>> = {
  en: { read: "read {x}", edit: "edit {x}", write: "write {x}", patch: "change {x}", bash: "run {x}", shell: "run {x}", external_directory: "work outside the project, in {x}", webfetch: "open {x}", websearch: "search the web for {x}", task: "start a subagent", subagent: "start a subagent", doom_loop: "repeat the same call again" },
  pt: { read: "ler {x}", edit: "editar {x}", write: "criar {x}", patch: "mudar {x}", bash: "rodar {x}", shell: "rodar {x}", external_directory: "trabalhar fora do projeto, em {x}", webfetch: "abrir {x}", websearch: "pesquisar na web {x}", task: "iniciar um subagente", subagent: "iniciar um subagente", doom_loop: "repetir a mesma chamada de novo" },
}

/** What a permission is for, as in "read .env". Names the action as is when it is not a known one. */
export function waitingAction(waiting: Waiting, language: Language): string {
  const what = waiting.resources.filter((item) => item !== "*").slice(0, 3).join(", ")
  const verb = ACTIONS[language][waiting.action]
  if (verb) return fill(verb, { x: what }).trim()
  return [waiting.action, what].filter(Boolean).join(" ")
}

/** The line shown above a request's graph while it waits: whose permission, and for what. */
export function waitingBanner(waiting: Waiting, sessionId: string, language: Language): string {
  const words = WORDS[language]
  return fill(waiting.sessionId === sessionId ? words.bannerOne : words.bannerSub, { x: waitingAction(waiting, language) })
}

function waitingText(list: readonly Waiting[], sub: boolean, language: Language): string | undefined {
  const first = list[0]
  if (!first) return undefined
  const words = WORDS[language]
  const more = list.length > 1 ? ` ${fill(words.waitingMore, { n: list.length - 1 })}` : ""
  return `${fill(sub ? words.waitingSub : words.waitingFor, { x: waitingAction(first, language) })}${more} ${words.reply}`
}
