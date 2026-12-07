import { appendFileSync } from 'node:fs';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface LoggerOptions {
  level?: LogLevel;
  /** 日志文件，按 JSON Lines 追加写入 */
  file?: string;
}

/**
 * 结构化日志：统一输出到 stderr，避免污染 stdio 传输使用的 stdout。
 */
export class Logger {
  private readonly level: LogLevel;
  private readonly file?: string;

  constructor(options: LoggerOptions = {}) {
    this.level = options.level ?? 'info';
    this.file = options.file;
  }

  debug(event: string, fields: Record<string, unknown> = {}): void {
    this.write('debug', event, fields);
  }

  info(event: string, fields: Record<string, unknown> = {}): void {
    this.write('info', event, fields);
  }

  warn(event: string, fields: Record<string, unknown> = {}): void {
    this.write('warn', event, fields);
  }

  error(event: string, fields: Record<string, unknown> = {}): void {
    this.write('error', event, fields);
  }

  private write(level: LogLevel, event: string, fields: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) return;
    const record = {
      ts: new Date().toISOString(),
      level,
      event,
      ...fields,
    };
    const line = JSON.stringify(record);
    process.stderr.write(`${line}\n`);
    if (this.file) {
      try {
        appendFileSync(this.file, `${line}\n`, 'utf8');
      } catch {
        // 日志文件不可写时不阻断服务运行
      }
    }
  }
}
