# AutoTidy

Review parked and running coding agents in one Herdr panel. Jump to the right machine, retrieve a parked terminal or close a reviewed group. A configurable worker can close idle agents directly or give you a grace period first.

![AutoTidy](preview.png)

## What you see

Use the Herdr theme. In a tab or 680 × 600 dialog, show a 52 px header with a 16 px title, a language button and **Refresh** on the right. A scrollable list has **Parked** and **Running** sections. Each 38 px section heading carries a count and, when available, select and close actions. Each 54 px row shows a 13 px title and 11 px details for machine, space, agent and status. Use accent text for navigation, red for close and a selected background for checked rows. The footer stays visible with worker status, the idle rule and **Settings**. The preview uses example sessions with Favorites installed.

## How it behaves

- Restore a missing worker on panel load only if a saved policy enables it. Apply the optional local timeout to idle and cooldown checks on this machine. Keep the main timeout on remote machines. Rotate the worker log and omit session details.
- Click a running title to focus its pane. Click a parked title to cancel its countdown and reconnect it. Hover highlights a row. The compact variant adds a tooltip. Show working, blocked and error states without close controls. Idle and done rows can enter manual review. Mark unseen done results when protection is on.
- Select one row, check several or choose all in one section. Preview the titles and skip reasons. For a mixed batch, offer **Local only**. Confirm once, validate each target again, and show failures. Escape cancels review before dispatch. With Favorites installed, offer **Star** and **Star and close**. The latter requires a verifiable native history and a persisted, reread bookmark before closing.
- Settings accept whole minutes or hours convertible to whole minutes and presets from 30 minutes to 24 hours. Default to direct close after 24 hours. Optional parking starts a six-hour grace period only after the terminal detaches. Editing is local until save. Escape discards the draft. Saving an enabled policy can start the worker. Turning it off retains manual close and cancels pending deadlines.
- Protect unseen done, pinned and saved conversations by default. Disable the favorites switch when the companion is missing or incomplete. Automatic cleanup skips visible tabs, shells, child owners, busy or unknown reports, incomplete machine snapshots and changed identities.

## Built from

Use `shared` and `setShared` with `herdr.sessionMods.language` for the shared English and Simplified Chinese preference. Default to English. Translate the settings, confirmation prompts and helper messages without touching the policy or the list of targets.

Ship only `mods/auto-tidy/` as the installable folder. `mod.json` registers palette entries for `tab.new`, `mod.open` and `auto-tidy.settings`. `main.js` extends the panel in `panel.js` using GPUI flex rows, `InputState` and `Switch`. A custom layout can give its block `content.mod` of `auto-tidy` and `content.props.bare` of `true` for a 32 px header and 78 px rows. The optional fold control requires a separate sidebar that declares `autoTidyFold`. This package installs no sidebar or keys.

Use `agents()`, `terminals()`, `layout()`, `theme()`, `nextCommand()`, `readTextFile()` and `watchFolder()`. Guard side effects during `checking()`. Use `exec` for Node helpers. Read Core through `hc connect` and `hc get`, and window facts through `herdr-app ls`. Use `terminal.park`, `pane.focus`, `hc label` and `hc kill` with explicit addresses. Start one independent `auto-tidy` worker with `hc run --no-parent`. Store settings, parking, cooldowns, heartbeat and the shared bookmark archive under `data/attic`. Serialize writes with SQLite and replace JSON atomically. Native matching can run Python 3 or `agy` through `hc exec` on the original machine.

## Watch out

Use Node 22.15+ and Herdr Desktop with `hc` on PATH. Parking consumes memory. Closing can lose unsent text, and the first scan can act immediately. Bind confirmation to the machine, process, native evidence, status, activity, location and policy. Recheck after slow lookups. Core cannot atomically combine the check and the kill. Preserve Core history. Keep uncertain parked items without a deadline. Check Favorites file stamps before honoring an opt-out. Keep the worker separate from the terminal that started it.

Use isolated Python with `-I -S` for history checks, including first-time save and close. Check the mod with `node --test` and `herdr-app check mods/auto-tidy`. Preview with `node reaper.mjs --dry-run` from an isolated installation.

## Done when

Verify that a visible pane, a pinned agent and a worker with children stay open. Park a disposable idle agent, retrieve it and check that it gets a fresh idle period. Cancel a mixed batch and verify that every terminal survives.
