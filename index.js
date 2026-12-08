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

// ==================== CẤU HÌNH ====================
const TOKEN = (process.env.DISCORD_TOKEN || '').trim();
const PREFIX = (process.env.PREFIX || '!').trim();
const VOICE_CHANNEL_ID = (process.env.VOICE_CHANNEL_ID || '').trim();
const MANAGER_ROLE_IDS = (process.env.MANAGER_ROLE_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const KDL_ROLE_IDS = (process.env.KDL_ROLE_IDS || process.env.KT_ROLE_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const KT_CHANNEL_IDS = (process.env.KT_CHANNEL_IDS || process.env.KT_CHANNEL_ID || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const KT_ROLE_IDS = (process.env.KT_ROLE_IDS || process.env.KDL_ROLE_IDS || '')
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
const COOKIE_BASE_DIR = '/tmp/yt_cookies';
const COOLDOWN_CHAO_MS = 30 * 60 * 1000;

// Cấu hình giãn nhịp gọi yt-dlp để không quá đều và không spam liên tục
const YT_MIN_INTERVAL_MS = Math.max(800, parseInt(process.env.YT_MIN_INTERVAL_MS || '2200', 10) || 2200);
const YT_JITTER_MS = Math.max(0, parseInt(process.env.YT_JITTER_MS || '1500', 10) || 1500);
const YT_CMD_TIMEOUT_MS = Math.max(8000, parseInt(process.env.YT_CMD_TIMEOUT_MS || '25000', 10) || 25000);
const COOKIE_RETRY_COOLDOWN_MS = Math.max(
  30 * 1000,
  parseInt(process.env.COOKIE_RETRY_COOLDOWN_MS || String(5 * 60 * 1000), 10) || 5 * 60 * 1000
);

let cookiePool = [];
let activeCookieIdx = 0;
let allCookiesBlockedAtMs = 0;
let botDangTat = false;
let baoTriTuDongDangBat = false;

let ytQueueTail = Promise.resolve();
let lastYtCallAtMs = 0;

const loiGanDay = [];
const cooldownChao = new Map();
const guildStates = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueueYtDlp(taskFn, opts = {}) {
  const skipPacing = Boolean(opts.skipPacing);
  const run = ytQueueTail.then(async () => {
    if (!skipPacing) {
      const now = Date.now();
      const jitter = YT_JITTER_MS > 0 ? Math.floor(Math.random() * (YT_JITTER_MS + 1)) : 0;
      const targetTime = lastYtCallAtMs + YT_MIN_INTERVAL_MS + jitter;
      const waitMs = Math.max(0, targetTime - now);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
    }
    lastYtCallAtMs = Date.now();
    return taskFn();
  });

  ytQueueTail = run.catch(() => {});
  return run;
}

function ghiLoiGanDay(nguon, loiText) {
  const tg = new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
  loiGanDay.unshift(`[${tg}] [${nguon}] ${String(loiText || '').trim().slice(0, 200)}`);
  if (loiGanDay.length > 8) loiGanDay.length = 8;
}

function khoiTaoCookie() {
  cookiePool = [];
  activeCookieIdx = 0;
  allCookiesBlockedAtMs = 0;
  try {
    fs.mkdirSync(COOKIE_BASE_DIR, { recursive: true });
    const rawList = (process.env.YT_COOKIE_B64_LIST || process.env.YT_COOKIE_B64 || '').trim();
    const rawText = (process.env.YT_COOKIE_CONTENT || '').trim();

    const danhSachB64 = rawList
      ? rawList
          .split(/[\n,|]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    danhSachB64.forEach((b64, idx) => {
      try {
        const noiDung = Buffer.from(b64, 'base64').toString('utf8');
        if (noiDung.trim()) {
          const p = `${COOKIE_BASE_DIR}/cookie_${idx + 1}.txt`;
          fs.writeFileSync(p, noiDung, 'utf8');
          cookiePool.push({
            index: idx,
            label: `Cookie #${idx + 1}`,
            path: p,
            blocked: false,
            lastError: '',
          });
        }
      } catch (e) {
        ghiLoiGanDay('Cookie', `Lỗi giải mã Cookie #${idx + 1}: ${e.message}`);
      }
    });

    if (cookiePool.length === 0 && rawText) {
      const p = `${COOKIE_BASE_DIR}/cookie_raw.txt`;
      fs.writeFileSync(p, rawText, 'utf8');
      cookiePool.push({
        index: 0,
        label: 'Cookie #1',
        path: p,
        blocked: false,
        lastError: '',
      });
    }

    console.log(
      cookiePool.length > 0
        ? `[Hệ thống] Đã nạp ${cookiePool.length} cookie YouTube (luôn dùng cookie, giãn cách ${YT_MIN_INTERVAL_MS}ms + jitter ${YT_JITTER_MS}ms).`
        : '[Hệ thống] Không có cookie nào được nạp.'
    );
  } catch (err) {
    cookiePool = [];
    console.error('[Lỗi hệ thống] Không thể nạp cookie:', err.message);
    ghiLoiGanDay('Cookie', err.message);
  }
}

khoiTaoCookie();

if (!TOKEN) {
  console.error('[Lỗi khởi động] Thiếu biến DISCORD_TOKEN.');
  process.exit(1);
}

process.on('unhandledRejection', (lyDo) => {
  const msg = lyDo?.message || lyDo;
  console.error('[Lỗi Promise]', msg);
  ghiLoiGanDay('Promise', msg);
});

process.on('uncaughtException', (loi) => {
  const msg = loi?.message || loi;
  console.error('[Lỗi ngoại lệ]', msg);
  ghiLoiGanDay('Exception', msg);
});

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
  partials: [Partials.Channel],
});

// ==================== TRẠNG THÁI GUILD ====================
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
      pnntgEndAtMs: 0,
      pnntgCutoffTimer: null,
      pnntgRequesterId: null,
      pnntgRequesterName: null,
    };

    player.on(AudioPlayerStatus.Idle, () => {
      if (botDangTat || dangTrongKhungBaoTriUtc7()) return;
      donDepTienTrinhPhat(state);
      if (state.pnntgEndAtMs && Date.now() < state.pnntgEndAtMs) {
        chonVaPhatNgauNhienPnntg(guildId).catch((e) =>
          console.error('[Lỗi chuyển bài pnntg]', e.message)
        );
        return;
      }
      if (state.pnntgEndAtMs) {
        huyCheDoPnntg(state);
      }
      phatBaiTiepTheo(guildId).catch((e) =>
        console.error('[Lỗi chuyển bài]', e.message)
      );
    });

    player.on('error', (err) => {
      console.error('[Lỗi trình phát]', err.message);
      ghiLoiGanDay('AudioPlayer', err.message);
      donDepTienTrinhPhat(state);
      if (!botDangTat) {
        guiThongBaoKenh(state, '⚠️ Lỗi phát bài này, tự chuyển bài kế tiếp.');
        phatBaiTiepTheo(guildId).catch(() => {});
      }
    });

    guildStates.set(guildId, state);
  }
  return guildStates.get(guildId);
}

