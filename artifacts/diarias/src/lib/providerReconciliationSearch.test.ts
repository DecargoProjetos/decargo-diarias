import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { ProviderReconciliationCandidate } from '@workspace/api-client-react';
import { filterProviderReconciliationCandidates } from './providerReconciliationSearch.ts';

const kaua: ProviderReconciliationCandidate = {
  externalId: '2345',
  name: 'Kauã David Gonçalves da Silva',
  cnpj: '70.255.975/0001-46',
  existingProviderId: null,
  conflict: null,
};

const maria: ProviderReconciliationCandidate = {
  externalId: '2347',
  name: 'Maria Eduarda de Oliveira da Silva',
  cnpj: '70.249.980/0001-46',
  existingProviderId: null,
  conflict: null,
};

const candidates = [kaua, maria];

test('searches provider candidates by accent-insensitive name and preserves the full result', () => {
  assert.deepEqual(filterProviderReconciliationCandidates(candidates, 'kaua goncalves'), [kaua]);
  assert.deepEqual(filterProviderReconciliationCandidates(candidates, 'MARIA EDUARDA'), [maria]);
  assert.equal(filterProviderReconciliationCandidates(candidates, '').length, 2);
});

test('searches provider candidates by People ID or punctuation-free CNPJ', () => {
  assert.deepEqual(filterProviderReconciliationCandidates(candidates, '2347'), [maria]);
  assert.deepEqual(filterProviderReconciliationCandidates(candidates, '70255975000146'), [kaua]);
  assert.deepEqual(filterProviderReconciliationCandidates(candidates, '9999'), []);
});
