import {
  createEmptyProject,
  isPlaceable,
  libraryItem,
  placeElement,
  setBoardRiser,
  setRiser,
  type Element,
  type Project,
  type ProjectSummary,
  type UserSummary,
} from '@neuromep/shared';
import {
  completeProject,
  FIXED_NOW,
  modelledProject,
  testCable,
  testElement,
} from '@neuromep/shared/testing';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from './api/client';
import { App, routes } from './App';
import type { AuthProvider } from './auth/AuthProvider';

const LEAD: UserSummary = {
  id: 'u-lead',
  name: 'Alex Morgan',
  email: 'lead@neuromep.dev',
  role: 'TECHNICAL_LEAD',
};
const ELEC: UserSummary = {
  id: 'u-elec',
  name: 'Sam Patel',
  email: 'electrical@neuromep.dev',
  role: 'ELECTRICAL_ENGINEER',
};

/** In-memory AuthProvider: one valid password, like the dev provider. */
class FakeAuth implements AuthProvider {
  constructor(public user: UserSummary | null = null) {}
  signIn = vi.fn(async (email: string, password: string) => {
    if (password !== 'right') throw new Error('Email or password is incorrect.');
    this.user = { ...LEAD, email };
    return this.user;
  });
  async signOut() {
    this.user = null;
  }
  async getCurrentUser() {
    return this.user;
  }
}

const SUMMARY: ProjectSummary = {
  id: 'p-1',
  name: 'AMR - EW09',
  clientName: 'MLD',
  designStage: 'SD',
  revision: 'A',
  updatedAt: FIXED_NOW,
  lastPage: 'modelling',
};

/** Ends the session from the server side, as an expired cookie would (set by fakeApi). */
let endSession: () => void = () => undefined;

function fakeApi(project?: Project, projects: ProjectSummary[] = []): ApiClient {
  let current = project;
  return {
    listProjects: async () => ({ projects }),
    users: async () => ({ users: [LEAD, ELEC] }),
    getProject: async () => ({ project: current! }),
    saveProject: async (p: Project) => {
      current = { ...p, version: p.version + 1 };
      return { project: current };
    },
    createProject: vi.fn(async (p?: Project) => ({
      project: { ...(p ?? current!), id: 'p-new', version: 1 },
      plansToUpload: p ? p.building.floors.filter((f) => f.plan).length : 0,
    })),
    downloadPlan: async () => {
      throw new ApiError(404, 'Plan file not found.');
    },
    symbols: async () => ({ symbols: [] }),
    nextExportVersion: vi.fn(async () => ({ version: 1 })),
    setUnauthorizedHandler: (handler: () => void) => {
      endSession = handler;
      return () => undefined;
    },
  } as unknown as ApiClient;
}

function renderAt(path: string, auth: AuthProvider, api: ApiClient) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<App auth={auth} api={api} router={router} />);
  return router;
}

const tool = (name: string) =>
  within(screen.getByRole('toolbar', { name: 'Tools' })).getByRole('button', { name });