// ==================== TIỆN ÍCH & PHÂN QUYỀN ====================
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

function coQuyenRoleDacQuyen(member) {
  if (!KDL_ROLE_IDS.length || !member?.roles?.cache) return false;
  return KDL_ROLE_IDS.some((roleId) => member.roles.cache.has(roleId));
}

function coQuyenBangQtv(member) {
  return laQuanTriVien(member) || coQuyenRoleDacQuyen(member);
}

async function thongBaoQTVVaoKenh(message, noiDung) {
  try {
    if (message.deletable) await message.delete().catch(() => {});
  } catch {}
  if (message.channel?.isTextBased()) {
    await message.channel.send(noiDung).catch(() => {});
  }
}

async function guiThongBaoKenh(state, noiDung) {
  try {
    if (!state.textChannelId) return;
    const ch = await client.channels.fetch(state.textChannelId).catch(() => null);
    if (ch?.isTextBased()) await ch.send(noiDung).catch(() => {});
  } catch {}
}

// ==================== BẢO TRÌ & DASHBOARD ====================
function dangTrongKhungBaoTriUtc7() {
  const nowUtc7 = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const tongPhut = nowUtc7.getUTCHours() * 60 + nowUtc7.getUTCMinutes();
  return tongPhut >= 3 * 60 && tongPhut < 3 * 60 + 30;
}

function layDemNguocBaoTri() {
  const nowUtc7 = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const y = nowUtc7.getUTCFullYear();
  const m = nowUtc7.getUTCMonth();
  const d = nowUtc7.getUTCDate();
  const tongPhut = nowUtc7.getUTCHours() * 60 + nowUtc7.getUTCMinutes();

  if (tongPhut >= 3 * 60 && tongPhut < 3 * 60 + 30) {
    return '🛠️ Đang bảo trì (03:00-03:30 UTC+7)';
  }

  let mucTieu = new Date(Date.UTC(y, m, d, 3, 0, 0));
  if (tongPhut >= 3 * 60 + 30) {
    mucTieu = new Date(Date.UTC(y, m, d + 1, 3, 0, 0));
  }

  const diffPhut = Math.max(0, Math.ceil((mucTieu.getTime() - nowUtc7.getTime()) / 60000));
  return `⏳ Bảo trì sau: ${Math.floor(diffPhut / 60)}g ${diffPhut % 60}p (03:00 UTC+7)`;
}

function taoNoiDungDashboard(state) {
  const dongDangPhat = state.current
    ? `[${dinhDangThoiGian(layGiayDaPhat(state))}] ${state.current.title} (${state.current.requesterName})`
    : 'Trống';

  const danhSachCho = state.queue.length
    ? state.queue
        .slice(0, MAX_QUEUE_SIZE)
        .map((bai, idx) => `>   ${idx + 1}. ${bai.title} [${bai.requesterName}]`)
        .join('\n')
    : '>   Trống';

  return [
    '> 📊 **BẢNG ĐIỀU KHIỂN**',
    `> • **Đang phát:** ${dongDangPhat}`,
    `> • **Hàng đợi (${state.queue.length}/${MAX_QUEUE_SIZE}):**`,
    danhSachCho,
    `> • **Lệnh:** \`${PREFIX}p\`, \`${PREFIX}pnn\`, \`${PREFIX}bq\`, \`${PREFIX}dung\`, \`${PREFIX}tt\`, \`${PREFIX}tg\``,
    `> • **${layDemNguocBaoTri()}**`,
  ].join('\n');
}

function taoNoiDungDashboardQtv(state) {
  const dangBaoTri = dangTrongKhungBaoTriUtc7();
  const trangThaiBot = dangBaoTri
    ? '🛠️ Đang bảo trì!'
    : botDangTat
    ? '🛑 Đang tắt!'
    : '✅ Bật!';

  const coKetNoi =
    state.connection && state.connection.state.status !== VoiceConnectionStatus.Destroyed;
  const trangThaiVoice =
    dangBaoTri || botDangTat
      ? 'Đã ngắt!'
      : coKetNoi
      ? 'Đã kết nối!'
      : state.reconnecting
      ? 'Đang kết nối lại!'
      : 'Chưa kết nối!';

  const biChan = cookiePool.filter((c) => c.blocked).length;
  const danhSachQuyen = Array.from(new Set([...KDL_ROLE_IDS, ...KT_ROLE_IDS, ...MANAGER_ROLE_IDS]));
  const quyenText = danhSachQuyen.length
    ? danhSachQuyen.map((r) => `<@&${r}>`).join(', ')
    : 'Chưa đặt';
  const ktKenhText = KT_CHANNEL_IDS.length
    ? KT_CHANNEL_IDS.map((id) => `<#${id}>`).join(', ')
    : 'Tất cả kênh';

  const dongBaoTri = dangBaoTri
    ? '🛠️ Đang bảo trì (03:00-03:30 UTC+7)'
    : layDemNguocBaoTri().replace('⏳ Bảo trì sau:', '⏳ Bot bảo trì sau:');

  return [
    `> 🛡️ **BẢNG ĐIỀU KHIỂN CỦA QTV (${PREFIX}bang_qtv)**`,
    `> • **Bot:** ${trangThaiBot} | **Phòng thoại:** ${trangThaiVoice}`,
    `> • **Các Cookie:** ${cookiePool.length} (Bị chặn: ${biChan})`,
    `> • **Quyền Sử Dụng:** ${quyenText} | **Kênh ${PREFIX}kt:** ${ktKenhText}`,
    '> ----------------------------------------------',
    '> **DANH SÁCH LỆNH:**',
    `> • \`${PREFIX}tat\` / \`${PREFIX}bat\` — Tắt / Bật bot.`,
    `> • \`${PREFIX}xoa <số / khoảng 1-20 / danh sách>\` — Xóa bài trong hàng đợi (có thể "," "-" ":" để xoá nhanh 1 lần).`,
    `> • \`${PREFIX}kdl\` / \`${PREFIX}khoidonglai\` — Đặt lại trạng thái, phòng thoại & cookie.`,
    `> • \`${PREFIX}kt\` / \`${PREFIX}kiemtra\` — Kiểm tra kết nối, mic, cookie & lỗi.`,
    `> • **${dongBaoTri}**`,
  ].join('\n');
}

