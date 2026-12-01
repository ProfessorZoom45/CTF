
// ═══════════════════════════════════════
// CTF GAME CLIENT v1.0
// ═══════════════════════════════════════

let GS = null;  // GameState
let net = null;  // CTFNet instance
let myPlayer = 0; // 0 or 1
let selectedHandIdx = -1;
let spawnPosition = 'atk';
let logFilter = 'all';
let logSearch = '';
let deferredInstallPrompt = null;
let selectedFieldZone = null; // {type:'cat'|'trick', zone:idx}
let lastStateHash = '';
let awaitingActionAck = false;
let rematchRequested = false;
let opponentRematchRequested = false;
let pendingReconnect = false;
let attackMode = false;
let attackerZone = -1;
let sacrificeMode = false;
let pendingEndAction = '';
let selectedDeckIdx = 0;
let lobbyDecks = [];
let choiceModalHandler = null;
const APP_SETTINGS_KEY = 'ctf:settings';
const DEFAULT_SETTINGS = {cardArt:true, contrast:false, motion:false, scale:100, compact:false, clarity:true, watchMode:false, logMax:100};
const CLIENT_CFG = (window.CTF_CONFIG && window.CTF_CONFIG.game) ? window.CTF_CONFIG.game : {};
const BETA_CFG = window.CTF_CONFIG ? window.CTF_CONFIG.beta : {};
const TUTORIAL_KEY = 'ctf:tutorial-progress';
const TUTORIAL_STEPS = [
  { title: 'Match 1 — First Catalyst', copy: 'Draw, then Normal Spawn Dr Zoom or Newz The Watcher from ZF1. Both are low-Rank Catalysts.', points: ['Draw one card in Draw Phase.', 'Dr Zoom is Rank 1; Newz The Watcher is Rank 3. Neither needs a Tribute for a Normal Spawn.', 'Follow the phase rail through Action, Battle, Resolution, and End.'] },
  { title: 'Match 2 — Second Catalyst', copy: 'Use Newz The Watcher and Reaper — Master Swordsman to compare battle values and field positions.', points: ['Newz The Watcher has 1,100 Pressure and 1,800 Counter Pressure.', 'Reaper — Master Swordsman has 2,000 Pressure and 1,100 Counter Pressure.', 'Pressure attacks; Counter Pressure protects a defending Catalyst.'] },
  { title: 'Match 3 — High-Rank Plan', copy: 'Ace The Goat is a Rank 6 ZF1 Catalyst. First establish a lower-Rank Catalyst you can Tribute.', points: ['Ace The Goat needs one Tribute for a Normal Spawn.', 'Compare Pressure against the opposing Catalyst’s active value.', 'Watch how a Kill differs from a Capture.'] },
  { title: 'Match 4 — Fusion & End Phase', copy: 'Fusion Zone and Destin The Great Warlord show printed requirements for a Fusion Spawn.', points: ['Destin The Great Warlord requires Newz The Great Watcher plus a distinct Rank 5 or higher Warrior.', 'Ace The Great is a ZF1 example of that second material.', 'Check Fusion Zone’s printed effect and the available End Phase choices.'] },
  { title: 'Match 5 — Trick & Full Flow', copy: 'Rapier and The Great One show how ZF1 Tricks use different timing, costs, and conditions.', points: ['Rapier is an Equip Palm Trick that grants 800 Pressure to its equipped Catalyst.', 'The Great One is a Concealed Trick; read its Chi cost and empty-field requirement before activation.', 'Review your five private FORGE drafts after the battle.'] }
];
let tutorialActive = false;
let tutorialStep = 0;
let forgePractice = null;
const FORGE_PRACTICE_LESSON = {
  title: 'Private Forge Practice',
  copy: 'Play your own Catalysts and use Fusion Zone to try your Great Fusion. The CPU uses the ZF1 starter deck.',
  points: ['Your four Main Deck drafts and Fusion Zone are in your opening hand.', 'Use the two materials you selected in Forge to Fusion Spawn your draft.', 'Card Text shows which effects can run in this duel. Unsupported custom effects remain visible for review.']
};
let isSandboxMode = false;
let isHotSeatMode = false;
// Patch v3.2: VS-AI mode flags. Coach drives the first 3 turns of lessons.
let isVsAIMode = false;
let isVsAITutorialMode = false;
let aiTurnInFlight = false;
let lastResultCardSig = '';
let lastRoomCode = localStorage.getItem('ctf:lastRoomCode') || '';
if ('serviceWorker' in navigator) { window.addEventListener('load', ()=> navigator.serviceWorker.register('service-worker.js').catch(()=>{})); }

const $ = id => document.getElementById(id);
const displayCardName = card => card?.displayName || card?.name || 'Unknown';
const localDuelCues = window.CTF_DUEL_CUES?.attach(document.getElementById('game'), cue => {
  const side = cue.seat === myPlayer ? 'my' : 'opp';
  const other = side === 'my' ? 'opp' : 'my';
  if (cue.type === 'turn') return [$(side + '-num')?.parentElement];
  if (cue.type === 'specialSpawn') return [$(side + '-special-spawns')];
  if (cue.type === 'rescue') return [$(side + '-deck-c')?.closest('.playmat-slot'), $(other + '-box-c')?.closest('.playmat-slot')];
  if (cue.type === 'destroyTrick') {
    const target = cue.targetSeat === myPlayer ? 'my' : 'opp';
    if (cue.zone === -1) return [$(target + '-field-slot')];
    return [document.querySelector(`.zone[data-p="${target === 'my' ? 'me' : 'opp'}"][data-type="trick"][data-z="${cue.zone}"]`)];
  }
  if (cue.type === 'spawn' || cue.type === 'destroy') {
    const seat = side === 'my' ? 'me' : 'opp';
    const zone = document.querySelector(`.zone[data-p="${seat}"][data-type="cat"][data-z="${cue.zone}"]`);
    return [zone ?? $(side + '-void-c')?.closest('.playmat-slot')];
  }
  if (cue.type === 'capture') return [$(side + '-captures'), $(side + '-box-c')?.closest('.playmat-slot')];
  if (cue.type === 'extraction') return [$(side + '-extractions'), $(other + '-rfg-c')?.closest('.playmat-slot')];
  return [$(side + (cue.type === 'damage' ? '-chi' : '-kills'))];
});
const escapePlayHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[char]);

// ═══ POSITION LABEL HELPER ═══
// Maps internal state values ('atk'/'def') to CTF display terms.
// Never expose Yu-Gi-Oh ATK/DEF to the player.
function posLabel(pos) {
  if (!pos) return 'P';
  const p = pos.toLowerCase();
  if (p === 'def') return 'CP';
  return 'P'; // 'atk' and any unknown default to Pressure
}

// ═══ CONFIRM MODAL ═══
// Replaces native browser confirm() with an in-game modal that doesn't
// block the JS thread and matches the CTF visual style.
let _confirmResolve = null;
function ctfConfirm(message, title = 'Are you sure?') {
  return new Promise((resolve) => {
    _confirmResolve = resolve;
    const modal = $('confirm-modal');
    const titleEl = $('confirm-title');
    const bodyEl  = $('confirm-body');
    if (!modal) { resolve(window.confirm(message)); return; } // graceful fallback
    if (titleEl) titleEl.textContent = title;
    if (bodyEl)  bodyEl.textContent  = message;
    modal.classList.add('show');
    // Focus the cancel button for keyboard safety (Escape / Enter pattern)
    setTimeout(() => $('confirm-cancel')?.focus(), 50);
  });
}
function resolveConfirm(value) {
  const modal = $('confirm-modal');
  if (modal) modal.classList.remove('show');
  if (typeof _confirmResolve === 'function') {
    _confirmResolve(value);
    _confirmResolve = null;
  }
}

// ═══ LOBBY ═══
const starterDecks = typeof CTF_STARTER_DECKS !== 'undefined' ? CTF_STARTER_DECKS.map(deck => ({...deck,cards:deck.main.slice()})) : [];
function buildLobbyDecks(){
  const decks = starterDecks.map((d, i) => ({
    id: `starter-${i}`,
    source: 'starter',
    name: d.name,
    desc: d.desc || 'Official preset deck',
    // Patch v3.2: carry fixedOpeningHand through the lobby so tutorial /
    // VS-AI matches can deal a reproducible hand.
    fixedOpeningHand: Array.isArray(d.fixedOpeningHand) ? d.fixedOpeningHand.slice() : [],
    deck: {
      name: d.name,
      main: d.cards.slice(),
      fusion: Array.isArray(d.fusion) ? d.fusion.slice() : [],
      side: Array.isArray(d.side) ? d.side.slice() : [],
      fixedOpeningHand: Array.isArray(d.fixedOpeningHand) ? d.fixedOpeningHand.slice() : []
    }
  }));
  const profile = window.CTF_PROFILE?.current;
  if (profile?.status === 'signedIn') {
    return [
      ...profile.decks.map(deck => ({
        id:deck.id, source:'profile', name:deck.name, desc:'Saved to your player profile', deck:CTFDeckUtils.normalizeDeck(deck)
      })),
      ...decks
    ];
  }
  const custom = CTFDeckUtils.getPreparedPlayDeck();
  if (custom && (custom.main.length || custom.fusion.length || custom.side.length)) {
    decks.unshift({
      id: 'custom-saved',
      source: 'custom',
      name: custom.name || 'Saved Custom Deck',
      desc: 'Saved on this device in Deck Workshop',
      fixedOpeningHand: [],
      deck: custom
    });
  }
  return decks;
}
let settingsReturnFocus;
function toggleSettings(force){
  const el = $('settings-drawer');
  const bd = $('settings-backdrop');
  const wasOpen = el.classList.contains('show');
  const show = typeof force === 'boolean' ? force : !wasOpen;
  if (show === wasOpen) return;
  if (show) settingsReturnFocus = document.activeElement;
  el.inert = !show;
  el.setAttribute('aria-hidden', String(!show));
  el.classList.toggle('show', show);
  if (bd) bd.classList.toggle('active', show);
  if (show) el.querySelector('button')?.focus();
  else if (settingsReturnFocus === document.body) $('lobby-settings-button')?.focus();
  else settingsReturnFocus?.focus();
}

document.addEventListener('keydown', event => {
  const drawer = $('settings-drawer');
  if (!drawer?.classList.contains('show')) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    toggleSettings(false);
  } else if (event.key === 'Tab') {
    const controls = [...drawer.querySelectorAll('button, input, select')]
      .filter(control => !control.disabled && control.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
}, true);
function loadSettings(){
  const s = {...DEFAULT_SETTINGS,...getSettingsSnapshot()};
  if ($('set-card-art'))   $('set-card-art').checked   = !!s.cardArt;
  if ($('set-contrast'))  $('set-contrast').checked   = !!s.contrast;
  if ($('set-motion'))    $('set-motion').checked     = !!s.motion;
  if ($('set-scale'))   { $('set-scale').value        = String(s.scale || 100); if ($('set-scale-val')) $('set-scale-val').textContent = String(s.scale || 100); }
  if ($('set-compact'))   $('set-compact').checked    = !!s.compact;
  if ($('set-clarity'))  $('set-clarity').checked    = s.clarity !== false;
  if ($('set-watch-mode')) $('set-watch-mode').checked = !!s.watchMode;
  if ($('set-log-max'))   $('set-log-max').value      = String(s.logMax || 100);
  applySettings();
}
async function savePlayerSetting(field){
  const value = readSettingsForm()[field];
  const profile = await window.CTF_PROFILE?.ready;
  if (profile?.status === 'signedIn') window.CTF_PROFILE.saveSettings({[field]:value});
  else localStorage.setItem(APP_SETTINGS_KEY,JSON.stringify({...getSettingsSnapshot(),[field]:value}));
  loadSettings();
}
async function resetSettings(){
  const profile = await window.CTF_PROFILE?.ready;
  if (profile?.status === 'signedIn') window.CTF_PROFILE.saveSettings(DEFAULT_SETTINGS);
  else localStorage.removeItem(APP_SETTINGS_KEY);
  loadSettings();
}
function readSettingsForm(){
  return {
    cardArt:  $('set-card-art')?.checked  !== false,
    contrast: !!$('set-contrast')?.checked,
    motion:   !!$('set-motion')?.checked,
    scale:    parseInt($('set-scale')?.value || '100', 10),
    compact:  !!$('set-compact')?.checked,
    clarity: $('set-clarity') ? !!$('set-clarity').checked : true,
    watchMode: !!$('set-watch-mode')?.checked,
    logMax:   parseInt($('set-log-max')?.value || '100', 10),
  };
}
function applySettings(){
  const s = readSettingsForm();
  document.body.classList.toggle('card-art-off',    !s.cardArt);
  document.body.classList.toggle('high-contrast',    s.contrast);
  document.body.classList.toggle('reduced-motion',   s.motion);
  document.body.classList.toggle('compact-zones',    s.compact);
  document.body.classList.toggle('board-clarity',   s.clarity !== false);
  document.body.classList.toggle('watch-mode',      !!s.watchMode);
  if (s.watchMode) closeCardText();
  document.documentElement.style.fontSize = (s.scale / 100 * 16) + 'px';
  updateWatchModeButton?.(s.watchMode);
  // Gate the Settings > Watch Mode row for seated players (always) and tutorials (always).
  try {
    const cb = document.getElementById('set-watch-mode');
    if (cb) {
      const seated = !isSpectatorViewer();
      const disableRow = seated || !!window.tutorialActive;
      cb.disabled = disableRow;
      if (disableRow) cb.checked = false;
      const row = cb.closest('.settings-row') || document.querySelector('label.settings-row-label[for="set-watch-mode"]') || cb.parentElement;
      if (row) {
        row.style.opacity = disableRow ? '0.45' : '';
        row.title = disableRow ? (window.tutorialActive ? 'Disabled during Tutorial' : 'Only available to spectators (not seated players)') : '';
      }
      const note = document.getElementById('settings-row-watch-note');
      if (note) note.style.display = disableRow ? '' : 'none';
    }
  } catch (e) { /* non-fatal */ }
  renderAll?.();
}
function getSettingsSnapshot(){
  const profile = window.CTF_PROFILE?.current;
  if (profile?.status === 'signedIn') return profile.settings;
  try {
    return JSON.parse(localStorage.getItem(APP_SETTINGS_KEY) || '{}') || {};
  } catch {
    return {};
  }
}
function isSpectatorViewer(){
  // Seated players never get watch-mode behavior regardless of their checkbox.
  // A viewer is a 'spectator' only if they are NOT the active P1/P2 in the current game
  // (i.e. they joined as an observer with no seat).
  try {
    if (typeof myPlayer !== 'number' || myPlayer < 0) return true;
    if (typeof GS === 'undefined' || !GS || !Array.isArray(GS.players) || GS.players.length < 2) return true;
    // If the user is seated (myPlayer is 0 or 1 in a live game) they are NOT a spectator.
    return false;
  } catch (e) { return false; }
}
function isWatchModeEnabled(){
  // Seated players can never engage watch mode (per design): it hides your own hand
  // and was only meant for spectators/streamers watching others. If seated, return false
  // regardless of the persisted checkbox.
  if (!isSpectatorViewer()) return false;
  return !!getSettingsSnapshot().watchMode;
}
function updateWatchModeButton(forceState){
  const btn = $('watch-toggle-btn');
  if (!btn) return;
  // Hide watch-mode toggle for seated players entirely.
  if (!isSpectatorViewer()) { btn.style.display = 'none'; return; }
  btn.style.display = '';
  const on = typeof forceState === 'boolean' ? forceState : isWatchModeEnabled();
  btn.textContent = on ? 'Watch Mode: On' : 'Watch Mode: Off';
  btn.classList.toggle('act-btn-fire', on);
  btn.classList.toggle('act-btn-ghost', !on);
}
function toggleWatchMode(){
  const cb = $('set-watch-mode');
  if (!cb) return;
  cb.checked = !cb.checked;
  savePlayerSetting('watchMode');
  showToast(cb.checked ? 'Watch mode on. Your hidden information is protected for spectators.' : 'Watch mode off. Your private information is visible again.');
}
function shouldHidePrivateFaceDown(playerIdx, slot){
  return !!(slot && slot.faceDown && (playerIdx !== myPlayer || isWatchModeEnabled()));
}
function sanitizeChoiceItemForWatchMode(item, idx){
  if (!isWatchModeEnabled() || !item || !item.sensitive) return item;
  const out = Object.assign({}, item);
  const base = out.hiddenLabel || 'Hidden Hand Card';
  out.label = `${base}${typeof idx === 'number' ? ' ' + (idx + 1) : ''}`;
  out.meta = out.hiddenMeta || 'Private card information hidden in Watch Mode.';
  if (out.tag && !out.keepTagInWatchMode) out.tag = 'WATCH MODE';
  return out;
}
function getWatchSafeConfirmMessage(message, fallback){
  return isWatchModeEnabled() ? fallback : message;
}
function sanitizePrivateExportLog(text){
  if (!isWatchModeEnabled()) return text;
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let inFullLog = false;
  for (const line of lines) {
    if (line.includes('FULL LOG')) {
      inFullLog = true;
      out.push(line);
      out.push('');
      out.push('[WATCH MODE] Detailed log lines are redacted to avoid leaking private hand information.');
      continue;
    }
    if (!inFullLog) out.push(line);
  }
  return out.join('\n');
}
function loadTutorialProgress(){
  const raw = parseInt(localStorage.getItem(TUTORIAL_KEY) || '0', 10);
  tutorialStep = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), TUTORIAL_STEPS.length - 1) : 0;
}
function saveTutorialProgress(){ localStorage.setItem(TUTORIAL_KEY, String(tutorialStep)); }
const TUTORIAL_STARTER_DECK = {
  name: 'ZF1 Learn to Play',
  main: [
    'zf1-025','zf1-025','zf1-025', 'zf1-019','zf1-019','zf1-019',
    'zf1-010','zf1-010','zf1-010', 'zf1-005','zf1-005',
    'zf1-022','zf1-022', 'zf1-020','zf1-023',
    'zf1-011','zf1-011','zf1-011', 'zf1-026','zf1-026',
    'zf1-002','zf1-012','zf1-018','zf1-001'
  ],
  fusion: ['zf1-021'],
  side: []
};
const TUTORIAL_OPENING_HANDS = [
  ['zf1-025','zf1-019','zf1-010','zf1-011','zf1-026'],
  ['zf1-019','zf1-010','zf1-025','zf1-011','zf1-002'],
  ['zf1-022','zf1-025','zf1-019','zf1-010','zf1-011'],
  ['zf1-020','zf1-023','zf1-026','zf1-025','zf1-019'],
  ['zf1-010','zf1-011','zf1-012','zf1-025','zf1-019']
];
function getTutorialDeck(){
  const deck = CTFDeckUtils.normalizeDeck(TUTORIAL_STARTER_DECK);
  return Object.assign({}, deck, {
    fixedOpeningHand: TUTORIAL_OPENING_HANDS[tutorialStep] || TUTORIAL_OPENING_HANDS[0],
    fixedOrder: true,
    noShuffle: true,
    tutorial: true
  });
}
function getTutorialStepData(){ return forgePractice ? FORGE_PRACTICE_LESSON : TUTORIAL_STEPS[Math.min(Math.max(tutorialStep,0), TUTORIAL_STEPS.length - 1)]; }

function initTutorialDuel() {
  const starter = getTutorialDeck();
  initGame(forgePractice?.deck || starter, starter);
}

async function startForgePractice() {
  const notice = $('forge-practice-status');
  const status = notice.querySelector('[role="status"]');
  notice.hidden = false;
  status.textContent = 'Loading the finalized cards saved in this browser…';
  try {
    const { DRAFT_KEY, validateDraft } = await import('./assets/js/forge-submission.mjs');
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (!draft?.complete) {
      status.textContent = 'Finalize your five cards in Forge on this browser to start private practice.';
      return;
    }
    const response = await fetch('ALPHA/forge-review-data.json');
    if (!response.ok) throw Error('The Forge rules could not load.');
    const errors = validateDraft(draft, await response.json());
    if (errors.length) {
      status.textContent = errors[0];
      return;
    }
    const practice = window.CTF_FORGE_PRACTICE.create(draft, getTutorialDeck());
    if (GS || net || $('friend-duel')?.hidden === false) return;
    startTutorial(false, practice);
    notice.hidden = true;
  } catch {
    status.textContent = 'The private practice duel could not load. Open Forge to check your saved draft.';
  }
}

// ─── Per-phase guide ──────────────────────────────────────────────────────
const WALKTHROUGH_PHASES = ['turnStart','draw','ignition','action','battle','resolution','end'];
let walkthroughReview = null;
let localDuelWindowMatch = 0;
let localChainWindowNumber = 0;
let localChainWasOpen = false;

function getLocalPhaseCopy(phase) {
  return {
    turnStart: 'Resolve start-of-turn effects, then go to Draw.',
    draw: 'Draw one card from your Main Deck. If the deck is empty, skip the draw and keep playing.',
    ignition: 'Handle any revives, upkeep, or per-turn effects before you play cards.',
    action: 'Play cards from your hand or flip an eligible Set Catalyst face-up in Pressure position. A Catalyst must wait until a later turn after it was Set or Spawned.',
    battle: GS._p1BattleSkipPending
      ? 'The first player skips Battle on their first turn. Continue to Resolution.'
      : 'Attack with a Catalyst in Pressure position. A direct attack usually requires an empty opposing field.',
    resolution: 'You may flip or change the position of an eligible Catalyst that did not attack.',
    end: `Choose Extraction, Rescue, Destroy Trick, or free End Turn. If prompted, discard to ${HAND_LIMIT} cards.`
  }[phase];
}

function renderWalkthroughRail() {
  const interactive = tutorialActive || isVsAITutorialMode;
  $('phase-list').innerHTML = PHASE_NAMES.map((name, i) => {
    const classes = `phase-item${i === GS.phase ? ' active' : ''}${i < GS.phase ? ' done' : ''}`;
    const current = i === GS.phase ? ' aria-current="step"' : '';
    return interactive
      ? `<button type="button" class="${classes} phase-review-button" aria-label="Review phase: ${name}"${current} aria-pressed="${walkthroughReview === i}" onclick="reviewWalkthroughPhase(${i})">${i + 1}. ${name}</button>`
      : `<div class="${classes}"${current}>${i + 1}. ${name}</div>`;
  }).join('');
}

function reviewWalkthroughPhase(index) {
  walkthroughReview = index === GS.phase ? null : index;
  renderPhaseGuide();
  renderWalkthroughRail();
  $('phase-list').querySelectorAll('button')[index]?.focus({preventScroll:true});
}

