/* The browser sends choices and renders seat views. Duel state stays with the referee. */
(() => {
  const byId = id => document.getElementById(id);
  const lobby = byId('lobby');
  const duelPage = byId('friend-duel');
  const choiceDialog = byId('friend-duel-choice');
  const controlPanel = byId('friend-duel-controls');
  const joinInput = byId('join-input');
  const note = byId('friend-room-note');
  const configured = document.querySelector('meta[name="ctf-friend-room-api"]').content.trim();
  const local = ['127.0.0.1','localhost','[::1]'].includes(location.hostname);
  const phases = [
    ['turnStart','Turn Start','Start the turn and apply turn-start effects.'],
    ['draw','Draw','Draw one card, or skip the draw if the Main Deck is empty.'],
    ['ignition','Ignition','Apply eligible start-of-turn effects.'],
    ['action','Action','Spawn Catalysts, Set cards or play Tricks.'],
    ['battle','Battle','Attack with a Catalyst in Pressure position.'],
    ['resolution','Resolution','You may change the position of one eligible Catalyst.'],
    ['end','End','Choose an End Phase action or pass without paying. Follow any hand-limit prompt.']
  ];
  let endpoint;
  try {
    const url = new URL(local ? 'api/private-multiplayer/' : configured, location.href);
    if ((configured && url.protocol === 'https:' || local && url.origin === location.origin) &&
        !url.search && !url.hash && !url.username && !url.password) {
      if (!url.pathname.endsWith('/')) url.pathname += '/';
      endpoint = url;
    }
  } catch { /* The lobby reports an unavailable service. */ }

  let room = null;
  let view = null;
  let connected = false;
  let presence = null;
  let pending = false;
  let pollTimer;
  let choice;
  let duelStartRevision = 0;
  let actionError = '';
  const duelCues = window.CTF_DUEL_CUES?.attach(duelPage, cue => {
    const own = cue.seat === view.seat;
    const panel = byId(own ? 'friend-duel-board' : 'friend-duel-opponent');
    const score = panel.querySelector('.playmat-score');
    if (cue.type === 'turn') return [panel.querySelector('h2')];
    if (cue.type === 'specialSpawn') return [panel.querySelector('.playmat-special-count')];
    if (cue.type === 'rescue') {
      const other = byId(own ? 'friend-duel-opponent' : 'friend-duel-board');
      return [panel.querySelector('.playmat-deck'), other.querySelector('.playmat-box')];
    }
    if (cue.type === 'destroyTrick') {
      const target = byId(cue.targetSeat === view.seat ? 'friend-duel-board' : 'friend-duel-opponent');
      return [cue.zone === -1 ? target.querySelector('.playmat-field') : target.querySelectorAll('.trick-zone')[cue.zone]];
    }
    if (cue.type === 'spawn' || cue.type === 'destroy') {
      return [panel.querySelectorAll('.catalyst-zone')[cue.zone] ?? panel.querySelector('.playmat-void')];
    }
    if (cue.type === 'capture') return [score, panel.querySelector('.playmat-box')];
    if (cue.type === 'extraction') {
      return [score, byId('friend-duel-rfg').querySelectorAll('.playmat-rfg')[own ? 0 : 1]];
    }
    return [score];
  });

  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const cardName = id => getCard(id)?.name || 'Unknown card';
  function button(label, callback, primary = false) {
    const node = element('button', label, 'lb-btn ' + (primary ? 'lb-btn-fire' : 'lb-btn-ghost'));
    node.type = 'button';
    node.disabled = pending;
    node.addEventListener('click', callback);
    return node;
  }
  async function api(route, body, token) {
    if (!endpoint) throw Error('The online referee is unavailable here. Use the local preview to test Friend Rooms.');
    const response = await fetch(new URL(route, endpoint), {
      method:body === undefined ? 'GET' : 'POST',
      headers:{
        ...(body === undefined ? {} : {'Content-Type':'application/json'}),
        ...(token ? {Authorization:'Bearer ' + token} : {})
      },
      body:body === undefined ? undefined : JSON.stringify(body),
      cache:'no-store',
      signal:AbortSignal.timeout(9000)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw Error(result?.error || 'The referee service did not respond.');
    return result;
  }

  function storageKey(code) { return 'ctf:private-seat:' + endpoint?.href + code; }
  function savedToken(code) {
    try { return sessionStorage.getItem(storageKey(code)) || ''; } catch { return ''; }
  }
  function rememberSeat(seat) {
    try { sessionStorage.setItem(storageKey(seat.code), seat.token); } catch { /* Play can continue in this tab. */ }
  }

  function invitation(code) {
    const url = new URL('play.html', location.href);
    url.searchParams.set('room', code);
    return url;
  }
  function updateLink(code) {
    const link = invitation(code);
    byId('room-code').textContent = code;
    byId('room-code').hidden = false;
    byId('room-link').href = link.href;
    byId('room-link').hidden = false;
    byId('copy-room-link').hidden = !navigator.clipboard;
    joinInput.value = code;
    history.replaceState(null, '', link.href);
  }
  function selectedLegalDeck() {
    const deck = selectedDeckPayload();
    if (!deck || !CTFDeckUtils.validateDeck(deck, CTF_CARDS).ok) throw Error('Select a legal deck in the lobby.');
    return deck;
  }
  function lobbyBusy(value) {
    byId('create-btn').disabled = value || !endpoint;
    byId('join-btn').disabled = value || !endpoint;
  }
  async function enter(kind, code) {
    if (room) return;
    const status = byId(kind === 'create' ? 'create-status' : 'join-status');
    lobbyBusy(true);
    status.textContent = 'Connecting to the referee…';
    try {
      const token = kind === 'join' ? savedToken(code) : '';
      const deck = token ? null : selectedLegalDeck();
      const seat = kind === 'create'
        ? await api('rooms', {})
        : await api('rooms/' + code + '/join', {}, token);
      rememberSeat(seat);
      updateLink(seat.code);
      if (!seat.registered && !seat.snapshot) {
        await api('rooms/' + seat.code + '/messages', {type:'deckChoice',deck:deck || selectedLegalDeck()}, seat.token);
      }
      room = seat;
      presence = seat.presence || null;
      byId('cancel-waiting-room').hidden = false;
      lobby.querySelectorAll('[data-local-mode]').forEach(node => { node.disabled = true; });
      status.textContent = 'Waiting for both players and their decks.';
      if (seat.snapshot) acceptView(seat.snapshot);
      void poll(seat);
    } catch (error) {
      lobbyBusy(false);
      status.textContent = error.message;
    }
  }

  function acceptView(next) {
    if (!next || view && next.revision < view.revision) return;
    if (!view || view.result && !next.result) {
      duelStartRevision = next.revision;
      duelCues?.reset();
    }
    if (!view || next.revision > view.revision) actionError = '';
    if (choiceDialog.open && view && next.revision > view.revision) choiceDialog.close();
    view = next;
    duelPage.hidden = false;
    lobby.style.display = 'none';
    render();
    duelCues?.update(next.duelCues, next.players, {
      turn:next.turn, activeSeat:next.activeSeat, phase:next.phase, finished:!!next.result,
      discardCount:next.discardRemaining ?? 0, handLimit:next.handLimit ?? window.CTF_CONFIG.game.handLimit,
      canChoose:next.activeSeat === next.seat,
      turnLabel:next.activeSeat === next.seat ? 'Your Turn' : 'Opponent’s Turn'
    });
  }

  async function poll(seat) {
    if (room !== seat) return;
    try {
      const update = await api('rooms/' + seat.code + '/events?after=' + (view?.revision || 0), undefined, seat.token);
      if (room !== seat) return;
      const old = connected;
      connected = update.connected;
      presence = update.presence || null;
      if (update.view) acceptView(update.view);
      else if (view && old !== connected) render();
      else renderPresence();
    } catch {
      if (room !== seat) return;
      connected = false;
      presence = null;
      if (view) render();
      else byId('create-status').textContent = 'Trying to reconnect to the referee…';
    }
    if (room === seat) pollTimer = setTimeout(() => poll(seat), view?.result ? 1400 : 750);
  }

  async function send(body) {
    if (!room || !view || pending) return;
    const seat = room;
    pending = true;
    actionError = '';
    renderControls();
    try {
      const result = await api('rooms/' + seat.code + '/messages', {...body, revision:view.revision}, seat.token);
      if (room === seat) {
        if ('presence' in result) presence = result.presence;
        acceptView(result.view);
      }
    } catch (error) {
      if (room === seat) {
        actionError = error.message;
        byId('friend-duel-status').textContent = actionError;
      }
    } finally {
      pending = false;
      if (room === seat) renderControls();
    }
  }
  const act = action => send({type:'actionRequest',action});

  function zoneLabel(name, shortName) {
    const label = element('span', name, 'zone-label');
    label.dataset.zoneName = name;
    label.dataset.zoneShort = shortName;
    return label;
  }

  function countTile(type, name, shortName) {
    const node = element('div', undefined, `playmat-slot playmat-${type}`);
    const counter = element('strong', '0', 'playmat-count');
    node.append(zoneLabel(name, shortName), counter);
    return {node, update(count) { counter.textContent = count; }};
  }

  function pileTile(type, name, shortName) {
    const node = element('details', undefined, `playmat-slot playmat-pile playmat-${type}`);
    const summary = element('summary', undefined, 'playmat-pile-summary');
    const counter = element('strong', '0', 'playmat-count');
    const list = element('ul', undefined, 'playmat-pile-cards');
    summary.append(zoneLabel(name, shortName), counter);
    node.append(summary, list);
    let previous;
    return {node, update(cards) {
      if (previous?.length === cards.length && cards.every((id, index) => id === previous[index])) return;
      previous = cards;
      counter.textContent = cards.length;
      list.replaceChildren(...(cards.length ? cards.map(id => element('li', cardName(id))) : [element('li', 'Empty')]));
    }};
  }

  function boardCard(slot) {
    const known = slot.cardId ? getCard(slot.cardId) : null;
    const name = known?.name || (slot.faceDown ? 'Face-down card' : 'Unknown card');
    const card = element(known ? 'button' : 'div', undefined, 'playmat-card');
    if (known) {
      card.type = 'button';
      card.setAttribute('aria-label', `Card text: ${name}`);
      card.addEventListener('click', () => inspectCardText(known.id, card));
    }
    card.classList.toggle('face-down', slot.faceDown);
    card.title = slot.faceDown && known ? `${name} · Face down` : name;
    const art = !slot.faceDown && cardArtUrl(known);
    if (art) {
      const image = element('img', undefined, 'playmat-card-art');
      image.alt = '';
      image.decoding = 'async';
      image.addEventListener('error', () => image.remove(), {once:true});
      image.src = art;
      card.append(image);
    }
    card.append(element('strong', name, 'playmat-card-name'));
    if (slot.faceDown && known) card.append(element('span', 'Face down', 'playmat-card-stats'));
    if (slot.position && known && Number.isFinite(slot.pressure) && Number.isFinite(slot.counterPressure)) {
      const position = slot.position === 'atk' ? 'Pressure' : 'Counter Pressure';
      const stats = element('span', `${position === 'Pressure' ? 'P' : 'CP'} · ${slot.pressure}/${slot.counterPressure}`, 'playmat-card-stats');
      stats.title = `${position} · ${slot.pressure}/${slot.counterPressure}`;
      card.append(stats);
    }
    return card;
  }

  const trickRow = window.CTF_CONFIG.game.trickRow;

  function cardTile(type, name, shortName, label, showMarker = false) {
    const node = element('div', undefined, `playmat-slot ${type}`);
    node.setAttribute('role', 'group');
    node.setAttribute('aria-label', label);
    const empty = zoneLabel(name, shortName);
    if (showMarker) node.title = label;
    node.append(empty);
    let lastCardKey = '';
    return {node, update(slot) {
      node.classList.toggle('is-occupied', !!slot);
      const key = slot ? JSON.stringify([slot.cardId, slot.faceDown, slot.position, slot.pressure, slot.counterPressure, slot.scale]) : '';
      if (key === lastCardKey) return;
      lastCardKey = key;
      node.replaceChildren(slot ? boardCard(slot) : empty);
      if (showMarker) {
        const mode = Number.isFinite(slot?.scale) ? ` · Scale ${slot.scale}` : '';
        node.title = label + mode;
        node.setAttribute('aria-label', label + mode);
        if (slot) {
          const marker = element('span', shortName + mode, 'back-row-zone-marker');
          marker.setAttribute('aria-hidden','true');
          node.append(marker);
        }
      }
    }};
  }

  function fieldPanel(target, title, opponent) {
    const header = element('header', undefined, 'playmat-seat');
    const score = element('p', undefined, 'playmat-score');
    const counts = element('p', undefined, 'playmat-hand-count');
    const spawns = element('p', undefined, 'playmat-special-count playmat-hand-count');
    header.append(element('h2', title), score, counts, spawns);
    const deck = countTile('deck', 'Main Deck', 'Deck');
    const fusion = countTile('fusion', 'Fusion Deck', 'Fusion');
    const voidPile = pileTile('void', 'The Void', 'Void');
    const box = pileTile('box', 'The Box', 'Box');
    const field = cardTile('playmat-field', 'Field Trick', 'Field', 'Field Trick zone');
    const stack = element('div', undefined, 'playmat-stack');
    stack.append(field.node, box.node);
    const catalysts = Array.from({length:5}, (_, index) =>
      cardTile('catalyst-zone', 'Catalyst', `C${index + 1}`, `Catalyst zone ${index + 1}`));
    const tricks = trickRow.map(({label,shortLabel,libra}) =>
      cardTile(libra ? 'trick-zone libra-zone' : 'trick-zone', label, shortLabel, label, true));
    const front = element('div', undefined, 'playmat-row');
    front.append(opponent ? voidPile.node : stack, ...catalysts.map(tile => tile.node), opponent ? stack : voidPile.node);
    const back = element('div', undefined, 'playmat-row');
    back.append(opponent ? deck.node : fusion.node, ...tricks.map(tile => tile.node), opponent ? fusion.node : deck.node);
    target.append(header, opponent ? back : front, opponent ? front : back);

    return player => {
      score.textContent = `Chi ${player.chi.toLocaleString()} · Kills ${player.kills} · Extractions ${player.extractions} · Captures ${player.captures}`;
      counts.textContent = `Hand ${player.handCount} · Main Deck ${player.deckCount} · Fusion ${player.fusionCount}`;
      spawns.textContent = `Special Spawns ${player.specialSummonCount ?? 0}/${window.CTF_CONFIG?.game?.shotgun?.maxSpecialSummonsPerTurn ?? 5}`;
      deck.update(player.deckCount);
      fusion.update(player.fusionCount);
      voidPile.update(player.void);
      box.update(player.box);
      field.update(player.fieldTrick);
      catalysts.forEach((tile, index) => tile.update(player.catalysts[index]));
      tricks.forEach((tile, index) => tile.update(player.tricks[index]));
    };
  }

  const paintOpponent = fieldPanel(byId('friend-duel-opponent'), 'Opponent’s field', true);
  const paintOwn = fieldPanel(byId('friend-duel-board'), 'Your field', false);
  const opponentRfg = pileTile('rfg', 'Opponent · Removed from Game', 'Opp. RFG');
  const ownRfg = pileTile('rfg', 'You · Removed from Game', 'Your RFG');
  byId('friend-duel-rfg').append(opponentRfg.node, ownRfg.node);

  function renderPresence() {
    const countdown = byId('friend-duel-countdown');
    if (!countdown) return;
    const deadline = presence?.reconnectUntil?.[1-view?.seat];
    const remaining = deadline === null || deadline === undefined ? 0 : Math.max(0, Math.ceil((deadline-presence.now)/1000));
    const idle = presence?.idleUntil ? Math.max(0, Math.ceil((presence.idleUntil-presence.now)/1000)) : 0;
    const label = view?.result ? '' : remaining ? `Opponent reconnect window · ${remaining}s` :
      connected && idle && idle <= 60 ? `Time until inactivity draw · ${idle}s` : '';
    countdown.hidden = !label;
    countdown.textContent = label;
  }

  function render() {
    const {seat, players, activeSeat, prioritySeat, phase, turn, result} = view;
    const me = players[seat], other = players[1-seat];
    byId('friend-duel-room').textContent = 'Room ' + room.code + ' · Player ' + (seat + 1);
    let status = prioritySeat === seat ? 'Your action' : 'Waiting for your opponent';
    if (result) status = result.winner < 0 ? 'Draw' : result.winner === seat ? 'You win' : 'Your opponent wins';
    if (!connected && !result) status = presence ? 'Waiting for your opponent to reconnect' : 'Reconnecting to the referee';
    byId('friend-duel-status').textContent = `Turn ${turn} · ${status}${result ? ' · ' + result.reason : ''}`;
    renderPresence();
    byId('friend-duel-phases').replaceChildren(...phases.map(([key, name]) => {
      const step = element('li', name);
      if (key === phase) step.setAttribute('aria-current','step');
      return step;
    }));
    byId('friend-duel-guidance').textContent = result ? 'Choose a deck and confirm a rematch, or return to the lobby.'
      : view.skippedBattle ? 'The first player skips Battle on their first turn.'
      : view.waitingForResponse ? 'Resolve the Chain before continuing.'
      : (phases.find(([key]) => key === phase)?.[2] || '');
    paintOpponent(other);
    paintOwn(me);
    opponentRfg.update(other.rfg);
    ownRfg.update(me.rfg);
    const hand = element('div', undefined, 'friend-duel-zones');
    me.hand.forEach((id, index) => {
      const card = getCard(id), item = element('details', undefined, 'friend-duel-card');
      item.append(element('summary', (index + 1) + '. ' + cardName(id)),
        element('span', card?.cardType || 'Card'));
      if (card?.cardType === 'Catalyst') item.append(element('span', `Rank ${card.level} · P ${card.pr} · CP ${card.cp}`));
      if (card?.desc) item.append(element('p', card.desc));
      if (card) item.append(button('Card Text', event => inspectCardText(id, event.currentTarget)));
      hand.append(item);
    });
    byId('friend-duel-hand').replaceChildren(element('h2','Your hand'),hand);
    byId('friend-duel-log').replaceChildren(...view.events.map(event =>
      element('li', `Player ${event.seat + 1} · ${actionLabel(event.action)}`)));
    renderControls();
  }

  const labels = {
    advancePhase:'Continued to next phase', drawPhaseClick:'Resolved Draw',
    normalSummon:'Normal Spawned', setCatalyst:'Set a Catalyst', setTrick:'Set a Trick',
    activatePalmTrick:'Played a Trick', activateSetPalmTrick:'Activated a Set Trick',
    activateSetFieldTrick:'Activated a Field Trick', placeLibraScale:'Placed a Libra Scale',
    libraSummon:'Libra Spawned', fusionSummon:'Fusion Spawned', fusionSummonDetailed:'Fusion Spawned',
    specialSummonSerpent:'Special Spawned Serpent', resolveAnmChoice:'Resolved a card effect', attack:'Declared an attack',
    passChain:'Passed response', queueConcealedResponse:'Responded in the Chain',
    resolutionFlipPosition:'Changed a Catalyst’s position', endPhaseAction:'Resolved an End Phase action',
    discardForHandLimit:'Discarded for the hand limit', concede:'Conceded'
  };
  const actionLabel = key => labels[key] || 'Resolved an action';
  const option = (value, label) => ({value,label});
  const selector = (name, label, options, multiple = false) => ({name,label,options,multiple});
  const indexes = (slots, predicate, prefix) => slots.flatMap((slot,i) => predicate(slot)
    ? [option(i, `${prefix === 'T' ? trickRow[i].label : prefix + (i + 1)}${slot?.cardId ? ' · ' + cardName(slot.cardId) : slot ? ' · Face down' : ''}`)]
    : []);

  function choose(title, fields, submit, onChange) {
    byId('friend-choice-title').textContent = title;
    byId('friend-choice-note').textContent = '';
    const container = byId('friend-choice-fields');
    const inputs = fields.map(field => {
      const select = element('select');
      select.multiple = field.multiple;
      select.name = field.name;
      select.id = 'friend-choice-' + field.name;
      select.required = !field.multiple;
      for (const item of field.options) {
        const opt = element('option', item.label);
        opt.value = String(item.value);
        select.append(opt);
      }
      const label = element('label', field.label);
      label.htmlFor = select.id;
      const row = element('div', undefined, 'friend-choice-field');
      row.append(label,select);
      return {field, row, select};
    });
    function currentValues() {
      return Object.fromEntries(inputs.map(({field, select}) => {
        const value = opt => opt ? field.options.find(item => String(item.value) === opt.value)?.value : undefined;
        return [field.name, field.multiple ? Array.from(select.selectedOptions,value) : value(select.selectedOptions[0])];
      }));
    }
    choice = () => submit(currentValues());
    if (onChange) {
      const update = () => { byId('friend-choice-note').textContent = onChange(currentValues()); };
      inputs.forEach(({select}) => select.addEventListener('change',update));
      update();
    }
    container.replaceChildren(...inputs.map(({row})=>row));
    choiceDialog.showModal();
  }

  function renderControls() {
    if (!view) return;
    controlPanel.replaceChildren();
    const actions = [];
    appendControls((label, run, primary = false, popupLabel = label) => {
      controlPanel.append(button(label,run,primary));
      actions.push({label:popupLabel,run,primary,disabled:pending});
    });
    updateDuelWindows(actions);
  }

  function updateDuelWindows(actions) {
    const windows = window.CTF_DUEL_WINDOWS;
    if (!windows) return;
    const canAct = !!(room && view && connected && !view.result && view.prioritySeat === view.seat && actions.length);
    const inChain = canAct && view.waitingForResponse;
    if (!inChain) windows.update('chain',{show:false});
    if (!canAct || inChain) windows.update('next',{show:false});
    if (canAct && view.effectChoice) {
      windows.update('next',{key:'effect:'+view.revision,title:view.effectChoice.title,copy:view.effectChoice.prompt,actions,show:true});
      return;
    }
    if (!canAct) return;

    const phase = phases.find(([key])=>key === view.phase);
    const step = view.pendingDiscard ? 'discard' : view.phase === 'draw' && !view.drawResolved ? 'draw-card' : 'choice';
    const key = inChain ? `${room.code}:${view.revision}:chain` : `${room.code}:${duelStartRevision}:${view.turn}:${view.phase}:${step}`;
    let copy = byId('friend-duel-guidance').textContent;
    if (inChain) copy = view.choices.counters.length
      ? 'You have response priority. Play a legal Trick or pass.'
      : 'You have response priority. Pass to continue the Chain.';
    else if (view.pendingDiscard) {
      const count = view.discardRemaining;
      const handLimit = view.handLimit ?? window.CTF_CONFIG.game.handLimit;
      copy = `Discard ${count} ${count === 1 ? 'card' : 'cards'} to reach ${handLimit}. Resolve each card’s effects as you go.`;
    } else if (view.phase === 'end') {
      copy = actions.length > 1
        ? 'Choose one action by sacrificing a Catalyst you own and control, or end your turn for free.'
        : 'End your turn for free. The game will prompt you if you need to discard.';
    }
    const title = inChain ? 'Chain response' : `Next step · ${view.pendingDiscard ? 'Hand limit' : phase?.[1] || 'Your turn'}`;
    windows.update(inChain ? 'chain' : 'next',{key,title,copy:actionError || copy,actions,show:true});
  }

  function appendControls(addAction) {
    const {seat, players, phase, prioritySeat, waitingForResponse, pendingDiscard, result, choices} = view;
    const me = players[seat], other = players[1-seat];
    const simple = (label, command, primary, popupLabel) => addAction(label,()=>act(command),primary,popupLabel);
    const prompt = (label, type, fields, {params = {}, onChange, primary = false} = {}) => {
      if (fields.some(field => !field.multiple && !field.options.length)) return;
      addAction(label,()=>choose(label, fields, data=>act({type,...params,...data}),onChange),primary);
    };
    if (result) {
      const deck = element('select');
      deck.id = 'friend-rematch-deck';
      const label = element('label','Rematch deck');
      label.htmlFor = deck.id;
      const last = element('option','Keep current deck');
      last.value = '';
      deck.append(last);
      for (const item of lobbyDecks) {
        if (!CTFDeckUtils.validateDeck(item.deck,CTF_CARDS).ok) continue;
        const opt = element('option',item.name);
        opt.value = item.id;
        deck.append(opt);
      }
      const ready = view.rematchReady?.[seat];
      const rematch = button(ready ? 'Rematch ready' : 'Ready for Rematch', () => send({
        type:'rematchRequest', deck:lobbyDecks.find(item=>item.id===deck.value)?.deck
      }),true);
      rematch.disabled ||= !!ready;
      controlPanel.append(label,deck,rematch);
      if (view.rematchReady?.[1-seat]) controlPanel.append(element('p','Your opponent is ready.'));
      return;
    }
    if (!connected) return;
    controlPanel.append(button('Concede Duel',() => choose('Concede this duel?',[],()=>act({type:'concede'}))));
    if (prioritySeat !== seat) return;
    if (view.effectChoice) {
      const effect = view.effectChoice;
      addAction('Resolve Effect',()=>choose(effect.title,[selector('value',effect.prompt,effect.options)],
        ({value})=>act({type:'resolveAnmChoice',value})),true);
      return;
    }
    const occupied = indexes(me.catalysts,Boolean,'C');
    const empty = indexes(me.catalysts,slot=>!slot,'C');
    const hand = predicate => me.hand.flatMap((id,i)=>predicate(getCard(id)) ? [option(i,cardName(id))] : []);
    const catalysts = hand(card=>card?.cardType==='Catalyst');
    const tricks = hand(card=>card?.cardType?.endsWith('Trick'));
    const setHand = predicate => selector('handIdx','Hand card',hand(predicate));
    if (waitingForResponse) {
      simple('Pass Response',{type:'passChain'},true);
      prompt('Chain a Quick Palm','queueQuickPalmResponse',[
        selector('handIdx','Quick Palm in hand',(choices.quickPalms ?? []).map(i=>option(i,cardName(me.hand[i]))))
      ]);
      const responses = choices.counters.map(i=>option(i,trickRow[i].label + ' · ' + cardName(me.tricks[i]?.cardId)));
      if (responses.length) addAction('Respond with a Trick',()=>choose('Respond with a Trick',
        [selector('zone','Set Trick',responses)],({zone})=>{
          const cards = choices.chosenOne?.[zone];
          if (!cards?.length) return act({type:'queueConcealedResponse',zone});
          choose('The Chosen One',[selector('choiceCardId','Catalyst from your Main Deck',cards)],
            manual=>act({type:'queueConcealedResponse',zone,manual}));
        }));
      return;
    }
    if (pendingDiscard) {
      prompt('Choose a Card to Discard','discardForHandLimit',[setHand(Boolean)],{primary:true});
      return;
    }
    if (phase === 'draw' && !view.drawResolved) {
      const draw = Boolean(me.deckCount);
      simple(draw ? 'Draw Card' : 'Skip Draw',{type:'drawPhaseClick'},true,draw ? 'Draw from Main Deck' : 'Skip Empty Draw');
      return;
    }
    if (phase !== 'end') {
      const next = phases[phases.findIndex(([key])=>key === phase) + 1]?.[1];
      simple('Continue',{type:'advancePhase'},true,next ? `Go to ${next}` : 'Continue');
    }
    const anm = choices.anm;
    if (phase === 'ignition' && anm?.toolbox.length) {
      prompt('Use Toolbox','toolboxIgnition',[selector('handIdx','Equip Palm Trick',
        anm.toolbox.map(i=>option(i,cardName(me.hand[i]))))]);
    }
    if (phase === 'action') {
      if (choices.normalSpawn) {
        prompt('Normal Spawn','normalSummon',[
          selector('handIdx','Catalyst',catalysts.filter(item=>item.value!==anm?.serpent)),selector('zone','Open Catalyst Zone',empty),
          selector('position','Position',[option('atk','Pressure'),option('def','Counter Pressure')]),
          selector('tributeZones','Tributes when required',occupied,true)
        ]);
        prompt('Set Catalyst','setCatalyst',[
          setHand(card=>card?.cardType==='Catalyst' && card.level>=1 && card.level<=4),
          selector('zone','Open Catalyst Zone',empty)
        ]);
      }
      prompt('Set Trick','setTrick',[
        selector('handIdx','Palm or Concealed Trick',tricks.filter(item=>getCard(me.hand[item.value])?.cardType!=='Field Trick')),
        selector('zone','Trick or Libra Zone',indexes(me.tricks,slot=>!slot,'T'))
      ]);
      prompt('Set Field Trick','setTrick',[setHand(card=>card?.cardType==='Field Trick')],{params:{zone:-1}});
      const canChoosePalm = data => !data || (data.kind === 'equip' ? data.zones.length : data.double || data.revive.length);
      const activatePalmFrom = (label, field, options, details, type) => {
        const valid = options.filter(item=>canChoosePalm(details?.[item.value]));
        if (!valid.length) return;
        addAction(label,()=>choose(label,[selector(field,'Palm Trick',valid)],selected=>{
          const command = {type,...selected};
          const data = details?.[selected[field]];
          if (!data) return act(command);
          if (data.kind === 'equip') {
            const targets = indexes(players[data.seat].catalysts,Boolean,'C').filter(item=>data.zones.includes(item.value));
            return choose('Choose Equip Catalyst',[selector('targetZone','Face-up Catalyst',targets)],
              manual=>act({...command,manual}));
          }
          const modes = [
            ...(data.double ? [option('double','Double your FIRE Catalysts’ Pressure · 2,000 Chi')] : []),
            ...(data.revive.length ? [option('revive','Revive one FIRE Catalyst · 1,000 Chi')] : [])
          ];
          choose('Phoenix Soul',[selector('mode','Choose one effect',modes)],({mode})=>{
            if (mode === 'double') return act({...command,manual:{mode}});
            choose('Phoenix Soul',[selector('voidIdx','FIRE Catalyst in your Void',data.revive.map(i=>option(i,cardName(me.void[i]))))],
              ({voidIdx})=>act({...command,manual:{mode,voidIdx}}));
          });
        }));
      };
      activatePalmFrom('Play Palm Trick','handIdx',hand(card=>card?.cardType==='Palm Trick'),choices.palmHand,'activatePalmTrick');
      activatePalmFrom('Activate Set Palm Trick','zone',indexes(me.tricks,slot=>slot?.faceDown && getCard(slot.cardId)?.cardType==='Palm Trick','T'),
        choices.palmSet,'activateSetPalmTrick');
      if (me.fieldTrick?.faceDown) simple('Activate Field Trick',{type:'activateSetFieldTrick'});
      prompt('Place Libra Scale','placeLibraScale',[
        selector('handIdx','Normal Catalyst',catalysts.filter(item=>isNormalCatalystCard(getCard(me.hand[item.value])))),
        selector('zone','Open Libra Zone',indexes(me.tricks,slot=>!slot,'T').filter(item=>trickRow[item.value].libra))
      ]);
      if (anm?.road) {
        const targets = [...(anm.road.deck ? [option(-1,'Search Main Deck')] : []),
          ...anm.road.void.map(i=>option(i,cardName(me.void[i])+' · Void'))];
        if (targets.length) addAction('Use Road To Greatness',()=>choose('Road To Greatness',[selector('index','Remove two counters',targets)],
          ({index})=>act({type:'activateRoadToGreatness',source:index<0?'deck':'void',index})));
      }
      if (anm?.ultimate.length) {
        prompt('Use Ultimate Price','activateUltimatePrice',[selector('zone','Active Ultimate Price',
          indexes(me.tricks,Boolean,'T').filter(item=>anm.ultimate.includes(item.value)))]);
      }
      if (anm?.ace) {
        const targets = players.flatMap((player,targetSeat)=>indexes(player.catalysts,slot=>slot && !slot.faceDown &&
          !(targetSeat===seat && slot.cardId==='anm-000-acethegreat'),'C').map(item=>
          option(targetSeat+':'+item.value,'Player '+(targetSeat+1)+' · '+item.label)));
        if (targets.length) addAction('Use Ace The Great',()=>choose('Ace The Great',[selector('target','Effect to copy · 1,500 Chi',targets)],({target})=>{
          const [targetSeat,targetZone] = target.split(':').map(Number);
          act({type:'activateAceCopy',targetSeat,targetZone});
        }));
      }
      if (anm?.serpent >= 0 && empty.length) {
        const materials = alignment => me.void.flatMap((id,i)=>getCard(id)?.cardType==='Catalyst' &&
          getCard(id)?.alignment?.toLowerCase()===alignment ? [option(i,cardName(id))] : []);
        const earth = materials('earth'), wind = materials('wind');
        if (earth.length >= 2 && wind.length >= 2) {
          addAction('Special Spawn Serpent',()=>choose('Serpent',[
            selector('zone','Open Catalyst Zone',empty),selector('earth','Choose two EARTH Catalysts',earth,true),
            selector('wind','Choose two WIND Catalysts',wind,true)
          ],({zone,earth,wind})=>{
            if (earth.length !== 2 || wind.length !== 2) return void (byId('friend-duel-status').textContent = 'Choose exactly two EARTH and two WIND Catalysts.');
            act({type:'specialSummonSerpent',handIdx:anm.serpent,zone,voidIdxs:[...earth,...wind]});
          }));
        }
      }
      const libra = catalysts.filter(item => choices.libraHand?.includes(item.value));
      if (libra.length && empty.length) {
        prompt('Libra Spawn','libraSummon',[
          selector('handIdxs','Catalysts between the Scales',libra,true),
          selector('zoneIdxs','Open zones in order',empty,true)
        ]);
      }
      const fusions = choices.fusions ?? [];
      if (fusions.length) addAction('Fusion Spawn',()=>choose('Choose a Fusion Spawn',[
        selector('plan','Fusion and materials',fusions.map((plan,index) => option(index,
          `${cardName(me.fusionDeck[plan.fusionDeckIdx])} · ${plan.removeMode === 'rfg' ? 'Fusion Zone' : 'Fusion Dance'} · ${[
            ...plan.fieldIdxs.map(i => 'C' + (i+1)),
            ...plan.handIdxs.map(i => 'Hand ' + (i+1))
          ].join(' + ')}`)))
      ], ({plan:index})=>{
        const plan = fusions[index];
        const fusion = getCard(me.fusionDeck[plan.fusionDeckIdx]);
        const fields = [selector('zone','Catalyst Zone',plan.zones.map(i=>option(i,'C'+(i+1))))];
        if (/destin/i.test(fusion?.name || '')) {
          const candidates = hand(card => card?.cardType==='Catalyst' && card.pr<=1000 &&
            card.kinds?.some(kind=>kind.toLowerCase()==='warrior')).filter(item => !plan.handIdxs.includes(item.value));
          fields.push(selector('destinHandIdx','Optional Warrior Spawn',[option(-1,'Skip'),...candidates]));
        }
        choose('Resolve the Fusion Spawn',fields,({zone,destinHandIdx=-1})=>
          act({type:'fusionSummonDetailed',fusionDeckIdx:plan.fusionDeckIdx,zone,fieldIdxs:plan.fieldIdxs,
            handIdxs:plan.handIdxs,removeMode:plan.removeMode,destinHandIdx})
        );
      }));
    }
    if (phase === 'battle' && !view.skippedBattle) {
      const legal = choices.attacks ?? [];
      const candidates = indexes(me.catalysts,slot=>slot?.position==='atk' && !slot.faceDown,'C')
        .filter(item=>legal[item.value]?.length);
      if (candidates.length) addAction('Declare Attack',()=>choose('Declare Attack',
        [selector('attackerZone','Your attacker',candidates)],({attackerZone})=>{
          const targets = legal[attackerZone].map(zone=>zone===-1 ? option(-1,'Opposing Chi') :
            option(zone,`C${zone+1} · ${other.catalysts[zone]?.cardId ? cardName(other.catalysts[zone].cardId) : 'Face down'}`));
          choose('Declare Attack',[selector('defenderZone','Attack target',targets)],
            ({defenderZone})=>act({type:'attack',attackerZone,defenderZone}),({defenderZone})=>{
              const attacker = me.catalysts[attackerZone], target = other.catalysts[defenderZone];
              if (target?.faceDown) return 'The defender’s value will be known when it is revealed.';
              const recoil = target?.position === 'def' ? target.counterPressure - attacker?.pressure : 0;
              return recoil > 0 ? `At current values, this attack risks ${recoil} Chi before responses or effects.` : '';
            });
        }));
    }
    if (phase === 'resolution') {
      const available = occupied.filter(item => !choices.positionChanges || choices.positionChanges.includes(item.value));
      prompt('Change Catalyst Position','resolutionFlipPosition',[selector('zoneIdx','Your Catalyst',available)]);
    }
    if (phase === 'end') {
      simple('End Turn',{type:'endPhaseAction',action:'endTurn'},true);
      const payment = selector('sacrificeZone','Catalyst you own and control',occupied.filter(item=>choices.payWith.includes(item.value)));
      for (const [action,label,box,targets] of [['extraction','Extract',me.box,choices.extract],['rescue','Rescue',other.box,choices.rescue]]) {
        prompt(label,'endPhaseAction',[payment,selector('targetIdx','Box target',targets.map(i=>option(i,cardName(box[i]))))],{params:{action}});
      }
      const destroy = players.flatMap((player,i) => [
        ...player.tricks.flatMap((slot,z) => slot ? [option(`${i}:${z}`, `Player ${i+1} · ${trickRow[z].label} · ${slot.cardId ? cardName(slot.cardId) : 'Face down'}`)] : []),
        ...(player.fieldTrick ? [option(`${i}:field`,`Player ${i+1} · Field Trick`)] : [])
      ]);
      if (payment.options.length && destroy.length) addAction('Destroy Trick',()=>choose('Destroy Trick', [
        payment,selector('target','Trick target',destroy)
      ], ({sacrificeZone,target})=>{
        const [player,z] = target.split(':');
        act({type:'endPhaseAction',action:'destroyTrick',sacrificeZone,
          targetIdx:z==='field'?{player:Number(player),kind:'field'}:{player:Number(player),zone:Number(z)}});
      }));
    }
  }

  choiceDialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    const execute = choice;
    choiceDialog.close();
    execute?.();
  });
  byId('friend-choice-cancel').addEventListener('click',()=>choiceDialog.close());
  byId('create-btn').addEventListener('click',()=>enter('create'));
  byId('join-btn').addEventListener('click',()=>{
    const code = joinInput.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      byId('join-status').textContent = 'Enter a six-character room code.';
      return;
    }
    void enter('join',code);
  });
  byId('copy-room-link').addEventListener('click',async()=>{
    try {
      await navigator.clipboard.writeText(byId('room-link').href);
      byId('create-status').textContent = 'Invitation link copied.';
    } catch { byId('create-status').textContent = 'Copy the invitation link shown with the room code.'; }
  });
  function returnToLobby(){
    duelCues?.reset();
    room = null;
    view = null;
    connected = false;
    presence = null;
    actionError = '';
    updateDuelWindows([]);
    clearTimeout(pollTimer);
    byId('cancel-waiting-room').hidden = true;
    byId('room-code').hidden = true;
    byId('room-link').hidden = true;
    byId('copy-room-link').hidden = true;
    byId('create-status').textContent = '';
    byId('join-status').textContent = '';
    lobby.querySelectorAll('[data-local-mode]').forEach(node => { node.disabled = false; });
    duelPage.hidden = true;
    lobby.style.display = '';
    lobbyBusy(false);
    const url = new URL(location.href);
    url.searchParams.delete('room');
    history.replaceState(null,'',url.href);
    joinInput.focus();
  }
  byId('friend-duel-leave').addEventListener('click',returnToLobby);
  byId('cancel-waiting-room').addEventListener('click',returnToLobby);
  if (!endpoint) note.textContent = 'Friend Rooms need a connected referee service. Guided Play, CPU and local hot-seat are available here.';
  lobbyBusy(false);
  const requested = new URLSearchParams(location.search).get('room')?.toUpperCase();
  if (endpoint && requested && /^[A-Z0-9]{6}$/.test(requested) && savedToken(requested)) void enter('join',requested);
})();
