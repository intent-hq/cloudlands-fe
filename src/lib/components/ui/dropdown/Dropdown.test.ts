// @ui-invariant
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import axe from 'axe-core';
import Dropdown from './Dropdown.svelte';
import DropdownSupplementHarness from '../__tests__/DropdownSupplementHarness.svelte';
import { dropdownCallerLedger } from './dropdown-caller-ledger';
import { buildUiComponentInventory } from '../../../../../scripts/ui-component-inventory';
import { warmImport } from '../../../../test/warm-import';

vi.mock('svelte-fa', async () => {
  const MockFa = (await import('../__tests__/mocks/Fa.svelte')).default;
  return { default: MockFa };
});

vi.mock('@fortawesome/free-solid-svg-icons', () => ({
  faCheck: { iconName: 'check' },
  faSearch: { iconName: 'search' },
  faChevronDown: { iconName: 'chevron-down' },
  faChevronRight: { iconName: 'chevron-right' },
}));

function setupDropdownEnv() {
  vi.clearAllMocks();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: 600,
  });
}

function cleanupDropdownEnv() {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('../__tests__/mocks/Fa.svelte'));

describe('Dropdown duplicate option handling', () => {
  beforeEach(setupDropdownEnv);
  afterEach(cleanupDropdownEnv);

  it('renders without error when flat options contain duplicate values', async () => {
    const { container } = render(Dropdown, {
      props: {
        value: 'a',
        options: [
          { value: 'a', label: 'Option A' },
          { value: 'b', label: 'Option B' },
          { value: 'a', label: 'Option A (dup)' },
        ],
        searchable: false,
        portal: false,
      },
    });

    const trigger = container.querySelector('button') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    await fireEvent.click(trigger);

    await waitFor(() => {
      const listbox = document.body.querySelector('[role="listbox"]');
      expect(listbox).toBeTruthy();
      // Should render only 2 unique options, not 3
      const optionEls = listbox!.querySelectorAll('[role="option"]');
      expect(optionEls.length).toBe(2);
    });
  });

  it('renders without error when grouped options contain duplicate values', async () => {
    const { container } = render(Dropdown, {
      props: {
        value: 'model-1',
        groups: [
          {
            key: 'provider-a',
            label: 'Provider A',
            options: [
              { value: 'model-1', label: 'Model 1' },
              { value: 'model-2', label: 'Model 2' },
              { value: 'model-1', label: 'Model 1 (dup)' },
            ],
          },
        ],
        searchable: false,
        portal: false,
      },
    });

    const trigger = container.querySelector('button') as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    await fireEvent.click(trigger);

    await waitFor(() => {
      const listbox = document.body.querySelector('[role="listbox"]');
      expect(listbox).toBeTruthy();
      const optionEls = listbox!.querySelectorAll('[role="option"]');
      expect(optionEls.length).toBe(2);
    });
  });
});

