// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const appRoot = join(import.meta.dirname, '..');
const css = readFileSync(join(import.meta.dirname, 'style.css'), 'utf8');

/** The animation loop's callback, run by hand to render a frame. */
let frame: FrameRequestCallback | null = null;
let now: ReturnType<typeof vi.spyOn>;
/** Listeners the last app run put on the shared document, removed before the next run. */
let documentListeners: Parameters<typeof document.addEventListener>[] = [];
/** The real method, taken before any spy: a repeated `load()` in one test would otherwise bind the spy to itself. */
const addDocumentListener = document.addEventListener.bind(document);

/**
 * A fresh page and a fresh run of the app module (debug off unless mocked),
 * opened at `/` plus `search` (a query and optional hash).
 */
async function load(search = ''): Promise<void> {
  vi.resetModules();
  history.replaceState(null, '', `/${search}`);
  const html = readFileSync(join(appRoot, 'index.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    frame = cb;
    return 0;
  }) as typeof requestAnimationFrame;
  for (const args of documentListeners) document.removeEventListener(...args);
  documentListeners = [];
  vi.spyOn(document, 'addEventListener').mockImplementation((...args) => {
    documentListeners.push(args);
    addDocumentListener(...args);
  });
  await import('./main');
}

/** Moves wall time to `ms` and renders one frame. */
function at(ms: number): void {
  now.mockReturnValue(ms);
  frame!(ms);
}

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const text = (selector: string) => $(selector).textContent;
const click = (id: string) => $<HTMLButtonElement>(`#${id}`).click();
const choose = (id: string, value: string) => {
  const select = $<HTMLSelectElement>(`#${id}`);
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
};
const app = () => $('#app');
const rounds = () => Array.from(document.querySelectorAll('#rounds li'), (li) => li.textContent);

beforeEach(() => {
  now = vi.spyOn(performance, 'now').mockReturnValue(0);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('./debug');
});

describe('Debug mode', () => {
  it('removes pause and resume from the page when off', async () => {
    await load();
    expect(document.querySelector('#pause')).toBeNull();
    expect(document.querySelector('#resume')).toBeNull();
    expect(app().dataset.debug).toBeUndefined();
    click('start');
    expect(app().dataset.sessionState).toBe('running');
  });

  it('offers pause while running and resume while paused when on', async () => {
    vi.doMock('./debug', () => ({ DEBUG: true }));
    await load();
    expect(app().dataset.debug).toBe('');
    click('start');
    expect(app().dataset.sessionState).toBe('running');
    click('pause');
    expect(app().dataset.sessionState).toBe('paused');
    click('resume');
    expect(app().dataset.sessionState).toBe('running');
    // The visibility CSS still hides each in the other state.
    expect(css).toContain(".app[data-session-state='running'] #resume");
    expect(css).toContain(".app[data-session-state='paused'] #pause");
  });
});

describe('Done label and summary', () => {
  it('labels the reset control Done after the first cycle and moves the stats below the circle', async () => {
    await load();
    choose('preset-select', '467');
    click('start');
    at(0);
    expect(text('#reset')).toBe('Reset');
    at(16_900);
    expect(text('#reset')).toBe('Reset');
    at(17_100);
    expect(text('#reset')).toBe('Done');
    at(20_000); // partial second cycle counts toward the time

    click('reset');
    expect(app().dataset.sessionState).toBe('idle');
    expect(text('#phase-label')).toBe('Ready');
    expect(text('#session-stats')).toBe('');
    expect(text('#summary-stats')).toBe('Cycles: 1 · Time: 00:20');
    expect($('#summary-stats').closest('.overlay')).toBeNull();
    expect(text('#reset')).toBe('Reset');

    click('start');
    expect(text('#summary-stats')).toBe('');
    expect(text('#session-stats')).toBe('Cycles: 0 · Time: 00:00');
  });

  it('shows a summary after Reset too, before any cycle completed', async () => {
    await load();
    click('start');
    at(3_000);
    click('reset');
    expect(text('#summary-stats')).toBe('Cycles: 0 · Time: 00:03');
  });
});

