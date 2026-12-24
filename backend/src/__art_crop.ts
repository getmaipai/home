import sharp from "sharp";
const [,, dir, out, x, y, w, h] = process.argv;
const L = ["B","C","D","E","F","G","H"]; const [X,Y,W,H]=[x,y,w,h].map(Number) as number[];
const tiles = await Promise.all(L.map(l => sharp(`${dir}/${l}.png`).extract({left:X,top:Y,width:W,height:H}).resize(W*3,H*3,{kernel:"nearest"}).png().toBuffer()));
await sharp({create:{width:W*3,height:H*3*L.length,channels:4,background:"#fff"}}).composite(tiles.map((t,i)=>({input:t,top:i*H*3,left:0}))).png().toFile(out);