function taoNutDashboard(customId = 'refresh_dashboard', label = '🔄 Làm mới') {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(ButtonStyle.Secondary)
  );
}

// ==================== VOICE 24/7 ====================
async function ketNoiVoice247(guild, kenhUuTienId = null) {
  if (botDangTat) return null;
  const state = layTrangThaiGuild(guild.id);
  const targetChannelId = kenhUuTienId || state.voiceChannelId || VOICE_CHANNEL_ID;
  if (!targetChannelId) return null;

  const channel = await guild.channels.fetch(targetChannelId).catch(() => null);
  if (!channel || !channel.isVoiceBased()) {
    console.warn(`[Cảnh báo Voice] Không tìm thấy kênh thoại ${targetChannelId}.`);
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
        if (!botDangTat) ketNoiVoice247(guild, state.voiceChannelId).catch(() => {});
      }, 3000);
      return;
    }
    state.reconnecting = false;
  });

  connection.on('error', (err) => {
    console.error('[Lỗi Voice]', err.message);
    ghiLoiGanDay('Voice', err.message);
  });

  return connection;
}

async function ngatToanBoVoice() {
  for (const [, state] of guildStates) {
    huyCheDoPnntg(state);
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

// ==================== COOKIE & YT-DLP ====================
function layCookieHienTai() {
  if (!cookiePool.length) return null;
  for (let offset = 0; offset < cookiePool.length; offset++) {
    const item = cookiePool[(activeCookieIdx + offset) % cookiePool.length];
    if (!item.blocked && fs.existsSync(item.path)) return item;
  }

  // Tất cả cookie đang bị đánh dấu blocked: chỉ thử mở khóa lại sau thời gian nghỉ
  if (!allCookiesBlockedAtMs) {
    allCookiesBlockedAtMs = Date.now();
  }
  if (Date.now() - allCookiesBlockedAtMs < COOKIE_RETRY_COOLDOWN_MS) {
    return null;
  }

  allCookiesBlockedAtMs = 0;
  cookiePool.forEach((c) => {
    c.blocked = false;
  });
  const fallback = cookiePool[activeCookieIdx % cookiePool.length];
  return fallback && fs.existsSync(fallback.path) ? fallback : null;
}

function chuyenCookieKeTiep(lyDo = '') {
  if (!cookiePool.length) return null;
  const cur = cookiePool[activeCookieIdx % cookiePool.length];
  if (cur) {
    cur.blocked = true;
    cur.lastError = String(lyDo || '').slice(0, 180);
  }
  activeCookieIdx = (activeCookieIdx + 1) % cookiePool.length;
  const next = cookiePool[activeCookieIdx];
  if (next && !next.blocked) {
    console.warn(`[Cookie] Đổi sang ${next.label}.`);
    return next;
  }
  return null;
}

function laLoiChanCookie(stderrText = '') {
  const low = String(stderrText || '').toLowerCase();
  return (
    low.includes('sign in to confirm') ||
    low.includes('cookies') ||
    low.includes('403') ||
    low.includes('bot') ||
    low.includes('login required')
  );
}

const searchCache = new Map();
const inflightSearchPromises = new Map();
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;

function layCacheTimKiem(cacheKey) {
  const entry = searchCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > SEARCH_CACHE_TTL_MS) {
    searchCache.delete(cacheKey);
    return null;
  }
  return entry.items;
}

function luuCacheTimKiem(cacheKey, items) {
  if (!items || !items.length) return;
  searchCache.set(cacheKey, { items, savedAt: Date.now() });
  if (searchCache.size > 80) {
    const oldestKey = searchCache.keys().next().value;
    searchCache.delete(oldestKey);
  }
}

function taoThamSoCookie(cookieObj = null) {
  const target = cookieObj || layCookieHienTai();
  return target && fs.existsSync(target.path) ? ['--cookies', target.path] : [];
}

function dichLoiYtDlp(stderrText = '') {
  const low = stderrText.toLowerCase();
  if (low.includes('sign in to confirm') || low.includes('cookies') || low.includes('403')) {
    return 'YouTube chặn truy cập hoặc cookie hết hạn.';
  }
  if (low.includes('video unavailable') || low.includes('private video')) {
    return 'Video không khả dụng hoặc đang riêng tư.';
  }
  if (low.includes('copyright')) {
    return 'Video bị giới hạn bản quyền.';
  }
  if (low.includes('unsupported url') || low.includes('not a valid url')) {
    return 'Liên kết không hợp lệ.';
  }
  return 'Không lấy được dữ liệu nhạc từ YouTube.';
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

  const collected = lines
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((x) => x && typeof x === 'object');

  return collected.length ? { entries: collected } : null;
}

function chayYtDlpLayJson(queryOrUrl, laPlaylist = false, cookieObj = null, opts = {}) {
  return enqueueYtDlp(
    () =>
      new Promise((resolve, reject) => {
        const laLink = /^https?:\/\//i.test(queryOrUrl);
        const laSearchPrefix = /^ytsearch\d*:/i.test(queryOrUrl);
        const target = laLink || laSearchPrefix ? queryOrUrl : `ytsearch1:${queryOrUrl}`;
        const timeoutMs = opts.timeoutMs || YT_CMD_TIMEOUT_MS;

        const args = [
          ...taoThamSoCookie(cookieObj),
          '--no-warnings',
          '--ignore-errors',
          '--skip-download',
          '--no-call-home',
          '--socket-timeout',
          '8',
          '--retries',
          '1',
          '--dump-single-json',
          '--extractor-args',
          'youtube:player_client=web_safari,tv_embedded,default',
          '--user-agent',
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          laPlaylist ? '--flat-playlist' : '--no-playlist',
          target,
        ];

        const proc = spawn('yt-dlp', args);
        let stdout = '';
        let stderr = '';
        let settled = false;

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try {
            proc.kill('SIGKILL');
          } catch {}
          reject({
            error: new Error('yt-dlp phản hồi quá lâu (timeout).'),
            stderr: `${stderr}\nTimeout after ${timeoutMs}ms`,
            cookieObj,
          });
        }, timeoutMs);

        const done = (fn) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };

        proc.stdout.on('data', (c) => {
          stdout += c.toString();
        });
        proc.stderr.on('data', (c) => {
          stderr += c.toString();
        });
        proc.on('error', () => {
          done(() =>
            reject({ error: new Error('Thiếu yt-dlp trên máy chủ.'), stderr: 'yt-dlp missing', cookieObj })
          );
        });
        proc.on('close', () => {
          done(() => {
            const data = tachJsonHopLe(stdout);
            if (!data) {
              return reject({ error: new Error(dichLoiYtDlp(stderr)), stderr, cookieObj });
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
                  title: item.title || 'Không rõ tiêu đề',
                  url,
                  duration: Number(item.duration) || 0,
                };
              })
              .filter(Boolean);

            if (!ketQua.length) {
              return reject({
                error: new Error(stderr.trim() ? dichLoiYtDlp(stderr) : 'Không tìm thấy bài phù hợp.'),
                stderr,
                cookieObj,
              });
            }

            resolve({ ketQua });
          });
        });
      }),
    opts
  );
}