describe('#TASK-01 login (Figma screen 0)', () => {
  it('redirects to Login when there is no session', async () => {
    const router = renderAt('/projects', new FakeAuth(null), fakeApi());
    expect(
      await screen.findByRole('heading', { name: 'Engineer Portal Sign In' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('shows the workflow card and demo-credentials line exactly as designed (A-03)', async () => {
    renderAt('/login', new FakeAuth(null), fakeApi());
    const steps = await screen.findByRole('list');
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((li) => li.querySelector('strong')!.textContent),
    ).toEqual([
      'Import Floor Plan',
      'Modeling Lab',
      'Visual Validation',
      'Architecture',
      'Simulation',
    ]);
    expect(screen.getByText(/Demo Credentials:/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show' })).not.toBeInTheDocument();
  });

  it('signs in and opens All Projects', async () => {
    const router = renderAt('/projects', new FakeAuth(null), fakeApi(undefined, [SUMMARY]));
    await userEvent.type(await screen.findByLabelText('User Email ID'), 'lead@neuromep.dev');
    await userEvent.type(screen.getByLabelText('Password'), 'right{Enter}');
    expect(await screen.findByText('Project Name : AMR - EW09')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/projects');
  });

  it('returns to Login when the session ends while working (WBS 1.2.2)', async () => {
    const router = renderAt('/projects', new FakeAuth(LEAD), fakeApi(undefined, [SUMMARY]));
    await screen.findByText('Project Name : AMR - EW09');
    act(() => endSession());
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('shows a plain error for wrong credentials and validates the email first', async () => {
    const auth = new FakeAuth(null);
    renderAt('/login', auth, fakeApi());
    await userEvent.type(await screen.findByLabelText('User Email ID'), 'not-an-email');
    await userEvent.type(screen.getByLabelText('Password'), 'right{Enter}');
    expect(await screen.findByText('Enter a valid email address.')).toBeInTheDocument();
    expect(auth.signIn).not.toHaveBeenCalled();
    await userEvent.clear(screen.getByLabelText('User Email ID'));
    await userEvent.type(screen.getByLabelText('User Email ID'), 'lead@neuromep.dev');
    await userEvent.clear(screen.getByLabelText('Password'));
    await userEvent.type(screen.getByLabelText('Password'), 'wrong{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
  });
});

describe('WBS 1.2.1 shell (A-03)', () => {
  it('has the five top tabs and a fully greyed toolbar on All Projects', async () => {
    renderAt('/projects', new FakeAuth(LEAD), fakeApi(undefined, [SUMMARY]));
    const tabs = await screen.findByRole('navigation', { name: 'Pages' });
    expect(
      within(tabs)
        .getAllByText(/./)
        .map((t) => t.textContent),
    ).toEqual(['All Projects', 'Import File', 'Floor Setup', 'Schematic', 'Output']);
    for (const b of within(screen.getByRole('toolbar', { name: 'Tools' })).getAllByRole('button')) {
      expect(b).toBeDisabled();
    }
  });

  it('opens a project card on its last page', async () => {
    const router = renderAt('/projects', new FakeAuth(LEAD), fakeApi(completeProject(), [SUMMARY]));
    await userEvent.click(
      await screen.findByRole('button', { name: /^Project Name : AMR - EW09/ }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p-1/floor'));
  });
});

/** A fake API with the server version check: a save based on an older version is refused. */
function versionedApi(start: Project) {
  const api = fakeApi(start);
  const server = { project: start };
  api.getProject = async () => ({ project: server.project });
  api.saveProject = vi.fn(async (p: Project) => {
    if (p.version !== server.project.version) {
      throw new ApiError(
        409,
        'Someone else saved this project since you opened it (E0802)',
        {},
        'E0802',
      );
    }
    server.project = { ...p, version: p.version + 1 };
    return { project: server.project };
  });
  /** Someone else saves: the server moves on one version. */
  const otherSaves = (change: (p: Project) => Project = (p) => p) => {
    server.project = { ...change(server.project), version: server.project.version + 1 };
  };
  return { api, server, otherSaves };
}

describe('#TASK-08 persistence (WBS 1.2.5; save on click, user decision 7 Nov 2026)', () => {
  it('never saves by itself; Save saves; changing tab keeps the edits without saving', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const { api } = versionedApi(completeProject());
      const router = renderAt('/projects/p-1/import', new FakeAuth(LEAD), api);
      const name = await screen.findByLabelText(/Project Name/);
      await user.type(name, 'X');
      expect(await screen.findByRole('status')).toHaveTextContent('Unsaved changes');
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(api.saveProject).not.toHaveBeenCalled();
      // Another tab of the same project: no question, nothing saved, the edit is still there.
      await act(() => router.navigate('/projects/p-1/floor'));
      await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p-1/floor'));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await act(() => router.navigate('/projects/p-1/import'));
      expect(await screen.findByDisplayValue('NeoTowerX')).toBeInTheDocument();
      expect(api.saveProject).not.toHaveBeenCalled();
      await user.click(tool('Save'));
      await waitFor(() => expect(api.saveProject).toHaveBeenCalledTimes(1));
      expect(vi.mocked(api.saveProject).mock.calls[0]![0].details.name).toBe('NeoTowerX');
    } finally {
      vi.useRealTimers();
    }
  });

  it('Status shows Unsaved until Save, then Saved; the toolbar hides and unhides (9 Nov 2026)', async () => {
    try {
      localStorage.removeItem('neuromep.toolbarHidden');
    } catch {
      /* jsdom storage */
    }
    const { api } = versionedApi(completeProject());
    const router = renderAt('/projects/p-1/import', new FakeAuth(LEAD), api);
    await userEvent.type(await screen.findByLabelText(/Project Name/), 'X');
    await act(() => router.navigate('/projects/p-1/floor'));
    const status = await screenTool('Status');
    expect(status).toHaveTextContent('Unsaved');
    expect(status).toHaveAttribute('title', expect.stringMatching(/not saved yet/));
    await userEvent.click(tool('Save'));
    await waitFor(() => expect(tool('Status')).toHaveTextContent('Saved'));

    // Icons only in the library: the name stays for the tooltip and screen readers.
    const library = screen.getByLabelText('Component Library');
    const transformer = within(library).getByRole('button', { name: 'Transformer' });
    expect(transformer).not.toHaveTextContent('Transformer');

    await userEvent.click(screen.getByRole('button', { name: /^.?Hide$/ }));
    expect(screen.queryByRole('toolbar', { name: 'Tools' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Unhide/ }));
    expect(screen.getByRole('toolbar', { name: 'Tools' })).toBeVisible();
  });

  it('asks before leaving the project with unsaved changes: Stay, Save and leave', async () => {
    const { api, server } = versionedApi(completeProject());
    const router = renderAt('/projects/p-1/import', new FakeAuth(LEAD), api);
    await userEvent.type(await screen.findByLabelText(/Project Name/), 'X');
    void router.navigate('/projects');
    let dialog = await screen.findByRole(
      'dialog',
      { name: 'Leave without saving?' },
      { timeout: 15_000 },
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stay on this page' }));
    expect(router.state.location.pathname).toBe('/projects/p-1/import');
    void router.navigate('/projects');
    dialog = await screen.findByRole(
      'dialog',
      { name: 'Leave without saving?' },
      { timeout: 15_000 },
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save and leave' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(server.project.details.name).toBe('NeoTowerX');
  }, 40_000);
});

describe('#TASK-08 version conflicts (E0802): the work in the tab is never lost', () => {
  const conflict = async (start = completeProject()) => {
    const v = versionedApi(start);
    const router = renderAt('/projects/p-1/import', new FakeAuth(LEAD), v.api);
    await userEvent.type(await screen.findByLabelText(/Project Name/), 'X');
    v.otherSaves((p) => ({ ...p, details: { ...p.details, clientName: 'Changed elsewhere' } }));
    await userEvent.click(tool('Save'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('E0802');
    expect(alert).toHaveTextContent('Your changes are kept in this tab');
    return { ...v, router, alert };
  };

  it('saves my version over the server copy after a confirmation', async () => {
    const { server, alert } = await conflict();
    await userEvent.click(within(alert).getByRole('button', { name: /Save my version/ }));
    const dialog = screen.getByRole('dialog', { name: /Save my version over the server copy/ });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save my version' }));
    await waitFor(() => expect(server.project.details.name).toBe('NeoTowerX'));
    expect(server.project.version).toBe(completeProject().version + 2);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('saves the tab as a new project, with its plans copied from the open one', async () => {
    const { api, router, alert, server } = await conflict();
    await userEvent.click(within(alert).getByRole('button', { name: 'Save as new project' }));
    const dialog = screen.getByRole('dialog', { name: 'Save as new project' });
    expect(within(dialog).getByLabelText('New project name')).toHaveValue('NeoTowerX_duplicated');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save as new project' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p-new/import'));
    const [copy, from] = vi.mocked(api.createProject).mock.calls[0]!;
    expect(copy!.details.name).toBe('NeoTowerX_duplicated');
    expect(from).toBe('p-1');
    expect(server.project.details.name).toBe('NeoTower'); // the open project is left as it is
  });

  it('downloads my copy with the unsaved changes; Reload asks before discarding them', async () => {
    const { alert, server } = await conflict();
    let blob: Blob | null = null;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blob = b as Blob;
      return 'blob:x';
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      await userEvent.click(within(alert).getByRole('button', { name: /Download my copy/ }));
      expect(JSON.parse(await blob!.text()).details.name).toBe('NeoTowerX');
    } finally {
      create.mockRestore();
      click.mockRestore();
    }
    await userEvent.click(within(alert).getByRole('button', { name: /Reload/ }));
    const dialog = screen.getByRole('dialog', { name: 'Discard my changes?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reload and discard' }));
    expect(await screen.findByDisplayValue('NeoTower')).toBeInTheDocument();
    expect(server.project.details.clientName).toBe('Changed elsewhere');
  });

  it('Sync never discards unsaved changes', async () => {
    const { api } = versionedApi(modelledProject());
    const getProject = vi.spyOn(api, 'getProject');
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), api);
    await userEvent.click(await screen.findByRole('button', { name: 'Clear' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /^Clear \d+ component/ }));
    const loads = getProject.mock.calls.length;
    await userEvent.click(tool('Sync'));
    expect(await screen.findByText(/Save your changes first/)).toBeInTheDocument();
    expect(getProject.mock.calls.length).toBe(loads);
  });
});

describe('#TASK-02 All Projects (WBS 1.2.3)', () => {
  it('shows stage, revision and last modified on hover (FR-02)', async () => {
    renderAt('/projects', new FakeAuth(LEAD), fakeApi(undefined, [SUMMARY]));
    const card = await screen.findByRole('button', { name: /^Project Name : AMR - EW09/ });
    expect(card.title).toMatch(/^Stage: .+ · Revision: A · Last modified: /);
  });

  it('the Technical Lead deletes a project after typing its name; engineers see no delete icon', async () => {
    const api = fakeApi(undefined, [SUMMARY]);
    api.deleteProject = vi.fn(async () => undefined);
    renderAt('/projects', new FakeAuth(LEAD), api);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete project AMR - EW09' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete project "AMR - EW09"?' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete project' });
    expect(confirm).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText('Project name to confirm'), 'AMR - EW09');
    await userEvent.click(confirm);
    expect(api.deleteProject).toHaveBeenCalledWith('p-1');
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /^Project Name : AMR - EW09/ }),
      ).not.toBeInTheDocument(),
    );
    cleanup();
    renderAt('/projects', new FakeAuth(ELEC), fakeApi(undefined, [SUMMARY]));
    await screen.findByRole('button', { name: /^Project Name : AMR - EW09/ });
    expect(screen.queryByRole('button', { name: /^Delete project/ })).not.toBeInTheDocument();
  });

  it('the Technical Lead duplicates a project from its card: everything, plans included (25 Nov 2026)', async () => {
    const saved = completeProject();
    saved.details.name = 'AMR - EW09';
    const summaries = [SUMMARY];
    const api = fakeApi(saved, summaries);
    // The API names the copy and copies the plans (tested on the API side).
    vi.mocked(api.createProject).mockImplementation(async (p) => {
      const copy = {
        ...p!,
        id: 'p-copy',
        details: { ...p!.details, name: 'AMR - EW09_duplicated' },
      };
      summaries.unshift({ ...SUMMARY, id: 'p-copy', name: copy.details.name });
      return { project: copy, plansToUpload: 0 };
    });
    renderAt('/projects', new FakeAuth(LEAD), api);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Duplicate project AMR - EW09' }),
    );
    // The project as saved, sent with the id its plans are copied from; the original is untouched.
    expect(api.createProject).toHaveBeenCalledWith(saved, 'p-1');
    expect(
      await screen.findByText('"AMR - EW09" duplicated as "AMR - EW09_duplicated".'),
    ).toBeVisible();
    expect(
      await screen.findByRole('button', { name: /^Project Name : AMR - EW09_duplicated/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Project Name : AMR - EW09Client/ }),
    ).toBeInTheDocument();
    cleanup();
    renderAt('/projects', new FakeAuth(ELEC), fakeApi(undefined, [SUMMARY]));
    await screen.findByRole('button', { name: /^Project Name : AMR - EW09/ });
    expect(screen.queryByRole('button', { name: /^Duplicate project/ })).not.toBeInTheDocument();
  });

  it('tells an engineer with no projects how they get one', async () => {
    renderAt('/projects', new FakeAuth(ELEC), fakeApi(undefined, []));
    expect(await screen.findByText(/No projects are assigned to you yet/)).toBeInTheDocument();
  });

  it('offers to try again when the list cannot be loaded', async () => {
    const api = fakeApi(undefined, [SUMMARY]);
    const ok = api.listProjects.bind(api);
    let calls = 0;
    api.listProjects = async () => {
      calls += 1;
      if (calls === 1) throw new ApiError(0, 'Cannot reach the NeuroMEP server.');
      return ok();
    };
    renderAt('/projects', new FakeAuth(LEAD), api);
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Project Name : AMR - EW09')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('imports a project file as a new project and asks for its floor plans again', async () => {
    const api = fakeApi(completeProject());
    const router = renderAt('/projects/new', new FakeAuth(LEAD), api);
    const file = new File([JSON.stringify(completeProject())], 'NeoTower.json', {
      type: 'application/json',
    });
    await userEvent.upload(await screen.findByLabelText('Project file'), file);
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p-new/import'));
    expect(
      await screen.findByText(/1 floor plan is not inside a project file: upload it again/),
    ).toBeInTheDocument();
  });
});

describe('#TASK-03 / #TASK-04 Import File (Figma screen 2)', () => {
  it('is editable for the Technical Lead and read-only for an Electrical Engineer', async () => {
    renderAt('/projects/p-1/import', new FakeAuth(ELEC), fakeApi(completeProject()));
    expect(await screen.findByLabelText(/Project Name/)).toBeDisabled();
    expect(screen.getByText(/viewing it read-only/)).toBeInTheDocument();
  });

  it('always calculates Current Carrying Capacity and Voltage Drop; the other checks are optional (A-06)', async () => {
    renderAt('/projects/p-1/import', new FakeAuth(LEAD), fakeApi(completeProject()));
    const ccc = await screen.findByRole('checkbox', { name: 'Current Carrying Capacity' });
    expect(ccc).toBeChecked();
    expect(ccc).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Voltage Drop' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Short-circuit' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'Earth Fault Loop Impedance' })).toBeEnabled();
  });

  it('shows demand factors as TBC and Next is enabled for a complete project', async () => {
    renderAt('/projects/p-1/import', new FakeAuth(LEAD), fakeApi(completeProject()));
    expect(await screen.findByRole('textbox', { name: /^Lighting\*?$/ })).toHaveAttribute(
      'placeholder',
      'TBC',
    );
    expect(tool('Next')).toBeEnabled();
  });

  it('Demand Method switches the factor sets; Busbar Manufacturer is chosen per project (3 Nov 2026)', async () => {
    const api = fakeApi(completeProject());
    renderAt('/projects/p-1/import', new FakeAuth(LEAD), api);
    const method = await screen.findByLabelText('Demand Method');
    expect(method).toHaveValue('dubai-non-emaar');
    await userEvent.selectOptions(method, 'dubai-emaar');
    expect(screen.getByLabelText(/^Residential/)).toHaveValue('0.6');
    expect(screen.getByLabelText(/^SMDB level/)).toHaveValue('0.8');
    await userEvent.selectOptions(method, 'manual');
    expect(screen.queryByLabelText(/^SMDB level/)).not.toBeInTheDocument();
    expect(screen.getByText('The load-type factors apply at every board.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Busbar Manufacturer'), 'schneider');
    await userEvent.click(tool('Save'));
    await waitFor(async () =>
      expect((await api.getProject('p-1')).project.calculation).toMatchObject({
        demandMethod: 'manual',
        busbarMaker: 'schneider',
      }),
    );
  });

  it('Load Power Factor per load type: rule-pack values, Lead edits kept as overrides (6 Nov 2026)', async () => {
    const api = fakeApi(completeProject());
    renderAt('/projects/p-1/import', new FakeAuth(LEAD), api);
    const lighting = await screen.findByLabelText('Lighting power factor');
    expect(lighting).toHaveValue('0.85');
    expect(screen.getByLabelText('Power power factor')).toHaveValue('0.8');
    expect(screen.getByLabelText('Heater power factor')).toHaveValue('1');
    expect(screen.getByLabelText('Kitchen power factor')).toHaveValue('0.85'); // the default
    await userEvent.clear(lighting);
    await userEvent.type(lighting, '1.5{Enter}');
    expect(lighting).toHaveAttribute('aria-invalid', 'true');
    await userEvent.clear(lighting);
    await userEvent.type(lighting, '0.9{Enter}');
    await userEvent.click(tool('Save'));
    await waitFor(async () =>
      expect(
        (await api.getProject('p-1')).project.calculation.defaultOverrides['loadPowerFactor.1'],
      ).toBe(0.9),
    );
  });

  it('Breaker / Cable Sizing Criteria per level below Load Power Factor (A-30, 26 Nov 2026)', async () => {
    const api = fakeApi(completeProject());
    renderAt('/projects/p-1/import', new FakeAuth(LEAD), api);
    const grid = await screen.findByRole('generic', { name: 'Breaker / Cable Sizing Criteria' });
    expect(within(grid).getByLabelText('Incomer to LV Panel / MDB: Demand load')).toBeChecked();
    expect(within(grid).getByLabelText('Incomer to LV Panel / MDB: Calculated')).toBeChecked();
    const t1 = screen.getByLabelText('Phase fault clearing time t1 (s)');
    expect(t1).toHaveValue('0.05');
    expect(screen.getByLabelText('Earth fault clearing time t2 (s)')).toHaveValue('0.05');
    await userEvent.clear(t1);
    await userEvent.type(t1, '0.02{Enter}');
    await userEvent.click(within(grid).getByLabelText('Busbar risers: Connected load'));
    expect(within(grid).getByLabelText('Busbar risers: Calculated')).toBeDisabled();
    await userEvent.click(within(grid).getByLabelText('Incomer to SMDB: User-defined'));
    const df = within(grid).getByLabelText('Incomer to SMDB: demand factor');
    await userEvent.type(df, '1.2{Enter}');
    expect(df).toHaveAttribute('aria-invalid', 'true');
    await userEvent.clear(df);
    await userEvent.type(df, '0.8{Enter}');
    await userEvent.click(tool('Save'));
    await waitFor(async () =>
      expect((await api.getProject('p-1')).project.calculation.sizingCriteria).toMatchObject({
        riser: { basis: 'connected' },
        smdb: { basis: 'demand', mode: 'user', factor: 0.8 },
      }),
    );
    expect(
      (await api.getProject('p-1')).project.calculation.defaultOverrides.clearingTimePhaseS,
    ).toBe(0.02);
  });

  it('Next on an incomplete project shows inline errors and keeps Floor Setup closed', async () => {
    const empty = {
      ...createEmptyProject({ id: 'p-2', userId: 'u-lead', now: FIXED_NOW }),
      version: 1,
    };
    const router = renderAt('/projects/p-2/import', new FakeAuth(LEAD), fakeApi(empty));
    await screen.findByLabelText(/Project Name/);
    expect(screen.queryByRole('link', { name: 'Floor Setup' })).not.toBeInTheDocument();
    await userEvent.click(tool('Next'));
    expect(await screen.findByText('Enter the project name.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/projects/p-2/import');
  });

  it('tabs open in order: Next opens the following tab, earlier tabs stay open (A-12)', async () => {
    const router = renderAt('/projects/p-1/import', new FakeAuth(LEAD), fakeApi(completeProject()));
    await screen.findByLabelText(/Project Name/);
    const tabs = screen.getByRole('navigation', { name: 'Pages' });
    expect(within(tabs).getByRole('link', { name: 'Floor Setup' })).toBeInTheDocument();
    expect(within(tabs).queryByRole('link', { name: 'Schematic' })).not.toBeInTheDocument();
    await userEvent.click(tool('Next'));
    await screen.findByText('TRANSFORMER CAPACITY & CONNECTED LOAD SCHEDULE');
    await userEvent.click(tool('Next'));
    await screen.findByText('Architecture Details');
    expect(router.state.location.pathname).toBe('/projects/p-1/schematic');
    await userEvent.click(screen.getByRole('link', { name: 'Floor Setup' }));
    await screen.findByText('TRANSFORMER CAPACITY & CONNECTED LOAD SCHEDULE');
    expect(router.state.location.pathname).toBe('/projects/p-1/floor');
    expect(screen.getByRole('link', { name: 'Schematic' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Output' })).not.toBeInTheDocument();
  });

  it('a link to a tab not reached yet opens the furthest tab reached (A-12)', async () => {
    const router = renderAt('/projects/p-1/output', new FakeAuth(LEAD), fakeApi(completeProject()));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/p-1/floor'));
  });

  it('Floor Plans below Plot Ref matches chosen PDFs to floors from the lowest up', async () => {
    const project = completeProject();
    renderAt('/projects/p-1/import', new FakeAuth(LEAD), fakeApi(project));
    const pdf = (name: string) => new File(['%PDF'], name, { type: 'application/pdf' });
    await userEvent.upload(await screen.findByLabelText('Floor plan files'), [
      pdf('first.pdf'),
      pdf('second.pdf'),
    ]);
    const dialog = await screen.findByRole('dialog', { name: 'Match floor plans to floors' });
    const [lowest, next, third] = project.building.floors;
    const picked = (f: typeof lowest) =>
      (within(dialog).getByLabelText(`Plan for ${f!.name}`) as HTMLSelectElement).selectedOptions[0]
        ?.textContent;
    expect(picked(lowest)).toBe('first.pdf');
    expect(picked(next)).toBe('second.pdf');
    if (third) expect(picked(third)).toMatch(/No plan|Keep current plan/);
  });

  it('No of Floors: basements, ground levels, podiums and typical floors build the list; mechanical floors are chosen from it (12.1)', async () => {
    const empty = {
      ...createEmptyProject({ id: 'p-2', userId: 'u-lead', now: FIXED_NOW }),
      version: 1,
    };
    renderAt('/projects/p-2/import', new FakeAuth(LEAD), fakeApi(empty));
    await userEvent.type(await screen.findByLabelText(/No of Typical floors/), '2');
    await userEvent.tab();
    const picker = await screen.findByRole('combobox', { name: 'Floor' });
    const names = () =>
      within(picker)
        .getAllByRole('option')
        .map((o) => o.textContent);
    expect(names()).toEqual([
      'Second Floor (no plan)',
      'First Floor (no plan)',
      'Ground Floor (no plan)',
    ]);
    const gf = screen.getByLabelText(/GF \(ground levels\)/);
    await userEvent.clear(gf);
    await userEvent.type(gf, '2');
    await userEvent.type(screen.getByLabelText(/No of Podium levels/), '1');
    await userEvent.type(screen.getByLabelText(/No of Basements/), '1');
    await userEvent.tab();
    await waitFor(() =>
      expect(names()).toEqual([
        'Second Floor (no plan)',
        'First Floor (no plan)',
        'Podium 1 (no plan)',
        'Ground Floor 2 (no plan)',
        'Ground Floor (no plan)',
        'Basement 1 (no plan)',
      ]),
    );
    // Mechanical floors: chosen from the floors above ground; one floor once.
    const mech1 = screen.getByLabelText('Mechanical floor-1 ref');
    expect(
      within(mech1)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['None', 'Podium 1', 'First Floor', 'Second Floor']);
    // Optional, one row to start; + adds a row, x removes it.
    expect(screen.queryByLabelText('Mechanical floor-2 ref')).not.toBeInTheDocument();
    await userEvent.selectOptions(mech1, 'Second Floor');
    await userEvent.click(screen.getByRole('button', { name: '+ Add mechanical floor' }));
    const mech2 = screen.getByLabelText('Mechanical floor-2 ref');
    expect(within(mech2).getByRole('option', { name: 'Second Floor' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Remove mechanical floor-2' }));
    expect(screen.queryByLabelText('Mechanical floor-2 ref')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Mechanical floor-1 ref')).toHaveDisplayValue('Second Floor');
  });

  it('asks before changing a calculation input once modelling has started (Section 9)', async () => {
    const api = fakeApi(modelledProject());
    const save = vi.spyOn(api, 'saveProject');
    renderAt('/projects/p-1/import', new FakeAuth(LEAD), api);
    const air = await screen.findByLabelText(/Ambient Air/);
    await userEvent.clear(air);
    await userEvent.type(air, '48');
    await userEvent.tab();
    let dialog = screen.getByRole('dialog', { name: 'Change an earlier page?' });
    expect(dialog).toHaveTextContent('from 50 to 48');
    expect(dialog).toHaveTextContent('This affects 1 floor (Ground Floor), 1 panel and 0 cables');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText(/Ambient Air/)).toHaveValue('50');

    await userEvent.clear(screen.getByLabelText(/Ambient Air/));
    await userEvent.type(screen.getByLabelText(/Ambient Air/), '48');
    await userEvent.tab();
    dialog = screen.getByRole('dialog', { name: 'Change an earlier page?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(screen.getByLabelText(/Ambient Air/)).toHaveValue('48');
    await userEvent.click(tool('Save'));
    await waitFor(() => expect(save).toHaveBeenCalled());
    const saved = save.mock.calls.at(-1)![0];
    expect(saved.site.ambientAirC.value).toBe(48);
    expect(saved.auditLog.at(-1)).toMatchObject({
      area: 'earlierPageChange',
      key: 'site.ambientAirC',
      from: 50,
      to: 48,
    });
  });

  it('Save on an incomplete new project shows every missing field and creates nothing', async () => {
    const api = fakeApi();
    renderAt('/projects/new', new FakeAuth(LEAD), api);
    await screen.findByLabelText(/Project Name/);
    await userEvent.click(tool('Save'));
    expect(await screen.findByText('Enter the project name.')).toBeInTheDocument();
    expect(screen.getByText('Assign at least one Electrical engineer.')).toBeInTheDocument();
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it('a new project is only for the Technical Lead (A-01)', async () => {
    renderAt('/projects/new', new FakeAuth(ELEC), fakeApi());
    expect(
      await screen.findByText(/Only the Technical Lead can create projects/),
    ).toBeInTheDocument();
  });
});

describe('#TASK-06 / #TASK-17 / #TASK-18 Floor Setup and Building tab (Figma 3.1 - 3.8)', () => {
  it('#TASK-10 lets the assigned electrical engineer upload plans; a checker only views', async () => {
    renderAt('/projects/p-1/floor', new FakeAuth(ELEC), fakeApi(completeProject()));
    await screen.findByText('TRANSFORMER CAPACITY & CONNECTED LOAD SCHEDULE');
    expect(tool('Open')).toBeEnabled();
    cleanup();
    const checker: UserSummary = { ...ELEC, id: 'u-check', role: 'CHECKER' };
    renderAt('/projects/p-1/floor', new FakeAuth(checker), fakeApi(completeProject()));
    await screen.findByText('TRANSFORMER CAPACITY & CONNECTED LOAD SCHEDULE');
    expect(tool('Open')).toBeDisabled();
  });

  it('#TASK-28 checks each transformer against its kVA x the loading limit (W2801, 80 % ticked)', async () => {
    const project = buildingProject();
    const tx = project.model.elements.find((e) => e.id === 'tx')!;
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(tx, { kva: 80 });
    // 60 kW at pf 0.85 = 71 kVA: 88 % of 80 kVA, above an 80 % limit (64 kVA).
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 20, kwL2: 20, kwL3: 20 }] });
    project.model.cables.push(testCable(tx, db));
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), fakeApi(structuredClone(project)));
    const list = await screen.findByRole('list', { name: 'Transformer loading' });
    expect(list).toHaveTextContent('TX-1: 71 of 80 kVA (88 %)');
    expect(list).not.toHaveTextContent('W2801');
    cleanup();
    project.calculation.defaultOverrides = { transformerLoadingLimitPct: 80 };
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), fakeApi(project));
    expect(await screen.findByRole('list', { name: 'Transformer loading' })).toHaveTextContent(
      'W2801 TX-1: 71 of 80 kVA (88 %) - above the 80 % limit (64 kVA)',
    );
  });

  it('#TASK-27 flags a feeder to an FLS load that is not fire-rated (W2701), live', async () => {
    const project = buildingProject();
    const tx = project.model.elements.find((e) => e.id === 'tx')!;
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(db, { loadCategory: 'fls' });
    project.model.cables.push({ ...testCable(tx, db), tag: 'F-01' });
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), fakeApi(project));
    // One short line (18 Nov 2026): code, feeder with its ends, a few words; the rest on hover.
    const issue = await screen.findByRole('button', {
      name: 'W2701 F-01 (TX-1 → DB-db-1): FLS feeder not fire-rated. Show on the plan',
    });
    expect(issue.getAttribute('title')).toContain(
      'F-01 feeds fire & life-safety load DB-db-1 and is not fire-rated. Select it and choose FR insulation',
    );
    // A click selects the feeder: its properties and only its issues are shown.
    await userEvent.click(issue);
    const props = await screen.findByRole('region', { name: 'Engineering Property' });
    expect(within(props).getByLabelText('Tag :')).toHaveValue('F-01');
    expect(
      within(screen.getByRole('list', { name: 'Issues' })).getAllByRole('button'),
    ).toHaveLength(1);
  });

  it('Import File ticks the 80 % transformer loading limit as a Lead override (6 Nov 2026)', async () => {
    const api = fakeApi(completeProject());
    renderAt('/projects/p-1/import', new FakeAuth(LEAD), api);
    await userEvent.click(await screen.findByRole('checkbox', { name: /Limit to 80 %/ }));
    await userEvent.click(tool('Save'));
    await waitFor(async () =>
      expect((await api.getProject('p-1')).project.calculation.defaultOverrides).toEqual({
        transformerLoadingLimitPct: 80,
      }),
    );
  });

  it('shows the component library, the capacity panel and a Cable Size button disabled until the source is connected (A-07)', async () => {
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), fakeApi(completeProject()));
    expect(
      await screen.findByText('TRANSFORMER CAPACITY & CONNECTED LOAD SCHEDULE'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Transformer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Cable Size( |$)/ })).toBeDisabled();
  });

  it('Connection Type: add a busbar riser, pick its source, delete it after a warning (22 Nov 2026)', async () => {
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), fakeApi(buildingProject()));
    await userEvent.click(await screenTool('Building'));
    const summary = screen.getByRole('complementary', { name: 'Building Summary' });
    // Feeders by default: no Busbar Riser Design until busbar risers are chosen.
    expect(within(summary).getByRole('radio', { name: 'Feeder' })).toBeChecked();
    expect(within(summary).queryByRole('heading', { name: 'Busbar Riser Design' })).toBeNull();
    await userEvent.click(within(summary).getByRole('radio', { name: 'Busbar riser' }));
    await userEvent.type(within(summary).getByLabelText('Riser 1 length'), '26');
    // The transformer is drawn on its floor, highlighted as a usual riser source.
    const txBoard = screen.getByRole('button', { name: 'TX-1 board' });
    expect(txBoard).toHaveClass('main');
    // A click on the riser shows its properties; its source is picked on the diagram.
    await userEvent.click(screen.getByRole('button', { name: 'Riser 1' }));
    let panel = screen.getByRole('region', { name: 'Selected in the Building tab' });
    await userEvent.click(within(panel).getByRole('button', { name: 'Pick on the diagram' }));
    expect(
      await screen.findByText(/^Click the component that feeds Riser 1/, { selector: '.notice' }),
    ).toBeInTheDocument();
    await userEvent.click(txBoard);
    expect(await screen.findByText('Riser 1 is fed from TX-1.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'TX-1 board' })).toHaveClass('riser-source');
    // Another riser.
    await userEvent.click(within(summary).getByRole('button', { name: '+ Add busbar riser' }));
    expect(within(summary).getByLabelText('Riser 2 length')).toBeInTheDocument();
    // Switching to feeders deletes the risers: asked first, Riser 1 being connected.
    await userEvent.click(within(summary).getByRole('radio', { name: 'Feeder' }));
    let dialog = screen.getByRole('dialog', { name: 'Use feeders instead of busbar risers?' });
    expect(dialog).toHaveTextContent('Riser 1: fed from TX-1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(within(summary).getByRole('radio', { name: 'Busbar riser' })).toBeChecked();
    // Delete Riser 1 from its properties: a warning first.
    await userEvent.click(screen.getByRole('button', { name: 'Riser 1' }));
    panel = screen.getByRole('region', { name: 'Selected in the Building tab' });
    await userEvent.click(within(panel).getByRole('button', { name: 'Delete busbar riser' }));
    dialog = screen.getByRole('dialog', { name: 'Delete Riser 1?' });
    expect(dialog).toHaveTextContent('Riser 1: fed from TX-1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete busbar riser' }));
    expect(await screen.findByText('Riser 1 deleted.')).toBeVisible();
    // The riser left connects nothing: feeders are chosen without a question.
    await userEvent.click(within(summary).getByRole('radio', { name: 'Feeder' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(summary).queryByRole('heading', { name: 'Busbar Riser Design' })).toBeNull();
  });

  it('Fed from on a component with no supply draws its feeder: same floor at once, another floor with a length (22 Nov 2026)', async () => {
    const project = buildingProject();
    const first = project.building.floors.find((f) => f.code === '1')!;
    const smdb = placeElement(libraryItem('smdb') as Parameters<typeof placeElement>[0], {
      id: 'smdb-1f',
      floorId: first.id,
      floorCode: '1',
      position: { x: 3, y: 3 },
      taken: [],
    });
    project.model.elements.push(smdb);
    const api = fakeApi(project);
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), api);
    const summary = await screen.findByRole('complementary', { name: 'Building Summary' });
    // DB-db-1 on the Ground Floor, like the transformer: drawn at once.
    await userEvent.click(screen.getByRole('button', { name: 'DB-db-1 board' }));
    let fed = within(summary).getByLabelText('Fed from - connect DB-db-1 by a feeder');
    await userEvent.selectOptions(fed, 'TX-1');
    // The first feeder asks its cable construction.
    const c = await screen.findByRole('dialog', { name: 'Cable construction' });
    for (const [label, value] of [
      ['Cores', '4C'],
      ['Conductor', 'Cu'],
      ['Insulation', 'XLPE'],
      ['Armour', 'SWA'],
      ['Sheath', 'PVC'],
      ['Voltage grade', '600/1000 V'],
      ['Installation method', 'B'],
    ]) {
      await userEvent.selectOptions(within(c).getByLabelText(label!), value!);
    }
    await userEvent.click(within(c).getByRole('button', { name: 'Use this construction' }));
    expect(
      await screen.findByText(/^Feeder \S+ from TX-1 to DB-db-1, drawn straight/),
    ).toBeVisible();
    expect(within(summary).queryByLabelText('Fed from - connect DB-db-1 by a feeder')).toBeNull();
    // The SMDB on the First Floor: the length between floors is asked.
    await userEvent.click(screen.getByRole('button', { name: `${smdb.tag} board` }));
    fed = within(summary).getByLabelText(`Fed from - connect ${smdb.tag} by a feeder`);
    await userEvent.selectOptions(fed, 'TX-1');
    const ask = screen.getByRole('dialog', { name: 'Feeder length' });
    await userEvent.type(within(ask).getByLabelText('Feeder length (m)'), '30');
    await userEvent.click(within(ask).getByRole('button', { name: 'Connect' }));
    expect(await screen.findByRole('button', { name: /^Feeder FGF-\S+, 30 m$/ })).toBeVisible();
    await userEvent.click(tool('Save'));
    await waitFor(async () => {
      const cables = (await api.getProject('p-1')).project.model.cables;
      expect(cables.map((x) => [x.to.elementId, x.manualLengthM])).toEqual([
        ['db-1', undefined],
        ['smdb-1f', 30],
      ]);
    });
    // The construction chosen here is remembered for the project: forget it for the next tests.
    localStorage.removeItem('neuromep.construction.p-1');
  });

  it('connects components on two floors with a Feeder and a typed length (8 Nov 2026)', async () => {
    const project = buildingProject();
    const first = project.building.floors.find((f) => f.code === '1')!;
    const smdb = placeElement(libraryItem('smdb') as Parameters<typeof placeElement>[0], {
      id: 'smdb-1f',
      floorId: first.id,
      floorCode: '1',
      position: { x: 3, y: 3 },
      taken: [],
    });
    project.model.elements.push(smdb);
    const api = fakeApi(project);
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), api);
    await userEvent.click(await screenTool('Building'));
    // Every component of every floor is drawn; the library keeps only the Feeder.
    expect(screen.getByRole('button', { name: 'SMDB-1-01 board' })).toBeInTheDocument();
    const library = screen.getByLabelText('Component Library');
    expect(within(library).getByRole('button', { name: /^Transformer/ })).toBeDisabled();
    await userEvent.click(within(library).getByRole('button', { name: /Feeder/ }));
    const c = await screen.findByRole('dialog', { name: 'Cable construction' });
    for (const [label, value] of [
      ['Cores', '4C'],
      ['Conductor', 'Cu'],
      ['Insulation', 'XLPE'],
      ['Armour', 'SWA'],
      ['Sheath', 'PVC'],
      ['Voltage grade', '600/1000 V'],
      ['Installation method', 'B'],
    ]) {
      await userEvent.selectOptions(within(c).getByLabelText(label!), value!);
    }
    await userEvent.click(within(c).getByRole('button', { name: 'Use this construction' }));
    await userEvent.click(screen.getByRole('button', { name: 'TX-1 board' }));
    // The path is drawn by hand (9 Nov 2026): a click on the diagram makes a corner.
    fireEvent.click(screen.getByRole('img', { name: 'Riser diagram' }), {
      clientX: 600,
      clientY: 10,
    });
    // Ctrl+Z and the toolbar Undo take back one point each, the feeder stays drawn (1 Dec 2026).
    const draftPoints = () =>
      document.querySelector('.building-feeder-draft')?.getAttribute('points')?.split(' ').length ??
      0;
    fireEvent.click(screen.getByRole('img', { name: 'Riser diagram' }), {
      clientX: 600,
      clientY: 200,
    });
    expect(draftPoints()).toBe(3);
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(draftPoints()).toBe(2);
    fireEvent.click(screen.getByRole('img', { name: 'Riser diagram' }), {
      clientX: 600,
      clientY: 200,
    });
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(draftPoints()).toBe(2);
    await userEvent.click(screen.getByRole('button', { name: 'SMDB-1-01 board' }));
    const ask = screen.getByRole('dialog', { name: 'Feeder length' });
    const connect = within(ask).getByRole('button', { name: 'Connect' });
    expect(connect).toBeDisabled(); // the length must be typed
    await userEvent.type(within(ask).getByLabelText('Feeder length (m)'), '35');
    await userEvent.click(connect);
    const feeder = await screen.findByRole('button', { name: /^Feeder FGF-\S+, 35 m$/ });
    // A click shows its length and properties in the Building Summary (18 Nov 2026).
    await userEvent.click(feeder);
    const edit = screen.getByRole('region', { name: 'Selected in the Building tab' });
    expect((within(edit).getByLabelText('Tag :') as HTMLInputElement).value).toMatch(/^FGF-/);
    const length = within(edit).getByLabelText('Feeder length (m)');
    await userEvent.clear(length);
    await userEvent.type(length, '42.5');
    await userEvent.click(within(edit).getByRole('button', { name: 'Save length' }));
    expect(
      await screen.findByRole('button', { name: /^Feeder FGF-\S+, 42.5 m$/ }),
    ).toBeInTheDocument();
    await userEvent.click(tool('Save'));
    await waitFor(async () =>
      expect((await api.getProject('p-1')).project.model.cables.at(-1)).toMatchObject({
        from: { elementId: 'tx' },
        to: { elementId: 'smdb-1f', port: 'in' },
        manualLengthM: 42.5,
      }),
    );
    const saved = (await api.getProject('p-1')).project.model.cables.at(-1)!;
    // Corners tied to the layout (floor, offset, component slots), so they move with it.
    expect(saved.buildingRoute).toBeUndefined();
    expect(saved.buildingPath!.length).toBeGreaterThanOrEqual(1);
    // Drawn horizontal / vertical, ending on both components.
    const d = document
      .querySelector('.building-feeder path:not(.building-feeder-hit)')!
      .getAttribute('d')!;
    const pts = [...d.matchAll(/[ML] ([-\d.]+) ([-\d.]+)/g)].map((m) => [
      Number(m[1]),
      Number(m[2]),
    ]);
    for (let k = 1; k < pts.length; k++) {
      const [x0, y0] = pts[k - 1]!;
      const [x1, y1] = pts[k]!;
      expect(x0 === x1 || y0 === y1).toBe(true);
    }
  });

  it('#TASK-18 a riser fed from the transformer feeds the floor boards; then Cable Size (A-07)', async () => {
    const project = buildingProject();
    project.calculation.busbarMaker = 'schneider';
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 20, kwL2: 20, kwL3: 20 }] });
    const api = fakeApi(project);
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), api);
    await userEvent.click(await screenTool('Building'));
    const summary = screen.getByRole('complementary', { name: 'Building Summary' });
    const calc = within(summary).getByRole('button', { name: 'Cable Size Calculator' });
    expect(calc).toBeDisabled();
    // A click selects the DB; its riser tap-off is chosen in the Building Summary (18 Nov 2026).
    await userEvent.click(screen.getByRole('button', { name: 'DB-db-1 board' }));
    expect(within(summary).getByLabelText('Riser tap-off of DB-db-1')).toBeDisabled();
    expect(
      within(summary).getByText(
        'Type a riser length in Busbar Riser Design, or give every floor a height, first.',
      ),
    ).toBeVisible();
    await userEvent.click(within(summary).getByRole('radio', { name: 'Busbar riser' }));
    await userEvent.type(within(summary).getByLabelText('Riser 1 length'), '26');
    // Click the riser, then Pick on the diagram and its source (22 Nov 2026).
    await userEvent.click(screen.getByRole('button', { name: 'Riser 1' }));
    await userEvent.click(within(summary).getByRole('button', { name: 'Pick on the diagram' }));
    await userEvent.click(screen.getByRole('button', { name: 'TX-1 board' }));
    expect(await screen.findByText('Riser 1 is fed from TX-1.')).toBeVisible();
    expect(calc).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'DB-db-1 board' }));
    await userEvent.selectOptions(
      within(summary).getByLabelText('Riser tap-off of DB-db-1'),
      'Riser 1',
    );
    await userEvent.click(tool('Save'));
    await waitFor(async () =>
      expect((await api.getProject('p-1')).project.model.risers[0]).toMatchObject({
        fedFromId: 'tx',
        feeds: ['db-1'],
      }),
    );
    expect(within(summary).getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.click(calc);
    await waitFor(() =>
      expect(within(summary).getByRole('button', { name: 'Save' })).toBeEnabled(),
    );
    // Cost: the riser's busbar (smallest Schneider rating, 800 A) x 2.2 AED (3 Nov 2026).
    // The riser: smallest Schneider rating 800 A x 2.2 = 1760 AED; no feeders in this project.
    expect(summary).toHaveTextContent('Cost : 1760 AED');
    expect(within(summary).getByLabelText('Cost breakdown')).toHaveTextContent(
      'Busbar risers: 1760 AED (1) · Feeders: 0 AED (0)',
    );
    // Everything in scope is sized (no empty riser rows since 22 Nov 2026).
    expect(screen.getByText('Cable Size ran on the whole project.')).toBeVisible();
    await userEvent.click(within(summary).getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect((await api.getProject('p-1')).project.model.risers[0]?.feeds).toEqual(['db-1']),
    );
    expect(within(summary).getByRole('button', { name: 'Demand Factors' })).toBeInTheDocument();
  });

  it('#TASK-17 keeps the Riser Design in the project and refuses a length of 0', async () => {
    const api = fakeApi(completeProject());
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), api);
    let summary = await screen.findByRole('complementary', { name: 'Building Summary' });
    await userEvent.click(within(summary).getByRole('radio', { name: 'Busbar riser' }));
    await userEvent.click(within(summary).getByRole('button', { name: '+ Add busbar riser' }));
    await userEvent.type(within(summary).getByLabelText('Riser 2 length'), '15');
    await userEvent.type(within(summary).getByLabelText('Riser 2 width'), '0');
    expect(await screen.findByText('Riser length and width are more than 0 m.')).toBeVisible();
    expect(screen.getByRole('img', { name: 'Riser diagram' })).toContainElement(
      screen.getByLabelText('Riser 2'),
    );
    await userEvent.click(tool('Save'));
    await waitFor(async () =>
      expect((await api.getProject('p-1')).project.model.risers[1]?.lengthM).toBe(15),
    );
    cleanup();
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), api);
    summary = await screen.findByRole('complementary', { name: 'Building Summary' });
    expect(within(summary).getByLabelText('Riser 2 length')).toHaveValue('15');
    expect(within(summary).getByLabelText('Riser 2 width')).toHaveValue('');
  });

  it('Undo and Redo step back and forward through the latest changes', async () => {
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(completeProject()));
    const summary = await screen.findByRole('complementary', { name: 'Building Summary' });
    expect(tool('Undo')).toBeDisabled();
    await userEvent.click(within(summary).getByRole('radio', { name: 'Busbar riser' }));
    await userEvent.type(within(summary).getByLabelText('Riser 1 length'), '7');
    await userEvent.click(tool('Undo'));
    expect(within(summary).getByLabelText('Riser 1 length')).toHaveValue('');
    await userEvent.click(tool('Redo'));
    expect(within(summary).getByLabelText('Riser 1 length')).toHaveValue('7');
    expect(tool('Redo')).toBeDisabled();
    // Undo twice: back to no busbar riser.
    await userEvent.click(tool('Undo'));
    await userEvent.click(tool('Undo'));
    expect(tool('Undo')).toBeDisabled();
    expect(within(summary).queryByLabelText('Riser 1 length')).toBeNull();
  });

  it('underlines only the active tab; the guide button reads Help', async () => {
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), fakeApi(completeProject()));
    const tabs = await screen.findByRole('navigation', { name: 'Pages' });
    await screen.findByText('TRANSFORMER CAPACITY & CONNECTED LOAD SCHEDULE');
    const active = [...tabs.querySelectorAll('.tab.active')].map((t) => t.textContent);
    expect(active).toEqual(['Floor Setup']);
    expect(tool('Help')).toBeInTheDocument();
  });

  it('Help opens the user guide in its own tab at the section of the page (Floor Setup / Building)', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      // Output must be reached already (A-12), else the tab sends the user back to Floor Setup.
      const reached = completeProject();
      reached.meta = { ...reached.meta, reachedPage: 'simulation-report' };
      const router = renderAt('/projects/p-1/floor', new FakeAuth(LEAD), fakeApi(reached));
      await screen.findByText('TRANSFORMER CAPACITY & CONNECTED LOAD SCHEDULE');
      await userEvent.click(tool('Help'));
      expect(open).toHaveBeenLastCalledWith('/guide#floor-setup', 'neuromep-guide');
      await userEvent.click(tool('Building'));
      await userEvent.click(tool('Help'));
      expect(open).toHaveBeenLastCalledWith('/guide#building-tab', 'neuromep-guide');
      await router.navigate('/projects/p-1/output');
      await screen.findByLabelText('Report Library');
      expect(router.state.location.pathname).toBe('/projects/p-1/output');
      await userEvent.click(tool('Help'));
      expect(open).toHaveBeenLastCalledWith('/guide#output', 'neuromep-guide');
    } finally {
      open.mockRestore();
    }
  });

  it('Building Summary lists the floors top-down with basements at the bottom (A-13)', async () => {
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(completeProject()));
    const summary = await screen.findByRole('complementary', { name: 'Building Summary' });
    const names = within(summary)
      .getAllByRole('rowheader')
      .map((h) => h.textContent)
      .filter((t) => t?.endsWith(' :'));
    expect(names[0]).toMatch(/^Second Floor/);
    expect(names.indexOf('Ground Floor :')).toBe(names.length - 2);
    expect(names.at(-1)).toMatch(/^Basement/);
  });

  it('#TASK-18 network check: warnings until the DB reaches the transformer; standby view', async () => {
    const project = buildingProject();
    project.model.risers = setRiser([], 'riser-1', { lengthM: 26, fedFromId: 'tx' });
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(project));
    const check = await screen.findByRole('region', { name: 'Network check' });
    const warnings = within(check).getByRole('list', { name: 'Network warnings' });
    expect(warnings).toHaveTextContent(
      /W1802\s*Ground Floor has boards but no tap-off from a riser/,
    );
    // Where the chain breaks, short; the full text and the fix on hover; a click shows it.
    const issue = within(warnings).getByRole('button', {
      name: 'W1801 DB-db-1: DB-db-1 has no incoming feeder. In Floor Setup, draw a feeder to DB-db-1 from a panel above it, or select it in this diagram and choose its riser tap-off in the Building Summary.',
    });
    expect(issue).toHaveTextContent('W1801DB-db-1no incoming feeder');
    await userEvent.click(issue);
    expect(screen.getByRole('button', { name: 'DB-db-1 board' })).toHaveClass('selected');
    await userEvent.selectOptions(screen.getByLabelText('Riser tap-off of DB-db-1'), 'Riser 1');
    expect(within(check).getByText(/^Every component has a path to a source;/)).toBeVisible();
    await userEvent.click(within(check).getByRole('radio', { name: 'Standby' }));
    expect(within(check).getByText(/On generator supply: 0 of 1 components/)).toBeVisible();
  });

  it('Building tab view filters: per floor, and Hide / Hide Reverse / Show on hover (15 Nov 2026)', async () => {
    const project = buildingProject();
    const tx = project.model.elements.find((e) => e.id === 'tx')!;
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    project.model.cables.push(testCable(tx, db));
    const floors = new Set([tx.floorId, db.floorId]);
    expect(floors.size).toBe(1); // both on one floor
    const floor = project.building.floors.find((f) => f.id === tx.floorId)!.name;
    // A board on another floor: Hide Reverse leaves it alone.
    const other = project.building.floors.find((f) => f.id !== tx.floorId)!;
    project.model.elements.push({ ...testElement('mdb', 'mdb-up', other.id), tag: 'MDB-UP' });
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(project));
    const board = async (tag: string) => screen.findByRole('button', { name: `${tag} board` });
    const grey = async (tag: string) => (await board(tag)).hasAttribute('data-greyed');
    const filter = (now: string) =>
      userEvent.click(screen.getByRole('button', { name: `Filter ${floor}: ${now}` }));
    expect(await grey('TX-1')).toBe(false);

    // Power required: no incoming connection - the transformer stays, the fed DB is greyed.
    await filter('All components');
    let menu = screen.getByRole('menu', { name: `Filter ${floor}` });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((b) => b.textContent),
    ).toEqual(['Show All Components', 'Show Power Required']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Show Power Required' }));
    expect(await grey('TX-1')).toBe(false);
    expect(await grey('DB-db-1')).toBe(true);
    expect(screen.getByText(/Some components are greyed/)).toBeVisible();

    // Then the second choice is Disconnected: both are connected, so both greyed.
    await filter('Power required');
    menu = screen.getByRole('menu', { name: `Filter ${floor}` });
    await userEvent.click(
      within(menu).getByRole('menuitem', { name: 'Show Disconnected Components' }),
    );
    expect(await grey('TX-1')).toBe(true);

    // Hover a greyed component: Show brings it back.
    fireEvent.mouseEnter(await board('TX-1'));
    let view = screen.getByRole('menu', { name: 'View TX-1' });
    await userEvent.click(within(view).getByRole('menuitem', { name: 'Show' }));
    expect(await grey('TX-1')).toBe(false);
    expect(await grey('DB-db-1')).toBe(true);

    // Hide Reverse: only the DB stays.
    fireEvent.mouseEnter(await board('DB-db-1'));
    view = screen.getByRole('menu', { name: 'View DB-db-1' });
    expect(
      within(view)
        .getAllByRole('menuitem')
        .map((b) => b.textContent),
    ).toEqual(['Show', 'Hide Reverse']);
    await userEvent.click(within(view).getByRole('menuitem', { name: 'Hide Reverse' }));
    expect(await grey('DB-db-1')).toBe(false);
    expect(await grey('TX-1')).toBe(true);
    expect(await grey('MDB-UP')).toBe(false); // its own floor only

    // It becomes Show Reverse: every other component on the floor comes back.
    fireEvent.mouseEnter(await board('DB-db-1'));
    view = screen.getByRole('menu', { name: 'View DB-db-1' });
    expect(
      within(view)
        .getAllByRole('menuitem')
        .map((b) => b.textContent),
    ).toEqual(['Hide', 'Show Reverse']);
    await userEvent.click(within(view).getByRole('menuitem', { name: 'Show Reverse' }));
    expect(await grey('TX-1')).toBe(false);
    expect(await grey('DB-db-1')).toBe(false);
    fireEvent.mouseEnter(await board('DB-db-1'));
    expect(
      within(screen.getByRole('menu', { name: 'View DB-db-1' })).getByRole('menuitem', {
        name: 'Hide Reverse',
      }),
    ).toBeInTheDocument();

    // Hide, then Show all clears everything.
    fireEvent.mouseEnter(await board('DB-db-1'));
    await userEvent.click(
      within(screen.getByRole('menu', { name: 'View DB-db-1' })).getByRole('menuitem', {
        name: 'Hide',
      }),
    );
    expect(await grey('DB-db-1')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(await grey('DB-db-1')).toBe(false);
    expect(await grey('TX-1')).toBe(false);
    expect(screen.queryByText(/Some components are greyed/)).toBeNull();
  });

  it('Building tab: items after the Feeder are not in the library and greyed with no actions (18 Nov 2026)', async () => {
    const project = buildingProject();
    const gf = project.model.elements.find((e) => e.id === 'tx')!.floorId;
    project.model.elements.push({ ...testElement('isolator-tp', 'iso', gf), tag: 'ISO-1' });
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(project));
    const iso = await screen.findByRole('button', { name: 'ISO-1 board' });
    expect(iso).toHaveAttribute('aria-disabled', 'true');
    expect(iso).toHaveClass('fixed-grey');
    // No hover menu, no selection.
    fireEvent.mouseEnter(iso);
    expect(screen.queryByRole('menu', { name: 'View ISO-1' })).toBeNull();
    await userEvent.click(iso);
    expect(screen.queryByRole('region', { name: 'Selected in the Building tab' })).toBeNull();
    // Not counted as hidden by a filter: no Show all bar.
    expect(screen.queryByText(/Some components are greyed/)).toBeNull();
    // The library keeps the items up to the Feeder only.
    const library = screen.getByLabelText('Component Library');
    expect(within(library).queryByRole('button', { name: /^Isolator 3P/ })).toBeNull();
    expect(within(library).getByRole('button', { name: /Feeder/ })).toBeInTheDocument();
    // A board is selected and shows its properties below Save / Cancel.
    await userEvent.click(screen.getByRole('button', { name: 'DB-db-1 board' }));
    const panel = screen.getByRole('region', { name: 'Selected in the Building tab' });
    expect(within(panel).getByRole('region', { name: 'Engineering Property' })).toBeInTheDocument();
    expect(within(panel).getByRole('region', { name: 'Cable Size result' })).toBeInTheDocument();
    // A click on empty space closes it (18 Nov 2026).
    await userEvent.click(screen.getByLabelText('Building view'));
    expect(screen.queryByRole('region', { name: 'Selected in the Building tab' })).toBeNull();
  });

  it('#TASK-18 a riser fed from an MDB with no feeder: one warning naming the MDB, source marked', async () => {
    const project = buildingProject();
    const gf = project.building.floors.find((f) => f.code === 'GF')!.id;
    project.model.elements.push({ ...testElement('mdb', 'mdb', gf), tag: 'MDB-GF-01' });
    project.model.risers = setRiser([], 'riser-1', { lengthM: 26, fedFromId: 'mdb' });
    project.model.risers = setRiser(project.model.risers, 'riser-2', {
      lengthM: 10,
      fedFromId: 'tx',
    });
    project.model.risers = setBoardRiser(project.model.risers, 'db-1', 'riser-1');
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(project));
    const check = await screen.findByRole('region', { name: 'Network check' });
    const warnings = within(check).getByRole('list', { name: 'Network warnings' });
    expect(
      within(warnings).getByRole('button', {
        name: 'W1801 MDB-GF-01: MDB-GF-01 has no incoming feeder - 1 component below it has no supply: DB-db-1. In Floor Setup, draw a feeder to MDB-GF-01 from the transformer (or from the generator through an ATS).',
      }),
    ).toHaveTextContent('W1801MDB-GF-01no incoming feeder - 1 below without supply');
    // A source box per riser source, labelled with its own tag; the MDB is marked "no supply".
    const diagram = screen.getByRole('img', { name: 'Riser diagram' });
    expect(within(diagram).getByLabelText('Source TX-1')).toBeInTheDocument();
    expect(within(diagram).getByLabelText('Source MDB-GF-01')).toHaveTextContent('no supply');
  });

  it('#TASK-27 Cost "-" lists why: no load and no busbar manufacturer', async () => {
    const project = buildingProject();
    project.model.risers = setRiser([], 'riser-1', { lengthM: 26, fedFromId: 'tx' });
    project.model.risers = setBoardRiser(project.model.risers, 'db-1', 'riser-1');
    project.calculation.busbarMaker = null;
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(project));
    await userEvent.click(await screen.findByRole('button', { name: 'Cable Size Calculator' }));
    const why = await screen.findByLabelText('Why there is no cost');
    expect(screen.getByText(/^Cost :/).closest('p')).toHaveTextContent('Cost : - AED');
    expect(why).toHaveTextContent(
      'No load reaches Riser 1: enter the loads of the DBs fed from DB-db-1 in Floor Setup.',
    );
    expect(why).toHaveTextContent(
      'No busbar manufacturer chosen: choose it on Import File (Busbar Manufacturer).',
    );
    // The run's notice says what it found, not only that it ran.
    expect(
      screen.getByText(
        /^Cable Size ran on the whole project: .*waiting for load - select an item to see why/,
      ),
    ).toBeVisible();
  });

  it('needs no busbar riser: a feeder from the transformer enables Cable Size; the cost is its breaker rating x 2.2 AED (A-22)', async () => {
    const project = buildingProject();
    const tx = project.model.elements.find((e) => e.id === 'tx')!;
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 5, kwL2: 5, kwL3: 5 }] });
    project.model.cables = [{ ...testCable(tx, db), floorId: tx.floorId }];
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(project));
    const summary = await screen.findByRole('complementary', { name: 'Building Summary' });
    // Feeders between floors: the Busbar Riser Design is not shown (22 Nov 2026).
    expect(within(summary).getByRole('radio', { name: 'Feeder' })).toBeChecked();
    expect(within(summary).queryByRole('heading', { name: 'Busbar Riser Design' })).toBeNull();
    const calc = within(summary).getByRole('button', { name: 'Cable Size Calculator' });
    expect(calc).toBeEnabled();
    expect(screen.queryByText(/no tap-off from a riser/)).not.toBeInTheDocument();
    await userEvent.click(calc);
    // No riser: the cost is the feeder's breaker rating x 2.2 AED (8 Nov 2026).
    const breakdown = await within(summary).findByLabelText('Cost breakdown');
    expect(breakdown).toHaveTextContent('Busbar risers: 0 AED (0)');
    const feeders = Number(breakdown.textContent!.match(/Feeders: ([\d.]+) AED \(1\)/)![1]);
    expect(feeders).toBeGreaterThan(0);
    expect(summary).toHaveTextContent(`Cost : ${feeders} AED`);
  });

  it('#TASK-27 says why the Cable Size Calculator is not available yet', async () => {
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(buildingProject()));
    const button = await screen.findByRole('button', { name: 'Cable Size Calculator' });
    expect(button).toBeDisabled();
    expect(screen.getByText(/^Connect the transformer: draw a feeder from it/)).toBeVisible();
  });

  it('#TASK-10 an engineer flags a connected floor done; it locks until the Lead reopens it (A-08)', async () => {
    const project = buildingProject();
    project.model.risers = setRiser([], 'riser-1', { lengthM: 26, fedFromId: 'tx' });
    const api = fakeApi(project);
    renderAt('/projects/p-1/floor', new FakeAuth(ELEC), api);
    await userEvent.click(await screenTool('Status'));
    let dialog = screen.getByRole('dialog', { name: 'Ground Floor status' });
    const flag = within(dialog).getByRole('button', { name: 'Flag Electrical done' });
    expect(flag).toBeDisabled(); // DB-db-1 has no source yet (W1801)
    expect(dialog).toHaveTextContent('DB-db-1 has no path to a transformer or generator. (W1801)');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));

    await userEvent.click(tool('Building'));
    await userEvent.click(await screen.findByRole('button', { name: 'DB-db-1 board' }));
    await userEvent.selectOptions(screen.getByLabelText('Riser tap-off of DB-db-1'), 'Riser 1');
    await userEvent.click(tool('Building'));
    await userEvent.click(await screenTool('Status'));
    dialog = screen.getByRole('dialog', { name: 'Ground Floor status' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Flag Electrical done' }));
    await waitFor(async () =>
      expect((await api.getProject('p-1')).project.model.floorFlags).toMatchObject([
        { discipline: 'electrical', by: ELEC.id },
      ]),
    );
    expect(within(dialog).queryByRole('button', { name: /Reopen/ })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.getByText(/flagged done for electrical and locked \(E1003\)/)).toBeVisible();

    cleanup();
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), api);
    await userEvent.click(await screenTool('Status'));
    dialog = screen.getByRole('dialog', { name: 'Ground Floor status' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reopen Electrical' }));
    expect(
      within(dialog).getByRole('button', { name: 'Flag Electrical done' }),
    ).toBeInTheDocument();
  });

  it('#TASK-26 the right-panel Cable Size runs the engine and keeps real results (WBS 1.7.1)', async () => {
    const project = buildingProject();
    const tx = project.model.elements.find((e) => e.id === 'tx')!;
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(tx, { kva: 1000, ukPct: 6, urPct: 1 });
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 20, kwL2: 20, kwL3: 20 }] });
    const cable = testCable(tx, db);
    project.model.cables.push(cable);
    project.model.risers = setRiser([], 'riser-1', { lengthM: 26, fedFromId: 'tx' });
    const api = fakeApi(project);
    renderAt('/projects/p-1/floor', new FakeAuth(LEAD), api);
    const button = await screen.findByRole('button', { name: /^Cable Size( |$)/ });
    await userEvent.click(button);
    expect(await screen.findByText(/^Cable Size ran on /)).toBeVisible();
    await userEvent.click(tool('Save'));
    await waitFor(async () => {
      const saved = (await api.getProject('p-1')).project.model.results;
      const r = saved.find((x) => x.elementId === cable.id);
      // 60 kW balanced at pf 0.85: Ib = 101.9 A, In 125 A.
      expect(r).toMatchObject({ engineVersion: '0.1.0', device: { ratingA: 125 } });
      expect(r!.values.ibA).toBeCloseTo(60_000 / (Math.sqrt(3) * 400 * 0.85), 6);
      expect(saved.find((x) => x.elementId === 'db-1')?.device?.ratingA).toBe(125);
    });
  });

  it('Demand Factors reopens the 12 load-type factors; a change needs a new Cable Size run (A-14)', async () => {
    const project = buildingProject();
    project.model.risers = setRiser([], 'riser-1', { lengthM: 26, fedFromId: 'tx' });
    renderAt('/projects/p-1/floor?tab=building', new FakeAuth(LEAD), fakeApi(project));
    const summary = await screen.findByRole('complementary', { name: 'Building Summary' });
    await userEvent.click(within(summary).getByRole('button', { name: 'Cable Size Calculator' }));
    await userEvent.click(await within(summary).findByRole('button', { name: 'Demand Factors' }));
    const dialog = screen.getByRole('dialog', { name: 'Demand Factors' });
    expect(within(dialog).getAllByPlaceholderText('TBC')).toHaveLength(12);
    await userEvent.type(within(dialog).getByLabelText('Lighting demand factor'), '1.5');
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.clear(within(dialog).getByLabelText('Lighting demand factor'));
    await userEvent.type(within(dialog).getByLabelText('Lighting demand factor'), '0.8');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(summary).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(
      within(summary).queryByRole('button', { name: 'Demand Factors' }),
    ).not.toBeInTheDocument();
  });
});

