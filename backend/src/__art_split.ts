import sharp from "sharp";
const [,, inp, out] = process.argv;
const m = await sharp(inp).metadata(); const w = m.width!, h = m.height!/2;
const col = await sharp(inp).extract({left:0,top:0,width:w,height:h}).removeAlpha().raw().toBuffer();
const mat = await sharp(inp).extract({left:0,top:h,width:w,height:h}).removeAlpha().raw().toBuffer();
for (const [name, bg] of [["black",0],["white",255]] as const) {
  const o = Buffer.alloc(w*h*3);
  for (let i=0;i<w*h;i++){ const a=mat[i*3]!/255; for(let c=0;c<3;c++) o[i*3+c]=Math.round(col[i*3+c]!*a+bg*(1-a)); }
  await sharp(o,{raw:{width:w,height:h,channels:3}}).png().toFile(`${out}_${name}.png`);
}
await sharp(col,{raw:{width:w,height:h,channels:3}}).png().toFile(`${out}_color.png`);
