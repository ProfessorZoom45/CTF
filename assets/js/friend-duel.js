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
    ['end','End','Choose an End Phase action or pass without paying. Discard to seven if required.']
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
      discardCount:next.discardRemaining ?? (next.pendingDiscard ? next.players[next.seat].handCount - 7 : 0),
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

  function cardTile(type, name, shortName, label) {
    const node = element('div', undefined, `playmat-slot ${type}`);
    node.setAttribute('role', 'group');
    node.setAttribute('aria-label', label);
    const empty = zoneLabel(name, shortName);
    node.append(empty);
    let lastCardKey = '';
    return {node, update(slot) {
      node.classList.toggle('is-occupied', !!slot);
      const key = slot ? JSON.stringify([slot.cardId, slot.faceDown, slot.position, slot.pressure, slot.counterPressure]) : '';
      if (key === lastCardKey) return;
      lastCardKey = key;
      node.replaceChildren(slot ? boardCard(slot) : empty);
    }};
  }

  function fieldPanel(target, title, opponent) {
    const header = element('header', undefined, 'playmat-seat');
    const score = element('p', undefined, 'playmat-score');
    const counts = element('p', undefined, 'playmat-hand-count');
    header.append(element('h2', title), score, counts);
    const deck = countTile('deck', 'Main Deck', 'Deck');
    const fusion = countTile('fusion', 'Fusion Deck', 'Fusion');
    const voidPile = pileTile('void', 'The Void', 'Void');
    const box = pileTile('box', 'The Box', 'Box');
    const field = cardTile('playmat-field', 'Field Trick', 'Field', 'Field Trick zone');
    const stack = element('div', undefined, 'playmat-stack');
    stack.append(field.node, box.node);
    const catalysts = Array.from({length:5}, (_, index) =>
      cardTile('catalyst-zone', 'Catalyst', `C${index + 1}`, `Catalyst zone ${index + 1}`));
    const tricks = Array.from({length:5}, (_, index) => {
      const libra = index === 0 || index === 4;
      return cardTile(libra ? 'trick-zone libra-zone' : 'trick-zone', libra ? 'Trick / Libra' : 'Trick',
        libra ? 'Libra' : `T${index + 1}`, `${libra ? 'Libra' : 'Trick'} zone ${index + 1}`);
    });
    const front = element('div', undefined, 'playmat-row');
    front.append(opponent ? voidPile.node : stack, ...catalysts.map(tile => tile.node), opponent ? stack : voidPile.node);
    const back = element('div', undefined, 'playmat-row');
    back.append(opponent ? deck.node : fusion.node, ...tricks.map(tile => tile.node), opponent ? fusion.node : deck.node);
    target.append(header, opponent ? back : front, opponent ? front : back);

    return player => {
      score.textContent = `Chi ${player.chi.toLocaleString()} · Kills ${player.kills} · Extractions ${player.extractions} · Captures ${player.captures}`;
      counts.textContent = `Hand ${player.handCount} · Main Deck ${player.deckCount} · Fusion ${player.fusionCount}`;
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
    libraSummon:'Libra Spawned', fusionSummon:'Fusion Spawned', attack:'Declared an attack',
    passChain:'Passed response', queueConcealedResponse:'Responded in the Chain',
    resolutionFlipPosition:'Changed a Catalyst’s position', endPhaseAction:'Resolved an End Phase action',
    discardForHandLimit:'Discarded for the hand limit', concede:'Conceded'
  };
  const actionLabel = key => labels[key] || 'Resolved an action';
  const option = (value, label) => ({value,label});
  const selector = (name, label, options, multiple = false) => ({name,label,options,multiple});
  const indexes = (slots, predicate, prefix) => slots.flatMap((slot,i) => predicate(slot)
    ? [option(i, `${prefix}${i + 1}${slot?.cardId ? ' · ' + cardName(slot.cardId) : slot ? ' · Face down' : ''}`)]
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
        const value = opt => field.options.find(item => String(item.value) === opt.value)?.value;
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
    if (!canAct) return;

    const phase = phases.find(([key])=>key === view.phase);
    const step = view.pendingDiscard ? 'discard' : view.phase === 'draw' && !view.drawResolved ? 'draw-card' : 'choice';
    const key = inChain ? `${room.code}:${view.revision}:chain` : `${room.code}:${duelStartRevision}:${view.turn}:${view.phase}:${step}`;
    let copy = byId('friend-duel-guidance').textContent;
    if (inChain) copy = view.choices.counters.length
      ? 'You have response priority. Play a legal Trick or pass.'
      : 'You have response priority. Pass to continue the Chain.';
    else if (view.pendingDiscard) {
      const count = view.discardRemaining ?? view.players[view.seat].handCount - 7;
      copy = `Choose ${count} ${count === 1 ? 'card' : 'cards'} to discard. Your turn ends when you have seven.`;
    } else if (view.phase === 'end') {
      copy = actions.length > 1
        ? 'Choose one action by sacrificing a Catalyst you own and control, or end your turn for free.'
        : 'End your turn for free. If you hold more than seven cards, discard down to seven first.';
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
    const occupied = indexes(me.catalysts,Boolean,'C');
    const empty = indexes(me.catalysts,slot=>!slot,'C');
    const hand = predicate => me.hand.flatMap((id,i)=>predicate(getCard(id)) ? [option(i,cardName(id))] : []);
    const catalysts = hand(card=>card?.cardType==='Catalyst');
    const tricks = hand(card=>card?.cardType?.endsWith('Trick'));
    const setHand = predicate => selector('handIdx','Hand card',hand(predicate));
    if (waitingForResponse) {
      simple('Pass Response',{type:'passChain'},true);
      prompt('Respond with a Trick','queueConcealedResponse',[
        selector('zone','Set Trick',choices.counters.map(i=>option(i,'T' + (i+1) + ' · ' + cardName(me.tricks[i]?.cardId))))
      ]);
      return;
    }
    if (pendingDiscard) {
      prompt('Discard to Seven','discardForHandLimit',[setHand(Boolean)],{primary:true});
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
    if (phase === 'action') {
      if (choices.normalSpawn) {
        prompt('Normal Spawn','normalSummon',[
          selector('handIdx','Catalyst',catalysts),selector('zone','Open Catalyst Zone',empty),
          selector('position','Position',[option('atk','Pressure'),option('def','Counter Pressure')]),
          selector('tributeZones','Tributes when required',occupied,true)
        ]);
        prompt('Set Catalyst','setCatalyst',[
          setHand(card=>card?.cardType==='Catalyst' && card.level>=1 && card.level<=4),
          selector('zone','Open Catalyst Zone',empty)
        ]);
      }
      prompt('Set Trick','setTrick',[
        selector('handIdx','Trick',tricks),selector('zone','Trick Zone',indexes(me.tricks,slot=>!slot,'T').filter(item=>item.value>0&&item.value<4))
      ]);
      prompt('Play Trick','activatePalmTrick',[setHand(card=>['Palm Trick','Field Trick'].includes(card?.cardType))]);
      prompt('Activate Set Palm Trick','activateSetPalmTrick',[
        selector('zone','Set Palm Trick',indexes(me.tricks,slot=>slot?.faceDown && getCard(slot.cardId)?.cardType==='Palm Trick','T'))
      ]);
      if (me.fieldTrick?.faceDown) simple('Activate Field Trick',{type:'activateSetFieldTrick'});
      prompt('Place Libra Scale','placeLibraScale',[
        selector('handIdx','Catalyst',catalysts),selector('zone','Open Libra Zone',indexes(me.tricks,slot=>!slot,'T').filter(item=>item.value===0||item.value===4))
      ]);
      if (me.tricks[0]?.cardId && me.tricks[4]?.cardId && empty.length && catalysts.length) {
        prompt('Libra Spawn','libraSummon',[
          selector('handIdxs','Catalysts in order',catalysts,true),
          selector('zoneIdxs','Open zones in order',empty,true)
        ]);
      }
      prompt('Fusion Spawn','fusionSummon',[
        selector('fusionDeckIdx','Fusion Catalyst',me.fusionDeck.map((id,i)=>option(i,cardName(id)))),
        selector('zone','Catalyst Zone',indexes(me.catalysts,()=>true,'C'))
      ]);
    }
    if (phase === 'battle' && !view.skippedBattle) {
      const defenders = indexes(other.catalysts, Boolean,'C');
      prompt('Declare Attack','attack',[
        selector('attackerZone','Your attacker',indexes(me.catalysts,slot=>slot?.position==='atk' && !slot.faceDown,'C')),
        selector('defenderZone','Attack target',defenders.length ? defenders : [option(-1,'Opposing Chi')])
      ],{onChange:({attackerZone, defenderZone})=>{
        const attacker = me.catalysts[attackerZone], target = other.catalysts[defenderZone];
        if (target?.faceDown) return 'The defender’s value will be known when it is revealed.';
        const recoil = target?.position === 'def' ? target.counterPressure - attacker?.pressure : 0;
        return recoil > 0 ? `At current values, this attack risks ${recoil} Chi before responses or effects.` : '';
      }});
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
        ...player.tricks.flatMap((slot,z) => slot ? [option(`${i}:${z}`, `Player ${i+1} · T${z+1} · ${slot.cardId ? cardName(slot.cardId) : 'Face down'}`)] : []),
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
