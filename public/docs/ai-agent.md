# How to Use the AI Agent

## Modes
| Mode | Behaviour |
|---|---|
| Auto | Smart routing picks a connected model per request and shows the reason |
| Coding | Write / modify code (agentic when the request asks to build/change something) |
| Debug | Find and fix errors; prefers tool-capable models |
| Planning | Architecture and task breakdown, no file changes |
| Agent | Always runs the autonomous agent loop |
| General Assistant | Everyday questions |
| Fast | Prefers the fastest connected model, shorter answers |
| Deep Reasoning | Prefers reasoning-capable models |

## What the agent can do
Read the project structure, read/create/edit/rename files, create folders, **delete files (requires your approval unless you disable that in API Settings)**, run terminal commands, install dependencies, build, run tests, read errors and fix them, update its visible plan, and finish with a summary.

## Activity panel
Every status (Thinking, Planning, Reading files, Creating files, Editing files, Running terminal, Installing dependencies, Testing, Debugging, Building, Packaging ZIP, Commit ready, Pushing to GitHub, Completed, Failed) is an event the backend persisted in `agent_events`. The panel never displays the model's internal chain-of-thought, only actions and results.

## Controls
- **Stop** – aborts a chat stream or cancels an agent run.
- **Resume** – long runs pause at the serverless time budget with a checkpoint; Resume continues from the last step.
- **Retry / fallback** – when a model fails you get a list of other connected models. DEPAI never switches models silently; a `model_switched` event records your choice.
- **Edit prompt / Regenerate / Copy** – hover a message.
- **Approvals** – pending deletions appear in the activity panel with Delete / Keep buttons.

## Attachments
The paperclip offers **Upload ZIP**, **Project Files**, **Source Code** and **Attach Documents**. ZIPs are extracted safely into a project; files are never executed automatically.
