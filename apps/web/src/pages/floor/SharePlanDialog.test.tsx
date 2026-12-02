import { generateRegistry } from '@neuromep/shared';
import { completeProject, sequentialIds } from '@neuromep/shared/testing';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SharePlanDialog } from './SelectionTools';

/** A 40-floor building: Ground + 40 typical floors (user request 2 Dec 2026). */
function building() {
  const p = completeProject();
  const counts = { basements: 0, grounds: 1, podiums: 0, typicals: 40 };
  const reg = generateRegistry(counts, [], sequentialIds('f'));
  p.building = { ...p.building, counts, floors: reg.floors, mechanicalFloorIds: [] };
  return p;
}

describe('#TASK-10 one plan on several floors (user request 2 Dec 2026)', () => {
  it('ticks First to Tenth Floor in one go and uses the plan on them', async () => {
    const p = building();
    const ground = p.building.floors.find((f) => f.code === 'GF')!;
    const onConfirm = vi.fn();
    render(<SharePlanDialog project={p} floor={ground} fileName="L01.pdf" onConfirm={onConfirm} />);
    await userEvent.selectOptions(screen.getByLabelText('From floor'), 'First Floor');
    await userEvent.selectOptions(screen.getByLabelText('To floor'), 'Tenth Floor');
    await userEvent.click(screen.getByRole('button', { name: 'Tick range' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use on 11 floors' }));
    const codes = (onConfirm.mock.calls[0]![0] as string[]).map(
      (id) => p.building.floors.find((f) => f.id === id)!.code,
    );
    expect(codes.sort((a, b) => Number(a) - Number(b))).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
    ]);
  });

  it('starts with the other typical floors ticked on a typical floor; this floor only keeps it alone', async () => {
    const p = building();
    const first = p.building.floors.find((f) => f.code === '1')!;
    const onConfirm = vi.fn();
    render(<SharePlanDialog project={p} floor={first} fileName="L01.pdf" onConfirm={onConfirm} />);
    expect(screen.getByRole('button', { name: 'Use on 40 floors' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Untick all' }));
    await userEvent.click(screen.getByRole('button', { name: 'First Floor only' }));
    expect(onConfirm).toHaveBeenCalledWith([]);
  });

  it('does not offer a floor flagged done (A-08), even in a range', async () => {
    const p = building();
    const ground = p.building.floors.find((f) => f.code === 'GF')!;
    const third = p.building.floors.find((f) => f.code === '3')!;
    p.model.floorFlags = [
      { floorId: third.id, discipline: 'electrical', by: 'u', at: '2026-12-02T00:00:00.000Z' },
    ];
    const onConfirm = vi.fn();
    render(<SharePlanDialog project={p} floor={ground} fileName="L01.pdf" onConfirm={onConfirm} />);
    expect(screen.getByRole('checkbox', { name: /^Third Floor/ })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('From floor'), 'First Floor');
    await userEvent.selectOptions(screen.getByLabelText('To floor'), 'Fifth Floor');
    await userEvent.click(screen.getByRole('button', { name: 'Tick range' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use on 5 floors' }));
    expect(onConfirm.mock.calls[0]![0]).not.toContain(third.id);
  });
});