function renderPhaseGuide(){
  const banner = document.getElementById('tutorial-phase-banner');
  if (!banner) return;
  if (!GS || GS.gameOver) {
    banner.style.display = 'none';
    return;
  }
  const names = (typeof PHASE_NAMES !== 'undefined' && Array.isArray(PHASE_NAMES))
    ? PHASE_NAMES
    : ['Turn Start','Draw','Ignition','Action','Battle','Resolution','End'];
  const phaseKey = GS.phaseName || 'turnStart';
  const guided = tutorialActive || isVsAITutorialMode;
  const reviewing = guided && walkthroughReview !== null && walkthroughReview !== GS.phase;
  const displayPhase = reviewing ? walkthroughReview : GS.phase || 0;
  const displayName = names[displayPhase] || phaseKey;
  const isMyTurn = GS.activePlayer === myPlayer;
  const buttons = {
    turnStart: ['Go to Draw', 'doAdvance()'],
    draw: GS.players[myPlayer]._drawPhaseResolved ? ['Go to Ignition', 'doAdvance()']
      : [GS.players[myPlayer].deck.length ? 'Draw from Main Deck' : 'Skip empty draw', 'doDrawPhaseClick()'],
    ignition: ['Go to Action','doAdvance()'], action: ['Go to Battle','doAdvance()'],
    battle: ['Go to Resolution', GS._p1BattleSkipPending ? 'dismissP1SkipBattle()' : 'doAdvance()'],
    resolution: ['Go to End','doAdvance()'], end: ['Show End Phase choices','openEndPhaseModal()']
  };
  const next = guided && !reviewing && isMyTurn && !GS.waitingForResponse && !GS.pendingDiscard && !attackMode
    ? buttons[phaseKey] : null;
  const title = tutorialActive ? getTutorialStepData().title.replace(/^Match \d+ — /, '') : '';
  const match = title ? `<span class="tpb-lesson">${forgePractice ? title : `Match ${tutorialStep + 1} of ${TUTORIAL_STEPS.length} · ${title}`}</span>` : '';
  banner.style.display = 'block';
  banner.dataset.guided = guided ? 'true' : 'false';
  banner.innerHTML = `${match}<div class="tpb-head"><span class="tpb-step">${reviewing ? 'Review' : 'Phase'} ${displayPhase + 1} / 7</span>
    <span class="tpb-name">${displayName}</span></div>
    <p class="tpb-copy">${getLocalPhaseCopy(WALKTHROUGH_PHASES[displayPhase])}</p>
    ${reviewing ? `<button type="button" class="act-btn tpb-review-back" onclick="reviewWalkthroughPhase(${GS.phase})">Return to ${names[GS.phase]}</button>` : ''}
    ${!reviewing && GS.waitingForResponse ? '<p class="tpb-wait">Finish the Chain response to continue.</p>' : ''}
    ${!reviewing && GS.pendingDiscard && isMyTurn ? `<p class="tpb-wait">Discard to ${HAND_LIMIT} cards.</p>` : ''}
    ${!reviewing && !isMyTurn && !GS.waitingForResponse ? '<p class="tpb-wait">Opponent’s turn.</p>' : ''}
    ${next ? `<button type="button" class="act-btn act-btn-fire tpb-primary" onclick="${next[1]}">${next[0]}</button>` : ''}`;
}

function renderTutorialPanel(){
  const panel = $('tutorial-panel');
  if (!panel) return;
  if (!tutorialActive || !GS) { panel.style.display = 'none'; return; }
  const data = getTutorialStepData();
  panel.style.display = 'block';
  $('tutorial-title').textContent = getTutorialLabel();
  $('tutorial-copy').textContent = data.copy;
  const prog = $('tutorial-progress');
  if (prog) prog.innerHTML = forgePractice ? '' : TUTORIAL_STEPS.map((step, idx) => `<button type="button" class="act-btn act-btn-ghost tutorial-lesson-link" ${idx === tutorialStep ? 'aria-current="true" disabled' : ''} onclick="switchWalkthroughMatch(${idx})">${step.title}</button>`).join('');
  $('tutorial-points').innerHTML = data.points.map(point => `<li>${point}</li>`).join('');
  const nextBtn = $('tutorial-next-btn');
  const exitBtn = $('tutorial-exit-btn');
  if (nextBtn) { nextBtn.style.display = ''; nextBtn.textContent = forgePractice ? 'Finish Practice' : tutorialStep >= TUTORIAL_STEPS.length - 1 ? 'Finish Tutorial' : 'Next Tutorial Match'; }
  if (exitBtn) exitBtn.style.display = '';
}
async function switchWalkthroughMatch(index) {
  if (!tutorialActive || forgePractice || index === tutorialStep || !TUTORIAL_STEPS[index]) return;
  if (!GS.gameOver && !await ctfConfirm('Start the selected practice match? This will replace the current practice duel.', 'Switch practice match?')) return;
  tutorialStep = index;
  saveTutorialProgress();
  $('tutorial-panel').open = false;
  replayTutorialMatch();
}
function startTutorial(reset=false, practice=null){
  if (reset) localStorage.setItem(TUTORIAL_KEY, '0');
  forgePractice = practice;
  if (forgePractice) tutorialStep = 0;
  else loadTutorialProgress();
  tutorialActive = true;
  window.tutorialActive = true;
  isHotSeatMode = false;
  isSandboxMode = false;
  isVsAIMode = true;
  isVsAITutorialMode = true;
  if (window.CTF_AI) window.CTF_AI.configure({ difficulty: 'normal', thinkMs: 350, aiPlayerIdx: 1 });
  if (window.CTF_COACH) window.CTF_COACH.enable({ coachUntilTurn: 3 });
  myPlayer = 0;
  // Force watch mode OFF for tutorial — guarantees the hand renders normally even if
  // the user had watch mode saved from a previous session.
  try {
    const cb = document.getElementById('set-watch-mode');
    if (cb) { cb.checked = false; cb.disabled = true; }
    document.body.classList.remove('watch-mode');
    if (typeof applySettings === 'function') applySettings();
  } catch (e) { /* non-fatal */ }
  initTutorialDuel();
}
function replayTutorialMatch(){
  initTutorialDuel();
  $('game-over')?.classList.remove('show');
  showToast('Replaying this tutorial match.');
}
function renderTutorialGameOver(){
  const panel = $('go-tutorial-panel');
  const nextBtn = $('go-next-tutorial-btn');
  const replayBtn = $('go-replay-tutorial-btn');
  const lobbyBtn = $('go-lobby-btn');
  if (!panel || !nextBtn || !replayBtn || !lobbyBtn) return;
  // Always hide net-only rematch button in tutorial/hotseat context
  const rematchBtn = $('rematch-btn');
  if (rematchBtn) rematchBtn.style.display = (!tutorialActive && net) ? '' : 'none';
  const forgeBtn = $('go-forge-btn');
  if (forgeBtn) forgeBtn.hidden = !tutorialActive;
  if (!tutorialActive) {
    panel.style.display = 'none';
    nextBtn.style.display = 'none';
    replayBtn.style.display = 'none';
    lobbyBtn.textContent = 'Return to Lobby';
    return;
  }
  const data = getTutorialStepData();
  panel.style.display = '';
  const stepEl = $('go-tutorial-step');
  const lessonEl = $('go-tutorial-lesson');
  const progEl = $('go-tutorial-progress');
  if (stepEl) stepEl.textContent = forgePractice ? 'Private Forge Practice Complete' : `${data.title} — Match ${tutorialStep + 1} of ${TUTORIAL_STEPS.length} complete`;
  if (lessonEl) lessonEl.textContent = data.points.join(' · ');
  if (progEl) progEl.innerHTML = forgePractice ? '' : TUTORIAL_STEPS.map((_, idx) =>
    `<span class="tutorial-step-dot${idx < tutorialStep ? ' done' : ''}${idx === tutorialStep ? ' active' : ''}">${idx + 1}</span>`
  ).join('');
  const isLast = tutorialStep >= TUTORIAL_STEPS.length - 1;
  nextBtn.style.display = '';
  nextBtn.textContent = forgePractice ? 'Finish Practice' : isLast ? 'Finish Tutorial' : 'Next Tutorial Match';
  replayBtn.style.display = '';
  lobbyBtn.textContent = 'Exit Tutorial & Return to Lobby';
}
function advanceTutorialStep(){
  if (!tutorialActive) return;
  if (forgePractice) return returnToPlayLobby();
  if (tutorialStep >= TUTORIAL_STEPS.length - 1) {
    tutorialActive = false;
    window.tutorialActive = false;
    try {
      const cb = document.getElementById('set-watch-mode');
      if (cb) cb.disabled = false;
      if (typeof applySettings === 'function') applySettings();
    } catch (e) { /* non-fatal */ }
    localStorage.removeItem(TUTORIAL_KEY);
    renderTutorialPanel();
  renderPhaseGuide();
  renderP1SkipBattleBanner();
    $('game-over')?.classList.remove('show');
    showToast('Tutorial complete! Review your first five FORGE drafts or continue free play.');
    return;
  }
  tutorialStep += 1;
  saveTutorialProgress();
  initTutorialDuel();
  $('game-over')?.classList.remove('show');
  const data = getTutorialStepData();
  showToast(`${data.title} — ${data.copy}`);
}
function exitTutorial(){
  if (forgePractice) return returnToPlayLobby();
  tutorialActive = false;
  window.tutorialActive = false;
  try {
    const cb = document.getElementById('set-watch-mode');
    if (cb) cb.disabled = false;
    if (typeof applySettings === 'function') applySettings();
  } catch (e) { /* non-fatal */ }
  renderTutorialPanel();
  renderPhaseGuide();
  renderP1SkipBattleBanner();
  showToast('Tutorial exited. Continue this CPU duel or return to the lobby.');
}
loadTutorialProgress();

function startHotSeat(){ tutorialActive=false; const deck = selectedDeckPayload() || (lobbyDecks[0] && CTFDeckUtils.normalizeDeck(lobbyDecks[0].deck)); if(!deck) return showToast('No deck available.'); isHotSeatMode=true; isSandboxMode=false; isVsAIMode=false; isVsAITutorialMode=false; initGame(deck, deck); showToast('Hot-seat local duel started.'); }
function startSandbox(){ tutorialActive=false; const deck = selectedDeckPayload() || (lobbyDecks[0] && CTFDeckUtils.normalizeDeck(lobbyDecks[0].deck)); if(!deck) return showToast('No deck available.'); isSandboxMode=true; isHotSeatMode=true; isVsAIMode=false; isVsAITutorialMode=false; initGame(deck, deck); showToast('Sandbox duel started.'); }

// ─── Patch v3.2: VS-AI launch helpers ─────────────────────────────────────
function selectStarterDeckForAI(){
  const starters = lobbyDecks.filter(d => d && d.source === 'starter');
  if(!starters.length) return null;
  const selection = $('cpu-deck-select').value;
  const pick = starters.find(deck => deck.id === selection) ??
    starters[Math.floor(Math.random() * starters.length)];
  const deck = CTFDeckUtils.normalizeDeck(pick.deck);
  return Object.assign({}, deck, {
    name: pick.deck.name,
    fixedOpeningHand: pick.deck.fixedOpeningHand || pick.fixedOpeningHand || [],
    fixedOrder: false,
    noShuffle: false
  });
}

function selectedHumanDeck(){
  // Player's chosen deck. Falls back to first starter if nothing selected.
  const sel = selectedDeckPayload();
  if(sel) return sel;
  if(lobbyDecks[0] && lobbyDecks[0].deck) return CTFDeckUtils.normalizeDeck(lobbyDecks[0].deck);
  return null;
}

function startVsAITutorial(){
  const me = selectedHumanDeck();
  const ai = selectStarterDeckForAI();
  if(!me || !ai){ showToast('Need at least one deck to play.'); return; }
  tutorialActive = false;
  window.tutorialActive = false;
  isHotSeatMode = false;
  isSandboxMode = false;
  isVsAIMode = true;
  isVsAITutorialMode = true;
  // Force watch-mode OFF so the player sees their hand normally.
  try {
    const cb = document.getElementById('set-watch-mode');
    if (cb) { cb.checked = false; cb.disabled = true; }
    document.body.classList.remove('watch-mode');
    if (typeof applySettings === 'function') applySettings();
  } catch (e) {}
  // Coach: 3 turns of inline cards, then bow out.
  if(window.CTF_COACH){ window.CTF_COACH.enable({ coachUntilTurn: 3 }); }
  if(window.CTF_AI){ window.CTF_AI.configure({ difficulty: 'normal', thinkMs: 350, aiPlayerIdx: 1 }); }
  myPlayer = 0;
  initGame(me, ai);
  showToast('VS-CPU Tutorial started — coach is on for the first 3 turns. AI deck: ' + (ai.name || 'starter'));
}

function startVsAIFreePlay(){
  const me = selectedHumanDeck();
  const ai = selectStarterDeckForAI();
  if(!me || !ai){ showToast('Need at least one deck to play.'); return; }
  tutorialActive = false;
  window.tutorialActive = false;
  isHotSeatMode = false;
  isSandboxMode = false;
  isVsAIMode = true;
  isVsAITutorialMode = false;
  if(window.CTF_COACH){ window.CTF_COACH.disable(); }
  if(window.CTF_AI){ window.CTF_AI.configure({ difficulty: 'normal', thinkMs: 280, aiPlayerIdx: 1 }); }
  myPlayer = 0;
  initGame(me, ai);
  showToast('VS-CPU started. AI deck: ' + (ai.name || 'starter'));
}

// Drive the AI when it's its turn. Re-entrant guard via aiTurnInFlight.
function vsAITick(){
  if(!isVsAIMode || !GS || GS.gameOver) return;
  const deciding = getAnmChoiceSeat(GS);
  if (deciding === myPlayer) return;
  if (deciding === null && GS.activePlayer === myPlayer && !(GS.waitingForResponse && GS.currentResponder !== myPlayer)) return;
  if(aiTurnInFlight) return;                          // already running
  if(typeof window.CTF_AI === 'undefined') return;    // brain not loaded
  aiTurnInFlight = true;
  const cpuPlayer = 1-myPlayer;
  window.CTF_AI.takeTurn(GS, cpuPlayer, function onStep(){
    try { renderAll(); } catch(e){}
  }).then(function(){
    aiTurnInFlight = false;
    try { renderAll(); } catch(e){}
  }).catch(function(err){
    aiTurnInFlight = false;
    if(window.console) console.warn('[AI] turn error:', err);
    try { renderAll(); } catch(e){}
  });
}

if (typeof window !== 'undefined') {
  window.startVsAITutorial = startVsAITutorial;
  window.startVsAIFreePlay = startVsAIFreePlay;
  window.vsAITick = vsAITick;
}
function reconnectRoom(){ const code = localStorage.getItem('ctf:lastRoomCode') || ''; if (!code) return showToast('No saved room code.'); $('join-input').value = code; joinRoom(); }
async function copyRoomLink(){try{await navigator.clipboard.writeText(net.getShareUrl());showToast('Invitation link copied. Send it to the other player.');}catch{showToast('Copy the invitation link shown beside the room code.');}}
function getResultCardSignature(){
  if (!GS) return '';
  return [GS.turn, GS.phaseName, GS.gameOver ? '1' : '0', GS.winner, GS.winReason, GS.players?.[0]?.chi, GS.players?.[1]?.chi, GS.players?.[0]?.kills, GS.players?.[1]?.kills, GS.players?.[0]?.extractions, GS.players?.[1]?.extractions].join('|');
}
function getWinPathLabel(summary){
  if (!GS) return 'Live Snapshot';
  if (GS.gameOver) return summary?.winMethod || GS.winReason || 'Duel Ended';
  const p1 = GS.players[0], p2 = GS.players[1];
  if (p1.extractions || p2.extractions) return 'Extraction pressure';
  if (p1.kills || p2.kills) return 'Kill pressure';
  if (p1.chi < CLIENT_CFG.startingChi || p2.chi < CLIENT_CFG.startingChi) return 'Chi pressure';
  return 'Live Snapshot';
}
function getDuelWinnerLabel(state){
  if (!state.gameOver) return 'In Progress';
  return state.winner < 0 ? 'Draw' : `P${state.winner+1} Wins`;
}
function getTutorialLabel(){
  if (!tutorialActive) return isSandboxMode ? 'Solo Sandbox' : (isHotSeatMode ? 'Hot-Seat Local' : 'Free play');
  if (forgePractice) return FORGE_PRACTICE_LESSON.title;
  const data = getTutorialStepData();
  return `${data.title} (${tutorialStep + 1}/${TUTORIAL_STEPS.length})`;
}
function renderBattleCoach(){
  const main = $('battle-coach-main');
  const sub = $('battle-coach-sub');
  const tips = $('battle-coach-tips');
  if (!main || !sub || !tips) return;
  if (!GS) {
    main.textContent = 'Open a duel to see simple battle guidance.';
    sub.textContent = 'This panel explains what a battle result means in plain language.';
    tips.innerHTML = '<li>P beats P = Kill + Chi damage.</li><li>P beats CP = Capture unless the defender is a Great Card.</li><li>P loses to CP = no Kill or Capture; attacker controller takes Chi damage.</li>';
    return;
  }
  if (GS.phaseName === 'battle' && !attackMode) {
    main.textContent = 'Battle Phase: choose whether to attack.';
    sub.textContent = 'Pick one of your P-position Catalysts, then click an opponent Catalyst. Direct attack is only legal if their Catalyst Zones are empty.';
    tips.innerHTML = '<li>P vs P: higher Pressure destroys the lower one and deals Chi damage equal to the difference.</li><li>P vs CP: if the attacker wins, the defender usually goes to the Box instead of the Void.</li><li>Great Card in CP: it cannot enter the Box, so it redirects to the Void as a Kill.</li>';
    return;
  }
  if (GS.phaseName === 'battle' && attackMode && attackerZone >= 0) {
    main.textContent = 'Targeting step: pick the defender.';
    sub.textContent = 'You already chose the attacker. Now click the opponent Catalyst you want to attack.';
    tips.innerHTML = '<li>If attacker Pressure equals defender CP, nothing is destroyed or captured.</li><li>If attacker Pressure is lower than defender CP, no Kill or Capture happens.</li><li>When attacker Pressure is lower than defender CP, the attacking controller takes Chi damage equal to the difference.</li>';
    return;
  }
  if (GS.lastBattleResult) {
    main.textContent = 'Last battle in plain language.';
    sub.textContent = GS.lastBattleResult.summary || 'Battle resolved.';
    const chi = GS.lastBattleResult.chiDamage ? `Chi damage: ${GS.lastBattleResult.chiDamage}.` : 'No Chi damage from that battle.';
    tips.innerHTML = `<li>${chi}</li><li>Void = destroyed or discarded. Box = captured enemy Catalyst waiting for Rescue or Extraction.</li><li>Use the Result Card button to review the full duel snapshot any time.</li>`;
    return;
  }
  main.textContent = 'No battle resolved yet.';
  sub.textContent = 'Use Match 3 of the tutorial if you want the clean battle lesson first.';
  tips.innerHTML = '<li>P means Pressure when attacking.</li><li>CP means Counter Pressure when defending.</li><li>Great Cards never go to the Box.</li>';
}
function showResultCard(force=false){
  if(!GS) return;
  const card = $('result-card');
  if(!card) return;
  const summary = typeof generatePostMatchSummary === 'function' ? generatePostMatchSummary(GS) : null;
  const winner = getDuelWinnerLabel(GS);
  const reason = getWinPathLabel(summary);
  $('result-winner').textContent = winner;
  $('result-reason').textContent = reason;
  $('result-turn').textContent = String(GS.turn||1);
  $('result-phase').textContent = PHASE_NAMES[GS.phase]||'—';
  $('result-mode').textContent = tutorialActive ? 'Tutorial' : (isSandboxMode ? 'Sandbox' : (isHotSeatMode ? 'Hot-Seat' : 'Browser Beta'));
  const p1=GS.players[0], p2=GS.players[1];
  $('result-p1').textContent = `CHI ${p1.chi} · K ${p1.kills} · C ${p1.captures} · E ${p1.extractions}`;
  $('result-p2').textContent = `CHI ${p2.chi} · K ${p2.kills} · C ${p2.captures} · E ${p2.extractions}`;
  if (summary) {
    $('result-combat').textContent = `Battles ${summary.combatCount} · Chains ${summary.chainCount}`;
    $('result-summons').textContent = `Special ${summary.specialSummonCount} · Libra ${summary.libraSummonCount} · Shotgun ${summary.shotgunDraws}`;
  }
  $('result-callout').textContent = GS.gameOver
    ? `${reason}. Review the battle line below, then export the log or copy this summary for testers.`
    : 'Live duel snapshot. Use this after each tutorial match to reinforce what the battle system just taught you.';
  $('result-battle').textContent = GS.lastBattleResult?.summary || 'No battle resolved yet.';
  $('result-tutorial').textContent = getTutorialLabel();
  $('result-decks').textContent = `${($('my-deck-name')?.textContent)||'Deck'} vs ${($('opp-deck-name')?.textContent)||'Deck'}`;
  $('result-sub').textContent = summary && GS.gameOver
    ? `${winner}. ${reason}. Turn ${summary.turns}.`
    : 'Open this card any time for a clean duel snapshot.';
  card.classList.add('show');
  if (force) lastResultCardSig = getResultCardSignature();
}
function hideResultCard(){ const card = $('result-card'); if(card) card.classList.remove('show'); }

