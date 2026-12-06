import './style.css';
import { DEBUG } from './debug';
import { DebugMenu } from './debug-menu';
import { BreathingEngine } from './engine';
import { FaviconController } from './favicon';
import {
  BREATH_RETENTION_ID,
  breathCountChoices,
  defaultBreathCount,
  presetChoices,
  type PresetChoice,
  type TempoChoice,
} from './presets';
import { arcColor, Renderer, type RenderTargets } from './renderer';
import { SoundScheduler, type SoundLevel } from './sound';
import { NIGHT_QUERY, ThemeController } from './theme';
import { formatSettings, parseSettings } from './url-settings';

function requireTarget<T extends Element>(selector: string): T {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`Missing render target: ${selector}`);
  return el as T;
}

const app = requireTarget<HTMLElement>('#app');
// iOS home-screen web app: the stylesheet adds space below the controls.
if ((navigator as Navigator & { standalone?: boolean }).standalone) document.documentElement.dataset.standalone = '';
// The starting settings; each one the URL leaves out or gets wrong keeps its default.
const urlSettings = parseSettings(location.search);
const presetSelector = requireTarget<HTMLSelectElement>('#preset-select');
for (const choice of presetChoices) {
  const option = document.createElement('option');
  option.value = choice.id;
  option.textContent = choice.label;
  presetSelector.append(option);
}
const defaultPreset = presetChoices[0]!;
const startPreset = presetChoices.find(({ id }) => id === urlSettings.presetId) ?? defaultPreset;
presetSelector.value = startPreset.id;

const tempoSelector = requireTarget<HTMLSelectElement>('#tempo-select');

const breathsSelector = requireTarget<HTMLSelectElement>('#breaths-select');
for (const breaths of breathCountChoices) {
  const option = document.createElement('option');
  option.value = String(breaths);
  option.textContent = String(breaths);
  breathsSelector.append(option);
}
const startBreaths = urlSettings.breaths ?? defaultBreathCount;
breathsSelector.value = String(startBreaths);

const targets: RenderTargets = {
  ring: requireTarget<SVGCircleElement>('#ring'),
  track: requireTarget<SVGCircleElement>('.ring-track'),
  ringBackdrop: requireTarget<SVGCircleElement>('#ring-backdrop'),
  ticks: requireTarget<SVGGElement>('#ticks'),
  dot: requireTarget<SVGCircleElement>('#dot'),
  phaseLabel: requireTarget<HTMLElement>('#phase-label'),
  countdown: requireTarget<HTMLElement>('#countdown'),
  sessionStats: requireTarget<HTMLElement>('#session-stats'),
  summaryStats: requireTarget<HTMLElement>('#summary-stats'),
  rounds: requireTarget<HTMLOListElement>('#rounds'),
};

const renderer = new Renderer(targets);
const sound = new SoundScheduler();
let selectedPreset = startPreset;
/** Each pattern's last tempo choice while the page is open. */
const selectedTempoIds = new Map<string, string>();
if (urlSettings.tempoId) selectedTempoIds.set(startPreset.id, urlSettings.tempoId);
let selectedTempo = showTempos(startPreset);
let selectedBreaths = startBreaths;
// Debug only: jumps start a fresh session at a point of the selected pattern;
// results entries end one at once, the same way Done does.
const debugMenu = DEBUG
  ? new DebugMenu(requireTarget<HTMLElement>('.display'), {
      jump({ sessionMs, holdsMs }) {
        if (sound.isEnabled) sound.unlock();
        renderer.clearSummary();
        engine.startAt(sessionMs, holdsMs);
        // From the landing point itself, so its phase tone still plays.
        sound.restartAt(engine, sessionMs);
        sync();
      },
      results({ sessionMs, holdsMs }) {
        engine.startAt(sessionMs, holdsMs);
        endSession();
      },
      preview: ({ type, kind }) => sound.preview(type, kind),
    })
  : null;
let engine = createEngine();

