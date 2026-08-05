import { useEffect, useState } from 'react';
import * as Tabs from 'radix-ui/tabs';
import { api } from '../api';
import type {
  AccountProvider,
  ProviderMode,
  ProviderStatus,
  StatusResponse,
} from '../types';
import { intervalLabel, timeAgo } from '../format';
import {
  THEMES,
  TREND_PALETTES,
  applyTheme,
  applyTrendPalette,
  loadTheme,
  loadTrendPalette,
  saveTheme,
  saveTrendPalette,
  type TrendPalette,
} from '../theme';
import { getAutostart, setAutostart } from '../tauri';
import Modal from './Modal';
import TrendCandlePreview from './TrendCandlePreview';

interface Props {
  onClose: () => void;
  onChanged: () => void;
  /**
   * 桌面版才有券商／更新間隔／雲端 agent 設定。
   * 瀏覽器版只留「外觀」（主題＋漲跌色），否則設定鈕被藏起來、外觀也進不去。
   */
  showBrokerSettings?: boolean;
}

type Msg = { kind: 'ok' | 'err' | 'info'; text: string } | null;

const SECTIONS = [
  { id: 'connection', icon: '⇄', label: '行情連線' },
  { id: 'appearance', icon: '◑', label: '外觀' },
  { id: 'updates', icon: '⟳', label: '更新與資料' },
  { id: 'cloud', icon: '☁', label: '雲端同步' },
] as const;

const MODES: { value: ProviderMode; label: string; hint: string }[] = [
  { value: 'auto', label: '自動', hint: '永豐優先，取不到價自動改用富邦' },
  { value: 'sinopac', label: '只用永豐', hint: '只向永豐 Shioaji 取價' },
  { value: 'fubon', label: '只用富邦', hint: '只向富邦新一代 API 取價' },
];

const INTERVALS = [900, 1800, 3600];

function StatusRows({ p }: { p?: ProviderStatus }) {
  return (
    <>
      <div className="kv">
        <span>套件安裝狀態</span>
        <span>{p?.sdk_installed ? '已安裝' : '未安裝'}</span>
      </div>
      <div className="kv">
        <span>登入狀態</span>
        <span>{p?.logged_in ? '已連線' : '未連線'}</span>
      </div>
      {p?.accounts?.length ? (
        <div className="kv">
          <span>帳戶</span>
          <span>{p.accounts.join('、')}</span>
        </div>
      ) : null}
      <div className="kv" style={{ marginBottom: 16 }}>
        <span>訊息</span>
        <span>{p?.message ?? '—'}</span>
      </div>
    </>
  );
}

