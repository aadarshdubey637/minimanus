import Anthropic from '@anthropic-ai/sdk';
import { anthropic, MODEL, type AgentEvent, type RunContext } from '../anthropic';
import { markCacheBreakpoint } from './history';
import { research } from './researcher';
import { generatePdf } from './pdf';

const SYSTEM = `You are the Orchestrator of miniManus, an autonomous agent that plans work and delegates to specialists.

Your team:
- \`research\` — a web-search agent. Give it ONE self-contained question per call. It cannot see this conversation, so restate every constraint it needs.
- \`generate_pdf\` — renders Markdown you write into a downloadable PDF.

How to work:
- Plan first, then act. Run several \`research\` calls in the same turn when the questions are independent.
- Each user turn opens with the current date and time. That is authoritative — answer date questions from it directly, and never call \`research\` to find out what day it is.
- The user may attach PDFs, images, or text files. Read them yourself — they are already in this conversation. Do not call \`research\` to look up something an attachment already answers.
- Write the PDF's Markdown yourself from what research returns — do not paste the raw briefs. Use \`#\`/\`##\` headings, short paragraphs, bullets, and end with a "## Sources" section listing the URLs.
- Only call \`generate_pdf\` when the user asked for a document, report, or file. Otherwise answer in chat.
- After a tool call, say in one sentence what you found or what changed. Do not narrate routine actions.

Communicating: lead with the outcome. Keep responses focused and concise — the reader wants the answer, not your process.`;

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'research',
    description:
      'Search the web and return a sourced Markdown brief. Call this whenever the answer depends on current information, specific facts, prices, recent events, or anything you should not answer from memory. Pass one self-contained question per call; call it multiple times in parallel for independent questions.',
    input_schema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'One self-contained research question, including all needed context.',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'generate_pdf',
    description:
      'Render Markdown into a downloadable A4 PDF. Call this when the user asks for a report, document, brief, or PDF. Supports #/##/### headings, bullets, numbered lists, blockquotes, code fences, and horizontal rules.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Document title shown on the cover.' },
        subtitle: { type: 'string', description: 'Optional one-line subtitle or date.' },
        markdown: { type: 'string', description: 'Full document body in Markdown.' },
      },
      required: ['title', 'markdown'],
    },
  },
];

/**
 * Lets the concurrent tool calls below report while they are still working.
 * `research` hands its progress to a callback, and a callback cannot yield out
 * of this generator — so notes queue up here and the generator drains them.
 */
