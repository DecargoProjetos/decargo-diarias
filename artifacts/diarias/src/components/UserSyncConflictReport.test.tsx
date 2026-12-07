import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { UserSyncReport, UserSyncResult } from '@workspace/api-client-react';
import { UserSyncConflictReport } from './UserSyncConflictReport';

const result: UserSyncResult = {
  synced: 3,
  created: 0,
  skipped: 2,
  skippedDetails: [
    { employeeId: '50', name: 'Pessoa já cadastrada', reason: 'already_exists' },
    { employeeId: '51', name: 'Pessoa sem e-mail', reason: 'missing_email' },
  ],
  conflicts: 1,
  conflictDetails: [{
    employee: { employeeId: '60', name: 'César Ventura', email: null, active: true },
    reasons: ['employee_id_account_collision'],
    localAccounts: [{
      localUserId: 7,
      externalReference: '60',
      name: 'Conta local César',
      email: 'cesar@example.invalid',
      active: true,
    }],
    sourceEmployees: [],
  }],
};

const report: UserSyncReport = {
  id: '5f8f9b56-d527-4dd0-80c9-73130f2d74a1',
  completedAt: '2026-12-07T19:00:00.000Z',
  expiresAt: '2027-01-06T19:00:00.000Z',
  result,
};

function renderReport(reportResult: UserSyncResult = result) {
  const savedReport = { ...report, result: reportResult };
  return render(<UserSyncConflictReport
    result={reportResult}
    savedReport={savedReport}
    failed={false}
    loading={false}
    historyFailed={false}
    unavailable={false}
    history={null}
    historyLoading={false}
    page={1}
    selectedReportId={null}
    onPageChange={vi.fn()}
    onSelect={vi.fn()}
    onReload={vi.fn()}
    onLocate={vi.fn()}
  />);
}

describe('UserSyncConflictReport', () => {
  it('shows per-person skip reasons and conflict cause, with correction guidance', async () => {
    const user = userEvent.setup();
    renderReport();

    const existingRow = screen.getByText('Pessoa já cadastrada').closest('li');
    expect(existingRow).toBeVisible();
    expect(existingRow).toHaveTextContent('Já existe um cadastro correspondente no Diárias.');
    expect(existingRow).toHaveTextContent('Confira o cadastro existente no Diárias');
    const missingEmailRow = screen.getByText('Pessoa sem e-mail').closest('li');
    expect(missingEmailRow).toBeVisible();
    expect(missingEmailRow).toHaveTextContent('O funcionário está sem e-mail no DECARGO People.');
    expect(missingEmailRow).toHaveTextContent('Cadastre um e-mail para o funcionário');

    const summary = screen.getByText('César Ventura — ID funcionário People 60').closest('summary');
    expect(summary).not.toBeNull();
    expect(within(summary!).getByText(/Motivo: ID de funcionário colide/)).toBeVisible();

    await user.click(summary!);
    expect(screen.getByText(/Como corrigir: Confira a conta local indicada/)).toBeVisible();
  });

  it('explains when an older report predates per-person skip details', () => {
    const olderResult: UserSyncResult = {
      synced: 1,
      created: 0,
      skipped: 1,
      conflicts: 0,
      conflictDetails: [],
    };
    renderReport(olderResult);

    expect(screen.getByText(/criado antes de os motivos dos registros ignorados serem detalhados/)).toBeVisible();
    expect(screen.getByText('Nenhum conflito de funcionário nesta sincronização.')).toBeVisible();
  });
});
