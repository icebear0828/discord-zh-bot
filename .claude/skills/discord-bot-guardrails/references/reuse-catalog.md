# Reuse Catalog & Anti-Hardcoding Reference

Always import existing constants, guards, helpers, formatters, and repositories from their canonical source instead of re-implementing or hardcoding values.

## 1. Economy & Game Constants (`src/config/economyConstants.ts`)

Single source of truth for economic caps, robbery formulas, cooldowns, and expiry durations. Import named constants directly.

| Domain | Exported Constants |
|---|---|
| Global cap | `MAX_COIN_AMOUNT` (`1_000_000_000`) |
| Pocket robbery | `ROB_TARGET_MIN_COINS`, `ROB_ATTACKER_MIN_ASSETS`, `ROB_STEAL_MIN_RATE`, `ROB_STEAL_MAX_RATE`, `ROB_FINE_RATE`, `ROB_TRAP_FINE_RATE`, `ROB_LOCKPICK_BONUS`, `ROB_LOCKPICK_CAP` |
| Bank vault robbery | `BANK_ROB_TARGET_MIN`, `BANK_ROB_ATTACKER_MIN_ASSETS`, `BANK_ROB_STEAL_MIN_RATE`, `BANK_ROB_STEAL_MAX_RATE`, `BANK_ROB_FINE_RATE`, `BANK_ROB_TRAP_FINE_RATE`, `BANK_ROB_LOCKPICK_BONUS`, `BANK_ROB_LOCKPICK_CAP` |
| Gambling & duels | `MAX_SOLO_GAMBLE_BET`, `BLACKJACK_TTL_MS`, `DUEL_TTL_MS`, `DUEL_BOUNTY_MIN_BET_RATIO`, `DUEL_BOUNTY_MIN_BET` |
| Pets & world boss | `PET_MAX_LEVEL`, `PET_WORK_COOLDOWN_MS`, `PET_WORK_LEVEL_BONUS_CAP`, `PET_BOSS_BONUS_CAP`, `PET_PVP_DAILY_XP_CAP`, `PET_PVP_COOLDOWN_MS`, `BOSS_LIGHT_ATTACK_COOLDOWN_MS`, `BOSS_HEAVY_ATTACK_COOLDOWN_MS` |
| Shop, predictions & monitoring | `SHOP_MYSTERY_BOX_MIN_PRICE`, `PREDICTION_MAX_BET`, `PREDICTION_LOCKED_EXPIRE_MS`, `MONITOR_RETENTION_MS` |

## 2. Shared Interaction & Menu Helpers (`src/interactions/menuHelpers.ts`)

All menu and component handlers (`menuHandler.ts`, `gamesMenu/*`, `configMenu/*`, `aiMenu/*`, `image/*`, `duelArena/*`, `rpg/*`, `sharedActions/*`, and domain handlers) must import from `menuHelpers.ts` rather than defining local duplicates. Always import directly from concrete submodules (`interactions/{aiMenu,configMenu,gamesMenu,image,duelArena}/*`, `ui/rpg/*`, `services/rpg/combat/*`, `services/ai/{packs,selfie}/*`, `events/timers/*`) rather than creating pass-through outer barrels.

| Category | Exported Symbols | Purpose |
|---|---|---|
| Types & feedback | `MenuSupportedInteraction`, `ActorSupportedInteraction`, `ADMIN_DENIED_FEEDBACK`, `SUPER_ADMIN_DENIED_FEEDBACK` | Shared interaction unions and standard permission-denied banners |
| Actor & auth | `isGuildSuperAdmin`, `getActor`, `resolveActor`, `isInteractionAdmin` | Resolve actor metadata (supports both slash and component interactions), Bot admin status, and Guild super-admin status (`resolveActor` fetches uncached members safely) |
| Error inspection | `extractDiscordErrorCode`, `isTokenOrMessageExpiredError` | Normalize Discord API error codes and detect `10008` / `50027` token/message expiry |
| Input parsers | `parsePositiveInt`, `parseNonNegativeInt`, `parseIntInRange`, `parseNumberInRange` | Strict numeric validation returning `number \| null` with `Number.isSafeInteger` / `Number.isFinite` checks |
| Modal & module guards | `prefilledField`, `readOptionalModalField`, `deferModalForWrite`, `updatePublicCardFromModal`, `checkModuleDisabled` | Build `TextInputBuilder` rows with `truncateText(label, 45)`, safely read optional modal fields, defer/respond to modal submits, and check `cfg.modules[key]` (defaulting label from `MODULE_LABEL_MAP`) |
| Response degradation | `respondFromModal`, `safeEditOrFollowUp` | Gracefully fall back to Ephemeral `reply`/`followUp` when original message or 15m webhook token expires |
| Channel messaging | `fetchSendableChannel`, `resolveGameChatChannelId`, `sendPublicBroadcast`, `sendToChannel`, `editChannelMessage` | Unified cache-then-fetch sendable channel resolution, `#游戏聊天` locking, and broadcasts with default `allowedMentions: { parse: [] }` |

