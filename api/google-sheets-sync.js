function cell(row, index) {
  const item = row?.c?.[index];
  // Google Visualization may expose a formatted cell value (f) even when
  // the underlying value (v) is null. Preserve the visible spreadsheet value.
  const value = item?.v ?? item?.f;
  return value == null ? null : value;
}

function numeric(value, label) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const cleaned = value.replace(/[,₩원\s]/g, '');
    if (cleaned === '') throw new Error(`시트의 ${label} 값이 비어 있습니다.`);
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new Error(`시트의 ${label} 값이 숫자가 아닙니다.`);
}

function parseSheetPayload(payload, sheet) {
  const rows = payload?.table?.rows;
  if (!Array.isArray(rows)) throw new Error('스프레드시트 응답 형식이 올바르지 않습니다.');

  // 실제 사용 시트는 A열에 '종목명'만 표시하고 B~D열의 머리글은 생략하는 형식이다.
  // 완전한 4열 머리글 형식도 계속 지원한다.
  const headerIndex = rows.findIndex((row) => {
    const values = [0, 1, 2, 3].map((i) => String(cell(row, i) ?? '').replace(/\\s/g, ''));
    return values[0] === '종목명'
      && (values[1] === '' || values[1] === '종목코드')
      && (values[2] === '' || values[2] === '주식수')
      && (values[3] === '' || values[3] === '매입가');
  });
  if (headerIndex < 0) throw new Error('선택한 시트에서 종목명 머리글을 찾지 못했습니다. A~D열에 종목명·종목코드·주식수·매입가 순서로 입력해 주세요.');

  const holdings = [];
  let cashBalance = null;
  let totalContribution = null;
  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const label = String(cell(rows[i], 0) ?? '').trim();
    if (label === '예수금') {
      cashBalance = numeric(cell(rows[i], 1), '예수금');
      continue;
    }
    if (label === '투자원금') {
      totalContribution = numeric(cell(rows[i], 1), '투자원금');
      break;
    }
    const rawCode = cell(rows[i], 1);
    const rawShares = cell(rows[i], 2);
    const rawAverage = cell(rows[i], 3);
    if (rawCode == null && rawShares == null && rawAverage == null && !label) break;
    if (rawCode == null && rawShares == null && rawAverage == null) continue;
    if (rawShares == null || rawAverage == null || !label) {
      throw new Error(`시트의 ${i + 1}행 잔고 정보가 불완전합니다.`);
    }
    const codeText = rawCode == null ? '' : String(rawCode).trim();
    const code = codeText ? (/^\d+$/.test(codeText) ? codeText.padStart(6, '0') : codeText) : null;
    const shares = numeric(rawShares, `${i + 1}행 보유수량`);
    const averagePrice = numeric(rawAverage, `${i + 1}행 매입가`);
    if (shares <= 0 || averagePrice <= 0) throw new Error(`시트의 ${i + 1}행 잔고 값이 0 이하입니다.`);
    holdings.push({ code, name: label, shares, averagePrice });
  }

  if (holdings.length === 0) throw new Error('가져올 잔고 종목이 없습니다. 기존 데이터를 보호하기 위해 동기화를 중단했습니다.');
  if (cashBalance == null || totalContribution == null) {
    throw new Error('선택한 시트에서 예수금 또는 투자원금을 찾지 못했습니다.');
  }
  if (cashBalance < 0 || totalContribution < 0) throw new Error('예수금 또는 투자원금이 음수입니다.');
  const seen = new Set();
  for (const holding of holdings) {
    if (holding.code && seen.has(holding.code)) throw new Error(`종목코드 ${holding.code}가 중복되어 있습니다.`);
    if (holding.code) seen.add(holding.code);
  }
  return { sheet, holdings, cashBalance, totalContribution, updatedAt: new Date().toISOString() };
}

function extractTabs(html) {
  // Google Sheets HTML exposes visible tab captions, while sheetId/title metadata
  // is not present in this page variant. Data queries use the tab name directly.
  const decodeEntities = (value) => value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
  const names = [];
  const pattern = /docs-sheet-tab-caption[^>]*>([^<]+)</g;
  for (const match of html.matchAll(pattern)) {
    const name = decodeEntities(match[1].trim());
    if (name && !names.includes(name)) names.push(name);
  }
  return names.map((name, index) => ({ sheetId: index, name }));
}

function getSpreadsheetId(value) {
  const input = String(value || '').trim();
  const match = input.match(/(?:spreadsheets\/d\/)?([a-zA-Z0-9_-]{25,})/);
  if (!match) throw new Error('올바른 구글 스프레드시트 링크 또는 문서 ID를 입력해 주세요.');
  return match[1];
}

async function googleRequest(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 PortView/1.0', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`Google Sheets 응답 오류 (${response.status})`);
  return response;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ message: '허용되지 않은 요청입니다.' });

  try {
    const spreadsheetId = getSpreadsheetId(req.query?.spreadsheetId);
    if (req.query?.action === 'list') {
      const response = await googleRequest(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`);
      const html = await response.text();
      const tabs = extractTabs(html);
      if (tabs.length === 0) {
        throw new Error('시트 목록을 읽지 못했습니다. 링크 공유가 “링크가 있는 사용자에게 보기 허용”인지 확인해 주세요.');
      }
      return res.status(200).json({ spreadsheetId, tabs });
    }

    const sheet = String(req.query?.sheet || '').trim();
    if (!sheet) return res.status(400).json({ message: '가져올 시트를 선택해 주세요.' });
    const url = new URL(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq`);
    url.searchParams.set('tqx', 'out:json');
    url.searchParams.set('headers', '0');
    url.searchParams.set('sheet', sheet);
    const upstream = await googleRequest(url);
    const body = await upstream.text();
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('시트 데이터를 읽을 수 없습니다. 링크 공유 설정을 확인해 주세요.');
    const payload = JSON.parse(body.slice(start, end + 1));
    if (payload.status !== 'ok') throw new Error(payload.errors?.[0]?.detailed_message || 'Google Sheets에서 데이터를 반환하지 않았습니다.');
    return res.status(200).json(parseSheetPayload(payload, sheet));
  } catch (error) {
    console.error('[google-sheets-sync]', error);
    return res.status(502).json({ message: error instanceof Error ? error.message : '구글 시트 조회 실패' });
  }
}

export { parseSheetPayload, extractTabs, getSpreadsheetId };
