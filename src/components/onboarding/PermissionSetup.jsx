import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { MapPin, Camera, Check, Loader2, X, AlertTriangle } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { PERMISSIONS_DONE_KEY as DONE_KEY, consumePermissionResetRequest, PERMISSIONS_OPEN_EVENT } from '@/lib/permissionReset';
import PermissionsAlreadyOn from './PermissionsAlreadyOn';

/**
 * One-time permission setup, shown right after the Enter splash (Enda, 2026-12-01).
 *
 * A test walker was three or four stops into a walk when she first tapped the camera
 * button — and only then did Android ask her to allow the camera. Being asked in the
 * middle of a tour is confusing: it looks like the app has gone wrong rather than like
 * a normal phone permission. Location had the same problem.
 *
 * So both are now asked for up front, in one place, with one tap, before any tour
 * begins, and the phone remembers the answers from then on. A browser will not switch a
 * permission on silently, and the camera prompt may only follow a real tap — hence a
 * single button. "Not now" is remembered too, so nobody is nagged.
 *
 * To see the card again on a device that already answered it, open the app once with
 * ?resetPermissions=1 on the end of the address (see permissionReset.js).
 */

async function queryState(name) {
  try {
    const status = await navigator.permissions.query({ name });
    return status.state; // 'granted' | 'prompt' | 'denied'
  } catch {
    // Safari has no camera entry in the Permissions API — assume it still has to be asked.
    return 'prompt';
  }
}

function askLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve('unsupported');
    navigator.geolocation.getCurrentPosition(
      () => resolve('granted'),
      (err) => resolve(err && err.code === 1 ? 'denied' : 'failed'),
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 60000 }
    );
  });
}

async function askCamera() {
  if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
  try {
    // Video only — audio would take the phone's audio focus away from the narration.
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    stream.getTracks().forEach((track) => track.stop());
    return 'granted';
  } catch (e) {
    return e?.name === 'NotAllowedError' ? 'denied' : 'failed';
  }
}

function markDone() {
  try {
    localStorage.setItem(DONE_KEY, '1');
  } catch {
    // Storage unavailable — the card may reappear next visit, nothing worse.
  }
}

export default function PermissionSetup() {
  const { t } = useLanguage();
  const [visible, setVisible] = useState(false);
  const [loc, setLoc] = useState('idle');
  const [cam, setCam] = useState('idle');
  const [busy, setBusy] = useState(false);
  // Set only when the footer link was tapped on a device that already allows both — there
  // is nothing to ask for then, so a short "all set" popup replaces the card.
  const [alreadyOn, setAlreadyOn] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const decide = async () => {
      // Testing aid: an app opened once with ?resetPermissions=1 (captured at startup,
      // before login/splash can lose the query — see permissionReset.js) shows this card
      // again on THIS device, even if it was already answered or both permissions are
      // already granted.
      const forced = consumePermissionResetRequest();

      if (!forced) {
        try {
          if (localStorage.getItem(DONE_KEY) === '1') return;
        } catch {
          // No storage — treat as not yet done.
        }
      }

      const [locState, camState] = await Promise.all([queryState('geolocation'), queryState('camera')]);
      if (cancelled) return;
      if (!forced && locState === 'granted' && camState === 'granted') {
        markDone();
        return;
      }
      setLoc(locState === 'granted' ? 'granted' : locState === 'denied' ? 'denied' : 'idle');
      setCam(camState === 'granted' ? 'granted' : camState === 'denied' ? 'denied' : 'idle');
      setVisible(true);
    };

    decide();
    return () => { cancelled = true; };
  }, []);

  // Opened on demand — the "Device permissions" link in the footer asks for the card here
  // (see requestPermissionSetup in permissionReset.js). Deliberately not filtered by the
  // "already done" memory: whoever taps it wants to see the card now.
  useEffect(() => {
    const open = async () => {
      const [locState, camState] = await Promise.all([queryState('geolocation'), queryState('camera')]);
      setLoc(locState === 'granted' ? 'granted' : locState === 'denied' ? 'denied' : 'idle');
      setCam(camState === 'granted' ? 'granted' : camState === 'denied' ? 'denied' : 'idle');
      // Both already allowed: confirm it rather than showing a card with nothing to do.
      if (locState === 'granted' && camState === 'granted') {
        setAlreadyOn(true);
        return;
      }
      setVisible(true);
    };
    window.addEventListener(PERMISSIONS_OPEN_EVENT, open);
    return () => window.removeEventListener(PERMISSIONS_OPEN_EVENT, open);
  }, []);

  const finish = () => {
    markDone();
    setVisible(false);
  };

  // One tap asks for both, location first: Android almost always answers in that order,
  // and the camera question follows straight after the person has just answered one, so
  // the two arrive together instead of one of them landing mid-walk.
  const handleEnable = async () => {
    setBusy(true);
    let locResult = loc;
    let camResult = cam;

    if (loc !== 'granted') {
      setLoc('asking');
      locResult = await askLocation();
      setLoc(locResult === 'granted' ? 'granted' : 'denied');
    }
    if (cam !== 'granted') {
      setCam('asking');
      camResult = await askCamera();
      setCam(camResult === 'granted' ? 'granted' : 'denied');
    }

    setBusy(false);
    markDone();
    if (locResult === 'granted' && camResult === 'granted') {
      setTimeout(() => setVisible(false), 1000);
    }
  };

  if (alreadyOn) return <PermissionsAlreadyOn onClose={() => setAlreadyOn(false)} />;
  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-[1100] bg-black/50 flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-2xl p-5">
        <div className="flex items-start justify-between gap-2 mb-1">
          <h2 className="text-lg font-bold text-gray-900">{t('perm.title')}</h2>
          <button onClick={finish} className="text-gray-400 hover:text-gray-600 shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-sm text-gray-600 mb-4">{t('perm.body')}</p>

        <div className="space-y-2 mb-4">
          <PermissionRow icon={MapPin} label={t('perm.location')} state={loc} t={t} />
          <PermissionRow icon={Camera} label={t('perm.camera')} state={cam} t={t} />
        </div>

        {loc === 'denied' || cam === 'denied' ? (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-3">
            {t('perm.blockedHint')}
          </p>
        ) : null}

        <Button className="w-full h-11 font-semibold" disabled={busy} onClick={handleEnable}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          {loc === 'granted' && cam === 'granted' ? t('perm.allSet') : t('perm.enable')}
        </Button>
        <button onClick={finish} className="w-full text-sm text-gray-500 mt-2 py-1">
          {t('perm.notNow')}
        </button>
      </div>
    </div>
  );
}

function PermissionRow({ icon: Icon, label, state, t }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-gray-200 px-3 py-2.5">
      <Icon className="w-5 h-5 text-blue-600 shrink-0" />
      <span className="text-sm font-medium text-gray-900 flex-1">{label}</span>
      {state === 'granted' && <Check className="w-5 h-5 text-green-600" />}
      {state === 'asking' && <Loader2 className="w-4 h-4 animate-spin text-gray-400" />}
      {state === 'denied' && (
        <span className="flex items-center gap-1 text-xs text-amber-700 font-medium">
          <AlertTriangle className="w-3.5 h-3.5" />
          {t('perm.blocked')}
        </span>
      )}
    </div>
  );
}