/** Fills the tempo control with the pattern's choices and selects its remembered one. */
function showTempos(choice: PresetChoice): TempoChoice {
  const id = selectedTempoIds.get(choice.id) ?? choice.defaultTempoId;
  const tempo = choice.tempos.find((t) => t.id === id)!;
  tempoSelector.replaceChildren(
    ...choice.tempos.map(({ id, label }) => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = label;
      return option;
    }),
  );
  tempoSelector.value = tempo.id;
  return tempo;
}

/** The engine only ever receives a tempo-resolved preset (real seconds). */
function createEngine(): BreathingEngine {
  const preset = selectedTempo.build(selectedBreaths);
  renderer.usePreset(preset);
  debugMenu?.rebuild(preset);
  // Breath Retention-only controls show by CSS.
  app.dataset.preset = selectedPreset.id;
  return new BreathingEngine(preset);
}

/** Selecting from the list and stepping with the buttons both land here. */
function selectPreset(id: string): void {
  const choice = presetChoices.find((c) => c.id === id);
  if (engine.state !== 'idle' || !choice) {
    presetSelector.value = selectedPreset.id;
    return;
  }
  selectedPreset = choice;
  presetSelector.value = choice.id;
  selectedTempo = showTempos(choice);
  engine = createEngine();
  sync();
  writeUrl();
}

/** Over http(s) the query follows the settings, so the address bar is always a bookmark. */
function writeUrl(): void {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  const search = formatSettings(
    {
      presetId: selectedPreset.id,
      tempoId: selectedTempo.id,
      breaths: selectedBreaths,
      sound: sound.level,
      theme: theme.override,
    },
    location.search,
  );
  if (search === location.search) return;
  // Replaced, not pushed: Back leaves the app rather than stepping through settings.
  try {
    history.replaceState(history.state, '', search + location.hash);
  } catch {
    // A sandboxed page may refuse; the settings still apply to the open page.
  }
}

/** index.html ships a static idle icon; create one where the head is absent (tests). */
function faviconLink(): HTMLLinkElement {
  const existing = document.querySelector<HTMLLinkElement>('link#favicon');
  if (existing) return existing;
  const link = document.createElement('link');
  link.id = 'favicon';
  link.rel = 'icon';
  link.type = 'image/svg+xml';
  document.head.append(link);
  return link;
}

function button(id: string): HTMLButtonElement {
  return requireTarget<HTMLButtonElement>(`#${id}`);
}

presetSelector.addEventListener('change', () => selectPreset(presetSelector.value));

/** Selects the pattern `offset` places away in the list, wrapping around. */
function stepPreset(offset: number): void {
  const n = presetChoices.length;
  const index = presetChoices.indexOf(selectedPreset);
  selectPreset(presetChoices[(index + offset + n) % n]!.id);
}

const presetPrev = button('preset-prev');
const presetNext = button('preset-next');
presetPrev.addEventListener('click', () => stepPreset(-1));
presetNext.addEventListener('click', () => stepPreset(1));

/**
 * Moves `offset` places up (−1) or down (+1) the tempo list, stopping at its
 * ends. On Breath Retention the breaths list moves instead; past one of its
 * ends it wraps and the tempo moves one place, unless the tempo is at its end too.
 */
function stepSettings(offset: number): void {
  const tempos = selectedPreset.tempos;
  let tempoIndex = tempos.indexOf(selectedTempo);
  let breathsIndex = breathCountChoices.indexOf(selectedBreaths);
  if (selectedPreset.id === BREATH_RETENTION_ID) {
    breathsIndex += offset;
    if (breathsIndex < 0 || breathsIndex >= breathCountChoices.length) {
      tempoIndex += offset;
      breathsIndex = offset < 0 ? breathCountChoices.length - 1 : 0;
    }
  } else {
    tempoIndex += offset;
  }
  if (tempoIndex < 0 || tempoIndex >= tempos.length) return;
  selectSettings({ tempoId: tempos[tempoIndex]!.id, breaths: breathCountChoices[breathsIndex] });
}

