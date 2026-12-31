import {
  ArrowLeftRight,
  Building2,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  Filter,
  Globe,
  KeyRound,
  Lock,
  LogOut,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,

  Upload,
  X,
} from 'lucide-react';
import { FormEvent, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fetchQuote, fetchMarketIndex, fetchOverseasIndex, fetchDividendInfo, fetchGoogleSheetPortfolio, listGoogleSheetTabs, logClientError, type MarketIndexItem, type OverseasIndexResult } from './api';
import { calculateDividendEstimate, calculateNextMonthEstimate, preloadDividendEstimates } from './dividendEstimate';
import { calculateAccountSummary, calculateHoldingRows } from './portfolioMath';
import {
  createBackupBlob,
  defaultData,
  loadRootData,
  saveRootData,
  hasEncryptedData,
  saveEncrypted,
  loadEncrypted,
  validateBackup,
} from './storage';
import type { AccountMode, AccountSummary, AppData, CurrencyMode, DailySnapshot, DividendRecord, Holding, HoldingRow, MenuKey, Profile, QuoteResult, RealizedGainRecord, RootData, WeeklySnapshot, YearRecord } from './types';

// ─── 통화 컨텍스트 ─────────────────────────────────────────────────────────────

interface CurrencyCtxType {
  isOverseas: boolean;
  currencyMode: CurrencyMode;
  usdKrwRate: number | null;
}

const CurrencyCtx = createContext<CurrencyCtxType>({
  isOverseas: false,
  currencyMode: 'usd',
  usdKrwRate: null,
});

function useCurrency() {
  const { isOverseas, currencyMode, usdKrwRate } = useContext(CurrencyCtx);

  const c = (value: number | null | undefined): string => {
    if (value == null || Number.isNaN(value)) return '-';
    if (!isOverseas) return `${Math.round(value).toLocaleString('ko-KR')}원`;
    if (currencyMode === 'usd') {
      return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
    }
    if (usdKrwRate == null) return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
    return `${Math.round(value * usdKrwRate).toLocaleString('ko-KR')}원`;
  };

  const sc = (value: number): string => {
    if (Number.isNaN(value)) return '-';
    if (!isOverseas) {
      return `${value > 0 ? '+' : ''}${Math.round(value).toLocaleString('ko-KR')}원`;
    }
    const sign = value > 0 ? '+' : value < 0 ? '-' : '';
    const abs = Math.abs(value);
    if (currencyMode === 'usd') {
      return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
    }
    if (usdKrwRate == null) return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
    return `${sign}${Math.round(abs * usdKrwRate).toLocaleString('ko-KR')}원`;
  };

  return { c, sc, isOverseas, currencyMode, usdKrwRate };
}

// ─── Smart Popup Position Hook ───────────────────────────────────────────────

type SmartPopupPlacement = 'bottom' | 'top';

interface SmartPopupOptions {
  gap?: number;
  minWidth?: number;
  margin?: number;
}

function useSmartPopup(
  anchorRef: React.RefObject<HTMLElement | null>,
  open: boolean,
  options: SmartPopupOptions = {},
) {
  const { gap = 6, minWidth = 180, margin = 8 } = options;
  const [popupStyle, setPopupStyle] = useState<React.CSSProperties>({ position: 'fixed', visibility: 'hidden' });
  const [arrowX, setArrowX] = useState(16);
  const [placement, setPlacement] = useState<SmartPopupPlacement>('bottom');

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) {
      setPopupStyle({ position: 'fixed', visibility: 'hidden' });
      return;
    }
    const rect = anchorRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;

    // 상/하 배치 결정
    const spaceBelow = vh - rect.bottom;
    const spaceAbove = rect.top;
    const place: SmartPopupPlacement = spaceBelow >= 100 || spaceBelow >= spaceAbove ? 'bottom' : 'top';

    // 수직 위치
    const vertStyle: React.CSSProperties =
      place === 'bottom'
        ? { top: rect.bottom + gap }
        : { bottom: vh - rect.top + gap };

    // 수평 위치: 버튼 중앙 기준, 뷰포트 경계에서 clamp
    let left = rect.left + rect.width / 2 - minWidth / 2;
    if (left + minWidth > vw - margin) left = vw - minWidth - margin;
    if (left < margin) left = margin;

    // 화살표 위치: 버튼 중앙이 팝업 내에서 어느 x 위치인지
    const rawArrow = rect.left + rect.width / 2 - left;
    const clampedArrow = Math.max(12, Math.min(minWidth - 12, rawArrow));

    setPopupStyle({ position: 'fixed', left, ...vertStyle, zIndex: 200 });
    setArrowX(clampedArrow);
    setPlacement(place);
  }, [open, anchorRef, gap, minWidth, margin]);

  // 스크롤/리사이즈 시 팝업 닫기용 cleanup effect (호출 측에서 onClose 전달)
  return { popupStyle, arrowX, placement };
}

// ─── Custom Confirm Dialog ────────────────────────────────────────────────────

let _confirmResolve: ((v: boolean) => void) | null = null;
let _setConfirmMsg: ((msg: string | null) => void) | null = null;

function customConfirm(message: string): Promise<boolean> {
  return new Promise(resolve => {
    _confirmResolve = resolve;
    _setConfirmMsg?.(message);
  });
}

function ConfirmDialog() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    _setConfirmMsg = setMsg;
    return () => { _setConfirmMsg = null; };
  }, []);
  if (!msg) return null;
  const handle = (result: boolean) => {
    _confirmResolve?.(result);
    _confirmResolve = null;
    setMsg(null);
  };
  return (
    <div className="modal-backdrop" onClick={() => handle(false)}>
      <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
        <p className="confirm-msg">{msg}</p>
        <div className="confirm-actions">
          <button className="primary-button compact" type="button" onClick={() => handle(true)}>확인</button>
          <button className="ghost-button compact" type="button" onClick={() => handle(false)}>취소</button>
        </div>
      </div>
    </div>
  );
}

type HoldingDraft = {
  id?: string;
  query: string;
  shares: string;
  averagePrice: string;
};

type TabKey = 'live' | 'account' | 'dividend' | 'realized-gains' | 'growth';

const TAB_ITEMS: { key: TabKey; label: string }[] = [
  { key: 'live', label: '잔고' },
  { key: 'account', label: '자산' },
  { key: 'dividend', label: '배당' },
  { key: 'realized-gains', label: '손익' },
  { key: 'growth', label: '성장' },
];

// ─── Particle Background ──────────────────────────────────────────────────────

function ptColor(t: number, alpha: number): string {
  const r = Math.round(160 + (0 - 160) * t);
  const g = Math.round(50 + (220 - 50) * t);
  const b = Math.round(255 + (255 - 255) * t);
  return `rgba(${r},${g},${b},${alpha})`;
}

function ParticleBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let w = 0, h = 0;
    const resize = () => {
      w = canvas.width = window.innerWidth;
      h = canvas.height = window.innerHeight;
    };
    resize();
    window.addEventListener('resize', resize);

    const COUNT = window.innerWidth < 600 ? 26 : 42;
    const MAX_D = 148;

    const pts = Array.from({ length: COUNT }, () => ({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      vx: (Math.random() - 0.5) * 0.42,
      vy: (Math.random() - 0.5) * 0.42,
      t: Math.random(),
    }));

    let raf = 0;
    const tick = () => {
      ctx.clearRect(0, 0, w, h);

      for (const p of pts) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0) { p.x = 0; p.vx = Math.abs(p.vx); }
        if (p.x > w) { p.x = w; p.vx = -Math.abs(p.vx); }
        if (p.y < 0) { p.y = 0; p.vy = Math.abs(p.vy); }
        if (p.y > h) { p.y = h; p.vy = -Math.abs(p.vy); }
      }

      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const dx = pts[i].x - pts[j].x;
          const dy = pts[i].y - pts[j].y;
          if (dx * dx + dy * dy > MAX_D * MAX_D) continue;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const prog = 1 - dist / MAX_D;
          const alpha = Math.pow(prog, 1.5) * 0.48;

          const grad = ctx.createLinearGradient(pts[i].x, pts[i].y, pts[j].x, pts[j].y);
          grad.addColorStop(0, ptColor(pts[i].t, alpha));
          grad.addColorStop(1, ptColor(pts[j].t, alpha));

          ctx.beginPath();
          ctx.moveTo(pts[i].x, pts[i].y);
          ctx.lineTo(pts[j].x, pts[j].y);
          ctx.strokeStyle = grad;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      }

      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = ptColor(p.t, 0.88);
        ctx.fill();
      }

      raf = requestAnimationFrame(tick);
    };
    tick();

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="particle-canvas" />;
}

// ──────────────────────────────────────────────────────────────────────────────


function currency(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return '-';
  return `${Math.round(value).toLocaleString('ko-KR')}원`;
}

function numberText(value: number | null | undefined, unit = ''): string {
  if (value == null || Number.isNaN(value)) return '-';
  return `${value.toLocaleString('ko-KR')}${unit}`;
}

function percent(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return '-';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
}

function plainPercent(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return '-';
  return `${value.toFixed(2)}%`;
}

function signedCurrency(value: number): string {
  return `${value > 0 ? '+' : ''}${currency(value)}`;
}

function tone(value: number): 'gain' | 'loss' | 'flat' {
  if (value > 0) return 'gain';
  if (value < 0) return 'loss';
  return 'flat';
}

function nowStamp(): string {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}`;
}

function createHoldingFromQuote(quote: QuoteResult, draft: HoldingDraft): Holding {
  return {
    id: draft.id ?? crypto.randomUUID(),
    code: quote.code,
    name: quote.name,
    shares: Number(draft.shares),
    averagePrice: Number(String(draft.averagePrice).replace(/,/g, '')),
    currentPrice: quote.price,
    change: quote.change,
    changeRate: quote.changeRate,
    lastPriceAt: quote.tradedAt,
    priceSource: quote.source,
  };
}

function LoginScreen({
  password,
  onSuccess,
  onSetPin,
  onVerify,
}: {
  password: string;
  onSuccess: (pin: string) => void;
  onSetPin?: (pin: string) => void;
  onVerify?: (pin: string) => boolean;
}) {
  const isSetup = password === '';
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [step, setStep] = useState<'first' | 'confirm'>('first');
  const [shake, setShake] = useState(false);
  const [exitingBars, setExitingBars] = useState<Set<number>>(new Set());
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerShake = (onDone: () => void) => {
    setExitingBars(new Set());
    setShake(true);
    setTimeout(() => {
      setShake(false);
      onDone();
    }, 650);
  };

  const handleKeyPress = (key: string) => {
    if (shake) return;
    const current = isSetup ? (step === 'first' ? pin : confirmPin) : pin;

    if (key === 'del') {
      if (current.length === 0) return;
      const deletedIdx = current.length - 1;
      const next = current.slice(0, -1);
      // pin 상태와 동일 배치로 업데이트 → 깜빡임 없음
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
      setExitingBars(new Set([deletedIdx]));
      exitTimerRef.current = setTimeout(() => setExitingBars(new Set()), 300);
      if (isSetup) { step === 'first' ? setPin(next) : setConfirmPin(next); }
      else { setPin(next); }
      return;
    }

    if (current.length >= 4) return;
    const next = current + key;

    if (isSetup) {
      if (step === 'first') {
        setPin(next);
        if (next.length === 4) {
          setTimeout(() => { setStep('confirm'); setConfirmPin(''); }, 200);
        }
      } else {
        setConfirmPin(next);
        if (next.length === 4) {
          if (next === pin) {
            setTimeout(() => { onSetPin?.(pin); onSuccess(pin); }, 200);
          } else {
            setTimeout(() => triggerShake(() => { setStep('first'); setPin(''); setConfirmPin(''); }), 200);
          }
        }
      }
    } else {
      setPin(next);
      if (next.length === 4) {
        const ok = onVerify ? onVerify(next) : next === password;
        if (ok) { setTimeout(() => onSuccess(next), 200); }
        else { setTimeout(() => triggerShake(() => setPin('')), 200); }
      }
    }
  };

  const displayPin = isSetup ? (step === 'first' ? pin : confirmPin) : pin;
  const guideText = isSetup
    ? step === 'first' ? '사용할 PIN 4자리를 입력하세요.' : '한 번 더 입력해 주세요.'
    : '4자리 PIN을 입력하세요.';

  // step 전환 시 exiting 초기화
  useEffect(() => {
    if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
    setExitingBars(new Set());
  }, [step]);

  return (
    <main className="login-screen">
      <div className="login-top">
        <img src={`${import.meta.env.BASE_URL}portview-icon-nobg.png`} alt="PortView" className="login-icon" />
        <h1 className="login-title">PortView</h1>
        <p className="login-version">Beta v0.8</p>
      </div>

      <div className="login-mid">
        <div className="login-divider" />
        <p className="login-guide">{guideText}</p>
        <div className="pin-bars-container">
          <div className={`pin-bars${shake ? ' shake' : ''}`}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className={`pin-bar pin-bar-${i + 1}${displayPin.length > i ? ' filled' : ''}${shake ? ' error' : ''}`}>
                {(displayPin.length > i || exitingBars.has(i)) && (
                  <div className={`pin-bar-fill${exitingBars.has(i) ? ' exiting' : ''}`} />
                )}
              </div>
            ))}
          </div>
          <div className="pin-glow-line" />
        </div>
      </div>

      <div className="pin-keypad">
        {[1,2,3,4,5,6,7,8,9].map(n => (
          <button key={n} className="pin-key" onClick={() => handleKeyPress(String(n))}>{n}</button>
        ))}
        <div />
        <button className="pin-key" onClick={() => handleKeyPress('0')}>0</button>
        <button className="pin-key pin-key-del" onClick={() => handleKeyPress('del')}>⌫</button>
      </div>
    </main>
  );
}

// ─── 프로필 선택 화면 ─────────────────────────────────────────────────────────

function ProfileSelectScreen({
  profiles,
  onSelect,
  onAddProfile,
  onRenameProfile,
  onDeleteProfile,
}: {
  profiles: Profile[];
  onSelect: (id: string) => void;
  onAddProfile: (name: string) => void;
  onRenameProfile: (id: string, name: string) => void;
  onDeleteProfile: (id: string) => void;
}) {
  const [addingNew, setAddingNew] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const handleAdd = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    onAddProfile(trimmed);
    setNewName('');
    setAddingNew(false);
  };

  const handleRename = (id: string) => {
    const trimmed = editName.trim();
    if (!trimmed) return;
    onRenameProfile(id, trimmed);
    setEditingId(null);
  };

  return (
    <main className="login-screen">
      <div className="profile-select-inner">
        <div className="login-top">
          <img src={`${import.meta.env.BASE_URL}portview-icon-nobg.png`} alt="PortView" className="login-icon" />
          <h1 className="login-title">PortView</h1>
          <p className="login-version">Beta v0.8</p>
        </div>
        <p className="profile-select-subtitle">프로필을 선택하세요</p>
        <div className="profile-card-list">
          {profiles.map((p) => (
            <div key={p.id} className="profile-card">
              {editingId === p.id ? (
                <div className="profile-edit-row">
                  <input
                    className="profile-name-input"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleRename(p.id); if (e.key === 'Escape') setEditingId(null); }}
                    autoFocus
                  />
                  <button className="profile-edit-save" type="button" onClick={() => handleRename(p.id)}>저장</button>
                  <button className="profile-edit-cancel" type="button" onClick={() => setEditingId(null)}>취소</button>
                </div>
              ) : (
                <>
                  <button className="profile-card-select" type="button" onClick={() => onSelect(p.id)}>
                    {p.name}
                  </button>
                  <div className="profile-card-actions">
                    <button className="profile-action-btn" type="button" title="이름 변경"
                      onClick={() => { setEditingId(p.id); setEditName(p.name); }}>
                      <Pencil size={14} />
                    </button>
                    {profiles.length > 1 && (
                      <button className="profile-action-btn danger" type="button" title="삭제"
                        onClick={async () => {
                          if (await customConfirm(`'${p.name}' 프로필을 삭제할까요?\n이 프로필의 모든 데이터가 삭제됩니다.`))
                            onDeleteProfile(p.id);
                        }}>
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          ))}
        </div>

        {addingNew ? (
          <div className="profile-add-row">
            <input
              className="profile-name-input"
              placeholder="프로필 이름"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleAdd(); if (e.key === 'Escape') setAddingNew(false); }}
              autoFocus
            />
            <button className="profile-edit-save" type="button" onClick={handleAdd}>추가</button>
            <button className="profile-edit-cancel" type="button" onClick={() => setAddingNew(false)}>취소</button>
          </div>
        ) : (
          <button className="profile-add-btn" type="button" onClick={() => setAddingNew(true)}>
            <Plus size={16} />
            새 프로필 추가
          </button>
        )}
      </div>
    </main>
  );
}

// ─── 프로필 관리 팝업 (메뉴에서 접근) ──────────────────────────────────────────

function ProfileManagePopup({
  profiles,
  onAdd,
  onRename,
  onDelete,
  onClose,
}: {
  profiles: Profile[];
  onAdd: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  useBackButtonClose(onClose);
  const [addingNew, setAddingNew] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const handleAdd = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    onAdd(trimmed);
    setNewName('');
    setAddingNew(false);
  };

  const handleRename = (id: string) => {
    const trimmed = editName.trim();
    if (!trimmed) return;
    onRename(id, trimmed);
    setEditingId(null);
  };

  return (
    <div className="goal-popup-backdrop" onClick={onClose}>
      <div className="profile-manage-popup" onClick={(e) => e.stopPropagation()}>
        <div className="profile-manage-header">
          <span className="profile-manage-title">프로필 관리</span>
          <button className="profile-manage-close" type="button" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="profile-card-list">
          {profiles.map((p) => (
            <div key={p.id} className="profile-card">
              {editingId === p.id ? (
                <div className="profile-edit-row">
                  <input
                    className="profile-name-input"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleRename(p.id); if (e.key === 'Escape') setEditingId(null); }}
                    autoFocus
                  />
                  <button className="profile-edit-save" type="button" onClick={() => handleRename(p.id)}>저장</button>
                  <button className="profile-edit-cancel" type="button" onClick={() => setEditingId(null)}>취소</button>
                </div>
              ) : (
                <>
                  <span className="profile-card-name">{p.name}</span>
                  <div className="profile-card-actions">
                    <button className="profile-action-btn" type="button" title="이름 변경"
                      onClick={() => { setEditingId(p.id); setEditName(p.name); }}>
                      <Pencil size={14} />
                    </button>
                    {profiles.length > 1 && (
                      <button className="profile-action-btn danger" type="button" title="삭제"
                        onClick={async () => {
                          if (await customConfirm(`'${p.name}' 프로필을 삭제할까요?\n이 프로필의 모든 데이터가 삭제됩니다.`))
                            onDelete(p.id);
                        }}>
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
        {addingNew ? (
          <div className="profile-add-row">
            <input
              className="profile-name-input"
              placeholder="프로필 이름"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleAdd(); if (e.key === 'Escape') setAddingNew(false); }}
              autoFocus
            />
            <button className="profile-edit-save" type="button" onClick={handleAdd}>추가</button>
            <button className="profile-edit-cancel" type="button" onClick={() => setAddingNew(false)}>취소</button>
          </div>
        ) : (
          <button className="profile-add-btn" type="button" onClick={() => setAddingNew(true)}>
            <Plus size={16} />
            새 프로필 추가
          </button>
        )}
      </div>
    </div>
  );
}

// ─── Google Sheets 연결 팝업 ────────────────────────────────────────────────

function GoogleSheetsSyncModal({
  profileName, currentConnection, onClose, onConnect,
}: {
  profileName: string;
  currentConnection?: { spreadsheetId: string; sheetName: string };
  onClose: () => void;
  onConnect: (connection: { spreadsheetId: string; sheetName: string }) => Promise<void>;
}) {
  const [url, setUrl] = useState(currentConnection ? `https://docs.google.com/spreadsheets/d/${currentConnection.spreadsheetId}/edit` : '');
  const [tabs, setTabs] = useState<Array<{ name: string; sheetId: number }>>([]);
  const [selectedSheet, setSelectedSheet] = useState(currentConnection?.sheetName ?? '');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const readTabs = async () => {
    setLoading(true); setError(''); setTabs([]);
    try {
      const result = await listGoogleSheetTabs(url);
      setTabs(result);
      if (result.length && !result.some((tab) => tab.name === selectedSheet)) setSelectedSheet(result[0].name);
    } catch (err) {
      setError(err instanceof Error ? err.message : '시트 목록을 읽지 못했습니다.');
    } finally { setLoading(false); }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="구글 시트 연결" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">
          <h2 style={{ margin: 0, fontSize: 18 }}>구글 스프레드시트 연결</h2>
          <button type="button" onClick={onClose} aria-label="닫기" style={{ border: 0, background: 'transparent', color: '#b7c9df', padding: 6 }}><X size={18} /></button>
        </div>
        <p style={{ margin: '0 0 14px', color: '#9db4d1', fontSize: 13 }}>
          현재 프로필 <strong style={{ color: '#e8f1ff' }}>{profileName}</strong>의 국내 잔고와 자산을 연결합니다.
        </p>
        <label htmlFor="google-sheet-url">스프레드시트 링크
          <input id="google-sheet-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/..." style={{ fontSize: 14 }} />
        </label>
        <button className="primary-button compact" type="button" disabled={!url.trim() || loading} onClick={() => void readTabs()}>
          <RefreshCw size={15} /> {loading ? '시트 목록 읽는 중…' : '스프레드시트 읽기'}
        </button>
        {error && <p role="alert" style={{ color: '#ff8e8e', fontSize: 12, marginTop: 10 }}>{error}</p>}
        {tabs.length > 0 && <>
          <label htmlFor="google-sheet-tab" style={{ marginTop: 16 }}>가져올 시트 선택
            <select id="google-sheet-tab" value={selectedSheet} onChange={(e) => setSelectedSheet(e.target.value)} style={{ width: '100%', minHeight: 44, padding: '0 12px', color: '#fff', background: '#102743', border: '1px solid rgba(145,181,220,.25)', borderRadius: 7 }}>
              {tabs.map((tab) => <option key={tab.sheetId} value={tab.name}>{tab.name}</option>)}
            </select>
          </label>
          <p style={{ color: '#9db4d1', fontSize: 12, margin: '10px 0' }}>선택한 시트에서 국내 종목·수량·매입가·예수금·투자원금을 읽습니다.</p>
          <button className="primary-button" type="button" disabled={!selectedSheet || saving} onClick={async () => {
            setSaving(true); setError('');
            try {
              const match = url.match(/(?:spreadsheets\/d\/)?([a-zA-Z0-9_-]{25,})/);
              if (!match) throw new Error('스프레드시트 링크를 확인해 주세요.');
              await onConnect({ spreadsheetId: match[1], sheetName: selectedSheet });
            } catch (err) { setError(err instanceof Error ? err.message : '연결에 실패했습니다.'); }
            finally { setSaving(false); }
          }}>{saving ? '연결 및 동기화 중…' : '이 시트를 연결하고 동기화'}</button>
        </>}
        <p style={{ color: '#7189a8', fontSize: 11, marginTop: 14 }}>시트 공유 설정은 ‘링크가 있는 사용자에게 보기 허용’이어야 합니다.</p>
      </div>
    </div>
  );
}

