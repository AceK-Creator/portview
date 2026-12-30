const SPREADSHEET_ID = '1t93-UDMWsI4ebNQzXiqwFfchHb4InR08fr8yupZKdLo';
const ALLOWED_SHEETS = new Set(['우리계좌', '부모님계좌']);

function cell(row, index) {
  const value = row?.c?.[index]?.v;
  return value == null ? null : value;
}

function numeric(value, label) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.replace(/[,₩원\s]/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new Error(`시트의 ${label} 값이 숫자가 아닙니다.`);
}

function parseSheetPayload(payload, sheet) {
  const rows = payload?.table?.rows;
  if (!Array.isArray(rows)) throw new Error('스프레드시트 응답 형식이 올바르지 않습니다.');
  const parent = sheet === '부모님계좌';
  const holdingsEnd = parent ? 7 : 5;
  const holdings = [];

  for (let i = 2; i <= holdingsEnd; i += 1) {
    const row = rows[i];
    const name = cell(row, 0);
    const rawCode = cell(row, 1);
    const rawShares = cell(row, 2);
    const rawAverage = cell(row, 3);
    if (name == null && rawCode == null && rawShares == null && rawAverage == null) continue;
    if (rawCode == null || rawShares == null || rawAverage == null) {
      throw new Error(`시트의 ${i + 1}행 잔고 정보가 불완전합니다.`);
    }
    const code = String(rawCode).trim();
    const shares = numeric(rawShares, `${i + 1}행 보유수량`);
    const averagePrice = numeric(rawAverage, `${i + 1}행 매입가`);
    if (!code || !String(name || '').trim() || shares <= 0 || averagePrice <= 0) {
      throw new Error(`시트의 ${i + 1}행 잔고 값이 유효하지 않습니다.`);
    }
    holdings.push({ code, name: String(name).trim(), shares, averagePrice });
  }

  if (holdings.length === 0) throw new Error('가져올 잔고 종목이 없습니다. 기존 데이터 보호를 위해 동기화를 중단했습니다.');
  const cashBalance = numeric(cell(rows[parent ? 8 : 6], 1), '예수금');
  const totalContribution = numeric(cell(rows[parent ? 9 : 7], 1), '투자원금');
  if (cashBalance < 0 || totalContribution < 0) throw new Error('예수금 또는 투자원금이 음수입니다.');
  return { sheet, holdings, cashBalance, totalContribution, updatedAt: new Date().toISOString() };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ message: '허용되지 않은 요청입니다.' });
  const sheet = String(req.query?.sheet || '');
  if (!ALLOWED_SHEETS.has(sheet)) return res.status(400).json({ message: '허용되지 않은 시트입니다.' });

  try {
    const url = new URL(`https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq`);
    url.searchParams.set('tqx', 'out:json');
    url.searchParams.set('headers', '0');
    url.searchParams.set('sheet', sheet);
    const upstream = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 PortView/1.0', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) throw new Error(`Google Sheets 응답 오류 (${upstream.status})`);
    const body = await upstream.text();
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('시트 데이터를 읽을 수 없습니다. 링크 공유 설정을 확인해 주세요.');
    const payload = JSON.parse(body.slice(start, end + 1));
    if (payload.status !== 'ok') throw new Error(payload.errors?.[0]?.detailed_message || 'Google Sheets에서 데이터를 반환하지 않았습니다.');
    return res.status(200).json(parseSheetPayload(payload, sheet));
  } catch (error) {
    console.error('[google-sheets-sync]', sheet, error);
    return res.status(502).json({ message: error instanceof Error ? error.message : '구글 시트 조회 실패' });
  }
}

export { parseSheetPayload };
