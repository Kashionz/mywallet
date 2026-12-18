import type { Connection, ProviderMode, ProviderName, StatusResponse } from '../../types';
import { useIsMobile } from '../../hooks/useMediaQuery';
import { Field, FormSegmented, TabPanel, Tabs, TextInput } from '../form';
import Switch from '../wb/Switch';
import { ConnDot, ControlRow, KvRow, List, SettingGroup, SettingRow, StatusCard, ToneMark, type StatusTone } from './parts';
import { MODES, PROVIDERS, providerWord } from './settingsText';
import { BrandIcon } from './brandIcons';

/** 富邦／永豐的登入欄位（狀態住在 SettingsPage：切去別類再回來不會掉） */
export interface Credentials {
  accountId: string;
  password: string;
  certPath: string;
  certPassword: string;
  apiKey: string;
  secretKey: string;
  /** 將這些設定寫回 config.ini */
  save: boolean;
}

interface Props {
  status: StatusResponse | null;
  /** 連線狀態：status 還沒回來（或讀不到）時是 snapshot 帶的那份，跟手機設定首頁講同一件事 */
  conn?: Connection | null;
  /** 行情來源（按下去立刻換，不等 status 重讀回來） */
  mode: ProviderMode;
  tab: ProviderName;
  onTab: (tab: ProviderName) => void;
  onMode: (mode: ProviderMode) => void;
  creds: Credentials;
  onCreds: (patch: Partial<Credentials>) => void;
  /** 按下去就換（不等 status 重讀）；status 還沒回來時是 undefined，開關先不畫 */
  autoLogin: Partial<Record<ProviderName, boolean>>;
  onAutoLogin: (provider: ProviderName, next: boolean) => void;
}

const ID_BASE = 'st-conn';

const FUBON_NOTE =
  '富邦可同步台股庫存（現股與融資）與交割戶餘額，也是行情備援（永豐 snapshots 有每日上限）。複委託不在富邦 API 裡，海外持股請手動維護。';

/**
 * 券商連線：舊設定的「行情連線」整頁，行為不變。
 *
 * 行情來源（自動／只用永豐／只用富邦）→ 券商分頁（永豐／富邦）→ 該家的狀態表與
 * 登入欄位 → 寫回 config.ini。登入／登出在下方的操作列（SettingsPage），對象是目前的分頁。
 *
 * 憑證密碼用本機驗證、不試登入是後端的事（CLAUDE.md 規則 4）；這裡只是把欄位送出去。
 */
