// Permanent CREEM product association register (2026-12-13).
//
// A CREEM product id identifies exactly ONE tour family + narration language, for good.
// Replacing a product on a tour must never free its old id for reuse:
//   - the old checkout link keeps working at CREEM, so a payment can still arrive through
//     it — if the id had been re-attached to another tour, that payment would unlock the
//     wrong narration;
//   - a customer who paid through the old link is still owed what they bought.
//
// So every id ever assigned is recorded here, once, with its original family, language and
// CREEM environment, and the row is KEPT (marked retired) when the product is replaced,
// removed or its tour deleted. Two things read it:
//   - the save path refuses to assign an id to anything other than its original family,
//     language and environment (findAssignmentConflict);
//   - a payment arriving through an id no tour carries any more resolves back to its
//     original family + language (resolveRegisteredProduct / resolvePurchaseAssociations),
//     so normal entitlement rules then grant exactly that language.
//
// Live and sandbox associations are kept strictly apart: an association only ever resolves
// a payment from its own environment, and an id registered in one environment cannot be
// assigned to a tour marked for the other.
//
// Nothing in this module ever modifies or deactivates anything inside CREEM itself.

export type ProductAssociationRow = any;

const idOf = (v: any) => String(v ?? '').trim();
const normaliseLanguage = (v: any) => String(v ?? '').trim().toLowerCase() || 'english';
// Same default as commerceFromRecord: a record with no checkout_environment is a TEST one,
// so an unset environment can never be mistaken for live commerce.
const envOf = (v: any) => (v === 'live' ? 'live' : 'test');

export async function loadProductRegister(base44: any): Promise<ProductAssociationRow[]> {
  const rows = await base44.asServiceRole.entities.ProductAssociation.list('-first_associated_at', 2000);
  return Array.isArray(rows) ? rows : [];
}

export function findAssociation(rows: ProductAssociationRow[], productId: any): ProductAssociationRow | null {
  const wanted = idOf(productId);
  if (!wanted) return null;
  return (rows || []).find((r) => idOf(r.product_id) === wanted) || null;
}

// Is this product id still free to assign to this family / language / environment?
// Returns the conflicting register row, or null when the assignment is allowed. An id may
// be re-assigned to its ORIGINAL family, language and environment (e.g. put back after a
// mistaken change); anything else is refused.
export function findAssignmentConflict(
  rows: ProductAssociationRow[],
  { productId, familyId, language, environment }: { productId: any; familyId: any; language: any; environment: any },
): ProductAssociationRow | null {
  const row = findAssociation(rows, productId);
  if (!row) return null;
  const sameFamily = !!idOf(familyId) && idOf(row.family_id) === idOf(familyId);
  const sameLanguage = normaliseLanguage(row.language) === normaliseLanguage(language);
  const sameEnvironment = envOf(row.environment) === envOf(environment);
  if (sameFamily && sameLanguage && sameEnvironment) return null;
  return row;
}

// The original tour + language a product id was registered for, for a payment arriving in
// this environment. Null when the id was never registered, was registered only in the other
// environment, or the row is missing its family/language.
export function resolveRegisteredProduct(
  rows: ProductAssociationRow[],
  productId: any,
  environment: any,
): { family_id: string; language: string } | null {
  const row = findAssociation(rows, productId);
  if (!row) return null;
  if (envOf(row.environment) !== envOf(environment)) return null;
  if (!idOf(row.family_id) || !String(row.language || '').trim()) return null;
  return { family_id: idOf(row.family_id), language: String(row.language) };
}

