# KOS Monitor

KOS Monitor is made from Fleet Monitor 1.6.1. Thanks to [mswdev and Fleet Monitor](https://github.com/mswdev/orca-fleet-monitor).

<img src="media/icon.png" alt="KOS Monitor icon" width="96">
![KOS Monitor with invented disk readings](media/disks.png)

See CPU, memory and disk activity for this computer and its paired machines. In **Activity**, the disk detail shows used and free space, the rate at which used space is growing, reads and writes per second, operations per second, average wait per operation and the share of time the disk was busy. Each available measurement has a 30-minute chart, and the system disk is marked.

## Install

```sh
kos plugin install amad-malik/kos-monitor
```

or in KOS: **Settings → Plugins**, add from Git with the address `https://github.com/amad-malik/kos-monitor`. KOS shows the access the plugin asks for and starts it only after you approve it. Then open **Show KOS Monitor** from the command list or choose **Monitor** in the status bar. On Linux the command may be called `kos-ide`.

### When KOS brings the monitor along

Newer versions of KOS contain KOS Monitor. **Settings → Plugins** then shows it as built in, and there is nothing to install. This built-in copy **starts by itself, without asking**, on the desktop and on a server without a window.

By default it also writes readings of this computer, **including the names of running processes and their owners**, into its own plugin log on this computer. Your own paired computers read them from there; nothing goes to anybody else.

- **Switch the monitor off:** **Settings → Plugins**, or `kos plugin disable amad-malik.kaidera-monitor`. It stays off after a restart and after an update of KOS.
- **Keep the monitor, but write no readings:** turn off **Publish this machine’s readings** in its settings. Your other computers then see only the Basic level of this one.

The plugin also runs in Orca 1.4.274 or newer: `orca plugin install amad-malik/kos-monitor`.

### What works from which version

| | KOS 0.2.28 | KOS 0.2.29, not released yet |
| --- | --- | --- |
| This computer, Mac and Linux: processor, memory, every disk with size, free space, growth and load, and warnings | yes | yes |
| A paired computer with the KOS app open and this plugin installed there | yes | yes |
| A paired server without a window: memory, estimated load, busiest workspaces | yes | yes |
| A paired server without a window: **its disks** and measured processor load | no | yes: the server itself runs the plugin |
| KOS opened in a browser | no | yes, once the server runs the plugin and KOS shows plugin panels there |

### If you have version 0.1.0

Up to 0.1.0 the plugin was called `kos-monitor` inside KOS and could be added only from a folder. KOS keeps names that begin with `kos-` for its own catalog, so from 0.1.1 it is `kaidera-monitor`. KOS therefore treats it as another plugin and would show both. Remove the old one first, then install the new one:

1. **Settings → Plugins → KOS Monitor → Remove**, or `kos plugin list` and `kos plugin uninstall local.kos-monitor`.
2. Install as above.

Changed settings do not come along: set them again. Readings of the last minutes begin anew; nothing else is lost.

## Paired servers

Pair the server in your app first. The panel finds saved pairs automatically. A paired computer that runs the KOS app shows its full readings once the plugin runs there too: installed and approved by you, or built into KOS and started by itself; run the command for the app that owns the pair. A server without a window refuses this up to KOS 0.2.28. Use the exact name shown by `environment list`.

```sh
kos plugin install amad-malik/kos-monitor --environment "<server name>"
orca plugin install amad-malik/kos-monitor --environment "<server name>"
```

Type this on the computer that has the server paired, for example your Mac: the server name is known only there. On the server itself, leave `--environment` out: `kos plugin install amad-malik/kos-monitor`. The install runs on the selected server and asks for its own full-access approval. It needs KOS 0.2.29 on that server.

## Basic and full readings

- **Basic** uses the paired host’s existing diagnostics. It shows the readings that host returns, usually memory, load-based CPU estimates and the busiest workspaces. A load-based estimate is labelled as such. A basic server does not report its disks.
- **Full** uses this computer’s sampler or a fresh reading from a compatible plugin worker on a paired machine. It can include per-core CPU, memory, activity and local volume space. Where the operating system makes the data available, it also shows activity for network, disk traffic, GPU, battery and processes.
- A saved server’s direct address is shown as host and port when available. Relay-only pairs may have no direct address. The panel keeps recent history in memory and shows when a machine was last reached.

## Settings

| Setting | Default and effect |
| --- | --- |
| Language | Follow the app; choose a language in the plugin settings. New labels use English where a translation is unavailable. |
| Fast interval | 5 seconds while the panel is visible, adjustable from 2 to 60. |
| Slow interval | 60 seconds with the panel closed, adjustable from 15 to 3,600. |
| Monitor in the background | On. Turn it off to pause polling of paired machines when the panel is closed. |
| CPU levels | 70%, 85%, and 95% for busy, strained, and critical. |
| Memory levels | 75%, 88%, and 95% for busy, strained, and critical. The separate RAM-in-use busy threshold starts at 90%. |
| Status colours | Optional overrides for OK, busy, strained, and critical. |
| Temperatures in Fahrenheit | Off. Change it to display Fahrenheit. |
| Publish this machine’s readings | On. The worker writes compact readings to its own plugin log for paired clients. Turn it off to keep this computer’s full readings out of that log. |
| Alert when memory runs short | On. Shows a desktop notification. **KOS Monitor: Send a test alert** exercises that notification path. |
| Alert about disks | On. Shows a desktop notification for low space or sustained disk activity. |
| Warn when free space is at or below | 10% free. The card then says **Disk almost full** in yellow, and in red below 5%. |
| Disk busy at and Minutes busy before warning | 90% busy for 10 minutes. The alert uses busy time, so it can trigger even when there is ample free space. |
| Cloud disk to compare | Optional. Enter the machine name and disk name as shown, separated by ` / `. |
| Cloud disk limits | Optional operations per second and total read plus write MB per second. Enter the provider's limits to see the measured share of each limit. Zero leaves that comparison off. |
| CLI path | Automatic. Set an absolute launcher path if the app’s CLI is installed somewhere unusual. |

## Requirements and limits

A server without a window shows the **Basic** level up to KOS 0.2.28 and provides no disk readings there.

The worker runs under the app user. It reads operating-system counters and uses the app CLI for paired diagnostics. It can write its own settings and diagnostic log and show desktop notifications. Published process readings, on by default, can include process names and owners; they contain no command-line arguments or file contents. The plugin does not contact an external service. Installing it from Git is a separate action by the app.

Capacity comes from the local filesystems. Linux activity comes from the kernel's block-device counters, Windows activity from available disk performance counters, and macOS activity from the storage driver. Where the system supplies no figure, the panel says **Not reported**. If the system can't associate filesystem space with a device's traffic, the volume and device appear separately. The fill rate needs several readings at the same capacity. Slow or unreadable volumes may be omitted, and history resets when the plugin restarts.

## Next

KOS Monitor inside KOS itself, so that nothing has to be installed.

## Development

Run `orca plugin test .` and `orca plugin validate .` for Orca, or the corresponding `kos plugin` commands for KOS. The preview uses invented readings. The source and the attribution are under the [MIT licence](LICENSE).
