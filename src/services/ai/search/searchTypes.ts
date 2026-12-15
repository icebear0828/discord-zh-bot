import type { LlmChatRequest, LlmChatResponse } from '../../llmClient.js';

export type WebSearchTimeRange = 'day' | 'week' | 'month' | 'year';

export interface WebSearchRuntimeConfig {
  enabled: boolean;
  baseUrl: string;
  routerModel: string;
  timeoutMs: number;
  maxResults: number;
  maxFetchPages: number;
}

export interface WebSearchRecentTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface WebSearchTurnInput {
  rawUserText: string;
  recentContext?: ReadonlyArray<WebSearchRecentTurn>;
  timezone: string;
  nowMs?: number;
  voiceMode?: boolean;
  signal?: AbortSignal;
}

export interface WebSearchSourceRef {
  title: string;
  domain: string;
  url: string;
}

export interface WebSearchTurnResult {
  searched: boolean;
  usedDirectUrl: boolean;
  queries: string[];
  contextBlock: string | null;
  sources: WebSearchSourceRef[];
  routerModel?: string;
  latencyMs: number;
  cacheHit: boolean;
  skippedReason?: string;
}

export interface SearchLlmClientLike {
  isConfigured(): boolean;
  chat(request: LlmChatRequest): Promise<LlmChatResponse>;
}

export interface SearchQueryRequest {
  query: string;
  timeRange?: WebSearchTimeRange;
  language?: string;
  maxResults?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SearchResultItem {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  publishedDate?: string;
  engines?: string[];
  score?: number;
}

export interface SearchProvider {
  readonly name: string;
  search(request: SearchQueryRequest): Promise<SearchResultItem[]>;
}

export interface FetchedWebPage {
  url: string;
  finalUrl: string;
  domain: string;
  title: string;
  text: string;
  contentType: string;
  truncated: boolean;
}

export interface WebPageFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxChars?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
}

export type WebPageFetchResult =
  | {
      ok: true;
      page: FetchedWebPage;
    }
  | {
      ok: false;
      url: string;
      reason: string;
    };

export type SearchFastFilterReason =
  | 'empty'
  | 'voice_no_explicit_trigger'
  | 'banter_or_greeting'
  | 'selfie_request'
  | 'no_signal'
  | 'explicit_trigger'
  | 'direct_url'
  | 'factual_signal'
  | 'question_signal';

export interface SearchFastFilterResult {
  shouldRoute: boolean;
  explicitTrigger: boolean;
  directUrls: string[];
  reason: SearchFastFilterReason;
  heuristicQuery?: string;
}

export interface SearchRouterDecision {
  needSearch: boolean;
  queries: string[];
  fetchUrls: string[];
  timeRange?: WebSearchTimeRange;
  fallbackUsed?: boolean;
  routerModel?: string;
  rawReason?: string;
}