// Left/Right Arrow work exactly when the pattern stepping buttons do, Up/Down
// exactly when the tempo list does. Space starts from idle, skips to the
// Breath Retention hold from its breathing part, and ends that hold; it never
// resets, except through a focused Reset button. Modified keys stay with the browser, form fields keep their own
// keys, and a focused button keeps Space.
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target;
  if (target instanceof HTMLElement && (target.matches('input, select, textarea') || target.isContentEditable)) return;
  if (event.key === ' ') {
    // A held key acts once: one press never does two of starting a session,
    // skipping to the hold, and ending it.
    if (event.repeat || isActivatable(target)) return;
    if (engine.state === 'idle') {
      // Focused while still shown: once the session hides it, the next Tab
      // continues from here to Reset.
      startButton.focus();
      startSession();
    } else if (engine.state === 'running' && app.dataset.role === 'retention') {
      endHold();
    } else if (engine.state === 'running' && app.dataset.role === 'breath') {
      skipToHold();
    } else {
      return;
    }
    event.preventDefault();
    return;
  }
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    if (tempoSelector.disabled) return;
    // Taken even at a limit, so a held key never starts scrolling the page.
    event.preventDefault();
    stepSettings(event.key === 'ArrowUp' ? -1 : 1);
    return;
  }
  const step = event.key === 'ArrowLeft' ? presetPrev : event.key === 'ArrowRight' ? presetNext : null;
  if (!step || step.disabled) return;
  event.preventDefault();
  stepPreset(step === presetPrev ? -1 : 1);
});

/**
 * A shown button, link, or summary: the browser presses it on Space. Start,
 * hidden once the session runs, can stay the focused element, but pressing it
 * does nothing, so it must not swallow the Space shortcut.
 */
function isActivatable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || !target.matches('button, a[href], summary')) return false;
  return typeof target.checkVisibility === 'function' ? target.checkVisibility() : target.getClientRects().length > 0;
}

/**
 * The tempo and breaths lists and Up/Down Arrow all land here; either setting
 * may be left out. Nothing changes outside idle or for an unknown value.
 */
function selectSettings({
  tempoId = selectedTempo.id,
  breaths = selectedBreaths,
}: {
  tempoId?: string;
  breaths?: number;
}): void {
  const tempo = selectedPreset.tempos.find(({ id }) => id === tempoId);
  if (engine.state !== 'idle' || !tempo || !breathCountChoices.includes(breaths)) {
    tempoSelector.value = selectedTempo.id;
    breathsSelector.value = String(selectedBreaths);
    return;
  }
  selectedTempo = tempo;
  selectedTempoIds.set(selectedPreset.id, tempo.id);
  selectedBreaths = breaths;
  tempoSelector.value = tempo.id;
  breathsSelector.value = String(breaths);
  engine = createEngine();
  sync();
  writeUrl();
}

breathsSelector.addEventListener('change', () => selectSettings({ breaths: Number(breathsSelector.value) }));
tempoSelector.addEventListener('change', () => selectSettings({ tempoId: tempoSelector.value }));

const resetButton = button('reset');

const startButton = button('start');
startButton.addEventListener('click', startSession);
// Pause and resume exist only in debug mode; otherwise they leave the page,
// so neither the keyboard nor a script can reach them.
if (DEBUG) {
  app.dataset.debug = '';
  button('pause').addEventListener('click', () => {
    engine.pause();
    sync();
  });
  button('resume').addEventListener('click', () => {
    // Inside the click: pausing released audio.
    if (sound.isEnabled) sound.unlock();
    engine.resume();
    sync();
  });
} else {
  button('pause').remove();
  button('resume').remove();
}
resetButton.addEventListener('click', endSession);
button('breathe-in').addEventListener('click', endHold);
button('hold-now').addEventListener('click', skipToHold);

// Available in every session state; never touches the engine.
const matchMedia = typeof window.matchMedia === 'function' ? (query: string) => window.matchMedia(query) : undefined;
const themeToggle = button('theme-toggle');
const theme = new ThemeController(document.documentElement, themeToggle, matchMedia, urlSettings.theme ?? null);

// The tab icon follows the arc color; the palette itself changes with the theme.
const favicon = new FaviconController(document.documentElement, faviconLink());
// Runs after the controller's own click listener, so the override is current.
themeToggle.addEventListener('click', () => {
  favicon.refresh();
  writeUrl();
});
matchMedia?.(NIGHT_QUERY).addEventListener?.('change', () => favicon.refresh());

