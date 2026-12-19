import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/lib/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, AlertCircle, Eye, EyeOff, Mail, Clock } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';

export default function Login() {
  const { login, verifyDeviceCode } = useAuth();
  const { t } = useLanguage();
  const [step, setStep] = useState('credentials'); // 'credentials' | 'code'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  // A friendly notice (not an error): "a code is already on its way, wait N seconds".
  const [notice, setNotice] = useState(null);
  // Resend cooldown, driven entirely by the seconds the server reports — never a guess.
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [cooldownLeft, setCooldownLeft] = useState(0);

  const describeError = (err) => err.response?.data?.error || err.message || t('login.failedDefault');

  useEffect(() => {
    if (!cooldownUntil) {
      setCooldownLeft(0);
      return;
    }
    const tick = () => {
      const left = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setCooldownLeft(left);
      if (left === 0) {
        // The wait is over — the "please wait N seconds" note must not linger.
        setCooldownUntil(0);
        setNotice(null);
      }
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [cooldownUntil]);

  const startCooldown = (seconds) => {
    const s = Number(seconds) || 0;
    if (s <= 0) return;
    setCooldownUntil(Date.now() + s * 1000);
    setCooldownLeft(s);
  };

  // Reads what the server said about the last send request. A code that really went out
  // starts the countdown; a refusal that kept an existing code valid shows the wait message
  // with the server's own remaining seconds (or the hourly limit, with its remaining minutes).
  const applySendResult = (result) => {
    if (!result?.challengeRequired) return;
    if (!result.alreadySent) {
      setNotice(null);
      setError(null);
      startCooldown(result.retryAfterSeconds || 0);
      return;
    }
    if (result.reason === 'hourly_cap') {
      setNotice(null);
      setError(t('login.hourlyLimit', { minutes: Math.max(1, Math.ceil((result.retryAfterSeconds || 0) / 60)) }));
      return;
    }
    const secs = result.retryAfterSeconds || 0;
    setError(null);
    setNotice(t('login.cooldownNotice', { seconds: secs }));
    startCooldown(secs);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      // Per audit finding U-01 (2026-09-09 review): this goes through the real device-check
      // flow now. A known device signs straight in; a new device comes back with
      // challengeRequired: true instead, and this screen switches to asking for the emailed
      // code (see the 'code' step below) rather than completing the sign-in itself.
      const result = await login(email, password);
      if (result.challengeRequired) {
        setStep('code');
        applySendResult(result);
      }
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await verifyDeviceCode(email, password, code);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const result = await login(email, password);
      setCode('');
      applySendResult(result);
    } catch (err) {
      // The hourly limit arrives as a refusal: show the translated message with the server's
      // remaining minutes. Anything else keeps its own wording.
      const data = err.response?.data;
      if (data?.reason === 'hourly_cap') {
        setError(t('login.hourlyLimit', { minutes: Math.max(1, Math.ceil((data.retry_after_seconds || 0) / 60)) }));
      } else {
        setError(describeError(err));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleUseDifferentAccount = () => {
    setStep('credentials');
    setCode('');
    setError(null);
    setNotice(null);
  };

  if (step === 'code') {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-brand p-6">
        <div className="w-full max-w-sm">
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-white/10 backdrop-blur-sm mb-4">
              <Mail className="w-8 h-8 text-white" />
            </div>
            <h1 className="text-2xl font-bold text-white">{t('login.newDeviceTitle')}</h1>
            <p className="text-white/70 text-sm mt-1">{t('login.newDeviceBody', { email })}</p>
          </div>

          <div className="bg-white rounded-2xl shadow-xl p-8 space-y-4">
            <form onSubmit={handleVerify} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="code">{t('login.codeLabel')}</Label>
                <Input
                  id="code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder={t('login.codePlaceholder')}
                  required
                  disabled={loading}
                  className="text-center text-lg tracking-[0.3em]"
                  maxLength={6}
                  autoFocus
                />
              </div>

              {error && (
                <div className="flex items-start gap-2 text-sm text-red-600 bg-red-50 rounded-lg p-3">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span className="min-w-0 break-words">{error}</span>
                </div>
              )}

              {notice && (
                <div className="flex items-start gap-2 text-sm text-amber-800 bg-amber-50 rounded-lg p-3">
                  <Clock className="w-4 h-4 mt-0.5 shrink-0" />
                  <span className="min-w-0 break-words">{notice}</span>
                </div>
              )}

              <Button
                type="submit"
                className="w-full bg-sage text-white hover:bg-sage/90"
                disabled={loading || code.length !== 6}
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t('login.verifying')}
                  </>
                ) : (
                  t('login.verifyCode')
                )}
              </Button>
            </form>

            <div className="text-center pt-2 border-t space-y-2">
              <button
                type="button"
                onClick={handleResend}
                disabled={loading || cooldownLeft > 0}
                className="text-sm text-brand font-medium hover:underline disabled:opacity-50"
              >
                {cooldownLeft > 0
                  ? t('login.resendIn', { seconds: cooldownLeft })
                  : t('login.resendCode')}
              </button>
              <div>
                <button
                  type="button"
                  onClick={handleUseDifferentAccount}
                  disabled={loading}
                  className="text-sm text-muted-foreground hover:underline disabled:opacity-50"
                >
                  {t('login.useDifferentAccount')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-brand p-6">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <img src="/explore-crete-logo.png" alt={t('app.title')} className="w-16 h-16 rounded-2xl shadow-lg mb-4" />
          <h1 className="text-2xl font-bold text-white">{t('app.title')}</h1>
          <p className="text-white/70 text-sm mt-1">{t('login.tagline')}</p>
        </div>

        <div className="bg-white rounded-2xl shadow-xl p-8 space-y-4">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">{t('login.email')}</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('login.emailPlaceholder')}
                required
                autoComplete="email"
                disabled={loading}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">{t('login.password')}</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('login.passwordPlaceholder')}
                  required
                  autoComplete="current-password"
                  disabled={loading}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(v => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  aria-label={showPassword ? t('login.hidePassword') : t('login.showPassword')}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="text-right">
                <a
                  href="https://magicalcrete.com/wp-login.php?action=lostpassword"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm text-brand font-medium hover:underline"
                >
                  {t('login.forgotPassword')}
                </a>
              </div>
            </div>

            {error && (
              <div className="flex items-start gap-2 text-sm text-red-600 bg-red-50 rounded-lg p-3">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
            )}

            <Button
              type="submit"
              className="w-full bg-sage text-white hover:bg-sage/90"
              disabled={loading || !email || !password}
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t('login.signingIn')}
                </>
              ) : (
                t('login.signIn')
              )}
            </Button>
          </form>

          <div className="text-center pt-2 border-t">
            <p className="text-sm text-muted-foreground mb-1">{t('login.noAccount')}</p>
            <a
              href="https://magicalcrete.com/wp-login.php?action=register&source=explorecrete"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-brand font-medium hover:underline"
            >
              {t('login.createAccount')}
            </a>
          </div>
        </div>

        <div className="flex items-center justify-center gap-4 mt-6 text-sm text-white/90">
          <Link to="/About" className="hover:text-white hover:underline">{t('footer.about')}</Link>
          <span className="text-white/60">·</span>
          <Link to="/Contact" className="hover:text-white hover:underline">{t('footer.contact')}</Link>
        </div>
      </div>
    </div>
  );
}