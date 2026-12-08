require('dotenv').config();
const fs = require('fs');
const { spawn } = require('child_process');
const {
  Client,
  GatewayIntentBits,
  Partials,
  PermissionsBitField,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  StreamType,
  NoSubscriberBehavior,
} = require('@discordjs/voice');

// ==================== CẤU HÌNH TỪ BIẾN MÔI TRƯỜNG ====================
const TOKEN = (process.env.DISCORD_TOKEN || '').trim();
const PREFIX = (process.env.PREFIX || '!').trim();
const VOICE_CHANNEL_ID = (process.env.VOICE_CHANNEL_ID || '').trim();
const MANAGER_ROLE_IDS = (process.env.MANAGER_ROLE_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const NHAC_TRE_QUERIES = (
  process.env.NHAC_TRE_QUERIES ||
  'nhạc trẻ remix xu hướng|nhạc trẻ hot tiktok mới nhất|nhạc trẻ drill phonk funk việt|nhạc trẻ bản gốc hay nhất'
)
  .split('|')
  .map((s) => s.trim())
  .filter(Boolean);

const MAX_QUEUE_SIZE = 20;
const COOKIE_PATH = '/tmp/yt_cookies.txt';
let coCookie = false;

function khoiTaoCookie() {
  try {
    const b64 = (process.env.YT_COOKIE_B64 || '').trim();
    const raw = (process.env.YT_COOKIE_CONTENT || '').trim();
    if (b64) {
      const noiDung = Buffer.from(b64, 'base64').toString('utf8');
      fs.writeFileSync(COOKIE_PATH, noiDung, 'utf8');
      coCookie = true;
      console.log('[Hệ thống] Đã nạp cookie YouTube từ YT_COOKIE_B64.');
    } else if (raw) {
      fs.writeFileSync(COOKIE_PATH, raw, 'utf8');
      coCookie = true;
      console.log('[Hệ thống] Đã nạp cookie YouTube từ YT_COOKIE_CONTENT.');
    } else {
      coCookie = false;
      console.log('[Hệ thống] Chạy không dùng cookie YouTube.');
    }
  } catch (err) {
    coCookie = false;
    console.error('[Lỗi hệ thống] Không thể ghi tệp cookie tạm:', err.message);
  }
}

khoiTaoCookie();

if (!TOKEN) {
  console.error('[Lỗi khởi động] Thiếu biến môi trường DISCORD_TOKEN trên Railway.');
  process.exit(1);
}

// ==================== BẮT LỖI TOÀN CỤC (TIẾNG VIỆT) ====================
process.on('unhandledRejection', (lyDo) => {
  console.error('[Cảnh báo tiến trình] Lỗi bất đồng bộ chưa xử lý:', lyDo?.message || lyDo);
});

process.on('uncaughtException', (loi) => {
  console.error('[Cảnh báo tiến trình] Lỗi ngoại lệ hệ thống:', loi?.message || loi);
});

// ==================== KHỞI TẠO CLIENT DISCORD ====================
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
  partials: [Partials.Channel],
});

// ==================== TRẠNG THÁI TOÀN CỤC ====================
let botDangTat = false;
const cooldownChao = new Map();
const COOLDOWN_CHAO_MS = 30 * 60 * 1000;
const guildStates = new Map();

function layTrangThaiGuild(guildId) {
  if (!guildStates.has(guildId)) {
    const player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Play,
      },
    });

    const state = {
      guildId,
      connection: null,
      voiceChannelId: VOICE_CHANNEL_ID || null,
      textChannelId: null,
      player,
      queue: [],
      current: null,
      paused: false,
      startedAtMs: 0,
      pausedAccumMs: 0,
      pauseStartedAtMs: 0,
      ytProcess: null,
      ffmpegProcess: null,
      reconnecting: false,
    };

    player.on(AudioPlayerStatus.Idle, () => {
      if (botDangTat) return;
    if (dangTrongKhungBaoTriUtc7()) {
      await message.reply('🛠️ Bot đang trong khung giờ bảo trì định kỳ (**03:00 - 03:30 AM UTC+7**). Vui lòng quay lại sau!');
      return;
    }
      donDepTienTrinhPhat(state);
      phatBaiTiepTheo(guildId).catch((e) =>
        console.error('[Lỗi phát nhạc] Không thể chuyển bài tiếp theo:', e.message)
      );
    });

    player.on('error', (err) => {
      console.error('[Lỗi trình phát âm thanh]', err.message);
      donDepTienTrinhPhat(state);
      if (!botDangTat) {
        guiThongBaoKenh(state, '⚠️ Bài hát gặp sự cố khi phát, bot tự chuyển sang bài kế tiếp.');
        phatBaiTiepTheo(guildId).catch(() => {});
      }
    });

    guildStates.set(guildId, state);
  }
  return guildStates.get(guildId);
}

