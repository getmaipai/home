import sharp from "sharp";
const [,, inp, out, x, y, w, h, bg] = process.argv;
const b = bg === "white" ? "#ffffff" : bg === "grey" ? "#808080" : "#000000";
const crop = await sharp(inp!).extract({ left: +x!, top: +y!, width: +w!, height: +h! }).flatten({ background: b }).resize(+w! * 4, +h! * 4, { kernel: "nearest" }).png().toBuffer();
await sharp(crop).toFile(out!);
