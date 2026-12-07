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

## Install on a Mac

:::steps
### Pick the right download

Download the installer that matches your Mac:

| Your Mac | File |
| --- | --- |
| Apple silicon (M1, M2, M3, M4 and later) | `Noor-<version>-mac-arm64.dmg` |
| Intel processor | `Noor-<version>-mac-x64.dmg` |

To check, open the Apple menu and choose **About This Mac**. The **Chip** or **Processor** line tells you which you have.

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

Download `Noor-<version>-windows-x64.exe`.

### Run the installer

Open the file. If Windows shows **Windows protected your PC**, choose **More info**, then **Run anyway**.

The installer asks where to put Noor. The suggested folder is fine for most people. Noor installs for your Windows user only, so you don't need an administrator password.

### Open Noor

Open **Noor** from the Start menu.
:::

## The first time you open Noor

Noor opens on the **Inbox** of a sample workspace. The sample projects are there to explore: they show finished scripts, storyboards, threads waiting on you and a project that can't render yet because a recording is missing. Click around freely. Nothing you do there leaves your computer.

![The Inbox: threads that need you are listed on the left, and the selected one opens on the right.](/docs/img/inbox.webp "The Inbox lists everything that needs a person. Select a row to see it on the right.")

> [!SOON] Your own workspace on first launch
> In the first release, Noor asks you to name your own workspace the first time it opens, and the sample project becomes optional. Until then, you start in the sample workspace and add your projects there.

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