// ==================== TIỆN ÍCH THỜI GIAN & QUYỀN ====================
function dinhDangThoiGian(tongGiay = 0) {
  const s = Math.max(0, Math.floor(tongGiay));
  const phut = Math.floor(s / 60);
  const giay = s % 60;
  return `${String(phut).padStart(2, '0')}:${String(giay).padStart(2, '0')}`;
}

function layGiayDaPhat(state) {
  if (!state.current || !state.startedAtMs) return 0;
  const now = Date.now();
  const tamDungHienTai = state.paused && state.pauseStartedAtMs ? now - state.pauseStartedAtMs : 0;
  const ms = Math.max(0, now - state.startedAtMs - state.pausedAccumMs - tamDungHienTai);
  return Math.floor(ms / 1000);
}

function laQuanTriVien(member) {
  return Boolean(member?.permissions?.has(PermissionsBitField.Flags.Administrator));
}

function coQuyenQuanLy(member) {
  if (laQuanTriVien(member)) return true;
  if (!MANAGER_ROLE_IDS.length || !member?.roles?.cache) return false;
  return MANAGER_ROLE_IDS.some((roleId) => member.roles.cache.has(roleId));
}

async function thongBaoQTVVaoKenh(message, noiDung) {
  try {
    if (message.deletable) {
      await message.delete().catch(() => {});
    }
  } catch {}

  if (message.channel?.isTextBased()) {
    await message.channel.send(noiDung).catch(() => {});
  }
}

async function guiThongBaoKenh(state, noiDung) {
  try {
    if (!state.textChannelId) return;
    const ch = await client.channels.fetch(state.textChannelId).catch(() => null);
    if (ch?.isTextBased()) {
      await ch.send(noiDung).catch(() => {});
    }
  } catch {}
}

// ==================== ĐẾM NGƯỢC BẢO TRÌ UTC+7 & DASHBOARD ====================
function layDemNguocBaoTri() {
  const nowUtc7 = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const y = nowUtc7.getUTCFullYear();
  const m = nowUtc7.getUTCMonth();
  const d = nowUtc7.getUTCDate();
  const gio = nowUtc7.getUTCHours();
  const phut = nowUtc7.getUTCMinutes();
  const tongPhutTrongNgay = gio * 60 + phut;

  const batDau = 3 * 60;
  const ketThuc = 3 * 60 + 30;

  if (tongPhutTrongNgay >= batDau && tongPhutTrongNgay < ketThuc) {
    return '🛠️ Đang bảo trì (03:00-03:30 UTC+7)';
  }

  let mucTieu = new Date(Date.UTC(y, m, d, 3, 0, 0));
  if (tongPhutTrongNgay >= ketThuc) {
    mucTieu = new Date(Date.UTC(y, m, d + 1, 3, 0, 0));
  }

  const diffMs = Math.max(0, mucTieu.getTime() - nowUtc7.getTime());
  const tongPhutCon = Math.ceil(diffMs / 60000);
  const h = Math.floor(tongPhutCon / 60);
  const min = tongPhutCon % 60;
  return `⏳ Bảo trì sau: ${h}g ${min}p (03:00 UTC+7)`;
}

