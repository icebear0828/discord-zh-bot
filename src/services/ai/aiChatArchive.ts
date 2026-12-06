import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_AI_CHAT_ARCHIVE_DIR,
  DEFAULT_AI_CHAT_ARCHIVE_ENABLED,
} from '../../config/env.js';
import type { LlmChatMessage, LlmContentPart } from '../llmClient.js';
import type { AiReplyUsageInfo } from './aiTypes.js';

export { DEFAULT_AI_CHAT_ARCHIVE_DIR, DEFAULT_AI_CHAT_ARCHIVE_ENABLED };

const ARCHIVE_DIR_MODE = 0o700;
const ARCHIVE_FILE_MODE = 0o600;
const MAX_INLINE_DATA_URL_LEN = 4096;

export interface AiChatArchiveRecord {
  timestamp: string;
  guildId: string;
  channelId: string;
  userId: string;
  model: string;
  presetId: string;
  cardId: string;
  personaName: string;
  requestMessages: LlmChatMessage[];
  assistantReply: string;
  assistantReasoning?: string;
  usage: AiReplyUsageInfo;
}

export function mergeAssistantReasoning(
  apiReasoning?: string,
  inlineCot?: string,
): string {
  const a = apiReasoning?.trim() ?? '';
  const b = inlineCot?.trim() ?? '';
  if (a && b) {
    return a === b ? a : `${a}\n---\n${b}`;
  }
  return a || b;
}

export type AiChatArchiveTurnInput = Omit<AiChatArchiveRecord, 'timestamp'> & {
  timestamp?: string;
};

export interface AiChatArchiveWriterOptions {
  enabled?: boolean;
  archiveDir?: string;
  timezone?: string;
  nowFn?: () => number;
  onError?: (warningMessage: string) => void;
}

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(timezone: string): Intl.DateTimeFormat {
  const key = timezone.trim() || 'Asia/Shanghai';
  const cached = dateFormatterCache.get(key);
  if (cached) {
    return cached;
  }

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: key,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }
  dateFormatterCache.set(key, formatter);
  return formatter;
}

export function formatArchiveDateKey(
  timestampMs: number,
  timezone = 'Asia/Shanghai',
): string {
  const safeMs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const parts = getDateFormatter(timezone).formatToParts(new Date(safeMs));
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  if (!year || !month || !day) {
    return new Date(safeMs).toISOString().slice(0, 10);
  }
  return `${year}-${month}-${day}`;
}

function compactContentPart(part: LlmContentPart): LlmContentPart {
  if (part.type !== 'image_url') {
    return part;
  }
  const rawUrl = part.image_url.url;
  if (!rawUrl.startsWith('data:') || rawUrl.length <= MAX_INLINE_DATA_URL_LEN) {
    return part;
  }
  const commaIdx = rawUrl.indexOf(',');
  const header =
    commaIdx > 0 && commaIdx <= 128 ? rawUrl.slice(0, commaIdx + 1) : 'data:image/*;base64,';
  return {
    type: 'image_url',
    image_url: {
      url: `${header}[omitted:${rawUrl.length}chars]`,
    },
  };
}

export function compactArchiveMessages(
  messages: readonly LlmChatMessage[],
): LlmChatMessage[] {
  return messages.map((msg) => {
    if (typeof msg.content === 'string') {
      return { role: msg.role, content: msg.content };
    }
    return {
      role: msg.role,
      content: msg.content.map(compactContentPart),
    };
  });
}

function summarizeArchiveIoError(err: unknown): string {
  if (err instanceof Error) {
    const codeProp = (err as NodeJS.ErrnoException).code;
    const prefix = typeof codeProp === 'string' && codeProp ? `${codeProp}: ` : '';
    return `[ai:archive] Failed to persist chat turn (${prefix}${err.name})`;
  }
  return '[ai:archive] Failed to persist chat turn (unknown error)';
}

