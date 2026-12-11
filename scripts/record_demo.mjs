import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const EXPORTS_DIR = path.join(ROOT, 'exports');
const VENV_PY = path.join(ROOT, '.venv', 'bin', 'python');

const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = Number(process.env.VIDEO_FPS || 30);
const PORT = Number(process.env.VITE_PORT || 5173);
const OUT_MP4 = path.join(EXPORTS_DIR, process.env.VIDEO_NAME || 'hangzhou_rain_street_1080p.mp4');

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Could not find Google Chrome executable. Set CHROME_PATH env var.');
}

function findFfmpeg() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  const pyOut = execFileSync(VENV_PY, ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], {
    encoding: 'utf8',
  }).trim();
  if (!pyOut || !fs.existsSync(pyOut)) {
    throw new Error('ffmpeg not found via imageio-ffmpeg. Install with .venv/bin/pip install imageio-ffmpeg');
  }
  return pyOut;
}

function checkServer(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureViteServer() {
  const url = `http://127.0.0.1:${PORT}/`;
  if (await checkServer(url)) {
    console.log(`[server] Reusing running Vite server at ${url}`);
    return { url, proc: null };
  }
  console.log(`[server] Starting temporary Vite server on port ${PORT}...`);
  const viteBin = path.join(ROOT, 'node_modules', '.bin', 'vite');
  const proc = spawn(viteBin, ['--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await checkServer(url)) {
      console.log(`[server] Vite ready at ${url}`);
      return { url, proc };
    }
  }
  proc.kill();
  throw new Error(`Timed out waiting for Vite server on port ${PORT}`);
}

async function main() {
  fs.mkdirSync(EXPORTS_DIR, { recursive: true });
  const chromePath = findChrome();
  const ffmpegPath = findFfmpeg();
  console.log(`[env] Chrome: ${chromePath}`);
  console.log(`[env] ffmpeg: ${ffmpegPath}`);

  const { url, proc: viteProc } = await ensureViteServer();
  const silentVideoPath = path.join(EXPORTS_DIR, '.video_silent.mp4');
  const timelinePath = path.join(EXPORTS_DIR, '.timeline.json');
  const audioWavPath = path.join(EXPORTS_DIR, '.audio_mix.wav');

  let browser;
  try {
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: [
        `--window-size=${WIDTH},${HEIGHT}`,
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan,UseSkiaRenderer',
        '--use-gl=angle',
        '--use-angle=metal',
        '--ignore-gpu-blocklist',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
      ],
    });

    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    const captureUrl = `${url}?capture=1`;
    console.log(`[capture] Loading ${captureUrl} at ${WIDTH}x${HEIGHT}...`);
    await page.goto(captureUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__captureReady), null, { timeout: 30000 });

    const { duration, backend } = await page.evaluate(() => ({
      duration: window.__captureDuration || 34.0,
      backend: document.getElementById('backend-badge')?.textContent || 'unknown',
    }));

    const totalFrames = Math.round(duration * FPS);
    console.log(`[capture] Backend: ${backend} | ${WIDTH}x${HEIGHT} @ ${FPS}fps | ${duration}s (${totalFrames} frames)`);

    // Spawn ffmpeg receiving raw PNG frames on stdin -> H.264 High Profile CRF 16
    const ff = spawn(
      ffmpegPath,
      [
        '-y',
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        '-framerate',
        String(FPS),
        '-i',
        '-',
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '16',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        silentVideoPath,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] }
    );

    let ffErr = '';
    ff.stderr.on('data', (chunk) => {
      ffErr += chunk.toString();
    });

    const tStart = Date.now();
    const dt = 1.0 / FPS;

    for (let f = 0; f < totalFrames; f++) {
      const timeSec = f * dt;
      await page.evaluate(
        ([t, d]) => {
          window.__renderCaptureFrame(t, d);
        },
        [timeSec, dt]
      );
      // Let DOM paint cursor/sliders/captions before screenshot
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));

      const pngBuf = await page.screenshot({ type: 'png' });
      const ok = ff.stdin.write(pngBuf);
      if (!ok) {
        await new Promise((resolve) => ff.stdin.once('drain', resolve));
      }

      if ((f + 1) % 60 === 0 || f === totalFrames - 1) {
        const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
        const pct = (((f + 1) / totalFrames) * 100).toFixed(0);
        console.log(`[capture] Frame ${f + 1}/${totalFrames} (${pct}%) - ${elapsed}s elapsed`);
      }
    }

    ff.stdin.end();
    await new Promise((resolve, reject) => {
      ff.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg video encode exited with ${code}:\n${ffErr.slice(-800)}`));
      });
    });

    const timeline = await page.evaluate((fps) => window.__getAudioTimeline(fps), FPS);
    fs.writeFileSync(timelinePath, JSON.stringify(timeline, null, 2), 'utf8');

    if (errors.length > 0) {
      console.warn('[capture] Console warnings/errors during capture:', errors);
    }

    // Render frame-exact stereo audio track (real CC0 switches + rain bed + Hangzhou BGM)
    console.log('[audio] Rendering frame-synced stereo WAV mix...');
    execFileSync(VENV_PY, [path.join(ROOT, 'scripts', 'render_audio_mix.py'), timelinePath, audioWavPath], {
      stdio: 'inherit',
    });

    // Mux final 1080p MP4 with AAC 256k stereo audio
    console.log(`[mux] Writing final 1080p MP4 -> ${OUT_MP4}`);
    execFileSync(
      ffmpegPath,
      [
        '-y',
        '-i',
        silentVideoPath,
        '-i',
        audioWavPath,
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '256k',
        '-shortest',
        '-movflags',
        '+faststart',
        OUT_MP4,
      ],
      { stdio: 'pipe' }
    );

    // Clean up temporary files
    for (const tmp of [silentVideoPath, timelinePath, audioWavPath]) {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }

    const sizeMB = (fs.statSync(OUT_MP4).size / (1024 * 1024)).toFixed(2);
    console.log(`\n✅ Done! Exported 1080p ${FPS}fps demo video:`);
    console.log(`   ${OUT_MP4} (${sizeMB} MB, ${duration}s)`);
  } finally {
    if (browser) await browser.close();
    if (viteProc) viteProc.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
