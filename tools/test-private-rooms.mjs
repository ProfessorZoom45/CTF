import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { viewForSeat } from '../match-referee.mjs';

const origin = process.argv[2] || 'http://127.0.0.1:8028';
const endpoint = origin + '/api/private-multiplayer';

async function request(route, { body, seat } = {}) {
  const response = await fetch(endpoint + route, {
    method:body === undefined ? 'GET' : 'POST',
    headers:{
      Origin:origin, 'Content-Type':'application/json',
      ...(seat ? {Authorization:'Bearer ' + seat.token} : {})
    },
    body:body === undefined ? undefined : JSON.stringify(body),
    signal:AbortSignal.timeout(10000)
  });
  return { status:response.status, ...await response.json() };
}

function fixturePlayer(secret) {
  return {
    chi:10000, kills:0, captures:0, extractions:0,
    hand:[secret + '-hand'], deck:[secret + '-deck'], fusionDeck:[secret + '-fusion'],
    catalysts:[{cardId:secret + '-catalyst', faceDown:true, position:'def'}],
    tricks:[{cardId:secret + '-trick', faceDown:true}],
    fieldTrick:{cardId:secret + '-field', faceDown:true},
    void:[], box:[], rfg:[]
  };
}

const fixture = {
  phaseName:'battle', activePlayer:0, turn:2, waitingForResponse:true, currentResponder:1,
  players:[fixturePlayer('alpha-secret'),fixturePlayer('beta-secret')],
  log:[{msg:'beta-secret-hand'}],
  duelCues:[{sequence:1, type:'spawn', seat:1, zone:2, privateName:'beta-secret-card'},
    {sequence:2, type:'destroyTrick', seat:0, targetSeat:1, zone:2, privateName:'beta-secret-trick'}],
  chain:[{cardId:'beta-secret-card'}],
  pendingAction:{manual:{cardId:'beta-secret-card'}},
  deckMeta:{p2:{main:['beta-secret-deck']}}
};
fixture.players[1].tricks[4] = {cardId:'public-scale',faceDown:false,isLibra:true,scale:6};
for (const [seat, own, other] of [[0,'alpha-secret','beta-secret'],[1,'beta-secret','alpha-secret']]) {
  const view = viewForSeat(fixture, seat, 7, [{revision:7, seat, action:'attack', phase:'battle', private:other}]);
  const serialized = JSON.stringify(view);
  assert(serialized.includes(own + '-hand'));
  assert(!serialized.includes(own + '-deck'));
  assert(!serialized.includes(other));
  assert.equal(view.players[1-seat].handCount,1);
  assert.deepEqual(view.players[1].tricks[4],{cardId:'public-scale',faceDown:false,scale:6});
  assert.equal(view.players[1-seat].tricks[0].scale,undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(view.duelCues)),[
    {sequence:1,type:'spawn',seat:1,zone:2}, {sequence:2,type:'destroyTrick',seat:0,zone:2,targetSeat:1}
  ]);
  assert.equal(view.players[1-seat].catalysts[0].faceDown,true);
}
const cleanup = {...fixture, waitingForResponse:false, phaseName:'end', pendingDiscard:{playerIdx:0,remaining:2}};
assert.equal(viewForSeat(cleanup,0,8,[]).pendingDiscard,true);
const cleanupObserver = viewForSeat(cleanup,1,8,[]);
assert.equal(cleanupObserver.pendingDiscard,false);
assert.equal(cleanupObserver.discardRemaining,2);
assert(!JSON.stringify(cleanupObserver).includes('alpha-secret'));
fixture.players[1].catalysts[0].faceDown = false;
const revealed = viewForSeat(fixture, 0, 8, []);
assert.equal(revealed.players[1].catalysts[0].cardId,'beta-secret-catalyst');
assert(!JSON.stringify(revealed).includes('beta-secret-hand'));
console.log('PASS per-seat allowlists hide draw order, other hand and Fusion IDs, set cards, and raw engine events');

const catalogue = vm.createContext({});
vm.runInContext('var window=globalThis;',catalogue);
for (const file of ['ctf-config.js','data.js','sets-2026-08-24-patch.js','sets-2026-08-25-patch.js','zf1-tutorial-data.js','deck-utils.js']) {
  vm.runInContext(await readFile(new URL('../assets/js/' + file,import.meta.url),'utf8'), catalogue);
}
const normalIds = vm.runInContext(`Array.from(new Map(CTF_CARDS.filter(c=>c.id && c.cardType==='Catalyst' &&
  c.sub!=='Token' && c.level>=1 && c.level<=4 && !CTFDeckUtils.isGreatCard(c) &&
  !/when|activate|face.down|spawn|enter.*field|only|cannot/i.test(c.desc||''))
  .map(c=>[c.name.toLowerCase(),c.id])).values())`,catalogue);
