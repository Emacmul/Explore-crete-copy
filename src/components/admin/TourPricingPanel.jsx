import React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import AutoGrowTextarea from './AutoGrowTextarea';

// The "Pricing & Purchase" block of a tour's General tab — split out of WalkEditor.jsx
// (2026-12-14) purely to keep that file within the platform's line limit. Behaviour is
// unchanged: every field writes straight back through the editor's own `set`, exactly as
// before, and the CREEM warning still appears only while a product id is being replaced.
export default function TourPricingPanel({ form, set, walk }) {
  return (
    <div className="border-t border-slate-700 pt-5">
      <Label className="text-slate-300 mb-3 block font-semibold">Pricing &amp; Purchase</Label>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label className="text-slate-400 text-xs mb-1.5 block">Price (EUR)</Label>
          <Input type="number" value={form.price_eur ?? ''} onChange={e => set('price_eur', e.target.value)} placeholder="e.g. 15" className="bg-slate-700 border-slate-600 text-white" />
        </div>
        <div>
          <Label className="text-slate-400 text-xs mb-1.5 block">Creem Product ID</Label>
          <Input value={form.creem_product_id || ''} onChange={e => set('creem_product_id', e.target.value)} placeholder="e.g. prod_abc123" className="bg-slate-700 border-slate-600 text-white font-mono" />
          {walk?.creem_product_id && (form.creem_product_id || '').trim() !== (walk.creem_product_id || '').trim() && (
            <p className="text-xs text-amber-400 mt-1.5 leading-relaxed">
              You are replacing this language's CREEM product. {walk.creem_product_id} stays permanently linked to this tour and can never be used for another tour or language, and its old checkout link still takes payments at CREEM — <strong>retire the old product in CREEM</strong> so the same tour isn't sold through two links.
            </p>
          )}
        </div>
      </div>
      <div className="mt-3">
        <Label className="text-slate-400 text-xs mb-1.5 block">Checkout URL (Merchant of Record)</Label>
        <Input value={form.checkout_url || ''} onChange={e => set('checkout_url', e.target.value)} placeholder="https://creem.io/checkout/..." className="bg-slate-700 border-slate-600 text-white" />
        <p className="text-xs text-slate-500 mt-1">This LANGUAGE's product checkout link at the MoR. Each narration language is sold separately, so the master holds the English link and each translation clone holds its own. Swapping to Paddle later = paste the Paddle checkout link here.</p>
      </div>
      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <Label className="text-slate-400 text-xs mb-1.5 block">Checkout environment</Label>
          <Select value={form.checkout_environment || 'test'} onValueChange={(v) => set('checkout_environment', v)}>
            <SelectTrigger className="bg-slate-700 border-slate-600 text-white"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="test">Test / sandbox — never on the website</SelectItem>
              <SelectItem value="live">Live — real customer checkout</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-xs text-slate-500 mt-1">Only a LIVE checkout can appear in the public website catalogue.</p>
        </div>
        <div className="flex items-center pt-6">
          <label className="flex items-center gap-2 text-sm text-slate-300">
            <Checkbox checked={form.exclude_from_public_feed === true} onCheckedChange={(v) => set('exclude_from_public_feed', v === true)} />
            Keep this tour off the public website
          </label>
        </div>
      </div>
      <div className="mt-3">
        <Label className="text-slate-400 text-xs mb-1.5 block">Public website photos (one URL per line)</Label>
        <AutoGrowTextarea
          value={(form.public_photos || []).join('\n')}
          onChange={e => set('public_photos', e.target.value.split('\n'))}
          placeholder="https://… (leave empty to use the main image)"
          className="bg-slate-700 border-slate-600 text-white font-mono text-xs min-h-[60px]"
        />
        <p className="text-xs text-slate-500 mt-1">Only these photos are shown on magicalcrete.com — the waypoint photos stay inside the app.</p>
      </div>
    </div>
  );
}