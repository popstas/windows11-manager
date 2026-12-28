## FancyZones coordinate system & DPI gotchas

Two different coordinate spaces meet in this project, and mixing them up is a
recurring source of bugs (see git history around 2026-08-18: a commit removed
the DPI division below on the wrong theory that both spaces were the same —
verified wrong by a live check on a scaled monitor, and reverted):

Source of truth for this section: the vendored library itself,
`vendor/node-window-manager/src/classes/window.ts` (`getBounds()`/
`setBounds()`, ~lines 22-56) and `vendor/node-window-manager/src/classes/
monitor.ts` (~lines 17-23). Describe the mechanism from that code, not from
reasoning about it — a wrong retelling of this exact mechanism has broken
placement twice in one day.

- **`Monitor.getBounds()` / `Monitor.getWorkArea()`** return whatever the OS
  addon hands back, **unmodified** — no division, no multiplication
  (`monitor.ts`). Example from popstas-pc: the MSI monitor,
  `getScaleFactor() === 1.25`, `getWorkArea()` returns `2893x1728`.
- **`Window.getBounds()` / `Window.setBounds()`** live in a different space:
  the wrapper itself **divides** the raw bounds by
  `this.getMonitor().getScaleFactor()` inside `getBounds()`, and
  **multiplies** back inside `setBounds()` (`window.ts`). This is wrapper
  arithmetic, not an OS-level "physical vs logical" distinction — it happens
  in this JS/TS code, using the scale of the monitor the window currently
  sits on. On the same MSI monitor, a window's bounds live in `2314x1382`
  (`2893/1.25`, `1728/1.25`, rounded).
- **FancyZones' `editor-parameters.json`** (`monitor-width`/`-height`,
  `work-area-width`/`-height`, `left-coordinate`/`top-coordinate`) and
  `custom-layouts.json` zone coordinates come from the same space as
  `Monitor.getBounds()`/`getWorkArea()` above — unmodified monitor values, not
  the `Window` space. `src/monitors-helpers.js` documents the config side of
  this: numbers written into `windows11-manager.config.yaml` are the ones a
  human reads off the OS (e.g. "4K at 125% looks like 3072x1728"), which is
  why `matchMonitorBySize()` multiplies `m.bounds` by `getScaleFactor()` when
  matching. Any code that takes a rectangle out of monitor/zone space and
  feeds it to `setBounds()` (or vice versa) must divide (or multiply) by the
  target window's monitor scale factor to cross between the two spaces. Two
  call sites do this today:
  - `calcFancyZonePos` (`src/fancyzones-helpers.js`), fed `scaleFactor`
    computed in `fancyZonesToPos()` (`src/fancyzones.js`) from the zone's
    monitor `dpi`. `physical: true` skips the division (and `monitorsOffset`)
    for a DPI-aware caller that moves its own window - `GET
    /claude-wt/zone-rect` (`head-zones.md`).
  - `layoutWorkArea()` (`src/claude-layout.js`), via `toWindowSpace()`
    (`src/claude-layout-helpers.js`), which divides `mon.getWorkArea()` by
    `mon.getScaleFactor()` before handing it to `tileGrid()`/`cascade()` —
    without this, windows on a scaled monitor were sized in monitor pixels
    and spilled onto the neighboring monitor below.

**Possible trap on a non-primary monitor (hypothesis, not confirmed — don't
blind-fix it):** it was suspected that `calcFancyZonePos` divides a
non-primary monitor's zone by that monitor's own DPI while Windows'
DPI-unaware virtualization might scale the *entire* virtual desktop by the
**primary** monitor's factor instead, which would overshoot a zone on any
other monitor by roughly `left-coordinate × (1 − 1/primaryScale)` px. This is
*not* what the vendored code shows: `Window.getBounds()`/`setBounds()` always
use `this.getMonitor().getScaleFactor()` — the scale of the monitor the
window is *on*, not the primary monitor's. So this specific mechanism doesn't
follow from the code as written, and it has not been confirmed live either.
Treat it as unverified until checked on the actual iiyama+MSI setup (compare
a zone's expected vs actual landing position on the non-primary monitor). Do
not "fix" this without that check — the user's config has accumulated
`monitorsOffset` corrections over the years that may already compensate for
whatever the real behavior turns out to be.

**Confirmed inter-monitor trap:** `Window.setBounds()` reads the scale factor
of the monitor the window is *currently on* before the move, not the monitor
it's moving to (`window.ts` — `getMonitor()` is called fresh inside
`setBounds()`, but that still reflects the window's position at call time).
Moving a window across monitors with different scale factors in one
`setBounds()` call therefore uses the wrong factor. `src/placement.js`
(~lines 98-108) works around exactly this: after the first `setBounds()`, it
re-reads the window's new monitor scale, and if it changed, calls
`adjustBoundsForScale()` and `setBounds()` again to correct for the
mismatch.

### Known issues
- **Stale FZ data**: `editor-parameters.json` is only refreshed when the FancyZones editor is opened (Win+Shift+`) or after a **full system reboot**. Simply restarting PowerToys does NOT regenerate it. Stale data can have wrong DPI (192 vs 96) and wrong coordinates
- **Duplicate monitor matching**: `getMonitor()` in monitors.js matches by logical resolution. Two monitors with same logical size (e.g., both 1920x1200 — one native, one scaled from 3840x2400) return the same physical monitor. Visible as duplicate IDs in `mons` output
- **Verify with MultiMonitorTool**: Use it to see actual logical coordinates Windows is using — these are the ground truth for setBounds()

### Debugging placement
- `node src/index.js place` — run placement, logs show `from` → `to` for each window
- `debug: true` in config enables verbose logging to `data/windows11-manager.log`
- Config loaded from, first hit wins: `%APPDATA%\windows-mqtt\windows11-manager.config.yaml`, `%APPDATA%\windows11-manager\config.yaml`, `~/.config/windows11-manager.config.yaml`, `./windows11-manager.config.yaml`, `<repo>/config.yaml`
- `node src/index.js config-dump [path] [--json]` prints the parsed config, `config-verify <a> <b>` lists the paths where two configs differ (exit 1 on a difference)

