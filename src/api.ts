import type { AccountMode, QuoteResult } from './types';

const API_BASE = import.meta.env.VITE_API_BASE ?? '';

export async function fetchQuote(query: string, market: AccountMode = 'domestic'): Promise<QuoteResult> {
  const params = new URLSearchParams({ query });
  if (market === 'overseas') params.set('market', 'overseas');
  const response = await fetch(`${API_BASE}/api/quote?${params}`);
  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload?.message || '시세를 불러오지 못했습니다.');
  }

  return payload as QuoteResult;
}

export type MarketIndexItem = QuoteResult;

export interface MarketIndexResult {
  kospi: MarketIndexItem;
  kosdaq: MarketIndexItem;
}

export interface OverseasIndexResult {
  nasdaq: MarketIndexItem;
  sp500: MarketIndexItem;
  usdKrw: MarketIndexItem;
}

export async function fetchMarketIndex(): Promise<MarketIndexResult> {
  const [kospi, kosdaq] = await Promise.all([
    fetchQuote('KOSPI'),
    fetchQuote('KOSDAQ'),
  ]);
  return { kospi, kosdaq };
}

export async function fetchOverseasIndex(): Promise<OverseasIndexResult> {
  const [nasdaq, sp500, usdKrw] = await Promise.all([
    fetchQuote('NASDAQ', 'overseas'),
    fetchQuote('SP500', 'overseas'),
    fetchQuote('USDKRW', 'overseas'),
  ]);
  return { nasdaq, sp500, usdKrw };
}

export interface DividendInfoResult {
  dps: number | null;
  paymentMonths: number[];
  source: string;
  recordDate?: string | null;
  payDate?: string | null;
}

// 배당정보는 로그인 직후 백그라운드에서 미리 조회하고, 배당 탭에서는 같은 세션 캐시를 사용한다.
const dividendInfoCache = new Map<string, DividendInfoResult>();
const dividendInfoPending = new Map<string, Promise<DividendInfoResult>>();

export function clearDividendInfoCache(): void {
  dividendInfoCache.clear();
  dividendInfoPending.clear();
}

export async function fetchDividendInfo(
  code: string,
  market: AccountMode
): Promise<DividendInfoResult> {
  const key = `${market}:${code}`;
  const cached = dividendInfoCache.get(key);
  if (cached) return cached;

  const pending = dividendInfoPending.get(key);
  if (pending) return pending;

  const request = (async () => {
    try {
      const params = new URLSearchParams({ code, market });
      const res = await fetch(`${API_BASE}/api/dividend-info?${params}`);
      if (!res.ok) return { dps: null, paymentMonths: [], source: 'error' };
      return res.json() as Promise<DividendInfoResult>;
    } catch {
      return { dps: null, paymentMonths: [], source: 'error' };
    }
  })();

  dividendInfoPending.set(key, request);
  try {
    const result = await request;
    // Do not keep transient upstream failures in the session cache. A later
    // profile calculation can retry instead of reusing a stale 'none' result.
    if (result.dps != null && result.dps > 0) dividendInfoCache.set(key, result);
    return result;
  } finally {
    dividendInfoPending.delete(key);
  }
}

export async function logClientError(payload: unknown): Promise<void> {
  try {
    await fetch(`${API_BASE}/api/client-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    // Logging must never block the app.
  }
}

export interface GoogleSheetPortfolio {
  sheet: string;
  holdings: Array<{ code: string | null; name: string; shares: number; averagePrice: number }>;
  cashBalance: number;
  totalContribution: number;
  updatedAt: string;
}

export interface GoogleSheetTab {
  name: string;
  sheetId: number;
}

export async function listGoogleSheetTabs(spreadsheetId: string): Promise<GoogleSheetTab[]> {
  const params = new URLSearchParams({ action: 'list', spreadsheetId });
  const response = await fetch(`${API_BASE}/api/google-sheets-sync?${params}`, { cache: 'no-store' });
  const body = await response.text();
  let payload: { message?: string; tabs?: GoogleSheetTab[] } = {};
  try {
    payload = JSON.parse(body) as { message?: string; tabs?: GoogleSheetTab[] };
  } catch {
    const detail = body.replace(/<[^>]*>/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 220);
    throw new Error(`서버가 JSON이 아닌 응답을 보냈습니다. (${response.status}) ${detail || response.statusText}`);
  }
  if (!response.ok) throw new Error(payload.message || `스프레드시트 시트 목록 조회 실패 (${response.status})`);
  return payload.tabs ?? [];
}

export async function fetchGoogleSheetPortfolio(
  spreadsheetId: string,
  sheet: string
): Promise<GoogleSheetPortfolio> {
  const params = new URLSearchParams({ spreadsheetId, sheet });
  const response = await fetch(`${API_BASE}/api/google-sheets-sync?${params}`, { cache: 'no-store' });
  const body = await response.text();
  let payload: (GoogleSheetPortfolio & { message?: string }) | { message?: string };
  try {
    payload = JSON.parse(body) as GoogleSheetPortfolio & { message?: string };
  } catch {
    const detail = body.replace(/<[^>]*>/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 220);
    throw new Error(`서버가 JSON이 아닌 응답을 보냈습니다. (${response.status}) ${detail || response.statusText}`);
  }
  if (!response.ok) throw new Error(payload.message || `구글 스프레드시트 동기화 실패 (${response.status})`);
  return payload as GoogleSheetPortfolio;
}
