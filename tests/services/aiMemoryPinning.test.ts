import { describe, expect, it } from 'vitest';
import { DEFAULT_AI_CONFIG } from '../../src/config/defaults.js';
import { formatMemoryListDescription } from '../../src/commands/ai/subcommands/aiMemoryAndResetExec.js';
import { createDatabase } from '../../src/db/database.js';
import {
  AiMemoryRepo,
  DEFAULT_MAX_MEMORIES_PER_SCOPE,
  DEFAULT_MAX_PINNED_MEMORIES_PER_SCOPE,
  PINNED_MEMORY_CATEGORIES,
  isPinnedMemoryCategory,
  type AiMemoryRecord,
} from '../../src/db/repositories/aiMemoryRepo.js';
import {
  createBuiltinDefaultCard,
  createBuiltinDefaultPreset,
} from '../../src/services/ai/packs/packTypesAndBuiltins.js';
import { compileBreaklimitMessages } from '../../src/services/aiCompiler.js';

function makeMemoryRecord(partial: Partial<AiMemoryRecord> & Pick<AiMemoryRecord, 'id' | 'category' | 'content'>): AiMemoryRecord {
  return {
    guildId: 'g1',
    scopeType: 'user',
    scopeId: 'u1',
    createdBy: 'ai',
    createdAt: 1_700_000_000_000,
    ...partial,
  };
}

