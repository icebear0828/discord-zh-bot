const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_PNG_BYTES = 10_000;
const OPUS_MAX_PIXELS = 1_048_576;

export function assertPngBuffer(buf: Buffer, label: string): void {
  if (buf.length < MIN_PNG_BYTES) {
    throw new Error(`[${label}] 返回图片体积异常过小 (${buf.length} bytes)`);
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error(`[${label}] 返回内容不是合法 PNG 文件头`);
  }
}

export function inspectPng(buf: Buffer, label: string): { width: number; height: number } {
  assertPngBuffer(buf, label);
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrType !== 'IHDR') {
    throw new Error(`[${label}] 缺少 IHDR chunk (${ihdrType})`);
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width * height > OPUS_MAX_PIXELS) {
    throw new Error(`[${label}] 超出 Opus 0-Anlas 分辨率上限: ${width}x${height}`);
  }
  return { width, height };
}
