# Changelog

## 0.1.6

- An open panel no longer keeps its old readings after the monitor or its server was started again. In KOS in a browser it did so until it was opened anew; now it fetches the new readings within a few seconds.

## 0.1.5

- The README says what is different when KOS brings the monitor along: it starts by itself, without asking, and by default writes readings with process names and their owners into its own log on this computer. It also says how to switch off the monitor, or only these readings. The program is the same as 0.1.4.

## 0.1.4

- A disk that is almost full is said on the computer's card, instead of OK: **Disk almost full**, with its name and what is free. Yellow at or below the limit in the settings (10% free), red below 5%. The line in the status bar says the same.

## 0.1.3

- The switch for the disks of a server is gone again. The disks come from the plugin on the server itself, with KOS 0.2.29. An automation that 0.1.2 put on a server is taken away by itself.
- A very narrow panel is no longer cut at the right.
- The README says on which computer the install command is typed.

## 0.1.2

- Disks of a paired Linux server without a window, already with KOS 0.2.28: size, free space, growth, traffic, wait and busy time of every disk, and measured processor load, once a minute. A switch for each server puts one automation there and takes it away again. The warnings for low free space and busy disks work with it.
- The panel is one document, so KOS in a browser can show it once the server itself runs the plugin (KOS 0.2.29). Built from its sources with `npm run panel`.

## 0.1.1

- New id `kaidera-monitor`, so KOS can install the plugin from GitHub. The name stays KOS Monitor. The README says how to change over from 0.1.0.
- A sign of its own in the row of panels: a gauge on a disk.
- The small curves of a computer that was just found cover the time since its first reading and say how long that is, instead of 30 almost empty minutes.
- The README says what works from which version of KOS.

## 0.1.0

- Start KOS Monitor.
- Support KOS and Orca launcher discovery.
- Add per-disk space, activity, charts, cloud comparisons and configurable warnings.