export default function ConnectionView({
  status,
  conn = status,
  mode,
  tab,
  onTab,
  onMode,
  creds,
  onCreds,
  autoLogin,
  onAutoLogin,
}: Props) {
  const isMobile = useIsMobile();
  const source = isMobile ? conn : status;
  const active = source?.activeProvider ? source.providers?.[source.activeProvider] : null;
  const modeHint = [
    MODES.find((m) => m.value === mode)?.hint,
    active ? `目前供應報價：${active.label}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const statusRows = (code: ProviderName) => {
    const p = status?.providers[code];
    const tone: StatusTone = !p ? 'off' : p.logged_in ? 'ok' : p.sdk_installed ? 'warn' : 'off';
    const text = !p ? '讀取中…' : p.logged_in ? '已連線' : p.sdk_installed ? '未連線' : '未安裝套件';
    // 連線狀態與帳戶已經在狀態卡上，清單只留卡片沒說的（套件、後端訊息）
    const accounts = p?.accounts?.length ? `帳戶 ${p.accounts.join('、')}` : undefined;
    return (
      <>
        <StatusCard
          icon={<BrandIcon brand={code} />}
          title={p?.label || (code === 'sinopac' ? '永豐金' : '富邦')}
          status={text}
          tone={tone}
          sub={accounts}
        />
        <List>
          <KvRow name="套件安裝狀態">{p ? (p.sdk_installed ? '已安裝' : '未安裝') : '—'}</KvRow>
          <KvRow name="訊息">{p?.message || '—'}</KvRow>
        </List>
      </>
    );
  };

  // 只改 config.ini 的 auto_login，不會在按下去時登入。手動登出後的「暫停自動重試」
  // 仍要手動登入一次才解除（後端 retryBlocked）。
  const autoLoginSwitch = (code: ProviderName, name: string) => {
    const on = autoLogin[code];
    if (on === undefined) return null;
    return (
      <ControlRow name="開啟 App 時自動連線">
        <Switch
          checked={on}
          label={`${name} 開啟 App 時自動連線`}
          onText="開啟"
          offText="關閉"
          onChange={(next) => onAutoLogin(code, next)}
        />
      </ControlRow>
    );
  };
  const autoLoginRow = (code: ProviderName, name: string) => {
    const row = autoLoginSwitch(code, name);
    return row && <List>{row}</List>;
  };

  // 手機：從來沒設定過的欄位不寫「留空則沿用」（沒有東西可沿用）。status 還沒讀到時不知道，照寫
  const saved = status?.settings;
  const keep = (text: string, has: string | boolean | undefined) => (isMobile && saved && !has ? undefined : text);

  const sinopacFields = (
    <div className="st-grid-2">
      <Field label="API Key" hint={keep('留空則沿用已存的金鑰', saved?.sinopac.apiKeyMasked)}>
        <TextInput
          value={creds.apiKey}
          onChange={(e) => onCreds({ apiKey: e.target.value })}
          placeholder={status?.settings.sinopac.apiKeyMasked || '貼上永豐 API Key'}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Field label="Secret Key" hint={keep('留空則沿用已存的金鑰', saved?.sinopac.hasCredentials)}>
        <TextInput
          type="password"
          value={creds.secretKey}
          onChange={(e) => onCreds({ secretKey: e.target.value })}
          placeholder="••••••••"
          autoComplete="off"
        />
      </Field>
    </div>
  );

  const fubonFields = (
    <div className="st-grid-2">
      <Field label="身分證字號 / 登入 ID" hint={keep('留空則沿用已存的帳號', saved?.fubon.accountIdMasked)}>
        <TextInput
          value={creds.accountId}
          onChange={(e) => onCreds({ accountId: e.target.value })}
          placeholder={status?.settings.fubon.accountIdMasked || '尚未設定'}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Field label="登入密碼" hint={keep('留空則沿用已存的密碼', saved?.fubon.hasCredentials)}>
        <TextInput
          type="password"
          value={creds.password}
          onChange={(e) => onCreds({ password: e.target.value })}
          placeholder="••••••••"
          autoComplete="off"
        />
      </Field>
      <Field label="憑證位置" hint={keep('資料夾或 .pfx 檔；留空則沿用已存的位置', saved?.fubon.certPathMasked) ?? '資料夾或 .pfx 檔'}>
        <TextInput
          value={creds.certPath}
          onChange={(e) => onCreds({ certPath: e.target.value })}
          placeholder={status?.settings.fubon.certPathMasked || 'C:\\CAFubon\\<身分證字號>'}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Field label="憑證密碼" hint="富邦常見為身分證字號，不一定是空白">
        <TextInput
          type="password"
          value={creds.certPassword}
          onChange={(e) => onCreds({ certPassword: e.target.value })}
          autoComplete="off"
        />
      </Field>
    </div>
  );

  const modePicker = (id: string, desc: string | undefined) => (
    <FormSegmented
      aria-labelledby={id}
      aria-describedby={desc}
      options={MODES.map((m) => ({ value: m.value, label: m.label }))}
      value={mode}
      // 送出中不停用（停用會把焦點從剛按的那顆踢到 body）；連按由 SettingsPage 排隊、只送最後一次
      onChange={onMode}
      className="st-seg"
    />
  );

  const saveCheck = (className: string) => (
    <label className={className}>
      <input type="checkbox" checked={creds.save} onChange={(e) => onCreds({ save: e.target.checked })} />
      將這些設定寫回 config.ini
    </label>
  );

  if (isMobile) {
    // 只用一家的人，另一家「未連線」是正常的：用灰色的減號，不用警示
    const tone = (code: ProviderName): StatusTone => {
      const p = conn?.providers?.[code];
      return p?.restartRequired ? 'warn' : p?.logged_in ? 'ok' : 'off';
    };
    const panel = (code: ProviderName, name: string) => {
      const p = conn?.providers?.[code];
      return (
        <>
          <List>
            <KvRow name="帳戶">{p?.accounts?.length ? p.accounts.join('、') : '—'}</KvRow>
            <KvRow name="套件安裝狀態">{p ? (p.sdk_installed ? '已安裝' : '未安裝') : '—'}</KvRow>
            <KvRow name="訊息">{p?.message || '—'}</KvRow>
            {code === 'fubon' && <KvRow name="實際使用的憑證檔" mono>{status?.settings.fubon.resolvedCertPathMasked || '—'}</KvRow>}
            {autoLoginSwitch(code, name)}
          </List>
          <div className="mx-set-group">
            <h2>{name}登入資料</h2>
            <div className="mx-panel mx-set-fields is-stack">
              {code === 'sinopac' ? sinopacFields : fubonFields}
              {saveCheck('mx-set-check')}
            </div>
            {code === 'fubon' && <p className="mx-set-foot">{FUBON_NOTE}</p>}
          </div>
        </>
      );
    };
    return (
      <>
        {/* 兩家並排當分頁：先看到誰連著，再點進那一家的登入資料 */}
        <Tabs
          items={PROVIDERS.map((p) => ({
            value: p.code,
            label: (
              <>
                <span className="ic"><BrandIcon brand={p.code} /></span>
                <span className="n">{p.name}</span>
                {/* 勾是「連著」，選中是外框：記號貼著字，不掛在圖示角上，才不會看成「選了這一家」 */}
                <span className="s">{conn && <ToneMark tone={tone(p.code)} />}{providerWord(conn?.providers?.[p.code]) ?? '讀取中…'}</span>
              </>
            ),
          }))}
          value={tab}
          onChange={onTab}
          label="券商"
          idBase={ID_BASE}
          className="mx-set-brokers"
        />
        <TabPanel idBase={ID_BASE} value="sinopac" active={tab === 'sinopac'} className="mx-set-panel">
          {panel('sinopac', '永豐')}
        </TabPanel>
        <TabPanel idBase={ID_BASE} value="fubon" active={tab === 'fubon'} className="mx-set-panel">
          {panel('fubon', '富邦')}
        </TabPanel>
        {/* 兩家共用的設定，放在分頁外面自己一組 */}
        <div className="mx-set-group">
          <h2 id="mx-set-mode-l">行情來源</h2>
          {modePicker('mx-set-mode-l', 'mx-set-mode-d')}
          <p className="mx-set-foot" id="mx-set-mode-d">{modeHint.split(' · ').map((t) => <span key={t}>{t}</span>)}</p>
        </div>
      </>
    );
  }

  return (
    <div className="st-view">
      <SettingGroup>
        <SettingRow label="行情來源" desc={modeHint || undefined}>{modePicker}</SettingRow>
      </SettingGroup>

      <div className="st-conn">
        <Tabs
          items={PROVIDERS.map((p) => {
            const st = status?.providers[p.code];
            return {
              value: p.code,
              label: (
                <>
                  <BrandIcon brand={p.code} />
                  {p.code === 'fubon' ? `${p.name}（行情）` : p.name}
                  <ConnDot live={Boolean(st?.logged_in)} />
                </>
              ),
            };
          })}
          value={tab}
          onChange={onTab}
          label="券商"
          idBase={ID_BASE}
          className="st-conn-tabs"
        />

        <TabPanel idBase={ID_BASE} value="sinopac" active={tab === 'sinopac'} className="st-conn-panel">
          {statusRows('sinopac')}
          {autoLoginRow('sinopac', '永豐')}
          {sinopacFields}
        </TabPanel>

        <TabPanel idBase={ID_BASE} value="fubon" active={tab === 'fubon'} className="st-conn-panel">
          {statusRows('fubon')}
          {autoLoginRow('fubon', '富邦')}
          <div className="notice info st-notice">{FUBON_NOTE}</div>
          {fubonFields}
          <List>
            <KvRow name="實際使用的憑證檔" mono>
              {status?.settings.fubon.resolvedCertPathMasked || '—'}
            </KvRow>
          </List>
        </TabPanel>
      </div>

      {saveCheck('check st-check')}
    </div>
  );
}
