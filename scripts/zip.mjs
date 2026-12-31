import { crc32, deflateRawSync } from "node:zlib";

export { crc32 };

// Both formats contain regular files only. Never inherit host modes or mtimes.
export function archiveFiles(entries) {
  const names = new Set();
  return entries.map(({ name, data, executable }) => {
    if (typeof name !== "string" || /[\\:\x00-\x1f]/.test(name) ||
        name.split("/").some(part => !part || /[. ]$/.test(part))) {
      throw new Error("Unsafe archive path: " + name);
    }
    if (names.has(name)) throw new Error("Duplicate archive path: " + name);
    names.add(name);
    const mode = executable || /\.(?:command|sh)$/.test(name) ? 0o755 : 0o644;
    return { name, mode, data: Buffer.isBuffer(data) ? data : Buffer.from(data) };
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export function createZip(entries) {
  if (entries.length >= 0xffff) throw new Error("Too many entries for ZIP32");
  const body = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const file of archiveFiles(entries)) {
    const name = Buffer.from(file.name);
    if (name.length > 0xffff || file.data.length >= 0xffffffff) throw new Error("ZIP32 entry too large");
    const compressed = deflateRawSync(file.data, { level: 6 });
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6); // UTF-8
    local.writeUInt16LE(8, 8); // DEFLATE
    local.writeUInt16LE(0x21, 12); // DOS date 1980-01-01
    local.writeUInt32LE(crc32(file.data), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    body.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x0314, 4); // Unix, ZIP 2.0
    local.copy(central, 6, 4); // version through extra field length
    central.writeUInt32LE((0o100000 | file.mode) * 0x10000, 38);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
    directorySize += central.length + name.length;
    if (offset + directorySize >= 0xffffffff) throw new Error("Archive too large for ZIP32");
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, ...directory, end]);
}
