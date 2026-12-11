// Renders the whole film in restartable segments, joins them and lays in the soundtrack.
//   node final.mjs [--samples 10 --parallel 2 --seg 270 --w 1920 --h 1080 --force 1]
// Segments already rendered are kept, so re-running after a fix only needs those files deleted.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FPS } from './src/choreography.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const opt = { samples: '20', parallel: '2', seg: '270', w: '1920', h: '1080', crf: '19', edit: '' };
for (let i = 2; i < process.argv.length; i += 2) opt[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
// --edit director renders the director's cut with its own score
const cut = opt.edit === 'director';
opt.out ||= cut ? 'skyfire-directors-cut.mp4' : 'skyfire-descent.mp4';
const { DURATION } = await import(cut ? './src/director.js' : './src/choreography.js');

const out = path.join(root, 'out'), segDir = path.join(out, `seg_${cut ? 'dc_' : ''}${opt.w}x${opt.h}`);
fs.mkdirSync(segDir, { recursive: true });
const total = Math.round(DURATION * FPS), seg = Number(opt.seg);
const segments = [];
for (let a = 0, i = 0; a < total; a += seg, i++) segments.push({ i, a, b: Math.min(total, a + seg), file: path.join(segDir, `s${String(i).padStart(3, '0')}.mp4`) });

const framesIn = f => {
  try {
    return Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', f]).toString().trim());
  } catch { return 0; }
};
const render = s => new Promise(res => {
  const name = path.relative(out, s.file).replace(/\.mp4$/, '.part.mp4');
  const child = spawn(process.execPath, [path.join(root, 'render.mjs'), 'video', '--name', name, '--first', String(s.a), '--last', String(s.b),
    '--w', opt.w, '--h', opt.h, '--samples', opt.samples, '--crf', opt.crf, '--stall', '420', '--dir', 'final_logs', ...(cut ? ['--edit', 'director'] : [])], { cwd: root });
  const log = fs.createWriteStream(path.join(segDir, `s${String(s.i).padStart(3, '0')}.log`));
  child.stdout.pipe(log); child.stderr.pipe(log);
  child.on('close', code => {
    const part = path.join(out, name);
    const ok = code === 0 && framesIn(part) === s.b - s.a;
    if (ok) fs.renameSync(part, s.file);
    res(ok);
  });
});

const started = Date.now();
const queue = segments.filter(s => opt.force || framesIn(s.file) !== s.b - s.a);
console.log(`${total} frames, ${segments.length} segments, ${queue.length} to render`);
let failed = 0;
await Promise.all(Array.from({ length: Number(opt.parallel) }, async () => {
  while (queue.length) {
    const s = queue.shift();
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) ok = await render(s);
    if (!ok) failed++;
    console.log(`segment ${s.i} (${s.a}-${s.b}) ${ok ? 'done' : 'FAILED'}  [${((Date.now() - started) / 60000).toFixed(1)} min]`);
  }
}));
if (failed) { console.error(`${failed} segments failed; see ${segDir}`); process.exit(1); }

const list = path.join(segDir, 'list.txt');
fs.writeFileSync(list, segments.map(s => `file '${s.file.replace(/\\/g, '/')}'`).join('\n'));
const picture = path.join(out, cut ? 'picture_dc.mp4' : 'picture.mp4');
execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', picture]);
const wav = path.join(out, cut ? 'soundtrack_dc.wav' : 'soundtrack.wav');
const final = path.join(root, opt.out);
const audio = fs.existsSync(wav) ? ['-i', wav, '-c:a', 'aac', '-b:a', '320k', '-ar', '48000'] : [];
execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', picture, ...audio, '-c:v', 'copy', '-movflags', '+faststart', '-shortest', final]);
console.log(`written ${final} (${(fs.statSync(final).size / 1e6).toFixed(0)} MB, ${framesIn(final)} frames)`);
