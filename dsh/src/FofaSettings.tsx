import { useEffect, useState } from 'react';
import type { FofaSettings as Settings } from '../../src/types';
import { readResponse } from '../../src/api/client';
import styles from './settings.css';

async function request(method: 'GET' | 'PUT' | 'DELETE', values?: { email: string; key: string }) {
  const response = await fetch('./aeyes/api/settings/fofa', {
    method,
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(values ?? {}),
  });
  if (response.status === 401 || response.status === 403) throw new Error('请使用 DSH 所有者会话打开此页面。');
  return readResponse<Settings>(response);
}

export function FofaSettings() {
  const [saved, setSaved] = useState<Settings>();
  const [email, setEmail] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState(0);

  function update(data: Settings) {
    setSaved(data);
    setEmail(data.email);
    setKey('');
    setConfirm(false);
  }

  useEffect(() => {
    let active = true;
    setError('');
    request('GET').then(data => {
      if (active) update(data);
    }).catch((e: Error) => {
      if (active) setError(e.message);
    });
    return () => { active = false; };
  }, [retry]);

  async function submit(method: 'PUT' | 'DELETE') {
    if (busy || !saved?.writable) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const data = await request(method, method === 'PUT' ? { email: email.trim(), key: key.trim() } : undefined);
      update(data);
      setMessage(method === 'PUT' ? '凭证已保存，尚未在线验证。' : '已清除插件凭证。');
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="aeyes-credentials" aria-label="FOFA 凭证">
      <style>{styles}</style>
      <header>
        <h3>FOFA 凭证</h3>
        {saved && <span data-source={saved.source}>
          {{ none: '未配置', dsh: '已配置', environment: '使用环境变量' }[saved.source]}
        </span>}
      </header>
      {saved ? (
        <form autoComplete="off" onSubmit={event => {
          event.preventDefault();
          if (!confirm) void submit('PUT');
        }} onChange={() => { setError(''); setMessage(''); }}>
          <p>凭证保存在 DSH 凭证库中，保存后立即生效。已有密钥不会回显。</p>
          <fieldset disabled={busy || !saved.writable || confirm}>
            <label>FOFA 账号邮箱
              <input type="email" value={email} required maxLength={254} autoComplete="off"
                placeholder="name@example.com" onChange={event => setEmail(event.target.value)} />
            </label>
            <label>API Key
              <input type="password" value={key} required maxLength={1024} autoComplete="new-password"
                spellCheck={false} placeholder={saved.source === 'none' ? '请输入 API Key' : '如需更换凭证，请输入新的 API Key'}
                onChange={event => setKey(event.target.value)} />
            </label>
          </fieldset>
          {!saved.writable ? <p>当前 DSH 凭证库为只读。</p> : confirm ? (
            <footer>
              <p>清除已保存的凭证？{saved.hasEnvironment && '清除后将使用环境变量。'}</p>
              <button type="button" disabled={busy} onClick={() => setConfirm(false)}>取消</button>
              <button type="button" className="remove" disabled={busy} onClick={() => void submit('DELETE')}>确认清除</button>
            </footer>
          ) : (
            <footer>
              {saved.source === 'dsh' && <button type="button" className="remove" disabled={busy}
                onClick={() => { setMessage(''); setError(''); setConfirm(true); }}>清除凭证</button>}
              <button className="save" type="submit" disabled={busy || !email.trim() || !key.trim()}>
                {busy ? '正在保存…' : '保存凭证'}
              </button>
            </footer>
          )}
        </form>
      ) : error ? <button type="button" onClick={() => setRetry(n => n + 1)}>重试</button> : <p>正在读取配置…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
