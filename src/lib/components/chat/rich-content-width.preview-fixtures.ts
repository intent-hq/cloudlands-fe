import type { AgentMessage, ContentBlock } from '$shared/types';

/** A small inline thumbnail: rendered bytes need no attachment read. */
export const RICH_CONTENT_IMAGE =
  'iVBORw0KGgoAAAANSUhEUgAAACgAAAAcCAIAAACcd2qBAAABBElEQVR42uXWIY5EIRBF0V5mSyQSiUQikUgkEolElhw5y2nyfi5b+AJy/E0IqeLzzbY5eASJSMhSUNGkY2DKguHzXrjY5uARJCIhS0FFk46BKQuGG8PVNgePIBEJWQoqmnQMTFkwvBhutjl4BIlIyFJQ0aRjYMqC4cZwt83BI0hEQpaCiiYdA1MWDDeGh20OHkEiErIUVDTpGJiyYLgxPG1z8AgSkZCloKJJx8CUBcON4WWbg0eQiIQsBRVNOgamLBheDJttDh5BIhKeP9PZ6GfRPTP4TIjzfp+rPcVzbgz/2ebgESQiIUtBRZOOgSkLhhvD/7Y5eASJSMhSUNGkY2DKguEHhEvi2Y0SE7cAAAAASUVORK5CYII=';

const VISUAL =
  'Here\'s what I\'d change. You can click through the options below; it opens on my recommendation.\n\n```ws-block:html\n<div class="visual" id="v">\n<div class="visual-controls" role="radiogroup" aria-label="Option">\n<button data-o="0" aria-pressed="true">Today</button><button data-o="1" aria-pressed="false">A \u00b7 Name the role</button><button data-o="2" aria-pressed="false">B \u00b7 First-run hint</button><button data-o="3" aria-pressed="false">A + B</button>\n</div>\n<div class="stage">\n<div class="deck"><div class="layer l2"></div><div class="layer l1"></div>\n<div class="card"><div class="head"><span class="av">\u2302</span><span class="name">Lead</span><span class="kind"></span><span class="chev">\u2304</span></div>\n<p class="desc"></p><p class="quote"></p></div></div>\n<p class="hint"></p>\n<div class="composer"><span class="ph"></span><span class="send">\u2191</span></div>\n</div>\n<p class="visual-note" id="why"></p>\n</div>\n<style>\n#v{--fg:CanvasText;--line:color-mix(in srgb,CanvasText 14%,transparent);--mut:color-mix(in srgb,CanvasText 60%,transparent);--bg:Canvas}\n.stage{display:flex;flex-direction:column;align-items:center;gap:var(--space-4,16px);padding:24px 0 8px}\n.deck{position:relative;width:100%;max-width:26rem;margin-bottom:12px}\n.card{position:relative;border:1px solid var(--line);border-radius:14px;background:var(--bg);padding:20px;box-shadow:0 1px 2px color-mix(in srgb,CanvasText 8%,transparent)}\n.layer{position:absolute;left:12px;right:12px;height:100%;top:6px;border:1px solid var(--line);border-radius:14px;background:var(--bg)}\n.layer.l2{left:24px;right:24px;top:12px}\n.head{display:flex;align-items:center;gap:8px}\n.av{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:7px;background:color-mix(in srgb,CanvasText 10%,transparent);font-size:13px}\n.name{font-weight:500}.kind{color:var(--mut)}.chev{margin-left:auto;color:var(--mut)}\n.desc{margin:10px 0 0}.quote{margin:12px 0 0;color:var(--mut)}\n.quote.it{font-style:italic}\n.quote .lab{display:block;font-style:normal;font-size:.85em;margin-bottom:2px}\n.hint{margin:0;color:var(--mut);text-align:center;max-width:26rem;min-height:1.4em}\n.composer{width:100%;max-width:34rem;display:flex;justify-content:space-between;align-items:center;border:1px solid var(--line);border-radius:14px;padding:12px 14px;color:var(--mut)}\n.send{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:8px;background:color-mix(in srgb,CanvasText 8%,transparent)}\n</style>\n<script>\nconst P="At the start of the conversation, when you\'ve figured out the nature of the task, rename the workspace to describe the goal.";\nconst O=[\n{kind:"",desc:"Custom specialist",quote:"\u201c"+P.slice(0,92)+"\u2026\u201d",it:true,lab:"",hint:"",ph:"What would you like to work on?",why:"The card has no frame. \u201cCustom specialist\u201d is jargon, and the italic quote reads like a message or a testimonial."},\n{kind:"\u00b7 Specialist",desc:"Renames the workspace to the goal and keeps the spec current.",quote:P.slice(0,92)+"\u2026",it:false,lab:"Instructions",hint:"",ph:"Message Lead\u2026",why:"Always on, no new UI: the header names the role, a custom specialist gets its description from its prompt, the quote is labeled as instructions, and the composer says who you are talking to."},\n{kind:"",desc:"Custom specialist",quote:"\u201c"+P.slice(0,92)+"\u2026\u201d",it:true,lab:"",hint:"This agent follows the Lead specialist. Pick another, or start blank.",ph:"What would you like to work on?",why:"One quiet sentence under the card, shown only until your first message ever. It teaches once, then disappears."},\n{kind:"\u00b7 Specialist",desc:"Renames the workspace to the goal and keeps the spec current.",quote:P.slice(0,92)+"\u2026",it:false,lab:"Instructions",hint:"Pick another specialist, or start blank.",ph:"Message Lead\u2026",why:"Recommended: A makes the card clear every time; the first-run line only adds that you can change it."}];\nconst v=document.getElementById(\'v\');\nfunction show(i){const o=O[i];v.querySelectorAll(\'[data-o]\').forEach(b=>b.setAttribute(\'aria-pressed\',b.dataset.o==i));\nv.querySelector(\'.kind\').textContent=o.kind;v.querySelector(\'.desc\').textContent=o.desc;\nconst q=v.querySelector(\'.quote\');q.className=\'quote\'+(o.it?\' it\':\'\');q.innerHTML=(o.lab?\'<span class="lab">\'+o.lab+\'</span>\':\'\')+o.quote;\nv.querySelector(\'.hint\').textContent=o.hint;v.querySelector(\'.ph\').textContent=o.ph;v.querySelector(\'#why\').textContent=o.why;\nwindow.intentVisual?.setState?.({i});}\nv.querySelectorAll(\'[data-o]\').forEach(b=>b.onclick=()=>show(+b.dataset.o));\nshow(window.intentVisual?.getState?.()?.i ?? 3);\n</script>\n```\n\nThe card shows which specialist this agent follows.';

