import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Loader2, LockKeyhole, ShieldHalf, User } from 'lucide-react';
import { useAuth } from '../store/AuthContext';

export function Login() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (user) return <Navigate to="/" replace />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(username.trim(), password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败，请稍后重试');
      setSubmitting(false);
    }
  };

  return (
    <div className="login-shell">
      <div className="login-grid-bg" />
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark">
            <ShieldHalf size={18} strokeWidth={2} />
          </span>
          <div>
            <strong>暴露面管理控制台</strong>
            <span>Exposure Console · HTTPS</span>
          </div>
        </div>

        <h1>登录安全运营平台</h1>
        <p className="login-sub">统一管理华为云、Azure 中国云、腾讯云与 AWS 中国云的暴露面资产。</p>

        <form className="login-form" onSubmit={submit}>
          <div className="field">
            <label htmlFor="login-username">用户名</label>
            <div className="login-input">
              <User size={13} />
              <input
                id="login-username"
                autoComplete="username"
                value={username}
                placeholder="请输入用户名"
                onChange={(event) => setUsername(event.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="login-password">密码</label>
            <div className="login-input">
              <LockKeyhole size={13} />
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                value={password}
                placeholder="请输入密码"
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          </div>

          {error && <div className="login-error">{error}</div>}

          <button className="btn btn-primary login-submit" type="submit" disabled={submitting}>
            {submitting && <Loader2 size={14} className="spin-icon" />}
            {submitting ? '正在验证…' : '登录'}
          </button>
        </form>

        <div className="login-foot">
          <span>默认管理员：admin / Admin@12345</span>
          <span className="login-tls">TLS 加密传输</span>
        </div>
      </div>
    </div>
  );
}