function taoNoiDungDashboard(state) {
  const giayDaPhat = layGiayDaPhat(state);
  const dongDangPhat = state.current
    ? `[${dinhDangThoiGian(giayDaPhat)}] ${state.current.title} (${state.current.requesterName})`
    : 'Trống — Đang treo phòng thoại 24/7';

  const danhSachCho = state.queue.length
    ? state.queue
        .slice(0, MAX_QUEUE_SIZE)
        .map((bai, idx) => `${idx + 1}. ${bai.title} [${bai.requesterName}]`)
        .join('\n')
    : 'Không có bài nào trong danh sách chờ';

  const demNguoc = layDemNguocBaoTri();

  return [
    'BẢNG ĐIỀU KHIỂN',
    '',
    `ĐANG PHÁT: ${dongDangPhat}`,
    '----------------------------------------------',
    `DANH SÁCH CHỜ (${state.queue.length}/${MAX_QUEUE_SIZE}):`,
    `${danhSachCho}`,
    '',
    `            ${demNguoc}`,
  ].join('\n');
}

function taoNutDashboard() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('refresh_dashboard')
      .setLabel('🔄 Làm mới bảng')
      .setStyle(ButtonStyle.Secondary)
  );
}

// ==================== KẾT NỐI PHÒNG THOẠI 24/7 ====================
async function ketNoiVoice247(guild, kenhUuTienId = null) {
  if (botDangTat) return null;
  const state = layTrangThaiGuild(guild.id);
  const targetChannelId = kenhUuTienId || state.voiceChannelId || VOICE_CHANNEL_ID;
  if (!targetChannelId) return null;

  const channel = await guild.channels.fetch(targetChannelId).catch(() => null);
  if (!channel || !channel.isVoiceBased()) {
    console.warn(`[Cảnh báo Voice] Không tìm thấy kênh thoại hợp lệ (${targetChannelId}) tại ${guild.name}.`);
    return null;
  }

  state.voiceChannelId = channel.id;

  if (
    state.connection &&
    state.connection.joinConfig.channelId === channel.id &&
    state.connection.state.status !== VoiceConnectionStatus.Destroyed
  ) {
    return state.connection;
  }

  try {
    if (state.connection && state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      state.connection.destroy();
    }
  } catch {}

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true,
    selfMute: false,
  });

  connection.subscribe(state.player);
  state.connection = connection;

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    if (botDangTat || state.reconnecting) return;
    state.reconnecting = true;
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5000),
      ]);
    } catch {
      try {
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
          connection.destroy();
        }
      } catch {}
      setTimeout(() => {
        state.reconnecting = false;
        if (!botDangTat) {
          ketNoiVoice247(guild, state.voiceChannelId).catch(() => {});
        }
      }, 3000);
      return;
    }
    state.reconnecting = false;
  });

  connection.on('error', (err) => {
    console.error('[Lỗi kết nối Voice]', err.message);
  });

  return connection;
}

async function ngatToanBoVoice() {
  for (const [, state] of guildStates) {
    donDepTienTrinhPhat(state);
    state.queue = [];
    state.current = null;
    state.paused = false;
    state.startedAtMs = 0;
    state.pausedAccumMs = 0;
    state.pauseStartedAtMs = 0;
    try {
      state.player.stop(true);
    } catch {}
    try {
      if (state.connection && state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
        state.connection.destroy();
      }
    } catch {}
    state.connection = null;
  }
}

// ==================== YT-DLP: TÌM KIẾM & PHÁT ÂM THANH ====================
function taoThamSoCookie() {
  if (coCookie && fs.existsSync(COOKIE_PATH)) {
    return ['--cookies', COOKIE_PATH];
  }
  return [];
}

function dichLoiYtDlp(stderrText = '') {
  const low = stderrText.toLowerCase();
  if (low.includes('sign in to confirm') || low.includes('cookies') || low.includes('403')) {
    return 'YouTube đang chặn truy cập hoặc cookie YouTube đã hết hạn. Vui lòng cập nhật lại biến YT_COOKIE_B64.';
  }
  if (low.includes('video unavailable') || low.includes('private video')) {
    return 'Video này không khả dụng hoặc đang ở chế độ riêng tư trên YouTube.';
  }
  if (low.includes('copyright')) {
    return 'Video bị giới hạn bản quyền nên không thể phát.';
  }
  if (low.includes('unsupported url') || low.includes('not a valid url')) {
    return 'Liên kết không hợp lệ hoặc YouTube không hỗ trợ đường dẫn này.';
  }
  return 'Không thể lấy dữ liệu nhạc từ YouTube lúc này. Vui lòng thử lại hoặc đổi bài khác.';
}