assert(normalIds.length>=80);

assert.equal((await request('/config')).transport,'private-referee');
const host = await request('/rooms',{body:{}});
assert.equal(host.status,201);
const root = '/rooms/' + host.code;
const guest = await request(root + '/join',{body:{}});
assert.equal(guest.status,200);
assert.equal((await request(root + '/events')).status,403);
for (const seat of [host,guest]) {
  assert.equal((await request(root + '/messages',{seat,body:{type:'authoritativeState',state:'client state'}})).status,400);
}
console.log('PASS seat authorization and rejection of client-authored state');

async function register(seat, main) {
  return request(root + '/messages',{seat,body:{type:'deckChoice',deck:{main}}});
}
assert.equal((await register(host,['unknown-card'])).status,400);
assert.equal((await register(host,normalIds.slice(0,40))).ready,false);
assert.equal((await register(guest,normalIds.slice(40,80))).ready,true);
const opener = await request(root + '/events',{seat:host});
const other = await request(root + '/events',{seat:guest});
assert.equal(opener.view.seat,0);
assert.equal(other.view.seat,1);
assert.equal(opener.view.players[0].hand.length,5);
assert.equal(other.view.players[1].hand.length,5);
for (const index of [0,1]) {
  const own = [opener,other][index].view;
  const opposing = [other,opener][index].view;
  assert(own.players[index].hand.every(id=>!JSON.stringify(opposing).includes(id)));
  assert.equal(own.players[1-index].deckCount,35);
}
console.log('PASS server deck validation and opening hands projected separately');

async function act(seat, action, revision) {
  return request(root + '/messages',{seat,body:{type:'actionRequest',action,revision}});
}
async function accepted(seat, action, view) {
  const result = await act(seat,action,view.revision);
  assert.equal(result.status,200,JSON.stringify({phase:view.phase,action,result}));
  return result.view;
}
async function advanceTo(seat, view, phase) {
  for (let steps = 0; view.phase !== phase && steps < 7; steps++) {
    view = await accepted(seat,{type:'advancePhase'},view);
  }
  assert.equal(view.phase,phase);
  return view;
}
let view = opener.view;
assert.equal((await act(guest,{type:'advancePhase',player:0},view.revision)).status,400);
assert.equal((await act(guest,{type:'advancePhase'},view.revision)).status,400);
view = await accepted(host,{type:'advancePhase'},view);
assert.equal((await act(host,{type:'advancePhase'},opener.view.revision)).status,409);
assert.equal((await act(host,{type:'advancePhase'},view.revision)).status,400);
view = await accepted(host,{type:'drawPhaseClick'},view);
view = await advanceTo(host,view,'action');
const setId = view.players[0].hand[0];
view = await accepted(host,{type:'setCatalyst',handIdx:0,zone:0},view);
assert.equal(view.players[0].catalysts[0].cardId,setId);
const observer = await request(root + '/events',{seat:guest});
assert.equal(observer.view.players[0].catalysts[0].faceDown,true);
assert(!JSON.stringify(observer.view).includes(setId));
const resumed = await request(root + '/join',{seat:guest,body:{}});
assert.equal(resumed.cursor,view.revision);
assert.deepEqual(resumed.snapshot,observer.view);
assert.equal((await request(root + '/events?after=' + resumed.cursor,{seat:guest})).view,null);
console.log('PASS server priority, stale-command rejection, hidden Set and private reconnect view');

view = await advanceTo(host,view,'resolution');
assert.deepEqual(view.choices.positionChanges,[]);
assert.equal((await act(host,{type:'resolutionFlipPosition',zoneIdx:0},view.revision)).status,400);
view = await advanceTo(host,view,'end');
view = await accepted(host,{type:'endPhaseAction',action:'endTurn'},view);
assert.equal(view.activeSeat,1);
view = (await request(root + '/events',{seat:guest})).view;
view = await accepted(guest,{type:'advancePhase'},view);
view = await accepted(guest,{type:'drawPhaseClick'},view);
view = await advanceTo(guest,view,'action');
view = await accepted(guest,{type:'normalSummon',handIdx:0,zone:0,position:'atk',tributeZones:[]},view);
view = await accepted(guest,{type:'advancePhase'},view);
assert.equal(view.phase,'battle');
view = await accepted(guest,{type:'attack',attackerZone:0,defenderZone:0},view);
assert.equal(view.prioritySeat,0);
assert(!JSON.stringify(view).includes(setId));
assert.equal((await act(guest,{type:'passChain'},view.revision)).status,400);
view = await accepted(guest,{type:'concede'},view);
assert.deepEqual(view.result,{winner:0,reason:'Concession'});
assert.equal((await act(host,{type:'passChain'},view.revision)).status,409);
assert.deepEqual((await request(root + '/events',{seat:host})).view.result,view.result);
console.log('PASS complete private duel flow and terminal concession during a Chain');

