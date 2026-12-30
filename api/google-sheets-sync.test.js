import { describe, expect, it } from 'vitest';
import { parseSheetPayload } from './google-sheets-sync.js';

function makeRows(values) {
  return values.map((row) => ({
    c: row.map((v) => v === null ? null : ({ v })),
  }));
}

describe('Google Sheets portfolio sync parser', () => {
  it('parses the combined holdings and assets from 우리계좌', () => {
    const rows = makeRows([
      ['다 계좌 합산', null, null, null],
      ['종목명', '종목코드', '주식수', '매입가'],
      ['TIGER 미국S&P500', 360750, 488, 24093.06557],
      ['SOL 미국30년국채커버드콜(합성)', 473330, 960, 8717.5625],
      ['RISE 200위클리커버드콜', 475720, 614, 11974.98697],
      ['RISE 미국AI밸.데.고.커', 490590, 526, 13237.77376],
      ['예수금', 2745354, null, null],
      ['투자원금', 31300000, null, null],
    ]);
    expect(parseSheetPayload({ table: { rows } }, '우리계좌')).toMatchObject({
      sheet: '우리계좌',
      holdings: [
        { code: '360750', shares: 488 },
        { code: '473330', shares: 960 },
        { code: '475720', shares: 614 },
        { code: '490590', shares: 526 },
      ],
      cashBalance: 2745354,
      totalContribution: 31300000,
    });
  });

  it('parses parents holdings including Samsung Electronics', () => {
    const rows = makeRows([
      ['다 계좌 합산', null, null, null],
      ['종목명', '종목코드', '주식수', '매입가'],
      ['TIGER 미국S&P500', 360750, 229, 25704.77729],
      ['SOL 미국30년국채커버드콜(합성)', 473330, 654, 8058.700306],
      ['RISE 200위클리커버드콜', 475720, 597, 10749.1206],
      ['RISE 미국AI밸.데.고.커', 490590, 522, 12394.97701],
      ['미국배당다우존스타겟커버드콜', 483290, 346, 10438],
      ['삼성전자', '005930', 7, 198657],
      ['예수금', 52348998, null, null],
      ['투자원금', 80000000, null, null],
    ]);
    const result = parseSheetPayload({ table: { rows } }, '부모님계좌');
    expect(result.holdings).toHaveLength(6);
    expect(result.holdings[5]).toMatchObject({ code: '005930', name: '삼성전자', shares: 7 });
    expect(result.cashBalance).toBe(52348998);
    expect(result.totalContribution).toBe(80000000);
  });

  it('rejects incomplete or empty data rather than overwriting local holdings', () => {
    const empty = makeRows([[], [], [], [], [], [], [], []]);
    expect(() => parseSheetPayload({ table: { rows: empty } }, '우리계좌')).toThrow();
    const incomplete = makeRows([
      [], [], ['TIGER', 360750, null, 10000], [], [], [], ['예수금', 100, null, null], ['원금', 200, null, null],
    ]);
    expect(() => parseSheetPayload({ table: { rows: incomplete } }, '우리계좌')).toThrow(/불완전/);
  });
});
