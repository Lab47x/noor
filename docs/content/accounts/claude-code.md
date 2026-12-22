---
title: Claude Code on this computer
description: If Claude Code is installed and signed in on your computer, Noor can use it to write, with your own Claude plan.
---

Noor runs **your own Claude Code** to do its writing. Claude Code keeps its own sign-in: Noor never sees your password or token. Requests count toward your Claude plan, not toward your [budget](/docs/accounts/budgets/).

## Before you start

You need **Claude Code** installed on the same computer. If you don't have it, choose **Install Claude Code** on the card in Noor, or follow [Anthropic's setup guide](https://code.claude.com/docs/en/setup).

## Connect

:::steps
### Open Settings, Accounts

Press {kbd:Mod+,}. Find **Claude Code on this computer** under **Anthropic**.

### Let Noor find Claude Code

Noor looks for Claude Code in the usual places. The card's note says where it found it and which version.

If the card says Claude Code wasn't found but you have it installed, choose **Set where it is** and enter the full path to the `claude` program, such as `/Users/you/.local/bin/claude` on a Mac or `C:\Users\you\.local\bin\claude.exe` on Windows. Then choose **Save**.

### Sign in, if you need to

If Claude Code is installed but not signed in, choose **Sign in to Claude Code**. Noor opens a terminal window running Claude Code's own sign-in, which opens a sign-in page in your browser. Finish signing in there. Noor checks every few seconds and updates the card by itself.

If Noor can't open a terminal, the card shows the command to run. Open {os:Terminal|PowerShell or Command Prompt}, run it, then come back to Noor.

### Use Claude Code

When the card says Claude Code is signed in, choose **Use Claude Code**. The card changes to {state:done|Connected}, and the box at the top of Accounts says the coordinator and agents now use Claude Code.
:::

## Choose a model

Once connected, pick a **Model** on the card. Noor uses it for the coordinator and the writing agents.

## Switch Claude accounts

Choose **Sign in with another account** to sign Claude Code in to a different Claude account.

## Stop using Claude Code

Choose **Stop using**. Claude Code stays installed and signed in on your computer; Noor just doesn't use it.

## Common problems

| The card says | What to do |
| --- | --- |
| Claude Code was not found on this computer | Install it, choose **Check again**, or use **Set where it is**. |
| Claude Code is installed but not signed in | Choose **Sign in to Claude Code** and finish in the browser. |
| Noor could not open a terminal | Open a terminal yourself and run the command the card shows. |
| Needs you, with an error | Choose **Check again**. If it stays, run `claude` in a terminal to see whether Claude Code itself works. |