describe('Pattern stepping buttons', () => {
  const pattern = () => $<HTMLSelectElement>('#preset-select').value;

  it('steps forward through every pattern and wraps around', async () => {
    await load();
    expect(pattern()).toBe('balanced');
    click('preset-next');
    expect(pattern()).toBe('box');
    expect(app().dataset.preset).toBe('box');
    expect($<HTMLSelectElement>('#tempo-select').value).toBe('5');
    click('preset-next');
    expect(pattern()).toBe('467');
    click('preset-next');
    expect(pattern()).toBe('breath-retention');
    expect(app().dataset.preset).toBe('breath-retention');
    click('preset-next');
    expect(pattern()).toBe('balanced');
  });

  it('steps backward and wraps from the first pattern to the last', async () => {
    await load();
    click('preset-prev');
    expect(pattern()).toBe('breath-retention');
    expect(Array.from($<HTMLSelectElement>('#tempo-select').options, (o) => o.textContent)).toEqual([
      'Fast',
      'Normal',
      'Slow',
    ]);
    click('preset-prev');
    expect(pattern()).toBe('467');
  });

  it('is unavailable during a session', async () => {
    await load();
    click('start');
    expect($<HTMLButtonElement>('#preset-prev').disabled).toBe(true);
    expect($<HTMLButtonElement>('#preset-next').disabled).toBe(true);
    // Even a click that gets through changes nothing.
    $<HTMLButtonElement>('#preset-next').disabled = false;
    click('preset-next');
    expect(pattern()).toBe('balanced');
    click('reset');
    expect($<HTMLButtonElement>('#preset-next').disabled).toBe(false);
  });

  it('sits inside the pattern control with accessible names, and only there', async () => {
    await load();
    const stepper = $('#preset-select').closest('.stepper')!;
    expect(stepper.querySelector('#preset-prev')!.getAttribute('aria-label')).toBe('Previous pattern');
    expect(stepper.querySelector('#preset-next')!.getAttribute('aria-label')).toBe('Next pattern');
    expect($<HTMLButtonElement>('#preset-prev').type).toBe('button');
    // Buttons are not inside a label, so pressing them never opens the list.
    expect($('#preset-prev').closest('label')).toBeNull();
    expect(text('label[for="preset-select"]')).toBe('Breathing pattern');
    expect($('#tempo-select').closest('.stepper')).toBeNull();
    expect(document.querySelectorAll('.stepper')).toHaveLength(1);
  });

  it('gives the pattern select a fixed width on its own row', async () => {
    await load();
    const rule = css.slice(css.indexOf('.stepper select {'), css.indexOf('}', css.indexOf('.stepper select {')));
    expect(rule).toMatch(/\bwidth: min\(80vw, \d+(\.\d+)?rem\)/);
    expect(rule).toContain('text-align-last: center');
    // Its own row: the controls after it change with the pattern and must not move it.
    expect(css).toMatch(/\.pattern-control \{[^}]*flex-basis: 100%/);
    expect($('.pattern-control').contains($('#preset-select'))).toBe(true);
  });

  it('adds bottom space below the controls only in the home-screen web app', () => {
    expect(css).toMatch(/:root\[data-standalone\] \{\s*--controls-bottom-extra: 2\.3rem;/);
    // Both the phone and the wide-screen bottom padding add the extra space.
    const uses = css.match(/padding[^;]*\+\s*var\(--controls-bottom-extra, 0rem\)\s*\)/g) ?? [];
    expect(uses).toHaveLength(2);
    // Outside standalone the variable is unset, so the base padding applies.
    expect(css.match(/--controls-bottom-extra:/g)).toHaveLength(1);
  });

  it('keeps the page no taller than the visible viewport, without bounce', () => {
    // .app alone sets the page height; 100% on html/body would be the larger,
    // toolbar-less viewport on iOS and leave empty space to scroll into.
    const root = css.slice(css.indexOf('html,\nbody {'), css.indexOf('}', css.indexOf('html,\nbody {')));
    expect(root).not.toMatch(/\bheight:/);
    expect(root).toContain('overscroll-behavior: none');
    expect(css).toMatch(/\.app \{[^}]*height: 100dvh;/);
    // Content that does not fit must stay reachable.
    expect(css).not.toMatch(/(html|body)[^{]*\{[^}]*overflow(-y)?: hidden/);
  });

  it('keeps the results out of the layout that centers the circle', async () => {
    await load();
    expect($('.summary').parentElement).toBe($('.display'));
    const summary = css.slice(css.indexOf('\n.summary {'), css.indexOf('}', css.indexOf('\n.summary {')));
    expect(summary).toContain('position: absolute');
    // Capped to the free space below the circle; longer lists scroll in there.
    expect(summary).toContain('max-height: calc(50% - var(--ring-reach))');
    expect(summary).toContain('overflow-y: auto');
    expect(css).toMatch(/\.display > svg \{\s*width: var\(--circle-size\);\s*height: var\(--circle-size\);/);
  });

  it('puts the results beside the circle in short viewports that are not clearly portrait', () => {
    const media = '@media (min-aspect-ratio: 9/10) and (max-height: 720px) {';
    expect(css).toContain(media);
    const rule = css.slice(css.indexOf(media), css.indexOf('}', css.indexOf(media)));
    expect(rule).toContain('width: calc(50% - var(--ring-reach))');
    expect(rule).toContain('max-height: 100%');
  });

  it('marks the page as a home-screen web app only when iOS says so', async () => {
    try {
      Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
      await load();
      expect(document.documentElement.dataset.standalone).toBe('');

      delete document.documentElement.dataset.standalone;
      Object.defineProperty(navigator, 'standalone', { value: false, configurable: true });
      await load();
      expect(document.documentElement.dataset.standalone).toBeUndefined();
    } finally {
      delete (navigator as Navigator & { standalone?: boolean }).standalone;
      delete document.documentElement.dataset.standalone;
    }
  });
});

describe('Arrow-key pattern stepping', () => {
  const pattern = () => $<HTMLSelectElement>('#preset-select').value;
  /** Presses `key` on `target` (the page by default); returns whether the app took it. */
  const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('steps forward with Right Arrow and backward with Left Arrow, wrapping around', async () => {
    await load();
    expect(press('ArrowRight')).toBe(true);
    expect(pattern()).toBe('box');
    expect(app().dataset.preset).toBe('box');
    press('ArrowLeft');
    press('ArrowLeft');
    expect(pattern()).toBe('breath-retention');
  });

  it('works while a button has focus', async () => {
    await load();
    press('ArrowRight', {}, $('#preset-next'));
    expect(pattern()).toBe('box');
  });

  it('is unavailable during a session and available again after reset', async () => {
    await load();
    click('start');
    expect(press('ArrowRight')).toBe(false);
    press('ArrowLeft');
    expect(pattern()).toBe('balanced');
    click('reset');
    press('ArrowRight');
    expect(pattern()).toBe('box');
  });

  it('leaves modified arrow keys to the browser', async () => {
    await load();
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      expect(press('ArrowLeft', { [modifier]: true })).toBe(false);
      expect(press('ArrowRight', { [modifier]: true })).toBe(false);
    }
    expect(pattern()).toBe('balanced');
  });

  it('leaves arrow keys in form fields to the field', async () => {
    await load();
    for (const id of ['preset-select', 'tempo-select', 'breaths-select']) {
      expect(press('ArrowRight', {}, $(`#${id}`))).toBe(false);
    }
    expect(pattern()).toBe('balanced');
  });

  it('does not step the pattern with Up or Down Arrow', async () => {
    await load();
    press('ArrowUp');
    press('ArrowDown');
    expect(pattern()).toBe('balanced');
  });

  it('ignores keys already handled', async () => {
    await load();
    const handled = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    expect(pattern()).toBe('balanced');
  });
});

describe('Arrow-key tempo and breaths stepping', () => {
  const value = (id: string) => $<HTMLSelectElement>(`#${id}`).value;
  const press = (key: string, init: KeyboardEventInit = {}, target: Element = document.body) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  /** Breath Retention at `tempo` with `breaths`, as if chosen from the lists. */
  const retention = async (tempo: string, breaths: string) => {
    await load();
    choose('preset-select', 'breath-retention');
    choose('tempo-select', tempo);
    choose('breaths-select', breaths);
  };
  const settings = () => [value('tempo-select'), value('breaths-select')];

  it('steps the tempo up and down the list on Balanced Breathing', async () => {
    await load();
    expect(press('ArrowUp')).toBe(true);
    expect(value('tempo-select')).toBe('6');
    press('ArrowDown');
    press('ArrowDown');
    expect(value('tempo-select')).toBe('5');
  });

  it('steps the 4-6-7 tempo from Normal down to Slow and up to Fast', async () => {
    await load();
    choose('preset-select', '467');
    press('ArrowDown');
    expect(value('tempo-select')).toBe('slow');
    press('ArrowUp');
    press('ArrowUp');
    expect(value('tempo-select')).toBe('fast');
  });

  it('does not wrap at the ends of the tempo list, but still takes the key', async () => {
    await load();
    choose('preset-select', 'box');
    choose('tempo-select', '8');
    expect(press('ArrowUp')).toBe(true);
    expect(value('tempo-select')).toBe('8');
    choose('tempo-select', '3');
    expect(press('ArrowDown')).toBe(true);
    expect(value('tempo-select')).toBe('3');
  });

  it('runs the next session at the stepped tempo, remembers it, and writes it to the URL', async () => {
    await load();
    choose('preset-select', 'box');
    press('ArrowUp');
    expect(location.search).toBe('?pattern=box&tempo=7');
    choose('preset-select', 'balanced');
    choose('preset-select', 'box');
    expect(value('tempo-select')).toBe('7');
    click('start');
    at(6_900);
    expect(text('#phase-label')).toBe('Breathe in');
    at(7_100);
    expect(text('#phase-label')).not.toBe('Breathe in');
  });

  it('steps the breath count on Breath Retention, keeping the tempo', async () => {
    await retention('normal', '30');
    expect(press('ArrowUp')).toBe(true);
    expect(settings()).toEqual(['normal', '35']);
    press('ArrowDown');
    press('ArrowDown');
    expect(settings()).toEqual(['normal', '25']);
    expect(location.search).toBe('?pattern=breath-retention&tempo=normal&breaths=25');
  });

  it('wraps the breath count into the next faster or slower tempo', async () => {
    await retention('normal', '40');
    press('ArrowUp');
    expect(settings()).toEqual(['fast', '20']);
    await retention('normal', '20');
    press('ArrowDown');
    expect(settings()).toEqual(['slow', '40']);
  });

  it('changes nothing when both the breath count and tempo are at the end', async () => {
    await retention('fast', '40');
    expect(press('ArrowUp')).toBe(true);
    expect(settings()).toEqual(['fast', '40']);
    await retention('slow', '20');
    expect(press('ArrowDown')).toBe(true);
    expect(settings()).toEqual(['slow', '20']);
  });

  it('is unavailable during a session and leaves the key to the page', async () => {
    await retention('normal', '30');
    click('start');
    expect(press('ArrowUp')).toBe(false);
    expect(press('ArrowDown')).toBe(false);
    expect(settings()).toEqual(['normal', '30']);
    click('reset');
    press('ArrowUp');
    expect(settings()).toEqual(['normal', '35']);
  });

  it('leaves modified keys and form fields alone', async () => {
    await load();
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      expect(press('ArrowUp', { [modifier]: true })).toBe(false);
    }
    for (const id of ['preset-select', 'tempo-select', 'breaths-select']) {
      expect(press('ArrowDown', {}, $(`#${id}`))).toBe(false);
    }
    expect(value('tempo-select')).toBe('5.5');
  });
});

