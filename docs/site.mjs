// The docs' structure: sidebar sections in order, and each page's path under /docs/.
// A page's source is content/<path>.md (content/index.md for the home page).
// Add a page here and its Markdown file, and the build puts it in the sidebar, search and previous/next links.

export const site = {
  name: 'Noor Docs',
  product: 'Noor',
  origin: 'https://noor.labmise.com',
  base: '/docs',
  description: 'How to use Noor, the desktop app for making stories with AI agents: workspaces, projects, the coordinator, threads, scripts, storyboards, sound and rules.',
};

export const nav = [
  {
    title: 'Get started',
    pages: [
      ['', 'Welcome to Noor'],
      ['get-started/install', 'Install Noor'],
      ['get-started/quickstart', 'Quickstart: your first story'],
      ['get-started/concepts', 'How Noor works'],
      ['get-started/tour', 'A tour of the window'],
    ],
  },
  {
    title: 'Projects',
    pages: [
      ['projects/create', 'Create a project'],
      ['projects/coordinator', 'Work with the coordinator'],
      ['projects/threads', 'Threads'],
      ['projects/decisions-and-reviews', 'Decisions and reviews'],
      ['projects/script', 'Script'],
      ['projects/storyboard', 'Storyboard'],
      ['projects/memory', 'Project memory'],
      ['projects/render', 'Render your story'],
    ],
  },
  {
    title: 'Sound and voice',
    pages: [
      ['sound/narration', 'Narration'],
      ['sound/ambience-and-effects', 'Ambience and sound effects'],
      ['sound/music', 'Music'],
      ['sound/recitation', 'Recitation recordings'],
    ],
  },
  {
    title: 'Workspace',
    pages: [
      ['workspace/overview', 'Workspaces'],
      ['workspace/characters', 'Characters'],
      ['workspace/rules', 'Rules and presets'],
      ['workspace/agents', 'Agents'],
      ['workspace/media', 'Media library'],
    ],
  },
  {
    title: 'Accounts and keys',
    pages: [
      ['accounts/overview', 'Connect a model'],
      ['accounts/claude-code', 'Claude Code on this computer'],
      ['accounts/anthropic-key', 'Anthropic API key'],
      ['accounts/chatgpt', 'ChatGPT'],
      ['accounts/openai-key', 'OpenAI API key'],
      ['accounts/media-providers', 'Image and voice providers'],
      ['accounts/budgets', 'Budgets'],
      ['accounts/privacy', 'Your data and keys'],
    ],
  },
  {
    title: 'Reference',
    pages: [
      ['reference/keyboard-shortcuts', 'Keyboard shortcuts'],
      ['reference/thread-statuses', 'Thread statuses'],
      ['reference/agents-and-work', 'Agents and kinds of work'],
      ['reference/rule-settings', 'Rule settings'],
      ['reference/glossary', 'Glossary'],
    ],
  },
  {
    title: 'Help',
    pages: [
      ['help/troubleshooting', 'Troubleshooting'],
      ['help/coming-soon', 'Coming soon'],
    ],
  },
];

/** Header links (Stripe-style top bar): each opens the first page of a sidebar section. */
export const topLinks = [
  ['get-started/quickstart', 'Quickstart'],
  ['projects/create', 'Guides'],
  ['reference/keyboard-shortcuts', 'Reference'],
  ['help/troubleshooting', 'Help'],
];