async function ready(seat, revision) {
  return request(root + '/messages',{seat,body:{type:'rematchRequest',revision}});
}
const nextHost = await ready(host,view.revision);
assert.equal(nextHost.status,200);
assert.deepEqual(nextHost.view.rematchReady,[true,false]);
assert.equal((await ready(guest,view.revision)).status,409);
const nextGuest = await ready(guest,nextHost.view.revision);
assert.equal(nextGuest.status,200);
assert.equal(nextGuest.view.turn,1);
assert.equal(nextGuest.view.phase,'turnStart');
assert.equal(nextGuest.view.result,null);
assert.equal(nextGuest.view.players[1].hand.length,5);
assert.equal(nextGuest.view.players[0].hand,undefined);
assert.equal((await request(root + '/events',{seat:host})).view.revision,nextGuest.view.revision);
console.log('PASS both seats ready a same-room rematch with a fresh private duel');

let next = (await request(root + '/events',{seat:host})).view;
next = await advanceTo(host,next,'draw');
next = await accepted(host,{type:'drawPhaseClick'},next);
next = await advanceTo(host,next,'action');
next = await accepted(host,{type:'setCatalyst',handIdx:0,zone:0},next);
next = await advanceTo(host,next,'end');
next = await accepted(host,{type:'endPhaseAction',action:'endTurn'},next);
next = await advanceTo(guest,next,'draw');
next = await accepted(guest,{type:'drawPhaseClick'},next);
next = await advanceTo(guest,next,'end');
next = await accepted(guest,{type:'endPhaseAction',action:'endTurn'},next);
next = await advanceTo(host,next,'draw');
next = await accepted(host,{type:'drawPhaseClick'},next);
next = await advanceTo(host,next,'resolution');
assert.deepEqual(next.choices.positionChanges,[0]);
assert.deepEqual((await request(root + '/events',{seat:guest})).view.choices.positionChanges,[]);
next = await accepted(host,{type:'resolutionFlipPosition',zoneIdx:0},next);
assert.equal(next.players[0].catalysts[0].faceDown,false);
assert.deepEqual(next.choices.positionChanges,[]);
console.log('PASS only the active seat sees eligible Resolution changes and a previous turn’s Set can flip once');

let checkedEight = false;
let checkedNine = false;
const seatSessions = [host,guest];
for (let turn = 0; turn < 10 && !checkedNine; turn++) {
  const player = next.activeSeat;
  const session = seatSessions[player];
  if (next.seat !== player) next = (await request(root+'/events',{seat:session})).view;
  if (next.phase === 'turnStart') {
    next = await advanceTo(session,next,'draw');
    next = await accepted(session,{type:'drawPhaseClick'},next);
  }
  next = await advanceTo(session,next,'end');
  assert.equal(next.handLimit,8);
  const handCount = next.players[player].handCount;
  next = await accepted(session,{type:'endPhaseAction',action:'endTurn'},next);
  if (handCount === 8) {
    assert.equal(next.activeSeat,1-player);
    assert.equal(next.discardRemaining,0);
    checkedEight = true;
  } else if (handCount === 9) {
    assert.equal(next.activeSeat,player);
    assert.equal(next.phase,'end');
    assert.equal(next.pendingDiscard,true);
    assert.equal(next.discardRemaining,1);
    const observer = (await request(root+'/events',{seat:seatSessions[1-player]})).view;
    assert.equal(observer.pendingDiscard,false);
    assert.equal(observer.discardRemaining,1);
    assert.equal((await act(seatSessions[1-player],{type:'discardForHandLimit',handIdx:0},next.revision)).status,400);
    next = await accepted(session,{type:'discardForHandLimit',handIdx:0},next);
    assert.equal(next.activeSeat,1-player);
    assert.equal(next.players[player].handCount,8);
    assert.equal(next.discardRemaining,0);
    checkedNine = true;
  }
}
assert(checkedEight && checkedNine);
console.log('PASS the online referee changes turns at eight and requires a discard at nine');
