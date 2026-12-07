import type { ProviderReconciliationCandidate } from '@workspace/api-client-react';

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function filterProviderReconciliationCandidates(
  candidates: ProviderReconciliationCandidate[],
  query: string,
): ProviderReconciliationCandidate[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return candidates;
  const queryTokens = normalizedQuery.split(' ');
  const cnpjDigitsQuery = query.replace(/\D/g, '');

  return candidates.filter(candidate => {
    const searchableText = normalizeSearchText(
      `${candidate.name} ${candidate.externalId} ${candidate.cnpj ?? ''}`,
    );
    const matchesText = queryTokens.every(token => searchableText.includes(token));
    const matchesCnpj = cnpjDigitsQuery.length >= 4 &&
      (candidate.cnpj?.replace(/\D/g, '').includes(cnpjDigitsQuery) ?? false);
    return matchesText || matchesCnpj;
  });
}
