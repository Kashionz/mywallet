import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { Field, TextInput } from '../form';
import { Notice, type Msg, StatusCard } from './parts';
import { BrandIcon } from './brandIcons';

export interface BinanceFormState {
  busy: boolean;
  canSubmit: boolean;
}

interface Props {
  formId: string;
  onState: (state: BinanceFormState) => void;
  onChanged: (configured: boolean) => void;
}

/** 金鑰只儲存於本機；這裡不查詢現貨帳戶，也不回填已存的金鑰。 */
export default function BinanceView({ formId, onState, onChanged }: Props) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [apiKey, setApiKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const canSubmit = !loading && !busy && Boolean(apiKey.trim() && secretKey.trim());

  useEffect(() => {
    onState({ busy, canSubmit });
  }, [busy, canSubmit, onState]);

  useEffect(() => {
    let active = true;
    void api.binanceStatus().then((status) => {
      if (active) setConfigured(status.configured);
    }).catch((error) => {
      if (active) setMsg({ kind: 'err', text: error instanceof Error ? error.message : '無法讀取幣安設定' });
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || loading || !apiKey.trim() || !secretKey.trim()) return;
    setBusy(true);
    setMsg(null);
    try {
      const status = await api.binanceCredentials(apiKey.trim(), secretKey.trim());
      setConfigured(status.configured);
      setApiKey('');
      setSecretKey('');
      onChanged(status.configured);
      setMsg({ kind: 'ok', text: '已儲存幣安 API Key，下次同步庫存會使用新金鑰。' });
    } catch (error) {
      setMsg({ kind: 'err', text: error instanceof Error ? error.message : '儲存失敗' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mf-stack">
      {msg && <Notice msg={msg} />}
      <StatusCard
        icon={<BrandIcon brand="binance" />}
        title="幣安現貨"
        status={loading ? '讀取中…' : configured === null ? '—' : configured ? '已設定' : '尚未設定'}
        tone={configured ? 'ok' : 'off'}
        sub={configured ? '金鑰已存在這台電腦，同步庫存時使用' : '填入兩組金鑰並儲存後開始同步'}
      />
      <p className="notice info">請使用只有讀取權限的 API Key，不啟用交易、提領或合約權限。金鑰只儲存在本機；更換時請重新填入兩組金鑰。</p>
      <form id={formId} className="mf-stack" onSubmit={save}>
        <Field label="API Key"><TextInput type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} autoComplete="off" spellCheck={false} disabled={busy} /></Field>
        <Field label="Secret Key"><TextInput type="password" value={secretKey} onChange={(event) => setSecretKey(event.target.value)} autoComplete="off" disabled={busy} /></Field>
      </form>
    </div>
  );
}
