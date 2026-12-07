export type ChatMusicIntent =
  | { action: 'play'; query: string }
  | { action: 'skip' }
  | { action: 'pause' }
  | { action: 'resume' }
  | { action: 'stop' }
  | { action: 'queue' };

const PLAY_DIRECT_BILI_RE =
  /^(?:请|麻烦|快|帮我|给我|能不能|可以)?(?:放|播|听|来)(?:一下|下|一?首|个?歌)?\s*[:：]?\s*(https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/[^\s]+|https?:\/\/(?:b23\.tv|bili2233\.cn)\/[0-9A-Za-z_-]+|BV[0-9A-Za-z]{10})\s*[吧呀呢嘛~！!。.?？]*$/i;

const PLAY_EXPLICIT_CMD_RE =
  /^(?:请|麻烦|快|帮我|给我|能不能|可以)?(?:点歌|放歌|播歌|播放)\s*[:：]?\s*(.+)$/i;

const PLAY_SONG_PHRASE_RE =
  /^(?:请|麻烦|快|帮我|给我|能不能|可以)?(?:放|来|点|播|唱)(?:一?首|一?曲|个?歌|首歌|歌|音乐|曲子|bgm)\s*[:：]?\s*(.+)$/i;

const SKIP_RE = /^(?:请|帮我|给我|快)?(?:切歌|切一首|换一首|换首歌|下一首|跳过这首|跳过当前歌曲)[吧呀呢嘛~！!。.?？]*$/;
const PAUSE_RE = /^(?:请|帮我|给我|先)?(?:暂停播放|暂停放歌|暂停音乐|暂停歌|把歌暂停)[吧呀呢嘛~！!。.?？]*$/;
const RESUME_RE = /^(?:请|帮我|给我)?(?:继续播放|继续放歌|继续音乐|恢复播放|恢复放歌)[吧呀呢嘛~！!。.?？]*$/;
const STOP_RE =
  /^(?:请|帮我|给我)?(?:停止播放|停止放歌|别放了|别放歌了|关掉音乐|关掉歌|退出语音|退语音|离开语音|下麦)[吧呀呢嘛~！!。.?？]*$/;
const QUEUE_RE =
  /^(?:看看|查一下|查看)?(?:歌单|播放列表|放歌队列|点歌队列|当前歌单)[吧呀呢嘛~！!。.?？]*$|^(?:现在|当前)(?:在)?放(?:的)?什么歌[呀呢嘛?？]*$/;

function cleanExtractedQuery(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // If the song name is explicitly wrapped in Chinese/English quotes or book-title marks, keep exact content
  const quoted = trimmed.match(/^[《「『"“](.+?)[》」』"”](?:给我听|听听|听一下|好不好|好吗|行吗|谢谢|[吧呀呢嘛~！!。.?？])*$/);
  if (quoted?.[1]?.trim()) {
    return quoted[1].trim();
  }

  let cleaned = trimmed
    .replace(/(?:给我听|听听|听一下|好不好|好吗|行不行|行吗|谢谢)?[吧呀呢嘛~！!。.?？]+$/g, '')
    .replace(/(?:给我听|听听|听一下|好不好|好吗|行不行|行吗|谢谢)$/g, '')
    .trim();

  // Strip surrounding book-title marks if remaining after particle cleanup
  const innerQuoted = cleaned.match(/^[《「『"“](.+)[》」』"”]$/);
  if (innerQuoted?.[1]?.trim()) {
    cleaned = innerQuoted[1].trim();
  }

  // Normalize conversational possessive "Taylor swift 的fearless" -> "Taylor swift fearless"
  // while keeping titles like "夜的第七章" intact (only triggers when preceded by whitespace).
  cleaned = cleaned.replace(/\s+的\s*/g, ' ').replace(/\s+/g, ' ').trim();

  return cleaned;
}

export function parseChatMusicIntent(rawText: string): ChatMusicIntent | null {
  const text = rawText.trim().replace(/\s+/g, ' ');
  if (!text || text.length > 240) {
    return null;
  }

  if (SKIP_RE.test(text)) return { action: 'skip' };
  if (PAUSE_RE.test(text)) return { action: 'pause' };
  if (RESUME_RE.test(text)) return { action: 'resume' };
  if (STOP_RE.test(text)) return { action: 'stop' };
  if (QUEUE_RE.test(text)) return { action: 'queue' };

  const directBili = text.match(PLAY_DIRECT_BILI_RE);
  if (directBili?.[1]) {
    return { action: 'play', query: directBili[1].trim() };
  }

  const explicitCmd = text.match(PLAY_EXPLICIT_CMD_RE);
  if (explicitCmd?.[1]) {
    const query = cleanExtractedQuery(explicitCmd[1]);
    if (query) return { action: 'play', query };
  }

  const songPhrase = text.match(PLAY_SONG_PHRASE_RE);
  if (songPhrase?.[1]) {
    const query = cleanExtractedQuery(songPhrase[1]);
    if (query) return { action: 'play', query };
  }

  return null;
}
