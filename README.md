# AutoTidy for Herdr

Close idle coding agents on a timer, or park them first so you can bring them back. Review a single terminal or a batch before closing it by hand, with separate counts for local and remote machines.

[Simplified Chinese guide](mods/auto-tidy/README.md) · [Chinese preview](preview.zh-CN.png) · [How it works](RECIPE.md) · [MIT License](LICENSE)

**Read before starting the worker.** The default policy closes the entire terminal after 24 hours of inactivity. Agents that already qualify can close on the first scan. Unsent input can be lost. Parking keeps the process in memory until you restore it or the grace period expires.

![AutoTidy showing an agent parked on a remote machine and four active agents, using sample data](preview.png)

## Install and preview

1. Use [Herdr Desktop](https://herdr.dev/) with `herdr-app`, `hc` and Node.js 22.15+ on PATH. The mod uses built-in Node modules. There is no npm install step. Tested on Windows with Herdr App 0.1.21 and Node 24.
2. Read the code and copy only [`mods/auto-tidy`](mods/auto-tidy) into the app's `mods` directory. Keep the folder name. The default destination is `~/.config/herdr-app/mods/auto-tidy`. Use `HERDR_APP_HOME` if you customized the app home. Check for an existing installation first.
3. From the **installed** `auto-tidy` folder, run `node reaper.mjs --dry-run` with Herdr open. Check every `would-` line. This command does not start a worker or close terminals.
4. Search for **AutoTidy** in the command palette (`Ctrl+Shift+P` or `Cmd+Shift+P`). Choose **Open tab** or **Quick cleanup**. Open **Settings** to review the policy before saving or starting the worker. For manual use, turn off **Auto-close idle agents** and choose **Save and disable**.

English is the default. Use the language button next to **Refresh** to switch between English and Simplified Chinese. Herdr remembers the choice across AutoTidy, Favorites and History. Command palette titles stay in English and accept search terms in either language.

After you save an enabled policy, loading the panel starts a missing worker. A fresh install or a disabled policy leaves it stopped. To restore the worker when Herdr opens, keep the panel mounted in your startup layout. In **Settings**, enable **Shorter idle time for local machine** to set a separate local timeout. Remote agents keep the main timeout.

The default schedule protects unseen results, pinned agents and favorites. The worker skips visible tabs, plain shells, agents with children and uncertain or busy states. Manual close can include the current tab and unread results after confirmation. **Local only** limits a mixed selection to local terminals. A final check narrows the race between reading state and closing the terminal. Core does not offer an atomic conditional close.

## Permissions and data

`data/attic/worker.jsonl` records timestamps, scan status, action types, local or remote scope and error codes. It rotates at 512 KiB and keeps one previous file. Dry runs leave this log untouched.

The mod runs local Node helpers, reads Herdr window and Core state, and can park, relabel, focus and end terminals on connected machines. It saves policy, process metadata, titles, locations and heartbeat information in `data/attic` under the app home. Checking existing favorites, starring an agent and choosing **Star and close** even for the first bookmark can all trigger native history lookups. These can run isolated Python 3 or the agent CLI via `hc exec` on the original machine, including a remote host. There is no external analytics service in the mod.

Optional [Favorites](https://github.com/SunnyRx/herdr-favorites) adds **Star and close**. A missing or damaged companion keeps existing bookmarks protected. [History](https://github.com/SunnyRx/herdr-history) can record confirmed exits independently. AutoTidy alone does not create a backup. Each mod works with the command palette and leaves your layout and keys alone.

## Stop, upgrade or remove

Disable automatic closing, restore parked terminals you still need, then inspect `hc get auto-tidy --json`. Confirm the local command points to this installation's `reaper.mjs --watch`. Stop only that worker with `hc kill` and its verified terminal ID before replacing or removing the folder. Removing files alone may leave a worker running. Preserve `data/attic` if you use Favorites. There is no system startup task.

## Verify a checkout

```sh
node --test
herdr-app check mods/auto-tidy
```

The tests use temporary stores and simulated terminals. New runtime files must also be added to the allowlist in `.gitignore`.
