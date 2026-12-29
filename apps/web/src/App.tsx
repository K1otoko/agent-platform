import { useEffect, useState, type ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import * as api from './api';
import { AdminSurface } from './admin/AdminSurface';
import { ChatSurface } from './chat/ChatSurface';
import { IconSprite } from './ui/icons';
import { LoginScreen } from './ui/LoginScreen';

type Theme = 'light' | 'dark';

function isAdminLocation(): boolean {
  const pathname = window.location.pathname.replace(/\/+$/u, '');
  return pathname === '/admin' || pathname.startsWith('/admin/');
}

function loadTheme(): Theme {
  try {
    return localStorage.getItem('agent-platform-theme') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function App(): ReactElement {
  const queryClient = useQueryClient();
  const admin = isAdminLocation();
  const [authenticated, setAuthenticated] = useState(api.getToken() !== '');
  const [userId, setUserId] = useState(api.getSavedUser() || 'owner');
  const [theme, setTheme] = useState<Theme>(loadTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.body.className = admin ? 'admin-body' : 'chat-body';
    document.title = admin
      ? `第二自我 Console — ${authenticated ? '管理后台' : '登录'}`
      : `第二自我 — ${authenticated ? '对话' : '登录'}`;
    try {
      localStorage.setItem('agent-platform-theme', theme);
    } catch {
      // storage may be unavailable in privacy mode
    }
  }, [admin, authenticated, theme]);

  useEffect(() => {
    const onUnauthorized = (): void => {
      api.clearSession();
      queryClient.clear();
      setUserId('');
      setAuthenticated(false);
    };
    window.addEventListener('agent-platform:unauthorized', onUnauthorized);
    return () => window.removeEventListener('agent-platform:unauthorized', onUnauthorized);
  }, [queryClient]);

  const login = (nextUserId: string): void => {
    setUserId(nextUserId);
    setAuthenticated(true);
  };

  const logout = (): void => {
    api.clearSession();
    queryClient.clear();
    setUserId('');
    setAuthenticated(false);
  };

  const toggleTheme = (): void => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  };

  return (
    <>
      <IconSprite />
      {authenticated ? (
        admin ? (
          <AdminSurface userId={userId} theme={theme} onToggleTheme={toggleTheme} onLogout={logout} />
        ) : (
          <ChatSurface userId={userId} theme={theme} onToggleTheme={toggleTheme} onLogout={logout} />
        )
      ) : (
        <LoginScreen surface={admin ? 'admin' : 'chat'} theme={theme} onToggleTheme={toggleTheme} onLogin={login} />
      )}
    </>
  );
}
