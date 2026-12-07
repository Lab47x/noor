---
title: Your data and keys
description: Noor keeps your projects, media and keys on your computer. Only the requests you make to AI companies leave it, and keys are sealed with your system keychain.
---

## Everything stays on your computer

Noor is a desktop app. Your workspaces, projects, scripts, threads, memory and media live on your computer, not on a Noor server. There's no Noor account to sign in to.

| What | Mac | Windows |
| --- | --- | --- |
| Pictures, voices, sound and your recordings | `Documents/Noor/media` | `Documents\Noor\media` |
| The database: workspaces, projects, threads, scripts, memory | `~/Library/Application Support/Noor/database` | `%APPDATA%\Noor\database` |
| Account settings and sealed keys | `~/Library/Application Support/Noor` | `%APPDATA%\Noor` |

Media files are ordinary files, sorted into a folder for each workspace and project. You can open, copy and back them up like any other document.

## What leaves your computer

Only the requests you ask for, and only to the company that does the work:

- **Writing** goes to the model you connected in [Accounts](/docs/accounts/overview/): Anthropic, through Claude Code or an API key, or OpenAI, through ChatGPT or an API key. The request carries what the agent needs for that step, such as the brief, the script and project memory.
- **Pictures, narration and sound** go to the [media providers](/docs/accounts/media-providers/) you added: Google, OpenAI or ElevenLabs. The request carries the prompt, the line being voiced, and reference images of the characters in the shot. Voice samples you play in Settings come straight from ElevenLabs. {soon}

Each company handles your requests under its own terms and privacy policy. Read them before you connect an account.

Noor itself sends nothing anywhere: no usage data, no crash reports, and no copies of your work.

> [!NOTE] Offline mode
> With no model connected and no media keys, nothing leaves your computer at all. The coordinator works by keyword, and agents make placeholders.

## How keys and sign-ins are kept

When you save an API key or sign in, Noor:

1. checks it once with the company it belongs to,
2. seals it with AES-256-GCM encryption in a file in the Noor settings folder,
3. keeps the sealing key locked by your computer's own keychain: **Keychain** on a Mac, **Windows Data Protection** on Windows.

Noor sends each key only to its own company, never shows it again in full (cards show the last few characters), and never writes keys to its logs.

**Claude Code** keeps its own sign-in. Noor never sees or stores your Claude login: it asks the Claude Code on your computer to do the work. See [Claude Code on this computer](/docs/accounts/claude-code/).

> [!WARNING] Keys don't move to a new computer
> Sealed keys only open on the computer that sealed them. If you copy the Noor folders to a new computer, your work comes across but your connections show as not connected. Add your keys and sign in again there.

## The microphone

Noor uses the microphone only to record narration and recitation in the script. Your computer asks for permission the first time you record. Noor grants the microphone to its own pages only, and never the camera, your location or anything else.

{os:To change it later, open **System Settings › Privacy & Security › Microphone** and turn **Noor** on or off.|To change it later, open **Settings › Privacy & security › Microphone** and turn microphone access for desktop apps on or off.}

## Links

Links to other websites, such as a provider's sign-up page, open in your default browser, never inside Noor.

## Remove your data

To remove everything Noor stored:

1. Remove the app: {os:drag **Noor** from Applications to the Trash.|open **Settings › Apps › Installed apps**, find **Noor** and choose **Uninstall**.}
2. Delete the two folders in the table above.
3. Delete or revoke the API keys you created, on each company's website.

Removing the app alone keeps your work, so you can install Noor again and pick up where you left off.