function tachJsonHopLe(rawStdout = '') {
  const trimmed = rawStdout.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed);
  } catch {}

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{') || l.startsWith('['));

  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i]);
    } catch {}
  }

  const collected = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') {
        collected.push(parsed);
      }
    } catch {}
  }

  if (collected.length) {
    return { entries: collected };
  }

  return null;
}

function layThongTinTuYouTube(queryOrUrl, laPlaylist = false) {
  return new Promise((resolve, reject) => {
    const laLink = /^https?:\/\//i.test(queryOrUrl);
    const laSearchPrefix = /^ytsearch\d*:/i.test(queryOrUrl);
    const target = laLink || laSearchPrefix ? queryOrUrl : `ytsearch1:${queryOrUrl}`;

    const args = [
      ...taoThamSoCookie(),
      '--no-warnings',
      '--ignore-errors',
      '--skip-download',
      '--dump-single-json',
      laPlaylist ? '--flat-playlist' : '--no-playlist',
      target,
    ];

    const proc = spawn('yt-dlp', args);
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    proc.on('error', () => {
      reject(new Error('Máy chủ chưa cài đặt công cụ yt-dlp.'));
    });

    proc.on('close', () => {
      const data = tachJsonHopLe(stdout);
      if (!data) {
        return reject(new Error(dichLoiYtDlp(stderr)));
      }

      let entries = [];
      if (Array.isArray(data.entries)) {
        entries = data.entries.filter(Boolean);
      } else if (data && (data.webpage_url || data.url || data.id)) {
        entries = [data];
      }

      const ketQua = entries
        .map((item) => {
          const url =
            item.webpage_url ||
            (item.url && /^https?:\/\//i.test(item.url)
              ? item.url
              : item.id
              ? `https://www.youtube.com/watch?v=${item.id}`
              : null);
          if (!url) return null;
          return {
            title: item.title || 'Bài hát không rõ tiêu đề',
            url,
            duration: Number(item.duration) || 0,
          };
        })
        .filter(Boolean);

      if (!ketQua.length) {
        return reject(
          new Error(
            stderr.trim() ? dichLoiYtDlp(stderr) : 'Không tìm thấy bài hát phù hợp trên YouTube.'
          )
        );
      }

      resolve(ketQua);
    });
  });
}

function donDepTienTrinhPhat(state) {
  try {
    if (state.ytProcess && !state.ytProcess.killed) state.ytProcess.kill('SIGKILL');
  } catch {}
  try {
    if (state.ffmpegProcess && !state.ffmpegProcess.killed) state.ffmpegProcess.kill('SIGKILL');
  } catch {}
  state.ytProcess = null;
  state.ffmpegProcess = null;
}

async function phatBaiTiepTheo(guildId) {
  if (botDangTat) return;
  const state = layTrangThaiGuild(guildId);
  donDepTienTrinhPhat(state);

  const tiepTheo = state.queue.shift();
  if (!tiepTheo) {
    state.current = null;
    state.paused = false;
    state.startedAtMs = 0;
    state.pausedAccumMs = 0;
    state.pauseStartedAtMs = 0;
    return;
  }

  state.current = tiepTheo;
  state.paused = false;
  state.startedAtMs = Date.now();
  state.pausedAccumMs = 0;
  state.pauseStartedAtMs = 0;

  const ytArgs = [
    ...taoThamSoCookie(),
    '-f',
    'bestaudio/best',
    '--no-playlist',
    '--no-warnings',
    '-o',
    '-',
    tiepTheo.url,
  ];

  const ffmpegArgs = [
    '-analyzeduration',
    '0',
    '-loglevel',
    'error',
    '-i',
    'pipe:0',
    '-f',
    's16le',
    '-ar',
    '48000',
    '-ac',
    '2',
    'pipe:1',
  ];

  const ytProc = spawn('yt-dlp', ytArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  const ffProc = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'pipe', 'pipe'] });

  state.ytProcess = ytProc;
  state.ffmpegProcess = ffProc;

  let ytErrLog = '';
  ytProc.stderr.on('data', (d) => {
    ytErrLog += d.toString();
  });

  ytProc.stdout.pipe(ffProc.stdin);
  ffProc.stdin.on('error', () => {});
  ytProc.stdout.on('error', () => {});

  ytProc.on('close', (code) => {
    if (code !== 0 && !botDangTat && state.current?.url === tiepTheo.url) {
      console.error('[Lỗi yt-dlp khi stream]', ytErrLog.slice(0, 300));
    }
  });

  const resource = createAudioResource(ffProc.stdout, {
    inputType: StreamType.Raw,
  });

  state.player.play(resource);
}

