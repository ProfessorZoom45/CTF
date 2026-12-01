(() => {
  const scoreTypes = {kills:'kill', extractions:'extraction', captures:'capture'};
  const scoreLabels = {kill:'Kill', extraction:'Extraction', capture:'Capture'};
  const visibleFor = 2800;

  function cueText({type, seat, amount, zone, targetSeat}) {
    const prefix = `P${seat + 1} · `;
    if (type === 'damage') return prefix + `−${amount.toLocaleString()} Chi`;
    if (type === 'specialSpawn') return prefix + `Special Spawns ${amount}/${window.CTF_CONFIG?.game?.shotgun?.maxSpecialSummonsPerTurn ?? 5}`;
    if (type === 'rescue') return prefix + 'Catalyst Rescued';
    if (type === 'destroyTrick') {
      const target = zone === -1 ? 'Field' : (window.CTF_CONFIG?.game?.trickRow?.[zone]?.label || 'Trick Zone');
      return prefix + `Trick Destroyed · P${targetSeat + 1} ${target}`;
    }
    if (type === 'spawn' || type === 'destroy') {
      const label = type === 'spawn' ? 'Catalyst Spawned' : 'Catalyst Destroyed';
      return prefix + label + (Number.isInteger(zone) ? ` · C${zone + 1}` : '');
    }
    const label = scoreLabels[type];
    return prefix + `+${amount} ${label}${amount === 1 ? '' : 's'}`;
  }

  function attach(board, findTargets) {
    const dock = document.createElement('div');
    dock.className = 'duel-cue-dock';
    const banner = document.createElement('div');
    banner.className = 'duel-cue-flow';
    banner.setAttribute('aria-hidden', 'true');
    const chips = document.createElement('div');
    chips.className = 'duel-cue-chips';
    chips.setAttribute('aria-hidden', 'true');
    const status = document.createElement('p');
    status.className = 'duel-cue-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-atomic', 'true');
    dock.append(banner, chips, status);
    board.prepend(dock);

    const highlights = new Map();
    const chipTimers = new Map();
    let lastSequence = 0;
    let lastScores = null;
    let lastFlow = null;
    let activeSeatLabel = null;
    let bannerTimer;

    function clearHighlight(target) {
      clearTimeout(highlights.get(target));
      highlights.delete(target);
      target.classList.remove('duel-cue-highlight');
      delete target.dataset.duelCue;
    }

    function removeChip(chip) {
      clearTimeout(chipTimers.get(chip));
      chipTimers.delete(chip);
      chip.remove();
    }

    function flash(target, type) {
      if (!target) return;
      clearHighlight(target);
      target.getBoundingClientRect();
      target.dataset.duelCue = type;
      target.classList.add('duel-cue-highlight');
      highlights.set(target, setTimeout(() => clearHighlight(target), visibleFor));
    }

    function reset() {
      for (const chip of chipTimers.keys()) removeChip(chip);
      for (const target of highlights.keys()) clearHighlight(target);
      activeSeatLabel?.classList.remove('duel-cue-active-seat');
      activeSeatLabel = null;
      clearTimeout(bannerTimer);
      banner.replaceChildren();
      status.textContent = '';
      lastSequence = 0;
      lastScores = null;
      lastFlow = null;
    }

    function showFlow(flow) {
      const previous = lastFlow;
      lastFlow = flow;
      const [label] = flow.finished ? [] : findTargets({type:'turn', seat:flow.activeSeat});
      if (label !== activeSeatLabel) {
        activeSeatLabel?.classList.remove('duel-cue-active-seat');
        label?.classList.add('duel-cue-active-seat');
        activeSeatLabel = label;
      }

      if (flow.finished) {
        clearTimeout(bannerTimer);
        banner.replaceChildren();
        return '';
      }
      const turned = !previous || previous.activeSeat !== flow.activeSeat || previous.turn !== flow.turn;
      let notice;
      if (flow.discardCount && (turned || flow.discardCount > (previous?.discardCount ?? 0))) {
        const cards = flow.discardCount === 1 ? 'card' : 'cards';
        notice = {type:'handLimit', title:'Hand Limit', copy:flow.canChoose
          ? `Discard ${flow.discardCount} ${cards} to reach ${flow.handLimit ?? window.CTF_CONFIG.game.handLimit}.`
          : 'Waiting for the active player to discard.'};
      } else if (flow.phase === 'end' && (turned || previous.phase !== 'end')) {
        notice = {type:'end', title:'End Phase', copy:flow.canChoose
          ? 'Choose one action or end your turn.' : 'The active player is finishing their turn.'};
      } else if (turned) {
        notice = {type:'turn', title:flow.turnLabel, copy:`Turn ${flow.turn}`};
      }
      if (!notice) return '';

      const panel = document.createElement('div');
      panel.className = 'duel-cue-banner';
      panel.dataset.duelCue = notice.type;
      const title = document.createElement('strong');
      title.textContent = notice.title;
      const copy = document.createElement('span');
      copy.textContent = notice.copy;
      panel.append(title, copy);
      banner.replaceChildren(panel);
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => panel.remove(), visibleFor);
      return `${notice.title}. ${notice.copy}`;
    }

    function update(cues, players, flow) {
      const scores = players.map(({kills, extractions, captures}) => ({kills, extractions, captures}));
      const sequence = cues?.at(-1)?.sequence ?? 0;
      if (sequence < lastSequence) reset();
      const changes = [];
      if (lastScores) {
        changes.push(...(cues ?? []).filter(cue => cue.sequence > lastSequence));
        for (const [seat, score] of scores.entries()) {
          for (const [name, type] of Object.entries(scoreTypes)) {
            const amount = score[name] - lastScores[seat][name];
            if (amount > 0) changes.push({type, seat, amount});
          }
        }
      }
      lastSequence = sequence;
      lastScores = scores;

      const messages = [];
      for (const cue of changes) {
        const message = cueText(cue);
        const chip = document.createElement('span');
        chip.className = 'duel-cue-chip';
        chip.dataset.duelCue = cue.type;
        chip.textContent = message;
        messages.push(message);
        chips.append(chip);
        chipTimers.set(chip, setTimeout(() => removeChip(chip), visibleFor));
        if (chips.childElementCount > 6) removeChip(chips.firstElementChild);
        for (const target of findTargets(cue)) flash(target, cue.type);
      }
      const notice = showFlow(flow);
      if (notice) messages.push(notice);
      if (messages.length) status.textContent = messages.join('. ');
    }

    return {update, reset};
  }

  window.CTF_DUEL_CUES = {attach};
})();
