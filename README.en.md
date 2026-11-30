# dsh-context-watch

Context sentry for [DeepSeek Harness](https://github.com/deepseek-ai). It watches every live session's context pressure and warns **before** the window fills up — during the task, not after it breaks.

## What it does

**1. Live warning inside the task (per model step)**

When any session crosses the threshold, the next step's prompt carries a line:

```
⚠ 上下文告警：本会话已用 80%（剩 200k）。已经过半程：接下来别一次性读大文件
或整段输出，长任务分段写盘、分段交付，给自己留出收尾的余量。
```

Above 90% it switches to the hard version: flush intermediate results to disk, finish the current section, then compact or open a new session.

**2. A strip under the composer — only when it matters**

| State | What you see |
|---|---|
| all fine | nothing (DSH already shows a percentage; this does not take space) |
| current session ≥75% | amber bar + “偏高” |
| current session ≥90% | red bar + “快满了” |
| another session is hot | “其他会话 92% · 另有 N 个” |

**3. Settings page “上下文哨兵”**

Every live session sorted by usage, plus two sliders for the thresholds (40–95% / 50–100%).

**4. Tool `context_status`**

On-demand table (or `format=json`), so the model can decide “should I compact now?”.

## Data source

`tokenMeter.contextPressure(session)` → `pressureTokens` / `contextWindow`. These are DSH's own numbers, not estimates. Sampled every 15 s. The plugin is read-only: it never mutates a session or a log.

## Install

```bash
# local directory
#   Plugins → Add plugin → point at this folder
```

Or install the bundle directory through the plugin manager. Requires DSH with `tokenMeter` and `sessions` services (any recent build).

## Config

```yaml
enabled: true
warnRatio: 0.75     # amber
dangerRatio: 0.9    # red
sampleMs: 15000     # sampling interval
showInComposer: true
promptHint: true    # inject the in-task warning
```

## Files

```
index.js            host half: sampling, snapshot route, tool, prompt warning
client.js           browser half: composer strip + settings page
cordis.patch.yml    default config
```

MIT.
