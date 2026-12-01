import { testCable, testElement } from '@neuromep/shared/testing';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CableProperty } from './CableProperty';

function show(
  fromKey: string,
  feederType: 'cable' | 'busbar' = 'cable',
  extra: { lengthOverrideM?: number } = {},
) {
  const from = testElement(fromKey, 'src');
  const to = testElement('db', 'db');
  const onChange = vi.fn();
  render(
    <CableProperty
      cable={{ ...testCable(from, to), feederType, ...extra }}
      elements={[from, to]}
      length={{ allowancePct: 0, additionM: 5, interim: false }}
      editable
      takenTags={[]}
      onChange={onChange}
      onEditConstruction={() => undefined}
      onDelete={() => undefined}
    />,
  );
  return onChange;
}

describe('#TASK-13 feeder type: cable or busbar (decision 1 Nov 2026)', () => {
  it('switches a feeder from an MDB to busbar with the default busbar fields', async () => {
    const onChange = show('mdb');
    expect(screen.getByText(/Cu\/XLPE/)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Type :'), 'busbar');
    expect(onChange).toHaveBeenCalledWith({
      feederType: 'busbar',
      busbar: { conductor: 'Cu', ipRating: null, fireRated: false },
    });
  });

  it('shows the busbar fields instead of the cable construction', () => {
    show('mdb', 'busbar');
    expect(screen.getByLabelText('Conductor :')).toHaveValue('Cu');
    expect(screen.getByText('Datasheet required (OI-13)')).toBeInTheDocument();
    expect(screen.queryByText(/Cu\/XLPE/)).toBeNull();
  });

  it('offers a busbar feeder from any component (A-20)', () => {
    show('smdb');
    expect(screen.getByRole('option', { name: 'Busbar' })).toBeEnabled();
  });
});

describe('#TASK-13 cable length editable in the Engineering Property (user request 1 Dec 2026)', () => {
  it('shows the calculated length and saves a typed one on Enter', async () => {
    const onChange = show('mdb');
    const field = screen.getByLabelText('Length (m) :');
    expect(screen.queryByRole('button', { name: 'Use calculated length' })).toBeNull();
    await userEvent.clear(field);
    await userEvent.type(field, '42.5{Enter}');
    expect(onChange).toHaveBeenCalledWith({ lengthOverrideM: 42.5 });
  });

  it('goes back to the calculated length when emptied or on Use calculated length', async () => {
    const onChange = show('mdb', 'cable', { lengthOverrideM: 42.5 });
    const field = screen.getByLabelText('Length (m) :');
    expect(field).toHaveValue('42.50');
    expect(screen.getByText(/typed by the engineer; calculated/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use calculated length' }));
    expect(onChange).toHaveBeenCalledWith({ lengthOverrideM: null });
    onChange.mockClear();
    await userEvent.clear(field);
    await userEvent.tab();
    expect(onChange).toHaveBeenCalledWith({ lengthOverrideM: null });
  });

  it('refuses a length of 0 or less and keeps the stored one', async () => {
    const onChange = show('mdb');
    const field = screen.getByLabelText('Length (m) :');
    const before = (field as HTMLInputElement).value;
    await userEvent.clear(field);
    await userEvent.type(field, '-3');
    expect(screen.getByText('Enter a length above 0 m.')).toBeInTheDocument();
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
    expect(field).toHaveValue(before);
  });
});
