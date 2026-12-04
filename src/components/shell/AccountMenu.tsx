import { useState } from 'react';
import * as Menu from 'radix-ui/dropdown-menu';
import type { SettingsView } from '../../modalTypes';
import { DISPLAY_NAME_INPUT_ID, useDisplayName } from '../../displayName';
import { APPEARANCES, applyAppearance, loadAppearance, saveAppearance, type Appearance } from '../../theme';
import { GearGlyph } from '../../navIcons';
import pkg from '../../../package.json';
import Avatar from './Avatar';

/**
 * 側欄左下的帳號鈕：頭像（頭貼，沒有就是顯示名稱的第一個字）＋名稱，點開是帳號選單 ——
 * 最上面一列是頭像＋名稱（點了跳到設定、名稱欄位直接可以打字），再來設定、資料匯出、
 * 外觀（跟隨系統／淺色／深色）、版本。換頭貼、移除頭貼在設定 › 外觀 › 帳號。
 * 在設定頁時帳號鈕不標成選取（使用者要求：不用一直亮著）。
 *
 * 桌面版沒有登入帳號，名稱是使用者自己取的（設定 › 外觀 › 顯示名稱）。
 * 雲端同步連續失敗時頭像與「設定」各點一個紅點（原本點在側欄的設定鈕上）。
 */
interface Props {
  onSettings: (view?: SettingsView) => void;
  /** 雲端推送連續失敗超過 30 分鐘 */
  alert?: boolean;
  /** 側欄收成只剩圖示的窄軌：只畫頭像，選單往右開 */
  compact?: boolean;
}

/** 設定頁打開之後把焦點放到顯示名稱欄位（頁面是下一格才畫出來，最多等半秒） */
function focusNameField(tries = 10): void {
  const el = document.getElementById(DISPLAY_NAME_INPUT_ID) as HTMLInputElement | null;
  if (el) {
    el.focus();
    el.select();
    el.scrollIntoView?.({ block: 'center' });
  } else if (tries > 0) {
    setTimeout(() => focusNameField(tries - 1), 50);
  }
}

export default function AccountMenu({ onSettings, alert = false, compact = false }: Props) {
  const name = useDisplayName();
  // 選單每次打開都重讀：設定頁改過外觀之後，這裡的勾要跟著對
  const [appearance, setAppearance] = useState<Appearance>(loadAppearance);

  const pickAppearance = (mode: string) => {
    const next = mode as Appearance;
    setAppearance(next);
    applyAppearance(next);
    saveAppearance(next);
  };

  return (
    <Menu.Root modal={false} onOpenChange={(open) => open && setAppearance(loadAppearance())}>
      <Menu.Trigger asChild>
        <button
          type="button"
          className="sb-account"
          aria-label={alert ? `${name}，帳號選單（雲端同步異常）` : `${name}，帳號選單`}
          title={compact ? name : undefined}
          data-focus-key="account"
        >
          <Avatar>{alert && <i className="alert-dot" />}</Avatar>
          <span className="sb-account-name" aria-hidden="true">
            {name}
          </span>
          <svg className="sb-account-chev" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m8 10 4-4 4 4M8 14l4 4 4-4" />
          </svg>
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="wb-menu sb-menu"
          side={compact ? 'right' : 'top'}
          align={compact ? 'end' : 'start'}
          sideOffset={8}
          collisionPadding={12}
        >
          {/* 第一列：頭像＋名稱，點了直接去設定改名稱與頭貼 */}
          <Menu.Item
            className="wb-menu-item sb-menu-head"
            onSelect={() => {
              onSettings('main');
              focusNameField();
            }}
          >
            <Avatar size="lg" />
            <b className="sb-menu-who">{name}</b>
          </Menu.Item>
          <Menu.Separator className="sb-menu-sep" />
          <Menu.Item className="wb-menu-item sb-menu-item" onSelect={() => onSettings()}>
            <GearGlyph className="ico" />
            設定
            {alert && (
              <span className="sb-menu-note is-alert">
                <i aria-hidden="true" />
                雲端同步異常
              </span>
            )}
          </Menu.Item>
          <Menu.Item className="wb-menu-item sb-menu-item" onSelect={() => onSettings('export')}>
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />
            </svg>
            資料匯出
          </Menu.Item>
          <Menu.Sub>
            <Menu.SubTrigger className="wb-menu-item sb-menu-item">
              <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="8" />
                <path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" stroke="none" />
              </svg>
              外觀
              <span className="sb-menu-note">{APPEARANCES.find((a) => a.id === appearance)?.label}</span>
              <svg className="sb-menu-more" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m9 6 6 6-6 6" />
              </svg>
            </Menu.SubTrigger>
            <Menu.Portal>
              <Menu.SubContent className="wb-menu sb-menu" sideOffset={6} alignOffset={-6}>
                <Menu.RadioGroup value={appearance} onValueChange={pickAppearance}>
                  {APPEARANCES.map((a) => (
                    <Menu.RadioItem key={a.id} value={a.id} className="wb-menu-item sb-menu-item">
                      {a.label}
                      <Menu.ItemIndicator className="sb-menu-check">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="m5 12.5 4.5 4.5L19 7.5" />
                        </svg>
                      </Menu.ItemIndicator>
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.SubContent>
            </Menu.Portal>
          </Menu.Sub>
          <Menu.Separator className="sb-menu-sep" />
          <div className="sb-menu-foot">MyWallet {pkg.version}</div>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
