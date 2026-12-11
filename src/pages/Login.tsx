import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2, LockKeyhole, ShieldCheck, ShieldHalf, User } from 'lucide-react';
import { api, type AuthProviders } from '../api/client';
import { useAuth } from '../store/AuthContext';

const AAD_ERRORS: Record<string, string> = {
  access_denied: '登录已被取消',
  invalid_state: '登录状态校验失败，请重新发起登录',
  invalid_token: '身份令牌校验失败，请重新登录',
  invalid_access_token: '访问令牌校验失败，请检查 AAD API 权限配置',
  permission_denied: '当前账号未被授予访问权限，请联系管理员',
  user_not_provisioned: '账号尚未开通，请联系管理员',
  not_configured: 'AAD 登录尚未完成配置',
  provider_unavailable: '无法连接 Microsoft 登录服务，请稍后重试',
  not_enabled: 'AAD 登录未启用',
  authorization_failed: '授权失败，请重新登录',
  auth_failed: 'AAD 登录失败，请稍后重试',
};

export function Login() {
  const { user, login, acceptToken } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [providers, setProviders] = useState<AuthProviders | null>(null);
  const exchangeStarted = useRef(false);

  const aadState = searchParams.get('aad');
  const aadError = searchParams.get('aad_error');

  useEffect(() => {
    let active = true;
    api
      .authProviders()
      .then((result) => {
        if (active) setProviders(result);
      })
      .catch(() => {
        // 登录方式探测失败时保留本地账号登录
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (aadError) {
      setError(AAD_ERRORS[aadError] ?? AAD_ERRORS.auth_failed);
      navigate('/login', { replace: true });
      return;
    }
    if (aadState !== '1' || exchangeStarted.current) return;
    exchangeStarted.current = true;
    setSubmitting(true);
    setError('');
    api
      .exchangeAadLogin()
      .then((result) => {
        acceptToken(result.token, result.user);
        navigate('/', { replace: true });
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : AAD_ERRORS.auth_failed);
        setSubmitting(false);
        navigate('/login', { replace: true });
      });
  }, [aadError, aadState, acceptToken, navigate]);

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

  const aadReady = providers?.aad.enabled && providers.aad.configured;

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

        {providers?.aad.enabled && (
          <>
            <div className="login-divider">
              <span>或</span>
            </div>
            <a
              className={`btn login-aad${aadReady ? '' : ' is-disabled'}`}
              href={aadReady ? '/api/auth/aad/login' : undefined}
              aria-disabled={!aadReady}
              onClick={(event) => {
                if (!aadReady) {
                  event.preventDefault();
                  setError(AAD_ERRORS.not_configured);
                }
              }}
            >
              <ShieldCheck size={14} />
              {aadReady ? '使用 Microsoft Entra ID 登录' : 'Microsoft Entra ID 未配置'}
            </a>
          </>
        )}

        <div className="login-foot">
          <span>默认管理员：admin / Admin@12345</span>
          <span className="login-tls">TLS 加密传输</span>
        </div>
      </div>
    </div>
  );
}