describe('Tempo follows the pattern', () => {
  const tempos = () => Array.from($<HTMLSelectElement>('#tempo-select').options, (o) => [o.value, o.textContent]);
  const tempo = () => $<HTMLSelectElement>('#tempo-select').value;

  it('offers 4 to 7 seconds per phase for Balanced Breathing, selected by default with 5.5', async () => {
    await load();
    expect($<HTMLSelectElement>('#preset-select').value).toBe('balanced');
    expect(tempos()).toEqual([
      ['7', '7 s per phase'],
      ['6', '6 s per phase'],
      ['5.5', '5.5 s per phase'],
      ['5', '5 s per phase'],
      ['4', '4 s per phase'],
    ]);
    expect(tempo()).toBe('5.5');
  });

  it('runs Balanced Breathing in and out at the chosen phase length', async () => {
    await load();
    click('start');
    at(5_400);
    expect(text('#phase-label')).toBe('Breathe in');
    at(5_600);
    expect(text('#phase-label')).toBe('Breathe out');
    at(11_100);
    expect(text('#phase-label')).toBe('Breathe in');
  });

  it('offers 3 to 8 seconds per phase for Box Breathing, with 5 selected and the Tempo caption', async () => {
    await load();
    choose('preset-select', 'box');
    expect(tempos()).toEqual([
      ['8', '8 s per phase'],
      ['7', '7 s per phase'],
      ['5', '5 s per phase'],
      ['4', '4 s per phase'],
      ['3', '3 s per phase'],
    ]);
    expect(tempo()).toBe('5');
    expect(text('label[for="tempo-select"] span')).toBe('Tempo');
  });

  it('runs Box Breathing at the chosen phase length', async () => {
    await load();
    choose('preset-select', 'box');
    choose('tempo-select', '3');
    click('start');
    at(2_900);
    expect(text('#phase-label')).toBe('Breathe in');
    at(3_100);
    expect(text('#phase-label')).toBe('Hold');
  });

  it("remembers each pattern's tempo while the page is open", async () => {
    await load();
    choose('preset-select', '467');
    choose('tempo-select', 'fast');
    choose('preset-select', 'box');
    expect(tempo()).toBe('5');
    choose('tempo-select', '7');
    choose('preset-select', 'breath-retention');
    expect(tempo()).toBe('normal');
    choose('preset-select', '467');
    expect(tempo()).toBe('fast');
    expect(tempos()[0]).toEqual(['fast', 'Fast (0.8 s per count)']);
    choose('preset-select', 'box');
    expect(tempo()).toBe('7');
  });

  it('locks the tempo during a session', async () => {
    await load();
    choose('preset-select', 'box');
    click('start');
    expect($<HTMLSelectElement>('#tempo-select').disabled).toBe(true);
    choose('tempo-select', '8');
    expect(tempo()).toBe('5');
  });
});

