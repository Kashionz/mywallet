import { timeAgo } from '../../format';
import { useIsMobile } from '../../hooks/useMediaQuery';
import type { CloudStatus } from '../../types';
import { Callout, EmptyState, KvRow, List, RetryButton, StatusCard, type ReadState } from './parts';
import { cloudHeadline } from './settingsText';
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
export default function CloudView({ cloud, state, onRetry }: {
  cloud: CloudStatus | undefined;
  /** `/api/status` 讀到了沒。沒讀到 ≠ 沒啟用，不能叫人去改 config.ini */
  state: ReadState;
  onRetry: () => Promise<unknown>;
}) {
  const isMobile = useIsMobile();
  if (isMobile) return <MobileCloud cloud={cloud} state={state} onRetry={onRetry} />;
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
            status={cloud.alert ? '連不上雲端' : cloud.lastError ? '重新連線中' : '運作中'}
            tone={cloud.alert || cloud.schemaDrift ? 'err' : cloud.lastError ? 'warn' : 'ok'}
            sub={`最後一次成功推送 ${cloud.lastPushAt ? timeAgo(cloud.lastPushAt) : '從未成功'}`}
          />
          <List>
            <KvRow name="雲端位址" mono>
              {cloud.baseUrl || '—'}
            </KvRow>
            {/* 原因只在連續失敗夠久時才列：短暫斷線會自己重試、下次成功就消失，
                一直掛著一行錯誤只會讓人以為壞了 */}
            {cloud.alert && cloud.lastError && <KvRow name="原因">{cloud.lastError}</KvRow>}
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
              已經超過 30 分鐘連不上雲端，遠端看到的數字會停在最後一次成功同步的時間。
              網路與雲端主機都正常的話，確認 <code>agent_token</code> 跟雲端的{' '}
              <code>AGENT_TOKEN_HASH</code> 是同一組。
            </div>
          )}
        </>
      )}
    </div>
  );
}

const SETUP = (
  <>
    <p>
      在 <code>backend／config.ini</code> 的 <code>[cloud]</code> 段設定這三項，重啟後端後生效：
    </p>
    <ul>
      <li><code>enabled</code></li>
      <li><code>base_url</code></li>
      <li><code>agent_token</code></li>
    </ul>
    <p>
      服務端的建置見 <code>cloud／README.md</code>。
    </p>
  </>
);

/** 一句一行，不斷在詞中間 */
const Purpose = () => (
  <p className="mx-set-desc">
    <span>把行情與每日淨值推到雲端，別台電腦也能看。</span>
    <span>本機不依賴它，推送失敗不影響記帳。</span>
  </p>
);

/** 手機：先回答「連上了沒」，再講這是什麼、為什麼連不上 */
function MobileCloud({ cloud, state, onRetry }: { cloud: CloudStatus | undefined; state: ReadState; onRetry: () => Promise<unknown> }) {
  const icon = <SectionIcon id="cloud" />;
  if (!cloud) {
    return (
      <div className="mx-set-panel">
        {state === 'error' ? (
          <StatusCard icon={icon} title="雲端同步" status="讀不到雲端狀態" tone="warn" sub="本機服務沒有回應，同步可能還在進行。">
            <RetryButton onRetry={onRetry} />
          </StatusCard>
        ) : (
          <StatusCard icon={icon} title="雲端同步" status="讀取中…" tone={null} />
        )}
        <Purpose />
      </div>
    );
  }
  if (!cloud.enabled) {
    return (
      <div className="mx-set-panel">
        <EmptyState icon={icon} title="雲端同步尚未啟用" lead={<Purpose />}>{SETUP}</EmptyState>
      </div>
    );
  }
  const head = cloudHeadline(cloud);
  return (
    <div className="mx-set-panel">
      <StatusCard
        icon={icon}
        title="雲端同步"
        status={head.text}
        tone={head.tone}
        sub={cloud.lastPushAt ? `最後一次成功推送 ${timeAgo(cloud.lastPushAt)}` : '已啟用，等第一次成功推送'}
      />
      {cloud.schemaDrift && <Callout kind="err">{cloud.schemaDrift.message}</Callout>}
      {cloud.alert && (
        <Callout kind="warn">
          超過 30 分鐘連不上，遠端看到的數字停在最後一次成功推送。網路與雲端主機都正常的話，確認{' '}
          <code>agent_token</code> 跟雲端的 <code>AGENT_TOKEN_HASH</code> 是同一組。
        </Callout>
      )}
      <List>
        <KvRow name="雲端位址" mono>{cloud.baseUrl || '—'}</KvRow>
        {cloud.alert && cloud.lastError && <KvRow name="原因">{cloud.lastError}</KvRow>}
        <KvRow name="Schema 版本">
          {cloud.cloudSchema == null
            ? '未知，雲端還沒回報'
            : `雲端 ${cloud.cloudSchema}，本機需要 ${cloud.requiredSchema ?? '—'}`}
        </KvRow>
      </List>
      <Purpose />
    </div>
  );
}
