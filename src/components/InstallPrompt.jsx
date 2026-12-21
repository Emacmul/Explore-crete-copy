import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { X, Download, Share, MoreHorizontal, ChevronDown, SquarePlus, ToggleRight } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';

const DISMISSED_KEY = 'explore_crete_install_prompt_dismissed';

// Safari on iPhone since the share button moved behind the three dots — the exact taps from
// a customer's own screenshots (Enda, 2026-12-21). Each step shows the same sign as the phone.
const IOS_STEPS = [
  { icon: MoreHorizontal, text: 'install.iosStep1' },
  { icon: Share, text: 'install.iosStep2' },
  { icon: ChevronDown, text: 'install.iosStep3' },
  { icon: SquarePlus, text: 'install.iosStep4' },
  { icon: ToggleRight, text: 'install.iosStep5' },
];

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isIOS() {
  return /iphone|ipad|ipod/i.test(window.navigator.userAgent);
}

// Guides a first-time visitor through actually getting the app icon onto their home screen —
// nothing does this automatically on any platform, every browser requires an explicit tap, so
// without this most people (reasonably) never discover the option exists at all.
export default function InstallPrompt() {
  const { t } = useLanguage();
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [showIOSInstructions, setShowIOSInstructions] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISSED_KEY) === 'true';
    } catch (err) {
      return false;
    }
  });

  useEffect(() => {
    if (isStandalone() || dismissed) return;

    // Android/Chrome: capture the browser's own native install prompt instead of showing it
    // immediately — this lets us show our own banner and trigger the real install dialog only
    // when the person actually taps our button, rather than an unexpected browser popup.
    const handleBeforeInstall = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);

    // iOS Safari has no equivalent API at all — Apple has never supported triggering install
    // programmatically, so the only option is showing plain instructions instead.
    if (isIOS()) {
      setShowIOSInstructions(true);
    }

    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
  }, [dismissed]);

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISSED_KEY, 'true');
    } catch (err) {
      // Storage unavailable — banner will just reappear next visit, not a big deal.
    }
  };

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    setDeferredPrompt(null);
  };

  if (dismissed || isStandalone()) return null;
  if (!deferredPrompt && !showIOSInstructions) return null;

  // The iPhone steps sit at the TOP: Safari's own menu opens over the bottom of the screen,
  // and would hide the next step exactly when it is needed.
  return (
    <div
      className={`fixed left-4 right-4 z-[1000] max-w-md mx-auto bg-white rounded-xl shadow-2xl border border-gray-200 p-4 max-h-[calc(100dvh-2rem)] overflow-y-auto ${
        deferredPrompt ? 'bottom-4' : 'top-[calc(env(safe-area-inset-top)+0.75rem)]'
      }`}
    >
      <button onClick={dismiss} aria-label={t('perm.close')} className="absolute top-1 end-1 p-2 text-gray-500 hover:text-gray-700">
        <X className="w-5 h-5" />
      </button>

      {deferredPrompt ? (
        <>
          <p className="font-semibold text-gray-900 mb-1 pe-8">{t('install.addToHomeScreen')}</p>
          <p className="text-sm text-gray-600 mb-3">{t('install.oneTapAccess')}</p>
          <Button onClick={handleInstallClick} className="w-full bg-blue-600 hover:bg-blue-500 text-white gap-2">
            <Download className="w-4 h-4" /> {t('install.addButton')}
          </Button>
        </>
      ) : (
        <>
          <p className="font-semibold text-gray-900 mb-2 pe-8">{t('install.addToHomeScreen')}</p>
          <ol className="space-y-1.5">
            {IOS_STEPS.map(({ icon: Icon, text }, i) => (
              <li key={text} className="flex items-center gap-2 text-sm text-gray-800">
                <span className="w-4 shrink-0 font-semibold text-blue-700">{i + 1}.</span>
                <span className="w-7 h-7 shrink-0 rounded-full bg-gray-700 text-white flex items-center justify-center" aria-hidden="true">
                  <Icon className="w-4 h-4" />
                </span>
                <span>{t(text)}</span>
              </li>
            ))}
          </ol>
          <p className="text-xs text-gray-600 mt-2.5 pt-2 border-t border-gray-200">{t('install.iosOlder')}</p>
        </>
      )}
    </div>
  );
}