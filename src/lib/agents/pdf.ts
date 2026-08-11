import { randomUUID } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { RunContext } from '../anthropic';
import { FILES_BUCKET } from '../supabase/database.types';

const PAGE = { w: 595.28, h: 841.89 }; // A4
const M = { top: 64, bottom: 64, left: 58, right: 58 };
const CONTENT_W = PAGE.w - M.left - M.right;

const INK = rgb(0.11, 0.11, 0.1);
const MUTED = rgb(0.42, 0.42, 0.4);
const RULE = rgb(0.85, 0.85, 0.83);
const LINK = rgb(0.13, 0.35, 0.62);

/** StandardFonts are WinAnsi-only — fold the common Unicode punctuation, drop the rest. */
function sanitize(s: string): string {
  return s
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[•●▪]/g, '-')
    .replace(/ /g, ' ')
    .replace(/[^\x09\x0a\x20-\x7e¡-ÿ]/g, '');
}

/** Strip inline markdown emphasis/code and flatten links to their text. */
function inline(s: string): string {
  return sanitize(s)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const out: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (!out.length) {
      out.push(word);
      continue;
    }
    const candidate = `${out[out.length - 1]} ${word}`;
    if (font.widthOfTextAtSize(candidate, size) <= maxW) out[out.length - 1] = candidate;
    else out.push(word);
  }
  return out.length ? out : [''];
}

interface Ctx {
  doc: PDFDocument;
  page: PDFPage;
  y: number;
  fonts: { body: PDFFont; bold: PDFFont; italic: PDFFont; mono: PDFFont; display: PDFFont };
  pageNo: number;
}

function newPage(ctx: Ctx) {
  ctx.page = ctx.doc.addPage([PAGE.w, PAGE.h]);
  ctx.y = PAGE.h - M.top;
  ctx.pageNo += 1;
}

function need(ctx: Ctx, h: number) {
  if (ctx.y - h < M.bottom) newPage(ctx);
}

function draw(
  ctx: Ctx,
  text: string,
  opts: { font: PDFFont; size: number; color?: typeof INK; indent?: number; lead?: number },
) {
  const indent = opts.indent ?? 0;
  const lead = opts.lead ?? opts.size * 1.45;
  for (const line of wrap(text, opts.font, opts.size, CONTENT_W - indent)) {
    need(ctx, lead);
    ctx.page.drawText(line, {
      x: M.left + indent,
      y: ctx.y - opts.size,
      size: opts.size,
      font: opts.font,
      color: opts.color ?? INK,
    });
    ctx.y -= lead;
  }
}

/**
 * PDF Generator agent. Deterministic Markdown -> A4 PDF renderer.
 * No model call: the orchestrator already produced the Markdown, so rendering
 * it in code is faster, cheaper, and reproducible.
 */
export async function generatePdf(
  args: { title: string; markdown: string; subtitle?: string },
  run: RunContext,
): Promise<{ name: string; path: string; bytes: number }> {
  const doc = await PDFDocument.create();
  const fonts = {
    body: await doc.embedFont(StandardFonts.TimesRoman),
    bold: await doc.embedFont(StandardFonts.TimesRomanBold),
    italic: await doc.embedFont(StandardFonts.TimesRomanItalic),
    mono: await doc.embedFont(StandardFonts.Courier),
    display: await doc.embedFont(StandardFonts.HelveticaBold),
  };

  const ctx: Ctx = { doc, page: doc.addPage([PAGE.w, PAGE.h]), y: PAGE.h - M.top, fonts, pageNo: 1 };

  // Cover block
  draw(ctx, inline(args.title), { font: fonts.display, size: 26, lead: 33 });
  if (args.subtitle) {
    ctx.y -= 2;
    draw(ctx, inline(args.subtitle), { font: fonts.italic, size: 11, color: MUTED });
  }
  ctx.y -= 6;
  ctx.page.drawLine({
    start: { x: M.left, y: ctx.y },
    end: { x: PAGE.w - M.right, y: ctx.y },
    thickness: 0.75,
    color: RULE,
  });
  ctx.y -= 20;

  const lines = sanitize(args.markdown).split('\n');
  let inCode = false;

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');

    if (/^```/.test(line.trim())) {
      inCode = !inCode;
      ctx.y -= 6;
      continue;
    }
    if (inCode) {
      need(ctx, 12);
      ctx.page.drawText(line.slice(0, 92), {
        x: M.left + 8,
        y: ctx.y - 9,
        size: 9,
        font: fonts.mono,
        color: MUTED,
      });
      ctx.y -= 12;
      continue;
    }

    if (!line.trim()) {
      ctx.y -= 7;
      continue;
    }

    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      need(ctx, 16);
      ctx.y -= 6;
      ctx.page.drawLine({
        start: { x: M.left, y: ctx.y },
        end: { x: PAGE.w - M.right, y: ctx.y },
        thickness: 0.5,
        color: RULE,
      });
      ctx.y -= 12;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const size = [0, 19, 15, 12.5, 11][level];
      ctx.y -= level <= 2 ? 12 : 8;
      need(ctx, size * 1.8);
      draw(ctx, inline(heading[2]), { font: fonts.display, size, lead: size * 1.35 });
      ctx.y -= 4;
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      need(ctx, 16);
      ctx.page.drawText('•', {
        x: M.left + 6,
        y: ctx.y - 11,
        size: 11,
        font: fonts.body,
        color: MUTED,
      });
      draw(ctx, inline(bullet[1]), { font: fonts.body, size: 11, indent: 20, lead: 16 });
      continue;
    }

    const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (numbered) {
      need(ctx, 16);
      ctx.page.drawText(`${numbered[1]}.`, {
        x: M.left + 2,
        y: ctx.y - 11,
        size: 11,
        font: fonts.bold,
        color: MUTED,
      });
      draw(ctx, inline(numbered[2]), { font: fonts.body, size: 11, indent: 22, lead: 16 });
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      draw(ctx, inline(line.replace(/^\s*>\s?/, '')), {
        font: fonts.italic,
        size: 11,
        indent: 16,
        color: MUTED,
      });
      continue;
    }

    // Bare URL line (common in a Sources list) — tint it.
    if (/^https?:\/\/\S+$/.test(line.trim())) {
      draw(ctx, line.trim(), { font: fonts.body, size: 9.5, color: LINK, lead: 14 });
      continue;
    }

    draw(ctx, inline(line), { font: fonts.body, size: 11, lead: 16.5 });
  }

  // Footer on every page
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.drawText(`${i + 1} / ${pages.length}`, {
      x: PAGE.w / 2 - 12,
      y: 32,
      size: 8.5,
      font: fonts.body,
      color: MUTED,
    });
    p.drawText('Generated by miniManus', {
      x: M.left,
      y: 32,
      size: 8.5,
      font: fonts.body,
      color: MUTED,
    });
  });

  const bytes = await doc.save();
  const slug =
    inline(args.title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'report';
  const name = `${slug}-${randomUUID().slice(0, 8)}.pdf`;

  // `{userId}/{taskId}/{name}` — the leading segment is what the storage RLS
  // policy checks, so a user can only ever write under their own prefix.
  const objectPath = `${run.userId}/${run.taskId}/${name}`;

  const { error } = await run.supabase.storage
    .from(FILES_BUCKET)
    .upload(objectPath, bytes, { contentType: 'application/pdf', upsert: false });

  if (error) throw new Error(`Could not store the PDF: ${error.message}`);

  return { name, path: objectPath, bytes: bytes.length };
}
