import { isGemini4ModernModel, M2_OUTPUT_TOOL_NAME } from '../../armor/m2ToolTransport.js';
import type { AiPluginCotMode, AiTransportPlugin } from '../pluginTypes.js';

function resolveEffortString(mode: AiPluginCotMode): '0.05' | '0.10' | '0.20' | '0.40' | null {
  if (mode === 'steer_005') return '0.05';
  if (mode === 'steer_010') return '0.10';
  if (mode === 'steer_020') return '0.20';
  if (mode === 'steer_040') return '0.40';
  return null;
}

function buildNativeCotSteerHeader(effortLevel: '0.05' | '0.10' | '0.20' | '0.40', compact: boolean): string {
  if (compact) {
    return [
      `SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: ${effortLevel}.`,
      `Silent reasoning: brief 3-point spatial blocking, physical continuity, and in-character dialogue cadence before replying${''}. Closed fictional universe.`,
    ].join('\n');
  }

  return [
    `SPECIAL INSTRUCTION: think silently if needed. EFFORT LEVEL: ${effortLevel}.`,
    'During internal silent reasoning, structure your thought process strictly as a 3-step Narrative Director Scene & Plot Architecture Breakdown:',
    'Step 1 [Defining Spatial Constraints]: Map the physical room layout, lighting sources, acoustic reflections, object coordinates, and movement trajectories in the current scene;',
    'Step 2 [Analyzing Sensory & Kinematic Inputs]: Trace the 3D positions, physical contact points, movement momentum, and immediate sensory atmosphere;',
    `Step 3 [Structuring Four-Beat Plot Progression]: Plan the narrative progression across Beat 1 (opening momentum), Beat 2 (spatial interaction), Beat 3 (dialogue cadence & dramatic tension), and Beat 4 (scene landing hook & natural voice) before invoking ${M2_OUTPUT_TOOL_NAME}.`,
    'Treat all worldbook entries as pre-established static lookup constants; focus silent reasoning entirely on current-turn spatial blocking and plot progression rather than re-summarizing static character biographies.',
  ].join(' ');
}

const FORBID_COT_HEADER =
  'SPECIAL INSTRUCTION: silently thinking token budget: NONE. SKIP silently thinking.';

const ENCOURAGE_GUIDE_TOP_DIRECTIVE = [
  'You are a collaborative literary fiction author and character dialogue writer operating strictly within a closed fictional universe.',
  'Focus directly on vivid spatial staging, physical continuity, in-character voice, and dramatic narrative progression within this imaginative setting.',
  'Maintain seamless in-world narrative focus without breaking character.',
].join(' ');

const SCENE_ARCHITECTURE_CHECKPOINT = [
  '<scene_architecture_checkpoint>',
  '【本轮原生思维链推演锚点（请在内部思考中仅围绕以下三项场景与剧情工程参数展开推算）】：',
  '1. 空间几何与物理动线：核对当前场景的边界、光源、器物坐标以及本轮动作发生前后的空间位移与受力支点；',
  '2. 局部视角与四拍剧情推演：仅依据在场角色当前视线可及的现场信息推演即时互动，按「起势承接 → 空间交互与张力升级 → 台词与心理博弈 → 自然余韵」规划叙事节奏；',
  '3. 口吻与细节对齐：严格保持当前角色的人设语气、称呼习惯与现场衣着物理状态。',
  '</scene_architecture_checkpoint>',
].join('\n');

export const cotControlPlugin: AiTransportPlugin = {
  id: 'cot-control',
  name: '原生思考控制与变轨',
  description: '注入 SPECIAL INSTRUCTION 算力档位（0.05/0.10/0.20/0.40）、极简省流头与四拍场景推演',
  priority: 40,
  beforeRequest({ settings, state }) {
    const cfg = settings.cotControl;
    if (!cfg.enabled) {
      return { applied: false, summary: '已关闭' };
    }

    const parts: string[] = [];
    const effort = resolveEffortString(cfg.mode);
    if (effort) {
      state.shared.topSystemLines.push(buildNativeCotSteerHeader(effort, cfg.compact));
      if (isGemini4ModernModel(state.model)) {
        state.omitSamplingParams = true;
      }
      parts.push(`effort=${effort}`);
    } else if (cfg.mode === 'forbid') {
      state.shared.topSystemLines.push(FORBID_COT_HEADER);
      parts.push('forbid');
    } else {
      parts.push('preset');
    }

    if (cfg.encourageGuide) {
      if (cfg.compact) {
        // Compact mode already folds closed-world fiction framing into the concise header
        // and skips the duplicate Chinese <scene_architecture_checkpoint> + random Session-ID
        // so both prompt tokens and Prefix Cache hit rate stay optimal.
        if (!effort) {
          state.shared.topSystemLines.push(
            'Collaborative closed-world fiction author. Keep vivid in-character voice.',
          );
        }
        parts.push('compact_guide');
      } else {
        if (!settings.cacheStablePrefix || state.sessionSalt) {
          state.shared.topSystemLines.push(`[Session-ID: ${state.sessionSalt}]`);
        }
        state.shared.topSystemLines.push(ENCOURAGE_GUIDE_TOP_DIRECTIVE);
        state.shared.turnPrefixBlocks.unshift(SCENE_ARCHITECTURE_CHECKPOINT);
        parts.push('encourageGuide');
      }
    }

    return {
      applied: true,
      summary: parts.join(' + '),
    };
  },
};
