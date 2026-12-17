# answer-indicator

Draws an orange rail, in the color of the thinking dots, beside each turn's final answer in the Claude desktop app, past turns included, so answers stand out while you scroll. The answer is all the text Claude writes after its last step of work, and showing a widget doesn't count as work, so an answer that shows one is marked both before and after it. Only the answer's text is marked; progress notes, collapsed commands, widgets, images and the file changes after it are not. When a Stop hook sends Claude back to work after it answered, both that answer and the one the turn ends with are marked.

![A turn with progress notes, collapsed commands, a widget, an image, a Stop hook re-prompt and a file changes card; only the final answer and the one after the hook have the orange rail](answer-indicator.svg)

Works in the Code tab of the Claude desktop app.

## What it reads and runs

- It finds past answers in the transcripts Claude Code keeps under `~/.claude/projects`, and follows a rewound session to its earlier transcripts through the desktop app's session records.
- It searches them with Claude Code's built-in ripgrep, so nothing needs installing; on Windows, PowerShell finds Claude Code's binary for it.
- It writes nothing and sends nothing off your machine.

## Install

```bash
claude plugin marketplace add teron131/claude-desktop-mods
```

```bash
claude plugin install answer-indicator@claude-desktop-mods
```

Part of [Claude Desktop Mods](https://github.com/teron131/claude-desktop-mods), licensed MIT.
