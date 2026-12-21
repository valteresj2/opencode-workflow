# opencode-workflow

A plugin for OpenCode Desktop that draws each request of a session as a live graph: the request, its model steps, and
the tools each step called.

![A request while it runs](docs/live.png)

- A **Workflow** button in the session header opens the graph in a side panel. It redraws as the session runs.
- Blue is running, red failed, and a green icon is done.
- Requests and steps show their input, output, cache read and cache write tokens, and how long they took.
- Clicking a box opens a popup with what it did or is doing: the command, output, change or error, when stored.
- A subagent's box follows its own session: it runs while the subagent works, and its popup says what the subagent
  did, what it answered and what it spent. **Open the subagent's workflow** draws that session; **Back** returns.
- While opencode waits for you to allow something, a yellow line above the graph says what, and the call that asked,
  its step, and the subagent that started it get a lock. The popup of a call you declined, or that a permission rule
  blocked, says so.
- Texts are in Portuguese when the app is, else in English.

The plugin only reads what the session stored. It makes no model calls and asks for no capabilities.

![The popup of a step](docs/popup.png)

![Dark theme](docs/dark.png)

## Install

Needs a desktop build that loads GUI plugins at contract 1.22 or later. This is a prototype, run only in OpenCode Dev
0.0.0-dev-1529 on Windows 11.

1. Clone this repository.
2. Add the folder's absolute path to `~/.config/opencode/opencode.jsonc`:

   ```jsonc
   { "plugins": ["/absolute/path/to/opencode-workflow"] }
   ```

3. Restart the app and approve the plugin when it asks. It asks again each time the plugin's files change.
4. Open a session and press **Workflow**, or run `/workflow`.

To try it without installing:

```sh
opencode-desktop --plugin-dir /absolute/path/to/opencode-workflow/gui --plugin-hot
```

## Known limits

- OpenCode counts tokens per step, so a tool call has no count of its own. Its popup shows the count of its step.
- `Input` leaves out the cached part, and `Output` includes reasoning.
- Calls made inside a Code Mode `execute` are shown one by one, but OpenCode does not store their output, error or
  duration.
- It reads the newest 200 messages, so very old requests of a long session are not listed.
- A very large request is cut short, and says so.
- `agent()` inside `execute` does not store which session it started, so the plugin matches it by its `label`, else by
  the order the sessions were created.
- Popups show full commands and outputs. Mind that when sharing your screen.

## Development

- `gui/plugin.toml` is the manifest.
- `gui/graph.ts` turns messages into requests and lays them out. It uses no host API.
- `gui/explain.ts` writes the sentences and the popup's content.
- `gui/init.ts` is the window half: the button, the panel, the boxes and the popup.
- `test/graph.test.ts` covers the graph, the layout and the texts.

```sh
bun test
bun run typecheck
```

`typecheck` reads the plugin contract from a clone of [opencode](https://github.com/anomalyco/opencode), with its
dependencies installed, beside this folder (`../opencode`).

## License

MIT. This is a community plugin, not made by or affiliated with the OpenCode team.
