import { base44 } from '@/api/base44Client';
import { getNarratorAuthPayload } from '@/lib/useNarratorApiKeys';

// One place that talks to the importTourTexts function, so the toolbar and the import
// dialog can't handle its refusals differently. A refusal from this app's own function
// arrives as a non-2xx response and functions.invoke rejects without the body — the
// server's own explanation (and, for a failed import, its list of problems) is the part
// worth showing, so it is lifted onto the thrown Error here.
export async function callImportTourTexts(payload) {
  let res;
  try {
    res = await base44.functions.invoke('importTourTexts', { ...payload, ...getNarratorAuthPayload() });
  } catch (err) {
    const data = err?.response?.data || {};
    const error = new Error(data.error || err?.message || 'Something went wrong.');
    error.problems = Array.isArray(data.problems) ? data.problems : [];
    throw error;
  }
  const data = res?.data || {};
  if (data.error) {
    const error = new Error(data.error);
    error.problems = Array.isArray(data.problems) ? data.problems : [];
    throw error;
  }
  return data;
}