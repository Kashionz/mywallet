import type { ProviderMode, ProviderName, StatusResponse } from '../../types';
import { Field, FormSegmented, TabPanel, Tabs, TextInput } from '../form';
import Switch from '../wb/Switch';
import { ConnDot, ControlRow, KvRow, List, SettingGroup, SettingRow, StatusCard, type StatusTone } from './parts';
import { MODES, PROVIDERS } from './settingsText';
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
  mode,
  tab,
  onTab,
  onMode,
  creds,
  onCreds,
  autoLogin,
  onAutoLogin,
}: Props) {
  const active = status?.activeProvider ? status.providers[status.activeProvider] : null;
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
  const autoLoginRow = (code: ProviderName, name: string) => {
    const on = autoLogin[code];
    if (on === undefined) return null;
    return (
      <List>
        <ControlRow name="開啟 App 時自動連線">
          <Switch
            checked={on}
            label={`${name} 開啟 App 時自動連線`}
            onText="開啟"
            offText="關閉"
            onChange={(next) => onAutoLogin(code, next)}
          />
        </ControlRow>
      </List>
    );
  };

  return (
    <div className="st-view">
      <SettingGroup>
        <SettingRow label="行情來源" desc={modeHint || undefined}>
          {(id, desc) => (
            <FormSegmented
              aria-labelledby={id}
              aria-describedby={desc}
              options={MODES.map((m) => ({ value: m.value, label: m.label }))}
              value={mode}
              // 送出中不停用（停用會把焦點從剛按的那顆踢到 body）；連按由 SettingsPage 排隊、只送最後一次
              onChange={onMode}
              className="st-seg"
            />
          )}
        </SettingRow>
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
          <div className="st-grid-2">
            <Field label="API Key" hint="留空則沿用已存的金鑰">
              <TextInput
                value={creds.apiKey}
                onChange={(e) => onCreds({ apiKey: e.target.value })}
                placeholder={status?.settings.sinopac.apiKeyMasked || '貼上永豐 API Key'}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="Secret Key" hint="留空則沿用已存的金鑰">
              <TextInput
                type="password"
                value={creds.secretKey}
                onChange={(e) => onCreds({ secretKey: e.target.value })}
                placeholder="••••••••"
                autoComplete="off"
              />
            </Field>
          </div>
        </TabPanel>

        <TabPanel idBase={ID_BASE} value="fubon" active={tab === 'fubon'} className="st-conn-panel">
          {statusRows('fubon')}
          {autoLoginRow('fubon', '富邦')}
          <div className="notice info st-notice">富邦可同步台股庫存（現股與融資）與交割戶餘額，也是行情備援（永豐 snapshots 有每日上限）。複委託不在富邦 API 裡，海外持股請手動維護。</div>
          <div className="st-grid-2">
            <Field label="身分證字號 / 登入 ID" hint="留空則沿用已存的帳號">
              <TextInput
                value={creds.accountId}
                onChange={(e) => onCreds({ accountId: e.target.value })}
                placeholder={status?.settings.fubon.accountIdMasked || '尚未設定'}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="登入密碼" hint="留空則沿用已存的密碼">
              <TextInput
                type="password"
                value={creds.password}
                onChange={(e) => onCreds({ password: e.target.value })}
                placeholder="••••••••"
                autoComplete="off"
              />
            </Field>
            <Field label="憑證位置" hint="資料夾或 .pfx 檔；留空則沿用已存的位置">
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
          <List>
            <KvRow name="實際使用的憑證檔" mono>
              {status?.settings.fubon.resolvedCertPathMasked || '—'}
            </KvRow>
          </List>
        </TabPanel>
      </div>

      <label className="check st-check">
        <input type="checkbox" checked={creds.save} onChange={(e) => onCreds({ save: e.target.checked })} />
        將這些設定寫回 config.ini
      </label>
    </div>
  );
}