export class AiChatArchiveWriter {
  private readonly enabled: boolean;
  private readonly archiveDir: string;
  private readonly timezone: string;
  private readonly nowFn: () => number;
  private readonly onError: (warningMessage: string) => void;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(options: AiChatArchiveWriterOptions = {}) {
    this.enabled = options.enabled ?? DEFAULT_AI_CHAT_ARCHIVE_ENABLED;
    this.archiveDir = options.archiveDir?.trim() || DEFAULT_AI_CHAT_ARCHIVE_DIR;
    this.timezone = options.timezone?.trim() || 'Asia/Shanghai';
    this.nowFn = options.nowFn ?? Date.now;
    this.onError = options.onError ?? ((msg: string) => console.warn(msg));
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getArchiveDir(): string {
    return this.archiveDir;
  }

  init(): Promise<void> {
    if (!this.enabled) {
      return Promise.resolve();
    }
    const next = this.writeChain
      .then(async () => {
        await this.ensureArchiveDir();
      })
      .catch((err: unknown) => {
        try {
          this.onError(summarizeArchiveIoError(err));
        } catch {
          // Never throw from error reporter
        }
      });
    this.writeChain = next;
    return next;
  }

  append(record: AiChatArchiveRecord): Promise<void> {
    if (!this.enabled) {
      return Promise.resolve();
    }
    const next = this.writeChain
      .then(() => this.writeRecordToDisk(record))
      .catch((err: unknown) => {
        try {
          this.onError(summarizeArchiveIoError(err));
        } catch {
          // Never throw from error reporter
        }
      });
    this.writeChain = next;
    return next;
  }

  enqueue(record: AiChatArchiveRecord): void {
    void this.append(record);
  }

  enqueueTurn(turn: AiChatArchiveTurnInput): void {
    if (!this.enabled) {
      return;
    }
    const nowMs = this.nowFn();
    const timestamp = turn.timestamp ?? new Date(nowMs).toISOString();
    const trimmedReasoning = turn.assistantReasoning?.trim();
    this.enqueue({
      timestamp,
      guildId: turn.guildId,
      channelId: turn.channelId,
      userId: turn.userId,
      model: turn.model,
      presetId: turn.presetId,
      cardId: turn.cardId,
      personaName: turn.personaName,
      requestMessages: turn.requestMessages,
      assistantReply: turn.assistantReply,
      ...(trimmedReasoning ? { assistantReasoning: trimmedReasoning } : {}),
      usage: turn.usage,
    });
  }

  flush(): Promise<void> {
    return this.writeChain.catch(() => undefined);
  }

  private async ensureArchiveDir(): Promise<string> {
    const resolvedDir = path.resolve(this.archiveDir);
    await fs.promises.mkdir(resolvedDir, { recursive: true, mode: ARCHIVE_DIR_MODE });
    await fs.promises.chmod(resolvedDir, ARCHIVE_DIR_MODE);
    return resolvedDir;
  }

  private async writeRecordToDisk(record: AiChatArchiveRecord): Promise<void> {
    const resolvedDir = await this.ensureArchiveDir();
    const parsedTs = Date.parse(record.timestamp);
    const effectiveMs = Number.isFinite(parsedTs) ? parsedTs : this.nowFn();
    const dateKey = formatArchiveDateKey(effectiveMs, this.timezone);
    const filePath = path.join(resolvedDir, `${dateKey}.jsonl`);

    const trimmedReasoning = record.assistantReasoning?.trim();
    const sanitizedRecord: AiChatArchiveRecord = {
      timestamp: record.timestamp,
      guildId: record.guildId,
      channelId: record.channelId,
      userId: record.userId,
      model: record.model,
      presetId: record.presetId,
      cardId: record.cardId,
      personaName: record.personaName,
      requestMessages: compactArchiveMessages(record.requestMessages),
      assistantReply: record.assistantReply,
      ...(trimmedReasoning ? { assistantReasoning: trimmedReasoning } : {}),
      usage: record.usage,
    };

    const line = `${JSON.stringify(sanitizedRecord)}\n`;
    await fs.promises.appendFile(filePath, line, {
      encoding: 'utf8',
      mode: ARCHIVE_FILE_MODE,
    });
    await fs.promises.chmod(filePath, ARCHIVE_FILE_MODE);
  }
}
