# Agent with OpenCode

Agent is a second client for the Windows OpenCode service. The desktop app, native OpenCode mobile client and ComfyBridge share the PC's sessions and scheduled prompts. The phone needs a connection to its paired PC. The PC continues accepted work after a phone disconnects.

## Automatic startup and recovery

On linked PCs the Windows tray checks the authenticated OpenCode active-session endpoint and, when configured, the Inkling model catalogue at launch and about every eight seconds. It starts a missing service using the installed OpenCode CLI or the local llama-server path declared in the OpenCode-Inkling startup helper. The router uses the existing preset and key files. These checks do not submit prompts or load model weights. Closing the tray stops supervision and leaves native services alone.

The Agent indicator uses the cached service checks carried by the normal bridge ping. Open the meter or tray menu for separate states. Green means the endpoints responded, amber means checking or starting, and red means attention is needed. Occupied ports, timeouts and rejected credentials do not trigger destructive restarts. Failed launches retry at 30-second intervals. Unlink Agent to disable this supervision.

## Pausing PC Queue

Pause applies to the shared PC queue from a paired device or Windows Studio. The worker commits the switch in SQLite separately from the jobs. Waiting requests, including new submissions, keep their IDs, inputs, order and settings. A submitted image or video finishes, even in the middle of a batch. The worker still reconciles any outstanding ComfyUI submission after a restart.

For a running Agent, Pause requests a safe stop with one standard steer message. It keeps the current turn's GPU access while the agent finishes its work. Delivery uses a saved OpenCode message ID so an acknowledgement lost in transit can be retried. The agent decides how to respond. Resume shows the number of waiting jobs and releases those jobs only. To continue a halted turn, open its original chat and send a follow-up. Stop and Skip remain separate cancellation actions.

## Working in Agent

Open **Automations** to fill the main pane with schedules. A clock marks linked sessions. The archive button beside a session moves it out of the main list. Use the same control in Archive to restore it.

While a turn is running, Stop takes the place of Send. Type a message and select **Steer** to deliver it before the next model call in the active session, or **Queue** to add a separate turn to PC Queue. Steering requires the session to still be running. A queued turn waits its turn alongside image and video jobs.

The latest tool opens automatically. Expand grouped steps to review previous calls. Tap the meter for timing, context and token details. Very long turns may show statistics for recent steps only. Markdown is rendered locally with raw HTML and remote images disabled.

## Link a PC once

**Only link a PC when you trust every paired device with OpenCode access.** A paired device can read sessions and tool output, submit prompts, respond to permission requests and schedule work with the Windows user's OpenCode permissions. Review the tools and permissions configured in OpenCode first.

1. Start OpenCode Desktop on Windows and make sure a session works. This integration targets the local 2.x service, tested with 2.4.6. It expects a local password-protected service and a JSON configuration at `~/.config/opencode/opencode.json`.
2. Install ComfyBridge Beta 147 or later on the PC. In PowerShell, run the following command using the Python executable from your ComfyUI environment.

```powershell
& 'E:\ComfyUI-Zluda\venv\Scripts\python.exe' "$env:LOCALAPPDATA\ComfyBridge\app\link_opencode.py" --enable
```

3. The helper backs up changed OpenCode settings to the private ComfyBridge data folder and appends a local plugin. It keeps existing plugins in order. If Agent reports an inactive gate, reopen OpenCode after current work finishes. Keep the ComfyBridge server on for joint scheduling.
4. On Android, install the matching APK and use normal ComfyBridge pairing. No second remote port or OpenCode password goes to the phone. Windows updates refresh the local plugin for linked installations only.

To disable Agent, let accepted jobs finish and rerun the command with `--unlink`. This removes the link key and the ComfyBridge plugin entry. The native sessions, native remote connection and other plugins remain in place.

## Use Agent

