# Terminal history

Each terminal keeps up to 5,000 lines and 8 MiB of scrollback on its environment
server. T3 Code removes the oldest output when either limit is reached. A long
line can be shortened at the start. New terminal output is not truncated.

These limits apply when you reconnect and when T3 Code restores saved terminal
history. A client can show less scrollback than the server keeps.

## Cycling through terminals

With a terminal focused, use `Cmd+Shift+]` for the next terminal and `Cmd+Shift+[` for the
previous one on macOS. On Windows and Linux, use `Ctrl+Alt+]` and `Ctrl+Alt+[`. Cycling wraps
through tabs and split panes in the focused drawer or right panel. Change these shortcuts in
Settings > Keybindings.
