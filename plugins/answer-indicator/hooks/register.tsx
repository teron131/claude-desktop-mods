/**
 * Draws an accent rail beside each final answer in the desktop transcript, past turns included, so an answer stands out from any part of it while scrolling; only the drawing changes, never the transcript.
 *
 * A drawn message carries no turn position, so answers are known by text: past ones read from the session's transcripts once per load, each later one taken as its turn ends.
 */

import type { EngineInterface, Register } from "claude-code";

// The desktop's --clay token, the color of its thinking dots; the `claude` theme key is the terminal's slightly different rgb(215,119,87).
const RAIL_COLOR = "#D97757";
// In cells, since Box widths take no pixels; under the thinking dots' 3/8-cell diameter because a full-height bar looks wider than a dot.
const RAIL_WIDTH = 0.25;

// Claude Code's binary runs as its embedded ripgrep when started as rg, and the mod's commands are its children: Linux finds the parent's executable under /proc, macOS through ps.
const EMBEDDED_RIPGREP =
  'exe=/proc/$PPID/exe; [ -e "$exe" ] || exe=$(ps -o comm= -p "$PPID"); exec -a rg "$exe" "$@"';
// Windows finds it through PowerShell, which prints it in UTF-8 so a path outside the console's code page arrives whole.
const PARENT_EXECUTABLE =
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-Process -Id (Get-CimInstance Win32_Process -Filter ProcessId=$PID).ParentProcessId).Path";

// Calls that show the answer rather than work toward it, so the text before one still belongs to the answer: a widget, with read_me loading the guide show_widget needs.
// A file sent with SendUserFile is not one, since the text before it is a note that it is on its way ("Clean. Sending both."), and the answer follows it.
const PRESENTING_TOOLS = new Set(["mcp__visualize__read_me", "mcp__visualize__show_widget"]);

// A response's records each hold one block of its content, so three fields say what a record adds to an answer: why its response stopped, and the block's text or the tool it calls.
// Matched apart because a long session's response records reach tens of megabytes; text only in a response's own content, since tool results' text blocks can outweigh every answer.
const FIELDS = [
  `"stop_reason":"[a-z_]+"`,
  String.raw`"role":"assistant","content":\[\{"type":"text","text":"(?:[^"\\]|\\.)*"`,
  String.raw`"content":\[\{"type":"tool_use","id":"[^"]+","name":"[^"]+"`,
];

type System = {
  home: string;
  desktopData: string;
  // Starts ripgrep without user config, which could change its output.
  ripgrep: { argv: readonly string[]; env: Record<string, string> };
};

// `follow` takes the responses that come after the read, which is made between turns, so it starts with nothing pending; `isLinked` says whether the app's record already named the session's current transcript when the answers were read.
type Reading = { answers: Set<string>; follow: (block: Block) => void; isLinked: boolean };

// A main-conversation response's content block as the answer rule reads it: a call by its tool, any other block by its text ("" for thinking) and why its response stopped, null where nothing says.
type Block = { tool: string } | { text: string; stopReason: string | null };

// One record's FIELDS, merged.
type MatchedRecord = {
  stop_reason?: string;
  content?: [{ type: "text"; text: string } | { type: "tool_use"; name: string }];
};

