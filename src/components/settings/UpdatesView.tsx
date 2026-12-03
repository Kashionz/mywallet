import { intervalLabel } from '../../format';
import Switch from '../wb/Switch';
import { FormSegmented } from '../form';
import { KvRow, SettingGroup, SettingRow } from './parts';
import { intervalOptions } from './settingsText';

interface Props {
  /** 目前的間隔（秒）：`/api/status` 的值，還沒問到時是 snapshot 帶的；null = 兩邊都沒有 */
  interval: number | null;
  onInterval: (seconds: number) => void;
  /** 開機自動啟動；null = 不是桌面版（瀏覽器模式沒有這個選項） */
  autostart: boolean | null;
  onAutostart: (next: boolean) => void;
}

const TRAY_NOTE = '按 X 會收到系統匣繼續更新，結束請用系統匣選單。';

/**
 * 更新與背景：自動更新間隔、背景常駐（系統匣、開機自動啟動）、資料檔位置。
 * 間隔一按就寫進 config.ini（`POST /api/settings/refresh`），沒有「儲存」。
 */
export default function UpdatesView({ interval, onInterval, autostart, onAutostart }: Props) {
  const options = intervalOptions(interval);
  return (
    <div className="st-view">
      <SettingGroup title="自動更新">
        <SettingRow label="自動更新間隔" desc="隨時可按「立即更新」手動抓取。">
          {(id, desc) => (
            <FormSegmented
              aria-labelledby={id}
              aria-describedby={desc}
              options={options.map((s) => ({ value: String(s), label: <span className="st-num">{intervalLabel(s)}</span> }))}
              value={interval == null ? '' : String(interval)}
              onChange={(v) => onInterval(Number(v))}
              // 送出中不停用（停用會把焦點從剛按的那顆踢到 body）；連按由 SettingsPage 排隊、只送最後一次
              disabled={interval == null}
              className="st-seg"
            />
          )}
        </SettingRow>
      </SettingGroup>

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
