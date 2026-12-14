import { useCallback, useState } from 'react';
import { MainApp } from './components/MainApp.tsx';
import { AuthGate } from './components/AuthGate.tsx';
import { LocalBackupPanel } from './components/LocalBackupPanel.tsx';
import { clearSession, PlatformUser } from './services/authService.ts';

export default function App() {
  const [currentUser, setCurrentUser] = useState<PlatformUser | null>(null);

  const handleAuthenticated = useCallback((user: PlatformUser) => {
    setCurrentUser(user);
  }, []);

  const handleLogout = useCallback(() => {
    clearSession();
    setCurrentUser(null);
  }, []);

  return (
    <>
      <LocalBackupPanel />
      {!currentUser
        ? <AuthGate onAuthenticated={handleAuthenticated} />
        : <MainApp user={currentUser} onLogout={handleLogout} />}
    </>
  );
}
