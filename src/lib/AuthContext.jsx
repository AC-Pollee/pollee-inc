import React, { createContext, useState, useContext, useEffect } from 'react';
import { pollee } from '@/api/client';
import { changeLanguage, LANGUAGES } from '@/i18n';

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [authError, setAuthError] = useState(null);

  useEffect(() => {
    checkAppState();
  }, []);

  const checkAppState = async () => {
    setIsLoadingAuth(true);
    setAuthError(null);
    try {
      const currentUser = await pollee.auth.me();
      setUser(currentUser);
      setIsAuthenticated(true);
      const stored = localStorage.getItem('pollee_language');
      if (currentUser.language) {
        changeLanguage(currentUser.language);
      } else if (stored && LANGUAGES.includes(stored)) {
        changeLanguage(stored);
        pollee.auth.updateMe({ language: stored }).catch(() => {});
      }
    } catch (error) {
      setUser(null);
      setIsAuthenticated(false);
      if (error.status !== 401) setAuthError({ type: 'unknown', message: error.message });
    } finally {
      setIsLoadingAuth(false);
    }
  };

  return (
    <AuthContext.Provider value={{ 
      user, 
      isAuthenticated, 
      isLoadingAuth,
      authError,
      checkAppState
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};