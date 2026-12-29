import { useState, type FormEvent, type ReactElement } from 'react';
import * as api from '../api';
import { Icon } from './icons';

interface LoginScreenProps {
  surface: 'chat' | 'admin';
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLogin: (userId: string) => void;
}

export function LoginScreen({ surface, theme, onToggleTheme, onLogin }: LoginScreenProps): ReactElement {
  const admin = surface === 'admin';
  const [userId, setUserId] = useState('owner');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault();
    if (password === '' || loading) {
      if (password === '') setError('请输入密码');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await api.login(userId.trim() || 'owner', password);
      api.saveSession(result.token, result.userId);
      onLogin(result.userId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '登录失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-surface">
      <button className="icon-btn login-theme" type="button" onClick={onToggleTheme} aria-label="切换深浅外观" title="切换外观">
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </button>
      <form className="login-card" onSubmit={(event) => void submit(event)}>
        <div className="login-card-glow" aria-hidden="true" />
        <div className="login-brand">
          <div className="orb" aria-hidden="true" />
          <div className="c-brand-text">
            <span className="c-brand-name">第二自我</span>
            <span className="c-brand-sub">{admin ? 'Owner Console' : 'Personal Agent OS'}</span>
          </div>
        </div>
        <div className="login-eyebrow">{admin ? 'OWNER CONSOLE · 管理后台' : 'YOUR SECOND SELF'}</div>
        <h1 className="login-title">{admin ? '登录管理后台' : '回到你的第二自我'}</h1>
        <p className="login-sub">
          {admin
            ? '在这里统一核对审批、查看长期记忆与审计，并管理 Bot 编队和平台运行时。'
            : '只专注于对话。你的事、你的偏好与正在推进的计划，都在这里继续。'}
        </p>
        <div className="login-form">
          <label className="field">
            <span className="field-label">账号</span>
            <input
              className="input"
              autoComplete="username"
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
              placeholder="owner"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span className="field-label">密码</span>
            <input
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="请输入管理员密码"
              autoFocus
            />
          </label>
          {error !== '' && (
            <div className="inline-error" role="alert">
              <Icon name="info" />
              <div>{error}</div>
            </div>
          )}
          <button className="btn btn-primary login-submit" type="submit" disabled={loading}>
            {loading ? '正在登录…' : admin ? '进入 Owner Console' : '进入对话'}
            {!loading && <Icon name="arrow-right" />}
          </button>
        </div>
        <div className="login-foot">
          <span className="status-dot" />
          <span>个人工作区 · 仅限管理员账号 {userId.trim() || 'owner'} 登录</span>
        </div>
      </form>
    </div>
  );
}
