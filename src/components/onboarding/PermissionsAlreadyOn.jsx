import React from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/lib/i18n/LanguageContext';

/**
 * Shown when someone taps "Check device permissions" (footer) on a device that has
 * already allowed both location and camera. There is nothing to ask for, so instead of
 * the setup card they get a short confirmation that it is all set — otherwise tapping
 * would appear to do nothing at all.
 */
export default function PermissionsAlreadyOn({ onClose }) {
  const { t } = useLanguage();

  return (
    <div className="fixed inset-0 z-[1100] bg-black/50 flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-2xl p-5 text-center">
        <div className="mx-auto w-12 h-12 rounded-full bg-green-100 flex items-center justify-center mb-3">
          <Check className="w-6 h-6 text-green-600" />
        </div>
        <h2 className="text-lg font-bold text-gray-900 mb-1">{t('perm.alreadyTitle')}</h2>
        <p className="text-sm text-gray-600 mb-4">{t('perm.alreadyBody')}</p>
        <Button className="w-full h-11 font-semibold" onClick={onClose}>
          {t('perm.close')}
        </Button>
      </div>
    </div>
  );
}