// ─── AppHeader ────────────────────────────────────────────────────────────────

function AppHeader({
  activeMenu,
  onChangeMenu,
  onLogout,
  onSwitchProfile,
  secretMode,
  onToggleSecret,
  onExportBackup,
  onImportBackup,
  accountMode,
  onChangeAccount,
  currencyMode,
  onToggleCurrency,
  activeProfileName,
  activeProfileId,
  profiles,
  onAddProfile,
  onRenameProfile,
  onDeleteProfile,
  onOpenGoogleSheets,
  sheetSyncStatus,
  marketHoliday,
}: {
  activeMenu: MenuKey;
  onChangeMenu: (menu: MenuKey) => void;
  onLogout: () => void;
  onSwitchProfile?: (id: string) => void;
  secretMode: boolean;
  onToggleSecret: () => void;
  onExportBackup: () => void;
  onImportBackup: () => void;
  accountMode: AccountMode;
  onChangeAccount: (mode: AccountMode) => void;
  currencyMode: CurrencyMode;
  onToggleCurrency: () => void;
  activeProfileName: string;
  activeProfileId: string;
  profiles: Profile[];
  onAddProfile: (name: string) => void;
  onRenameProfile: (id: string, name: string) => void;
  onDeleteProfile: (id: string) => void;
  onOpenGoogleSheets: () => void;
  sheetSyncStatus: string;
  marketHoliday: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [showProfileSwitch, setShowProfileSwitch] = useState(false);
  const [showProfileMgmt, setShowProfileMgmt] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setShowProfileSwitch(false);
      return;
    }
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
        setShowProfileSwitch(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  return (
    <header className="app-header">
      {/* 계좌 스위처 행 */}
      <div className="account-switcher-row">
        <div className="account-switcher-left">
          <div className="account-pills">
            <button
              className={`account-pill${accountMode === 'domestic' ? ' active' : ''}`}
              type="button"
              onClick={() => onChangeAccount('domestic')}
            >
              <Building2 size={13} strokeWidth={2.2} style={{ marginRight: 4, verticalAlign: 'middle' }} />국내
            </button>
            <button
              className={`account-pill${accountMode === 'overseas' ? ' active' : ''}`}
              type="button"
              onClick={() => onChangeAccount('overseas')}
            >
              <Globe size={13} strokeWidth={2.2} style={{ marginRight: 4, verticalAlign: 'middle' }} />해외
            </button>
          </div>
          {marketHoliday && <span className="market-closed-label">휴장</span>}
        </div>
        {accountMode === 'overseas' && (
          <button
            className={`currency-toggle-btn${currencyMode === 'krw' ? ' krw' : ''}`}
            type="button"
            onClick={onToggleCurrency}
          >
            {currencyMode === 'usd' ? '$ USD' : '₩ KRW'}
          </button>
        )}
      </div>
      {/* 탭 + 메뉴 행 */}
      <div className="tabs-row">
        <nav className="nav-tabs">
          {TAB_ITEMS.map((tab, i) => (
            <div key={tab.key} className="nav-tab-item">
              {i > 0 && <div className="tab-divider" />}
              <button
                className={`nav-tab${activeMenu === tab.key ? ' active' : ''}`}
                type="button"
                onClick={() => onChangeMenu(tab.key)}
              >
                {tab.label}
              </button>
            </div>
          ))}
        </nav>
        <div className="menu-wrap" ref={menuRef}>
          <button
            aria-expanded={open}
            aria-label="메뉴"
            className="menu-dots-btn"
            type="button"
            onClick={() => setOpen((v) => !v)}
          >
            <MoreVertical size={20} />
          </button>
          {open && (
            <nav className="dropdown-menu">
              {/* 프로필 표시 + 전환 */}
              <div className="menu-profile-wrap">
                {onSwitchProfile ? (
                  <button
                    type="button"
                    className="menu-util-btn menu-profile-btn"
                    aria-expanded={showProfileSwitch}
                    onClick={() => setShowProfileSwitch((v) => !v)}
                  >
                    <ArrowLeftRight size={15} />
                    <span className="menu-profile-name">{activeProfileName}</span>
                  </button>
                ) : (
                  <div className="menu-profile-static">
                    <ArrowLeftRight size={15} />
                    <span className="menu-profile-name">{activeProfileName}</span>
                  </div>
                )}
                {onSwitchProfile && showProfileSwitch && (
                  <div className="profile-switch-popup" role="menu" aria-label="프로필 전환">
                    {profiles.filter((profile) => profile.id !== activeProfileId).map((profile) => (
                      <button
                        key={profile.id}
                        type="button"
                        role="menuitem"
                        className="profile-switch-option"
                        onClick={() => {
                          onSwitchProfile(profile.id);
                          setShowProfileSwitch(false);
                          setOpen(false);
                        }}
                      >
                        <ArrowLeftRight size={15} />
                        <span>{profile.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="menu-util-btn"
                onClick={() => { setOpen(false); setShowProfileMgmt(true); }}
              >
                <Plus size={15} />
                프로필 관리
              </button>
              <div className="dropdown-divider" />
              <button
                type="button"
                className="menu-util-btn"
                onClick={() => { onOpenGoogleSheets(); setOpen(false); }}
                style={{ minHeight: 52, paddingTop: 6, paddingBottom: 6 }}
              >
                <RefreshCw size={15} style={{ flexShrink: 0 }} />
                <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, minWidth: 0 }}>
                  <span style={{ whiteSpace: 'nowrap' }}>구글 시트 동기화</span>
                  <span style={{ fontSize: 10, opacity: 0.75, whiteSpace: 'nowrap' }}>{sheetSyncStatus}</span>
                </span>
              </button>
              <button
                type="button"
                className="menu-util-btn"
                onClick={() => { onExportBackup(); setOpen(false); }}
              >
                <Download size={15} />
                백업 (국내+해외)
              </button>
              <button
                type="button"
                className="menu-util-btn"
                onClick={() => { onImportBackup(); setOpen(false); }}
              >
                <Upload size={15} />
                복원
              </button>
              <div className="dropdown-divider" />
              <button
                type="button"
                className="menu-util-btn"
                onClick={() => { onChangeMenu('password'); setOpen(false); }}
              >
                <KeyRound size={15} />
                비밀번호 변경
              </button>
              <button
                className={`menu-secret-btn${secretMode ? ' active' : ''}`}
                type="button"
                onClick={() => { onToggleSecret(); setOpen(false); }}
              >
                {secretMode ? <Eye size={15} /> : <EyeOff size={15} />}
                {secretMode ? '시크릿 해제' : '시크릿 모드'}
              </button>
              <button
                className="menu-logout-btn"
                type="button"
                onClick={() => { setOpen(false); onLogout(); }}
              >
                <LogOut size={15} />
                로그아웃
              </button>
            </nav>
          )}
          {showProfileMgmt && (
            <ProfileManagePopup
              profiles={profiles}
              onAdd={onAddProfile}
              onRename={onRenameProfile}
              onDelete={onDeleteProfile}
              onClose={() => setShowProfileMgmt(false)}
            />
          )}
        </div>
      </div>
    </header>
  );
}

function marketSessionIsOpen(mode: AccountMode, now = new Date()): boolean {
  const timeZone = mode === 'domestic' ? 'Asia/Seoul' : 'America/New_York';
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const weekday = get('weekday');
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  return mode === 'domestic' ? minutes >= 540 && minutes < 930 : minutes >= 570 && minutes < 960;
}

function dateKeyInZone(value: string | undefined, timeZone: string): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(parsed);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return get('year') + '-' + get('month') + '-' + get('day');
}

function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): number {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return 1 + ((weekday - firstWeekday + 7) % 7) + (nth - 1) * 7;
}

function lastWeekdayOfMonth(year: number, month: number, weekday: number): number {
  const lastDay = new Date(Date.UTC(year, month, 0));
  return lastDay.getUTCDate() - ((lastDay.getUTCDay() - weekday + 7) % 7);
}

function observedDateKey(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay();
  if (weekday === 6) date.setUTCDate(date.getUTCDate() - 1);
  if (weekday === 0) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function isKnownMarketHoliday(mode: AccountMode, dateKey: string): boolean {
  const [year, month, day] = dateKey.split('-').map(Number);
  if (!year || !month || !day) return false;
  if (mode === 'domestic') {
    // Korean exchange holidays with fixed Gregorian dates.
    const fixed = ['01-01', '03-01', '05-05', '06-06', '08-15', '10-03', '10-09', '12-25'];
    return fixed.includes(dateKey.slice(5));
  }

  // US market holidays (including observed fixed-date holidays).
  const fixed = [
    observedDateKey(year, 1, 1),
    observedDateKey(year, 6, 19),
    observedDateKey(year, 7, 4),
    observedDateKey(year, 12, 25),
  ];
  const mlkDay = nthWeekdayOfMonth(year, 1, 1, 3);
  const presidentsDay = nthWeekdayOfMonth(year, 2, 1, 3);
  const memorialDay = lastWeekdayOfMonth(year, 5, 1);
  const laborDay = nthWeekdayOfMonth(year, 9, 1, 1);
  const thanksgiving = nthWeekdayOfMonth(year, 11, 4, 4);
  const calculated = [
    `${year}-01-${String(mlkDay).padStart(2, '0')}`,
    `${year}-02-${String(presidentsDay).padStart(2, '0')}`,
    `${year}-05-${String(memorialDay).padStart(2, '0')}`,
    `${year}-09-${String(laborDay).padStart(2, '0')}`,
    `${year}-11-${String(thanksgiving).padStart(2, '0')}`,
  ];
  return fixed.includes(dateKey) || calculated.includes(dateKey);
}

function isMarketHoliday(mode: AccountMode, tradedAt?: string): boolean {
  const timeZone = mode === 'domestic' ? 'Asia/Seoul' : 'America/New_York';
  const today = dateKeyInZone(new Date().toISOString(), timeZone);
  if (!today) return false;

  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6 || isKnownMarketHoliday(mode, today)) return true;

  // For movable exchange holidays not covered by the fixed calendar, detect a
  // missing trading session during the market's regular hours.
  if (!marketSessionIsOpen(mode)) return false;
  const lastTradeDate = dateKeyInZone(tradedAt, timeZone);
  return Boolean(lastTradeDate && today !== lastTradeDate);
}
function MarketIndexBar({
  mode,
  onUsdKrwRate,
  onRateLoading,
  hidden,
  refreshKey,
  onMarketHolidayChange,
}: {
  mode: AccountMode;
  onUsdKrwRate?: (rate: number) => void;
  onRateLoading?: (loading: boolean) => void;
  hidden?: boolean;
  refreshKey?: number;
  onMarketHolidayChange?: (holiday: boolean) => void;
}) {
  const [kospi, setKospi] = useState<MarketIndexItem | null>(null);
  const [kosdaq, setKosdaq] = useState<MarketIndexItem | null>(null);
  const [overseas, setOverseas] = useState<OverseasIndexResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const domesticLoaded = useRef(false);
  const overseasLoaded = useRef(false);
  const lastRefreshKey = useRef<number | undefined>(undefined);

  useEffect(() => {
    // 새로고침(refreshKey 변경) 시 캐시 초기화
    if (refreshKey !== lastRefreshKey.current) {
      domesticLoaded.current = false;
      overseasLoaded.current = false;
      lastRefreshKey.current = refreshKey;
    }

    // 이미 로딩된 데이터가 있으면 재fetch 생략
    if (mode === 'domestic' && domesticLoaded.current) {
      onMarketHolidayChange?.(isMarketHoliday('domestic', kospi?.tradedAt));
      setLoading(false);
      return;
    }
    if (mode === 'overseas' && overseasLoaded.current) {
      onMarketHolidayChange?.(isMarketHoliday('overseas', overseas?.nasdaq.tradedAt));
      setLoading(false);
      return;
    }

    // 새 시장 데이터를 불러오는 동안 이전 시장의 휴장 표시가 남지 않도록 초기화
    onMarketHolidayChange?.(false);
    setLoading(true);
    setError(false);

    if (mode === 'domestic') {
      fetchMarketIndex()
        .then(({ kospi, kosdaq }) => { setKospi(kospi); setKosdaq(kosdaq); onMarketHolidayChange?.(isMarketHoliday('domestic', kospi.tradedAt)); domesticLoaded.current = true; })
        .catch((err) => {
          setError(true);
          logClientError({ context: 'MarketIndexBar/domestic', message: err instanceof Error ? err.message : String(err) });
        })
        .finally(() => setLoading(false));
    } else {
      onRateLoading?.(true);
      fetchOverseasIndex()
        .then((result) => {
          setOverseas(result);
          onMarketHolidayChange?.(isMarketHoliday('overseas', result.nasdaq.tradedAt));
          overseasLoaded.current = true;
          if (onUsdKrwRate && result.usdKrw?.price) onUsdKrwRate(result.usdKrw.price);
        })
        .catch((err) => {
          setError(true);
          logClientError({ context: 'MarketIndexBar/overseas', message: err instanceof Error ? err.message : String(err) });
        })
        .finally(() => { setLoading(false); onRateLoading?.(false); });
    }
  }, [mode, refreshKey, onMarketHolidayChange]);

  const fmt = (n: number) => Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtRate = (n: number) => `${Math.abs(n).toFixed(2)}%`;

  function IndexRow({ item }: { item: MarketIndexItem }) {
    const chg = item.change ?? 0;
    const rate = item.changeRate ?? 0;
    const up = chg > 0;
    const down = chg < 0;
    const tone = up ? 'idx-up' : down ? 'idx-down' : '';
    const arrow = up ? '▲' : down ? '▼' : '–';
    return (
      <div className="market-index-row">
        <span className="idx-name">{item.name}</span>
        <span className={`idx-price ${tone}`}>{item.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
        <span className={`idx-change ${tone}`}>{arrow} {fmt(chg)}</span>
        <span className={`idx-rate ${tone}`}>{fmtRate(rate)}</span>
      </div>
    );
  }

  return (
    <div className="market-index-bar" style={hidden ? { display: 'none' } : undefined}>
      {loading ? (
        <div className="idx-loading">지수 로딩 중…</div>
      ) : error ? (
        <div className="idx-loading">지수 조회 실패</div>
      ) : mode === 'domestic' && kospi && kosdaq ? (
        <>
          <IndexRow item={kospi} />
          <div className="idx-divider" />
          <IndexRow item={kosdaq} />
        </>
      ) : mode === 'overseas' && overseas ? (
        <>
          <IndexRow item={overseas.nasdaq} />
          <div className="idx-divider" />
          <IndexRow item={overseas.sp500} />
          <div className="idx-divider" />
          <IndexRow item={overseas.usdKrw} />
        </>
      ) : null}
    </div>
  );
}

function LiveSummary({ rows }: { rows: HoldingRow[] }) {
  const { c, sc } = useCurrency();
  const totalInvested = rows.reduce((s, r) => s + (r.investedAmount ?? 0), 0);
  const totalProfitLoss = rows.reduce((s, r) => s + (r.profitLoss ?? 0), 0);
  const totalMarketValue = rows.reduce((s, r) => s + (r.marketValue ?? 0), 0);
  const totalReturnRate = totalInvested > 0 ? (totalProfitLoss / totalInvested) * 100 : 0;

  if (rows.length === 0) return null;

  return (
    <section className="live-summary">
      <div className="live-summary-row">
        <div className="live-summary-item">
          <span className="live-summary-label">매입금액</span>
          <span className="live-summary-value"><span className="secret-value">{c(totalInvested)}</span></span>
        </div>
        <div className="live-summary-item">
          <span className="live-summary-label">평가손익</span>
          <span className={`live-summary-value ${tone(totalProfitLoss)}`}><span className="secret-value">{sc(totalProfitLoss)}</span></span>
        </div>
      </div>
      <div className="live-summary-row">
        <div className="live-summary-item">
          <span className="live-summary-label">평가금액</span>
          <span className="live-summary-value"><span className="secret-value">{c(totalMarketValue)}</span></span>
        </div>
        <div className="live-summary-item">
          <span className="live-summary-label">수익률</span>
          <span className={`live-summary-value ${tone(totalReturnRate)}`}><span className="secret-value">{percent(totalReturnRate)}</span></span>
        </div>
      </div>
    </section>
  );
}

type SortKey = 'shares' | 'averagePrice' | 'profitLoss' | 'investedAmount' | 'change' | 'weight' | 'currentPrice' | 'returnRate' | 'marketValue' | 'changeRate';
type SortDir = 'desc' | 'asc' | null;

function HoldingTable({
  rows,
  onEdit,
  onDelete,
}: {
  rows: HoldingRow[];
  onEdit: (row: HoldingRow) => void;
  onDelete: (row: HoldingRow) => void;
}) {
  const { c, sc } = useCurrency();
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>(null);

  function handleSort(key: SortKey) {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir('desc');
    } else if (sortDir === 'desc') {
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortKey(null);
      setSortDir(null);
    }
  }

  const sortedRows = useMemo(() => {
    if (!sortKey || !sortDir) return rows;
    return [...rows].sort((a, b) => {
      const av = a[sortKey] ?? -Infinity;
      const bv = b[sortKey] ?? -Infinity;
      return sortDir === 'desc' ? (bv as number) - (av as number) : (av as number) - (bv as number);
    });
  }, [rows, sortKey, sortDir]);

  function SortHeader({ label, colKey }: { label: string; colKey: SortKey }) {
    const active = sortKey === colKey;
    const arrow = active && sortDir === 'desc' ? '▼' : active && sortDir === 'asc' ? '▲' : null;
    return (
      <div
        className={`sort-header${active ? ' sort-active' : ''}`}
        onClick={() => handleSort(colKey)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => e.key === 'Enter' && handleSort(colKey)}
      >
        {arrow && <span className="sort-arrow">{arrow}</span>}{label}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <section className="empty-state">
        <EyeOff size={30} />
        <strong>보유종목이 없습니다.</strong>
        <p>상단의 종목 추가 버튼으로 첫 종목을 등록하세요.</p>
      </section>
    );
  }

  return (
    <section className="holdings-shell" aria-label="보유종목 표">
      <div className="holdings-body-vertical">
        <div className="holdings-body-horizontal">
          <div className="holdings-table">
            <div className="table-header">
              <div className="name-heading">종목명</div>
              <div className="metrics-grid">
                <SortHeader label="잔고수량" colKey="shares" />
                <SortHeader label="매입가" colKey="averagePrice" />
                <SortHeader label="평가손익" colKey="profitLoss" />
                <SortHeader label="매입금액" colKey="investedAmount" />
                <SortHeader label="대비" colKey="change" />
                <SortHeader label="보유비중" colKey="weight" />
                <SortHeader label="현재가" colKey="currentPrice" />
                <SortHeader label="수익률" colKey="returnRate" />
                <SortHeader label="평가금액" colKey="marketValue" />
                <SortHeader label="등락률" colKey="changeRate" />
              </div>
              <div className="action-heading">관리</div>
            </div>
            {sortedRows.map((row) => (
              <article className="holding-row" key={row.id}>
                <div className="holding-name" role="button" tabIndex={0} aria-label={`${row.name} 수정`} onClick={() => onEdit(row)} onKeyDown={(e) => e.key === 'Enter' && onEdit(row)}>
                  <div className="holding-name-inner">
                    <strong>{row.name}</strong>
                    <Pencil size={11} className="holding-name-edit-icon" />
                  </div>
                  {row.quoteError && <em>{row.quoteError}</em>}
                </div>
                <div className="metrics-grid">
                  <div><span className="secret-value">{numberText(row.shares, '주')}</span></div>
                  <div><span className="secret-value">{c(row.averagePrice)}</span></div>
                  <div className={tone(row.profitLoss)}><span className="secret-value">{sc(row.profitLoss)}</span></div>
                  <div><span className="secret-value">{c(row.investedAmount)}</span></div>
                  <div className={row.change != null ? tone(row.change) : ''}>{row.change != null ? sc(row.change) : '-'}</div>
                  <div><span className="secret-value">{plainPercent(row.weight)}</span></div>
                  <div className={row.change != null ? tone(row.change) : 'flat'}>{c(row.currentPrice)}</div>
                  <div className={tone(row.returnRate)}><span className="secret-value">{percent(row.returnRate)}</span></div>
                  <div><span className="secret-value">{c(row.marketValue)}</span></div>
                  <div className={row.changeRate != null ? tone(row.changeRate) : ''}>{row.changeRate != null ? percent(row.changeRate) : '-'}</div>
                </div>
                <div className="row-actions">
                  <button aria-label={`${row.name} 수정`} type="button" onClick={() => onEdit(row)}>
                    <Pencil size={16} />
                  </button>
                  <button aria-label={`${row.name} 삭제`} type="button" onClick={() => onDelete(row)}>
                    <Trash2 size={16} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function HoldingModal({
  draft,
  busy,
  onClose,
  onSubmit,
}: {
  draft: HoldingDraft | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (draft: HoldingDraft) => Promise<void>;
}) {
  useBackButtonClose(onClose);
  const { isOverseas } = useCurrency();
  const [form, setForm] = useState<HoldingDraft>(
    draft ?? { query: '', shares: '', averagePrice: '' },
  );

  useEffect(() => {
    setForm(draft ?? { query: '', shares: '', averagePrice: '' });
  }, [draft]);

  if (!draft) return null;

  const editing = Boolean(draft.id);

  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="modal"
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit(form);
        }}
      >
        <div className="modal-title">
          <strong>{editing ? '종목 수정' : '종목 추가'}</strong>
          <button aria-label="닫기" type="button" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <label>
          {isOverseas ? '티커 심볼 또는 종목명' : '종목명 또는 종목코드'}
          <input
            required
            placeholder={isOverseas ? '예: AAPL 또는 Apple' : '예: 005930 또는 삼성전자'}
            value={form.query}
            onChange={(event) => setForm((value) => ({ ...value, query: event.target.value }))}
          />
        </label>
        <label>
          주식수
          <input
            required
            inputMode="decimal"
            min="0"
            step="0.0001"
            type="number"
            value={form.shares}
            onChange={(event) => setForm((value) => ({ ...value, shares: event.target.value }))}
          />
        </label>
        <label>
          {isOverseas ? '매입가 (USD)' : '매입가'}
          <input
            required
            inputMode="decimal"
            type="text"
            value={form.averagePrice}
            onChange={(event) =>
              setForm((value) => ({ ...value, averagePrice: formatPriceInput(event.target.value, isOverseas) }))
            }
          />
        </label>
        <button className="primary-button" disabled={busy} type="submit">
          <Save size={17} />
          {busy ? '확인 중' : editing ? '수정 저장' : '추가'}
        </button>
      </form>
    </div>
  );
}

function LiveView({
  data,
  rows,
  onDataChange,
  onRefreshMarket,
}: {
  data: AppData;
  rows: HoldingRow[];
  onDataChange: (data: AppData) => void;
  onRefreshMarket?: () => void;
}) {
  const [draft, setDraft] = useState<HoldingDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState('');
  const [showLiveCsvGuide, setShowLiveCsvGuide] = useState(false);
  const [liveCsvRows, setLiveCsvRows] = useState<LiveCsvRow[] | null>(null);
  const liveCsvInputRef = useRef<HTMLInputElement>(null);
  const [cooldown, setCooldown] = useState(false);
  const [cooldownFill, setCooldownFill] = useState(false);
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const COOLDOWN_MS = 3_000;

  useEffect(() => {
    return () => { if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current); };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(t);
  }, [notice]);

  const startCooldown = () => {
    if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
    setCooldown(true);
    setCooldownFill(false);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setCooldownFill(true));
    });
    cooldownTimerRef.current = setTimeout(() => {
      cooldownTimerRef.current = null;
      setCooldown(false);
      setCooldownFill(false);
    }, COOLDOWN_MS);
  };

  const saveHoldings = (holdings: Holding[]) => onDataChange({ ...data, holdings });

  const handleLiveCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length === 0) return;
      // 헤더 감지: 2열(주식수)이 숫자면 데이터, 아니면 헤더
      const startIdx = /^\d+$/.test(lines[0].split(',')[1]?.trim() ?? '') ? 0 : 1;
      const parsed: LiveCsvRow[] = [];
      for (let i = startIdx; i < lines.length; i++) {
        const cols = lines[i].split(',');
        if (cols.length < 3) continue;
        const code = cols[0].trim();
        const shares = Number(cols[1].trim().replace(/[^0-9]/g, ''));
        const averagePrice = Number(cols[2].trim().replace(/[^0-9.]/g, ''));
        if (!code || !shares || !averagePrice) continue;
        parsed.push({ code, shares, averagePrice });
      }
      if (parsed.length > 0) setLiveCsvRows(parsed);
      e.target.value = '';
    };
    reader.readAsText(file);
  };

  const { isOverseas } = useCurrency();
  const market: AccountMode = isOverseas ? 'overseas' : 'domestic';

  const submitHolding = async (nextDraft: HoldingDraft) => {
    if (Number(nextDraft.shares) <= 0 || Number(nextDraft.averagePrice.replace(/,/g, '')) <= 0) {
      alert('주식수와 매입가는 0보다 커야 합니다.');
      return;
    }

    const ok = await customConfirm(
      nextDraft.id ? '변경사항을 저장할까요?' : '이 종목을 포트폴리오에 추가할까요?',
    );
    if (!ok) return;

    setBusy(true);
    try {
      const quote = await fetchQuote(nextDraft.query.trim(), market);
      const nextHolding = createHoldingFromQuote(quote, nextDraft);
      const holdings = nextDraft.id
        ? data.holdings.map((holding) => (holding.id === nextDraft.id ? nextHolding : holding))
        : [...data.holdings, nextHolding];
      saveHoldings(holdings);
      setDraft(null);
      setNotice(`${quote.name} 시세를 반영했습니다.`);
    } catch (error) {
      alert(error instanceof Error ? error.message : '종목을 확인하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const refreshQuotes = async () => {
    if (data.holdings.length === 0) return;
    setRefreshing(true);
    const refreshed = await Promise.all(
      data.holdings.map(async (holding) => {
        try {
          const quote = await fetchQuote(holding.code, market);
          return {
            ...holding,
            name: quote.name || holding.name,
            currentPrice: quote.price,
            change: quote.change,
            changeRate: quote.changeRate,
            lastPriceAt: quote.tradedAt,
            priceSource: quote.source,
            quoteError: undefined,
          };
        } catch (error) {
          return {
            ...holding,
            quoteError: error instanceof Error ? error.message : '시세 조회 실패',
          };
        }
      }),
    );
    saveHoldings(refreshed);
    setRefreshing(false);
    onRefreshMarket?.();
    startCooldown();
  };

  return (
    <div className="live-view">
      <section className="toolbar">
        <button className="primary-button" type="button" onClick={() => setDraft({ query: '', shares: '', averagePrice: '' })}>
          <Plus size={17} />
          종목 추가
        </button>
        <button
          className="ghost-button icon-btn"
          disabled={refreshing || cooldown || rows.length === 0}
          type="button"
          aria-label="시세 새로고침"
          onClick={refreshQuotes}
          style={{ position: 'relative', overflow: 'hidden' }}
        >
          {cooldown && <span className="cooldown-fill" style={{ width: cooldownFill ? '100%' : '0%', transition: `width ${COOLDOWN_MS}ms linear` }} />}
          <span className="cooldown-content">
            <RefreshCw size={17} className={refreshing ? 'spin' : ''} />
          </span>
        </button>
        <button className="ghost-button icon-btn" type="button" aria-label="CSV 파일 업로드" onClick={() => setShowLiveCsvGuide(true)}>
          <Upload size={17} />
        </button>
        <input ref={liveCsvInputRef} type="file" accept=".csv" style={{ display: 'none' }} onChange={handleLiveCsvFile} />
      </section>
      {notice && <p className="notice">{notice}</p>}
      <LiveSummary rows={rows} />
      <HoldingTable
        rows={rows}
        onEdit={(row) =>
          setDraft({
            id: row.id,
            query: row.code,
            shares: String(row.shares),
            averagePrice: formatPriceInput(String(row.averagePrice), isOverseas),
          })
        }
        onDelete={async (row) => {
          if (!await customConfirm(`${row.name} 종목을 삭제할까요?`)) return;
          saveHoldings(data.holdings.filter((holding) => holding.id !== row.id));
        }}
      />
      <HoldingModal
        busy={busy}
        draft={draft}
        onClose={() => setDraft(null)}
        onSubmit={submitHolding}
      />
      {showLiveCsvGuide && (
        <CsvGuideModal
          columns={[
            { name: '종목코드', desc: isOverseas ? '티커 심볼 (예: AAPL, GOOGL)' : '6자리 숫자 (예: 005930)' },
            { name: '주식수', desc: '보유 수량 (정수)' },
            { name: '매입가', desc: isOverseas ? '평균 매입 단가 (USD)' : '평균 매입 단가 (원)' },
          ]}
          sample={isOverseas
            ? 'AAPL,10,185.50\nGOOGL,5,172.00'
            : '005930,10,75000\n000660,5,120000'}
          note={<>헤더 행은 있어도 없어도 됩니다. 기존 종목에 추가로 업로드됩니다.<br /><span style={{ color: '#ffe082' }}>엑셀 사용 시 A열/B열/C열에 값 입력 후 반드시 CSV 형식(.csv)으로 저장하세요.</span></>}
          onClose={() => setShowLiveCsvGuide(false)}
          onSelectFile={() => liveCsvInputRef.current?.click()}
        />
      )}
      {liveCsvRows && (
        <LiveHoldingCsvPreviewModal
          rows={liveCsvRows}
          market={market}
          onConfirm={(holdings) => {
            saveHoldings([...data.holdings, ...holdings]);
            setLiveCsvRows(null);
          }}
          onClose={() => setLiveCsvRows(null)}
        />
      )}
    </div>
  );
}

const formatPriceInput = (val: string, overseas: boolean): string => {
  if (!overseas) {
    const numStr = val.replace(/[^0-9]/g, '');
    if (!numStr) return '';
    return Number(numStr).toLocaleString('ko-KR');
  }
  // 해외: 소수점 허용 (USD)
  const clean = val.replace(/[^0-9.]/g, '');
  const dotIdx = clean.indexOf('.');
  if (dotIdx === -1) {
    if (!clean) return '';
    return Number(clean).toLocaleString('ko-KR');
  }
  const intStr = clean.slice(0, dotIdx);
  const decStr = clean.slice(dotIdx); // 점 포함
  const formatted = intStr ? Number(intStr).toLocaleString('ko-KR') : '';
  return formatted + decStr;
};

const formatNumberWithCommas = (val: string | number) => {
  if (val === undefined || val === null || val === '') return '';
  const numStr = String(val).replace(/[^0-9]/g, '');
  if (!numStr) return '';
  return Number(numStr).toLocaleString('ko-KR');
};

const parseNumberFromCommas = (val: string) => {
  return Number(val.replace(/,/g, '')) || 0;
};

function AccountView({
  data,
  summary,
  onDataChange,
  rateLoading,
  onRefreshMarket,
}: {
  data: AppData;
  summary: ReturnType<typeof calculateAccountSummary>;
  onDataChange: (data: AppData) => void;
  rateLoading?: boolean;
  onRefreshMarket?: () => void;
}) {
  const { isOverseas, usdKrwRate } = useCurrency();
  const [totalContribution, setTotalContribution] = useState(formatNumberWithCommas(data.account.totalContribution || ''));
  const [cashBalance, setCashBalance] = useState(formatNumberWithCommas(data.account.cashBalance || ''));
  const [refreshing, setRefreshing] = useState(false);
  const market: AccountMode = isOverseas ? 'overseas' : 'domestic';

  const refreshQuotes = async () => {
    if (data.holdings.length === 0) return;
    setRefreshing(true);
    const refreshed = await Promise.all(
      data.holdings.map(async (holding) => {
        try {
          const quote = await fetchQuote(holding.code, market);
          return {
            ...holding,
            name: quote.name || holding.name,
            currentPrice: quote.price,
            change: quote.change,
            changeRate: quote.changeRate,
            lastPriceAt: quote.tradedAt,
            priceSource: quote.source,
            quoteError: undefined,
          };
        } catch (error) {
          return {
            ...holding,
            quoteError: error instanceof Error ? error.message : '시세 조회 실패',
          };
        }
      }),
    );
    onDataChange({ ...data, holdings: refreshed });
    onRefreshMarket?.();
    setRefreshing(false);
  };

  useEffect(() => {
    setTotalContribution(formatNumberWithCommas(data.account.totalContribution || ''));
    setCashBalance(formatNumberWithCommas(data.account.cashBalance || ''));
  }, [data.account.cashBalance, data.account.totalContribution]);

  const save = async () => {
    if (!await customConfirm('계좌 입력값을 저장할까요?')) return;
    onDataChange({
      ...data,
      account: {
        totalContribution: parseNumberFromCommas(totalContribution),
        cashBalance: parseNumberFromCommas(cashBalance),
      },
    });
  };

  // 해외 모드이고 환율 로딩 중이면 메트릭 숨김
  const showSkeleton = isOverseas && rateLoading;

  // 해외 모드: USD 평가액 × 환율 + 예수금(원화) 로 원화 기준 지표 재계산
  const krwMarketValue = isOverseas && usdKrwRate ? summary.totalMarketValue * usdKrwRate : null;
  const krwTotalAssets = krwMarketValue != null ? krwMarketValue + data.account.cashBalance : null;
  const krwProfitLoss = krwTotalAssets != null ? krwTotalAssets - data.account.totalContribution : null;
  const krwReturnRate = data.account.totalContribution > 0 && krwProfitLoss != null
    ? (krwProfitLoss / data.account.totalContribution) * 100 : null;
  const krwCashRatio = krwTotalAssets != null && krwTotalAssets > 0
    ? (data.account.cashBalance / krwTotalAssets) * 100 : null;

  const displayAssets   = krwTotalAssets  ?? summary.currentTotalAssets;
  const displayCash     = data.account.cashBalance;
  const displayCashRatio = krwCashRatio   ?? summary.cashRatio;
  const displayProfit   = krwProfitLoss   ?? summary.totalProfitLoss;
  const displayReturn   = krwReturnRate   ?? summary.totalReturnRate;

  const LOADING = 'Loading...';

  return (
    <section className="account-panel">
      <div className="account-metrics">
        {/* 자산평가액: spacer+값+버튼 flex로 중앙정렬, spacer가 버튼 너비 상쇄해서 값만 시각적 중앙 */}
        <div className="metric">
          <span style={{ display: 'block', textAlign: 'center' }}>자산평가액</span>
          <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 6 }}>
            <div style={{ width: 25, flexShrink: 0 }} />
            <strong className={['metric-highlight', showSkeleton ? 'metric-loading' : ''].filter(Boolean).join(' ')} style={{ display: 'block' }}>
              {showSkeleton ? LOADING : <span className="secret-value">{currency(displayAssets)}</span>}
            </strong>
            <button
              type="button"
              aria-label="시세 새로고침"
              onClick={refreshQuotes}
              disabled={refreshing || data.holdings.length === 0}
              className="account-refresh-inline-btn"
            >
              <RefreshCw size={17} className={refreshing ? 'spin' : ''} />
            </button>
          </div>
        </div>
        <div className="account-metrics-divider" />
        <div className="account-metrics-grid">
          <Metric label={isOverseas ? '예수금(₩)' : '예수금'} value={showSkeleton ? LOADING : currency(displayCash)} secret={!showSkeleton} right loading={showSkeleton} />
          <Metric label="예수금비중" value={showSkeleton ? LOADING : plainPercent(displayCashRatio)} secret={!showSkeleton} right loading={showSkeleton} />
          <Metric label="수익" value={showSkeleton ? LOADING : signedCurrency(displayProfit)} tone={showSkeleton ? undefined : tone(displayProfit)} secret={!showSkeleton} right loading={showSkeleton} />
          <Metric label="수익률" value={showSkeleton ? LOADING : percent(displayReturn)} tone={showSkeleton ? undefined : tone(displayReturn)} secret={!showSkeleton} right loading={showSkeleton} />
        </div>
      </div>
      <div className="input-grid">
        <label>
          {isOverseas ? '총투입금액 (₩원화)' : '총투입금액'}
          <input
            className="secret-value"
            inputMode="numeric"
            type="text"
            value={totalContribution}
            onChange={(event) => setTotalContribution(formatNumberWithCommas(event.target.value))}
          />
        </label>
        <label>
          {isOverseas ? '예수금 (₩원화)' : '예수금'}
          <input
            className="secret-value"
            inputMode="numeric"
            type="text"
            value={cashBalance}
            onChange={(event) => setCashBalance(formatNumberWithCommas(event.target.value))}
          />
        </label>
        <button className="primary-button" type="button" onClick={save}>
          <Save size={17} />
          저장
        </button>
      </div>
    </section>
  );
}