// ==================== SỰ KIỆN KHI BOT SẴN SÀNG ====================
client.once('clientReady', async () => {
  console.log(`[Hệ thống] Bot đã đăng nhập thành công: ${client.user.tag}`);
  await kiemTraBaoTriDinhKy();
  for (const [, guild] of client.guilds.cache) {
    if (VOICE_CHANNEL_ID) {
      await ketNoiVoice247(guild, VOICE_CHANNEL_ID);
    }
  }
});

// ==================== TỰ ĐỘNG CHÀO KHI VÀO KÊNH THOẠI (1 LẦN / 30 PHÚT / NGƯỜI) ====================
client.on('voiceStateUpdate', async (oldState, newState) => {
  try {
    if (botDangTat) return;
    if (!newState.channelId || newState.member?.user.bot) return;
    if (oldState.channelId === newState.channelId) return;

    const key = `${newState.guild.id}_${newState.member.id}`;
    const lanCuoi = cooldownChao.get(key) || 0;
    const bayGio = Date.now();

    if (bayGio - lanCuoi < COOLDOWN_CHAO_MS) return;
    cooldownChao.set(key, bayGio);

    const kenhChat = newState.channel.isTextBased()
      ? newState.channel
      : newState.guild.systemChannel;

    if (kenhChat?.isTextBased()) {
      await kenhChat.send(
        `<@${newState.member.id}> Bạn Gõ !tg Hoặc !trogiup Để Xem Các Lệnh!`
      );
    }
  } catch (err) {
    console.error('[Lỗi thông báo vào kênh thoại]', err.message);
  }
});

// ==================== NÚT LÀM MỚI DASHBOARD ====================
client.on('interactionCreate', async (interaction) => {
  try {
    if (!interaction.isButton()) return;
    if (interaction.customId !== 'refresh_dashboard') return;

    if (botDangTat) {
      await interaction.reply({
        content: '🛑 Bot hiện đang được Quản Trị Viên tắt tạm thời.',
        ephemeral: true,
      });
      return;
    }
    if (dangTrongKhungBaoTriUtc7()) {
      await interaction.reply({
        content: '🛠️ Bot đang trong khung giờ bảo trì định kỳ (03:00 - 03:30 AM UTC+7).',
        ephemeral: true,
      });
      return;
    }

    const state = layTrangThaiGuild(interaction.guildId);
    await interaction.update({
      content: taoNoiDungDashboard(state),
      components: [taoNutDashboard()],
    });
  } catch (err) {
    console.error('[Lỗi nút làm mới bảng điều khiển]', err.message);
  }
});