export default function SettingsModal({
  onClose,
  onChanged,
  showBrokerSettings = true,
}: Props) {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  // 只有外觀可看時，預設就開在外觀，不要停在被藏起來的「行情連線」
  const [section, setSection] = useState<string>(
    showBrokerSettings ? 'connection' : 'appearance',
  );
  const [tab, setTab] = useState<AccountProvider>('sinopac');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [theme, setTheme] = useState(loadTheme);
  const [trend, setTrend] = useState<TrendPalette>(loadTrendPalette);

  const sections = SECTIONS.filter((s) => {
    if (showBrokerSettings) return true;
    return s.id === 'appearance';
  });
  const [interval, setIntervalSeconds] = useState<number | null>(null);
  const [autostart, setAutostartState] = useState<boolean | null>(null);

  // 富邦
  const [accountId, setAccountId] = useState('');
  const [password, setPassword] = useState('');
  const [certPath, setCertPath] = useState('');
  const [certPassword, setCertPassword] = useState('');

  // 永豐
  const [apiKey, setApiKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [simulation, setSimulation] = useState(false);

  // 元大（僅帳務）
  const [yAccount, setYAccount] = useState('');
  const [yPassword, setYPassword] = useState('');
  const [ySdkPath, setYSdkPath] = useState('');

  const [save, setSave] = useState(true);

  const reload = async () => {
    try {
      const s = await api.status();
      setStatus(s);
      setAccountId(s.settings.fubon.accountId);
      setCertPath(s.settings.fubon.certPath);
      setSimulation(s.settings.sinopac.simulation);
      setYAccount(s.settings.yuanta.account);
      setYSdkPath(s.settings.yuanta.sdkPath);
      setIntervalSeconds(s.settings.refreshSeconds);
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '讀取狀態失敗' });
    }
  };

  useEffect(() => {
    // 瀏覽器版只開外觀時不必打本機 status／autostart
    if (!showBrokerSettings) return;
    void reload();
    void getAutostart().then(setAutostartState);
  }, [showBrokerSettings]);

  const toggleAutostart = async (next: boolean) => {
    const result = await setAutostart(next);
    if (result === null) {
      setMsg({ kind: 'err', text: '瀏覽器模式無法設定開機啟動' });
      return;
    }
    setAutostartState(result);
    setMsg({
      kind: 'ok',
      text: result ? '已設定開機時自動啟動' : '已取消開機自動啟動',
    });
  };

  const pickTheme = (id: string) => {
    setTheme(id);
    applyTheme(id);
    saveTheme(id);
  };

  const pickTrend = (id: TrendPalette) => {
    setTrend(id);
    applyTrendPalette(id);
    saveTrendPalette(id);
  };

  const pickInterval = async (seconds: number) => {
    setBusy(true);
    try {
      await api.setRefreshSeconds(seconds);
      await reload();
      onChanged();
      setMsg({ kind: 'ok', text: `自動更新間隔已改為每 ${intervalLabel(seconds)}` });
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '設定失敗' });
    } finally {
      setBusy(false);
    }
  };

  const changeMode = async (mode: ProviderMode) => {
    setBusy(true);
    try {
      await api.setProvider(mode);
      await reload();
      onChanged();
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '切換失敗' });
    } finally {
      setBusy(false);
    }
  };

  const doLogin = async () => {
    setBusy(true);
    setMsg({ kind: 'info', text: '連線中，可能需要幾秒…' });
    try {
      const r =
        tab === 'yuanta'
          ? await api.loginYuanta({
              account: yAccount,
              password: yPassword || undefined,
              sdkPath: ySdkPath,
              save,
            })
          : tab === 'fubon'
          ? await api.loginFubon({
              accountId,
              password: password || undefined,
              certPath,
              certPassword,
              save,
            })
          : await api.loginSinopac({
              apiKey: apiKey || undefined,
              secretKey: secretKey || undefined,
              simulation,
              save,
            });
      setMsg({ kind: r.ok ? 'ok' : 'err', text: r.message });
      setPassword('');
      setSecretKey('');
      setYPassword('');
      await reload();
      onChanged();
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : '登入失敗' });
    } finally {
      setBusy(false);
    }
  };

  const doLogout = async () => {
    setBusy(true);
    try {
      await api.logoutProvider(tab);
      await reload();
      onChanged();
      setMsg({ kind: 'info', text: '已登出' });
    } finally {
      setBusy(false);
    }
  };

  const current = status?.providers[tab];
  const mode = status?.provider ?? 'auto';
  const onConnection = section === 'connection';
  const cloud = status?.cloud;

  return (
    <Modal
      title="設定"
      description="連線、外觀與更新頻率。所有變更立即生效。"
      maxWidth={760}
      height={600}
      onClose={onClose}
      footer={
        onConnection ? (
          <>
            <button
              className="btn danger"
              onClick={doLogout}
              disabled={busy || !current?.logged_in}
            >
              登出
            </button>
            <span className="grow" />
            <button className="btn primary" onClick={doLogin} disabled={busy}>
              {busy ? '連線中…' : '登入 / 重新連線'}
            </button>
          </>
        ) : (
          <span className="footer-note">變更已即時生效並自動儲存</span>
        )
      }
    >
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}

      <Tabs.Root
        className="settings"
        orientation="vertical"
        value={section}
        onValueChange={(v) => {
          setSection(v);
          setMsg(null);
        }}
      >
        <Tabs.List className="settings-nav" aria-label="設定分類">
          {sections.map((s) => (
            <Tabs.Trigger key={s.id} value={s.id}>
              <span className="ico" aria-hidden="true">
                {s.icon}
              </span>
              {s.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>

        {/* ---------------- 行情連線 ---------------- */}
        <Tabs.Content className="settings-pane" value="connection">
          <h4>行情連線</h4>
          <p className="pane-hint">主要來源失效時會自動改用備援。</p>

          <div className="field">
            <label id="provider-mode-label">行情來源</label>
            <div
              className="seg-toggle"
              style={{ width: '100%' }}
              role="radiogroup"
              aria-labelledby="provider-mode-label"
            >
              {MODES.map((m) => (
                <button
                  key={m.value}
                  role="radio"
                  aria-checked={mode === m.value}
                  className={mode === m.value ? 'on' : ''}
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() => void changeMode(m.value)}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="hint" style={{ margin: '6px 0 0' }}>
              {MODES.find((m) => m.value === mode)?.hint}
              {status?.activeProvider &&
                ` · 目前供應報價：${status.providers[status.activeProvider].label}`}
            </p>
          </div>

          <div className="seg-toggle" style={{ width: '100%', marginBottom: 14 }}>
            {(
              [
                { code: 'sinopac', label: '永豐' },
                { code: 'yuanta', label: '元大' },
                { code: 'fubon', label: '富邦' },
              ] as { code: AccountProvider; label: string }[]
            ).map(({ code, label }) => {
              const st = status?.providers[code];
              return (
                <button
                  key={code}
                  className={tab === code ? 'on' : ''}
                  style={{ flex: 1 }}
                  aria-pressed={tab === code}
                  onClick={() => setTab(code)}
                >
                  <span
                    className={`dot ${st?.logged_in ? 'live' : st?.sdk_installed ? 'warn' : 'off'}`}
                  />
                  {label}
                </button>
              );
            })}
          </div>

          {tab === 'yuanta' ? (
            <>
              <StatusRows p={status?.providers.yuanta} />
              <div className="notice info">元大僅用於庫存查詢，不取行情也不下單。</div>
              <div className="field">
                <label>帳號（S + 分公司代號 4 碼 + 帳號 7 碼）</label>
                <input
                  value={yAccount}
                  onChange={(e) => setYAccount(e.target.value.toUpperCase())}
                  placeholder="S12340000001"
                />
              </div>
              <div className="field">
                <label>密碼（留空則沿用已存的密碼）</label>
                <input
                  type="password"
                  value={yPassword}
                  onChange={(e) => setYPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </div>
              <div className="field">
                <label>SDK 目錄（需含 YuantaSparkAPI.dll）</label>
                <input value={ySdkPath} onChange={(e) => setYSdkPath(e.target.value)} />
              </div>
            </>
          ) : tab === 'fubon' ? (
            <>
              <StatusRows p={status?.providers.fubon} />
              <div className="field">
                <label>身分證字號 / 登入 ID</label>
                <input value={accountId} onChange={(e) => setAccountId(e.target.value)} />
              </div>
              <div className="field">
                <label>登入密碼（留空則沿用已存的密碼）</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </div>
              <div className="field">
                <label>憑證位置（資料夾或 .pfx 檔）</label>
                <input value={certPath} onChange={(e) => setCertPath(e.target.value)} />
              </div>
              <div className="field">
                <label>憑證密碼（富邦常見為身分證字號，不一定是空白）</label>
                <input
                  type="password"
                  value={certPassword}
                  onChange={(e) => setCertPassword(e.target.value)}
                />
              </div>
              <div className="kv" style={{ marginBottom: 12 }}>
                <span>實際使用的憑證檔</span>
                <span>{status?.settings.fubon.resolvedCertPath || '—'}</span>
              </div>
            </>
          ) : (
            <>
              <StatusRows p={status?.providers.sinopac} />
              <div className="field">
                <label>API Key（留空則沿用已存的金鑰）</label>
                <input
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={status?.settings.sinopac.apiKeyMasked || '貼上永豐 API Key'}
                />
              </div>
              <div className="field">
                <label>Secret Key（留空則沿用已存的金鑰）</label>
                <input
                  type="password"
                  value={secretKey}
                  onChange={(e) => setSecretKey(e.target.value)}
                  placeholder="••••••••"
                />
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={simulation}
                  onChange={(e) => setSimulation(e.target.checked)}
                />
                使用模擬環境（simulation）
              </label>
            </>
          )}

          <label className="check">
            <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
            將這些設定寫回 config.ini
          </label>
        </Tabs.Content>

        {/* ---------------- 外觀 ---------------- */}
        <Tabs.Content className="settings-pane" value="appearance">
          {/* 漲跌色放最上面，進「外觀」就能看到，不必往下捲 */}
          <h4>漲跌顏色</h4>
          <p className="pane-hint">
            紅漲綠跌（台股）或綠漲紅跌（國際）。只改顏色，上漲仍是漲、下跌仍是跌。
          </p>

          <div className="trend-palette-grid">
            {TREND_PALETTES.map((p) => (
              <button
                key={p.id}
                type="button"
                className="trend-palette-card"
                aria-pressed={trend === p.id}
                onClick={() => pickTrend(p.id)}
              >
                <TrendCandlePreview up={p.up} down={p.down} />
                <span className="trend-palette-meta">
                  <span className="trend-palette-name">
                    {p.label}
                    {trend === p.id && <span className="tick">✓</span>}
                  </span>
                  <span className="trend-palette-hint">{p.hint}</span>
                </span>
              </button>
            ))}
          </div>

          <h4 style={{ marginTop: 22 }}>主題色系</h4>
          <p className="pane-hint">只影響強調色、背景與圓環色盤，不影響漲跌色。</p>

          <div className="theme-grid">
            {THEMES.map((t) => (
              <button
                key={t.id}
                className="theme-card"
                aria-pressed={theme === t.id}
                onClick={() => pickTheme(t.id)}
              >
                <span className="theme-dots">
                  <span style={{ background: t.vars['--chart-1'] }} />
                  <span style={{ background: t.vars['--chart-2'] }} />
                  <span style={{ background: t.vars['--chart-3'] }} />
                </span>
                <span className="theme-name">
                  {t.label}
                  {theme === t.id && <span className="tick">✓</span>}
                </span>
              </button>
            ))}
          </div>
        </Tabs.Content>

        {/* ---------------- 更新與資料 ---------------- */}
        <Tabs.Content className="settings-pane" value="updates">
          <h4>自動更新間隔</h4>
          <p className="pane-hint">按右上角的「更新」可隨時立即抓取。</p>

          <div className="interval-grid">
            {INTERVALS.map((s) => (
              <button
                key={s}
                aria-pressed={interval === s}
                disabled={busy}
                onClick={() => void pickInterval(s)}
              >
                每 {intervalLabel(s)}
              </button>
            ))}
          </div>

          <h4 style={{ marginTop: 22 }}>背景常駐</h4>
          <p className="pane-hint">按 X 會收到系統匣繼續更新，結束請用系統匣選單。</p>

          {autostart !== null && (
            <label className="check">
              <input
                type="checkbox"
                checked={autostart}
                onChange={(e) => void toggleAutostart(e.target.checked)}
              />
              開機時自動啟動
            </label>
          )}

          <div className="kv" style={{ marginTop: 18 }}>
            <span>目前間隔</span>
            <span>{interval ? `每 ${intervalLabel(interval)}` : '—'}</span>
          </div>
          <div className="kv">
            <span>設定檔位置</span>
            <span>backend／config.ini</span>
          </div>
          <div className="kv">
            <span>持倉資料</span>
            <span>backend／data／portfolio.json</span>
          </div>
        </Tabs.Content>

        {/* ---------------- 雲端同步 ---------------- */}
        {/*
          這一頁只顯示狀態，不提供開關 —— 啟用與 token 都在 config.ini 的
          [cloud] 段，那裡本來就是機密的存放處。做成表單只會多一條把 token
          寫進畫面的路徑。

          存在的理由是「安靜重試」的另一半：推送失敗不該打擾你，但必須查得到。
          否則 token 打錯會安靜地失敗好幾週，等你出門用瀏覽器才發現 ——
          而且看到的還是「這台電腦沒有開機」這種錯誤的原因。
        */}
        <Tabs.Content className="settings-pane" value="cloud">
          <h4>雲端同步</h4>
          <p className="pane-hint">
            把行情與每日淨值推到雲端，讓你從別台電腦用瀏覽器查看。
            <strong>本機功能完全不依賴它</strong>，推送失敗也不會影響任何東西。
          </p>

          {!cloud?.enabled ? (
            <div className="notice info">
              尚未啟用。在 <code>backend／config.ini</code> 的 <code>[cloud]</code> 段設定
              <code>enabled</code>、<code>base_url</code> 與 <code>agent_token</code>，
              重啟後端後生效。服務端的建置見 <code>cloud／README.md</code>。
            </div>
          ) : (
            <>
              <div className="kv">
                <span>雲端位址</span>
                <span>{cloud.baseUrl || '—'}</span>
              </div>
              <div className="kv">
                <span>最後一次成功推送</span>
                <span>
                  {cloud.lastPushAt ? `${timeAgo(cloud.lastPushAt)}` : '從未成功'}
                </span>
              </div>
              <div className="kv">
                <span>最近一次錯誤</span>
                <span>{cloud.lastError || '無'}</span>
              </div>
              {/* schema 版本：雲端與本機是分開部署的，落後時新欄位會被靜靜
                  丟掉。查「線上到底跑哪一版」就是看這一行。 */}
              <div className="kv" style={{ marginBottom: 14 }}>
                <span>Schema 版本</span>
                <span>
                  {cloud.cloudSchema == null
                    ? '未知（還沒問到，或雲端是不回報版本的舊映像）'
                    : `雲端 ${cloud.cloudSchema} ／ 本機需要 ${cloud.requiredSchema ?? '—'}`}
                </span>
              </div>

              {cloud.schemaDrift && (
                <div className="notice err">
                  {cloud.schemaDrift.message}
                </div>
              )}

              {cloud.alert && (
                <div className="notice warn">
                  已經連續失敗超過 30 分鐘。遠端看到的數字會停在最後一次成功推送的時間，
                  而且會顯示成「這台電腦沒有開機」—— 先確認 <code>agent_token</code>
                  跟雲端的 <code>AGENT_TOKEN_HASH</code> 是同一組。
                </div>
              )}
              {!cloud.alert && cloud.lastError && (
                <p className="hint">
                  短暫失敗會自己重試，不用理它。連續失敗超過 30 分鐘才會在設定圖示上出現紅點。
                </p>
              )}
            </>
          )}
        </Tabs.Content>
      </Tabs.Root>

    </Modal>
  );
}
