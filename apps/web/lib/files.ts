// Attachment storage on local disk (key = <workspaceId>/<uuid>). Pure helpers are tested in files.test.ts.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { eq } from 'drizzle-orm';
import type { Tx } from './db';
import { attachment } from './schema.ts';

// ponytail: local volume instead of S3; swap these three functions for an object store when needed.
export const DIR = path.resolve(/*turbopackIgnore: true*/ process.env.UPLOAD_DIR ?? './data/uploads');
export const MAX_SIZE = 100 * 1024 * 1024;
export const filePath = (key: string) => path.join(/*turbopackIgnore: true*/ DIR, key);

export class TooLarge extends Error {}

// Streams the body to disk; aborts and removes the partial file beyond max bytes.
export async function saveFile(workspaceId: string, body: ReadableStream<Uint8Array>, max = MAX_SIZE) {
  const key = `${workspaceId}/${randomUUID()}`;
  const p = filePath(key);
  await mkdir(path.dirname(p), { recursive: true });
  let size = 0;
  try {
    await pipeline(Readable.fromWeb(body as NodeReadableStream<Uint8Array>), async function* (src: AsyncIterable<Buffer>) {
      for await (const chunk of src) {
        size += chunk.length;
        if (size > max) throw new TooLarge();
        yield chunk;
      }
    }, createWriteStream(p));
  } catch (e) {
    await rm(p, { force: true });
    throw e;
  }
  return { key, size };
}

// For deleted messages: removes rows and files. Files go even if the transaction rolls back later (harmless orphan rows).
export async function removeFiles(tx: Tx, messageId: number) {
  const rows = await tx.delete(attachment).where(eq(attachment.messageId, messageId)).returning({ key: attachment.storageKey });
  await Promise.all(rows.map((r) => rm(filePath(r.key), { force: true })));
}

export function cleanMime(raw: string | null) {
  const m = (raw ?? '').split(';')[0].trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(m) ? m : 'application/octet-stream';
}

export const kindOf = (mime: string, voice: boolean) =>
  voice ? 'voice' as const : mime.startsWith('image/') && mime !== 'image/svg+xml' ? 'image' as const : 'file' as const;

// Shown in the browser; everything else (HTML, SVG, …) is forced to download.
export const isInline = (mime: string) =>
  (mime.startsWith('image/') && mime !== 'image/svg+xml') || mime.startsWith('audio/') || mime === 'application/pdf';

// Voice meta from query params: duration in ms (max 10 min + slack), waveform as comma-separated 0..1 values.
export function parseVoice(duration: string | null, waveform: string | null) {
  const durationMs = Number(duration);
  if (!duration || !Number.isInteger(durationMs) || durationMs < 0 || durationMs > 11 * 60_000) return null;
  const wave = (waveform ?? '').split(',').slice(0, 200).map(Number).filter((v) => Number.isFinite(v)).map((v) => Math.min(1, Math.max(0, v)));
  return { durationMs, waveform: wave };
}

// Single "bytes=a-b" range. null: serve the whole file; 'invalid': 416.
export function parseRange(header: string | null, size: number) {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) return 'invalid' as const;
  return { start, end };
}

// RFC 5987 filename, safe for any characters.
export const disposition = (inline: boolean, name: string) =>
  `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
