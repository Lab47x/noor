---
title: Budgets
description: What Noor may spend on your own API keys, what your Claude or ChatGPT plan covers, and what happens when either runs out.
---

Noor never bills you. Work is paid for in one of three ways, and a budget only counts the second:

| Paid for by | What it is | Counts toward a budget |
| --- | --- | --- |
| **Your plan** | Work done through [Claude Code](/docs/accounts/claude-code/) or [ChatGPT](/docs/accounts/chatgpt/), signed in with your own plan. Today this is writing and planning. | No |
| **Your API keys** | Everything a company bills you for by use: pictures, narration, ambience and effects, and writing with an [Anthropic](/docs/accounts/anthropic-key/) or [OpenAI](/docs/accounts/openai-key/) key. | Yes |
| **Nobody** | Placeholders. | No |

So with a plan connected for writing, you pay only for the pictures and sound you make with your own keys.

## Open Budget

Open **Settings › Budget**, or click the meter at the bottom of the sidebar.

![Settings, Budget: this month's spending, what each kind of work costs, and the budget of every project.](/docs/img/settings-budget.webp)

- **This month** shows what was spent on your keys, and how much of it is held for work in progress.
- **What each kind of work costs** says who does each kind of work now, whether your plan covers it, and what it came to this month.
- **Projects** lists what each project has spent since it started.

## Set a budget

There are three budgets, and work has to fit inside all of them:

| Budget | Covers | Where to change it |
| --- | --- | --- |
| **Month** | Everything in the workspace this calendar month | **Settings › Budget** |
| **Project** | The project, from start to finish | **Settings › Budget**, or the spending on the project's Overview |
| **Thread** | One thread | **Cost** in the thread's details |

Choose **Up to an amount**, **No limit** or **Spend nothing**. With **Spend nothing**, only work your plan covers and placeholders run.

A new workspace starts at $25 a month. New projects have no budget of their own until you set one, and a thread starts with its agent's default.

## What happens at a budget

Before every paid job, Noor works out the most it can cost and holds that amount, so jobs that run side by side can't pass a budget together. When a job finishes, the real cost replaces what was held.

A job that would pass a budget never reaches the company, so it isn't charged. The thread stops, keeps what it made, and waits for you. Choose **Change the budget**, then **Save and go on**. The thread picks up where it stopped and doesn't make anything twice.

If a job fails after the company may already have charged for it, or Noor closes in the middle of one, Noor counts its cost to be safe. **Settings › Budget** says how much of the month that is.

## When your plan runs out

A plan has its own limits, set by Anthropic or OpenAI. When it's used up or signed out, Noor doesn't switch to something that costs money without asking. Choose what happens under **When a plan is used up or signed out**:

- **Stop and ask me** (the start): writing waits, and Noor says when the plan should be back. If you connected both a Claude and a ChatGPT plan, the other one takes over.
- **Go on and pay:** Noor uses the plan's paid credits or your API key, inside your budgets.

**Manage usage** opens your plan's own usage page at Anthropic or OpenAI.

> [!NOTE] An Anthropic key set on your computer
> Other tools sometimes leave an `ANTHROPIC_API_KEY` on a computer, and Claude Code would bill it before using your plan. When you're signed in to Claude Code with a plan, Noor leaves that key out.

## How exact the numbers are

The amounts are Noor's own count, from the prices each company lists. They can differ from your bill:

- ElevenLabs is counted at its pay-as-you-go price, also when credits in your ElevenLabs plan cover it.
- If you turned on credits in ChatGPT, it can use them once your plan's limit is reached. OpenAI doesn't tell Noor, so Noor can't count them.
- A company can change its prices after Noor's list was made. A model Noor has no price for is counted like that company's dearest one.

The bill from each company is what you pay. For a second safety net, set a spending limit in your account there too.
