const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname,'..');
const context = vm.createContext({console, setTimeout, clearTimeout, URL, URLSearchParams});
vm.runInContext('var window = globalThis; var document = {querySelectorAll:()=>[],querySelector:()=>null,addEventListener:()=>{}};',context);
for (const file of ['ctf-config.js','data.js','sets-2026-08-24-patch.js','sets-2026-08-25-patch.js','zf1-tutorial-data.js','deck-utils.js','starter-decks-2026-08-25.js','engine.js','cpu-browser.js']) {
  vm.runInContext(fs.readFileSync(path.join(root,'assets/js',file),'utf8'),context,{filename:file});
}
vm.runInContext(`
globalThis.testCards = [
 {id:'qa-low',name:'QA Low',cardType:'Catalyst',sub:'Normal',level:2,pr:1000,cp:800,desc:'',great:false},
 {id:'qa-high',name:'QA High',cardType:'Catalyst',sub:'Normal',level:8,pr:2200,cp:2000,desc:'',great:false},
 {id:'qa-mid',name:'QA Mid',cardType:'Catalyst',sub:'Normal',level:4,pr:1600,cp:1200,desc:'',great:false},
 {id:'qa-great',name:'QA Great',cardType:'Catalyst',sub:'Normal',level:4,pr:1000,cp:900,desc:'',great:false},
 {id:'qa-greatness',name:'QA Greatness',cardType:'Catalyst',sub:'Normal',level:4,pr:1000,cp:900,desc:'',great:true},
 {id:'qa-recoil',name:'QA Guard',cardType:'Catalyst',sub:'Normal',level:4,pr:1000,cp:1600,desc:''},
 {id:'qa-flip-guard',name:'QA Flip Guard',cardType:'Catalyst',sub:'Effect',level:4,pr:1000,cp:800,desc:'Flip: gain 800 Counter Pressure.'},
 {id:'qa-flip-counter',name:'QA Flip Counter',cardType:'Counter Trick',sub:'Counter',desc:'Negate a Catalyst effect.'},
 {id:'qa-trick',name:'QA Trick',cardType:'Palm Trick',sub:'Normal',level:0,pr:0,cp:0,desc:'',great:false}
]; CTF_CARDS.push(...testCards);
regEffect('qa-flip-guard',{type:'onFlip',action:'boostSelfCP',amount:800});
globalThis.fresh = () => createGameState({main:Array(40).fill('qa-mid'),noShuffle:true},{main:Array(40).fill('qa-mid'),noShuffle:true});
globalThis.phase = (s,name) => {s.phaseName=name;s.phase=PHASES.indexOf(name);s.turn=2;s.isP1FirstTurn=false;return s;};
globalThis.slot = (id,position='atk') => ({cardId:id,position,faceDown:false,attackedThisTurn:false});
`,context);
let passed=0, failed=0;
function test(name,code) {
 try { vm.runInContext(`(()=>{${code}})()`,context); passed++; console.log('PASS '+name); }
 catch(error) {failed++;console.log('FAIL '+name+': '+error.message);}
}
context.assert=assert;
test('opening Chi, hand, zones and deck conservation',`const s=fresh();assert.equal(s.players[0].chi,10000);assert.equal(s.players[0].hand.length,5);assert.equal(s.players[0].deck.length,35);assert.equal(s.players[0].catalysts.length,5);assert.equal(s.players[0].tricks.length,5);`);
test('empty deck continues without loss',`const s=fresh();s.players[0].deck=[];assert.equal(drawCard(s,0),null);assert.equal(s.gameOver,false);`);
test('seven canonical phases',`assert.equal(PHASES.join(','),'turnStart,draw,ignition,action,battle,resolution,end');`);
test('manual draw once per phase',`const s=phase(fresh(),'draw');assert.equal(handleDrawPhaseClick(s).ok,true);assert.equal(handleDrawPhaseClick(s).ok,false);assert.equal(s.players[0].hand.length,6);`);
test('normal spawn only on own Action Phase',`const s=fresh();assert.equal(normalSummon(s,0,0,0,'atk',[]).ok,false);phase(s,'action');assert.equal(normalSummon(s,1,0,0,'atk',[]).ok,false);assert.equal(normalSummon(s,0,0,0,'atk',[]).ok,true);assert.equal(normalSummon(s,0,0,1,'atk',[]).ok,false);`);
test('duel cues record resolved Normal and Special Spawns',`
 const s=phase(fresh(),'action');
 assert(!normalSummon(s,1,0,0,'atk',[]).ok);
 assert.equal(s.duelCues,undefined);
 assert(normalSummon(s,0,0,1,'atk',[]).ok);
 assert(specialSummonToZone(s,0,'qa-low',3,'QA').ok);
 assert.equal(JSON.stringify(s.duelCues),JSON.stringify([
  {sequence:1,type:'spawn',seat:0,zone:1},
  {sequence:2,type:'specialSpawn',seat:0,amount:1},
  {sequence:3,type:'spawn',seat:0,zone:3}
 ]));
`);
test('duel cues wait for the Chain and show actual Chi loss and the destroyed zone',`
 const s=phase(fresh(),'battle');
 s.players[0].catalysts[0]=slot('qa-mid');
 s.players[1].catalysts[2]=slot('qa-low');
 s.players[1].chi=400;
 assert(declareAttack(s,0,0,1,2).ok);
 assert.equal(s.duelCues,undefined);
 assert(passChain(s,1).ok);
 assert.equal(s.duelCues,undefined);
 assert(passChain(s,0).ok);
 assert.equal(s.players[0].kills,1);
 assert.equal(s.players[1].chi,0);
 const damage=s.duelCues.find(cue=>cue.type==='damage');
 const destroyed=s.duelCues.find(cue=>cue.type==='destroy');
 assert.equal(damage.seat,1);
 assert.equal(damage.amount,400);
 assert.equal(destroyed.seat,1);
 assert.equal(destroyed.zone,2);
 assert.equal(s.duelCues.length,2);
`);
test('duel cue history is bounded and keeps its sequence',`
 const s=fresh();
 for(let i=0;i<40;i++) applyChiDamage(s,s.players[0],1);
 assert.equal(s.duelCues.length,32);
 assert.equal(s.duelCues[0].sequence,9);
 assert.equal(s.duelCues.at(-1).sequence,40);
`);
test('The back row labels map to both dual-use Libra Zones and three Trick Zones',`
 assert.deepEqual(ENGINE_CFG.trickRow.map(zone=>zone.label),[
   'Libra Zone 1','Trick Zone 1','Trick Zone 2','Trick Zone 3','Libra Zone 2'
 ]);
 const s=phase(fresh(),'action'),p=s.players[0];
 p.hand=['qa-trick','qa-flip-counter','qa-low','qa-high','qa-mid'];
 assert(setTrick(s,0,0,0).ok);
 assert(setTrick(s,0,0,4).ok);
 assert(!placeLibraScale(s,0,0,0).ok);
 assert(!placeLibraScale(s,0,1,4).ok);
 assert.equal(getLibraScales(s,0),null);
 assert(destroyTrickTarget(s,{player:0,kind:'trick',zone:0}));
 assert(destroyTrickTarget(s,{player:0,kind:'trick',zone:4}));
 assert(!placeLibraScale(s,0,0,1).ok);
 assert(placeLibraScale(s,0,0,0).ok);
 assert(placeLibraScale(s,0,0,4).ok);
 assert(!setTrick(s,0,0,0).ok);
 assert.equal(p.tricks[0].scale,2);
 assert.equal(p.tricks[4].scale,8);
 assert(libraSummon(s,0,[0],[0]).ok);
`);
test('Equip and Continuous Tricks from hand can use an open Libra Zone',`
 const s=phase(fresh(),'action'),p=s.players[0];
 p.hand=['zf1-011','anm-001-toolbox'];
 p.catalysts[0]=slot('qa-mid');
 p.tricks[1]=p.tricks[2]=p.tricks[3]={cardId:'qa-trick',faceDown:true};
 assert(activatePalmTrick(s,0,0,{targetZone:0}).ok);
 assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(p.tricks[0].equipEffect,'rapier');
 assert(activatePalmTrick(s,0,0).ok);
 assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(p.tricks[4].cardId,'anm-001-toolbox');
 assert.equal(p.tricks[4].faceDown,false);
 assert.equal(getLibraScales(s,0),null);
`);
test('An outer-zone Set Trick can respond in a Chain',`
 const s=phase(fresh(),'action'),p=s.players[0],q=s.players[1];
 p.hand=['qa-flip-counter'];q.hand=['qa-trick'];
 assert(setTrick(s,0,0,4).ok);
 s.activePlayer=1;s.turn++;
 assert(activatePalmTrick(s,1,0).ok);
 assert(queueConcealedResponse(s,0,4).ok);
 assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert(!s.waitingForResponse);
 assert(s.log.some(entry=>entry.msg.includes('negated Link 1')));
`);
test('set Rapier requires a later Action Phase and keeps its chosen attachment across turns',`
 let s=phase(fresh(),'action');
 let p=s.players[0];
 p.hand=['zf1-011'];
 p.catalysts[0]=slot('qa-mid');
 p.catalysts[1]=slot('zf1-010');
 assert(setTrick(s,0,0,1).ok);
 assert(!activateSetPalmTrick(s,0,1,{targetZone:1}).ok);
 s.turn++;
 assert(!activateSetPalmTrick(s,0,1,{}).ok);
 assert.equal(p.tricks[1].faceDown,true);
 assert.equal(activateSetPalmTrick(s,0,1,{targetZone:1}).waiting,true);
 assert.equal(getEffectivePressure(s,0,1),2000);
 assert(passChain(s,1).ok);
 assert(passChain(s,0).ok);
 assert.equal(p.tricks[1].equippedTo,p.catalysts[1]._equipTargetId);
 assert.equal(getEffectivePressure(s,0,0),1600);
 assert.equal(getEffectivePressure(s,0,1),3000);
 assert(!p.void.includes('zf1-011'));
 s=deserializeState(serializeState(s));
 p=s.players[0];
 endTurn(s); endTurn(s);
 assert.equal(getEffectivePressure(s,0,1),3000);
 assert.equal(p.tricks[1].faceDown,false);
`);
test('hand Equips need a free back-row zone and lose their effects when detached',`
 const s=phase(fresh(),'action'),p=s.players[0];
 p.hand=['zf1-017','zf1-011'];
 p.catalysts[0]=slot('zf1-010');
 const c=getCard(p.catalysts[0].cardId);
 p.tricks.fill({cardId:'qa-trick',faceDown:true});
 assert(!activatePalmTrick(s,0,0,{targetZone:0}).ok);
 assert.equal(p.hand.length,2);
 p.tricks[2]=null;
 assert.equal(activatePalmTrick(s,0,0,{targetZone:0}).waiting,true);
 assert(passChain(s,1).ok); assert(passChain(s,0).ok);
 assert.equal(slotHasAlignment(p.catalysts[0],c,'Fire',s),true);
 assert.equal(slotHasAlignment(p.catalysts[0],c,'Light',s),false);
 assert.equal(slotHasKind(p.catalysts[0],c,'Vampire',s),true);
 assert(destroyTrickTarget(s,{player:0,kind:'trick',zone:2},'QA'));
 assert.equal(slotHasAlignment(p.catalysts[0],c,'Light',s),true);
 assert.equal(slotHasKind(p.catalysts[0],c,'Vampire',s),false);
 assert(activatePalmTrick(s,0,0,{targetZone:0}).waiting);
 assert(passChain(s,1).ok); assert(passChain(s,0).ok);
 p.catalysts[0].faceDown=true;
 checkWinConditions(s);
 assert.equal(p.tricks[2],null);
 assert.equal(p.void.filter(id=>id==='zf1-011').length,1);
`);
test('Rapier pierces Counter Pressure and goes to the Void when its bearer is used as a Tribute',`
 const s=phase(fresh(),'action'),p=s.players[0],opp=s.players[1];
 p.hand=['zf1-011','qa-high'];
 p.catalysts[0]=slot('qa-mid');
 p.catalysts[1]=slot('qa-low');
 assert(activatePalmTrick(s,0,0,{targetZone:0}).waiting);
 assert(passChain(s,1).ok); assert(passChain(s,0).ok);
 phase(s,'battle');
 opp.catalysts[0]=slot('qa-low','def');
 assert(declareAttack(s,0,0,1,0).ok);
 assert(passChain(s,1).ok); assert(passChain(s,0).ok);
 assert.equal(opp.chi,8400);
 assert.equal(p.box[0],'qa-low');
 phase(s,'action');
 assert(normalSummon(s,0,0,2,'atk',[0,1]).ok);
 assert.equal(p.tricks[1],null);
 assert(p.void.includes('zf1-011'));
`);
test('face-down Catalyst Set uses the Normal Spawn and enters CP',`const s=phase(fresh(),'action');assert.equal(setCatalyst(s,0,0,0).ok,true);assert.equal(s.players[0].catalysts[0].faceDown,true);assert.equal(s.players[0].catalysts[0].position,'def');assert.equal(normalSummon(s,0,0,1,'atk',[]).ok,false);`);
test('a newly Set Catalyst waits until a later turn before either manual reveal',`
 const s=phase(fresh(),'action');
 s.players[0].hand=['qa-low'];
 assert.equal(setCatalyst(s,0,0,0).ok,true);
 assert.equal(changePosition(s,0,0).ok,false);
 phase(s,'resolution');
 assert.equal(changeCatalystPositionInResolution(s,0,0).ok,false);
 assert.equal(s.players[0].catalysts[0].faceDown,true);
 endTurn(s); endTurn(s);
 phase(s,'action');
 assert.equal(changePosition(s,0,0).ok,true);
 assert.equal(s.players[0].catalysts[0].faceDown,false);
 assert.equal(s.players[0].catalysts[0].position,'atk');
 assert.equal(s.waitingForResponse,false);
 phase(s,'resolution');
 assert.equal(changeCatalystPositionInResolution(s,0,0).ok,false);
`);
test('manual Action and Resolution reveals give an eligible printed Flip effect Chain priority',`
 for(const name of ['action','resolution']){
  const s=phase(fresh(),name);
  const catalyst=s.players[0].catalysts[0]={...slot('qa-flip-guard','def'),faceDown:true};
  const flip=name==='action'?changePosition:changeCatalystPositionInResolution;
  assert.equal(flip(s,0,0).waiting,true);
  assert.equal(catalyst.faceDown,false);
  assert.equal(catalyst.position,'atk');
  assert.equal(s.currentResponder,1);
  assert.equal(getEffectiveCounterPressure(s,0,0),800);
  assert.equal(passChain(s,1).ok,true);
  assert.equal(passChain(s,0).ok,true);
  assert.equal(s.waitingForResponse,false);
  assert.equal(getEffectiveCounterPressure(s,0,0),1600);
 }
`);
test('high-Rank Catalyst cannot use the no-Tribute Set procedure',`const s=phase(fresh(),'action');s.players[0].hand=['qa-high'];assert.equal(setCatalyst(s,0,0,0).ok,false);assert.equal(s.players[0].hand.length,1);`);
test('Libra scales require outer Normal Catalysts',`const s=phase(fresh(),'action');s.players[0].hand=['qa-low','qa-high'];assert.equal(placeLibraScale(s,0,0,1).ok,false);assert.equal(placeLibraScale(s,0,0,0).ok,true);assert.equal(placeLibraScale(s,0,0,4).ok,true);`);
test('Libra group costs one spawn and one Shotgun draw',`const s=phase(fresh(),'action');s.players[0].tricks[0]={cardId:'qa-low',isLibra:true};s.players[0].tricks[4]={cardId:'qa-high',isLibra:true};s.players[0].hand=['qa-mid','qa-mid'];const n=s.players[1].hand.length;assert.equal(libraSummon(s,0,[0,1],[0,1]).ok,true);assert.equal(s.players[0].specialSummonCount,1);assert.equal(s.players[1].hand.length,n+1);`);
test('Shotgun waits for the whole Libra group to resolve',`const s=phase(fresh(),'action');s.players[0].tricks[0]={cardId:'qa-low',isLibra:true};s.players[0].tricks[4]={cardId:'qa-high',isLibra:true};s.players[0].hand=['qa-mid','qa-mid'];const original=drawCard;let calls=0;drawCard=(state,player)=>{calls++;assert.equal(state.players[0].hand.length,0);assert(state.players[0].catalysts[0]);assert(state.players[0].catalysts[1]);return original(state,player);};try{assert(libraSummon(s,0,[0,1],[0,1]).ok);assert.equal(calls,1);const messages=s.log.map(x=>x.msg);assert(messages.findIndex(m=>m.includes('to C2'))<messages.findIndex(m=>m.includes('Shotgun Rule')));}finally{drawCard=original;}`);
test('Shotgun resolves after placement and before on-Spawn effects',`const s=phase(fresh(),'action'),n=s.players[1].hand.length,original=runOnSummonScripts;let ran=false;runOnSummonScripts=(state,player,zone)=>{ran=true;assert.equal(state.players[player].catalysts[zone].cardId,'qa-mid');assert.equal(state.players[1].hand.length,n+1);};try{assert(specialSummonToZone(s,0,'qa-mid',0,'QA').ok);assert(ran);const messages=s.log.map(x=>x.msg);assert(messages.findIndex(m=>m.includes('Special Spawn resolved:'))<messages.findIndex(m=>m.includes('Shotgun Rule')));}finally{runOnSummonScripts=original;}`);
test('strict Libra bounds and duplicate selections',`const s=phase(fresh(),'action');s.players[0].tricks[0]={cardId:'qa-low',isLibra:true};s.players[0].tricks[4]={cardId:'qa-high',isLibra:true};s.players[0].hand=['qa-low','qa-mid'];assert.equal(libraSummon(s,0,[0],[0]).ok,false);assert.equal(libraSummon(s,0,[1,1],[0,1]).ok,false);`);
test('five Special Spawns cap; failed spawn draws nothing',`const s=phase(fresh(),'action');for(let i=0;i<5;i++)assert.equal(specialSummonToZone(s,0,'qa-mid',i,'test').ok,true);s.players[0].catalysts[0]=null;const n=s.players[1].hand.length;assert.equal(specialSummonToZone(s,0,'qa-mid',0,'test').ok,false);assert.equal(s.players[1].hand.length,n);`);
test('Fusion Zone works from either seat, pays exact materials, and is limited to once per turn',`
 const s=phase(fresh(),'action'), p=s.players[0], opponent=s.players[1];
 const himura=CTF_CARDS.find(c=>c.name==='Himura Kenshin').id;
 const sano=CTF_CARDS.find(c=>c.name==='Sanosuke').id;
 const fusion='anm-001-kenosuke';
 p.fusionDeck=[fusion,fusion];p.hand=[sano,sano];p.catalysts[2]={...slot(himura),owner:1};p.catalysts[3]=slot(himura);
 opponent.fieldTrick={cardId:'anm-037-fusionzone',faceDown:true};
 assert.equal(getAvailableFusionSummons(s,0).length,0);
 opponent.fieldTrick.faceDown=false;
 assert(getAvailableFusionSummons(s,0,true).some(plan=>plan.fieldIdxs[0]===2&&plan.zones.includes(2)));
 const hand=opponent.hand.length;
 assert(fusionSummonDetailed(s,0,0,2,[2],[0],'rfg').ok);
 assert.equal(p.catalysts[2].cardId,fusion);
 assert(p.rfg.includes(sano));assert(opponent.rfg.includes(himura));
 assert.equal(p.specialSummonCount,1);assert.equal(opponent.hand.length,hand+1);
 assert(!fusionSummonDetailed(s,0,0,3,[3],[0],'rfg').ok);
 assert.deepEqual(Array.from(p.hand),[sano]);assert.equal(p.catalysts[3].cardId,himura);
`);
test('Fusion and both Libra members respect the cap without consuming materials',`
 const s=phase(fresh(),'action'), p=s.players[0];
 const himura=CTF_CARDS.find(c=>c.name==='Himura Kenshin').id;
 const sano=CTF_CARDS.find(c=>c.name==='Sanosuke').id;
 p.fusionEnabled=true;p.fusionDeck=['anm-001-kenosuke'];p.hand=[sano,'qa-mid','qa-mid'];
 p.catalysts[0]=slot(himura);p.specialSummonCount=5;
 p.tricks[0]={cardId:'qa-low',isLibra:true};p.tricks[4]={cardId:'qa-high',isLibra:true};
 assert(!fusionSummonDetailed(s,0,0,0,[0],[0],'void').ok);
 assert(!libraSummon(s,0,[1,2],[1,2]).ok);
 assert.equal(p.hand.length,3);assert.equal(p.catalysts[0].cardId,himura);
 assert.equal(p.fusionDeck.length,1);assert(p.fusionEnabled);
`);
test('ANM Spawn Tricks preserve cards and Chi when the Spawn cannot occur',`
 const s=phase(fresh(),'action'), p=s.players[0];
 p.hand=['anm-002-ultimateprice','anm-003-phoenixsoul','anm-003-keepitmoving'];
 p.deck=['qa-mid'];p.void=['anm-025-infernodragon'];p.specialSummonCount=5;
 assert(!activatePalmTrick(s,0,0,{deckIdx:0}).ok);
 assert(!activatePalmTrick(s,0,1,{mode:'revive',voidIdx:0}).ok);
 assert(!activatePalmTrick(s,0,2).ok);
 assert.equal(p.chi,10000);assert.equal(p.deck.length,1);
 assert.equal(p.void.length,1);assert.equal(p.hand.length,3);
 p.specialSummonCount=4;
 const before=s.players[1].hand.length;
 assert(activatePalmTrick(s,0,2).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(p.specialSummonCount,5);assert.equal(s.players[1].hand.length,before+1);
 assert.equal(p.catalysts.filter(slot=>slot?.cardId==='__buck_token_1000__'&&slot._cannotBeTributed).length,3);
 assert.equal(p.hand.length,2);
`);
test('Every Libra member gets its on-Spawn hook after one Shotgun draw',`
 const s=phase(fresh(),'action'), p=s.players[0], opponent=s.players[1];
 p.tricks[0]={cardId:'qa-low',isLibra:true};p.tricks[4]={cardId:'qa-high',isLibra:true};
 p.hand=['qa-mid','qa-mid'];const before=opponent.hand.length, original=runOnSummonScripts, hooks=[];
 runOnSummonScripts=(state,player,zone)=>{ assert.equal(opponent.hand.length,before+1);hooks.push(zone); };
 try{assert(libraSummon(s,0,[0,1],[0,1]).ok);assert.deepEqual(hooks.sort(),[0,1]);}
 finally{runOnSummonScripts=original;}
`);
test('a turn switch clears both players’ Special Spawn counts',`
 const s=phase(fresh(),'end');
 s.players[0].specialSummonCount=2;s.players[1].specialSummonCount=1;
 s.players[0]._fusionZoneUsed=true;s.players[1]._fusionZoneUsed=true;
 finalizeTurnSwitch(s);
 assert.equal(s.activePlayer,1);
 assert(s.players.every(p=>p.specialSummonCount===0&&!p._fusionZoneUsed));
`);
test('Blazing Inferno stays face-up, buffs both seats and is destroyed with Volcano',`
 const s=phase(fresh(),'action'), p=s.players[0], opponent=s.players[1];
 p.hand=['anm-024-blazeinginferno'];
 assert(!activatePalmTrick(s,0,0).ok);
 opponent.fieldTrick={cardId:'tt1-016-volcano',faceDown:false};
 p.catalysts[0]=slot('anm-025-infernodragon');opponent.catalysts[0]=slot('anm-025-infernodragon');
 const before=[getEffectivePressure(s,0,0),getEffectivePressure(s,1,0)];
 assert(activatePalmTrick(s,0,0).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(p.tricks[1].cardId,'anm-024-blazeinginferno');
 assert.equal(getEffectivePressure(s,0,0),before[0]+1300);
 assert.equal(getEffectivePressure(s,1,0),before[1]+1300);
 destroyTrickTarget(s,{kind:'field',player:1});reconcileAttachedPalmTricks(s);
 assert.equal(p.tricks[1],null);assert(p.void.includes('anm-024-blazeinginferno'));
`);
test("Lightning Strike responds from hand and resolves one group before the attack",`
 const s=phase(fresh(),'battle'), attacker=s.players[0], responder=s.players[1];
 attacker.catalysts[0]=slot('qa-mid');attacker.hand=[];
 responder.hand=['anm-005-lightningstrike'];
 assert(declareAttack(s,0,0,1,-1).ok);
 assert.deepEqual(getRespondableQuickPalms(s,1),[0]);assert(queueQuickPalmResponse(s,1,0).ok);
 assert(passChain(s,0).ok);assert(passChain(s,1).ok);
 assert.equal(responder.specialSummonCount,1);assert.equal(attacker.hand.length,1);
 assert.equal(responder.catalysts.filter(item=>item?.cardId==='__buck_token_1500__').length,3);
 assert.equal(responder.chi,10000);
`);
test("A Counter stops a Lightning Strike group without Shotgun or consumed Spawn allowance",`
 const s=phase(fresh(),'battle'), p=s.players[0], q=s.players[1];
 p.catalysts[0]=slot('qa-mid');p.tricks[1]={cardId:'qa-flip-counter',faceDown:true};
 q.hand=['anm-005-lightningstrike'];const hand=p.hand.length;
 assert(declareAttack(s,0,0,1,-1).ok);assert(queueQuickPalmResponse(s,1,0).ok);
 assert(queueConcealedResponse(s,0,1).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(q.specialSummonCount,0);assert.equal(p.hand.length,hand);assert(q.void.includes('anm-005-lightningstrike'));
`);
test("Three-Token effects require three open zones and preserve the hand card when blocked",`
 const s=phase(fresh(),'action'), p=s.players[0];
 p.hand=['anm-003-keepitmoving'];for(let i=0;i<3;i++)p.catalysts[i]=slot('qa-mid');
 assert(!activatePalmTrick(s,0,0).ok);assert.equal(p.specialSummonCount,0);assert.equal(p.hand.length,1);
`);
test("Aoshi’s Commands asks each controller independently and awards no Kills",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 p.hand=['anm-003-aoshiscommands'];p.catalysts[0]=slot('qa-low');p.catalysts[1]=slot('qa-mid');
 q.catalysts[0]=slot('qa-low');q.catalysts[1]=slot('qa-recoil');
 assert(activatePalmTrick(s,0,0).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(getAnmChoice(s,0).options.length,2);assert.equal(getAnmChoice(s,1),null);
 assert(!resolveAnmChoice(s,1,1).ok);assert(!advancePhase(s).ok);
 assert(resolveAnmChoice(s,0,1).ok);assert(p.catalysts[1] && q.catalysts[0]);
 assert.equal(getAnmChoice(s,0),null);assert(resolveAnmChoice(s,1,0).ok);
 assert.equal(p.catalysts[1],null);assert.equal(q.catalysts[0],null);
 assert(p.catalysts[0] && q.catalysts[1]);assert.equal(p.kills+q.kills,0);
`);
test("Kauro’s Cry offers only Himura choices and leaves unrelated cards in the Deck",`
 const s=phase(fresh(),'action'), p=s.players[0];
 const himura=CTF_CARDS.find(c=>c.name==='Himura Kenshin').id;
 p.hand=['anm-011-kauroscry'];p.deck=['qa-low',himura,himura];
 assert(activatePalmTrick(s,0,0).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(getAnmChoice(s,0).options.length,1);assert(!resolveAnmChoice(s,0,'qa-low').ok);
 assert(resolveAnmChoice(s,0,himura).ok);assert.equal(p.hand[0],himura);assert(p.deck.includes('qa-low'));
`);
test("Aearth opens a Palm-only search after a direct attack despite an earlier battle result",`
 const s=phase(fresh(),'battle'), p=s.players[0];
 p.catalysts[0]=slot('anm-010-aearth');p.deck=['qa-low','qa-trick'];
 s.lastBattleResult={type:'kill'};
 assert(executeAttackCore(s,0,0,1,-1).ok);
 assert.equal(getAnmChoice(s,0).options[0].value,'qa-trick');
 assert(resolveAnmChoice(s,0,'qa-trick').ok);assert(p.hand.includes('qa-trick'));
`);
test("Amakakuro requires face-up Himura and destroys opposing cards without a Kill",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 const himura=CTF_CARDS.find(c=>c.name==='Himura Kenshin').id;
 p.hand=['anm-013-amakakuroryonoherimeki'];q.catalysts[0]={...slot(himura),faceDown:true};
 assert(!activatePalmTrick(s,0,0).ok);assert.equal(p.chi,10000);
 q.catalysts[0].faceDown=false;q.catalysts[2]=slot('qa-mid');
 assert(activatePalmTrick(s,0,0).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(p.chi,8000);assert(q.catalysts.every(item=>!item));assert.equal(p.kills,0);
`);
test("Terra’s Past stays attached and gives only Terra-Slade’s Partner direct attack access",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 p.hand=["anm-004-terraspast"];
 p.catalysts[0]=slot('qa-mid');p.catalysts[1]=slot('anm-000-terrasladespartner');q.catalysts[0]=slot('qa-low');
 const before=getEffectivePressure(s,0,1);
 assert(!activatePalmTrick(s,0,0,{targetZone:0}).ok);
 assert(activatePalmTrick(s,0,0,{targetZone:1}).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(getEffectivePressure(s,0,1),before+500);assert(getLegalAttackTargets(s,0,1).includes(-1));
 assert(!getLegalAttackTargets(s,0,0).includes(-1));
 assert(destroyTrickTarget(s,{player:0,zone:1}));
 assert.equal(getEffectivePressure(s,0,1),before);assert(!getLegalAttackTargets(s,0,1).includes(-1));
`);
test("Reaper bypasses a Sword requirement and caps attachments at two",`
 const s=phase(fresh(),'action'), p=s.players[0];
 p.hand=['anm-012-reversebladesword','anm-022-rapier','anm-002-curseoftheflameghost'];
 p.catalysts[0]=slot('anm-021-reapermasterswordsman');const before=getEffectivePressure(s,0,0);
 assert(activatePalmTrick(s,0,0,{targetZone:0}).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(getEffectivePressure(s,0,0),before+900);
 assert(activatePalmTrick(s,0,0,{targetZone:0}).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(getEffectivePressure(s,0,0),before+1900);
 assert(!activatePalmTrick(s,0,0,{targetZone:0}).ok);
 p.catalysts[0].faceDown=true;reconcileAttachedPalmTricks(s);assert.equal(p.tricks.filter(Boolean).length,0);
`);
test("Hyottoko’s Burn follows its opposing attachment and destroys after three turns",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 p.hand=['anm-002-hyottokosburn'];p.catalysts[0]=slot('qa-low');q.catalysts[0]=slot('qa-mid');
 assert(activatePalmTrick(s,0,0,{targetZone:0}).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(getEffectivePressure(s,1,0),1000);assert.equal(getEffectivePressure(s,0,0),1000);
 s.turn++;resolveHyottokoBurns(s);assert(q.catalysts[0]);
 s.activePlayer=1;resolveHyottokoBurns(s);assert.equal(q.catalysts[0],null);
 assert(q.void.includes('qa-mid'));assert(p.void.includes('anm-002-hyottokosburn'));assert.equal(p.kills,0);
`);
test("Zero Degrees must be first in Action and blocks Palm and Concealed setting for two player turns",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 p.hand=['qa-mid','anm-014-zerodegrees','qa-trick'];q.hand=['qa-trick'];
 assert(normalSummon(s,0,0,0,'atk',[]).ok);assert(!activatePalmTrick(s,0,0).ok);
 s._actionStartedTurn=-1;
 assert(activatePalmTrick(s,0,0).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert(!setTrick(s,0,0,1).ok);
 finalizeTurnSwitch(s);s.phaseName='action';assert(!setTrick(s,1,0,1).ok);
 finalizeTurnSwitch(s);s.phaseName='action';assert(setTrick(s,0,0,1).ok);
`);
test("Ultimate Price searches, consumes one Spawn and suppresses attacks and effects for three player turns",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 p.hand=['anm-002-ultimateprice'];p.deck=['anm-000-reesethegreatsgundam','anm-002-roadtogreatness','qa-mid'];
 assert(activatePalmTrick(s,0,0).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(p.chi,10000);assert.equal(getAnmChoice(s,0).options.length,2);
 assert(resolveAnmChoice(s,0,'anm-000-reesethegreatsgundam').ok);
 assert.equal(p.chi,7500);assert(p.deck.includes('anm-002-roadtogreatness'));assert.equal(p.specialSummonCount,1);
 assert(isUltimatePriceAttackLocked(s,p.catalysts[0]));s.turn++;assert(isUltimatePriceAttackLocked(s,p.catalysts[0]));
 s.activePlayer=1;assert(!isUltimatePriceAttackLocked(s,p.catalysts[0]));assert.equal(q.hand.length,6);
`);
test("The Chosen One ignores non-Catalyst hand cards and tracks the exact spawned copy",`
 const s=phase(fresh(),'battle'), p=s.players[0], q=s.players[1];
 p.catalysts[0]=slot('qa-mid');q.hand=['qa-trick'];q.deck=['qa-low','anm-001-serpent','qa-trick'];
 q.tricks[1]={cardId:'anm-023-thechosenone',faceDown:true};
 assert(declareAttack(s,0,0,1,-1).ok);
 assert.equal(getChosenOneOptions(s,1,1).length,1);
 assert(!queueConcealedResponse(s,1,1,{choiceCardId:'anm-001-serpent'}).ok);
 assert(queueConcealedResponse(s,1,1,{choiceCardId:'qa-low'}).ok);assert.equal(q.chi,8500);
 assert(passChain(s,0).ok);assert(passChain(s,1).ok);
 assert.equal(q.chi,8500);assert.equal(q.catalysts[0].cardId,'qa-low');
 q.catalysts[1]=slot('qa-low');
 assert(destroyTrickTarget(s,{player:1,zone:1}));
 assert.equal(q.catalysts[0],null);assert.equal(q.catalysts[1].cardId,'qa-low');assert.deepEqual(q.rfg,['qa-low']);
`);
test("Newz’s Warrior aura is reversible and an Ace copy is local to its duel",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1], other=phase(fresh(),'action');
 p.catalysts[0]=slot('anm-000-acethegreat');q.catalysts[0]=slot('anm-000-newzthegreatwatcher');
 other.players[0].catalysts[0]=slot('anm-000-acethegreat');
 const before=getEffectivePressure(s,0,0), isolated=getEffectivePressure(other,0,0);
 assert(activateAceCopyAbility(s,0,1,0).ok);assert.equal(p.chi,8500);
 assert.equal(getEffectivePressure(s,0,0),before+200);
 assert.equal(getEffectivePressure(other,0,0),isolated);
 q.catalysts[0].faceDown=true;assert.equal(getEffectivePressure(s,0,0),before);
 finalizeTurnSwitch(s);assert.equal(p.catalysts[0].copiedEffect,undefined);
`);
test("Inferno Takeover preserves position, ownership, and attachments and excludes Set Catalysts",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 p.hand=['anm-026-infernotakeover'];q.catalysts[3]={...slot('anm-025-infernodragon','def'),_equipTargetId:41,atkMod:200};
 q.catalysts[4]={...slot('anm-025-infernodragon','def'),faceDown:true};
 q.tricks[1]={cardId:'anm-022-rapier',faceDown:false,equippedTo:41,equipEffect:'rapier'};
 assert(activatePalmTrick(s,0,0).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 const captured=p.catalysts[0];
 assert.equal(captured.position,'def');assert.equal(captured.owner,1);assert(q.catalysts[4].faceDown);
 assert.equal(getAttachedPalmTricks(s,captured).length,1);assert.equal(p.chi,9000);
 endTurn(s);assert.equal(q.catalysts[3],captured);assert.equal(captured.atkMod,200);
 assert.equal(getAttachedPalmTricks(s,captured).length,1);
`);
test("Phoenix Soul doubles current Pressure then destroys without awarding a Kill",`
 const s=phase(fresh(),'action'), p=s.players[0];
 p.hand=['anm-003-phoenixsoul'];p.catalysts[0]={...slot('anm-025-infernodragon'),atkMod:350};
 const pressure=getEffectivePressure(s,0,0);
 assert(activatePalmTrick(s,0,0,{mode:'double'}).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(getEffectivePressure(s,0,0),pressure*2);assert.equal(p.chi,8000);
 endTurn(s);assert.equal(p.catalysts[0],null);assert(p.void.includes('anm-025-infernodragon'));assert.equal(p.kills,0);
`);
test("Face-up Toolbox shuffles one Equip in Ignition, once per turn, and loses its ability when destroyed",`
 const s=phase(fresh(),'action'), p=s.players[0];p.hand=['anm-001-toolbox','anm-022-rapier','anm-012-reversebladesword'];
 assert(activatePalmTrick(s,0,0).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert(!activateToolboxIgnition(s,0,0).ok);s.phaseName='ignition';
 assert(activateToolboxIgnition(s,0,0).ok);assert.equal(p.chi,9000);assert(p.deck.includes('anm-022-rapier'));
 assert(!activateToolboxIgnition(s,0,0).ok);
 destroyTrickTarget(s,{player:0,zone:1});resetEffectsUsed(s);assert(!activateToolboxIgnition(s,0,0).ok);
`);
test("Destin uses its exact recipe, then makes a separate optional Special Spawn",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 const high=CTF_CARDS.find(c=>c.cardType==='Catalyst'&&c.level>=5&&cardHasKind(c,'Warrior')).id;
 const low=CTF_CARDS.find(c=>c.cardType==='Catalyst'&&c.pr<=1000&&cardHasKind(c,'Warrior')&&c.level<5).id;
 p.fusionDeck=['anm-000-destinthegreatwarlord'];p.fusionEnabled=true;
 p.catalysts[2]=slot('anm-000-newzthegreatwatcher');p.hand=[high,low];
 const n=q.hand.length;
 assert(fusionSummonDetailed(s,0,0,2,[2],[0],'void',{destin:{handIdx:1}}).ok);
 assert.equal(p.catalysts[2].cardId,'anm-000-destinthegreatwarlord');assert.equal(p.catalysts[0].cardId,low);
 assert(p.catalysts[0].cannotAttackThisTurn);assert.equal(p.specialSummonCount,2);assert.equal(q.hand.length,n+2);
`);
test("Serpent uses two EARTH and two WIND Void Catalysts and resolves five coin flips",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 const earth=CTF_CARDS.find(c=>c.cardType==='Catalyst'&&cardHasAlignment(c,'Earth')).id;
 const wind=CTF_CARDS.find(c=>c.cardType==='Catalyst'&&cardHasAlignment(c,'Wind')).id;
 p.hand=['anm-001-serpent'];p.void=[earth,earth,wind,wind];
 assert(!normalSummon(s,0,0,0,'atk',[]).ok);
 p.specialSummonCount=5;assert(!specialSummonSerpent(s,0,0,0,[0,1,2,3]).ok);assert.equal(p.void.length,4);
 p.specialSummonCount=0;assert(!specialSummonSerpent(s,0,0,0,[0,0,2,3]).ok);
 assert(specialSummonSerpent(s,0,0,0,[0,1,2,3]).ok);assert.equal(p.rfg.length,4);
 const random=Math.random;let calls=0;
 try{Math.random=()=>++calls<5?.1:.9;runRegisteredBattlePhaseStart(s,0);}finally{Math.random=random;}
 assert.equal(calls,5);assert.equal(q.chi,7000);assert.equal(p.specialSummonCount,1);
`);
test("Road To Greatness buffs both sides and spends two counters on a legal target",`
 const s=phase(fresh(),'battle'), p=s.players[0], q=s.players[1];
 q.fieldTrick={cardId:'anm-002-roadtogreatness',faceDown:false,counters:1};
 const great='anm-000-reesethegreatsgundam';
 p.catalysts[0]={...slot(great),atkMod:2000};q.catalysts[0]=slot('qa-low');
 const printed=getCard(great).pr;
 assert.equal(getEffectivePressure(s,0,0),printed+2400);
 assert(executeAttackCore(s,0,0,1,0).ok);assert.equal(q.fieldTrick.counters,2);
 s.phaseName='action';s.activePlayer=1;q.void.push(great);
 assert(activateRoadToGreatnessSearch(s,1,{source:'void',idx:q.void.length-1}).ok);
 assert.equal(q.fieldTrick.counters,0);assert(q.hand.includes(great));
`);
test("Curse of the Flame Ghost changes Attribute and subtype only while attached",`
 const s=phase(fresh(),'action'), p=s.players[0];p.hand=['anm-002-curseoftheflameghost'];
 p.catalysts[0]=slot('anm-000-terrasladespartner');const target=getCard(p.catalysts[0].cardId);
 assert(activatePalmTrick(s,0,0,{targetZone:0}).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert(slotHasAlignment(p.catalysts[0],target,'Fire',s));assert(slotHasKind(p.catalysts[0],target,'Vampire',s));
 destroyTrickTarget(s,{player:0,zone:1});
 assert(!slotHasAlignment(p.catalysts[0],target,'Fire',s));assert(!slotHasKind(p.catalysts[0],target,'Vampire',s));
`);
test("Nolan needs tribute Levels totaling eight and gains direct attack only on a later turn",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 p.hand=['anm-003-nolanthegreat'];p.catalysts[1]=slot('qa-mid');p.catalysts[2]=slot('qa-mid');q.catalysts[0]=slot('qa-low');
 assert(!normalSummon(s,0,0,0,'atk',[1]).ok);assert.equal(p.hand.length,1);
 assert(normalSummon(s,0,0,0,'atk',[1,2]).ok);assert(p.catalysts[0].cannotAttackThisTurn);
 assert(!getLegalAttackTargets(s,0,0).includes(-1));p.catalysts[0].cannotAttackThisTurn=false;
 assert(getLegalAttackTargets(s,0,0).includes(-1));
`);
test("A resolving Palm Trick stays tied to its original card and safely finishes after losing its target",`
 const s=phase(fresh(),'action'), p=s.players[0];
 p.hand=['qa-trick','anm-003-phoenixsoul'];p.void=['anm-025-infernodragon'];
 assert(activatePalmTrick(s,0,1,{mode:'revive',voidIdx:0}).ok);
 p.void=[]; p.hand.shift();
 assert(passChain(s,1).ok);assert(passChain(s,0).ok);assert(!s.waitingForResponse);
 assert.equal(p.chi,10000);assert(p.void.includes('anm-003-phoenixsoul'));assert.equal(p.specialSummonCount,0);
`);
test("Shared Deck, Hand and Void Spawn helpers never remove a card at the cap",`
 const s=phase(fresh(),'action'), p=s.players[0];
 p.hand=['qa-mid'];p.deck=['qa-mid'];p.void=['qa-mid'];p.specialSummonCount=5;
 const match=c=>c.id==='qa-mid';
 assert(!specialSummonFromDeckByPredicate(s,0,match).ok);
 assert(!specialSummonFromHandByPredicate(s,0,match).ok);
 assert(!specialSummonFromVoidByPredicate(s,0,match).ok);
 assert.equal(p.hand.length,1);assert.equal(p.deck.length,1);assert.equal(p.void.length,1);
`);
test("Reverse Blade Sword counts as Sakabato for Himura’s direct attack and End Phase destruction",`
 const s=phase(fresh(),'action'), p=s.players[0], q=s.players[1];
 p.hand=['anm-012-reversebladesword'];p.catalysts[0]=slot('rkn-001-himurakenshin');q.catalysts[0]=slot('qa-low');
 assert(activatePalmTrick(s,0,0,{targetZone:0}).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert(getLegalAttackTargets(s,0,0).includes(-1));s.phaseName='battle';
 const expected=Math.floor(getEffectivePressure(s,0,0)/2);
 assert(declareAttack(s,0,0,1,-1).ok);assert(passChain(s,1).ok);assert(passChain(s,0).ok);
 assert.equal(q.chi,10000-expected);assert(q.catalysts[0]);assert(p.catalysts[0]);
 endTurn(s);assert.equal(p.catalysts[0],null);assert(p.void.includes('rkn-001-himurakenshin'));
 assert.equal(s.duelCues.filter(cue=>cue.type==='destroy'&&cue.seat===0&&cue.zone===0).length,1);
`);
test("Sakabato suppresses defeated Catalyst effects and a non-Great attacker cannot earn a Road counter",`
 const s=phase(fresh(),'battle'), p=s.players[0], q=s.players[1];
 p.catalysts[0]={...slot('rkn-001-himurakenshin'),_equipTargetId:1,atkMod:6000};
 p.tricks[1]={cardId:'anm-012-reversebladesword',faceDown:false,equippedTo:1,equipEffect:'reverseBladeSword'};
 q.fieldTrick={cardId:'anm-002-roadtogreatness',faceDown:false,counters:0};q.catalysts[0]=slot('qa-low');
 q.deck=['qa-mid'];regEffect('qa-low',{type:'onSelfDestroyed',action:'custom_kuroneko'});
 assert(executeAttackCore(s,0,0,1,0).ok);assert.equal(q.fieldTrick.counters,0);
 assert(s.log.some(entry=>entry.msg.includes('Sakabato prevented')));
 assert(!q.catalysts.some(Boolean));
`);
test('no first-turn attack or out-of-phase attack',`const s=fresh();s.players[0].catalysts[0]=slot('qa-mid');assert.equal(declareAttack(s,0,0,1,-1).ok,false);s.phaseName='battle';assert.equal(declareAttack(s,0,0,1,-1).ok,false);`);
test('player two may attack on their first turn',`const s=fresh();s.activePlayer=1;s.phaseName='battle';s.phase=4;s.players[1].catalysts[0]=slot('qa-mid');assert.equal(declareAttack(s,1,0,0,-1).ok,true);`);
test('Pressure versus Pressure: Kill and difference damage',`const s=phase(fresh(),'battle');s.players[0].catalysts[0]=slot('qa-mid');s.players[1].catalysts[0]=slot('qa-low');assert.equal(executeAttackCore(s,0,0,1,0).ok,true);assert.equal(s.players[0].kills,1);assert.equal(s.players[1].chi,9400);assert.equal(s.players[1].void[0],'qa-low');`);
test('Pressure versus CP captures without Chi damage',`const s=phase(fresh(),'battle');s.players[0].catalysts[0]=slot('qa-mid');s.players[1].catalysts[0]=slot('qa-low','def');assert.equal(executeAttackCore(s,0,0,1,0).ok,true);assert.equal(s.players[0].box[0],'qa-low');assert.equal(s.players[1].chi,10000);`);
test('Great CP defender goes directly to its owner’s Void',`
 const s=phase(fresh(),'battle');
 s.players[0].catalysts[0]=slot('qa-mid');
 s.players[1].catalysts[0]={...slot('qa-great','def'),owner:0};
 assert.equal(executeAttackCore(s,0,0,1,0).type,'great_kill');
 assert.equal(s.players[0].box.length,0);
 assert.equal(s.players[0].void[0],'qa-great');
 assert.equal(s.players[1].void.length,0);
 assert.equal(s.players[0].kills,1);
`);
test('Great is derived from a standalone word for deck validation and capture',`
 assert(CTFDeckUtils.isGreatCard(getCard('qa-great')));
 assert(!CTFDeckUtils.isGreatCard(getCard('qa-greatness')));
 const validation=CTFDeckUtils.validateDeck({main:['qa-great','qa-great','qa-greatness','qa-greatness']},CTF_CARDS);
 assert.equal(validation.stats.greatCount,2);
 assert(validation.errors.some(message=>message.startsWith('QA Great is a Great Card')));
 assert(!validation.errors.some(message=>message.startsWith('QA Greatness is a Great Card')));
 const s=phase(fresh(),'battle');
 s.players[0].catalysts[0]=slot('qa-mid');
 s.players[1].catalysts[0]=slot('qa-greatness','def');
 assert.equal(executeAttackCore(s,0,0,1,0).type,'capture');
 assert.equal(s.players[0].box[0],'qa-greatness');
`);
test('higher Counter Pressure deals 600 Chi recoil and keeps both Catalysts, from either seat',`
 for(const seat of [0,1]){
  const s=phase(fresh(),'battle'), opponent=1-seat;
  s.activePlayer=seat;
  s.players[seat].catalysts[0]=slot('qa-low');
  s.players[opponent].catalysts[0]=slot('qa-recoil','def');
  assert.equal(previewCounterPressureDamage(s,seat,0,0),600);
  assert(declareAttack(s,seat,0,opponent,0).ok);
  passChain(s,s.currentResponder);
  assert.equal(passChain(s,s.currentResponder).dmg,600);
  assert.equal(s.players[seat].chi,9400);
  assert.equal(s.players[opponent].chi,10000);
  assert.equal(s.players[seat].catalysts[0].cardId,'qa-low');
  assert.equal(s.players[opponent].catalysts[0].cardId,'qa-recoil');
  assert(s.players.every(player=>player.kills===0 && player.captures===0 && player.box.length===0));
 }
`);
test('Counter Pressure preview hides set values and respects damage prevention',`
 const s=phase(fresh(),'battle');
 s.players[0].catalysts[0]=slot('qa-low');
 s.players[1].catalysts[0]={...slot('qa-recoil','def'),faceDown:true};
 assert.equal(previewCounterPressureDamage(s,0,0,0),null);
 s.players[1].catalysts[0].faceDown=false;
 s.players[0].preventBattleDamage=true;
 assert.equal(previewCounterPressureDamage(s,0,0,0),0);
 assert.equal(executeAttackCore(s,0,0,1,0).dmg,0);
 assert.equal(s.players[0].chi,10000);
`);
test('an empty Catalyst Zone is rejected before opening a Chain',`
 const s=phase(fresh(),'battle');
 s.players[0].catalysts[0]=slot('qa-low');
 assert(!declareAttack(s,0,0,1,0).ok);
 assert(!s.waitingForResponse);
 assert(!s.players[0].catalysts[0].attackedThisTurn);
`);
test('direct attacks require clear opposing Catalyst Zones',`const s=phase(fresh(),'battle');s.players[0].catalysts[0]=slot('qa-mid');s.players[1].catalysts[0]=slot('qa-low');assert.equal(executeAttackCore(s,0,0,1,-1).ok,false);`);
test('response chain resolves after two passes',`const s=phase(fresh(),'battle');s.players[0].catalysts[0]=slot('qa-mid');assert.equal(declareAttack(s,0,0,1,-1).ok,true);assert.equal(s.waitingForResponse,true);passChain(s,s.currentResponder);passChain(s,s.currentResponder);assert.equal(s.waitingForResponse,false);assert.equal(s.players[1].chi,8400);`);
test('revealed Flip effect opens its own chain before applying 600 Chi recoil from either seat',`
 for (const attacker of [0,1]) {
  let s=phase(fresh(),'battle');
  const defender=1-attacker;
  s.activePlayer=attacker;
  s.players[attacker].catalysts[0]=slot('qa-low');
  s.players[defender].catalysts[0]={...slot('qa-flip-guard','def'),faceDown:true};
  assert(declareAttack(s,attacker,0,defender,0).ok);
  assert(s.players[defender].catalysts[0].faceDown);
  assert(passChain(s,defender).waiting);
  assert(passChain(s,attacker).waiting);
  assert.equal(s.pendingAction.type,'battleFlip');
  assert.equal(s.currentResponder,attacker);
  assert.equal(s.chain[0].cardId,'qa-flip-guard');
  assert.equal(s.players[defender].catalysts[0].faceDown,false);
  assert.equal(s.players[attacker].chi,10000);
  assert.equal(getEffectiveCounterPressure(s,defender,0),800);
  s=deserializeState(serializeState(s));
  assert(passChain(s,attacker).waiting);
  assert.equal(passChain(s,defender).dmg,600);
  assert.equal(s.players[attacker].chi,9400);
  assert.equal(s.players[attacker].catalysts[0].cardId,'qa-low');
  assert.equal(s.players[defender].catalysts[0].cardId,'qa-flip-guard');
  assert(!s.waitingForResponse);
 }
`);
test('a Counter Trick may negate the Flip ability without canceling battle',`
 const s=phase(fresh(),'battle');
 s.players[0].catalysts[0]=slot('qa-low');
 s.players[0].tricks[1]={cardId:'qa-flip-counter',faceDown:true};
 s.players[1].catalysts[0]={...slot('qa-flip-guard','def'),faceDown:true};
 assert(declareAttack(s,0,0,1,0).ok);
 passChain(s,1);
 passChain(s,0);
 assert(queueConcealedResponse(s,0,1).ok);
 passChain(s,1);
 assert.equal(passChain(s,0).type,'capture');
 assert.equal(s.players[0].box[0],'qa-flip-guard');
 assert.equal(s.players[0].chi,10000);
`);
test('Flip removal closes the Chain successfully without fighting a replacement',`
 let s=phase(fresh(),'battle');
 s.players[0].catalysts[2]=slot('qa-low');
 s.players[1].catalysts[0]={...slot('s-m-001-agentx','def'),faceDown:true};
 assert(declareAttack(s,0,2,1,0).ok);
 passChain(s,1);
 assert(passChain(s,0).waiting);
 passChain(s,0);
 assert(passChain(s,1).canceled);
 assert(!s.waitingForResponse);
 assert.equal(s.players[0].catalysts[2],null);
 assert.equal(s.players[0].void[0],'qa-low');
 assert.equal(s.players[1].catalysts[0].cardId,'s-m-001-agentx');
 assert.equal(s.players[0].chi,10000);
 s=phase(fresh(),'battle');
 s.players[0].catalysts[0]=slot('qa-low');
 s.players[1].catalysts[0]={...slot('qa-flip-guard','def'),faceDown:true};
 assert(declareAttack(s,0,0,1,0).ok);passChain(s,1);passChain(s,0);
 s.players[1].catalysts[0]=slot('qa-flip-guard','def');
 passChain(s,0);
 assert(passChain(s,1).canceled);
 assert.equal(s.players[1].catalysts[0].cpMod,undefined);
 assert.equal(s.players[0].chi,10000);
`);
test('printed Baba search resolves before Capture and Invisible Man gains protection before battle',`
 const baba='db1-038-fortunetellerbaba';
 const invisible='db1-040-babasfighter2invisibleman';
 for (const defender of [baba,invisible]) {
  const s=phase(fresh(),'battle');
  s.players[0].catalysts[0]=slot('qa-high');
  s.players[1].deck=[invisible];
  s.players[1].catalysts[0]={...slot(defender,'def'),faceDown:true};
  assert(declareAttack(s,0,0,1,0).ok);
  passChain(s,1);
  assert(passChain(s,0).waiting);
  passChain(s,0);
  const outcome=passChain(s,1);
  if (defender===baba) {
   assert.equal(outcome.type,'capture');
   assert(s.players[1].hand.includes(invisible));
   assert.equal(s.players[1].deck.length,0);
  } else {
   assert(outcome.canceled);
   assert.equal(s.players[1].catalysts[0]._invisibleManCounters,3);
   assert(s.players[0].catalysts[0].attackedThisTurn);
   assert.equal(s.players[0].box.length,0);
  }
 }
`);
test('exhaustion is a draw only when neither player can progress',`
 for (const active of [0,1]) {
  const s=phase(fresh(),'end');
  s.activePlayer=active;
  for (const player of s.players) { player.hand=[]; player.deck=[]; }
  s.players[0].tricks[0]={cardId:'qa-low',isLibra:true};
  s.players[1].tricks[1]={cardId:'qa-flip-counter',faceDown:true};
  assert(endPhaseAction(s,active,'endTurn').ok);
  assert(s.gameOver);
  assert.equal(s.winner,-1);
  assert.equal(s.winReason,'Neither player can advance the duel');
 }
 for (const option of ['hand','deck','field','palm','revive']) {
  const s=phase(fresh(),'end');
  for (const player of s.players) { player.hand=[]; player.deck=[]; }
  const remaining=s.players[1];
  if(option==='hand') remaining.hand.push('qa-low');
  if(option==='deck') remaining.deck.push('qa-low');
  if(option==='field') remaining.catalysts[0]=slot('qa-low');
  if(option==='palm') remaining.tricks[1]={cardId:'qa-trick',faceDown:true};
  if(option==='revive') {remaining.void.push('qa-low');queueDelayedRevive(s,1,'qa-low',{});}
  assert(endPhaseAction(s,0,'endTurn').ok);
  assert.equal(s.gameOver,false,option+' still provides progress');
 }
`);
test('free End Turn remains legal',`const s=phase(fresh(),'end');s.players[0].catalysts[0]=slot('qa-mid');assert.equal(endPhaseAction(s,0,'endTurn').ok,true);assert.equal(s.activePlayer,1);assert.equal(s.players[0].catalysts[0].cardId,'qa-mid');`);
test('Capture followed by Extraction places the target in its owner’s RFG',`
 const s=phase(fresh(),'battle');
 s.players[0].catalysts[0]=slot('qa-mid');
 s.players[1].catalysts[0]=slot('qa-low','def');
 assert.equal(executeAttackCore(s,0,0,1,0).type,'capture');
 assert.equal(s.players[0].boxOwners[0],1);
 phase(s,'end');
 assert(endPhaseAction(s,0,'extraction',0,0).ok);
 assert.equal(s.players[0].extractions,1);
 assert.equal(s.players[0].rfg.length,0);
 assert.equal(s.players[1].rfg[0],'qa-low');
 assert.equal(s.players[0].void[0],'qa-mid');
 assert.equal(s.players[0].box.length,0);
 assert.equal(s.players[0].boxOwners.length,0);
 assert.equal(s.duelCues,undefined);
`);
test('Rescue returns the captured Catalyst to its owner’s shuffled deck',`
 const s=phase(fresh(),'end');
 s.players[0].catalysts[0]=slot('qa-mid');
 s.players[1].box=['qa-low'];
 delete s.players[1].boxOwners;
 assert(endPhaseAction(s,0,'rescue',0,0).ok);
 assert(s.players[0].deck.includes('qa-low'));
 assert(!s.players[0].hand.includes('qa-low'));
 assert.equal(s.players[1].box.length,0);
 assert.equal(JSON.stringify(s.duelCues),JSON.stringify([{sequence:1,type:'rescue',seat:0}]));
`);
test('End Phase Trick feedback records affected zone without exposing the card name',`
 const s=phase(fresh(),'end');
 s.players[0].catalysts[0]=slot('qa-mid');
 assert(!endPhaseAction(s,0,'destroyTrick',0,{player:1,zone:2}).ok);
 assert.equal(s.duelCues,undefined);
 s.players[1].tricks[2]={cardId:'qa-trick',faceDown:true};
 assert(endPhaseAction(s,0,'destroyTrick',0,{player:1,zone:2}).ok);
 assert.equal(s.players[1].void[0],'qa-trick');
 assert.equal(JSON.stringify(s.duelCues),JSON.stringify([{sequence:1,type:'destroyTrick',seat:0,targetSeat:1,zone:2}]));
`);
test('an opponent-owned Catalyst under your control cannot pay for Extraction',`
 const s=phase(fresh(),'action');
 s.players[1].catalysts[0]=slot('qa-mid');
 const control=runGenericTakeControl(s,0,'qa-low',{duration:'permanent'},{targetZone:0},'QA');
 assert(control.ok);
 phase(s,'end');
 s.players[0].box=['qa-low'];
 const before=computeStateHash(s);
 assert(!endPhaseAction(s,0,'extraction',control.zone,0).ok);
 assert.equal(computeStateHash(s),before);
`);
test('Great or wrong-owner Box targets cannot spend an End Phase payment',`
 const s=phase(fresh(),'end');
 s.players[0].catalysts[0]=slot('qa-mid');
 s.players[0].box=['qa-great','qa-low','qa-greatness'];
 s.players[0].boxOwners=[1,0,1];
 s.players[1].box=['qa-great','qa-low'];
 s.players[1].boxOwners=[0,1];
 assert.deepEqual(getEligibleBoxTargets(s,0,'extraction'),[2]);
 assert.deepEqual(getEligibleBoxTargets(s,0,'rescue'),[]);
 const before=computeStateHash(s);
 for(const action of ['extraction','rescue']) for(const target of [0,1,1.5])
  assert(!endPhaseAction(s,0,action,0,target).ok);
 assert.equal(computeStateHash(s),before);
`);
test('Extraction is exclusive to the active player',`
 const s=phase(fresh(),'end');
 s.players[1].catalysts[0]=slot('qa-mid');
 s.players[1].box=['qa-low'];
 s.players[1].extractions=6;
 assert(!endPhaseAction(s,1,'extraction',0,0).ok);
 assert.equal(s.players[1].extractions,6);
`);
test('invalid End Phase action does not consume a Catalyst',`const s=phase(fresh(),'end');s.players[0].catalysts[0]=slot('qa-mid');assert.equal(endPhaseAction(s,0,'unknown',0,0).ok,false);assert(s.players[0].catalysts[0]);`);
test('Chi KO wins',`const s=fresh();s.players[1].chi=0;checkWinConditions(s);assert.equal(s.winner,0);assert(s.gameOver);`);
test('seven Kills win',`const s=fresh();s.players[1].kills=7;checkWinConditions(s);assert.equal(s.winner,1);`);
test('seven Extractions win',`const s=fresh();s.players[0].extractions=7;checkWinConditions(s);assert.equal(s.winner,0);`);
test('a simultaneous seventh Kill is a draw regardless of which seat attacked',`
 for(const seat of [0,1]){
  const s=phase(fresh(),'battle');
  s.activePlayer=seat;
  for(const player of s.players){player.kills=6;player.catalysts[0]=slot('qa-mid');}
  assert.equal(executeAttackCore(s,seat,0,1-seat,0).type,'mutual');
  assert(s.gameOver);
  assert.equal(s.winner,-1);
  assert(s.players.every(player=>player.kills===7));
  assert.match(s.winReason,/seven Kills/);
  assert.match(generatePostMatchSummary(s).winMethod,/seven Kills/);
 }
`);
test('double zero Chi draws before considering lower-priority scores',`
 const s=fresh();
 s.players[0].chi=0;s.players[1].chi=0;s.players[0].kills=7;
 checkWinConditions(s);
 assert(s.gameOver);
 assert.equal(s.winner,-1);
 assert.match(s.winReason,/zero Chi/);
 const logCount=s.log.length;
 checkWinConditions(s);
 assert.equal(s.log.length,logCount);
`);
test("Eight cards need no End Phase discard",`
 const s=phase(fresh(),'end'),p=s.players[0];
 p.hand=Array(8).fill('qa-mid');const initialVoid=p.void.length;
 assert(endPhaseAction(s,0,'endTurn').ok);
 assert.equal(s.activePlayer,1);assert.equal(s.phaseName,'turnStart');
 assert.equal(p.hand.length,8);assert.equal(p.void.length,initialVoid);assert.equal(s.pendingDiscard,null);
`);
test("Nine cards require one discard after a paid End choice",`
 const s=phase(fresh(),'end'),p=s.players[0],q=s.players[1];
 p.hand=Array(9).fill('qa-mid');p.catalysts[0]=slot('qa-low');q.tricks[1]={cardId:'qa-trick',faceDown:true};
 assert(endPhaseAction(s,0,'destroyTrick',0,{player:1,kind:'trick',zone:1}).ok);
 assert.equal(p.catalysts[0],null);assert.equal(q.tricks[1],null);
 assert.deepEqual(s.pendingDiscard,{playerIdx:0,remaining:1});assert.equal(s.phase,PHASES.indexOf('end'));
 assert(!advancePhase(s).ok);assert(!discardForHandLimit(s,1,0).ok);assert(!discardForHandLimit(s,0,0.5).ok);
 assert(!endPhaseAction(s,0,'endTurn').ok);
 assert(discardForHandLimit(s,0,0).ok);
 assert.equal(p.hand.length,8);assert.equal(p.void.at(-1),'qa-mid');assert.equal(s.activePlayer,1);
`);
test("A discard effect that draws two triggers two more required discards",`
 const start=phase(fresh(),'end');start.players[0].hand=Array(9).fill('qa-mid');
 assert(endPhaseAction(start,0,'endTurn').ok);
 const s=deserializeState(serializeState(start)),p=s.players[0], original=applyDrawDiscardHooks;
 let discarded=0;
 applyDrawDiscardHooks=(state,seat,count,reason)=>{
   original(state,seat,count,reason);
   if (reason==='discard' && ++discarded===1) {drawCard(state,seat);drawCard(state,seat);}
 };
 try {
   assert(discardForHandLimit(s,0,0).ok);
   assert.equal(p.hand.length,10);assert.deepEqual(s.pendingDiscard,{playerIdx:0,remaining:2});
   assert.equal(s.activePlayer,0);assert.equal(s.phaseName,'end');
   assert(discardForHandLimit(s,0,0).ok);assert.equal(s.pendingDiscard.remaining,1);
   assert(discardForHandLimit(s,0,0).ok);
   assert.equal(discarded,3);assert.equal(p.hand.length,8);assert.equal(s.activePlayer,1);
 } finally {applyDrawDiscardHooks=original;}
`);
test("Shotgun can put the non-active seat over eight without starting cleanup",`
 const s=phase(fresh(),'action'),opponent=s.players[1];
 opponent.hand=Array(8).fill('qa-mid');
 assert(specialSummonToZone(s,0,'qa-mid',0,'QA').ok);
 assert.equal(opponent.hand.length,9);assert.equal(s.pendingDiscard,null);
 assert(!discardForHandLimit(s,1,0).ok);
 s.phase=PHASES.indexOf('end');s.phaseName='end';
 assert(endPhaseAction(s,0,'endTurn').ok);
 assert.equal(s.activePlayer,1);assert.equal(opponent.hand.length,9);assert.equal(s.pendingDiscard,null);
 s.phase=PHASES.indexOf('end');s.phaseName='end';
 assert(endPhaseAction(s,1,'endTurn').ok);assert.deepEqual(s.pendingDiscard,{playerIdx:1,remaining:1});
`);
test("Timed End effects run before hand cleanup and only once",`
 const s=phase(fresh(),'end'),p=s.players[0];
 p.hand=Array(8).fill('qa-mid');p.catalysts[0]={...slot('qa-mid'),_destroyAtEndTurn:true};
 const original=runOnSelfDestroyed;
 let effects=0;
 runOnSelfDestroyed=(state,seat,id,ctx)=>{
   original(state,seat,id,ctx);
   if (ctx.reason==='End Phase') {effects++;drawCard(state,seat);}
 };
 try{
   assert(endPhaseAction(s,0,'endTurn').ok);assert.equal(effects,1);
   assert.equal(s.pendingDiscard.remaining,1);
   assert(discardForHandLimit(s,0,0).ok);assert.equal(effects,1);assert.equal(s.activePlayer,1);
 }finally{runOnSelfDestroyed=original;}
`);
test("A saved seven-card cleanup resumes at eight without reusing the End choice",`
 const old=phase(fresh(),'end');delete old.endCleanupStage;
 old.phase=PHASES.length;old.players[0].hand=Array(8).fill('qa-mid');
 old.pendingDiscard={playerIdx:0,remaining:1};
 const s=deserializeState(serializeState(old));
 assert.equal(s.phase,PHASES.indexOf('end'));assert.equal(s.pendingDiscard,null);
 assert(!endPhaseAction(s,0,'extraction').ok);
 assert(endPhaseAction(s,0,'endTurn').ok);assert.equal(s.players[0].hand.length,8);
 assert.equal(s.activePlayer,1);
`);
test('state serialization preserves Sets and hash',`const s=fresh();s.players[0].summonedThisTurn.add(2);const copy=deserializeState(serializeState(s));assert(copy.players[0].summonedThisTurn.has(2));assert.equal(computeStateHash(s),computeStateHash(copy));`);
test('invalid deck size and unknown IDs rejected',`assert.equal(CTFDeckUtils.validateDeck({main:['bad'],fusion:[],side:[]}).ok,false);`);
test('all five official starter decks validate against the shared card data',`assert.equal(CTF_STARTER_DECKS.length,5);for(const deck of CTF_STARTER_DECKS){const result=CTFDeckUtils.validateDeck(deck,CTF_CARDS);assert(result.ok,deck.name+': '+result.errors.join(';'));}`);
test('unresolved draw cannot be skipped through phase advance',`const s=phase(fresh(),'draw');assert.equal(advancePhase(s).ok,false);assert.equal(s.phaseName,'draw');`);
const client = fs.readFileSync(path.join(root,'play_inline.js'),'utf8');
const sendBody = client.slice(client.indexOf('function sendAction(action)'),client.indexOf('function applyAction(action)'));
try {
 const local = vm.createContext({calls:0});
 vm.runInContext(`let net=null;function updateStateHashNotice(){};function requestAction(){calls++;};${sendBody};sendAction({type:'advancePhase'});`,local);
 assert.equal(local.calls,0);passed++;console.log('PASS local sendAction never executes an already applied command twice');
} catch(error) {failed++;console.log('FAIL local command regression: '+error.message);}
async function finish() {
 try {
  const result=await vm.runInContext(`(async()=>{const s=phase(fresh(),'draw');s.activePlayer=1;CTF_AI.configure({thinkMs:0});for(let n=0;n<10 && s.activePlayer===1;n++){await CTF_AI.takeTurn(s,1);if(s.waitingForResponse && s.currentResponder===0)passChain(s,0);}return {active:s.activePlayer,spawned:s.players[1].catalysts.filter(Boolean).length,turn:s.turn};})()`,context);
  assert.equal(result.active,0);assert.equal(result.spawned,1);assert.equal(result.turn,3);passed++;console.log('PASS CPU draws, spawns, attacks and finishes a complete turn');
 }catch(error){failed++;console.log('FAIL CPU complete turn: '+error.stack);}
 try {
  const result=await vm.runInContext(`(async()=>{
    const s=phase(fresh(),'end');s.activePlayer=1;
    s.players[1].hand=Array(9).fill('qa-mid');
    await CTF_AI.takeTurn(s,1);
    return {active:s.activePlayer,hand:s.players[1].hand.length,stage:s.endCleanupStage};
  })()`,context);
  assert.deepEqual({...result},{active:0,hand:8,stage:null});passed++;console.log('PASS CPU uses the same End cleanup at nine cards');
 }catch(error){failed++;console.log('FAIL CPU End cleanup: '+error.message);}
 if (process.argv.includes('--simulate')) {
  const simulation = await vm.runInContext(`(async()=>{
    CTF_AI.configure({thinkMs:0});
    const results={matches:100,completed:0,stalled:0,errors:[],maxTurn:0};
    for(let match=0;match<100;match++){
      const s=createGameState(CTF_STARTER_DECKS[match%5],CTF_STARTER_DECKS[Math.floor(match/5)%5]);
      try{
        for(let command=0;command<500 && !s.gameOver;command++){
          if(s.waitingForResponse)passChain(s,s.currentResponder);
          else await CTF_AI.takeTurn(s,s.activePlayer);
          for(const p of s.players){
            if(p.catalysts.length!==5||p.tricks.length!==5)throw Error('zone count changed');
            if(p.specialSummonCount>5)throw Error('Special Spawn cap exceeded');
            if(p.box.some(id=>CTFDeckUtils.isGreatCard(getCard(id))))throw Error('Great Card remained in Box');
          }
        }
        if(s.gameOver)results.completed++;else results.stalled++;
        results.maxTurn=Math.max(results.maxTurn,s.turn);
      }catch(error){results.errors.push({match,error:error.message});}
    }
    return results;
  })()`,context);
  console.log('SIMULATION '+JSON.stringify(simulation));
  if(simulation.errors.length || simulation.completed!==100) failed++;
 }
 console.log(`${passed} passed; ${failed} failed`);process.exitCode=failed?1:0;
}
finish();