describe('#TASK-30 / #TASK-31 Schematic and Output (Figma 4, 5)', () => {
  it('#TASK-30 Schematic draws the single-line diagram of the model transformers', async () => {
    const project = buildingProject();
    project.meta.reachedPage = 'simulation-report';
    project.model.risers = [{ id: 'r1', lengthM: 20, widthM: 1, fedFromId: 'tx', feeds: ['db-1'] }];
    renderAt('/projects/p-1/schematic', new FakeAuth(LEAD), fakeApi(project));
    expect(await screen.findByRole('checkbox', { name: 'TX-1' })).toBeChecked();
    const sld = screen.getByRole('img', { name: 'Single-line diagram from TX-1' });
    expect(within(sld).getByText('DB-db-1')).toBeInTheDocument();
    expect(within(sld).getByText('Riser 1 tap-off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'TX-1' }));
    expect(screen.getByText('Select a transformer on the left.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
  });

  it('#TASK-31 Output previews schedules by level and asks the sheet inputs before download', async () => {
    const project = buildingProject();
    project.meta.reachedPage = 'simulation-report';
    // A 3-Ph meter on the plan measuring DB-db-1 (10 Nov 2026): counted on its incomer row.
    project.model.elements.push({
      ...testElement('meter', 'm1'),
      tag: 'MTR-1',
      meterType: '3-Ph',
      meteredId: 'db-1',
    } as Element);
    renderAt('/projects/p-1/output', new FakeAuth(LEAD), fakeApi(project));
    const floorLevel = await screen.findByRole('checkbox', { name: 'DB Schedules (Floor Level)' });
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Sub-Main & MCC Schedules (Second Level)' }),
    );
    expect(screen.getByText('No boards of the ticked levels in this project yet.')).toBeVisible();
    await userEvent.click(floorLevel);
    const sheet = screen.getByRole('table', { name: 'Schedule DB-db-1' });
    // The column-name row is the frozen head (15 Nov 2026).
    expect(within(sheet).getByText('CIRCUIT / FEEDER').closest('tr')).toHaveClass('sheet-head');
    expect(sheet).toHaveTextContent('INCOMER');
    expect(within(sheet).getByText('LV/HV')).toBeInTheDocument();
    expect(within(sheet).getAllByTitle(/0 x 1-Ph, 1 x 3-Ph, 0 x LV\/HV/)).toHaveLength(3);
    const download = screen.getByRole('button', { name: 'Download' });
    expect(download).toBeDisabled();
    // Meters are not typed in the preview: plan meters only, and the briefing's type-of-meter
    // reference line (user decision 27 Nov 2026).
    expect(within(sheet).queryByRole('textbox', { name: /meters$/ })).not.toBeInTheDocument();
    expect(
      within(sheet).queryByRole('combobox', { name: /type of meter/ }),
    ).not.toBeInTheDocument();
    expect(sheet).toHaveTextContent('Type of Meter (Rating of Incomer): (1) Upto 60A (1 Phase)');
    await userEvent.type(screen.getByLabelText('Planned completion date'), '2027-06-30');
    expect(download).toBeDisabled(); // the logo is still missing
    await userEvent.upload(screen.getByLabelText('Logo'), PNG_LOGO);
    await waitFor(() => expect(download).toBeEnabled());
    expect(within(sheet).getByRole('img', { name: /logo/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Generator Load Analysis' }));
    expect(screen.getByText(/^No generator in this project yet/)).toBeVisible();
  });
});

describe('#TASK-28 Generator Load Analysis (OI-11, briefing page 8)', () => {
  /** TX and GEN 100 kVA into an ATS that feeds DB-db-1 (60 kW). */
  function genProject() {
    const project = buildingProject();
    project.meta.reachedPage = 'simulation-report';
    const tx = project.model.elements.find((e) => e.id === 'tx')!;
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(tx, { kva: 1000 });
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 20, kwL2: 20, kwL3: 20 }] });
    const gen = { ...testElement('generator', 'gen'), tag: 'GEN-1', kvaOverride: 100 } as Element;
    const ats = { ...testElement('ats', 'ats'), tag: 'ATS-1' } as Element;
    project.model.elements.push(gen, ats);
    project.model.cables.push(
      testCable(tx, ats, 'normal'),
      testCable(gen, ats, 'standby'),
      testCable(ats, db),
    );
    return project;
  }

  it('edits the factors per load, sizes the generator and downloads the sheet', async () => {
    let saved: Blob | null = null;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      saved = b as Blob;
      return 'blob:x';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const api = fakeApi(genProject());
    renderAt('/projects/p-1/output', new FakeAuth(LEAD), api);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Generator Load Analysis' }));
    const sheet = screen.getByLabelText('Generator load analysis GEN-1');
    expect(sheet).toHaveTextContent('1 load still at the starting factors');
    // A normal load: 1.0 for normal and power failure, 0 in fire mode (10.14).
    expect(within(sheet).getByRole('row', { name: /DB-db-1/ })).toHaveTextContent(
      'ATS-1DB-db-1Normal20.00020.00020.00060.000',
    );
    expect(within(sheet).getByLabelText('Case-2 factor DB-db-1')).toHaveValue('0');
    const fire = within(sheet).getByLabelText('Case-2 factor DB-db-1');
    await userEvent.clear(fire);
    await userEvent.type(fire, '0.5{Enter}');
    expect(sheet).not.toHaveTextContent('still at 1.0');
    // Case 1 stays 60 kW (higher than fire 30 kW): + 10 % = 66 kW, / 0.8 = 83 kVA; 100 kVA chosen.
    const rating = within(sheet).getByRole('table', { name: 'Generator rating GEN-1' });
    expect(rating).toHaveTextContent('LOAD ON GENERATOR60 kW');
    expect(rating).toHaveTextContent('GENERATOR RATING REQUIRED (kVA)83 kVA');
    expect(rating).toHaveTextContent('GENERATOR RATING SELECTED (kVA)100 kVA');
    await userEvent.click(tool('Save'));
    await waitFor(async () =>
      expect((await api.getProject('p-1')).project.model.generatorFactors).toEqual([
        { elementId: 'db-1', normal: 1, powerFailure: 1, fire: 0.5, remarks: '' },
      ]),
    );

    const download = screen.getByRole('button', { name: 'Download' });
    expect(download).toBeDisabled(); // the title block is asked first
    for (const [label, value] of [
      ['Originator', 'SA'],
      ['Checker', 'CK'],
      ['Reviewer', 'MD'],
      ['Calc Ref', 'MLD-01'],
    ]) {
      await userEvent.type(screen.getByLabelText(`Generator analysis ${label}`), value!);
    }
    await userEvent.type(screen.getByLabelText('Generator analysis Date'), '2026-11-06');
    await waitFor(() => expect(download).toBeEnabled());
    await userEvent.click(download);
    expect(
      await screen.findByText(
        /_GeneratorLoadAnalysis_v1\.xlsx \(1 generator\)\.$/,
        {},
        { timeout: 10_000 },
      ),
    ).toBeVisible();
    expect(api.nextExportVersion).toHaveBeenCalledWith('p-1', 'generator-analysis');
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await saved!.arrayBuffer());
    const ws = wb.getWorksheet('GEN-1')!;
    expect(ws.getCell('A1').value).toBe('LOAD ANALYSIS - GENERATORS - GEN-1');
    expect(String(ws.getCell('A3').value)).toBe(
      'ORIGINATOR : SA   CHECKER : CK   REVIEWER : MD   DATE : 2026-11-06',
    );
    expect(String(ws.getCell('A2').value)).toMatch(/CALC REF : MLD-01$/);
    expect([ws.getCell('A5').value, ws.getCell('B5').value]).toEqual(['GEN-1', 'ATS-1']);
    expect(['B6', 'C6', 'G6', 'M6'].map((c) => ws.getCell(c).value)).toEqual([
      'DB-db-1',
      'Normal',
      60,
      30,
    ]);
    create.mockRestore();
    click.mockRestore();
  });

  it('is read-only for someone without the electrical layer', async () => {
    const checker: UserSummary = { ...ELEC, id: 'u-check', role: 'CHECKER' };
    renderAt('/projects/p-1/output', new FakeAuth(checker), fakeApi(genProject()));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Generator Load Analysis' }));
    expect(screen.getByLabelText('Case-1 factor DB-db-1')).toBeDisabled();
  });
});

describe('#TASK-31 schedule download (WBS 1.7.2)', () => {
  /** ExcelJS / jsPDF load on demand: the first import is slow on a busy test machine. */
  const SLOW = { timeout: 10_000 };
  /** TX 1000 kVA > DB-db-1 (60 kW) by a feeder; a riser from TX so Cable Size is enabled. */
  function fedProject() {
    const project = buildingProject();
    project.meta.reachedPage = 'simulation-report';
    const tx = project.model.elements.find((e) => e.id === 'tx')!;
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(tx, { kva: 1000, ukPct: 6, urPct: 1 });
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 20, kwL2: 20, kwL3: 20 }] });
    const cable = testCable(tx, db);
    cable.construction = { ...cable.construction, groupedCircuits: 1 };
    project.model.cables.push(cable);
    project.model.risers = setRiser([], 'riser-1', { lengthM: 26, fedFromId: 'tx' });
    return project;
  }

  async function fillAndDownload(project: Project, format: 'xlsx' | 'pdf' = 'xlsx') {
    const api = fakeApi(project);
    renderAt('/projects/p-1/output', new FakeAuth(LEAD), api);
    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'DB Schedules (Floor Level)' }),
    );
    await userEvent.selectOptions(screen.getByLabelText('Format'), format);
    await userEvent.type(screen.getByLabelText('Planned completion date'), '2027-06-30');
    await userEvent.upload(screen.getByLabelText('Logo'), PNG_LOGO);
    const download = screen.getByRole('button', { name: 'Download' });
    await waitFor(() => expect(download).toBeEnabled());
    await userEvent.click(download);
    return api;
  }

  it('runs Cable Size, then saves <project>_Schedules_v1.xlsx with a sheet per board', async () => {
    let saved: Blob | null = null;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      saved = b as Blob;
      return 'blob:x';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const project = fedProject();
    project.model.elements.push({
      ...testElement('meter', 'm1'),
      tag: 'MTR-1',
      meterType: '3-Ph',
      meteredId: 'db-1',
    } as Element);
    const api = await fillAndDownload(project);
    expect(
      await screen.findByText(/^Downloaded .*_Schedules_v1\.xlsx \(1 schedule\)\.$/, {}, SLOW),
    ).toBeVisible();
    expect(api.nextExportVersion).toHaveBeenCalledWith('p-1', 'schedules');
    expect(click).toHaveBeenCalled();
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await saved!.arrayBuffer());
    const ws = wb.getWorksheet('DB-db-1')!;
    expect(String(ws.getCell('A1').value)).toMatch(/PLANNED COMPLETION DATE : 2027-06-30/);
    expect(ws.getCell('A6').value).toBe('INCOMER');
    // 60 kW at pf 0.85: Ib 101.9 A -> 125 A breaker; loads 20 / 20 / 20 kW.
    expect(ws.getCell('D6').value).toBe(125);
    expect([ws.getCell('K6').value, ws.getCell('N6').value]).toEqual([20, 60]);
    // Meters from the plan: 1-PH / 3-PH / LV/HV (10 Nov 2026).
    expect(['P6', 'Q6', 'R6'].map((c) => ws.getCell(c).value)).toEqual([0, 1, 0]);
    expect(ws.getCell('R5').value).toBe('LV/HV');
    // Title block and column heads frozen (15 Nov 2026).
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 5 });
    expect(ws.getImages()).toHaveLength(1); // the logo
    create.mockRestore();
    click.mockRestore();
  });

  it('saves <project>_Schedules_v1.pdf, numbered apart from the Excel files', async () => {
    let saved: Blob | null = null;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      saved = b as Blob;
      return 'blob:x';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const api = await fillAndDownload(fedProject(), 'pdf');
    expect(
      await screen.findByText(/^Downloaded .*_Schedules_v1\.pdf \(1 schedule\)\.$/, {}, SLOW),
    ).toBeVisible();
    expect(api.nextExportVersion).toHaveBeenCalledWith('p-1', 'schedules-pdf');
    expect(saved!.type).toBe('application/pdf');
    const pdf = new TextDecoder('latin1').decode(await saved!.arrayBuffer());
    expect(pdf.startsWith('%PDF-')).toBe(true);
    for (const t of [
      'INCOMER',
      'OUTGOING WAYS:',
      'DB-db-1',
      '125',
      'PLANNED COMPLETION DATE : 2027-06-30',
    ]) {
      expect(pdf).toContain(t);
    }
    expect(pdf).toMatch(/\/Subtype \/Image/); // the logo
    create.mockRestore();
    click.mockRestore();
  });

  it('is blocked (E3101) while a result is blocked', async () => {
    const project = fedProject();
    // A single-phase load on 4-core cable: no CableSizer rating, the feeder is blocked (E2101).
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 10, kwL2: 0, kwL3: 0 }] });
    const api = await fillAndDownload(project);
    expect(await screen.findByText(/^E3101 Export blocked - /)).toBeVisible();
    expect(api.nextExportVersion).not.toHaveBeenCalled();
  });
});

