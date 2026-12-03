import { timeAgo } from '../../format';
import type { CloudStatus } from '../../types';
import { EmptyState, KvRow, List, StatusCard } from './parts';
import { SectionIcon } from './icons';

/**
 * 雲端同步：舊設定的「雲端同步」整頁。
 *
 * 這一頁只顯示狀態，不提供開關 —— 啟用與 token 都在 config.ini 的 [cloud] 段，那裡
 * 本來就是機密的存放處。做成表單只會多一條把 token 寫進畫面的路徑。
 *
 * 存在的理由是「安靜重試」的另一半：推送失敗不該打擾你，但必須查得到。否則 token
 * 打錯會安靜地失敗好幾週，等你出門用瀏覽器才發現 —— 而且看到的還是「這台電腦沒有
 * 開機」這種錯誤的原因。
 */
export default function CloudView({ cloud }: { cloud: CloudStatus | undefined }) {
  return (
    <div className="st-view">
      <p className="st-note">
        把行情與每日淨值推到雲端，讓你從別台電腦用瀏覽器查看。
        <strong>本機功能完全不依賴它</strong>，推送失敗也不會影響任何東西。
      </p>

      {!cloud?.enabled ? (
        <EmptyState icon={<SectionIcon id="cloud" />} title="雲端同步尚未啟用">
          <p>
            在 <code>backend／config.ini</code> 的 <code>[cloud]</code> 段設定這三項，重啟後端後生效：
          </p>
          <ul className="stp-codes">
            <li>
              <code>enabled</code>
            </li>
            <li>
              <code>base_url</code>
            </li>
            <li>
              <code>agent_token</code>
            </li>
          </ul>
          <p>
            服務端的建置見 <code>cloud／README.md</code>。
          </p>
        </EmptyState>
      ) : (
        <>
          <StatusCard
            icon={<SectionIcon id="cloud" />}
            title="雲端同步"
            status={cloud.alert ? '連續推送失敗' : cloud.lastError ? '最近有失敗' : '運作中'}
            tone={cloud.alert || cloud.schemaDrift ? 'err' : cloud.lastError ? 'warn' : 'ok'}
            sub={`最後一次成功推送 ${cloud.lastPushAt ? timeAgo(cloud.lastPushAt) : '從未成功'}`}
          />
          <List>
            <KvRow name="雲端位址" mono>
              {cloud.baseUrl || '—'}
            </KvRow>
            <KvRow name="最近一次錯誤">{cloud.lastError || '無'}</KvRow>
            {/* schema 版本：雲端與本機是分開部署的，落後時新欄位會被靜靜丟掉。
                查「線上到底跑哪一版」就是看這一行。 */}
            <KvRow name="Schema 版本">
              {cloud.cloudSchema == null ? (
                '未知（還沒問到，或雲端是不回報版本的舊映像）'
              ) : (
                <>
                  雲端 <span className="st-num">{cloud.cloudSchema}</span> ／ 本機需要{' '}
                  <span className="st-num">{cloud.requiredSchema ?? '—'}</span>
                </>
              )}
            </KvRow>
          </List>

          {cloud.schemaDrift && <div className="notice err st-notice">{cloud.schemaDrift.message}</div>}

          {cloud.alert && (
            <div className="notice warn st-notice">
              已經連續失敗超過 30 分鐘。遠端看到的數字會停在最後一次成功推送的時間，
              而且會顯示成「這台電腦沒有開機」—— 先確認 <code>agent_token</code>{' '}
              跟雲端的 <code>AGENT_TOKEN_HASH</code> 是同一組。
            </div>
          )}
          {!cloud.alert && cloud.lastError && (
            <p className="st-note">
              短暫失敗會自己重試，不用理它。連續失敗超過 30 分鐘才會在設定圖示上出現紅點。
            </p>
          )}
        </>
      )}
    </div>
  );
}
