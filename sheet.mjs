// Contact sheet of PNGs:  node sheet.mjs <dir> <out.png> [cols] [tileWidth]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const [dir, out, cols = '2', tw = '640'] = process.argv.slice(2);
const files = fs.readdirSync(dir).filter(f => f.endsWith('.png')).sort();
const list = path.join(dir, 'list.txt');
fs.writeFileSync(list, files.map(f => `file '${f}'\nduration 1`).join('\n'));
const rows = Math.ceil(files.length / +cols);
execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
  '-vf', `scale=${tw}:-2,tile=${cols}x${rows}:padding=4:color=black`, '-frames:v', '1', out]);
fs.unlinkSync(list);
console.log(files.join(' '));