## 3. Command Guards & Permissions (`src/commands/guards.ts`, `src/services/permissionService.ts`)

| Module | Exported Symbols | Purpose |
|---|---|---|
| `src/commands/guards.ts` | `checkMemberIsSuperAdmin`, `checkMemberIsBotAdmin`, `requireGuildMember`, `requireModuleEnabled`, `requireBotAdmin` | Standard slash-command guild check, module toggle gate (defaulting label from `MODULE_LABEL_MAP`), and Bot/Super admin gates (replies Ephemeral on denial) |
| `src/services/permissionService.ts` | `isBotAdmin`, `isMemberBotAdmin`, `isModuleEnabled` | Pure permission checks combining `Administrator`, `ManageGuild`, `adminRoleIds`, and `adminUserIds` (`isMemberBotAdmin` accepts any `GuildMember`-like object safely) |

## 4. Shared Formatters & UI Utilities

| Module | Exported Symbols | Purpose |
|---|---|---|
| `src/core/context.ts` | `AppContext`, `CommandDefinition` | Canonical application DI container and slash command contract (import directly from `core/context.js`, never `ui/embeds.js`) |
| `src/config/defaults.ts` | `MODULE_META`, `MODULE_LABEL_MAP`, `MODULE_SLASH_CHOICES` | Single source of truth for the 15 module labels, emojis, and slash command choices |
| `src/ui/soloFormatters.ts` | `EconomyDisplayConfig`, `truncateDescriptionLines`, `formatWorkResultEmbed`, `formatPocketRobError`, `formatBankRobError`, `formatPocketRobResultEmbed`, `formatBankRobResultEmbed`, `buildBlackjackPublicReportEmbed`, `formatSoloBetError`, `buildSlotsResultEmbed`, `buildSlotsHighlightEmbed`, `buildDiceResultEmbed`, `buildDiceHighlightEmbed`, `buildFortuneHighlightEmbed` | Unified rendering for solo economy/gambling commands and `/菜单` views so both paths share identical copy, dynamic currency, and 4096-safe line truncation |
| `src/ui/menuShared.ts` | `MENU_SELECT_PAGE_SIZE` (`20`), `paginateSlice`, `truncateText`, `makeButton`, `buttonRow`, `resolveColor`, `withFeedback`, `formatRatePercent`, `formatShopItemTag`, `formatInventoryTypeLabel`, `formatShopBuyError` | Pagination (20 items/page), safe label/description truncation, button row builders, and shop formatting |
| `src/ui/embeds.ts` | `COLORS`, `renderProgressBar`, `formatDurationZh`, `createInfoEmbed`, `createSuccessEmbed`, `createErrorEmbed` | Theme colors, Chinese duration formatting, and standard Embed constructors |
| `src/ui/localization.ts` | `applyZh` | Attach `zh-CN` and `zh-TW` name/description localizations to `SlashCommandBuilder` and options |
| `src/services/rolePanelService.ts` | `isValidDiscordEmoji`, `computeRoleDiff` | Validate custom (`<a?:name:id>`) and Unicode emojis before calling Discord API; compute single/multi role diffs |
| `src/utils/common.ts` | `isRecord`, `sleep`, `clampUnit`, `clampInt`, `pickFrom`, `escapeRegExp`, `formatDateKeyInTz`, `formatPreviousDateKeyInTz`, `formatMinuteTimestampInTz` | Shared type guards, math/random helpers, regex escaping, and timezone-aware date/minute formatters |
| `src/utils/httpGateway.ts` | `resolveGatewayEndpointUrl`, `isRetryableGatewayStatus`, `parseRetryAfterHeaderMs`, `runGatewayRetryLoop` | Shared HTTP gateway URL normalization and retry/backoff loop for LLM and Image clients |
| `src/utils/imageSniffer.ts` | `extractLowerUrlPathname`, `inferImageMimeFromMeta`, `detectImageMimeFromBuffer`, `parseImageDimensionsFromBuffer`, `buildDiscordWebpProxyUrl` | Shared image MIME/dimension sniffing and aspect-safe Discord CDN webp proxy URL builder |
| `src/interactions/sharedActions/*.ts` | `executeShopPurchaseAndDeliverRole`, `applyRolePanelDiff`, `closeTicketChannelWithSummary`, `finalizeAndAnnounceGiveaway`, `executeClaimWorldChest`, `executeAttackWorldBoss`, `executeJoinRoulette`, `executeRouletteTurnAction`, `executeGuessNumberBomb`, `createAndAnnounceOpenDuel`, `executeAdminGrantCoins`, `executeAdminGrantAllCoins`, `executeAdminRandomRedPacket` | Shared dual-track executors unifying Slash commands, public interaction cards, and `/菜单` views (`shopAndRoleActions`, `ticketAndGiveawayActions`, `gamesAndDuelActions`, `adminEconomyActions`) |
| `src/services/ai/selfie/selfieLexicon.ts` | `escapeRegexLiteral`, `splitPromptClauses`, `dedupePromptTags`, legwear/footwear/body-focus regexes, Style 08 prose constants | Single source of truth for OC selfie prompt tokenization, regex patterns, and R18 V5 Style 08 constants (import concrete selfie modules from `src/services/ai/selfie/*.js` and packs from `src/services/ai/packs/*.js`) |
| `src/services/image/naiStyleCatalog.ts` | `detectNaiSceneTraits`, `applyNaiStylePreset` | Shared scene/lighting trait detection and NAI style preset application |
| `src/services/ocPoseCatalog.ts` | `BUILTIN_OC_POSES`, `FALLBACK_OC_POSES`, `loadOcPosesFromDisk`, `OC_CAMERA_ANGLE_TAGS` | Hot-reloadable external OC pose catalog (`data/ai-packs/oc-poses.json`) with 12-pose SFW/mild fallback |

