import 'dotenv/config';
import dns from 'dns';
import path from 'path';
import fs from 'fs';
import http from 'http';
import { Agent, setGlobalDispatcher } from 'undici';

// 1. Pastikan resolusi DNS mendahulukan IPv4 untuk mencegah timeout gateway di Railway/Cloud
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {}

// 2. Tingkatkan limit maxHeaderSize undici ke 64KB untuk mencegah HeadersOverflowError saat fetch YouTube
try {
  setGlobalDispatcher(
    new Agent({
      maxHeaderSize: 65536,
      connect: {
        timeout: 10000,
      },
    })
  );
} catch {}

import { Client, Collection, GatewayIntentBits } from 'discord.js';
import { Player } from 'discord-player';
import { DefaultExtractors } from '@discord-player/extractor';
import { FFmpeg } from '@discord-player/ffmpeg';
import ffmpegPath from 'ffmpeg-static';
import { BotCommand } from './types/bot';
import { ModernYouTubeExtractor } from './extractors/modernYouTubeExtractor';
import { cleanBridgeQuery } from './utils/smartSearch';
import { registerPlayerEvents } from './events/playerEvents';
import { registerClientReadyEvent } from './events/ready';
import { registerInteractionCreateEvent } from './events/interactionCreate';
import { registerMessageCreateEvent } from './events/messageCreate';

// Pastikan FFmpeg binary terdeteksi otomatis (menggunakan /usr/bin/ffmpeg di Linux Docker atau ffmpeg-static di Windows)
if (!process.env.FFMPEG_PATH) {
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/ffmpeg')) {
    process.env.FFMPEG_PATH = '/usr/bin/ffmpeg';
  } else if (ffmpegPath && fs.existsSync(ffmpegPath)) {
    process.env.FFMPEG_PATH = ffmpegPath;
  }
}

// Patch FFmpeg.spawn untuk memperbaiki bug fMP4 HLS stream (0-byte immediate exit akibat -analyzeduration 0 & -ss 0/undefined)
const originalFFmpegSpawn = FFmpeg.spawn.bind(FFmpeg);
FFmpeg.spawn = function ({ args = [], shell = false }: { args?: string[]; shell?: boolean } = {}) {
  const cleanedArgs: string[] = [];
  let hasUserAgent = false;

  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const nextVal = args[i + 1];

    if (flag === '-user_agent' || flag === '-user-agent') {
      hasUserAgent = true;
    }

    // Hapus flag -ss yang bernilai 0, undefined, atau NaN karena merusak pembacaan header init.mp4 pada HLS stream
    if (
      flag === '-ss' &&
      (nextVal === '0' || nextVal === 'undefined' || nextVal === 'NaN' || nextVal === 'null')
    ) {
      i++;
      continue;
    }

    // Ganti -analyzeduration 0 menjadi -analyzeduration 100000 agar tidak exit 0-byte tapi juga tidak blocking 5 detik
    if (flag === '-analyzeduration' && nextVal === '0') {
      cleanedArgs.push('-analyzeduration', '100000', '-probesize', '100000');
      i++;
      continue;
    }

    // Ubah loglevel 0 menjadi warning agar jika terjadi error dari decoder, tetap tercatat di log
    if (flag === '-loglevel' && nextVal === '0') {
      cleanedArgs.push('-loglevel', 'warning');
      i++;
      continue;
    }

    cleanedArgs.push(flag);
  }

  // Jika input berupa remote URL (HTTP/HTTPS) dan belum ada user-agent, sisipkan browser User-Agent di awal
  const hasHttpInput = cleanedArgs.some((arg) => /^https?:\/\//i.test(arg));
  if (hasHttpInput && !hasUserAgent) {
    cleanedArgs.unshift(
      '-user_agent',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
    );
  }

  const proc = originalFFmpegSpawn({ args: cleanedArgs, shell });
  if (proc.stderr) {
    proc.stderr.on('data', (d: Buffer) => {
      const msg = d.toString();
      if (
        msg.includes('Error') ||
        msg.includes('error') ||
        msg.includes('403') ||
        msg.includes('Connection refused') ||
        msg.includes('Failed')
      ) {
        console.warn('⚠️ [FFmpeg stderr]:', msg.trim().slice(0, 300));
      }
    });
  }
  return proc;
};

