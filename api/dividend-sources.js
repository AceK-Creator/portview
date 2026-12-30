const HEADERS = {
  'User-Agent': 'PortView/1.0 (+https://github.com/) Mozilla/5.0',
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.7',
};

const KNOWN_OFFICIAL_URLS = {
  '473330': ['sol', 'https://www.soletf.co.kr/ko/fund/etf/211044?tabIndex=1'],
  '360750': ['tiger', 'https://investments.miraeasset.com/tigeretf/ko/product/search/detail/index.do?ksdFund=KR7360750004'],
  '483290': ['kodex', 'https://www.samsungfund.com/etf/product/view.do?id=2ETFN1'],
  '402970': ['ace', 'https://www.aceetf.co.kr/fund/K55101DN4471'],
  '475720': ['rise', 'https://riseetf.co.kr/prod/finderDetail/44G3'],
  '490590': ['rise', 'https://riseetf.co.kr/prod/finderDetail/44H1'],
};

export function normalizeDate(value) {
  const match = String(value || '').match(/(20\d{2})[./-](\d{1,2})[./-](\d{1,2})/);
  if (!match) return null;
  const [, year, month, day] = match;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

export function parsePositiveAmount(value) {
  const amount = Number(String(value || '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function textContent(html) {
  return String(html)
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseDividendTable(html, code, source, options = {}) {
  const pageText = textContent(html);
  // Official URLs are already mapped to an exact ETF code. Some managers render
  // the code only in client-side data, so requiring it in visible text rejects
  // otherwise valid distribution tables.
  if (options.requireCodeMatch !== false && !new RegExp(`(?:^|\\D)${code}(?:\\D|$)`).test(pageText)) return null;

  const rows = [];
  const rowMatches = String(html).match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
  for (const row of rowMatches) {
    const text = textContent(row);
    const dates = [...text.matchAll(/20\d{2}[./-]\d{1,2}[./-]\d{1,2}/g)].map((m) => normalizeDate(m[0]));
    if (dates.length < 2) continue;
    const cells = [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((match) => textContent(match[1]));
    const dps = parsePositiveAmount(cells[2]);
    if (dps) rows.push({ recordDate: dates[0], payDate: dates[1], dps });
  }

  // Some managers render distribution history as div/list text rather than <tr>.
  // Parse adjacent date-date-amount triples from visible page text as a fallback.
  if (!rows.length) {
    const date = String.raw`20\d{2}[./-]\d{1,2}[./-]\d{1,2}`;
    const pattern = new RegExp(`(${date})\\s+(${date})\\s+(?:분배금액\\s*)?([\\d,]+)(?:\\s*원)?`, 'gi');
    for (const match of pageText.matchAll(pattern)) {
      const dps = parsePositiveAmount(match[3]);
      if (dps) rows.push({ recordDate: normalizeDate(match[1]), payDate: normalizeDate(match[2]), dps });
    }
  }

  // Handle layouts that insert short labels between the two dates and amount.
  if (!rows.length) {
    const pattern = /(20\d{2}[./-]\d{1,2}[./-]\d{1,2})[\s\S]{0,100}?(20\d{2}[./-]\d{1,2}[./-]\d{1,2})[\s\S]{0,120}?([\d,]+)\s*원/gi;
    for (const match of pageText.matchAll(pattern)) {
      const dps = parsePositiveAmount(match[3]);
      if (dps) rows.push({ recordDate: normalizeDate(match[1]), payDate: normalizeDate(match[2]), dps });
    }
  }

  rows.sort((a, b) => b.recordDate.localeCompare(a.recordDate));
  const latest = rows[0];
  if (!latest?.dps || !latest.recordDate || !latest.payDate) return null;
  return {
    ...latest,
    paymentMonths: [...new Set(rows.map((row) => Number(row.payDate.slice(5, 7))))].sort((a, b) => a - b),
    source,
  };
}

export async function fetchHtml(url, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(url, { headers: HEADERS, signal: globalThis.AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`upstream ${response.status}`);
  return response.text();
}

export async function fetchKnownOfficialDividend(code, fetchImpl = globalThis.fetch) {
  const entry = KNOWN_OFFICIAL_URLS[code];
  if (!entry) return null;
  const [manager, url] = entry;
  if (manager === 'kodex') {
    const productId = new globalThis.URL(url).searchParams.get('id');
    const response = await fetchImpl(`https://www.samsungfund.com/api/v1/kodex/divid-info.do?id=${encodeURIComponent(productId)}`, {
      headers: { ...HEADERS, Accept: 'application/json' },
      signal: globalThis.AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`upstream ${response.status}`);
    const rows = (await response.json())?.dividList || [];
    const latest = rows[0];
    const compactDate = (value) => /^20\d{6}$/.test(String(value))
      ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
      : null;
    const dps = parsePositiveAmount(latest?.dividA);
    if (!dps) return null;
    return {
      dps,
      recordDate: compactDate(latest.basicD),
      payDate: compactDate(latest.payD),
      paymentMonths: [...new Set(rows.map((row) => Number(String(row.payD).slice(4, 6))).filter(Boolean))].sort((a, b) => a - b),
      source: 'kodex-official',
    };
  }
  const html = await fetchHtml(url, fetchImpl);
  return parseDividendTable(html, code, `${manager}-official`, { requireCodeMatch: false });
}

export async function fetchKoreaChartsDividend(code, fetchImpl = globalThis.fetch) {
  const html = await fetchHtml(`https://finance.koreacharts.com/etf/${encodeURIComponent(code)}.html`, fetchImpl);
  const pageText = textContent(html);
  const rows = [];

  // KoreaCharts displays KSD-sourced payment history as cards rather than table rows.
  const cardPattern = /분배\\s*기준일\\s*(20\\d{2}-\\d{2}-\\d{2})[\\s\\S]{0,260}?1좌당\\s*([\\d,]+)원[\\s\\S]{0,180}?(?:실제\\s*지급일|지급일)\\s*:?\\s*(20\\d{2}-\\d{2}-\\d{2})/gi;
  for (const match of pageText.matchAll(cardPattern)) {
    const dps = parsePositiveAmount(match[2]);
    if (dps) rows.push({ recordDate: match[1], payDate: match[3], dps });
  }

  // Also support the compact summary sentence: 지급일 YYYY-MM-DD (기준일 YYYY-MM-DD) 1좌당 N원.
  const summaryPattern = /지급일\\s*(20\\d{2}-\\d{2}-\\d{2})\\s*\\(기준일\\s*(20\\d{2}-\\d{2}-\\d{2})\\)[\\s\\S]{0,60}?1좌당\\s*([\\d,]+)원/gi;
  for (const match of pageText.matchAll(summaryPattern)) {
    const dps = parsePositiveAmount(match[3]);
    if (dps) rows.push({ recordDate: match[2], payDate: match[1], dps });
  }

  rows.sort((a, b) => b.recordDate.localeCompare(a.recordDate));
  const latest = rows[0];
  if (!latest) return null;
  return {
    ...latest,
    paymentMonths: [...new Set(rows.map((row) => Number(row.payDate.slice(5, 7))))].sort((a, b) => a - b),
    source: 'koreacharts',
  };
}

export async function fetchEtfExplorerDividend(code, fetchImpl = globalThis.fetch) {
  const html = await fetchHtml(`https://etfexplorer.io/etf/${encodeURIComponent(code)}`, fetchImpl);
  return parseDividendTable(html, code, 'etf-explorer');
}

export async function fetchDomesticDividend(code, options = {}) {
  const officialFetchers = options.officialFetchers || [() => fetchKnownOfficialDividend(code)];
  const explorerFetcher = options.explorerFetcher || fetchEtfExplorerDividend;
  const secondaryFetcher = options.secondaryFetcher || fetchKoreaChartsDividend;

  // Run official and fallback sources concurrently so a slow official site cannot
  // consume the entire serverless-function budget before the fallback starts.
  const officialPromise = Promise.allSettled(
    officialFetchers.map((loader) => Promise.resolve().then(() => loader(code))),
  );
  const explorerPromise = Promise.resolve()
    .then(() => explorerFetcher(code))
    .then((result) => ({ status: 'fulfilled', value: result }))
    .catch((reason) => ({ status: 'rejected', reason }));
  const secondaryPromise = Promise.resolve()
    .then(() => secondaryFetcher(code))
    .then((result) => ({ status: 'fulfilled', value: result }))
    .catch((reason) => ({ status: 'rejected', reason }));

  const [officialResults, explorerResult, secondaryResult] = await Promise.all([officialPromise, explorerPromise, secondaryPromise]);

  // Keep the official source as the preferred source when it returns valid data.
  for (const settled of officialResults) {
    if (settled.status === 'fulfilled' && settled.value?.dps > 0) return settled.value;
  }
  if (explorerResult.status === 'fulfilled' && explorerResult.value?.dps > 0) {
    return explorerResult.value;
  }
  if (secondaryResult.status === 'fulfilled' && secondaryResult.value?.dps > 0) {
    return secondaryResult.value;
  }

  const failures = [
    ...officialResults.map((item) => item.status === 'rejected' ? String(item.reason?.message || item.reason) : 'no-usable-data'),
    explorerResult.status === 'rejected' ? String(explorerResult.reason?.message || explorerResult.reason) : 'no-usable-data',
    secondaryResult.status === 'rejected' ? String(secondaryResult.reason?.message || secondaryResult.reason) : 'no-usable-data',
  ];
  return {
    dps: null,
    recordDate: null,
    payDate: null,
    paymentMonths: [],
    source: 'none',
    diagnostics: failures,
  };
}