// On at load unless the URL sets it, and never stored, so a reload turns it
// on again. Each press turns it up, from loud back to off. Audio itself starts
// only with a running session, from a user action.
// Never touches the engine: available in every session state.
const soundToggle = button('sound-toggle');
const NEXT_SOUND_LEVEL: Record<SoundLevel, SoundLevel> = { off: 'on', on: 'loud', loud: 'off' };
const SOUND_LABELS: Record<SoundLevel, string> = { off: 'Sound off', on: 'Sound on', loud: 'Sound loud' };
function showSoundLevel(level: SoundLevel): void {
  soundToggle.dataset.level = level;
  soundToggle.setAttribute('aria-label', SOUND_LABELS[level]);
  soundToggle.title = SOUND_LABELS[level];
}
sound.setLevel(urlSettings.sound ?? 'on');
showSoundLevel(sound.level);
soundToggle.addEventListener('click', () => {
  const next = NEXT_SOUND_LEVEL[sound.level];
  // Off to on during a session needs audio, from inside this click.
  if (next === 'on' && engine.state === 'running') sound.unlock();
  sound.setLevel(next);
  showSoundLevel(next);
  sound.sync(engine);
  writeUrl();
});

// Hidden tabs get no frames and throttled timers; the queued horizon covers
// the gap, and this keeps it topped up whenever a timer does fire.
setInterval(() => sound.sync(engine), 5_000);
// Hidden tabs get no frames either, and that is when the tab icon matters:
// keep its color in step on a timer (throttled, but at least ~1/s at first).
setInterval(update, 500);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') sound.recover();
});

/** Start and Space. Must run inside a user action: browsers only let audio start from one. */
function startSession(): void {
  if (sound.isEnabled) sound.unlock();
  renderer.clearSummary();
  engine.start();
  sync();
}

/** Breathe in and Space: ends the hold; queued hold sounds go, and the recovery tone plays at once. */
function endHold(): void {
  const holdEndMs = engine.endRetention();
  if (holdEndMs === null) return;
  sound.restartAt(engine, holdEndMs);
  update();
}

/** Hold and Space: skips the remaining breaths; queued breath sounds go, and the hold tone plays at once. */
function skipToHold(): void {
  const holdStartMs = engine.endBreathing();
  if (holdStartMs === null) return;
  sound.restartAt(engine, holdStartMs);
  update();
}

/** Reset and Done: the last stats move below the circle, the rounds stay. */
function endSession(): void {
  update();
  renderer.showSummary();
  engine.reset();
  sync();
}

/** Control visibility + a first frame render on every state transition. */
function sync(): void {
  app.dataset.sessionState = engine.state;
  presetSelector.disabled = engine.state !== 'idle';
  presetPrev.disabled = engine.state !== 'idle';
  presetNext.disabled = engine.state !== 'idle';
  tempoSelector.disabled = engine.state !== 'idle';
  breathsSelector.disabled = engine.state !== 'idle';
  // Start/resume queue sounds; pause/reset cancel them.
  sound.sync(engine);
  update();
}

function update(): void {
  if (engine.state === 'idle') {
    renderer.renderIdle();
    favicon.show('var(--color-idle)');
    setRole('');
    setResetLabel('Reset');
    return;
  }
  const signal = engine.signal();
  if (!signal) return;
  if (engine.state === 'paused') renderer.renderPaused(signal);
  else renderer.renderRunning(signal);
  favicon.show(arcColor(signal));
  renderer.renderRounds(engine.holds);
  // Hold (breathing part) and Breathe in (hold) show by CSS while running.
  setRole(signal.role ?? '');
  setResetLabel(signal.completed > 0 ? 'Done' : 'Reset');
}

function setRole(role: string): void {
  if (app.dataset.role !== role) app.dataset.role = role;
}

function setResetLabel(label: string): void {
  if (resetButton.textContent !== label) resetButton.textContent = label;
}

// One frame loop for the whole app: the engine derives every state change
// from the wall clock, so seeing or not seeing frames cannot desynchronize
// the session.
function frame(): void {
  update();
  sound.sync(engine);
  requestAnimationFrame(frame);
}

sync();
requestAnimationFrame(frame);