function copyResultCardText(){
  if (!GS) return;
  const summary = typeof generatePostMatchSummary === 'function' ? generatePostMatchSummary(GS) : null;
  const txt = [
    `CTF Result — ${getDuelWinnerLabel(GS)}`,
    `Reason: ${getWinPathLabel(summary)}`,
    `Turn ${GS.turn} · ${PHASE_NAMES[GS.phase]||'—'}`,
    `P1 CHI ${GS.players[0].chi} · K ${GS.players[0].kills} · C ${GS.players[0].captures} · E ${GS.players[0].extractions}`,
    `P2 CHI ${GS.players[1].chi} · K ${GS.players[1].kills} · C ${GS.players[1].captures} · E ${GS.players[1].extractions}`,
    `Last battle: ${GS.lastBattleResult?.summary || 'No battle resolved yet.'}`,
    `Mode: ${getTutorialLabel()}`
  ].join(' — ');
  navigator.clipboard?.writeText(txt);
  showToast('Result summary copied.');
}
function buildResultCardSnapshot(){
  if (!GS) return null;
  const summary = typeof generatePostMatchSummary === 'function' ? generatePostMatchSummary(GS) : null;
  const p1 = GS.players[0] || { chi: CLIENT_CFG.startingChi, kills:0, captures:0, extractions:0 };
  const p2 = GS.players[1] || { chi: CLIENT_CFG.startingChi, kills:0, captures:0, extractions:0 };
  return {
    summary,
    winnerLabel: getDuelWinnerLabel(GS).toUpperCase(),
    reason: getWinPathLabel(summary),
    phase: PHASE_NAMES[GS.phase] || '—',
    turn: GS.turn || 1,
    mode: tutorialActive ? 'Tutorial' : (isSandboxMode ? 'Sandbox' : (isHotSeatMode ? 'Hot-Seat' : 'Browser Beta')),
    tutorial: getTutorialLabel(),
    decks: `${($('my-deck-name')?.textContent)||'Deck'} vs ${($('opp-deck-name')?.textContent)||'Deck'}`,
    lastBattle: GS.lastBattleResult?.summary || 'No battle resolved yet.',
    callout: GS.gameOver
      ? `${getWinPathLabel(summary)}. Review the final swing, then share this card with testers or your Discord group.`
      : 'Live duel snapshot. Use this after each tutorial match to reinforce what the battle system just taught you.',
    p1: `CHI ${p1.chi} · K ${p1.kills} · C ${p1.captures} · E ${p1.extractions}`,
    p2: `CHI ${p2.chi} · K ${p2.kills} · C ${p2.captures} · E ${p2.extractions}`,
    combat: summary ? `Battles ${summary.combatCount} · Chains ${summary.chainCount}` : 'Battles 0 · Chains 0',
    summons: summary ? `Special ${summary.specialSummonCount} · Libra ${summary.libraSummonCount} · Shotgun ${summary.shotgunDraws}` : 'Special 0 · Libra 0 · Shotgun 0',
    footer: `CTF Browser Beta · ${new Date().toLocaleDateString()}`,
  };
}
function drawRoundedRect(ctx, x, y, w, h, r=16){
  ctx.beginPath();
  ctx.moveTo(x+r, y);
  ctx.arcTo(x+w, y, x+w, y+h, r);
  ctx.arcTo(x+w, y+h, x, y+h, r);
  ctx.arcTo(x, y+h, x, y, r);
  ctx.arcTo(x, y, x+w, y, r);
  ctx.closePath();
}
function wrapCanvasText(ctx, text, x, y, maxWidth, lineHeight, color='#f5f0e8', maxLines=4){
  ctx.fillStyle = color;
  const words = String(text || '').split(/\s+/);
  let line = '';
  let lines = [];
  words.forEach(word => {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else line = test;
  });
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s+\S+$/, '') + '…';
  }
  lines.forEach((ln, idx) => ctx.fillText(ln, x, y + idx * lineHeight));
  return y + (lines.length * lineHeight);
}
function drawStatBox(ctx, x, y, w, h, label, value){
  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, x, y, w, h, 18);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#888';
  ctx.font = '700 24px "Barlow Condensed", sans-serif';
  ctx.textTransform = 'uppercase';
  ctx.fillText(label.toUpperCase(), x + 24, y + 34);
  ctx.fillStyle = '#f5f0e8';
  ctx.font = '700 30px "Space Mono", monospace';
  wrapCanvasText(ctx, value, x + 24, y + 72, w - 48, 34, '#f5f0e8', 2);
  ctx.restore();
}
function renderResultCardCanvas(snapshot){
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0, '#181818');
  grad.addColorStop(1, '#0d0d0d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = 'rgba(255,106,0,0.35)';
  ctx.lineWidth = 4;
  ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56);
  ctx.fillStyle = 'rgba(255,106,0,0.08)';
  ctx.fillRect(56, 56, canvas.width - 112, 124);
  ctx.fillStyle = '#FFD700';
  ctx.font = '700 40px "Bebas Neue", sans-serif';
  ctx.fillText('CARRY THE FLAME — RESULT CARD', 76, 116);
  ctx.fillStyle = '#f5f0e8';
  ctx.font = '700 86px "Bebas Neue", sans-serif';
  ctx.fillText(snapshot.winnerLabel, 76, 220);
  ctx.fillStyle = '#e8e0d0';
  ctx.font = '500 28px "DM Sans", sans-serif';
  wrapCanvasText(ctx, snapshot.callout, 76, 262, canvas.width - 152, 36, '#e8e0d0', 3);

  const badges = [snapshot.reason, `Turn ${snapshot.turn}`, snapshot.phase, snapshot.mode];
  let bx = 76, by = 380;
  ctx.font = '700 22px "Space Mono", monospace';
  badges.forEach((badge) => {
    const textWidth = Math.min(ctx.measureText(badge).width + 34, 260);
    ctx.fillStyle = 'rgba(255,106,0,0.1)';
    ctx.strokeStyle = 'rgba(255,106,0,0.24)';
    drawRoundedRect(ctx, bx, by, textWidth, 42, 12);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#ffb347';
    ctx.fillText(badge.toUpperCase(), bx + 16, by + 28);
    bx += textWidth + 14;
  });

  drawStatBox(ctx, 76, 448, 442, 132, 'Player 1', snapshot.p1);
  drawStatBox(ctx, 562, 448, 442, 132, 'Player 2', snapshot.p2);
  drawStatBox(ctx, 76, 600, 442, 132, 'Combat', snapshot.combat);
  drawStatBox(ctx, 562, 600, 442, 132, 'Spawns', snapshot.summons);

  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  drawRoundedRect(ctx, 76, 764, 928, 118, 18); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#888';
  ctx.font = '700 24px "Barlow Condensed", sans-serif';
  ctx.fillText('LAST BATTLE', 100, 804);
  ctx.fillStyle = '#f5f0e8';
  ctx.font = '500 28px "DM Sans", sans-serif';
  wrapCanvasText(ctx, snapshot.lastBattle, 100, 842, 880, 34, '#f5f0e8', 2);

  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  drawRoundedRect(ctx, 76, 904, 928, 148, 18); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#888';
  ctx.font = '700 24px "Barlow Condensed", sans-serif';
  ctx.fillText('MODE', 100, 944);
  ctx.fillText('DECKS', 100, 1008);
  ctx.fillStyle = '#f5f0e8';
  ctx.font = '700 28px "Space Mono", monospace';
  wrapCanvasText(ctx, snapshot.tutorial, 210, 944, 760, 34, '#f5f0e8', 1);
  wrapCanvasText(ctx, snapshot.decks, 210, 1008, 760, 34, '#f5f0e8', 2);

  ctx.fillStyle = '#ff6a00';
  ctx.fillRect(76, 1088, 928, 2);
  ctx.fillStyle = '#888';
  ctx.font = '500 22px "DM Sans", sans-serif';
  ctx.fillText(snapshot.footer, 76, 1134);
  ctx.fillText('Browser-first beta · Tutorial / Hot-Seat / Sandbox', 76, 1170);
  ctx.fillText('Share this image with testers to report what happened in the duel.', 76, 1206);
  return canvas;
}
function canvasToBlobAsync(canvas){
  return new Promise((resolve, reject) => {
    if (!canvas) return reject(new Error('No canvas available.'));
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Failed to render image blob.')), 'image/png');
  });
}
function triggerBlobDownload(blob, filename){
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
async function shareResultCardImage(){
  const snapshot = buildResultCardSnapshot();
  if (!snapshot) return showToast('No active match to share.');
  try {
    const canvas = renderResultCardCanvas(snapshot);
    const blob = await canvasToBlobAsync(canvas);
    const filename = `ctf_result_card_T${snapshot.turn}_${Date.now()}.png`;
    const file = new File([blob], filename, { type: 'image/png' });
    if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: `CTF Result — ${snapshot.winnerLabel}`,
        text: `${snapshot.reason} · ${snapshot.decks}`,
        files: [file]
      });
      showToast('Result image ready to share.');
      return;
    }
    triggerBlobDownload(blob, filename);
    showToast('Result image downloaded as PNG.');
  } catch (err) {
    console.error(err);
    showToast('Could not share. PNG download used instead if possible.');
  }
}

// ── EXPORT MATCH LOG ──
function downloadMatchLog() {
  if (!GS) return showToast('No active match to export.');
  const rawText = typeof exportMatchLog === 'function' ? exportMatchLog(GS) : 'Export function not available.';
  const text = sanitizePrivateExportLog(rawText);
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ctf_match_log_T${GS.turn}_${Date.now()}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('Match log exported.');
}

