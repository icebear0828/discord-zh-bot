import type { SlashCommandSubcommandsOnlyBuilder } from 'discord.js';
import { applyZh } from '../../../ui/localization.js';

const PACK_BIND_SCOPE_CHOICES: ReadonlyArray<{ name: string; value: 'guild' | 'channel' }> = [
  { name: '🌐 全服默认', value: 'guild' },
  { name: '🧪 仅本频道', value: 'channel' },
];

const PACK_IMPORT_ACTIVATE_CHOICES: ReadonlyArray<{
  name: string;
  value: 'none' | 'channel' | 'guild';
}> = [
  { name: '📥 仅入库', value: 'none' },
  { name: '🧪 本频道', value: 'channel' },
  { name: '🌐 设全服', value: 'guild' },
];

export function attachAiSlashPart2(
  builder: SlashCommandSubcommandsOnlyBuilder,
): SlashCommandSubcommandsOnlyBuilder {
  return builder
    .addSubcommandGroup((group) =>
      applyZh(
        group
          .setName('preset')
          .setDescription('预设与版本')
          .addSubcommand((sub) =>
            applyZh(sub.setName('list').setDescription('预设列表'), '查看', '预设列表'),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('use')
                .setDescription('切换预设')
                .addStringOption((opt) =>
                  applyZh(
                    opt
                      .setName('id')
                      .setDescription('预设ID')
                      .setMinLength(1)
                      .setMaxLength(64)
                      .setRequired(true),
                    '编号',
                    '预设ID',
                  ),
                )
                .addStringOption((opt) =>
                  applyZh(
                    opt.setName('scope').setDescription('范围').addChoices(...PACK_BIND_SCOPE_CHOICES),
                    '范围',
                    '范围',
                  ),
                ),
              '切换',
              '切换预设',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('import')
                .setDescription('导入预设')
                .addAttachmentOption((opt) =>
                  applyZh(opt.setName('file').setDescription('JSON文件').setRequired(true), '文件', 'JSON文件'),
                )
                .addStringOption((opt) =>
                  applyZh(opt.setName('id').setDescription('指定ID').setMaxLength(64), '编号', '指定ID'),
                )
                .addStringOption((opt) =>
                  applyZh(
                    opt.setName('activate').setDescription('生效方式').addChoices(...PACK_IMPORT_ACTIVATE_CHOICES),
                    '生效',
                    '生效方式',
                  ),
                ),
              '导入',
              '导入预设',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('export')
                .setDescription('导出预设')
                .addStringOption((opt) =>
                  applyZh(opt.setName('id').setDescription('预设ID').setMaxLength(64), '编号', '预设ID'),
                ),
              '导出',
              '导出预设',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('history')
                .setDescription('版本历史')
                .addStringOption((opt) =>
                  applyZh(opt.setName('id').setDescription('预设ID').setMaxLength(64), '编号', '预设ID'),
                ),
              '历史',
              '版本历史',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('diff')
                .setDescription('版本对比')
                .addStringOption((opt) =>
                  applyZh(
                    opt
                      .setName('id')
                      .setDescription('预设ID')
                      .setMinLength(1)
                      .setMaxLength(64)
                      .setRequired(true),
                    '编号',
                    '预设ID',
                  ),
                )
                .addStringOption((opt) =>
                  applyZh(
                    opt.setName('against').setDescription('基线ID/#序号/版本/哈希').setMaxLength(100),
                    '基线',
                    '基线ID/#序号/版本/哈希',
                  ),
                ),
              '对比',
              '版本对比',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('rollback')
                .setDescription('回滚预设')
                .addStringOption((opt) =>
                  applyZh(
                    opt
                      .setName('id')
                      .setDescription('预设ID')
                      .setMinLength(1)
                      .setMaxLength(64)
                      .setRequired(true),
                    '编号',
                    '预设ID',
                  ),
                )
                .addStringOption((opt) =>
                  applyZh(
                    opt.setName('target').setDescription('#序号/版本/哈希/文件名').setMaxLength(100),
                    '目标',
                    '#序号/版本/哈希/文件名',
                  ),
                ),
              '回滚',
              '回滚预设',
            ),
          ),
        '预设',
        '预设与版本',
      ),
    )
    .addSubcommandGroup((group) =>
      applyZh(
        group
          .setName('card')
          .setDescription('角色卡与版本')
          .addSubcommand((sub) =>
            applyZh(sub.setName('list').setDescription('角色卡列表'), '查看', '角色卡列表'),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('use')
                .setDescription('切换角色卡')
                .addStringOption((opt) =>
                  applyZh(
                    opt
                      .setName('id')
                      .setDescription('角色卡ID')
                      .setMinLength(1)
                      .setMaxLength(64)
                      .setRequired(true),
                    '编号',
                    '角色卡ID',
                  ),
                )
                .addStringOption((opt) =>
                  applyZh(
                    opt.setName('scope').setDescription('范围').addChoices(...PACK_BIND_SCOPE_CHOICES),
                    '范围',
                    '范围',
                  ),
                ),
              '切换',
              '切换角色卡',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('import')
                .setDescription('导入角色卡')
                .addAttachmentOption((opt) =>
                  applyZh(opt.setName('file').setDescription('JSON文件').setRequired(true), '文件', 'JSON文件'),
                )
                .addStringOption((opt) =>
                  applyZh(opt.setName('id').setDescription('指定ID').setMaxLength(64), '编号', '指定ID'),
                )
                .addStringOption((opt) =>
                  applyZh(
                    opt.setName('activate').setDescription('生效方式').addChoices(...PACK_IMPORT_ACTIVATE_CHOICES),
                    '生效',
                    '生效方式',
                  ),
                ),
              '导入',
              '导入角色卡',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('export')
                .setDescription('导出角色卡')
                .addStringOption((opt) =>
                  applyZh(opt.setName('id').setDescription('角色卡ID').setMaxLength(64), '编号', '角色卡ID'),
                ),
              '导出',
              '导出角色卡',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('history')
                .setDescription('版本历史')
                .addStringOption((opt) =>
                  applyZh(opt.setName('id').setDescription('角色卡ID').setMaxLength(64), '编号', '角色卡ID'),
                ),
              '历史',
              '版本历史',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('diff')
                .setDescription('版本对比')
                .addStringOption((opt) =>
                  applyZh(
                    opt
                      .setName('id')
                      .setDescription('角色卡ID')
                      .setMinLength(1)
                      .setMaxLength(64)
                      .setRequired(true),
                    '编号',
                    '角色卡ID',
                  ),
                )
                .addStringOption((opt) =>
                  applyZh(
                    opt.setName('against').setDescription('基线ID/#序号/版本/哈希').setMaxLength(100),
                    '基线',
                    '基线ID/#序号/版本/哈希',
                  ),
                ),
              '对比',
              '版本对比',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('rollback')
                .setDescription('回滚角色卡')
                .addStringOption((opt) =>
                  applyZh(
                    opt
                      .setName('id')
                      .setDescription('角色卡ID')
                      .setMinLength(1)
                      .setMaxLength(64)
                      .setRequired(true),
                    '编号',
                    '角色卡ID',
                  ),
                )
                .addStringOption((opt) =>
                  applyZh(
                    opt.setName('target').setDescription('#序号/版本/哈希/文件名').setMaxLength(100),
                    '目标',
                    '#序号/版本/哈希/文件名',
                  ),
                ),
              '回滚',
              '回滚角色卡',
            ),
          ),
        '角色卡',
        '角色卡与版本',
      ),
    )
    .addSubcommandGroup((group) =>
      applyZh(
        group
          .setName('debug')
          .setDescription('频道覆盖与报文调试')
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('override')
                .setDescription('本频道覆盖')
                .addStringOption((opt) =>
                  applyZh(opt.setName('preset').setDescription('预设ID').setMaxLength(64), '预设', '预设ID'),
                )
                .addStringOption((opt) =>
                  applyZh(opt.setName('card').setDescription('角色卡ID').setMaxLength(64), '角色卡', '角色卡ID'),
                )
                .addStringOption((opt) =>
                  applyZh(opt.setName('model').setDescription('模型名').setMaxLength(100), '模型', '模型名'),
                )
                .addBooleanOption((opt) =>
                  applyZh(opt.setName('clear').setDescription('清除覆盖'), '清除', '清除覆盖'),
                ),
              '频道挂载',
              '本频道覆盖',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(
              sub
                .setName('dryrun')
                .setDescription('预览编译报文')
                .addStringOption((opt) =>
                  applyZh(
                    opt
                      .setName('text')
                      .setDescription('测试文本')
                      .setMinLength(1)
                      .setMaxLength(1000)
                      .setRequired(true),
                    '文本',
                    '测试文本',
                  ),
                ),
              '预览报文',
              '预览编译报文',
            ),
          )
          .addSubcommand((sub) =>
            applyZh(sub.setName('last').setDescription('上次报文与CoT'), '上次报文', '上次报文与CoT'),
          )
          .addSubcommand((sub) =>
            applyZh(sub.setName('reload').setDescription('重载磁盘库'), '重载磁盘', '重载磁盘库'),
          ),
        '调试',
        '频道覆盖与报文调试',
      ),
    );
}