describe('#TASK-31 calculation sheet (WBS 1.7.3)', () => {
  const SLOW = { timeout: 10_000 };

  function fedProject() {
    const project = buildingProject();
    project.meta.reachedPage = 'simulation-report';
    const tx = project.model.elements.find((e) => e.id === 'tx')!;
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(tx, { kva: 1000, ukPct: 6, urPct: 1 });
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 20, kwL2: 20, kwL3: 20 }] });
    const cable = testCable(tx, db);
    cable.construction = { ...cable.construction, groupedCircuits: 1 };
    project.model.cables.push({ ...cable, tag: 'F0-1' });
    project.model.risers = setRiser([], 'riser-1', { lengthM: 26, fedFromId: 'tx' });
    return project;
  }

  /** Ticks only the Calculation Sheet (no schedule inputs needed) and downloads it. */
  async function download(project: Project, format: 'xlsx' | 'pdf') {
    let saved: Blob | null = null;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      saved = b as Blob;
      return 'blob:x';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const api = fakeApi(project);
    renderAt('/projects/p-1/output', new FakeAuth(LEAD), api);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Calculation Sheet' }));
    expect(screen.getByLabelText('Calculation sheet')).toHaveTextContent('F0-1');
    await userEvent.selectOptions(screen.getByLabelText('Format'), format);
    const button = screen.getByRole('button', { name: 'Download' });
    expect(button).toBeEnabled(); // no logo, date or meters asked for this sheet
    await userEvent.click(button);
    // The cable, and Riser 1 (in the data: fed from the transformer, no tap-offs yet).
    const name = new RegExp(`^Downloaded .*_CalculationSheet_v1\\.${format} \\(2 rows\\)\\.$`);
    expect(await screen.findByText(name, {}, SLOW)).toBeVisible();
    expect(api.nextExportVersion).toHaveBeenCalledWith(
      'p-1',
      format === 'xlsx' ? 'calc-sheet' : 'calc-sheet-pdf',
    );
    vi.restoreAllMocks();
    return saved! as Blob;
  }

  it('runs Cable Size, then saves one Excel row per cable with inputs, results and checks', async () => {
    const blob = await download(fedProject(), 'xlsx');
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());
    const ws = wb.getWorksheet('Calculation Sheet')!;
    expect(String(ws.getCell('A1').value)).toMatch(/^CALCULATION SHEET - PROJECT : /);
    const head = (ws.getRow(5).values as unknown[]).slice(1);
    const at = (label: string) => head.indexOf(label) + 1;
    const row = ws.getRow(7);
    expect([row.getCell(1).value, row.getCell(3).value, row.getCell(4).value]).toEqual([
      'F0-1',
      'TX-1',
      'DB-db-1',
    ]);
    expect([ws.getCell('A8').value, ws.getCell('B8').value]).toEqual(['Riser 1', 'Riser']);
    // 60 kW at pf 0.85: Ib 101.9 A, 125 A breaker; C1 and C2 pass.
    expect(row.getCell(at('Load current Ib')).value).toBeCloseTo(101.88, 1);
    expect(row.getCell(at('Rating In')).value).toBe(125);
    expect([row.getCell(at('C1')).value, row.getCell(at('C2')).value]).toEqual(['Pass', 'Pass']);
    expect(row.getCell(at('Status')).value).not.toBe('Out of date');
  });

  it('saves the PDF and is not blocked by a blocked feeder (the sheet records it)', async () => {
    const project = fedProject();
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 10, kwL2: 0, kwL3: 0 }] });
    const blob = await download(project, 'pdf');
    const pdf = new TextDecoder('latin1').decode(await blob.arrayBuffer());
    expect(pdf.startsWith('%PDF-')).toBe(true);
    for (const t of ['CALCULATION SHEET', 'F0-1', 'Blocked', 'E2101']) expect(pdf).toContain(t);
  });
});