// ==================== XỬ LÝ LỆNH CHAT ====================
client.on('messageCreate', async (message) => {
  try {
    if (!message.guild || message.author.bot) return;
    if (!message.content.startsWith(PREFIX)) return;

    const noiDungCat = message.content.slice(PREFIX.length).trim();
    if (!noiDungCat) return;

    const parts = noiDungCat.split(/\s+/);
    const cmd = parts.shift().toLowerCase();
    const argStr = parts.join(' ').trim();

    if (cmd === 'tat') {
      if (!laQuanTriVien(message.member)) return;
      if (botDangTat) {
        await thongBaoQTVVaoKenh(
          message,
          '⚠️ Bot đang ở trạng thái **TẮT** rồi. Gõ `!bat` để bật lại.'
        );
        return;
      }

      botDangTat = true;
      await ngatToanBoVoice();
      client.user?.setPresence({ status: 'invisible' });
      await thongBaoQTVVaoKenh(
        message,
        '🛑 Đã **TẮT hoàn toàn** hoạt động của bot (ngắt phòng thoại & khóa mọi lệnh). Gõ `!bat` để bật lại.'
      );
      return;
    }

    if (cmd === 'bat') {
      if (!laQuanTriVien(message.member)) return;
      if (!botDangTat) {
        await thongBaoQTVVaoKenh(message, 'ℹ️ Bot hiện đang **BẬT** và hoạt động bình thường.');
        return;
      }

      botDangTat = false;
      client.user?.setPresence({ status: 'online' });
      for (const [, guild] of client.guilds.cache) {
        if (VOICE_CHANNEL_ID) {
          await ketNoiVoice247(guild, VOICE_CHANNEL_ID);
        }
      }
      await thongBaoQTVVaoKenh(
        message,
        '✅ Đã **BẬT lại** bot và kết nối lại phòng thoại 24/7.'
      );
      return;
    }

    if (botDangTat) return;

    const state = layTrangThaiGuild(message.guild.id);
    state.textChannelId = message.channel.id;

    if (cmd === 'p') {
      if (!argStr) {
        await message.reply('⚠️ Vui lòng nhập tên bài hát, link YouTube hoặc link danh sách phát sau `!p`.');
        return;
      }

      const choTrong = MAX_QUEUE_SIZE - state.queue.length;
      if (choTrong <= 0) {
        await message.reply(
          `⚠️ Danh sách chờ đã đạt giới hạn tối đa **${MAX_QUEUE_SIZE} bài**. Hãy chờ bớt hoặc xóa bài trước khi đặt thêm.`
        );
        return;
      }

      const memberVoice = message.member?.voice?.channel;
      if (!memberVoice && !state.voiceChannelId && !VOICE_CHANNEL_ID) {
        await message.reply('⚠️ Bạn cần vào một phòng thoại trước hoặc cấu hình phòng thoại mặc định cho bot.');
        return;
      }

      await ketNoiVoice247(message.guild, memberVoice?.id || state.voiceChannelId);

      const tinCho = await message.reply('🔎 Đang tìm và nạp nhạc từ YouTube, vui lòng chờ giây lát...');
      const laPlaylist = /[?&]list=/i.test(argStr);

      try {
        const danhSachBai = await layThongTinTuYouTube(argStr, laPlaylist);
        const gioiHan = danhSachBai.slice(0, choTrong);

        for (const item of gioiHan) {
          state.queue.push({
            title: item.title,
            url: item.url,
            duration: item.duration,
            requesterId: message.author.id,
            requesterName: message.member?.displayName || message.author.username,
          });
        }

        if (!state.current && state.player.state.status === AudioPlayerStatus.Idle) {
          await phatBaiTiepTheo(message.guild.id);
        }

        if (gioiHan.length === 1) {
          await tinCho.edit(
            `🎵 Đã thêm vào danh sách: **${gioiHan[0].title}** (${state.queue.length}/${MAX_QUEUE_SIZE})`
          );
        } else if (danhSachBai.length > choTrong) {
          await tinCho.edit(
            `🎶 Danh sách chờ tối đa **${MAX_QUEUE_SIZE} bài**, chỉ thêm được **${gioiHan.length} bài hát** vào hàng đợi (${state.queue.length}/${MAX_QUEUE_SIZE}).`
          );
        } else {
          await tinCho.edit(
            `🎶 Đã thêm **${gioiHan.length} bài hát** từ danh sách phát vào hàng đợi (${state.queue.length}/${MAX_QUEUE_SIZE})!`
          );
        }
      } catch (err) {
        await tinCho.edit(`❌ ${err.message}`);
      }
      return;
    }

    if (cmd === 'bq') {
      if (!state.current) {
        await message.reply('⚠️ Hiện không có bài hát nào đang phát để bỏ qua.');
        return;
      }

      if (state.current.requesterId !== message.author.id) {
        await message.reply(
          `⛔ Bạn chỉ được bỏ qua bài do chính bạn đặt! Bài hiện tại do **${state.current.requesterName}** yêu cầu.`
        );
        return;
      }

      const tenBaiCu = state.current.title;
      donDepTienTrinhPhat(state);
      state.paused = false;
      state.player.stop(true);
      await message.reply(`⏭️ Đã bỏ qua bài hát của bạn: **${tenBaiCu}**`);
      return;
    }

    if (cmd === 'xoa') {
      if (!coQuyenQuanLy(message.member)) {
        await message.reply('⛔ Bạn không có **Quyền Quản Lý** để xóa bài trong danh sách chờ.');
        return;
      }

      const soThuTu = parseInt(argStr, 10);
      if (isNaN(soThuTu) || soThuTu < 1 || soThuTu > state.queue.length) {
        await message.reply(
          state.queue.length
            ? `⚠️ Vui lòng nhập số thứ tự hợp lệ từ **1** đến **${state.queue.length}** (xem trong \`!bdk\`).`
            : '⚠️ Danh sách chờ hiện đang trống.'
        );
        return;
      }

      const [daXoa] = state.queue.splice(soThuTu - 1, 1);
      await message.reply(`🗑️ Đã xóa bài số **${soThuTu}**: **${daXoa.title}** khỏi danh sách chờ.`);
      return;
    }

    if (cmd === 'dung') {
      if (!state.current) {
        await message.reply('⚠️ Hiện không có bài hát nào đang phát.');
        return;
      }
      if (state.paused) {
        await message.reply('⏸️ Bài hát hiện đã ở trạng thái tạm dừng rồi.');
        return;
      }

      const ok = state.player.pause(true);
      if (ok) {
        state.paused = true;
        state.pauseStartedAtMs = Date.now();
        const moc = dinhDangThoiGian(layGiayDaPhat(state));
        await message.reply(
          `⏸️ Đã tạm dừng **${state.current.title}** tại mốc **${moc}** (giữ nguyên danh sách chờ). Gõ \`!tt\` để phát tiếp.`
        );
      } else {
        await message.reply('❌ Không thể tạm dừng bài hát lúc này.');
      }
      return;
    }

    if (cmd === 'tt') {
      if (!state.current || !state.paused) {
        return;
      }

      const ok = state.player.unpause();
      if (ok) {
        if (state.pauseStartedAtMs) {
          state.pausedAccumMs += Date.now() - state.pauseStartedAtMs;
          state.pauseStartedAtMs = 0;
        }
        state.paused = false;
        const moc = dinhDangThoiGian(layGiayDaPhat(state));
        await message.reply(`▶️ Tiếp tục phát **${state.current.title}** từ mốc **${moc}**.`);
      }
      return;
    }

    if (cmd === 'phatngaunhien' || cmd === 'pnn') {
      if (state.queue.length >= MAX_QUEUE_SIZE) {
        await message.reply(`⚠️ Danh sách chờ đã đầy (tối đa **${MAX_QUEUE_SIZE} bài**).`);
        return;
      }

      const memberVoice = message.member?.voice?.channel;
      if (!memberVoice && !state.voiceChannelId && !VOICE_CHANNEL_ID) {
        await message.reply('⚠️ Bạn cần vào một phòng thoại trước hoặc cấu hình phòng thoại mặc định cho bot.');
        return;
      }

      await ketNoiVoice247(message.guild, memberVoice?.id || state.voiceChannelId);

      const tuKhoaNgauNhien =
        NHAC_TRE_QUERIES[Math.floor(Math.random() * NHAC_TRE_QUERIES.length)];
      const tinCho = await message.reply(
        `🎲 Đang chọn ngẫu nhiên **Nhạc Trẻ xu hướng** (*${tuKhoaNgauNhien}*)...`
      );

      try {
        const danhSach = await layThongTinTuYouTube(`ytsearch12:${tuKhoaNgauNhien}`, true);
        const baiChon = danhSach[Math.floor(Math.random() * danhSach.length)];

        state.queue.push({
          title: baiChon.title,
          url: baiChon.url,
          duration: baiChon.duration,
          requesterId: message.author.id,
          requesterName: message.member?.displayName || message.author.username,
        });

        if (!state.current && state.player.state.status === AudioPlayerStatus.Idle) {
          await phatBaiTiepTheo(message.guild.id);
        }

        await tinCho.edit(
          `🔥 Đã thêm nhạc trẻ ngẫu nhiên: **${baiChon.title}** (${state.queue.length}/${MAX_QUEUE_SIZE})`
        );
      } catch (err) {
        await tinCho.edit(`❌ ${err.message}`);
      }
      return;
    }

    if (cmd === 'trogiup' || cmd === 'tg') {
      const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle('DANH SÁCH LỆNH:')
        .setDescription(`Sử dụng tiền tố ${PREFIX}`)
        .addFields(
          {
            name: `${PREFIX}p <tên bài / liên kết / danh sách phát>`,
            value: 'Đặt nhạc (tên, liên kết, danh sách phát).',
          },
          {
            name: `${PREFIX}phatngaunhien hoặc ${PREFIX}pnn`,
            value: 'Phát ngẫu nhiên Thuộc Thể Loại Nhạc Trẻ',
          },
          {
            name: `${PREFIX}bq`,
            value: 'Bỏ qua bài hát hiện tại (chỉ người đặt bài đó mới dùng được).',
          },
          {
            name: `${PREFIX}xoa <số>`,
            value: 'Xóa bài theo số thứ tự trong danh sách chờ (Chỉ Quyền Quản Lý).',
          },
          {
            name: `${PREFIX}dung / ${PREFIX}tt`,
            value: 'Tạm dừng / tiếp tục phát.',
          },
          {
            name: `${PREFIX}bang hoặc ${PREFIX}bdk`,
            value: 'Mở bảng điều khiển\n\n\n\n',
          }
        )
        .setFooter({ text: 'Bảo trì định kỳ: 03:00 - 03:30 AM (UTC+7)' });

      await message.reply({ embeds: [embed] });
      return;
    }

    if (cmd === 'bang' || cmd === 'bdk') {
      await message.reply({
        content: taoNoiDungDashboard(state),
        components: [taoNutDashboard()],
      });
      return;
    }
  } catch (err) {
    console.error('[Lỗi xử lý tin nhắn]', err);
    await message
      .reply('❌ Đã xảy ra lỗi hệ thống khi xử lý lệnh của bạn. Vui lòng thử lại sau!')
      .catch(() => {});
  }
});

