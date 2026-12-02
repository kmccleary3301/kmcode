# Moving threads between machines

Link the machines in **Settings → Connections** before moving a thread. See [Remote access](./remote-access.md) for setup instructions.

## Read a linked thread

A delegated thread on a linked machine can be opened from **Related threads** as a read-only view. Choose **Connect to interact** to pair this device with that machine and open the thread there. If the machine is unreachable, you can keep reading the linked view and try connecting later. Files, images, and HTML renders stay on that machine until you connect directly.

## Continue on another machine

From an idle thread, open its sidebar menu or the command palette and choose **Continue on another machine…**. Pick a linked machine. If prompted, select the project to use there. When no matching project exists, choose **Add project and move** to clone it on the destination.

You can also ask the agent to move the thread. It can request a move, but you choose the destination and confirm or decline on the request card. If you accept while a turn is running, the move stays pending until the reply ends. Choose **Keep it here** or send another message to cancel. If the destination is connected here but still needs a link, set one up from the request card.

The thread moves with its conversation and working code, including unpushed commits, uncommitted edits, and new files. It continues in a new worktree of the same project; the original becomes read-only and links to the destination thread. Open the destination through its linked view or connect to that machine to continue there.

Ignored files such as `.env` stay behind. A move larger than 50 MB asks you to push the branch first, and long conversations arrive with their most recent messages. Thread moves require a repository without Git submodules. If the destination branch has commits the source does not, the move is refused without changing either side. Git LFS files stay on the source machine.

On a link with less than full access, the moved thread keeps that link's access mode. Its agent cannot change other threads on the destination or use that machine's links. Moving from an app also connected directly to the destination lifts this restriction. Otherwise, open the thread there and choose **Make it a normal thread**.

A failed move leaves the original thread available and shows the failure. If offered, choose **Try again** from the notice.