// Fills in the family/language of purchase rows recorded before their association was
// known — a payment through a product id that matched no tour at the time — and of rows
// missing the language. Never re-attributes a row that already names a DIFFERENT family:
// an inconsistent row is left exactly as stored rather than being silently reassigned.
export function resolvePurchaseAssociations(purchases: any[], rows: ProductAssociationRow[]): any[] {
  return (purchases || []).map((p) => {
    const productId = idOf(p?.creem_product_id);
    if (!productId) return p;
    const row = findAssociation(rows, productId);
    if (!row) return p;
    if (envOf(row.environment) !== envOf(p.environment)) return p;
    const hasFamily = !!idOf(p.walk_id);
    const hasLanguage = !!String(p.language || '').trim();
    if (hasFamily && hasLanguage) return p;
    if (hasFamily && idOf(p.walk_id) !== idOf(row.family_id)) return p;
    return {
      ...p,
      walk_id: p.walk_id || row.family_id,
      language: hasLanguage ? p.language : row.language,
    };
  });
}

// Records (or refreshes) the permanent association for a product id. Refuses — without
// writing anything — an association that disagrees with an existing one.
export async function registerProductAssociation(
  base44: any,
  { productId, familyId, language, environment, walkId }: {
    productId: any; familyId: any; language: any; environment: any; walkId?: any;
  },
): Promise<{ registered: boolean; created?: boolean; reason?: string; conflict?: ProductAssociationRow }> {
  const wanted = idOf(productId);
  if (!wanted || !idOf(familyId) || !String(language || '').trim()) {
    return { registered: false, reason: 'incomplete' };
  }
  const rows = await loadProductRegister(base44);
  const existing = findAssociation(rows, wanted);
  const env = envOf(environment);
  if (!existing) {
    await base44.asServiceRole.entities.ProductAssociation.create({
      product_id: wanted,
      family_id: idOf(familyId),
      language: String(language),
      environment: env,
      walk_id: walkId ? String(walkId) : null,
      status: 'active',
      source: 'assigned',
      first_associated_at: new Date().toISOString(),
    });
    return { registered: true, created: true };
  }
  const conflict = findAssignmentConflict(rows, { productId: wanted, familyId, language, environment: env });
  if (conflict) return { registered: false, reason: 'conflict', conflict };
  // Same original association: only refresh the record currently carrying it, and skip the
  // write entirely when nothing has moved (this runs on every save of a tour that has a
  // product, including the app's busiest save path).
  if (existing.status === 'active' && idOf(existing.walk_id) === idOf(walkId)) {
    return { registered: true, created: false };
  }
  await base44.asServiceRole.entities.ProductAssociation.update(existing.id, {
    walk_id: walkId ? String(walkId) : null,
    status: 'active',
    replaced_at: null,
  });
  return { registered: true, created: false };
}

// The product was replaced, removed or its tour deleted: keep the association for good, but
// stop calling it current. Nothing in CREEM is touched.
export async function retireProductAssociation(
  base44: any,
  { productId, familyId, language }: { productId: any; familyId?: any; language?: any },
): Promise<boolean> {
  const wanted = idOf(productId);
  if (!wanted) return false;
  const rows = await loadProductRegister(base44);
  const row = findAssociation(rows, wanted);
  if (!row) return false;
  if (idOf(familyId) && idOf(row.family_id) !== idOf(familyId)) return false;
  if (String(language || '').trim() && normaliseLanguage(row.language) !== normaliseLanguage(language)) return false;
  if (row.status === 'retired') return false;
  await base44.asServiceRole.entities.ProductAssociation.update(row.id, {
    status: 'retired',
    replaced_at: new Date().toISOString(),
  });
  return true;
}

// Keeps the register in step with one saved tour record: the product it carries now is
// registered, and a product it no longer carries is retired. Best-effort by design — the
// caller logs a failure rather than blocking the save.
export async function syncProductAssociations(base44: any, before: any, after: any): Promise<void> {
  if (!after) return;
  const familyId = after.clone_of || after.id;
  const language = after.target_language || 'English';
  const environment = after.checkout_environment || 'test';
  const beforeProduct = idOf(before?.creem_product_id);
  const afterProduct = idOf(after?.creem_product_id);
  if (beforeProduct && beforeProduct !== afterProduct) {
    await retireProductAssociation(base44, { productId: beforeProduct, familyId, language });
  }
  if (afterProduct) {
    await registerProductAssociation(base44, {
      productId: afterProduct,
      familyId,
      language,
      environment,
      walkId: after.id,
    });
  }
}