async function bootstrap() {
  const rawToken = process.env.DISCORD_TOKEN;
  if (!rawToken || rawToken.trim() === '') {
    console.error('❌ [ERROR]: DISCORD_TOKEN belum diatur di dalam file .env / Environment Variables!');
    process.exit(1);
  }
  const token = rawToken.trim().replace(/^["']|["']$/g, '');

  // 1. Inisialisasi Discord Client dengan Intents lengkap (termasuk MessageContent untuk prefix m!p)
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
  });

  client.commands = new Collection<string, BotCommand>();

  // 2. Muat semua Slash Commands dari folder src/commands secara dinamis
  const commandsDir = path.join(__dirname, 'commands');
  const commandFiles = fs
    .readdirSync(commandsDir)
    .filter((file) => file.endsWith('.ts') || file.endsWith('.js'));

  for (const file of commandFiles) {
    const filePath = path.join(commandsDir, file);
    const imported = await import(filePath);
    const command: BotCommand = imported.default || imported.command;

    if (command && 'data' in command && 'execute' in command) {
      client.commands.set(command.data.name, command);
      console.log(`✅ [Command Loaded]: /${command.data.name}`);
    }
  }

  // 3. Inisialisasi Discord Player Engine
  const player = new Player(client, {
    skipFFmpeg: false,
  });

  // 4. Registrasi Extractors: Modern YouTube Extractor didaftarkan pertama agar menjadi prioritas utama bridging Spotify
  console.log('⏳ [AudioEngine]: Memuat Modern YouTube Extractor & Audio Engine...');
  await player.extractors.register(ModernYouTubeExtractor, {});

  // Registrasi DefaultExtractors (Spotify, SoundCloud Fallback, Apple Music)
  // Registrasi DefaultExtractors (Spotify, SoundCloud Fallback, Apple Music)
  let defaultExtractorsLoaded = false;
  const ensureDefaultExtractors = async () => {
    if (defaultExtractorsLoaded) return;
    try {
      await player.extractors.loadMulti(DefaultExtractors);
      for (const ext of player.extractors.store.values()) {
        ext.createBridgeQuery = (track) => cleanBridgeQuery(track.author, track.title);
        // Pastikan hanya ModernYouTubeExtractor yang menangani audio bridging
        // agar SoundCloudExtractor bawaan tidak memutar lagu acak tanpa filter keaslian!
        if (ext.identifier !== ModernYouTubeExtractor.identifier) {
          ext.bridge = async () => null;
        }
      }
      defaultExtractorsLoaded = true;
      console.log('✅ [AudioEngine]: Seluruh Extractor (Spotify, Modern YouTube HQ Bridge, & Native Stream) siap!');
    } catch (extErr) {
      console.warn('⚠️ [AudioEngine]: Gagal memuat DefaultExtractors saat awal (mungkin menunggu Wi-Fi), akan dicoba ulang saat online:', (extErr as Error)?.message || extErr);
    }
  };
  await ensureDefaultExtractors();

  // 5. Pasang Event Listeners (Player Events, Slash Commands, & Prefix Playback Cepat)
  registerPlayerEvents(player);
  registerClientReadyEvent(client);
  registerInteractionCreateEvent(client);
  registerMessageCreateEvent(client);

  // Pasang listener gateway diagnostik untuk logging status koneksi
  client.on('error', (err) => console.error('❌ [Discord Client Error]:', err));
  client.on('shardError', (err, shardId) => {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      console.warn(`⏳ [Discord Shard ${shardId}]: Koneksi Wi-Fi terputus sementara (${err.message})`);
      return;
    }
    console.error(`❌ [Discord Shard ${shardId} Error]:`, err);
  });
  client.on('shardDisconnect', (event, shardId) => console.warn(`⚠️ [Discord Shard ${shardId} Disconnect]: code=${event.code}, reason=${event.reason}`));
  client.on('shardReconnecting', (shardId) => console.log(`🔄 [Discord Shard ${shardId} Reconnecting]...`));
  client.on('shardResume', (shardId, replayedEvents) => console.log(`▶️ [Discord Shard ${shardId} Resumed]: replayed ${replayedEvents} events`));
  client.on('shardReady', (shardId) => {
    console.log(`🔌 [Discord Shard ${shardId} Ready]: Connected to Discord Gateway!`);
    void ensureDefaultExtractors();
  });

  // 6. Built-in Health-Check HTTP Server untuk Cloud Worker 24/7 & Status Lokal
  const port = Number(process.env.PORT) || 3000;
  const bindHost =
    process.env.BIND_HOST ||
    (process.env.RAILWAY_ENVIRONMENT || process.env.RENDER || process.platform === 'linux'
      ? '0.0.0.0'
      : '127.0.0.1');
  const healthServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'online',
        botTag: client.user?.tag || 'initializing',
        guilds: client.guilds.cache.size,
        uptimeSeconds: Math.floor(process.uptime()),
        memoryMB: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
        timestamp: new Date().toISOString(),
      })
    );
  });
  healthServer.on('error', (err: NodeJS.ErrnoException) => {
    console.warn(`⚠️ [HealthCheck]: Port ${port} sedang terpakai (${err.code}), melewati health-check HTTP server.`);
  });
  healthServer.listen(port, bindHost, () => {
    console.log(`🌐 [HealthCheck]: Worker HTTP Server aktif di http://${bindHost}:${port}`);
  });

  // Penanganan Error Global agar bot tidak crash tiba-tiba di production
  process.on('unhandledRejection', (reason) => {
    console.error('⚠️ [Unhandled Rejection]:', reason);
  });

  process.on('uncaughtException', (error) => {
    console.error('⚠️ [Uncaught Exception]:', error);
  });

  // 7. Login ke Discord Gateway (dengan auto-retry jika laptop baru nyala & menunggu Wi-Fi tersambung)
  console.log(`⏳ [Discord Gateway]: Menghubungkan client ke Discord Gateway (panjang token: ${token.length})...`);
  while (true) {
    try {
      await client.login(token);
      console.log('✅ [Discord Gateway]: client.login() handshake dikirim!');
      break;
    } catch (loginErr) {
      const errMsg = String((loginErr as Error)?.message || loginErr);
      if (errMsg.includes('TokenInvalid') || errMsg.includes('DisallowedIntents')) {
        console.error('❌ [Discord Gateway Login Fatal Error]:', loginErr);
        process.exit(1);
      }
      console.warn(`⏳ [Discord Gateway]: Menunggu koneksi internet/Wi-Fi (${errMsg})... mencoba ulang dalam 10 detik.`);
      await new Promise((resolve) => setTimeout(resolve, 10000));
    }
  }
}

bootstrap().catch((err) => {
  console.error('❌ [Bootstrap Fatal Error]:', err);
  process.exit(1);
});