describe('Breath Retention controls', () => {
  // Normal tempo, 20 breaths: breathing 0..70 s, then the hold.
  const startRetention = async () => {
    await load();
    choose('preset-select', 'breath-retention');
    choose('breaths-select', '20');
    click('start');
    at(0);
  };

  it('shows its options only while selected, with their defaults and tempo labels', async () => {
    await load();
    const tempoLabels = () => Array.from($<HTMLSelectElement>('#tempo-select').options, (o) => o.textContent);
    choose('preset-select', '467');
    expect(app().dataset.preset).toBe('467');
    expect(css).toContain(".app:not([data-preset='breath-retention']) .breath-retention-only");
    expect($('#breaths-select').closest('.breath-retention-only')).not.toBeNull();
    expect($('#breaths-select').closest('.controls')).not.toBeNull();
    expect(document.querySelector('#hold-sound-select')).toBeNull();
    expect(tempoLabels()).toEqual(['Fast (0.8 s per count)', 'Normal (1 s per count)', 'Slow (1.25 s per count)']);

    choose('preset-select', 'breath-retention');
    expect(app().dataset.preset).toBe('breath-retention');
    expect(Array.from($<HTMLSelectElement>('#breaths-select').options, (o) => o.value)).toEqual([
      '40',
      '35',
      '30',
      '25',
      '20',
    ]);
    expect($<HTMLSelectElement>('#breaths-select').value).toBe('30');
    expect(tempoLabels()).toEqual(['Fast', 'Normal', 'Slow']);

    choose('preset-select', '467');
    expect(tempoLabels()[0]).toBe('Fast (0.8 s per count)');
  });

  it('locks the breath count during a session', async () => {
    await startRetention();
    const breaths = $<HTMLSelectElement>('#breaths-select');
    expect(breaths.disabled).toBe(true);
    choose('breaths-select', '40');
    expect(breaths.value).toBe('20');
    expect(text('#countdown')).toBe('1/20');
  });

  it('puts Hold and Breathe in on their own row above the preset controls, laid out for every pattern', async () => {
    await load();
    const row = $('#breathe-in').parentElement!;
    expect(row.classList.contains('breathe-in-row')).toBe(true);
    expect($('#hold-now').parentElement).toBe(row);
    expect(text('#hold-now')).toBe('Hold');
    expect(row.parentElement).toBe($('.controls'));
    expect(row.parentElement!.firstElementChild).toBe(row);
    expect(row.contains($('#reset'))).toBe(false);
    // Always laid out, so changing the pattern never moves the circle.
    expect(css).toMatch(/\.breathe-in-row \{\s*display: grid;\s*flex-basis: 100%;/);
    expect(css).not.toMatch(/\.breathe-in-row \{\s*display: none;/);
    // Both buttons share one cell, so the row never changes size between them.
    expect(css).toMatch(/\.breathe-in-row > button \{\s*grid-area: 1 \/ 1;/);
    // Within the row, the buttons keep their space while hidden.
    expect(css).toMatch(/#breathe-in,\s*#hold-now \{\s*visibility: hidden;/);
    expect(css).not.toMatch(/#(breathe-in|hold-now) \{\s*display:/);
  });

  it('runs a round: breathing, the hold, Breathe in, recovery, Done', async () => {
    await startRetention();
    expect(css).toMatch(
      /\.app\[data-session-state='running'\]\[data-role='retention'\] #breathe-in,\s*\.app\[data-session-state='running'\]\[data-role='breath'\] #hold-now \{\s*visibility: visible;/,
    );
    at(16 * 3_500 + 500);
    expect(text('#countdown')).toBe('17/20');
    expect(app().dataset.role).toBe('breath');

    click('breathe-in'); // not in the hold: nothing happens
    expect(app().dataset.role).toBe('breath');

    at(70_000 + 92_000);
    expect(app().dataset.role).toBe('retention');
    expect(text('#countdown')).toBe('01:32');
    expect(text('#reset')).toBe('Reset');

    click('breathe-in');
    expect(app().dataset.role).toBe('');
    expect(text('#phase-label')).toBe('Breathe in');
    expect(rounds()).toEqual(['Round 1 01:32']);
    expect(text('#reset')).toBe('Done');
    expect(text('#session-stats')).toBe('Rounds: 1 · Time: 02:42');

    at(70_000 + 92_000 + 1_750 + 5_000);
    expect(text('#countdown')).toBe('10');
    click('reset');
    expect(rounds()).toEqual(['Round 1 01:32']);
    expect(text('#summary-stats')).toBe('Rounds: 1 · Time: 02:48');

    click('start');
    expect(rounds()).toEqual([]);
  });

  it('skips the remaining breaths with Hold', async () => {
    await startRetention();
    at(16 * 3_500 + 500);
    expect(text('#countdown')).toBe('17/20');

    click('hold-now');
    expect(app().dataset.role).toBe('retention');
    expect(text('#countdown')).toBe('00:00');

    at(16 * 3_500 + 500 + 92_000);
    expect(text('#countdown')).toBe('01:32');
    click('hold-now'); // in the hold: nothing happens
    expect(app().dataset.role).toBe('retention');

    click('breathe-in');
    expect(text('#phase-label')).toBe('Breathe in');
    expect(rounds()).toEqual(['Round 1 01:32']);
    click('hold-now'); // in the recovery: nothing happens
    expect(text('#phase-label')).toBe('Breathe in');

    // The next round runs all its breaths.
    const round2 = 16 * 3_500 + 500 + 92_000 + 1_750 + 15_000 + 1_750;
    at(round2 + 70_000 - 1);
    expect(text('#countdown')).toBe('20/20');
  });
});

describe('Space key shortcuts', () => {
  /** Presses Space on `target` (the page when nothing is focused); returns the event. */
  const space = (target: Element = document.body, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  const state = () => app().dataset.sessionState;

  // jsdom has no layout: show controls as the stylesheet does (Start only
  // while idle, Hold only while breathing, Breathe in only in the hold),
  // everything else as shown.
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'checkVisibility', {
      configurable: true,
      value(this: HTMLElement) {
        const { sessionState, role } = app().dataset;
        if (this.id === 'start') return sessionState === 'idle';
        if (this.id === 'breathe-in') return sessionState === 'running' && role === 'retention';
        if (this.id === 'hold-now') return sessionState === 'running' && role === 'breath';
        return true;
      },
    });
  });
  afterEach(() => {
    delete (HTMLElement.prototype as { checkVisibility?: unknown }).checkVisibility;
  });

  // Normal tempo, 20 breaths: breathing 0..70 s, then the hold.
  const retentionInHold = async () => {
    await load();
    choose('preset-select', 'breath-retention');
    choose('breaths-select', '20');
    space();
    at(0);
    at(70_000 + 92_000);
    expect(app().dataset.role).toBe('retention');
  };

  it('starts from idle, focuses Start, and keeps the page from scrolling', async () => {
    await load();
    const event = space();
    expect(state()).toBe('running');
    expect(document.activeElement).toBe($('#start'));
    expect(event.defaultPrevented).toBe(true);
  });

  it('does nothing while running outside a hold, and never resets', async () => {
    await load();
    click('start');
    at(5_000);
    const label = text('#phase-label');
    const event = space();
    at(5_000);
    expect(state()).toBe('running');
    expect(text('#phase-label')).toBe(label);
    expect(text('#summary-stats')).toBe('');
    expect(event.defaultPrevented).toBe(false);
  });

  it('ends the Breath Retention hold, as Breathe in does', async () => {
    await retentionInHold();
    const event = space();
    expect(event.defaultPrevented).toBe(true);
    expect(app().dataset.role).toBe('');
    expect(text('#phase-label')).toBe('Breathe in');
    expect(rounds()).toEqual(['Round 1 01:32']);
  });

  it('ends the hold while the hidden Start is still the focused element', async () => {
    await retentionInHold();
    expect(document.activeElement).toBe($('#start'));
    space($('#start'));
    expect(rounds()).toEqual(['Round 1 01:32']);
  });

  it('skips to the hold in the breathing part, as Hold does', async () => {
    await load();
    choose('preset-select', 'breath-retention');
    choose('breaths-select', '20');
    click('start');
    at(16 * 3_500 + 500);
    expect(space().defaultPrevented).toBe(true);
    expect(app().dataset.role).toBe('retention');
    expect(text('#countdown')).toBe('00:00');
    // Still held: the same press does not end the hold.
    expect(space(document.body, { repeat: true }).defaultPrevented).toBe(false);
    expect(app().dataset.role).toBe('retention');
    // A new press ends it.
    at(16 * 3_500 + 500 + 30_000);
    space();
    expect(rounds()).toEqual(['Round 1 00:30']);
  });

  it('does nothing in the recovery part', async () => {
    await load();
    choose('preset-select', 'breath-retention');
    choose('breaths-select', '20');
    click('start');
    at(70_000 + 92_000);
    click('breathe-in');
    at(70_000 + 92_000 + 1_000);
    const label = text('#phase-label');
    expect(space().defaultPrevented).toBe(false);
    expect(text('#phase-label')).toBe(label);
    expect(rounds()).toEqual(['Round 1 01:32']);
  });

  it.each([{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true }, { repeat: true }])(
    'ignores Space with %o',
    async (init) => {
      await load();
      expect(space(document.body, init).defaultPrevented).toBe(false);
      expect(state()).toBe('idle');
    },
  );

  it('ignores a held Space when the hold begins', async () => {
    await retentionInHold();
    space(document.body, { repeat: true });
    expect(app().dataset.role).toBe('retention');
  });

  it('leaves Space to form fields', async () => {
    await load();
    for (const id of ['preset-select', 'tempo-select', 'breaths-select']) {
      space($(`#${id}`));
      expect(state()).toBe('idle');
    }
  });

  it('leaves Space to a focused button', async () => {
    await load();
    expect(space($('#sound-toggle')).defaultPrevented).toBe(false);
    expect(state()).toBe('idle');
    // The browser presses the switch (one level up); the app must not act as well.
    expect($('#sound-toggle').dataset.level).toBe('on');
    // A focused Start is pressed by the browser, so the shortcut must not start a second time.
    expect(space($('#start')).defaultPrevented).toBe(false);
    expect(state()).toBe('idle');
  });

  it('leaves Space to a focused Reset in the hold, so it never acts as Breathe in', async () => {
    await retentionInHold();
    expect(space($('#reset')).defaultPrevented).toBe(false);
    expect(app().dataset.role).toBe('retention');
    expect(rounds()).toEqual([]);
  });

  it('leaves Space to a focused Reset in the breathing part, so it never acts as Hold', async () => {
    await load();
    choose('preset-select', 'breath-retention');
    click('start');
    at(5_000);
    expect(space($('#reset')).defaultPrevented).toBe(false);
    expect(app().dataset.role).toBe('breath');
  });
});

describe('Debug menu', () => {
  const menu = () => document.querySelector<HTMLDetailsElement>('.debug-menu');
  const menuButton = (label: string) =>
    Array.from(menu()!.querySelectorAll('button')).find((b) => b.textContent === label)!;
  const jumpLabels = () => Array.from(menu()!.querySelectorAll('[data-group="jump"] button'), (b) => b.textContent);
  const debugOn = async () => {
    vi.doMock('./debug', () => ({ DEBUG: true }));
    await load();
  };

  it('is not on the page when debug mode is off', async () => {
    await load();
    expect(menu()).toBeNull();
  });

  it('is collapsed at load, inside the display, and lists the entries for the selected pattern', async () => {
    await debugOn();
    expect(menu()!.open).toBe(false);
    expect(menu()!.closest('.display')).not.toBeNull();
    expect(jumpLabels()).toHaveLength(4); // Balanced Breathing
    choose('preset-select', 'box');
    expect(jumpLabels()).toHaveLength(8);
    choose('preset-select', 'breath-retention');
    expect(jumpLabels()).toHaveLength(10);
    expect(jumpLabels()).toContain('Hold · 0:57');
  });

  it('jumps from idle into a running session at the chosen phase', async () => {
    await debugOn();
    choose('preset-select', '467');
    menuButton('Breathe out · start').click();
    at(0);
    expect(app().dataset.sessionState).toBe('running');
    expect(text('#phase-label')).toBe('Breathe out');
  });

  it('jumps into the Breath Retention recovery with round 1 recorded', async () => {
    await debugOn();
    choose('preset-select', 'breath-retention');
    menuButton('Recovery hold · start').click();
    at(0);
    expect(text('#phase-label')).toBe('Hold');
    expect(rounds()).toEqual(['Round 1 01:00']);
    expect(text('#reset')).toBe('Done');
  });

  /** A fake audio output; `started` lists the pitch of every tone played, `stopped` counts the cancelled ones. */
  const fakeAudio = () => {
    const sounds = { started: [] as number[], stopped: 0 };
    class FakeContext {
      currentTime = 0;
      state = 'running';
      destination = {};
      createOscillator() {
        return {
          type: 'sine',
          frequency: { value: 0 },
          onended: null,
          connect() {},
          disconnect() {},
          start(this: { frequency: { value: number } }) {
            sounds.started.push(this.frequency.value);
          },
          stop() {
            sounds.stopped++;
          },
        };
      }
      createGain() {
        const param = { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
        return { gain: param, connect() {}, disconnect() {} };
      }
      resume() {
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
    }
    vi.stubGlobal('AudioContext', FakeContext);
    return sounds;
  };

  it('plays a sound without touching the session', async () => {
    const sounds = fakeAudio();
    try {
      await debugOn();
      menuButton('Breathe out tone').click();
      at(0);
      expect(sounds.started).toEqual([440]);
      expect(app().dataset.sessionState).toBe('idle');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('plays the breath-in and breath-out sounds', async () => {
    const sounds = fakeAudio();
    try {
      await debugOn();
      menuButton('Breath in sound').click();
      menuButton('Breath out sound').click();
      at(0);
      expect(sounds.started).toEqual([880, 523]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('results entries', () => {
    const resultLabels = () =>
      Array.from(menu()!.querySelectorAll('[data-group="results"] button'), (b) => b.textContent);

    it('follow the selected pattern', async () => {
      await debugOn();
      expect(resultLabels()).toEqual(['3 cycles']);
      choose('preset-select', 'breath-retention');
      expect(resultLabels()).toEqual(['1 round', '3 rounds', '12 rounds']);
    });

    it('end in idle with the stats below the circle', async () => {
      await debugOn();
      choose('preset-select', '467');
      menuButton('3 cycles').click();
      expect(app().dataset.sessionState).toBe('idle');
      expect(text('#phase-label')).toBe('Ready');
      expect(text('#session-stats')).toBe('');
      expect(text('#summary-stats')).toMatch(/^Cycles: 3 · Time: /);
      expect(rounds()).toEqual([]);
    });

    it('list the rounds for Breath Retention, and Start clears them', async () => {
      await debugOn();
      choose('preset-select', 'breath-retention');
      menuButton('3 rounds').click();
      expect(app().dataset.sessionState).toBe('idle');
      expect(text('#summary-stats')).toMatch(/^Rounds: 3 · Time: /);
      expect(rounds()).toEqual(['Round 1 01:00', 'Round 2 01:15', 'Round 3 01:30']);
      menuButton('12 rounds').click();
      expect(rounds()).toHaveLength(12);

      click('start');
      expect(text('#summary-stats')).toBe('');
      expect(rounds()).toEqual([]);
    });

    it('replace a running session and its rounds', async () => {
      await debugOn();
      choose('preset-select', 'breath-retention');
      menuButton('Recovery hold · start').click();
      at(0);
      expect(rounds()).toEqual(['Round 1 01:00']);
      menuButton('3 rounds').click();
      expect(app().dataset.sessionState).toBe('idle');
      expect(text('#summary-stats')).toMatch(/^Rounds: 3 · /);
      expect(rounds()).toHaveLength(3);
    });

    it('play no sound, and cancel the queued sounds of a running session', async () => {
      const sounds = fakeAudio();
      try {
        await debugOn();
        menuButton('3 cycles').click();
        at(1_000);
        expect(sounds.started).toEqual([]);

        click('start');
        at(1_000);
        const queued = sounds.started.length;
        expect(queued).toBeGreaterThan(0);
        menuButton('3 cycles').click();
        expect(sounds.stopped).toBeGreaterThan(0);
        at(60_000);
        expect(sounds.started).toHaveLength(queued);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
});

describe('Sound switch', () => {
  const toggle = () => $<HTMLButtonElement>('#sound-toggle');
  const shown = () => ({
    level: toggle().dataset.level,
    label: toggle().getAttribute('aria-label'),
    title: toggle().title,
    query: new URLSearchParams(location.search).get('sound'),
  });

  it('is on by default, named for its state', async () => {
    await load();
    expect(shown()).toEqual({ level: 'on', label: 'Sound on', title: 'Sound on', query: null });
    expect(toggle().hasAttribute('aria-pressed')).toBe(false);
  });

  it('cycles loud, off, and on again with each press', async () => {
    await load();
    click('sound-toggle');
    expect(shown()).toEqual({ level: 'loud', label: 'Sound loud', title: 'Sound loud', query: 'loud' });
    click('sound-toggle');
    expect(shown()).toEqual({ level: 'off', label: 'Sound off', title: 'Sound off', query: 'off' });
    click('sound-toggle');
    expect(shown()).toEqual({ level: 'on', label: 'Sound on', title: 'Sound on', query: null });
  });

  it('has a third, outer wave for the loud state', async () => {
    await load();
    expect(toggle().querySelectorAll('.sound-waves, .sound-wave-loud')).toHaveLength(2);
  });
});

describe('Settings in the URL', () => {
  const value = (id: string) => $<HTMLSelectElement>(`#${id}`).value;
  const pressed = (id: string) => $(`#${id}`).getAttribute('aria-pressed');
  const soundLevel = () => $('#sound-toggle').dataset.level;

  it('takes the full setup from the query', async () => {
    await load('?pattern=breath-retention&tempo=slow&breaths=40&sound=off&theme=night');
    expect(value('preset-select')).toBe('breath-retention');
    expect(app().dataset.preset).toBe('breath-retention');
    expect(value('tempo-select')).toBe('slow');
    expect(value('breaths-select')).toBe('40');
    expect(soundLevel()).toBe('off');
    expect(document.documentElement.dataset.theme).toBe('night');
    expect(pressed('theme-toggle')).toBe('true');
    delete document.documentElement.dataset.theme;
  });

  it('applies a tempo without a pattern to the default pattern', async () => {
    await load('?tempo=4');
    expect(value('preset-select')).toBe('balanced');
    expect(value('tempo-select')).toBe('4');
  });

  it('ignores an unknown pattern and keeps the other settings', async () => {
    await load('?pattern=square&sound=off');
    expect(value('preset-select')).toBe('balanced');
    expect(value('tempo-select')).toBe('5.5');
    expect(soundLevel()).toBe('off');
  });

  it('keeps a breath count given with another pattern for Breath Retention', async () => {
    await load('?pattern=box&breaths=40');
    expect(value('preset-select')).toBe('box');
    expect(value('tempo-select')).toBe('5');
    choose('preset-select', 'breath-retention');
    expect(value('breaths-select')).toBe('40');
  });

  it('plays no sound on Start when the query turns sound off', async () => {
    const created = vi.fn();
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          created();
        }
      },
    );
    try {
      await load('?sound=off');
      click('start');
      at(0);
      at(6_000);
      expect(created).not.toHaveBeenCalled();
      expect(app().dataset.sessionState).toBe('running');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not rewrite the URL at load', async () => {
    await load();
    expect(location.search).toBe('');
    await load('?pattern=square');
    expect(location.search).toBe('?pattern=square');
  });

  it('replaces the query on a pattern change without a history entry', async () => {
    await load();
    const entries = history.length;
    choose('preset-select', 'box');
    expect(location.search).toBe('?pattern=box&tempo=5');
    choose('tempo-select', '7');
    expect(location.search).toBe('?pattern=box&tempo=7');
    expect(history.length).toBe(entries);
  });

  it('writes the breath count for Breath Retention', async () => {
    await load();
    choose('preset-select', 'breath-retention');
    choose('breaths-select', '35');
    expect(location.search).toBe('?pattern=breath-retention&tempo=normal&breaths=35');
  });

  it('restores a written query on reload', async () => {
    await load();
    choose('preset-select', '467');
    choose('tempo-select', 'slow');
    click('sound-toggle'); // loud
    click('sound-toggle'); // off
    await load(location.search);
    expect(value('preset-select')).toBe('467');
    expect(value('tempo-select')).toBe('slow');
    expect(soundLevel()).toBe('off');
  });

  it('updates the query from the toggles during a session', async () => {
    await load();
    click('start');
    at(1_000);
    click('sound-toggle');
    expect(location.search).toBe('?pattern=balanced&tempo=5.5&sound=loud');
    click('sound-toggle');
    expect(location.search).toBe('?pattern=balanced&tempo=5.5&sound=off');
    click('theme-toggle');
    expect(location.search).toMatch(/^\?pattern=balanced&tempo=5\.5&sound=off&theme=(day|night)$/);
    expect(new URLSearchParams(location.search).get('theme')).toBe(document.documentElement.dataset.theme);
    at(2_000);
    expect(app().dataset.sessionState).toBe('running');
    delete document.documentElement.dataset.theme;
  });

  it('starts loud from the query', async () => {
    await load('?sound=loud');
    expect(soundLevel()).toBe('loud');
    expect($('#sound-toggle').getAttribute('aria-label')).toBe('Sound loud');
  });

  it('keeps other parameters and the hash', async () => {
    await load('?ref=home#top');
    choose('preset-select', 'box');
    expect(location.search).toBe('?ref=home&pattern=box&tempo=5');
    expect(location.hash).toBe('#top');
  });
});

describe('Holding audio', () => {
  /** Web Audio stand-in recording every context and what it was asked to play. */
  class RecordingContext {
    static instances: RecordingContext[] = [];
    currentTime = 0;
    state = 'running';
    destination = {};
    played = 0;
    closes = 0;
    constructor() {
      RecordingContext.instances.push(this);
    }
    createOscillator() {
      const count = () => (this.played += 1);
      return {
        type: 'sine',
        frequency: { value: 0 },
        onended: null,
        connect() {},
        disconnect() {},
        start: count,
        stop() {},
      };
    }
    createGain() {
      const param = { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
      return { gain: param, connect() {}, disconnect() {} };
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      this.closes += 1;
      return Promise.resolve();
    }
  }
  const contexts = RecordingContext.instances;

  beforeEach(() => {
    contexts.length = 0;
    vi.stubGlobal('AudioContext', RecordingContext);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('takes no audio when the page opens', async () => {
    await load();
    at(0);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(contexts).toHaveLength(0);
  });

  it('takes no audio when sound is turned on while idle, only from Start', async () => {
    await load('?sound=off');
    click('sound-toggle');
    at(0);
    expect(contexts).toHaveLength(0);
    click('start');
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.played).toBeGreaterThan(0);
  });

  it('takes audio when sound is turned on during a running session', async () => {
    await load('?sound=off');
    click('start');
    expect(contexts).toHaveLength(0);
    at(1_000);
    click('sound-toggle');
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.played).toBeGreaterThan(0);
  });

  it('releases audio on Pause and queues on a new context on Resume', async () => {
    vi.doMock('./debug', () => ({ DEBUG: true }));
    await load();
    click('start');
    at(1_000);
    click('pause');
    expect(contexts[0]!.closes).toBe(1);
    click('resume');
    expect(contexts).toHaveLength(2);
    expect(contexts[1]!.played).toBeGreaterThan(0);
  });

  it('releases audio on Reset, stays released, and plays through a new context on the next Start', async () => {
    await load();
    click('start');
    at(1_000);
    click('reset');
    at(2_000);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.closes).toBe(1);
    click('start');
    expect(contexts).toHaveLength(2);
    expect(contexts[1]!.played).toBeGreaterThan(0);
  });

  it('keeps the same audio, with nothing queued again, when sound turns loud during a session', async () => {
    await load();
    click('start');
    at(1_000);
    const played = contexts[0]!.played;
    click('sound-toggle');
    expect($('#sound-toggle').dataset.level).toBe('loud');
    at(2_000);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.closes).toBe(0);
    expect(contexts[0]!.played).toBe(played);
  });

  it('releases audio when sound is turned off during a running session', async () => {
    await load();
    click('start');
    at(1_000);
    click('sound-toggle'); // loud
    click('sound-toggle'); // off
    expect(contexts[0]!.closes).toBe(1);
    at(2_000);
    expect(app().dataset.sessionState).toBe('running');
  });
});
