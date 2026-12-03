// Local-only backend for ABPAasu Study Lab's ElevenLabs Neural TTS.
// API credentials stay on this computer and are never sent to the browser.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const HTML_PATH = path.join(ROOT, 'index.html');

function loadDotEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at < 1) continue;
    const key = line.slice(0, at).trim();
    let value = line.slice(at + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}
loadDotEnv();

const PORT = Math.max(1024, Math.min(65535, Number(process.env.PORT || 4173)));
const API_KEY = process.env.ELEVENLABS_API_KEY || '';

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function readJson(req, limit = 24000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request terlalu besar.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      parts.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); }
      catch (_) { reject(Object.assign(new Error('JSON request tidak valid.'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

async function handleVoices(res) {
  if (!API_KEY) return sendJson(res, 503, { error: 'API key ElevenLabs belum diatur. Isi ELEVENLABS_API_KEY di file .env.' });
  try {
    const url = 'https://api.elevenlabs.io/v2/voices?language=id&page_size=100&include_total_count=false';
    const upstream = await fetch(url, { headers: { 'xi-api-key': API_KEY, 'Accept': 'application/json' } });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return sendJson(res, upstream.status, { error: data.detail?.message || data.detail || data.message || `ElevenLabs voices error ${upstream.status}` });
    const voices = Array.isArray(data.voices) ? data.voices : [];
    const safeVoices = voices.map(v => ({
      voice_id: v.voice_id,
      name: v.name,
      labels: v.labels || {},
      description: v.description || '',
      verified_languages: v.verified_languages || [],
      high_quality_base_model_ids: v.high_quality_base_model_ids || []
    }));
    return sendJson(res, 200, { voices: safeVoices, has_more: !!data.has_more });
  } catch (error) {
    return sendJson(res, 502, { error: `Tidak dapat menghubungi ElevenLabs: ${error.message}` });
  }
}

async function handleTts(req, res) {
  if (!API_KEY) return sendJson(res, 503, { error: 'API key ElevenLabs belum diatur pada file .env.' });
  let input;
  try { input = await readJson(req); }
  catch (error) { return sendJson(res, error.statusCode || 400, { error: error.message }); }

  const voiceId = String(input.voice_id || '').trim();
  const text = String(input.text || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(voiceId)) return sendJson(res, 400, { error: 'Voice ID tidak valid. Pilih suara dari daftar ElevenLabs.' });
  if (!text) return sendJson(res, 400, { error: 'Teks untuk dibacakan kosong.' });
  if (text.length > 4500) return sendJson(res, 413, { error: 'Teks terlalu panjang untuk satu permintaan. Materi perlu dibagi menjadi bagian lebih kecil.' });

  const speed = Math.max(0.80, Math.min(1.15, Number(input.speed || 0.98)));
  const payload = {
    text,
    model_id: 'eleven_multilingual_v2',
    voice_settings: {
      stability: 0.42,
      similarity_boost: 0.78,
      style: 0.22,
      use_speaker_boost: true,
      speed
    },
    apply_text_normalization: 'auto'
  };
  if (typeof input.previous_text === 'string' && input.previous_text.trim()) payload.previous_text = input.previous_text.slice(-4500);
  if (typeof input.next_text === 'string' && input.next_text.trim()) payload.next_text = input.next_text.slice(0, 4500);

  try {
    const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: { 'xi-api-key': API_KEY, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' },
      body: JSON.stringify(payload)
    });
    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => '');
      let message = `ElevenLabs TTS error ${upstream.status}`;
      try {
        const parsed = JSON.parse(detail);
        message = parsed.detail?.message || parsed.detail || parsed.message || message;
      } catch (_) { if (detail) message += `: ${detail.slice(0, 400)}`; }
      return sendJson(res, upstream.status, { error: String(message) });
    }
    const audio = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Content-Length': audio.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(audio);
  } catch (error) {
    return sendJson(res, 502, { error: `Koneksi ke ElevenLabs gagal: ${error.message}` });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  if (req.method === 'GET' && url.pathname === '/api/status') {
    return sendJson(res, 200, { ok: true, cloudAvailable: Boolean(API_KEY), provider: 'ElevenLabs', model: 'eleven_multilingual_v2' });
  }
  if (req.method === 'GET' && url.pathname === '/api/voices') return handleVoices(res);
  if (req.method === 'POST' && url.pathname === '/api/tts') return handleTts(req, res);
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    try {
      const html = fs.readFileSync(HTML_PATH);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(html);
    } catch (_) { return sendJson(res, 500, { error: 'index.html tidak ditemukan di folder aplikasi.' }); }
  }
  return sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('\nABPAasu Study Lab siap dibuka.');
  console.log(`Alamat: http://127.0.0.1:${PORT}`);
  console.log(`ElevenLabs Neural TTS: ${API_KEY ? 'AKTIF' : 'BELUM DIATUR (suara perangkat tetap tersedia)'}`);
  console.log('Server hanya menerima koneksi dari komputer ini. Tekan Ctrl+C untuk berhenti.\n');
});
