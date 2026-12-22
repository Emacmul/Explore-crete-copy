import React from 'react';
import { Button } from '@/components/ui/button';
import { ShoppingBag, Lock } from 'lucide-react';
import { useLanguage } from '@/lib/i18n/LanguageContext';
import { useAuth } from '@/lib/AuthContext';

/**
 * BuyButton — sends the buyer to the Merchant of Record's own checkout page for this
 * walk's product. The MoR (Creem sandbox now, Paddle later) owns the checkout page, tax
 * collection, and payment; we just open the link the admin set on the walk.
 *
 * Disabled (with a lock) when no checkout URL is configured yet, so a walk can be listed
 * before its product is ready without linking to a dead page.
 *
 * The tour goes to whoever's email arrives with the payment, and Creem's email box starts
 * empty: a customer who typed another address, or a typo, paid and got nothing (Enda,
 * 2026-12-22). So the link carries a hidden label with the signed-in account's email —
 * Creem passes `metadata[...]` on payment links through to the checkout.completed webhook,
 * and creemWebhook gives the tour to that account whatever was typed on the payment page.
 */
export function checkoutUrlFor(url, email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!url || !clean) return url;
  try {
    const u = new URL(url);
    u.searchParams.set('metadata[app_email]', clean);
    return u.toString();
  } catch {
    return url;
  }
}

export default function BuyButton({ walk, size = 'sm' }) {
  const { t } = useLanguage();
  const { user } = useAuth();
  const url = walk?.checkout_url;
  const price = walk?.price_eur;

  const handleBuy = (e) => {
    e?.stopPropagation();
    if (url) window.open(checkoutUrlFor(url, user?.email), '_blank', 'noopener,noreferrer');
  };

  const label = price != null ? `${t('card.buy')} · €${Number(price).toFixed(2)}` : t('card.buy');

  return (
    <Button
      size={size}
      onClick={handleBuy}
      disabled={!url}
      className="gap-2 bg-amber-500 hover:bg-amber-600 text-white border-0"
    >
      {url ? <ShoppingBag className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
      {label}
    </Button>
  );
}