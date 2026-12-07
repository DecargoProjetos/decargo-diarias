import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ProviderReconciliationCandidate } from '@workspace/api-client-react';
import { ProviderReconciliationDialog } from './ProviderReconciliationDialog';
import { mockPeopleApi, providers, renderUI } from '@/test/peopleFixtures';

const candidates: ProviderReconciliationCandidate[] = [{
  externalId: '2345',
  name: 'Prestador de teste',
  cnpj: '70.255.975/0001-46',
  existingProviderId: null,
  conflict: null,
}];

describe('ProviderReconciliationDialog', () => {
  it('explains the pending queue, global hold, and safe manual paths', async () => {
    mockPeopleApi({ reconciliation: candidates });
    renderUI(
      <ProviderReconciliationDialog
        providers={providers}
        onClose={vi.fn()}
        onResolved={vi.fn()}
      />,
    );

    const note = await screen.findByTestId('reconciliation-explanation');
    expect(note).toHaveTextContent('Esta fila reúne identidades retornadas pelo People');
    expect(note).toHaveTextContent('cadastros antigos, não apenas os novos');
    expect(note).toHaveTextContent('prestador local sem vínculo People');
    expect(note).toHaveTextContent('“Atualizar” apenas recarrega a fila');
    expect(note).toHaveTextContent('documento independente');
    expect(note).toHaveTextContent('Importar como pessoa distinta');
  });
});
