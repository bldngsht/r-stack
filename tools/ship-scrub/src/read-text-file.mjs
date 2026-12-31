import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

// Formats that are never text, skipped without reading them.
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp', '.tif', '.tiff', '.heic',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.mp4', '.m4a', '.webm', '.ogg', '.wav', '.flac', '.mov', '.avi',
  '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.br',
  '.pdf', '.wasm', '.exe', '.dll', '.so', '.dylib', '.bin', '.class', '.jar', '.node',
]);

// A NUL byte in the first 8000 bytes is how git itself tells binary files apart.
const SNIFF_BYTES = 8000;

export async function readTextFile(filePath) {
  if (BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return { kind: 'binary' };
  const { size } = await stat(filePath);
  if (size > MAX_FILE_BYTES) return { kind: 'too-large' };
  const buffer = await readFile(filePath);
  if (buffer.subarray(0, SNIFF_BYTES).includes(0)) return { kind: 'binary' };
  return { kind: 'text', text: stripByteOrderMark(buffer.toString('utf8')) };
}

export function stripByteOrderMark(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