const DIAGRAM =
  'A view is one piece of UI. A **plugin** is the package around it. A workspace turns plugins on.\n\n```mermaid\nflowchart LR\n  WS[Workspace] -->|turns on| PLG[Plugin: one folder with a manifest]\n  PLG --> COL[Collections: typed records]\n  PLG --> CON[Connectors to outside services]\n  PLG --> VW[Views]\n  PLG --> TL[Commands and tools]\n  PLG --> INS[Instructions and agent fields]\n  PLG --> AUT[Automations]\n  PLG --> MOD[Model kinds]\n  CON --> COL\n  VW --> COL\n  AUT --> AG[Agents]\n  AG --> TL\n  INS --> AG\n```\n\nThe same small set of parts builds a code workspace, an email workspace or a news workspace.';

const VIDEOS =
  'The animations:\n\n' +
  '![Starting, light](intent://local/file/.intent/artifacts/startup/starting-light.mp4)\n\n' +
  '![Indexing, dark](intent://local/file/.intent/artifacts/startup/indexing-dark.mp4)\n\n' +
  '![Close-up, light theme with a long title](intent://local/file/.intent/artifacts/startup/close-up-light.mp4)';

function work(prefix: string, count: number): ContentBlock[] {
  return Array.from({ length: count }, (_, index): ContentBlock[] => [
    {
      type: 'tool_use',
      id: `${prefix}-${index}`,
      name: 'bash',
      input: { command: 'pnpm exec eslint src/lib/components/chat' },
    },
    {
      type: 'tool_result',
      id: `${prefix}-${index}-result`,
      tool_use_id: `${prefix}-${index}`,
      output: 'Completed.',
    },
  ]).flat();
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 4, 12, minute)).toISOString();

/** Audit fixtures: an attached-image request, a visual, a diagram and failed videos.
 * `imageOnly` sends the first request as images alone. */
export function createRichContentHistory(imageOnly = false): AgentMessage[] {
  return [
    {
      id: 'rich-request',
      role: 'user',
      timestamp: at(0),
      contentBlocks: [
        ...(imageOnly
          ? []
          : [
              {
                type: 'text' as const,
                text: "Let's take these out of the card and polish them. Maybe add a little progress bar.",
              },
            ]),
        { type: 'image' as const, mimeType: 'image/png', data: RICH_CONTENT_IMAGE },
        { type: 'image' as const, mimeType: 'image/png', data: RICH_CONTENT_IMAGE },
      ],
    },
    {
      id: 'rich-visual',
      role: 'assistant',
      timestamp: at(1),
      metadata: { duration_ms: 64_000 },
      // The audited reply: tool work, a progress note, more work, then the visual.
      contentBlocks: [
        ...work('visual-a', 3),
        {
          type: 'text',
          text: 'The mockup works in both themes. I am adding space and checking once more.',
        },
        ...work('visual-b', 1),
        { type: 'text', text: VISUAL },
      ],
    },
    {
      id: 'rich-diagram-request',
      role: 'user',
      timestamp: at(2),
      contentBlocks: [{ type: 'text', text: 'How does one structure become a personal OS?' }],
    },
    {
      id: 'rich-diagram',
      role: 'assistant',
      timestamp: at(3),
      metadata: { duration_ms: 14_000 },
      contentBlocks: [{ type: 'text', text: DIAGRAM }],
    },
    {
      id: 'rich-videos-request',
      role: 'user',
      timestamp: at(4),
      contentBlocks: [{ type: 'text', text: 'Show me the startup animations.' }],
    },
    {
      id: 'rich-videos',
      role: 'assistant',
      timestamp: at(5),
      metadata: { duration_ms: 8_000 },
      contentBlocks: [{ type: 'text', text: VIDEOS }],
    },
  ];
}
