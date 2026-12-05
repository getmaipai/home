/** Small store-only ZIP writer. Files are held only up to the caller's aggregate cap. */
export function zipStore(entries: Array<{ name: string; bytes: Uint8Array }>): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (b: Uint8Array, n: number, v: number) => new DataView(b.buffer).setUint16(n, v, true);
  const u32 = (b: Uint8Array, n: number, v: number) => new DataView(b.buffer).setUint32(n, v, true);
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const crc = crc32(entry.bytes);
    const local = new Uint8Array(30 + name.length);
    u32(local, 0, 0x04034b50); u16(local, 4, 20); u16(local, 6, 0x800); u16(local, 8, 0); u32(local, 14, crc); u32(local, 18, entry.bytes.length); u32(local, 22, entry.bytes.length); u16(local, 26, name.length); local.set(name, 30);
    chunks.push(local, entry.bytes);
    const dir = new Uint8Array(46 + name.length);
    u32(dir, 0, 0x02014b50); u16(dir, 4, 20); u16(dir, 6, 20); u16(dir, 8, 0x800); u16(dir, 10, 0); u32(dir, 16, crc); u32(dir, 20, entry.bytes.length); u32(dir, 24, entry.bytes.length); u16(dir, 28, name.length); u32(dir, 42, offset); dir.set(name, 46);
    central.push(dir); offset += local.length + entry.bytes.length;
  }
  const directory = central.reduce((n, chunk) => n + chunk.length, 0);
  const end = new Uint8Array(22); u32(end, 0, 0x06054b50); u16(end, 8, entries.length); u16(end, 10, entries.length); u32(end, 12, directory); u32(end, 16, offset);
  const all = [...chunks, ...central, end]; const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0)); let at = 0; for (const part of all) { out.set(part, at); at += part.length; } return out;
}
function crc32(data: Uint8Array): number { let crc = 0xffffffff; for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; }
