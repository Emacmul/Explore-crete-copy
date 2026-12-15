import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, Trash2, Save, Check, X, Sparkles } from 'lucide-react';
import { polishCall } from '@/lib/polishApi';
import { toast } from '@/components/ui/use-toast';

// The rules this app has learned for one language (Enda, 2026-12-15).
//
// Every rule came from a narrator's own corrections at "Mark reviewed & send": one Claude
// call per tour sorted the changes into reusable rules and one-off edits, and only the
// reusable ones land here. Active rules are appended to that language's notes and sent with
// EVERY polish, which is why they are kept short and why they can be edited or deleted.
//
// Provenance is always shown — tour, stop, narrator, date — so an admin can judge a rule
// instead of trusting it. A rule that contradicts an existing rule or a protected term never
// becomes active on its own: it waits in "Needs your decision" until an admin decides.
export default function LearnedRulesPanel({ language }) {
  const [loading, setLoading] = useState(true);
  const [rules, setRules] = useState([]);
  const [editing, setEditing] = useState({}); // id → draft text
  const [busy, setBusy] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await polishCall('rules_list', { language });
      setRules(res.rules || []);
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not load the learned rules', description: err.message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [language]);

  const save = async (rule, patch) => {
    setBusy(rule.id);
    try {
      await polishCall('rule_save', { id: rule.id, ...patch });
      setEditing((prev) => {
        const next = { ...prev };
        delete next[rule.id];
        return next;
      });
      await load();
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not save the rule', description: err.message });
    } finally {
      setBusy('');
    }
  };

  const remove = async (rule) => {
    setBusy(rule.id);
    try {
      await polishCall('rule_delete', { id: rule.id });
      await load();
    } catch (err) {
      toast({ variant: 'destructive', title: 'Could not delete the rule', description: err.message });
    } finally {
      setBusy('');
    }
  };

  const active = rules.filter((r) => r.status === 'active');
  const pending = rules.filter((r) => r.status === 'needs_decision');
  const history = rules.filter((r) => r.status === 'superseded');

  const provenance = (rule) => [
    rule.source_tour_code || 'tour',
    rule.source_stop || '',
    rule.narrator_email || '',
    rule.learned_at || rule.created_date ? new Date(rule.learned_at || rule.created_date).toLocaleDateString() : '',
    rule.source === 'merged' ? 'merged' : '',
  ].filter(Boolean).join(' · ');

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-slate-400 p-4">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading the rules learned for {language}…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-700 bg-slate-800/60 p-4">
        <h3 className="text-white font-semibold flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-purple-400" /> Rules learned for {language}
        </h3>
        <p className="text-sm text-slate-400 mt-1">
          {active.length} in force — they are added to {language}'s notes and sent with every polish.
          They were learned from narrators' own corrections; nothing here was typed by hand unless you edit it.
          {active.length > 60 ? ' Past 60 they are merged into fewer automatically, and the old wording is kept below as history.' : ''}
        </p>
      </div>

      {pending.length > 0 && (
        <div className="rounded-xl border border-amber-600/60 bg-amber-950/30 p-4 space-y-3">
          <p className="text-amber-200 text-sm font-medium">
            {pending.length} rule{pending.length === 1 ? '' : 's'} learned but not added — they contradict an existing rule or a protected term.
          </p>
          {pending.map((rule) => (
            <div key={rule.id} className="rounded-lg border border-amber-700/40 bg-slate-900/40 p-3 space-y-1">
              <p className="text-sm text-white">{rule.rule}</p>
              {rule.conflict_with && (
                <p className="text-xs text-amber-300">Appears to contradict: {rule.conflict_with}</p>
              )}
              <p className="text-xs text-slate-500">{provenance(rule)}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  size="sm"
                  className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 gap-1"
                  disabled={busy === rule.id}
                  onClick={() => save(rule, { status: 'active' })}
                >
                  <Check className="w-3 h-3" /> Add it anyway
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs bg-slate-800 border-slate-600 text-slate-100 hover:bg-slate-700 gap-1"
                  disabled={busy === rule.id}
                  onClick={() => save(rule, { status: 'superseded' })}
                >
                  <X className="w-3 h-3" /> Dismiss
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-slate-700 bg-slate-800/40 p-4 space-y-2">
        {active.length === 0 ? (
          <p className="text-sm text-slate-400">
            No rules learned yet. They appear here after a narrator marks a {language} translation as reviewed and sends it.
          </p>
        ) : (
          active.map((rule, index) => (
            <div key={rule.id} className="rounded-lg border border-slate-700/70 bg-slate-900/40 p-3 space-y-1">
              <div className="flex items-start gap-2">
                <span className="text-xs text-slate-500 pt-0.5 w-6 shrink-0">{index + 1}.</span>
                {editing[rule.id] != null ? (
                  <Input
                    value={editing[rule.id]}
                    onChange={(e) => setEditing((prev) => ({ ...prev, [rule.id]: e.target.value }))}
                    className="bg-slate-700 border-slate-600 text-white text-sm h-8"
                  />
                ) : (
                  <p className="text-sm text-white flex-1">{rule.rule}</p>
                )}
                <div className="flex gap-1 shrink-0">
                  {editing[rule.id] != null ? (
                    <>
                      <Button
                        size="icon"
                        className="h-7 w-7 bg-emerald-600 hover:bg-emerald-700"
                        disabled={busy === rule.id}
                        onClick={() => save(rule, { rule: editing[rule.id] })}
                      >
                        <Save className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="outline"
                        className="h-7 w-7 bg-slate-800 border-slate-600 text-slate-200 hover:bg-slate-700"
                        onClick={() => setEditing((prev) => { const next = { ...prev }; delete next[rule.id]; return next; })}
                      >
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs bg-slate-800 border-slate-600 text-slate-100 hover:bg-slate-700"
                        onClick={() => setEditing((prev) => ({ ...prev, [rule.id]: rule.rule }))}
                      >
                        Edit
                      </Button>
                      <Button
                        size="icon"
                        variant="outline"
                        className="h-7 w-7 bg-slate-800 border-slate-600 text-red-300 hover:bg-red-900/40"
                        disabled={busy === rule.id}
                        onClick={() => remove(rule)}
                        title="Delete this rule"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
              <p className="text-xs text-slate-500 pl-8">{provenance(rule)}</p>
            </div>
          ))
        )}
      </div>

      {history.length > 0 && (
        <p className="text-xs text-slate-500">
          {history.length} earlier rule{history.length === 1 ? '' : 's'} kept as history (replaced by a merge) — never sent.
        </p>
      )}
    </div>
  );
}