/** A 1 x 1 PNG: the logo (Excel takes PNG / JPEG). */
const PNG_LOGO = new File(
  [
    Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      ),
      (c) => c.charCodeAt(0),
    ),
  ],
  'logo.png',
  { type: 'image/png' },
);

/** modelledProject() with a transformer on the Ground Floor (Building tab). */
function buildingProject(): Project {
  const p = modelledProject();
  const gf = p.building.floors.find((f) => f.code === 'GF')!;
  const item = libraryItem('transformer');
  if (!item || !isPlaceable(item)) throw new Error('transformer');
  const tx = placeElement(item, {
    id: 'tx',
    floorId: gf.id,
    floorCode: 'GF',
    position: { x: 2, y: 2 },
    taken: [],
  });
  p.model.elements.push({ ...tx, tag: 'TX-1' });
  return p;
}

async function screenTool(name: string) {
  await screen.findByRole('toolbar', { name: 'Tools' });
  return tool(name);
}

describe('#TASK-33 Output > Revit Exchange (JSON), one file per ticked floor (25 Nov 2026)', () => {
  it('runs Cable Size, then saves a JSON file for each ticked floor with placements and properties', async () => {
    const blobs: Blob[] = [];
    const names: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blobs.push(b as Blob);
      return 'blob:x';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const project = buildingProject();
    project.meta.reachedPage = 'simulation-report';
    const tx = project.model.elements.find((e) => e.id === 'tx')!;
    const db = project.model.elements.find((e) => e.id === 'db-1')!;
    Object.assign(tx, { kva: 1000, ukPct: 6, urPct: 1 });
    Object.assign(db, { loads: [{ method: 'kw', loadType: '2', kwL1: 20, kwL2: 20, kwL3: 20 }] });
    const cable = testCable(tx, db);
    cable.construction = { ...cable.construction, groupedCircuits: 1 };
    project.model.cables.push({ ...cable, tag: 'F0-1' });
    const floors = project.building.floors;
    const gf = floors.find((f) => f.id === tx.floorId)!;
    const other = floors.find((f) => f.id !== gf.id)!;
    const api = fakeApi(project);
    renderAt('/projects/p-1/output', new FakeAuth(LEAD), api);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Revit Exchange (JSON)' }));
    const picker = screen.getByRole('region', { name: 'Revit exchange floors' });
    // Every floor is listed and ticked to start with.
    expect(within(picker).getAllByRole('checkbox')).toHaveLength(floors.length);
    expect(picker).toHaveTextContent(`${floors.length} of ${floors.length} floors ticked`);
    await userEvent.click(within(picker).getByRole('button', { name: 'Untick all' }));
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    await userEvent.click(within(picker).getByLabelText(`Revit exchange: ${gf.name}`));
    await userEvent.click(within(picker).getByLabelText(`Revit exchange: ${other.name}`));
    await userEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(
      await screen.findByText(
        /^Downloaded 2 Revit exchange files \(.*, v1\)\.$/,
        {},
        { timeout: 10_000 },
      ),
    ).toBeVisible();
    expect(api.nextExportVersion).toHaveBeenCalledWith('p-1', 'revit-exchange');
    // Only the ticked floors, one file each, in building order.
    expect(names).toHaveLength(2);
    const ground = names.findIndex((n) => n.endsWith(`_${gf.code}_RevitExchange_v1.json`));
    expect(ground).toBeGreaterThanOrEqual(0);
    const x = JSON.parse(await blobs[ground]!.text());
    expect(x.format).toBe('neuromep-revit-exchange');
    expect(x.floors.map((f: { code: string }) => f.code)).toEqual([gf.code]);
    const dbOut = x.components.find((c: { tag: string }) => c.tag === 'DB-db-1');
    // The placement, every engineering property, the load and the result of this Cable Size run.
    expect(dbOut.placement.model).toEqual(db.position);
    expect(dbOut.properties.loads).toHaveLength(1);
    expect(dbOut.load.totalConnectedKw).toBe(60);
    expect(dbOut.result.device.ratingA).toBeGreaterThan(0);
    expect(x.feeders.map((f: { tag: string }) => f.tag)).toEqual(['F0-1']);
    vi.restoreAllMocks();
  });
});