function Metric({ label, value, tone: metricTone, secret, highlight, right, loading }: { label: string; value: string; tone?: string; secret?: boolean; highlight?: boolean; right?: boolean; loading?: boolean }) {
  const cls = [metricTone, highlight ? 'metric-highlight' : '', loading ? 'metric-loading' : ''].filter(Boolean).join(' ');
  return (
    <div className={`metric${right ? ' metric-right' : ''}`}>
      <span>{label}</span>
      <strong className={cls}>
        {loading ? value : secret ? <span className="secret-value">{value}</span> : value}
      </strong>
    </div>
  );
}

function PasswordView({
  data,
  onDataChange,
}: {
  data: AppData;
  onDataChange: (data: AppData) => void;
}) {
  const isSetup = data.password === '';
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmPin, setConfirmPin] = useState('');

  const cleanPin = (value: string) => value.replace(/\D/g, '').slice(0, 4);

  const savePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!isSetup && current !== data.password) {
      alert('현재 비밀번호가 맞지 않습니다.');
      return;
    }
    if (next.length !== 4 || next !== confirmPin) {
      alert('새 PIN 4자리를 동일하게 입력하세요.');
      return;
    }
    if (!await customConfirm(isSetup ? 'PIN을 설정할까요?' : '비밀번호를 변경할까요?')) return;
    onDataChange({ ...data, password: next });
    setCurrent('');
    setNext('');
    setConfirmPin('');
    alert(isSetup ? 'PIN이 설정되었습니다.' : '비밀번호가 변경되었습니다.');
  };

  return (
    <form className="password-panel" onSubmit={savePassword}>
      {isSetup && (
        <p style={{ marginBottom: '1rem', color: 'var(--text-secondary, #aaa)', fontSize: '0.9rem' }}>
          앱을 보호할 4자리 PIN을 설정해 주세요.
        </p>
      )}
      {!isSetup && (
        <label>
          현재 비밀번호
          <input
            required
            inputMode="numeric"
            maxLength={4}
            type="password"
            value={current}
            onChange={(event) => setCurrent(cleanPin(event.target.value))}
          />
        </label>
      )}
      <label>
        {isSetup ? 'PIN 설정' : '새 비밀번호'}
        <input
          required
          inputMode="numeric"
          maxLength={4}
          type="password"
          value={next}
          onChange={(event) => setNext(cleanPin(event.target.value))}
        />
      </label>
      <label>
        {isSetup ? 'PIN 확인' : '새 비밀번호 확인'}
        <input
          required
          inputMode="numeric"
          maxLength={4}
          type="password"
          value={confirmPin}
          onChange={(event) => setConfirmPin(cleanPin(event.target.value))}
        />
      </label>
      <button className="primary-button" type="submit">
        <Save size={17} />
        {isSetup ? 'PIN 설정 완료' : '변경 저장'}
      </button>
    </form>
  );
}

// ─── Realized Gain Add Modal ──────────────────────────────────────────────────