function progressChannel() {
  const queue: AgentEvent[] = [];
  let wake: (() => void) | null = null;
  let open = true;

  const nudge = () => {
    wake?.();
    wake = null;
  };

  return {
    push(event: AgentEvent) {
      queue.push(event);
      nudge();
    },
    close() {
      open = false;
      nudge();
    },
    async *drain(): AsyncGenerator<AgentEvent> {
      for (;;) {
        while (queue.length) yield queue.shift()!;
        if (!open) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}

/**
 * Runs the agent loop, yielding UI events as they happen.
 * Tool calls in one round are executed concurrently.
 *
 * `messages` is the full conversation so far, ending with the user turn to
 * answer. It is **mutated in place** — the caller keeps the reference and
 * persists the result, which is what makes follow-ups resumable.
 */
export async function* run(
  messages: Anthropic.MessageParam[],
  ctx: RunContext,
): AsyncGenerator<AgentEvent> {
  // Step ids restart each user turn; `task_steps` is keyed by (task, turn, seq).
  // Several steps can be in flight at once (parallel tool calls), so the
  // running -> done pairing has to be explicit, not positional.
  let stepSeq = 0;
  const nextStepId = () => String(++stepSeq);

  for (let round = 0; round < 8; round++) {
    const planId = nextStepId();
    yield { type: 'step', id: planId, agent: 'orchestrator', label: 'Planning', status: 'running' };

    markCacheBreakpoint(messages);

    const stream = anthropic.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      // Summarized rather than the default omitted: the thinking that happens
      // before the first token is most of the wait on a simple question, and
      // with it hidden the UI just sits there looking hung.
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'low' },
      tools: TOOLS,
      messages,
    });

    let opened = false;
    let thought = '';
    let shown = 0;
    for await (const ev of stream) {
      if (ev.type !== 'content_block_delta') continue;

      if (ev.delta.type === 'thinking_delta') {
        thought += ev.delta.thinking;
        // One line, refreshed in chunks — per-delta updates just make it flicker.
        if (thought.length - shown < 24) continue;
        shown = thought.length;
        const line = thought.split('\n').filter((l) => l.trim()).pop();
        if (line) yield { type: 'detail', id: planId, text: line.trim().slice(-140) };
        continue;
      }

      if (ev.delta.type === 'text_delta') {
        if (!opened) {
          opened = true;
          yield { type: 'step', id: planId, agent: 'orchestrator', label: 'Planning', status: 'done' };
        }
        yield { type: 'token', text: ev.delta.text };
      }
    }

    const message = await stream.finalMessage();
    if (!opened) {
      yield { type: 'step', id: planId, agent: 'orchestrator', label: 'Planning', status: 'done' };
    }

    messages.push({ role: 'assistant', content: message.content });

    const calls = message.content.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
    );
    if (!calls.length) break;

    // One step row per call, opened before any work starts so the UI shows the
    // whole fan-out at once.
    const pending = calls.map((call) => ({
      call,
      id: nextStepId(),
      agent: call.name === 'research' ? 'researcher' : 'pdf',
      label:
        call.name === 'research'
          ? String((call.input as { question?: string }).question ?? 'Researching')
          : `Building "${String((call.input as { title?: string }).title ?? 'document')}"`,
    }));

    for (const p of pending) {
      yield { type: 'step', id: p.id, agent: p.agent, label: p.label, status: 'running' };
    }

    const notes = progressChannel();

    // Run every tool call in this turn concurrently.
    const running = Promise.all(
      pending.map(async (p) => {
        const { call: c } = p;
        try {
          if (c.name === 'research') {
            const { question } = c.input as { question: string };
            const r = await research(question, (text) =>
              notes.push({ type: 'detail', id: p.id, text }),
            );
            return {
              ...p,
              events: r.sources.map(
                (s): AgentEvent => ({ type: 'source', title: s.title, url: s.url }),
              ),
              result: r.markdown || 'No results found.',
              isError: false,
            };
          }

          const { title, markdown, subtitle } = c.input as {
            title: string;
            markdown: string;
            subtitle?: string;
          };
          const file = await generatePdf({ title, markdown, subtitle }, ctx);
          return {
            ...p,
            events: [
              { type: 'file', name: file.name, path: file.path, bytes: file.bytes } as AgentEvent,
            ],
            result: `PDF created: ${file.name} (${Math.round(file.bytes / 1024)} KB). It is attached to this task; the user can download it from the Deliverables panel.`,
            isError: false,
          };
        } catch (err) {
          return {
            ...p,
            events: [] as AgentEvent[],
            result: `Tool failed: ${err instanceof Error ? err.message : String(err)}`,
            isError: true,
          };
        }
      }),
    ).finally(() => notes.close());

    // Progress lines stream out while the work runs; by the time the channel
    // closes the results are already sitting in `running`.
    yield* notes.drain();
    const settled = await running;

    for (const s of settled) {
      // Same id and label as the running event — only the status moves.
      yield {
        type: 'step',
        id: s.id,
        agent: s.agent,
        label: s.label,
        status: s.isError ? 'error' : 'done',
      };
      yield* s.events;
    }

    // All tool_results for a turn must go back in a single user message.
    messages.push({
      role: 'user',
      content: settled.map(
        (s): Anthropic.ToolResultBlockParam => ({
          type: 'tool_result',
          tool_use_id: s.call.id,
          content: s.result,
          is_error: s.isError,
        }),
      ),
    });
  }

  yield { type: 'done' };
}
