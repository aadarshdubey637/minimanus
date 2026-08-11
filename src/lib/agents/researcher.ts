import Anthropic from '@anthropic-ai/sdk';
import { anthropic, MODEL } from '../anthropic';
import { dateContext } from './history';

export interface ResearchResult {
  markdown: string;
  sources: { title: string; url: string }[];
}

const SYSTEM = `You are the Researcher agent in miniManus.

Search the web and return a tight, factual research brief in Markdown.

Rules:
- Search before answering anything time-sensitive. Do not answer from memory.
- Structure: a one-paragraph summary, then \`##\` sections, then a "## Sources" list.
- Every non-obvious claim gets an inline source link.
- Be selective. Drop detail that would not change what the reader does next.
- Return only the Markdown brief, no preamble.`;

/**
 * Researcher: Claude + the server-side web_search tool.
 * Search runs on Anthropic's infra, so there is no client-side tool loop —
 * we only need to resume on `pause_turn`.
 */
export async function research(
  query: string,
  onProgress?: (note: string) => void,
): Promise<ResearchResult> {
  // Without the date, "recent" and "latest" are judged against whatever the
  // model last saw in training — and against pages a crawler indexed months ago.
  const messages: Anthropic.MessageParam[] = [
    { role: 'user', content: `${dateContext()}\n\n${query}` },
  ];
  const sources: { title: string; url: string }[] = [];
  let markdown = '';

  for (let hop = 0; hop < 4; hop++) {
    const stream = anthropic.messages.stream({
      model: MODEL,
      max_tokens: 4000,
      system: SYSTEM,
      // Searching and summarising is read-heavy, not reasoning-heavy — the extra
      // deliberation at higher effort bought nothing here but seconds.
      output_config: { effort: 'low' },
      tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 4 }],
      messages,
    });

    let wroteNote = false;
    stream.on('text', (delta) => {
      markdown += delta;
      if (!wroteNote) {
        wroteNote = true;
        onProgress?.('Writing the brief…');
      }
    });

    // Fires as each content block completes — near-live search visibility.
    stream.on('contentBlock', (block) => {
      if (block.type === 'server_tool_use' && block.name === 'web_search') {
        const q = (block.input as { query?: string })?.query;
        if (q) onProgress?.(`Searching "${q}"`);
      } else if (block.type === 'web_search_tool_result') {
        const n = Array.isArray(block.content) ? block.content.length : 0;
        onProgress?.(n ? `Read ${n} results` : 'Search returned nothing');
      }
    });

    const message = await stream.finalMessage();

    for (const block of message.content) {
      if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
        for (const r of block.content) {
          if (r.type === 'web_search_result' && !sources.some((s) => s.url === r.url)) {
            sources.push({ title: r.title, url: r.url });
          }
        }
      }
    }

    // Server-tool loop hit its iteration cap — re-send to let it continue.
    if (message.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: message.content });
      continue;
    }
    break;
  }

  return { markdown: markdown.trim(), sources };
}