function RealizedGainAddModal({
  holdings,
  onClose,
  onSave,
}: {
  holdings: Holding[];
  onClose: () => void;
  onSave: (record: RealizedGainRecord) => void;
}) {
  useBackButtonClose(onClose);
  const { isOverseas } = useCurrency();
  const market: AccountMode = isOverseas ? 'overseas' : 'domestic';
  const today = new Date().toISOString().slice(0, 10);
  const [stockInput, setStockInput] = useState('');
  const [stockCode, setStockCode] = useState('');
  const [stockName, setStockName] = useState('');
  const [date, setDate] = useState(today);
  const [amountStr, setAmountStr] = useState('');
  const [gainType, setGainType] = useState<'gain' | 'loss'>('gain');
  const [showDropdown, setShowDropdown] = useState(false);
  const [selectedFromDropdown, setSelectedFromDropdown] = useState(false);
  const [busy, setBusy] = useState(false);
  const comboRef = useRef<HTMLDivElement>(null);

  const filtered = holdings.filter(
    (h) => h.name.includes(stockInput) || h.code.includes(stockInput),
  );

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (comboRef.current && !comboRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const selectHolding = (h: Holding) => {
    setStockInput(h.name);
    setStockCode(h.code);
    setStockName(h.name);
    setShowDropdown(false);
    setSelectedFromDropdown(true);
  };

  const handleStockChange = (val: string) => {
    setStockInput(val);
    setStockCode('');
    setStockName('');
    setShowDropdown(true);
    setSelectedFromDropdown(false);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const amount = parseNumberFromCommas(amountStr);
    if (!stockInput.trim()) {
      alert('종목을 입력해주세요.');
      return;
    }
    if (amount <= 0) {
      alert('금액을 입력해주세요.');
      return;
    }

    let resolvedCode = stockCode || stockInput.trim();
    let resolvedName = stockName || stockInput.trim();

    if (!selectedFromDropdown) {
      setBusy(true);
      try {
        const quote = await fetchQuote(stockInput.trim(), market);
        resolvedCode = quote.code;
        resolvedName = quote.name;
      } catch {
        // 조회 실패 시 입력값 그대로 사용
      } finally {
        setBusy(false);
      }
    }

    const record: RealizedGainRecord = {
      id: crypto.randomUUID(),
      stockCode: resolvedCode,
      stockName: resolvedName,
      date,
      amount: gainType === 'gain' ? amount : -amount,
    };
    onSave(record);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <form className="modal" onSubmit={handleSave}>
        <div className="modal-title">
          <strong>실현손익 추가</strong>
          <button aria-label="닫기" type="button" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <label>
          종목
          <div className="combo-input-wrap" ref={comboRef}>
            <input
              autoComplete="off"
              placeholder="종목명 또는 코드 입력"
              value={stockInput}
              onFocus={() => setShowDropdown(true)}
              onChange={(e) => handleStockChange(e.target.value)}
            />
            {showDropdown && filtered.length > 0 && (
              <div className="combo-dropdown">
                {filtered.map((h) => (
                  <button key={h.id} type="button" onClick={() => selectHolding(h)}>
                    <span className="combo-name">{h.name}</span>
                    <span className="combo-code">{h.code}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </label>

        <label>
          날짜
          <input
            required
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>

        <label>
          구분
          <div className="rg-type-toggle">
            <button
              type="button"
              className={`gain-btn${gainType === 'gain' ? ' active' : ''}`}
              onClick={() => setGainType('gain')}
            >
              수익
            </button>
            <button
              type="button"
              className={`loss-btn${gainType === 'loss' ? ' active' : ''}`}
              onClick={() => setGainType('loss')}
            >
              손실
            </button>
          </div>
        </label>

        <label>
          {isOverseas ? '금액 (USD)' : '금액'}
          <div className={gainType === 'gain' ? 'rg-amount-gain' : 'rg-amount-loss'}>
            <input
              inputMode="decimal"
              placeholder={isOverseas ? '예: 1500.5000' : '예: 150,000'}
              value={amountStr}
              onChange={(e) => {
                if (isOverseas) {
                  const v = e.target.value.replace(/[^0-9.]/g, '');
                  const parts = v.split('.');
                  const cleaned = parts.length > 1
                    ? `${parts[0]}.${parts.slice(1).join('').slice(0, 4)}`
                    : parts[0];
                  setAmountStr(cleaned);
                } else {
                  setAmountStr(formatNumberWithCommas(e.target.value));
                }
              }}
            />
          </div>
        </label>

        <button className="primary-button" disabled={busy} type="submit">
          <Save size={17} />
          {busy ? '종목 확인 중…' : '저장'}
        </button>
      </form>
    </div>
  );
}

// ─── Realized Gains View ──────────────────────────────────────────────────────

function RealizedGainsView({
  data,
  onDataChange,
}: {
  data: AppData;
  onDataChange: (data: AppData) => void;
}) {
  const { c, sc, isOverseas } = useCurrency();
  const [showAddModal, setShowAddModal] = useState(false);
  const [top5Type, setTop5Type] = useState<'gain' | 'loss'>('gain');
  const [rgCsvRows, setRgCsvRows] = useState<RgCsvRow[] | null>(null);
  const [showRgCsvGuide, setShowRgCsvGuide] = useState(false);
  const rgCsvInputRef = useRef<HTMLInputElement>(null);
  const records = data.realizedGains ?? [];

  // 필터 상태
  const allCodes = Array.from(new Set(records.map((r) => r.stockCode)));
  const [selectedCodes, setSelectedCodes] = useState<Set<string>>(() => new Set(allCodes));
  const allYears = Array.from(new Set(records.map((r) => parseInt(r.date.slice(0, 4))))).sort((a, b) => b - a);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const filterDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelectedCodes((prev) => {
      const next = new Set(prev);
      allCodes.forEach((c) => next.add(c));
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records.length]);

  const toggleCode = (code: string) => {
    setSelectedCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code); else next.add(code);
      return next;
    });
  };
  const allSelected = allCodes.every((c) => selectedCodes.has(c));
  const someSelected = !allSelected && allCodes.some((c) => selectedCodes.has(c));
  const isFiltered = !allSelected || selectedYear !== null || selectedMonth !== null;
  const toggleAll = () => {
    if (allSelected) setSelectedCodes(new Set());
    else setSelectedCodes(new Set(allCodes));
  };

  const thisYear = new Date().getFullYear();
  const prevYear = thisYear - 1;
  const totalAll = records.reduce((sum, r) => sum + r.amount, 0);
  const totalThisYear = records
    .filter((r) => r.date.startsWith(String(thisYear)))
    .reduce((sum, r) => sum + r.amount, 0);
  const totalPrevYear = records
    .filter((r) => r.date.startsWith(String(prevYear)))
    .reduce((sum, r) => sum + r.amount, 0);

  // 종목별 누적
  const stockMap: Record<string, { name: string; total: number }> = {};
  records.forEach((r) => {
    if (!stockMap[r.stockCode]) stockMap[r.stockCode] = { name: r.stockName, total: 0 };
    stockMap[r.stockCode].total += r.amount;
  });

  const top5Data =
    top5Type === 'gain'
      ? Object.entries(stockMap)
          .filter(([, v]) => v.total > 0)
          .sort((a, b) => b[1].total - a[1].total)
          .slice(0, 5)
      : Object.entries(stockMap)
          .filter(([, v]) => v.total < 0)
          .sort((a, b) => a[1].total - b[1].total)
          .slice(0, 5);

  const top5Max = top5Data.length > 0 ? Math.abs(top5Data[0][1].total) : 1;

  const filtered = [...records]
    .filter((r) => {
      if (selectedCodes.size > 0 && !selectedCodes.has(r.stockCode)) return false;
      if (selectedYear !== null && parseInt(r.date.slice(0, 4)) !== selectedYear) return false;
      if (selectedMonth !== null && parseInt(r.date.slice(5, 7)) !== selectedMonth) return false;
      return true;
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const filteredTotal = filtered.reduce((sum, r) => sum + r.amount, 0);

  const deleteRecord = (id: string) => {
    onDataChange({ ...data, realizedGains: records.filter((r) => r.id !== id) });
  };

  const handleRgCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length === 0) return;
      // 헤더 감지: 2열(날짜)이 YYYY-MM-DD 형식이면 데이터, 아니면 헤더
      const rgFirstCols = lines[0].split(',');
      const startIdx = /^\d{4}-\d{2}-\d{2}$/.test((rgFirstCols[1] ?? '').trim()) ? 0 : 1;
      const parsed: RgCsvRow[] = [];
      for (let i = startIdx; i < lines.length; i++) {
        const cols = lines[i].split(',');
        if (cols.length < 3) continue;
        const stockCode = cols[0].trim();
        const date = cols[1].trim();
        const amount = Number(cols[2].trim().replace(/[^0-9.-]/g, ''));
        if (!stockCode || !date || isNaN(amount)) continue;
        parsed.push({ stockCode, date, amount });
      }
      if (parsed.length > 0) setRgCsvRows(parsed);
      e.target.value = '';
    };
    reader.readAsText(file);
  };

  return (
    <div className="realized-view">
      {/* 상단 툴바 */}
      <div className="rg-toolbar">
        <button
          className="primary-button"
          style={{ whiteSpace: 'nowrap' }}
          type="button"
          onClick={() => setShowAddModal(true)}
        >
          <Plus size={17} />
          실현손익 추가
        </button>

        {/* 필터 버튼 */}
        <div className="filter-dropdown-wrap" ref={filterDropdownRef}>
          <button
            className="ghost-button icon-btn"
            type="button"
            aria-label="필터"
            style={isFiltered ? { color: '#ffe082' } : undefined}
            onClick={() => setFilterOpen((v) => !v)}
          >
            <Filter size={17} />
          </button>
        </div>

        <button
          className="ghost-button icon-btn"
          type="button"
          aria-label="CSV 파일 업로드"
          onClick={() => setShowRgCsvGuide(true)}
        >
          <Upload size={17} />
        </button>

        {filterOpen && (
          <>
            <div className="filter-backdrop" onClick={() => setFilterOpen(false)} />
            <div className="filter-dropdown-panel">
              <div className="filter-panel-tip" />
              <div className="filter-panel-header">
                <span style={{ fontSize: 14, fontWeight: 700, color: '#dceaff' }}>필터</span>
                <button type="button" onClick={() => setFilterOpen(false)}
                  style={{ background: 'none', border: 'none', color: '#7fa9db', cursor: 'pointer', padding: 4 }}>
                  <X size={16} />
                </button>
              </div>

              {/* 연도 */}
              <div className="filter-section-label">연도</div>
              <div className="filter-select-wrap">
                <select
                  className="filter-select"
                  value={selectedYear ?? ''}
                  onChange={(e) => setSelectedYear(e.target.value === '' ? null : parseInt(e.target.value))}
                >
                  <option value="">전체 연도</option>
                  {allYears.map((y) => <option key={y} value={y}>{y}년</option>)}
                </select>
                <span className="filter-select-icon"><ChevronDown size={14} /></span>
              </div>

              {/* 월 */}
              <div className="filter-section-label">월</div>
              <div className="filter-select-wrap">
                <select
                  className="filter-select"
                  value={selectedMonth ?? ''}
                  onChange={(e) => setSelectedMonth(e.target.value === '' ? null : parseInt(e.target.value))}
                >
                  <option value="">전체 월</option>
                  {[1,2,3,4,5,6,7,8,9,10,11,12].map((m) => <option key={m} value={m}>{m}월</option>)}
                </select>
                <span className="filter-select-icon"><ChevronDown size={14} /></span>
              </div>

              <div className="filter-check-divider" style={{ margin: '10px 0 6px' }} />

              {/* 종목 */}
              <div className="filter-section-label">종목</div>
              <label className="filter-check-row">
                <input
                  type="checkbox"
                  checked={allSelected}
                  ref={(el) => { if (el) el.indeterminate = someSelected; }}
                  onChange={toggleAll}
                />
                전체 선택/해제
              </label>
              <div className="filter-check-divider" />
              {allCodes.map((code) => {
                const name = records.find((r) => r.stockCode === code)?.stockName ?? code;
                return (
                  <label className="filter-check-row" key={code}>
                    <input type="checkbox" checked={selectedCodes.has(code)} onChange={() => toggleCode(code)} />
                    {name}
                  </label>
                );
              })}
            </div>
          </>
        )}
        <input
          ref={rgCsvInputRef}
          type="file"
          accept=".csv"
          style={{ display: 'none' }}
          onChange={handleRgCsvFile}
        />
      </div>

      {/* 요약 카드 */}
      <div className="dividend-total-card">
        <div className="dividend-stat-label">누적 실현손익</div>
        <div className={`rg-total-xl secret-value ${tone(totalAll)}`}>
          {sc(totalAll)}
        </div>
        <div className="dividend-stat-sub">총 {records.length}건</div>
      </div>
      <div className="dividend-section">
        <div style={{ display: 'flex', padding: '13px 0' }}>
          <div style={{ flex: 1, textAlign: 'center', borderRight: '1px solid rgba(145,181,220,0.15)', paddingRight: 8 }}>
            <div className="dividend-stat-label">{prevYear}년 실현손익</div>
            <div className={`dividend-stat-value ${tone(totalPrevYear)}`}>
              <span className="secret-value">{sc(totalPrevYear)}</span>
            </div>
          </div>
          <div style={{ flex: 1, textAlign: 'center', paddingLeft: 8 }}>
            <div className="dividend-stat-label">{thisYear}년 실현손익</div>
            <div className={`dividend-stat-value ${tone(totalThisYear)}`}>
              <span className="secret-value">{sc(totalThisYear)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* TOP5 */}
      <div className="rg-section">
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
          <span className="dividend-stat-label" style={{ marginBottom: 0, flex: 1 }}>
            종목별 TOP5
          </span>
          <div className="rg-tab-switch">
            <button
              type="button"
              className={top5Type === 'gain' ? 'gain-active' : ''}
              onClick={() => setTop5Type('gain')}
            >
              수익
            </button>
            <button
              type="button"
              className={top5Type === 'loss' ? 'loss-active' : ''}
              onClick={() => setTop5Type('loss')}
            >
              손실
            </button>
          </div>
        </div>
        {top5Data.length === 0 ? (
          <div className="dividend-empty">해당 데이터가 없습니다.</div>
        ) : (
          top5Data.map(([code, { name, total }], idx) => (
            <div className="dividend-top5-row" key={code}>
              <span className={`top5-rank ${top5Type === 'gain' ? 'gain-rank' : 'loss-rank'}`}>
                {idx + 1}
              </span>
              <span className="top5-name">{name}</span>
              <div style={{ flex: 1 }}>
                <div className="dividend-top5-bar">
                  <div
                    className={top5Type === 'gain' ? 'rg-top5-bar-gain' : 'rg-top5-bar-loss'}
                    style={{ width: `${Math.round((Math.abs(total) / top5Max) * 100)}%` }}
                  />
                </div>
              </div>
              <span className={`top5-amount secret-value ${top5Type === 'gain' ? 'gain' : 'loss'}`}>
                {sc(total)}
              </span>
            </div>
          ))
        )}
      </div>

      {/* 리스트 */}
      {records.length === 0 ? (
        <div className="dividend-empty-state">
          <Plus size={28} style={{ opacity: 0.4 }} />
          <strong>실현손익 기록이 없습니다.</strong>
          <p>위 버튼으로 첫 기록을 추가해보세요.</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="dividend-empty">필터 조건에 맞는 기록이 없습니다.</div>
      ) : (
        <>
          <div className="rg-record-list">
            {filtered.map((r) => (
              <div className="dividend-record-row" key={r.id}>
                <span className="record-date">{r.date}</span>
                <span className="record-name">{r.stockName}</span>
                <span className={`record-amount secret-value ${tone(r.amount)}`}>
                  {sc(r.amount)}
                </span>
                <button
                  aria-label={`${r.stockName} 삭제`}
                  className="record-delete"
                  type="button"
                  onClick={async () => {
                    if (await customConfirm(`${r.stockName} ${r.date} 실현손익 기록을 삭제할까요?`)) {
                      deleteRecord(r.id);
                    }
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
          <div className="dividend-summary-bar">
            <span>
              합계{' '}
              <strong>
                <span className={`secret-value ${tone(filteredTotal)}`}>{sc(filteredTotal)}</span>
              </strong>
            </span>
            <span>
              총 <strong>{filtered.length}건</strong>
              {isFiltered && <span style={{ color: '#7fa9db' }}> / {records.length}건</span>}
            </span>
          </div>
        </>
      )}

      {showAddModal && (
        <RealizedGainAddModal
          holdings={data.holdings}
          onClose={() => setShowAddModal(false)}
          onSave={(record) =>
            onDataChange({ ...data, realizedGains: [...records, record] })
          }
        />
      )}

      {showRgCsvGuide && (
        <CsvGuideModal
          columns={[
            { name: '종목코드', desc: isOverseas ? '티커 심볼 (예: AAPL, GOOGL)' : '6자리 숫자 (예: 005930)' },
            { name: '날짜', desc: 'YYYY-MM-DD' },
            { name: '금액', desc: isOverseas ? '양수=수익 / 음수(-)=손실 (USD)' : '양수=수익 / 음수(-)=손실 (원)' },
          ]}
          sample={isOverseas
            ? 'AAPL,2024-01-15,1500.00\nGOOGL,2024-02-20,-500.00'
            : '005930,2024-01-15,150000\n000660,2024-02-20,-50000'}
          note={<>헤더 행은 있어도 없어도 됩니다. 금액이 양수면 수익, 음수(-)이면 손실로 처리됩니다.<br /><span style={{ color: '#ffe082' }}>엑셀 사용 시 A열/B열/C열에 값 입력 후 반드시 CSV 형식(.csv)으로 저장하세요.</span></>}
          onClose={() => setShowRgCsvGuide(false)}
          onSelectFile={() => rgCsvInputRef.current?.click()}
        />
      )}

      {rgCsvRows && (
        <RgCsvPreviewModal
          rows={rgCsvRows}
          holdings={data.holdings}
          onConfirm={(newRecords) => {
            onDataChange({ ...data, realizedGains: [...records, ...newRecords] });
            setRgCsvRows(null);
          }}
          onClose={() => setRgCsvRows(null)}
        />
      )}
    </div>
  );
}

// ─── Growth View ──────────────────────────────────────────────────────────────

// ─── Growth 유틸리티 ───────────────────────────────────────────────────────────

// Android 뒤로가기 버튼으로 팝업이 닫히도록 history 스택 관리
function useBackButtonClose(onClose: () => void) {
  useEffect(() => {
    history.pushState({ popup: true }, '');
    const handler = () => onClose();
    window.addEventListener('popstate', handler);
    return () => {
      window.removeEventListener('popstate', handler);
      // 뒤로가기가 아닌 정상 닫기일 때 → 쌓인 history를 제거
      if (history.state?.popup) history.back();
    };
  }, []);
}

function calcInvestmentPeriod(startDateStr: string): string {
  const start = new Date(startDateStr);
  const now = new Date();
  let months = (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth());
  if (months < 0) months = 0;
  const years = Math.floor(months / 12);
  const rem = months % 12;
  if (years === 0 && rem === 0) return '1개월 미만';
  if (years === 0) return `${rem}개월`;
  if (rem === 0) return `${years}년`;
  return `${years}년 ${rem}개월`;
}

function getLatestDividendMonth(dividends: DividendRecord[]): { ym: string; label: string } | null {
  if (!dividends.length) return null;
  const months = [...new Set(dividends.map((d) => d.paidAt.slice(0, 7)))].sort().reverse();
  const ym = months[0];
  if (!ym) return null;
  const [year, month] = ym.split('-');
  return { ym, label: `${year}년 ${Number(month)}월` };
}

function computeGrowthMetrics(
  data: AppData,
  summary: AccountSummary,
  isOverseas: boolean,
  usdKrwRate: number | null,
): { totalContribution: number; totalAssets: number; returnRate: number; cumulativeDividend: number; monthlyDividend: number } {
  const rate = isOverseas && usdKrwRate != null ? usdKrwRate : 1;
  const dividends = data.dividends ?? [];
  const cumulativeDividend = dividends.reduce((s, d) => s + d.amount, 0) * rate;
  const latestMonth = getLatestDividendMonth(dividends);
  const monthlyDividend = latestMonth
    ? dividends.filter((d) => d.paidAt.startsWith(latestMonth.ym)).reduce((s, d) => s + d.amount, 0) * rate
    : 0;
  const totalAssets =
    isOverseas && usdKrwRate != null
      ? summary.totalMarketValue * usdKrwRate + data.account.cashBalance
      : summary.currentTotalAssets;
  const profitLoss = totalAssets - data.account.totalContribution;
  const returnRate =
    data.account.totalContribution > 0 ? (profitLoss / data.account.totalContribution) * 100 : 0;
  return { totalContribution: data.account.totalContribution, totalAssets, returnRate, cumulativeDividend, monthlyDividend };
}

// ─── 과녁 아이콘 (동심원 2개 + arrow.png) ────────────────────────────────────

function TargetIcon({ onClick }: { onClick?: () => void }) {
  return (
    <button
      className="growth-target-icon-btn"
      type="button"
      onClick={onClick}
      aria-label="월 배당금 목표 설정"
    >
      <img src="/aim.png" className="growth-aim-img" alt="" aria-hidden="true" />
    </button>
  );
}

// ─── 목표 금액 입력 팝업 ──────────────────────────────────────────────────────

function GoalInputPopup({
  current,
  onSave,
  onClose,
}: {
  current: number | undefined;
  onSave: (val: number) => void;
  onClose: () => void;
}) {
  useBackButtonClose(onClose);
  const [raw, setRaw] = useState(current != null ? current.toLocaleString('ko-KR') : '');

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/[^0-9]/g, '');
    if (digits === '') { setRaw(''); return; }
    setRaw(Number(digits).toLocaleString('ko-KR'));
  };

  const handleSave = () => {
    const val = Number(raw.replace(/,/g, ''));
    if (!Number.isNaN(val) && val >= 0) onSave(val);
    onClose();
  };

  return (
    <div className="goal-popup-backdrop" onClick={onClose}>
      <div className="goal-popup" onClick={(e) => e.stopPropagation()}>
        <p className="goal-popup-title">월 배당금 목표 설정</p>
        <label className="goal-popup-label">
          목표 금액
          <div className="goal-popup-input-wrap">
            <input
              className="goal-popup-input"
              type="text"
              inputMode="numeric"
              value={raw}
              placeholder="0"
              onChange={handleChange}
              autoFocus
              onKeyDown={(e) => { if (e.key === 'Enter') handleSave(); if (e.key === 'Escape') onClose(); }}
            />
            <span className="goal-popup-unit">원</span>
          </div>
        </label>
        <div className="goal-popup-actions">
          <button className="goal-popup-cancel" type="button" onClick={onClose}>취소</button>
          <button className="goal-popup-confirm" type="button" onClick={handleSave}>확인</button>
        </div>
      </div>
    </div>
  );
}

// ─── Asset Graph ─────────────────────────────────────────────────────────────

function formatAssetLabel(val: number): string {
  if (val === 0) return '0';
  const abs = Math.abs(val);
  if (abs >= 100_000_000) return `${(val / 100_000_000).toFixed(abs >= 1_000_000_000 ? 0 : 1)}억`;
  if (abs >= 10_000) return `${Math.round(val / 10_000)}만`;
  return val.toLocaleString('ko-KR');
}

function niceStep(rough: number): number {
  if (rough <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const n = rough / mag;
  if (n <= 1) return mag;
  if (n <= 2) return 2 * mag;
  if (n <= 5) return 5 * mag;
  return 10 * mag;
}

type GraphFilter = '6m' | '12m' | 'all';

// 예시 데이터 — 실데이터 없을 때 그래프 형태 미리보기용 (결정론적)
// 패턴: 초반 손실 → 수익 전환 → 중간 손실 구간 → 회복
function buildDemoSnapshots(): WeeklySnapshot[] {
  const now = new Date();
  const result: WeeklySnapshot[] = [];
  for (let i = 51; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - d.getDay() - i * 7);
    const p = 51 - i; // progress 0~51
    const totalContribution = 30_000_000 + p * 230_000;
    // 초반(p<10) 손실, p=10~28 수익, p=29~40 손실 구간, p>40 회복
    const trend = p * 310_000;
    const wave = Math.sin(p * 0.4) * 1_600_000;
    const midDip = (p >= 28 && p <= 40) ? -3_800_000 : 0;
    const totalAssets = 28_500_000 + trend + wave + midDip;
    result.push({ weekDate: d.toISOString().slice(0, 10), totalAssets, totalContribution });
  }
  return result;
}

// cubic bezier 곡선 path (부드러운 선)
function smoothLinePath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const cpx = ((prev.x + curr.x) / 2).toFixed(1);
    d += ` C${cpx},${prev.y.toFixed(1)} ${cpx},${curr.y.toFixed(1)} ${curr.x.toFixed(1)},${curr.y.toFixed(1)}`;
  }
  return d;
}

// 곡선 area path (선 + 하단 닫기)
function smoothAreaPath(pts: { x: number; y: number }[], bottom: number): string {
  const line = smoothLinePath(pts);
  const last = pts[pts.length - 1];
  const first = pts[0];
  return `${line} L${last.x.toFixed(1)},${bottom.toFixed(1)} L${first.x.toFixed(1)},${bottom.toFixed(1)} Z`;
}

// 곡선 선 위쪽 클립 path (reversed bezier)
function aboveLineClipPath(
  pts: { x: number; y: number }[],
  padL: number, padT: number, W: number, padR: number,
): string {
  const last = pts[pts.length - 1];
  let d = `M${padL},${padT} L${(W - padR).toFixed(1)},${padT} L${last.x.toFixed(1)},${last.y.toFixed(1)}`;
  const rev = [...pts].reverse();
  for (let i = 1; i < rev.length; i++) {
    const prev = rev[i - 1];
    const curr = rev[i];
    const cpx = ((prev.x + curr.x) / 2).toFixed(1);
    d += ` C${cpx},${prev.y.toFixed(1)} ${cpx},${curr.y.toFixed(1)} ${curr.x.toFixed(1)},${curr.y.toFixed(1)}`;
  }
  return d + ' Z';
}

function AssetGraph({ weeklySnapshots, currentContribution }: { weeklySnapshots: WeeklySnapshot[]; currentContribution: number }) {
  const [filter, setFilter] = useState<GraphFilter>('6m');

  const isDemo = weeklySnapshots.length < 2;
  const sourceSnapshots = useMemo(
    () => isDemo ? buildDemoSnapshots() : weeklySnapshots,
    [isDemo, weeklySnapshots],
  );

  const now = new Date();
  const filtered = (() => {
    const sorted = [...sourceSnapshots].sort((a, b) => a.weekDate.localeCompare(b.weekDate));
    if (filter === 'all') return sorted;
    const months = filter === '6m' ? 6 : 12;
    const cutoff = new Date(now);
    cutoff.setMonth(cutoff.getMonth() - months);
    const cutoffStr = cutoff.toISOString().slice(0, 10);
    return sorted.filter((s) => s.weekDate >= cutoffStr);
  })();

  const W = 320, H = 140;
  const padL = 52, padR = 10, padT = 10, padB = 26;
  const gW = W - padL - padR;
  const gH = H - padT - padB;
  const bottom = padT + gH;

  const header = (
    <div className="growth-graph-header">
      <span className="growth-graph-title">
        주단위 자산 성장 추이
        {isDemo && <span className="growth-graph-demo-badge">예시</span>}
      </span>
      <div style={{ display: 'flex', borderRadius: 8, overflow: 'hidden', border: '1px solid rgba(145,181,220,0.22)' }}>
        {(['6m', '12m', 'all'] as GraphFilter[]).map((f) => (
          <button
            key={f}
            type="button"
            style={{
              width: 46,
              padding: '4px 0',
              textAlign: 'center',
              border: 'none',
              fontSize: 12,
              fontWeight: 700,
              background: filter === f ? 'linear-gradient(135deg,#7c4dff,#00b4d8)' : 'transparent',
              color: filter === f ? '#fff' : '#7fa9db',
              cursor: 'pointer',
            }}
            onClick={() => setFilter(f)}
          >
            {f === '6m' ? '6개월' : f === '12m' ? '12개월' : '전체'}
          </button>
        ))}
      </div>
    </div>
  );

  if (filtered.length < 2) {
    return (
      <div className="growth-graph-card">
        {header}
        <div className="growth-graph-empty">표시할 데이터가 없습니다</div>
      </div>
    );
  }

  // Y축 범위: 자산값과 투입금 모두 포함
  const contribValues = filtered.map((s) => s.totalContribution ?? currentContribution);
  const allValues = [...filtered.map((s) => s.totalAssets), ...contribValues];
  const rawMin = Math.min(...allValues);
  const rawMax = Math.max(...allValues);
  const rawRange = rawMax - rawMin;
  const step = rawRange === 0
    ? niceStep((rawMax || 1_000_000) * 0.25)
    : niceStep(rawRange / 3.5);
  const yMin = Math.floor(rawMin / step) * step;
  const yMax = yMin + step * 4;

  const xScale = (i: number) =>
    filtered.length === 1 ? padL + gW / 2 : padL + (i / (filtered.length - 1)) * gW;
  const yScale = (v: number) =>
    yMax === yMin ? padT + gH / 2 : padT + (1 - (v - yMin) / (yMax - yMin)) * gH;

  const assetPts = filtered.map((s, i) => ({ x: xScale(i), y: yScale(s.totalAssets) }));
  const contribPts = filtered.map((s, i) => ({ x: xScale(i), y: yScale(s.totalContribution ?? currentContribution) }));

  const assetLinePath = smoothLinePath(assetPts);
  const assetAreaPath = smoothAreaPath(assetPts, bottom);
  const contribLinePath = smoothLinePath(contribPts);
  const contribAreaPath = smoothAreaPath(contribPts, bottom);

  // clipPath: contribution 선 위 영역 (수익 면적 마스크용)
  const aboveContribClip = aboveLineClipPath(contribPts, padL, padT, W, padR);
  // clipPath: asset 선 위 영역 (손실 면적 마스크용)
  const aboveAssetClip = aboveLineClipPath(assetPts, padL, padT, W, padR);

  const yLevels = [0, 1, 2, 3, 4].map((i) => yMin + step * i);

  // X축 레이블: 월 경계, 최소 38px 간격
  const xLabels: { x: number; label: string }[] = [];
  let lastYM = '';
  filtered.forEach((s, i) => {
    const ym = s.weekDate.slice(0, 7);
    if (ym !== lastYM) {
      const x = xScale(i);
      if (xLabels.length === 0 || x - xLabels[xLabels.length - 1].x > 38) {
        const [y, m] = ym.split('-');
        xLabels.push({ x, label: `${y.slice(2)}.${m}` });
        lastYM = ym;
      }
    }
  });

  return (
    <div className="growth-graph-card">
      {header}
      <svg className="growth-graph-private secret-value" viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', overflow: 'visible' }}>
        <defs>
          {/* 수익 면적: 파란/보라 — asset 면적을 contribution 선 위쪽으로만 클리핑 */}
          <linearGradient id="profitFillGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#7c4dff" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#7fa9db" stopOpacity="0.08" />
          </linearGradient>
          {/* 손실 면적: 하늘색 — contribution 면적을 asset 선 위쪽으로만 클리핑 */}
          <linearGradient id="lossFillGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38c8f0" stopOpacity="0.40" />
            <stop offset="100%" stopColor="#38c8f0" stopOpacity="0.08" />
          </linearGradient>
          <clipPath id="aboveContribClip">
            <path d={aboveContribClip} />
          </clipPath>
          <clipPath id="aboveAssetClip">
            <path d={aboveAssetClip} />
          </clipPath>
        </defs>
        {yLevels.map((val, i) => {
          const y = yScale(val).toFixed(1);
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(145,181,220,0.09)" strokeWidth="1" />
              <text x={padL - 5} y={parseFloat(y) + 3.5} textAnchor="end" fontSize="9" fill="rgba(145,181,220,0.55)">
                {formatAssetLabel(val)}
              </text>
            </g>
          );
        })}
        {/* 수익 면적: asset 영역을 "contribution 선 위"로 클리핑 → 두 선 사이만 노출 */}
        <path d={assetAreaPath} fill="url(#profitFillGrad)" clipPath="url(#aboveContribClip)" />
        {/* 손실 면적: contribution 영역을 "asset 선 위"로 클리핑 → 두 선 사이만 노출 */}
        <path d={contribAreaPath} fill="url(#lossFillGrad)" clipPath="url(#aboveAssetClip)" />
        {/* 투입금 점선 (밝은 하늘색) */}
        <path d={contribLinePath} fill="none" stroke="#38c8f0" strokeWidth="1.4" strokeDasharray="4 3" strokeLinejoin="round" strokeLinecap="round" opacity="0.85" />
        {/* 자산 실선 */}
        <path d={assetLinePath} fill="none" stroke="#7c4dff" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
        {xLabels.map((l, i) => (
          <text key={i} x={l.x.toFixed(1)} y={H - 5} textAnchor="middle" fontSize="9" fill="rgba(145,181,220,0.5)">
            {l.label}
          </text>
        ))}
      </svg>
      {/* 범례 */}
      <div className="growth-graph-legend">
        <span className="growth-graph-legend-item">
          <span className="growth-graph-legend-dot asset" />자산평가액
        </span>
        <span className="growth-graph-legend-item">
          <span className="growth-graph-legend-dot contrib" />총 투입금
        </span>
      </div>
      {isDemo && (
        <p className="growth-graph-demo-note">
          자산 데이터가 2주 이상 쌓이면 실제 그래프로 자동 전환됩니다. 앱을 저장할 때마다 주간 스냅샷이 기록됩니다.
        </p>
      )}
    </div>
  );
}

// ─── Growth Summary Tab ───────────────────────────────────────────────────────

function GrowthSummaryTab({
  data,
  summary,
  onDataChange,
}: {
  data: AppData;
  summary: AccountSummary;
  onDataChange: (data: AppData) => void;
}) {
  const { isOverseas, usdKrwRate } = useCurrency();

  // 성장탭은 항상 원화(KRW) 기준으로 표시
  const krw = (v: number) => `${Math.round(v).toLocaleString('ko-KR')}원`;

  const [dateInput, setDateInput] = useState(data.investmentStartDate ?? '');
  const dateInputRef = useRef<HTMLInputElement>(null);

  const [showGoalPopup, setShowGoalPopup] = useState(false);

  const { totalContribution, totalAssets, returnRate, cumulativeDividend, monthlyDividend } =
    computeGrowthMetrics(data, summary, isOverseas, usdKrwRate);
  const latestMonth = getLatestDividendMonth(data.dividends ?? []);
  const returnSign = returnRate > 0 ? '+' : '';

  const goal = data.monthlyDividendGoal ?? 0;
  const targetPercent = goal > 0 ? Math.min((monthlyDividend / goal) * 100, 100) : 0;
  const remaining = goal > 0 ? Math.max(goal - monthlyDividend, 0) : 0;
  const achieved = goal > 0 && monthlyDividend >= goal;

  const rate = isOverseas && usdKrwRate != null ? usdKrwRate : 1;
  const { bestMonthlyAmount, bestMonthLabel } = useMemo(() => {
    const dividends = data.dividends ?? [];
    if (dividends.length === 0) return { bestMonthlyAmount: 0, bestMonthLabel: null };
    const monthMap: Record<string, number> = {};
    for (const d of dividends) {
      const ym = d.paidAt.slice(0, 7);
      monthMap[ym] = (monthMap[ym] ?? 0) + d.amount;
    }
    const best = Object.entries(monthMap).reduce((a, b) => b[1] > a[1] ? b : a);
    return {
      bestMonthlyAmount: best[1] * rate,
      bestMonthLabel: best[0].replace('-', '.'),
    };
  }, [data.dividends, rate]);


  return (
    <div className="growth-summary-content">

      {/* ── 투자 기간 카드 ── */}
      <div className="growth-period-card">
        <div className="growth-period-row">
          <span className="growth-period-label">투자 시작일</span>
          <input
            ref={dateInputRef}
            className="growth-date-input-hidden"
            type="date"
            value={dateInput}
            onChange={(e) => { setDateInput(e.target.value); if (e.target.value) { onDataChange({ ...data, investmentStartDate: e.target.value }); } }}
            onBlur={() => {}}
          />
          <button className="growth-period-value-btn" type="button" onClick={() => {
            setDateInput(data.investmentStartDate ?? '');
            setTimeout(() => { dateInputRef.current?.showPicker?.(); }, 0);
          }}>
            {data.investmentStartDate ? data.investmentStartDate.replace(/-/g, '.') : '날짜 설정'}
            <Pencil size={13} />
          </button>
        </div>
        <div className="growth-period-row">
          <span className="growth-period-label">투자 기간</span>
          <span className="growth-period-duration">
            {data.investmentStartDate ? `${calcInvestmentPeriod(data.investmentStartDate)} 운용 중` : '—'}
          </span>
        </div>
      </div>

      {/* ── 핵심 지표 (상단) ── */}
      <div className="growth-metrics-grid">

        <div className="growth-metric-card">
          <span className="growth-metric-label">총 투입금</span>
          <strong className="growth-metric-value secret-value">{krw(totalContribution)}</strong>
        </div>

        <div className="growth-metric-card">
          <span className="growth-metric-label">자산평가액</span>
          <strong className="growth-metric-value secret-value">{krw(totalAssets)}</strong>
        </div>

        <div className="growth-metric-card growth-metric-full">
          <span className="growth-metric-label">총 수익률</span>
          <strong className={`growth-return-rate secret-value${returnRate > 0 ? ' gain' : returnRate < 0 ? ' loss' : ''}`}>
            {returnSign}{returnRate.toFixed(2)}%
          </strong>
        </div>

      </div>

      {/* ── 자산 추이 그래프 ── */}
      <AssetGraph weeklySnapshots={data.weeklySnapshots ?? []} currentContribution={totalContribution} />

      {/* ── 배당금 지표 (하단) ── */}
      <div className="growth-metrics-grid">

        <div className="growth-metric-card">
          <span className="growth-metric-label">누적 배당금</span>
          <strong className="growth-metric-value secret-value">{krw(cumulativeDividend)}</strong>
        </div>

        <div className="growth-metric-card">
          <span className="growth-metric-label">월 배당금{latestMonth && <span className="growth-metric-month">({latestMonth.label})</span>}</span>
          <strong className="growth-metric-value secret-value">{krw(monthlyDividend)}</strong>
        </div>

      </div>

      {/* ── 월 배당금 최고기록 ── */}
      <div className="growth-target-card">
        <div className="growth-target-body">
          <div className="growth-trophy-icon">
            <img src="/medal.png" className="growth-medal-img" alt="최고기록" />
          </div>
          <div className="growth-target-right">
            <div className="growth-target-title-row">
              <span className="growth-target-title">월 배당금 최고기록</span>
              {bestMonthLabel && (
                <span className="growth-record-month secret-value">{bestMonthLabel}</span>
              )}
            </div>
            <span className="growth-record-amount secret-value">
              {bestMonthlyAmount > 0 ? `${Math.round(bestMonthlyAmount).toLocaleString('ko-KR')}원` : '기록 없음'}
            </span>
          </div>
        </div>
      </div>

      {/* ── 월 배당금 목표 ── */}
      <div className="growth-target-card">
        <div className="growth-target-body">

          {/* 과녁 (클릭 → 팝업) */}
          <TargetIcon onClick={() => setShowGoalPopup(true)} />

          {/* 오른쪽 콘텐츠 */}
          <div className="growth-target-right">

            {/* 제목 + 목표 금액 */}
            <div className="growth-target-title-row">
              <span className="growth-target-title">월 배당금 목표</span>
              <span
                className="growth-target-goal-amount secret-value"
                onClick={() => setShowGoalPopup(true)}
                style={{ cursor: 'pointer' }}
              >
                {goal > 0 ? `${goal.toLocaleString('ko-KR')}원` : '목표 설정'}
              </span>
            </div>

            {/* 가로 바 게이지 */}
            <div className="growth-bar-wrap secret-value">
              <div className="growth-bar-track">
                <div className="growth-bar-fill" style={{ width: `${targetPercent}%` }} />
              </div>
              <span className="growth-bar-pct">{Math.round(targetPercent)}%</span>
            </div>

            {/* 달성까지 */}
            <div className="growth-remaining">
              {achieved ? (
                <span className="growth-remaining-done">목표 달성!</span>
              ) : (
                <>
                  <span className="growth-remaining-label">달성까지</span>
                  <span className="growth-remaining-amount secret-value">
                    +{goal > 0 ? remaining.toLocaleString('ko-KR') : '—'}원
                  </span>
                </>
              )}
            </div>

          </div>
        </div>
      </div>

      {/* 목표 금액 입력 팝업 */}
      {showGoalPopup && (
        <GoalInputPopup
          current={data.monthlyDividendGoal}
          onSave={(val) => onDataChange({ ...data, monthlyDividendGoal: val })}
          onClose={() => setShowGoalPopup(false)}
        />
      )}

    </div>
  );
}

// ─── Year Record Popup (add/edit) ─────────────────────────────────────────────

function YearRecordPopup({
  initial,
  existingYears,
  onSave,
  onDelete,
  onClose,
}: {
  initial?: YearRecord;
  existingYears: number[];
  onSave: (r: YearRecord) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  useBackButtonClose(onClose);
  const isEdit = !!initial;
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(initial?.year ?? currentYear - 1);
  const [date, setDate] = useState(initial?.date ?? `${initial?.year ?? currentYear - 1}-12-31`);
  const [contrib, setContrib] = useState(initial ? Math.round(initial.totalContribution).toLocaleString('ko-KR') : '');
  const [assets, setAssets] = useState(initial ? Math.round(initial.totalAssets).toLocaleString('ko-KR') : '');
  const [cumDiv, setCumDiv] = useState(initial ? Math.round(initial.cumulativeDividend).toLocaleString('ko-KR') : '');
  const [monDiv, setMonDiv] = useState(initial ? Math.round(initial.monthlyDividend).toLocaleString('ko-KR') : '');

  const parseKrw = (v: string) => parseFloat(v.replace(/,/g, '')) || 0;
  const commaInput = (setter: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/[^0-9]/g, '');
    setter(raw ? parseInt(raw, 10).toLocaleString('ko-KR') : '');
  };

  const tc = parseKrw(contrib);
  const ta = parseKrw(assets);
  const returnRate = tc > 0 ? ((ta - tc) / tc) * 100 : 0;

  const yearConflict = !isEdit && existingYears.includes(year);

  const handleSave = () => {
    if (!tc || !ta) return;
    onSave({ year, date, isManual: true, totalContribution: tc, totalAssets: ta, returnRate, cumulativeDividend: parseKrw(cumDiv), monthlyDividend: parseKrw(monDiv) });
  };

  return (
    <div className="goal-popup-backdrop" onClick={onClose}>
      <div className="goal-popup year-record-popup" onClick={(e) => e.stopPropagation()}>
        <div className="goal-popup-title">{isEdit ? `${initial!.year}년 기록 수정` : '연도 추가'}</div>

        <div className="yr-field-group">
          {!isEdit && (
            <div className="yr-field">
              <label className="yr-label">연도</label>
              <select
                className="yr-select"
                value={year}
                onChange={(e) => {
                  const y = parseInt(e.target.value, 10);
                  setYear(y);
                  setDate(`${y}-12-31`);
                }}
              >
                {Array.from({ length: 20 }, (_, i) => currentYear - 1 - i).map((y) => (
                  <option key={y} value={y}>{y}년</option>
                ))}
              </select>
              {yearConflict && <span className="yr-conflict">이미 해당 연도 기록이 있습니다.</span>}
            </div>
          )}
          <div className="yr-field">
            <label className="yr-label">기준 날짜</label>
            <input className="yr-date-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="yr-field">
            <label className="yr-label">총 투입금 (원)</label>
            <input className="yr-input" type="text" inputMode="numeric" value={contrib} onChange={commaInput(setContrib)} placeholder="0" />
          </div>
          <div className="yr-field">
            <label className="yr-label">자산평가액 (원)</label>
            <input className="yr-input" type="text" inputMode="numeric" value={assets} onChange={commaInput(setAssets)} placeholder="0" />
          </div>
          <div className="yr-field">
            <label className="yr-label">총 수익률 (자동계산)</label>
            <div className={`yr-readonly${returnRate > 0 ? ' gain' : returnRate < 0 ? ' loss' : ''}`}>
              {tc > 0 ? `${returnRate > 0 ? '+' : ''}${returnRate.toFixed(2)}%` : '—'}
            </div>
          </div>
          <div className="yr-field">
            <label className="yr-label">누적 배당금 (원)</label>
            <input className="yr-input" type="text" inputMode="numeric" value={cumDiv} onChange={commaInput(setCumDiv)} placeholder="0" />
          </div>
          <div className="yr-field">
            <label className="yr-label">월 배당금 (원)</label>
            <input className="yr-input" type="text" inputMode="numeric" value={monDiv} onChange={commaInput(setMonDiv)} placeholder="0" />
          </div>
        </div>

        <div className="goal-popup-actions yr-actions">
          {onDelete && (
            <button
              className="yr-delete-btn"
              type="button"
              onClick={async () => {
                if (await customConfirm(`${initial!.year}년 기록을 삭제할까요?`)) onDelete();
              }}
            >
              삭제
            </button>
          )}
          <div className="yr-actions-right">
            <button className="goal-popup-cancel" type="button" onClick={onClose}>취소</button>
            <button
              className="goal-popup-confirm"
              type="button"
              onClick={handleSave}
              disabled={!tc || !ta || yearConflict}
            >
              저장
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Growth Records Tab ───────────────────────────────────────────────────────

function GrowthRecordsTab({
  data,
  onDataChange,
}: {
  data: AppData;
  onDataChange: (d: AppData) => void;
}) {
  const [editTarget, setEditTarget] = useState<YearRecord | null>(null);
  const [showAdd, setShowAdd] = useState(false);

  const yearRecords = [...(data.yearRecords ?? [])].sort((a, b) => b.year - a.year);
  const latestYear = yearRecords[0]?.year ?? null;
  const [expandedYears, setExpandedYears] = useState<Set<number>>(() =>
    latestYear != null ? new Set([latestYear]) : new Set()
  );

  const krw = (v: number) => `${Math.round(v).toLocaleString('ko-KR')}원`;

  const dateLabel = (r: YearRecord) => {
    const [, m, d] = r.date.split('-');
    return `${parseInt(m)}/${parseInt(d)} 기준`;
  };

  const toggleYear = (year: number) => {
    setExpandedYears((prev) => {
      const next = new Set(prev);
      if (next.has(year)) next.delete(year); else next.add(year);
      return next;
    });
  };

  const saveRecord = (record: YearRecord) => {
    const list = data.yearRecords ?? [];
    const idx = list.findIndex((r) => r.year === record.year);
    const updated = idx >= 0 ? list.map((r, i) => (i === idx ? record : r)) : [...list, record];
    onDataChange({ ...data, yearRecords: updated.sort((a, b) => b.year - a.year) });
    setEditTarget(null);
    setShowAdd(false);
  };

  const deleteRecord = (year: number) => {
    onDataChange({ ...data, yearRecords: (data.yearRecords ?? []).filter((r) => r.year !== year) });
    setEditTarget(null);
  };

  return (
    <div className="growth-records-content">
      {yearRecords.length === 0 ? (
        <div className="growth-records-empty">
          <p className="growth-records-empty-title">아직 연간 기록이 없습니다</p>
          <p className="growth-records-empty-sub">앱을 사용할수록 자동으로 쌓입니다.<br />지금 직접 추가할 수도 있어요.</p>
          <button className="growth-add-record-btn" type="button" onClick={() => setShowAdd(true)}>+ 직접 추가</button>
        </div>
      ) : (
        <>
          {yearRecords.map((record) => {
            const isExpanded = expandedYears.has(record.year);
            return (
              <div key={record.year} className="growth-year-card">
                {/* 헤더 — 항상 표시, 클릭으로 토글 */}
                <div className="growth-year-header" onClick={() => toggleYear(record.year)} style={{ cursor: 'pointer' }}>
                  <div className="growth-year-title-row">
                    <span className="growth-year-title">{record.year}년</span>
                    <span className="growth-year-date">({dateLabel(record)})</span>
                    {record.isManual && <span className="growth-year-manual-badge">수동</span>}
                  </div>
                  <div className="growth-year-header-right">
                    {!isExpanded && (
                      <span className="growth-year-preview-value secret-value">{krw(record.totalAssets)}</span>
                    )}
                    <span className={`growth-year-chevron${isExpanded ? ' open' : ''}`}>›</span>
                  </div>
                </div>

                {/* 상세 — 펼쳤을 때만 표시 */}
                {isExpanded && (
                  <>
                    <div className="growth-year-metrics">
                      <div className="growth-year-metric">
                        <span className="growth-year-metric-label">총 투입금</span>
                        <span className="growth-year-metric-value secret-value">{krw(record.totalContribution)}</span>
                      </div>
                      <div className="growth-year-metric">
                        <span className="growth-year-metric-label">자산평가액</span>
                        <span className="growth-year-metric-value secret-value">{krw(record.totalAssets)}</span>
                      </div>
                      <div className="growth-year-metric growth-year-metric-full">
                        <span className="growth-year-metric-label">총 수익률</span>
                        <span className={`growth-year-metric-value secret-value${record.returnRate > 0 ? ' gain' : record.returnRate < 0 ? ' loss' : ''}`}>
                          {record.returnRate > 0 ? '+' : ''}{record.returnRate.toFixed(2)}%
                        </span>
                      </div>
                      <div className="growth-year-metric">
                        <span className="growth-year-metric-label">누적 배당금</span>
                        <span className="growth-year-metric-value secret-value">{krw(record.cumulativeDividend)}</span>
                      </div>
                      <div className="growth-year-metric">
                        <span className="growth-year-metric-label">월 배당금</span>
                        <span className="growth-year-metric-value secret-value">{krw(record.monthlyDividend)}</span>
                      </div>
                    </div>
                    <div className="growth-year-edit-row">
                      <button className="growth-year-edit-btn" type="button" onClick={(e) => { e.stopPropagation(); setEditTarget(record); }}>수정</button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
          <button className="growth-add-record-btn" type="button" onClick={() => setShowAdd(true)}>+ 연도 추가</button>
        </>
      )}

      {editTarget && (
        <YearRecordPopup
          initial={editTarget}
          existingYears={(data.yearRecords ?? []).map((r) => r.year)}
          onSave={saveRecord}
          onDelete={() => deleteRecord(editTarget.year)}
          onClose={() => setEditTarget(null)}
        />
      )}
      {showAdd && (
        <YearRecordPopup
          existingYears={(data.yearRecords ?? []).map((r) => r.year)}
          onSave={saveRecord}
          onClose={() => setShowAdd(false)}
        />
      )}
    </div>
  );
}

function GrowthView({
  data,
  summary,
  onDataChange,
}: {
  data: AppData;
  summary: AccountSummary;
  onDataChange: (data: AppData) => void;
}) {
  const [tab, setTab] = useState<'summary' | 'records'>('summary');

  return (
    <div className="dividend-view">
      <div className="dividend-tabs">
        <button
          className={`dividend-tab-btn${tab === 'summary' ? ' active' : ''}`}
          type="button"
          onClick={() => setTab('summary')}
        >
          요약
        </button>
        <button
          className={`dividend-tab-btn${tab === 'records' ? ' active' : ''}`}
          type="button"
          onClick={() => setTab('records')}
        >
          기록
        </button>
      </div>

      {tab === 'summary' && <GrowthSummaryTab data={data} summary={summary} onDataChange={onDataChange} />}
      {tab === 'records' && <GrowthRecordsTab data={data} onDataChange={onDataChange} />}
    </div>
  );
}

// ─── Dividend Add Modal ───────────────────────────────────────────────────────

function DividendAddModal({
  holdings,
  onClose,
  onSave,
}: {
  holdings: Holding[];
  onClose: () => void;
  onSave: (record: DividendRecord) => void;
}) {
  useBackButtonClose(onClose);
  const { isOverseas } = useCurrency();
  const market: AccountMode = isOverseas ? 'overseas' : 'domestic';
  const today = new Date().toISOString().slice(0, 10);
  const [stockInput, setStockInput] = useState('');
  const [stockCode, setStockCode] = useState('');
  const [stockName, setStockName] = useState('');
  const [paidAt, setPaidAt] = useState(today);
  const [amountStr, setAmountStr] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);
  const [selectedFromDropdown, setSelectedFromDropdown] = useState(false);
  const [busy, setBusy] = useState(false);
  const comboRef = useRef<HTMLDivElement>(null);

  const filtered = holdings.filter(
    (h) =>
      h.name.includes(stockInput) || h.code.includes(stockInput),
  );

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (comboRef.current && !comboRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const selectHolding = (h: Holding) => {
    setStockInput(h.name);
    setStockCode(h.code);
    setStockName(h.name);
    setShowDropdown(false);
    setSelectedFromDropdown(true);
  };

  const handleStockChange = (val: string) => {
    setStockInput(val);
    setStockCode('');
    setStockName('');
    setShowDropdown(true);
    setSelectedFromDropdown(false);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const amount = parseNumberFromCommas(amountStr);
    if (!stockInput.trim()) {
      alert('종목을 입력해주세요.');
      return;
    }
    if (amount <= 0) {
      alert('배당금액을 입력해주세요.');
      return;
    }

    let resolvedCode = stockCode || stockInput.trim();
    let resolvedName = stockName || stockInput.trim();

    if (!selectedFromDropdown) {
      setBusy(true);
      try {
        const quote = await fetchQuote(stockInput.trim(), market);
        resolvedCode = quote.code;
        resolvedName = quote.name;
      } catch {
        // 조회 실패 시 입력값 그대로 사용
      } finally {
        setBusy(false);
      }
    }

    const record: DividendRecord = {
      id: crypto.randomUUID(),
      stockCode: resolvedCode,
      stockName: resolvedName,
      paidAt,
      amount,
    };
    onSave(record);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <form className="modal dividend-add-modal" onSubmit={handleSave}>
        <div className="modal-title">
          <strong>배당 기록 추가</strong>
          <button aria-label="닫기" type="button" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <label>
          종목
          <div className="combo-input-wrap" ref={comboRef}>
            <input
              autoComplete="off"
              placeholder="종목명 또는 코드 입력"
              value={stockInput}
              onFocus={() => setShowDropdown(true)}
              onChange={(e) => handleStockChange(e.target.value)}
            />
            {showDropdown && filtered.length > 0 && (
              <div className="combo-dropdown">
                {filtered.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => selectHolding(h)}
                  >
                    <span className="combo-name">{h.name}</span>
                    <span className="combo-code">{h.code}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </label>

        <label>
          지급일
          <input
            required
            type="date"
            value={paidAt}
            onChange={(e) => setPaidAt(e.target.value)}
          />
        </label>

        <label>
          {isOverseas ? '배당금액 (USD)' : '배당금액'}
          <input
            inputMode="decimal"
            placeholder={isOverseas ? '예: 150.00' : '예: 150,000'}
            value={amountStr}
            onChange={(e) => isOverseas
              ? setAmountStr(e.target.value.replace(/[^0-9.]/g, ''))
              : setAmountStr(formatNumberWithCommas(e.target.value))
            }
          />
        </label>

        <button className="primary-button" disabled={busy} type="submit">
          <Save size={17} />
          {busy ? '종목 확인 중…' : '저장'}
        </button>
      </form>
    </div>
  );
}

// ─── Dividend View ────────────────────────────────────────────────────────────

function DividendView({
  data,
  onDataChange,
}: {
  data: AppData;
  onDataChange: (data: AppData) => void;
}) {
  const [tab, setTab] = useState<'summary' | 'records'>('summary');
  const [showAddModal, setShowAddModal] = useState(false);
  const dividends = data.dividends ?? [];

  const saveDividends = (next: DividendRecord[]) =>
    onDataChange({ ...data, dividends: next });

  const handleBulkAdd = (records: DividendRecord[]) => {
    saveDividends([...dividends, ...records]);
  };

  return (
    <div className="dividend-view">
      <div className="dividend-tabs">
        <button
          className={`dividend-tab-btn${tab === 'summary' ? ' active' : ''}`}
          type="button"
          onClick={() => setTab('summary')}
        >
          요약
        </button>
        <button
          className={`dividend-tab-btn${tab === 'records' ? ' active' : ''}`}
          type="button"
          onClick={() => setTab('records')}
        >
          기록
        </button>
      </div>

      {tab === 'summary' && (
        <DividendSummaryTab
          dividends={dividends}
          holdings={data.holdings}
          onOpenAdd={() => setShowAddModal(true)}
        />
      )}
      {tab === 'records' && (
        <DividendRecordsTab
          dividends={dividends}
          holdings={data.holdings}
          onOpenAdd={() => setShowAddModal(true)}
          onDelete={(id) => saveDividends(dividends.filter((d) => d.id !== id))}
          onBulkAdd={handleBulkAdd}
        />
      )}

      {showAddModal && (
        <DividendAddModal
          holdings={data.holdings}
          onClose={() => setShowAddModal(false)}
          onSave={(record) => saveDividends([...dividends, record])}
        />
      )}
    </div>
  );
}

// ─── Dividend Summary Tab ─────────────────────────────────────────────────────

function DividendSummaryTab({
  dividends,
  holdings,
  onOpenAdd,
}: {
  dividends: DividendRecord[];
  holdings: Holding[];
  onOpenAdd: () => void;
}) {
  const { c, sc, isOverseas } = useCurrency();
  const today = new Date();
  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth() + 1;

  // 예상 배당금 상태는 App이 아니라 이 화면에서만 관리한다.
  const [estimatedNextMonthTotal, setEstimatedNextMonthTotal] = useState<number | null>(null);
  const [estimatedSource, setEstimatedSource] = useState('none');
  const [estimatedLoading, setEstimatedLoading] = useState(holdings.length > 0);

  useEffect(() => {
    if (holdings.length === 0) {
      setEstimatedNextMonthTotal(0);
      setEstimatedSource('none');
      setEstimatedLoading(false);
      return;
    }

    let cancelled = false;
    setEstimatedLoading(true);
    const market: AccountMode = isOverseas ? 'overseas' : 'domestic';

    calculateDividendEstimate(holdings, dividends, market).then((result) => {
      if (cancelled) return;
      setEstimatedNextMonthTotal(result.total);
      setEstimatedSource(result.source);
      setEstimatedLoading(false);
    }).catch(() => {
      if (!cancelled) setEstimatedLoading(false);
    });

    return () => { cancelled = true; };
  }, [holdings, dividends, isOverseas]);

  // 누적 배당금
  const totalAll = dividends.reduce((sum, d) => sum + d.amount, 0);

  // 전년도 합계
  const prevYear = currentYear - 1;
  const prevYearTotal = dividends
    .filter((d) => d.paidAt.startsWith(String(prevYear)))
    .reduce((sum, d) => sum + d.amount, 0);

  // 올해 (예상) = 최근 12개월 평균 배당금 × 12
  const twelveMonthsAgo = new Date(currentYear, currentMonth - 13, 1);
  const recent12Total = dividends
    .filter((d) => new Date(d.paidAt) >= twelveMonthsAgo)
    .reduce((sum, d) => sum + d.amount, 0);
  const monthlyAvg = Math.round(recent12Total / 12);
  const thisYearEstimated = monthlyAvg * 12;

  // 올해 실제 배당금 (연도 합계)
  const thisYearActual = dividends
    .filter((d) => d.paidAt.startsWith(String(currentYear)))
    .reduce((sum, d) => sum + d.amount, 0);

  // 실제/예상 토글 (기본: 실제)
  const [thisYearMode, setThisYearMode] = useState<'actual' | 'estimated'>('actual');

  // 예상 배당금 설명 팝업 state
  const [showEstInfo, setShowEstInfo] = useState(false);
  const estInfoRef = useRef<HTMLDivElement>(null);
  const estBtnRef = useRef<HTMLButtonElement>(null);
  const { popupStyle: estPopupStyle, arrowX: estArrowX, placement: estPlacement } =
    useSmartPopup(estBtnRef, showEstInfo, { minWidth: 180 });

  useEffect(() => {
    if (!showEstInfo) return;
    const onDown = (e: MouseEvent) => {
      if (
        estInfoRef.current && !estInfoRef.current.contains(e.target as Node) &&
        estBtnRef.current && !estBtnRef.current.contains(e.target as Node)
      ) {
        setShowEstInfo(false);
      }
    };
    const onScroll = () => setShowEstInfo(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [showEstInfo]);

  // 이번달 배당 요약 state
  const [selYear, setSelYear] = useState(currentYear);
  const [selMonth, setSelMonth] = useState(currentMonth);

  const selMonthTotal = dividends
    .filter((d) => {
      const [y, m] = d.paidAt.split('-').map(Number);
      return y === selYear && m === selMonth;
    })
    .reduce((sum, d) => sum + d.amount, 0);

  const prevMonthDate = new Date(selYear, selMonth - 2, 1);
  const prevMonthTotal = dividends
    .filter((d) => {
      const [y, m] = d.paidAt.split('-').map(Number);
      return y === prevMonthDate.getFullYear() && m === prevMonthDate.getMonth() + 1;
    })
    .reduce((sum, d) => sum + d.amount, 0);

  const monthDiff = selMonthTotal - prevMonthTotal;

  // 월별 막대차트 데이터 (6/12개월 스위칭)
  const [chartMonths, setChartMonths] = useState<6 | 12>(6);
  const [selectedBar, setSelectedBar] = useState<number | null>(null);
  const chartData: { label: string; year: number; month: number; total: number; isEstimated?: boolean }[] = [];
  for (let i = chartMonths - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const total = dividends
      .filter((rec) => {
        const [ry, rm] = rec.paidAt.split('-').map(Number);
        return ry === y && rm === m;
      })
      .reduce((sum, rec) => sum + rec.amount, 0);
    chartData.push({ label: `${m}월`, year: y, month: m, total });
  }
  // 다음달 예상 bar 추가
  {
    const nextMonthDate = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    const ny = nextMonthDate.getFullYear();
    const nm = nextMonthDate.getMonth() + 1;
    chartData.push({
      label: `${nm}월`,
      year: ny,
      month: nm,
      total: estimatedNextMonthTotal ?? 0,
      isEstimated: true,
    });
  }

  const chartMax = Math.max(...chartData.map((m) => m.total), 1);

  const estimatedSourceLabel = (() => {
    if (estimatedSource === 'recent-3m-average') return '최근 3개월 실제 수령액 평균 (대체 계산)';
    if (estimatedSource === 'unavailable' || estimatedSource === 'none') return '외부 자료 조회 실패 · 예상액 산출 불가';
    if (estimatedSource === 'mixed') return '복수 외부 자료출처 (성공)';
    if (estimatedSource === 'mixed-fallback') return '외부 자료 조회 + 최근 배당기록 대체 계산';
    if (estimatedSource === 'yahoo') return 'Yahoo Finance (성공)';
    if (estimatedSource === 'etf-explorer') return 'ETF Explorer (성공)';
    const officialManagers: Record<string, string> = {
      'rise-official': 'RISE 공식 홈페이지',
      'sol-official': 'SOL 공식 홈페이지',
      'tiger-official': 'TIGER 공식 홈페이지',
      'kodex-official': 'KODEX 공식 홈페이지',
      'ace-official': 'ACE 공식 홈페이지',
    };
    if (officialManagers[estimatedSource]) return `${officialManagers[estimatedSource]} (성공)`;
    return `${estimatedSource} (성공)`;
  })();

  // TOP5 state
  const [top5Period, setTop5Period] = useState(12);
  const top5Cutoff = new Date(today);
  top5Cutoff.setMonth(top5Cutoff.getMonth() - top5Period);
  const top5CutoffStr = top5Cutoff.toISOString().slice(0, 10);

  const top5Map: Record<string, { name: string; total: number }> = {};
  dividends
    .filter((d) => d.paidAt >= top5CutoffStr)
    .forEach((d) => {
      if (!top5Map[d.stockCode]) top5Map[d.stockCode] = { name: d.stockName, total: 0 };
      top5Map[d.stockCode].total += d.amount;
    });
  const top5 = Object.entries(top5Map)
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, 5);
  const top5Max = top5.length > 0 ? top5[0][1].total : 1;

  // 연도 옵션 (최근 3년)
  const yearOptions = [currentYear, currentYear - 1, currentYear - 2];

  return (
    <div className="dividend-summary-content">
      {/* 1. 누적 배당금 카드 */}
      <div className="dividend-total-card">
        <div className="dividend-stat-label">누적 배당금 합계</div>
        <div className="dividend-stat-value-xl secret-value">{c(totalAll)}</div>
        <div className="dividend-stat-sub">총 {dividends.length}건</div>
      </div>

      {/* 2. 전년도 / 올해 카드 */}
      <div className="dividend-section">
        <div style={{ display: 'flex', padding: '13px 0' }}>
          {/* 왼쪽 */}
          <div style={{ flex: 1, textAlign: 'center', borderRight: '1px solid rgba(145,181,220,0.15)', paddingRight: 8 }}>
            <div className="dividend-stat-label">{prevYear}년(실제)</div>
            <div className="dividend-stat-value"><span className="secret-value">{c(prevYearTotal)}</span></div>
          </div>
          {/* 오른쪽: 토글은 absolute로 위에 얹음, ⓘ는 텍스트 끝에 absolute */}
          <div style={{ flex: 1, textAlign: 'center', paddingLeft: 8, position: 'relative' }}>
            <button
              type="button"
              role="switch"
              aria-checked={thisYearMode === 'estimated'}
              onClick={() => { setThisYearMode((m) => m === 'actual' ? 'estimated' : 'actual'); setShowEstInfo(false); }}
              className="year-mode-toggle"
              style={{ position: 'absolute', top: -20, left: '50%', transform: 'translateX(-50%)' }}
              aria-label="실제/예상 전환"
            />
            {/* 텍스트만 중앙정렬, ⓘ는 inline-block 텍스트 끝에 absolute */}
            <div className="dividend-stat-label" style={{ textAlign: 'center' }}>
              <span style={{ position: 'relative', display: 'inline-block' }}>
                {currentYear}년({thisYearMode === 'actual' ? '실제' : '예상'})
                <div
                  className="est-info-wrap"
                  ref={estInfoRef}
                  style={{
                    position: 'absolute',
                    left: '100%',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    marginLeft: 3,
                    visibility: thisYearMode === 'actual' ? 'hidden' : 'visible',
                  }}
                >
                  <button
                    type="button"
                    ref={estBtnRef}
                    className="est-info-btn"
                    onClick={() => setShowEstInfo((v) => !v)}
                    aria-label="예상 배당금 계산 방식"
                  >
                    ⓘ
                  </button>
                </div>
              </span>
            </div>
            <div className="dividend-stat-value">
              <span className="secret-value">
                {c(thisYearMode === 'actual' ? thisYearActual : thisYearEstimated)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ⓘ 예상 배당금 팝업 — transform 조상 밖에서 렌더링해야 position:fixed가 뷰포트 기준으로 작동 */}
      {showEstInfo && (
        <div
          className="est-info-popup"
          data-placement={estPlacement}
          style={{ ...estPopupStyle, '--arrow-x': `${estArrowX}px` } as React.CSSProperties}
        >
          최근 12개월 평균 배당금 × 12
          <br />
          <span className="est-info-calc">{c(monthlyAvg)} × 12</span>
        </div>
      )}

      {/* 3. 월별 배당금 추이 SVG 막대차트 */}
      <div className="dividend-section">
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
          <span className="dividend-stat-label" style={{ marginBottom: 0, flex: 1 }}>월별 배당금 추이</span>
          <div style={{
            display: 'flex',
            borderRadius: 8,
            overflow: 'hidden',
            border: '1px solid rgba(145,181,220,0.22)',
          }}>
            {([6, 12] as const).map((n) => (
              <button
                key={n}
                type="button"
                style={{
                  width: 52,
                  padding: '4px 0',
                  textAlign: 'center',
                  border: 'none',
                  fontSize: 12,
                  fontWeight: 700,
                  background: chartMonths === n ? 'linear-gradient(135deg,#7c4dff,#00b4d8)' : 'transparent',
                  color: chartMonths === n ? '#fff' : '#7fa9db',
                  cursor: 'pointer',
                }}
                onClick={() => setChartMonths(n)}
              >
                {n}개월
              </button>
            ))}
          </div>
        </div>
        <div className="dividend-chart-wrap">
          <svg
            viewBox="0 0 520 190"
            preserveAspectRatio="xMidYMid meet"
            style={{ width: '100%', height: 'auto', display: 'block', WebkitTapHighlightColor: 'transparent', userSelect: 'none', WebkitUserSelect: 'none' }}
          >
            <defs>
              <linearGradient id="barGrad" x1="0" y1="0" x2="520" y2="0" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#7c4dff" />
                <stop offset="100%" stopColor="#00b4d8" />
              </linearGradient>
            </defs>
            {chartData.map((item, idx) => {
              const chartH = 100;
              // 다음달 포함으로 barW 계산: chartMonths + 1개
              const totalBars = chartData.length;
              const barW = chartMonths === 6 ? Math.floor(520 / (totalBars + 1) - 4) : Math.floor(520 / (totalBars + 1) - 2);
              const gap = (520 - totalBars * barW) / (totalBars + 1);
              const x = gap + idx * (barW + gap);
              const cx = x + barW / 2;
              const barH = item.total > 0 ? Math.max(4, (item.total / chartMax) * chartH) : 2;
              const barY = 140 - barH;
              const isSelected = selectedBar === idx;

              const barFill = item.isEstimated ? '#a8e6a3' : 'url(#barGrad)';
              const barOpacity = item.isEstimated ? 0.9 : (item.total === 0 ? 0.25 : isSelected ? 1 : 0.85);

              return (
                <g
                  key={`${item.year}-${item.month}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => {
                    setSelectedBar((prev) => (prev === idx ? null : idx));
                  }}
                >
                  {/* 터치 영역 확장용 투명 rect */}
                  <rect x={x} y={0} width={barW} height={160} fill="transparent" />
                  <rect
                    x={x}
                    y={barY}
                    width={barW}
                    height={barH}
                    fill={barFill}
                    opacity={barOpacity}
                  />
                  <text
                    x={cx}
                    y={162}
                    textAnchor="middle"
                    fill={item.isEstimated ? '#7aaa7a' : (isSelected ? '#c9e0ff' : '#6a88aa')}
                    fontSize="15"
                    fontWeight={isSelected ? '700' : '400'}
                    style={{ pointerEvents: 'none' }}
                  >
                    {item.label}
                  </text>
                </g>
              );
            })}
            <line x1="0" y1="140" x2="520" y2="140" stroke="rgba(145,181,220,0.12)" strokeWidth="1" />
            {/* 말풍선: 모든 막대 위에 그려지도록 루프 밖 SVG 맨 끝에 렌더링 */}
            {(() => {
              if (selectedBar === null) return null;
              const item = chartData[selectedBar];
              if (!item || (!item.total && !item.isEstimated)) return null;
              const idx = selectedBar;
              const chartH = 100;
              const totalBars = chartData.length;
              const barW = chartMonths === 6 ? Math.floor(520 / (totalBars + 1) - 4) : Math.floor(520 / (totalBars + 1) - 2);
              const gap = (520 - totalBars * barW) / (totalBars + 1);
              const x = gap + idx * (barW + gap);
              const cx = x + barW / 2;
              const barH = item.total > 0 ? Math.max(4, (item.total / chartMax) * chartH) : 2;
              const barY = 140 - barH;
              const popupW = 140;
              const popupH = item.isEstimated ? 62 : 46;
              const popupX = Math.min(Math.max(2, cx - popupW / 2), 520 - popupW - 2);
              const popupY = Math.max(2, barY - popupH - 18);
              const popupStroke = item.isEstimated ? 'rgba(100,200,100,0.8)' : 'rgba(124,77,255,0.7)';
              return (
                <g style={{ pointerEvents: 'none' }}>
                  <rect
                    x={popupX}
                    y={popupY}
                    width={popupW}
                    height={popupH}
                    rx={6}
                    fill="#0a1830"
                    stroke={popupStroke}
                    strokeWidth="1"
                  />
                  {/* 말풍선 꼬리 */}
                  <polygon
                    points={`${cx - 7},${popupY + popupH} ${cx + 7},${popupY + popupH} ${cx},${popupY + popupH + 9}`}
                    fill="#0a1830"
                    stroke={popupStroke}
                    strokeWidth="1"
                    strokeLinejoin="round"
                  />
                  {/* 꼬리 위 선으로 border 가리기 */}
                  <line
                    x1={cx - 7}
                    y1={popupY + popupH}
                    x2={cx + 7}
                    y2={popupY + popupH}
                    stroke="#0a1830"
                    strokeWidth="2"
                  />
                  {item.isEstimated ? (
                    <>
                      <text
                        x={popupX + popupW / 2}
                        y={popupY + 22}
                        textAnchor="middle"
                        fill="#a8e6a3"
                        fontSize="12"
                        fontWeight="600"
                      >
                        {estimatedLoading ? '계산 중...' : '예상'}
                      </text>
                      <text
                        x={popupX + popupW / 2}
                        y={popupY + 46}
                        textAnchor="middle"
                        fill="#ffffff"
                        fontSize="17"
                        fontWeight="700"
                      >
                        {estimatedLoading ? '...' : c(item.total)}
                      </text>
                    </>
                  ) : (
                    <text
                      x={popupX + popupW / 2}
                      y={popupY + popupH / 2 + 7}
                      textAnchor="middle"
                      fill="#ffffff"
                      fontSize="17"
                      fontWeight="700"
                    >
                      {c(item.total)}
                    </text>
                  )}
                </g>
              );
            })()}
          </svg>
          <p style={{ margin: '6px 0 0', color: '#6f89a8', fontSize: 12, textAlign: 'right' }}>
            다음 달 예상 출처: {estimatedLoading ? '확인 중…' : estimatedSourceLabel}
          </p>
        </div>
      </div>

      {/* 4. 이번달 배당 요약 카드 */}
      <div className="dividend-section">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <div className="dividend-stat-label" style={{ marginBottom: 0 }}>월별 배당 요약</div>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            <select
              className="dividend-select"
              value={selYear}
              onChange={(e) => setSelYear(Number(e.target.value))}
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>{y}년</option>
              ))}
            </select>
            <select
              className="dividend-select"
              value={selMonth}
              onChange={(e) => setSelMonth(Number(e.target.value))}
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>{m}월</option>
              ))}
            </select>
          </div>
        </div>
        <div className="dividend-stat-value"><span className="secret-value">{c(selMonthTotal)}</span></div>
        <div className={`dividend-month-diff ${monthDiff > 0 ? 'gain' : monthDiff < 0 ? 'loss' : ''}`}>
          전월 대비 <span className="secret-value">{monthDiff === 0 ? '±0' : sc(monthDiff)}</span>
        </div>
      </div>

      {/* 5. 종목별 TOP5 */}
      <div className="dividend-section">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
          <div className="dividend-stat-label" style={{ marginBottom: 0 }}>종목별 배당금 TOP5</div>
          <select
            className="dividend-select"
            style={{ marginLeft: 'auto' }}
            value={top5Period}
            onChange={(e) => setTop5Period(Number(e.target.value))}
          >
            <option value={3}>3개월</option>
            <option value={6}>6개월</option>
            <option value={9}>9개월</option>
            <option value={12}>12개월</option>
          </select>
        </div>
        {top5.length === 0 ? (
          <div className="dividend-empty">해당 기간 배당 기록이 없습니다.</div>
        ) : (
          top5.map(([code, { name, total }], idx) => (
            <div className="dividend-top5-row" key={code}>
              <span className="top5-rank">{idx + 1}</span>
              <span className="top5-name">{name}</span>
              <div style={{ flex: 1 }}>
                <div className="dividend-top5-bar">
                  <div
                    className="dividend-top5-bar-fill"
                    style={{ width: `${Math.round((total / top5Max) * 100)}%` }}
                  />
                </div>
              </div>
              <span className="top5-amount secret-value">{c(total)}</span>
            </div>
          ))
        )}
      </div>

      {/* 6. 배당 기록 추가 버튼 */}
      <div style={{ paddingBottom: 16 }}>
        <button className="primary-button" style={{ width: '100%' }} type="button" onClick={onOpenAdd}>
          <Plus size={17} />
          배당 기록 추가
        </button>
      </div>
    </div>
  );
}

// ─── CSV Guide Modal ─────────────────────────────────────────────────────────

type CsvGuideColumn = { name: string; desc: string };

function CsvGuideModal({
  columns,
  sample,
  note,
  onClose,
  onSelectFile,
}: {
  columns: CsvGuideColumn[];
  sample: string;
  note?: React.ReactNode;
  onClose: () => void;
  onSelectFile: () => void;
}) {
  useBackButtonClose(onClose);
  return (
    <div
      className="modal-overlay"
      role="presentation"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="modal-panel csv-guide-modal">
        <div className="csv-guide-header">
          <strong>CSV 업로드 형식 안내</strong>
          <button aria-label="닫기" type="button" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <p className="csv-guide-desc">아래 순서로 열을 작성해주세요.</p>
        <div className="csv-guide-cols">
          {columns.map((c, i) => (
            <div key={i} className="csv-guide-col-row">
              <span className="csv-guide-col-num">{i + 1}열</span>
              <span className="csv-guide-col-name">{c.name}</span>
              <span className="csv-guide-col-desc">{c.desc}</span>
            </div>
          ))}
        </div>
        <div className="csv-guide-sample-box">
          <span className="csv-guide-sample-label">예시</span>
          <pre className="csv-guide-pre">{sample}</pre>
        </div>
        {note && <div className="csv-guide-note">{note}</div>}
        <div className="csv-guide-footer">
          <button className="secondary-button" type="button" onClick={onClose}>
            취소
          </button>
          <button
            className="primary-button"
            type="button"
            onClick={() => { onSelectFile(); onClose(); }}
          >
            <Upload size={16} />
            파일 선택
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── CSV Preview Modal ───────────────────────────────────────────────────────

type CsvRow = { stockCode: string; paidAt: string; amount: number };
type RgCsvRow = { stockCode: string; date: string; amount: number };
type LiveCsvRow = { code: string; shares: number; averagePrice: number };

function CsvPreviewModal({
  rows,
  holdings,
  onConfirm,
  onClose,
}: {
  rows: CsvRow[];
  holdings: Holding[];
  onConfirm: (records: DividendRecord[]) => void;
  onClose: () => void;
}) {
  useBackButtonClose(onClose);
  // 종목코드 → 종목명 매핑 상태
  const [nameMap, setNameMap] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const uniqueCodes = Array.from(new Set(rows.map((r) => r.stockCode)));
    const initialMap: Record<string, string | null> = {};
    uniqueCodes.forEach((c) => { initialMap[c] = null; });
    setNameMap(initialMap);

    // 보유 종목 먼저 매핑
    const holdingMap: Record<string, string> = {};
    holdings.forEach((h) => { holdingMap[h.code] = h.name; });

    const fetchAll = async () => {
      const results = await Promise.allSettled(
        uniqueCodes.map(async (code) => {
          if (holdingMap[code]) return { code, name: holdingMap[code] };
          const quote = await fetchQuote(code);
          return { code, name: quote.name };
        })
      );
      const resolved: Record<string, string | null> = {};
      results.forEach((r, i) => {
        const code = uniqueCodes[i];
        if (r.status === 'fulfilled') {
          resolved[code] = r.value.name;
        } else {
          resolved[code] = null; // 오류 표시
        }
      });
      setNameMap(resolved);
      setLoading(false);
    };

    fetchAll();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConfirm = () => {
    const records: DividendRecord[] = rows.map((r) => ({
      id: `div-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      stockCode: r.stockCode,
      stockName: nameMap[r.stockCode] ?? r.stockCode,
      paidAt: r.paidAt,
      amount: r.amount,
    }));
    onConfirm(records);
  };

  return (
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal-panel csv-preview-modal">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 16, color: '#dceaff' }}>CSV 미리보기</strong>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: '#7fa9db', cursor: 'pointer' }}>
            <X size={18} />
          </button>
        </div>
        {loading && (
          <p style={{ color: '#6a88aa', fontSize: 13 }}>종목명 확인 중...</p>
        )}
        <div className="csv-preview-table-wrap">
          <table className="csv-preview-table">
            <thead>
              <tr>
                <th>종목코드</th>
                <th>종목명</th>
                <th>지급일</th>
                <th>배당금액</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const name = nameMap[r.stockCode];
                const isLoading = name === null && loading;
                const isError = name === null && !loading;
                return (
                  <tr key={i}>
                    <td>{r.stockCode}</td>
                    <td>
                      {isLoading && <span className="csv-name-loading">조회 중...</span>}
                      {isError && <span className="csv-name-error">{r.stockCode}</span>}
                      {!isLoading && !isError && name}
                    </td>
                    <td>{r.paidAt}</td>
                    <td style={{ textAlign: 'right' }}>{r.amount.toLocaleString()}원</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="csv-preview-footer">
          <button className="secondary-button" type="button" onClick={onClose}>
            취소
          </button>
          <button
            className="primary-button"
            type="button"
            disabled={loading}
            onClick={handleConfirm}
          >
            총 {rows.length}건 업로드
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Live Holding CSV Preview Modal ─────────────────────────────────────────

function LiveHoldingCsvPreviewModal({
  rows,
  market,
  onConfirm,
  onClose,
}: {
  rows: LiveCsvRow[];
  market: AccountMode;
  onConfirm: (holdings: Holding[]) => void;
  onClose: () => void;
}) {
  useBackButtonClose(onClose);
  const [results, setResults] = useState<(QuoteResult | null)[]>(() => rows.map(() => null));
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<(string | null)[]>(() => rows.map(() => null));
  const isOverseas = market === 'overseas';

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      rows.map((row, i) =>
        fetchQuote(row.code, market)
          .then((q) => ({ i, q, err: null as string | null }))
          .catch((e) => ({ i, q: null as QuoteResult | null, err: e instanceof Error ? e.message : '조회 실패' }))
      )
    ).then((all) => {
      if (cancelled) return;
      const newResults = [...rows.map(() => null as QuoteResult | null)];
      const newErrors = [...rows.map(() => null as string | null)];
      all.forEach(({ i, q, err }) => { newResults[i] = q; newErrors[i] = err; });
      setResults(newResults);
      setErrors(newErrors);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  const hasError = errors.some((e) => e !== null);

  const handleConfirm = () => {
    const holdings: Holding[] = rows
      .map((row, i) => {
        const q = results[i];
        if (!q) return null;
        return createHoldingFromQuote(q, { query: row.code, shares: String(row.shares), averagePrice: String(row.averagePrice) });
      })
      .filter((h): h is Holding => h !== null);
    onConfirm(holdings);
  };

  const successCount = results.filter((r) => r !== null).length;

  return (
    <div className="modal-overlay" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal-panel csv-preview-modal">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 16, color: '#dceaff' }}>CSV 미리보기</strong>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: '#7fa9db', cursor: 'pointer' }}>
            <X size={18} />
          </button>
        </div>
        {loading && <p style={{ color: '#6a88aa', fontSize: 13 }}>시세 조회 중…</p>}
        <div className="csv-preview-table-wrap">
          <table className="csv-preview-table">
            <thead>
              <tr>
                <th>종목코드</th>
                <th>종목명</th>
                <th>주식수</th>
                <th>매입가</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => {
                const q = results[i];
                const err = errors[i];
                return (
                  <tr key={i}>
                    <td>{row.code}</td>
                    <td>
                      {loading && !q && !err && <span className="csv-name-loading">조회 중…</span>}
                      {err && <span className="csv-name-error">조회 실패</span>}
                      {q && q.name}
                    </td>
                    <td style={{ textAlign: 'right' }}>{row.shares.toLocaleString()}</td>
                    <td style={{ textAlign: 'right' }}>
                      {isOverseas
                        ? `$${row.averagePrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
                        : `${row.averagePrice.toLocaleString()}원`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {hasError && (
          <p style={{ fontSize: 12, color: '#ff6b6b', marginTop: 6 }}>
            ⚠ 조회 실패한 종목은 업로드에서 제외됩니다.
          </p>
        )}
        <div className="csv-preview-footer">
          <button className="secondary-button" type="button" onClick={onClose}>취소</button>
          <button
            className="primary-button"
            type="button"
            disabled={loading || successCount === 0}
            onClick={handleConfirm}
          >
            총 {successCount}건 업로드
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── RG CSV Preview Modal ────────────────────────────────────────────────────

function RgCsvPreviewModal({
  rows,
  holdings,
  onConfirm,
  onClose,
}: {
  rows: RgCsvRow[];
  holdings: Holding[];
  onConfirm: (records: RealizedGainRecord[]) => void;
  onClose: () => void;
}) {
  useBackButtonClose(onClose);
  const [nameMap, setNameMap] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const uniqueCodes = Array.from(new Set(rows.map((r) => r.stockCode)));
    const initial: Record<string, string | null> = {};
    uniqueCodes.forEach((c) => { initial[c] = null; });
    setNameMap(initial);

    const holdingMap: Record<string, string> = {};
    holdings.forEach((h) => { holdingMap[h.code] = h.name; });

    const fetchAll = async () => {
      const results = await Promise.allSettled(
        uniqueCodes.map(async (code) => {
          if (holdingMap[code]) return { code, name: holdingMap[code] };
          const quote = await fetchQuote(code);
          return { code, name: quote.name };
        }),
      );
      const resolved: Record<string, string | null> = {};
      results.forEach((r, i) => {
        const code = uniqueCodes[i];
        resolved[code] = r.status === 'fulfilled' ? r.value.name : null;
      });
      setNameMap(resolved);
      setLoading(false);
    };
    fetchAll();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConfirm = () => {
    const records: RealizedGainRecord[] = rows.map((r) => ({
      id: `rg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      stockCode: r.stockCode,
      stockName: nameMap[r.stockCode] ?? r.stockCode,
      date: r.date,
      amount: r.amount,
    }));
    onConfirm(records);
  };

  return (
    <div
      className="modal-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="modal-panel csv-preview-modal">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 16, color: '#dceaff' }}>실현손익 CSV 미리보기</strong>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'none', border: 'none', color: '#7fa9db', cursor: 'pointer' }}
          >
            <X size={18} />
          </button>
        </div>
        {loading && <p style={{ color: '#6a88aa', fontSize: 13 }}>종목명 확인 중...</p>}
        <div className="csv-preview-table-wrap">
          <table className="csv-preview-table">
            <thead>
              <tr>
                <th>종목코드</th>
                <th>종목명</th>
                <th>날짜</th>
                <th>구분</th>
                <th>금액</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const name = nameMap[r.stockCode];
                const isLoading = name === null && loading;
                const isError = name === null && !loading;
                const isGain = r.amount >= 0;
                return (
                  <tr key={i}>
                    <td>{r.stockCode}</td>
                    <td>
                      {isLoading && <span className="csv-name-loading">조회 중...</span>}
                      {isError && <span className="csv-name-error">{r.stockCode}</span>}
                      {!isLoading && !isError && name}
                    </td>
                    <td>{r.date}</td>
                    <td style={{ color: isGain ? '#ff6464' : '#5b9eff', fontWeight: 700 }}>
                      {isGain ? '수익' : '손실'}
                    </td>
                    <td style={{ textAlign: 'right', color: isGain ? '#ff6464' : '#5b9eff' }}>
                      {Math.abs(r.amount).toLocaleString('ko-KR')}원
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="csv-preview-footer">
          <button className="secondary-button" type="button" onClick={onClose}>
            취소
          </button>
          <button
            className="primary-button"
            type="button"
            disabled={loading}
            onClick={handleConfirm}
          >
            총 {rows.length}건 업로드
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Dividend Records Tab ─────────────────────────────────────────────────────

function DividendRecordsTab({
  dividends,
  holdings,
  onOpenAdd,
  onDelete,
  onBulkAdd,
}: {
  dividends: DividendRecord[];
  holdings: Holding[];
  onOpenAdd: () => void;
  onDelete: (id: string) => void;
  onBulkAdd: (records: DividendRecord[]) => void;
}) {
  const { c, isOverseas } = useCurrency();
  // 종목 필터
  const allCodes = Array.from(new Set(dividends.map((d) => d.stockCode)));
  const [selectedCodes, setSelectedCodes] = useState<Set<string>>(() => new Set(allCodes));

  // 연도/월 필터
  const allYears = Array.from(new Set(dividends.map((d) => parseInt(d.paidAt.slice(0, 4))))).sort((a, b) => b - a);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);

  // 필터 팝업 상태
  const [filterOpen, setFilterOpen] = useState(false);
  const filterDropdownRef = useRef<HTMLDivElement>(null);

  // CSV 파싱 미리보기
  const [csvRows, setCsvRows] = useState<CsvRow[] | null>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const [showDivCsvGuide, setShowDivCsvGuide] = useState(false);

  // allCodes가 바뀌면 새 코드도 선택 추가
  useEffect(() => {
    setSelectedCodes((prev) => {
      const next = new Set(prev);
      allCodes.forEach((c) => next.add(c));
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dividends.length]);

  const toggleCode = (code: string) => {
    setSelectedCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const allSelected = allCodes.every((c) => selectedCodes.has(c));
  const someSelected = !allSelected && allCodes.some((c) => selectedCodes.has(c));
  const isFiltered = !allSelected || selectedYear !== null || selectedMonth !== null;

  const toggleAll = () => {
    if (allSelected) {
      setSelectedCodes(new Set());
    } else {
      setSelectedCodes(new Set(allCodes));
    }
  };

  // CSV 파싱
  const handleCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length === 0) return;

      // 첫 줄 헤더 감지: 두 번째 컬럼이 날짜 형식(YYYY-MM-DD)이 아니면 헤더로 간주
      const firstCols = lines[0].split(',');
      const startIdx = /^\d{4}-\d{2}-\d{2}$/.test((firstCols[1] ?? '').trim()) ? 0 : 1;
      const parsed: CsvRow[] = [];
      for (let i = startIdx; i < lines.length; i++) {
        const cols = lines[i].split(',');
        if (cols.length < 3) continue;
        const stockCode = cols[0].trim();
        const paidAt = cols[1].trim();
        const amount = Number(cols[2].trim().replace(/[^0-9.-]/g, ''));
        if (!stockCode || !paidAt || isNaN(amount)) continue;
        parsed.push({ stockCode, paidAt, amount });
      }
      if (parsed.length > 0) setCsvRows(parsed);
      // input 초기화 (같은 파일 재선택 허용)
      e.target.value = '';
    };
    reader.readAsText(file);
  };

  const filtered = dividends
    .filter((d) => {
      if (selectedCodes.size > 0 && !selectedCodes.has(d.stockCode)) return false;
      if (selectedYear !== null && parseInt(d.paidAt.slice(0, 4)) !== selectedYear) return false;
      if (selectedMonth !== null && parseInt(d.paidAt.slice(5, 7)) !== selectedMonth) return false;
      return true;
    })
    .sort((a, b) => b.paidAt.localeCompare(a.paidAt));

  const filteredTotal = filtered.reduce((sum, d) => sum + d.amount, 0);

  return (
    <div className="dividend-records-content">
      {/* 상단 3버튼 바 */}
      <div className="dividend-records-topbar">
        <button className="primary-button" type="button" onClick={onOpenAdd}>
          <Plus size={17} />
          배당 추가
        </button>

        {/* 필터 버튼 */}
        <div className="filter-dropdown-wrap" ref={filterDropdownRef}>
          <button
            className="ghost-button icon-btn"
            type="button"
            aria-label="필터"
            style={isFiltered ? { color: '#ffe082' } : undefined}
            onClick={() => setFilterOpen((v) => !v)}
          >
            <Filter size={17} />
          </button>
        </div>

        {filterOpen && (
          <>
            <div className="filter-backdrop" onClick={() => setFilterOpen(false)} />
            <div className="filter-dropdown-panel">
              <div className="filter-panel-tip" />
              <div className="filter-panel-header">
                <span style={{ fontSize: 14, fontWeight: 700, color: '#dceaff' }}>필터</span>
                <button type="button" onClick={() => setFilterOpen(false)}
                  style={{ background: 'none', border: 'none', color: '#7fa9db', cursor: 'pointer', padding: 4 }}>
                  <X size={16} />
                </button>
              </div>

              {/* 연도 */}
              <div className="filter-section-label">연도</div>
              <div className="filter-select-wrap">
                <select
                  className="filter-select"
                  value={selectedYear ?? ''}
                  onChange={(e) => setSelectedYear(e.target.value === '' ? null : parseInt(e.target.value))}
                >
                  <option value="">전체 연도</option>
                  {allYears.map((y) => <option key={y} value={y}>{y}년</option>)}
                </select>
                <span className="filter-select-icon"><ChevronDown size={14} /></span>
              </div>

              {/* 월 */}
              <div className="filter-section-label">월</div>
              <div className="filter-select-wrap">
                <select
                  className="filter-select"
                  value={selectedMonth ?? ''}
                  onChange={(e) => setSelectedMonth(e.target.value === '' ? null : parseInt(e.target.value))}
                >
                  <option value="">전체 월</option>
                  {[1,2,3,4,5,6,7,8,9,10,11,12].map((m) => <option key={m} value={m}>{m}월</option>)}
                </select>
                <span className="filter-select-icon"><ChevronDown size={14} /></span>
              </div>

              <div className="filter-check-divider" style={{ margin: '10px 0 6px' }} />

              {/* 종목 */}
              <div className="filter-section-label">종목</div>
              <label className="filter-check-row">
                <input
                  type="checkbox"
                  checked={allSelected}
                  ref={(el) => { if (el) el.indeterminate = someSelected; }}
                  onChange={toggleAll}
                />
                전체 선택/해제
              </label>
              <div className="filter-check-divider" />
              {allCodes.map((code) => {
                const name = dividends.find((d) => d.stockCode === code)?.stockName ?? code;
                return (
                  <label className="filter-check-row" key={code}>
                    <input type="checkbox" checked={selectedCodes.has(code)} onChange={() => toggleCode(code)} />
                    {name}
                  </label>
                );
              })}
            </div>
          </>
        )}

        {/* 파일 업로드 */}
        <button
          className="ghost-button icon-btn"
          type="button"
          aria-label="CSV 파일 업로드"
          onClick={() => setShowDivCsvGuide(true)}
        >
          <Upload size={17} />
        </button>
        <input
          ref={csvInputRef}
          type="file"
          accept=".csv"
          style={{ display: 'none' }}
          onChange={handleCsvFile}
        />
      </div>

      {/* 기록 리스트 */}
      {filtered.length === 0 ? (
        <div className="dividend-empty-state">
          <Plus size={28} style={{ opacity: 0.4 }} />
          <strong>배당 기록이 없습니다.</strong>
          <p>위 버튼으로 첫 배당 기록을 추가해보세요.</p>
        </div>
      ) : (
        <div className="dividend-record-list">
          {filtered.map((d) => (
            <div className="dividend-record-row" key={d.id}>
              <span className="record-date">{d.paidAt}</span>
              <span className="record-name">{d.stockName}</span>
              <span className="record-amount secret-value">{c(d.amount)}</span>
              <button
                aria-label={`${d.stockName} 배당 삭제`}
                className="record-delete"
                type="button"
                onClick={async () => {
                  if (await customConfirm(`${d.stockName} ${d.paidAt} 배당 기록을 삭제할까요?`)) {
                    onDelete(d.id);
                  }
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 하단 고정 요약 바 */}
      <div className="dividend-summary-bar">
        <span>합계 <strong><span className="secret-value">{c(filteredTotal)}</span></strong></span>
        <span>총 <strong>{filtered.length}건</strong></span>
      </div>

      {/* CSV 미리보기 모달 */}
      {csvRows && (
        <CsvPreviewModal
          rows={csvRows}
          holdings={holdings}
          onConfirm={(records) => {
            onBulkAdd(records);
            setCsvRows(null);
          }}
          onClose={() => setCsvRows(null)}
        />
      )}

      {/* CSV 형식 안내 모달 */}
      {showDivCsvGuide && (
        <CsvGuideModal
          columns={[
            { name: '종목코드', desc: isOverseas ? '티커 심볼 (예: AAPL, GOOGL)' : '6자리 숫자 (예: 005930)' },
            { name: '지급일', desc: 'YYYY-MM-DD' },
            { name: '배당금액', desc: isOverseas ? '숫자 (달러 단위, 양수)' : '숫자 (원 단위, 양수)' },
          ]}
          sample={isOverseas
            ? 'AAPL,2024-02-15,150.00\nGOOGL,2024-03-20,80.00'
            : '005930,2024-01-15,50000\n000660,2024-03-20,30000'}
          note={<>헤더 행은 있어도 없어도 됩니다.<br /><span style={{ color: '#ffe082' }}>엑셀 사용 시 A열/B열/C열에 값 입력 후 반드시 CSV 형식(.csv)으로 저장하세요.</span></>}
          onClose={() => setShowDivCsvGuide(false)}
          onSelectFile={() => csvInputRef.current?.click()}
        />
      )}
    </div>
  );
}

function InstallBanner() {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [hidden, setHidden] = useState(localStorage.getItem('portview:install-dismissed') === '1');

  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches;
    if (standalone) return;

    const handler = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };

    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  if (!promptEvent || hidden) return null;

  return (
    <aside className="install-banner">
      <div>
        <strong>홈 화면에 설치</strong>
        <span>앱처럼 바로 열 수 있습니다.</span>
      </div>
      <button
        className="primary-button compact"
        type="button"
        onClick={async () => {
          await promptEvent.prompt();
          setPromptEvent(null);
        }}
      >
        설치
      </button>
      <button
        aria-label="설치 배너 닫기"
        type="button"
        onClick={() => {
          localStorage.setItem('portview:install-dismissed', '1');
          setHidden(true);
        }}
      >
        <X size={17} />
      </button>
    </aside>
  );
}

export default function App() {
  const [rootData, setRootData] = useState<RootData>(() => loadRootData());
  const [activePin, setActivePin] = useState('');
  const [accountMode, setAccountMode] = useState<AccountMode>('domestic');
  const [currencyMode, setCurrencyMode] = useState<CurrencyMode>('usd');
  const [usdKrwRate, setUsdKrwRate] = useState<number | null>(null);
  const [rateLoading, setRateLoading] = useState(false);
  const [marketRefreshKey, setMarketRefreshKey] = useState(0);
  const [marketHoliday, setMarketHoliday] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [activeMenu, setActiveMenu] = useState<MenuKey>('live');
  const [secretMode, setSecretMode] = useState(false);
  const [sheetSyncStatus, setSheetSyncStatus] = useState('연결 안 됨');
  const [sheetSyncOpen, setSheetSyncOpen] = useState(false);
  const sheetSyncRunningRef = useRef(false);
  const backupFileRef = useRef<HTMLInputElement>(null);

  // 프로필이 1개면 자동 선택
  const profiles = rootData.profiles;
  const activeProfile: Profile = (activeProfileId ? profiles.find(p => p.id === activeProfileId) : null) ?? profiles[0];

  // 현재 계좌 데이터
  const data = activeProfile[accountMode];

  const rows = useMemo(() => calculateHoldingRows(data.holdings), [data.holdings]);
  const summary = useMemo(() => calculateAccountSummary(rows, data.account), [rows, data.account]);

  // 로그인/프로필 선택 시 현재 프로필의 국내·해외 예상 배당금을 백그라운드에서 한 번만 계산한다.
  // 결과는 모듈 캐시에만 저장하며 App state는 변경하지 않는다.
  useEffect(() => {
    if (!unlocked || !activeProfileId) return;
    const profile = profiles.find((p) => p.id === activeProfileId);
    if (!profile) return;
    void preloadDividendEstimates({ profiles: [profile] });
  }, [unlocked, activeProfileId]);

  // ─── 일별 스냅샷 자동저장 ──────────────────────────────────────────────────
  const snapshotSavedRef = useRef<{ date: string; mode: AccountMode } | null>(null);
  const isOverseas = accountMode === 'overseas';

  useEffect(() => {
    if (!unlocked) return;
    if (isOverseas && usdKrwRate == null) return; // 환율 로드 대기
    const today = new Date().toISOString().slice(0, 10);
    if (snapshotSavedRef.current?.date === today && snapshotSavedRef.current?.mode === accountMode) return;

    const metrics = computeGrowthMetrics(data, summary, isOverseas, usdKrwRate);
    const snapshots: DailySnapshot[] = [...(data.dailySnapshots ?? [])];
    const idx = snapshots.findIndex((s) => s.date === today);
    const snap: DailySnapshot = { date: today, ...metrics };
    if (idx >= 0) snapshots[idx] = snap; else snapshots.push(snap);
    snapshots.sort((a, b) => a.date.localeCompare(b.date));
    const trimmed = snapshots.slice(-180);

    // 전년도 yearRecord 자동 생성
    const yearRecords: YearRecord[] = [...(data.yearRecords ?? [])];
    const currentYear = new Date().getFullYear();
    const years = [...new Set(trimmed.map((s) => parseInt(s.date.slice(0, 4), 10)))];
    let addedAny = false;
    for (const year of years) {
      if (year >= currentYear) continue;
      if (yearRecords.some((r) => r.year === year)) continue;
      const decSnaps = trimmed.filter((s) => s.date.startsWith(`${year}-12`));
      if (!decSnaps.length) continue;
      const targetMs = new Date(`${year}-12-31`).getTime();
      const closest = decSnaps.reduce((best, s) =>
        Math.abs(new Date(s.date).getTime() - targetMs) < Math.abs(new Date(best.date).getTime() - targetMs) ? s : best
      );
      yearRecords.push({ ...closest, year, isManual: false });
      addedAny = true;
    }
    if (addedAny) yearRecords.sort((a, b) => b.year - a.year);

    // 주간 스냅샷 저장 (이번 주 일요일 날짜로 upsert)
    const weekStart = new Date();
    weekStart.setDate(weekStart.getDate() - weekStart.getDay());
    const weekDate = weekStart.toISOString().slice(0, 10);
    const weeklySnapshots: WeeklySnapshot[] = [...(data.weeklySnapshots ?? [])];
    const wIdx = weeklySnapshots.findIndex((s) => s.weekDate === weekDate);
    const weekSnap: WeeklySnapshot = { weekDate, totalAssets: metrics.totalAssets, totalContribution: metrics.totalContribution };
    if (wIdx >= 0) weeklySnapshots[wIdx] = weekSnap; else weeklySnapshots.push(weekSnap);
    weeklySnapshots.sort((a, b) => a.weekDate.localeCompare(b.weekDate));

    snapshotSavedRef.current = { date: today, mode: accountMode };
    // persist를 직접 호출하면 data 변경으로 루프되므로 RootData 직접 저장
    const nextData: AppData = { ...data, dailySnapshots: trimmed, yearRecords, weeklySnapshots };
    const next: RootData = {
      ...rootData,
      profiles: rootData.profiles.map(p =>
        p.id === activeProfile.id ? { ...p, [accountMode]: nextData } : p
      ),
    };
    setRootData(next);
    if (activePin) saveEncrypted(next, activePin); else saveRootData(next);
  }, [unlocked, accountMode, usdKrwRate, summary]);
  // ──────────────────────────────────────────────────────────────────────────

  const saveData = (next: RootData, pin = activePin) => {
    if (pin) {
      saveEncrypted(next, pin);
    } else {
      saveRootData(next);
    }
  };

  const persist = (nextAccountData: AppData) => {
    const next: RootData = {
      ...rootData,
      profiles: rootData.profiles.map(p =>
        p.id === activeProfile.id ? { ...p, [accountMode]: nextAccountData } : p
      ),
    };
    setRootData(next);
    saveData(next);
  };

  // ─── Google Sheets 자동 동기화 ──────────────────────────────────────────
  const rootDataRef = useRef(rootData);
  rootDataRef.current = rootData;

  const syncGoogleSheets = async (profileId: string, connection: { spreadsheetId: string; sheetName: string }) => {
    if (sheetSyncRunningRef.current) return;
    sheetSyncRunningRef.current = true;
    setSheetSyncStatus('조회 중…');
    try {
      const sheetData = await fetchGoogleSheetPortfolio(connection.spreadsheetId, connection.sheetName);
      const current = rootDataRef.current;
      const next: RootData = {
        ...current,
        profiles: current.profiles.map((profile) => {
          if (profile.id !== profileId) return profile;
          const existingByCode = new Map(profile.domestic.holdings.map((holding) => [holding.code, holding]));
          const normalizeName = (value: string) => value.replace(/\\s+/g, '').toLocaleLowerCase();
          const existingByName = new Map(profile.domestic.holdings.map((holding) => [normalizeName(holding.name), holding]));
          const holdings: Holding[] = sheetData.holdings.map((item) => {
            const existing = (item.code ? existingByCode.get(item.code) : undefined)
              ?? existingByName.get(normalizeName(item.name));
            const code = item.code || existing?.code;
            if (!code) throw new Error(`'${item.name}' 종목코드가 시트에 없고 기존 프로필에서도 찾지 못했습니다. 종목코드를 입력해 주세요.`);
            return existing
              ? { ...existing, code, name: item.name, shares: item.shares, averagePrice: item.averagePrice, quoteError: undefined }
              : { id: crypto.randomUUID(), code, name: item.name, shares: item.shares, averagePrice: item.averagePrice,
                  currentPrice: null, change: null, changeRate: null, lastPriceAt: null, priceSource: null };
          });
          return { ...profile, domestic: { ...profile.domestic, holdings,
            account: { ...profile.domestic.account, cashBalance: sheetData.cashBalance, totalContribution: sheetData.totalContribution } } };
        }),
      };
      rootDataRef.current = next; setRootData(next);
      if (activePin) saveEncrypted(next, activePin); else saveRootData(next);
      const time = new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
      setSheetSyncStatus(`완료 ${time}`);
    } catch (error) {
      console.error('[PortView] Google Sheets sync error', error);
      setSheetSyncStatus('동기화 실패');
      throw error;
    } finally { sheetSyncRunningRef.current = false; }
  };

  const saveGoogleSheetsConnection = async (connection: { spreadsheetId: string; sheetName: string }) => {
    const current = rootDataRef.current;
    const next: RootData = { ...current, profiles: current.profiles.map((profile) =>
      profile.id === activeProfile.id ? { ...profile, googleSheetsConnection: connection } : profile) };
    rootDataRef.current = next; setRootData(next);
    if (activePin) saveEncrypted(next, activePin); else saveRootData(next);
    await syncGoogleSheets(activeProfile.id, connection);
    setSheetSyncOpen(false);
  };

  const activeSheetConnection = activeProfile.googleSheetsConnection;
  useEffect(() => {
    if (!unlocked || !activeProfileId) return;
    if (!activeSheetConnection) { setSheetSyncStatus('연결 안 됨'); return; }
    void syncGoogleSheets(activeProfileId, activeSheetConnection).catch(() => undefined);
    const timer = window.setInterval(() => {
      void syncGoogleSheets(activeProfileId, activeSheetConnection).catch(() => undefined);
    }, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [unlocked, activeProfileId, activePin, activeSheetConnection?.spreadsheetId, activeSheetConnection?.sheetName]);

  const persistPassword = (nextAccountData: AppData) => {
    // PIN은 전체 앱 공통 — 모든 프로필의 password 동기화
    const newPin = nextAccountData.password;
    const next: RootData = {
      ...rootData,
      profiles: rootData.profiles.map(p => ({
        ...p,
        domestic: { ...p.domestic, password: newPin },
        overseas: { ...p.overseas, password: newPin },
      })),
    };
    setRootData(next);
    setActivePin(newPin);
    saveData(next, newPin);
  };

  const exportBackup = () => {
    const blob = createBackupBlob(rootData);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `PortView_${nowStamp()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const importBackup = (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const restored = validateBackup(parsed);
        if (!await customConfirm('백업 파일의 데이터로 현재 내용을 교체할까요?')) return;
        setRootData(restored);
        saveData(restored);
      } catch (error) {
        alert(error instanceof Error ? error.message : '백업 파일을 읽지 못했습니다.');
      }
    };
    reader.readAsText(file);
  };

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then((regs) => {
        regs.forEach((reg) => {
          if (reg.scope.includes('/portview/')) reg.unregister();
        });
      });
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        window.location.reload();
      });
    }
  }, []);

  // unlock 후 rootData가 확정되면 프로필 자동 선택 (1개) 또는 선택 화면 표시
  useEffect(() => {
    if (!unlocked) return;
    if (activeProfileId) return;
    if (rootData.profiles.length === 1) setActiveProfileId(rootData.profiles[0].id);
  }, [unlocked, rootData.profiles]);

  const ctxValue: CurrencyCtxType = {
    isOverseas: accountMode === 'overseas',
    currencyMode,
    usdKrwRate,
  };

  return (
    <CurrencyCtx.Provider value={ctxValue}>
      <ConfirmDialog />
      <ParticleBackground />
      {!unlocked ? (
        <LoginScreen
          password={hasEncryptedData() ? 'SET' : profiles[0].domestic.password}
          onVerify={hasEncryptedData() ? (pin) => {
            const decrypted = loadEncrypted(pin);
            if (!decrypted) return false;
            setRootData(decrypted);
            setActivePin(pin);
            return true;
          } : undefined}
          onSuccess={(pin) => {
            if (!hasEncryptedData()) setActivePin(pin);
            setUnlocked(true);
            // 프로필 선택은 useEffect에서 rootData 업데이트 후 처리
          }}
          onSetPin={(pin) => {
            const next: RootData = {
              ...rootData,
              profiles: rootData.profiles.map(p => ({
                ...p,
                domestic: { ...p.domestic, password: pin },
                overseas: { ...p.overseas, password: pin },
              })),
            };
            setRootData(next);
            setActivePin(pin);
            saveEncrypted(next, pin);
          }}
        />
      ) : !activeProfileId ? (
        <ProfileSelectScreen
          profiles={profiles}
          onSelect={(id) => setActiveProfileId(id)}
          onAddProfile={(name) => {
            const newId = String(Date.now());
            const pin = profiles[0].domestic.password;
            const newProfile: Profile = {
              id: newId,
              name,
              domestic: { version: 1, password: pin, account: { totalContribution: 0, cashBalance: 0 }, holdings: [], dividends: [], realizedGains: [] },
              overseas: { version: 1, password: pin, account: { totalContribution: 0, cashBalance: 0 }, holdings: [], dividends: [], realizedGains: [] },
            };
            const next: RootData = { ...rootData, profiles: [...rootData.profiles, newProfile] };
            setRootData(next);
            saveData(next);
          }}
          onRenameProfile={(id, name) => {
            const next: RootData = { ...rootData, profiles: rootData.profiles.map(p => p.id === id ? { ...p, name } : p) };
            setRootData(next);
            saveData(next);
          }}
          onDeleteProfile={(id) => {
            const next: RootData = { ...rootData, profiles: rootData.profiles.filter(p => p.id !== id) };
            setRootData(next);
            saveData(next);
          }}
        />
      ) : (
      <main className={`app-shell${activeMenu === 'live' ? ' live-layout' : ''}${secretMode ? ' secret-mode' : ''}`}>
      <InstallBanner />
      <AppHeader
        activeMenu={activeMenu}
        onChangeMenu={setActiveMenu}
        onLogout={() => { setUnlocked(false); setActiveProfileId(null); }}
        onSwitchProfile={profiles.length > 1 ? (id) => setActiveProfileId(id) : undefined}
        secretMode={secretMode}
        onToggleSecret={() => setSecretMode((v) => !v)}
        onExportBackup={exportBackup}
        onImportBackup={() => backupFileRef.current?.click()}
        accountMode={accountMode}
        onChangeAccount={setAccountMode}
        currencyMode={currencyMode}
        onToggleCurrency={() => setCurrencyMode((m) => (m === 'usd' ? 'krw' : 'usd'))}
        activeProfileName={activeProfile.name}
        activeProfileId={activeProfile.id}
        profiles={profiles}
        onOpenGoogleSheets={() => setSheetSyncOpen(true)}
        sheetSyncStatus={sheetSyncStatus}
        marketHoliday={marketHoliday}
        onAddProfile={(name) => {
          const newId = String(Date.now());
          const pin = profiles[0].domestic.password;
          const newProfile: Profile = {
            id: newId,
            name,
            domestic: { version: 1, password: pin, account: { totalContribution: 0, cashBalance: 0 }, holdings: [], dividends: [], realizedGains: [] },
            overseas: { version: 1, password: pin, account: { totalContribution: 0, cashBalance: 0 }, holdings: [], dividends: [], realizedGains: [] },
          };
          const next: RootData = { ...rootData, profiles: [...rootData.profiles, newProfile] };
          setRootData(next);
          saveData(next);
        }}
        onRenameProfile={(id, name) => {
          const next: RootData = { ...rootData, profiles: rootData.profiles.map(p => p.id === id ? { ...p, name } : p) };
          setRootData(next);
          saveData(next);
        }}
        onDeleteProfile={(id) => {
          const next: RootData = { ...rootData, profiles: rootData.profiles.filter(p => p.id !== id) };
          setRootData(next);
          saveData(next);
          if (id === activeProfileId) setActiveProfileId(rootData.profiles.find(p => p.id !== id)?.id ?? null);
        }}
      />
      {sheetSyncOpen && (
        <GoogleSheetsSyncModal
          profileName={activeProfile.name}
          currentConnection={activeProfile.googleSheetsConnection}
          onClose={() => setSheetSyncOpen(false)}
          onConnect={saveGoogleSheetsConnection}
        />
      )}
      <input
        ref={backupFileRef}
        hidden
        accept="application/json"
        type="file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) importBackup(file);
          event.target.value = '';
        }}
      />
      {activeMenu === 'live' && (
        <LiveView data={data} rows={rows} onDataChange={persist} onRefreshMarket={() => setMarketRefreshKey((k) => k + 1)} />
      )}
      {activeMenu === 'account' && (
        <AccountView data={data} summary={summary} onDataChange={persist} rateLoading={rateLoading} onRefreshMarket={() => setMarketRefreshKey((k) => k + 1)} />
      )}
      {activeMenu === 'dividend' && (
        <DividendView
          data={data}
          onDataChange={persist}
        />
      )}
      {activeMenu === 'realized-gains' && <RealizedGainsView data={data} onDataChange={persist} />}
      {activeMenu === 'growth' && <GrowthView data={data} summary={summary} onDataChange={persist} />}
      {activeMenu === 'password' && (
        <PasswordView data={activeProfile.domestic} onDataChange={persistPassword} />
      )}
      <button className="floating-menu" type="button" onClick={() => setActiveMenu('live')}>
        <ChevronDown size={16} />
        실시간
      </button>
    </main>
      )}
      {unlocked && (
        <MarketIndexBar
          mode={accountMode}
          onUsdKrwRate={setUsdKrwRate}
          onRateLoading={setRateLoading}
          hidden={activeMenu !== 'live'}
          refreshKey={marketRefreshKey}
          onMarketHolidayChange={setMarketHoliday}
        />
      )}
    </CurrencyCtx.Provider>
  );
}