describe('Dropdown filtered rows', () => {
  beforeEach(setupDropdownEnv);
  afterEach(cleanupDropdownEnv);

  it.each([false, true])(
    'preserves surviving row identity while filtering (grouped: %s)',
    async (grouped) => {
      vi.stubGlobal('matchMedia', () => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      const options = [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
      ];
      const { container } = render(Dropdown, {
        props: {
          ...(grouped ? { groups: [{ key: 'letters', label: 'Letters', options }] } : { options }),
          portal: false,
        },
      });
      await fireEvent.click(container.querySelector('button')!);
      const beta = screen.getByRole('option', { name: 'Beta' });
      const search = screen.getByRole('searchbox', { name: 'Search options' });
      await fireEvent.input(search, { target: { value: 'Beta' } });
      await waitFor(() => expect(screen.queryByRole('option', { name: 'Alpha' })).toBeNull());
      expect(screen.getByRole('option', { name: 'Beta' })).toBe(beta);
      await fireEvent.input(search, { target: { value: '' } });
      expect(await screen.findByRole('option', { name: 'Alpha' })).toBeTruthy();
      expect(screen.getByRole('option', { name: 'Beta' })).toBe(beta);
      await fireEvent.input(search, { target: { value: 'missing' } });
      expect(await screen.findByText('No results for “missing”')).toBeTruthy();
    },
  );
});

describe('Dropdown search', () => {
  beforeEach(setupDropdownEnv);
  afterEach(cleanupDropdownEnv);

  it('preserves search keyboard selection', async () => {
    const onchange = vi.fn();
    const { container } = render(Dropdown, {
      props: {
        options: [
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
        ],
        portal: false,
        onchange,
      },
    });
    await fireEvent.click(container.querySelector('button')!);
    const search = screen.getByRole('searchbox', { name: 'Search options' });
    expect(document.activeElement).toBe(search);
    await fireEvent.input(search, { target: { value: 'Beta' } });
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Alpha' })).toBeNull());
    const beta = screen.getByRole('option', { name: 'Beta' });
    expect(search.getAttribute('aria-activedescendant')).toBe(beta.id);
    await fireEvent.keyDown(search, { key: 'Enter' });
    expect(onchange).toHaveBeenCalledWith('b', undefined);
    expect(screen.queryByRole('searchbox')).toBeNull();
  });
});

describe('Dropdown portal positioning', () => {
  beforeEach(setupDropdownEnv);
  afterEach(cleanupDropdownEnv);

  it('positions portal content above the trigger when space below is insufficient', async () => {
    const { container } = render(Dropdown, {
      props: {
        value: 'auggie',
        options: [
          { value: 'auggie', label: 'Auggie' },
          { value: 'codex', label: 'Codex' },
        ],
        searchable: false,
        portal: true,
      },
    });

    const trigger = container.querySelector('button') as HTMLButtonElement | null;
    expect(trigger).toBeTruthy();

    const triggerRect = {
      x: 24,
      y: 560,
      width: 120,
      height: 24,
      top: 560,
      right: 144,
      bottom: 584,
      left: 24,
      toJSON: () => ({}),
    } as DOMRect;

    trigger!.getBoundingClientRect = vi.fn(() => triggerRect);

    await fireEvent.click(trigger!);

    await waitFor(() => {
      const content = document.body.querySelector(
        '[data-slot="dropdown-content"]',
      ) as HTMLDivElement | null;
      expect(content).toBeTruthy();
      expect(content?.style.position).toBe('fixed');
      expect(content?.style.bottom).toBeTruthy();
      expect(content?.style.top).toBe('');
    });
  });

  it('keeps opt-in inline content inside its collision boundary and flips on resize', async () => {
    const boundary = document.createElement('div');
    boundary.dataset.dropdownBoundary = '';
    boundary.getBoundingClientRect = vi.fn(() => rect(80, 60, 440, 500));
    document.body.appendChild(boundary);

    const { container } = render(Dropdown, {
      target: boundary,
      props: {
        options: Array.from({ length: 12 }, (_, index) => ({
          value: `option-${index}`,
          label: `Option ${index}`,
        })),
        portal: false,
        collisionBoundary: '[data-dropdown-boundary]',
      },
    });
    const trigger = container.querySelector('button') as HTMLButtonElement;
    trigger.getBoundingClientRect = vi.fn(() => rect(120, 500, 120, 28));
    const root = container.querySelector<HTMLElement>('[data-slot="dropdown-root"]')!;
    root.getBoundingClientRect = vi.fn(() => rect(120, 500, 120, 28));

    await fireEvent.click(trigger);
    const content = container.querySelector<HTMLElement>('[data-slot="dropdown-content"]')!;
    expect(content.dataset.collisionAware).toBe('true');
    expect(content.dataset.side).toBe('top');
    expect(content.style.maxHeight).toBe('360px');
    expect(content.style.bottom).toBe('32px');
    expect(boundary.contains(content)).toBe(true);

    trigger.getBoundingClientRect = vi.fn(() => rect(120, 90, 120, 28));
    root.getBoundingClientRect = vi.fn(() => rect(120, 90, 120, 28));
    await fireEvent(window, new Event('resize'));
    expect(content.dataset.side).toBe('bottom');
    expect(content.style.top).toBe('32px');
    expect(content.style.maxHeight).toBe('360px');

    const search = screen.getByRole('searchbox', { name: 'Search options' });
    const listbox = screen.getByRole('listbox');
    const options = screen.getAllByRole('option');
    Object.defineProperty(listbox, 'clientHeight', { configurable: true, value: 90 });
    options.forEach((option, index) => {
      option.getBoundingClientRect = () =>
        ({ top: index * 30, bottom: index * 30 + 30, height: 30 }) as DOMRect;
    });
    expect(options.filter((option) => option.tabIndex === 0)).toEqual([options[0]]);
    await fireEvent.keyDown(search, { key: 'PageDown' });
    expect(options.filter((option) => option.tabIndex === 0)).toEqual([options[3]]);
    await fireEvent.keyDown(search, { key: 'PageUp' });
    expect(options.filter((option) => option.tabIndex === 0)).toEqual([options[0]]);
    await fireEvent.keyDown(search, { key: 'End' });
    expect(screen.getByRole('option', { name: 'Option 11' }).dataset.highlighted).toBe('true');
    await fireEvent.keyDown(search, { key: 'Home' });
    expect(screen.getByRole('option', { name: 'Option 0' }).dataset.highlighted).toBe('true');
  });
});

describe('Dropdown compatibility modes', () => {
  beforeEach(setupDropdownEnv);
  afterEach(cleanupDropdownEnv);

  it('opens programmatically with search focus without toggling an already-open menu', async () => {
    const onopenchange = vi.fn();
    const { component } = render(Dropdown, {
      props: { options: [{ value: 'a', label: 'Alpha' }], onopenchange, animate: false },
    });
    const trigger = screen.getByRole('button');
    await component.openAndFocusSearch();
    const search = screen.getByRole('searchbox');
    expect(document.activeElement).toBe(search);
    await fireEvent.input(search, { target: { value: 'Al' } });
    trigger.focus();
    await component.openAndFocusSearch();
    expect(document.activeElement).toBe(search);
    expect((search as HTMLInputElement).value).toBe('Al');
    expect(onopenchange).toHaveBeenCalledExactlyOnceWith(true);
    await fireEvent.keyDown(search, { key: 'Enter' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('does not open programmatically when disabled', async () => {
    const onopenchange = vi.fn();
    const { component } = render(Dropdown, { props: { disabled: true, onopenchange } });
    await component.openAndFocusSearch();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(onopenchange).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'keeps supplemental controls outside the listbox and lets unconsumed Escape dismiss (portal=%s)',
    async (portal) => {
      render(DropdownSupplementHarness, { props: { portal } });
      const trigger = screen.getByRole('button', { name: /Alpha/ });
      await fireEvent.click(trigger);
      const listbox = screen.getByRole('listbox');
      const options = screen.getAllByRole('option');
      expect(options).toHaveLength(2);
      expect(options.every((option) => listbox.contains(option))).toBe(true);
      for (const name of ['Configure option', 'Header action', 'Footer action']) {
        expect(listbox.contains(screen.getByRole('button', { name }))).toBe(false);
      }
      const result = await axe.run(document.body, {
        runOnly: ['aria-required-children', 'aria-required-parent', 'nested-interactive'],
      });
      expect(result.violations).toEqual([]);

      const supplemental = screen.getByRole('button', { name: 'Configure option' });
      const consumeEscape = (event: KeyboardEvent) => {
        if (event.key === 'Escape') event.stopPropagation();
      };
      supplemental.addEventListener('keydown', consumeEscape, { once: true });
      supplemental.focus();
      await fireEvent.keyDown(supplemental, { key: 'Escape' });
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      for (const key of [
        'ArrowDown',
        'ArrowUp',
        'Home',
        'End',
        'PageDown',
        'PageUp',
        'Enter',
        ' ',
      ]) {
        expect(await fireEvent.keyDown(supplemental, { key })).toBe(true);
      }
      await fireEvent.click(supplemental);
      expect(JSON.parse(screen.getByTestId('supplement-result').textContent!)).toMatchObject({
        value: 'alpha',
        changes: 0,
        actions: 1,
      });
      await fireEvent.keyDown(supplemental, { key: 'Escape' });
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);
    },
  );

  it.each(['Header action', 'Footer action', 'Search action'])(
    'does not intercept selection keys from %s',
    async (name) => {
      render(DropdownSupplementHarness);
      const trigger = screen.getByRole('button', { name: /Alpha/ });
      await fireEvent.click(trigger);
      const control = screen.getByRole('button', { name });
      control.focus();
      for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp', 'Enter']) {
        expect(await fireEvent.keyDown(control, { key })).toBe(true);
      }
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(JSON.parse(screen.getByTestId('supplement-result').textContent!)).toMatchObject({
        value: 'alpha',
        changes: 0,
      });
      await fireEvent.click(control);
      expect(
        JSON.parse(screen.getByTestId('slot-actions').textContent!)[
          name.startsWith('Header') ? 'header' : name.startsWith('Footer') ? 'footer' : 'search'
        ],
      ).toBe(1);
      await fireEvent.keyDown(control, { key: 'Escape' });
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);
    },
  );

  it.each([false, true])('keeps owned popup interactions inside (portal=%s)', async (portal) => {
    render(Dropdown, { props: { portal, options: [{ value: 'a', label: 'Alpha' }] } });
    const trigger = screen.getByRole('button');
    await fireEvent.click(trigger);
    const listbox = await screen.findByRole('listbox');
    const nestedTrigger = document.createElement('button');
    nestedTrigger.setAttribute('aria-controls', 'nested-popup');
    listbox.appendChild(nestedTrigger);
    const popup = document.createElement('div');
    popup.id = 'nested-popup';
    const option = document.createElement('button');
    popup.appendChild(option);
    document.body.appendChild(popup);

    await fireEvent.mouseDown(option);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    // Canonical Select puts aria-controls on the inner listbox, while its
    // portalled surface also owns the border and padding around that listbox.
    const surface = document.createElement('div');
    surface.setAttribute('data-slot', 'select-content');
    popup.replaceWith(surface);
    surface.appendChild(popup);
    await fireEvent.mouseDown(surface);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const unrelatedPopup = document.createElement('div');
    unrelatedPopup.setAttribute('role', 'listbox');
    unrelatedPopup.setAttribute('data-slot', 'select-content');
    document.body.appendChild(unrelatedPopup);
    await fireEvent.mouseDown(unrelatedPopup);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await fireEvent.mouseDown(document.body);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('restores trigger focus when Escape dismisses the menu', async () => {
    render(Dropdown, { props: { options: [{ value: 'a', label: 'Alpha' }] } });
    const trigger = screen.getByRole('button');
    await fireEvent.click(trigger);
    const search = screen.getByRole('searchbox');
    search.focus();
    await fireEvent.keyDown(search, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it.each(['pointer', 'keyboard'])(
    'opts into staying open after %s selection',
    async (interaction) => {
      const onchange = vi.fn();
      const onopenchange = vi.fn();
      render(Dropdown, {
        props: {
          options: [
            { value: 'a', label: 'Alpha' },
            { value: 'b', label: 'Beta' },
          ],
          closeOnSelect: false,
          onchange,
          onopenchange,
        },
      });
      const trigger = screen.getByRole('button');
      await fireEvent.click(trigger);
      const search = screen.getByRole('searchbox');
      if (interaction === 'pointer')
        await fireEvent.click(screen.getByRole('option', { name: 'Beta' }));
      else {
        await fireEvent.input(search, { target: { value: 'Beta' } });
        await fireEvent.keyDown(search, { key: 'Enter' });
      }
      expect(onchange).toHaveBeenCalledWith(
        'b',
        interaction === 'pointer' ? expect.any(MouseEvent) : undefined,
      );
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(onopenchange.mock.calls).toEqual([[true]]);
      await fireEvent.keyDown(search, { key: 'Escape' });
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);
    },
  );

  it('preserves searchable keyboard selection and open-state callbacks', async () => {
    const onchange = vi.fn();
    const onopenchange = vi.fn();
    const { container } = render(Dropdown, {
      props: {
        options: [
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta', description: 'Second option' },
        ],
        onchange,
        onopenchange,
      },
    });
    const trigger = container.querySelector('button')!;
    await fireEvent.click(trigger);
    const search = await screen.findByRole('searchbox', { name: 'Search options' });
    const listbox = screen.getByRole('listbox');
    expect(search.getAttribute('aria-controls')).toBe(listbox.id);
    expect(listbox.getAttribute('aria-labelledby')).toBe(trigger.id);
    expect(listbox.contains(search)).toBe(false);

    await fireEvent.input(search, { target: { value: 'a' } });
    await fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(search.getAttribute('aria-activedescendant')).toBe(
      screen.getByRole('option', { name: /Beta/ }).id,
    );
    await fireEvent.keyDown(search, { key: 'Enter' });
    expect(onchange).toHaveBeenCalledWith('b', undefined);
    expect(onopenchange).toHaveBeenNthCalledWith(1, true);
    expect(onopenchange).toHaveBeenNthCalledWith(2, false);
  });

  it('shares one active index between arrow navigation and pointer proximity', async () => {
    const { container } = render(Dropdown, {
      props: {
        options: [
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
        ],
        searchable: false,
        portal: false,
      },
    });
    await fireEvent.click(container.querySelector('button')!);
    const listbox = await screen.findByRole('listbox');
    const options = screen.getAllByRole('option');
    const optionContainer = listbox;
    const activeIndex = optionContainer.querySelector<HTMLElement>(
      '[data-slot="menu-list-highlight"]',
    )!;
    optionContainer.getBoundingClientRect = vi.fn(() => rect(0, 0, 200, 60));
    options[0].getBoundingClientRect = vi.fn(() => rect(0, 0, 200, 30));
    options[1].getBoundingClientRect = vi.fn(() => rect(0, 30, 200, 30));

    await fireEvent.keyDown(listbox, { key: 'ArrowDown' });
    await waitFor(() => expect(activeIndex.dataset.activeIndex).toBe('1'));
    await fireEvent.pointerMove(optionContainer, { clientX: 10, clientY: 5 });
    await waitFor(() => expect(activeIndex.dataset.activeIndex).toBe('0'));
    expect(options[0].dataset.highlighted).toBe('true');
  });

  it.each([false, true])(
    'selects the hovered option past disabled rows and submenu triggers (grouped: %s)',
    async (grouped) => {
      const onchange = vi.fn();
      const options = [
        { value: 'disabled', label: 'Disabled', disabled: true },
        { value: 'a', label: 'Alpha' },
        {
          value: 'more',
          label: 'More',
          type: 'submenu' as const,
          children: [{ value: 'child', label: 'Child' }],
        },
        { value: 'b', label: 'Beta' },
        { value: 'c', label: 'Gamma' },
      ];
      render(Dropdown, {
        props: {
          ...(grouped ? { groups: [{ key: 'letters', label: 'Letters', options }] } : { options }),
          multiple: true,
          onchange,
          portal: false,
        },
      });
      await fireEvent.click(screen.getByRole('button'));
      const search = screen.getByRole('searchbox');
      search.focus();
      const listbox = screen.getByRole('listbox');
      listbox.getBoundingClientRect = () => rect(0, 0, 200, 150);
      screen.getAllByRole('option').forEach((row, index) => {
        row.getBoundingClientRect = () => rect(0, index * 30, 200, 30);
      });

      await fireEvent.pointerMove(listbox, { clientX: 10, clientY: 45 });
      await waitFor(() =>
        expect(screen.getByRole('option', { name: 'Alpha' }).dataset.highlighted).toBe('true'),
      );
      await fireEvent.keyDown(search, { key: 'Enter' });
      expect(onchange).toHaveBeenLastCalledWith(['a'], undefined);

      await fireEvent.pointerMove(listbox, { clientX: 10, clientY: 105 });
      await waitFor(() =>
        expect(screen.getByRole('option', { name: 'Beta' }).dataset.highlighted).toBe('true'),
      );
      await fireEvent.keyDown(search, { key: 'Enter' });
      expect(onchange).toHaveBeenLastCalledWith(['a', 'b'], undefined);
      expect(document.activeElement).toBe(search);
    },
  );

  it('searches grouped options by both the display label and search label', async () => {
    const { container } = render(Dropdown, {
      props: {
        groups: [
          {
            key: 'legacy',
            label: 'Legacy models',
            searchLabel: 'Auggie',
            options: [{ value: 'opus', label: 'Opus 4.1' }],
          },
        ],
      },
    });
    await fireEvent.click(container.querySelector('button')!);
    const search = await screen.findByRole('searchbox', { name: 'Search options' });

    await fireEvent.input(search, { target: { value: 'Legacy' } });
    expect(screen.getByRole('option', { name: 'Opus 4.1' })).toBeTruthy();

    await fireEvent.input(search, { target: { value: 'Auggie' } });
    expect(screen.getByRole('option', { name: 'Opus 4.1' })).toBeTruthy();
  });

  it('preserves multi-select, toggle, action, separator, and submenu modes', async () => {
    const onchange = vi.fn();
    const action = vi.fn();
    const { container } = render(Dropdown, {
      props: {
        multiple: true,
        searchable: false,
        portal: true,
        onchange,
        options: [
          { value: 'a', label: 'Alpha' },
          { value: 'separator', label: '', type: 'separator' },
          { value: 'toggle', label: 'Toggle detail', type: 'toggle', checked: true },
          { value: 'action', label: 'Run action', type: 'action', onclick: action },
          {
            value: 'submenu',
            label: 'More',
            type: 'submenu',
            children: [{ value: 'child', label: 'Child action' }],
          },
        ],
      },
    });
    await fireEvent.click(container.querySelector('button')!);
    await fireEvent.click(screen.getByRole('option', { name: 'Alpha' }));
    expect(onchange).toHaveBeenCalledWith(['a'], expect.any(MouseEvent));
    expect(screen.getByRole('listbox')).toBeTruthy();

    await fireEvent.click(screen.getByRole('option', { name: 'Toggle detail' }));
    expect(onchange).toHaveBeenCalledWith('toggle', expect.any(MouseEvent));
    await fireEvent.mouseOver(screen.getByRole('option', { name: 'More' }));
    expect(await screen.findByRole('menu')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Child action' })).toBeTruthy();
    const axeResult = await axe.run(document.body, {
      runOnly: ['aria-required-children', 'aria-required-parent'],
    });
    expect(axeResult.violations).toEqual([]);

    await fireEvent.click(screen.getByRole('option', { name: 'Run action' }));
    expect(action).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('positions a dialog-portalled submenu in local absolute coordinates relative to portalTarget', async () => {
    const portalTarget = document.createElement('div');
    document.body.appendChild(portalTarget);
    portalTarget.getBoundingClientRect = () => rect(100, 80, 400, 300);

    try {
      const { container } = render(Dropdown, {
        props: {
          searchable: false,
          portal: true,
          portalTarget,
          options: [
            {
              value: 'submenu',
              label: 'More',
              type: 'submenu',
              children: [{ value: 'child', label: 'Child action' }],
            },
          ],
        },
      });

      await fireEvent.click(container.querySelector('button')!);
      const more = screen.getByRole('option', { name: 'More' });
      const row = more.parentElement!.closest('div.relative') as HTMLElement;
      row.getBoundingClientRect = () => rect(150, 200, 120, 30);

      await fireEvent.mouseOver(more);
      const submenu = await screen.findByRole('menu');
      expect(portalTarget.contains(submenu)).toBe(true);
      expect(submenu.style.position).toBe('absolute');
      expect(submenu.style.left).toBe('174px');
      expect(Number.parseFloat(submenu.style.top)).toBeLessThan(125);
      expect(Number.parseFloat(submenu.style.top)).toBeGreaterThan(100);
    } finally {
      portalTarget.remove();
    }
  });

  it('preserves disabled and empty states', async () => {
    const { container, unmount } = render(Dropdown, {
      props: { disabled: true, options: [{ value: 'a', label: 'Alpha' }] },
    });
    const trigger = container.querySelector('button')!;
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();
    unmount();

    const emptyRender = render(Dropdown, { props: { options: [], searchable: false } });
    await fireEvent.click(emptyRender.container.querySelector('button')!);
    const emptyState = screen.getByText('No results found');
    expect(emptyState.classList.contains('type-caption')).toBe(true);
    expect(emptyState.classList.contains('text-muted-foreground')).toBe(true);
    expect(emptyState.classList.contains('py-1')).toBe(true);
  });
});

// Regression for intent-hq/intent#5601: the submenu flyout is portaled outside the
// dropdown content, so a real pointer's `mousedown` on a leaf closed the dropdown
// before the `click` could select it.
describe('Dropdown portaled submenu ownership', () => {
  beforeEach(setupDropdownEnv);
  afterEach(cleanupDropdownEnv);

  function submenuOptions(childAction: () => void, submenuValue = 'more') {
    return [
      { value: 'a', label: 'Alpha' },
      {
        value: submenuValue,
        label: 'More',
        type: 'submenu' as const,
        children: [{ value: 'child', label: 'Child action', onclick: childAction }],
      },
    ];
  }

  async function openWithSubmenu(container: HTMLElement) {
    await fireEvent.click(container.querySelector('button')!);
    await fireEvent.mouseOver(screen.getByRole('option', { name: 'More' }));
    return screen.findByRole('menuitem', { name: 'Child action' });
  }

  it('selects a portaled submenu leaf on mousedown followed by click', async () => {
    const childAction = vi.fn();
    const onopenchange = vi.fn();
    const { container } = render(Dropdown, {
      props: {
        searchable: false,
        portal: true,
        onopenchange,
        options: submenuOptions(childAction),
      },
    });
    const leaf = await openWithSubmenu(container);

    await fireEvent.mouseDown(leaf);
    await fireEvent.click(leaf);

    expect(childAction).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(onopenchange).toHaveBeenLastCalledWith(false);
  });

  it('owns the submenu when the trigger value contains whitespace', async () => {
    const childAction = vi.fn();
    const { container } = render(Dropdown, {
      props: {
        searchable: false,
        portal: true,
        options: submenuOptions(childAction, 'more actions'),
      },
    });
    const leaf = await openWithSubmenu(container);

    await fireEvent.mouseDown(leaf);
    await fireEvent.click(leaf);

    expect(childAction).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('does not treat another dropdown’s open submenu as its own popup', async () => {
    const first = render(Dropdown, {
      props: { searchable: false, portal: true, options: submenuOptions(vi.fn()) },
    });
    const second = render(Dropdown, {
      props: { searchable: false, portal: true, options: submenuOptions(vi.fn()) },
    });
    await fireEvent.click(first.container.querySelector('button')!);
    const firstListbox = screen.getByRole('listbox');
    await fireEvent.click(second.container.querySelector('button')!);
    const secondListbox = screen.getAllByRole('listbox').find((el) => el !== firstListbox)!;
    expect(secondListbox).toBeTruthy();
    const secondMore = screen
      .getAllByRole('option', { name: 'More' })
      .find((el) => secondListbox.contains(el))!;
    await fireEvent.mouseOver(secondMore);
    const leaf = await screen.findByRole('menuitem', { name: 'Child action' });

    await fireEvent.mouseDown(leaf);

    await waitFor(() => expect(document.body.contains(firstListbox)).toBe(false));
    expect(document.body.contains(secondListbox)).toBe(true);
  });

  it('still dismisses on a plain outside mousedown while the submenu is open', async () => {
    const childAction = vi.fn();
    const { container } = render(Dropdown, {
      props: { searchable: false, portal: true, options: submenuOptions(childAction) },
    });
    await openWithSubmenu(container);

    await fireEvent.mouseDown(document.body);

    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(childAction).not.toHaveBeenCalled();
  });
});

describe('Dropdown caller migration ledger', () => {
  it('classifies every authoritative caller by its actual behavior', () => {
    const inventoryEntry = buildUiComponentInventory().components.find(
      (component) => component.publicImport === '$lib/components/ui/dropdown',
    );
    const inventoryCallers = inventoryEntry?.callers;
    expect(inventoryEntry?.replacement).toBe(
      'ledger:src/lib/components/ui/dropdown/dropdown-caller-ledger.ts',
    );
    expect(dropdownCallerLedger.map(({ caller }) => caller).sort()).toEqual(inventoryCallers);
    expect([...new Set(dropdownCallerLedger.map(({ replacement }) => replacement))].sort()).toEqual(
      ['Combobox'],
    );
    expect(dropdownCallerLedger).toEqual([
      {
        caller: 'src/lib/component-catalog/renderers/ChoiceCatalogPreview.svelte',
        replacement: 'Combobox',
        reason: 'catalog characterization of the deprecated value-selection wrapper',
      },
      {
        caller: 'src/lib/component-catalog/renderers/PopoversCatalogPreview.svelte',
        replacement: 'Combobox',
        reason: 'catalog characterization of the deprecated action-menu wrapper',
      },
      {
        caller: 'src/lib/components/chat/input/ModelPicker.svelte',
        replacement: 'Combobox',
        reason: 'searchable grouped value selection',
      },
      {
        caller: 'src/lib/components/chat/input/ModelPickerGroupHeader.svelte',
        replacement: 'Combobox',
        reason: 'group header support for ModelPicker',
      },
      {
        caller: 'src/lib/components/chat/input/model-picker-groups.ts',
        replacement: 'Combobox',
        reason: 'grouped option model for ModelPicker',
      },
      {
        caller: 'src/lib/components/chat/input/model-picker-utils.ts',
        replacement: 'Combobox',
        reason: 'searchable option model for ModelPicker',
      },
    ]);
  });
});
