// Drives headless Chrome and turns what it draws into stills or an H.264 film.
//   node render.mjs stills --times 2,10,24 --dir mydir [--w 960 --h 540 --samples 2 --only sky,dragon]
//   node render.mjs video  --name picture.mp4 [--w 1920 --h 1080 --samples 8 --first 0 --last 3240]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2] === 'video' ? 'video' : 'still';
const opt = {};
for (let i = 3; i < process.argv.length; i += 2) opt[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
opt.w ||= mode === 'video' ? '1920' : '960';
opt.h ||= mode === 'video' ? '1080' : '540';

const outDir = path.join(root, 'out');
const stillDir = path.join(outDir, opt.dir || 'stills');
fs.mkdirSync(stillDir, { recursive: true });
const browser = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));

const FPS = 60;
const started = Date.now();
const secs = () => ((Date.now() - started) / 1000).toFixed(1);
const videoOnly = path.join(outDir, opt.name || 'picture.mp4');
let ffmpeg = null, ffDone = null, frames = 0;

function startFfmpeg(w, h) {
  ffmpeg = spawn('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'warning',
    '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${w}x${h}`, '-framerate', String(FPS), '-i', 'pipe:0',
    '-vf', 'vflip,scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p',
    '-c:v', 'libx264', '-preset', opt.preset || 'slow', '-crf', opt.crf || '17',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-movflags', '+faststart', videoOnly], { stdio: ['pipe', 'inherit', 'inherit'] });
  ffDone = new Promise(res => ffmpeg.on('close', res));
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript' };
const body = req => new Promise(res => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => res(Buffer.concat(chunks)));
});

let finish;
const finished = new Promise(res => { finish = res; });
let lastActivity = Date.now();

const server = http.createServer(async (req, res) => {
  lastActivity = Date.now();
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET') {
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) {
      if (rel.startsWith('src/')) console.log(`[${secs()}s] 404 ${rel}`);
      res.writeHead(404); return res.end();
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    return fs.createReadStream(file).pipe(res);
  }
  const data = await body(req);
  lastActivity = Date.now();
  if (url.pathname === '/log') console.log(`[${secs()}s] ${data}`);
  else if (url.pathname === '/still') {
    const name = path.basename(url.searchParams.get('name')) + '.png';
    execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pixel_format', 'rgba',
      '-video_size', `${url.searchParams.get('w')}x${url.searchParams.get('h')}`, '-i', 'pipe:0',
      '-vf', 'vflip', '-frames:v', '1', '-pix_fmt', 'rgb24', path.join(stillDir, name)], { input: data });
    console.log(`[${secs()}s] saved ${path.join(stillDir, name)}`);
  } else if (url.pathname === '/frame') {
    if (!ffmpeg) startFfmpeg(url.searchParams.get('w'), url.searchParams.get('h'));
    if (!ffmpeg.stdin.write(data)) await new Promise(r => ffmpeg.stdin.once('drain', r));
    frames++;
    if (frames % 120 === 0) console.log(`[${secs()}s] ${frames} frames`);
  } else if (url.pathname === '/error') {
    console.error(`[${secs()}s] PAGE ERROR: ${data}`);
    res.end('ok');
    return finish(1);
  } else if (url.pathname === '/done') {
    res.end('ok');
    return finish(0);
  }
  res.end('ok');
});

server.listen(0, '127.0.0.1', async () => {
  const q = new URLSearchParams({ ...opt, mode });
  const target = `http://127.0.0.1:${server.address().port}/?${q}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'skyfire-chrome-'));
  const child = spawn(browser, ['--headless=new', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist',
    '--force_high_performance_gpu', '--mute-audio', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-hang-monitor', '--disable-gpu-watchdog',
    '--window-size=1280,720', target], { stdio: 'ignore' });
  const watchdog = setInterval(() => {
    if (Date.now() - lastActivity > Number(opt.stall || 120) * 1000) {
      console.error('stalled: nothing heard from the page'); finish(2);
    }
  }, 2000);
  const code = await finished;
  clearInterval(watchdog);
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  if (ffmpeg) {
    ffmpeg.stdin.end();
    await ffDone;
    console.log(`[${secs()}s] encoded ${frames} frames -> ${videoOnly}`);
  }
  server.close();
  setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(code); }, 800);
});