async function thucHienLayThongTinYouTube(queryOrUrl, laPlaylist = false, laLink = false, cacheKey = '') {
  // Luôn sử dụng cookie khi lấy nhạc
  const soLanThu = Math.max(1, cookiePool.length);
  let lastErr = new Error('Không lấy được dữ liệu nhạc từ YouTube.');

  for (let i = 0; i < soLanThu; i++) {
    const cObj = layCookieHienTai();
    try {
      const res = await chayYtDlpLayJson(queryOrUrl, laPlaylist, cObj);
      if (cObj) {
        cObj.blocked = false;
        cObj.lastError = '';
      }
      if (!laLink && cacheKey) luuCacheTimKiem(cacheKey, res.ketQua);
      return res.ketQua;
    } catch (fail) {
      const errObj = fail?.error instanceof Error ? fail.error : new Error(String(fail?.message || fail));
      const stderrText = fail?.stderr || '';
      lastErr = errObj;
      ghiLoiGanDay('yt-dlp(Cookie)', `${cObj ? cObj.label : 'NoCookie'}: ${stderrText.trim() || errObj.message}`);

      if (cookiePool.length > 0 && laLoiChanCookie(stderrText)) {
        const nextCookie = chuyenCookieKeTiep(stderrText || errObj.message);
        if (!nextCookie || i >= soLanThu - 1) break;
      } else {
        break;
      }
    }
  }

  throw lastErr;
}

async function layThongTinTuYouTube(queryOrUrl, laPlaylist = false) {
  const laLink = /^https?:\/\//i.test(queryOrUrl);
  const cacheKey = `${laPlaylist ? 'pl' : 'sg'}:${queryOrUrl.trim().toLowerCase()}`;

  if (!laLink) {
    const cached = layCacheTimKiem(cacheKey);
    if (cached) return cached;
  }

  if (inflightSearchPromises.has(cacheKey)) {
    return inflightSearchPromises.get(cacheKey);
  }

  const promise = thucHienLayThongTinYouTube(queryOrUrl, laPlaylist, laLink, cacheKey).finally(() => {
    inflightSearchPromises.delete(cacheKey);
  });

  inflightSearchPromises.set(cacheKey, promise);
  return promise;
}

function huyCheDoPnntg(state) {
  if (state.pnntgCutoffTimer) {
    clearTimeout(state.pnntgCutoffTimer);
    state.pnntgCutoffTimer = null;
  }
  state.pnntgEndAtMs = 0;
  state.pnntgRequesterId = null;
  state.pnntgRequesterName = null;
}