// ==================== LỊCH BẢO TRÌ TỰ ĐỘNG (03:00 - 03:30 UTC+7) ====================
let baoTriTuDongDangBat = false;

function dangTrongKhungBaoTriUtc7() {
  const nowUtc7 = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const tongPhut = nowUtc7.getUTCHours() * 60 + nowUtc7.getUTCMinutes();
  const batDau = 3 * 60;
  const ketThuc = 3 * 60 + 30;
  return tongPhut >= batDau && tongPhut < ketThuc;
}

async function kiemTraBaoTriDinhKy() {
  try {
    const dangBaoTri = dangTrongKhungBaoTriUtc7();

    if (dangBaoTri && !baoTriTuDongDangBat) {
      baoTriTuDongDangBat = true;
      await ngatToanBoVoice();
      client.user?.setPresence({ status: 'idle' });
      for (const [, state] of guildStates) {
        await guiThongBaoKenh(
          state,
          '🛠️ Bot Đang Tiến Hành Bảo Trì'
        );
      }
      console.log('[Bảo trì] Đã kích hoạt chế độ bảo trì định kỳ 03:00-03:30 UTC+7.');
    } else if (!dangBaoTri && baoTriTuDongDangBat) {
      baoTriTuDongDangBat = false;
      if (!botDangTat) {
        client.user?.setPresence({ status: 'online' });
        for (const [, guild] of client.guilds.cache) {
          if (VOICE_CHANNEL_ID) {
            await ketNoiVoice247(guild, VOICE_CHANNEL_ID);
          }
        }
        for (const [, state] of guildStates) {
          await guiThongBaoKenh(
            state,
            '✅ Bot Đã Bảo Trì Xong'
          );
        }
      }
      console.log('[Bảo trì] Đã kết thúc khung giờ bảo trì định kỳ.');
    }
  } catch (err) {
    console.error('[Lỗi kiểm tra bảo trì định kỳ]', err.message);
  }
}

setInterval(() => {
  kiemTraBaoTriDinhKy().catch(() => {});
}, 30 * 1000);

client.login(TOKEN).catch((err) => {
  console.error('[Lỗi đăng nhập Discord] Kiểm tra lại DISCORD_TOKEN hoặc kết nối mạng:', err.message);
  process.exit(1);
});