// ── EXPORT NET DEBUG LOG ──
function downloadNetDebugLog() {
  if (isWatchModeEnabled()) {
    const redacted = ['═══ CTF Network Debug Log ═══', `Exported: ${new Date().toISOString()}`, '[WATCH MODE] Network debug details are redacted to protect private card information.'].join('\n');
    const blob = new Blob([redacted], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ctf_net_debug_redacted_${Date.now()}.txt`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
    return showToast('Watch Mode redacted the network debug export.');
  }
  let text = '═══ CTF Network Debug Log ═══\n';
  text += `Exported: ${new Date().toISOString()}\n`;
  text += `Room code: ${net?.roomCode || 'N/A'}\n`;
  text += `Is host: ${net?.isHost ?? 'N/A'}\n`;
  text += `My player: P${myPlayer + 1}\n`;
  text += `Last state hash: ${lastStateHash || 'N/A'}\n\n`;
  text += net && typeof net.getNetDebugLog === 'function' ? net.getNetDebugLog() : 'No network log available (local/hot-seat mode).';
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ctf_net_debug_${Date.now()}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('Network debug log exported.');
}

// ── POST-MATCH DEBUG SUMMARY ──
function showPostMatchSummary() {
  if (!GS) return showToast('No active match.');
  const summary = typeof generatePostMatchSummary === 'function' ? generatePostMatchSummary(GS) : null;
  if (!summary) return showToast('Summary function not available.');
  const p1 = summary.players[0]; const p2 = summary.players[1];
  const lines = [
    `Turns: ${summary.turns}  |  Game Over: ${summary.gameOver ? 'YES' : 'NO'}`,
    summary.gameOver ? `${getDuelWinnerLabel(summary)}. ${summary.winMethod}` : 'Result: In progress',
    '',
    `Total log entries: ${summary.totalActions}`,
    `Battles: ${summary.combatCount}  |  Chains: ${summary.chainCount}`,
    `Special Spawns: ${summary.specialSummonCount}  |  Fusions: ${summary.fusionCount}`,
    `Libra Spawns: ${summary.libraSummonCount}  |  Shotgun draws: ${summary.shotgunDraws}`,
    `Effect scripts fired: ${summary.effectScriptCount}`,
    `Desync events: ${summary.desyncEvents}`,
    '',
    `─── P1 ───`,
    `Chi: ${p1.chi} (lost ${p1.chiLost})  |  Kills: ${p1.kills}  |  Captures: ${p1.captures}  |  Extractions: ${p1.extractions}`,
    `Deck: ${p1.deckRemaining}  |  Void: ${p1.voidSize}  |  Box: ${p1.boxSize}  |  RFG: ${p1.rfgSize}`,
    `Hand: ${p1.handSize}  |  Field Catalysts: ${p1.fieldCatalysts}  |  Field Tricks: ${p1.fieldTricks}`,
    '',
    `─── P2 ───`,
    `Chi: ${p2.chi} (lost ${p2.chiLost})  |  Kills: ${p2.kills}  |  Captures: ${p2.captures}  |  Extractions: ${p2.extractions}`,
    `Deck: ${p2.deckRemaining}  |  Void: ${p2.voidSize}  |  Box: ${p2.boxSize}  |  RFG: ${p2.rfgSize}`,
    `Hand: ${p2.handSize}  |  Field Catalysts: ${p2.fieldCatalysts}  |  Field Tricks: ${p2.fieldTricks}`,
  ];
  alert('CTF Post-Match Summary\n\n' + lines.join('\n'));
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstallPrompt = e; const btn = $('install-btn'); if (btn) btn.style.display = ''; });
async function installApp(){ if (!deferredInstallPrompt) return showToast('Install prompt not ready yet.'); deferredInstallPrompt.prompt(); const choice = await deferredInstallPrompt.userChoice; if (choice && choice.outcome === 'accepted') showToast('App install started.'); deferredInstallPrompt = null; const btn = $('install-btn'); if (btn) btn.style.display = 'none'; }

function renderDeckSelect(preferCustom = false, profileDeckId) {
  const el = $('deck-select');
  const priorId = lobbyDecks[selectedDeckIdx]?.id;
  lobbyDecks = buildLobbyDecks();
  const preferred = lobbyDecks.findIndex(deck => deck.id === (profileDeckId || priorId));
  if (preferred >= 0) selectedDeckIdx = preferred;
  if (!lobbyDecks.length) { el.innerHTML = '<div style="color:var(--red);font-size:.8rem">No decks available. Build a deck first or make sure data.js is loaded.</div>'; return; }
  if (preferCustom) {
    const idx = lobbyDecks.findIndex(d => d.source === 'custom');
    if (idx >= 0) selectedDeckIdx = idx;
  }
  selectedDeckIdx = Math.min(selectedDeckIdx, Math.max(0, lobbyDecks.length - 1));
  el.replaceChildren(...lobbyDecks.map((d, i) => {
    const report = CTFDeckUtils.validateDeck(d.deck, CTF_CARDS);
    const classes = `${i === selectedDeckIdx ? ' selected' : ''}${report.ok ? '' : ' invalid'}`;
    const status = report.ok
      ? `Ready · Main ${report.stats.main} · Fusion ${report.stats.fusion}`
      : `Blocked · ${report.errors[0]}`;
    const option = document.createElement('div');
    option.className = `deck-opt${classes}`;
    option.setAttribute('role', 'button');
    option.setAttribute('aria-pressed', String(i === selectedDeckIdx));
    option.tabIndex = 0;
    option.addEventListener('click', () => {
      const restoreFocus = document.activeElement === option;
      selectDeck(i);
      if (restoreFocus) el.children[i]?.focus();
    });
    const details = document.createElement('div');
    for (const [key, value] of [['name', d.name], ['desc', d.desc], ['meta', status]]) {
      const field = document.createElement('div');
      field.className = `deck-opt-${key}`;
      field.textContent = value;
      details.append(field);
    }
    option.append(details);
    return option;
  }));
}
function selectDeck(i) { selectedDeckIdx = i; loadSettings();
updateWatchModeButton();
renderDeckSelect();
if (lastRoomCode && $('join-input')) $('join-input').value = lastRoomCode; }
function selectedDeckEntry(){ return lobbyDecks[selectedDeckIdx] || null; }
function selectedDeckPayload(){ const entry = selectedDeckEntry(); return entry ? CTFDeckUtils.normalizeDeck(entry.deck) : null; }
function selectedDeckCheck(){ const deck = selectedDeckPayload(); return deck ? CTFDeckUtils.validateDeck(deck, CTF_CARDS) : { ok:false, errors:['No deck selected.'] }; }

function createRoom() {
  const check = selectedDeckCheck();
  if (!check.ok) { $('create-status').textContent = check.errors[0]; $('create-status').className = 'lb-status err'; return; }
  $('create-btn').disabled = true;
  $('create-status').textContent = 'Creating room...';
  $('create-status').className = 'lb-status';

  net?.disconnect();GS=null;awaitingActionAck=false;rematchRequested=false;opponentRematchRequested=false;
  isVsAIMode=isVsAITutorialMode=isHotSeatMode=isSandboxMode=tutorialActive=false;
  net = new CTFFriendNet(
    (isHost) => { myPlayer=isHost?0:1; $('create-status').textContent = 'Opponent connected! Starting...'; $('create-status').className = 'lb-status ok'; $('net-state').textContent = 'Connected'; $('net-state').className = 'net-pill ok'; if(GS)commitAuthoritativeState();else setTimeout(startGame, 300); },
    (data) => handleNetData(data),
    () => { showToast('Opponent disconnected.'); markDisconnected(); },
    (err) => { $('create-status').textContent = err; $('create-status').className = 'lb-status err'; $('create-btn').disabled = false; }
  );

  net.createRoom().then(code => {
    $('room-code').textContent = code;
    $('room-code').style.display = 'block';
    $('room-link').href=net.getShareUrl();$('room-link').hidden=false;$('copy-room-link').hidden=false;
    localStorage.setItem('ctf:lastRoomCode', code);
    $('net-state').textContent = 'Waiting'; $('net-state').className = 'net-pill warn';
    $('create-status').textContent = 'Waiting for opponent...';
    $('create-status').className = 'lb-status';
    myPlayer = 0;
  }).catch(e => {
    $('create-status').textContent = 'Error: ' + e.message;
    $('create-status').className = 'lb-status err';
    $('create-btn').disabled = false;
  });
}

function joinRoom() {
  const code = $('join-input').value.trim() || lastRoomCode;
  if (code.length < 4) { $('join-status').textContent = 'Enter a valid room code.'; $('join-status').className = 'lb-status err'; return; }
  const check = selectedDeckCheck();
  if (!check.ok) { $('join-status').textContent = check.errors[0]; $('join-status').className = 'lb-status err'; return; }

  $('join-btn').disabled = true;
  $('join-status').textContent = 'Connecting...';
  $('join-status').className = 'lb-status';

  net?.disconnect();awaitingActionAck=false;
  isVsAIMode=isVsAITutorialMode=isHotSeatMode=isSandboxMode=tutorialActive=false;
  net = new CTFFriendNet(
    (isHost) => { myPlayer=isHost?0:1; $('join-status').textContent = 'Connected! Waiting for host to start...'; $('join-status').className = 'lb-status ok'; $('net-state').textContent = 'Connected'; $('net-state').className = 'net-pill ok'; if(isHost&&GS)commitAuthoritativeState();else if(!isHost)net.send({type:'requestState'}); },
    (data) => handleNetData(data),
    () => { showToast('Host disconnected.'); markDisconnected(); },
    (err) => { $('join-status').textContent = err; $('join-status').className = 'lb-status err'; $('join-btn').disabled = false; }
  );

  myPlayer = 1;
  if (code) localStorage.setItem('ctf:lastRoomCode', code);
  net.joinRoom(code).catch(e => {
    $('join-status').textContent = 'Error: ' + e.message;
    $('join-status').className = 'lb-status err';
    $('join-btn').disabled = false;
  });
}

// ═══ START GAME ═══
function startGame() {
  const myDeck = selectedDeckPayload();
  const check = selectedDeckCheck();
  if (!myDeck || !check.ok) {
    showToast(check.errors ? check.errors[0] : 'Selected deck is invalid.');
    return;
  }
  if (net && net.isHost) {
    window._hostDeck = myDeck;
    net.send({ type: 'requestDeck' });
  }
  if (net && !net.isHost) {
    net.send({ type: 'deckChoice', deck: myDeck });
  }
  if (net && net.isHost) {
    window._hostDeck = myDeck;
    return;
  }
}

function initGame(p1Deck, p2Deck) {
  localDuelCues?.reset();
  walkthroughReview = null;
  localDuelWindowMatch += 1;
  localChainWasOpen = false;
  closeCardText();
  const prepare = deck => Object.assign(CTFDeckUtils.normalizeDeck(deck), {
    fixedOpeningHand: Array.isArray(deck?.fixedOpeningHand) ? deck.fixedOpeningHand.slice() : [],
    fixedOrder: deck?.fixedOrder === true,
    noShuffle: deck?.noShuffle === true,
    tutorial: deck?.tutorial === true
  });
  const left = prepare(p1Deck), right = prepare(p2Deck);
  const currentPractice = p1Deck === forgePractice?.deck ? forgePractice : null;
  forgePractice = currentPractice;
  window.CTF_FORGE_PRACTICE?.use(currentPractice);
  GS = createGameState(left, right);
  GS.deckMeta = { p1: left, p2: right };
  $('lobby').style.display = 'none';
  $('game').style.display = 'grid';
  $('my-num').textContent = myPlayer + 1;
  $('opp-num').textContent = (1 - myPlayer) + 1;
  $('my-deck-name').textContent = myPlayer === 0 ? GS.deckMeta.p1.name : GS.deckMeta.p2.name;
  $('opp-deck-name').textContent = myPlayer === 0 ? GS.deckMeta.p2.name : GS.deckMeta.p1.name;
  executePhaseAuto(GS);
  updateStateHashNotice();
  clearDisconnectState();
  lastResultCardSig = '';
  hideResultCard();
  $('game-over')?.classList.remove('show');
  renderAll();
}

// ═══ NETWORKING ═══

function showIllegal(msg) {
  const el = $('illegal-panel');
  if (!el) return;
  el.textContent = '⚠ ' + msg;
  el.style.display = 'block';
  console.warn('[CTF:Illegal]', msg);
  if (GS) addLog(GS, `[DEBUG] Illegal action warning: ${msg}`);
  setTimeout(() => { if (el.textContent === '⚠ ' + msg) el.style.display = 'none'; }, 6000);
}

function markDisconnected() {
  const el = $('net-state');
  if (el) { el.textContent = 'Disconnected'; el.className = 'net-pill err'; }
  const btn = $('reconnect-btn');
  if (btn) btn.style.display = '';
  renderLocalDuelWindows();
}

function clearDisconnectState() {
  const el = $('net-state');
  if (el) { el.textContent = 'Connected'; el.className = 'net-pill ok'; }
  const btn = $('reconnect-btn');
  if (btn) btn.style.display = 'none';
}

function updateStateHashNotice() {
  if (!GS || typeof computeStateHash !== 'function') return;
  const current = computeStateHash(GS);
  lastStateHash = current;
}

function applyActionLocal(action, expectedPlayer = null) {
  if (!GS) return { ok:false, msg:'Game not initialized.' };
  if (!action || typeof action.type !== 'string' || GS.gameOver) return {ok:false,msg:'No command is available.'};
  if (expectedPlayer !== null) {
    const actor = action.player ?? action.attacker ?? expectedPlayer;
    const seat = GS.waitingForResponse ? GS.currentResponder : GS.activePlayer;
    if (actor !== expectedPlayer || seat !== expectedPlayer) return {ok:false,msg:'This command does not belong to your seat or response window.'};
    if (GS.waitingForResponse && !['passChain','queueConcealedResponse'].includes(action.type)) return {ok:false,msg:'Resolve the response window first.'};
  }
  let result = { ok:true, msg:'' };
  switch (action.type) {
    case 'normalSummon': result = normalSummon(GS, action.player, action.handIdx, action.zone, action.position, action.tributeZones); break;
    case 'setCatalyst': result = setCatalyst(GS, action.player, action.handIdx, action.zone); break;
    case 'setTrick': result = setTrick(GS, action.player, action.handIdx, action.zone); break;
    case 'changePosition': result = changePosition(GS, action.player, action.zone); break;
    case 'attack': result = declareAttack(GS, action.attacker, action.attackerZone, action.defender, action.defenderZone); break;
    case 'advancePhase': result = advancePhase(GS) || { ok:true, msg:'' }; break;
    case 'drawPhaseClick': result = (typeof handleDrawPhaseClick === 'function') ? handleDrawPhaseClick(GS) : { ok:false, msg:'Not loaded.' }; break;
    case 'resolutionFlipPosition': result = (typeof changeCatalystPositionInResolution === 'function') ? changeCatalystPositionInResolution(GS, action.player ?? GS.activePlayer, action.zoneIdx) : { ok:false, msg:'Not loaded.' }; break;
    case 'endPhaseAction': result = endPhaseAction(GS, action.player, action.action, action.sacrificeZone, action.targetIdx); break;
    case 'discardForHandLimit': result = discardForHandLimit(GS, action.player, action.handIdx); break;
    case 'activatePalmTrick': result = activatePalmTrick(GS, action.player, action.handIdx, action.manual); break;
    case 'activateSetPalmTrick': result = activateSetPalmTrick(GS, action.player, action.zone, action.manual); break;
    case 'activateSetFieldTrick': result = activateSetFieldTrick(GS, action.player); break;
    case 'placeLibraScale': result = placeLibraScale(GS, action.player, action.handIdx, action.zone); break;
    case 'libraSummon': result = libraSummon(GS, action.player, action.handIdxs, action.zoneIdxs); break;
    case 'fusionSummon': result = fusionSummon(GS, action.player, action.fusionDeckIdx, action.zone); break;
    case 'fusionSummonDetailed': result = fusionSummonDetailed(GS, action.player, action.fusionDeckIdx, action.zone, action.fieldIdxs, action.handIdxs, action.removeMode, action.manual); break;
    case 'queueQuickPalmResponse': result = queueQuickPalmResponse(GS,action.player,action.handIdx); break;
    case 'queueConcealedResponse': result = queueConcealedResponse(GS, action.player, action.zone, action.manual); break;
    case 'resolveAnmChoice': result = resolveAnmChoice(GS, action.player, action.value); break;
    case 'activateUltimatePrice': result = activateUltimatePrice(GS, action.player, action.zone); break;
    case 'toolboxIgnition': result = activateToolboxIgnition(GS, action.player, action.handIdx); break;
    case 'activateRoadToGreatness': result = activateRoadToGreatnessSearch(GS, action.player, action.payload); break;
    case 'activateAceCopy': result = activateAceCopyAbility(GS, action.player, action.targetPlayer, action.targetZone); break;
    case 'activateCatalystEffect': result = activateCatalystEffect(GS, action.player, action.zone, action.effectTag, action.manual); break;
    case 'specialSummonSerpent': result = specialSummonSerpent(GS, action.player, action.handIdx, action.zone, action.voidIdxs); break;
    case 'passChain': result = passChain(GS, action.player); break;
    default: result = { ok:false, msg:'Unknown action type.' };
  }
  renderAll();
  updateStateHashNotice();
  return result || { ok:true, msg:'' };
}

function commitAuthoritativeState() {
  if (!GS || !net || !net.isHost) return;
  const hash = (typeof computeStateHash === 'function') ? computeStateHash(GS) : '';
  lastStateHash = hash;
  net.send({ type: 'authoritativeState', state: serializeState(GS), hash });
}

function requestAction(action) {
  if (!net) {
    const result = applyActionLocal(action);
    if (!result.ok && result.msg) { showIllegal(result.msg); showToast(result.msg); }
    return result;
  }
  if (awaitingActionAck) return { ok:false, msg:'Waiting for previous action to resolve.' };
  if (!net.connected && !net.peerNet) return {ok:false,msg:'Wait for the other player to reconnect.'};
  if (net.isHost) {
    const result = applyActionLocal(action);
    if (!result.ok) { showIllegal(result.msg || 'Illegal action.'); return result; }
    commitAuthoritativeState();
    return result;
  }
  awaitingActionAck = true;
  $('net-state').textContent = 'Syncing'; $('net-state').className = 'net-pill warn';
  net.send({ type: 'actionRequest', action });
  return { ok:true, pending:true };
}

function attemptReconnect() {
  const code = localStorage.getItem('ctf:lastRoomCode') || '';
  if (!code) return showToast('No saved room code to reconnect.');
  if (!$('join-input').value.trim()) $('join-input').value = code;
  pendingReconnect = true;
  console.log('[CTF:Reconnect] Attempting reconnect to room:', code, 'myPlayer:', myPlayer, 'GS exists:', !!GS, 'hash:', lastStateHash);
  if (GS) addLog(GS, `[DEBUG] Reconnect attempt to room ${code}. Current hash: ${lastStateHash}.`);
  showToast('Trying to reconnect...');
  joinRoom();
}

function requestRematch() {
  if (!net) return showToast('Rematch is for online matches only.');
  if(!GS?.gameOver)return showToast('Finish this match before requesting a rematch.');
  rematchRequested = true;
  $('rematch-btn')?.style && ($('rematch-btn').style.display = 'none');
  console.log('[CTF:Rematch] Rematch requested. isHost:', net?.isHost, 'turn:', GS?.turn, 'winner:', GS?.winner);
  if (GS) addLog(GS, `[DEBUG] Rematch requested by P${myPlayer+1}. Previous winner: P${(GS.winner ?? -1)+1}.`);
  net.send({ type: 'rematchRequest' });
  if(net.isHost && opponentRematchRequested){const decks=GS.deckMeta;rematchRequested=opponentRematchRequested=false;initGame(decks.p1,decks.p2);commitAuthoritativeState();}
  showToast('Rematch request sent.');
}

function handleNetData(data) {
  if (!data || !data.type) return;

  switch (data.type) {
    case 'transportError':
      awaitingActionAck=false;markDisconnected();showToast(data.message||'Connection interrupted. Reconnect to recover the match.');
      break;
    case 'requestState': if(net.isHost){if(GS)commitAuthoritativeState();else startGame();} break;
    case 'requestDeck': {
      const deck = selectedDeckPayload();
      const check = selectedDeckCheck();
      if (!deck || !check.ok) {
        $('join-status').textContent = (check.errors && check.errors[0]) || 'Deck invalid.';
        $('join-status').className = 'lb-status err';
        return;
      }
      net.send({ type: 'deckChoice', deck });
      break;
    }
    case 'deckChoice':
      if(net.isHost&&GS){commitAuthoritativeState();break;}
      if (net.isHost && window._hostDeck) {
        const p1Deck = window._hostDeck;
        const p2Deck = CTFDeckUtils.normalizeDeck(data.deck);
        const hostCheck = CTFDeckUtils.validateDeck(p1Deck, CTF_CARDS);
        const guestCheck = CTFDeckUtils.validateDeck(p2Deck, CTF_CARDS);
        if (!hostCheck.ok || !guestCheck.ok) {
          const msg = !hostCheck.ok ? hostCheck.errors[0] : guestCheck.errors[0];
          $('create-status').textContent = msg;
          $('create-status').className = 'lb-status err';
          return;
        }
        initGame(p1Deck, p2Deck);
        commitAuthoritativeState();
      }
      break;
    case 'resumeState':
      myPlayer=data.role==='host'?0:1;
    case 'initGame':
    case 'authoritativeState': {
      GS = deserializeState(data.state);
      $('lobby').style.display = 'none';
      $('game').style.display = 'grid';
      $('my-num').textContent = myPlayer + 1;
      $('opp-num').textContent = (1 - myPlayer) + 1;
      if (GS.deckMeta) { $('my-deck-name').textContent = myPlayer === 0 ? GS.deckMeta.p1.name : GS.deckMeta.p2.name; $('opp-deck-name').textContent = myPlayer === 0 ? GS.deckMeta.p2.name : GS.deckMeta.p1.name; }
      const incomingHash = data.hash || (typeof computeStateHash === 'function' ? computeStateHash(GS) : '');
      const receivedHash = (typeof computeStateHash === 'function') ? computeStateHash(GS) : incomingHash;
      if (incomingHash && receivedHash !== incomingHash) {
        showIllegal(`Desync detected. Resynced to host state (${incomingHash}).`);
        $('net-state').textContent = 'Resynced'; $('net-state').className = 'net-pill warn';
      } else {
        clearDisconnectState();
      }
      awaitingActionAck = false;
      lastStateHash = incomingHash;
      renderAll();
      break;
    }
    case 'actionRequest':
      if (net.isHost) {
        const snapshot = serializeState(GS);
        let result;try{result=applyActionLocal(data.action,1);}catch{result={ok:false,msg:'Invalid game command.'};}
        if (!result.ok) {
          GS = deserializeState(snapshot);
          net.send({ type: 'actionRejected', msg: result.msg || 'Illegal action.' });
          commitAuthoritativeState();
          renderAll();
          break;
        }
        commitAuthoritativeState();
      }
      break;
    case 'actionRejected':
      awaitingActionAck = false;
      $('net-state').textContent = 'Rejected'; $('net-state').className = 'net-pill err';
      showIllegal(data.msg || 'Illegal action rejected by host.');
      showToast(data.msg || 'Illegal action rejected by host.');
      break;
    case 'stateHash':
      if (GS && typeof computeStateHash === 'function') {
        const localHash = computeStateHash(GS);
        if (data.hash && localHash !== data.hash) {
          showIllegal(`Desync flagged. Local ${localHash} vs host ${data.hash}.`);
          $('net-state').textContent = 'Desync'; $('net-state').className = 'net-pill err';
        }
      }
      break;
    case 'rematchRequest':
      if(!GS?.gameOver)break;
      opponentRematchRequested=true;
      $('rematch-btn')?.style && ($('rematch-btn').style.display = '');
      showToast('Opponent wants a rematch. Press Rematch to restart.');
      if (rematchRequested && net.isHost && GS && GS.deckMeta) {
        initGame(GS.deckMeta.p1, GS.deckMeta.p2);
        commitAuthoritativeState();
        rematchRequested = opponentRematchRequested = false;
      }
      break;
  }
}

function sendAction(action) {
  // UI handlers have already executed the command. Never execute it a second time.
  if (!net) { updateStateHashNotice(); return {ok:true}; }
  if (net.isHost) { commitAuthoritativeState(); return {ok:true}; }
  return requestAction(action);
}

function syncState() {
  if (!net || !GS) return;
  if (net.isHost) {
    commitAuthoritativeState();
  } else {
    net.send({ type: 'requestState' });
  }
}

function applyAction(action) {
  return applyActionLocal(action);
}

function openChoiceModal(title, subtitle, items, onChoose) {
  choiceModalHandler = onChoose;
  $('choice-title').textContent = title;
  $('choice-sub').textContent = subtitle || '';
  $('choice-list').innerHTML = items.map((rawItem, idx) => { const item = sanitizeChoiceItemForWatchMode(rawItem, idx); return `
    <button class="choice-item" onclick="pickChoiceItem(${idx})">
      <strong>${escapePlayHtml(item.label)}</strong>
      ${item.meta ? `<small>${escapePlayHtml(item.meta)}</small>` : ''}
      ${item.tag ? `<span class="choice-tag">${escapePlayHtml(item.tag)}</span>` : ''}
    </button>`; }).join('');
  $('choice-modal').classList.add('show');
}
function closeChoiceModal() { $('choice-modal').classList.remove('show'); choiceModalHandler = null; }
function pickChoiceItem(idx) { if (typeof choiceModalHandler === 'function') choiceModalHandler(idx); }

function openInfoModal(title, subtitle, bodyHtml) {
  choiceModalHandler = null;
  $('choice-title').textContent = title;
  $('choice-sub').textContent = subtitle || '';
  $('choice-list').innerHTML = `<div class="choice-static">${bodyHtml}</div>`;
  $('choice-modal').classList.add('show');
}
function getCardPlayabilityInfo(cardOrId) {
  const card = typeof cardOrId === 'string' ? getCard(cardOrId) : cardOrId;
  if (!card) return null;
  return window.CTF_CARD_PLAYABILITY?.byId?.[card.id] || null;
}
function cardNeedsManualEffectAssist(cardOrId) {
  const info = getCardPlayabilityInfo(cardOrId);
  return !!info && info.status === 'manual';
}
function cardHasNormalCatalystRuntimeSupport(cardOrId) {
  const info = getCardPlayabilityInfo(cardOrId);
  return !!info && info.status === 'auto' && /(no-effect \/ normal catalyst|normal catalyst runtime support|no-effect card runtime support)/i.test(String(info.reason || ''));
}
function getCurrentEffectInfoCard() {
  if (!GS) return null;
  if (selectedHandIdx >= 0) {
    const id = GS.players[myPlayer]?.hand?.[selectedHandIdx];
    const card = getCard(id);
    return card ? { card, source:`Hand #${selectedHandIdx + 1}` } : null;
  }
  if (selectedFieldZone) {
    const me = GS.players[myPlayer];
    if (selectedFieldZone.type === 'cat') {
      const slot = me.catalysts[selectedFieldZone.zone];
      const card = slot ? getCard(slot.cardId) : null;
      return card ? { card, source:`Your Catalyst Zone C${selectedFieldZone.zone + 1}` } : null;
    }
    if (selectedFieldZone.type === 'trick') {
      const slot = me.tricks[selectedFieldZone.zone];
      const card = slot ? getCard(slot.cardId) : null;
      return card ? { card, source:`Your ${backRowZone(selectedFieldZone.zone).label}` } : null;
    }
    if (selectedFieldZone.type === 'field') {
      const slot = me.fieldTrick;
      const card = slot ? getCard(slot.cardId) : null;
      return card ? { card, source:'Your Field Trick Zone' } : null;
    }
  }
  return null;
}
function showCurrentCardEffectInfo() {
  const ctx = getCurrentEffectInfoCard();
  if (!ctx || !ctx.card) return showToast('Select a card first.');
  if (ctx.card.practiceNote) {
    const content = [displayCardName(ctx.card), ctx.card.practiceNote, ctx.card.printedText]
      .map(escapePlayHtml).join('<br><br>');
    return openInfoModal('Private Forge Card', ctx.card.cardType, content);
  }
  const info = getCardPlayabilityInfo(ctx.card) || { status:'manual', reason:'Printed effect reference.' };
  const isNormalCatalystSupport = cardHasNormalCatalystRuntimeSupport(ctx.card);
  const heading = info.status === 'manual'
    ? 'Printed Effect / Manual Resolve'
    : (isNormalCatalystSupport ? 'Normal Catalyst / No-Effect Support' : 'Printed Effect Reference');
  const support = info.status === 'manual'
    ? 'This card is playable in beta, but its printed effect may still need manual resolution or judge-style handling.'
    : (isNormalCatalystSupport
      ? 'This card is fully supported as a Normal Catalyst / no-effect runtime card in beta.'
      : `Runtime support: ${String(info.status || 'reference').toUpperCase()}.`);
  const body = `<strong>${ctx.card.name}</strong>${ctx.source}<br><br>${support}<br><br>${String(ctx.card.desc || 'No effect text on this card.').replace(/</g,'&lt;').replace(/>/g,'&gt;')}`;
  openInfoModal(heading, ctx.card.cardType || 'Card', body);
}

function isPalmNeedingManualChoice(card) {
  return card?.id === 'anm-003-phoenixsoul' || Boolean(getEquipPalmSpec(card));
}

function chooseForgeTrickTarget(card, onReady) {
  if (!card.practiceEffect) return showToast(card.practiceNote);
  const targets = GS.players[myPlayer].catalysts.flatMap((slot, zone) => (
    slot && !slot.faceDown ? [{ zone, cardId:slot.cardId }] : []
  ));
  if (!targets.length) return showToast('Place a face-up Catalyst you control before activating this Trick.');
  openChoiceModal(displayCardName(card), 'Choose one face-up Catalyst you control.', targets.map(target => ({
    label: `C${target.zone + 1} — ${displayCardName(getCard(target.cardId))}`
  })), index => {
    const target = targets[index];
    closeChoiceModal();
    onReady({targetZone:target.zone, targetCardId:target.cardId});
  });
}

function preparePalmActivation(card, sourceCtx, onReady) {
  if (card?.practiceNote) return chooseForgeTrickTarget(card, onReady);
  if (getEquipPalmSpec(card)) {
    const zones = getEquipPalmTargets(GS, myPlayer, card);
    if (!zones.length) return showToast('Choose a legal face-up Catalyst for this Equip Trick.');
    const player = GS.players[getEquipTargetSeat(myPlayer, card)];
    return openChoiceModal(displayCardName(card), 'Choose one face-up Catalyst to equip.', zones.map(zone => ({
      label: `C${zone + 1} — ${displayCardName(getCard(player.catalysts[zone].cardId))}`
    })), index => {
      closeChoiceModal();
      onReady({targetZone:zones[index]});
    });
  }
  if (!card || !isPalmNeedingManualChoice(card)) return onReady(null);
  const me = GS.players[myPlayer];
  const name = String(card.name || '').toLowerCase();

  if (name === 'phoenix soul') {
    const fireVoid = me.void.map((id, idx) => ({ idx, card: getCard(id) })).filter(x => x.card && x.card.cardType === 'Catalyst' && cardHasAlignment(x.card, 'Fire'));
    const modes = [
      { mode: 'double', label: 'Double FIRE Pressure', meta: 'Pay 2000 Chi. Double your FIRE Catalysts until End Phase.' },
      { mode: 'revive', label: 'Revive from Void', meta: 'Pay 1000 Chi. Special Spawn 1 FIRE Catalyst from your Void.' }
    ].filter(x => x.mode !== 'revive' || fireVoid.length > 0);
    if (!modes.length) return onReady(null);
    return openChoiceModal('Phoenix Soul', 'Choose which effect to use.', modes.map(x => ({ label: x.label, meta: x.meta })), (pickIdx) => {
      const chosen = modes[pickIdx];
      closeChoiceModal();
      if (chosen.mode === 'double') return onReady({ mode: 'double' });
      openChoiceModal('Phoenix Soul', 'Choose a FIRE Catalyst in your Void to revive.', fireVoid.map(x => ({ label: x.card.name, meta: `Void #${x.idx + 1} · Pressure ${x.card.pr || 0} / ${x.card.cp || 0}` })), (voidPickIdx) => {
        closeChoiceModal();
        onReady({ mode: 'revive', voidIdx: fireVoid[voidPickIdx].idx });
      });
    });
  }

  onReady(null);
}

function prepareConcealedResponse(card, zoneIdx, onReady) {
  if (card?.practiceNote) return chooseForgeTrickTarget(card, onReady);
  const me = GS.players[myPlayer];
  const name = String(card?.name || '').toLowerCase();
  if (name !== 'the chosen one') return onReady(null);
  const targets = me.deck.map((id, idx) => ({ idx, card: getCard(id) })).filter(x => x.card && x.card.cardType === 'Catalyst' && !/can only be special spawned|can only be spawned by/i.test(String(x.card.desc || '')));
  if (!targets.length) return onReady(null);
  openChoiceModal('The Chosen One', 'Choose the Deck Catalyst to Special Spawn if this resolves.', targets.map(x => ({ label: x.card.name, meta: `Deck #${x.idx + 1} · Pressure ${x.card.pr || 0} / ${x.card.cp || 0}` })), (pickIdx) => {
    closeChoiceModal();
    onReady({ deckIdx: targets[pickIdx].idx, zoneIdx });
  });
}

function promptTributeSelectionByLevelSum(requiredTotal, onDone) {
  const me = GS.players[myPlayer];
  const candidates = me.catalysts.map((slot, zone) => slot ? { zone, slot, card: getCard(slot.cardId) } : null).filter(Boolean);
  if (!candidates.length) return showToast('No Catalysts available to tribute.');
  const chosen = [];
  const totalLevel = () => chosen.reduce((sum, zone) => sum + Number(getCard(me.catalysts[zone]?.cardId)?.level || 0), 0);
  function askNext() {
    const remaining = candidates.filter(c => !chosen.includes(c.zone));
    if (!remaining.length) return onDone(chosen.slice());
    const title = `Choose Tribute — Total Levels ${totalLevel()} / ${requiredTotal}`;
    openChoiceModal(title, 'Pick another tribute. When the total is high enough, you can finish.', remaining.map(c => ({ label: `Zone C${c.zone + 1} — ${c.card?.name || 'Unknown'}`, meta: `Lv ${c.card?.level || 0} · ${posLabel(c.slot.position)}` })), (pickIdx) => {
      chosen.push(remaining[pickIdx].zone);
      closeChoiceModal();
      if (totalLevel() >= requiredTotal) {
        openChoiceModal('Finish Tribute Selection?', `Current total Levels: ${totalLevel()}.`, [
          { label: 'Finish', meta: `Use ${chosen.length} tribute(s)` },
          { label: 'Add More', meta: 'Select another Catalyst' }
        ], (doneIdx) => {
          closeChoiceModal();
          if (doneIdx === 0) onDone(chosen.slice()); else askNext();
        });
      } else askNext();
    });
  }
  askNext();
}

function promptSerpentVoidSelection(onDone) {
  const me = GS.players[myPlayer];
  const candidates = me.void.map((id, idx) => ({ idx, card: getCard(id) })).filter(x => x.card && x.card.cardType === 'Catalyst');
  if (candidates.length < 4) return showToast('Need at least 4 Catalyst cards in your Void for Serpent.');
  const chosen = [];
  function countAlign(list, align) {
    return list.reduce((n, idx) => {
      const c = getCard(me.void[idx]);
      return n + (c && cardHasAlignment(c, align) ? 1 : 0);
    }, 0);
  }
  function askNext() {
    const remaining = candidates.filter(c => !chosen.includes(c.idx));
    openChoiceModal(`Serpent Materials ${chosen.length}/4`, 'Choose 4 Void Catalysts total. You need at least 2 EARTH and 2 WIND among them.', remaining.map(c => ({ label: c.card.name, meta: `Void #${c.idx + 1} · ${c.card.alignment || 'No Alignment'} · Lv ${c.card.level || 0}` })), (pickIdx) => {
      chosen.push(remaining[pickIdx].idx);
      closeChoiceModal();
      if (chosen.length >= 4) {
        const earth = countAlign(chosen, 'Earth');
        const wind = countAlign(chosen, 'Wind');
        if (earth >= 2 && wind >= 2) onDone(chosen.slice());
        else showToast(`Current Serpent pick is invalid: EARTH ${earth}, WIND ${wind}. Pick again.`), promptSerpentVoidSelection(onDone);
      } else askNext();
    });
  }
  askNext();
}

function startToolboxIgnition() {
  const me = GS.players[myPlayer];
  const equips = me.hand.map((id, idx) => ({ idx, card: getCard(id) })).filter(x => x.card && x.card.cardType === 'Palm Trick' && /equip/i.test(String(x.card.sub || '')));
  if (!equips.length) return showToast('No Equip Palm Trick is in your hand for Toolbox.');
  openChoiceModal('Toolbox', 'Choose an Equip Palm Trick from your hand to shuffle into your Deck.', equips.map(x => ({ label: x.card.name, meta: `Hand #${x.idx + 1}`, sensitive:true, hiddenLabel:'Equip Palm Trick', hiddenMeta:`Hand #${x.idx + 1}` })), (pickIdx) => {
    const handIdx = equips[pickIdx].idx;
    closeChoiceModal();
    const result = activateToolboxIgnition(GS, myPlayer, handIdx);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type: 'toolboxIgnition', player: myPlayer, handIdx });
    renderAll();
  });
}

function startRoadToGreatnessSearch() {
  const player = GS.players[myPlayer];
  const available = getAnmActionOptions(GS,myPlayer).road;
  if (!available) return showToast('Road To Greatness needs two counters.');
  const targets = [
    ...(available.deck ? [{label:'Search Main Deck',payload:{source:'deck'}}] : []),
    ...available.void.map(idx => ({label:getCard(player.void[idx]).name,meta:'Void',payload:{source:'void',idx}}))
  ];
  if (!targets.length) return showToast('Choose an eligible Catalyst from the Deck or Void.');
  openChoiceModal('Road To Greatness','Remove two counters to add an eligible Catalyst to your hand.',targets,index=>{
    closeChoiceModal();
    const payload = targets[index].payload;
    const result = activateRoadToGreatnessSearch(GS,myPlayer,payload);
    if (!result.ok) return showToast(result.msg);
    sendAction({type:'activateRoadToGreatness',player:myPlayer,payload});
    renderAll();
  });
}

function startUseUltimatePrice() {
  const zones = getAnmActionOptions(GS,myPlayer).ultimate;
  if (!zones.length) return showToast('Ultimate Price needs 2500 Chi and a legal Special Spawn.');
  openChoiceModal('Ultimate Price','Choose a face-up Ultimate Price to activate.',zones.map(zone=>({label:backRowZone(zone).label})),index=>{
    closeChoiceModal();
    const zone = zones[index];
    const result = activateUltimatePrice(GS,myPlayer,zone);
    if (!result.ok) return showToast(result.msg);
    sendAction({type:'activateUltimatePrice',player:myPlayer,zone});
    renderAll();
  });
}

let lastAnmPrompt;
function openAnmEffectChoice() {
  const state = GS;
  const seat = myPlayer;
  const effect = getAnmChoice(state,seat);
  if (!effect) return;
  const instruction = state.pendingAnm[0];
  openChoiceModal(effect.title,effect.prompt,effect.options.map(item=>({...item,sensitive:true,hiddenLabel:'Eligible card'})),index=>{
    closeChoiceModal();
    if (GS !== state || GS.pendingAnm?.[0] !== instruction) return renderAll();
    const value = effect.options[index].value;
    const result = resolveAnmChoice(state,seat,value);
    if (!result.ok) return showToast(result.msg);
    sendAction({type:'resolveAnmChoice',player:seat,value});
    renderAll();
  });
}

