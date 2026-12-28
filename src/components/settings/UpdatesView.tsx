import { useId } from 'react';
import { intervalLabel } from '../../format';
import { useIsMobile } from '../../hooks/useMediaQuery';
import { TickMeter } from '../mx/Kit';
import Switch from '../wb/Switch';
import { FormSegmented } from '../form';
import { KvRow, SettingGroup, SettingRow } from './parts';
import { intervalOptions, updatesPerDay } from './settingsText';

interface Props {
  /** 目前的間隔（秒）：`/api/status` 的值，還沒問到時是 snapshot 帶的；null = 兩邊都沒有 */
  interval: number | null;
  onInterval: (seconds: number) => void;
  /** 開機自動啟動；null = 不是桌面版（瀏覽器模式沒有這個選項） */
  autostart: boolean | null;
  onAutostart: (next: boolean) => void;
}

/** 一天超過這麼多次，刻度會擠成一片：只寫次數、不畫 */
const MAX_DAY_TICKS = 144;

const TRAY_NOTE = '按 X 會收到系統匣繼續更新，結束請用系統匣選單。';

/**
 * 更新與背景：自動更新間隔、背景常駐（系統匣、開機自動啟動）、資料檔位置。
 * 間隔一按就寫進 config.ini（`POST /api/settings/refresh`），沒有「儲存」。
 */
export default function UpdatesView({ interval, onInterval, autostart, onAutostart }: Props) {
  const options = intervalOptions(interval);
  const isMobile = useIsMobile();
  const hintId = `st-upd-${useId().replace(/:/g, '')}`;
  const perDay = interval ? updatesPerDay(interval) : 0;
  // 手機：大字已經講了「每 30 分鐘」，分段鈕直接接在刻度底下，不再寫兩次組名與列名
  const picker = (aria: { 'aria-label'?: string; 'aria-labelledby'?: string; 'aria-describedby'?: string }) => (
    <FormSegmented
      {...aria}
      options={options.map((s) => ({ value: String(s), label: <span className="st-num">{intervalLabel(s)}</span> }))}
      value={interval == null ? '' : String(interval)}
      onChange={(v) => onInterval(Number(v))}
      // 送出中不停用（停用會把焦點從剛按的那顆踢到 body）；連按由 SettingsPage 排隊、只送最後一次
      disabled={interval == null}
      className="st-seg"
    />
  );
  return (
    <div className={isMobile ? 'mx-set-panel' : 'st-view'}>
      {isMobile ? (
        <div className="mx-set-freq">
          <span className="t">{interval === null ? '—' : `每 ${intervalLabel(interval)}`}</span>
          <span className="s">
            {interval === null
              ? '還沒讀到更新間隔'
              : `一天最多更新 ${perDay.toLocaleString('en-US')} 次${perDay <= MAX_DAY_TICKS ? '，一格是一次' : ''}`}
          </span>
          {/* 一格＝一次更新、整條＝一天：換間隔時看得到變密或變疏 */}
          {perDay > 0 && perDay <= MAX_DAY_TICKS && (
            <TickMeter value={perDay} max={perDay} total={perDay} label={`一天更新 ${perDay} 次`} />
          )}
          {picker({ 'aria-label': '自動更新間隔', 'aria-describedby': hintId })}
          <p className="mx-set-foot" id={hintId}>隨時可按「立即更新」手動抓取。</p>
        </div>
      ) : (
        <SettingGroup title="自動更新">
          <SettingRow label="自動更新間隔" desc="隨時可按「立即更新」手動抓取。">
            {(id, desc) => picker({ 'aria-labelledby': id, 'aria-describedby': desc })}
          </SettingRow>
        </SettingGroup>
      )}

      <SettingGroup title="背景常駐">
        {autostart !== null ? (
          <SettingRow label="開機時自動啟動" desc={TRAY_NOTE}>
            {() => (
              <Switch checked={autostart} label="開機時自動啟動" onText="開啟" offText="關閉" onChange={onAutostart} />
            )}
          </SettingRow>
        ) : (
          <p className="st-note stp-note">{TRAY_NOTE}</p>
        )}
      </SettingGroup>

      <SettingGroup title="資料位置">
        <KvRow name="設定檔" mono>
          backend／config.ini
        </KvRow>
        <KvRow name="持倉資料" mono>
          backend／data／portfolio.json
        </KvRow>
      </SettingGroup>
    </div>
  );
}