async function chonVaPhatNgauNhienPnntg(guildId) {
  const state = layTrangThaiGuild(guildId);
  if (botDangTat || dangTrongKhungBaoTriUtc7()) {
    huyCheDoPnntg(state);
    return;
  }
  if (!state.pnntgEndAtMs || Date.now() >= state.pnntgEndAtMs) {
    huyCheDoPnntg(state);
    await phatBaiTiepTheo(guildId);
    return;
  }

  try {
    const tuKhoa = NHAC_TRE_QUERIES[Math.floor(Math.random() * NHAC_TRE_QUERIES.length)];
    const danhSach = await layThongTinTuYouTube(`ytsearch8:${tuKhoa}`, true);
    if (!state.pnntgEndAtMs || Date.now() >= state.pnntgEndAtMs) {
      huyCheDoPnntg(state);
      await phatBaiTiepTheo(guildId);
      return;
    }
    const baiChon = danhSach[Math.floor(Math.random() * danhSach.length)];
    state.queue.unshift({
      title: baiChon.title,
      url: baiChon.url,
      duration: baiChon.duration,
      requesterId: state.pnntgRequesterId,
      requesterName: state.pnntgRequesterName || 'Ngẫu nhiên',
      isPnntg: true,
    });
    await phatBaiTiepTheo(guildId);
  } catch (err) {
    ghiLoiGanDay('pnntg', err.message || String(err));
    huyCheDoPnntg(state);
    await guiThongBaoKenh(state, `⚠️ Lỗi chọn bài ngẫu nhiên tiếp theo, quay về hàng đợi.`);
    await phatBaiTiepTheo(guildId);
  }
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

  function khoiChayLuongStream(cookieObj) {
    const procYt = spawn(
      'yt-dlp',
      [
        ...taoThamSoCookie(cookieObj),
        '-f',
        'bestaudio/best',
        '--no-playlist',
        '--no-warnings',
        '--no-call-home',
        '--socket-timeout',
        '8',
        '--extractor-args',
        'youtube:player_client=web_safari,tv_embedded,default',
        '--user-agent',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        '-o',
        '-',
        tiepTheo.url,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const procFf = spawn(
      'ffmpeg',
      ['-analyzeduration', '0', '-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    state.ytProcess = procYt;
    state.ffmpegProcess = procFf;

    let errLog = '';
    procYt.stderr.on('data', (d) => {
      errLog += d.toString();
    });

    procYt.stdout.pipe(procFf.stdin);
    procFf.stdin.on('error', () => {});
    procYt.stdout.on('error', () => {});

    return { procYt, procFf, getErr: () => errLog };
  }

  const cObj = layCookieHienTai();
  const run = khoiChayLuongStream(cObj);
  state.player.play(createAudioResource(run.procFf.stdout, { inputType: StreamType.Raw }));

  run.procYt.on('close', (code) => {
    if (code === 0 || botDangTat || state.current?.url !== tiepTheo.url) return;
    const cleanErr = run.getErr().trim().slice(0, 300);
    console.error('[Lỗi stream yt-dlp(Cookie)]', cleanErr);
    ghiLoiGanDay('Stream(Cookie)', cleanErr || `Mã thoát ${code}`);

    if (cookiePool.length > 0 && laLoiChanCookie(cleanErr)) {
      chuyenCookieKeTiep(cleanErr);
    }
  });
}

// ==================== SỰ KIỆN DISCORD ====================
client.once('clientReady', async () => {
  console.log(`[Hệ thống] Đã đăng nhập: ${client.user.tag}`);
  await kiemTraBaoTriDinhKy();
  for (const [, guild] of client.guilds.cache) {
    if (VOICE_CHANNEL_ID) await ketNoiVoice247(guild, VOICE_CHANNEL_ID);
  }
});

client.on('voiceStateUpdate', async (oldState, newState) => {
  try {
    if (botDangTat) return;
    if (!newState.channelId || newState.member?.user.bot) return;
    if (oldState.channelId === newState.channelId) return;

    const key = `${newState.guild.id}_${newState.member.id}`;
    const bayGio = Date.now();
    if (bayGio - (cooldownChao.get(key) || 0) < COOLDOWN_CHAO_MS) return;
    cooldownChao.set(key, bayGio);

    const kenhChat = newState.channel.isTextBased() ? newState.channel : newState.guild.systemChannel;
    if (kenhChat?.isTextBased()) {
      await kenhChat.send(`<@${newState.member.id}> Gõ \`${PREFIX}tg\` hoặc \`${PREFIX}trogiup\` để xem lệnh.`);
    }
  } catch (err) {
    console.error('[Lỗi chào voice]', err.message);
  }
});

client.on('interactionCreate', async (interaction) => {
  try {
    if (!interaction.isButton()) return;

    if (interaction.customId === 'refresh_dashboard') {
      if (botDangTat) {
        await interaction.reply({ content: '🛑 Bot đang tắt.', ephemeral: true });
        return;
      }
      if (dangTrongKhungBaoTriUtc7()) {
        await interaction.reply({ content: '🛠️ Bot đang bảo trì (03:00-03:30 UTC+7).', ephemeral: true });
        return;
      }
      await interaction.update({
        content: taoNoiDungDashboard(layTrangThaiGuild(interaction.guildId)),
        components: [taoNutDashboard('refresh_dashboard', '🔄 Làm mới')],
      });
      return;
    }

    if (interaction.customId === 'refresh_dashboard_qtv') {
      if (!coQuyenBangQtv(interaction.member)) {
        await interaction.reply({ content: '⛔ Không có quyền.', ephemeral: true });
        return;
      }
      await interaction.update({
        content: taoNoiDungDashboardQtv(layTrangThaiGuild(interaction.guildId)),
        components: [taoNutDashboard('refresh_dashboard_qtv', '🔄 Làm mới QTV')],
      });
    }
  } catch (err) {
    console.error('[Lỗi nút bảng điều khiển]', err.message);
  }
});

const processedMessageIds = new Set();
const dangKiemTraGuild = new Set();
const dangDatNhacKey = new Set();

client.on('messageCreate', async (message) => {
  try {
    if (!message.guild || message.author.bot) return;
    if (!message.content.startsWith(PREFIX)) return;

    if (processedMessageIds.has(message.id)) return;
    processedMessageIds.add(message.id);
    if (processedMessageIds.size > 500) {
      const oldest = processedMessageIds.values().next().value;
      processedMessageIds.delete(oldest);
    }

    const noiDungCat = message.content.slice(PREFIX.length).trim();
    if (!noiDungCat) return;

    const parts = noiDungCat.split(/\s+/);
    const cmd = parts.shift().toLowerCase();
    const argStr = parts.join(' ').trim();

    if (cmd === 'bang_qtv') {
      if (!coQuyenBangQtv(message.member)) return;
      await message.reply({
        content: taoNoiDungDashboardQtv(layTrangThaiGuild(message.guild.id)),
        components: [taoNutDashboard('refresh_dashboard_qtv', '🔄 Làm mới QTV')],
      });
      return;
    }

    if (cmd === 'kdl' || cmd === 'khoidonglai') {
      if (!KDL_ROLE_IDS.length) {
        await message.reply('⚠️ Thiếu `KDL_ROLE_IDS`.');
        return;
      }
      if (!coQuyenRoleDacQuyen(message.member)) return;

      const msgKdl = await message.reply('🔄 Đang khởi động lại trạng thái, voice & cookie...');
      botDangTat = false;
      client.user?.setPresence({ status: 'online' });
      searchCache.clear();
      khoiTaoCookie();

      const stateKdl = layTrangThaiGuild(message.guild.id);
      stateKdl.textChannelId = message.channel.id;
      huyCheDoPnntg(stateKdl);
      donDepTienTrinhPhat(stateKdl);
      stateKdl.queue = [];
      stateKdl.current = null;
      stateKdl.paused = false;
      stateKdl.startedAtMs = 0;
      stateKdl.pausedAccumMs = 0;
      stateKdl.pauseStartedAtMs = 0;
      stateKdl.reconnecting = false;

      try {
        stateKdl.player.stop(true);
      } catch {}
      try {
        if (stateKdl.connection && stateKdl.connection.state.status !== VoiceConnectionStatus.Destroyed) {
          stateKdl.connection.destroy();
        }
      } catch {}
      stateKdl.connection = null;

      await ketNoiVoice247(
        message.guild,
        message.member?.voice?.channel?.id || stateKdl.voiceChannelId || VOICE_CHANNEL_ID
      );

      await msgKdl.edit(`✅ Đã khởi động lại (${cookiePool.length} cookie, voice & trình phát đã làm mới).`);
      return;
    }

    if (cmd === 'tat') {
      if (!laQuanTriVien(message.member)) return;
      if (botDangTat) {
        await thongBaoQTVVaoKenh(message, `⚠️ Bot đã tắt. Gõ \`${PREFIX}bat\` để bật lại.`);
        return;
      }
      botDangTat = true;
      await ngatToanBoVoice();
      client.user?.setPresence({ status: 'invisible' });
      await thongBaoQTVVaoKenh(message, `🛑 Đã tắt bot. Gõ \`${PREFIX}bat\` để bật lại.`);
      return;
    }

    if (cmd === 'bat') {
      if (!laQuanTriVien(message.member)) return;
      if (!botDangTat) {
        await thongBaoQTVVaoKenh(message, 'ℹ️ Bot đang bật.');
        return;
      }
      botDangTat = false;
      client.user?.setPresence({ status: 'online' });
      for (const [, guild] of client.guilds.cache) {
        if (VOICE_CHANNEL_ID) await ketNoiVoice247(guild, VOICE_CHANNEL_ID);
      }
      await thongBaoQTVVaoKenh(message, '✅ Đã bật lại bot và voice 24/7.');
      return;
    }

    if (cmd === 'kt' || cmd === 'kiemtra') {
      if (KT_CHANNEL_IDS.length && !KT_CHANNEL_IDS.includes(message.channel.id)) return;
      if (!KT_ROLE_IDS.length) {
        await message.reply('⚠️ Chưa cấu hình quyền kiểm tra.');
        return;
      }
      const hasKtRole = KT_ROLE_IDS.some((rid) => message.member?.roles?.cache?.has(rid));
      if (!hasKtRole) return;

      if (dangKiemTraGuild.has(message.guild.id)) return;
      dangKiemTraGuild.add(message.guild.id);

      try {
        const checkMsg = await message.reply('🩺 Đang kiểm tra...');
        const stateKt = layTrangThaiGuild(message.guild.id);

        let voiceStatus = 'Chưa kết nối';
        let micStatus = 'Không rõ';
        if (stateKt.connection && stateKt.connection.state.status !== VoiceConnectionStatus.Destroyed) {
          voiceStatus = `Đã kết nối — <#${stateKt.connection.joinConfig.channelId}>`;
          const muted = Boolean(stateKt.connection.joinConfig.selfMute);
          const deaf = Boolean(stateKt.connection.joinConfig.selfDeaf);
          micStatus = `${!muted ? 'Mic bật' : 'Mic tắt'}${deaf ? ' | Tự tắt loa' : ''}`;
        } else if (VOICE_CHANNEL_ID || stateKt.voiceChannelId) {
          const reConn = await ketNoiVoice247(message.guild, stateKt.voiceChannelId || VOICE_CHANNEL_ID);
          if (reConn) {
            voiceStatus = `Đã kết nối lại — <#${reConn.joinConfig.channelId}>`;
            micStatus = !reConn.joinConfig.selfMute ? 'Mic bật' : 'Mic tắt';
          } else {
            voiceStatus = 'Lỗi kết nối phòng thoại';
            micStatus = 'Không khả dụng';
          }
        }

        const playerState = stateKt.player?.state?.status === 'playing' ? 'Đang phát' : 'Chờ';
        const coFfmpeg = Boolean(stateKt.ffmpegProcess && !stateKt.ffmpegProcess.killed);
        const coYtProc = Boolean(stateKt.ytProcess && !stateKt.ytProcess.killed);
        const audioCheck = `Trình phát: ${playerState} | Bài: ${stateKt.current ? stateKt.current.title : 'Không'} | Bộ giải mã: ${coFfmpeg ? 'Chạy' : 'Nghỉ'} | Luồng tải: ${coYtProc ? 'Chạy' : 'Nghỉ'}`;

        let cookieSummary = 'Không dùng cookie';
        if (cookiePool.length > 0) {
          // Kiểm tra song song từng cookie và có timeout ngắn để !kt phản hồi nhanh
          const testResults = await Promise.all(
            cookiePool.map(async (c) => {
              try {
                await chayYtDlpLayJson('https://www.youtube.com/watch?v=dQw4w9WgXcQ', false, c, {
                  skipPacing: true,
                  timeoutMs: 10000,
                });
                c.blocked = false;
                c.lastError = '';
                return `${c.label}: Hoạt động tốt`;
              } catch (failWithCookie) {
                const rawStderr = String(failWithCookie?.stderr || failWithCookie?.error?.message || '').trim();
                const cleanStderr = rawStderr.replace(/\s+/g, ' ').slice(0, 140);
                const isBlocked = laLoiChanCookie(rawStderr);
                c.blocked = isBlocked;
                c.lastError = cleanStderr || 'Cookie không hợp lệ hoặc bị từ chối';
                return `${c.label}: ${c.blocked ? 'Bị chặn/hết hạn' : 'Lỗi'} (${c.lastError})`;
              }
            })
          );
          cookieSummary = testResults.join('\n');
        }

        const errSummary = loiGanDay.length ? loiGanDay.join('\n') : 'Không có lỗi gần đây.';
        const baoCao = [
          `> 📋 **KIỂM TRA HỆ THỐNG (${PREFIX}kt)**`,
          `> • **Kết nối:** ${voiceStatus}`,
          `> • **Mic:** ${micStatus}`,
          `> • **Âm thanh:** ${audioCheck}`,
          `> • **Cookie (${cookiePool.length}):**`,
          ...cookieSummary.split('\n').map((l) => `>   ${l}`),
          `> • **Lỗi gần đây:**`,
          ...errSummary.split('\n').map((l) => `>   ${l}`),
        ].join('\n');

        await checkMsg.edit(baoCao.slice(0, 1990));
      } finally {
        dangKiemTraGuild.delete(message.guild.id);
      }
      return;
    }

    if (botDangTat) return;

    const state = layTrangThaiGuild(message.guild.id);
    state.textChannelId = message.channel.id;

    if (cmd === 'p') {
      const pKey = `${message.guild.id}:${message.author.id}:${argStr.toLowerCase()}`;
      if (dangDatNhacKey.has(pKey)) return;
      dangDatNhacKey.add(pKey);

      try {
        if (!argStr) {
          await message.reply(`⚠️ Nhập tên bài, link YouTube hoặc playlist sau \`${PREFIX}p\`.`);
          return;
        }

        const choTrong = MAX_QUEUE_SIZE - state.queue.length;
        if (choTrong <= 0) {
          await message.reply(`⚠️ Hàng đợi đã đầy (**${MAX_QUEUE_SIZE}/${MAX_QUEUE_SIZE}**).`);
          return;
        }

        const memberVoice = message.member?.voice?.channel;
        if (!memberVoice && !state.voiceChannelId && !VOICE_CHANNEL_ID) {
          await message.reply('⚠️ Hãy vào kênh thoại trước.');
          return;
        }

        await ketNoiVoice247(message.guild, memberVoice?.id || state.voiceChannelId);

        const tinCho = await message.reply('🔎 Đang tìm nhạc...');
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
            await tinCho.edit(`🎵 Đã thêm: **${gioiHan[0].title}** (${state.queue.length}/${MAX_QUEUE_SIZE})`);
          } else {
            await tinCho.edit(`🎶 Đã thêm **${gioiHan.length} bài** (${state.queue.length}/${MAX_QUEUE_SIZE}).`);
          }
        } catch (err) {
          await tinCho.edit(`❌ ${err.message}`);
        }
      } finally {
        dangDatNhacKey.delete(pKey);
      }
      return;
    }

    if (cmd === 'bq') {
      if (!state.current) {
        await message.reply('⚠️ Không có bài nào đang phát.');
        return;
      }
      if (state.current.requesterId !== message.author.id) {
        await message.reply(`⛔ Chỉ **${state.current.requesterName}** mới bỏ qua được bài này.`);
        return;
      }
      const tenBaiCu = state.current.title;
      donDepTienTrinhPhat(state);
      state.paused = false;
      state.player.stop(true);
      await message.reply(`⏭️ Đã bỏ qua: **${tenBaiCu}**`);
      return;
    }

    if (cmd === 'xoa') {
      if (!coQuyenQuanLy(message.member)) {
        await message.reply('⛔ Thiếu quyền quản lý để xóa bài.');
        return;
      }
      if (!state.queue.length) {
        await message.reply('⚠️ Hàng đợi đang trống.');
        return;
      }

      const maxIdx = Math.min(state.queue.length, MAX_QUEUE_SIZE);
      if (!argStr) {
        await message.reply(
          `⚠️ Nhập số, khoảng (vd: \`${PREFIX}xoa 1-5\`) hoặc danh sách (vd: \`${PREFIX}xoa 1, 3, 5\`) từ **1** đến **${maxIdx}**.`
        );
        return;
      }

      const viTriCanXoa = new Set();
      const tokens = argStr
        .split(/[\s,;]+/)
        .map((t) => t.trim())
        .filter(Boolean);

      for (const token of tokens) {
        const rangeMatch = token.match(/^(\d{1,2})\s*(?:-|\.\.|:|~)\s*(\d{1,2})$/);
        if (rangeMatch) {
          let start = parseInt(rangeMatch[1], 10);
          let end = parseInt(rangeMatch[2], 10);
          if (start > end) [start, end] = [end, start];
          if (start < 1 || end > MAX_QUEUE_SIZE) {
            await message.reply(`⚠️ Chỉ hỗ trợ xóa từ **1** đến **${MAX_QUEUE_SIZE}**.`);
            return;
          }
          for (let n = start; n <= end; n++) {
            if (n <= state.queue.length) viTriCanXoa.add(n - 1);
          }
        } else if (/^\d{1,2}$/.test(token)) {
          const n = parseInt(token, 10);
          if (n < 1 || n > MAX_QUEUE_SIZE) {
            await message.reply(`⚠️ Chỉ hỗ trợ xóa từ **1** đến **${MAX_QUEUE_SIZE}**.`);
            return;
          }
          if (n <= state.queue.length) viTriCanXoa.add(n - 1);
        } else {
          await message.reply(`⚠️ Cú pháp sai tại \`${token}\`. VD: \`${PREFIX}xoa 2\`, \`${PREFIX}xoa 1-5\`, \`${PREFIX}xoa 1, 4, 7-9\`.`);
          return;
        }
      }

      if (!viTriCanXoa.size) {
        await message.reply(`⚠️ Không có số nào khớp hàng đợi hiện tại (1–${maxIdx}).`);
        return;
      }

      const danhSachDaXoa = [];
      for (const idx of Array.from(viTriCanXoa).sort((a, b) => b - a)) {
        const [item] = state.queue.splice(idx, 1);
        if (item) danhSachDaXoa.push({ stt: idx + 1, title: item.title });
      }
      danhSachDaXoa.reverse();

      if (danhSachDaXoa.length === 1) {
        await message.reply(`🗑️ Đã xóa #${danhSachDaXoa[0].stt}: **${danhSachDaXoa[0].title}**.`);
      } else {
        const moTa = danhSachDaXoa
          .slice(0, 10)
          .map((d) => `#${d.stt} (${d.title})`)
          .join(', ');
        const duThem = danhSachDaXoa.length > 10 ? ` +${danhSachDaXoa.length - 10} bài` : '';
        await message.reply(`🗑️ Đã xóa **${danhSachDaXoa.length} bài**: ${moTa}${duThem}.`);
      }
      return;
    }

    if (cmd === 'dung') {
      if (!state.current) {
        await message.reply('⚠️ Không có bài nào đang phát.');
        return;
      }
      if (state.paused) {
        await message.reply('⏸️ Bài đang tạm dừng rồi.');
        return;
      }
      if (state.player.pause(true)) {
        state.paused = true;
        state.pauseStartedAtMs = Date.now();
        if (state.pnntgCutoffTimer) {
          clearTimeout(state.pnntgCutoffTimer);
          state.pnntgCutoffTimer = null;
        }
        await message.reply(`⏸️ Đã tạm dừng **${state.current.title}** tại **${dinhDangThoiGian(layGiayDaPhat(state))}**. Gõ \`${PREFIX}tt\` để tiếp tục.`);
      } else {
        await message.reply('❌ Không thể tạm dừng lúc này.');
      }
      return;
    }

    if (cmd === 'tt') {
      if (!state.current || !state.paused) return;
      if (state.player.unpause()) {
        if (state.pauseStartedAtMs) {
          const pausedDur = Date.now() - state.pauseStartedAtMs;
          state.pausedAccumMs += pausedDur;
          if (state.pnntgEndAtMs) {
            state.pnntgEndAtMs += pausedDur;
            const conLaiMs = Math.max(0, state.pnntgEndAtMs + 10 * 1000 - Date.now());
            state.pnntgCutoffTimer = setTimeout(() => {
              huyCheDoPnntg(state);
              donDepTienTrinhPhat(state);
              state.paused = false;
              guiThongBaoKenh(state, '⏱️ Đã hết thời gian phát ngẫu nhiên (+10s), quay về hàng đợi.');
              state.player.stop(true);
            }, conLaiMs);
          }
          state.pauseStartedAtMs = 0;
        }
        state.paused = false;
        await message.reply(`▶️ Tiếp tục **${state.current.title}** tại **${dinhDangThoiGian(layGiayDaPhat(state))}**.`);
      }
      return;
    }

    if (cmd === 'pnntg') {
      if (!argStr) {
        await message.reply(`⚠️ Nhập số phút (tối đa **30 phút**), vd: \`${PREFIX}pnntg 10\` hoặc \`${PREFIX}pnntg 30\`.`);
        return;
      }

      const soPhut = parseInt(argStr, 10);
      if (isNaN(soPhut) || soPhut < 1 || soPhut > 30) {
        await message.reply(`⚠️ Số phút phải từ **1** đến **30** phút.`);
        return;
      }

      const memberVoice = message.member?.voice?.channel;
      if (!memberVoice && !state.voiceChannelId && !VOICE_CHANNEL_ID) {
        await message.reply('⚠️ Hãy vào kênh thoại trước.');
        return;
      }

      await ketNoiVoice247(message.guild, memberVoice?.id || state.voiceChannelId);

      const tuKhoa = NHAC_TRE_QUERIES[Math.floor(Math.random() * NHAC_TRE_QUERIES.length)];
      const tinCho = await message.reply(`🎲 Bắt đầu phát ngẫu nhiên trong **${soPhut} phút** (+10s dư tối đa)...`);

      try {
        const danhSach = await layThongTinTuYouTube(`ytsearch8:${tuKhoa}`, true);
        const baiChon = danhSach[Math.floor(Math.random() * danhSach.length)];

        huyCheDoPnntg(state);

        if (state.current && !state.current.isPnntg) {
          state.queue.unshift(state.current);
        }

        const thoiGianMs = soPhut * 60 * 1000;
        state.pnntgEndAtMs = Date.now() + thoiGianMs;
        state.pnntgRequesterId = message.author.id;
        state.pnntgRequesterName = message.member?.displayName || message.author.username;

        state.pnntgCutoffTimer = setTimeout(() => {
          huyCheDoPnntg(state);
          donDepTienTrinhPhat(state);
          state.paused = false;
          guiThongBaoKenh(state, `⏱️ Đã đủ **${soPhut} phút** (+10s), ngắt và quay về hàng đợi.`);
          state.player.stop(true);
        }, thoiGianMs + 10 * 1000);

        state.queue.unshift({
          title: baiChon.title,
          url: baiChon.url,
          duration: baiChon.duration,
          requesterId: message.author.id,
          requesterName: state.pnntgRequesterName,
          isPnntg: true,
        });

        await phatBaiTiepTheo(message.guild.id);
        await tinCho.edit(
          `🔥 Đang phát ngẫu nhiên (**${soPhut}p**): **${baiChon.title}**`
        );
      } catch (err) {
        huyCheDoPnntg(state);
        await tinCho.edit(`❌ ${err.message}`);
      }
      return;
    }

    if (cmd === 'phatngaunhien' || cmd === 'pnn') {
      if (state.queue.length >= MAX_QUEUE_SIZE) {
        await message.reply(`⚠️ Hàng đợi đã đầy (**${MAX_QUEUE_SIZE}/${MAX_QUEUE_SIZE}**).`);
        return;
      }

      const memberVoice = message.member?.voice?.channel;
      if (!memberVoice && !state.voiceChannelId && !VOICE_CHANNEL_ID) {
        await message.reply('⚠️ Hãy vào kênh thoại trước.');
        return;
      }

      await ketNoiVoice247(message.guild, memberVoice?.id || state.voiceChannelId);

      const tuKhoa = NHAC_TRE_QUERIES[Math.floor(Math.random() * NHAC_TRE_QUERIES.length)];
      const tinCho = await message.reply(`🎲 Đang chọn nhạc trẻ (*${tuKhoa}*)...`);

      try {
        const danhSach = await layThongTinTuYouTube(`ytsearch8:${tuKhoa}`, true);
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

        await tinCho.edit(`🔥 Đã thêm: **${baiChon.title}** (${state.queue.length}/${MAX_QUEUE_SIZE})`);
      } catch (err) {
        await tinCho.edit(`❌ ${err.message}`);
      }
      return;
    }

    if (cmd === 'trogiup' || cmd === 'tg') {
      const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle('DANH SÁCH LỆNH')
        .setDescription(`Tiền tố: \`${PREFIX}\``)
        .addFields(
          { name: `${PREFIX}p <tên / link / playlist>`, value: 'Phát hoặc thêm nhạc vào hàng đợi.' },
          { name: `${PREFIX}phatngaunhien / ${PREFIX}pnn`, value: 'Thêm ngẫu nhiên nhạc trẻ.' },
          { name: `${PREFIX}pnntg <số phút>`, value: 'Phát ngẫu nhiên liên tục trong số phút yêu cầu (tối đa 30p, dư +10s rồi về list).' },
          { name: `${PREFIX}bq`, value: 'Bỏ qua bài hiện tại (chỉ người đặt).' },
          { name: `${PREFIX}dung / ${PREFIX}tt`, value: 'Tạm dừng / tiếp tục phát.' },
          { name: `${PREFIX}bang / ${PREFIX}bdk`, value: 'Mở bảng điều khiển.' }
        )
        .setFooter({ text: 'Bảo trì: 03:00 - 03:30 UTC+7' });

      await message.reply({ embeds: [embed] });
      return;
    }

    if (cmd === 'bang' || cmd === 'bdk') {
      await message.reply({
        content: taoNoiDungDashboard(state),
        components: [taoNutDashboard('refresh_dashboard', '🔄 Làm mới')],
      });
    }
  } catch (err) {
    console.error('[Lỗi xử lý tin nhắn]', err);
    ghiLoiGanDay('MessageCreate', err.message || String(err));
    await message.reply('❌ Lỗi hệ thống khi xử lý lệnh.').catch(() => {});
  }
});

// ==================== BẢO TRÌ ĐỊNH KỲ (03:00 - 03:30 UTC+7) ====================
async function kiemTraBaoTriDinhKy() {
  try {
    const dangBaoTri = dangTrongKhungBaoTriUtc7();
    if (dangBaoTri && !baoTriTuDongDangBat) {
      baoTriTuDongDangBat = true;
      await ngatToanBoVoice();
      client.user?.setPresence({ status: 'idle' });
      for (const [, state] of guildStates) {
        await guiThongBaoKenh(state, '🛠️ Bot đang bảo trì.');
      }
    } else if (!dangBaoTri && baoTriTuDongDangBat) {
      baoTriTuDongDangBat = false;
      if (!botDangTat) {
        client.user?.setPresence({ status: 'online' });
        for (const [, guild] of client.guilds.cache) {
          if (VOICE_CHANNEL_ID) await ketNoiVoice247(guild, VOICE_CHANNEL_ID);
        }
        for (const [, state] of guildStates) {
          await guiThongBaoKenh(state, '✅ Bot đã bảo trì xong.');
        }
      }
    }
  } catch (err) {
    console.error('[Lỗi bảo trì định kỳ]', err.message);
  }
}

setInterval(() => {
  kiemTraBaoTriDinhKy().catch(() => {});
}, 30 * 1000);

client.login(TOKEN).catch((err) => {
  console.error('[Lỗi đăng nhập Discord]', err.message);
  process.exit(1);
});