function startUseAceCopy() {
  const targets = [];
  GS.players.forEach((pl, playerIdx) => {
    pl.catalysts.forEach((slot, zone) => {
      if (!slot || slot.faceDown) return;
      const card = getCard(slot.cardId);
      if (playerIdx === myPlayer && card?.id === 'anm-000-acethegreat') return;
      targets.push({ playerIdx, zone, card });
    });
  });
  if (!targets.length) return showToast('No Catalyst is available for Ace The Great to copy.');
  openChoiceModal('Ace The Great', 'Choose a field Catalyst for Ace The Great to copy.', targets.map(t => ({ label: `P${t.playerIdx + 1} C${t.zone + 1} — ${t.card?.name || 'Unknown'}`, meta: `Pressure ${t.card?.pr || 0} / ${t.card?.cp || 0}` })), (pickIdx) => {
    const pick = targets[pickIdx];
    closeChoiceModal();
    const result = activateAceCopyAbility(GS, myPlayer, pick.playerIdx, pick.zone);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type: 'activateAceCopy', player: myPlayer, targetPlayer: pick.playerIdx, targetZone: pick.zone });
    renderAll();
  });
}


function startUseCatalystAbility() {
  const options = getActivatableCatalystAbilities(GS, myPlayer) || [];
  if (!options.length) return showToast('No activatable Catalyst abilities are available right now.');
  openChoiceModal('Use Catalyst Ability', 'Choose a Catalyst ability to activate.', options.map(o => ({ label: `${o.card?.name || 'Unknown'} — C${o.zoneIdx + 1}`, meta: o.effect?.action || o.effect?.tag || 'Activated ability' })), (pickIdx) => {
    const pick = options[pickIdx];
    closeChoiceModal();
    const manual = null;
    const result = activateCatalystEffect(GS, myPlayer, pick.zoneIdx, pick.effect?.action || pick.effect?.tag, manual);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type: 'activateCatalystEffect', player: myPlayer, zone: pick.zoneIdx, effectTag: pick.effect?.action || pick.effect?.tag, manual });
    renderAll();
  });
}

function promptTributeSelection(requiredTributes, onDone) {
  const me = GS.players[myPlayer];
  const candidates = me.catalysts.map((c, i) => c ? { zone: i, card: getCard(c.cardId), pos: c.position } : null).filter(Boolean);
  let chosen = [];
  function askNext() {
    const remaining = candidates.filter(c => !chosen.includes(c.zone));
    openChoiceModal(
      `Choose Tribute ${chosen.length + 1} of ${requiredTributes}`,
      'Select the Catalyst you want to send to the Void as Tribute.',
      remaining.map(c => ({ label: `Zone C${c.zone + 1} — ${c.card ? c.card.name : 'Unknown'}`, meta: `${posLabel(c.pos)} · ${c.card ? `Lv ${c.card.level || 0} · ${c.card.pr || 0}/${c.card.cp || 0}` : ''}` })),
      (pickIdx) => {
        chosen.push(remaining[pickIdx].zone);
        if (chosen.length >= requiredTributes) { closeChoiceModal(); onDone(chosen); } else { askNext(); }
      }
    );
  }
  askNext();
}

function promptEndPhaseAction(action) {
  const eligible = getEligibleCatalysts(GS, myPlayer);
  if (!eligible.length) { showToast('No eligible Catalysts to sacrifice.'); return; }
  const me = GS.players[myPlayer];
  openChoiceModal(
    'Choose Sacrifice',
    'Pick the Catalyst to sacrifice for this End Phase action.',
    eligible.map(zone => { const slot = me.catalysts[zone]; const card = slot ? getCard(slot.cardId) : null; return { label: `Zone C${zone + 1} — ${card ? card.name : 'Unknown'}`, meta: `${slot ? posLabel(slot.position) : ''} · ${card ? `Lv ${card.level || 0} · ${card.pr || 0}/${card.cp || 0}` : ''}`, tag: action.toUpperCase() }; }),
    (pickIdx) => {
      const sacrificeZone = eligible[pickIdx];
      closeChoiceModal();
      if (action === 'extraction' || action === 'rescue') return promptBoxTarget(action, sacrificeZone);
      if (action === 'destroyTrick') return promptDestroyTrickTarget(sacrificeZone);
    }
  );
}

function promptBoxTarget(action, sacrificeZone) {
  const rescue = action === 'rescue';
  const title = rescue ? 'Rescue' : 'Extraction';
  const boxLabel = rescue ? 'the opponent’s Box' : 'your Box';
  const duel = GS;
  const player = myPlayer;
  const boxPlayer = rescue ? 1 - player : player;
  const box = duel.players[boxPlayer].box;
  const targets = getEligibleBoxTargets(duel, player, action);
  if (!targets.length) return showToast(`No eligible Catalyst in ${boxLabel}.`);
  openChoiceModal(
    `Choose ${title} Target`,
    rescue ? 'Choose a Catalyst you own.' : 'Choose a captured Catalyst your opponent owns.',
    targets.map(index => {
      const card = getCard(box[index]);
      return { label: card.name, meta: `Box Slot ${index + 1} · ${card.cardType} · ${card.set || ''}` };
    }),
    async (pickIdx) => {
      const targetIdx = targets[pickIdx];
      const cardId = box[targetIdx];
      closeChoiceModal();
      const verb = rescue ? 'Rescue' : 'Extract';
      if (!await ctfConfirm(`${verb} ${getCard(cardId).name} from ${boxLabel}?`, `Confirm ${title}`)) return;
      if (GS !== duel || myPlayer !== player || duel.players[boxPlayer].box[targetIdx] !== cardId) {
        return showToast('The Box changed. Choose the target again.');
      }
      const result = endPhaseAction(duel, player, action, sacrificeZone, targetIdx);
      if (!result.ok) return showToast(result.msg);
      sendAction({ type: 'endPhaseAction', player, action, sacrificeZone, targetIdx });
      renderAll();
    }
  );
}

function promptDestroyTrickTarget(sacrificeZone) {
  const targets = [];
  const trickName = (slot, player) => shouldHidePrivateFaceDown(player, slot)
    ? 'Face-down card' : getCard(slot.cardId)?.name || 'Trick';
  GS.players.forEach((pl, player) => {
    if (pl.fieldTrick) targets.push({
      payload: {player, kind:'field'}, label:`P${player + 1} Field — ${trickName(pl.fieldTrick, player)}`, meta:'Field Trick'
    });
    pl.tricks.forEach((slot, zone) => {
      if (slot) targets.push({
        payload:{player, kind:'trick', zone}, label:`P${player + 1} ${backRowZone(zone).label} — ${trickName(slot, player)}`,
        meta:slot.faceDown ? 'Set Trick' : 'Trick'
      });
    });
  });
  if (!targets.length) return showToast('No Trick cards are on the field.');
  openChoiceModal(
    'Choose Trick Target',
    'Pick any Trick or Field Trick on the field to destroy.',
    targets,
    async (pickIdx) => {
      closeChoiceModal();
      const target = targets[pickIdx].payload;
      const label = targets[pickIdx].label || 'this Trick';
      if (!await ctfConfirm(`Destroy ${label}?`, 'Confirm Destroy')) return;
      const result = endPhaseAction(GS, myPlayer, 'destroyTrick', sacrificeZone, target);
      if (!result.ok) return showToast(result.msg);
      sendAction({ type: 'endPhaseAction', player: myPlayer, action: 'destroyTrick', sacrificeZone, targetIdx: target });
      renderAll();
    }
  );
}




function flipMyFieldTrick() {
  const result = activateSetFieldTrick(GS, myPlayer);
  if (!result.ok) return showToast(result.msg);
  sendAction({ type: 'activateSetFieldTrick', player: myPlayer });
  renderAll();
}

async function fieldSlotClick() {
  if (!GS || GS.gameOver) return;
  if (GS.activePlayer !== myPlayer || GS.phaseName !== 'action') return;
  const me = GS.players[myPlayer];
  const selected = selectedHandIdx >= 0 ? getCard(me.hand[selectedHandIdx]) : null;
  if (selected && selected.cardType === 'Field Trick') {
    const handIdx = selectedHandIdx;
    if (me.fieldTrick) {
      const current = getCard(me.fieldTrick.cardId);
      const ok = await ctfConfirm(isWatchModeEnabled() ? 'Replace the current Field Trick with your selected hidden card? The current Field Trick will be sent to the Void.' : `Replace ${current ? current.name : 'the current Field Trick'} with ${selected.name}? The current Field Trick will be sent to the Void.`, 'Replace Field Trick?');
      if (!ok) return;
    }
    const result = setTrick(GS, myPlayer, handIdx, -1);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type: 'setTrick', player: myPlayer, handIdx, zone: -1 });
    selectedHandIdx = -1;
    renderAll();
    return;
  }
  if (me.fieldTrick?.faceDown) {
    const card = getCard(me.fieldTrick.cardId);
    const ok = await ctfConfirm(getWatchSafeConfirmMessage(`Activate set Field Trick ${card ? card.name : ''}?`, 'Activate your set Field Trick?'), 'Activate Field Trick?');
    if (!ok) return;
    flipMyFieldTrick();
    return;
  }
  showToast('Select a Field Trick from your hand first, or flip your set Field Trick.');
}

function refreshInteractiveA11y() {
  document.querySelectorAll('.deck-opt,.choice-item,.hand-card,.zone,.field-slot,.log-filter,.act-btn,.lb-btn').forEach((el) => {
    if (!el.hasAttribute('tabindex') && !el.matches('button,input,select,textarea,a[href]')) el.setAttribute('tabindex', '0');
    if (!el.hasAttribute('role') && (el.classList.contains('deck-opt') || el.classList.contains('choice-item') || el.classList.contains('hand-card') || el.classList.contains('zone') || el.classList.contains('field-slot'))) el.setAttribute('role', 'button');
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;
  if (t.id === 'my-field-slot') { e.preventDefault(); fieldSlotClick(); return; }
  if (t.classList.contains('zone') || t.classList.contains('deck-opt') || t.classList.contains('choice-item') || t.classList.contains('hand-card') || t.classList.contains('log-filter')) {
    e.preventDefault();
    t.click();
  }
});

function startActivatePalm() {
  if (selectedHandIdx < 0) return showToast('Select a Palm Trick from your hand first.');
  const c = getCard(GS.players[myPlayer].hand[selectedHandIdx]);
  if (!c || c.cardType !== 'Palm Trick') return showToast('Selected card is not a Palm Trick.');
  const handIdx = selectedHandIdx;
  preparePalmActivation(c, { handIdx }, manual => playPalmFromHand(handIdx, manual));
}

function playPalmFromHand(handIdx, manual) {
  const result = activatePalmTrick(GS, myPlayer, handIdx, manual);
  if (!result.ok) return showToast(result.msg);
  sendAction({ type:'activatePalmTrick', player:myPlayer, handIdx, manual });
  selectedHandIdx = -1;
  renderAll();
}

function getSetPalmZones() {
  if (isZeroDegreesLockActive(GS)) return [];
  return GS.players[myPlayer].tricks.flatMap((slot, zone) =>
    slot?.faceDown && !slot.isLibra && slot.setTurn !== GS.turn && getCard(slot.cardId)?.cardType === 'Palm Trick' ? [zone] : []);
}

function startActivateSetPalm(zone) {
  if (!getSetPalmZones().includes(zone)) return showToast('Choose one of your set Palm Tricks.');
  const card = getCard(GS.players[myPlayer].tricks[zone].cardId);
  preparePalmActivation(card, { zoneIdx:zone, source:'set' }, manual => {
    const result = activateSetPalmTrick(GS, myPlayer, zone, manual);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type:'activateSetPalmTrick', player:myPlayer, zone, manual });
    selectedHandIdx = -1;
    selectedFieldZone = null;
    renderAll();
  });
}

function startLibraSummon() {
  const scales = getLibraScales(GS, myPlayer);
  if (!scales) return showToast('Place two Normal Catalysts in the Libra Zones first.');
  const me = GS.players[myPlayer];
  const eligible = getEligibleLibraHandIndices(GS, myPlayer).map(idx => ({idx, card:getCard(me.hand[idx])}));
  const emptyZones = me.catalysts.map((c, i) => c === null ? i : -1).filter(i => i >= 0);
  if (!eligible.length) return showToast('No hand Catalysts fit between your Libra Scales.');
  if (!emptyZones.length) return showToast('No empty Catalyst Zones are available.');
  let chosenHands = [];
  let chosenZones = [];
  function askCard() {
    const remainingCards = eligible.filter(x => !chosenHands.includes(x.idx));
    const remainingZones = emptyZones.filter(z => !chosenZones.includes(z));
    if (!remainingCards.length || !remainingZones.length || chosenHands.length >= 5) return finish();
    openChoiceModal(`Libra Spawn — Choose Card ${chosenHands.length + 1}`, `Scales ${scales.left} and ${scales.right}. Choose a Catalyst to Special Spawn.`, remainingCards.map(x => ({ label: x.card.name, meta: `Lv ${x.card.level || 0} · ${x.card.pr || 0}/${x.card.cp || 0}`, sensitive:true, hiddenLabel:'Libra Candidate', hiddenMeta:`Lv ${x.card.level || 0} · Hidden stats` })), (pickIdx) => {
      const chosenCard = remainingCards[pickIdx];
      closeChoiceModal();
      openChoiceModal('Choose Destination Zone', 'Pick an empty Catalyst Zone.', remainingZones.map(z => ({ label: `Catalyst Zone C${z + 1}` })), (zonePickIdx) => {
        chosenHands.push(chosenCard.idx);
        chosenZones.push(remainingZones[zonePickIdx]);
        closeChoiceModal();
        const afterCards = eligible.filter(x => !chosenHands.includes(x.idx));
        const afterZones = emptyZones.filter(z => !chosenZones.includes(z));
        if (!afterCards.length || !afterZones.length || chosenHands.length >= 5) return finish();
        openChoiceModal('Continue Libra Spawn?', 'A Libra Spawn can bring out up to 5 Catalysts at once.', [{ label: 'Add another Catalyst', meta: 'Keep building this Libra Spawn' }, { label: 'Finish Libra Spawn', meta: `Spawn ${chosenHands.length} chosen card(s) now` }], (contIdx) => {
          closeChoiceModal();
          if (contIdx === 0) askCard(); else finish();
        });
      });
    });
  }
  function finish() {
    if (!chosenHands.length) return showToast('No Catalysts were chosen for the Libra Spawn.');
    const result = libraSummon(GS, myPlayer, chosenHands, chosenZones);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type: 'libraSummon', player: myPlayer, handIdxs: chosenHands, zoneIdxs: chosenZones }); renderAll();
  }
  askCard();
}

function startFusionSummon() {
  const options = getAvailableFusionSummons(GS, myPlayer, true);
  if (!options.length) return showToast('No legal Fusion Spawn is available right now.');
  const duel = GS;
  const player = myPlayer;
  openChoiceModal('Choose a Fusion Spawn', 'Choose the Fusion and the materials you want to use.', options.map(plan => ({
    label:displayCardName(plan.fusionCard),
    meta:`${plan.usesFieldEnabler ? 'Fusion Zone' : 'Fusion Dance'} · ${plan.steps.map(step =>
      step.src === 'field' ? `Field C${step.idx + 1}` : `Hand #${step.idx + 1}`).join(' + ')}`
  })), pick => {
    const plan = options[pick];
    closeChoiceModal();
    openChoiceModal('Choose a Catalyst Zone', 'You can use an open zone or the zone freed by a material.',
      plan.zones.map(zone => ({label:`Catalyst Zone C${zone + 1}`})), pickZone => {
        const zone = plan.zones[pickZone];
        closeChoiceModal();
        const finish = manual => {
          if (GS !== duel || myPlayer !== player) return;
          const result = fusionSummonDetailed(duel, player, plan.fusionDeckIdx, zone, plan.fieldIdxs, plan.handIdxs, plan.removeMode, manual);
          if (!result.ok) return showToast(result.msg);
          sendAction({type:'fusionSummonDetailed', player, fusionDeckIdx:plan.fusionDeckIdx, zone, fieldIdxs:plan.fieldIdxs, handIdxs:plan.handIdxs, removeMode:plan.removeMode, manual});
          renderAll();
        };
        const me = duel.players[player];
        const warriors = /destin/i.test(plan.fusionCard.name) && me.specialSummonCount + 1 < MAX_SPECIAL_SUMMONS
          ? me.hand.flatMap((id,idx) => {
            const card = getCard(id);
            return !plan.handIdxs.includes(idx) && card?.cardType === 'Catalyst' &&
              Number(card.pr || 0) <= 1000 && cardHasKind(card,'Warrior') ? [{idx,card}] : [];
          }) : [];
        if (!warriors.length) return finish({destin:{handIdx:-1}});
        openChoiceModal('Destin’s optional Spawn', 'Choose a Warrior or continue without another Spawn.', [
          {label:'Skip this Spawn'},
          ...warriors.map(item => ({label:displayCardName(item.card),sensitive:true,hiddenLabel:'Warrior',hiddenMeta:`Hand #${item.idx + 1}`}))
        ], index => {
          closeChoiceModal();
          finish({destin:{handIdx:index ? warriors[index - 1].idx : -1}});
        });
      });
  });
}

function doRespondFromZone(zoneIdx) {
  const slot = GS.players[myPlayer].tricks[zoneIdx];
  const card = slot ? getCard(slot.cardId) : null;
  const playResponse = manual => {
    const result = queueConcealedResponse(GS, myPlayer, zoneIdx, manual);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type:'queueConcealedResponse',player:myPlayer,zone:zoneIdx,manual });
    renderAll();
  };
  const choices = getChosenOneOptions(GS,myPlayer,zoneIdx);
  if (choices?.length) return openChoiceModal("The Chosen One",'Choose the Catalyst to Special Spawn.',
    choices.map(item=>({...item,sensitive:true,hiddenLabel:'Eligible Catalyst'})),index=>{
      closeChoiceModal();
      playResponse({choiceCardId:choices[index].value});
    });
  prepareConcealedResponse(card,zoneIdx,playResponse);
}

function doPassChain() {
  const result = passChain(GS, myPlayer);
  if (!result.ok) return showToast(result.msg);
  sendAction({ type: 'passChain', player: myPlayer });
  renderAll();
}

