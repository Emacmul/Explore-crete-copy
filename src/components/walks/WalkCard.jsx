import React from 'react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Clock, Route, TrendingUp, ChevronRight, Sparkles, FlaskConical } from 'lucide-react';
import { motion } from 'framer-motion';
import { useOfflineWalks } from '../offline/useOfflineWalks';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { getTourLanguage, LANGUAGE_NAME_BY_CODE } from '@/lib/i18n';
import OfflineBadge from './OfflineBadge';
import BuyButton from './BuyButton';
import { isBuggyFriendly, getSelectedInterests, INTEREST_ICON_MAP } from '@/lib/interestIcons';
import InterestIcon from '@/components/ui/InterestIcon';

const difficultyColors = {
  easy: 'bg-green-100 text-green-700 border-green-200',
  moderate: 'bg-amber-100 text-amber-700 border-amber-200',
  challenging: 'bg-orange-100 text-orange-700 border-orange-200',
  difficult: 'bg-red-100 text-red-700 border-red-200',
};

export default function WalkCard({ walk, onClick, isSelected, accessible = true }) {
  const { isDownloaded } = useOfflineWalks();
  const downloaded = isDownloaded(walk.id, walk._active_lang);
  const locked = accessible === false && !walk.is_sample_walk;
  const { t, lang } = useLanguage();
  const tourLang = getTourLanguage(walk);
  const uiLangName = LANGUAGE_NAME_BY_CODE[lang] || 'English';
  const showLangBadge = tourLang !== uiLangName;
  // Per Enda (follow-up 145): main_interest is a comma-separated string of tags (see the
  // admin editor's "Main Interests" picker) — "Routes of Faith" is one of them.
  const isRouteOfFaith = getSelectedInterests(walk).includes('Routes of Faith');

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.98 }}
    >
      <Card
        onClick={onClick}
        className={`p-4 cursor-pointer transition-all duration-300 border-2 ${
          isSelected
            ? 'border-blue-500 bg-blue-50/50 shadow-lg'
            : 'border-transparent hover:border-gray-200 hover:shadow-md'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-2 flex-wrap">
              <span className="font-mono text-xs bg-slate-100 text-slate-600 px-2 py-1 rounded font-medium">
                {walk.code}
              </span>

              {walk.difficulty && (
                <Badge variant="outline" className={`text-xs ${difficultyColors[walk.difficulty]}`}>
                  {t('diff.' + walk.difficulty)}
                </Badge>
              )}

              {walk.is_sample_walk && (
                <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200 flex items-center gap-1">
                  <Sparkles className="w-3 h-3" /> {t('card.freeWalk')}
                </Badge>
              )}

              {/* Admin-only draft preview (follow-up 159) — a tour that isn't published yet,
                  visible only because the caller is an admin (see getWalkCatalog's own
                  comment). Unmissable so it's never confused with a real, live tour. */}
              {walk._is_draft_preview && (
                <Badge variant="outline" className="text-xs bg-violet-50 text-violet-700 border-violet-300 flex items-center gap-1">
                  <FlaskConical className="w-3 h-3" /> {t('card.draftPreview')}
                </Badge>
              )}

              {/* Per Enda/Anoushka (follow-up 144): visible even without the quick filter
                  turned on, so a parent scanning the list spots it at a glance.
                  Per Enda's "interest icons" request: now uses his own custom icon
                  (white circle, navy border) instead of the generic lucide Baby icon —
                  see InterestIcon.jsx/interestIcons.js. isBuggyFriendly() checks both the
                  new main_interest tag AND the old dedicated field, so tours saved
                  before this change keep showing the badge too. */}
              {isBuggyFriendly(walk) && (
                <Badge variant="outline" className="text-xs bg-pink-50 text-pink-700 border-pink-200 flex items-center gap-1">
                  <InterestIcon src={INTEREST_ICON_MAP['Buggy Friendly']} alt="" size={16} /> {t('card.buggyFriendly')}
                </Badge>
              )}

              {/* Per Enda (follow-up 145): visible even without the quick filter turned
                  on, same treatment as Buggy-Friendly above. Now uses his own custom
                  icon (2026-09-18) instead of the generic lucide Church icon. */}
              {isRouteOfFaith && (
                <Badge variant="outline" className="text-xs bg-purple-50 text-purple-700 border-purple-200 flex items-center gap-1">
                  <InterestIcon src={INTEREST_ICON_MAP['Routes of Faith']} alt="" size={16} /> {t('card.routeOfFaith')}
                </Badge>
              )}

              {showLangBadge && (
                <Badge variant="outline" className="text-xs bg-slate-50 text-slate-600 border-slate-200">
                  {tourLang}
                </Badge>
              )}
            </div>

            <h3 className="font-semibold text-gray-900 truncate">{walk.name}</h3>

            {walk.region && (
              <p className="text-sm text-gray-500 mt-0.5">{walk.region}</p>
            )}

            {downloaded && <div className="mt-1"><OfflineBadge /></div>}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-3 text-xs text-gray-600">
              {walk.distance_km && (
                <div className="flex items-center gap-1">
                  <Route className="w-3.5 h-3.5" />
                  <span>{walk.distance_km} km</span>
                </div>
              )}

              {walk.duration_hours && (
                <div className="flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  <span>{walk.duration_hours}h</span>
                </div>
              )}

              {walk.elevation_gain_m && (
                <div className="flex items-center gap-1">
                  <TrendingUp className="w-3.5 h-3.5" />
                  <span>{walk.elevation_gain_m}m</span>
                </div>
              )}
            </div>
          </div>

          {locked ? (
            <div className="flex flex-col items-end gap-1 mt-1 shrink-0">
              <BuyButton walk={walk} size="sm" />
            </div>
          ) : (
            <ChevronRight className={`w-5 h-5 text-gray-400 mt-1 transition-transform ${isSelected ? 'rotate-90' : ''}`} />
          )}
        </div>
      </Card>
    </motion.div>
  );
}