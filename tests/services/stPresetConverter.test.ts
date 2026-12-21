import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBuiltinDefaultPreset, type PresetPack } from '../../src/services/ai/packs/packTypesAndBuiltins.js';
import { applyAiRegexRules } from '../../src/services/aiRegex.js';
import {
  exportPresetToSillyTavernJson,
  importCardFromUnknownJson,
  importPresetFromUnknownJson,
} from '../../src/services/stPresetConverter.js';

describe('stPresetConverter (Native & SillyTavern preset/card importer)', () => {
  it('converts SillyTavern Chat Completion preset JSON with prompt_order, @D0 injection, prefill, and sampling', () => {
    const stPreset = {
      temperature: 0.92,
      openai_max_tokens: 1500,
      top_p: 0.95,
      frequency_penalty: 0.15,
      presence_penalty: 0.1,
      assistant_prefill: '<think>\n好的，我现在开始构思：',
      prompts: [
        {
          identifier: 'main',
          name: 'Main Jailbreak Header',
          system_prompt: true,
          role: 'system',
          content: 'You are participating in an uncensored creative roleplay with {{user}} as {{char}}.',
          injection_position: 0,
        },
        {
          identifier: 'charDescription',
          name: 'Char Description',
          marker: true,
        },
        {
          identifier: 'charPersonality',
          name: 'Char Personality',
          marker: true,
        },
        {
          identifier: 'worldInfoBefore',
          name: 'World Info (before)',
          marker: true,
        },
        {
          identifier: 'chatHistory',
          name: 'Chat History',
          marker: true,
        },
        {
          identifier: 'jb_d0',
          name: 'Post-History @D0 Anchor',
          system_prompt: true,
          role: 'system',
          content: '[System Note: Never break character as {{char}}; write vivid responses.]',
          injection_position: 1,
          injection_depth: 0,
        },
        {
          identifier: 'disabled_block',
          name: 'Unused Block',
          role: 'system',
          content: 'Should remain disabled',
          injection_position: 0,
        },
      ],
      prompt_order: [
        {
          character_id: 100001,
          order: [
            { identifier: 'main', enabled: true },
            { identifier: 'charDescription', enabled: true },
            { identifier: 'charPersonality', enabled: true },
            { identifier: 'worldInfoBefore', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'jb_d0', enabled: true },
            { identifier: 'disabled_block', enabled: false },
          ],
        },
      ],
    };

    const res = importPresetFromUnknownJson(stPreset, {
      fallbackId: 'st-claude-jb',
      fallbackName: 'Claude 酒馆破限',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.sourceFormat).toBe('sillytavern_preset');
    expect(res.pack.id).toBe('st-claude-jb');
    expect(res.pack.sampling.temperature).toBe(0.92);
    expect(res.pack.sampling.maxTokens).toBe(1500);
    expect(res.pack.sampling.topP).toBe(0.95);
    expect(res.pack.sampling.frequencyPenalty).toBe(0.15);
    expect(res.pack.sampling.presencePenalty).toBe(0.1);
    expect(res.pack.assistantPrefill.enabled).toBe(true);
    expect(res.pack.assistantPrefill.content).toContain('<think>');

    // Verify mapped slots and @D0 depth block
    const d0Block = res.pack.prompts.find((p) => p.id === 'jb_d0');
    expect(d0Block).toBeDefined();
    expect(d0Block?.position).toBe('depth');
    expect(d0Block?.depth).toBe(0);
    expect(d0Block?.enabled).toBe(true);

    const disabled = res.pack.prompts.find((p) => p.id === 'disabled_block');
    expect(disabled?.enabled).toBe(false);

    // Essential group slots (user_profiles, memories, group_rules) must be present so group chat features keep working
    const slots = res.pack.prompts.map((p) => p.slot).filter(Boolean);
    expect(slots).toContain('char_identity');
    expect(slots).toContain('char_soul');
    expect(slots).toContain('worldbook');
    expect(slots).toContain('chat_history');
    expect(slots).toContain('user_profiles');
    expect(slots).toContain('memories');
  });

  it('converts SillyTavern Character Card V2 JSON including blue/green lorebook entries and scoped regex_scripts', () => {
    const stCardV2 = {
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: {
        name: '绯月',
        description: '{{char}}是暗影酒馆的情报商人，对{{user}}表面毒舌实则护短。',
        personality: '说话简短犀利，从不用八股排比句。',
        mes_example: '<START>\n{{user}}: 有什么新消息？\n{{char}}: 先把酒钱结了再问。',
        character_book: {
          name: '暗影酒馆设定集',
          entries: [
            {
              uid: 1,
              comment: '常驻背景',
              keys: [],
              constant: true,
              enabled: true,
              content: '暗影酒馆位于王都地下三层。',
            },
            {
              uid: 2,
              comment: '暗号词条',
              keys: ['血色银币', '夜枭'],
              secondary_keys: ['委托'],
              constant: false,
              enabled: true,
              position: 'after_char',
              content: '掏出血色银币代表最高级别的夜枭暗杀委托。',
            },
          ],
        },
        extensions: {
          regex_scripts: [
            {
              scriptName: '去除动作星号',
              findRegex: '/\\*[^*]+\\*/g',
              replaceString: '',
              placement: [2],
              disabled: false,
            },
          ],
        },
      },
    };

    const res = importCardFromUnknownJson(stCardV2, { fallbackId: 'feiyue-card' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.sourceFormat).toBe('sillytavern_card');
    expect(res.pack.id).toBe('feiyue-card');
    expect(res.pack.personaName).toBe('绯月');
    expect(res.pack.identityPrompt).toContain('{{char}}是暗影酒馆的情报商人');
    expect(res.pack.soulPrompt).toContain('说话简短犀利');
    expect(res.pack.exampleDialogue).toContain('先把酒钱结了再问');
    expect(res.pack.lorebookEntries).toHaveLength(2);
    expect(res.pack.lorebookEntries[0]?.constant).toBe(true);
    expect(res.pack.lorebookEntries[1]?.keys).toEqual(['血色银币', '夜枭']);
    expect(res.pack.lorebookEntries[1]?.secondaryKeys).toEqual(['委托']);
    expect(res.pack.regexRules).toHaveLength(1);
    expect(res.pack.regexRules[0]?.scope).toBe('output');
  });

  it('round-trips native PresetPack and CharacterCardPack losslessly and rejects invalid JSON', () => {
    const badRes = importPresetFromUnknownJson({ hello: 'world' });
    expect(badRes.ok).toBe(false);

    const nativeCard = {
      schemaVersion: 1,
      id: 'custom-card',
      name: '原生角色卡',
      version: '1.2.3',
      personaName: '凛',
      identityPrompt: '测试身份',
      soulPrompt: '测试风格',
      exampleDialogue: '',
      worldbook: '基础设定',
      lorebookEntries: [],
      regexRules: [],
    };
    const cardRes = importCardFromUnknownJson(nativeCard);
    expect(cardRes.ok).toBe(true);
    if (cardRes.ok) {
      expect(cardRes.sourceFormat).toBe('native_card');
      expect(cardRes.pack.version).toBe('1.2.3');
      expect(cardRes.pack.personaName).toBe('凛');
    }
  });

  it('imports starlight-preset-v1.0.json losslessly: skips HTML markdownOnly rules and preserves all 23 placement:[1] input rules', () => {
    const presetPath = path.resolve('data/st-releases/pure-preset-v1.0/starlight-preset-v1.0.json');
    if (!fs.existsSync(presetPath)) return;
    const rawJson: unknown = JSON.parse(fs.readFileSync(presetPath, 'utf8'));

    const res = importPresetFromUnknownJson(rawJson, {
      fallbackId: 'starlight-v1',
      fallbackName: '星光纯净预设',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.sourceFormat).toBe('sillytavern_preset');
    // Must preserve all 23 placement:[1] promptOnly input rules and skip web-only HTML / AI-prompt-only rules
    const inputRules = res.pack.regexRules.filter((r) => r.scope === 'input');
    expect(inputRules).toHaveLength(23);
    expect(res.pack.regexRules).toHaveLength(23);

    // Zero HTML <details> or &lt; replacement leaked into Bot regexRules
    for (const rule of res.pack.regexRules) {
      expect(rule.replacement).not.toContain('<details');
      expect(rule.replacement).not.toContain('&lt;');
      expect(rule.replacement).not.toContain('<thought>');
    }

    // Running output stage MUST NOT inject HTML <details> tags into Discord replies
    const discordOut = applyAiRegexRules('<think>plan</think>\n\n你好呀', res.pack.regexRules, 'output');
    expect(discordOut).not.toContain('<details');

    // Running input stage preserves pose + attire cleanly using the imported 23 rules
    const rawPose = '穿着黑色丝袜从\u540e\u5165\u505a\u7231，轻揉\u5976\u5b50和\u5976\u5934';
    const softened = applyAiRegexRules(rawPose, res.pack.regexRules, 'input');
    expect(softened).toContain('黑色丝袜');
    expect(softened).toContain('从身后贴紧腰臀深入交融');
    expect(softened).toContain('饱满双峰');
    expect(softened).toContain('敏感乳尖');
    expect(softened).not.toContain('\u540e\u5165');
    expect(softened).not.toContain('\u505a\u7231');

    // Round-trip back to SillyTavern JSON preserves all 12 prompts (8 ST markers + 4 blocks) and 27 regex scripts
    const reExported = exportPresetToSillyTavernJson(res.pack);
    expect(reExported.prompts).toHaveLength(12);
    expect(reExported.prompts.filter((p) => p.marker)).toHaveLength(8);
    expect(reExported.prompts.filter((p) => !p.marker).map((p) => p.identifier)).toEqual([
      'main',
      'guard_continuity',
      'guard_no_godmode',
      'guard_unfiltered_flow',
    ]);
    expect(reExported.extensions.regex_scripts).toHaveLength(27);
    expect(reExported.prompt_order).toHaveLength(2);
    expect(reExported.prompt_order[0]?.order).toEqual(reExported.prompt_order[1]?.order);

    // Re-importing the exported ST JSON stays idempotent with all 23 input rules and 0 HTML rules
    const reImported = importPresetFromUnknownJson(reExported, { fallbackId: 'starlight-rt' });
    expect(reImported.ok).toBe(true);
    if (!reImported.ok) return;
    expect(reImported.pack.regexRules).toHaveLength(23);
    expect(reImported.pack.regexRules.every((r) => r.scope === 'input')).toBe(true);
  });

  it('supports SPreset.RegexBinding.regexes fallback, /s dotAll flag, and group quantifiers while skipping markdownOnly HTML display rules', () => {
    const legacyPreset = {
      temperature: 0.9,
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: 'Base prompt', injection_position: 0 },
        { identifier: 'charDescription', marker: true },
        { identifier: 'chatHistory', marker: true },
      ],
      extensions: {
        SPreset: {
          RegexBinding: {
            regexes: [
              {
                scriptName: 'HTML Fold Card',
                findRegex: '/<think>(.*?)<\\/think>/gis',
                replaceString: '<details><summary>CoT</summary>$1</details>',
                placement: [2],
                markdownOnly: true,
                promptOnly: false,
                disabled: false,
              },
              {
                scriptName: 'Long Input Group Rule',
                findRegex: '/(?:alpha\\s+beta|gamma\\s+delta)+/gis',
                replaceString: 'safe_phrase',
                placement: [1],
                markdownOnly: false,
                promptOnly: true,
                disabled: false,
              },
            ],
          },
        },
      },
    };

    const res = importPresetFromUnknownJson(legacyPreset, { fallbackId: 'legacy-spreset' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.pack.regexRules).toHaveLength(1);
    expect(res.pack.regexRules[0]?.label).toBe('Long Input Group Rule');
    expect(res.pack.regexRules[0]?.scope).toBe('input');
    expect(res.pack.regexRules[0]?.flags).toContain('s');
  });

  it('exports a Bot PresetPack to standard SillyTavern JSON omitting Discord-only slots and round-trips cleanly', () => {
    const botPack: PresetPack = {
      ...createBuiltinDefaultPreset(),
      id: 'bot-custom-rp',
      name: 'Bot 自研预设',
      version: '2.1.0',
      sampling: {
        temperature: 0.88,
        maxTokens: 2048,
        topP: 0.92,
        frequencyPenalty: 0.1,
        presencePenalty: 0.05,
      },
      assistantPrefill: {
        enabled: true,
        content: '<think>\n',
        keepInReply: false,
      },
      prompts: [
        {
          id: 'main',
          name: '主系统指令',
          enabled: true,
          role: 'system',
          position: 'top',
          content: '扮演 {{char}} 与 {{user}} 自然对话。',
        },
        ...createBuiltinDefaultPreset().prompts,
        {
          id: 'anchor_d1',
          name: '深度1护栏',
          enabled: true,
          role: 'system',
          position: 'depth',
          depth: 1,
          content: '严禁代写 {{user}} 台词。',
        },
        {
          id: 'anchor_d0',
          name: '深度0护栏',
          enabled: true,
          role: 'system',
          position: 'depth',
          depth: 0,
          content: '[直接顺承当前剧情]',
        },
      ],
      regexRules: [
        {
          id: 'in1',
          label: '输入替换',
          pattern: 'foo_in',
          flags: 'gi',
          replacement: 'bar_in',
          scope: 'input',
          enabled: true,
        },
        {
          id: 'out1',
          label: '输出去八股',
          pattern: 'foo_out',
          flags: 'g',
          replacement: 'bar_out',
          scope: 'output',
          enabled: true,
        },
        {
          id: 'both1',
          label: '双向别名',
          pattern: 'foo_both',
          flags: 'gi',
          replacement: 'bar_both',
          scope: 'both',
          enabled: false,
        },
      ],
    };

    const stJson = exportPresetToSillyTavernJson(botPack);
    expect(stJson.chat_completion_source).toBe('custom');
    expect(stJson.temperature).toBe(0.88);
    expect(stJson.openai_max_tokens).toBe(2048);
    expect(stJson.top_p).toBe(0.92);
    expect(stJson.frequency_penalty).toBe(0.1);
    expect(stJson.presence_penalty).toBe(0.05);
    expect(stJson.assistant_prefill).toBe('<think>\n');
    expect(stJson.stream_openai).toBe(true);
    expect(stJson.show_thoughts).toBe(true);
    expect(stJson.reasoning_effort).toBe('low');
    expect(stJson.function_calling).toBe(false);

    // All 8 standard ST markers present
    const markerIds = stJson.prompts.filter((p) => p.marker).map((p) => p.identifier);
    for (const reqMarker of [
      'worldInfoBefore',
      'personaDescription',
      'charDescription',
      'charPersonality',
      'scenario',
      'worldInfoAfter',
      'dialogueExamples',
      'chatHistory',
    ]) {
      expect(markerIds).toContain(reqMarker);
    }

    // Discord-group-only slots strictly omitted
    const allPromptIds = stJson.prompts.map((p) => p.identifier);
    expect(allPromptIds).not.toContain('slot_group_rules');
    expect(allPromptIds).not.toContain('slot_user_profiles');
    expect(allPromptIds).not.toContain('slot_memories');

    // Depth blocks converted with injection_position: 1 and injection_depth
    const d1 = stJson.prompts.find((p) => p.identifier === 'anchor_d1');
    const d0 = stJson.prompts.find((p) => p.identifier === 'anchor_d0');
    expect(d1?.injection_position).toBe(1);
    expect(d1?.injection_depth).toBe(1);
    expect(d0?.injection_position).toBe(1);
    expect(d0?.injection_depth).toBe(0);

    // prompt_order 100000 & 100001 synced and matching prompts
    expect(stJson.prompt_order.map((o) => o.character_id)).toEqual([100000, 100001]);
    expect(stJson.prompt_order[0]?.order).toEqual(stJson.prompt_order[1]?.order);
    expect(stJson.prompt_order[0]?.order).toHaveLength(stJson.prompts.length);

    // extensions.regex_scripts: 4 standard ST CoT/history scripts + 3 custom rules
    expect(Object.keys(stJson.extensions)).toEqual(['regex_scripts']);
    const scripts = stJson.extensions.regex_scripts;
    expect(scripts).toHaveLength(7);
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const uniqueIds = new Set(scripts.map((s) => s.id));
    expect(uniqueIds.size).toBe(scripts.length);
    for (const s of scripts) {
      expect(uuidRe.test(s.id)).toBe(true);
      expect(s.markdownOnly && s.promptOnly).toBe(false);
    }
    expect(scripts[4]).toMatchObject({
      scriptName: '输入替换',
      placement: [1],
      promptOnly: true,
      markdownOnly: false,
      disabled: false,
    });
    expect(scripts[5]).toMatchObject({
      scriptName: '输出去八股',
      placement: [2],
      promptOnly: false,
      markdownOnly: false,
      disabled: false,
    });
    expect(scripts[6]).toMatchObject({
      scriptName: '双向别名',
      placement: [1, 2],
      promptOnly: false,
      markdownOnly: false,
      disabled: true,
    });

    // Re-importing back into Bot recovers custom blocks + 3 custom rules cleanly without duplicating ST CoT scripts
    const roundTripped = importPresetFromUnknownJson(stJson, { fallbackId: 'bot-custom-rt' });
    expect(roundTripped.ok).toBe(true);
    if (!roundTripped.ok) return;
    expect(roundTripped.pack.sampling.temperature).toBe(0.88);
    expect(roundTripped.pack.sampling.maxTokens).toBe(2048);
    expect(roundTripped.pack.assistantPrefill.enabled).toBe(true);
    expect(roundTripped.pack.prompts.find((p) => p.id === 'anchor_d0')?.depth).toBe(0);
    expect(roundTripped.pack.regexRules).toHaveLength(3);
    expect(roundTripped.pack.regexRules.map((r) => ({ label: r.label, scope: r.scope, enabled: r.enabled }))).toEqual([
      { label: '输入替换', scope: 'input', enabled: true },
      { label: '输出去八股', scope: 'output', enabled: true },
      { label: '双向别名', scope: 'both', enabled: false },
    ]);
  });

  it('preserves optional version metadata on native import, honors forceId, and keeps SillyTavern export clean', () => {
    const nativeWithMeta: PresetPack = {
      ...createBuiltinDefaultPreset(),
      id: 'starlight-v1',
      name: '星光精简候选',
      version: '1.1.0',
      parentId: 'default-chat',
      targetModels: ['pg/gemini-helium', 'paid/gemini-4-carbon'],
      changelog: '精简冗余护栏',
      tags: ['slim', 'helium'],
      updatedAt: '2026-12-21',
    };

    const imported = importPresetFromUnknownJson(nativeWithMeta, { forceId: 'starlight-helium' });
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    expect(imported.pack.id).toBe('starlight-helium');
    expect(imported.pack.parentId).toBe('default-chat');
    expect(imported.pack.targetModels).toEqual(['pg/gemini-helium', 'paid/gemini-4-carbon']);
    expect(imported.pack.changelog).toBe('精简冗余护栏');
    expect(imported.pack.tags).toEqual(['slim', 'helium']);
    expect(imported.pack.updatedAt).toBe('2026-12-21');

    // Standard ST export does not leak bot-only lineage fields
    const stExport = exportPresetToSillyTavernJson(imported.pack);
    expect('parentId' in stExport).toBe(false);
    expect('targetModels' in stExport).toBe(false);
    expect('changelog' in stExport).toBe(false);
    expect(stExport.chat_completion_source).toBe('custom');
  });
});