function getChainSummaryHtml() {
  if (!GS || !GS.chain || !GS.chain.length) return '';
  const depth = GS.chain.length;
  const ordinal = (n) => {
    const s = ['th','st','nd','rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  };
  const sourceLabel = (src) => ({ palm:'Palm', concealed:'Concealed', attack:'Attack' }[src] || 'Effect');
  const effectLabel = (link) => {
    if (link.effectType === 'attack') return 'Battle action';
    if (link.effectType) return String(link.effectType).replace(/[-_]/g,' ');
    return 'Manual effect';
  };
  const entries = GS.chain.map((link, idx) => {
    const c = getCard(link.cardId);
    const name = c ? escapePlayHtml(displayCardName(c)) : 'Effect';
    const type = c ? c.cardType : '';
    const isCounter = !!link.isCounter;
    const resolveOrder = depth - idx;
    const tags = [];
    if (type) tags.push(`<span class="chain-tag">${type}</span>`);
    tags.push(`<span class="chain-tag src">${sourceLabel(link.source)}</span>`);
    if (isCounter) tags.push(`<span class="chain-tag counter">Counter</span>`);
    return `<div class="chain-entry">
      <span class="chain-idx">#${idx + 1}</span>
      <span class="chain-who">P${link.player + 1}</span>
      <span class="chain-name">${name}</span>
      <span class="chain-resolve">resolves ${ordinal(resolveOrder)}</span>
      <span class="chain-meta">${effectLabel(link)} · ${sourceLabel(link.source)} source</span>
      ${tags.join('')}
    </div>`;
  });
  const arrowRow = depth > 1
    ? `<div class="chain-arrow">Top row resolves first. Bottom row resolves last.</div>`
    : '';
  return `<div class="chain-stack">
    <div class="chain-hdr">
      Chain Stack
      <span class="chain-depth">${depth}</span>
      <span class="chain-resolve-hint">LIFO · top resolves first</span>
    </div>
    ${entries.slice().reverse().join('')}
    ${arrowRow}
  </div>`;
}

function renderFieldSlot(playerIdx, elemId, perspectiveMe) {
  const slot = $(elemId);
  const pl = GS.players[playerIdx];
  slot.classList.remove('active','highlight','empty');
  slot.classList.toggle('is-occupied', !!pl.fieldTrick);
  if (!pl.fieldTrick) {
    slot.classList.add('empty');
    const selected = selectedHandIdx >= 0 ? getCard(GS.players[myPlayer].hand[selectedHandIdx]) : null;
    if (perspectiveMe && selected && selected.cardType === 'Field Trick' && GS.activePlayer === myPlayer && GS.phaseName === 'action') {
      slot.classList.add('highlight');
      slot.textContent = 'Play Field Trick';
    } else {
      slot.innerHTML = '<span class="zone-label" data-zone-short="Field">Field Trick</span>';
    }
    return;
  }
  const c = getCard(pl.fieldTrick.cardId);
  slot.classList.add('active');
  slot.innerHTML = renderFieldCard(c, pl.fieldTrick, playerIdx !== myPlayer, true);
}


function getLegalActionsList() {
  if (!GS) return [{ label: 'No duel', tone: 'blocked' }];
  if (GS.gameOver) return [{ label: 'Game over', tone: 'blocked' }];
  const isMyTurn = GS.activePlayer === myPlayer;
  const me = GS.players[myPlayer];
  const items = [];
  if (GS.waitingForResponse) {
    if (GS.currentResponder === myPlayer) {
      const responses = getLocalChainResponses();
      items.push({ label: responses.length ? 'Respond with Concealed/Counter' : 'Pass chain', tone: responses.length ? '' : 'warn' });
    } else {
      items.push({ label: 'Wait for response', tone: 'blocked' });
    }
    return items;
  }
  if (!isMyTurn) return [{ label: 'Watch board', tone: 'blocked' }];
  if (GS.pendingDiscard && GS.pendingDiscard.playerIdx === myPlayer) return [{ label: `Discard to ${HAND_LIMIT}`, tone: 'warn' }];
  if (GS.phaseName === 'action') {
    if (!me.normalSummonUsed) items.push({ label: 'Normal Spawn', tone: '' });
    if (me.hand.some(id => ['Palm Trick','Concealed Trick','Counter Trick','Field Trick'].includes(getCard(id)?.cardType))) items.push({ label: 'Set / play Trick', tone: '' });
    if (getEligibleLibraHandIndices(GS, myPlayer).length) items.push({ label: 'Libra Spawn', tone: '' });
    if (getAvailableFusionSummons(GS, myPlayer).length) items.push({ label: 'Fusion Spawn', tone: '' });
    if (getCatalystPositionActions().length) items.push({ label: 'Flip or change position', tone: '' });
    if (!items.length) items.push({ label: 'Continue phase', tone: 'warn' });
    return items;
  }
  if (GS.phaseName === 'battle') {
    const readyAtk = me.catalysts.some(c => c && c.position === 'atk' && !c.attackedThisTurn && !c.cannotAttackThisTurn);
    if (readyAtk) items.push({ label: 'Declare attack', tone: '' });
    if (!GS.players[1-myPlayer].catalysts.some(c => c !== null) && readyAtk) items.push({ label: 'Direct attack', tone: '' });
    if (!items.length) items.push({ label: 'Continue to End Phase', tone: 'warn' });
    return items;
  }
  if (GS.phaseName === 'end') {
    if (GS.pendingDiscard) return [{label:`Discard to ${HAND_LIMIT}`, tone:'warn'}];
    const choices = getLocalEndPhaseChoices();
    items.push({label:'END TURN', tone:'warn'});
    for (const [action, label] of [['extraction','Extraction'], ['rescue','Rescue'], ['destroyTrick','Destroy Trick']]) {
      items.push({label:choices[action] ? label : label + ' locked', tone:choices[action] ? '' : 'blocked'});
    }
    return items;
  }
  return [{ label: 'Continue phase', tone: '' }];
}

function renderLegalActions(){
  const el = $('legal-actions');
  if (!el) return;
  const items = getLegalActionsList();
  el.innerHTML = items.map(item => `<span class="legal-chip${item.tone ? ' ' + item.tone : ''}">${item.label}</span>`).join('');
}

function getStatusMessage() {
  if (!GS) return { main: 'Waiting to start duel…', sub: '', mode: '' };
  if (GS.gameOver) return { main: GS.winner < 0 ? 'Duel drawn.' : GS.winner === myPlayer ? 'Victory secured.' : 'Defeat recorded.', sub: GS.log[GS.log.length - 1]?.msg || '', mode: 'alert' };
  const isMyTurn = GS.activePlayer === myPlayer;
  const me = GS.players[myPlayer];
  if ((isHotSeatMode || isSandboxMode) && isMyTurn) { $('status-sub').textContent = `Pass device to P${myPlayer+1} if needed. Local ${isSandboxMode ? 'sandbox' : 'hot-seat'} mode.`; }
  if (GS.waitingForResponse) {
    const mine = GS.currentResponder === myPlayer;
    return { main: mine ? 'Response window is open.' : `Waiting for P${GS.currentResponder + 1} to respond.`, sub: mine ? 'Use a set Concealed/Counter Trick or pass the chain.' : 'Chain is open. Watch the stack and duel log.', mode: mine ? 'alert' : 'waiting' };
  }
  if (GS.pendingDiscard && GS.pendingDiscard.playerIdx === myPlayer) {
    return { main: `Discard ${GS.pendingDiscard.remaining} card${GS.pendingDiscard.remaining === 1 ? '' : 's'} to finish your turn.`, sub: 'Choose cards from your hand. Nothing else can happen until hand size is legal.', mode: 'alert' };
  }
  const turnLead = isMyTurn ? 'Your turn.' : `Opponent turn (P${GS.activePlayer + 1}).`;
  switch (GS.phaseName) {
    case 'action': {
      const selected = selectedHandIdx >= 0 ? getCard(me.hand[selectedHandIdx]) : null;
      if (selected) {
        if (isWatchModeEnabled()) {
          if (selected.cardType === 'Catalyst') return { main: `${turnLead} Spawn your selected hidden card.`, sub: 'Click an empty Catalyst Zone. Level 5+ needs manual Tribute selection.', mode: '' };
          if (selected.cardType === 'Field Trick') return { main: `${turnLead} Activate your selected hidden card.`, sub: 'Click your Field slot to set it. If one is already active, you will be asked to confirm the overwrite.', mode: '' };
          return { main: `${turnLead} Use your selected hidden card.`, sub: 'Click an open Trick or Libra Zone. Palm Tricks may activate from hand or be set face-down first.', mode: '' };
        }
        if (selected.cardType === 'Catalyst') return { main: `${turnLead} Spawn ${displayCardName(selected)}.`, sub: 'Click an empty Catalyst Zone. Level 5+ needs manual Tribute selection.', mode: '' };
        if (selected.cardType === 'Field Trick') return { main: `${turnLead} Activate ${selected.name}.`, sub: 'Click your Field slot to set it. If one is already active, you will be asked to confirm the overwrite.', mode: '' };
        return { main: `${turnLead} Set or activate ${displayCardName(selected)}.`, sub: selected.practiceNote || 'Click an open Trick or Libra Zone. Palm Tricks may activate from hand or be set face-down first.', mode: '' };
      }
      return { main: turnLead, sub: 'Action Phase: spawn, set, activate, or change one Catalyst position. Use Continue when you are done.', mode: isMyTurn ? '' : 'waiting' };
    }
    case 'battle':
      if (!isMyTurn) return { main: turnLead, sub: 'Watch for attacks and upcoming responses.', mode: 'waiting' };
      if (attackMode && attackerZone < 0) return { main: 'Select your attacker.', sub: 'Choose a P-position Catalyst that has not attacked this turn.', mode: '' };
      if (attackMode && attackerZone >= 0) {
        const atk = me.catalysts[attackerZone];
        const atkCard = atk ? getCard(atk.cardId) : null;
        return { main: `${atkCard ? atkCard.name : 'Attacker'} is lined up.`, sub: 'Click an opponent Catalyst to attack, or cancel to back out.', mode: '' };
      }
      return { main: turnLead, sub: 'Battle Phase: attacks are optional. You can declare attacks or continue to End Phase.', mode: '' };
    case 'end':
      const eligible = getEligibleCatalysts(GS, myPlayer);
      return { main: turnLead, sub: eligible.length ? 'Choose one End Phase action. Extraction, Rescue, or Destroy Trick.' : 'No eligible Catalyst remains. END TURN is still available and the paid End Phase actions stay locked.', mode: '' };
    case 'resolution':
      return { main: turnLead, sub: 'Resolution Phase: battle results and win checks are finalizing.', mode: '' };
    default:
      return { main: turnLead, sub: `Phase ${GS.phase + 1}: ${PHASE_NAMES[GS.phase]}. Press Continue when ready.`, mode: isMyTurn ? '' : 'waiting' };
  }
}

function getHelperCopy() {
  if (!GS) return 'Choose a deck to begin.';
  const isMyTurn = GS.activePlayer === myPlayer;
  const me = GS.players[myPlayer];
  if ((isHotSeatMode || isSandboxMode) && isMyTurn) { $('status-sub').textContent = `Pass device to P${myPlayer+1} if needed. Local ${isSandboxMode ? 'sandbox' : 'hot-seat'} mode.`; }
  if (GS.waitingForResponse) {
    if (GS.currentResponder === myPlayer) return 'A chain is open. You may respond with a face-down Concealed Trick or Counter Trick, or pass.';
    return 'A chain is open for the other player. Watch the stack, then wait for resolution.';
  }
  if (!isMyTurn) return 'The opponent is currently acting. You can inspect cards, track the board, and watch the duel log.';
  if (GS.pendingDiscard && GS.pendingDiscard.playerIdx === myPlayer) return `Choose a card to discard. The hand limit is ${HAND_LIMIT}.`;
  if (GS.phaseName === 'action') {
    const selected = selectedHandIdx >= 0 ? getCard(me.hand[selectedHandIdx]) : null;
    if (selected && isWatchModeEnabled()) return 'A hidden hand card is selected. Use the board to place or activate it without showing its contents on screen.';
    if (selected?.cardType === 'Catalyst') return 'Selected Catalyst: click an empty Catalyst Zone to Normal Spawn. Level 5–6 needs 1 Tribute. Level 7+ needs 2 Tributes.';
    if (selected?.cardType === 'Field Trick') return 'Selected Field Trick: click your Field slot to set it. Overwriting an active Field Trick now asks for confirmation.';
    if (getEquipPalmSpec(selected)) return 'Selected Equip Trick: choose a face-up Catalyst you control and leave a Trick or Libra Zone open.';
    if (selected?.cardType === 'Palm Trick') return 'Selected Palm Trick: activate it from your hand or set it in an open Trick or Libra Zone.';
    if (selected?.cardType === 'Catalyst') return 'Selected Catalyst: click an empty Catalyst Zone to Normal Spawn, or click a Libra Zone with a Normal Catalyst to place a Scale.';
    if (selected) return 'Selected Concealed/Counter Trick: click an open Trick or Libra Zone to set it face-down.';
    return 'No card selected. You can spawn once, set tricks, activate supported scripted effects, or rotate one Catalyst that was not spawned this turn.';
  }
  if (GS.phaseName === 'battle') {
    if (attackMode && attackerZone < 0) return 'Attack mode is live. Pick one of your P-position Catalysts that has not attacked this turn.';
    if (attackMode && attackerZone >= 0) return 'Attacker chosen. Pick an opponent Catalyst to battle it, or cancel attack mode.';
    return 'Battle Phase is optional. Use Declare Attack or Direct Attack if the opponent field is empty.';
  }
  if (GS.phaseName === 'end') { const eligible = getEligibleCatalysts(GS, myPlayer); return eligible.length ? 'Use the End Phase window to Extract from your Box, Rescue from the opponent’s Box, destroy a Trick, or end the turn.' : 'Choose End My Turn. The game will prompt you if you need to discard.'; }
  return 'Use Continue to move through automatic phases. Watch the status banner and duel log for the next legal step.';
}

function doQuickPalmResponse(handIdx) {
  const outcome = queueQuickPalmResponse(GS,myPlayer,handIdx);
  if (!outcome.ok) return showToast(outcome.msg);
  sendAction({type:'queueQuickPalmResponse',player:myPlayer,handIdx});
  renderAll();
}

function getLocalChainResponses() {
  return isZeroDegreesLockActive(GS) ? [] : getRespondableTricks(GS, myPlayer);
}

function getCatalystPositionActions() {
  return GS.players[myPlayer].catalysts.flatMap((slot, zone) => {
    if (!slot || getCatalystPositionChangeError(GS, myPlayer, zone)) return [];
    const label = slot.faceDown ? `Flip C${zone + 1} Face Up`
      : `Change C${zone + 1} to ${slot.position === 'atk' ? 'Counter Pressure' : 'Pressure'}`;
    return [{ label, zone, run:() => doCatalystPositionChange(zone) }];
  });
}

function getLocalEndPhaseChoices() {
  const canPay = getEligibleCatalysts(GS, myPlayer).length > 0;
  return {
    canPay,
    extraction:canPay && getEligibleBoxTargets(GS, myPlayer, 'extraction').length > 0,
    rescue:canPay && getEligibleBoxTargets(GS, myPlayer, 'rescue').length > 0,
    destroyTrick:canPay && GS.players.some(player => player.fieldTrick || player.tricks.some(Boolean))
  };
}

function chooseEndDiscard() {
  const duel = GS;
  const seat = myPlayer;
  if (duel.pendingDiscard?.playerIdx !== seat) return;
  const hand = duel.players[seat].hand.slice();
  openChoiceModal('Hand Limit',`Choose one card to discard. The hand limit is ${HAND_LIMIT}.`,hand.map((id,index)=>({
    label:getCard(id)?.name || `Card ${index+1}`,
    sensitive:true,hiddenLabel:`Hand card ${index+1}`
  })),index=>{
    closeChoiceModal();
    if (GS === duel && myPlayer === seat && duel.pendingDiscard?.playerIdx === seat &&
        duel.players[seat].hand[index] === hand[index]) handClick(index);
  });
}

function getLocalNextStep() {
  const effect = getAnmChoice(GS,myPlayer);
  if (effect) return {title:effect.title,copy:effect.prompt,actions:[{label:'Resolve Effect',run:openAnmEffectChoice,primary:true}]};
  const phase = GS.phaseName;
  const player = GS.players[myPlayer];
  const advance = label => ({label, run:doAdvance, primary:true});
  const guide = {title:`Next Step · ${PHASE_NAMES[GS.phase]}`, copy:getLocalPhaseCopy(phase), actions:[]};
  if (GS.pendingDiscard?.playerIdx === myPlayer) {
    const count = GS.pendingDiscard.remaining;
    return {title:'Hand Limit',copy:`Discard ${count} ${count === 1 ? 'card' : 'cards'} to reach ${HAND_LIMIT}. Resolve each card’s effects as you go.`,actions:[{label:'Choose a Card to Discard',run:chooseEndDiscard,primary:true}]};
  }

  switch (phase) {
    case 'turnStart':
      guide.actions = [advance('Continue to Draw')];
      break;
    case 'draw':
      if (player._drawPhaseResolved) {
        guide.copy = 'Draw is complete. Continue to Ignition.';
        guide.actions = [advance('Continue to Ignition')];
      } else {
        guide.actions = [{label:player.deck.length ? 'Draw a Card' : 'Skip the Draw', run:doDrawPhaseClick, primary:true}];
      }
      break;
    case 'ignition':
      if (getAnmActionOptions(GS,myPlayer).toolbox.length) guide.actions.push({label:'Use Toolbox Effect', run:startToolboxIgnition});
      guide.actions.push(advance('Continue to Action'));
      break;
    case 'action': {
      if (getAnmActionOptions(GS,myPlayer).ultimate.length) guide.actions.push({label:'Use Ultimate Price',run:startUseUltimatePrice});
      const selected = getCard(player.hand[selectedHandIdx]);
      if (selected) {
        guide.copy = 'Use a highlighted zone for your selected card, or clear the selection.';
        if (!isWatchModeEnabled()) {
          if (selected.cardType === 'Catalyst') guide.copy = 'Place the selected Catalyst in an open Catalyst Zone. Higher levels may require Tributes.';
          if (selected.cardType === 'Field Trick') guide.copy = 'Choose your Field slot to play the selected Field Trick.';
          if (selected.cardType === 'Palm Trick') guide.copy = getEquipPalmSpec(selected)
            ? 'Choose a face-up Catalyst to equip, or set this card in an open Trick or Libra Zone.'
            : 'Activate the selected Palm Trick, or set it in an open Trick or Libra Zone.';
          if (['Counter Trick','Concealed Trick'].includes(selected.cardType)) guide.copy = 'Set the selected Trick in an open Trick or Libra Zone.';
        }
        if (selected.cardType === 'Palm Trick' && !isZeroDegreesLockActive(GS)) {
          guide.actions.push({label:getEquipPalmSpec(selected) ? 'Equip Selected Trick' : 'Activate Selected Trick', run:startActivatePalm, primary:true});
        }
        if (selected.cardType === 'Catalyst' && selected.level >= 1 && selected.level <= 4 &&
            !player.normalSummonUsed && player.catalysts.some(slot => !slot)) {
          guide.actions.push({label:'Set Selected Card Face Down', run:startSetCatalyst});
        }
        guide.actions.push({label:'Clear Selection', run:cancelSelection});
      }
      if (getAvailableFusionSummons(GS,myPlayer).length) guide.actions.push({label:'Fusion Spawn',run:startFusionSummon});
      if (getEligibleLibraHandIndices(GS,myPlayer).length) guide.actions.push({label:'Libra Spawn',run:startLibraSummon});
      if (player.fieldTrick?.faceDown) guide.actions.push({label:'Activate Field Trick',run:flipMyFieldTrick});
      for (const zone of getSetPalmZones()) {
        const chosen = selectedFieldZone?.type === 'trick' && selectedFieldZone.zone === zone;
        guide.actions.push({label:`Flip Set Palm in ${backRowZone(zone).label}`, run:() => startActivateSetPalm(zone), primary:chosen});
        if (chosen) guide.copy = 'Flip and activate the selected Palm Trick. An Equip Trick will ask for its Catalyst.';
      }
      const selectedTrick = selectedFieldZone?.type === 'trick' && player.tricks[selectedFieldZone.zone];
      if (selectedTrick?.faceDown && selectedTrick.setTurn === GS.turn && getCard(selectedTrick.cardId)?.cardType === 'Palm Trick') {
        guide.copy = 'You can flip this Palm Trick during a later Action Phase.';
      }
      if (!selected) {
        if (player.fieldTrick?.faceDown) guide.actions.push({label:'Activate Set Field Trick', run:flipMyFieldTrick});
        guide.actions.push(...getCatalystPositionActions());
        if (selectedFieldZone?.type === 'cat') {
          const zone = selectedFieldZone.zone;
          const slot = player.catalysts[zone];
          if (slot) {
            const error = getCatalystPositionChangeError(GS, myPlayer, zone);
            if (error) guide.copy = error;
            else if (slot.faceDown) guide.copy = `Flip C${zone + 1} face-up in Pressure position.`;
          }
        }
      }
      guide.actions.push({...advance('Continue to Battle'), primary:!selected});
      break;
    }
    case 'battle':
      if (GS._p1BattleSkipPending) {
        guide.actions = [{label:'Skip to Resolution', run:dismissP1SkipBattle, primary:true}];
      } else if (attackMode) {
        guide.copy = attackerZone < 0 ? 'Choose one of your eligible Pressure-position Catalysts.' : 'Choose an opposing Catalyst Zone as the attack target.';
        guide.actions = [{label:'Cancel Attack Selection', run:cancelAttack}];
      } else {
        const canAttack = player.catalysts.some(slot => slot && slot.position === 'atk' && !slot.attackedThisTurn && !slot.cannotAttackThisTurn);
        if (canAttack) {
          const direct = !GS.players[1-myPlayer].catalysts.some(Boolean);
          guide.actions.push({label:direct ? 'Attack Directly' : 'Choose an Attacker', run:direct ? directAttack : enterAttackMode, primary:true});
        }
        guide.actions.push({...advance('Continue to Resolution'), primary:!canAttack});
      }
      break;
    case 'resolution':
      guide.actions.push(...getCatalystPositionActions());
      guide.actions.push(advance('Continue to End'));
      break;
    case 'end': {
      const choices = getLocalEndPhaseChoices();
      const actions = [['extraction','Extraction'], ['rescue','Rescue'], ['destroyTrick','Destroy Trick']];
      guide.title = 'Next Step · End Phase';
      guide.actions = [{label:'End My Turn', run:() => doEndPhase('endTurn'), primary:true}];
      for (const [action, label] of actions) {
        if (choices[action]) guide.actions.push({label, run:() => doEndPhase(action)});
      }
      guide.copy = guide.actions.length > 1
        ? 'Choose one action by sacrificing a Catalyst you own and control, or end your turn for free.'
        : 'End your turn for free. The game will prompt you if you need to discard.';
      break;
    }
  }
  return guide;
}

function renderLocalDuelWindows() {
  const windows = window.CTF_DUEL_WINDOWS;
  if (!windows || $('game').style.display !== 'grid' || $('friend-duel')?.hidden === false) return;
  const chainOpen = !!GS?.waitingForResponse;
  if (chainOpen && !localChainWasOpen) localChainWindowNumber += 1;
  localChainWasOpen = chainOpen;
  const key = GS && `local:${localDuelWindowMatch}:${GS.turn}:${myPlayer}:${GS.phaseName}`;
  const canPlay = GS && !GS.gameOver && (!net || net.peerNet || (net.connected && !awaitingActionAck));
  if (canPlay && chainOpen && GS.currentResponder === myPlayer) {
    const depth = GS.chain.length;
    const latest = GS.chain[depth - 1];
    const revealedTrick = ['palm','concealed'].includes(latest?.source) ? displayCardName(getCard(latest.cardId)) : '';
    const source = latest?.source === 'attack' ? 'An attack' : revealedTrick || 'An effect';
    const responses = getLocalChainResponses();
    const useZoneLabels = isWatchModeEnabled() || isHotSeatMode || isSandboxMode;
    const actions = responses.map(response => ({
      label:useZoneLabels ? `Respond from ${backRowZone(response.zone).label}` : `Respond with ${displayCardName(response.card)}`,
      run:() => doRespondFromZone(response.zone)
    }));
    for (const index of getRespondableQuickPalms(GS,myPlayer)) {
      actions.push({label:'Chain Quick Palm from Hand',run:()=>doQuickPalmResponse(index)});
    }
    actions.push({label:'Pass Chain', run:doPassChain, primary:!actions.length});
    windows.update('next', {show:false});
    windows.update('chain', {
      key:`${key}:${localChainWindowNumber}:${depth}:${GS.consecutivePasses}`,
      title:isHotSeatMode || isSandboxMode ? `Chain Response · P${myPlayer + 1}` : 'Chain Response',
      copy:actions.length > 1
        ? `${source} is Link ${depth} and resolves first. Respond with an eligible Trick or pass.`
        : `${source} is Link ${depth}. No set Tricks can respond, so pass to continue.`,
      actions,
      show:true
    });
    return;
  }
  windows.update('chain', {show:false});
  if (!canPlay || chainOpen || (GS.activePlayer !== myPlayer && getAnmChoiceSeat(GS) !== myPlayer)) {
    windows.update('next', {show:false});
    return;
  }
  const step = getAnmChoiceSeat(GS) !== null ? 'effect' : GS.pendingDiscard ? 'discard'
    : GS.phaseName === 'draw' && GS.players[myPlayer]._drawPhaseResolved ? 'drawn'
    : attackMode ? (attackerZone < 0 ? 'attacker' : 'target') : 'phase';
  windows.update('next', {...getLocalNextStep(), key:`${key}:${step}`, show:true});
}

function getLogType(msg) {
  if (msg.includes('🏆')) return 'win';
  if (msg.includes('⚔')) return 'combat';
  if (msg.includes('[DEBUG]')) return 'debug';
  if (msg.toLowerCase().includes('chain') || msg.toLowerCase().includes('link ') || msg.toLowerCase().includes('response window') || msg.toLowerCase().includes('passed response')) return 'system';
  if (msg.includes('Phase') || msg.includes('═══ Turn')) return 'phase';
  if (msg.includes('Effect Script')) return 'effect';
  if (msg.includes('Shotgun Rule')) return 'system';
  return 'system';
}

function setLogFilter(filter) {
  logFilter = filter;
  document.querySelectorAll('.log-filter').forEach(btn => btn.classList.toggle('active', btn.dataset.filter === filter));
  renderLog();
}
function setLogSearch(value) {
  logSearch = String(value || '').toLowerCase();
  renderLog();
}

function showFieldTip(event, playerIdx) {
  if (!GS) return;
  const pl = GS.players[playerIdx];
  if (!pl.fieldTrick) return;
  if (shouldHidePrivateFaceDown(playerIdx, pl.fieldTrick)) return;
  showTip(event, pl.fieldTrick.cardId);
}

// ═══ RENDERING ═══
function renderAll() {
  if (!GS) return;
  const previousViewer = myPlayer;
  if (isHotSeatMode || isSandboxMode) myPlayer = GS.waitingForResponse ? GS.currentResponder : (getAnmChoiceSeat(GS) ?? GS.activePlayer);
  // Patch v3.2: VS-AI mode locks myPlayer to seat 0 (human is always P1).
  if (isVsAIMode) myPlayer = 0;
  if (myPlayer !== previousViewer) closeCardText();
  else hideTip();
  const me = GS.players[myPlayer];
  const opp = GS.players[1 - myPlayer];
  const isMyTurn = GS.activePlayer === myPlayer;

  // Patch v3.2: Coach renders an inline lesson card for the first 3 turns
  // of VS-AI Tutorial Mode (when active).
  try { if (window.CTF_COACH && window.CTF_COACH.isActive()) window.CTF_COACH.onPhaseChange(); } catch (e) {}
  // Patch v3.2: When in VS-AI mode and it's the AI's turn, kick off the
  // AI driver. vsAITick is re-entrant-guarded inside.
  try { if (isVsAIMode && typeof vsAITick === 'function') setTimeout(vsAITick, 0); } catch (e) {}

  // Chi & scores
  $('my-num').textContent = myPlayer + 1;
  $('opp-num').textContent = 2 - myPlayer;
  if (GS.deckMeta) {
    $('my-deck-name').textContent = GS.deckMeta[myPlayer === 0 ? 'p1' : 'p2'].name;
    $('opp-deck-name').textContent = GS.deckMeta[myPlayer === 0 ? 'p2' : 'p1'].name;
  }
  $('my-chi').textContent = me.chi.toLocaleString();
  $('opp-chi').textContent = opp.chi.toLocaleString();
  $('my-special-spawns').textContent = `Special Spawns ${me.specialSummonCount ?? 0}/${MAX_SPECIAL_SUMMONS}`;
  $('opp-special-spawns').textContent = `Special Spawns ${opp.specialSummonCount ?? 0}/${MAX_SPECIAL_SUMMONS}`;
  $('my-kills').textContent = me.kills;
  $('opp-kills').textContent = opp.kills;
  $('my-captures').textContent = me.captures;
  $('opp-captures').textContent = opp.captures;
  $('my-extractions').textContent = me.extractions;
  $('opp-extractions').textContent = opp.extractions;
  if (GS.lastBattleResult) {
    $('battle-result-main').textContent = GS.lastBattleResult.summary || 'Battle resolved.';
    const t = GS.lastBattleResult.type || 'result';
    const chi = GS.lastBattleResult.chiDamage || 0;
    $('battle-result-sub').textContent = `Type: ${t}${chi ? ' · Chi: ' + chi : ''}`;
  } else {
    $('battle-result-main').textContent = 'No battle resolved yet.';
    $('battle-result-sub').textContent = 'Kills, captures, and rebound Chi damage will appear here.';
  }
  $('my-box').textContent = me.box.length;
  $('opp-box').textContent = opp.box.length;
  $('opp-hand-count').textContent = opp.hand.length;

  // Side zone counts
  $('my-deck-c').textContent = me.deck.length;
  $('my-void-c').textContent = me.void.length;
  $('my-box-c').textContent = me.box.length;
  $('my-fusion-c').textContent = me.fusionDeck.length;
  $('opp-deck-c').textContent = opp.deck.length;
  $('opp-void-c').textContent = opp.void.length;
  $('opp-box-c').textContent = opp.box.length;
  $('opp-fusion-c').textContent = opp.fusionDeck.length;
  $('my-rfg-c').textContent = me.rfg.length;
  $('opp-rfg-c').textContent = opp.rfg.length;

  // Turn info
  $('turn-num').textContent = GS.turn;
  $('active-p').textContent = GS.activePlayer + 1;

  // Phase rail
  renderWalkthroughRail();

  // Opponent hand (card backs)
  $('opp-hand').innerHTML = Array(opp.hand.length).fill('<div class="card-back"></div>').join('');

  renderFieldSlot(1 - myPlayer, 'opp-field-slot', false);
  renderFieldSlot(myPlayer, 'my-field-slot', true);

  const effectChoice = getAnmChoice(GS,myPlayer);
  const status = effectChoice ? {main:effectChoice.title,sub:effectChoice.prompt,mode:'alert'} : getStatusMessage();
  $('status-main').textContent = status.main;
  $('status-sub').textContent = status.sub;
  $('status-banner').className = 'status-banner' + (status.mode ? ' ' + status.mode : '');
  if (tutorialActive && $('status-sub')) { const data = getTutorialStepData(); $('status-sub').textContent = `${data.title} · ${status.sub}`; }
  const baseHelperCopy = tutorialActive ? `${getTutorialStepData().title}: ${getHelperCopy()}` : getHelperCopy();
  $('helper-copy').textContent = isWatchModeEnabled() ? `${baseHelperCopy} Watch Mode is on, so your hand contents stay hidden on screen.` : baseHelperCopy;
  renderLegalActions();
  renderTutorialPanel();
  renderPhaseGuide();
  renderP1SkipBattleBanner();
  renderBattleCoach();

  // My hand
  renderMyHand(me);

  // Field zones
  renderFieldZones(me, opp);
  localDuelCues?.update(GS.duelCues, GS.players, {
    turn:GS.turn, activeSeat:GS.activePlayer, phase:GS.phaseName,
    discardCount:GS.pendingDiscard?.remaining ?? 0, handLimit:HAND_LIMIT, finished:GS.gameOver, canChoose:isMyTurn,
    turnLabel:isHotSeatMode || isSandboxMode ? `Player ${GS.activePlayer + 1}’s Turn`
      : isMyTurn ? 'Your Turn' : isVsAIMode ? 'CPU Turn' : 'Opponent’s Turn'
  });

  // Actions
  renderActions(isMyTurn);
  renderLocalDuelWindows();
  if (effectChoice && lastAnmPrompt !== GS.pendingAnm?.[0]) {
    lastAnmPrompt = GS.pendingAnm[0];
    openAnmEffectChoice();
  }

  // Log
  renderLog();

  refreshInteractiveA11y();

  // Game over
  if (GS.gameOver) {
    const drawn = GS.winner < 0;
    const won = GS.winner === myPlayer;
    $('go-title').textContent = drawn ? 'DRAW' : won ? 'VICTORY' : 'DEFEAT';
    $('go-title').className = 'go-title' + (drawn ? '' : won ? ' go-win' : ' go-lose');
    $('go-reason').textContent = GS.log[GS.log.length - 1]?.msg || '';
    renderTutorialGameOver();
    $('game-over').classList.add('show');
    const sig = getResultCardSignature();
    if (sig && sig !== lastResultCardSig) showResultCard(true);
  }
}

function renderMyHand(me) {
  const hand = $('my-hand');
  const watchMode = isWatchModeEnabled();
  hand.innerHTML = me.hand.map((id, i) => {
    const c = getCard(id);
    if (!c) return '';
    if (watchMode) {
      return `<div class="hand-card hidden-hand-card${i === selectedHandIdx ? ' selected' : ''}" onclick="handClick(${i})" role="button" tabindex="0" aria-label="Hidden hand card ${i + 1}">
        <div class="hidden-hand-main">CARD ${i + 1}</div>
        <div class="hidden-hand-sub">HIDDEN</div>
      </div>`;
    }
    const isCat = c.cardType === 'Catalyst' || c.cardType === 'Fusion';
    const color = c.cardType === 'Catalyst' ? 'var(--flame)' : c.cardType === 'Palm Trick' ? 'var(--blue)' : c.cardType === 'Field Trick' ? 'var(--green)' : ['Concealed Trick','Counter Trick'].includes(c.cardType) ? 'var(--purple)' : 'var(--amber)';
    const art = cardArtUrl(c);
    const artClass = art ? ' has-art' : '';
    const artStyle = art ? ` style="background-image:url('${art.replace(/'/g,"%27")}')"` : '';
    const name = escapePlayHtml(displayCardName(c));
    return `<div class="hand-card${artClass}${i === selectedHandIdx ? ' selected' : ''}"${artStyle} data-inspect-card="${id}" onclick="handClick(${i})" onmouseenter="showTip(event,'${id}')" onmouseleave="hideTip()" role="button" tabindex="0" aria-label="Hand card ${i + 1}: ${name}">
      <div class="hc-bar" style="background:${color}"></div>
      <div class="hc-name">${name}</div>
      <div class="hc-type">${c.cardType}${c.level ? ' Lv' + c.level : ''}</div>
      ${isCat ? `<div class="hc-stats">${c.pr}/${c.cp}</div>` : ''}
    </div>`;
  }).join('');
}

function backRowZone(index) {
  return window.CTF_CONFIG.game.trickRow[index];
}

function renderBackRowSlot(zone, slot, index, opponent) {
  const layout = backRowZone(index);
  const modes = slot?.isLibra ? ` · Scale ${slot.scale}` : '';
  const label = layout.label + modes;
  resetPlaymatSlot(zone, slot, layout.label, layout.shortLabel);
  zone.setAttribute('aria-label', `${opponent ? 'Opponent' : 'My'} ${label}`);
  zone.title = label;
  if (!slot) return;
  zone.innerHTML = slot.faceDown
    ? '<div class="field-card face-down" role="img" aria-label="Set Trick"></div>'
    : renderFieldCard(getCard(slot.cardId), slot, opponent, false, opponent ? 1-myPlayer : myPlayer, index);
  const marker = document.createElement('span');
  marker.className = 'back-row-zone-marker';
  marker.textContent = layout.shortLabel + modes;
  marker.setAttribute('aria-hidden','true');
  zone.append(marker);
}

function resetPlaymatSlot(zone, card, name, shortName) {
  zone.classList.remove('highlight', 'atk-target');
  zone.classList.toggle('is-occupied', !!card);
  zone.innerHTML = `<span class="zone-label" data-zone-short="${shortName}">${name}</span>`;
}

function renderFieldZones(me, opp) {
  // My catalysts
  for (let i = 0; i < 5; i++) {
    const zone = document.querySelector(`.zone[data-p="me"][data-type="cat"][data-z="${i}"]`);
    const cat = me.catalysts[i];
    resetPlaymatSlot(zone, cat, 'Catalyst', `C${i + 1}`);
    if (cat) {
      const c = getCard(cat.cardId);
      zone.innerHTML = renderFieldCard(c, cat, false, false, myPlayer, i);
    }
    if (selectedHandIdx >= 0 && !cat) {
      const sel = getCard(me.hand[selectedHandIdx]);
      if (sel && sel.cardType === 'Catalyst') zone.classList.add('highlight');
    }
    if (attackMode && cat && cat.position === 'atk' && attackerZone < 0) zone.classList.add('highlight');
  }

  // Opponent catalysts
  for (let i = 0; i < 5; i++) {
    const zone = document.querySelector(`.zone[data-p="opp"][data-type="cat"][data-z="${i}"]`);
    const cat = opp.catalysts[i];
    resetPlaymatSlot(zone, cat, 'Catalyst', `C${i + 1}`);
    if (cat) {
      const c = getCard(cat.cardId);
      zone.innerHTML = renderFieldCard(c, cat, true, false, 1-myPlayer, i);
    }
    if (attackMode && attackerZone >= 0) zone.classList.add('atk-target');
  }

  // Each side shares the same back-row numbering.
  for (let i = 0; i < 5; i++) {
    const ownZone = document.querySelector(`.zone[data-p="me"][data-type="trick"][data-z="${i}"]`);
    const oppZone = document.querySelector(`.zone[data-p="opp"][data-type="trick"][data-z="${i}"]`);
    renderBackRowSlot(ownZone, me.tricks[i], i, false);
    renderBackRowSlot(oppZone, opp.tricks[i], i, true);
    if (selectedHandIdx < 0 || me.tricks[i]) continue;
    const selected = getCard(me.hand[selectedHandIdx]);
    const allowedTrick = ['Concealed Trick','Counter Trick','Palm Trick'].includes(selected?.cardType);
    const allowedScale = backRowZone(i).libra && isNormalCatalystCard(selected);
    if (allowedTrick || allowedScale) ownZone.classList.add('highlight');
  }
}

function cardArtUrl(card){
  if (!card) return '';
  return window.CTF_VERIFIED_IMAGES?.[card.id] || card.image || card.imagePath || card.img || '';
}
function renderFieldCard(card, slot, isOpp, mini = false, playerIdx = null, zoneIdx = null) {
  if (!card) return '';
  const isCat = card.cardType === 'Catalyst' || card.cardType === 'Fusion';
  const color = isCat ? 'var(--flame)' : card.cardType === 'Palm Trick' ? 'var(--blue)' : card.cardType === 'Field Trick' ? 'var(--green)' : card.cardType === 'Concealed Trick' || card.cardType === 'Counter Trick' ? 'var(--purple)' : 'var(--amber)';
  const defClass = slot.position === 'def' ? ' def-pos' : '';
  const faceDownClass = slot.faceDown ? ' face-down' : '';
  const hidePrivate = shouldHidePrivateFaceDown(playerIdx, slot);
  const greatClass = !hidePrivate && CTFDeckUtils.isGreatCard(card) ? ' fc-great' : '';
  const art = slot.faceDown ? '' : cardArtUrl(card);
  const artClass = art ? ' has-art' : '';
  const artStyle = art ? ` style="background-image:url('${art.replace(/'/g,"%27")}')"` : '';
  const statusBits = [];
  if (slot.attackedThisTurn) statusBits.push('Pressure used');
  if (slot.cannotAttackThisTurn) statusBits.push('Cannot attack');
  if (slot.faceDown) statusBits.push('Face-down');
  const shownPr = hidePrivate ? '?' : ((playerIdx !== null && zoneIdx !== null && typeof getEffectivePressure === 'function' && isCat && !slot.isLibra) ? getEffectivePressure(GS, playerIdx, zoneIdx) : card.pr);
  const shownCp = hidePrivate ? '?' : ((playerIdx !== null && zoneIdx !== null && typeof getEffectiveCounterPressure === 'function' && isCat && !slot.isLibra) ? getEffectiveCounterPressure(GS, playerIdx, zoneIdx) : card.cp);
  const tipHandlers = hidePrivate ? '' : ` data-inspect-card="${card.id}" onmouseenter="showTip(event,'${card.id}')" onmouseleave="hideTip()"`;
  const selectedClass = (!isOpp && selectedFieldZone && ((selectedFieldZone.type === 'cat' && playerIdx === myPlayer && zoneIdx === selectedFieldZone.zone) || (selectedFieldZone.type === 'trick' && playerIdx === myPlayer && zoneIdx === selectedFieldZone.zone))) ? ' selected' : '';
  const visibleName = hidePrivate ? (isCat ? 'Face-Down Catalyst' : 'Set Trick') : escapePlayHtml(displayCardName(card));
  const visibleType = hidePrivate ? (isCat ? 'Hidden Catalyst' : 'Hidden Trick') : card.cardType;
  const equipped = !hidePrivate && slot.equippedTo
    ? GS.players.flatMap(player => player.catalysts).find(catalyst => catalyst?._equipTargetId === slot.equippedTo)
    : null;
  const equipText = equipped ? ' · Equipped to ' + escapePlayHtml(displayCardName(getCard(equipped.cardId))) : '';
  const ariaLabel = hidePrivate ? `${visibleName} — hidden in Watch Mode` : visibleName;
  const posBadge = isCat ? (() => {
    if (slot.faceDown) return '<div class="fc-pos fc-pos-fd">FACE-DOWN</div>';
    const lbl = posLabel(slot.position);
    const cls = lbl === 'CP' ? 'fc-pos fc-pos-cp' : 'fc-pos fc-pos-p';
    return `<div class="${cls}">${lbl}</div>`;
  })() : '';
  return `<div class="field-card${mini ? ' mini' : ''}${defClass}${faceDownClass}${greatClass}${artClass}${selectedClass}"${artStyle}${tipHandlers} role="img" aria-label="${ariaLabel}">
    <div class="fc-bar" style="background:${color}"></div>
    ${posBadge}
    <div class="fc-name">${visibleName}</div>
    ${isCat ? `<div class="fc-stats">${shownPr}/${shownCp}${statusBits.length ? ' · ' + statusBits.join(' · ') : ''}</div>` : (!mini ? `<div class="fc-stats">${visibleType}${equipText}</div>` : '')}
  </div>`;
}


// ─── End Phase modal (3 sacrificial choices in a row + End Turn below) ───
function openEndPhaseModal(){
  const modal = document.getElementById('end-phase-modal');
  if (!modal) return;
  const choices = getLocalEndPhaseChoices();
  $('epm-extract').disabled = !choices.extraction;
  $('epm-rescue').disabled = !choices.rescue;
  $('epm-destroy').disabled = !choices.destroyTrick;
  modal.classList.add('show');
  modal.setAttribute('aria-hidden','false');
}
function closeEndPhaseModal(){
  const modal = document.getElementById('end-phase-modal');
  if (!modal) return;
  modal.classList.remove('show');
  modal.setAttribute('aria-hidden','true');
}
function doEndPhaseFromModal(action){
  closeEndPhaseModal();
  // Delegate to the existing handler
  if (typeof doEndPhase === 'function') doEndPhase(action);
}


// ─── P1 Turn 1: explain why Battle Phase is skipped, require Continue ───
function renderP1SkipBattleBanner(){
  const banner = document.getElementById('p1-skip-battle-banner');
  if (!banner) return;
  const show = !!(GS && GS._p1BattleSkipPending && GS.activePlayer === myPlayer);
  if (!show) { banner.style.display = 'none'; return; }
  banner.style.display = 'block';
  banner.innerHTML = (
    '<div class="psbb-head">Battle Phase — Skipped</div>'
    + '<div class="psbb-copy">Rule: P1 may not attack on their very first turn, so Battle Phase is skipped automatically this turn. Press Continue to advance to Resolution Phase.</div>'
    + '<button class="act-btn act-btn-fire" onclick="dismissP1SkipBattle()">Continue →</button>'
  );
}
function dismissP1SkipBattle(){
  if (!GS) return;
  GS._p1BattleSkipPending = false;
  if (typeof advancePhase === 'function') advancePhase(GS);
  if (typeof sendAction === 'function') sendAction({ type: 'advancePhase' });
  renderAll();
}

function renderActions(isMyTurn) {
  const panel = $('action-btns');
  const epPanel = $('end-phase-panel');
  epPanel.style.display = 'none';
  $('actions-panel').style.display = '';

  if (GS.gameOver) { panel.innerHTML = '<div style="color:var(--gold);font-size:.8rem">Game Over</div>'; return; }

  let html = getChainSummaryHtml();
  if (GS.waitingForResponse) {
    if (GS.currentResponder === myPlayer) {
      const opts = getLocalChainResponses();
      for (const index of getRespondableQuickPalms(GS,myPlayer)) html += `<button class="act-btn act-btn-blue" onclick="doQuickPalmResponse(${index})">Chain Quick Palm from Hand</button>`;
      html += `<div style="font-size:.65rem;color:var(--cream);margin-bottom:4px">Chain response window. Counter Tricks take priority if one is already on the stack.</div>`;
      if (opts.length) {
        opts.forEach(o => {
          const manualTag = cardNeedsManualEffectAssist(o.card) ? ' · Manual' : '';
          const responseLabel = isWatchModeEnabled() ? `Chain Hidden ${o.isCounter ? 'Counter' : 'Concealed'} Trick${manualTag}` : `Chain ${displayCardName(o.card)} ${o.isCounter ? '· Counter' : ''}${manualTag}`; html += `<button class="act-btn ${o.isCounter ? 'act-btn-purple' : 'act-btn-blue'}" onclick="doRespondFromZone(${o.zone})">${escapePlayHtml(responseLabel)}</button>`;
        });
      } else {
        html += `<div style="color:var(--ash);font-size:.72rem;margin-bottom:4px">No legal set Concealed/Counter Trick responses.</div>`;
      }
      html += `<button class="act-btn act-btn-ghost" onclick="doPassChain()">Pass Response</button>`;
    } else {
      html += `<div style="color:var(--ash);font-size:.75rem">Waiting for P${GS.currentResponder + 1} to respond...</div>`;
    }
    panel.innerHTML = html;
    return;
  }
  if (getAnmChoiceSeat(GS) !== null) {
    panel.innerHTML = getAnmChoice(GS,myPlayer)
      ? '<button class="act-btn act-btn-fire" onclick="openAnmEffectChoice()">Resolve Effect</button>'
      : '<div class="helper-panel">Waiting for the other player’s effect choice.</div>';
    return;
  }
  if (!isMyTurn) { panel.innerHTML = html + '<div style="color:var(--ash);font-size:.75rem">Opponent\'s turn...</div>'; return; }

  if (GS.pendingDiscard) {
    panel.textContent = `Choose cards to discard to the ${HAND_LIMIT}-card limit.`;
    return;
  }

  const phase = GS.phaseName;

  if (phase === 'turnStart') {
    html += `<button class="act-btn act-btn-fire" onclick="doAdvance()">Continue →</button>`;
  } else if (phase === 'draw') {
    // Patch v3.2: Draw Phase is a manual stop. Button label depends on
    // whether the active player still has a deck. Resolved state advances
    // automatically to Ignition once the player has drawn (or chosen to
    // skip on an empty deck).
    const me = GS.players[myPlayer];
    const drawLabel = (typeof getDrawPhaseButtonLabel === 'function')
      ? getDrawPhaseButtonLabel(GS)
      : (me && me.deck && me.deck.length ? 'Draw Card' : 'Skip Draw Phase');
    if (me && me._drawPhaseResolved) {
      html += `<button class="act-btn act-btn-fire" onclick="doAdvance()">Continue → To Ignition</button>`;
    } else {
      html += `<button class="act-btn act-btn-fire" onclick="doDrawPhaseClick()">${drawLabel}</button>`;
    }
  } else if (phase === 'ignition') {
    html += `<button class="act-btn act-btn-fire" onclick="doAdvance()">Continue →</button>`;
    const me = GS.players[myPlayer];
    if (getAnmActionOptions(GS,myPlayer).toolbox.length) html += `<button class="act-btn act-btn-blue" onclick="startToolboxIgnition()">Use Toolbox</button>`;
  } else if (phase === 'action') {
    html += `<div style="font-size:.65rem;color:var(--cream);margin-bottom:4px">Normal Spawn, activate Palm Tricks, set Tricks face-down, place Libra Scales, flip a set Field Trick, or Fusion Spawn.</div>`;
    const selected = selectedHandIdx >= 0 ? getCard(GS.players[myPlayer].hand[selectedHandIdx]) : null;
    if (selected?.cardType === 'Catalyst' && !GS.players[myPlayer].normalSummonUsed) {
      html += `<button class="act-btn act-btn-blue" onclick="spawnPosition=spawnPosition==='atk'?'def':'atk';renderAll()">Spawn position: ${spawnPosition==='atk'?'P':'CP'} · Switch</button>`;
      if (selected.level >= 1 && selected.level <= 4) html += '<button class="act-btn act-btn-ghost" onclick="startSetCatalyst()">Set Catalyst Face-Down (CP)</button>';
    }
    if (selected?.cardType === 'Palm Trick') html += `<button class="act-btn act-btn-fire" onclick="startActivatePalm()">Activate Palm</button>`;
    for (const zone of getSetPalmZones()) {
      html += `<button class="act-btn act-btn-blue" onclick="startActivateSetPalm(${zone})">Flip Set Palm in ${backRowZone(zone).label}</button>`;
    }
    if (GS.players[myPlayer].fieldTrick?.faceDown) html += `<button class="act-btn act-btn-blue" onclick="flipMyFieldTrick()">Activate Set Field Trick</button>`;
    const activeField = GS.players[myPlayer].fieldTrick ? getCard(GS.players[myPlayer].fieldTrick.cardId) : null;
    if (!selected) {
      for (const { label, zone } of getCatalystPositionActions()) {
        html += `<button class="act-btn act-btn-blue" onclick="doCatalystPositionChange(${zone})">${label}</button>`;
      }
    }
    if (activeField && !GS.players[myPlayer].fieldTrick.faceDown && /road to greatness/i.test(activeField.name || '') && Number(GS.players[myPlayer].fieldTrick.counters || 0) >= 2) html += `<button class="act-btn act-btn-blue" onclick="startRoadToGreatnessSearch()">Road To Greatness Search</button>`;
    if (getAnmActionOptions(GS,myPlayer).ultimate.length) html += '<button class="act-btn act-btn-blue" onclick="startUseUltimatePrice()">Use Ultimate Price</button>';
    const aceOnField = getAnmActionOptions(GS,myPlayer).ace;
    if (aceOnField) html += `<button class="act-btn act-btn-purple" onclick="startUseAceCopy()">Use Ace The Great</button>`;
    if ((getActivatableCatalystAbilities(GS, myPlayer) || []).length) html += `<button class="act-btn act-btn-purple" onclick="startUseCatalystAbility()">Use Catalyst Ability</button>`;
    const currentEffectCard = getCurrentEffectInfoCard();
    if (currentEffectCard?.card?.desc) {
      const manualTone = cardNeedsManualEffectAssist(currentEffectCard.card) ? 'act-btn-red' : 'act-btn-ghost';
      const manualLabel = cardNeedsManualEffectAssist(currentEffectCard.card) ? 'Manual Effect / Printed Text' : 'Printed Effect';
      html += `<button class="act-btn ${manualTone}" onclick="showCurrentCardEffectInfo()">${manualLabel}</button>`;
    }
    if (getEligibleLibraHandIndices(GS, myPlayer).length) html += `<button class="act-btn act-btn-fire" onclick="startLibraSummon()">Libra Spawn</button>`;
    if (getAvailableFusionSummons(GS, myPlayer).length) html += `<button class="act-btn act-btn-fire" onclick="startFusionSummon()">Fusion Spawn</button>`;
    html += `<button class="act-btn act-btn-ghost" onclick="doAdvance()">→ To Battle Phase</button>`;
    if (selectedHandIdx >= 0) {
      html += `<button class="act-btn act-btn-red" onclick="cancelSelection()">Cancel Selection</button>`;
    }
  } else if (phase === 'battle') {
    if (GS._p1BattleSkipPending) {
      panel.innerHTML = html + '<div>First-turn Battle Phase is skipped.</div><button class="act-btn act-btn-fire" onclick="dismissP1SkipBattle()">Continue to Resolution →</button>';
      return;
    }
    if (!attackMode) {
      html += `<button class="act-btn act-btn-fire" onclick="enterAttackMode()">Declare Attack</button>`;
      // Direct attack button
      const oppHasCats = GS.players[1-myPlayer].catalysts.some(c=>c!==null);
      if (!oppHasCats) {
        html += `<button class="act-btn act-btn-red" onclick="directAttack()">Direct Attack!</button>`;
      }
      html += `<button class="act-btn act-btn-ghost" onclick="doAdvance()">→ To Resolution Phase</button>`;
    } else {
      if (attackerZone < 0) {
        html += `<div style="font-size:.65rem;color:var(--cream);margin-bottom:4px">Click YOUR P-position Catalyst to select attacker.</div>`;
      } else {
        html += `<div style="font-size:.65rem;color:var(--cream);margin-bottom:4px">Click OPPONENT Catalyst to attack.</div>`;
      }
      html += `<button class="act-btn act-btn-red" onclick="cancelAttack()">Cancel Attack</button>`;
    }
  } else if (phase === 'resolution') {
    const positions = getCatalystPositionActions();
    if (positions.length) {
      for (const { label, zone } of positions) {
        html += `<button class="act-btn act-btn-blue" onclick="doCatalystPositionChange(${zone})">${label}</button>`;
      }
    } else {
      html += `<div style="font-size:.65rem;color:var(--ash);margin-bottom:4px">No Catalysts eligible for position change.</div>`;
    }
    html += `<button class="act-btn act-btn-fire" onclick="doAdvance()">Continue → To End Phase</button>`;
  } else if (phase === 'end') {
    $('actions-panel').style.display = 'none';
    epPanel.style.display = '';
    if (!window.CTF_DUEL_WINDOWS) openEndPhaseModal();
    const choices = getLocalEndPhaseChoices();
    $('ep-extract').disabled = !choices.extraction;
    $('ep-rescue').disabled = !choices.rescue;
    $('ep-destroy').disabled = !choices.destroyTrick;
    const reasons = [];
    if (!choices.canPay) reasons.push('Sacrificial actions require a Catalyst you own and control.');
    if (choices.canPay && !choices.extraction) reasons.push('Your Box needs an eligible opponent-owned Catalyst for Extraction.');
    if (choices.canPay && !choices.rescue) reasons.push('The opponent’s Box needs an eligible Catalyst you own for Rescue.');
    if (choices.canPay && !choices.destroyTrick) reasons.push('There is no Trick on the field to destroy.');
    reasons.push('END TURN is always available and costs nothing.');
    $('end-phase-note').textContent = reasons.join(' ');
    return;
  }
  panel.innerHTML = html;
}

function sanitizeVisibleLogMessage(msg){
  const draw = String(msg || '').match(/^P([12]) drew /);
  if (draw && Number(draw[1])-1 !== myPlayer) return `P${draw[1]} drew a card.`;
  let text = String(msg || '');
  for (const card of forgePractice?.cards || []) {
    text = text.replaceAll(card.name, () => card.displayName);
  }
  if (!isWatchModeEnabled()) return text;
  const privatePatterns = [
    /\bfrom hand\b/i,
    /\bto hand\b/i,
    /\bface-down\b/i,
    /\bset field trick\b/i,
    /\bsearch your deck\b/i,
    /\badded .* to your hand\b/i,
    /\badded .* to hand\b/i,
    /\bpicked .* from hand\b/i,
    /\brevealed .* hand\b/i
  ];
  if (privatePatterns.some(rx => rx.test(text))) return '[WATCH MODE] Private card detail hidden.';
  return text;
}

function renderLog() {

  const log = $('log');
  const settings = getSettingsSnapshot();
  const logMax = Number(settings.logMax || 100);
  let entries = logMax >= 500 ? GS.log.slice() : GS.log.slice(-Math.max(10, logMax));
  if (logFilter !== 'all') entries = entries.filter(e => getLogType(e.msg) === logFilter);
  if (logSearch) entries = entries.filter(e => String(e.msg || '').toLowerCase().includes(logSearch));
  if (!entries.length) {
    log.innerHTML = '<div class="log-empty">No log lines match this filter.</div>';
    return;
  }
  log.innerHTML = entries.map(e => {
    const safeMsg = sanitizeVisibleLogMessage(e.msg);
    const kind = getLogType(safeMsg);
    let cls = 'log-entry ' + kind;
    if (kind === 'phase') cls += ' phase-change';
    return `<div class="${cls}"><span class="log-meta">T${e.turn} · ${String(e.phase || '').toUpperCase()}</span>${escapePlayHtml(safeMsg)}</div>`;
  }).join('');
  log.scrollTop = log.scrollHeight;
}

// ═══ PLAYER ACTIONS ═══
function startSetCatalyst() {
  if (!GS || selectedHandIdx < 0) return;
  const handIdx = selectedHandIdx;
  const zones = GS.players[myPlayer].catalysts.map((slot,zone)=>({slot,zone})).filter(item=>!item.slot);
  if (!zones.length) return showToast('No empty Catalyst Zone.');
  openChoiceModal('Set Catalyst','Choose a zone. This uses your Normal Spawn.',zones.map(item=>({label:`C${item.zone+1}`})),index=>{
    const zone = zones[index].zone;
    const result = setCatalyst(GS,myPlayer,handIdx,zone);
    if (!result.ok) return showToast(result.msg);
    closeChoiceModal(); selectedHandIdx=-1;
    sendAction({type:'setCatalyst',player:myPlayer,handIdx,zone}); renderAll();
  });
}

function handClick(idx) {
  spawnPosition = 'atk';
  if (GS.activePlayer !== myPlayer) return;
  if (GS.pendingDiscard && GS.pendingDiscard.playerIdx === myPlayer) {
    const result = discardForHandLimit(GS, myPlayer, idx);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type: 'discardForHandLimit', player: myPlayer, handIdx: idx });
    renderAll();
    return;
  }
  if (GS.phaseName !== 'action') return;
  if (selectedHandIdx === idx) { selectedHandIdx = -1; } else { selectedHandIdx = idx; selectedFieldZone = null; }
  attackMode = false;
  renderAll();
}

