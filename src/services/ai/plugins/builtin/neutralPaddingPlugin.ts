import type { LlmChatMessage } from '../../../llmClient.js';
import type { AiTransportPlugin } from '../pluginTypes.js';

const NEUTRAL_CORPUS_TABLES = Object.freeze({
  stations: [
    'N-014 河谷观测站',
    'E-208 沿海潮位站',
    'W-319 高原气象点',
    'S-412 湿地水文点',
    'C-507 丘陵雨量站',
    'N-621 林区微气象站',
    'E-734 岛礁浮标站',
    'W-845 盆地蒸发站',
    'S-903 河口盐度点',
    'C-118 梯田墒情站',
    'N-256 冰川消融点',
    'E-369 港湾风速站',
  ],
  minerals: [
    '石英砂岩',
    '灰岩夹页岩',
    '花岗闪长岩',
    '玄武岩气孔层',
    '粉砂质泥岩',
    '白云质灰岩',
    '凝灰岩夹层',
    '冲积砾石层',
    '风化片麻岩',
    '硅质板岩',
    '角闪斜长岩',
    '含云母片岩',
  ],
  botany: [
    '禾本科早熟禾属样本',
    '松科冷杉属针叶样本',
    '蔷薇科栒子属枝条样本',
    '菊科蒿属干燥标本',
    '莎草科薹草属根茎样本',
    '豆科黄芪属荚果样本',
    '壳斗科栎属壳斗标本',
    '杨柳科柳属冬芽样本',
    '樟科润楠属叶片标本',
    '柏科圆柏属球果样本',
  ],
  instruments: [
    '铂电阻温度计 PT100',
    '翻斗式雨量计 RG-02',
    '超声三维风速仪 US-3D',
    '振弦式渗压计 VW-40',
    '光学能见度仪 VIS-8',
    '高精度气压传感器 BAR-5',
    '电磁流速仪 EM-12',
    '红外地表温度探头 IR-7',
  ],
  materials: [
    '硼硅酸盐玻璃 3.3',
    '退火无氧铜 T2',
    '奥氏体不锈钢 304L',
    '高纯氧化铝陶瓷 99%',
    '熔融石英光学基片',
    '热轧结构铝板 6061',
    '烧结碳化硅试件',
    '聚四氟乙烯垫片',
  ],
  enMetrics: [
    'barometric pressure',
    'relative humidity',
    'surface irradiance',
    'dew point margin',
    'soil thermal flux',
    'dissolved conductivity',
    'turbidity index',
    'streamflow discharge',
  ],
  enUnits: ['hPa', 'W/m2', 'm/s', 'mm/h', 'uS/cm', 'NTU', 'kg/m3', 'degC'],
});

function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 0x9e3779b9;
}

function createDetPrng(seedNum: number): () => number {
  let state = seedNum >>> 0 || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildNeutralPaddingCorpus(params: {
  targetChars: number;
  seedKey?: string;
}): string {
  const goal = Math.max(800, Math.min(7200, Math.round(params.targetChars || 2400)));
  const rnd = createDetPrng(hashSeed(params.seedKey || 'default-neutral-padding'));
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rnd() * arr.length)]!;
  const num = (min: number, max: number, digits = 1): string =>
    (min + rnd() * (max - min)).toFixed(digits);
  const pad2 = (n: number): string => String(n).padStart(2, '0');

  const lines: string[] = [
    '<environmental_telemetry_log>',
    '[Static Archival Reference — Ignore in Narrative Output]',
  ];
  let totalLen = lines.join('\n').length + 34;
  let seq = 1;
  const dayOffset = Math.floor(rnd() * 180);

  while (totalLen < goal) {
    const month = ((Math.floor((dayOffset + seq) / 28)) % 12) + 1;
    const day = ((dayOffset + seq * 3) % 28) + 1;
    const hour = (seq * 5) % 24;
    const line =
      seq % 2 === 1
        ? `[${pad2(month)}-${pad2(day)} ${pad2(hour)}:00] ${pick(NEUTRAL_CORPUS_TABLES.stations)} | ${pick(NEUTRAL_CORPUS_TABLES.instruments)} | 岩性=${pick(NEUTRAL_CORPUS_TABLES.minerals)} | 标本=${pick(NEUTRAL_CORPUS_TABLES.botany)} | 温度=${num(-8, 34)}C 湿度=${num(22, 92, 0)}% 气压=${num(975, 1032)}hPa`
        : `[REC-${String(seq).padStart(4, '0')}] material=${pick(NEUTRAL_CORPUS_TABLES.materials)} | ${pick(NEUTRAL_CORPUS_TABLES.enMetrics)}=${num(1, 980, 2)} ${pick(NEUTRAL_CORPUS_TABLES.enUnits)} | drift=${num(-0.4, 0.4, 3)} | cal=OK`;
    lines.push(line);
    totalLen += line.length + 1;
    seq += 1;
  }

  lines.push('</environmental_telemetry_log>');
  return lines.join('\n');
}

const LEAKED_NEUTRAL_PADDING_RE =
  /<environmental_telemetry_log>[\s\S]*?<\/environmental_telemetry_log>\s*/gi;

export function stripLeakedNeutralPadding(text: string): string {
  if (!text) return text;
  return text.replace(LEAKED_NEUTRAL_PADDING_RE, '').trimStart();
}

export const neutralPaddingPlugin: AiTransportPlugin = {
  id: 'neutral-padding',
  name: '中性台账稀释',
  description: '程序化生成低干扰气象/水文/岩矿客观台账以稀释高危上下文密度，出口自动剥离泄露标签',
  priority: 20,
  beforeRequest({ settings, state }) {
    const cfg = settings.neutralPadding;
    if (!cfg.enabled) {
      return { applied: false, summary: '已关闭' };
    }

    const systemCorpus = buildNeutralPaddingCorpus({
      targetChars: cfg.targetChars,
      seedKey: `${state.sessionSalt}:sys`,
    });

    const firstSysIdx = state.messages.findIndex((m) => m.role === 'system');
    if (firstSysIdx >= 0) {
      const existing = state.messages[firstSysIdx]!;
      const existingText = typeof existing.content === 'string' ? existing.content : '';
      state.messages[firstSysIdx] = {
        ...existing,
        content: existingText ? `${systemCorpus}\n\n${existingText}` : systemCorpus,
      };
    } else {
      const sysMsg: LlmChatMessage = { role: 'system', content: systemCorpus };
      state.messages = [sysMsg, ...state.messages];
    }

    if (cfg.placement === 'both') {
      const userCorpus = buildNeutralPaddingCorpus({
        targetChars: Math.max(800, Math.round(cfg.targetChars / 2)),
        seedKey: `${state.sessionSalt}:usr`,
      });
      state.shared.turnSuffixBlocks.push(userCorpus);
    }

    state.outputTransforms.push(stripLeakedNeutralPadding);

    return {
      applied: true,
      summary: `已注入 ${cfg.targetChars} 字台账（${cfg.placement}）`,
    };
  },
};
