import { intervalLabel } from '../../format';
import Switch from '../wb/Switch';
import { Field, FormSegmented } from '../form';
import { ControlRow, KvRow, List, Section } from './parts';
import { intervalOptions } from './settingsText';

interface Props {
  /** 目前的間隔（秒）：`/api/status` 的值，還沒問到時是 snapshot 帶的；null = 兩邊都沒有 */
  interval: number | null;
  onInterval: (seconds: number) => void;
  /** 開機自動啟動；null = 不是桌面版（瀏覽器模式沒有這個選項） */
  autostart: boolean | null;
  onAutostart: (next: boolean) => void;
}

/**
 * 更新與背景（鑽入頁）：舊設定「更新與資料」整頁 —— 自動更新間隔、背景常駐
 * （系統匣、開機自動啟動）、資料檔位置。間隔一按就寫進 config.ini（`POST
 * /api/settings/refresh`），沒有「儲存」。
 */
export default function UpdatesView({ interval, onInterval, autostart, onAutostart }: Props) {
  const options = intervalOptions(interval);
  return (
    <div className="st-view">
      <Field label="自動更新間隔" kind="group" hint="隨時可按「立即更新」手動抓取。">
        <FormSegmented
          options={options.map((s) => ({ value: String(s), label: <span className="st-num">{intervalLabel(s)}</span> }))}
          value={interval == null ? '' : String(interval)}
          onChange={(v) => onInterval(Number(v))}
          // 送出中不停用（停用會把焦點從剛按的那顆踢到 body）；連按由 SettingsModal 排隊、只送最後一次
          disabled={interval == null}
          className="st-seg"
        />
      </Field>

      <Section label="背景常駐">
        {(labelId) => (
          <>
            <p className="st-note">按 X 會收到系統匣繼續更新，結束請用系統匣選單。</p>
            {autostart !== null && (
              <List labelledBy={labelId}>
                <ControlRow name="開機時自動啟動">
                  <Switch
                    checked={autostart}
                    label="開機時自動啟動"
                    onText="開啟"
                    offText="關閉"
                    onChange={onAutostart}
                  />
                </ControlRow>
              </List>
            )}
          </>
        )}
      </Section>

      <Section label="資料位置">
        {(labelId) => (
          <List labelledBy={labelId}>
            <KvRow name="設定檔" mono>
              backend／config.ini
            </KvRow>
            <KvRow name="持倉資料" mono>
              backend／data／portfolio.json
            </KvRow>
          </List>
        )}
      </Section>
    </div>
  );
}
