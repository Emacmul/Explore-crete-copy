import React from 'react';
import PolishTextField from './PolishTextField';
import ProtectedTermsBar from './ProtectedTermsBar';
import ClaudePolishBox from './ClaudePolishBox';

// The narrator's review surface for one translated tour (2026-12-13).
//
// For every tour-level text it shows the English original, the polished translation
// (editable, saved like any other edit) and — folded away — the raw machine translation
// with a button that puts it back. Above them sits the collapsible Claude polish box
// (ClaudePolishBox.jsx, 2026-12-16) — the same box that also sits above the stops on the
// Waypoints and Narration & Simulate tabs.
//
// Reviewing is an EXTRA checkpoint before the existing "Translation finished — send to
// Admin" step, and it also unlocks the audio tools on a WalkAbout/DriveAbout clone exactly
// as a corrected text import does. A reviewed tour cannot be polished again until an admin
// unlocks it.
const TOUR_TEXTS = [
  { field: 'name', label: 'Tour name', rows: 1 },
  { field: 'description', label: 'Tour description', rows: 5 },
  { field: 'safety_notes', label: 'Safety notes', rows: 4 },
  { field: 'off_route_text', label: 'Off-route message', rows: 3 },
  { field: 'speed_hint_text', label: 'Speed message', rows: 3 },
];

export default function PolishReviewPanel({ walk, set, masterWalk, polishRow, polishProgress = null, onRefresh, onTextsChanged, onApplyTextChanges, isAdmin = false, disabled = false, hasUnsavedChanges = false }) {
  const row = polishRow;
  return (
    <div className="space-y-4">
      {/* Which words of the English are locked (Enda, 2026-12-15) — the same list the save,
          the Word import and the polish check against. */}
      <ProtectedTermsBar walk={walk} isAdmin={isAdmin} />

      <ClaudePolishBox
        walk={walk}
        polishRow={polishRow}
        polishProgress={polishProgress}
        onRefresh={onRefresh}
        onTextsChanged={onTextsChanged}
        onApplyTextChanges={onApplyTextChanges}
        isAdmin={isAdmin}
        disabled={disabled}
        hasUnsavedChanges={hasUnsavedChanges}
      />

      <div className="space-y-3">
        {TOUR_TEXTS.filter((t) => String(walk?.[t.field] || '').trim()).map((t) => (
          <PolishTextField
            key={t.field}
            label={t.label}
            field={t.field}
            value={walk?.[t.field] || ''}
            english={masterWalk?.[t.field] || ''}
            raw={row?.raw?.[t.field] || ''}
            rows={t.rows}
            disabled={disabled}
            onChange={(value) => set(t.field, value)}
          />
        ))}
      </div>
    </div>
  );
}
