---
title: Install Noor
description: Noor runs on your own computer, on macOS and Windows. Download the installer for your system, open the app once, and you're ready to make your first project.
---

## What you need

- **A Mac** with a recent version of macOS, on Apple silicon or an Intel processor, **or a Windows PC** with 64-bit Windows 10 or 11.
- **Free disk space:** a few hundred megabytes for the app, plus room for the pictures and sound your stories make.
- **A microphone**, if you want to record narration or recitation yourself. A headset or the built-in microphone works.
- **An account with an AI model** for writing, such as Claude Code, ChatGPT, or an Anthropic or OpenAI API key. You can connect it after you install. See [Connect a model](/docs/accounts/overview/).

> [!NOTE] Everything stays on your computer
> Noor has no Noor account and no cloud storage. Your projects, scripts, pictures and recordings are saved on your computer. Only the requests you send to the AI providers you connect leave it. Read more in [Your data and keys](/docs/accounts/privacy/).

## Where to download Noor

Every version of Noor is on the [Noor releases page](https://github.com/musabshahab/noor/releases), newest first. Noor is in beta, so each version there is marked **Pre-release**. Open the newest one and find its files under **Assets**.

> [!NOTE] The first time you open it
> The beta installers aren't signed yet, so your Mac or PC asks you to confirm the first time you open Noor. The steps below show where.

## Install on a Mac

:::steps
### Pick the right download

On the [releases page](https://github.com/musabshahab/noor/releases), download the installer that matches your Mac:

| Your Mac | File |
| --- | --- |
| Apple silicon (M1, M2, M3, M4 and later) | `Noor-<version>-mac-arm64.dmg` |
| Intel processor | `Noor-<version>-mac-x64.dmg` |

For the first beta, for example, the Apple silicon file is `Noor-0.1.0-beta.1-mac-arm64.dmg`. To check which Mac you have, open the Apple menu and choose **About This Mac**. The **Chip** or **Processor** line tells you.

### Copy Noor to Applications

Open the `.dmg` file and drag **Noor** onto the **Applications** folder. Then eject the disk image.

### Open Noor the first time

Open **Noor** from Applications. If macOS says it can't check Noor for malicious software, choose **Done**, then:

1. Open **System Settings** and go to **Privacy & Security**.
2. Scroll to **Security** and choose **Open Anyway** next to the message about Noor.
3. Confirm with your password or Touch ID, then choose **Open**.

You only do this once. After that, Noor opens like any other app.
:::

> [!WARNING] If macOS says Noor "is damaged"
> That message means the copy you downloaded was changed or only partly downloaded. Move Noor to the Trash, download the installer again, and install the new copy. Don't use a copy that macOS calls damaged.

## Install on Windows

:::steps
### Download the installer

On the [releases page](https://github.com/musabshahab/noor/releases), download `Noor-<version>-windows-x64.exe`, for example `Noor-0.1.0-beta.1-windows-x64.exe`.

### Run the installer

Open the file. If Windows shows **Windows protected your PC**, choose **More info**, then **Run anyway**.

The installer asks where to put Noor. The suggested folder is fine for most people. Noor installs for your Windows user only, so you don't need an administrator password.

### Open Noor

Open **Noor** from the Start menu.
:::

## The first time you open Noor

Noor opens on **Welcome to Noor**. There's no account to create, and everything you make stays on your computer.

![The Welcome to Noor screen, asking for your name and your workspace.](/docs/img/welcome.webp)

1. Enter **Your name**.
2. Name your **Workspace**, the home for your characters, styles, voices, rules and projects. If you leave it empty, it's named after you, such as "Sam's studio".
3. Tick **Add the sample projects** if you'd like examples to look around in. You can ignore them later.
4. Choose **Start**.

Noor opens your workspace's **Projects**, ready for your first project. See [Quickstart: your first story](/docs/get-started/quickstart/).

### The sample projects

The sample projects come in two example workspaces of their own. Switch to them from the workspace menu at the top left of the sidebar. They show finished scripts, storyboards, threads waiting on you and a project that can't render yet because a recording is missing. Click around freely. Nothing you do there leaves your computer.

![The Inbox: threads that need you are listed on the left, and the selected one opens on the right.](/docs/img/inbox.webp "The Inbox in a sample workspace. Select a row to see it on the right.")

## Where Noor keeps your work

| What | Mac | Windows |
| --- | --- | --- |
| Pictures, voices and recordings | `Documents/Noor/media` | `Documents\Noor\media` |
| Database, settings and sealed keys | `~/Library/Application Support/Noor` | `%APPDATA%\Noor` |

Back these folders up the way you back up your other documents. To move to a new computer, install Noor there and copy both folders across before you open it. Your keys stay sealed to the old computer, so connect your accounts again afterwards. See [Your data and keys](/docs/accounts/privacy/).

## Next steps

:::cards
- [Quickstart](/docs/get-started/quickstart/) Make your first project and get a script written.
- [Connect a model](/docs/accounts/overview/) Let the coordinator and agents write with Claude or ChatGPT.
- [A tour of the window](/docs/get-started/tour/) Learn what each part of the screen is for.
:::