- Choose **Agent** above Browse. Tap a session or use **New session** to choose a PC folder. Search, page through older conversations, or open **Archived**. Use the session menu to rename, archive or restore a conversation.
- Swipe right to show OpenCode sessions. Swipe right again to bring the ComfyBridge menu and PC Queue over that drawer. Swipe left to dismiss one layer. At desktop widths of 1,140 pixels and up, ComfyBridge stays on the left, sessions sit in the middle and the conversation stays on the right. Close the sessions column with × for more writing space. The queue count also opens PC Queue.
- Send a message, see live replies, expand tool steps, answer requests and queue follow-ups. Open **Automations** for existing schedules or to schedule a prompt in the selected session. OpenCode manages the timers. New prompts support a one-time instant, a repeat interval or a cron expression.
- The context ring shows the last reported model step's token count against that model's configured window. Tap the ring for exact numbers. Live tok/s uses an approximate ten-second text, tool and reasoning event rate. At rest, the meter uses reported output tokens and step timings when available. The original meter stays installed in OpenCode.
- Notes remain in **Image** and **Video**. Swipe left from the editor or use the right caret by the prompt controls.

## Scheduling and recovery

The worker stores an Agent receipt alongside image and video jobs in the same SQLite queue. A bridge turn reaches the native service at dispatch. A pending bridge message appears in ComfyBridge until dispatch. OpenCode owns the conversation from that point. A stable message ID makes retries safe after a lost acknowledgement. The worker clears the queued prompt copy after delivery, retaining the session link and request digest.

The admission plugin waits before model resolution and model requests. Native sessions also appear in PC Queue. The existing Inkling queue still orders related sessions on this PC. Child tools and background jobs retain the same turn until the session family is quiet. If OpenCode has already assigned its next slot, the worker honors that owner to avoid waiting on two different sessions. A running render keeps its turn. PC Queue can reopen an Agent session or cancel its work. A phone can cancel its own queued turns individually. The desktop can stop jobs from any client.

The renderer is asked to release idle model memory before Agent starts. [Consecutive Agent turns](queue-reuse.md) verify that the renderer is still idle and clear before skipping the repeated purge. For this PC's OpenCode-Inkling router the worker unloads resident Inkling models before starting a render. Other provider installations manage their own model lifetimes. The bridge coordinates work through its queue and the linked OpenCode service. Direct submissions from unrelated clients to ComfyUI or other inference servers are outside this scheduling boundary.

The gate calls the local worker or asks the tray to wake it. Repeated connection refusals from both allow standalone native OpenCode use with ComfyBridge closed. A timeout by itself never grants admission. On startup the worker checks active native sessions and resumes saved work. Keep the PC online for new mobile submissions.

## New conversations

New session opens a draft immediately. Choose the agent, model and PC working folder beside the composer. ComfyBridge remembers choices separately for each linked PC in local client storage. Opening a draft does not create a record in OpenCode. The first message creates the session and applies the selected model before dispatch through the normal queue. A scheduled helper never becomes the selected agent for a manual chat.

## Scheduled runs

OpenCode can run a scheduled prompt in a new child session every time. The Agent sidebar lists these runs with a clock when the parent session, subagent and session title match the automation. Other helper sessions remain hidden. The first lightweight page uses cached automation information and the full refresh reconciles it. Renaming the run or deleting the automation can remove this match. The queue still coordinates the session family as one GPU owner.

## Client scope

The shared interface covers text, session history, tool steps, permissions, basic forms, model and agent selection, and automation controls. OpenCode Desktop remains available for advanced forms, file attachments, editor integration and plugin management. ComfyBridge shows attachment names and bounds large tool previews. It does not copy the native database or expose a general OpenCode proxy. Only approved fields are forwarded, and changed messages are sent incrementally while a conversation is open.

For regression tests run `test_agent.py` and `test_bridge.py` from the bridge test suite, plus `node tests/agent.cjs` and `node tests/agent-gate.cjs`. The browser suite uses synthetic sessions. The worker suite simulates image and video processing.
