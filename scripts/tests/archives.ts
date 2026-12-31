import { crc32, gunzipSync, inflateRawSync } from "node:zlib";
import { expect } from "vitest";

export type Entry = { name: string; mode: number; data: Buffer };

// Walk the central directory as an extractor would, following its offsets back
// to the local records rather than assuming consecutive compressed streams.
export function readZip(bytes: Buffer): Entry[] {
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  const count = bytes.readUInt16LE(end + 10);
  expect(bytes.readUInt16LE(end + 8)).toBe(count);
  let pos = bytes.readUInt32LE(end + 16);
  expect(pos + bytes.readUInt32LE(end + 12)).toBe(end);
  const entries: Entry[] = [];
  for (let i = 0; i < count; i++) {
    expect(bytes.readUInt32LE(pos)).toBe(0x02014b50);
    expect(bytes[pos + 5]).toBe(3);
    expect(bytes.readUInt16LE(pos + 8)).toBe(0x800);
    expect(bytes.readUInt16LE(pos + 10)).toBe(8);
    expect(bytes.readUInt32LE(pos + 12)).toBe(0x00210000);
    const nameSize = bytes.readUInt16LE(pos + 28);
    const name = bytes.toString("utf8", pos + 46, pos + 46 + nameSize);
    const mode = bytes.readUInt16LE(pos + 40);
    expect(mode & 0o170000).toBe(0o100000);
    const local = bytes.readUInt32LE(pos + 42);
    expect(bytes.readUInt32LE(local)).toBe(0x04034b50);
    expect(bytes.subarray(local + 4, local + 30)).toEqual(bytes.subarray(pos + 6, pos + 32));
    expect(bytes.toString("utf8", local + 30, local + 30 + nameSize)).toBe(name);
    const start = local + 30 + nameSize + bytes.readUInt16LE(local + 28);
    const data = inflateRawSync(bytes.subarray(start, start + bytes.readUInt32LE(pos + 20)));
    expect(data.length).toBe(bytes.readUInt32LE(pos + 24));
    expect(crc32(data)).toBe(bytes.readUInt32LE(pos + 16));
    entries.push({ name, mode: mode & 0o777, data });
    pos += 46 + nameSize + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32);
  }
  expect(pos).toBe(end);
  return entries;
}

export function readTarGz(bytes: Buffer): Entry[] {
  const tar = gunzipSync(bytes);
  const entries: Entry[] = [];
  let pos = 0;
  while (pos < tar.length - 1024) {
    const header = tar.subarray(pos, pos + 512);
    const field = (start: number, width: number) =>
      header.toString("utf8", start, start + width).replace(/\0.*$/s, "");
    expect(field(257, 6)).toBe("ustar");
    expect(field(263, 2)).toBe("00");
    expect(field(156, 1)).toBe("0");
    expect(parseInt(field(136, 12), 8)).toBe(0);
    const sum = header.reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 32 : byte), 0);
    expect(parseInt(field(148, 8), 8)).toBe(sum);
    const name = [field(345, 155), field(0, 100)].filter(Boolean).join("/");
    const mode = parseInt(field(100, 8), 8);
    const size = parseInt(field(124, 12), 8);
    pos += 512;
    entries.push({ name, mode, data: tar.subarray(pos, pos + size) });
    const next = pos + Math.ceil(size / 512) * 512;
    expect(tar.subarray(pos + size, next).every(byte => byte === 0)).toBe(true);
    pos = next;
  }
  expect(tar.subarray(pos)).toEqual(Buffer.alloc(1024));
  return entries;
}