export const register: Register = (on) => {
  let reading: Promise<Reading> | undefined;

  // The app draws a reopened session's history before the answers arrive, so they are read at start and drawn again once read.
  on("session.start", async ($, e, next) => {
    const redrawn = (reading ??= readAnswers($)).then(() => $.ui.invalidate("ui.render"));
    const [started] = await Promise.all([next(e), redrawn]);

    return started;
  });

  // The app's record can name a session's transcript only after the session starts, as for a new session, so a read made before then is repeated as each turn starts.
  on("turn.start", async ($, e, next) => {
    if (e.agentId !== undefined || (await (reading ??= readAnswers($))).isLinked) return next(e);
    reading = readAnswers($);
    const redrawn = reading.then(() => $.ui.invalidate("ui.render"));
    const [started] = await Promise.all([next(e), redrawn]);

    return started;
  });

  // Each main-conversation response that ends with end_turn closes an answer, as in the transcripts, while `turn.complete` carries only a turn's last: a Stop hook that sends a turn back to work leaves one before it.
  on("turn.step", async function* ($, e, next) {
    const step = yield* next(e);
    if (e.agentId !== undefined) return step;
    const { follow } = await (reading ??= readAnswers($));
    follow({ text: step.answer, stopReason: step.stopReason });
    for (const { name } of step.toolUses) follow({ tool: name });
    if (step.stopReason === "end_turn") $.ui.invalidate("ui.render");

    return step;
  });

  on("ui.render", { component: "AssistantMessage", surface: "desktop" }, async ($, e, next) => {
    if (!(await (reading ??= readAnswers($))).answers.has(e.props.text.trim())) {
      return next(e);
    }

    const { Box } = $.ui.resolve(e);

    // Column Boxes give the answer their own width rather than its content's, since content that fits itself to the answer's width, as a wide table does, otherwise resizes the answer and itself without end.
    // The rail is placed in the answer's padding rather than beside it in a row, because a Box holding core's drawing may carry no size, offset, position, overflow or display.
    return (
      <Box flexDirection="column" paddingLeft={RAIL_WIDTH}>
        <Box
          position="absolute"
          top={0}
          bottom={0}
          left={0}
          width={RAIL_WIDTH}
          backgroundColor={RAIL_COLOR}
        />
        <Box flexDirection="column" paddingLeft="sm">
          {await next(e)}
        </Box>
      </Box>
    );
  });
};

// Looked up once per load, since on Windows that starts PowerShell.
let systemLookup: Promise<System> | undefined;

async function readAnswers($: EngineInterface): Promise<Reading> {
  const system = await (systemLookup ??= readSystem($));
  const sessionId = await $.session.id();
  const prior = await priorTranscriptIds($, system, sessionId);
  const transcriptIds = [...(prior ?? []), sessionId];
  // `$.fs.read` and `$.process.run` stop at 4 MiB, which a session's matched fields alone can pass, so rg's matches stream in.
  const search = $.process.spawn({
    argv: [
      ...system.ripgrep.argv,
      "--only-matching",
      "--line-number",
      "--heading",
      ...transcriptIds.flatMap((id) => ["--glob", `${id}.jsonl`]),
      ...FIELDS.flatMap((field) => ["--regexp", field]),
      `${system.home}/.claude/projects`,
    ],
    env: system.ripgrep.env,
  });
  let output = "";
  let errors = "";
  for await (const { stream, text } of search) {
    if (stream === "stdout") output += text;
    else errors += text;
  }
  // rg exits 1 when nothing matches, as for a new session.
  const { code } = await search.result;
  if (code !== 0 && code !== 1) throw new Error(`answer-indicator: rg failed: ${errors}`);

  const answers = new Set<string>();
  // Each transcript is followed apart, since rg finishes them in no set order.
  for (const records of parseTranscripts(output)) {
    const follow = followAnswers(answers);
    for (const record of records) follow(blockOf(record));
  }

  return { answers, follow: followAnswers(answers), isLinked: prior !== undefined };
}

// Adds each turn's answer to `answers` as the turn ends: the text written after its last call that does work, so text leading into a widget counts, while text before a working call is a progress note.
// Only responses that stopped to call tools or to end the turn write it; another stop, as an API error's notice or a response cut off, adds nothing.
function followAnswers(answers: Set<string>): (block: Block) => void {
  // Text written since the last working call.
  let pending: string[] = [];

  return (block) => {
    if ("tool" in block) {
      if (!PRESENTING_TOOLS.has(block.tool)) pending = [];
      return;
    }
    if (block.stopReason !== "tool_use" && block.stopReason !== "end_turn") return;
    const text = block.text.trim();
    if (text !== "") pending.push(text);
    if (block.stopReason === "tool_use") return;
    for (const answer of pending) answers.add(answer);
    pending = [];
  };
}

// rg's output, a heading per transcript and then each match as LINE:FIELD, regrouped into each transcript's records in order: `/a.jsonl`, `7:"stop_reason":"end_turn"` → [[{ stop_reason: "end_turn" }]].
function parseTranscripts(output: string): MatchedRecord[][] {
  const transcripts: MatchedRecord[][] = [];
  let records: MatchedRecord[] = [];
  let record: MatchedRecord = {};
  let recordLine = "";
  for (const row of output.split("\n")) {
    if (row === "") continue;
    const colon = row.indexOf(":");
    const line = row.slice(0, colon);
    // A heading, on Windows a path with a colon of its own.
    if (!/^\d+$/.test(line)) {
      records = [];
      recordLine = "";
      transcripts.push(records);
      continue;
    }
    if (line !== recordLine) {
      record = {};
      recordLine = line;
      records.push(record);
    }
    Object.assign(record, parseField(row.slice(colon + 1)));
  }

  return transcripts;
}

