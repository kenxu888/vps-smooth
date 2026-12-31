import { gzipSync } from "node:zlib";
import { archiveFiles } from "./zip.mjs";

function writePath(header, name) {
  if (Buffer.byteLength(name) <= 100) {
    header.write(name);
    return;
  }
  // POSIX ustar permits a 155-byte directory prefix at a slash boundary.
  for (let i = name.lastIndexOf("/"); i > 0; i = name.lastIndexOf("/", i - 1)) {
    const prefix = name.slice(0, i);
    const leaf = name.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(leaf) <= 100) {
      header.write(prefix, 345);
      header.write(leaf);
      return;
    }
  }
  throw new Error("Path too long for ustar: " + name);
}

export function createTarGz(entries) {
  const blocks = [];
  for (const { name, mode, data } of archiveFiles(entries)) {
    const header = Buffer.alloc(512);
    writePath(header, name);
    function octal(offset, width, value) {
      const digits = value.toString(8);
      if (digits.length >= width) throw new Error("Value too large for ustar");
      header.write(digits.padStart(width - 1, "0"), offset);
    }
    octal(100, 8, mode);
    octal(108, 8, 0); // uid
    octal(116, 8, 0); // gid
    octal(124, 12, data.length);
    octal(136, 12, 0); // mtime
    header.fill(0x20, 148, 156);
    header.write("0", 156); // regular file
    header.write("ustar\0" + "00", 257);
    const sum = header.reduce((total, byte) => total + byte, 0);
    octal(148, 7, sum);
    header[154] = 0;
    blocks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const gzip = gzipSync(Buffer.concat(blocks), { level: 6 });
  gzip[9] = 255; // omit the compressor's host OS
  return gzip;
}
