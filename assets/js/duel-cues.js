(() => {
  const scoreTypes = {kills:'kill', extractions:'extraction', captures:'capture'};
  const scoreLabels = {kill:'Kill', extraction:'Extraction', capture:'Capture'};
  const visibleFor = 2800;

  function cueText({type, seat, amount, zone}) {
    const prefix = `P${seat + 1} · `;
    if (type === 'damage') return prefix + `−${amount.toLocaleString()} Chi`;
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
    const chips = document.createElement('div');
    chips.className = 'duel-cue-chips';
    chips.setAttribute('aria-hidden', 'true');
    const status = document.createElement('p');
    status.className = 'duel-cue-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-atomic', 'true');
    dock.append(chips, status);
    board.prepend(dock);

    const highlights = new Map();
    const chipTimers = new Map();
    let lastSequence = 0;
    let lastScores = null;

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
      status.textContent = '';
      lastSequence = 0;
      lastScores = null;
    }

    function update(cues, players) {
      const scores = players.map(({kills, extractions, captures}) => ({kills, extractions, captures}));
      const sequence = cues?.at(-1)?.sequence ?? 0;
      if (lastScores === null || sequence < lastSequence) {
        reset();
        lastSequence = sequence;
        lastScores = scores;
        return;
      }

      const changes = (cues ?? []).filter(cue => cue.sequence > lastSequence);
      for (const [seat, score] of scores.entries()) {
        for (const [name, type] of Object.entries(scoreTypes)) {
          const amount = score[name] - lastScores[seat][name];
          if (amount > 0) changes.push({type, seat, amount});
        }
      }
      lastSequence = sequence;
      lastScores = scores;
      if (!changes.length) return;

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
      status.textContent = messages.join('. ');
    }

    return {update, reset};
  }

  window.CTF_DUEL_CUES = {attach};
})();