// A field is its record's JSON cut off after one value, closed back into an object: `"content":[{"type":"text","text":"Hi"` → {"content":[{"type":"text","text":"Hi"}]}.
// Each of FIELDS ends at its value's closing quote, so a record still being written, or one a crash cut short, yields only fields it holds whole.
function parseField(field: string): MatchedRecord {
  return JSON.parse(field.startsWith(`"stop_reason"`) ? `{${field}}` : `{${field}}]}`);
}

function blockOf(record: MatchedRecord): Block {
  const [block] = record.content ?? [];

  return block?.type === "tool_use"
    ? { tool: block.name }
    : { text: block?.text ?? "", stopReason: record.stop_reason ?? null };
}

// Answers are read from every transcript a session's rewinds left, not just the ones the desktop loads now, so a rail never depends on how far back its view reaches; only the app's session record names those transcripts.
async function priorTranscriptIds(
  $: EngineInterface,
  system: System,
  sessionId: string,
): Promise<string[] | undefined> {
  // Only the desktop app keeps session records; a terminal session has no earlier transcripts.
  if ((await $.env.get("CLAUDE_CODE_ENTRYPOINT")) !== "claude-desktop") return [];
  const records = `${system.desktopData}/claude-code-sessions`;
  const { exitCode, stdout, stderr } = await $.process.run(
    [
      ...system.ripgrep.argv,
      "--files-with-matches",
      "--fixed-strings",
      "--glob",
      "local_*.json",
      "--regexp",
      `"cliSessionId":"${sessionId}"`,
      // A rewind's edge names its new transcript before the session starts, while cliSessionId moves to it only after.
      "--regexp",
      `"child":"${sessionId}"`,
      records,
    ],
    { env: system.ripgrep.env },
  );
  if (exitCode > 1) throw new Error(`answer-indicator: rg failed: ${stderr}`);
  // Undefined until the app records the session's current transcript.
  const path = stdout.trimEnd();
  if (path === "") return undefined;
  const record: { rewindEdges?: { parent: string; child: string }[] } = JSON.parse(
    await $.fs.read(path),
  );
  const parents = new Map(record.rewindEdges?.map(({ parent, child }) => [child, parent]));
  const prior: string[] = [];
  for (let id = parents.get(sessionId); id !== undefined; id = parents.get(id)) prior.unshift(id);

  return prior;
}

// Mods have no `process.platform`, so the OS comes from the environment, where only Windows sets OS.
async function readSystem($: EngineInterface): Promise<System> {
  if ((await $.env.get("OS")) === "Windows_NT") {
    const home = await $.env.get("USERPROFILE");
    if (home === undefined) throw new Error("answer-indicator: USERPROFILE is unset");
    const { exitCode, stdout, stderr } = await $.process.run([
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      PARENT_EXECUTABLE,
    ]);
    if (exitCode !== 0) throw new Error(`answer-indicator: finding Claude Code failed: ${stderr}`);
    const binary = stdout.trim();
    return {
      home,
      // The app's data folder, which holds the session records, also holds the Claude Code it runs, under claude-code; a terminal session runs one from elsewhere and never reads them.
      desktopData: binary.slice(0, binary.lastIndexOf("\\claude-code\\")),
      // Windows has no exec -a, but there the binary takes the name it runs under from ARGV0.
      ripgrep: { argv: [binary, "--no-config"], env: { ARGV0: "rg" } },
    };
  }
  const home = await $.env.get("HOME");
  if (home === undefined) throw new Error("answer-indicator: HOME is unset");
  const { stdout: kernel } = await $.process.run(["uname", "-s"]);
  return {
    home,
    desktopData:
      kernel.trim() === "Darwin"
        ? `${home}/Library/Application Support/Claude`
        : `${home}/.config/Claude`,
    ripgrep: { argv: ["/bin/bash", "-c", EMBEDDED_RIPGREP, "rg", "--no-config"], env: {} },
  };
}