async function zoneClick(player, type, zone) {
  if (!GS || GS.gameOver) return;
  const isMyTurn = GS.activePlayer === myPlayer;

  // Attack mode — selecting target
  if (attackMode && attackerZone >= 0 && player === 'opp' && type === 'cat') {
    const duel = GS;
    const from = attackerZone;
    const attacker = myPlayer;
    const damage = previewCounterPressureDamage(duel, attacker, from, zone);
    if (damage > 0) {
      const risk = damage >= duel.players[attacker].chi ? ' This could end your duel.' : '';
      if (!await ctfConfirm(`At current values, this attack would cost you ${damage.toLocaleString()} Chi before responses or battle effects.${risk}`, 'Attack into higher Counter Pressure')) return;
      if (GS !== duel || !attackMode || attacker !== myPlayer || from !== attackerZone) return;
    }
    const result = declareAttack(duel, attacker, from, 1 - attacker, zone);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type: 'attack', attacker, attackerZone: from, defender: 1 - attacker, defenderZone: zone });
    attackMode = false;
    attackerZone = -1;
    renderAll();
    return;
  }

  // Attack mode — selecting MY attacker
  if (attackMode && attackerZone < 0 && player === 'me' && type === 'cat') {
    const cat = GS.players[myPlayer].catalysts[zone];
    if (cat && cat.position === 'atk') {
      attackerZone = zone;
      renderAll();
    }
    return;
  }

  if (GS.waitingForResponse && player === 'me' && type === 'trick') {
    return doRespondFromZone(zone);
  }


  if (!isMyTurn) return;

  if (selectedHandIdx < 0 && player === 'me' && GS.phaseName === 'action') {
    if (type === 'cat') {
      const slot = GS.players[myPlayer].catalysts[zone];
      if (slot) {
        selectedFieldZone = (selectedFieldZone && selectedFieldZone.type === 'cat' && selectedFieldZone.zone === zone) ? null : { type:'cat', zone };
        renderAll();
        return;
      }
    }
    if (type === 'trick') {
      const slot = GS.players[myPlayer].tricks[zone];
      if (slot) {
        selectedFieldZone = (selectedFieldZone && selectedFieldZone.type === 'trick' && selectedFieldZone.zone === zone) ? null : { type:'trick', zone };
        renderAll();
        return;
      }
    }
  }

  // Normal Spawn — place from hand
  if (selectedHandIdx >= 0 && type === 'cat') {
    const card = getCard(GS.players[myPlayer].hand[selectedHandIdx]);
    if (getEquipPalmSpec(card) && (player === 'me' ? myPlayer : 1-myPlayer) === getEquipTargetSeat(myPlayer,card) &&
        getEquipPalmTargets(GS,myPlayer,card).includes(zone)) return playPalmFromHand(selectedHandIdx,{targetZone:zone});
  }
  if (selectedHandIdx >= 0 && player === 'me') {
    const cardId = GS.players[myPlayer].hand[selectedHandIdx];
    const card = getCard(cardId);

    if (type === 'cat' && card && card.cardType === 'Catalyst') {
      const handIdx = selectedHandIdx;
      if (/serpent/i.test(card.name || '')) {
        promptSerpentVoidSelection((voidIdxs) => {
          const result = specialSummonSerpent(GS, myPlayer, handIdx, zone, voidIdxs);
          if (!result.ok) return showToast(result.msg);
          sendAction({ type: 'specialSummonSerpent', player: myPlayer, handIdx, zone, voidIdxs });
          selectedHandIdx = -1;
          renderAll();
        });
        return;
      }
      const isNolan = /nolan-the-great/i.test(card.name || '') || /nolan the great/i.test(card.name || '');
      const requiredTributes = isNolan ? -1 : ((card.level || 0) >= 7 ? 2 : (card.level || 0) >= 5 ? 1 : 0);
      const executeSummon = async (tributeZones=[]) => {
        if (tributeZones.length) {
          const tributeNames = tributeZones.map((tz) => getCard(GS.players[myPlayer].catalysts[tz]?.cardId)?.name || `C${tz+1}`).join(', ');
          const ok = await ctfConfirm(isWatchModeEnabled() ? `Normal Spawn your selected hidden card by sending ${tributeNames} to the Void?` : `Normal Spawn ${card.name} by sending ${tributeNames} to the Void?`, 'Confirm Tribute Spawn');
          if (!ok) return;
        }
        const result = normalSummon(GS, myPlayer, handIdx, zone, spawnPosition, tributeZones);
        if (result.ok) {
          sendAction({ type: 'normalSummon', player: myPlayer, handIdx, zone, position: spawnPosition, tributeZones });
        } else {
          showToast(result.msg);
        }
        selectedHandIdx = -1;
        renderAll();
      };
      if (isNolan) {
        promptTributeSelectionByLevelSum(8, executeSummon);
      } else if (requiredTributes > 0) {
        promptTributeSelection(requiredTributes, executeSummon);
      } else {
        executeSummon([]);
      }
      return;
    }

    if (type === 'trick' && card) {
      if (card.cardType === 'Catalyst' && backRowZone(zone).libra) {
        const handIdx = selectedHandIdx;
        const result = placeLibraScale(GS, myPlayer, handIdx, zone);
        if (result.ok) {
          sendAction({ type: 'placeLibraScale', player: myPlayer, handIdx, zone });
          selectedHandIdx = -1;
        } else {
          showToast(result.msg);
        }
        renderAll();
        return;
      }
      if (['Palm Trick','Concealed Trick','Counter Trick','Field Trick'].includes(card.cardType)) {
        if (card.cardType === 'Field Trick') {
          showToast('Field Tricks must be set in the Field Trick location.');
          return;
        }
        const handIdx = selectedHandIdx;
        const result = setTrick(GS, myPlayer, handIdx, zone);
        if (result.ok) {
          sendAction({ type: 'setTrick', player: myPlayer, handIdx, zone });
        } else {
          showToast(result.msg);
        }
        selectedHandIdx = -1;
        renderAll();
        return;
      }
    }
  }

}