describe('AI memory pinning & pool isolation', () => {
  it('exports pinned constants, defaults (50 regular / 10 pinned), and case-insensitive category guard', () => {
    expect(PINNED_MEMORY_CATEGORIES).toEqual(['address', 'boundary']);
    expect(DEFAULT_MAX_PINNED_MEMORIES_PER_SCOPE).toBe(10);
    expect(DEFAULT_MAX_MEMORIES_PER_SCOPE).toBe(50);
    expect(DEFAULT_AI_CONFIG.maxMemoriesPerScope).toBe(50);

    expect(isPinnedMemoryCategory('address')).toBe(true);
    expect(isPinnedMemoryCategory('ADDRESS')).toBe(true);
    expect(isPinnedMemoryCategory('  Boundary  ')).toBe(true);
    expect(isPinnedMemoryCategory('boundary')).toBe(true);
    expect(isPinnedMemoryCategory('preference')).toBe(false);
    expect(isPinnedMemoryCategory('fact')).toBe(false);
    expect(isPinnedMemoryCategory('general')).toBe(false);
    expect(isPinnedMemoryCategory('')).toBe(false);
  });

  it('protects pinned address/boundary memories from eviction across >50 regular inserts and vice versa', () => {
    const db = createDatabase(':memory:');
    const repo = new AiMemoryRepo(db);

    const pinnedAddr = repo.addMemory({
      guildId: 'g1',
      scopeType: 'user',
      scopeId: 'u1',
      category: '  Address ',
      content: '希望我常驻称呼他为主人',
      createdBy: 'ai',
      nowMs: 1_000,
    });
    const pinnedBoundary = repo.addMemory({
      guildId: 'g1',
      scopeType: 'user',
      scopeId: 'u1',
      category: 'BOUNDARY',
      content: '讨厌别人拿身高开玩笑',
      createdBy: 'ai',
      nowMs: 1_001,
    });

    expect(pinnedAddr.category).toBe('address');
    expect(pinnedBoundary.category).toBe('boundary');

    // Insert 65 regular memories using default cap (50)
    for (let i = 1; i <= 65; i += 1) {
      repo.addMemory({
        guildId: 'g1',
        scopeType: 'user',
        scopeId: 'u1',
        category: i % 2 === 0 ? 'preference' : 'fact',
        content: `常规记忆 #${i}`,
        createdBy: 'ai',
        nowMs: 2_000 + i,
      });
    }

    const listed = repo.listMemories('g1', 'user', 'u1', 60);
    expect(listed).toHaveLength(52);
    // Pinned rows come FIRST in listMemories (newest pinned first)
    expect(listed[0]?.id).toBe(pinnedBoundary.id);
    expect(listed[1]?.id).toBe(pinnedAddr.id);
    // Regular rows retain only the newest 50 (#16..#65)
    const regularContents = listed.slice(2).map((m) => m.content);
    expect(regularContents).toHaveLength(50);
    expect(regularContents[0]).toBe('常规记忆 #65');
    expect(regularContents[regularContents.length - 1]).toBe('常规记忆 #16');

    // Inserting >10 pinned memories evicts only oldest pinned memories, NEVER regular memories
    for (let i = 1; i <= 12; i += 1) {
      repo.addMemory({
        guildId: 'g1',
        scopeType: 'user',
        scopeId: 'u1',
        category: i % 2 === 0 ? 'boundary' : 'address',
        content: `置顶规则 #${i}`,
        createdBy: 'ai',
        nowMs: 3_000 + i,
      });
    }

    const afterPinnedOverflow = repo.listMemories('g1', 'user', 'u1', 60);
    const pinnedAfter = afterPinnedOverflow.filter((m) => isPinnedMemoryCategory(m.category));
    const regularAfter = afterPinnedOverflow.filter((m) => !isPinnedMemoryCategory(m.category));

    expect(pinnedAfter).toHaveLength(DEFAULT_MAX_PINNED_MEMORIES_PER_SCOPE);
    expect(pinnedAfter[0]?.content).toBe('置顶规则 #12');
    expect(pinnedAfter[pinnedAfter.length - 1]?.content).toBe('置顶规则 #3');
    expect(regularAfter).toHaveLength(DEFAULT_MAX_MEMORIES_PER_SCOPE);
    expect(regularAfter[0]?.content).toBe('常规记忆 #65');
    expect(regularAfter[regularAfter.length - 1]?.content).toBe('常规记忆 #16');

    db.close();
  });

  it('updates memory content/category via updateMemory, enforces cross-guild isolation and pool caps on flip', () => {
    const db = createDatabase(':memory:');
    const repo = new AiMemoryRepo(db);

    const addr = repo.addMemory({
      guildId: 'g1',
      scopeType: 'user',
      scopeId: 'u1',
      category: 'address',
      content: '希望我称呼他为主人',
      createdBy: 'ai',
      nowMs: 1_000,
    });

    // Wrong guild or missing id returns null
    expect(
      repo.updateMemory({
        guildId: 'g2',
        id: addr.id,
        content: '跨服篡改尝试',
      }),
    ).toBeNull();
    expect(
      repo.updateMemory({
        guildId: 'g1',
        id: 999_999,
        content: '不存在条目',
      }),
    ).toBeNull();

    // Empty content throws
    expect(() =>
      repo.updateMemory({
        guildId: 'g1',
        id: addr.id,
        content: '   ',
      }),
    ).toThrow();

    // Update content only preserves category & createdBy
    const updatedContent = repo.updateMemory({
      guildId: 'g1',
      id: addr.id,
      content: '希望我改口称呼他为陛下',
      nowMs: 2_000,
    });
    expect(updatedContent).not.toBeNull();
    expect(updatedContent?.id).toBe(addr.id);
    expect(updatedContent?.category).toBe('address');
    expect(updatedContent?.content).toBe('希望我改口称呼他为陛下');
    expect(updatedContent?.createdBy).toBe('ai');
    expect(updatedContent?.createdAt).toBe(2_000);

    // Update category + updatedBy normalizes pinned category to lowercase
    const regular = repo.addMemory({
      guildId: 'g1',
      scopeType: 'user',
      scopeId: 'u1',
      category: 'preference',
      content: '不能开某类玩笑',
      createdBy: 'ai',
      nowMs: 2_100,
    });

    // Fill pinned pool to 10 total (addr + 9 more)
    const extraPinnedIds: number[] = [];
    for (let i = 1; i <= 9; i += 1) {
      const rec = repo.addMemory({
        guildId: 'g1',
        scopeType: 'user',
        scopeId: 'u1',
        category: 'boundary',
        content: `雷点 #${i}`,
        createdBy: 'ai',
        nowMs: 2_200 + i,
      });
      extraPinnedIds.push(rec.id);
    }

    // Promote older regular row to pinned 'BOUNDARY': promoted row MUST survive, oldest pinned (addr) evicted
    const promoted = repo.updateMemory({
      guildId: 'g1',
      id: regular.id,
      category: 'BOUNDARY',
      content: '绝对不要提这个雷点',
      updatedBy: 'extractor',
      nowMs: 3_000,
    });
    expect(promoted).not.toBeNull();
    expect(promoted?.id).toBe(regular.id);
    expect(promoted?.category).toBe('boundary');
    expect(promoted?.createdBy).toBe('extractor');
    expect(promoted?.createdAt).toBe(3_000);

    const allNow = repo.listMemories('g1', 'user', 'u1', 60);
    const pinnedNow = allNow.filter((m) => isPinnedMemoryCategory(m.category));
    expect(pinnedNow).toHaveLength(DEFAULT_MAX_PINNED_MEMORIES_PER_SCOPE);
    expect(pinnedNow.some((m) => m.id === regular.id)).toBe(true);
    expect(pinnedNow.some((m) => m.id === addr.id)).toBe(false);
    expect(pinnedNow.some((m) => m.id === extraPinnedIds[0])).toBe(true);

    db.close();
  });

  it('always loads pinned memories in listMemoriesChronological even when regular count >= limit', () => {
    const db = createDatabase(':memory:');
    const repo = new AiMemoryRepo(db);

    const p1 = repo.addMemory({
      guildId: 'g1',
      scopeType: 'user',
      scopeId: 'u1',
      category: 'address',
      content: '称呼他为主人',
      createdBy: 'ai',
      nowMs: 1_000,
    });
    const p2 = repo.addMemory({
      guildId: 'g1',
      scopeType: 'user',
      scopeId: 'u1',
      category: 'boundary',
      content: '别叫他全名',
      createdBy: 'ai',
      nowMs: 1_001,
    });

    for (let i = 1; i <= 10; i += 1) {
      repo.addMemory({
        guildId: 'g1',
        scopeType: 'user',
        scopeId: 'u1',
        category: 'preference',
        content: `偏好 #${i}`,
        createdBy: 'ai',
        nowMs: 2_000 + i,
      });
    }

    // Request limit = 5 while 10 regular memories exist -> must return both pinned (ASC) + 5 newest regular (ASC)
    const chrono = repo.listMemoriesChronological('g1', 'user', 'u1', 5);
    expect(chrono.map((m) => m.content)).toEqual([
      p1.content,
      p2.content,
      '偏好 #6',
      '偏好 #7',
      '偏好 #8',
      '偏好 #9',
      '偏好 #10',
    ]);

    db.close();
  });

  it('compiles high-priority pinned section with override precedence and preserves memory rules & peer suppression', () => {
    const preset = createBuiltinDefaultPreset();
    const card = createBuiltinDefaultCard();

    const userMemories: AiMemoryRecord[] = [
      makeMemoryRecord({ id: 1, category: 'address', content: '希望我常驻称呼他为陛下' }),
      makeMemoryRecord({ id: 2, category: 'boundary', content: '讨厌敷衍敷衍的语气' }),
      makeMemoryRecord({ id: 3, category: 'preference', content: '喜欢喝冰美式' }),
      makeMemoryRecord({ id: 4, category: 'fact', content: '经常熬夜写代码' }),
    ];

    const compiled = compileBreaklimitMessages({
      preset,
      card,
      antiClichePromptEnabled: true,
      memoryEnabled: true,
      guildMemories: [],
      channelMemories: [],
      userMemories,
      currentUserName: '黑屌王',
      speakerDesc: '黑屌王（核心偏爱）',
      activeProfiles: [
        {
          userId: '100000000000000001',
          alias: '黑屌王',
          relation: 'vip',
          note: '默认称呼主人',
        },
      ],
      combinedHistory: [],
      finalUserMessageContent: '[2026-12-16 20:00] [黑屌王(核心偏爱)]: 在吗',
      scanCorpusLower: '在吗',
    });

    const systemText = compiled.messages
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join('\n');

    const pinnedHeader =
      '## 对「黑屌王」的长期置顶规则（最高优先级：专属称呼与核心雷点，严格遵守；若与人物档案默认称呼冲突，以此处最新置顶称呼为准）';
    const regularHeader = '## 关于「黑屌王」的记忆（自然融入，别背列表）';

    expect(systemText).toContain(pinnedHeader);
    expect(systemText).toContain(regularHeader);
    expect(systemText.indexOf(pinnedHeader)).toBeLessThan(systemText.indexOf(regularHeader));

    // Pinned memories belong only under pinned section, regular only under regular section
    const pinnedSectionStart = systemText.indexOf(pinnedHeader);
    const regularSectionStart = systemText.indexOf(regularHeader);
    const rulesSectionStart = systemText.indexOf('## 记忆规则');

    const pinnedSection = systemText.slice(pinnedSectionStart, regularSectionStart);
    const regularSection = systemText.slice(regularSectionStart, rulesSectionStart);

    expect(pinnedSection).toContain('- [address] 希望我常驻称呼他为陛下');
    expect(pinnedSection).toContain('- [boundary] 讨厌敷衍敷衍的语气');
    expect(pinnedSection).not.toContain('喜欢喝冰美式');

    expect(regularSection).toContain('- [preference] 喜欢喝冰美式');
    expect(regularSection).toContain('- [fact] 经常熬夜写代码');
    expect(regularSection).not.toContain('希望我常驻称呼他为陛下');

    // Memory rules preserve [MEMORY:preference: and mention address & boundary
    expect(systemText).toContain('## 记忆规则');
    expect(systemText).toContain('[MEMORY:preference:');
    expect(systemText).toContain('[MEMORY:address:');
    expect(systemText).toContain('[MEMORY:boundary:');

    // Peer-chat turns still suppress ## 记忆规则 while still showing pinned rules
    const peerCompiled = compileBreaklimitMessages({
      preset,
      card,
      antiClichePromptEnabled: true,
      memoryEnabled: true,
      guildMemories: [],
      channelMemories: [],
      userMemories: [userMemories[0]!],
      currentUserName: '黑屌王',
      speakerDesc: '黑屌王',
      activeProfiles: [],
      combinedHistory: [],
      finalUserMessageContent: '[星落]: 聊天测试',
      scanCorpusLower: '聊天测试',
      peerChatContext: {
        isPeerBotAuthor: true,
      },
    });
    const peerSys = peerCompiled.messages
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join('\n');

    expect(peerSys).toContain(pinnedHeader);
    expect(peerSys).not.toContain(regularHeader);
    expect(peerSys).not.toContain('## 记忆规则');
    expect(peerSys).not.toContain('[MEMORY:preference:');
    expect(peerSys).not.toContain('[MEMORY:address:');
  });

  it('renders 📌 badge for pinned categories in formatMemoryListDescription', () => {
    const items: AiMemoryRecord[] = [
      makeMemoryRecord({ id: 12, category: 'address', content: '称呼他为主人' }),
      makeMemoryRecord({ id: 11, category: 'boundary', content: '别提旧梗' }),
      makeMemoryRecord({ id: 10, category: 'preference', content: '爱喝冰美式' }),
      makeMemoryRecord({ id: 9, category: 'manual', content: '手动条目' }),
    ];

    const desc = formatMemoryListDescription(items, 4096);
    expect(desc).toContain('• `#12` 📌 **[address]** 称呼他为主人');
    expect(desc).toContain('• `#11` 📌 **[boundary]** 别提旧梗');
    expect(desc).toContain('• `#10` **[preference]** 爱喝冰美式');
    expect(desc).toContain('• `#9` **[manual]** 手动条目');
    expect(desc).not.toContain('`#10` 📌');
    expect(desc).not.toContain('`#9` 📌');
  });
});
