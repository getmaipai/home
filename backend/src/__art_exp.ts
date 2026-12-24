import sharp from "sharp";
import { keyOutRgbaBuffer } from "@/lib/companionLook";
const src = process.argv[2]!;
const d = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const w = d.info.width, h = d.info.height;
// background sample
const ring: number[][] = [[], [], []]; for (let x = 0; x < w; x += 7) for (const y of [2, h - 3]) for (let c = 0; c < 3; c++) ring[c]!.push(d.data[(y * w + x) * 4 + c]!);
console.log("bg median", ring.map((v) => v.sort((a, b) => a - b)[v.length >> 1]));
const out = keyOutRgbaBuffer(new Uint8Array(d.data), w, h, "#FF00FF");
await sharp(Buffer.from(out), { raw: { width: w, height: h, channels: 4 } }).png().toFile(process.argv[3]!);