async function doAdvance() {
  if (GS.activePlayer !== myPlayer) return;
  if (GS.phaseName === 'action') {
    const me = GS.players[myPlayer];
    const hasSetPalm = getSetPalmZones().length > 0;
    if ((selectedHandIdx >= 0 || !me.normalSummonUsed || hasSetPalm)) {
      if (!await ctfConfirm('You may still have playable actions. Leave Action Phase anyway?', 'Leave Action Phase?')) return;
    }
  }
  if (GS.phaseName === 'battle') {
    const me = GS.players[myPlayer];
    const hasReadyAttacker = me.catalysts.some(c => c && c.position === 'atk' && !c.attackedThisTurn && !c.cannotAttackThisTurn);
    if (hasReadyAttacker) {
      if (!await ctfConfirm('You still have at least one P-position Catalyst ready to attack. Leave Battle Phase anyway?', 'Leave Battle Phase?')) return;
    }
  }
  advancePhase(GS);
  sendAction({ type: 'advancePhase' });
  renderAll();
}

// ─── Patch v3.2: Draw Phase manual click handler ──────────────────────────
function doDrawPhaseClick() {
  if (!GS || GS.activePlayer !== myPlayer) return;
  if (GS.phaseName !== 'draw') return;
  if (typeof handleDrawPhaseClick !== 'function') {
    showToast('Draw Phase handler not loaded.');
    return;
  }
  const r = handleDrawPhaseClick(GS);
  if (!r.ok) { showToast(r.msg || 'Cannot draw right now.'); return; }
  sendAction({ type: 'drawPhaseClick' });
  renderAll();
}

function doCatalystPositionChange(zoneIdx) {
  const phase = GS?.phaseName;
  if (phase !== 'action' && phase !== 'resolution') return;
  const result = phase === 'resolution' ? changeCatalystPositionInResolution(GS, myPlayer, zoneIdx)
    : changePosition(GS, myPlayer, zoneIdx);
  if (!result.ok) return showToast(result.msg);
  sendAction(phase === 'resolution'
    ? { type:'resolutionFlipPosition', player:myPlayer, zoneIdx }
    : { type:'changePosition', player:myPlayer, zone:zoneIdx });
  renderAll();
}

// ─── Patch v3.2: Expose for inline onclick handlers ───────────────────────
if (typeof window !== 'undefined') {
  window.doDrawPhaseClick = doDrawPhaseClick;
}

function enterAttackMode() {
  attackMode = true;
  attackerZone = -1;
  renderAll();
}

function cancelAttack() {
  attackMode = false;
  attackerZone = -1;
  renderAll();
}

function cancelSelection() {
  selectedHandIdx = -1;
  selectedFieldZone = null;
  renderAll();
}

function directAttack() {
  const me = GS.players[myPlayer];
  const attackers = [];
  for (let i = 0; i < 5; i++) {
    const slot = me.catalysts[i];
    if (slot && slot.position === 'atk' && !slot.attackedThisTurn) attackers.push({ zone: i, card: getCard(slot.cardId) });
  }
  if (!attackers.length) { showToast('No P-position Catalyst available.'); return; }
  // Wrap the direct attack declaration with a confirmation prompt. This helps prevent
  // accidental direct attacks which can be costly. Ask the player to confirm
  // before sending the attack to the engine/network. If the player cancels,
  // simply abort the action.
  const doDirect = async (atkZone) => {
    const slot = GS.players[myPlayer].catalysts[atkZone];
    const card = slot ? getCard(slot.cardId) : null;
    const confirmName = card ? card.name : 'this Catalyst';
    const ok = await ctfConfirm(`${confirmName} will attack directly. This deals full Pressure damage to the opponent. Proceed?`, 'Direct Attack');
    if (!ok) return;
    const result = declareAttack(GS, myPlayer, atkZone, 1 - myPlayer, -1);
    if (!result.ok) return showToast(result.msg);
    sendAction({ type: 'attack', attacker: myPlayer, attackerZone: atkZone, defender: 1 - myPlayer, defenderZone: -1 });
    renderAll();
  };
  if (attackers.length === 1) return doDirect(attackers[0].zone);
  openChoiceModal('Choose Direct Attacker', 'Select which P-position Catalyst attacks directly.', attackers.map(a => ({ label: `Zone C${a.zone + 1} — ${a.card ? a.card.name : 'Unknown'}`, meta: a.card ? `Pressure ${a.card.pr} · Counter Pressure ${a.card.cp}` : '' })), (idx) => { closeChoiceModal(); doDirect(attackers[idx].zone); });
}

function doEndPhase(action) {
  if (GS.activePlayer !== myPlayer) return;
  if (action === 'endTurn') {
    const result = endPhaseAction(GS, myPlayer, 'endTurn');
    if (!result.ok) return showToast(result.msg);
    sendAction({ type: 'endPhaseAction', player: myPlayer, action: 'endTurn' });
    renderAll();
    return;
  }
  promptEndPhaseAction(action);
}

// ═══ TOOLTIP ═══
function updateCardText(id) {
  const c = getCard(id);
  if (!c) return false;
  $('tip-name').textContent = displayCardName(c) + (CTFDeckUtils.isGreatCard(c) ? ' ★' : '');
  $('tip-info').textContent = `${c.cardType}${c.sub && c.sub !== 'Normal' ? ' (' + c.sub + ')' : ''} · ${c.set}${c.alignment ? ' · ' + c.alignment : ''}${c.level ? ' · Lv ' + c.level : ''}${c.kindsStr ? ' · ' + c.kindsStr : ''}`;
  const isCat = c.cardType === 'Catalyst' || c.cardType === 'Fusion';
  $('tip-stats').textContent = isCat ? `Pressure: ${c.pr}  ·  Counter Pressure: ${c.cp}` : '';
  $('tip-desc').textContent = c.practiceNote ? [c.practiceNote, c.printedText].filter(Boolean).join('\n\n') : c.desc || 'No text.';
  return true;
}

function showTip(event, id) {
  const tip = $('tip');
  if (tip.classList.contains('pinned') || matchMedia('(pointer:coarse)').matches || (isWatchModeEnabled() && event?.target?.closest('.my-hand'))) return;
  if (!updateCardText(id)) return;
  const rect = event.currentTarget?.getBoundingClientRect() || event.target.getBoundingClientRect();
  let left = rect.right + 8, top = rect.top;
  if (left + 250 > window.innerWidth) left = rect.left - 250;
  if (top + 180 > window.innerHeight) top = window.innerHeight - 190;
  tip.style.left = Math.max(4, left) + 'px';
  tip.style.top = Math.max(4, top) + 'px';
  tip.classList.add('show');
}
function hideTip() {
  const tip = $('tip');
  if (!tip.classList.contains('pinned')) tip.classList.remove('show');
}

function inspectCardText(id, trigger) {
  if (!updateCardText(id)) return;
  const tip = $('tip');
  if (!tip.classList.contains('pinned')) {
    tip.classList.add('pinned', 'show');
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const box = trigger?.getBoundingClientRect();
    const left = box ? Math.min(box.left, innerWidth - width - 8) : innerWidth - width - 12;
    const top = box && box.top > height + 8 ? box.top - height - 8 : 12;
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${top}px`;
  }
  const header = tip.querySelector('.duel-window-bar');
  header.tabIndex = 0;
  header.focus({preventScroll:true});
}

function closeCardText() {
  $('tip').classList.remove('show', 'pinned');
  $('tip').querySelector('.duel-window-bar').tabIndex = -1;
  for (const id of ['tip-name','tip-info','tip-stats','tip-desc']) $(id).textContent = '';
}

function inspectSelectedCard() {
  if (isWatchModeEnabled()) return showToast('Card Text is hidden while Watch Mode is on.');
  const info = getCurrentEffectInfoCard();
  if (!info) return showToast('Select a card, then open Card Text.');
  inspectCardText(info.card.id);
}

async function returnToPlayLobby() {
  if (GS && !GS.gameOver && !await ctfConfirm('Leave this duel and return to the lobby?', 'Leave duel?')) return;
  location.assign('play.html');
}

// ═══ TOAST ═══
let toastTimer = null;
function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2000);
}

// ═══ INIT ═══
document.addEventListener('ctf-duel-windows-ready', renderLocalDuelWindows);
// Commands in the UI execute optimistically, so block a second click until the
// host acknowledges the first one. Inspection and reconnect remain available.
document.addEventListener('click',event=>{
  if(!net||net.peerNet||!GS)return;
  if(!awaitingActionAck&&net.connected)return;
  if(event.target.closest('#action-btns,#end-phase-panel,#my-hand,.board,#my-field-slot,#p1-skip-battle-banner,#choice-modal,#end-phase-modal')){
    event.preventDefault();event.stopImmediatePropagation();showToast(awaitingActionAck?'Waiting for the host to confirm your action…':'Wait for the other player to reconnect.');
  }
},true);
const lobbyParams = new URLSearchParams(location.search);
loadSettings();
updateWatchModeButton();
renderDeckSelect(lobbyParams.get('deck') === 'custom');
document.querySelectorAll('[data-local-mode]').forEach(button => { button.disabled = false; });
for (const deck of lobbyDecks) {
  if (deck.source === 'starter') $('cpu-deck-select').add(new Option(deck.name, deck.id));
}
if (lastRoomCode && $('join-input')) $('join-input').value = lastRoomCode;
if (lobbyParams.get('forgePractice') === '1' && !lobbyParams.has('room')) startForgePractice();
else if (lobbyParams.get('onboarding') === '1') startTutorial(true);
else if (lobbyParams.get('guided') === '1') startTutorial();
if (lobbyParams.get('settings') === '1') toggleSettings(true);
const profileSettingsStatus = $('profile-settings-status');
const retryProfileSettings = $('profile-settings-retry');
retryProfileSettings?.addEventListener('click',() => window.CTF_PROFILE?.flushSettings());
document.addEventListener('ctf-profile-settings',event => {
  profileSettingsStatus.textContent = event.detail.message;
  retryProfileSettings.style.display = event.detail.state === 'error' ? '' : 'none';
});
window.CTF_PROFILE?.ready.then(profile => {
  if (profile.status === 'signedIn') {
    profileSettingsStatus.textContent = 'Changes save automatically to your player profile.';
    $('settings-account-link').hidden = true;
    loadSettings();
    renderDeckSelect(false,lobbyParams.get('profileDeck'));
    if (lobbyParams.has('profileDeck') && !lobbyDecks.some(deck => deck.id === lobbyParams.get('profileDeck'))) {
      showToast('That deck is unavailable in this profile.');
    }
  } else if (profile.status === 'unavailable') {
    profileSettingsStatus.textContent = 'Cloud sync is unavailable. Changes will save on this device.';
  }
});
const invitedRoom=lobbyParams.get('room');
if(invitedRoom&&/^[A-Z0-9]{6}$/i.test(invitedRoom)){$('join-input').value=invitedRoom.toUpperCase();$('join-status').textContent='Choose your deck, then press Join to enter your friend’s room.';}
