---
title: Connect a model
description: The coordinator and the writing agents need an AI model. Connect Claude Code, ChatGPT, or an Anthropic or OpenAI API key in Settings.
---

## Why connect a model

With a model connected, the coordinator understands your requests in your own words, answers in the project chat, and picks the right threads to start. Writing threads, such as scripts, research and revisions, produce real drafts.

Without one, Noor runs in **offline mode**. The coordinator matches words in your message to the right kind of work, and writing threads produce placeholders. Everything else works, so offline mode is a good way to learn the app.

## Open Accounts

Open **Settings** with {kbd:Mod+,}, or choose {icon:settings} at the bottom of the sidebar. {os:On a Mac you can also choose **Noor › Settings…** in the menu bar.|On Windows, the command menu ({kbd:Ctrl+K}) has **Settings: accounts and models**.}

![Settings, Accounts: the model in use at the top, then the Anthropic and OpenAI connections.](/docs/img/settings-accounts.webp)

The box at the top says which model the coordinator and agents use right now. Below it are four ways to connect, grouped by company.

## Pick a way to connect

| Connection | You need | You pay | Best for |
| --- | --- | --- | --- |
| [Claude Code on this computer](/docs/accounts/claude-code/) | Claude Code installed and signed in to your Claude plan | Usage counts toward your Claude plan | People who already use Claude Code |
| [Anthropic API key](/docs/accounts/anthropic-key/) | An API key from the Claude Console | Anthropic bills your API account per use | Steady use with clear per-request billing |
| [ChatGPT](/docs/accounts/chatgpt/) | A ChatGPT Plus or Pro plan | Usage counts toward your ChatGPT plan | People who already pay for ChatGPT |
| [OpenAI API key](/docs/accounts/openai-key/) | An API key from the OpenAI platform | OpenAI bills your API account per use | Steady use with clear per-request billing |

Connect as many as you like. Noor never charges you for these requests: you pay the company you connect, through your plan or your API account.

## Choose which one to use

When more than one is connected, a **Model to use** menu appears in the box at the top:

- **Automatic (plans first)** uses a plan when one is connected: Claude Code, then ChatGPT. Without a plan it uses an API key: Anthropic, then OpenAI.
- Pick one to always use it.

When a plan is used up or signed out, Noor pauses writing instead of moving to a key that costs money, unless you allow it. See [When your plan runs out](/docs/accounts/budgets/#when-your-plan-runs-out).

Each connection also has a **Model** menu once it's connected, so you can choose which of that company's models to use.

## Connection states

| State | Meaning |
| --- | --- |
| {state:done|Connected} | Ready. The card says which account or key it uses. |
| {state:waiting|Not connected} | Not set up yet, or turned off. |
| {state:working|Signing in} | Waiting for you to finish signing in, in the browser or a terminal window. |
| {state:input|Needs you} | Something went wrong, for example a key that stopped working. The card says what to do. |

Choose **Check again** on any card to test the connection again.

## Keys and sign-ins stay on your computer

Noor seals keys and sign-ins with your computer's own keychain and sends them only to the company they belong to. See [Your data and keys](/docs/accounts/privacy/).

## Pictures and voices

The model you connect here writes. Pictures, voices and sound come from image and voice providers. See [Image and voice providers](/docs/accounts/media-providers/).