## 5. SQLite Repositories (`src/db/repositories/` & `src/db/schema.ts`)

Always access persistence through `ctx.repos.*` rather than writing ad-hoc SQL in commands or interaction handlers.

| Repo File | `ctx.repos` Key | Primary Tables | Schema Initializer |
|---|---|---|---|
| `guildConfigRepo.ts` | `guildConfig` | `guild_configs` | `src/db/schema.ts` |
| `profileRepo.ts` | `profile` | `member_profiles`, `level_role_rewards` | `src/db/schema.ts` |
| `shopRepo.ts` | `shop` | `shop_items`, `user_inventory` | `src/db/schema.ts` |
| `funRepo.ts` | `fun` | `fun_fortunes`, `fun_interactions` | `src/db/schema.ts` |
| `ticketRepo.ts` | `ticket` | `tickets` | `src/db/schema.ts` |
| `giveawayRepo.ts` | `giveaway` | `giveaways`, `giveaway_entries` | `src/db/schema.ts` |
| `inviteRepo.ts` | `invite` | `invite_records` | `src/db/schema.ts` |
| `rolePanelRepo.ts` | `rolePanel` | `role_panels`, `role_panel_options` | `src/db/schema.ts` |
| `redPacketRepo.ts` | `redPacket` | `red_packets`, `red_packet_claims` | `initRedPacketSchema` |
| `chaosRepo.ts` | `chaos` | `user_props`, `user_effects`, `bounties`, `roulette_games`, `number_bomb_games` | `initChaosSchema` |
| `worldEventRepo.ts` | `worldEvent` | `predictions`, `prediction_bets`, `world_events`, `world_event_participants` | `initWorldEventSchema` |
| `socialPetRepo.ts` | `socialPet` | `relationships`, `relationship_proposals`, `user_pets`, `pet_battles` | `initSocialPetSchema` |
| `aiMemoryRepo.ts` | `aiMemory` | `ai_memories`, `ai_channel_resets`, `ai_usage_logs` | `initAiSchema` |
| `imageRepo.ts` | `image` | `image_generations`, `image_user_prefs` | `initImageSchema` |
| `blackjackRepo.ts` | `blackjack` | `blackjack_games` | `initBlackjackSchema` |
| `duelRepo.ts` | `duel` | `duel_challenges`, `rps_duels`, `duel_roulettes`, `nickname_locks` | `initDuelSchema` |
| `monitorRepo.ts` | `monitor` | `interaction_logs` | `initMonitorSchema` |
| `creditLoanRepo.ts` | `creditLoan` | `credit_accounts`, `credit_logs`, `credit_reviews`, `loans`, `hustle_stats`, `gambling_stats` | `initCreditLoanSchema` |
| `rpgRepo.ts` | `rpg` | `rpg_characters`, `rpg_items`, `rpg_trials`, `rpg_duels`, `rpg_raids` | `initRpgSchema` |

## 6. Dynamic Config & Timezone Rules

- **Currency display:** Always read `const econ = ctx.repos.guildConfig.getOrCreate(guildId).economy;` and render `${econ.currencyEmoji}` and `${econ.currencyName}`. Never hardcode `星币` in commands, services, handlers, or UI builders (allowed only in `src/config/defaults.ts`, migrations, and test fixtures).
- **Timezone & date keys:** Always read `ctx.timezone` (or the service constructor's `timezone` option) and compute daily boundaries via `formatDateKeyInTz(nowMs, timezone)` / `formatPreviousDateKeyInTz(nowMs, timezone)` from `src/utils/common.ts` (or `getDateKey(nowMs, timezone)` from `src/services/economyService.ts`). Never hardcode `北京时间` or fixed `+8` offsets in business logic or user-facing UI strings.
