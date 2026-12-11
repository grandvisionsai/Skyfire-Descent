// Contact sheet of the edit: one row per shot, frames at u = 0.08, 0.5, 0.92 (or --u 0.2,0.4,...).
//   node storyboard.mjs --dir sbA --shots eye,face,whip [--u 0.1,0.5,0.9 --w 640 --h 360 --samples 2]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { shots } from './src/director.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const opt = { dir: 'board', w: '640', h: '360', samples: '2', u: '0.08,0.5,0.92' };
for (let i = 2; i < process.argv.length; i += 2) opt[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const pick = opt.shots ? opt.shots.split(',').map(id => shots.find(s => s.id === id)) : shots;
if (pick.includes(undefined)) { console.error('unknown shot; ids:', shots.map(s => s.id).join(',')); process.exit(1); }
const us = opt.u.split(',').map(Number);
const times = pick.flatMap(s => us.map(u => (s.t0 + u * (s.t1 - s.t0)).toFixed(3)));
const dir = path.join(root, 'out', opt.dir);
fs.rmSync(dir, { recursive: true, force: true });
execFileSync(process.execPath, [path.join(root, 'render.mjs'), 'stills', '--edit', 'director', '--times', times.join(','), '--dir', opt.dir,
  '--w', opt.w, '--h', opt.h, '--samples', opt.samples, '--stall', '180'], { cwd: root, stdio: 'inherit' });
// render.mjs names stills by time, which sorts correctly because they are zero-padded to the same width
const files = fs.readdirSync(dir).filter(f => f.endsWith('.png')).sort((a, b) => parseFloat(a.slice(1)) - parseFloat(b.slice(1)));
const list = path.join(dir, 'list.txt');
fs.writeFileSync(list, files.map(f => `file '${f}'\nduration 1`).join('\n'));
const sheet = dir + '.png';
execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
  '-vf', `scale=480:-2,tile=${us.length}x${pick.length}:padding=4:color=white`, '-frames:v', '1', sheet]);
fs.unlinkSync(list);
console.log('sheet', sheet, '| rows:', pick.map(s => `${s.id} ${s.t0.toFixed(1)}-${s.t1.toFixed(1)}s`).join(', '));
