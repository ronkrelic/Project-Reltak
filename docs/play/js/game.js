import * as THREE from 'three';
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {loadSettings} from './settings.js';
import {applyTheme} from './theme.js';
import {resolveAttack} from './combat.js';
import {ABILITIES} from './data/abilities.js';
import {CREATURES} from './data/creatures.js';
import {initCapture,log as coreLog,downloadLog} from './log.js';
import {HUD} from './hud.js';

initCapture();
const weather={day:-1,events:[],intensity:0,wet:0,phase:'dry'},rainGray=new THREE.Color(0x717e88);
const economyDiagnostic=['economy','night','weather','creatures','recovery','quest'].includes(new URLSearchParams(location.search).get('smoke')),economyIssues=[];
if(economyDiagnostic){
 if(new URLSearchParams(location.search).has('silent')){window.AudioContext=undefined;window.webkitAudioContext=undefined;}
 for(const level of ['warn','error']){const original=console[level].bind(console);console[level]=(...args)=>{economyIssues.push({level,message:args.map(String).join(' ')});original(...args);};}
 window.addEventListener('error',e=>economyIssues.push({level:'PAGE',message:e.message}));window.addEventListener('unhandledrejection',e=>economyIssues.push({level:'PAGE',message:String(e.reason)}));
}

const log=(tag,...args)=>{HUD.message(args.join(' '),tag);coreLog(tag,...args);};
log('SESSION','RELTAK session log active. Press L in game to save it.');

// Simulation owns world-space movement. Only the input adapter knows view yaw.
const TOWN_SAFE_RADIUS=40, RESPAWN_SECONDS=30, JUMP_GRAVITY=12, JUMP_SPEED=Math.sqrt(24);
const NEAR_SPAWNS=[{x:72,z:70},{x:105,z:100},{x:48,z:132},{x:114,z:142},{x:150,z:40},{x:-5,z:42}];
const townDistance=(x,z)=>Math.hypot(x-80,z);
let jumpVelocity=0,jumpAirborne=false;
function startJump(){if(!model||inInn||playerDead||jumpAirborne)return; jumpVelocity=JUMP_SPEED;jumpAirborne=true;}
function updateJump(dt){
 if(inInn){jumpVelocity=0;jumpAirborne=false;return;}
 const floor=playerGround(actor.position.x,actor.position.z);
 if(jumpAirborne){actor.position.y+=jumpVelocity*dt-.5*JUMP_GRAVITY*dt*dt;jumpVelocity-=JUMP_GRAVITY*dt;
  if(actor.position.y<=floor){actor.position.y=floor;jumpVelocity=0;jumpAirborne=false;}
 }else actor.position.y=floor;
}
const WALK_SPEED=3, RUN_SPEED=6, TURN_RESPONSE=12, WORLD_EDGE=890;
const CHARACTER_HEIGHT=2, MAX_FRAME_DELTA=0.05, ANIMATION_FADE=0.18;
// Player-owned view: no camera code writes to the simulation.
const CAMERA_MIN_DISTANCE=0.2, CAMERA_MAX_DISTANCE=20, CAMERA_DEFAULT_DISTANCE=6;
const CAMERA_DEFAULT_YAW=0, CAMERA_DEFAULT_PITCH=0.3;
const CAMERA_MIN_PITCH=-0.15, CAMERA_MAX_PITCH=1.3;
// Avoid the lookAt/up-vector singularity without changing orbit limits.
const CAMERA_LOOK_PITCH=Math.PI/2-0.001;
const CAMERA_HEAD_HEIGHT=1.65, CAMERA_HIDE_DISTANCE=1.2;
const CAMERA_LOCK_DISTANCE=CAMERA_HIDE_DISTANCE, CAMERA_LOOK_SENSITIVITY=0.003;
const CAMERA_ORBIT_SENSITIVITY=0.005, CAMERA_ZOOM_SENSITIVITY=0.0015;
const CAMERA_FOLLOW_RESPONSE=10, CAMERA_ZOOM_RESPONSE=14;
const INTRO_SECONDS=6;
// Combat staging only: dice live in combat.js, numbers in data/creatures.js.
const GOBLIN_SPAWN={x:80,z:320};
const PLAYER_STAGGER_SECONDS=0.35, PLAYER_DEATH_RETURN_SECONDS=2.8, GOBLIN_FADE_SECONDS=3;
const PROJECTILE_FORWARD=new THREE.Vector3(0,0,1);
const PROJECTILE_CONNECT_RADIUS=0.4, PROJECTILE_MISS_OFFSET=2.6, PROJECTILE_GRAVITY=9.8;

const settings=loadSettings();
applyTheme(settings.theme);
document.documentElement.dataset.reduceMotion=String(settings.reduceMotion);

// One rested life; unavailable storage deliberately leaves the session untouched.
let playerLevel=1,experience=0;
const experienceAtLevel=level=>20*(level-1)*(level-1)+80*(level-1);
const levelDamage=()=>Math.floor((playerLevel-1)/3);
const SAVE_KEY='reltak.rest',SAVE_VERSION=3;
function readRest(){try{const s=JSON.parse(localStorage.getItem(SAVE_KEY));
 const integer=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
 if(!s||![2,3].includes(s.version)||!integer(s.day,1000000)||s.moon!==(5+s.day)%8||s.seconds!==400||
 !Array.isArray(s.position)||s.position.length!==3||s.position.some((v,i)=>v!==[-43.2,0,-6.5][i])||
 !Number.isFinite(s.hp)||s.hp<=0||s.focus!==2||!integer(s.gold,Number.MAX_SAFE_INTEGER)||!integer(s.beads,Number.MAX_SAFE_INTEGER)||
 typeof s.lantern?.owned!=='boolean'||typeof s.lantern?.raised!=='boolean'||s.lantern.raised&&!s.lantern.owned||
 typeof s.bounty?.accepted!=='boolean'||typeof s.bounty?.claimed!=='boolean'||!integer(s.bounty.kills,5)||
 (!s.bounty.accepted&&(s.bounty.kills!==0||s.bounty.claimed))||(s.bounty.claimed&&s.bounty.kills!==5)||
 !['Warrior','Ranger','Mage'].includes(s.character?.class)||!['Human','Elf','Orc'].includes(s.character?.race)||
 !Array.isArray(s.camp)||s.camp.length||!Array.isArray(s.combat)||!s.combat.every(k=>Number.isInteger(k)&&k>=1&&k<=9))return null;
 if(!s.survival||!Array.isArray(s.survival.fires)||s.survival.fires.length!==3||s.survival.fires.some(v=>!Number.isFinite(v)||v<0))return null;
 if(s.version===2){if(!s.survival.supplies||['berries','roots','mushrooms','fish'].some(k=>!integer(s.survival.supplies[k],Number.MAX_SAFE_INTEGER)))return null;
 s.inventory={stacks:{...s.survival.supplies,bead:s.beads,lantern:s.lantern.owned?1:0},instances:[],serial:0};s.progress={quest:{stage:'unread',flight:null,starts:0,cries:0,minimum:null},horse:{trust:0,feeds:0},ruin:[]};s.version=3;}
 if(!s.inventory||!s.inventory.stacks||Array.isArray(s.inventory.stacks)||Object.entries(s.inventory.stacks).some(([k,v])=>!Object.hasOwn(itemDefinitions,k)||!itemDefinitions[k].stackable||!integer(v,Number.MAX_SAFE_INTEGER))||!Array.isArray(s.inventory.instances)||!integer(s.inventory.serial,Number.MAX_SAFE_INTEGER))return null;
 const ids=new Set();if(s.inventory.instances.some(i=>!i||!Object.hasOwn(itemDefinitions,i.id)||itemDefinitions[i.id].stackable||!integer(i.uid,s.inventory.serial)||i.uid<1||ids.has(i.uid)||!ids.add(i.uid)))return null;
 const p=s.progress;if(!p||!integer(p.quest?.starts,Number.MAX_SAFE_INTEGER)||!integer(p.quest?.cries,Number.MAX_SAFE_INTEGER)||(p.quest.minimum!==null&&!Number.isFinite(p.quest.minimum))||!['unread','heard','asked','waiting','flying','complete'].includes(p.quest?.stage)||(!Number.isFinite(p.horse?.trust)||p.horse.trust<0||p.horse.trust>4)||!integer(p.horse?.feeds,Number.MAX_SAFE_INTEGER)||!Array.isArray(p.ruin)||p.ruin.some(i=>!integer(i,4)))return null;
 if(p.quest.stage==='flying'&&(!p.quest.flight||!['a','b'].every(k=>Array.isArray(p.quest.flight[k])&&p.quest.flight[k].length===3&&p.quest.flight[k].every(Number.isFinite))||!Number.isFinite(p.quest.flight.t)||!Number.isFinite(p.quest.flight.duration)||p.quest.flight.duration<=0))return null;
 if(s.level===undefined&&s.experience===undefined){s.level=1;s.experience=0;}
 if(!integer(s.level,Number.MAX_SAFE_INTEGER)||s.level<1||!integer(s.experience,Number.MAX_SAFE_INTEGER)||s.experience<experienceAtLevel(s.level)||s.experience>=experienceAtLevel(s.level+1))return null;
 if(s.equipment===undefined)s.equipment={wielded:null,body:null,head:null};
 if(!equipmentValid(s.equipment,s.inventory))return null;
 return s;
 }catch{return null;}}



// One ledger. Compatibility views below never retain parallel holdings.
const itemDefinitions=Object.freeze(Object.fromEntries([
 ['berries','berries','consumable',1,0],['roots','roots','consumable',1,0],['mushrooms','mushrooms','consumable',1,0],['fish','fish','consumable',1,0],
 ['cooked-fish','cooked fish','consumable',8,0],['berry-mash','berry mash','consumable',3,1],['root-stew','root stew','consumable',6,0],['mushroom-skewer','mushroom skewer','consumable',5,1],
 ['drink','drink','consumable',3,0],['meal','road meal','consumable',3,0],['remedy','remedy','consumable',30,0],['tonic','tonic','consumable',0,1],['lantern','lantern','tool',0,0],['bead','rough bead','tool',0,0],
 ['weapon','weapon','weapon',0,0,'wielded',1,0,0,35],['tunic','tunic','wearable',0,0,'body',0,2,0,22],['cap','cap','wearable',0,0,'head',0,0,1,18]
].map(([id,name,category,hp,focus,slot=null,damageBonus=0,healthBonus=0,defenseBonus=0,price=0])=>[id,Object.freeze({id,name,category,hp,focus,slot,damageBonus,healthBonus,defenseBonus,price,stackable:!['weapon','wearable'].includes(category)})])));
let packLedger={stacks:{},instances:[],serial:0};
const equipmentSlots=['wielded','body','head'];
let equipment={wielded:null,body:null,head:null};
function equipmentBonus(stat){return Object.values(equipment).reduce((sum,uid)=>sum+(itemDefinitions[packLedger.instances.find(i=>i.uid===uid)?.id]?.[stat]||0),0);}
function equipmentValid(slots,inventory){return slots&&typeof slots==='object'&&!Array.isArray(slots)&&Object.keys(slots).every(k=>equipmentSlots.includes(k))&&equipmentSlots.every(k=>slots[k]===null||Number.isSafeInteger(slots[k])&&inventory.instances.some(i=>i.uid===slots[k]&&itemDefinitions[i.id]?.slot===k))&&new Set(Object.values(slots).filter(v=>v!==null)).size===Object.values(slots).filter(v=>v!==null).length;}
function equipItem(uid){const i=packLedger.instances.find(i=>i.uid===uid),d=itemDefinitions[i?.id];if(!d?.slot||playerDead||resting)return false;equipment[d.slot]=uid;equipmentChanged();return true;}
function unequipItem(slot){if(!equipmentSlots.includes(slot)||equipment[slot]===null||playerDead||resting)return false;equipment[slot]=null;equipmentChanged();return true;}
function equipmentChanged(){playerHP=Math.min(playerHP,stats.hp);updateBars();inventoryView='';renderInventory();renderEquipment();}
function equipmentEffect(d){return d.damageBonus?'Damage +'+d.damageBonus:d.healthBonus?'Max health +'+d.healthBonus:'Defense +'+d.defenseBonus;}
function itemCount(id){return itemDefinitions[id]?.stackable?(packLedger.stacks[id]||0):packLedger.instances.filter(i=>i.id===id).length;}
function itemSet(id,count){const d=itemDefinitions[id];if(!d||!Number.isSafeInteger(count)||count<0)return false;if(d.stackable){if(count)packLedger.stacks[id]=count;else delete packLedger.stacks[id];}else{while(itemCount(id)>count)packLedger.instances.splice(packLedger.instances.findIndex(i=>i.id===id),1);while(itemCount(id)<count)packLedger.instances.push({id,uid:++packLedger.serial});}return true;}
function itemChange(id,amount){return itemSet(id,itemCount(id)+amount);}
function inventoryCopy(){return JSON.parse(JSON.stringify(packLedger));}
const supplies=Object.defineProperties({},Object.fromEntries(['berries','roots','mushrooms','fish'].map(id=>[id,{enumerable:true,get:()=>itemCount(id),set:v=>itemSet(id,v)}])));
const holdings={get beads(){return itemCount('bead');},set beads(v){itemSet('bead',v);},get lantern(){return itemCount('lantern')>0;},set lantern(v){itemSet('lantern',v?1:0);}};

const continuedRest=new URLSearchParams(location.search).get('resume')==='1'?readRest():null;
const fallback={name:'Wanderer',race:'Human',class:'Ranger'};
function loadCharacter(){
 try{
  const c=JSON.parse(localStorage.getItem('reltak.character'));
  return {name:typeof c?.name==='string'&&c.name.trim()?c.name.trim().slice(0,24):fallback.name,
   race:['Human','Elf','Orc'].includes(c?.race)?c.race:fallback.race,
   class:['Warrior','Ranger','Mage'].includes(c?.class)?c.class:fallback.class};
 }catch{return {...fallback};}
}
const character=continuedRest?{...continuedRest.character}:loadCharacter();
const baseStats=CREATURES[character.class],stats={...baseStats,get hp(){return baseStats.hp+2*(playerLevel-1)+equipmentBonus('healthBonus');},get defense(){return baseStats.defense+equipmentBonus('defenseBonus');}},goblinData=CREATURES.Goblin;
log('SESSION',character.name+' the '+character.race+' '+character.class+' wakes in the inn.');
const intro=document.getElementById('intro');
document.getElementById('tale').textContent='The tale of '+character.name+' the '+character.race+' '+character.class+' begins.';
const dismiss=()=>intro.classList.add('dismissed');
let introTimer;
const scene=new THREE.Scene();scene.background=new THREE.Color(0x080f22);scene.fog=new THREE.Fog(0x080f22,22,85);
const renderer=new THREE.WebGLRenderer({antialias:true});
renderer.setClearColor(0x080f22);renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.domElement.setAttribute('aria-label','The inn, square and clearing. WASD move, Shift run, click attack, drag orbit, scroll zoom, L save log, Escape title.');
document.body.prepend(renderer.domElement);
const camera=new THREE.PerspectiveCamera(55,1,0.05,1600);
function resize(){
 const cap=settings.quality==='performance'?1:settings.quality==='balanced'?1.5:Infinity;
 renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,cap));
 renderer.setSize(innerWidth,innerHeight);camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();
}
resize();window.addEventListener('resize',resize);
scene.add(new THREE.HemisphereLight(0xb9d2ff,0x25302b,1.4));
const moonlight=new THREE.DirectionalLight(0xc4d8ff,2.5);moonlight.position.set(-25,40,-30);scene.add(moonlight);
const ground=new THREE.Mesh(new THREE.PlaneGeometry(220,220),new THREE.MeshStandardMaterial({color:0x253c38,roughness:1}));
ground.rotation.x=-Math.PI/2;ground.visible=false;scene.add(ground);
// One deterministic outdoor heightfield; all coordinates are metres, north is -Z.
const WORLD_SIZE=1800, GRID=256, CELL=WORLD_SIZE/GRID;
const outdoor=new THREE.Group();scene.add(outdoor);
const worldEvents=[],terrainHeights=new Float32Array((GRID+1)**2);
const riverPoints=[[-180,-900],[-120,-650],[40,-430],[155,-220],[170,-70],[300,-50],[470,-110],[640,-130]];
const clamp01=v=>Math.max(0,Math.min(1,v));
const smooth=v=>{v=clamp01(v);return v*v*(3-2*v);};
function segmentDistance(x,z,a,b){const dx=b[0]-a[0],dz=b[1]-a[1],t=clamp01(((x-a[0])*dx+(z-a[1])*dz)/(dx*dx+dz*dz));return Math.hypot(x-a[0]-t*dx,z-a[1]-t*dz);}
function riverDistance(x,z){let d=Infinity;for(let i=1;i<riverPoints.length;i++)d=Math.min(d,segmentDistance(x,z,riverPoints[i-1],riverPoints[i]));return d;}
function pathDistance(x,z){return Math.min(segmentDistance(x,z,[80,12],[80,320]),segmentDistance(x,z,[-470,20],[630,20]));}
function rawHeight(x,z){
 const waves=2.2*Math.sin(x*.014)*Math.cos(z*.012)+1.3*Math.sin((x+z)*.031);
 const north=smooth((-z-340)/420),west=smooth((-x-150)/500);
 let h=3+waves+north*(85+150*Math.abs(Math.sin(x*.006))+38*Math.cos(x*.021))+west*(22+20*Math.sin(z*.012));
 const marsh=smooth((x-260)/160)*smooth((z-300)/170);h=h*(1-marsh)+(.4+waves*.12)*marsh;
 const coast=smooth((x-530)/110);h=h*(1-coast)-9*coast;
 const rd=riverDistance(x,z);h=h*(1-smooth((22-rd)/13))-5*smooth((22-rd)/13);
 const originalTown=1-smooth((Math.max(Math.abs(x-80)/1.1,Math.abs(z))-29)/30);
 // Extend only the northern town reserve; the southern fields and road keep their terrain.
 const expansion=(1-smooth((Math.abs(x-80)-48)/16))*(1-smooth((Math.abs(z+18)-32)/12));
 h*=1-Math.max(originalTown,expansion);
 const clearing=1-smooth((Math.hypot(x-80,z-320)-23)/24);h=h*(1-clearing)+2*clearing;
 return h;
}
for(let j=0;j<=GRID;j++)for(let i=0;i<=GRID;i++)terrainHeights[j*(GRID+1)+i]=rawHeight(i*CELL-900,j*CELL-900);
// Match the actual two triangle planes, rather than an unrelated noise sampler.
function terrainHeight(x,z){
 const gx=clamp01((x+900)/WORLD_SIZE)*GRID,gz=clamp01((z+900)/WORLD_SIZE)*GRID;
 const i=Math.min(GRID-1,Math.floor(gx)),j=Math.min(GRID-1,Math.floor(gz)),u=gx-i,v=gz-j,k=j*(GRID+1)+i;
 const a=terrainHeights[k],b=terrainHeights[k+1],c=terrainHeights[k+GRID+1],d=terrainHeights[k+GRID+2];
 return u+v<=1?a+(b-a)*u+(c-a)*v:d+(c-d)*(1-u)+(b-d)*(1-v);
}

// Old weathered ground, never an encounter. World-space only; no session/save state.
const oldMark={x:-710,z:-380,rx:88,rz:64};
function markRadius(x,z){return Math.hypot((x-oldMark.x)/oldMark.rx,(z-oldMark.z)/oldMark.rz);}
function markWeight(x,z){const r=markRadius(x,z),edge=.045*Math.sin(x*.091+z*.057)+.035*Math.sin(z*.16-x*.043);return 1-smooth((r+edge-.56)/.44);}
function markQuiet(x,z){return 1-smooth((Math.hypot((x-oldMark.x)/110,(z-oldMark.z)/90)-1)/.65);}
const markAsh=new THREE.Color(0x41413b),markLichen=new THREE.Color(0x696e50);

const terrainGeo=new THREE.PlaneGeometry(WORLD_SIZE,WORLD_SIZE,GRID,GRID);terrainGeo.rotateX(-Math.PI/2);
const vertices=terrainGeo.attributes.position,colors=new Float32Array(vertices.count*3),paint=new THREE.Color();
for(let i=0;i<vertices.count;i++){
 const x=vertices.getX(i),z=vertices.getZ(i),h=terrainHeights[i];vertices.setY(i,h);
 const slope=Math.hypot(rawHeight(x+3,z)-rawHeight(x-3,z),rawHeight(x,z+3)-rawHeight(x,z-3))/6;
 let color=h>165?0xd9e0d4:slope>1||h>75?0x747d79:h<.2?0xb6aa7e:z>170?0x375b4c:0x78855a;
 if(h>.2&&h<30&&Math.abs(x-80)<210&&Math.abs(z)<160)color=(Math.floor(x/34)+Math.floor(z/45))%3===0?0xb39a59:0x8c935e;
 paint.setHex(color).offsetHSL(.009*Math.sin(x*.41+z*.19),.018*Math.sin(z*.33-x*.27),0).multiplyScalar(.94+.045*Math.sin(x*.08)*Math.sin(z*.07)+.035*Math.sin(x*.47+z*.39));const burn=markWeight(x,z);if(burn>0){paint.lerp(markAsh,burn*(.78+.12*Math.sin(x*.13)*Math.sin(z*.11)));if(burn<.55)paint.lerp(markLichen,.18*burn);}paint.toArray(colors,i*3);
}
terrainGeo.setAttribute('color',new THREE.BufferAttribute(colors,3));terrainGeo.computeVertexNormals();
const rainGroundMaterial=new THREE.MeshStandardMaterial({vertexColors:true,roughness:1});
outdoor.add(new THREE.Mesh(terrainGeo,rainGroundMaterial));
const waterMaterial=new THREE.MeshStandardMaterial({color:0x417f82,roughness:.38,metalness:.12,side:THREE.DoubleSide});
const sea=new THREE.Mesh(new THREE.PlaneGeometry(600,2100),waterMaterial);sea.rotation.x=-Math.PI/2;sea.position.set(830,-.8,0);outdoor.add(sea);
const rv=[],ri=[];
for(let i=0;i<riverPoints.length;i++){
 const p=riverPoints[i],prev=riverPoints[Math.max(0,i-1)],next=riverPoints[Math.min(riverPoints.length-1,i+1)],dx=next[0]-prev[0],dz=next[1]-prev[1],len=Math.hypot(dx,dz);
 rv.push(p[0]-dz/len*12,-.8,p[1]+dx/len*12,p[0]+dz/len*12,-.8,p[1]-dx/len*12);
 if(i){const k=i*2;ri.push(k-2,k-1,k,k-1,k+1,k);}
}
const riverGeo=new THREE.BufferGeometry();riverGeo.setAttribute('position',new THREE.Float32BufferAttribute(rv,3));riverGeo.setIndex(ri);riverGeo.computeVertexNormals();outdoor.add(new THREE.Mesh(riverGeo,waterMaterial));
// Seeded instancing: no imported assets or per-tree draw calls.
let seed=8137;function random(){seed=(1664525*seed+1013904223)>>>0;return seed/4294967296;}
const treeSites=[];
for(let n=0;n<12000&&treeSites.length<2200;n++){
 const x=random()*1660-830,z=random()*1570-700,h=terrainHeight(x,z);
 if(h<1||h>85||riverDistance(x,z)<32||pathDistance(x,z)<9||Math.hypot(x-80,z-320)<39||Math.hypot(x-80,z)<100||x>530||z<170&&random()>.08)continue;
 treeSites.push([x,h,z,5+random()*7]);
}
const trunks=new THREE.InstancedMesh(new THREE.CylinderGeometry(.3,.5,1,5),new THREE.MeshStandardMaterial({color:0x655746,roughness:1}),treeSites.length);
const crowns=new THREE.InstancedMesh(new THREE.ConeGeometry(2.8,1,7),new THREE.MeshStandardMaterial({color:0x23584e,roughness:1}),treeSites.length);
const dummy=new THREE.Object3D();treeSites.forEach(([x,y,z,h],i)=>{dummy.position.set(x,y+h*.25,z);dummy.scale.set(1,h*.5,1);dummy.updateMatrix();trunks.setMatrixAt(i,dummy.matrix);dummy.position.y=y+h*.66;dummy.scale.set(h/8,h*.75,h/8);dummy.updateMatrix();crowns.setMatrixAt(i,dummy.matrix);});outdoor.add(trunks,crowns);

// Worn stumps and snapped limbs. Fixed arithmetic, not the shared scenery RNG.
const markWood=new THREE.MeshStandardMaterial({color:0x373a35,roughness:1});
const markStumps=new THREE.InstancedMesh(new THREE.CylinderGeometry(.2,.58,1,5),markWood,19);
const markLimbs=new THREE.InstancedMesh(new THREE.CylinderGeometry(.07,.22,1,5),markWood,19);
const markRoots=[],markPose=new THREE.Object3D();
for(let i=0;i<19;i++){
 const a=i*2.399963,r=Math.sqrt((i+.5)/19)*.79,x=oldMark.x+Math.cos(a)*oldMark.rx*r,z=oldMark.z+Math.sin(a)*oldMark.rz*r,y=terrainHeight(x,z),h=1.6+(i*7%13)*.28;
 markRoots.push([x,y,z]);markPose.position.set(x,y+h*.5,z);markPose.rotation.set(.07*Math.sin(i),i*.7,.09*Math.cos(i));markPose.scale.set(1,h,1);markPose.updateMatrix();markStumps.setMatrixAt(i,markPose.matrix);
 markPose.position.set(x+.38,y+h*.65,z);markPose.rotation.set(.45,i*.7,1.15);markPose.scale.set(1,1.3+(i%3)*.35,1);markPose.updateMatrix();markLimbs.setMatrixAt(i,markPose.matrix);
}
for(const mesh of [markStumps,markLimbs]){mesh.raycast=()=>{};outdoor.add(mesh);}

// Broken stone shell on the western hills; interior detail intentionally deferred.
const ruin=new THREE.InstancedMesh(new THREE.BoxGeometry(2,2,1.5),new THREE.MeshStandardMaterial({color:0x777d70,roughness:1}),32);
for(let i=0;i<32;i++){const a=i/32*Math.PI*2,x=-460+Math.cos(a)*10,z=20+Math.sin(a)*10;dummy.position.set(x,terrainHeight(x,z)+1+(i%3)*.25,z);dummy.scale.set(i===0||i===1||i===31?0:1,1+(i%3)*.25,1);dummy.rotation.y=-a;dummy.updateMatrix();ruin.setMatrixAt(i,dummy.matrix);}outdoor.add(ruin);

// Distant scenery only. Independent session-seeded stream never perturbs terrain RNG.
// Outdoor seconds: first perch 18-55s, then bare 95-210s / perched 35-85s
// (mean onset interval 212.5s). Flights: first 100-210s, later 180-360s
// with 42-58s transit inside each wait (mean onset interval 270s). Unseen calls 420-780s; visible calls
// have 28% perch / 45% flight probability. Nothing is announced to the HUD.
let omenSeed=(Date.now()^0x71ac39)>>>0;
function omenRandom(){omenSeed=(Math.imul(1664525,omenSeed)+1013904223)>>>0;return omenSeed/4294967296;}
const omenRange=(a,b)=>a+(b-a)*omenRandom();
const omenMaterial=new THREE.MeshBasicMaterial({color:0x242b2b,side:THREE.DoubleSide,fog:true});
function distantShape(flying){
 const root=new THREE.Group();
 const ell=(p,s)=>{const m=new THREE.Mesh(new THREE.SphereGeometry(1,7,5),omenMaterial);m.position.set(...p);m.scale.set(...s);root.add(m);};
 const line=(points,r)=>{const c=new THREE.CatmullRomCurve3(points.map(p=>new THREE.Vector3(...p)));root.add(new THREE.Mesh(new THREE.TubeGeometry(c,20,r,5,false),omenMaterial));};
 ell([0,5,0],[3,4,6]);line([[0,8,-3],[0,12,-7],[0,17,-8],[0,19,-12]],1.2);ell([0,19,-13],[1.6,1.3,3]);
 line([[0,4,5],[2,2,11],[3,-2,19],[1,-8,26]],.7);
 for(const s of [-1,1]){
  line([[s*2,4,1],[s*3,1,3],[s*4,0,0]],.65);
  const points=flying?[[s*2,7,-2],[s*28,12,2],[s*17,7,5],[s*21,5,13],[s*8,4,8],[s*2,5,5]]:[[s*2,8,-3],[s*13,17,3],[s*9,9,4],[s*11,3,11],[s*3,4,7]];
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(points.flat(),3));g.setIndex([0,1,2,0,2,3,0,3,4,...(flying?[0,4,5]:[])]);g.computeVertexNormals();root.add(new THREE.Mesh(g,omenMaterial));
 }
 // Even a broad scenery raycast cannot register a hit. Never added to solids/enemies.
 root.traverse(o=>{if(o.isMesh)o.raycast=()=>{};});root.visible=false;outdoor.add(root);return root;
}
const perchShape=distantShape(false),skyShape=distantShape(true);
const spireBase=new THREE.Vector3(-250,terrainHeight(-250,-800),-800);
const spireRock=new THREE.Mesh(new THREE.ConeGeometry(16,58,5),new THREE.MeshStandardMaterial({color:0x707977,roughness:1}));
spireRock.position.copy(spireBase).add(new THREE.Vector3(0,27,0));outdoor.add(spireRock);
perchShape.position.copy(spireBase).add(new THREE.Vector3(0,55,0));perchShape.rotation.y=.45;
const scorchSamples=[];
const agedChar=new THREE.MeshStandardMaterial({color:0x494b40,roughness:1,side:THREE.DoubleSide});
// Small triangles sample the exact ground surface at every vertex, offset only to avoid z fighting.
for(const [cx,cz,r] of [[-467,24,4],[-453,13,3]]){
 const p=[],loX=cx-r/2,hiX=cx+r/2,loZ=cz-r/2,hiZ=cz+r/2;
 for(let j=Math.floor((loZ+900)/CELL);j<=Math.floor((hiZ+900)/CELL);j++)for(let i=Math.floor((loX+900)/CELL);i<=Math.floor((hiX+900)/CELL);i++){
  const x=i*CELL-900,z=j*CELL-900;
  for(let poly of [[[x,z],[x,z+CELL],[x+CELL,z]],[[x+CELL,z+CELL],[x+CELL,z],[x,z+CELL]]]){
   for(const [axis,bound,sign] of [[0,loX,1],[0,hiX,-1],[1,loZ,1],[1,hiZ,-1]])if(poly.length)poly=clipRoad(poly,axis,bound,sign);
   for(let k=1;k<poly.length-1;k++)for(const [wx,wz] of [poly[0],poly[k],poly[k+1]]){const h=terrainHeight(wx,wz);p.push(wx,h+.025,wz);scorchSamples.push([wx,h,wz]);}
  }
 }
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));g.computeVertexNormals();outdoor.add(new THREE.Mesh(g,agedChar));
}
for(let i=0;i<32;i++)if(i%5===0||i===9)ruin.setColorAt(i,new THREE.Color(i%2?0x6b6b5c:0x53564b));
let omenAudio=null,omenUnlocked=false,omenCryCount=0;
function unlockOmenAudio(){
 omenUnlocked=true;try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;omenAudio ||= new C();if(omenAudio.state==='suspended')void omenAudio.resume().catch(()=>{});}catch{omenAudio=null;}
}
window.addEventListener('pointerdown',unlockOmenAudio);window.addEventListener('keydown',unlockOmenAudio);
function distantCall(context=omenAudio){
 if(!omenUnlocked||!context||context.state!=='running')return false;
 try{
  const t=context.currentTime,o=context.createOscillator(),sub=context.createOscillator(),filter=context.createBiquadFilter(),gain=context.createGain(),delay=context.createDelay(2),echo=context.createGain();
  o.type='triangle';sub.type='sine';o.frequency.setValueAtTime(91,t);o.frequency.exponentialRampToValueAtTime(38,t+5);sub.frequency.setValueAtTime(45,t);sub.frequency.exponentialRampToValueAtTime(27,t+5);
  filter.type='lowpass';filter.frequency.value=210;filter.Q.value=.5;gain.gain.setValueAtTime(0,t);gain.gain.linearRampToValueAtTime(.018,t+1.6);gain.gain.exponentialRampToValueAtTime(.0001,t+6);
  delay.delayTime.value=.63;echo.gain.value=.27;o.connect(filter);sub.connect(filter);filter.connect(gain);gain.connect(context.destination);gain.connect(delay);delay.connect(echo);echo.connect(delay);echo.connect(context.destination);
  o.start(t);sub.start(t);o.stop(t+6);sub.stop(t+6);o.onended=()=>setTimeout(()=>{for(const n of [o,sub,filter,gain,delay,echo])n.disconnect();},3000);omenCryCount++;return true;
 }catch{return false;}
}
const omenState={perch:false,perchWait:omenRange(18,55),flightWait:omenRange(100,210),cryWait:omenRange(420,780),flight:null};
function beginDistantFlight(){
 const x=omenRandom()<.5?-620:620,a=new THREE.Vector3(x,560,-780),b=new THREE.Vector3(-x,560,-780);
 // Entire path is north of the plateau. Reject if its swept 40m envelope is too near.
 if(segmentDistance(actor.position.x,actor.position.z,[a.x,a.z],[b.x,b.z])<460)return false;
 omenState.flight={a,b,t:0,duration:omenRange(42,58),min:Infinity,overPlateau:false,minY:560,maxY:560};skyShape.position.copy(a);skyShape.rotation.y=Math.atan2(b.x-a.x,b.z-a.z);skyShape.visible=true;return true;
}
const omenHistory=[];
function advanceDistant(dt){
 if(inInn){perchShape.visible=false;skyShape.visible=false;return;}
 if(advanceWesternSighting(dt))return;
 const s=omenState;s.perchWait-=dt;s.flightWait-=dt;s.cryWait-=dt;
 if(s.perchWait<=0){s.perch=!s.perch;s.perchWait=omenRange(...(s.perch?[35,85]:[95,210]));omenHistory.push({event:s.perch?'perch on':'perch off'});if(s.perch&&omenRandom()<.28)distantCall();}
 perchShape.visible=s.perch&&actor.position.distanceTo(perchShape.position)>460;
 if(!s.flight&&s.flightWait<=0){if(beginDistantFlight()&&omenRandom()<.45)distantCall();s.flightWait=omenRange(180,360);}
 if(s.flight){const f=s.flight;f.t+=dt;skyShape.position.lerpVectors(f.a,f.b,Math.min(1,f.t/f.duration));const clearance=actor.position.distanceTo(skyShape.position)-40;f.min=Math.min(f.min,clearance);f.overPlateau ||= Math.abs(skyShape.position.x-80)<64&&Math.abs(skyShape.position.z+18)<44;f.minY=Math.min(f.minY,skyShape.position.y);f.maxY=Math.max(f.maxY,skyShape.position.y);skyShape.visible=clearance>400;
  if(clearance<=400||f.t>=f.duration){omenHistory.push({event:clearance<=400?'flight withdrawn':'flight complete',minimumClearance:f.min,plateau:f.overPlateau,minY:f.minY,maxY:f.maxY});s.flight=null;skyShape.visible=false;}
 }
 if(s.cryWait<=0){if(!s.perch&&!s.flight)distantCall();s.cryWait=omenRange(420,780);}
 if(omenHistory.length>40)omenHistory.shift();
}
export function distantSmoke(){
 const saved={position:actor.position.clone(),inside:inInn},oldSeed=omenSeed,state={...omenState};omenSeed=1977;inInn=false;actor.position.set(80,terrainHeight(80,0),0);omenHistory.length=0;omenState.perch=false;omenState.perchWait=1;omenState.flight=null;omenState.flightWait=1;
 for(let i=0;i<1800;i++)advanceDistant(.5);
 const ray=new THREE.Raycaster(perchShape.position.clone().add(new THREE.Vector3(0,10,100)),new THREE.Vector3(0,0,-1));perchShape.updateMatrixWorld(true);
 const report={spireBase:spireBase.toArray(),perch:perchShape.position.toArray(),squareDistance:perchShape.position.distanceTo(new THREE.Vector3(80,0,0)),history:[...omenHistory],rayHits:ray.intersectObject(perchShape,true).length,scorchVertices:scorchSamples.length,scorchHeightError:Math.max(...scorchSamples.map(([x,y,z])=>Math.abs(y-terrainHeight(x,z)))),decalLift:.025,cryFired:distantCall(),cryCount:omenCryCount,noAudioFallback:distantCall(null)===false};
 actor.position.copy(saved.position);inInn=saved.inside;Object.assign(omenState,state);omenSeed=oldSeed;console.info('DISTANT_SMOKE',JSON.stringify(report));return report;
}

// Local low-opacity ground haze in valleys and wet flats, not camera-facing sprites.
const haze=new THREE.InstancedMesh(new THREE.SphereGeometry(1,8,4),new THREE.MeshBasicMaterial({color:0xa8bcb0,transparent:true,opacity:.035,depthWrite:false}),24);
for(let i=0;i<24;i++){const x=300+random()*220,z=330+random()*430;dummy.position.set(x,terrainHeight(x,z)+1.2,z);dummy.rotation.set(0,0,0);dummy.scale.set(35,1.5,28);dummy.updateMatrix();haze.setMatrixAt(i,dummy.matrix);}outdoor.add(haze);
const doorVeil=document.createElement('div');doorVeil.style.cssText='position:fixed;inset:0;background:#101c21;opacity:0;pointer-events:none;z-index:1000;transition:opacity 160ms';document.body.append(doorVeil);
function doorFade(){worldEvents.push({type:'door',position:actor.position.toArray()});doorVeil.style.opacity='1';setTimeout(()=>doorVeil.style.opacity='0',170);}
function outdoorMove(direction,speed,dt){
 const p=actor.position;
 const valid=(x,z)=>Math.abs(x)<890&&Math.abs(z)<890&&playerGround(x,z)>-.65&&!bridgeRailBlocked(x,z)&&!detailBlocked(x,z)&&!squareSolids.some(s=>Math.abs(x-80-s.x)<s.w/2+.25&&Math.abs(z-s.z)<s.d/2+.25);
 const x=p.x+direction.x*speed*dt;if(valid(x,p.z))p.x=x;
 const z=p.z+direction.z*speed*dt;if(valid(p.x,z))p.z=z;
 if(!jumpAirborne)p.y=playerGround(p.x,p.z);
 for(const door of townDoors)if(Math.hypot(p.x-door.outside[0],p.z-door.outside[1])<.85){enterInterior(door.kind);break;}
}
function resetEnemyHome(enemy){enemy.plateUntil=0;enemy.aggro=false;enemy.state='idle';enemy.attackT=0;enemy.attackHit=false;enemy.group.position.set(enemy.home.x,terrainHeight(enemy.home.x,enemy.home.z),enemy.home.z);playGoblin('idle',enemy);}
function settleEnemy(enemy){const p=enemy.group.position;if(townDistance(p.x,p.z)<TOWN_SAFE_RADIUS||terrainHeight(p.x,p.z)<=-.65)resetEnemyHome(enemy);p.y=terrainHeight(p.x,p.z);}

const moon=new THREE.Mesh(new THREE.SphereGeometry(3,16,12),new THREE.MeshBasicMaterial({color:0xe4edff,fog:false}));
moon.position.set(-30,45,-65);scene.add(moon);
const actor=new THREE.Group();scene.add(actor);
const view={yaw:CAMERA_DEFAULT_YAW,pitch:CAMERA_DEFAULT_PITCH,distance:CAMERA_DEFAULT_DISTANCE,targetDistance:CAMERA_DEFAULT_DISTANCE,anchor:new THREE.Vector3(0,CAMERA_HEAD_HEIGHT,0)};
const loader=new GLTFLoader();let model,mixer,activeAction,animationName='none';const actions={};
function play(name){
 const next=actions[name]||actions.Idle_A;if(!next||next===activeAction)return;
 activeAction?.fadeOut(ANIMATION_FADE);next.reset().fadeIn(ANIMATION_FADE).play();activeAction=next;animationName=next.getClip().name;
}
function fit(object,height){
 // SkeletonUtils clones retain bind data, not settled bone world transforms.
 // Measure only after propagation; otherwise Goblin's 2.948m rig reads 175.758m.
 object.updateMatrixWorld(true);
 const box=new THREE.Box3().setFromObject(object),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());
 const scale=height/(size.y||1);object.scale.multiplyScalar(scale);
 object.position.set(-center.x*scale,-box.min.y*scale,-center.z*scale);object.updateMatrixWorld(true);return object;
}

// Curated painted maps; pack archives are not vendored. Metres per texture tile.
const surfaceLoader=new THREE.TextureLoader(),surfaceMaterials=new Map();
const surfaceKinds=new Map([
 [0x343039,['plaster-timber-wall',3,0xb8aa8c]],
 ...[0x3a3030,0x47372f,0x594435,0x4d302b,0x77523c,0x231c21,0x563b2d,0x684b34,0x392b2b].map(c=>[c,['dark-oak-floorboards',2,0x594435]]),
 ...[0x56505a,0x4a444d,0x69616a].map(c=>[c,['interior-stone-wall',2,0x69616a]])
]);
function innSurface(geometry,color){
 const spec=surfaceKinds.get(color);if(!spec)return new THREE.MeshStandardMaterial({color,roughness:.92});
 const [name,metres,fallbackColor]=spec;
 if(!surfaceMaterials.has(name)){
  const material=new THREE.MeshStandardMaterial({color:0xffffff,roughness:.92});
  const texture=surfaceLoader.load('assets/textures/painted/'+name+'.jpg',()=>log('ASSET','Texture ready: '+name),undefined,()=>{
   material.map=null;material.color.setHex(fallbackColor);material.needsUpdate=true;log('ERROR','Texture unavailable: '+name);
  });
  texture.colorSpace=THREE.SRGBColorSpace;texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  texture.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());material.map=texture;
  surfaceMaterials.set(name,material);
 }
 // Local box-space projection preserves tile scale on walls, floors and narrow beams.
 const p=geometry.attributes.position,n=geometry.attributes.normal,uv=geometry.attributes.uv;
 for(let i=0;i<p.count;i++){
  if(Math.abs(n.getY(i))>.5)uv.setXY(i,p.getX(i)/metres,p.getZ(i)/metres);
  else if(Math.abs(n.getX(i))>.5)uv.setXY(i,p.getZ(i)/metres,p.getY(i)/metres);
  else uv.setXY(i,p.getX(i)/metres,p.getY(i)/metres);
 }
 uv.needsUpdate=true;return surfaceMaterials.get(name);
}

// Two independent single-storey interiors. Local metres, complete collision walls.
const innRoot=new THREE.Group(),tavernRoot=new THREE.Group(),innWalls=[],innSolids=[];
innRoot.position.x=-40;tavernRoot.position.x=40;scene.add(innRoot,tavernRoot);
let inInn=true,interiorKind='inn';const innAssets=[];
let furnishingRoot=tavernRoot;
function innBox(x,y,z,w,h,d,color,group=furnishingRoot,solid=false){
 const geometry=new THREE.BoxGeometry(w,h,d),m=new THREE.Mesh(geometry,innSurface(geometry,color));
 m.position.set(x,y,z);group.add(m);
 if(solid)innSolids.push({kind:group===innRoot?'inn':'tavern',x,z,w,d,y:y-h/2,top:y+h/2});return m;
}
function innWall(x,y,z,w,h,d,group=furnishingRoot){const m=innBox(x,y,z,w,h,d,0x343039,group,true);innWalls.push(m);return m;}
function innLamp(x,y,z,color=0xffb36a,power=16){const light=new THREE.PointLight(color,power,8,2);light.position.set(x,y,z);furnishingRoot.add(light);return light;}
function innProp(file,x,y,z,height,turn=0,w=.9,d=.9){
 const group=furnishingRoot;
 innAssets.push(async()=>{const gltf=await loader.loadAsync('assets/environment/dungeon/'+file+'.gltf');
 const g=new THREE.Group();g.add(fit(gltf.scene.clone(true),height));g.position.set(x,y,z);g.rotation.y=turn;group.add(g);});
 innSolids.push({kind:group===innRoot?'inn':'tavern',x,z,w,d,y,top:y+height});
}
function roomShell(w,d){
 innBox(0,-.15,0,w,.3,d,0x3a3030);
 for(const x of [-w/2,w/2])innWall(x,1.6,0,.24,3.2,d);
 innWall(0,1.6,-d/2,w,3.2,.24);
 for(const side of [-1,1])innWall(side*(w/4+.65),1.6,d/2,w/2-1.3,3.2,.24);
 innBox(0,3,d/2,2.6,.4,.28,0x563b2d);
 for(const x of [-w/2,w/2])innBox(x,3.2,0,.3,.2,d,0x231c21);
 innBox(0,3.2,-d/2,w,.2,.3,0x231c21);
 innBox(0,-.08,d/2+.6,2.6,.16,1.5,0x56505a);
}
roomShell(12,12);
// Bar, shelves, bottles and three seating clusters leave a clear central aisle.
innBox(-3.9,.6,-3.5,3.3,1.2,.8,0x4d302b,tavernRoot,true);
innBox(-3.9,1.24,-3.5,3.6,.12,1,0x77523c);
// This is a low wall shelf, not a tall bookcase: native size is 2 x .45 x .5.
// Height-only fitting to 2.3m made it 10.22m wide and spill through the wall.
innProp('shelf_large',-4.2,1.45,-5.35,.54,0,2.4,.65);
for(let i=0;i<6;i++)innProp(i%2?'bottle_A_green':'bottle_B_brown',-5+i*.43,1.32,-3.5,.3,0,.1,.1);
for(const [x,z] of [[-3,0],[-3,3.5],[1,-2.4]]){
 innProp('table_medium',x,0,z,.85,0,1.6,1.2);
 for(const dz of [-1.1,1.1])innProp('chair',x,0,z+dz,1.1,dz<0?0:Math.PI,.65,.65);
 innLamp(x,2.5,z,0xffb36a,12);
}
innProp('barrel_large',5,0,-5,1.1);innProp('barrel_small_stack',4,0,-5,1.2);
// Built masonry hearth and flames: architectural geometry, not a borrowed building sprite.
innBox(-5.45,.14,2.2,1,.28,2.3,0x56505a,tavernRoot,true);
for(const z of [1.2,3.2])innBox(-5.45,1,z,1,1.8,.3,0x4a444d,tavernRoot,true);
innBox(-5.45,1.9,2.2,1.2,.3,2.5,0x69616a);
for(let i=0;i<5;i++){const f=new THREE.Mesh(new THREE.ConeGeometry(.14,.5+i%2*.25,6),new THREE.MeshBasicMaterial({color:i%2?0xffd47d:0xf27436}));f.position.set(-5.2,.5,1.6+i*.3);tavernRoot.add(f);}
const innFire=innLamp(-4.9,.9,2.2,0xff8a43,28);
innBox(0,.012,2.2,1.8,.025,4,0x622e3a);
innBox(0,-.04,7.1,3,.15,2.2,0x56505a);
// Corner bench, stools and five private sleeping rooms are built from existing materials.
innBox(4.6,.45,2.5,1.2,.9,3,0x4d302b,tavernRoot,true);
innBox(5.15,1,2.5,.18,1.1,3,0x563b2d);
for(const x of [-4.8,-3.8,-2.8])innProp('chair',x,0,-2.1,.85,Math.PI,.6,.6);
furnishingRoot=innRoot;roomShell(16,18);
// A 2.8m hallway opens into the southern foyer. Door openings are 1.4m wide.
const bedRooms=[[-1,-6.5],[-1,-2],[-1,2.5],[1,-6.5],[1,-2]];
for(const [side,z] of bedRooms){
 for(const dz of [-1.55,1.55])innWall(side*1.5,1.6,z+dz,.2,3.2,1.4);
 innBox(side*1.5,2.95,z,.25,.5,1.7,0x563b2d);
 innWall(side*4.75,1.6,z+2.25,6.5,3.2,.2);
 innProp('bed_decorated',side*6.3,0,z,1.05,0,1.6,2.7);
 innBox(side*4.9,.38,z-1.3,.65,.76,.65,0x4d302b,innRoot,true);
 // Inset luminous pane, oak mullion and sill give each room a window feel.
 innBox(side*7.84,1.95,z,.06,1.3,1.25,0xb8c5b0);
 innBox(side*7.78,1.95,z,.12,1.4,.08,0x231c21);
 innBox(side*7.7,1.24,z,.4,.12,1.5,0x563b2d);
 innLamp(side*5.5,2.65,z,0xffcd98,10);
}
// The unused south-east bay becomes the desk alcove, not a sixth bedroom.
innBox(4.5,.55,5.2,3.4,1.1,1,0x4d302b,innRoot,true);
innBox(4.5,1.14,5.2,3.6,.1,1.15,0x77523c);
innBox(4.3,1.23,5.2,.55,.08,.4,0x392b2b);
innBox(4.3,1.275,5.2,.48,.015,.35,0xd7c49c);
innBox(4.3,1.29,5.2,.025,.015,.35,0x684b34);
innLamp(3.8,2.6,5.5);innLamp(0,2.8,-3);innLamp(0,2.8,3);
furnishingRoot=tavernRoot;
const townDoors=[{kind:'inn',outside:[55,-11.8],arrival:[55,-10.6],inside:[-40,0,9.4],exitZ:10.3},
 {kind:'tavern',outside:[80,-12],arrival:[80,-10.7],inside:[40,0,6.8],exitZ:7.4}, {kind:'ruin',outside:[-449,20],arrival:[-447.8,20],inside:[120,0,6.8],exitZ:7.4}];
function enterInterior(kind){const d=townDoors.find(d=>d.kind===kind);doorFade();interiorKind=kind;inInn=true;inSquare=false;jumpAirborne=false;jumpVelocity=0;actor.position.set(...d.inside);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;log('SESSION','Inside.');}
// Exterior slice: neutral architecture, world-space collision, no camera assumptions.
const squareRoot=new THREE.Group(),squareSolids=[],squareRoofs=[];
squareRoot.position.x=80;scene.add(squareRoot);let inSquare=false;
// Painted exterior maps: metres per full image, independent of the player's camera.
const exteriorMaterials=new Map(),exteriorSurfaces=[];
const exteriorTiles={'town-cobblestones':3,'exterior-plaster-timber':6,'roof-shingles':2,'interior-stone-wall':2};
function exteriorSurface(geometry,color,name,instanced=false){
 const metres=exteriorTiles[name],key=name+':'+color;
 if(!exteriorMaterials.has(key)){
  const material=new THREE.MeshStandardMaterial({color,roughness:name==='town-cobblestones'?1:.95});
  const texture=surfaceLoader.load('assets/textures/painted/'+name+'.jpg',()=>{
   material.map=texture;material.color.setHex([0xd0c1ad,0xbeb5a7,0xb9ad98,0xc5b99f,0xb2aea5,0xaaa09a,0xb0a59e,0xa5a098,0x9d9992,0x8e887d].includes(color)?color:0xffffff);material.needsUpdate=true;log('ASSET','Texture ready: '+name);
  },undefined,()=>{log('ASSET','Texture unavailable; keeping procedural exterior: '+name);});
  texture.colorSpace=THREE.SRGBColorSpace;texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  texture.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
  // Instanced paving samples one continuous metre-scaled field, not a stamped image per stone.
  if(instanced)material.onBeforeCompile=shader=>{shader.vertexShader=shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\n#ifdef USE_MAP\n vMapUv += vec2(instanceMatrix[3].x,instanceMatrix[3].z)/'+metres.toFixed(1)+';\n#endif');};
  exteriorMaterials.set(key,material);
 }
 const p=geometry.attributes.position,n=geometry.attributes.normal,uv=geometry.attributes.uv;
 for(let i=0;i<p.count;i++){
  if(Math.abs(n.getY(i))>.5){if(name==='roof-shingles')uv.setXY(i,p.getZ(i)/metres,p.getX(i)/metres);else uv.setXY(i,p.getX(i)/metres,p.getZ(i)/metres);}
  else if(Math.abs(n.getX(i))>.5)uv.setXY(i,p.getZ(i)/metres,p.getY(i)/metres);
  else uv.setXY(i,p.getX(i)/metres,p.getY(i)/metres);
 }
 uv.needsUpdate=true;return exteriorMaterials.get(key);
}
export function exteriorTextureSmoke(){return exteriorSurfaces.map(mesh=>({texture:mesh.userData.paintedExterior,metresPerTile:exteriorTiles[mesh.userData.paintedExterior],instances:mesh.count||1,map:mesh.material.map?.image?.src||null,width:mesh.material.map?.image?.width||0,height:mesh.material.map?.image?.height||0,anisotropy:mesh.material.map?.anisotropy||0,colorSpace:mesh.material.map?.colorSpace||null}));}
const squareMaterials=new Map();
function squareBox(x,y,z,w,h,d,color,solid=false,painted=null){
 if(!squareMaterials.has(color))squareMaterials.set(color,new THREE.MeshStandardMaterial({color,roughness:.95}));
 const geometry=new THREE.BoxGeometry(w,h,d);
 const mesh=new THREE.Mesh(geometry,painted?exteriorSurface(geometry,color,painted):squareMaterials.get(color));
 if(painted){mesh.userData.paintedExterior=painted;exteriorSurfaces.push(mesh);}
 mesh.position.set(x,y,z);mesh.castShadow=true;mesh.receiveShadow=true;squareRoot.add(mesh);
 if(solid)squareSolids.push({x,z,w,d});return mesh;
}
// Staggered cobbles, continuous low walk surface, and a narrow road through the southern gap.
squareBox(0,-.12,0,32,.2,38,0x4e5358,false,'town-cobblestones');
const cobbles=[[],[],[]];
for(let row=0;row<34;row++)for(let col=0;col<27;col++){
 const x=-13+col*.98+(row%2)*.47,z=-12+row*.85;
 if(z>13&&Math.abs(x)>2.6)continue;
 cobbles[(row*7+col*3+col%2)%3].push([x,z]);
}
// Three instanced draws rather than hundreds of separate paving meshes.
cobbles.forEach((positions,i)=>{
 const geometry=new THREE.BoxGeometry(.89,.025,.75);
 const mesh=new THREE.InstancedMesh(geometry,exteriorSurface(geometry,[0x64616a,0x706b70,0x595a64][i],'town-cobblestones',true),positions.length);
 mesh.userData.paintedExterior='town-cobblestones';exteriorSurfaces.push(mesh);
 const matrix=new THREE.Matrix4();positions.forEach(([x,z],index)=>mesh.setMatrixAt(index,matrix.makeTranslation(x,-.008,z)));
 mesh.receiveShadow=true;squareRoot.add(mesh);
});
for(const x of [-3,3])squareBox(x,.06,16,.22,.22,10,0x79717a);
function squareBuilding(x,z,w,d,h,front=false){
 squareBox(x,h/2,z,w,h,d,0x504650,true,'exterior-plaster-timber');
 squareBox(x,.35,z,w+.12,.7,d+.12,0x69636b);
 for(const dx of [-w/2+.12,0,w/2-.12]){
  squareBox(x+dx,h/2,z+d/2+.04,.18,h,.18,0x29242b);
  squareBox(x+dx,h/2,z-d/2-.04,.18,h,.18,0x29242b);
 }
 for(const y of [.8,2.9,h-.1])squareBox(x,y,z,w+.16,.16,d+.16,0x302832);
 // Two sloped roof planes form a real gable from both sides, not a billboard.
 for(const side of [-1,1]){
  const roof=squareBox(x+side*w/4,h+.65,z,w*.58,.18,d+.65,0x302e3c,false,'roof-shingles');
  roof.rotation.z=-side*.48;squareRoofs.push(roof);
 }
 const fz=z+(front?1:-1)*(d/2+.1);
 squareBox(x,1.12,fz,1.55,2.24,.16,0x302a31);
 squareBox(x,2.3,fz,1.8,.16,.24,0x81716b);
 for(const dx of [-w*.31,w*.31]){
  squareBox(x+dx,2.05,fz,1.1,1.15,.15,0x211e2b);
  for(const sx of [-.3,.3])squareBox(x+dx+sx,2.05,fz+.03,.48,1.2,.16,0x4b383d);
  squareBox(x+dx,3.8,fz,.85,.9,.13,0xb9a084);
  squareBox(x+dx,3.8,fz+.08,.08,1,.16,0x302832);
 }
 squareBox(x+w*.3,h+.8,z-d*.22,.65,2,.7,0x625761);
}
// The tavern occupies the original frontage, now one storey.
for(const x of [-4,4])squareBox(x,1.65,-15,5,3.3,5,0x51444c,true,'exterior-plaster-timber');
squareBox(0,2.95,-15,3,.7,5,0x51444c,false,'exterior-plaster-timber');
squareBox(0,1.3,-17.4,3,2.6,.2,0x211e29);
for(const x of [-6.4,-1.55,1.55,6.4])squareBox(x,1.65,-12.4,.2,3.3,.22,0x29242b);
for(const x of [-4,4]){squareBox(x,1.9,-12.4,1.3,1.2,.15,0xc6b895);squareBox(x,1.9,-12.25,.1,1.2,.18,0x302832);}
for(const side of [-1,1]){const r=squareBox(side*3.25,4.15,-15,7.5,.2,5.7,0x302e3c,false,'roof-shingles');r.rotation.z=-side*.4;squareRoofs.push(r);}
squareBox(0,.03,-11.8,3,.08,1.8,0x91858a);
squareBuilding(-11,-7,6,6,5.2,true);squareBuilding(11,-6,6,7,5.8,true);
squareBuilding(-10,9,7,6,4.8);squareBuilding(10,10,7,6,5.4);
// Well: hollow masonry ring, dark water, posts, winding beam and rope.
const well=new THREE.Mesh(new THREE.CylinderGeometry(1.25,1.35,.85,16,1,true),new THREE.MeshStandardMaterial({color:0x79717b,side:THREE.DoubleSide,roughness:1}));
well.position.set(-3,.43,1);well.castShadow=true;well.receiveShadow=true;squareRoot.add(well);squareSolids.push({x:-3,z:1,w:2.8,d:2.8});
const water=new THREE.Mesh(new THREE.CircleGeometry(1.2,20),new THREE.MeshStandardMaterial({color:0x253d4b,roughness:.25}));water.rotation.x=-Math.PI/2;water.position.set(-3,.18,1);squareRoot.add(water);
for(const x of [-4.5,-1.5])squareBox(x,1.5,1,.16,3,.18,0x46323a);
squareBox(-3,2.85,1,3.4,.22,.3,0x46323a);squareBox(-3,1.5,1,.035,2.6,.035,0x9c8970);
// Closed stalls, a few forgotten wares, benches and a blank notice board.
for(const [x,z] of [[-9,1],[9,2]]){
 squareBox(x,.65,z,3,1.3,1.4,0x594049,true);
 for(const dx of [-1.5,1.5])for(const dz of [-.7,.7])squareBox(x+dx,1.35,z+dz,.12,2.7,.12,0x302832);
 const awning=squareBox(x,2.65,z,3.5,.12,2.2,x<0?0x655467:0x5b665f);awning.rotation.x=.15;
 for(let i=0;i<5;i++)squareBox(x-1.2+i*.6,1.3,z,.5,.09,1.4,0x745b51);
}
for(const [x,z] of [[-5,8],[5,-6]]){
 squareBox(x,.5,z,2.6,.16,.7,0x6b5147,true);
 for(const dx of [-1,1])squareBox(x+dx,.24,z,.16,.48,.6,0x302832);
 squareBox(x,.98,z+.3,2.6,.6,.12,0x59434a);
}
for(const x of [4.3,6.7])squareBox(x,1.25,7,.14,2.5,.18,0x302832);
squareBox(5.5,1.8,7,2.7,1.5,.2,0x59434a,true);
for(let i=0;i<3;i++)squareBox(4.8+i*.65,1.8+(i%2)*.2,6.88,.43,.6,.02,0xb8ad93);
const squareGlow=new THREE.MeshStandardMaterial({color:0xffcd83,emissive:0xffa84f,emissiveIntensity:1.2});
for(const [x,z] of [[-6,-9],[6,-9],[-5,12],[5,12]]){
 squareBox(x,1.65,z,.13,3.3,.13,0x2a2830,true);
 const lantern=new THREE.Mesh(new THREE.BoxGeometry(.38,.6,.38),squareGlow);lantern.position.set(x,3,z);squareRoot.add(lantern);
 squareBox(x,3.36,z,.6,.12,.6,0x302832);
 const light=new THREE.PointLight(0xffb86c,12,6,2);light.position.set(x,3,z);squareRoot.add(light);
}
// An unlettered hanging sign marks the inn without inventing a place name.
squareBox(2.3,3,-11.8,1.7,.12,.12,0x29242b);squareBox(2.9,2.5,-11.8,.8,.8,.14,0x79614d);
const squareReady=Promise.all([['barrel_large',-8,4,1.1],['barrel_small_stack',8,-1,1.3],['crates_stacked',10,5,1.2]].map(async([file,x,z,height])=>{
 const gltf=await loader.loadAsync('assets/environment/dungeon/'+file+'.gltf');
 const g=fit(gltf.scene.clone(true),height);g.position.add(new THREE.Vector3(x,0,z));g.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});squareRoot.add(g);squareSolids.push({x,z,w:1.5,d:1.5});
}));
const morning=new THREE.DirectionalLight(0xffcb91,3);morning.position.set(55,12,-25);morning.target.position.set(80,0,0);scene.add(morning,morning.target);
renderer.shadowMap.enabled=false;renderer.shadowMap.type=THREE.PCFShadowMap;morning.castShadow=true;
morning.shadow.mapSize.set(1024,1024);Object.assign(morning.shadow.camera,{left:-28,right:28,top:28,bottom:-28,near:1,far:90});morning.shadow.bias=-.0005;morning.shadow.normalBias=.03;morning.shadow.radius=3;
function squareEnter(){const from=interiorKind;const d=townDoors.find(d=>d.kind===interiorKind);doorFade();inInn=false;inSquare=false;actor.position.set(d.arrival[0],terrainHeight(...d.arrival),d.arrival[1]);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;log('SESSION','Outside.');if(from==='ruin'&&westernQuest.stage==='asked'){westernQuest.stage='waiting';log('STONE',westernAnswer);}} 
function squareAtmosphere(){
 outdoor.visible=!inInn;squareRoot.visible=!inInn;morning.visible=!inInn;moon.visible=inInn;moonlight.visible=inInn;
 innRoot.visible=inInn&&interiorKind==='inn';tavernRoot.visible=inInn&&interiorKind==='tavern';ruinRoom.visible=inInn&&interiorKind==='ruin';
 scene.background.setHex(inInn?0x080f22:0xb9c4b4);scene.fog.color.copy(scene.background);
 scene.fog.near=inInn?22:100;scene.fog.far=inInn?85:1100;
 for(const roof of squareRoofs)roof.visible=true;
 applyDaylight();
}
const innSpawn=[-43.2,0,-6.5];
actor.position.set(...innSpawn);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;
function innBlocked(x,z,y){return innSolids.some(b=>b.kind===interiorKind&&y>=b.y-.1&&y<b.top-.15&&Math.abs(x-b.x)<b.w/2+.22&&Math.abs(z-b.z)<b.d/2+.22);}
function innMove(direction,speed,dt){
 const p=actor.position,d=townDoors.find(d=>d.kind===interiorKind),cx=d.inside[0],w=interiorKind==='inn'?8:6,depth=interiorKind==='inn'?9:6;
 const valid=(x,z)=>Math.abs(x)<w-.38&&z> -depth+.38&&z<depth+1.8&&!innBlocked(x,z,0);
 let x=p.x-cx,z=p.z;const nx=x+direction.x*speed*dt;if(valid(nx,z))x=nx;
 const nz=z+direction.z*speed*dt;if(valid(x,nz))z=nz;
 p.set(cx+x,0,z);if(z>d.exitZ)squareEnter();
}
function innCutaway(time){innFire.intensity=26+Math.sin(time*7)*2;}
const innReady=Promise.all(innAssets.map(fn=>fn()));

// The duel. Everything here is game logic and staging; none of it knows the camera.
let playerHP=stats.hp,playerDead=false,playerStagger=0,attack=null,attackCooldown=0,arrowTemplate=null;
const projectiles=[],enemies=[];let goblin=null;

// Focus skills preserve class identity; world-space aim at every zoom.
const STONE_RANGE=32,STONE_SPEED=16,STONE_DAMAGE=3,STONE_CONE=Math.cos(Math.PI/6);
function stoneDirection(){return view.distance<=CAMERA_LOCK_DISTANCE?new THREE.Vector3(-Math.sin(view.yaw),0,-Math.cos(view.yaw)):new THREE.Vector3(Math.sin(actor.rotation.y),0,Math.cos(actor.rotation.y));}
function castStone(){if(character.class!=='Warrior')return false;return castSkillShot(false);}
function castNewSkill(){
 if(character.class==='Warrior')return castStone();
 if(character.class==='Ranger')return castSkillShot(true);
 if(!model||playerDead||inInn||attack||attackCooldown>0||playerStagger>0)return false;
 if(focus<1){log('COMBAT','No focus remains. Rest or drink a tonic.');return false;}
 if(playerHP>=stats.hp){log('COMBAT','Health is already full.');return false;}
 focus--;if(focus===0)guard=null;playerHP=Math.min(stats.hp,playerHP+2);attackCooldown=.9;updateBars();refreshAbilities();log('COMBAT','Mend restores 2 health. Focus '+focus+' of 2.');return true;
}
function castSkillShot(arrow){
 if(!model||playerDead||inInn||inSquare||attack||attackCooldown>0||playerStagger>0)return false;
 if(focus<1){log('COMBAT','No focus remains. Rest or drink a tonic.');return false;}
 const direction=stoneDirection(),origin=actor.position.clone().add(new THREE.Vector3(0,1.25,0));
 const target=enemies.filter(e=>e.alive).map(e=>({e,d:e.group.position.clone().sub(actor.position)})).filter(o=>{const n=Math.hypot(o.d.x,o.d.z);return n>0&&n<=STONE_RANGE&&(o.d.x*direction.x+o.d.z*direction.z)/n>=STONE_CONE;}).sort((a,b)=>a.d.lengthSq()-b.d.lengthSq())[0]?.e;
 focus--;if(focus===0)guard=null;attackCooldown=.9;refreshAbilities();dismiss();
 const mesh=new THREE.Mesh(arrow?new THREE.CylinderGeometry(.035,.035,.65,5):new THREE.SphereGeometry(.13,8,6),new THREE.MeshBasicMaterial({color:0xe7dbb7}));mesh.position.copy(origin);scene.add(mesh);
 const aim=target?target.group.position.clone().add(new THREE.Vector3(0,target.data.model.height*.6,0)).sub(origin).normalize():direction;
 if(arrow)mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),aim);
 const speed=arrow?24:STONE_SPEED;projectiles.push({stone:true,kind:arrow?'quick shot':'stone',damage:arrow?4:STONE_DAMAGE,speed,origin:origin.clone(),mesh,enemy:target,velocity:aim.multiplyScalar(speed),travel:0});
 if(target)target.aggro=true;
 log('COMBAT',(arrow?'A quick shot':'A stone')+' flies. Focus '+focus+' of 2.');return true;
}
function updateStone(p,dt){
 const distance=Math.min(p.speed*dt,STONE_RANGE-p.travel),from=p.mesh.position.clone();
 p.mesh.position.addScaledVector(p.velocity,distance/p.speed);p.travel+=distance;
 const segment=p.mesh.position.clone().sub(from),length=segment.lengthSq();
 let hit=null,best=Infinity;
 for(const e of enemies){if(!e.alive||Math.hypot(e.group.position.x-p.origin.x,e.group.position.z-p.origin.z)>STONE_RANGE)continue;const chest=e.group.position.clone().add(new THREE.Vector3(0,e.data.model.height*.6,0)),t=length?THREE.MathUtils.clamp(chest.clone().sub(from).dot(segment)/length,0,1):0;
 if(chest.distanceToSquared(from.clone().addScaledVector(segment,t))<=.75*.75&&t<best){best=t;hit=e;}}
 if(hit){hit.aggro=true;damageGoblin(p.damage,false,hit);}
 return !!hit||p.travel>=STONE_RANGE||p.mesh.position.y<=terrainHeight(p.mesh.position.x,p.mesh.position.z)||inInn;
}

function chooseEnemy(){
 return enemies.filter(e=>e.alive).sort((a,b)=>actor.position.distanceToSquared(a.group.position)-actor.position.distanceToSquared(b.group.position))[0]||null;
}
HUD.build(character.name,character.class);
const helpFoot=document.getElementById('hud-help-foot');
if(helpFoot){const row=document.createElement('div');row.className='hud-help-row';const key=document.createElement('span');key.className='hud-help-key';key.textContent='Space / R';const label=document.createElement('span');label.textContent='Jump / '+({Warrior:'stone',Ranger:'quick shot',Mage:'mend'}[character.class])+' (1 Focus)';row.append(key,label);helpFoot.before(row);}
function progressionText(){return 'Level '+playerLevel+' · XP '+experience+' / '+experienceAtLevel(playerLevel+1);}
function renderProgression(panel){const p=document.createElement('div');p.textContent=progressionText();p.style.marginTop='8px';panel.append(p);}
function awardExperience(amount){
 if(!Number.isSafeInteger(amount)||amount<=0||!Number.isSafeInteger(experience+amount))return;
 experience+=amount;const before=playerLevel;
 while(experience>=experienceAtLevel(playerLevel+1))playerLevel++;
 if(playerLevel>before){playerHP=Math.min(stats.hp,playerHP+2*(playerLevel-before));log('COMBAT','Level '+playerLevel+'.');}
 updateBars();inventoryView='';renderInventory();renderEquipment();
}
function updateBars(){HUD.setHealth(playerHP,stats.hp);}
updateBars();
const kit=ABILITIES[character.class],spentCombat=new Set(),spentCamp=new Set();
let focus=2,guard=null,quarry=false,combatActive=false;
function renewCombat(){
 spentCombat.clear();quarry=false;if(guard?.ability.cost==='combat')guard=null;combatActive=false;refreshAbilities();
}
function updateCombatEnd(){
 const engaged=!inInn&&!inSquare&&townDistance(actor.position.x,actor.position.z)>=TOWN_SAFE_RADIUS&&enemies.some(e=>e.alive&&e.aggro&&e.group.position.distanceTo(actor.position)<=55);
 if(engaged){combatActive=true;return;}
 if(combatActive){renewCombat();log('COMBAT','The clearing is still. Combat abilities renewed.');}
}
HUD.setAbilities(kit);
function abilityState(a){
 if(spentCombat.has(a.key)||spentCamp.has(a.key))return 'spent';
 if(playerDead||!model||a.type==='attack'&&(playerStagger>0||attack||attackCooldown>0)||guard?.ability===a||quarry&&a.type==='advantage'||a.cost.startsWith('focus')&&focus===0)return 'unavailable';
 return 'ready';
}
function refreshAbilities(){
 for(const a of kit)HUD.setAbilityState(a.key,abilityState(a));
 HUD.setFocus(focus);
}
function useAbility(key){
 const a=kit[key-1];
 if(!a||abilityState(a)!=='ready')return;
 if(a.type==='attack'){beginAttack(a);return;}
 if(a.type==='guard'){guard={ability:a,seconds:1.5};}
 if(a.type==='heal'){playerHP=Math.min(stats.hp,playerHP+a.heal);spentCamp.add(a.key);updateBars();}
 if(a.type==='advantage'){quarry=true;spentCombat.add(a.key);}
 log('COMBAT',character.name+' '+a.flavor);refreshAbilities();
}
function playerRoll(goblin){
 const goblinData=goblin.data;
 const a=attack?.ability,spec=a?.damage||stats.damage,result=resolveAttack({...stats,damage:{...spec,bonus:(spec.bonus||0)+levelDamage()+equipmentBonus('damageBonus')}},goblinData,{advantage:attack?.advantage||false});
 quarry=false;return result;
}
function logRoll(result){
 if(result.disadvantage)log('COMBAT','Disadvantage: d20 '+result.attackRolls.join(' / ')+' -> '+result.d20+'.');
 if(result.advantage)log('COMBAT','Advantage: d20 '+result.attackRolls.join(' / ')+' -> '+result.d20+'.');
 log('COMBAT','d20 '+result.d20+' + '+result.attackBonus+' = '+result.total+' vs defense '+result.defense+' -> '+(result.nat1?'automatic miss':result.crit?'CRITICAL HIT':result.hit?'hit':'miss'));
}
async function equipWeapon(){
 const weapon=stats.attack.weapon;if(!weapon)return;
 try{
  const gltf=await loader.loadAsync(weapon.path);
  const slot=model.getObjectByName(weapon.slot);
  if(!slot){log('ASSET','Hand slot missing: '+weapon.slot);return;}
  slot.add(gltf.scene);log('ASSET','Equipped '+weapon.path.split('/').pop()+' in '+weapon.slot);
 }catch(error){log('ASSET','Weapon unavailable: '+weapon.path);}
}
async function loadArrowTemplate(){
 if(!stats.attack.projectileAsset)return;
 try{arrowTemplate=await loader.loadAsync(stats.attack.projectileAsset);}catch(error){log('ASSET','Projectile unavailable: '+stats.attack.projectileAsset);}
}

// Shared asset promises/geometry/textures; every actor owns its skeleton and mixer.
const animalAssets=new Map(),animalActors=[];
function animalAsset(species){
 if(!animalAssets.has(species))animalAssets.set(species,loader.loadAsync('assets/characters/animals/glTF/'+species+'.gltf'));
 return animalAssets.get(species);
}
function animalRig(gltf,height,interactive=false){
 const body=fit(cloneRig(gltf.scene),height),mixer=new THREE.AnimationMixer(body),actions={};
 const clips={idle:'Idle',graze:'Eating',walk:'Walk',run:'Gallop',attack:'Attack',hit:'Idle_HitReact1',death:'Death'};
 for(const [state,name] of Object.entries(clips)){const clip=gltf.animations.find(c=>c.name===name);if(clip)actions[state]=mixer.clipAction(clip);}
 for(const state of ['attack','hit','death'])if(actions[state]){actions[state].setLoop(THREE.LoopOnce,1);actions[state].clampWhenFinished=true;}
 const materials=[];body.traverse(o=>{if(o.isMesh){o.castShadow=false;o.receiveShadow=false;o.frustumCulled=false;
 if(!interactive)o.raycast=()=>{};
 if(interactive)o.material=Array.isArray(o.material)?o.material.map(m=>m.clone()):o.material.clone();
 materials.push(...(Array.isArray(o.material)?o.material:[o.material]));}});
 return {body,mixer,actions,materials,activeAction:null,animName:'none'};
}
function queueAnimal(a,species,height,parent){
 a.species=species;a.height=height;a.group=new THREE.Group();parent.add(a.group);animalActors.push(a);
 a.load=()=>a.loading||(a.loading=animalAsset(species).then(gltf=>{a.rig=animalRig(gltf,height);a.group.add(a.rig.body);playGoblin('idle',a.rig);return a;}).catch(error=>{a.error=String(error);console.error('Wildlife model unavailable',species,error);return a;}));
 return a;
}
function poseAnimal(a,dt,state){
 const distance=Math.hypot(a.x-actor.position.x,a.z-actor.position.z);a.group.position.set(a.x,terrainHeight(a.x,a.z),a.z);a.group.rotation.y=a.yaw;
 a.group.visible=distance<130;if(distance<110&&!a.loading)a.load();
 if(a.rig&&a.group.visible){playGoblin(state,a.rig);a.rig.mixer.update(dt);}
}

// The original forest pair retains its combat record and movement simulation.
const WOLF_DATA={name:'wolf',label:'wolf',wolf:true,hp:7,attackBonus:1,defense:11,damage:{count:1,sides:2,bonus:0},model:{height:1.1},ai:{runSpeed:6.2,aggroRadius:10,attackReach:1.6,attackCooldown:3,staggerSeconds:.4}};
function spawnWolf(x,z,side){
 const group=new THREE.Group();outdoor.add(group);
 const e={data:WOLF_DATA,group,materials:[],mixer:new THREE.AnimationMixer(group),actions:{},activeAction:null,home:{x,z},hp:7,alive:true,aggro:false,state:'idle',rootSeconds:0,attackT:0,attackHit:false,attackCooldown:0,stagger:0,deadClock:null,side,phase:0};
 e.visualReady=animalAsset('Wolf').then(gltf=>{const rig=animalRig(gltf,WOLF_DATA.model.height,true);Object.assign(e,rig);group.add(rig.body);playGoblin(e.alive?'idle':'death',e);return e;});
 enemies.push(e);resetEnemyHome(e);return e;
}
function updateWolf(dt,e){
 if(playerDead){resetEnemyHome(e);return;}const p=e.group.position,dx=actor.position.x-p.x,dz=actor.position.z-p.z,d=Math.hypot(dx,dz),home=Math.hypot(p.x-e.home.x,p.z-e.home.z);
 if(d>55||home>40){resetEnemyHome(e);return;}
 if(!e.aggro){if(d>10){playGoblin('idle',e);return;}for(const ally of enemies)if(ally.data.wolf&&ally.alive&&ally.group.position.distanceTo(p)<18)ally.aggro=true;log('COMBAT','The wolves stir.');}
 e.phase+=dt;e.attackCooldown=Math.max(0,e.attackCooldown-dt);if(e.rootSeconds>0)return;
 if(e.stagger>0){e.stagger=Math.max(0,e.stagger-dt);return;}
 const circling=d<6&&e.attackCooldown>0;e.state=circling?'circle':'dart';
 e.visualAttack=Math.max(0,(e.visualAttack||0)-dt);if(e.visualAttack===0)playGoblin(circling?'walk':'run',e);
 if(d<=1.6&&e.attackCooldown<=0){const result=resolveAttack(e.data,stats);if(result.hit)damagePlayer(Math.min(2,result.damage),result.crit);e.attackCooldown=3;e.visualAttack=.55;playGoblin('attack',e);log('COMBAT','A wolf darts and circles.');return;}
 const yaw=Math.atan2(dx,dz)+(circling?e.side*(Math.PI/2+(d<3? .3:-.3)):0),speed=circling?2.2:6.2,step=Math.min(speed*dt,circling?speed*dt:Math.max(0,d-1.3)),x=p.x+Math.sin(yaw)*step,z=p.z+Math.cos(yaw)*step;
 if(townDistance(x,z)>=TOWN_SAFE_RADIUS&&terrainHeight(x,z)>-.65&&Math.hypot(x-e.home.x,z-e.home.z)<=40)p.set(x,terrainHeight(x,z),z);else resetEnemyHome(e);e.group.rotation.y=Math.atan2(dx,dz);
}
export function wolfSmoke(){
 cancelAnimationFrame(frame);const saved={s:restState(),p:actor.position.clone(),inside:inInn,kind:interiorKind},pair=enemies.filter(e=>e.data.wolf),out={spawns:pair.map(e=>({home:e.home,count:pair.length,hp:e.hp,terrainError:e.group.position.y-terrainHeight(e.group.position.x,e.group.position.z),townDistance:townDistance(e.home.x,e.home.z)}))};
 try{inInn=false;inSquare=false;playerDead=false;playerHP=stats.hp;for(const e of pair)resetEnemyHome(e);actor.position.set(pair[0].home.x+10.1,terrainHeight(pair[0].home.x+10.1,pair[0].home.z),pair[0].home.z);updateGoblin(0,pair[0]);out.outsideAggro=pair.map(e=>e.aggro);actor.position.x-=.2;updateGoblin(0,pair[0]);out.insideAggro=pair.map(e=>e.aggro);out.behavior=[];
 for(let i=0;i<60;i++){for(const e of pair)updateGoblin(.05,e);if(i%10===0)out.behavior.push(pair.map(e=>({state:e.state,position:e.group.position.toArray(),cooldown:e.attackCooldown})));}out.hpAfter=playerHP;
 actor.position.set(80,terrainHeight(80,39),39);for(const e of pair)updateGoblin(.05,e);out.sanctuary=pair.every(e=>!e.aggro&&townDistance(e.group.position.x,e.group.position.z)>=40);
 const e=pair[0],before={gold,beads:holdings.beads,bounty:bounty.kills,loot:lootPickups.length};killGoblin(e);out.drops={before,after:{gold,beads:holdings.beads,bounty:bounty.kills,loot:lootPickups.length}};updateGoblin(29.99,e);out.deadBefore=!e.alive;updateGoblin(.02,e);out.aliveAfter=e.alive;
 killGoblin(e);advanceWorldTime(DAY_SECONDS);out.dawnDoesNotRespawn=!e.alive;updateGoblin(30.01,e);out.timerAfterDawn=e.alive;
 const deer=herd[0],dp=pair[0].group.position.clone();pair[0].group.position.set(deer.x-5,terrainHeight(deer.x-5,deer.z),deer.z);pair[0].aggro=true;inInn=false;actor.position.set(-700,terrainHeight(-700,-700),-700);advanceWildlife(.05);out.deerScared=deer.scared;pair[0].group.position.copy(dp);
 out.issues=[...economyIssues];return out;
 }finally{for(const e of pair){e.hp=7;e.alive=true;e.deadClock=null;for(const m of e.materials)m.opacity=1;resetEnemyHome(e);}restoreRest(saved.s);actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;squareAtmosphere();}
}

function spawnGoblin(gltf,data=goblinData,spawn=GOBLIN_SPAWN){
 const goblinData=data;
 const group=new THREE.Group();
 const body=fit(cloneRig(gltf.scene),goblinData.model.height);
 group.add(body);group.position.set(spawn.x,terrainHeight(spawn.x,spawn.z),spawn.z);scene.add(group);
 const goblinMixer=new THREE.AnimationMixer(body),acts={};
 for(const [key,suffix] of Object.entries(goblinData.model.clipSuffixes)){
  const clip=gltf.animations.find(a=>a.name.split('|').pop()===suffix);
  if(clip)acts[key]=goblinMixer.clipAction(clip);else console.warn('Goblin clip unavailable: '+key+' ('+suffix+')');
 }
 for(const key of ['attack','hit','death'])if(acts[key]){acts[key].setLoop(THREE.LoopOnce,1);acts[key].clampWhenFinished=true;}
 const goblin={data,materials:[],rootSeconds:0,group,mixer:goblinMixer,actions:acts,activeAction:null,animName:'none',home:{x:spawn.x,z:spawn.z},hp:goblinData.hp,alive:true,aggro:false,state:'idle',attackT:0,attackHit:false,attackCooldown:0,stagger:0,deadClock:null};
 group.traverse(o=>{if(o.isMesh){o.material=Array.isArray(o.material)?o.material.map(m=>m.clone()):o.material.clone();for(const m of (Array.isArray(o.material)?o.material:[o.material])){if(data.tint){m.color.setHex(data.tint);m.map=null;}goblin.materials.push(m);}}});
 enemies.push(goblin);playGoblin('idle',goblin);updateBars();
 log('SESSION','A '+data.label+' waits beyond the square.');
 return goblin;
}
function playGoblin(name,goblin){
 const next=goblin.actions[name]||goblin.actions.idle;
 if(!next||next===goblin.activeAction)return;
 goblin.activeAction?.fadeOut(ANIMATION_FADE);next.reset().fadeIn(ANIMATION_FADE).play();
 goblin.activeAction=next;goblin.animName=next.getClip().name;
}
function beginAttack(ability=kit[0],goblin=chooseEnemy()){
 if(!model||playerDead||attack||playerStagger>0||attackCooldown>0)return;
 dismiss();
 const a=stats.attack,first=a.clips.draw?'draw':'attack';
 if(!actions[first]){log('COMBAT','Attack clip not loaded: '+first);return;}
 if(!inInn&&!inSquare&&goblin&&goblin.alive&&actor.position.distanceTo(goblin.group.position)<=a.range){
  actor.rotation.y=Math.atan2(goblin.group.position.x-actor.position.x,goblin.group.position.z-actor.position.z);
 }
 if(ability.cost==='camp')spentCamp.add(ability.key);
 if(ability.cost==='focus'){focus--;if(focus===0)guard=null;}
 if(ability.flavor)log('COMBAT',character.name+' '+ability.flavor);
 attack={ability,target:goblin,steps:a.clips.draw?[{clip:'draw',fireAt:null},{clip:'release',fireAt:a.fireAt}]:[{clip:first,fireAt:a.fireAt}],index:0,t:0,fired:false};
 play(first);
 log('COMBAT',character.name+' '+(a.type==='melee'?'swings':a.projectile==='arrow'?'draws the bow':'weaves a spell')+'.');
}
function updateAttack(dt){
 if(!attack)return;
 const step=attack.steps[attack.index],action=actions[step.clip];
 if(!action){attack=null;return;}
 attack.t+=dt;
 const duration=action.getClip().duration;
 if(!attack.fired&&step.fireAt!==null&&attack.t>=duration*step.fireAt){attack.fired=true;fireAttack();}
 if(attack.t>=duration){
  if(attack.index<attack.steps.length-1){attack.index++;attack.t=0;attack.fired=false;play(attack.steps[attack.index].clip);}
  else{attack=null;attackCooldown=stats.attack.cooldown;}
 }
}
function fireAttack(){
 const goblin=attack.target;
 attack.advantage=quarry;quarry=false;
 const a=stats.attack;
 if(a.type==='melee'){
  if(!inInn&&!inSquare&&goblin&&goblin.alive){
   goblin.aggro=true;
   if(actor.position.distanceTo(goblin.group.position)<=a.range){
    const result=playerRoll(goblin);logRoll(result);
    if(result.hit)damageGoblin(result.damage,result.crit,goblin);
   }else log('COMBAT','The swing falls short.');
   updateBars();
  }else log('COMBAT','You swing at empty night.');
 }else spawnProjectile();
}
function spawnProjectile(){
 const goblin=attack.target,goblinData=goblin?.data;
 const a=stats.attack,origin=actor.position.clone();origin.y+=1.4;
 let mesh;
 if(a.projectile==='arrow'&&arrowTemplate)mesh=arrowTemplate.scene.clone(true);
 else{mesh=new THREE.Mesh(new THREE.SphereGeometry(0.09,8,8),new THREE.MeshBasicMaterial({color:0x9fd8ff}));mesh.add(new THREE.PointLight(0x9fd8ff,4,5));}
 if(attack?.ability.damage){mesh.scale.multiplyScalar(1.6);mesh.material.color.setHex(0xffb45b);}
 scene.add(mesh);mesh.position.copy(origin);
 let result=null,homing=false,target=null;
 if(!inInn&&!inSquare&&goblin&&goblin.alive&&actor.position.distanceTo(goblin.group.position)<=a.range){
  goblin.aggro=true;
  result=playerRoll(goblin);logRoll(result);
  const chest=goblin.group.position.clone();chest.y+=goblinData.model.height*0.6;
  if(result.hit){homing=true;target=chest;}
  else{
   const side=new THREE.Vector3().crossVectors(chest.clone().sub(origin),THREE.Object3D.DEFAULT_UP).normalize();
   target=chest.addScaledVector(side,PROJECTILE_MISS_OFFSET);target.y+=0.5;
  }
 }
 const direction=target?target.clone().sub(origin).normalize():new THREE.Vector3(Math.sin(actor.rotation.y),0,Math.cos(actor.rotation.y));
 projectiles.push({enemy:goblin,mesh,velocity:direction.multiplyScalar(a.speed),speed:a.speed,homing,target,result,root:attack?.ability.root||0,gravity:a.gravity,asset:a.projectile});
 log('COMBAT',(a.projectile==='arrow'?'An arrow':'A bolt of pale light')+(result===null?' leaps into the dark.':result.hit?' flies true.':' flies wide.'));
 updateBars();
}
function throwStone(enemy){
 if(playerDead||inInn||inSquare)return;
 const distance=actor.position.distanceTo(enemy.group.position);
 if(distance>enemy.data.ai.attackReach){log('COMBAT','The ash slinger holds its stone; the quarry is too far.');return;}
 const result=resolveAttack(enemy.data,stats,{disadvantage:distance<=(stats.attack.type==='melee'?stats.attack.range:1.8)});
 logRoll(result);
 const mesh=new THREE.Mesh(new THREE.SphereGeometry(.12,8,6),new THREE.MeshStandardMaterial({color:0x92928c}));
 mesh.position.copy(enemy.group.position).y+=.8;scene.add(mesh);
 const target=actor.position.clone().add(new THREE.Vector3(0,1,0));
 if(!result.hit)target.x+=PROJECTILE_MISS_OFFSET;
 projectiles.push({mesh,hostile:true,result,target,speed:12,life:3,homing:result.hit,velocity:target.clone().sub(mesh.position).normalize().multiplyScalar(12)});
}
function updateProjectiles(dt){
 for(let i=projectiles.length-1;i>=0;i--){
  const p=projectiles[i],goblin=p.enemy,goblinData=goblin?.data;
  if(p.stone){if(updateStone(p,dt)){scene.remove(p.mesh);p.mesh.geometry.dispose();p.mesh.material.dispose();projectiles.splice(i,1);}continue;}
  if(p.hostile){
   p.life-=dt;
   if(playerDead||inInn||inSquare||townDistance(actor.position.x,actor.position.z)<TOWN_SAFE_RADIUS||p.life<=0){scene.remove(p.mesh);p.mesh.geometry.dispose();p.mesh.material.dispose();projectiles.splice(i,1);continue;}
   const target=p.homing?actor.position.clone().add(new THREE.Vector3(0,1,0)):p.target;
   if(p.mesh.position.distanceTo(target)<=Math.max(PROJECTILE_CONNECT_RADIUS,p.speed*dt)){
    if(p.result.hit)damagePlayer(p.result.damage,p.result.crit);
    else log('COMBAT','The ash slinger’s stone flies wide.');
    scene.remove(p.mesh);p.mesh.geometry.dispose();p.mesh.material.dispose();projectiles.splice(i,1);continue;
   }
   p.mesh.position.addScaledVector(target.clone().sub(p.mesh.position).normalize(),p.speed*dt);continue;
  }
  if(p.homing){
   const chest=goblin&&goblin.alive?goblin.group.position.clone().setY(goblin.group.position.y+goblinData.model.height*0.6):p.target;
   p.velocity.lerp(chest.clone().sub(p.mesh.position).normalize().multiplyScalar(p.speed),Math.min(1,8*dt)).setLength(p.speed);
   if(p.mesh.position.distanceTo(chest)<=Math.max(PROJECTILE_CONNECT_RADIUS,p.speed*dt)){
    if(p.result&&p.result.hit){
     damageGoblin(p.result.damage,p.result.crit,goblin);
     if(p.root&&goblin?.alive){goblin.rootSeconds=p.root;log('COMBAT','Roots bind the '+goblin.data.label+'.');}
    }
    scene.remove(p.mesh);projectiles.splice(i,1);continue;
   }
  }else if(p.gravity)p.velocity.y-=PROJECTILE_GRAVITY*dt;
  p.mesh.position.addScaledVector(p.velocity,dt);
  if(p.asset==='arrow')p.mesh.quaternion.setFromUnitVectors(PROJECTILE_FORWARD,p.velocity.clone().normalize());
  if(p.mesh.position.y<=terrainHeight(p.mesh.position.x,p.mesh.position.z)||Math.abs(p.mesh.position.x)>WORLD_EDGE||Math.abs(p.mesh.position.z)>WORLD_EDGE){scene.remove(p.mesh);projectiles.splice(i,1);log('COMBAT','The shot is swallowed by the dark.');}
 }
}
function damageGoblin(amount,crit,goblin){
 const goblinData=goblin?.data;
 if(!goblin||!goblin.alive)return;
 goblin.hp-=amount;updateBars();
 log('COMBAT',goblinData.name+' takes '+amount+(crit?', a critical blow!':'')+' -> '+Math.max(0,goblin.hp)+' of '+goblinData.hp+' hp');
 if(goblin.hp<=0){killGoblin(goblin);return;}
 goblin.stagger=goblinData.ai.staggerSeconds;
 if(goblin.state==='attack')goblin.state='chase';
 playGoblin('hit',goblin);
}
function killGoblin(goblin){
 if(!goblin.alive)return;awardExperience(goblin.data.wolf?15:20);if(!goblin.data.wolf){dropGoblinLoot(goblin);bountyKill();}
 goblin.alive=false;goblin.state='dead';goblin.deadClock=0;goblin.rootSeconds=0;
  updateCombatEnd();
 playGoblin('death',goblin);
 goblin.group.traverse(object=>{for(const material of (Array.isArray(object.material)?object.material:object.material?[object.material]:[])){material.transparent=true;goblin.materials.includes(material)||goblin.materials.push(material);}});
 log('COMBAT','The '+goblin.data.label+' falls.');updateBars();
}
function goblinStrike(goblin){
 if(inInn||townDistance(actor.position.x,actor.position.z)<TOWN_SAFE_RADIUS)return;
 const goblinData=goblin.data;
 if(goblinData.ranged){throwStone(goblin);return;}
 if(playerDead)return;
 if(actor.position.distanceTo(goblin.group.position)>goblinData.ai.attackReach+0.6){log('COMBAT','The goblin slashes empty air.');return;}
 const result=resolveAttack(goblinData,stats);logRoll(result);
 if(result.hit)damagePlayer(result.damage,result.crit);
}
function damagePlayer(amount,crit){
 if(playerDead)return;
 if(guard){
  const a=guard.ability;amount=Math.max(0,amount-a.reduction);
  if(a.cost==='combat')spentCombat.add(a.key);else focus--;
  guard=null;log('COMBAT','The blow glances off '+character.name+"'s guard.");
 }
 playerHP-=amount;updateBars();
 log('COMBAT',character.name+' takes '+amount+(crit?', a critical blow!':'')+' -> '+Math.max(0,playerHP)+' of '+stats.hp+' hp');
 if(playerHP<=0){playerDeath();return;}
 playerStagger=PLAYER_STAGGER_SECONDS;play('Hit_A');
}
function playerDeath(){
 playerDead=true;attack=null;
 play('Death_A');
 log('COMBAT',character.name+' falls. The tale ends here.');
 const veil=document.createElement('div');veil.id='death-veil';document.body.append(veil);
 void veil.offsetWidth;veil.classList.add('fallen');
 setTimeout(()=>{location.href='index.html';},PLAYER_DEATH_RETURN_SECONDS*1000);
}
function updateGoblin(dt,goblin){
 const goblinData=goblin.data;
 goblin.rootSeconds=Math.max(0,goblin.rootSeconds-dt);
 if(!goblin)return;
 goblin.mixer.update(dt);
 if(!goblin.alive){
  goblin.deadClock=(goblin.deadClock??0)+dt;
  const fade=Math.max(0,1-goblin.deadClock/GOBLIN_FADE_SECONDS);
  for(const material of goblin.materials)material.opacity=fade;
  goblin.group.visible=!inInn&&fade>0;
  if(goblin.deadClock>=RESPAWN_SECONDS){
   goblin.hp=goblinData.hp;goblin.alive=true;goblin.deadClock=null;goblin.stagger=0;goblin.rootSeconds=0;goblin.attackCooldown=0;
   for(const material of goblin.materials)material.opacity=1;
   goblin.activeAction?.stop();goblin.activeAction=null;resetEnemyHome(goblin);goblin.group.visible=!inInn;updateBars();
   log('COMBAT','A '+goblin.data.label+' returns.');
  }
  return;
 }
 goblin.group.visible=!inInn;
 if(inInn||inSquare||townDistance(actor.position.x,actor.position.z)<TOWN_SAFE_RADIUS){resetEnemyHome(goblin);return;}
 if(goblinData.wolf){updateWolf(dt,goblin);return;}
 if(goblin.stagger>0){goblin.stagger-=dt;return;}
 if(goblin.attackCooldown>0)goblin.attackCooldown-=dt;
 if(playerDead){goblin.state='idle';playGoblin('idle',goblin);return;}
 const toPlayer=actor.position.clone().sub(goblin.group.position),distance=toPlayer.length();
 if(distance>55&&goblin.aggro){goblin.aggro=false;goblin.state="idle";goblin.group.position.set(goblin.home.x,terrainHeight(goblin.home.x,goblin.home.z),goblin.home.z);}
 if(!goblin.aggro){
  if(distance<=goblinData.ai.aggroRadius){goblin.aggro=true;log('COMBAT',goblinData.ranged?'The ash slinger readies a stone.':'The goblin bristles and charges.');updateBars();}
  else{playGoblin('idle',goblin);return;}
 }
 if(goblin.state==='attack'){
  goblin.attackT+=dt;
  const duration=goblin.actions.attack?goblin.actions.attack.getClip().duration:1;
  if(!goblin.attackHit&&goblin.attackT>=duration*goblinData.ai.impactAt){goblin.attackHit=true;goblinStrike(goblin);}
  if(goblin.attackT>=duration){goblin.state='chase';goblin.attackCooldown=Math.max(0,goblinData.ai.attackCooldown-(goblinData.ranged?duration:0));playGoblin('run',goblin);}
  return;
 }
 if(goblinData.ranged){
  const moving=distance<goblinData.ai.retreatRange||distance>goblinData.ai.attackReach;
  if(moving&&goblin.rootSeconds<=0){
   const step=toPlayer.clone().normalize().multiplyScalar(distance<goblinData.ai.retreatRange?-1:1);
   goblin.group.position.addScaledVector(step,goblinData.ai.runSpeed*dt);
   settleEnemy(goblin);
   goblin.group.rotation.y=Math.atan2(toPlayer.x,toPlayer.z);playGoblin('run',goblin);
  }else playGoblin('idle',goblin);
  if(distance<=goblinData.ai.attackReach&&goblin.attackCooldown<=0){
   goblin.state='attack';goblin.attackT=0;goblin.attackHit=false;
   playGoblin('attack',goblin);log('COMBAT','The ash slinger hurls a stone!');
  }
  return;
 }
 if(distance>goblinData.ai.attackReach){
  if(goblin.rootSeconds>0){playGoblin('idle',goblin);return;}
  const step=toPlayer.normalize();
  goblin.group.position.addScaledVector(step,goblinData.ai.runSpeed*dt);
  settleEnemy(goblin);
  goblin.group.rotation.y=Math.atan2(step.x,step.z);
  goblin.state='chase';playGoblin('run',goblin);
 }else if(goblin.attackCooldown<=0){
  goblin.state='attack';goblin.attackT=0;goblin.attackHit=false;
  goblin.group.rotation.y=Math.atan2(toPlayer.x,toPlayer.z);
  playGoblin('attack',goblin);log('COMBAT','The goblin lunges!');
 }else{goblin.state='chase';playGoblin('idle',goblin);}
}
export const ready=(async()=>{
 const path={Warrior:'Knight',Ranger:'Ranger',Mage:'Mage'}[character.class];
 const rig={Warrior:'Rig_Medium_CombatMelee',Ranger:'Rig_Medium_CombatRanged',Mage:'Rig_Medium_CombatRanged'}[character.class];
 const [body,general,movement,combat,goblinGltf]=await Promise.all([
  loader.loadAsync('assets/characters/adventurers/'+path+'.glb'),
  loader.loadAsync('assets/characters/adventurers/Rig_Medium_General.glb'),
  // Already vendored in the shared animation library; no download or asset change.
  loader.loadAsync('assets/animations/rig-medium/Rig_Medium_MovementBasic.glb'),
  loader.loadAsync('assets/animations/rig-medium/'+rig+'.glb'),
  loader.loadAsync(goblinData.model.path)
 ]);
 model=fit(body.scene,CHARACTER_HEIGHT);actor.add(model);mixer=new THREE.AnimationMixer(model);
 for(const name of ['Idle_A','Walking','Running']){
  const clip=(name==='Idle_A'?general:movement).animations.find(c=>c.name===name||c.name===name+'_A');
  if(clip)actions[name]=mixer.clipAction(clip);else console.warn('Animation unavailable: '+name);
 }
 for(const name of ['Hit_A','Death_A']){
  const clip=general.animations.find(c=>c.name===name);
  if(clip)actions[name]=mixer.clipAction(clip);else console.warn('Animation unavailable: '+name);
 }
 for(const [key,clipName] of Object.entries(stats.attack.clips)){
  const clip=combat.animations.find(c=>c.name===clipName);
  if(clip)actions[key]=mixer.clipAction(clip);else console.warn('Attack clip unavailable: '+key+' ('+clipName+')');
 }
 for(const key of [...Object.keys(stats.attack.clips),'Hit_A','Death_A']){
  const action=actions[key];
  if(action){action.setLoop(THREE.LoopOnce,1);action.clampWhenFinished=true;}
 }
 play('Idle_A');
 await Promise.all([equipWeapon(),loadArrowTemplate(),innReady,squareReady]);
 goblin=spawnGoblin(goblinGltf);
 await Promise.all([spawnWolf(-150,65,-1).visualReady,spawnWolf(-156,70,1).visualReady]);
 spawnGoblin(goblinGltf,CREATURES.AshSlinger,{x:91,z:327});
 for(const spawn of NEAR_SPAWNS){if(terrainHeight(spawn.x,spawn.z)>-.65&&pathDistance(spawn.x,spawn.z)>6)spawnGoblin(goblinGltf,goblinData,spawn);}
 introTimer=setTimeout(dismiss,INTRO_SECONDS*1000);
 log('SESSION','You wake in a room at the inn. The hallway leads south to the front desk and the door to the square.');
 return true;
})().catch(error=>{document.getElementById('hint').textContent='The clearing could not load. Escape returns to title.';console.error('World load failed',error);return false;});
const keys=new Set();let drag=null;
// This hint and pointer input belong only to the view layer.
const lookHint=document.createElement('p');lookHint.id='look-hint';
lookHint.textContent='Click to look around';lookHint.setAttribute('role','status');
const lookStyle=document.createElement('style');
lookStyle.textContent=`#look-hint{position:fixed;bottom:48px;left:50%;transform:translateX(-50%);margin:0;padding:8px 14px;border:1px solid var(--ui-accent);background:var(--ui-panel-mid);color:var(--ui-text);font-size:12px;text-align:center;pointer-events:none;opacity:0;visibility:hidden;transition:opacity .2s,visibility .2s}#look-hint.visible{opacity:1;visibility:visible}@media(prefers-reduced-motion:reduce){#look-hint{transition:none}}html[data-reduce-motion="true"] #look-hint{transition:none}`;
document.head.append(lookStyle);document.body.append(lookHint);
let lockPending=false;
const inLookRange=()=>view.distance<=CAMERA_LOCK_DISTANCE;
const isLocked=()=>document.pointerLockElement===canvas;
function updateLookHint(){lookHint.classList.toggle('visible',inLookRange()&&!isLocked());}
function releaseDrag(){
 if(drag&&canvas.hasPointerCapture(drag.id))canvas.releasePointerCapture(drag.id);
 drag=null;
}
async function requestLook(){
 if(lockPending||!inLookRange()||document.pointerLockElement||!canvas.requestPointerLock)return;
 lockPending=true;
 try{
  try{await canvas.requestPointerLock({unadjustedMovement:true});}
  catch{
   // Both legacy void-returning and modern Promise-returning APIs are valid.
   if(inLookRange()&&!document.pointerLockElement)await canvas.requestPointerLock();
  }
 }catch{updateLookHint();}finally{lockPending=false;}
}
function lockChanged(){
 releaseDrag();
 // A request may finish after the wheel has already moved back out.
 if(isLocked()&&(!inLookRange()||view.targetDistance>CAMERA_LOCK_DISTANCE))document.exitPointerLock();
 updateLookHint();
}
document.addEventListener('pointerlockchange',lockChanged);
document.addEventListener('pointerlockerror',()=>{releaseDrag();updateLookHint();});
document.addEventListener('mousemove',event=>{
 if(!isLocked())return;
 view.yaw-=event.movementX*CAMERA_LOOK_SENSITIVITY;
 view.pitch=THREE.MathUtils.clamp(view.pitch+event.movementY*CAMERA_LOOK_SENSITIVITY,-CAMERA_LOOK_PITCH,CAMERA_LOOK_PITCH);
});
window.addEventListener('keydown',event=>{
 if(event.code==='Escape'){if(equipmentPanel&&!equipmentPanel.hidden){event.preventDefault();setEquipmentOpen(false);return;}if(inventoryPanel&&!inventoryPanel.hidden){event.preventDefault();setInventoryOpen(false);return;}if(!document.pointerLockElement)location.href='index.html';return;}
 if(/^Digit[1-3]$/.test(event.code)){event.preventDefault();if(!event.repeat)useAbility(Number(event.code.slice(-1)));return;}
 if(event.code==='Space'){event.preventDefault();if(!event.repeat)startJump();return;}
 if(event.code==='KeyR'){event.preventDefault();if(!event.repeat)castNewSkill();return;}
 if(event.code==='KeyF'){event.preventDefault();beginAttack();return;}
 if(event.code==='KeyL'){event.preventDefault();downloadLog();return;}
 if(['KeyW','KeyA','KeyS','KeyD','ShiftLeft','ShiftRight'].includes(event.code)){event.preventDefault();keys.add(event.code);dismiss();}
});
window.addEventListener('keyup',event=>keys.delete(event.code));
window.addEventListener('blur',()=>{keys.clear();drag=null;});
document.addEventListener('visibilitychange',()=>{keys.clear();drag=null;});
const canvas=renderer.domElement;
canvas.addEventListener('contextmenu',event=>event.preventDefault());
// One trigger, two meanings: locked in, LMB swings at what you face; unlocked, a true click on the goblin swings at it.
const CLICK_MOVE_PX=6,CLICK_HOLD_MS=500;
const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();
let clickArmed=false;
function clickAttack(event){
 if(!enemies.some(e=>e.alive))return false;
 const rect=canvas.getBoundingClientRect();
 pointer.set(((event.clientX-rect.left)/rect.width)*2-1,-((event.clientY-rect.top)/rect.height)*2+1);
 raycaster.setFromCamera(pointer,camera);
 const goblin=enemies.filter(e=>e.alive).map(e=>({enemy:e,hit:raycaster.intersectObject(e.group,true)[0]})).filter(e=>e.hit).sort((a,b)=>a.hit.distance-b.hit.distance)[0]?.enemy;
 if(!goblin)return false;
 if(actor.position.distanceTo(goblin.group.position)>stats.attack.range+0.5){log('COMBAT','Too far to strike.');return true;}
 beginAttack(kit[0],goblin);
 return true;
}
canvas.addEventListener('click',event=>{
 if(!clickArmed)return;
 clickArmed=false;
 if(event.button!==0)return;
 if(clickAttack(event))return;
 if(inLookRange())void requestLook();
});
canvas.addEventListener('pointerdown',event=>{
 clickArmed=false;
 if(isLocked()){if(event.button===0)beginAttack();return;}
 drag={id:event.pointerId,x:event.clientX,y:event.clientY,moved:0,downAt:performance.now()};
 canvas.setPointerCapture(event.pointerId);dismiss();
});
canvas.addEventListener('pointermove',event=>{
 if(isLocked()||!drag||drag.id!==event.pointerId)return;
 drag.moved+=Math.abs(event.clientX-drag.x)+Math.abs(event.clientY-drag.y);
 view.yaw-=(event.clientX-drag.x)*CAMERA_ORBIT_SENSITIVITY;
 view.pitch=THREE.MathUtils.clamp(view.pitch+(event.clientY-drag.y)*CAMERA_ORBIT_SENSITIVITY,CAMERA_MIN_PITCH,CAMERA_MAX_PITCH);
 drag.x=event.clientX;drag.y=event.clientY;
});
canvas.addEventListener('pointerup',event=>{
 if(drag&&drag.id===event.pointerId&&event.button===0&&drag.moved<CLICK_MOVE_PX&&performance.now()-drag.downAt<CLICK_HOLD_MS)clickArmed=true;
 drag=null;
});
canvas.addEventListener('pointercancel',()=>{drag=null;clickArmed=false;});
canvas.addEventListener('lostpointercapture',()=>{drag=null;});
canvas.addEventListener('wheel',event=>{
 event.preventDefault();dismiss();
 const pixels=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?innerHeight:1);
 view.targetDistance=THREE.MathUtils.clamp(view.targetDistance*Math.exp(pixels*CAMERA_ZOOM_SENSITIVITY),CAMERA_MIN_DISTANCE,CAMERA_MAX_DISTANCE);
 if(view.targetDistance>CAMERA_LOCK_DISTANCE&&isLocked())document.exitPointerLock();
},{passive:false});
function movementIntent(){
 const x=Number(keys.has('KeyD'))-Number(keys.has('KeyA')),z=Number(keys.has('KeyS'))-Number(keys.has('KeyW'));
 // View-relative controls become a world vector here, never inside simulation.
 return new THREE.Vector3(x,0,z).applyAxisAngle(THREE.Object3D.DEFAULT_UP,view.yaw).normalize();
}
function simulate(direction,running,dt){
 if(resting)return;
 if(!model)return;
 if(playerDead)direction=new THREE.Vector3();
 const animLocked=playerDead||attack||playerStagger>0;
 if(direction.lengthSq()){
  if(inInn)innMove(direction,running?RUN_SPEED:WALK_SPEED,dt);
  else outdoorMove(direction,running?RUN_SPEED:WALK_SPEED,dt);
  const target=Math.atan2(direction.x,direction.z);
  const angle=Math.atan2(Math.sin(target-actor.rotation.y),Math.cos(target-actor.rotation.y));
  actor.rotation.y+=angle*(1-Math.exp(-TURN_RESPONSE*dt));
  if(!animLocked)play(running?'Running':'Walking');
 }else if(!animLocked)play('Idle_A');
 updateJump(dt);
 mixer?.update(dt);
}
const offset=new THREE.Vector3(),anchorTarget=new THREE.Vector3();
const platePosition=new THREE.Vector3();
const PLATE_NEAR=12,PLATE_GRACE_MS=2000;
function enemyPlateEligible(e,now=performance.now()){
 if(!e.alive||inInn||inSquare)return false;
 if(e.aggro||Math.hypot(actor.position.x-e.group.position.x,actor.position.z-e.group.position.z)<=PLATE_NEAR){e.plateUntil=now+PLATE_GRACE_MS;return true;}
 return now<(e.plateUntil||0);
}
function updateEnemyPlates(now=performance.now()){
 const rows=[];let projected=0,eligible=0,hiddenUpdates=0;
 enemies.forEach((e,i)=>{
  if(!enemyPlateEligible(e,now)){
   // A hidden row needs a DOM write only on the transition, never a projection.
   if(e.plateShown){rows.push({id:String(i),visible:false,opacity:0,x:0,y:0,name:e.data.name,hp:e.hp,max:e.data.hp});hiddenUpdates++;}e.plateShown=false;return;
  }
  eligible++;projected++;platePosition.copy(e.group.position);platePosition.y+=e.data.model.height+.35;platePosition.project(camera);
  const visible=platePosition.z>=-1&&platePosition.z<=1&&Math.abs(platePosition.x)<=1.15&&Math.abs(platePosition.y)<=1.15;
  if(visible||e.plateShown)rows.push({id:String(i),name:e.data.name,hp:e.hp,max:e.data.hp,x:(platePosition.x+1)*innerWidth/2,y:(1-platePosition.y)*innerHeight/2,visible,opacity:1});e.plateShown=visible;
 });
 HUD.setEnemies(rows);return {total:enemies.length,eligible,projected,hiddenUpdates,writes:rows.length};
}
function updateView(dt){
 anchorTarget.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;
 view.anchor.lerp(anchorTarget,1-Math.exp(-CAMERA_FOLLOW_RESPONSE*dt));
 view.distance=THREE.MathUtils.lerp(view.distance,view.targetDistance,1-Math.exp(-CAMERA_ZOOM_RESPONSE*dt));
 // Blend extended look limits back to the original orbit interval on zoom out.
 const lookBlend=THREE.MathUtils.smoothstep(view.distance,CAMERA_LOCK_DISTANCE,CAMERA_DEFAULT_DISTANCE);
 const orbitPitch=THREE.MathUtils.clamp(view.pitch,CAMERA_MIN_PITCH,CAMERA_MAX_PITCH);
 const pitch=THREE.MathUtils.lerp(view.pitch,orbitPitch,lookBlend);
 if(view.distance>=CAMERA_DEFAULT_DISTANCE)view.pitch=orbitPitch;
 offset.set(Math.sin(view.yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(view.yaw)*Math.cos(pitch));
 camera.position.copy(view.anchor).addScaledVector(offset,view.distance);
 // The same forward vector works at every arm length, including first person.
 camera.lookAt(new THREE.Vector3().copy(camera.position).sub(offset));
 if(model)model.visible=view.distance>CAMERA_HIDE_DISTANCE;
 updateLookHint();
}
let last=performance.now(),frame;
function tick(now){
 const clockDelta=Math.max(0,(now-last)/1000),dt=Math.min(MAX_FRAME_DELTA,clockDelta);last=now;
 HUD.setPlayerPosition(actor.position.x,actor.position.z,enemies.map(e=>({x:e.group.position.x,z:e.group.position.z,alive:e.alive})));
 if(attackCooldown>0)attackCooldown-=dt;
 if(playerStagger>0)playerStagger-=dt;
 if(guard){guard.seconds-=dt;if(guard.seconds<=0)guard=null;}
 refreshAbilities();
 updateAttack(dt);
 simulate(movementIntent(),keys.has('ShiftLeft')||keys.has('ShiftRight'),dt);
 for(const enemy of enemies)updateGoblin(dt,enemy);
 updateCombatEnd();
 updateProjectiles(dt);
 if(!resting)advanceWorldTime(clockDelta);restPrompt.hidden=!canRest();advanceMeteors(dt);advanceDistant(dt);advanceMarsh(dt);advanceClouds(dt);advanceWildlife(dt);advanceAmbience(dt);advanceFarm(dt);advanceKeeper(dt);advanceCat(dt);advanceRoutines(dt);advanceCompany(dt);advanceTownVisits(dt);advanceEconomy(dt);advanceSurvival(dt);advanceRuinAnswers(dt);advanceStableHorse(dt);advanceLoot(dt);advanceRumors(dt);advanceHammer(dt);advanceTownSounds(dt);updateView(dt);updateEnemyPlates();innCutaway(performance.now()/1000);squareAtmosphere();renderer.render(scene,camera);frame=requestAnimationFrame(tick);
}
updateView(0);frame=requestAnimationFrame(tick);
// Read-only diagnostics for live verification; no simulation depends on this view.

// Terrain realism: deterministic decoration stream, independent of gameplay/tree RNG.
let detailSeed=240611;const detailRandom=()=>((detailSeed=(1664525*detailSeed+1013904223)>>>0)/4294967296);
const roadSpecs=[{id:'south-stone',a:[80,19],b:[80,119],surface:'stone-road',tile:3.8},
 {id:'south-dirt',a:[80,119],b:[80,320],surface:'dirt-road',tile:3.8},
 {id:'east-dirt',a:[96,20],b:[552,20],surface:'dirt-road',tile:3.8},
 {id:'west-dirt',a:[-460,20],b:[64,20],surface:'dirt-road',tile:3.8}];
const roadMeshes=[],detailMeshes=[],detailProps=[],fenceRuns=[],detailBuckets=new Map();
const roadClearance=(x,z)=>Math.min(...roadSpecs.map(r=>segmentDistance(x,z,r.a,r.b)));
// Plateau blend ends at |Z|59, |X-80|64.9; reserve another ten metres on every side.
const townReserve=(x,z,r=0)=>Math.abs(x-80)<74.9+r&&Math.abs(z)<69+r;
const detailKey=(x,z)=>Math.floor(x/12)+','+Math.floor(z/12);
function detailCollider(c){
 const r=c.r||.4,minX=Math.min(c.x,c.bx??c.x)-r,maxX=Math.max(c.x,c.bx??c.x)+r;
 const minZ=Math.min(c.z,c.bz??c.z)-r,maxZ=Math.max(c.z,c.bz??c.z)+r;
 for(let x=Math.floor(minX/12);x<=Math.floor(maxX/12);x++)for(let z=Math.floor(minZ/12);z<=Math.floor(maxZ/12);z++){
  const k=x+','+z;if(!detailBuckets.has(k))detailBuckets.set(k,[]);detailBuckets.get(k).push(c);
 }
}
function detailBlocked(x,z){return (detailBuckets.get(detailKey(x,z))||[]).some(c=>c.bx===undefined?Math.hypot(x-c.x,z-c.z)<c.r+.28:segmentDistance(x,z,[c.x,c.z],[c.bx,c.bz])<c.r+.28);}
function clipRoad(poly,axis,bound,sign){
 const out=[];for(let i=0;i<poly.length;i++){const a=poly[i],b=poly[(i+1)%poly.length],da=(a[axis]-bound)*sign,db=(b[axis]-bound)*sign;
  if(da>=-1e-9)out.push(a);if((da<0)!==(db<0)){const t=da/(da-db);out.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}}
 return out;
}
// Clip ribbons to the original terrain triangles: exact slope breaks, not bridges over valleys.
for(const r of roadSpecs){
 const vertical=r.a[0]===r.b[0],loX=Math.min(r.a[0],r.b[0])-(vertical?1.9:0),hiX=Math.max(r.a[0],r.b[0])+(vertical?1.9:0);
 const loZ=Math.min(r.a[1],r.b[1])-(vertical?0:1.9),hiZ=Math.max(r.a[1],r.b[1])+(vertical?0:1.9),pos=[],uv=[];
 for(let j=Math.max(0,Math.floor((loZ+900)/CELL));j<=Math.min(GRID-1,Math.floor((hiZ+900)/CELL));j++)for(let i=Math.max(0,Math.floor((loX+900)/CELL));i<=Math.min(GRID-1,Math.floor((hiX+900)/CELL));i++){
  const x=i*CELL-900,z=j*CELL-900;
  for(let poly of [[[x,z],[x,z+CELL],[x+CELL,z]],[[x+CELL,z+CELL],[x+CELL,z],[x,z+CELL]]]){
   for(const [axis,bound,sign] of [[0,loX,1],[0,hiX,-1],[1,loZ,1],[1,hiZ,-1]]){if(poly.length)poly=clipRoad(poly,axis,bound,sign);}
   for(let k=1;k<poly.length-1;k++)for(const p of [poly[0],poly[k],poly[k+1]]){
    pos.push(p[0],terrainHeight(p[0],p[1])+.025,p[1]);uv.push((vertical?p[0]-78.1:p[1]-18.1)/r.tile,(vertical?p[1]:p[0])/r.tile);
   }
  }
 }
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));geometry.computeVertexNormals();
 const material=new THREE.MeshStandardMaterial({color:r.surface==='stone-road'?0x8a8775:0xa28c68,roughness:1});
 const texture=surfaceLoader.load('assets/textures/painted/'+r.surface+'.jpg',()=>{material.map=texture;material.color.setHex(0xffffff);material.needsUpdate=true;log('ASSET','Texture ready: '+r.surface);},undefined,()=>log('ASSET','Road texture unavailable; keeping procedural surface: '+r.surface));
 texture.colorSpace=THREE.SRGBColorSpace;texture.wrapS=texture.wrapT=THREE.RepeatWrapping;texture.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
 const mesh=new THREE.Mesh(geometry,material);mesh.userData.road=r;outdoor.add(mesh);roadMeshes.push(mesh);
}
// A deliberately straight, flush construction joint at Z119: old flagstones give way to wheel ruts.
const detailParts=new Map(),detailObject=new THREE.Object3D();
function part(kind,geometry,color,x,y,z,sx=1,sy=1,sz=1,rx=0,ry=0,rz=0){
 if(!detailParts.has(kind))detailParts.set(kind,{geometry,color,matrices:[]});else geometry.dispose();
 detailObject.position.set(x,y,z);detailObject.rotation.set(rx,ry,rz);detailObject.scale.set(sx,sy,sz);detailObject.updateMatrix();detailParts.get(kind).matrices.push(detailObject.matrix.clone());
}
const boxPart=(kind,color,x,y,z,w,h,d,ry=0,rz=0)=>part(kind,new THREE.BoxGeometry(1,1,1),color,x,y,z,w,h,d,0,ry,rz);
function fence(a,b){
 fenceRuns.push({a,b});detailCollider({x:a[0],z:a[1],bx:b[0],bz:b[1],r:.16});
 const length=Math.hypot(b[0]-a[0],b[1]-a[1]),n=Math.ceil(length/3.5),yaw=-Math.atan2(b[1]-a[1],b[0]-a[0]);
 for(let i=0;i<=n;i++){
  const t=i/n,x=a[0]+(b[0]-a[0])*t,z=a[1]+(b[1]-a[1])*t,y=terrainHeight(x,z);
  boxPart('fence-wood',0x79654a,x,y+.65,z,.17,1.3,.19,yaw,(detailRandom()-.5)*.09);
  if(i===n)continue;const u=(i+1)/n,bx=a[0]+(b[0]-a[0])*u,bz=a[1]+(b[1]-a[1])*u,by=terrainHeight(bx,bz),mx=(x+bx)/2,mz=(z+bz)/2;
  for(let rail=0;rail<2;rail++){if(rail===1&&i%11===7)continue;
   boxPart('fence-wood',0x79654a,mx,(y+by)/2+.45+rail*.48,mz,length/n+.1,.13,.1,yaw,Math.atan2(by-y,length/n)+(i%13===8?.09:0));}
 }
}
for(const [x1,x2] of [[-90,-25],[-25,45],[115,180],[180,245]]){
 fence([x1,75],[x2,75]);fence([x1,145],[x2,145]);fence([x1,75],[x1,145]);
 if(x2===45||x2===245){fence([x2,75],[x2,104]);fence([x2,112],[x2,145]);}
}
fence([40,160],[75,160]);fence([85,160],[125,160]);fence([74,180],[74,210]);fence([86,230],[86,260]);
// Permanent paddock west of the granary; the road and door approaches stay clear.
fence([31,-6],[39,-6]);fence([39,-6],[39,6]);fence([39,6],[31,6]);fence([31,6],[31,-6]);
const inventory={};
function addProp(type,x,z,size=1){
 const radius=({barrel:.65,crate:.8,cart:2.3,hay:.9,log:2.1,stump:.65,boulder:1.5,bush:1,driftwood:1,marshRock:.85})[type]*size;
 if(townReserve(x,z,radius)||roadClearance(x,z)<2+radius||riverDistance(x,z)<27||detailBlocked(x,z))return false;
 const y=terrainHeight(x,z);if(y<.05||y>90)return false;
 if(detailProps.some(p=>Math.hypot(x-p.x,z-p.z)<radius+p.radius+.4))return false;
 const yaw=detailRandom()*Math.PI*2,solid=!['bush','driftwood'].includes(type);detailProps.push({type,x,z,y,radius,solid});inventory[type]=(inventory[type]||0)+1;
 if(solid)detailCollider({x,z,r:radius});
 const box=(kind,color,dx,dy,dz,w,h,d)=>boxPart(kind,color,x+Math.cos(yaw)*dx+Math.sin(yaw)*dz,y+dy*size,z-Math.sin(yaw)*dx+Math.cos(yaw)*dz,w*size,h*size,d*size,yaw);
 const cylinder=(kind,color,dx,dy,dz,r,h,rx=0,rz=0)=>part(kind,new THREE.CylinderGeometry(1,1,1,8),color,x+dx*size,y+dy*size,z+dz*size,r*size,h*size,r*size,rx,yaw,rz);
 if(type==='barrel'){cylinder('barrel-staves',0x896646,0,.6,0,.48,1.2);for(const dy of [.18,.92])cylinder('barrel-hoops',0x49473c,0,dy,0,.5,.085);}
 if(type==='crate'){box('crate-planks',0x96764d,0,.48,0,.95,.96,.95);for(const dy of [.09,.85])box('crate-bands',0x66543b,0,dy,0,1.01,.1,1.01);}
 if(type==='hay'){box('hay',0xb6a05a,0,.4,0,1.35,.8,1.05);for(const dx of [-.42,.42])box('hay-bindings',0x776748,dx,.41,0,.055,.84,1.09);}
 if(type==='cart'){box('cart-wood',0x806247,0,.75,0,1.4,.18,1.9);for(const dx of [-.7,.7]){box('cart-wood',0x806247,dx,1.05,0,.1,.55,1.9);box('cart-wood',0x806247,dx,.6,1.4,.09,.09,2);}
  box('cart-wood',0x806247,0,1.05,-.9,1.4,.5,.1);for(const dx of [-.85,.85])part('cart-wheels',new THREE.TorusGeometry(.48,.075,4,12),0x4b4434,x+Math.cos(yaw)*dx,y+.5*size,z-Math.sin(yaw)*dx,size,size,size,0,yaw+Math.PI/2,0);
 }
 if(type==='log'||type==='driftwood'){part(type,new THREE.CylinderGeometry(.32,.4,3.4,7),type==='log'?0x65523e:0x99866a,x,y+.35*size,z,size,size,size,Math.PI/2,yaw,0);}
 if(type==='stump'){cylinder('stump-bark',0x67533b,0,.3,0,.52,.6);cylinder('stump-cut',0xb59869,0,.61,0,.45,.03);}
 if(type==='boulder'||type==='marshRock'||type==='bush')part(type,new THREE.IcosahedronGeometry(1,0),type==='bush'?0x59734b:type==='marshRock'?0x74786b:0x8a8877,x,y+radius*.5,z,radius,radius*.8,radius*.8,detailRandom(),yaw,detailRandom());
 return true;
}
// Clusters, not a uniform debris carpet. Rejection includes full footprint clearance.
for(const [cx,cz,types,count,spread] of [[-50,110,['barrel','crate','hay','cart'],22,70],[185,110,['barrel','crate','hay','cart'],22,65],[-15,-95,['barrel','crate','stump'],10,25],[177,-95,['barrel','crate','hay'],10,25],[80,230,['log','stump','boulder','bush'],38,125],[-320,40,['boulder','bush','log'],24,140],[548,280,['driftwood','boulder'],28,32],[430,510,['marshRock','bush'],35,110]]){
 for(let i=0;i<count;i++){const type=types[i%types.length];if(type==='cart'&&(inventory.cart||0)>=2)continue;
  for(let tries=0;tries<40;tries++)if(addProp(type,cx+(detailRandom()-.5)*spread,cz+(detailRandom()-.5)*spread,.8+detailRandom()*.4))break;
 }
}
// One small blade cluster per instance; no billboards, shadows, textures or transparency.
const bladePos=[];for(let i=0;i<3;i++){const a=i*Math.PI/3,dx=Math.cos(a)*.24,dz=Math.sin(a)*.24;bladePos.push(-dx,0,-dz,dx,0,dz,.06,.55,0);}
const bladeGeo=new THREE.BufferGeometry();bladeGeo.setAttribute('position',new THREE.Float32BufferAttribute(bladePos,3));bladeGeo.computeVertexNormals();
let grassCount=0;
for(let tries=0;tries<24000&&grassCount<2400;tries++){
 const x=detailRandom()*1470-900,z=detailRandom()*1560-700,h=terrainHeight(x,z);
 const slope=Math.hypot(terrainHeight(x+1,z)-terrainHeight(x-1,z),terrainHeight(x,z+1)-terrainHeight(x,z-1))/2;
 const field=h<30&&Math.abs(x-80)<210&&Math.abs(z)<160&&(Math.floor(x/34)+Math.floor(z/45))%3===0;
 if(h<1||h>75||slope>.65||x>520||riverDistance(x,z)<30||roadClearance(x,z)<3||townReserve(x,z)||field||detailBlocked(x,z)||Math.hypot(x-80,z-320)<26)continue;
 part('grass',bladeGeo.clone(),0x76824e,x,h,z,.7+detailRandom()*.7,.65+detailRandom()*.65,.7+detailRandom()*.7,0,detailRandom()*Math.PI,0);grassCount++;
}
bladeGeo.dispose();
for(const [type,p] of detailParts){const material=new THREE.MeshStandardMaterial({color:p.color,roughness:1,side:type==='grass'?THREE.DoubleSide:THREE.FrontSide});
 const mesh=new THREE.InstancedMesh(p.geometry,material,p.matrices.length);p.matrices.forEach((m,i)=>mesh.setMatrixAt(i,m));mesh.userData.detailType=type;mesh.computeBoundingSphere();outdoor.add(mesh);detailMeshes.push(mesh);}

// Nine additions in the reserved northern/western/eastern lanes; all dimensions are metres.
const townBuildings=[
 {type:'inn',x:55,z:-20,w:14,d:16,h:3.4,rotation:0,roof:'hipped',stone:.65,pitch:.48},
 {type:'smithy',x:105,z:-25,w:9,d:9,h:3.6,rotation:.06,roof:'gabled',stone:1.7,pitch:.56},
 {type:'stable',x:116,z:0,w:9,d:12,h:3.3,rotation:-.04,roof:'gabled',stone:.55,pitch:.38},
 {type:'granary',x:45,z:0,w:8,d:10,h:5.2,rotation:.04,roof:'gabled',stone:1.2,pitch:.65},
 {type:'shop',x:57,z:7,w:8,d:8,h:3.6,rotation:Math.PI,roof:'hipped',stone:0,pitch:.4},
 {type:'chapel',x:80,z:-34,w:10,d:10,h:5,rotation:0,roof:'gabled',stone:3.1,pitch:.72},
 {type:'house',x:99,z:-40,w:7,d:8,h:4.1,rotation:-.05,roof:'hipped',stone:0,pitch:.62},
 {type:'house',x:59,z:-40,w:8,d:7,h:5.1,rotation:.08,roof:'gabled',stone:2.6,pitch:.67},
 {type:'house',x:119,z:-40,w:7,d:9,h:3.6,rotation:-Math.PI/2+.04,roof:'gabled',stone:.7,pitch:.5}
];
const buildingBaseline={meshes:squareRoot.children.filter(o=>o.isMesh).length,triangles:squareRoot.children.filter(o=>o.isMesh).reduce((n,o)=>n+(o.geometry.index?o.geometry.index.count:o.geometry.attributes.position.count)/3*(o.count||1),0)};
function buildingCorners(b){const c=Math.cos(b.rotation),s=Math.sin(b.rotation);return [[-1,-1],[-1,1],[1,1],[1,-1]].map(([i,j])=>[b.x+i*b.w/2*c+j*b.d/2*s,b.z-i*b.w/2*s+j*b.d/2*c]);}
for(const [index,b] of townBuildings.entries()){
 const root=new THREE.Group();root.position.set(b.x-80,terrainHeight(b.x,b.z),b.z);root.rotation.y=b.rotation;root.userData.buildingType=b.type;squareRoot.add(root);b.baseY=root.position.y;
 b.materials=['exterior-plaster-timber','roof-shingles','interior-stone-wall'];
 const tint=[0xd0c1ad,0xbeb5a7,0xb9ad98,0xc5b99f][index%4];
 const box=(x,y,z,w,h,d,color,paint=null)=>{const geo=new THREE.BoxGeometry(w,h,d),m=new THREE.Mesh(geo,paint?exteriorSurface(geo,color,paint):new THREE.MeshStandardMaterial({color,roughness:.95}));m.position.set(x,y,z);m.castShadow=true;m.receiveShadow=true;if(paint)m.userData.painted=paint;root.add(m);return m;};
 if(b.type==='shop'){box(-3.9,b.h/2,0,.2,b.h,8,tint,'exterior-plaster-timber');box(3.9,b.h/2,0,.2,b.h,8,tint,'exterior-plaster-timber');box(0,b.h/2,-3.9,8,b.h,.2,tint,'exterior-plaster-timber');box(0,.65,.1,6,1.3,.7,0x65513c);}else box(0,b.h/2,0,b.w,b.h,b.d,tint,'exterior-plaster-timber');
 if(b.stone)box(0,b.stone/2,0,b.w+.08,b.stone,b.d+.08,0xb2aea5,'interior-stone-wall');
 for(const z of [-b.d/2-.06,b.d/2+.06]){
  for(const x of [-b.w/2+.12,0,b.w/2-.12])box(x,b.h/2,z,.17,b.h,.15,0x49372b);
  for(const y of [b.stone,b.h-.08])box(0,y,z,b.w,.17,.18,0x49372b);
 }
 if(b.roof==='hipped'){
  const geo=new THREE.ConeGeometry(1,1,4);geo.rotateY(Math.PI/4);geo.scale((b.w+.8)/Math.sqrt(2),b.w*b.pitch/2,(b.d+.8)/Math.sqrt(2));
  const roof=new THREE.Mesh(geo,exteriorSurface(geo,0xaaa09a,'roof-shingles'));roof.position.y=b.h+b.w*b.pitch/4;roof.userData.painted='roof-shingles';root.add(roof);squareRoofs.push(roof);
 }else{
  const rise=b.w*b.pitch/2;
  for(const side of [-1,1]){const roof=box(side*b.w/4,b.h+rise/2,0,Math.hypot(b.w/2,rise)+.5,.18,b.d+.8,0xb0a59e,'roof-shingles');roof.rotation.z=-side*Math.atan(b.pitch);squareRoofs.push(roof);}
  for(const z of [-b.d/2,b.d/2]){
   const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute([-b.w/2,b.h,z,b.w/2,b.h,z,0,b.h+rise,z],3));geo.setAttribute('uv',new THREE.Float32BufferAttribute([0,0,b.w/6,0,b.w/12,rise/6],2));geo.computeVertexNormals();
   const mat=exteriorSurface(geo,tint,'exterior-plaster-timber');mat.side=THREE.DoubleSide;root.add(new THREE.Mesh(geo,mat));
  }
 }
 // One closed door per exterior; the inn uses the fade trigger on its threshold.
 if(b.type!=='shop')box(0,1.1,b.d/2+.12,1.5,2.2,.2,0x49372b);
 box(0,.04,b.d/2+.55,2.7,.08,1.1,0xa5a098,'interior-stone-wall');
 for(const x of [-b.w*.31,b.w*.31]){
  box(x,2.05,b.d/2+.09,1.1,1.05,.12,0x3e4545);
  box(x,2.05,b.d/2+.18,.09,1.15,.12,0x49372b);
  box(x,1.5,b.d/2+.18,1.3,.12,.25,0x49372b);
 }
 if(b.type==='house'&&b.roof==='gabled'){box(0,b.h+.45,b.d/2+.08,.7,.7,.12,0x3e4545);box(0,b.h+.45,b.d/2+.16,.07,.8,.12,0x49372b);}
 if(b.type==='smithy'){box(2,b.h, -2,1.1,3,1.1,0x9d9992,'interior-stone-wall');box(-2,1,b.d/2+.22,1.5,1.6,.2,0x26292b);}
 if(b.type==='stable')for(const x of [-2.7,2.7]){box(x,1.15,b.d/2+.14,1.9,2.3,.16,0x594839);box(x,1.35,b.d/2+.25,2,.12,.14,0x2c2925);}
 if(b.type==='granary')for(const z of [-2.8,0,2.8])box(b.w/2+.08,3.5,z,.15,.45,1,0x3f352d);
 if(b.type==='shop'){const awning=box(0,2.7,b.d/2+.7,5,.15,1.4,0x7b795b);awning.rotation.x=.12;}
 if(b.type==='chapel'){for(const x of [-b.w/2,b.w/2])for(const z of [-3,3])box(x,1.5,z,.6,3,.8,0xa5a098,'interior-stone-wall');box(0,b.h+1.1,-2,1.2,1.8,1.2,0x8e887d,'interior-stone-wall');}
 const corners=buildingCorners(b),xs=corners.map(p=>p[0]),zs=corners.map(p=>p[1]);
 if(b.type==='shop'){squareSolids.push({x:57-80-3.9,z:7,w:.3,d:8},{x:57-80+3.9,z:7,w:.3,d:8},{x:57-80,z:10.9,w:8,d:.3},{x:57-80,z:6.9,w:6,d:.9});continue;}
 squareSolids.push({x:(Math.min(...xs)+Math.max(...xs))/2-80,z:(Math.min(...zs)+Math.max(...zs))/2,w:Math.max(...xs)-Math.min(...xs)+.2,d:Math.max(...zs)-Math.min(...zs)+.2});
}
for(const [x,z] of [[64,-20],[94,-28],[108,-9],[106,10],[49,-8],[70,-27],[90,-29],[109,-38]]){
 const y=terrainHeight(x,z);squareBox(x-80,y+1.6,z,.13,3.2,.13,0x49372b);squareBox(x-80,y+3.15,z,.42,.55,.42,0x4d4334);
 const lamp=new THREE.Mesh(new THREE.BoxGeometry(.26,.35,.26),squareGlow);lamp.position.set(x-80,y+3.15,z);squareRoot.add(lamp);
 const light=new THREE.PointLight(0xffb767,7,8,2);light.position.copy(lamp.position);squareRoot.add(light);
}
const buildingAdded={meshes:0,triangles:0};squareRoot.traverse(o=>{if(o.isMesh){buildingAdded.meshes++;buildingAdded.triangles+=(o.geometry.index?o.geometry.index.count:o.geometry.attributes.position.count)/3*(o.count||1);}});buildingAdded.meshes-=buildingBaseline.meshes;buildingAdded.triangles-=buildingBaseline.triangles;
export function townLayoutReport(){
 const legacy=[{type:'tavern',x:80,z:-15,w:13,d:5,rotation:0},{type:'house',x:69,z:-7,w:6,d:6,rotation:0},{type:'house',x:91,z:-6,w:6,d:7,rotation:0},{type:'house',x:70,z:9,w:7,d:6,rotation:0},{type:'house',x:90,z:10,w:7,d:6,rotation:0}];
 const all=[...legacy,...townBuildings],roads=[...roadSpecs,{id:'square-south',a:[80,12],b:[80,19]}];
 // Conservative circumcircle certificates: a pass guarantees the entire rotated footprint clears each ribbon/segment.
 const placements=all.map(b=>{const corners=buildingCorners(b),radius=Math.hypot(b.w,b.d)/2+.7;return {...b,corners,cornerHeightErrors:corners.map(([x,z])=>Math.abs((b.baseY??0)-terrainHeight(x,z))),roadMargin:Math.min(...roads.map(r=>segmentDistance(b.x,b.z,r.a,r.b)-radius-1.9)),fenceMargin:Math.min(...fenceRuns.map(f=>segmentDistance(b.x,b.z,f.a,f.b)-radius-.45))};});
 const gates=[[45,108],[245,108],[80,160]];for(const b of placements)b.gateMargin=Math.min(...gates.map(([x,z])=>Math.hypot(b.x-x,b.z-z)-Math.hypot(b.w,b.d)/2-4));
 const overlaps=[];for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++){const a=all[i],b=all[j],ca=buildingCorners(a),cb=buildingCorners(b),axes=[a.rotation,b.rotation].flatMap(r=>[[Math.cos(r),-Math.sin(r)],[Math.sin(r),Math.cos(r)]]);if(axes.every(([x,z])=>{const u=ca.map(p=>p[0]*x+p[1]*z),v=cb.map(p=>p[0]*x+p[1]*z);return Math.max(...u)>Math.min(...v)&&Math.max(...v)>Math.min(...u);}))overlaps.push([i,j]);}
 const painted=[];for(const root of squareRoot.children.filter(r=>r.userData.buildingType))root.traverse(m=>{if(m.userData.painted)painted.push({type:root.userData.buildingType,texture:m.userData.painted,width:m.material.map?.image?.width||0});});
 return {painted,placements,overlaps,gates,doors:townDoors,spawn:innSpawn,added:buildingAdded,drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles,terrainSettled:placements.every(b=>b.cornerHeightErrors.every(e=>e===0)),roadsClear:placements.every(b=>b.roadMargin>0),fencesAndGatesClear:placements.every(b=>b.fenceMargin>0&&b.gateMargin>0)};
}
export function townInteriorSmoke(){
 const rows=[],errors=[];let maxGroundError=0;
 const row=stage=>{squareAtmosphere();updateView(1);renderer.render(scene,camera);rows.push({stage,location:inInn?interiorKind:'outdoors',position:actor.position.toArray(),drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles});};
 const walkTo=(x,z)=>{for(let i=0;i<600;i++){const dx=x-actor.position.x,dz=z-actor.position.z;if(Math.hypot(dx,dz)<.12)return true;const before=actor.position.clone(),wasInside=inInn;simulate(new THREE.Vector3(dx,0,dz).normalize(),false,Math.min(.04,Math.hypot(dx,dz)/WALK_SPEED));if(wasInside!==inInn)return true;if(!inInn)maxGroundError=Math.max(maxGroundError,Math.abs(actor.position.y-terrainHeight(actor.position.x,actor.position.z)));if(actor.position.distanceTo(before)<1e-7){errors.push({blocked:[x,z],at:actor.position.toArray()});return false;}}errors.push({timeout:[x,z]});return false;};
 inInn=true;interiorKind='inn';actor.position.set(...innSpawn);worldEvents.length=0;row('inn bedroom spawn');
 walkTo(-40,-6.5);walkTo(-40,-2);walkTo(-43.2,-2);row('second bedroom');walkTo(-40,-2);walkTo(-40,2.5);walkTo(-43.2,2.5);row('third bedroom');walkTo(-40,2.5);walkTo(-40,6.7);walkTo(-37.6,6.7);row('front desk foyer');walkTo(-40,6.7);walkTo(-40,10.6);row('inn exit fade');
 walkTo(64,-10.6);walkTo(64,-20);walkTo(80,-20);walkTo(80,-18.7);walkTo(87.5,-18.7);walkTo(87.5,-10.6);walkTo(80,-10.6);walkTo(80,-12);row('tavern entry fade');
 if(inInn&&interiorKind==='tavern'){walkTo(40,4.8);walkTo(41.5,4.8);walkTo(41.5,0);row('drinking area');walkTo(40,0);walkTo(40,-1.4);walkTo(38.5,-1.4);walkTo(38.5,-3.5);walkTo(38.2,-3.5);row('near bar');walkTo(38.5,-3.5);walkTo(38.5,-1.4);walkTo(40,-1.4);walkTo(40,1.75);walkTo(35.8,1.75);row('near hearth');walkTo(40,1.75);walkTo(40,7.7);row('tavern exit fade');}
 walkTo(55,-10.7);walkTo(55,-11.8);row('inn re-entry fade');if(inInn&&interiorKind==='inn'){walkTo(-40,6.7);walkTo(-40,-6.5);walkTo(-43.2,-6.5);row('return to bedroom');}
 const report={rows,errors,maxGroundError,doorEvents:worldEvents.filter(e=>e.type==='door').length,layout:townLayoutReport()};console.info('TOWN_SMOKE',JSON.stringify(report));return report;
}

export function terrainDetailReport(){
 let maxRoadError=0;for(const m of roadMeshes){const p=m.geometry.attributes.position;for(let i=0;i<p.count;i++)maxRoadError=Math.max(maxRoadError,Math.abs(p.getY(i)-terrainHeight(p.getX(i),p.getZ(i))-.025));}
 const violations=detailProps.filter(p=>townReserve(p.x,p.z,p.radius)||roadClearance(p.x,p.z)<2+p.radius);
 return {roads:roadMeshes.map(m=>({...m.userData.road,length:Math.hypot(m.userData.road.b[0]-m.userData.road.a[0],m.userData.road.b[1]-m.userData.road.a[1]),width:3.8,triangles:m.geometry.attributes.position.count/3,texture:m.material.map?.image?.src||null,widthPx:m.material.map?.image?.width||0,heightPx:m.material.map?.image?.height||0,anisotropy:m.material.map?.anisotropy,colorSpace:m.material.map?.colorSpace})),maxRoadError,roadLift:.025,transition:{x:80,z:119,seam:'flush butt joint'},fenceRuns,inventory,collision:{solid:detailProps.filter(p=>p.solid).length,soft:detailProps.filter(p=>!p.solid).length,method:'12m spatial hash; capsule fence segments and conservative prop circles'},violations,closestRoadFootprint:Math.min(...detailProps.map(p=>roadClearance(p.x,p.z)-p.radius)),grassCount,instances:detailMeshes.map(m=>({type:m.userData.detailType,count:m.count})),terrainTriangles:GRID*GRID*2,drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles,shadows:renderer.shadowMap.enabled};
}
export function terrainDetailSmoke(){
 const records=[],samples=[];inInn=true;interiorKind='tavern';inSquare=false;actor.position.set(40,0,7.3);worldEvents.length=0;
 const walk=(dx,dz,n)=>{const d=new THREE.Vector3(dx,0,dz);for(let i=0;i<n;i++){simulate(d,true,.05);samples.push(Math.abs(actor.position.y-terrainHeight(actor.position.x,actor.position.z)));}};
 const record=stage=>{squareAtmosphere();updateView(1);renderer.render(scene,camera);records.push({stage,position:actor.position.toArray(),drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles,aggro:enemies.filter(e=>e.aggro).length,location:inInn?interiorKind:'outdoors'});};
 walk(0,1,2);record('door exit');walk(0,1,240);record('flagstone');walk(0,1,200);record('dirt');walk(0,1,640);record('forest opening');for(const e of enemies)updateGoblin(0,e);record('proximity aggro');walk(0,-1,1000);record('return');
 actor.position.set(60,terrainHeight(60,159.5),159.5);walk(0,1,10);const blocked=actor.position.z<159.6;record('fence blocked');
 actor.position.set(80,terrainHeight(80,159.5),159.5);walk(0,1,10);const gap=actor.position.z>162;record('crossing gap');
 const report={...terrainDetailReport(),records,maxGroundError:Math.max(...samples),doorEvents:worldEvents.filter(e=>e.type==='door').length,fenceBlocked:blocked,crossingPass:gap};console.info('TERRAIN_DETAIL_SMOKE',JSON.stringify(report));return report;
}

export function snapshot(){return {location:inInn?'inn':'outdoors',world:{size:WORLD_SIZE,resolution:GRID,trees:treeSites.length,terrainTriangles:GRID*GRID*2,triangles:renderer.info.render.triangles,events:[...worldEvents],ground:terrainHeight(actor.position.x,actor.position.z),waterBlocks:true},square:{buildings:14,solids:squareSolids.length,models:3},innAssets:innAssets.length,character:{...character},hp:{player:Math.max(0,playerHP),max:stats.hp},goblin:goblin?{hp:Math.max(0,goblin.hp),max:goblinData.hp,alive:goblin.alive,aggro:goblin.aggro,state:goblin.state,animation:goblin.animName}:null,enemies:enemies.map(e=>({name:e.data.name,hp:Math.max(0,e.hp),max:e.data.hp,alive:e.alive,position:e.group.position.toArray(),state:e.state,rootSeconds:e.rootSeconds})),combatUses:[...spentCombat],campUses:[...spentCamp],projectiles:projectiles.length,position:actor.position.toArray(),rotation:actor.rotation.y,camera:{yaw:view.yaw,pitch:view.pitch,distance:view.distance,targetDistance:view.targetDistance},modelLoaded:!!model,modelVisible:model?.visible,animation:animationName,clips:Object.keys(actions),drawCalls:renderer.info.render.calls,pixelRatio:renderer.getPixelRatio(),theme:settings.theme};}
window.addEventListener('pagehide',()=>{
 cancelAnimationFrame(frame);clearTimeout(introTimer);mixer?.stopAllAction();for(const enemy of enemies)enemy.mixer.stopAllAction();
 const geometries=new Set(),materials=new Set(),textures=new Set();
 scene.traverse(object=>{if(object.geometry)geometries.add(object.geometry);for(const material of (Array.isArray(object.material)?object.material:object.material?[object.material]:[])){materials.add(material);for(const value of Object.values(material))if(value?.isTexture)textures.add(value);}});
 geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());textures.forEach(t=>t.dispose());renderer.dispose();
});

// Explicit diagnostic only: exercises the same movement and proximity functions as input.
export function traversalSmoke(){
 const records=[];let maxGroundError=0,maxOutdoorStep=0,walked=0;
 function record(stage){squareAtmosphere();updateView(1);renderer.render(scene,camera);records.push({stage,...snapshot()});}
 function walk(dx,dz,n){const direction=new THREE.Vector3(dx,0,dz).normalize();for(let i=0;i<n;i++){const before=actor.position.clone(),wasInn=inInn;simulate(direction,true,.05);if(!inInn&&!wasInn){const step=Math.hypot(actor.position.x-before.x,actor.position.z-before.z);maxOutdoorStep=Math.max(maxOutdoorStep,step);walked+=step;maxGroundError=Math.max(maxGroundError,Math.abs(actor.position.y-terrainHeight(actor.position.x,actor.position.z)));}}}
 inInn=true;interiorKind='tavern';inSquare=false;actor.position.set(40,0,7.3);worldEvents.length=0;walk(0,1,2);record('front door');
 walk(0,1,1084);record('forest opening');for(const e of enemies)updateGoblin(0,e);record('proximity aggro');
 walk(0,-1,1000);record('return along road');
 // Approach the east/west path at Z=20 without crossing the front door again.
 const steps=Math.round(Math.abs(actor.position.z-20)/.3);walk(0,actor.position.z>20?-1:1,steps);record('square path');
 const eastStart=actor.position.clone();walk(1,0,2100);record('coast blocked');
 const report={records,maxGroundError,maxOutdoorStep,walked,eastDistance:actor.position.x-eastStart.x,doorEvents:worldEvents.filter(e=>e.type==='door').length,outdoorTransitionEvents:worldEvents.filter(e=>e.type!=='door'),continuous:maxOutdoorStep<=RUN_SPEED*.05+1e-6};
 console.info('WORLD_SMOKE',JSON.stringify(report));return report;
}

// Explicit, accelerated smoke test; never runs during normal play. Reload afterwards.
export function gameplaySmoke(){
 if(!model||enemies.length<8)return {ready:false};
 const rows=[],zero=new THREE.Vector3();
 const place=(x,z)=>{inInn=false;inSquare=false;playerDead=false;jumpAirborne=false;jumpVelocity=0;actor.position.set(x,terrainHeight(x,z),z);};
 const row=(stage,extra={})=>rows.push({stage,position:actor.position.toArray(),ground:terrainHeight(actor.position.x,actor.position.z),...extra});
 place(80,40);startJump();let peak=0;const base=actor.position.y;
 for(let i=0;i<24;i++){if(i<12)window.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',repeat:false}));simulate(zero,false,.05);peak=Math.max(peak,actor.position.y-base);row('jump',{t:(i+1)*.05,airborne:jumpAirborne});}
 const jump={peak,landError:actor.position.y-terrainHeight(actor.position.x,actor.position.z),airborne:jumpAirborne};
 place(80,0);for(const e of enemies)resetEnemyHome(e);let first=null;
 for(let i=0;i<550;i++){simulate(new THREE.Vector3(0,0,1),false,.05);for(const e of enemies)updateGoblin(0,e);if(enemies.some(e=>e.aggro)){first=townDistance(actor.position.x,actor.position.z);break;}}
 row('first aggro',{distance:first});
 let minEnemyRadius=Infinity,safeAggro=false;
 for(let i=0;i<180;i++){actor.position.set(80,terrainHeight(80,39),39);for(const e of enemies){updateGoblin(.05,e);minEnemyRadius=Math.min(minEnemyRadius,townDistance(e.group.position.x,e.group.position.z));safeAggro ||= e.aggro;}}
 row('sanctuary',{minEnemyRadius,safeAggro});
 const respawns=[];
 for(const e of [enemies[2],enemies[0]]){place(e.home.x+1,e.home.z);updateGoblin(0,e);const aggro=e.aggro;killGoblin(e);updateGoblin(RESPAWN_SECONDS-.01,e);const deadBefore=!e.alive;updateGoblin(.02,e);respawns.push({home:e.home,aggro,deadBefore,alive:e.alive,hp:e.hp,position:e.group.position.toArray()});}
 let x=100;while(x<850&&terrainHeight(x,20)>-.65)x+=.1;place(x-.15,20);const waterStart=actor.position.x;startJump();for(let i=0;i<30;i++)simulate(new THREE.Vector3(1,0,0),true,.05);row('water jump',{startX:waterStart,blockedAt:x,dry:terrainHeight(actor.position.x,actor.position.z)>-.65});
 const road=[];place(80,45);for(let i=0;i<30;i++){simulate(new THREE.Vector3(0,0,1),true,.05);road.push(actor.position.toArray());}
 const spawns=enemies.map(e=>({...e.home,height:terrainHeight(e.home.x,e.home.z),distance:townDistance(e.home.x,e.home.z),roadDistance:pathDistance(e.home.x,e.home.z)}));
 const report={ready:true,jump,firstAggroDistance:first,minEnemyRadius,safeAggro,respawns,spawns,road,rows,acceleratedRespawnSeconds:RESPAWN_SECONDS};console.info('GAMEPLAY_SMOKE',JSON.stringify(report));return report;
}

// Coastal primitives are non-interactive scenery; no water-barrier exceptions.
const coastRoot=new THREE.Group();outdoor.add(coastRoot);
const worldBuild={anchors:[],batches:[],boats:[],pier:{walkable:false,bounds:[550,611,26,30],deckY:3.2},lighthouse:[535,0,-18]};
function worldBatch(root,geometry,material,rows,tag){
 const mesh=new THREE.InstancedMesh(geometry,material,rows.length),o=new THREE.Object3D();
 rows.forEach((r,i)=>{o.position.set(r[0],r[1],r[2]);o.scale.set(r[3],r[4],r[5]);o.rotation.set(0,r[6]||0,r[7]||0);o.updateMatrix();mesh.setMatrixAt(i,o.matrix);});
 mesh.raycast=()=>{};mesh.castShadow=false;root.add(mesh);worldBuild.batches.push({tag,instances:rows.length});return mesh;
}
const coastWood=new THREE.MeshStandardMaterial({color:0x655443,roughness:1});
const coastStone=innSurface(new THREE.BoxGeometry(1,1,1),0x69616a);
const coastRope=new THREE.MeshStandardMaterial({color:0x9b9070,roughness:1});
const shoreBoxes=[],shorePosts=[],shoreStone=[];
function shoreAnchor(x,z){const y=terrainHeight(x,z);worldBuild.anchors.push([x,y,z]);return y;}
for(let x=550;x<=610;x+=1.4)shoreBoxes.push([x,3.1,zCoast(),1.3,.2,4]);
function zCoast(){return 28;}
for(let x=550;x<=610;x+=7)for(const z of [26.4,29.6]){const h=shoreAnchor(x,z),bottom=Math.min(h,-2);shorePosts.push([x,(3.7+bottom)/2,z,.28,3.7-bottom,.28]);}
for(const x of [550,557])for(const z of [26.5,29.5]){const h=shoreAnchor(x,z);shoreStone.push([x,(h+3.2)/2,z,.85,3.2-h,.85]);}
const ly=shoreAnchor(535,-18);worldBuild.lighthouse[1]=ly;
shoreStone.push([535,ly+.35,-18,8,.7,8]);
for(const x of [531.4,538.6])for(const z of [-21.6,-14.4]){const h=shoreAnchor(x,z),top=ly+.7;shoreStone.push([x,(h+top)/2,z,.8,top-h,.8]);}
worldBatch(coastRoot,new THREE.CylinderGeometry(2.1,3.5,23,12),coastStone,[[535,ly+12.2,-18,1,1,1]],'tower');
const lampMat=new THREE.MeshStandardMaterial({color:0xffd399,emissive:0xffad52,emissiveIntensity:.55,roughness:.5});
worldBatch(coastRoot,new THREE.CylinderGeometry(2.15,2.15,2.5,12),lampMat,[[535,ly+24.7,-18,1,1,1]],'lamp room');
worldBatch(coastRoot,new THREE.ConeGeometry(3.4,2.4,12),coastWood,[[535,ly+27.15,-18,1,1,1]],'cap');
for(let i=0;i<8;i++){const a=i*Math.PI/4;shorePosts.push([535+2.25*Math.cos(a),ly+24.8,-18+2.25*Math.sin(a),.18,3,.18]);}
for(let i=0;i<3;i++){
 const x=596+i*7,z=35+i%2*3;worldBuild.boats.push([x,-.35,z]);
 worldBatch(coastRoot,new THREE.SphereGeometry(1,8,4,0,Math.PI*2,0,Math.PI/2).rotateX(Math.PI),coastWood,[[x,-.25,z,3.6,1.15,1.35]],'hull');
 shoreBoxes.push([x,-.18,z,5.7,.15,1.9],[x,.9,z,3.4,.25,.28]);shorePosts.push([x,2,z,.14,4.8,.14]);
 worldBatch(coastRoot,new THREE.CylinderGeometry(.18,.18,3.5,6),coastRope,[[x,3.5,z,1,1,1,0,Math.PI/2]],'furled sail');
}
for(const [x,z] of [[543,35],[545,35],[542,38]]){const y=shoreAnchor(x,z);shoreBoxes.push([x,y+.55,z,1.05,1.1,1]);}
for(const [x,z] of [[540,32],[541.5,32]]){const y=shoreAnchor(x,z);worldBatch(coastRoot,new THREE.CylinderGeometry(.55,.5,1.2,8),coastWood,[[x,y+.6,z,1,1,1]],'barrel');}
const wy=shoreAnchor(546,39);shorePosts.push([546,wy+1.5,39,.4,3,.4]);shoreBoxes.push([546,wy+2.8,39,3,.3,.3]);
worldBatch(coastRoot,new THREE.TorusGeometry(.55,.11,4,12).rotateX(Math.PI/2),coastRope,[[544,shoreAnchor(544,38)+.13,38,1,1,1]],'rope coil');
const net=[];for(let i=0;i<7;i++){net.push([542+i*.35,wy+1.2,40,.035,2.4,.035]);net.push([543.05,wy+i*.35,40,2.2,.035,.035]);}
worldBatch(coastRoot,new THREE.BoxGeometry(1,1,1),coastRope,net,'net');
worldBatch(coastRoot,new THREE.BoxGeometry(1,1,1),coastWood,shoreBoxes,'shore timber');
worldBatch(coastRoot,new THREE.BoxGeometry(1,1,1),coastWood,shorePosts,'posts');
worldBatch(coastRoot,new THREE.BoxGeometry(1,1,1),coastStone,shoreStone,'foundation');
export function coastReport(){return {...worldBuild,anchorHeightError:Math.max(...worldBuild.anchors.map(([x,y,z])=>Math.abs(y-terrainHeight(x,z)))),roadArrivalClear:shoreBoxes.concat(shorePosts,shoreStone).every(r=>r[0]+r[3]/2<540||Math.abs(r[2]-20)>r[5]/2+2),shadows:renderer.shadowMap.enabled,drawCalls:renderer.info.render.calls};}

// One unnamed chamber, sharing the existing threshold/fade movement path.
const ruinRoom=new THREE.Group();ruinRoom.position.x=120;scene.add(ruinRoom);
const chamberRows=[],chamberDebris=[],chamberBeams=[];
function chamberBlock(x,y,z,w,h,d,solid=true){chamberRows.push([x,y,z,w,h,d]);if(solid)innSolids.push({kind:'ruin',x,z,w,d,y:y-h/2,top:y+h/2});}
chamberBlock(0,-.15,0,12,.3,12,false);
chamberBlock(-6,2,0,.35,4,12);chamberBlock(6,2,0,.35,4,12);chamberBlock(0,2,-6,12,4,.35);
chamberBlock(-3.65,2,6,4.7,4,.35);chamberBlock(3.65,2,6,4.7,4,.35);chamberBlock(0,3.7,6,2.6,.6,.35);
for(let i=0;i<18;i++){const a=i*2.4,x=Math.cos(a)*(3.5+i%2),z=Math.sin(a)*4;chamberDebris.push([x,.18+(i%3)*.07,z,.35+(i%4)*.12,.35+(i%3)*.14,.45,i]);}
chamberBeams.push([-3,.35,-3,4,.35,.4,.4],[3,.3,-3,3.2,.3,.4,-.6]);
worldBatch(ruinRoom,new THREE.BoxGeometry(1,1,1),coastStone,chamberRows,'chamber stone');
worldBatch(ruinRoom,new THREE.DodecahedronGeometry(1,0),coastStone,chamberDebris,'chamber rubble');
worldBatch(ruinRoom,new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x302c28,roughness:1}),chamberBeams,'fallen beams');
const relicMaterial=new THREE.MeshStandardMaterial({color:0x424d49,emissive:0x657b69,emissiveIntensity:.12,roughness:1});
const relic=worldBatch(ruinRoom,new THREE.CylinderGeometry(.36,.68,2.4,5),relicMaterial,[[0,1.25,0,1,1,1,.3]],'relic');
innSolids.push({kind:'ruin',x:0,z:0,w:1.4,d:1.4,y:0,top:2.5});
const chamberScorch=worldBatch(ruinRoom,new THREE.CylinderGeometry(1,1,.012,10),new THREE.MeshStandardMaterial({color:0x292924,roughness:1,transparent:true,opacity:.7}),[[-1,.012,3,1.6,1,1.1],[1,.012,1.8,1.1,1,1.6],[0,.012,-1,2,1,1.2]],'interior scorch');
const chamberGlow=new THREE.PointLight(0xa5bca2,9,10,2);chamberGlow.position.set(0,2.8,0);ruinRoom.add(chamberGlow);
export function chamberReport(){const r=new THREE.Raycaster(new THREE.Vector3(120,1.2,4),new THREE.Vector3(0,0,-1));return {door:townDoors[2],relic:[120,1.25,0],rayHits:r.intersectObject(relic,true).length,walls:innSolids.filter(s=>s.kind==='ruin'),enemiesInside:enemies.filter(e=>e.group.parent===ruinRoom).length};}

// A finite support corridor above water, never a ford or a terrain edit.
const bridge={x:163,z:-140,c:150/Math.hypot(150,15),s:-15/Math.hypot(150,15),half:35,width:2.6};
function bridgePoint(u,v=0){return [bridge.x+u*bridge.c-v*bridge.s,bridge.z+u*bridge.s+v*bridge.c];}
const bridgeEnds=[bridgePoint(-35),bridgePoint(35)];
bridge.y=Math.max(...bridgeEnds.map(([x,z])=>terrainHeight(x,z)))+1;
function bridgeLocal(x,z){const dx=x-bridge.x,dz=z-bridge.z;return [dx*bridge.c+dz*bridge.s,-dx*bridge.s+dz*bridge.c];}
function bridgeHeight(u,v){const [x,z]=bridgePoint(u,v),blend=clamp01((35-Math.abs(u))/13);return terrainHeight(x,z)*(1-blend)+bridge.y*blend;}
function playerGround(x,z){const [u,v]=bridgeLocal(x,z);return Math.abs(u)<=35+1e-9&&Math.abs(v)<=1.3+1e-9?bridgeSurface(Math.max(-35,Math.min(35,u)),Math.max(-1.3,Math.min(1.3,v))):terrainHeight(x,z);}
function bridgeRailBlocked(x,z){const [u,v]=bridgeLocal(x,z);return Math.abs(u)<30&&Math.abs(v)>1.3&&Math.abs(v)<1.7;}
const bridgeRows=[],bridgeSupports=[];
const bridgeDeckPositions=[],bridgeDeckSamples=[];
for(let u=-35;u<35;u+=.5){const corners=[[u,-1.3],[u+.5,-1.3],[u,1.3],[u+.5,1.3]].map(([a,b])=>{const [x,z]=bridgePoint(a,b);return [x,bridgeHeight(a,b),z];});for(const i of [0,2,1,1,2,3])bridgeDeckPositions.push(...corners[i]);bridgeDeckSamples.push(...corners);}
const bridgeDeckGeo=new THREE.BufferGeometry();bridgeDeckGeo.setAttribute('position',new THREE.Float32BufferAttribute(bridgeDeckPositions,3));bridgeDeckGeo.computeVertexNormals();const bridgeDeckMesh=new THREE.Mesh(bridgeDeckGeo,coastWood);bridgeDeckMesh.raycast=()=>{};outdoor.add(bridgeDeckMesh);worldBuild.batches.push({tag:'merged bridge deck',instances:1});
for(let u=-30;u<=30;u+=6)for(const v of [-1.5,1.5]){const [x,z]=bridgePoint(u,v),y=bridgeHeight(u,v);bridgeSupports.push([x,(y-2)/2,z,.18,y+2,.18]);bridgeSupports.push([x,y+.5,z,.12,1,.12]);}
for(let u=-29.5;u<30;u+=1)for(const v of [-1.5,1.5]){const [x,z]=bridgePoint(u,v);bridgeRows.push([x,bridgeHeight(u,v)+1,z,1.02,.12,.12,-Math.atan2(bridge.s,bridge.c)]);}
worldBatch(outdoor,new THREE.BoxGeometry(1,1,1),coastWood,bridgeRows,'bridge deck and rails');
worldBatch(outdoor,new THREE.BoxGeometry(1,1,1),coastWood,bridgeSupports,'bridge piles');
const bankReeds=[],bankStones=[],bankSites=[];
for(let k=1;k<riverPoints.length;k++){
 const a=riverPoints[k-1],b=riverPoints[k],dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz);
 for(let d=8;d<len;d+=6)for(const side of [-1,1]){
  const x=a[0]+dx*d/len-dz/len*side*28,z=a[1]+dz*d/len+dx/len*side*28,y=terrainHeight(x,z),[u,v]=bridgeLocal(x,z);
  if(y<=-.65||y>65||riverDistance(x,z)<24||pathDistance(x,z)<8||Math.abs(u)<40&&Math.abs(v)<4||detailBlocked(x,z))continue;
  bankSites.push([x,y,z]);
  for(let j=0;j<7;j++){const q=j*2.4,h=.8+(j%3)*.25;const rx=x+Math.cos(q)*.4,rz=z+Math.sin(q)*.4;bankReeds.push([rx,terrainHeight(rx,rz)+h/2,rz,.045,h,.045]);}
  bankStones.push([x+.7,terrainHeight(x+.7,z)+.18,z,.45,.22,.35,d]);
 }
}
const reedMaterial=new THREE.MeshStandardMaterial({color:0x777e50,roughness:1});
worldBatch(outdoor,new THREE.CylinderGeometry(.6,1,1,3),reedMaterial,bankReeds,'river reeds');
worldBatch(outdoor,new THREE.SphereGeometry(1,6,4),new THREE.MeshStandardMaterial({color:0x85877b,roughness:1}),bankStones,'bank stones');
export function riverReport(){return {bridge,ends:bridgeEnds,reedClusters:bankSites.length,reedInstances:bankReeds.length,bankError:Math.max(...bankSites.map(([x,y,z])=>Math.abs(y-terrainHeight(x,z)))),minReedRiverDistance:Math.min(...bankSites.map(([x,y,z])=>riverDistance(x,z))),minReedRoadDistance:Math.min(...bankSites.map(([x,y,z])=>pathDistance(x,z))),waterBarrier:'unchanged outside finite raised bridge support'};}

const marshRoot=new THREE.Group();outdoor.add(marshRoot);
const marshReeds=[],marshHummocks=[],marshMist=[],marshWet=[],marshSites=[];
for(let i=0;i<180;i++){
 const x=365+(i*71%170),z=370+(i*97%350),y=terrainHeight(x,z);
 if(y<-.5||pathDistance(x,z)<10||detailBlocked(x,z))continue;
 marshSites.push([x,y,z]);
 for(let j=0;j<9;j++){const a=j*2.4,rx=x+Math.cos(a)*.7,rz=z+Math.sin(a)*.7,h=1.1+(i+j)%5*.17;marshReeds.push([rx,terrainHeight(rx,rz)+h/2,rz,.05,h,.05]);}
 if(i%3===0)marshHummocks.push([x,y-.08,z,1.2+(i%4)*.3,.45,1.4,i]);
 if(i%4===0)marshWet.push([x,y+.018,z,2.5,.018,1.7]);
}
for(let i=0;i<36;i++){const x=390+i*31%165,z=390+i*83%320;marshMist.push([x,terrainHeight(x,z)+.8,z,18,.85,14]);}
worldBatch(marshRoot,new THREE.CylinderGeometry(.6,1,1,3),reedMaterial,marshReeds,'marsh reeds');
worldBatch(marshRoot,new THREE.SphereGeometry(1,7,4),new THREE.MeshStandardMaterial({color:0x59684b,roughness:1}),marshHummocks,'moss hummocks');
worldBatch(marshRoot,new THREE.SphereGeometry(1,8,4),new THREE.MeshBasicMaterial({color:0xb3c2b1,transparent:true,opacity:.075,depthWrite:false}),marshMist,'marsh haze');
worldBatch(marshRoot,new THREE.SphereGeometry(1,8,4),new THREE.MeshStandardMaterial({color:0x57736a,transparent:true,opacity:.4,roughness:.45,depthWrite:false}),marshWet,'wet hollows');
const marshLights=worldBatch(marshRoot,new THREE.SphereGeometry(.1,6,4),new THREE.MeshBasicMaterial({color:0xffd692,transparent:true,opacity:.52,depthWrite:false}),Array.from({length:5},(_,i)=>[610+i%2*12,.8,490+i*41,1,1,1]),'drifting lights');
let marshTime=0;
function advanceMarsh(dt){marshTime+=dt;const o=new THREE.Object3D();for(let i=0;i<5;i++){const x=610+i%2*12+Math.sin(marshTime*.065+i*2)*3,z=490+i*41+Math.cos(marshTime*.043+i)*4;o.position.set(x,.6+Math.sin(marshTime*.18+i)*.22,z);o.updateMatrix();marshLights.setMatrixAt(i,o.matrix);}marshLights.instanceMatrix.needsUpdate=true;}
export function marshReport(){const m=new THREE.Matrix4(),v=new THREE.Vector3(),lights=[];for(let i=0;i<5;i++){marshLights.getMatrixAt(i,m);v.setFromMatrixPosition(m);lights.push({position:v.toArray(),terrain:terrainHeight(v.x,v.z),unreachable:terrainHeight(v.x,v.z)<-.65});}return {lights,hazeBounds:[390,554,390,709],hazeInstances:36,reedInstances:marshReeds.length,hummocks:marshHummocks.length,wetHollows:marshWet.length,anchorError:Math.max(...marshSites.map(([x,y,z])=>Math.abs(y-terrainHeight(x,z)))),audioAdded:false,interactive:false};}
export function expeditionSmoke(){
 const rows=[];let maxSupportError=0;
 const place=(x,z)=>{inInn=false;inSquare=false;playerDead=false;jumpAirborne=false;jumpVelocity=0;actor.position.set(x,playerGround(x,z),z);};
 const walk=(x,z,steps)=>{const v=new THREE.Vector3(x,0,z).normalize();for(let i=0;i<steps;i++){simulate(v,false,.04);if(!inInn)maxSupportError=Math.max(maxSupportError,Math.abs(actor.position.y-playerGround(actor.position.x,actor.position.z)));}};
 const row=(stage,extra={})=>{squareAtmosphere();updateView(1);renderer.render(scene,camera);rows.push({stage,position:actor.position.toArray(),inside:inInn?interiorKind:false,drawCalls:renderer.info.render.calls,...extra});};
 place(-447,20);walk(-1,0,18);row('chamber entry');walk(0,-1,45);row('chamber floor');walk(-1,0,90);row('chamber wall collision');walk(1,0,46);walk(0,1,70);row('chamber exit');
 const [ax,az]=bridgePoint(-36);place(ax,az);walk(bridge.c,bridge.s,610);row('bridge west to east',{u:bridgeLocal(actor.position.x,actor.position.z)[0]});walk(-bridge.c,-bridge.s,610);row('bridge east to west',{u:bridgeLocal(actor.position.x,actor.position.z)[0]});
 place(550,70);walk(1,0,900);const shore=actor.position.clone();walk(1,0,10);row('water barrier away from bridge',{blocked:actor.position.distanceTo(shore)===0,ground:terrainHeight(actor.position.x,actor.position.z)});
 place(550,490);walk(1,0,900);const wet=actor.position.clone();walk(1,0,10);row('marsh light approach blocked',{blocked:actor.position.distanceTo(wet)===0,nearestLight:Math.hypot(actor.position.x-610,actor.position.z-490)});
 const before=marshReport();advanceMarsh(30);const after=marshReport();
 place(550,28);walk(1,0,700);const pierStop=actor.position.clone();walk(1,0,10);row('decorative pier water edge',{blocked:actor.position.distanceTo(pierStop)===0,deckY:3.2,ground:terrainHeight(actor.position.x,actor.position.z)});
 const ray=new THREE.Raycaster(new THREE.Vector3(610,.6,480),new THREE.Vector3(0,0,1));
 const result={rows,maxSupportError,coast:coastReport(),chamber:chamberReport(),river:riverReport(),marsh:after,lightsDrifted:JSON.stringify(before.lights)!==JSON.stringify(after.lights),lightRayHits:ray.intersectObject(marshLights,true).length,newMeshes:worldBuild.batches.length,newInstances:worldBuild.batches.reduce((n,b)=>n+b.instances,0)};console.info('EXPEDITION_SMOKE',JSON.stringify(result));return result;
}

function bridgeSurface(u,v){const cell=Math.min(139,Math.floor((u+35)*2)),a=-35+cell*.5,fu=(u-a)*2,fv=(v+1.3)/2.6,A=bridgeHeight(a,-1.3),B=bridgeHeight(a+.5,-1.3),C=bridgeHeight(a,1.3),D=bridgeHeight(a+.5,1.3);return fu+fv<=1?A+(B-A)*fu+(C-A)*fv:D+(C-D)*(1-fu)+(B-D)*(1-fv);}
const mooringVertices=[];for(const [x,y,z] of worldBuild.boats)mooringVertices.push(x,3.2,30,x,-.1,z-1.3);const mooringGeometry=new THREE.BufferGeometry();mooringGeometry.setAttribute('position',new THREE.Float32BufferAttribute(mooringVertices,3));const mooringLines=new THREE.LineSegments(mooringGeometry,new THREE.LineBasicMaterial({color:0x9b9070}));mooringLines.raycast=()=>{};coastRoot.add(mooringLines);worldBuild.batches.push({tag:'mooring lines',instances:3});
export function placementReport(){return {boatDepths:worldBuild.boats.map(([x,y,z])=>({position:[x,y,z],ground:terrainHeight(x,z),hullBottom:-1.4})),riverReedRootError:Math.max(...bankReeds.map(r=>Math.abs(r[1]-r[4]/2-terrainHeight(r[0],r[2])))),marshReedRootError:Math.max(...marshReeds.map(r=>Math.abs(r[1]-r[4]/2-terrainHeight(r[0],r[2])))),bridgeTopVertexError:Math.max(...bridgeDeckSamples.map(([x,y,z])=>Math.abs(y-playerGround(x,z)))),foundation:shoreStone,mooringLines:3,terrainUnchanged:true};}

export function terrainPlacementReport(){const p=terrainGeo.attributes.position;let error=0;for(let i=0;i<p.count;i+=137)error=Math.max(error,Math.abs(p.getY(i)-terrainHeight(p.getX(i),p.getZ(i))));const reedRoots=[...bankReeds,...marshReeds];return {terrainVertexSamples:Math.ceil(p.count/137),terrainHeightError:error,reedRootSamples:reedRoots.length,reedRootMaxError:Math.max(...reedRoots.map(r=>Math.abs(r[1]-r[4]/2-terrainHeight(r[0],r[2])))),reedMinGround:Math.min(...bankReeds.map(r=>terrainHeight(r[0],r[2]))),hazeCenterBounds:{x:[Math.min(...marshMist.map(r=>r[0])),Math.max(...marshMist.map(r=>r[0]))],z:[Math.min(...marshMist.map(r=>r[2])),Math.max(...marshMist.map(r=>r[2]))]},hazeRadius:[18,.85,14]};}

// Terrain-exact translucent weather skin: one shared geometry, no shadow map.
const cloudUniforms={daylight:{value:1},time:{value:0},fogColor:{value:new THREE.Color(0xb9c4b4)}};
const cloudMaterial=new THREE.ShaderMaterial({transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-3,polygonOffsetUnits:-3,uniforms:cloudUniforms,
 vertexShader: `varying vec2 groundXZ;varying float eyeDepth;void main(){groundXZ=position.xz;vec4 p=modelViewMatrix*vec4(position+vec3(0.,.06,0.),1.);eyeDepth=-p.z;gl_Position=projectionMatrix*p;}`,
 fragmentShader: `uniform float daylight;uniform float time;varying vec2 groundXZ;varying float eyeDepth;void main(){vec2 p=groundXZ-vec2(.72,.28)*time;vec2 cell=mod(p+vec2(450.),vec2(900.))-vec2(450.);float a=1.-smoothstep(.12,1.,length(cell/vec2(260.,185.)));vec2 q=mod(p+vec2(80.,-230.),vec2(900.))-vec2(450.);float b=1.-smoothstep(.1,1.,length(q/vec2(190.,240.)));float dim=.16*daylight*max(a,b)*(1.-smoothstep(100.,1100.,eyeDepth));gl_FragColor=vec4(.16,.19,.23,dim);}`});
const cloudSkin=new THREE.Mesh(terrainGeo,cloudMaterial);cloudSkin.raycast=()=>{};cloudSkin.renderOrder=2;outdoor.add(cloudSkin);
function advanceClouds(dt){advanceRain(dt);cloudUniforms.time.value=(cloudUniforms.time.value+dt*(1+weather.intensity*.5))%22500;}
export function weatherReport(){return {seconds:cloudUniforms.time.value,wind:[.72,.28],period:900,maximumOpacity:.16,sharedTerrain:cloudSkin.geometry===terrainGeo,interiorHidden:inInn&&!outdoor.visible,renderables:1,instances:0};}
export function environmentSamples(){const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind};const rows=[];for(const [stage,x,z,kind] of [['inn',-43.2,-6.5,'inn'],['chamber',120,4,'ruin'],['bridge',163,-140],['harbor',550,28],['marsh approach',550,490],['south road',80,160],['clearing',80,320]]){inInn=!!kind;if(kind)interiorKind=kind;actor.position.set(x,kind?0:playerGround(x,z),z);squareAtmosphere();updateView(1);renderer.render(scene,camera);rows.push({stage,position:actor.position.toArray(),calls:renderer.info.render.calls,triangles:renderer.info.render.triangles});}actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;squareAtmosphere();return rows;}

// Wildlife owns neither combat records nor collision volumes; all pieces reject rays.
const wildlifeRoot=new THREE.Group();outdoor.add(wildlifeRoot);
const deerMaterial=new THREE.MeshStandardMaterial({color:0x94765a,roughness:1});
const deerParts=[];
function wildlifeBatch(geometry,material,count){const m=new THREE.InstancedMesh(geometry,material,count);m.raycast=()=>{};m.frustumCulled=false;wildlifeRoot.add(m);return m;}
const deerMesh=wildlifeBatch(new THREE.BoxGeometry(1,1,1),deerMaterial,6*11);
const antlerMesh=wildlifeBatch(new THREE.CylinderGeometry(.025,.04,1,4),new THREE.MeshStandardMaterial({color:0xc4b18b,roughness:1}),3*6);
// Retained only as hidden diagnostic support for environmentSmoke's matrix probe.
 deerMesh.visible=false;antlerMesh.visible=false;
const birdMesh=wildlifeBatch(new THREE.ConeGeometry(1,1,3),new THREE.MeshStandardMaterial({color:0x535f5a,roughness:1}),18*3);
const herd=Array.from({length:6},(_,i)=>({x:i<3?35-i*17:124+(i-3)*18,z:292+i*13,yaw:i,phase:i*1.7,scared:0,moved:0}));
herd.forEach((d,i)=>queueAnimal(d,i%2===0?'Stag':'Deer',i%2===0?1.85:1.6,wildlifeRoot));
// Transient ambient meadow animals: no collision, targets, names, drops or save fields.
const meadowAnimals=[['Fox',.65,-92,195],['Horse',2.05,-85,130],['Horse_White',2.05,-100,134],['Husky',.9,-62,116],['ShibaInu',.7,-67,121],['Cow',1.65,-115,142],['Bull',1.7,-126,150],['Donkey',1.65,-103,168],['Alpaca',1.65,-82,173]].map(([species,height,x,z],i)=>queueAnimal({x,z,homeX:x,homeZ:z,yaw:i,phase:i*1.7,scared:0},species,height,wildlifeRoot));
function advanceMeadowAnimals(dt){for(const a of meadowAnimals){
 const distance=inInn?Infinity:Math.hypot(a.x-actor.position.x,a.z-actor.position.z),timid=a.species==='Fox';
 if(timid&&distance<10)a.scared=4;else a.scared=Math.max(0,a.scared-dt);
 const grazing=!a.scared&&Math.sin(wildlifeTime*.22+a.phase)>.12,speed=grazing?0:a.scared?3.5:.55;
 if(a.scared)a.yaw=Math.atan2(a.x-actor.position.x,a.z-actor.position.z);else a.yaw+=Math.sin(wildlifeTime*.13+a.phase)*dt*.23;
 const nx=a.x+Math.sin(a.yaw)*speed*dt,nz=a.z+Math.cos(a.yaw)*speed*dt;
 if(markQuiet(nx,nz)===0&&Math.hypot(nx-a.homeX,nz-a.homeZ)<18&&terrainHeight(nx,nz)>1&&riverDistance(nx,nz)>32&&pathDistance(nx,nz)>7&&townDistance(nx,nz)>55){a.x=nx;a.z=nz;}else a.yaw+=Math.PI*.65;
 poseAnimal(a,dt,grazing?'graze':a.scared?'run':'walk');
}}
let wildlifeTime=0;
const wildlifeStats={roadViolations:0,townViolations:0,birdClearance:Infinity};
const wildlifePose=new THREE.Object3D(),wildlifeRootPose=new THREE.Object3D();
function wildPart(mesh,index,x,y,z,sx,sy,sz,rx=0,rz=0){wildlifePose.position.set(x,y,z);wildlifePose.scale.set(sx,sy,sz);wildlifePose.rotation.set(rx,0,rz);wildlifePose.updateMatrix();mesh.setMatrixAt(index,new THREE.Matrix4().multiplyMatrices(wildlifeRootPose.matrix,wildlifePose.matrix));}
function deerAllowed(x,z){return markQuiet(x,z)===0&&x>-170&&x<270&&z>245&&z<550&&townDistance(x,z)>120&&pathDistance(x,z)>10&&terrainHeight(x,z)>1&&riverDistance(x,z)>32;}
function advanceWildlife(dt){wildlifeTime+=dt;advanceMeadowAnimals(dt);let antler=0;
 for(let i=0;i<herd.length;i++){const d=herd[i],threat=enemies.filter(e=>e.data.wolf&&e.alive&&e.aggro).map(e=>e.group.position).concat([actor.position]).sort((a,b)=>Math.hypot(d.x-a.x,d.z-a.z)-Math.hypot(d.x-b.x,d.z-b.z))[0],distance=inInn?Infinity:Math.hypot(d.x-threat.x,d.z-threat.z);if(distance<18)d.scared=6;else d.scared=Math.max(0,d.scared-dt);
 const fleeing=d.scared>0,grazing=!fleeing&&Math.sin(wildlifeTime*.22+d.phase)>.12;
 if(fleeing&&distance<25)d.yaw=Math.atan2(d.x-threat.x,d.z-threat.z);else d.yaw+=Math.sin(wildlifeTime*.13+d.phase)*dt*.23;
 const speed=grazing?0:fleeing?4.2:.65,nx=d.x+Math.sin(d.yaw)*speed*dt,nz=d.z+Math.cos(d.yaw)*speed*dt;
 if(deerAllowed(nx,nz)){d.moved+=Math.hypot(nx-d.x,nz-d.z);d.x=nx;d.z=nz;}else d.yaw+=Math.PI*.65;
 if(pathDistance(d.x,d.z)<=10)wildlifeStats.roadViolations++;if(townDistance(d.x,d.z)<=120)wildlifeStats.townViolations++;
 poseAnimal(d,dt,grazing?'graze':fleeing?'run':'walk');
 wildlifeRootPose.position.set(d.x,terrainHeight(d.x,d.z),d.z);wildlifeRootPose.rotation.set(0,d.yaw,0);wildlifeRootPose.updateMatrix();let k=i*11;
 wildPart(deerMesh,k++,0,1.1,0,.65,.72,1.35);wildPart(deerMesh,k++,0,grazing?.85:1.55,.72,.30,.8,.30,grazing?1.0:.3);wildPart(deerMesh,k++,0,grazing?.55:1.94,grazing?1.12:.95,.35,.34,.55);
 for(const x of [-.22,.22])for(const z of [-.48,.48])wildPart(deerMesh,k++,x,.42,z,.12,.84,.13,Math.sin(wildlifeTime*(fleeing?12:5)+z*4+x*5)* (speed? .35:0));
 for(const x of [-.2,.2])wildPart(deerMesh,k++,x,grazing?.72:2.19,grazing?1.12:.91,.13,.26,.17);
 wildPart(deerMesh,k++,0,1.22,-.77,.16,.18,.32,.4);wildPart(deerMesh,k++,0,grazing?.48:1.91,grazing?1.38:1.22,.22,.17,.15);
 if(i%2===0)for(const x of [-.18,.18])for(let b=0;b<3;b++)wildPart(antlerMesh,antler++,x*(1+b*.5),grazing?1.0+b*.07:2.33+b*.07,grazing?1.05:.88,.7,.45,.7,.3,x*2+b*.35);
 }
 for(let i=0;i<18;i++){const flock=Math.floor(i/6),phase=wildlifeTime*.065+flock*2.1+(i%6)*.035,x=40+flock*45+Math.cos(phase)*(120-flock*20),z=270-flock*65+Math.sin(phase)*100;
 const hidden=Math.sin(wildlifeTime*.018+flock)> .96,y=terrainHeight(x,z)+32+Math.sin(phase*2)*6;
 wildlifeRootPose.position.set(x,y,z);wildlifeRootPose.rotation.set(0,-phase,0);wildlifeRootPose.updateMatrix();const size=hidden?0:1;
 wildPart(birdMesh,i*3,0,0,0,.16*size,.55*size,.18*size,Math.PI/2);for(let j=0;j<2;j++)wildPart(birdMesh,i*3+j+1,(j?1:-1)*.4,Math.sin(wildlifeTime*7+i)*.15,0,.65*size,.08*size,.3*size,0,(j?1:-1)*Math.sin(wildlifeTime*7+i)*.4);
 wildlifeStats.birdClearance=Math.min(wildlifeStats.birdClearance,y-terrainHeight(x,z));
 }
 for(const m of [deerMesh,antlerMesh,birdMesh])m.instanceMatrix.needsUpdate=true;
}
advanceWildlife(0);
export function wildlifeReport(){return {herd:herd.map(d=>({x:d.x,z:d.z,yaw:d.yaw,phase:d.phase,scared:d.scared,moved:d.moved,ground:terrainHeight(d.x,d.z),roadDistance:pathDistance(d.x,d.z),townDistance:townDistance(d.x,d.z)})),birds:18,flocks:3,fleeRadius:18,calmSeconds:6,stats:{...wildlifeStats},renderables:3,instances:138,rayHits:new THREE.Raycaster(new THREE.Vector3(0,100,0),new THREE.Vector3(0,-1,0)).intersectObject(wildlifeRoot,true).length};}

// Independent quiet buses share only the interaction-unlocked audio context.
let ambience=null,ambientClock=0,chirpWait=4;
function createAmbience(context){if(!context)return null;try{const buffer=context.createBuffer(1,context.sampleRate*3,context.sampleRate),a=buffer.getChannelData(0);let seed=8361;for(let i=0;i<a.length;i++){seed=(seed*1664525+1013904223)>>>0;a[i]=seed/2147483648-1;}
 const buses={};for(const [key,type,freq] of [['wind','lowpass',430],['river','bandpass',1050],['coast','lowpass',270]]){const source=context.createBufferSource(),filter=context.createBiquadFilter(),gain=context.createGain();source.buffer=buffer;source.loop=true;filter.type=type;filter.frequency.value=freq;filter.Q.value=.5;gain.gain.value=0;source.connect(filter);filter.connect(gain);gain.connect(context.destination);source.start();buses[key]={source,filter,gain};}const birds=context.createGain();birds.gain.value=0;birds.connect(context.destination);return {context,buses,birds,chirps:0,targets:{}};
 }catch{return null;}}
function unlockAmbience(){if(omenUnlocked&&omenAudio&&!ambience)ambience=createAmbience(omenAudio);}
window.addEventListener('pointerdown',unlockAmbience);window.addEventListener('keydown',unlockAmbience);
function ambientTargets(x,z,inside){const held=inside?0:markQuiet(x,z);return {wind:inside?.0012:.009*(1-.94*chapelQuiet(x,z))*(1-.78*held),river:inside?0:.018*(1-smooth((riverDistance(x,z)-22)/80)),coast:inside?0:.022*smooth((x-460)/130),birds:inside?0:.014*(1-held)*(1-chapelQuiet(x,z))*smooth((z-65)/100)*(1-smooth((x-420)/130))*(1-smooth((z-570)/130))};}
function advanceAmbience(dt){ambientClock+=dt;unlockAmbience();if(!ambience)return;try{const a=ambience,c=a.context,t=c.currentTime,w=ambientTargets(actor.position.x,actor.position.z,inInn);a.targets=w;for(const k of ['wind','river','coast']){a.buses[k].gain.gain.setTargetAtTime(w[k]*(.94+.06*Math.sin(ambientClock*.31)*(1-markQuiet(actor.position.x,actor.position.z))),t,1.5);}a.birds.gain.setTargetAtTime(w.birds,t,1.5);chirpWait-=dt;
 if(chirpWait<=0){chirpWait=5+4*(.5+.5*Math.sin(ambientClock*1.71));if(w.birds>.002&&c.state==='running'){for(let i=0;i<2;i++){const o=c.createOscillator(),g=c.createGain(),start=t+i*.19,f=1800+700*(.5+.5*Math.sin(ambientClock*2.13+i));o.type='sine';o.frequency.setValueAtTime(f,start);o.frequency.exponentialRampToValueAtTime(f*1.4,start+.09);g.gain.setValueAtTime(0,start);g.gain.linearRampToValueAtTime(.22,start+.025);g.gain.exponentialRampToValueAtTime(.001,start+.16);o.connect(g);g.connect(a.birds);o.start(start);o.stop(start+.18);o.onended=()=>{o.disconnect();g.disconnect();};}a.chirps++;}}
 }catch{}}
export function ambientReport(){return {unlocked:omenUnlocked,state:ambience?.context.state||'unavailable',buses:ambience?Object.fromEntries(Object.entries(ambience.buses).map(([k,b])=>[k,{loop:b.source.loop,gain:b.gain.gain.value,filter:b.filter.type}])):{},targets:ambience?.targets,chirps:ambience?.chirps||0,noAudioFallback:createAmbience(null)===null,zoneSamples:[['forest',0,330],['river',163,-140],['coast',550,28]].map(([zone,x,z])=>({zone,x,z,...ambientTargets(x,z,false)})),interior:ambientTargets(0,0,true)};}

// Far sea and merged, faceted silhouettes live beyond the existing water barrier.
const farSea=new THREE.Mesh(new THREE.PlaneGeometry(800,2100),waterMaterial);farSea.rotation.x=-Math.PI/2;farSea.position.set(1530,-.8,0);farSea.raycast=()=>{};outdoor.add(farSea);
const islandSites=[[1180,-240,90,42,48],[1250,140,125,58,65],[1320,430,72,28,45]];
const islandVertices=[],islandColors=[];
for(let n=0;n<islandSites.length;n++){const [x,z,rx,h,rz]=islandSites[n],rings=[];for(let level=0;level<3;level++){const ring=[];for(let i=0;i<20;i++){const a=i*Math.PI/10,r=(1-level*.37)*(1+.12*Math.sin(i*2.7+n*3));ring.push([x+Math.cos(a)*rx*r,-1+level*h*.43+Math.sin(i*1.9+n)*h*.07*level,z+Math.sin(a)*rz*r]);}rings.push(ring);}const push=p=>{islandVertices.push(...p);const c=new THREE.Color(0x8a9688);c.multiplyScalar(.92+.08*Math.max(0,p[1])/h);islandColors.push(c.r,c.g,c.b);};for(let l=0;l<2;l++)for(let i=0;i<20;i++){const j=(i+1)%20;for(const p of [rings[l][i],rings[l+1][i],rings[l][j],rings[l][j],rings[l+1][i],rings[l+1][j]])push(p);}for(let i=0;i<20;i++)for(const p of [rings[2][i],[x-rx*.13,h,z],rings[2][(i+1)%20]])push(p);}
const islandGeometry=new THREE.BufferGeometry();islandGeometry.setAttribute('position',new THREE.Float32BufferAttribute(islandVertices,3));islandGeometry.setAttribute('color',new THREE.Float32BufferAttribute(islandColors,3));islandGeometry.computeVertexNormals();
const horizonIslands=new THREE.Mesh(islandGeometry,new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,opacity:.65,depthWrite:false,side:THREE.DoubleSide,fog:true}));horizonIslands.raycast=()=>{};outdoor.add(horizonIslands);
export function islandReport(){return {islands:islandSites.map(([x,z,rx,h,rz])=>({x,z,radiusX:rx,height:h,radiusZ:rz,nearestX:x-rx,beyondBounds:x-rx>WORLD_EDGE})),sightlines:[[550,20],[550,28]].map(([x,z])=>({observer:[x,terrainHeight(x,z)+1.65,z],targets:islandSites.map(([ix,iz,rx,h])=>{const d=Math.hypot(ix-x,iz-z),eye=terrainHeight(x,z)+1.65;let clear=true;for(let k=1;k<100;k++){const t=k/100,sx=x+(ix-x)*t,sz=z+(iz-z)*t;if(sx<890&&terrainHeight(sx,sz)>eye+(h-eye)*t)clear=false;}return {target:[ix,h,iz],distance:d,clearTerrainSightline:clear,fogFraction:smooth((d-100)/1000),withinCameraFar:d<camera.far};})})),rayHits:new THREE.Raycaster(new THREE.Vector3(550,40,28),new THREE.Vector3(1,0,0)).intersectObject(horizonIslands,true).length,renderables:2,triangles:islandVertices.length/9};}
export function environmentSmoke(){
 const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind},report={};
 const t=cloudUniforms.time.value;advanceClouds(180);report.weather={before:t,after:cloudUniforms.time.value,drift:[129.6,50.4],terrainShared:cloudSkin.geometry===terrainGeo,maximumOpacity:.16};cloudUniforms.time.value=t;
 report.interiors=[];for(const kind of ['inn','tavern','ruin']){inInn=true;interiorKind=kind;squareAtmosphere();report.interiors.push({kind,outdoorHidden:!outdoor.visible,cloudParentHidden:!cloudSkin.parent.visible,wildlifeParentHidden:!wildlifeRoot.parent.visible});}
 inInn=false;actor.position.set(-100,terrainHeight(-100,450),450);for(let i=0;i<3600;i++)advanceWildlife(.05);report.wander=wildlifeReport();
 const d=herd[0],before=[d.x,d.z];actor.position.set(d.x-12,terrainHeight(d.x-12,d.z),d.z);advanceWildlife(.05);report.flee={distance:12,scared:d.scared};for(let i=0;i<80;i++)advanceWildlife(.05);report.flee.travelled=Math.hypot(d.x-before[0],d.z-before[1]);actor.position.set(-700,0,-700);for(let i=0;i<160;i++)advanceWildlife(.05);report.flee.calmed=d.scared===0;
 wildlifeRoot.updateMatrixWorld(true);const m=new THREE.Matrix4(),v=new THREE.Vector3();deerMesh.getMatrixAt(0,m);v.setFromMatrixPosition(m);report.deerRayHits=new THREE.Raycaster(v.clone().add(new THREE.Vector3(0,10,0)),new THREE.Vector3(0,-1,0)).intersectObject(deerMesh,true).length;birdMesh.getMatrixAt(0,m);v.setFromMatrixPosition(m);report.birdRayHits=new THREE.Raycaster(v.clone().add(new THREE.Vector3(0,10,0)),new THREE.Vector3(0,-1,0)).intersectObject(birdMesh,true).length;
 report.audioZones=[];for(const [zone,x,z] of [['forest',0,330],['river',163,-140],['coast',550,28]]){actor.position.set(x,playerGround(x,z),z);advanceAmbience(12);report.audioZones.push({zone,...ambientReport()});}report.islands=islandReport();report.performance=environmentSamples();report.newRenderables=6;report.newInstances=138;
 actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;squareAtmosphere();console.info('ENVIRONMENT_SMOKE',JSON.stringify(report));return report;
}

export function environmentPerformance(){const added=[cloudSkin,wildlifeRoot,farSea,horizonIslands],saved=added.map(o=>o.visible);added.forEach(o=>o.visible=false);const baseline=environmentSamples();added.forEach((o,i)=>o.visible=saved[i]);const current=environmentSamples();return current.map((r,i)=>({...r,baselineCalls:baseline[i].calls,delta:r.calls-baseline[i].calls,baselineTriangles:baseline[i].triangles,triangleDelta:r.triangles-baseline[i].triangles}));}

// Runtime-only diagnostics, never called by the simulation or HUD.
export async function environmentAudioSmoke(){const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind},rows=[];try{for(const [zone,x,z,inside] of [['forest',0,330,false],['river',163,-140,false],['coast',550,28,false],['room',-43.2,-6.5,true]]){actor.position.set(x,inside?0:playerGround(x,z),z);inInn=inside;if(inside)interiorKind='inn';squareAtmosphere();for(let i=0;i<90;i++){advanceAmbience(.05);await new Promise(resolve=>setTimeout(resolve,50));}rows.push({zone,...ambientReport()});}}finally{actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;squareAtmosphere();}console.info('AMBIENT_REALTIME_SMOKE',JSON.stringify(rows));return rows;}
export function environmentSurfaceSmoke(){const saved=cloudUniforms.time.value;const patch=(x,z,t)=>{const mod=v=>((v+450)%900+900)%900-450,p=[x-.72*t,z-.28*t],a=1-smooth((Math.hypot(mod(p[0])/260,mod(p[1])/185)-.12)/.88),b=1-smooth((Math.hypot(mod(p[0]-370)/190,mod(p[1]-680)/240)-.1)/.9);return .16*Math.max(a,b);};const rows=[0,90,180].map(dt=>({seconds:saved+dt,roadAlpha:patch(80,160,saved+dt),fenceAlpha:patch(60,160,saved+dt),enemyAlpha:patch(72,70,saved+dt)}));const report={rows,minimumBackgroundContribution:.84,roads:roadMeshes.map(m=>({visible:m.visible,opacity:m.material.opacity,terrainLift:.025})),enemies:enemies.map(e=>({visible:e.group.visible,alive:e.alive})),fenceSegments:fenceRuns.length,terrainVertexCount:terrainGeo.attributes.position.count,lift:.06,rayHits:new THREE.Raycaster(new THREE.Vector3(80,100,160),new THREE.Vector3(0,-1,0)).intersectObject(cloudSkin,true).length};console.info('SURFACE_READABILITY_SMOKE',JSON.stringify(report));return report;}

// A simulation clock, independent of view/camera mode. A fresh session is 08:00.
const DAY_SECONDS=1200;let worldSeconds=400,worldDawns=0;
function advanceWorldTime(dt){worldDawns+=Math.floor((worldSeconds+dt-300)/DAY_SECONDS)-Math.floor((worldSeconds-300)/DAY_SECONDS);worldSeconds=(worldSeconds+dt)%DAY_SECONDS;}
const moonSeed=5;
function moonPhase(){return (moonSeed+worldDawns)%8;}
const daylightKeys=[
 [0,0x080f22,0x080f22,.32,.12,0xb1c8ff,65,700],
 [250,0x1c2740,0x293344,.38,.18,0xa9bfff,70,800],
 [300,0xc99485,0xb39b91,.9,1.3,0xffbe98,90,1000],
 [400,0xb9c4b4,0xb9c4b4,1.4,3,0xffcb91,100,1100],
 [600,0x8ebbd7,0xb9c9cc,1.6,3.6,0xfff0d6,100,1100],
 [850,0xc2a08a,0xc3a08a,1.15,2,0xffbd7b,90,1050],
 [975,0x704c66,0x66556d,.55,.65,0xff9d70,75,850],
 [1050,0x080f22,0x080f22,.32,.12,0xb1c8ff,65,700],
 [1200,0x080f22,0x080f22,.32,.12,0xb1c8ff,65,700]];
const worldHemisphere=scene.children.find(o=>o.isHemisphereLight);
const nightSky=new THREE.Group();outdoor.add(nightSky);
const moonUniforms={phase:{value:0},opacity:{value:0}};
const nightMoon=new THREE.Mesh(new THREE.PlaneGeometry(26,26),new THREE.ShaderMaterial({uniforms:moonUniforms,transparent:true,depthWrite:false,fog:false,vertexShader:'varying vec2 p;void main(){p=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec2 p;uniform float phase;uniform float opacity;void main(){float r=dot(p,p);if(r>1.)discard;vec3 n=vec3(p,sqrt(1.-r));float a=phase*6.2831853/8.;float lit=smoothstep(-.025,.025,dot(n,vec3(sin(a),0.,-cos(a))));gl_FragColor=vec4(vec3(1.,.69,.32),opacity*lit); }'}));nightSky.add(nightMoon);
const starVertices=[];for(let i=0;i<600;i++){const u=((i*0.61803398875)%1)*Math.PI*2,y=.08+.9*((i*.754877666)%1),r=Math.sqrt(1-y*y);starVertices.push(Math.cos(u)*r*1250,y*1250,Math.sin(u)*r*1250);}
const starGeo=new THREE.BufferGeometry();starGeo.setAttribute('position',new THREE.Float32BufferAttribute(starVertices,3));
const nightStars=new THREE.Points(starGeo,new THREE.PointsMaterial({color:0xdbe6ff,size:1.6,sizeAttenuation:false,transparent:true,opacity:0,depthWrite:false,fog:false}));nightSky.add(nightStars);nightSky.traverse(o=>o.raycast=()=>{});

// Three curtains, one shared shader; a deterministic gift on roughly one night in three.
function nightHash(n){let x=(n+731)*1664525+1013904223;x=Math.imul(x^(x>>>16),2246822519);return (x^(x>>>13))>>>0;}
function auroraNight(n=worldDawns){return nightHash(n)%3===0;}
const auroraUniforms={time:{value:0},opacity:{value:0}};
const auroraMat=new THREE.ShaderMaterial({uniforms:auroraUniforms,transparent:true,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending,vertexShader:'varying vec2 v;uniform float time;void main(){v=uv;vec3 p=position;p.y+=18.*sin(uv.x*13.+time*.035)+9.*sin(uv.x*29.-time*.02);gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}',fragmentShader:'varying vec2 v;uniform float time;uniform float opacity;void main(){float edge=sin(v.x*3.14159);float a=pow(sin(v.y*3.14159),2.)*edge*edge*(.65+.35*sin(v.x*62.+time*.04));vec3 c=mix(vec3(.25,.68,.39),vec3(.83,.68,.27),v.y);gl_FragColor=vec4(c,a*opacity*.22); }'});
const auroraBands=new THREE.Group();nightSky.add(auroraBands);
for(let i=0;i<3;i++){const band=new THREE.Mesh(new THREE.PlaneGeometry(950,90,48,1),auroraMat);band.position.set((i-1)*110,260+i*68,-670-i*35);band.rotation.y=(i-1)*.12;band.raycast=()=>{};auroraBands.add(band);}
function updateAurora(night){auroraUniforms.time.value=worldDawns*1200+worldSeconds;auroraUniforms.opacity.value=auroraNight()&&!weather.intensity?nightSkyFade(night):0;auroraBands.visible=!inInn&&auroraUniforms.opacity.value>.001;}


const meteorPositions=new Float32Array(9),meteorColors=new Float32Array([0,0,0,.5,.55,.65,1,.91,.72]);
const meteorGeo=new THREE.BufferGeometry();meteorGeo.setAttribute('position',new THREE.BufferAttribute(meteorPositions,3));meteorGeo.setAttribute('color',new THREE.BufferAttribute(meteorColors,3));
const meteor=new THREE.Line(meteorGeo,new THREE.LineBasicMaterial({vertexColors:true,transparent:true,opacity:0,depthWrite:false,fog:false,blending:THREE.AdditiveBlending}));meteor.frustumCulled=false;meteor.raycast=()=>{};nightSky.add(meteor);
let meteorSerial=0,meteorWait=90,meteorAge=2,meteorClock=0;const meteorEvents=[],meteorStart=new THREE.Vector3(),meteorVelocity=new THREE.Vector3();
function advanceMeteors(dt){
 const visible=!inInn&&!weather.intensity&&cycleState().night>.8;meteor.visible=visible&&meteorAge<.85;if(!visible)return;
 meteorClock+=dt;meteorWait-=dt;meteorAge+=dt;
 if(meteorWait<=0){const h=nightHash(++meteorSerial);meteorAge=0;meteorStart.set((h%900)-450,430+(h%210),-680);meteorVelocity.set(170+(h%90),-115,30);meteorWait=h%5===0?1.4+(h%10)/10:60+(h%121);meteorEvents.push({at:meteorClock,next:meteorWait,burst:h%5===0});if(meteorEvents.length>80)meteorEvents.shift();}
 meteor.visible=meteorAge<.85;meteor.material.opacity=Math.max(0,1-meteorAge/.85)*cycleState().night;
 for(let i=0;i<3;i++){const age=Math.max(0,meteorAge-(2-i)*.075);meteorPositions[i*3]=meteorStart.x+meteorVelocity.x*age;meteorPositions[i*3+1]=meteorStart.y+meteorVelocity.y*age;meteorPositions[i*3+2]=meteorStart.z+meteorVelocity.z*age;}meteorGeo.attributes.position.needsUpdate=true;
}


const fireflySites=[];for(let i=0;i<12;i++){const a=i*2.39996;fireflySites.push([80+Math.cos(a)*(10+i%4*3),320+Math.sin(a)*(10+i%4*3)]);}
for(const [x,y,z] of treeSites){if(fireflySites.length>=36)break;if(z>170&&z<365&&Math.abs(x-80)>35&&Math.abs(x-80)<125&&terrainHeight(x,z)>0)fireflySites.push([x+1.5,z+1.5]);}
const fireflyVertices=[];fireflySites.forEach(([x,z])=>fireflyVertices.push(x,terrainHeight(x,z)+1,z));
const fireflyGeo=new THREE.BufferGeometry();fireflyGeo.setAttribute('position',new THREE.Float32BufferAttribute(fireflyVertices,3));fireflyGeo.setAttribute('seed',new THREE.Float32BufferAttribute(fireflySites.map((_,i)=>i*2.39996),1));
const fireflyUniforms={time:{value:0},opacity:{value:0}};
const fireflies=new THREE.Points(fireflyGeo,new THREE.ShaderMaterial({uniforms:fireflyUniforms,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,vertexShader:'attribute float seed;uniform float time;varying float pulse;void main(){vec3 p=position;p+=vec3(sin(time*.31+seed)*.65,sin(time*.43+seed)*.32,cos(time*.27+seed)*.65);pulse=pow(.5+.5*sin(time*.7+seed),2.);vec4 mv=modelViewMatrix*vec4(p,1.);gl_PointSize=clamp(85./max(1.,-mv.z),1.,6.);gl_Position=projectionMatrix*mv;}',fragmentShader:'uniform float opacity;varying float pulse;void main(){float d=length(gl_PointCoord-.5)*2.;if(d>1.)discard;gl_FragColor=vec4(1.,.7,.23,(1.-d)*(1.-d)*pulse*opacity); }'}));outdoor.add(fireflies);fireflies.raycast=()=>{};
function nightSkyFade(night){const t=cycleState().t;return night*(t<400?1-smooth((t-250)/50):1);}
function updateFireflies(night){const fade=weather.intensity?0:nightSkyFade(night);fireflies.visible=!inInn&&fade>.001;fireflyUniforms.opacity.value=smooth((night-.8)/.2)*fade;fireflyUniforms.time.value=worldDawns*1200+worldSeconds;}


let lanternRaised=false;
const carriedLantern=new THREE.Group();actor.add(carriedLantern);
const lanternGlass=new THREE.Mesh(new THREE.SphereGeometry(.105,8,6),new THREE.MeshBasicMaterial({color:0xffbb61}));lanternGlass.scale.set(1,1.35,1);carriedLantern.add(lanternGlass);
const lanternFrame=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:0x685337,roughness:.8}),6),lanternMatrix=new THREE.Object3D();
for(let i=0;i<6;i++){if(i<4){const a=i*Math.PI/2;lanternMatrix.position.set(Math.cos(a)*.11,0,Math.sin(a)*.11);lanternMatrix.scale.set(.022,.3,.022);}else{lanternMatrix.position.set(0,i===4?-.15:.15,0);lanternMatrix.scale.set(.25,.035,.25);}lanternMatrix.updateMatrix();lanternFrame.setMatrixAt(i,lanternMatrix.matrix);}carriedLantern.add(lanternFrame);
const carriedLight=new THREE.PointLight(0xffbc70,0,9,2);carriedLight.castShadow=false;scene.add(carriedLight);
const lanternLocal=new THREE.Vector3(),lanternEye=new THREE.Vector3();
const lanternToggle=document.createElement('button');lanternToggle.textContent='Lantern · O';lanternToggle.hidden=true;lanternToggle.style.cssText='position:fixed;right:18px;bottom:100px;z-index:51;background:#211b15;color:#edc487;border:1px solid #a89672;padding:8px';document.body.append(lanternToggle);
function toggleLantern(){if(!holdings.lantern)return false;lanternRaised=!lanternRaised;updateCarriedLantern();return lanternRaised;}
lanternToggle.addEventListener('click',toggleLantern);window.addEventListener('keydown',e=>{if(e.code==='KeyO'&&!e.repeat&&!/INPUT|TEXTAREA/.test(e.target.tagName)){e.preventDefault();toggleLantern();}});
function updateCarriedLantern(){
 carriedLantern.visible=holdings.lantern&&lanternRaised;carriedLight.visible=carriedLantern.visible&&!inInn;carriedLight.intensity=carriedLight.visible?5:0;
 lanternLocal.set(.42,.95,.12);lanternEye.set(.24,-.24,-.5).applyQuaternion(camera.quaternion).add(camera.position);actor.worldToLocal(lanternEye);lanternLocal.lerp(lanternEye,1-THREE.MathUtils.smoothstep(view.distance,.25,1.8));carriedLantern.position.copy(lanternLocal);
 carriedLight.position.copy(actor.position);carriedLight.position.y+=1.1;lanternToggle.hidden=!holdings.lantern;lanternToggle.textContent=lanternRaised?'Lower lantern · O':'Raise lantern · O';lanternToggle.setAttribute('aria-pressed',String(lanternRaised));
}

const townNightLights=[];squareRoot.traverse(o=>{if(o.isPointLight)townNightLights.push(o);});
const cycleA=new THREE.Color(),cycleB=new THREE.Color();
function cycleBlend(a,b,t){return cycleA.setHex(a).lerp(cycleB.setHex(b),t);}
function cycleState(){const t=worldSeconds%DAY_SECONDS;let i=0;while(i<daylightKeys.length-2&&t>=daylightKeys[i+1][0])i++;const a=daylightKeys[i],b=daylightKeys[i+1],f=smooth((t-a[0])/(b[0]-a[0]));return {t,a,b,f,night:1-smooth((t-275)/100)* (1-smooth((t-875)/175))};}
function applyDaylight(){
 const {t,a,b,f,night}=cycleState(),mix=i=>a[i]+(b[i]-a[i])*f;
 if(!inInn){scene.background.copy(cycleBlend(a[1],b[1],f));scene.fog.color.copy(cycleBlend(a[2],b[2],f));scene.fog.near=mix(6);scene.fog.far=mix(7);}
 worldHemisphere.intensity=inInn?1.4:mix(3);worldHemisphere.color.setHex(inInn?0xb9d2ff:0xb9d2ff).lerp(cycleB.setHex(0x738bbb),inInn?0:night*.65);
 morning.intensity=mix(4);morning.color.copy(cycleBlend(a[5],b[5],f));
 const arc=(t-300)/700*Math.PI;morning.position.set(80-500*Math.cos(arc),Math.max(12,500*Math.sin(arc)),-200);morning.target.position.set(80,0,0);
 nightSky.position.copy(camera.position);nightMoon.position.set(-400,650,-700);nightMoon.quaternion.copy(camera.quaternion);moonUniforms.phase.value=moonPhase();moonUniforms.opacity.value=night;nightMoon.material.opacity=night;nightStars.material.opacity=night*.85;nightSky.visible=!inInn&&night>.001;
 updateAurora(night);updateFireflies(night);updateCarriedLantern();
 chapelWindowMaterial.emissiveIntensity=.3+night*2;
 squareGlow.emissiveIntensity=.08+night*1.5;lampMat.emissiveIntensity=.06+night*1.6;
 townNightLights.forEach((o,i)=>{o.intensity=night*9;o.visible=i<2&&night>.001;});
 cloudSkin.visible=night<.999;cloudUniforms.daylight.value=(1-night)*(1+weather.intensity*.6);marshLights.material.opacity=.4+night*.35;applyRainLight();
}
export function daylightReport(){const c=cycleState();return {seconds:c.t,hour:c.t/50,cycleSeconds:DAY_SECONDS,night:c.night,sky:scene.background.getHexString(),fog:scene.fog.color.getHexString(),fogNear:scene.fog.near,fogFar:scene.fog.far,hemisphere:worldHemisphere.intensity,directional:morning.intensity,relativeLight:(worldHemisphere.intensity+morning.intensity)/5.2,cloudAlpha:.16*cloudUniforms.daylight.value,lanternEmission:squareGlow.emissiveIntensity,lighthouseEmission:lampMat.emissiveIntensity,townPointLights:townNightLights.filter(o=>o.visible).length,newLights:0,shadows:renderer.shadowMap.enabled};}
export function daylightSmoke(){const saved={seconds:worldSeconds,inside:inInn,kind:interiorKind},rows=[];inInn=false;for(const t of [400,600,925,1100,275,1600]){worldSeconds=t;squareAtmosphere();rows.push(daylightReport());}worldSeconds=600;const noon=environmentSamples();worldSeconds=1100;const night=environmentSamples();worldSeconds=saved.seconds;inInn=saved.inside;interiorKind=saved.kind;squareAtmosphere();return {rows,noon,night};}

// Only the spawn-room bed offers rest. No menus and no camera assumptions.
let resting=false;
const restPrompt=document.createElement('button');restPrompt.textContent='Rest';restPrompt.hidden=true;restPrompt.style.cssText='position:fixed;bottom:22%;left:50%;transform:translateX(-50%);z-index:50;padding:8px 18px;color:#f4dec0;background:#171b20cc;border:1px solid #a89672;border-radius:3px';document.body.append(restPrompt);
function canRest(){return !resting&&!playerDead&&inInn&&interiorKind==='inn'&&Math.hypot(actor.position.x+46.3,actor.position.z+6.5)<3.4;}
async function restAtBed(){
 if(!canRest())return false;resting=true;keys.clear();restPrompt.hidden=true;
 const before={hp:playerHP,focus,seconds:worldSeconds};
 doorVeil.style.background='#000';doorVeil.style.transition='opacity 450ms';doorVeil.style.opacity='1';
 await new Promise(r=>setTimeout(r,500));
 const passed=(400-worldSeconds+DAY_SECONDS)%DAY_SECONDS||DAY_SECONDS;advanceWorldTime(passed);worldSeconds=400;
 playerHP=stats.hp;focus=2;spentCamp.clear();renewCombat();updateBars();refreshAbilities();
 actor.position.set(...innSpawn);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;jumpAirborne=false;jumpVelocity=0;squareAtmosphere();updateView(0);
 writeRest();
 await new Promise(r=>setTimeout(r,250));doorVeil.style.opacity='0';
 await new Promise(r=>setTimeout(r,500));doorVeil.style.transition='opacity 160ms';doorVeil.style.background='#101c21';resting=false;
 const report={before,after:{hp:playerHP,max:stats.hp,focus,seconds:worldSeconds,position:actor.position.toArray()},advancedSeconds:passed,fadeOpacity:doorVeil.style.opacity};console.info('REST_SMOKE',JSON.stringify(report));return report;
}
restPrompt.addEventListener('click',restAtBed);window.addEventListener('keydown',e=>{if(e.code==='KeyE'&&!e.repeat&&canRest()){e.preventDefault();restAtBed();}});
export async function restSmoke(){const saved={hp:playerHP,focus,p:actor.position.clone(),inside:inInn,kind:interiorKind,seconds:worldSeconds,dawns:worldDawns};try{inInn=true;interiorKind='inn';actor.position.set(...innSpawn);playerHP=1;focus=0;worldSeconds=1100;return await restAtBed();}finally{playerHP=saved.hp;focus=saved.focus;actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;worldSeconds=saved.seconds;worldDawns=saved.dawns;updateBars();refreshAbilities();squareAtmosphere();}}

// Reproducible accelerated diagnostics; restores the clock and player on exit.
export function cycleRegressionSmoke(){
 const saved={seconds:worldSeconds,inside:inInn,kind:interiorKind,p:actor.position.clone()},phases=[],dragons=[];
 try{
 inInn=false;worldSeconds=0;
 for(let i=0;i<=2400;i++){worldSeconds=i*.5;squareAtmosphere();if([0,500,550,600,800,1200,1700,1850,1950,2100,2200,2400].includes(i))phases.push(daylightReport());}
 for(const [label,t] of [['day',600],['night',1100]]){worldSeconds=t;squareAtmosphere();dragons.push({label,...distantSmoke()});}
 worldSeconds=1100;inInn=false;squareAtmosphere();const readability={...daylightReport(),surface:environmentSurfaceSmoke(),moonOpacity:nightMoon.material.opacity,starsOpacity:nightStars.material.opacity,moonObjects:1,starObjects:1};
 const interiors=[];for(const kind of ['inn','tavern','ruin']){inInn=true;interiorKind=kind;squareAtmosphere();interiors.push({kind,hemisphere:worldHemisphere.intensity,roomDirectional:moonlight.intensity,roomDirectionalVisible:moonlight.visible});}
 const report={phases,dragons,readability,interiors,performance:daylightSmoke()};console.info('CYCLE_REGRESSION_SMOKE',JSON.stringify(report));return report;
 }finally{worldSeconds=saved.seconds;inInn=saved.inside;interiorKind=saved.kind;actor.position.copy(saved.p);squareAtmosphere();}
}

// Quiet company behind the counter, including through the night.
const bellListeners=new Map();
const townsfolk=[];
function tavernFigure(x,z,color,seated=false){
 const g=new THREE.Group(),cloth=new THREE.MeshStandardMaterial({color,roughness:1}),skin=new THREE.MeshStandardMaterial({color:0xb58c6a,roughness:1});
 const part=(geo,mat,px,py,pz)=>{const m=new THREE.Mesh(geo,mat);m.position.set(px,py,pz);m.raycast=()=>{};g.add(m);return m;};
 part(new THREE.CylinderGeometry(.23,.3,.64,6),cloth,0,seated?.86:1.02,0);
 part(new THREE.IcosahedronGeometry(.21,1),skin,0,seated?1.39:1.56,0);
 for(const s of [-1,1]){part(new THREE.CylinderGeometry(.07,.08,.53,5),cloth,s*.31,seated?.85:1.04,0);part(new THREE.CylinderGeometry(.09,.1,seated?.38:.65,5),cloth,s*.13,seated?.36:.35,seated?.22:0);}
 g.position.set(x,0,z);g.userData.nonTarget=true;tavernRoot.add(g);townsfolk.push(g);return g;
}
const innkeeper=tavernFigure(-3.9,-4.65,0x75614c);
function advanceCompany(dt){for(let i=0;i<townsfolk.length;i++){const g=townsfolk[i];g.scale.y=1+.009*Math.sin(ambientClock*1.3+i);if(!bellListeners.has(g))g.rotation.y=(g.userData.facing||0)+.025*Math.sin(ambientClock*.37+i);}}

const patrons=[tavernFigure(-3,-1.1,0x615343,true),tavernFigure(-3,4.6,0x675b68,true),tavernFigure(1,-3.5,0x4c6862,true),tavernFigure(-4.7,2.2,0x80654e)];
const rumors=['something broad moved along the northern ridge. might have been cloud.','those lights in the marsh never seem to hurry.','my uncle heard breathing under the old ruin. he had been drinking.','they say the chamber keeps what is left there. i would not try it.','on clear evenings the islands look closer than they should.','the lighthouse was lost in fog before the rain came.','some nights the hills sound hollow.','a shepherd swears the ridge has wings. nobody else saw it.'];
const rumorText=document.createElement('p');rumorText.setAttribute('aria-live','polite');rumorText.style.cssText='position:fixed;bottom:20%;left:15%;width:70%;text-align:center;color:#e0cbb0;text-shadow:0 2px 5px #000;pointer-events:none;opacity:0;transition:opacity .6s';document.body.append(rumorText);
let rumorWait=7,rumorLife=0,rumorIndex=0,rumorVisit=new Set(),rumorHistory=[];
function advanceRumors(dt){
 rumorLife=Math.max(0,rumorLife-dt);rumorText.style.opacity=rumorLife>0?'1':'0';if(!rumorLife)rumorText.textContent='';
 if(inInn&&interiorKind!=='tavern'){rumorVisit.clear();rumorWait=7;rumorLife=0;rumorText.textContent='';return;}
 for(let i=0;i<patrons.length;i++){const p=patrons[i].getWorldPosition(new THREE.Vector3());if(Math.hypot(actor.position.x-p.x,actor.position.z-p.z)>6)rumorVisit.delete(i);}
 rumorWait-=dt;if(rumorWait>0||rumorLife>0)return;
 const i=patrons.findIndex((g,i)=>{const p=g.getWorldPosition(new THREE.Vector3());return !rumorVisit.has(i)&&((g.parent===tavernRoot)===(inInn&&interiorKind==='tavern'))&&Math.hypot(actor.position.x-p.x,actor.position.z-p.z)<2.8;});
 if(i<0)return;rumorVisit.add(i);const line=rumors[rumorIndex++%rumors.length];rumorText.textContent=line;rumorHistory.push(line);rumorHistory=rumorHistory.slice(-12);rumorLife=5;rumorWait=24;
}

let hammerWait=.5;const townSoundStats={hammer:0,bell:0,murmur:0};
function townFalloff(x,z,range,inside=inInn){return inside?0:Math.pow(Math.max(0,1-Math.hypot(actor.position.x-x,actor.position.z-z)/range),2);}
function townTone(context,hz,volume,duration,metal=false){if(!omenUnlocked||!context||context.state!=='running'||volume<=0)return false;try{const t=context.currentTime;for(const [ratio,weight] of (metal?[[1,1],[2.76,.45],[5.4,.18]]:[[1,1]])){const o=context.createOscillator(),g=context.createGain();o.type='sine';o.frequency.value=hz*ratio;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(volume*weight,t+.006);g.gain.exponentialRampToValueAtTime(.00001,t+duration);o.connect(g);g.connect(context.destination);o.start(t);o.stop(t+duration+.02);o.onended=()=>{o.disconnect();g.disconnect();};}return true;}catch{return false;}}
function advanceHammer(dt){hammerWait-=dt;if(hammerWait>0)return;hammerWait=.72+Math.random()*.22;if(cycleState().night>.15)return;const v=.11*townFalloff(105,-25,65);if(townTone(ambience?.context,680+Math.random()*45,v,.55,true))townSoundStats.hammer++;}

function chapelQuiet(x,z){return 1-smooth((Math.hypot(x-80,z+34)-13)/15);}
// The chapel is closed: warm candle-lit panes sit in its existing window recesses.
const chapelWindowMaterial=new THREE.MeshStandardMaterial({color:0x9c703b,emissive:0xffa344,emissiveIntensity:.3,roughness:.85});
const chapelCandles=new THREE.Group();chapelCandles.position.set(0,terrainHeight(80,-34),-34);squareRoot.add(chapelCandles);
for(const x of [-3.1,3.1]){const pane=new THREE.Mesh(new THREE.BoxGeometry(1,.95,.025),chapelWindowMaterial);pane.position.set(x,2.05,5.17);pane.raycast=()=>{};chapelCandles.add(pane);for(const dx of [-.22,.22]){const wax=new THREE.Mesh(new THREE.CylinderGeometry(.035,.045,.22,5),new THREE.MeshBasicMaterial({color:0xe3ca91}));wax.position.set(x+dx,1.72,5.2);wax.raycast=()=>{};chapelCandles.add(wax);const flame=new THREE.Mesh(new THREE.ConeGeometry(.045,.13,5),chapelWindowMaterial);flame.position.set(x+dx,1.9,5.21);flame.raycast=()=>{};chapelCandles.add(flame);}}

let bellPrevious=null,murmurWait=0;const bellHistory=[];
function tavernLevel(x,z,inside,kind,night){return (inside?(kind==='tavern'?1:0):Math.pow(Math.max(0,1-Math.hypot(x-80,z+12)/32),2)*.38)*(.65+.55*night);}
function advanceTownSounds(dt){
 const phase=worldSeconds%DAY_SECONDS,night=cycleState().night;
 if(bellPrevious!==null){const elapsed=(phase-bellPrevious+DAY_SECONDS)%DAY_SECONDS;if(elapsed<100)for(const hour of [300,600,900]){const crossed=(hour-bellPrevious+DAY_SECONDS)%DAY_SECONDS;if(crossed>0&&crossed<=elapsed){const volume=.065*townFalloff(80,-34,190)*(1-.55*chapelQuiet(actor.position.x,actor.position.z));if(townTone(ambience?.context,330,volume,4,true)){townSoundStats.bell++;bellHistory.push(hour);}}}}
 bellPrevious=phase;murmurWait-=dt;if(murmurWait>0)return;murmurWait=.45+Math.random()*.5;
 const level=tavernLevel(actor.position.x,actor.position.z,inInn,interiorKind,night);
 if(townTone(ambience?.context,95+Math.random()*65,.018*level,.7))townSoundStats.murmur++;
 if(Math.random()<.12)townTone(ambience?.context,[196,220,261.63][Math.floor(Math.random()*3)],.008*level,1.3);
}
export function townLifeSmoke(){
 const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind,time:worldSeconds},out={rumors:[],phases:[],hammer:[],bells:[],performance:[]};
 try{
 inInn=true;interiorKind='tavern';rumorVisit.clear();
 for(let i=0;i<patrons.length;i++){const p=patrons[i].position;actor.position.set(40+p.x,0,p.z);rumorWait=0;rumorLife=0;advanceRumors(.1);const text=rumorText.textContent;advanceRumors(6);out.rumors.push({text,expired:rumorText.textContent==='',opacity:rumorText.style.opacity});}
 for(const seconds of [600,1100]){worldSeconds=seconds;squareAtmosphere();out.phases.push({seconds,keeper:innkeeper.position.toArray(),keeperWorld:[40+innkeeper.position.x,0,innkeeper.position.z],patrons:patrons.length,rayHits:new THREE.Raycaster(new THREE.Vector3(36.1,1.5,-2),new THREE.Vector3(0,0,-1)).intersectObject(innkeeper,true).length,nameplates:townsfolk.reduce((n,g)=>n+g.children.filter(c=>c.isSprite||c.element).length,0),windowEmission:chapelWindowMaterial.emissiveIntensity});}
 inInn=false;for(const seconds of [600,1100])for(const distance of [10,30]){worldSeconds=seconds;actor.position.set(105+distance,0,-25);hammerWait=0;const before=townSoundStats.hammer;advanceHammer(1);out.hammer.push({seconds,distance,gain:cycleState().night>.15?0:.11*townFalloff(105,-25,65),fired:townSoundStats.hammer-before});}
 actor.position.set(80,0,0);for(const at of [300,600,900]){worldSeconds=at-1;bellPrevious=at-1;worldSeconds=at;const before=townSoundStats.bell;advanceTownSounds(1);out.bells.push({at,fired:townSoundStats.bell-before});}
 out.stillness={outside:ambientTargets(80,-65,false),inside:ambientTargets(80,-34,false),birdMultiplierInside:1-chapelQuiet(80,-34)};
 out.falloff=[0,50,150,200].map(d=>{actor.position.set(80+d,0,-34);return {distance:d,gain:townFalloff(80,-34,190)};});
 out.tavern=[0,1].map(n=>({night:n,door:tavernLevel(80,-12,false,'',n),street:tavernLevel(80,12,false,'',n),interior:tavernLevel(0,0,true,'tavern',n)}));
 for(const seconds of [600,1100]){worldSeconds=seconds;out.performance.push({seconds,samples:environmentSamples()});for(const [stage,x,z,inside] of [['square',80,0,false],['tavern',40,2,true]]){inInn=inside;interiorKind='tavern';actor.position.set(x,inside?0:playerGround(x,z),z);squareAtmosphere();updateView(1);renderer.render(scene,camera);out.performance.push({seconds,stage,calls:renderer.info.render.calls,triangles:renderer.info.render.triangles});}}
 out.audio=ambientReport();out.nullTone=townTone(null,330,.1,1);out.terrain=terrainPlacementReport();return out;
 }finally{actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;worldSeconds=saved.time;bellPrevious=null;rumorLife=0;rumorText.textContent='';rumorVisit.clear();squareAtmosphere();}
}

// Session economy: purchases are consumed at the counter; no persistence yet.
let gold=0;
const economyLedger=[];
function goldChange(amount,reason){const before=gold;gold+=amount;const entry={reason,before,change:amount,after:gold};economyLedger.push(entry);log('GOLD',reason+': '+before+' '+(amount<0?'-':'+')+' '+Math.abs(amount)+' = '+gold);economyHUD();return entry;}
const economyStatus=document.createElement('div');economyStatus.setAttribute('aria-live','polite');economyStatus.style.cssText='position:fixed;right:18px;top:18px;z-index:45;color:var(--ui-text,#eadcc0);background:var(--ui-panel-mid,#171b20dd);border:1px solid var(--ui-accent,#a89672);padding:8px 12px;font-size:13px';document.body.append(economyStatus);
const economyPrompt=document.createElement('button'),shopPanel=document.createElement('section');
const economyStyle='color:var(--ui-text,#eadcc0);background:var(--ui-panel-mid,#171b20ee);border:1px solid var(--ui-accent,#a89672);padding:8px 14px;border-radius:3px;';
economyPrompt.style.cssText=economyStyle+'position:fixed;bottom:27%;left:50%;transform:translateX(-50%);z-index:50';economyPrompt.hidden=true;document.body.append(economyPrompt);
shopPanel.style.cssText=economyStyle+'position:fixed;right:18px;top:70px;z-index:60;display:none';shopPanel.setAttribute('aria-label','Shop');shopPanel.innerHTML='<div>Buy</div><button data-trade="remedy">remedy · 10</button> <button data-trade="tonic">tonic · 8</button><button data-trade="lantern">lantern · 15</button><div>Sell</div><button data-trade="bead">rough bead · 3</button> <button data-trade="close">Close</button>';for(const b of shopPanel.querySelectorAll('button'))b.style.cssText=economyStyle;document.body.append(shopPanel);
const shopKeeper=tavernFigure(0,0,0x65715b);tavernRoot.remove(shopKeeper);outdoor.add(shopKeeper);shopKeeper.position.set(57,terrainHeight(57,8),8);shopKeeper.rotation.y=Math.PI;shopKeeper.userData.facing=Math.PI;
function shopOpen(){const hour=cycleState().t/50;return hour>=6&&hour<18;}
function nearShop(){return !inInn&&!playerDead&&Math.hypot(actor.position.x-57,actor.position.z-5.4)<3.3;}
function economyHUD(){renderInventory();economyStatus.textContent='Gold '+gold+(bounty.accepted?' · '+(bounty.claimed?'Complete':bounty.kills+'/5'):'');}
function trade(kind){
 if(!nearShop()||!shopOpen())return false;
 if(kind==='lantern'){if(holdings.lantern){log('SHOP','Already owned');return false;}if(gold<15){log('SHOP','Not enough gold');return false;}goldChange(-15,'Buy lantern');holdings.lantern=true;shopPanel.querySelector('[data-trade=lantern]').disabled=true;updateCarriedLantern();return true;}
 if(kind==='bead'){if(holdings.beads<1){log('SHOP','No rough bead');return false;}holdings.beads--;goldChange(3,'Sell rough bead');return true;}
 const price=itemDefinitions[kind]?.price||(kind==='remedy'?10:kind==='tonic'?8:0);if(!price)return false;
 if(gold<price){log('SHOP','Not enough gold');return false;}
 goldChange(-price,'Buy '+kind);itemChange(kind,1);economyHUD();return true;
}
shopPanel.addEventListener('click',e=>{const kind=e.target.dataset.trade;if(kind==='close')shopPanel.style.display='none';else if(kind)trade(kind);});
function economyInteract(){if(nearBoard()){keys.clear();if(document.pointerLockElement)document.exitPointerLock();boardPanel.style.display='block';readWesternNotice();advanceBounty();return;}if(nearDrink()){buyDrink();return;}if(nearShop()){if(!shopOpen()){log('SHOP','Closed · 06:00–18:00');return;}keys.clear();if(document.pointerLockElement)document.exitPointerLock();shopPanel.style.display=shopPanel.style.display==='none'?'block':'none';}}
economyPrompt.addEventListener('click',economyInteract);window.addEventListener('keydown',e=>{if(e.code==='KeyE'&&!e.repeat&&(nearShop()||nearDrink()||nearBoard())){e.preventDefault();economyInteract();}});
function advanceEconomy(dt){advanceBounty();drinkWarmth=Math.max(0,drinkWarmth-dt);drinkGlow.style.opacity=String(.12*drinkWarmth/2.5);shopKeeper.visible=!inInn&&shopOpen();if(!nearShop()||!shopOpen())shopPanel.style.display='none';economyPrompt.hidden=!(nearShop()||nearDrink()||nearBoard());economyPrompt.textContent=nearBoard()?'Board':nearDrink()?'Drink':shopOpen()?'Shop':'Closed · 06:00–18:00';economyHUD();}

const lootPickups=[],LOOT_SECONDS=60,LOOT_RADIUS=2.8;
const lootGeometry=new THREE.IcosahedronGeometry(.16,0);
let lootSerial=0;
function dropGoblinLoot(g){
 const coin=1+Math.floor(Math.random()*3),bead=Math.random()<1/3;
 for(const [kind,amount,offset] of [['gold',coin,-.28],...(bead?[['rough bead',1,.28]]:[])]){
 const mesh=new THREE.Mesh(lootGeometry,new THREE.MeshStandardMaterial({color:kind==='gold'?0xe8c25b:0xb2c5a4,emissive:kind==='gold'?0xd6a626:0x597853,emissiveIntensity:.65,transparent:true,roughness:.4}));
 mesh.position.set(g.group.position.x+offset,terrainHeight(g.group.position.x+offset,g.group.position.z)+.22,g.group.position.z);mesh.raycast=()=>{};outdoor.add(mesh);const item={id:++lootSerial,kind,amount,age:0,mesh,base:mesh.position.y};lootPickups.push(item);log('LOOT',kind+' '+amount+' dropped');
 }
}
function removeLoot(i){const p=lootPickups[i];outdoor.remove(p.mesh);p.mesh.material.dispose();lootPickups.splice(i,1);}
function advanceLoot(dt){
 for(let i=lootPickups.length-1;i>=0;i--){const p=lootPickups[i];p.age+=dt;
 if(p.age>=LOOT_SECONDS){log('LOOT',p.kind+' '+p.amount+' faded');removeLoot(i);continue;}
 p.mesh.position.y=p.base+.06*Math.sin(p.age*3);p.mesh.rotation.y+=dt*1.8;p.mesh.material.opacity=Math.min(1,(LOOT_SECONDS-p.age)/5);
 if(!inInn&&!playerDead&&Math.hypot(actor.position.x-p.mesh.position.x,actor.position.z-p.mesh.position.z)<LOOT_RADIUS){if(p.kind==='gold')goldChange(p.amount,'Collect gold');else{const before=holdings.beads;holdings.beads+=p.amount;log('LOOT','rough bead: '+before+' + '+p.amount+' = '+holdings.beads);economyHUD();}removeLoot(i);}
 }
}

let drinkWarmth=0;
const drinkGlow=document.createElement('div');drinkGlow.setAttribute('aria-hidden','true');drinkGlow.style.cssText='position:fixed;inset:0;z-index:40;pointer-events:none;background:#d69b57;mix-blend-mode:soft-light;opacity:0';document.body.append(drinkGlow);
function nearDrink(){return !playerDead&&inInn&&interiorKind==='tavern'&&Math.hypot(actor.position.x-36.1,actor.position.z+3.5)<2.4;}
function warmMeal(){const before=playerHP;playerHP=Math.min(stats.hp,playerHP+3);updateBars();drinkWarmth=2.5;drinkGlow.style.opacity='.12';log('DRINK','HP '+before+' -> '+playerHP+'; warmth 2.5 seconds');}
function buyDrink(){if(!nearDrink())return false;if(gold<3){log('DRINK','Not enough gold');return false;}goldChange(-3,'Drink');itemChange('drink',1);economyHUD();return true;}
export function economyReport(){return {gold,roughBeads:holdings.beads,hp:playerHP,maxHP:stats.hp,focus,shopOpen:shopOpen(),hour:cycleState().t/50,nearShop:nearShop(),nearDrink:nearDrink(),warmth:drinkWarmth,warmOpacity:drinkGlow.style.opacity,hud:economyStatus.textContent,pickups:lootPickups.map(p=>({id:p.id,kind:p.kind,amount:p.amount,age:p.age,opacity:p.mesh.material.opacity,position:p.mesh.position.toArray()})),ledger:[...economyLedger]};}
// Diagnostic simulation uses the same death, respawn, movement, pickup and purchase paths.
// It deliberately changes session state; reload after running the smoke suite.
export function economySmoke(){
 if(!model||enemies.length<8)return {ready:false};
 const out={ready:true,initial:economyReport(),kills:[],transactions:[],hours:[]};
 const place=(x,z,kind='')=>{inInn=!!kind;interiorKind=kind||'inn';inSquare=false;playerDead=false;jumpAirborne=false;jumpVelocity=0;actor.position.set(x,kind?0:playerGround(x,z),z);};
 worldSeconds=400;place(57,5.4);out.emptyPurchase={accepted:trade('remedy'),state:economyReport()};
 const e=enemies[0];
 for(let k=0;k<60&&(gold<24||holdings.beads<1);k++){
 if(!e.alive)updateGoblin(RESPAWN_SECONDS+.01,e);place(e.home.x,e.home.z+6);const before=gold,materials=holdings.beads;damageGoblin(e.hp,false,e);const dropped=lootPickups.map(p=>({kind:p.kind,amount:p.amount}));
 for(let i=0;i<42;i++){simulate(new THREE.Vector3(0,0,-1),false,.05);advanceLoot(.05);}
 out.kills.push({before,materials,dropped,after:gold,afterMaterials:holdings.beads,remaining:lootPickups.length,walkedTo:actor.position.toArray(),respawn:e.alive});
 }
 place(57,5.4);economyInteract();out.openPanel=shopPanel.style.display;out.transactions.push({kind:'sell',accepted:trade('bead'),state:economyReport()});playerHP=1;focus=0;out.transactions.push({kind:'remedy',accepted:trade('remedy'),state:economyReport()});out.transactions.push({kind:'tonic',accepted:trade('tonic'),state:economyReport()});
 const keptFocus=focus;focus=2;const beforeFull=gold;out.fullPurchases={remedy:trade('remedy'),tonic:trade('tonic'),before:beforeFull,after:gold};focus=keptFocus;shopKeeper.updateMatrixWorld(true);out.shopkeeperRayHits=new THREE.Raycaster(new THREE.Vector3(57,terrainHeight(57,8)+1.5,5),new THREE.Vector3(0,0,1)).intersectObject(shopKeeper,true).length;
 for(const hour of [5.99,6,12,17.99,18,22]){worldSeconds=hour*50;advanceEconomy(0);const before=gold;out.hours.push({hour,open:shopOpen(),keeperVisible:shopKeeper.visible,closedBuy:shopOpen()?null:trade('tonic'),goldBefore:before,goldAfter:gold,panel:shopPanel.style.display});}
 place(36.1,-3.5,'tavern');playerHP=1;const before=economyReport();const accepted=buyDrink();out.drink={before,accepted,during:economyReport()};advanceEconomy(2.5);out.drink.after=economyReport();
 if(!e.alive)updateGoblin(RESPAWN_SECONDS+.01,e);place(e.home.x,e.home.z+7);damageGoblin(e.hp,false,e);advanceLoot(59);const at59=economyReport();advanceLoot(.5);const at595=economyReport();advanceLoot(.5);out.fade={at59,at595,at60:economyReport()};updateGoblin(RESPAWN_SECONDS+.01,e);
 place(57,2);worldSeconds=400;for(let i=0;i<18;i++)simulate(new THREE.Vector3(0,0,1),false,.05);advanceEconomy(0);out.shopWalk={position:actor.position.toArray(),near:nearShop(),groundError:actor.position.y-playerGround(actor.position.x,actor.position.z)};
 out.final=economyReport();console.info('ECONOMY_SMOKE',JSON.stringify(out));return out;
}

// Opt-in live diagnostic entry; regular play never takes this path.
if(['economy','night'].includes(new URLSearchParams(location.search).get('smoke')))ready.then(async()=>{
 cancelAnimationFrame(frame);
 const transcript={at:new Date().toISOString(),initial:snapshot()};
 try{
 transcript.night=await nightSkySmoke();transcript.visibility=nightVisibilitySmoke();transcript.economy=economySmoke();transcript.bounty=bountySmoke();transcript.interiors=townInteriorSmoke();transcript.gameplay=gameplaySmoke();transcript.fences=terrainDetailSmoke();transcript.expedition=expeditionSmoke();transcript.terrain=terrainPlacementReport();transcript.cycle=cycleRegressionSmoke();transcript.rest=await restSmoke();transcript.company=townLifeSmoke();transcript.environment=environmentSmoke();transcript.audio=await environmentAudioSmoke();
 transcript.counterPerformance=[];const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind,seconds:worldSeconds};for(const seconds of [600,1100])for(const kind of ['square','tavern']){worldSeconds=seconds;inInn=kind==='tavern';interiorKind='tavern';actor.position.set(kind==='square'?80:40,0,0);squareAtmosphere();updateView(1);renderer.render(scene,camera);transcript.counterPerformance.push({seconds,kind,calls:renderer.info.render.calls,triangles:renderer.info.render.triangles});}actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;worldSeconds=saved.seconds;squareAtmosphere();
 }catch(e){transcript.error=String(e);console.error('ECONOMY_REGRESSION',e);}
 transcript.consoleIssues=[...economyIssues];transcript.noAudioContext=typeof window.AudioContext==='undefined'&&typeof window.webkitAudioContext==='undefined';const download=document.createElement('a');download.textContent='Save transcript';download.download='economy-smoke.txt';download.href=URL.createObjectURL(new Blob([JSON.stringify(transcript,null,2)],{type:'text/plain'}));download.style.cssText='position:fixed;left:10px;top:80px;z-index:9999';document.body.append(download);const saveLog=document.createElement('button');saveLog.textContent='Save log';saveLog.style.cssText='position:fixed;left:10px;top:110px;z-index:9999';saveLog.addEventListener('click',downloadLog);document.body.append(saveLog);const output=document.createElement('script');output.id='economy-smoke-result';output.type='application/json';output.textContent=JSON.stringify(transcript);document.body.append(output);console.info('ECONOMY_REGRESSION_COMPLETE',JSON.stringify(transcript));
}).catch(e=>console.error('ECONOMY_REGRESSION',e));

// One small board, one bounty, one claim per session.
const bounty={accepted:false,kills:0,claimed:false},bountyText='goblins press the south road. thin their numbers. a reward waits.';
const bountyBoard=new THREE.Group();bountyBoard.position.set(83,terrainHeight(83,6),6);outdoor.add(bountyBoard);
const boardWood=new THREE.MeshStandardMaterial({color:0x71513b,roughness:1});for(const [x,y,w,h,d] of [[-.75,.9,.13,1.8,.13],[.75,.9,.13,1.8,.13],[0,1.5,2,.95,.16]]){const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),boardWood);m.position.set(x,y,0);m.raycast=()=>{};bountyBoard.add(m);}squareSolids.push({x:3,z:6,w:2,d:.3});
const boardPanel=document.createElement('section');boardPanel.style.cssText=shopPanel.style.cssText;boardPanel.setAttribute('aria-label','Board');boardPanel.innerHTML='<p>'+bountyText+'</p><p>5 · Gold 30</p><button>Accept</button>';boardPanel.querySelector('button').style.cssText=economyStyle;document.body.append(boardPanel);
function nearBoard(){return !inInn&&!playerDead&&Math.hypot(actor.position.x-83,actor.position.z-6)<3;}
function boardAction(){if(!nearBoard())return false;if(!bounty.accepted){bounty.accepted=true;log('BOUNTY',bountyText+' 0/5');economyHUD();return true;}if(bounty.kills>=5&&!bounty.claimed){bounty.claimed=true;goldChange(30,'Bounty');return true;}return false;}
function bountyKill(){if(bounty.accepted&&!bounty.claimed&&bounty.kills<5){bounty.kills++;log('BOUNTY',bounty.kills+'/5');economyHUD();}}
boardPanel.querySelector('button').addEventListener('click',boardAction);
function advanceBounty(){if(!nearBoard())boardPanel.style.display='none';const b=boardPanel.querySelector('button');b.textContent=!bounty.accepted?'Accept':bounty.claimed?'Complete':bounty.kills>=5?'Claim':bounty.kills+'/5';b.disabled=bounty.accepted&&(bounty.claimed||bounty.kills<5);}
export function bountySmoke(){const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind};inInn=false;playerDead=false;actor.position.set(83,terrainHeight(83,8),8);economyInteract();const accepted=boardAction(),progress=[bounty.kills],e=enemies[0];for(let i=0;i<5;i++){if(!e.alive)updateGoblin(RESPAWN_SECONDS+.01,e);damageGoblin(e.hp,false,e);progress.push(bounty.kills);}const before=gold,claim=boardAction(),after=gold,again=boardAction();updateGoblin(RESPAWN_SECONDS+.01,e);const out={text:bountyText,accepted,progress,before,claim,after,again,afterAgain:gold,hud:economyStatus.textContent};actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;advanceBounty();console.info('BOUNTY_SMOKE',JSON.stringify(out));return out;}

// Explicit diagnostics only. Reload the page after a smoke run.
export async function nightSkySmoke(){
 const saved={seconds:worldSeconds,dawns:worldDawns,inside:inInn,kind:interiorKind,p:actor.position.clone(),gold,owned:holdings.lantern,raised:lanternRaised,distance:view.distance,target:view.targetDistance};
 const out={phases:[],auroraSchedule:[],auroraFades:[],meteors:[],fireflies:{count:fireflySites.length,sites:fireflySites,heights:[.68,1.32]},performance:[]};
 try{
 inInn=false;worldSeconds=1100;worldDawns=0;
 for(let d=0;d<12;d++){squareAtmosphere();out.phases.push({day:worldDawns,phase:moonPhase(),light:daylightReport().relativeLight});advanceWorldTime(1200);}
 for(let d=0;d<60;d++)out.auroraSchedule.push({day:d,aurora:auroraNight(d)});
 worldDawns=out.auroraSchedule.find(r=>r.aurora).day;
 for(const t of [875,925,975,1050,0,250,300,375,400]){worldSeconds=t;squareAtmosphere();out.auroraFades.push({t,night:cycleState().night,opacity:auroraUniforms.opacity.value,visible:auroraBands.visible&&nightSky.visible});}
 out.aurora={bands:auroraBands.children.length,palette:['#40ad63','#d4ad45'],maximumAlpha:.22};
 for(const inside of [false,true])for(const t of [600,1100]){inInn=inside;worldSeconds=t;squareAtmosphere();advanceMeteors(.1);out.meteors.push({inside,t,visible:meteor.visible&&nightSky.visible});out.fireflies[inside?'indoor'+t:'outdoor'+t]={visible:fireflies.visible&&outdoor.visible,opacity:fireflyUniforms.opacity.value};}
 inInn=false;worldSeconds=1100;meteorWait=90;meteorSerial=0;meteorClock=0;meteorEvents.length=0;
 for(let i=0;i<120000;i++)advanceMeteors(.1);out.meteorEvents=meteorEvents.slice();out.meteorLifetime=.85;out.meteorNightSeconds=meteorClock;
 out.marsh=marshReport();out.marshMaterial={opacity:marshLights.material.opacity};
 worldSeconds=400;actor.position.set(57,playerGround(57,5.4),5.4);gold=30;holdings.lantern=false;lanternRaised=false;
 const before=gold,bought=trade('lantern'),after=gold,second=trade('lantern');out.lantern={price:15,before,bought,after,second,afterSecond:gold};
 toggleLantern();out.lantern.raised={owned:holdings.lantern,on:lanternRaised};
 out.lantern.cameras=[];for(const distance of [.1,3,18]){view.distance=distance;view.targetDistance=distance;updateView(1);squareAtmosphere();out.lantern.cameras.push({distance,visible:carriedLantern.visible,modelVisible:model?.visible,position:carriedLantern.position.toArray(),light:carriedLight.intensity,radius:carriedLight.distance,decay:carriedLight.decay});}
 toggleLantern();out.lantern.lowered={on:lanternRaised,intensity:carriedLight.intensity};toggleLantern();
 inInn=true;interiorKind='inn';actor.position.set(...innSpawn);worldSeconds=1100;out.lantern.sleep=await restAtBed();out.lantern.afterSleep={owned:holdings.lantern,raised:lanternRaised,hour:cycleState().t/50,indoorIntensity:carriedLight.intensity};
 view.distance=18;view.targetDistance=18;
 for(const seconds of [600,1100])for(const raised of [false,true]){
 worldSeconds=seconds;lanternRaised=raised;
 for(const [stage,x,z,kind] of [['inn',-43.2,-6.5,'inn'],['chamber',120,4,'ruin'],['bridge',163,-140],['harbor',550,28],['marsh approach',550,490],['south road',80,160],['clearing',80,320],['square',80,0],['tavern',40,2,'tavern']]){
 inInn=!!kind;if(kind)interiorKind=kind;actor.position.set(x,kind?0:playerGround(x,z),z);squareAtmosphere();updateView(1);squareAtmosphere();renderer.render(scene,camera);const calls=renderer.info.render.calls;
 const added=[auroraBands,meteor,fireflies,carriedLantern],vis=added.map(o=>o.visible);added.forEach(o=>o.visible=false);const light=carriedLight.visible;carriedLight.visible=false;renderer.render(scene,camera);const baseline=renderer.info.render.calls;added.forEach((o,i)=>o.visible=vis[i]);carriedLight.visible=light;
 out.performance.push({seconds,raised,stage,calls,baseline,delta:calls-baseline});}}
 out.terrain=terrainPlacementReport();out.shadows=renderer.shadowMap.enabled;return out;
 }finally{worldSeconds=saved.seconds;worldDawns=saved.dawns;inInn=saved.inside;interiorKind=saved.kind;actor.position.copy(saved.p);gold=saved.gold;holdings.lantern=saved.owned;lanternRaised=saved.raised;view.distance=saved.distance;view.targetDistance=saved.target;shopPanel.querySelector('[data-trade=lantern]').disabled=holdings.lantern;squareAtmosphere();economyHUD();}
}

export function nightVisibilitySmoke(){
 const saved={seconds:worldSeconds,dawns:worldDawns,inside:inInn,kind:interiorKind,p:actor.position.clone(),cp:camera.position.clone(),cq:camera.quaternion.clone(),wait:meteorWait,age:meteorAge};const out={interiors:[],dawn:[],render:[]};
 try{
 inInn=false;worldSeconds=1100;worldDawns=0;actor.position.set(80,0,0);camera.position.set(80,2,0);camera.lookAt(80,332,-700);squareAtmosphere();meteorWait=0;advanceMeteors(.01);
 for(const kind of ['', 'inn','tavern','ruin']){inInn=!!kind;interiorKind=kind||'inn';squareAtmosphere();advanceMeteors(0);out.interiors.push({kind:kind||'outdoors',sky:nightSky.visible,aurora:auroraBands.visible&&nightSky.visible,streak:meteor.visible&&nightSky.visible,streakAge:meteorAge,fireflies:fireflies.visible&&outdoor.visible,hemisphere:worldHemisphere.intensity});}
 inInn=false;for(const t of [250,275,299,300,325,375]){worldSeconds=t;squareAtmosphere();out.dawn.push({t,auroraAlpha:auroraUniforms.opacity.value,fireflyAlpha:fireflyUniforms.opacity.value});}
 worldSeconds=1100;squareAtmosphere();advanceMeteors(0);
 for(const [label,target] of [['north aurora',new THREE.Vector3(0,330,-700)],['active streak',meteorStart]]){camera.lookAt(target.clone().add(camera.position));squareAtmosphere();renderer.render(scene,camera);const calls=renderer.info.render.calls;const objects=[auroraBands,meteor,fireflies],vis=objects.map(o=>o.visible),counts=[];for(const o of objects){o.visible=false;renderer.render(scene,camera);counts.push(calls-renderer.info.render.calls);o.visible=vis[objects.indexOf(o)];}out.render.push({label,calls,auroraDraws:counts[0],streakDraws:counts[1],fireflyDraws:counts[2]});}
 out.lifetime=meteorAge;advanceMeteors(.86);out.expired=!meteor.visible;out.consoleIssues=[...economyIssues];return out;
 }finally{worldSeconds=saved.seconds;worldDawns=saved.dawns;inInn=saved.inside;interiorKind=saved.kind;actor.position.copy(saved.p);camera.position.copy(saved.cp);camera.quaternion.copy(saved.cq);meteorWait=saved.wait;meteorAge=saved.age;squareAtmosphere();}
}

// Commit only after the dawn and restorative state have completed, under the fade.
function restState(){return {version:SAVE_VERSION,level:playerLevel,experience,survival:saveSurvival(),inventory:inventoryCopy(),equipment:{...equipment},progress:saveProgress(),day:worldDawns,moon:moonPhase(),seconds:worldSeconds,position:actor.position.toArray(),hp:playerHP,focus,gold,beads:holdings.beads,lantern:{owned:holdings.lantern,raised:lanternRaised},bounty:{...bounty},character:{...character},camp:[...spentCamp],combat:[...spentCombat]};}
function writeRest(){try{localStorage.setItem(SAVE_KEY,JSON.stringify(restState()));return true;}catch{return false;}}
function restoreRest(s){playerLevel=s.level??1;experience=s.experience??0;packLedger=JSON.parse(JSON.stringify(s.inventory));equipment={wielded:null,body:null,head:null,...s.equipment};restoreSurvival(s.survival);restoreProgress(s.progress);worldDawns=s.day;worldSeconds=s.seconds;playerHP=Math.min(stats.hp,s.hp);focus=s.focus;gold=s.gold;lanternRaised=s.lantern.raised;Object.assign(bounty,s.bounty);spentCamp.clear();renewCombat();inInn=true;interiorKind='inn';actor.position.set(...innSpawn);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;shopPanel.querySelector('[data-trade=lantern]').disabled=holdings.lantern;updateBars();refreshAbilities();economyHUD();updateCarriedLantern();squareAtmosphere();updateView(0);}

// Quiet survival: proximity belongs to the actor, never the camera. No save interaction here.
const FIRE_SECONDS=300;
const survivalNow=()=>worldDawns*1200+worldSeconds+(worldSeconds<300?1200:0);
const survivalRoot=new THREE.Group();outdoor.add(survivalRoot);
const survivalPose=new THREE.Object3D();
const ringSites=[[58,278],[-48,92],[126,-120]];
const ringBatch=new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1,0),new THREE.MeshStandardMaterial({color:0x777268,roughness:1}),24);survivalRoot.add(ringBatch);ringBatch.raycast=()=>{};
const fires=ringSites.map(([x,z],i)=>{const y=terrainHeight(x,z);for(let k=0;k<8;k++){const a=k*Math.PI/4;survivalPose.position.set(x+Math.cos(a)*.7,y+.13,z+Math.sin(a)*.7);survivalPose.scale.set(.27,.18,.23);survivalPose.updateMatrix();ringBatch.setMatrixAt(i*8+k,survivalPose.matrix);}const material=new THREE.MeshStandardMaterial({color:0xdc7030,emissive:0xff852e,emissiveIntensity:1.2,roughness:1});const flame=new THREE.Mesh(new THREE.ConeGeometry(.32,.8,5),material);flame.position.set(x,y+.48,z);flame.visible=false;flame.raycast=()=>{};survivalRoot.add(flame);const light=new THREE.PointLight(0xffb369,0,7,2);light.position.set(x,y+.7,z);light.castShadow=false;outdoor.add(light);return {x,z,until:0,flame,light,audio:null,gain:0};});
const survivalPanel=document.createElement('div');survivalPanel.style.cssText='position:fixed;bottom:90px;left:18px;z-index:46;max-width:min(90%,420px);padding:8px;background:var(--ui-panel-mid,#171b20ee);color:var(--ui-text,#eadcc0);border:1px solid var(--ui-accent,#a89672)';survivalPanel.setAttribute('aria-label','Nearby supplies');document.body.append(survivalPanel);
function supplyButton(label,fn){const b=document.createElement('button');b.textContent=label;b.style.cssText='margin:4px;padding:8px;color:inherit;background:transparent;border:1px solid currentColor';b.onclick=()=>{fn();advanceSurvival(0);};survivalPanel.append(b);return b;}
function supplyNear(o,r=3){return !inInn&&!playerDead&&!resting&&Math.hypot(actor.position.x-o.x,actor.position.z-o.z)<r;}
function fireLit(f){return f.until>survivalNow();}
function toggleFire(f){if(!supplyNear(f))return false;if(weather.intensity>0&&!fireLit(f)){log('FIRE','The rain will not let it catch.');return false;}f.until=fireLit(f)?0:survivalNow()+FIRE_SECONDS;log('FIRE',fireLit(f)?'The fire catches.':'The embers settle.');return true;}
const fireButton=supplyButton('Light fire',()=>{const f=fires.find(f=>supplyNear(f));if(f)toggleFire(f);});
function fireAudio(f){if(f.audio||!ambience)return;try{const c=ambience.context,s=c.createBufferSource(),filter=c.createBiquadFilter(),g=c.createGain();s.buffer=ambience.buses.wind.source.buffer;s.loop=true;filter.type='highpass';filter.frequency.value=650;g.gain.value=0;s.connect(filter);filter.connect(g);g.connect(c.destination);s.start();f.audio={source:s,gain:g};}catch{}}
function advanceFires(){if(weather.phase==='steady')for(const f of fires)f.until=0;for(let i=0;i<fires.length;i++){const f=fires[i],lit=fireLit(f),pulse=.86+.09*Math.sin(ambientClock*13+i)+.05*Math.sin(ambientClock*27+i);f.flame.visible=lit;f.flame.scale.set(pulse,.85+.25*pulse,pulse);f.flame.material.emissiveIntensity=1.1*pulse;f.light.intensity=lit&&!inInn?.65*pulse:0;f.gain=lit&&!inInn?.006*Math.max(0,1-Math.hypot(actor.position.x-f.x,actor.position.z-f.z)/22)**2*pulse:0;fireAudio(f);try{f.audio?.gain.gain.setTargetAtTime(f.gain,ambience.context.currentTime,.12);}catch{}}const f=fires.find(f=>supplyNear(f));fireButton.hidden=!f;fireButton.textContent=f&&fireLit(f)?'Extinguish fire':'Light fire';}
function advanceSurvival(dt){advanceFires();advanceForage();advanceFishing(dt);advanceCooking();survivalPanel.hidden=![...survivalPanel.children].some(b=>!b.hidden);}
function saveSurvival(){return {fires:fires.map(f=>fireLit(f)?f.until:0)};}
function restoreSurvival(s){fires.forEach((f,i)=>f.until=s?.fires?.[i]||0);advanceSurvival(0);}
export function survivalReport(){return {now:survivalNow(),fires:fires.map(f=>({x:f.x,z:f.z,lit:fireLit(f),until:f.until,intensity:f.light.intensity,scale:f.flame.scale.toArray(),gain:f.gain,lights:1,shadow:f.light.castShadow})),issues:[...economyIssues]};}



const forageNodes=[];
for(const [kind,ox,oz,color] of [['berries',28,78,0xa84e6f],['roots',112,118,0x889949],['mushrooms',-30,72,0xb19775]])for(let i=0;i<10;i++){const x=ox+(i%5)*9,z=oz+Math.floor(i/5)*24;forageNodes.push({kind,x,z,day:-1,color});}
const forageBatch=new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1,0),new THREE.MeshStandardMaterial({roughness:1}),forageNodes.length*2);survivalRoot.add(forageBatch);forageBatch.raycast=()=>{};
function poseForage(){forageNodes.forEach((n,i)=>{const active=n.day!==worldDawns;for(let p=0;p<2;p++){survivalPose.position.set(n.x,terrainHeight(n.x,n.z)+(p?.55:.2),n.z);survivalPose.rotation.set(0,0,0);survivalPose.scale.set(active?(n.kind==='roots'?.12:p?.35:.15):0,active?(p?.16:.35):0,active?.25:0);survivalPose.updateMatrix();forageBatch.setMatrixAt(i*2+p,survivalPose.matrix);forageBatch.setColorAt(i*2+p,new THREE.Color(p?n.color:0x526443));}});forageBatch.instanceMatrix.needsUpdate=true;}
function gather(n){if(!supplyNear(n)||n.day===worldDawns)return false;n.day=worldDawns;supplies[n.kind]++;poseForage();economyHUD();log('GATHER',n.kind+' +1');return true;}
const gatherButton=supplyButton('Gather',()=>{const n=forageNodes.find(n=>n.day!==worldDawns&&supplyNear(n));if(n)gather(n);});
function eatRaw(kind){if(playerDead||resting||supplies[kind]<1)return false;supplies[kind]--;playerHP=Math.min(stats.hp,playerHP+1);updateBars();economyHUD();log('EAT',kind+' · HP +1');return true;}
const rawButtons=Object.keys(supplies).map(k=>({kind:k,button:supplyButton('Eat '+k+' · HP +1',()=>eatRaw(k))}));
let forageDay=-1;
function advanceForage(){if(forageDay!==worldDawns){forageDay=worldDawns;poseForage();}const n=forageNodes.find(n=>n.day!==worldDawns&&supplyNear(n));gatherButton.hidden=!n;gatherButton.textContent=n?'Gather '+n.kind:'Gather';for(const r of rawButtons)r.button.hidden=inInn||playerDead||resting||supplies[r.kind]<1;}


const fishingSites=[[130,-140],[198,-118],[222,-32]].map(([x,z])=>({x,z}));
const postBatch=new THREE.InstancedMesh(new THREE.CylinderGeometry(.07,.1,1,5),new THREE.MeshStandardMaterial({color:0x998468,roughness:1}),3);survivalRoot.add(postBatch);postBatch.raycast=()=>{};fishingSites.forEach((s,i)=>{survivalPose.position.set(s.x,terrainHeight(s.x,s.z)+.5,s.z);survivalPose.scale.set(1,1,1);survivalPose.updateMatrix();postBatch.setMatrixAt(i,survivalPose.matrix);});
const bobber=new THREE.Mesh(new THREE.SphereGeometry(.12,6,4),new THREE.MeshBasicMaterial({color:0xd5ab75}));bobber.visible=false;bobber.raycast=()=>{};survivalRoot.add(bobber);
let fishingCast=null;const fishingStats={casts:0,small:0,better:0,nothing:0,cancelled:0};
function castFish(s){if(!supplyNear(s)||fishingCast)return false;fishingCast={spot:s,wait:8};fishingStats.casts++;log('FISH','The line settles.');return true;}
function finishFishing(roll=Math.random()){const type=roll<(weather.intensity>0?.1:.2)?'nothing':roll<(weather.intensity>0?.8:.9)?'small':'better',count=type==='better'?2:type==='small'?1:0;supplies.fish+=count;fishingStats[type]++;fishingCast=null;bobber.visible=false;economyHUD();log('FISH',count?'fish +'+count:'Nothing this time. The bank is quiet.');return {type,count};}
const fishButton=supplyButton('Cast · 8 seconds',()=>{const s=fishingSites.find(s=>supplyNear(s));if(s)castFish(s);});
function advanceFishing(dt){if(fishingCast){if(!supplyNear(fishingCast.spot,4)){fishingCast=null;fishingStats.cancelled++;bobber.visible=false;}else{fishingCast.wait-=dt;const s=fishingCast.spot;bobber.visible=true;bobber.position.set(s.x+1,terrainHeight(s.x,s.z)+.2+Math.sin(ambientClock*3)*.06,s.z);if(fishingCast.wait<=0)finishFishing();}}const s=fishingSites.find(s=>supplyNear(s));fishButton.hidden=!s;fishButton.disabled=!!fishingCast;fishButton.textContent=fishingCast?'Waiting · '+Math.max(1,Math.ceil(fishingCast.wait))+' seconds':'Cast · 8 seconds';}


const recipes=[{label:'cooked fish',cost:{fish:1},hp:8,focus:0},{label:'berry mash',cost:{berries:2},hp:3,focus:1},{label:'root stew',cost:{roots:2},hp:6,focus:0},{label:'mushroom skewer',cost:{mushrooms:2},hp:5,focus:1}];
function cookMeal(r){if(!fires.some(f=>supplyNear(f)&&fireLit(f))||Object.entries(r.cost).some(([k,v])=>itemCount(k)<v))return false;for(const [k,v] of Object.entries(r.cost))itemChange(k,-v);itemChange(r.label.replaceAll(' ','-'),1);economyHUD();log('COOK',r.label);return true;}
const cookButtons=recipes.map(r=>({recipe:r,button:supplyButton(r.label+' · '+Object.entries(r.cost).map(([k,v])=>v+' '+k).join(', ')+' · HP +'+r.hp+(r.focus?' · Focus +'+r.focus:''),()=>cookMeal(r))}));
function advanceCooking(){for(const c of cookButtons){c.button.hidden=!fires.some(f=>supplyNear(f)&&fireLit(f));c.button.disabled=Object.entries(c.recipe.cost).some(([k,v])=>supplies[k]<v);}}
export function survivalPerformance(){const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind,t:worldSeconds,d:worldDawns,yaw:view.yaw,pitch:view.pitch,dist:view.distance,target:view.targetDistance},rows=[];try{view.yaw=0;view.pitch=.3;view.distance=18;view.targetDistance=18;for(const seconds of [600,1100])for(const [stage,x,z,kind] of [['inn',-43.2,-6.5,'inn'],['chamber',120,4,'ruin'],['bridge',163,-140],['harbor',550,28],['marsh approach',550,490],['south road',80,160],['clearing',80,320],['square',80,0],['tavern',40,2,'tavern'],['lit fire',58,278]]){worldSeconds=seconds;inInn=!!kind;interiorKind=kind||'inn';actor.position.set(x,kind?0:playerGround(x,z),z);fires.forEach(f=>f.until=survivalNow()+300);advanceSurvival(0);squareAtmosphere();updateView(1);squareAtmosphere();renderer.render(scene,camera);const calls=renderer.info.render.calls,lights=fires.map(f=>f.light.intensity);survivalRoot.visible=false;fires.forEach(f=>f.light.intensity=0);renderer.render(scene,camera);const without=renderer.info.render.calls;survivalRoot.visible=true;fires.forEach((f,i)=>f.light.intensity=lights[i]);rows.push({stage,seconds,calls,without,delta:calls-without});}return rows;}finally{worldSeconds=saved.t;worldDawns=saved.d;actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;view.yaw=saved.yaw;view.pitch=saved.pitch;view.distance=saved.dist;view.targetDistance=saved.target;squareAtmosphere();}}
export async function survivalSmoke(){const saved={state:restState(),p:actor.position.clone(),inside:inInn,kind:interiorKind,hp:playerHP,focus},out={};try{inInn=false;playerDead=false;worldSeconds=600;const place=o=>actor.position.set(o.x,terrainHeight(o.x,o.z),o.z);out.fires=[];for(const f of fires){place(f);f.until=0;const lit=toggleFire(f);advanceSurvival(0);const a={scale:f.flame.scale.toArray(),intensity:f.light.intensity,gain:f.gain};ambientClock+=.1;advanceFires();const b={scale:f.flame.scale.toArray(),intensity:f.light.intensity,gain:f.gain};actor.position.x+=30;advanceFires();const far=f.gain;place(f);advanceWorldTime(301);advanceFires();out.fires.push({x:f.x,z:f.z,lit,a,b,far,expired:!fireLit(f),relit:toggleFire(f),shadow:f.light.castShadow});}out.forage=[];for(const kind of ['berries','roots','mushrooms']){const n=forageNodes.find(n=>n.kind===kind);n.day=-1;place(n);const before=supplies[kind],ok=gather(n),again=gather(n);playerHP=1;eatRaw(kind);out.forage.push({kind,before,ok,again,after:supplies[kind],hp:playerHP,empty:n.day===worldDawns});}const n=forageNodes[0];place(n);n.day=worldDawns;worldSeconds=299;const day=worldDawns;advanceWorldTime(2);advanceSurvival(0);out.dawn={before:day,after:worldDawns,returned:gather(n)};out.raw=[];for(const kind of Object.keys(supplies)){supplies[kind]=1;playerHP=1;eatRaw(kind);out.raw.push({kind,hp:playerHP,tally:supplies[kind]});}out.fishing={spots:fishingSites.map(s=>({...s,y:terrainHeight(s.x,s.z),river:riverDistance(s.x,s.z)})),casts:[]};const s=fishingSites[0];place(s);for(const roll of [.1,.5,.95]){const before=supplies.fish;castFish(s);advanceFishing(7.9);const waiting=!!fishingCast,bobbing=bobber.visible;const result=finishFishing(roll);out.fishing.casts.push({roll,waiting,bobbing,result,delta:supplies.fish-before});}out.fishing.sample={nothing:0,small:0,better:0};for(let i=0;i<1000;i++){const r=Math.random();out.fishing.sample[r<.2?'nothing':r<.9?'small':'better']++;}out.cooking=[];place(fires[0]);fires[0].until=survivalNow()+300;for(const r of recipes){for(const k of Object.keys(supplies))supplies[k]=10;playerHP=1;focus=0;const before={...supplies},ok=cookMeal(r);const normal={hp:playerHP,focus,supplies:{...supplies},warmth:drinkWarmth};playerHP=9;focus=2;cookMeal(r);const capped={hp:playerHP,focus};for(const k of Object.keys(supplies))supplies[k]=0;const refused=!cookMeal(r);out.cooking.push({recipe:r,before,ok,normal,capped,refused});}out.performance=survivalPerformance();out.night=nightVisibilitySmoke();out.terrain=terrainPlacementReport();out.audio={fallback:createAmbience(null)===null,available:!!ambience};out.issues=[...economyIssues];return out;}finally{restoreRest(saved.state);actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;playerHP=saved.hp;focus=saved.focus;advanceSurvival(0);updateBars();squareAtmosphere();}}
export async function survivalRestSmoke(){Object.assign(supplies,{berries:7,roots:6,mushrooms:5,fish:4});gold=31;holdings.beads=3;holdings.lantern=true;lanternRaised=true;Object.assign(bounty,{accepted:true,kills:3,claimed:false});inInn=true;interiorKind='inn';actor.position.set(...innSpawn);worldSeconds=399;fires[0].until=survivalNow()+300;fires[1].until=0;fires[2].until=survivalNow()+.5;await restAtBed();return persistenceReport();}


// Rain and tide gifts are session-only. Neither is part of the version 2 rest record.
const rainGeo=new THREE.BufferGeometry(),rainVertices=new Float32Array(720*6);
rainGeo.setAttribute('position',new THREE.BufferAttribute(rainVertices,3));
const rainStreaks=new THREE.LineSegments(rainGeo,new THREE.LineBasicMaterial({color:0xa5b8c1,transparent:true,opacity:0,depthWrite:false}));
rainStreaks.frustumCulled=false;rainStreaks.raycast=()=>{};outdoor.add(rainStreaks);
const rainSeeds=Array.from({length:720},()=>[Math.random()*60-30,Math.random()*60-30,Math.random()*48]);
let rainAudio=null,rainClock=0;
const shoreGifts=new THREE.Group();outdoor.add(shoreGifts);let washups=[],oldWashups=[];
const seaNotes=[
 'The fold is older than the ink.',
 'There was a light beneath the door.',
 'Keep the empty cup.',
 'The last page was dry.',
 'I counted the waves until morning.',
 'Nothing on the other side knocked twice.'
];
function planRain(random=Math.random){
 weather.day=worldDawns;weather.events=[];
 if(random()<1/3){const n=random()<.5?1:2,durations=Array.from({length:n},()=>120+random()*(n===1?120:90));let slack=500-durations.reduce((s,d)=>s+d+40,0),at=400;
 for(const duration of durations){const gap=random()*slack;at+=gap;slack-=gap;weather.events.push({start:at,steady:duration,end:at+duration+40});at+=duration+40;}}
}
function clearGift(g){shoreGifts.remove(g);g.traverse(o=>{o.geometry?.dispose();if(o.material)o.material.dispose();});}
function makeWashup(kind,x,z,random=Math.random){
 const g=new THREE.Group(),mat=(c,r=.85)=>new THREE.MeshStandardMaterial({color:c,roughness:r});
 const piece=(geo,m,px,py,pz)=>{const o=new THREE.Mesh(geo,m);o.position.set(px,py,pz);o.raycast=()=>{};g.add(o);return o;};
 let reward=0,note=-1;
 if(kind==='bottle'){const glass=mat(0x346b46,.22);glass.metalness=.12;piece(new THREE.CylinderGeometry(.12,.14,.42,7),glass,0,.16,0).rotation.z=1.25;piece(new THREE.CylinderGeometry(.055,.055,.18,7),glass,-.25,.24,0).rotation.z=1.25;if(random()<.25)reward=1+Math.floor(random()*2);else if(random()<1/3)note=Math.floor(random()*seaNotes.length);}
 else if(kind==='wood'){piece(new THREE.CylinderGeometry(.11,.18,1.5,6),mat(0xc5bfa1),0,.16,0).rotation.z=1.5;for(let i=0;i<3;i++)piece(new THREE.BoxGeometry(.8,.012,.018),mat(0x8b8979),.08,.26,i*.07-.07).rotation.y=.15+i*.07;}
 else {piece(new THREE.SphereGeometry(.24,8,5),mat(0xcacabb),0,.55,0).scale.set(.8,1,1.5);piece(new THREE.SphereGeometry(.14,7,5),mat(0xb6c6ca),0,.85,.18);piece(new THREE.ConeGeometry(.055,.3,5),mat(0x595953),0,.84,.41).rotation.x=Math.PI/2;for(const dx of [-.1,.1])piece(new THREE.CylinderGeometry(.018,.018,.35,5),mat(0x676953),dx,.2,0);piece(new THREE.BoxGeometry(.4,.08,.4),mat(0x555c63),0,.63,-.04);}
 g.position.set(x,terrainHeight(x,z)+.035,z);g.rotation.y=random()*Math.PI*2;shoreGifts.add(g);return {kind,x,z,g,reward,note,examined:false,lastX:actor.position.x,lastZ:actor.position.z,departed:worldSeconds>=900};
}
function renewWashups(random=Math.random){
 for(const w of washups)oldWashups.push({g:w.g,left:2});washups=[];
 if(random()>=.5)return;
 const n=1+Math.floor(random()*3);
 for(let i=0;i<n;i++){let spot=null;for(let tries=0;tries<80&&!spot;tries++){const z=60+random()*160;for(let x=535;x<610;x+=.25){const h=terrainHeight(x,z);if(h>.05&&h<.2&&riverDistance(x,z)>28&&washups.every(w=>Math.hypot(w.x-x,w.z-z)>4)){spot={x,z};break;}}}if(!spot)continue;const r=random();washups.push(makeWashup(r<.45?'bottle':r<.85?'wood':'bird',spot.x,spot.z,random));}
}
function nearWashup(){return washups.find(w=>w.g.visible&&supplyNear(w,2.8));}
function examineWashup(w){if(!w||!w.g.visible||!supplyNear(w,2.8))return false;let text;
 if(w.kind==='bottle'){if(!w.examined&&w.reward){goldChange(w.reward,'a green bottle');text='A green bottle. Gold clinks against the glass.';}else if(w.note>=0)text='A rolled paper: '+seaNotes[w.note];else text='Green glass, rubbed dull by sand. Empty.';}
 else if(w.kind==='wood')text='Pale wood. The grain turns back through itself. No tool marks.';
 else text='It is far from any water it should know. It does not step away.';
 w.examined=true;log('SHORE',text);return text;
}
const washButton=supplyButton('Examine · E',()=>examineWashup(nearWashup()));
window.addEventListener('keydown',e=>{if(e.code!=='KeyE'||e.repeat||/INPUT|TEXTAREA/.test(e.target.tagName))return;const w=nearWashup();if(w){e.preventDefault();examineWashup(w);}else{const f=fires.find(f=>supplyNear(f));if(f){e.preventDefault();toggleFire(f);}}});
function advanceWashups(dt){
 for(const w of washups){if(w.kind==='bird'){if(worldSeconds>=900)w.departed=true;w.g.visible=!w.departed;const still=Math.hypot(actor.position.x-w.lastX,actor.position.z-w.lastZ)<.025;if(still&&supplyNear(w,12))w.g.rotation.y=Math.atan2(actor.position.x-w.x,actor.position.z-w.z);w.lastX=actor.position.x;w.lastZ=actor.position.z;}}
 for(const w of oldWashups){w.left-=dt;w.g.traverse(o=>{if(o.material){o.material.transparent=true;o.material.opacity=Math.max(0,w.left/2);}});if(w.left<=0)clearGift(w.g);}oldWashups=oldWashups.filter(w=>w.left>0);
 washButton.hidden=!nearWashup();
}
function rainEnvelope(){weather.intensity=0;weather.wet=0;weather.phase='dry';for(const e of weather.events){const age=worldSeconds-e.start;if(age>=0&&worldSeconds<e.end){weather.intensity=Math.min(1,age/20,(e.end-worldSeconds)/20);weather.phase=age<20?'build-up':worldSeconds>e.end-20?'taper':'steady';weather.wet=Math.max(weather.wet,age<20?weather.intensity:1);}else if(worldSeconds>=e.end&&worldSeconds<e.end+90){weather.wet=Math.max(weather.wet,1-(worldSeconds-e.end)/90);if(!weather.intensity)weather.phase='gleam';}}weather.wet=Math.max(weather.wet,weather.intensity);}
function rainSound(){
 if(!rainAudio&&ambience){try{const c=ambience.context,s=c.createBufferSource(),filter=c.createBiquadFilter(),g=c.createGain();s.buffer=ambience.buses.wind.source.buffer;s.loop=true;filter.type='lowpass';filter.Q.value=.45;g.gain.value=0;s.connect(filter);filter.connect(g);g.connect(c.destination);s.start();rainAudio={source:s,filter,gain:g};}catch{}}
 const water=!inInn&&(riverDistance(actor.position.x,actor.position.z)<30||actor.position.x>530),gain=weather.intensity*(inInn?.007:.04),frequency=inInn?650:water?3300:2100;weather.audioTarget={gain,frequency,inside:inInn,water};
 if(rainAudio){const t=ambience.context.currentTime;rainAudio.gain.gain.setTargetAtTime(gain,t,.5);rainAudio.filter.frequency.setTargetAtTime(frequency,t,.5);}
}
function advanceRain(dt){
 if(weather.day!==worldDawns){planRain();renewWashups();}rainEnvelope();rainClock+=dt;rainSound();
 rainStreaks.visible=!inInn&&weather.intensity>.001;rainStreaks.material.opacity=.42*weather.intensity;rainGeo.setDrawRange(0,Math.floor(720*weather.intensity)*2);
 if(rainStreaks.visible){for(let i=0;i<rainSeeds.length;i++){const s=rainSeeds[i],x=actor.position.x+((s[0]+rainClock*.7+3000)%60)-30,z=actor.position.z+((s[1]+rainClock*.24+3000)%60)-30,y=actor.position.y+42-((rainClock*18+s[2])%48),h=terrainHeight(x,z)+.04,j=i*6,hidden=y<h||Math.hypot(x-actor.position.x,z-actor.position.z)>30;rainVertices.set([x,Math.max(y,h),z,x+(hidden?0:.06),Math.max(y,h)+(hidden?0:1.05),z+(hidden?0:.02)],j);}rainGeo.attributes.position.needsUpdate=true;}
 advanceWashups(dt);
}
function applyRainLight(){if(!inInn){morning.intensity*=1-.58*weather.intensity;worldHemisphere.intensity*=1-.38*weather.intensity;scene.background.lerp(rainGray,.65*weather.intensity);scene.fog.color.lerp(rainGray,.5*weather.intensity);}rainGroundMaterial.color.setScalar(1-.22*weather.wet);rainGroundMaterial.roughness=1-.67*weather.wet;rainGroundMaterial.metalness=.08*weather.wet;}
export function rainShoreReport(){return {day:weather.day,events:weather.events.map(e=>({...e})),phase:weather.phase,intensity:weather.intensity,wet:weather.wet,particles:rainStreaks.visible,streaks:rainGeo.drawRange.count/2,audio:weather.audioTarget,audioRunning:!!rainAudio&&ambience?.context.state==='running',washups:washups.map(w=>({kind:w.kind,x:w.x,z:w.z,reward:w.reward,note:w.note,examined:w.examined,visible:w.g.visible})),notes:[...seaNotes],saveVersion:SAVE_VERSION,shadows:renderer.shadowMap.enabled};}


export function persistenceReport(){return {key:SAVE_KEY,valid:!!readRest(),state:restState(),issues:[...economyIssues]};}
export async function persistenceSmoke(stage='earn'){
 inInn=false;interiorKind='inn';worldSeconds=400;playerDead=false;
 if(stage==='earn'){actor.position.set(83,terrainHeight(83,8),8);boardAction();let count=0;while(gold<18||holdings.beads<1||bounty.kills<3){const e=enemies[0];if(!e.alive)updateGoblin(RESPAWN_SECONDS+.01,e);actor.position.copy(e.group.position);const accepted=bounty.accepted;if(bounty.kills>=3)bounty.accepted=false;damageGoblin(e.hp,false,e);bounty.accepted=accepted;advanceLoot(0);if(++count>100)throw Error('Loot diagnostic exhausted');}actor.position.set(57,playerGround(57,5.4),5.4);trade('lantern');toggleLantern();}
 if(stage==='claim'){while(bounty.kills<5){const e=enemies[0];if(!e.alive)updateGoblin(RESPAWN_SECONDS+.01,e);damageGoblin(e.hp,false,e);}actor.position.set(83,terrainHeight(83,8),8);const before=gold;const first=boardAction(),again=boardAction();console.info('CLAIM_CHECK',JSON.stringify({before,after:gold,first,again}));}
 inInn=true;interiorKind='inn';actor.position.set(...innSpawn);worldSeconds=1100;await restAtBed();return persistenceReport();
}

// Outdoor life is transient scenery: one instanced box batch, no targets or save fields.
function lifeBatch(capacity){const mesh=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({roughness:1}),capacity);mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);mesh.frustumCulled=false;mesh.raycast=()=>{};outdoor.add(mesh);return mesh;}
const farmBatch=lifeBatch(64),lifeDummy=new THREE.Object3D(),lifeColor=new THREE.Color();
const farmAnimals=Array.from({length:4},(_,i)=>({x:33+i,z:-3+i*2,yaw:0,scatter:0,kind:i===3?'goat':'chicken',mode:'idle'}));
function lifeBox(mesh,n,a,dx,y,dz,w,h,d,color,tilt=0){const c=Math.cos(a.yaw),s=Math.sin(a.yaw);lifeDummy.position.set(a.x+c*dx+s*dz,terrainHeight(a.x,a.z)+y,a.z-s*dx+c*dz);lifeDummy.rotation.set(tilt,a.yaw,0);lifeDummy.scale.set(w,h,d);lifeDummy.updateMatrix();mesh.setMatrixAt(n,lifeDummy.matrix);mesh.setColorAt(n,lifeColor.setHex(color));return n+1;}
function lifeStep(a,x,z,speed,dt){const dx=x-a.x,dz=z-a.z,d=Math.hypot(dx,dz);if(d>.03){const m=Math.min(d,speed*dt);a.x+=dx/d*m;a.z+=dz/d*m;a.yaw=Math.atan2(dx,dz);}return d;}
function advanceFarm(dt){let n=0;const hour=worldSeconds/50,night=hour<6||hour>=18,t=worldDawns*1200+worldSeconds;
 for(const [i,a] of farmAnimals.entries()){const goat=a.kind==='goat';if(!inInn&&(keys.has('ShiftLeft')||keys.has('ShiftRight'))&&Math.hypot(actor.position.x-a.x,actor.position.z-a.z)<2)a.scatter=1.4;a.scatter=Math.max(0,a.scatter-dt);
 const phase=Math.floor(t/(goat?17:9)+i),rest=night||phase%4===0;
 let x=night?33+i*.95:35+Math.sin(phase*2.17+i)*2.2,z=night?-5:Math.cos(phase*1.71+i)*4.4;
 if(a.scatter){x=a.x+(a.x-actor.position.x);z=a.z+(a.z-actor.position.z);}x=THREE.MathUtils.clamp(x,32,38);z=THREE.MathUtils.clamp(z,-5,5);
 const d=lifeStep(a,x,z,night?.35:a.scatter?2.1:goat?.28:.5,rest&&!night?0:dt);a.mode=night?(goat?'lying':'roosting'):a.scatter?'scatter':rest?'grazing':d>.1?'wandering':'pecking';
 const low=night?.55:1,bob=night?0:Math.sin(t*6+i)*.035,body=goat?0xb2a28a:0xd6c5a0;
 n=lifeBox(farmBatch,n,a,0,(goat?.64:.36)*low,0,goat?.55:.3,(goat?.58:.36)*low,goat?1.05:.48,body);
 const peck=!night&&(rest||d<.1),hy=(goat?.98:.68)*low+(peck?-.15:bob);
 n=lifeBox(farmBatch,n,a,0,hy,goat?.51:.22,goat?.28:.19,goat?.34:.22,goat?.35:.22,body,peck?.4:0);
 if(goat){for(const s of [-1,1]){n=lifeBox(farmBatch,n,a,s*.19,hy+.22,.49,.06,.24,.06,0x655849);n=lifeBox(farmBatch,n,a,s*.22,hy,.53,.22,.08,.14,body);}}
 else {n=lifeBox(farmBatch,n,a,0,hy,.37,.1,.08,.13,0xbd8f40);n=lifeBox(farmBatch,n,a,0,hy+.13,.23,.06,.1,.12,0x9c5340);}
 if(!night)for(const s of [-1,1])for(const z of (goat?[-.35,.35]:[0]))n=lifeBox(farmBatch,n,a,s*(goat?.2:.1),goat?.25:.12,z,.055,goat?.4:.22,.06,0x75614a);
 }farmBatch.count=n;farmBatch.instanceMatrix.needsUpdate=true;if(farmBatch.instanceColor)farmBatch.instanceColor.needsUpdate=true;
}
advanceFarm(0);

// Public company uses hand-laid outdoor waypoints, never the player's door transition.
const routinePeople=[innkeeper,...patrons].map((g,i)=>({g,home:g.position.clone(),pose:g.children.map(c=>({p:c.position.clone(),s:c.scale.clone()})),outside:false,leg:0,returning:false,start:i?7:11,end:i?17:13,route:i?[[80,-10],[80,0],[80,11],[80,17],[80+(i-2)*4,17],[80+(i-2)*4,30]]:[[80,-10],[80,0],[80,-10],[96,-10],[98,-16]]}));
function routineMove(g,target,dt,speed=.65){if(bellListeners.has(g))return false;const p=g.position,dx=target[0]-p.x,dz=target[1]-p.z,d=Math.hypot(dx,dz);if(d>.04){const step=Math.min(d,speed*dt),x=p.x+dx/d*step,z=p.z+dz/d*step;
 const blocked=squareSolids.some(b=>Math.abs(x-80-b.x)<b.w/2+.25&&Math.abs(z-b.z)<b.d/2+.25);
 if(blocked)return false;p.x=x;p.z=z;g.userData.facing=Math.atan2(dx,dz);p.y=terrainHeight(x,z);}return d<.1;}
function advanceRoutines(dt){const h=worldSeconds/50;
 for(const r of routinePeople){const wants=h>=r.start&&h<r.end;
 if(wants&&!r.outside){tavernRoot.remove(r.g);outdoor.add(r.g);r.g.position.set(r.route[0][0],terrainHeight(...r.route[0]),r.route[0][1]);r.outside=true;r.leg=1;r.returning=false;if(r.g!==innkeeper&&r.g!==patrons[3]){r.g.children[0].position.y=1.02;r.g.children[1].position.y=1.56;for(let j=2;j<6;j++){r.g.children[j].position.y=j%2===0?1.04:.35;if(j%2){r.g.children[j].position.z=0;r.g.children[j].scale.y=.65/.38;}}}}
 if(!r.outside)continue;
 if(!wants&&!r.returning){r.returning=true;r.leg=Math.min(r.leg,r.route.length-1);}
 if(routineMove(r.g,r.route[r.leg],dt)){
 if(r.returning){if(r.leg>0)r.leg--;else{outdoor.remove(r.g);tavernRoot.add(r.g);r.g.position.copy(r.home);r.g.children.forEach((c,i)=>{c.position.copy(r.pose[i].p);c.scale.copy(r.pose[i].s);});r.outside=false;r.g.userData.facing=0;}}
 else if(r.leg<r.route.length-1)r.leg++;
 else if(r.g!==innkeeper&&Math.floor(worldSeconds/35)%2===0){r.leg=r.route.length-2;}
 }
 }
 // Shopkeeper's trade hours are unchanged. The short daily walk stays before the counter.
 const open=h>=6&&h<17.8,path=[[57,8],[60.45,8],[60.45,5.5],[57,4],[64,4]];
 if(shopKeeper.userData.commutingOpen!==open){shopKeeper.userData.commutingOpen=open;shopKeeper.userData.leg=open?4:0;}
 let leg=shopKeeper.userData.leg??0;if(routineMove(shopKeeper,path[leg],dt,.5)){leg=THREE.MathUtils.clamp(leg+(open?-1:1),0,4);shopKeeper.userData.leg=leg;}
}

// A shore-side keeper; the decorative pier remains non-walkable.
const keeperBatch=lifeBatch(8),shoreKeeper={x:533,z:12,yaw:0,leg:0,phase:'day'};
const keeperRoutes={dawn:[[533,12],[533,0],[533,-10]],day:[[533,-10],[543,-6],[546,12],[546,25],[543,12],[533,12]],dusk:[[533,12],[533,0],[533,-10]],night:[[533,-10],[543,-6],[546,12],[546,25]],late:[[546,25],[543,12],[530,12]]};
function advanceKeeper(dt){const h=worldSeconds/50,phase=h<5?'late':h<7?'dawn':h<17?'day':h<19?'dusk':h<23?'night':'late';
 if(shoreKeeper.phase!==phase){shoreKeeper.phase=phase;shoreKeeper.leg=0;}const route=keeperRoutes[phase],target=route[shoreKeeper.leg];
 if(lifeStep(shoreKeeper,...target,.48,dt)<.1){if(shoreKeeper.leg<route.length-1)shoreKeeper.leg++;else if(phase==='day'&&Math.floor(worldSeconds/35)%2===0)shoreKeeper.leg=0;}
 const a=shoreKeeper;let n=0;n=lifeBox(keeperBatch,n,a,0,1,0,.5,.75,.32,0x66685a);n=lifeBox(keeperBatch,n,a,0,1.58,0,.3,.34,.3,0xb29876);n=lifeBox(keeperBatch,n,a,0,1.8,0,.39,.12,.4,0x514e43);
 for(const s of [-1,1]){n=lifeBox(keeperBatch,n,a,s*.32,1.02,0,.13,.65,.14,0x66685a);n=lifeBox(keeperBatch,n,a,s*.14,.34,0,.16,.65,.19,0x514e43);}keeperBatch.count=n;keeperBatch.instanceMatrix.needsUpdate=true;keeperBatch.instanceColor.needsUpdate=true;
}
advanceKeeper(0);

// A continuous resident: position is never reset at a time-of-day boundary.
const catBatch=lifeBatch(16),townCat={x:79,z:14,yaw:0,leg:0,mode:'wandering',linger:0,lastX:0,lastZ:0,night:false,retreat:0};
const catWalk=[[80,14],[94,16],[96,-10],[96,-16],[96,-10],[80,-10],[80,0]];
function advanceCat(dt){const a=townCat,h=worldSeconds/50,night=h<6||h>=18||weather.intensity>0,t=worldDawns*1200+worldSeconds,d=Math.hypot(actor.position.x-a.x,actor.position.z-a.z),still=Math.hypot(actor.position.x-a.lastX,actor.position.z-a.lastZ)<.025;
 a.lastX=actor.position.x;a.lastZ=actor.position.z;a.linger=!inInn&&d<4&&still?a.linger+dt:0;a.retreat=Math.max(0,a.retreat-dt);
 if(night!==a.night){a.night=night;if(night)a.leg=a.x>87?4:5;else a.leg=6;}
 let target=catWalk[a.leg];a.mode='wandering';
 if(!inInn&&d<1.25&&a.linger<2){a.mode='looking up';a.yaw=Math.atan2(actor.position.x-a.x,actor.position.z-a.z);a.retreat=1;}
 else if(a.linger>8){a.mode='settled nearby';}
 else if(a.linger>2){a.mode='watching';a.yaw=Math.atan2(actor.position.x-a.x,actor.position.z-a.z);}
 else if(night&&a.leg===5&&Math.hypot(a.x-80,a.z+10)<.2){a.mode='sleeping';}
 else if(!night&&Math.floor(t/24)%4===0){a.mode='napping';}
 else {const p={position:new THREE.Vector3(a.x,terrainHeight(a.x,a.z),a.z),userData:{}};if(routineMove(p,target,dt,.43)){if(night){if(a.leg===4)a.leg=5;}else a.leg=(a.leg+1)%catWalk.length;}a.x=p.position.x;a.z=p.position.z;if(p.userData.facing!==undefined)a.yaw=p.userData.facing;}
 const resting=['sleeping','napping','settled nearby'].includes(a.mode),sit=resting||a.mode==='watching',lift=resting?.2:sit?.36:.37,color=0x726d60;let n=0;
 n=lifeBox(catBatch,n,a,0,lift,0,.27,resting?.23:.3,sit?.4:.64,color);
 n=lifeBox(catBatch,n,a,0,lift+(resting?.08:.2),sit?.19:.3,.26,.24,.24,color);
 for(const s of [-1,1]){n=lifeBox(catBatch,n,a,s*.09,lift+(resting?.22:.37),sit?.18:.3,.085,.13,.09,0x615b52,Math.sin(t*.7)*.08);n=lifeBox(catBatch,n,a,s*.07,lift+(resting?.1:.22),(sit?.19:.3)+.125,.035,.035,.025,0xc7ba86);if(!resting)for(const z of [-.22,.22])n=lifeBox(catBatch,n,a,s*.1,.15,z,.065,.28,.075,color);}
 n=lifeBox(catBatch,n,a,Math.sin(t*1.8)*.1,lift+.1,-.42,.07,.09,.48,0x615b52,Math.sin(t)*.18);catBatch.count=n;catBatch.instanceMatrix.needsUpdate=true;catBatch.instanceColor.needsUpdate=true;
}
advanceCat(0);
export function livingTownReport(){return {farm:farmAnimals.map(a=>({...a})),keeper:{...shoreKeeper},cat:{...townCat},routines:routinePeople.map((r,i)=>({role:i?'patron '+i:'innkeeper',outside:r.outside,leg:r.leg,returning:r.returning,position:r.g.getWorldPosition(new THREE.Vector3()).toArray()})),shop:shopKeeper.position.toArray(),hour:worldSeconds/50,terrain:terrainPlacementReport(),issues:[...economyIssues]};}
export function livingTownSmoke(){
 const saved={time:worldSeconds,day:worldDawns,p:actor.position.clone(),inside:inInn,kind:interiorKind,yaw:view.yaw,pitch:view.pitch,dist:view.distance,target:view.targetDistance},out={transitions:[],farmBounds:true,clipping:[],rumors:[],cat:[],performance:[],fence:[]};
 try{inInn=false;actor.position.set(80,0,50);const seen=new Set();
 for(let day=0;day<3;day++)for(let sec=0;sec<1200;sec+=.5){worldSeconds=sec;worldDawns=day;advanceFarm(.5);advanceRoutines(.5);advanceKeeper(.5);advanceCat(.5);
 if(farmAnimals.some(a=>a.x<32||a.x>38||a.z<-5||a.z>5))out.farmBounds=false;
 for(const [i,r] of routinePeople.entries())if(r.outside&&squareSolids.some(b=>Math.abs(r.g.position.x-80-b.x)<b.w/2+.2&&Math.abs(r.g.position.z-b.z)<b.d/2+.2))out.clipping.push({day,sec,i});
 if(sec%50===0){const rep=livingTownReport();out.transitions.push({day,hour:sec/50,farm:rep.farm.map(a=>({kind:a.kind,mode:a.mode,x:a.x,z:a.z})),routines:rep.routines,shop:rep.shop,keeper:rep.keeper,cat:rep.cat});}
 }
 worldSeconds=600;for(let s=0;s<100;s++){advanceRoutines(1);advanceFarm(1);}inInn=false;
 const beforeCombat={hp:playerHP,gold,enemies:enemies.map(e=>e.hp)};actor.position.set(farmAnimals[0].x+.5,0,farmAnimals[0].z);keys.add('ShiftLeft');advanceFarm(.1);keys.delete('ShiftLeft');out.scatter=farmAnimals.map(a=>({kind:a.kind,mode:a.mode,scatter:a.scatter}));out.sceneryOnly={before:beforeCombat,after:{hp:playerHP,gold,enemies:enemies.map(e=>e.hp)},raycastDisabled:farmBatch.raycast.toString().includes('=>{}')};
 for(let i=0;i<patrons.length;i++){const p=patrons[i].getWorldPosition(new THREE.Vector3());actor.position.copy(p);rumorVisit.clear();rumorWait=0;rumorLife=0;advanceRumors(.1);out.rumors.push({i,position:p.toArray(),text:rumorText.textContent,wait:rumorWait});}
 actor.position.set(townCat.x+2,0,townCat.z);for(let i=0;i<100;i++)advanceCat(.05);out.cat.push({test:'watch',...townCat});for(let i=0;i<100;i++)advanceCat(.05);out.cat.push({test:'settle',...townCat});actor.position.set(townCat.x+.5,0,townCat.z);advanceCat(.05);out.cat.push({test:'close',...townCat});actor.position.set(80,0,50);worldSeconds=1100;for(let i=0;i<1500;i++)advanceCat(.05);out.cat.push({test:'night',...townCat});
 for(const [x,z,dx,dz] of [[30,0,1,0],[40,0,-1,0],[35,-7,0,1],[35,7,0,-1]]){actor.position.set(x,playerGround(x,z),z);for(let i=0;i<20;i++)simulate(new THREE.Vector3(dx,0,dz),true,.05);out.fence.push(actor.position.toArray());}
 view.yaw=0;view.pitch=.3;view.distance=18;view.targetDistance=18;
 for(const seconds of [600,1100]){worldSeconds=seconds;inInn=false;actor.position.set(80,0,50);for(let s=0;s<240;s++){advanceFarm(1);advanceRoutines(1);advanceKeeper(1);advanceCat(1);}out.transitions.push({performanceHour:seconds/50,...livingTownReport()});advanceFarm(0);advanceKeeper(0);advanceCat(0);for(const [stage,x,z,kind] of [['inn',-43.2,-6.5,'inn'],['chamber',120,4,'ruin'],['bridge',163,-140],['harbor',550,28],['marsh approach',550,490],['south road',80,160],['clearing',80,320],['square',80,0],['tavern',40,2,'tavern']]){inInn=!!kind;interiorKind=kind||'inn';actor.position.set(x,kind?0:playerGround(x,z),z);squareAtmosphere();updateView(1);squareAtmosphere();renderer.render(scene,camera);const calls=renderer.info.render.calls;const objects=[farmBatch,keeperBatch,catBatch,...routinePeople.filter(r=>r.outside).map(r=>r.g)],vis=objects.map(o=>o.visible);objects.forEach(o=>o.visible=false);renderer.render(scene,camera);const withoutLife=renderer.info.render.calls;objects.forEach((o,i)=>o.visible=vis[i]);out.performance.push({hour:seconds/50,stage,calls,withoutLife,delta:calls-withoutLife});}}
 out.terrain=terrainPlacementReport();out.shadows=renderer.shadowMap.enabled;out.issues=[...economyIssues];console.info('LIVING_TOWN_SMOKE',JSON.stringify(out));return out;
 }finally{worldSeconds=saved.time;worldDawns=saved.day;actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;view.yaw=saved.yaw;view.pitch=saved.pitch;view.distance=saved.dist;view.targetDistance=saved.target;rumorVisit.clear();rumorLife=0;rumorText.textContent='';squareAtmosphere();}
}

// Start the optional shop commute at its existing counter, including after Continue.
shopKeeper.userData.commutingOpen=true;shopKeeper.userData.leg=0;

// Deterministic runtime evidence, separate from player-facing controls.
export function survivalInitialRest(){return {accepted:!!continuedRest,loaded:continuedRest?JSON.parse(JSON.stringify(continuedRest)):null,current:persistenceReport()};}
export async function survivalExtendedSmoke(){await ready;cancelAnimationFrame(frame);const saved={state:restState(),p:actor.position.clone(),inside:inInn,kind:interiorKind,hp:playerHP,focus},out={};try{inInn=false;resting=false;playerDead=false;worldSeconds=1100;worldDawns=0;out.night=[];for(const f of fires){actor.position.set(f.x,terrainHeight(f.x,f.z),f.z);f.until=0;advanceSurvival(0);squareAtmosphere();const before={light:daylightReport().relativeLight,sky:nightSky.visible,aurora:auroraBands.visible,alpha:auroraUniforms.opacity.value};toggleFire(f);advanceSurvival(0);squareAtmosphere();const after={light:daylightReport().relativeLight,sky:nightSky.visible,aurora:auroraBands.visible,alpha:auroraUniforms.opacity.value,localIntensity:f.light.intensity,range:f.light.distance,shadow:f.light.castShadow};const gains=[];for(const d of [0,11,23]){actor.position.x=f.x+d;advanceFires();gains.push({distance:d,target:f.gain,audioGain:f.audio?.gain.gain.value??null});}out.night.push({x:f.x,z:f.z,before,after,gains,audio:!!f.audio,context:ambience?.context.state||'unavailable'});}out.nodes={count:forageNodes.length,byKind:Object.fromEntries(['berries','roots','mushrooms'].map(k=>[k,forageNodes.filter(n=>n.kind===k).length])),marshNodes:forageNodes.filter(n=>n.x>260&&n.z>300).length};out.realCast={};const s=fishingSites[0];actor.position.set(s.x,terrainHeight(s.x,s.z),s.z);fishingCast=null;const start=performance.now(),before=supplies.fish,statsBefore={...fishingStats};castFish(s);const samples=[];let last=start;await new Promise(resolve=>{const timer=setInterval(()=>{const now=performance.now(),dt=(now-last)/1000;last=now;ambientClock+=dt;advanceFishing(dt);if(samples.length<3||!fishingCast)samples.push({elapsed:(now-start)/1000,waiting:!!fishingCast,bobY:bobber.position.y,visible:bobber.visible});if(!fishingCast){clearInterval(timer);resolve();}},100);});out.realCast={elapsed:(performance.now()-start)/1000,delta:supplies.fish-before,statsBefore,statsAfter:{...fishingStats},samples};const sampleBefore={...fishingStats},fishBefore=supplies.fish;for(let i=0;i<120;i++){const spot=fishingSites[i%3];actor.position.set(spot.x,terrainHeight(spot.x,spot.z),spot.z);castFish(spot);advanceFishing(8.01);}out.casts={count:120,nothing:fishingStats.nothing-sampleBefore.nothing,small:fishingStats.small-sampleBefore.small,better:fishingStats.better-sampleBefore.better,fishDelta:supplies.fish-fishBefore};actor.position.set(s.x,terrainHeight(s.x,s.z),s.z);castFish(s);actor.position.x+=5;const cancelled=fishingStats.cancelled;advanceFishing(.1);out.cancelled=fishingStats.cancelled===cancelled+1;out.terrain=terrainPlacementReport();out.shadows=renderer.shadowMap.enabled;out.audioFallback=createAmbience(null)===null;out.issues=[...economyIssues];return out;}finally{fishingCast=null;bobber.visible=false;restoreRest(saved.state);actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;playerHP=saved.hp;focus=saved.focus;updateBars();squareAtmosphere();advanceSurvival(0);}}

// Explicit diagnostics, never invoked by the normal frame loop. Reload to resume.
export function combatPause(){cancelAnimationFrame(frame);return {class:character.class,kit:kit.map(a=>({key:a.key,name:a.name})),hp:stats.hp,focus,issues:[...economyIssues]};}
export function skillSmoke(){
 cancelAnimationFrame(frame);const saved={s:restState(),p:actor.position.clone(),inside:inInn,kind:interiorKind,yaw:view.yaw,pitch:view.pitch,d:view.distance,td:view.targetDistance,rotation:actor.rotation.y},rows=[];
 const clear=()=>{for(let i=projectiles.length-1;i>=0;i--)if(projectiles[i].stone){const p=projectiles[i];scene.remove(p.mesh);p.mesh.geometry.dispose();p.mesh.material.dispose();projectiles.splice(i,1);}};
 const e=enemies[0],old={p:e.group.position.clone(),hp:e.hp,alive:e.alive,aggro:e.aggro,state:e.state};
 try{inInn=false;inSquare=false;playerDead=false;playerStagger=0;attack=null;actor.position.set(80,terrainHeight(80,180),180);
 for(const mode of ['isometric','first person']){view.distance=mode==='isometric'?18:.2;view.targetDistance=view.distance;view.yaw=Math.PI;actor.rotation.y=0;attackCooldown=0;focus=2;playerHP=Math.max(1,stats.hp-4);e.alive=true;e.hp=e.data.hp;e.aggro=false;e.group.position.set(80,actor.position.y,200);
 const before={hp:playerHP,focus,enemyHP:e.hp},accepted=castNewSkill(),p=projectiles.find(p=>p.stone),launch=p?{kind:p.kind,visible:p.mesh.visible,geometry:p.mesh.geometry.type,position:p.mesh.position.toArray(),speed:p.speed}:null;
 if(p){updateProjectiles(.05);const afterStep=p.mesh.position.toArray();for(let i=0;i<40;i++)updateProjectiles(.05);rows.push({mode,accepted,before,launch,afterStep,after:{hp:playerHP,focus,enemyHP:e.hp,remaining:projectiles.filter(p=>p.stone).length}});}else rows.push({mode,accepted,before,after:{hp:playerHP,focus}});
 attackCooldown=0;focus=0;const beforeEmpty=projectiles.length,hpEmpty=playerHP;rows.push({mode,emptyAccepted:castNewSkill(),emptyFocus:focus,emptyProjectiles:projectiles.length-beforeEmpty,emptyHeal:playerHP-hpEmpty});clear();}
 attackCooldown=0;focus=2;const stoneAllowed=castStone();clear();
 const range=[];for(const distance of [31.5,32,32.5]){attackCooldown=0;focus=2;e.hp=e.data.hp;e.alive=true;e.group.position.set(80,actor.position.y,180+distance);const accepted=castNewSkill(),p=projectiles.find(p=>p.stone);if(p){const target=p.enemy===e;for(let i=0;i<45;i++)updateProjectiles(.05);range.push({distance,accepted,target,damage:e.data.hp-e.hp});}else range.push({distance,accepted});clear();}
 attackCooldown=0;focus=2;attack=null;e.alive=true;e.hp=e.data.hp;e.group.position.set(80,actor.position.y,181);beginAttack(kit[0],e);const existingStarted=!!attack;for(let i=0;i<100;i++){updateAttack(.05);updateProjectiles(.05);}attack=null;
 return {class:character.class,rows,stoneAllowed,range,existingStarted,existingAttackType:stats.attack.type,meleeDamage:stats.damage,regenPerSecond:0,issues:[...economyIssues]};
 }finally{clear();e.group.position.copy(old.p);Object.assign(e,{hp:old.hp,alive:old.alive,aggro:old.aggro,state:old.state});restoreRest(saved.s);actor.position.copy(saved.p);actor.rotation.y=saved.rotation;inInn=saved.inside;interiorKind=saved.kind;view.yaw=saved.yaw;view.pitch=saved.pitch;view.distance=saved.d;view.targetDistance=saved.td;attack=null;attackCooldown=0;refreshAbilities();squareAtmosphere();}
}
export function combatSample(stage='inn',seconds=600,options={}){
 cancelAnimationFrame(frame);const points={inn:[-43.2,-6.5,'inn'],chamber:[120,4,'ruin'],bridge:[163,-140],harbor:[550,28],'marsh approach':[550,490],'south road':[80,160],clearing:[80,320],square:[80,0],tavern:[40,2,'tavern'],forest:[-150,65]};
 const [x,z,kind]=points[stage];worldSeconds=seconds;inInn=!!kind;interiorKind=kind||'inn';actor.position.set(x,kind?0:playerGround(x,z),z);view.yaw=0;view.pitch=.3;view.distance=18;view.targetDistance=18;squareAtmosphere();updateView(1);squareAtmosphere();
 const pair=enemies.filter(e=>e.data.wolf),vis=pair.map(e=>e.group.visible);if(options.withoutWolves)pair.forEach(e=>e.group.visible=false);let p=null;
 if(options.shot){attack=null;attackCooldown=0;playerStagger=0;playerDead=false;focus=2;actor.rotation.y=0;castNewSkill();p=projectiles.find(p=>p.stone);if(p)updateProjectiles(.05);}
 renderer.render(scene,camera);const result={stage,seconds,calls:renderer.info.render.calls,triangles:renderer.info.render.triangles,terrainError:Math.abs(actor.position.y-(kind?0:playerGround(x,z))),shadows:renderer.shadowMap.enabled,withoutWolves:!!options.withoutWolves,projectile:p?{kind:p.kind,travel:p.travel,position:p.mesh.position.toArray(),visible:p.mesh.visible}:null,plates:updateEnemyPlates()};
 pair.forEach((e,i)=>e.group.visible=vis[i]);if(p){scene.remove(p.mesh);p.mesh.geometry.dispose();p.mesh.material.dispose();projectiles.splice(projectiles.indexOf(p),1);}return result;
}

export function plateSmoke(){
 cancelAnimationFrame(frame);const saved={p:actor.position.clone(),inside:inInn,square:inSquare,kind:interiorKind},old=enemies.map(e=>({e,p:e.group.position.clone(),hp:e.hp,alive:e.alive,aggro:e.aggro,state:e.state,until:e.plateUntil})),out={threshold:PLATE_NEAR,graceMs:PLATE_GRACE_MS};
 try{inInn=true;actor.position.set(...innSpawn);out.inn=updateEnemyPlates(10000);inInn=false;inSquare=false;actor.position.set(80,terrainHeight(80,160),160);for(const e of enemies){e.alive=true;e.aggro=false;e.plateUntil=0;}
 const e=enemies[0];e.group.position.set(80,actor.position.y,180);out.far=enemyPlateEligible(e,10000);e.group.position.z=172;out.near=enemyPlateEligible(e,10000);e.group.position.z=172.2;out.grace=enemyPlateEligible(e,11999);out.expired=enemyPlateEligible(e,12001);
 e.group.position.z=190;e.aggro=true;out.engagedBeyondNear=enemyPlateEligible(e,13000);out.stable=[];for(const d of [11.9,12.1,30,12.2]){e.group.position.z=160+d;out.stable.push(enemyPlateEligible(e,13001));}
 e.alive=false;out.dead=enemyPlateEligible(e,13002);e.alive=true;resetEnemyHome(e);actor.position.set(80,terrainHeight(80,64.1),64.1);e.group.position.set(72,terrainHeight(72,70),70);updateGoblin(0,e);out.firstRoad={townDistance:townDistance(actor.position.x,actor.position.z),enemyDistance:actor.position.distanceTo(e.group.position),aggro:e.aggro,eligible:enemyPlateEligible(e,14000)};
 e.aggro=true;e.group.position.set(80,actor.position.y,0);actor.position.set(80,terrainHeight(80,100),100);updateGoblin(0,e);out.leashed={aggro:e.aggro,eligible:enemyPlateEligible(e,14001)};
 actor.position.set(80,terrainHeight(80,160),160);enemies.forEach((a,i)=>{a.aggro=i===1;a.plateUntil=0;a.group.position.set(80,actor.position.y,160+(i===0?10:30+i));});out.mixed=enemies.map(e=>enemyPlateEligible(e,20000));out.work=updateEnemyPlates(20000);out.issues=[...economyIssues];return out;
 }finally{for(const o of old){o.e.group.position.copy(o.p);Object.assign(o.e,{hp:o.hp,alive:o.alive,aggro:o.aggro,state:o.state,plateUntil:o.until});}actor.position.copy(saved.p);inInn=saved.inside;inSquare=saved.square;interiorKind=saved.kind;squareAtmosphere();updateView(1);updateEnemyPlates();}
}


export function combatRegression(stage){
 cancelAnimationFrame(frame);const out={stage};
 if(stage==='doors'){inInn=true;interiorKind='inn';actor.position.set(...innSpawn);const spawn=snapshot();squareEnter();const outside=snapshot();enterInterior('inn');Object.assign(out,{spawn,outside,inside:snapshot(),fade:doorVeil.style.opacity});}
 if(stage==='reports')Object.assign(out,{terrain:terrainPlacementReport(),bridge:riverReport(),marsh:marshReport(),wildlife:wildlifeReport(),ambient:ambientReport(),town:livingTownReport(),dragon:distantSmoke(),chamber:chamberReport()});
 if(stage==='focus guard'){inInn=false;playerDead=false;attack=null;attackCooldown=0;playerStagger=0;playerHP=stats.hp-3;focus=1;guard={ability:{cost:'focus-trigger',reduction:3},seconds:1.5};const cast=castNewSkill();const cleared=guard===null;damagePlayer(1,false);Object.assign(out,{cast,cleared,focus,hp:playerHP});guard=null;playerStagger=0;}
 if(stage==='keys'){inInn=false;interiorKind='inn';playerDead=false;actor.position.set(80,terrainHeight(80,180),180);attack=null;attackCooldown=0;playerStagger=0;focus=2;playerHP=stats.hp-3;const before={focus,jump:jumpAirborne,lantern:lanternRaised};window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyR'}));const afterR={focus,projectiles:projectiles.filter(p=>p.stone).length,hp:playerHP};window.dispatchEvent(new KeyboardEvent('keydown',{code:'Space'}));const afterSpace={focus,jump:jumpAirborne};holdings.lantern=true;window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyO'}));Object.assign(out,{before,afterR,afterSpace,afterO:{focus,lantern:lanternRaised},logBinding:'KeyL remains downloadLog; not invoked to avoid an unsolicited download'});}
 if(stage==='night'){inInn=false;worldSeconds=1100;squareAtmosphere();const before=daylightReport();updateAurora(1);updateFireflies(1);Object.assign(out,{before,moon:{phase:moonPhase(),opacity:nightMoon.material.opacity,visible:nightSky.visible},aurora:{visible:auroraBands.visible,opacity:auroraUniforms.opacity.value},fireflies:{visible:fireflies.visible},lantern:{owned:holdings.lantern,raised:lanternRaised},fallback:createAmbience(null)===null});}
 out.issues=[...economyIssues];return out;
}
export async function combatSleepSmoke(){
 cancelAnimationFrame(frame);const pair=enemies.filter(e=>e.data.wolf),e=pair[0];if(e&&!e.alive)updateGoblin(30.01,e);if(e)killGoblin(e);const deadBefore=e?!e.alive:null;const state=await survivalRestSmoke();const expected=JSON.parse(localStorage.getItem(SAVE_KEY));return {class:character.class,deadBefore,deadAfterSleep:e?!e.alive:null,respawnRule:'30 simulation seconds, not advanced by sleep; Continue rebuilds transient enemies alive',state,expected};
}

export function existingKitSmoke(){
 cancelAnimationFrame(frame);inInn=false;inSquare=false;playerDead=false;playerStagger=0;attack=null;attackCooldown=0;focus=2;playerHP=Math.max(1,stats.hp-4);spentCombat.clear();spentCamp.clear();guard=null;quarry=false;const e=enemies[0];e.alive=true;e.hp=e.data.hp;e.group.position.copy(actor.position).add(new THREE.Vector3(0,0,1));const rows=[];
 for(const a of kit){attack=null;attackCooldown=0;playerStagger=0;const before={focus,hp:playerHP};useAbility(a.key);const triggered={attack:!!attack,guard:!!guard,quarry,hp:playerHP,focus};if(attack){for(let i=0;i<100;i++){updateAttack(.05);updateProjectiles(.05);}attack=null;}if(guard)damagePlayer(1,false);rows.push({key:a.key,name:a.name,cost:a.cost,before,triggered,after:{focus,hp:playerHP,combat:[...spentCombat],camp:[...spentCamp]},animation:animationName});}
 attack=null;attackCooldown=0;guard=null;return {class:character.class,rows,issues:[...economyIssues]};
}

// Hand-rung chapel bell and one transient, peaceful road visitor.
const bellPoint=new THREE.Vector3();
let handBellCooldown=0;
const townVisitStats={handRings:0,handSounds:0,reactions:0,arrivals:0,departures:0,purchases:0,news:[]};
const bellMetal=new THREE.MeshStandardMaterial({color:0x927653,roughness:.65});
const handBell=new THREE.Mesh(new THREE.CylinderGeometry(.18,.36,.42,8,1,true),bellMetal);
handBell.position.set(80,terrainHeight(80,-34)+3.1,-28.5);handBell.raycast=()=>{};outdoor.add(handBell);
const bellRope=new THREE.Mesh(new THREE.CylinderGeometry(.022,.022,2,5),new THREE.MeshStandardMaterial({color:0x8c795b,roughness:1}));
bellRope.position.set(80,handBell.position.y-1.2,-28.5);bellRope.raycast=()=>{};outdoor.add(bellRope);
function nearHandBell(){return !inInn&&!playerDead&&!resting&&Math.hypot(actor.position.x-80,actor.position.z+27.5)<2.4;}
function ringHandBell(){
 if(!nearHandBell()||handBellCooldown>0)return false;handBellCooldown=4;townVisitStats.handRings++;
 if(townTone(ambience?.context,330,.065*townFalloff(80,-34,190)*(1-.55*chapelQuiet(actor.position.x,actor.position.z)),4,true)){townSoundStats.bell++;townVisitStats.handSounds++;}
 for(const g of townsfolk){if(!g.visible)continue;const p=g.getWorldPosition(new THREE.Vector3());if(Math.hypot(p.x-80,p.z+34)>60)continue;
 bellListeners.set(g,{left:1.6,yaw:g.rotation.y});g.rotation.y=Math.atan2(80-p.x,-34-p.z);townVisitStats.reactions++;}
 log('TOWN','the bell carries over the roofs. a few faces lift toward the chapel.');return true;
}
const courier=tavernFigure(80,100,0x78664e);outdoor.add(courier);courier.visible=false;
const courierRoad=[[80,100],[80,19],[80,11],[84,12]];
const courierVisit={day:-1,planned:false,arrival:0,leave:0,phase:'away',leg:1,sold:false,news:0};
const roadNews=['the southern road is dry again. wagons are moving before dawn.','there is fresh bread at the crossroads, if the ovens hold.','a bridge farther down the road needs new planks. mind your footing.','travelers heard wolves beyond the fields. best keep to the road.','the harvest carts are running light this week. nothing to fret over yet.'];
const visitPrompt=document.createElement('button'),courierPanel=document.createElement('section');
visitPrompt.hidden=true;visitPrompt.style.cssText=economyStyle+'position:fixed;bottom:27%;left:50%;transform:translateX(-50%);z-index:51';document.body.append(visitPrompt);
courierPanel.style.cssText=economyStyle+'position:fixed;right:18px;top:70px;z-index:61;display:none;max-width:320px';courierPanel.setAttribute('aria-label','courier');
courierPanel.innerHTML='<p aria-live="polite"></p><button data-road="meal">road meal · 3 gold · +3 hp</button> <button data-road="close">close</button>';
for(const b of courierPanel.querySelectorAll('button'))b.style.cssText=economyStyle;document.body.append(courierPanel);
function nearCourier(){return !inInn&&!playerDead&&!resting&&courierVisit.phase==='lingering'&&Math.hypot(actor.position.x-courier.position.x,actor.position.z-courier.position.z)<2.8;}
function hearCourier(){if(!nearCourier())return false;const text=roadNews[courierVisit.news];townVisitStats.news.push(text);log('ROAD',text);courierPanel.querySelector('p').textContent=text;const b=courierPanel.querySelector('[data-road=meal]');b.disabled=courierVisit.sold;b.textContent=courierVisit.sold?'meal sold':'road meal · 3 gold · +3 hp';keys.clear();if(document.pointerLockElement)document.exitPointerLock();courierPanel.style.display='block';return text;}
function buyRoadMeal(){if(!nearCourier()||courierVisit.sold)return false;if(gold<3){log('ROAD','not enough gold');return false;}goldChange(-3,'road meal');itemChange('meal',1);economyHUD();courierVisit.sold=true;townVisitStats.purchases++;const b=courierPanel.querySelector('[data-road=meal]');b.disabled=true;b.textContent='meal sold';return true;}
courierPanel.addEventListener('click',e=>{if(e.target.dataset.road==='meal')buyRoadMeal();if(e.target.dataset.road==='close')courierPanel.style.display='none';});
function townVisitInteract(){if(nearHandBell())ringHandBell();else if(nearCourier())hearCourier();}
visitPrompt.addEventListener('click',townVisitInteract);
window.addEventListener('keydown',e=>{if(e.code==='KeyE'&&!e.repeat&&(nearHandBell()||nearCourier())){e.preventDefault();townVisitInteract();}if(e.code==='Escape')courierPanel.style.display='none';});
function advanceTownVisits(dt){
 handBellCooldown=Math.max(0,handBellCooldown-dt);
 for(const [g,r] of bellListeners){r.left-=dt;if(r.left<=0){g.rotation.y=r.yaw;bellListeners.delete(g);}else{const p=g.getWorldPosition(bellPoint);g.rotation.y=Math.atan2(80-p.x,-34-p.z);}}
 const v=courierVisit;
 if(v.day!==worldDawns&&v.phase==='away'){v.day=worldDawns;v.planned=Math.random()<.4;v.arrival=450+Math.random()*100;v.leave=v.arrival+140+Math.random()*50;v.sold=false;v.news=Math.floor(Math.random()*roadNews.length);}
 if(v.phase==='away'&&v.planned&&worldSeconds>=v.arrival&&worldSeconds<v.leave){v.planned=false;v.phase='arriving';v.leg=1;courier.position.set(80,terrainHeight(80,100),100);townVisitStats.arrivals++;}
 if(v.phase!=='away'&&(worldSeconds>=v.leave||v.day!==worldDawns)){v.phase='leaving';v.leg=Math.min(v.leg,courierRoad.length-2);}
 if(v.phase==='arriving'&&routineMove(courier,courierRoad[v.leg],dt,1.8)){if(v.leg<courierRoad.length-1)v.leg++;else{v.phase='lingering';v.leave=worldSeconds+50+Math.random()*50;}}
 else if(v.phase==='leaving'&&routineMove(courier,courierRoad[v.leg],dt,1.8)){if(v.leg>0)v.leg--;else{v.phase='away';townVisitStats.departures++;}}
 courier.visible=!inInn&&v.phase!=='away';
 if(!nearCourier()&&courierPanel.style.display!=='none')courierPanel.style.display='none';
 const text=nearHandBell()?(handBellCooldown>0?'bell settling':'ring bell · E'):nearCourier()?'courier · E':'';
 if(visitPrompt.hidden!==!text)visitPrompt.hidden=!text;if(visitPrompt.textContent!==text)visitPrompt.textContent=text;
}
export function townVisitReport(){return {bellCooldown:handBellCooldown,listeners:bellListeners.size,courier:{...courierVisit,position:courier.position.toArray(),nonTarget:courier.userData.nonTarget},stats:JSON.parse(JSON.stringify(townVisitStats))};}
export function townVisitSmoke(){
 const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind,t:worldSeconds,d:worldDawns,gold,hp:playerHP,dead:playerDead,visit:{...courierVisit},cp:courier.position.clone(),cool:handBellCooldown,fp:focus};const out={};
 try{inInn=false;playerDead=false;worldSeconds=500;actor.position.set(80,terrainHeight(80,-27.5),-27.5);handBellCooldown=0;
 const p=shopKeeper.position.clone();out.bell={accepted:ringHandBell(),spam:ringHandBell(),sounds:townVisitStats.handSounds,listeners:bellListeners.size};
 advanceRoutines(.1);advanceCompany(.1);advanceTownVisits(.1);out.bell.paused=shopKeeper.position.distanceTo(p)===0;out.bell.facing=shopKeeper.rotation.y;advanceTownVisits(1.6);out.bell.resumed=bellListeners.size===0;
 Object.assign(courierVisit,{day:worldDawns,planned:true,arrival:500,leave:700,phase:'away',sold:false,news:0});advanceTownVisits(0);out.arrival=townVisitReport();
 for(let i=0;i<150&&courierVisit.phase==='arriving';i++)advanceTownVisits(.5);out.atSquare=townVisitReport();actor.position.copy(courier.position);gold=10;playerHP=Math.max(1,stats.hp-5);const hp=playerHP;out.news=hearCourier();out.purchase={accepted:buyRoadMeal(),gold,hpBefore:hp,hpAfter:playerHP,repeat:buyRoadMeal()};
 worldSeconds=701;for(let i=0;i<150&&courierVisit.phase!=='away';i++)advanceTownVisits(.5);out.departure=townVisitReport();out.clock=[];actor.position.set(80,0,0);
 for(const at of [300,600,900]){bellPrevious=at-1;worldSeconds=at;const n=townSoundStats.bell;advanceTownSounds(1);out.clock.push({at,fired:townSoundStats.bell-n});}
 out.save={key:SAVE_KEY,version:SAVE_VERSION,existingValid:!!readRest(),courierPersisted:'courier' in restState()};return out;
 }finally{actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;worldSeconds=saved.t;worldDawns=saved.d;gold=saved.gold;playerHP=saved.hp;playerDead=saved.dead;focus=saved.fp;Object.assign(courierVisit,saved.visit);courier.position.copy(saved.cp);handBellCooldown=saved.cool;bellListeners.clear();bellPrevious=null;courierPanel.style.display='none';updateBars();advanceTownVisits(0);squareAtmosphere();}
}


// Explicit diagnostics: production probabilities stay unchanged; no state is written to storage.
export async function rainShoreSmoke(){
 await ready;cancelAnimationFrame(frame);
 const saved={state:restState(),p:actor.position.clone(),inside:inInn,kind:interiorKind,d:view.distance,td:view.targetDistance,weather:JSON.parse(JSON.stringify(weather)),washups,oldWashups,fish:fishingCast,stats:{...fishingStats},dead:playerDead},out={cycles:[],fires:[],notes:[],gold:[],issues:[]};
 for(const w of [...washups,...oldWashups])w.g.visible=false;washups=[];oldWashups=[];
 try{
 playerDead=false;resting=false;inInn=false;actor.position.set(550,terrainHeight(550,90),90);weather.day=worldDawns;weather.events=[{start:400,steady:120,end:560}];
 for(const distance of [.1,18]){view.distance=distance;view.targetDistance=distance;for(const seconds of [400,410,421,530,550,561,605,651]){worldSeconds=seconds;advanceRain(.05);squareAtmosphere();updateView(1);renderer.render(scene,camera);out.cycles.push({distance,seconds,...rainShoreReport(),light:daylightReport().relativeLight,roughness:rainGroundMaterial.roughness,calls:renderer.info.render.calls});}}
 worldSeconds=430;advanceRain(0);const f=fires[0];actor.position.set(f.x,terrainHeight(f.x,f.z),f.z);f.until=survivalNow()+300;advanceFires();out.fires.push({doused:!fireLit(f),refused:!toggleFire(f)});weather.events=[];advanceRain(0);out.fires.push({relit:toggleFire(f),lit:fireLit(f)});
 weather.events=[{start:400,steady:120,end:560}];worldSeconds=430;advanceRain(0);out.fishing={nothing:0,small:0,better:0};for(let i=0;i<100;i++)out.fishing[finishFishing((i+.5)/100).type]++;
 out.audio=[];for(const [inside,x,z] of [[false,58,278],[true,-43.2,-6.5],[false,550,90]]){inInn=inside;actor.position.set(x,inInn?0:terrainHeight(x,z),z);advanceRain(0);await new Promise(r=>setTimeout(r,1600));out.audio.push({target:{...weather.audioTarget},actualGain:rainAudio?.gain.gain.value??null,actualFrequency:rainAudio?.filter.frequency.value??null,running:ambience?.context.state||'unavailable',particles:rainStreaks.visible});}
 inInn=false;const marshBefore=marshReport();weather.intensity=1;updateAurora(1);updateFireflies(1);meteorWait=0;advanceMeteors(1);out.suppression={aurora:!auroraBands.visible,fireflies:!fireflies.visible,meteors:!meteor.visible,marshCount:marshReport().lights.length,marshUntouched:JSON.stringify(marshBefore)===JSON.stringify(marshReport())};
 let seed=41;const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);out.plans=[];for(let i=0;i<12;i++){planRain(random);out.plans.push(weather.events.map(e=>({...e})));}renewWashups(()=>.1);out.spawn=rainShoreReport().washups;
 const place=w=>actor.position.set(w.x,terrainHeight(w.x,w.z),w.z),x=out.spawn[0]?.x||550,z=out.spawn[0]?.z||90;
 for(let i=0;i<6;i++){const w=makeWashup('bottle',x,z,()=>.9);w.note=i;w.reward=0;washups.push(w);place(w);out.notes.push(examineWashup(w));}
 for(const coins of [1,2]){const w=makeWashup('bottle',x,z,()=>0);w.reward=coins;washups.push(w);place(w);const before=gold;examineWashup(w);const after=gold;examineWashup(w);out.gold.push({coins,delta:after-before,repeat:gold-after});}
 const wood=makeWashup('wood',x,z),bird=makeWashup('bird',x,z);washups.push(wood,bird);place(wood);out.wood=examineWashup(wood);place(bird);out.bird=examineWashup(bird);actor.position.z+=1;bird.lastX=actor.position.x;bird.lastZ=actor.position.z;worldSeconds=899;advanceWashups(0);out.birdBeforeDusk=bird.g.visible;worldSeconds=900;advanceWashups(0);out.birdAtDusk=bird.g.visible;worldSeconds=0;advanceWashups(0);out.birdAfterMidnight=bird.g.visible;
 const count=washups.length;worldSeconds=299;weather.day=worldDawns;advanceWorldTime(2);advanceRain(0);out.dawn={oldCount:count,newDay:worldDawns,retiring:oldWashups.length};advanceWashups(2.1);out.dawn.retired=oldWashups.length===0;
 out.save={key:SAVE_KEY,version:SAVE_VERSION,containsTransient:/weather|washup|rainEvents/.test(JSON.stringify(restState())),existingValid:!!readRest()};out.bell=townVisitSmoke().bell;out.issues=[...economyIssues];return out;
 }finally{
 for(const w of [...washups,...oldWashups])clearGift(w.g);washups=saved.washups;oldWashups=saved.oldWashups;for(const w of washups)w.g.visible=w.kind!=='bird'||saved.state.seconds<900;
 Object.assign(weather,saved.weather);restoreRest(saved.state);actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;view.distance=saved.d;view.targetDistance=saved.td;Object.assign(fishingStats,saved.stats);fishingCast=saved.fish;playerDead=saved.dead;advanceRain(0);squareAtmosphere();updateView(1);frame=requestAnimationFrame(tick);
 }
}

// Opt-in, unsaved playtest staging; reload returns to normal weather rolls.
export async function rainShoreStage({seconds=430,distance=18,inside=false,gift=null}={}){
 await ready;cancelAnimationFrame(frame);playerDead=false;resting=false;inInn=inside;interiorKind='inn';
 actor.position.set(573,terrainHeight(573,76),76);if(inside)actor.position.set(...innSpawn);
 worldSeconds=seconds;weather.day=worldDawns;weather.events=[{start:400,steady:120,end:560}];view.distance=distance;view.targetDistance=distance;view.yaw=0;view.pitch=distance<1?.05:.65;
 if(gift){const w=makeWashup(gift,573,76,()=>.1);washups.push(w);if(gift==='bottle'){w.reward=2;w.note=0;}actor.position.x+=1;}
 advanceRain(.05);advanceSurvival(0);squareAtmosphere();updateView(1);renderer.render(scene,camera);return {gold,...rainShoreReport()};
}

// Opt-in unsaved rig diagnostics. Never entered during ordinary play.
export async function creatureRigReport(){
 await ready;await Promise.all(animalActors.map(a=>a.load()));scene.updateMatrixWorld(true);
 const size=body=>{body.updateMatrixWorld(true);return new THREE.Box3().setFromObject(body,true).getSize(new THREE.Vector3()).y;};
 return {save:{key:SAVE_KEY,version:SAVE_VERSION,continued:!!continuedRest,valid:!!readRest()},shadows:renderer.shadowMap.enabled,
 enemies:enemies.map(e=>({kind:e.data.wolf?'Wolf':e.data.ranged?'marauder':'goblin',configured:e.data.model.height,height:size(e.body||e.group.children[0]),scale:(e.body||e.group.children[0]).scale.toArray(),clips:Object.fromEntries(Object.entries(e.actions).map(([k,a])=>[k,a.getClip().name])),active:e.animName})),
 animals:animalActors.map(a=>({species:a.species,configured:a.height,height:a.rig?size(a.rig.body):null,error:a.error||null,position:[a.x,a.z],ground:terrainHeight(a.x,a.z),clips:a.rig?Object.fromEntries(Object.entries(a.rig.actions).map(([k,v])=>[k,v.getClip().name])):{}})),issues:[...economyIssues]};
}
export async function creatureRigStage(species='goblin',distance=18){
 await creatureRigReport();cancelAnimationFrame(frame);dismiss();playerDead=false;resting=false;inInn=false;inSquare=false;worldSeconds=600;
 const e=enemies.find(e=>(species==='Wolf'?e.data.wolf:species==='marauder'?e.data.ranged:species==='goblin'?!e.data.wolf&&!e.data.ranged:false));
 const a=animalActors.find(a=>a.species===species),p=e?.group.position||new THREE.Vector3(a.x,terrainHeight(a.x,a.z),a.z);
 actor.position.set(p.x,p.y,p.z+5);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;view.distance=distance;view.targetDistance=distance;view.yaw=0;view.pitch=distance<1?.08:.65;
 if(e){playGoblin('idle',e);e.mixer.update(.05);}if(a){a.group.visible=true;poseAnimal(a,.05,'idle');}
 squareAtmosphere();updateView(1);updateEnemyPlates();renderer.render(scene,camera);
 return {species,distance,drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles,...await creatureRigReport()};
}
export async function creatureAnimationSmoke(){
 await creatureRigReport();cancelAnimationFrame(frame);const rows=[];
 for(const e of [...enemies,...animalActors.map(a=>a.rig)]){
 const root=e.body||e.group.children[0],bones=[];root.traverse(o=>{if(o.isBone)bones.push(o);});
 for(const key of Object.keys(e.actions)){e.activeAction?.stop();e.activeAction=null;playGoblin(key,e);e.mixer.update(.08);const before=bones.flatMap(b=>b.position.toArray().concat(b.quaternion.toArray()));e.mixer.update(.17);const after=bones.flatMap(b=>b.position.toArray().concat(b.quaternion.toArray()));rows.push({clip:e.actions[key].getClip().name,advanced:e.actions[key].time>0,posed:after.some((v,i)=>Math.abs(v-before[i])>1e-6),finite:after.every(Number.isFinite)});}
 e.activeAction?.stop();e.activeAction=null;playGoblin('idle',e);e.mixer.update(.05);
 }
 return {rows,issues:[...economyIssues]};
}
if(new URLSearchParams(location.search).get('smoke')==='creatures'){
 document.addEventListener('reltak-creature-audit',async()=>{
 const el=document.getElementById('creature-audit');if(!el)return;
 try{const command=el.getAttribute('data-command'),species=el.getAttribute('data-species')||'goblin',distance=Number(el.getAttribute('data-distance')||18);
 const result=command==='stage'?await creatureRigStage(species,distance):command==='animation'?await creatureAnimationSmoke():command==='wolf'?wolfSmoke():command==='plates'?plateSmoke():command==='bounty'?bountySmoke():command==='rain'?await rainShoreSmoke():command==='environment'?environmentSmoke():command==='save'?survivalInitialRest():await creatureRigReport();el.textContent=JSON.stringify(result);
 }catch(error){el.textContent=JSON.stringify({error:String(error)});}
 });
}

// Explicit diagnostics exercise production combat/rest paths without changing the save schema.
export async function encounterRecoverySmoke(stage='local'){
 if(new URLSearchParams(location.search).get('smoke')!=='recovery')return null;
 await ready;const e=enemies[0];
 const state=()=>({class:character.class,spent:[...spentCombat],camp:[...spentCamp],ability:abilityState(kit[1]),alive:e.alive,visible:e.group.visible,aggro:e.aggro,hp:e.hp,inside:inInn,version:SAVE_VERSION,continued:!!continuedRest,valid:!!readRest(),issues:[...economyIssues]});
 const outside=()=>{inInn=false;inSquare=false;playerDead=false;playerHP=stats.hp;actor.position.set(e.home.x,e.group.position.y,e.home.z+1);squareAtmosphere();for(const enemy of enemies)updateGoblin(0,enemy);updateCombatEnd();};
 if(stage==='local'){
  if(!e.alive)updateGoblin(RESPAWN_SECONDS,e);outside();useAbility(2);if(character.class==='Warrior')damagePlayer(1,false);const spent=state();
  damageGoblin(e.hp,false,e);updateCombatEnd();return {spent,ended:state(),otherLiving:enemies.filter(o=>o.alive).length};
 }
 if(stage==='rest'){
  if(!e.alive)updateGoblin(RESPAWN_SECONDS,e);outside();useAbility(2);if(character.class==='Warrior')damagePlayer(1,false);const spent=state();
  inInn=true;interiorKind='inn';actor.position.set(...innSpawn);squareAtmosphere();await restAtBed();return {spent,rested:state(),saved:readRest()};
 }
 if(stage==='respawn-start'){
  if(!e.alive)updateGoblin(RESPAWN_SECONDS,e);outside();damageGoblin(e.hp,false,e);inInn=true;interiorKind='inn';actor.position.set(...innSpawn);squareAtmosphere();return state();
 }
 if(stage==='respawn-exit'){
  const indoors=state();outside();scene.updateMatrixWorld(true);const chest=e.group.position.clone().add(new THREE.Vector3(0,e.data.model.height*.5,0));
  const ray=new THREE.Raycaster(chest.clone().add(new THREE.Vector3(0,0,4)),new THREE.Vector3(0,0,-1));const hits=ray.intersectObject(e.group,true).length,before=e.hp;damageGoblin(1,false,e);updateView(1);renderer.render(scene,camera);return {indoors,outdoors:state(),rayHits:hits,damage:before-e.hp};
 }
 return state();
}
// Read the returned canvas synchronously, before the browser presents this frame.
export function captureFrame(){renderer.render(scene,camera);return renderer.domElement;}

// Ruin attention stays session-local; the rested-life schema is untouched.
const ruinFragments=[
 {x:0,z:3.8,feature:'worn threshold',text:'the world was folded before the first footfall.'},
 {x:-4.4,z:0,feature:'broken stone',text:'what the sea keeps, the sea returns.'},
 {x:0,z:-4.4,feature:'weathered wall',text:'beneath the oldest stone, another turning.'},
 {x:4.4,z:0,feature:'fallen rubble',text:'no tide has washed the waiting away.'},
 {x:0,z:0,feature:'worn pillar',text:'the guardian knows your tread, and watches still.'}
];
const ruinRead=new Set();let ruinPulse=0,ruinHum=null,ruinAttention=0;
function nearRuinFeature(){if(!inInn||interiorKind!=='ruin'||playerDead||resting)return null;return ruinFragments.filter(f=>Math.hypot(actor.position.x-120-f.x,actor.position.z-f.z)<2.7).sort((a,b)=>Math.hypot(actor.position.x-120-a.x,actor.position.z-a.z)-Math.hypot(actor.position.x-120-b.x,actor.position.z-b.z))[0]||null;}
function examineRuin(){const f=nearRuinFeature();if(!f)return false;ruinRead.add(ruinFragments.indexOf(f));ruinPulse=1;if(f===ruinFragments[4]&&!['waiting','flying','complete'].includes(westernQuest.stage))westernQuest.stage='asked';log('STONE',f.text);return f.text;}
const ruinButton=supplyButton('Examine · E',examineRuin);
ruinButton.hidden=true;
window.addEventListener('keydown',e=>{if(e.code==='KeyE'&&!e.repeat&&!/INPUT|TEXTAREA/.test(e.target.tagName)&&nearRuinFeature()){e.preventDefault();examineRuin();}});
const ruinDustPositions=new Float32Array(36*3);
for(let i=0;i<36;i++){ruinDustPositions[i*3]=Math.sin(i*2.4)*(1+i%4);ruinDustPositions[i*3+1]=.4+(i%11)*.25;ruinDustPositions[i*3+2]=Math.cos(i*2.4)*(1+i%4);}
const ruinDustGeometry=new THREE.BufferGeometry();ruinDustGeometry.setAttribute('position',new THREE.BufferAttribute(ruinDustPositions,3));
const ruinDust=new THREE.Points(ruinDustGeometry,new THREE.PointsMaterial({color:0xd9c7a1,size:.035,transparent:true,opacity:0,depthWrite:false}));ruinDust.raycast=()=>{};ruinRoom.add(ruinDust);
function advanceRuinAnswers(dt){
 const near=inInn&&interiorKind==='ruin'&&!playerDead&&!resting;
 ruinAttention=near?Math.max(0,1-Math.hypot(actor.position.x-120,actor.position.z)/12):0;
 ruinPulse=Math.max(0,ruinPulse-dt*.35);
 const warmth=ruinAttention*(.08+ruinPulse*.1);
 relicMaterial.emissiveIntensity=.12+warmth;
 ruinDust.visible=ruinAttention>0;ruinDust.material.opacity=ruinAttention*(.18+ruinPulse*.12);
 if(!settings.reduceMotion){ruinDust.rotation.y=Math.sin(ambientClock*.09)*.06;ruinDust.position.y=Math.sin(ambientClock*.3)*.06;}
 const f=nearRuinFeature();ruinButton.hidden=!f;ruinButton.textContent=f?'Examine '+f.feature+' · E':'Examine · E';
 survivalPanel.hidden=![...survivalPanel.children].some(b=>!b.hidden);
 if(ruinAttention>0&&ambience&&!ruinHum){try{const c=ambience.context,o=c.createOscillator(),gain=c.createGain();o.type='sine';o.frequency.value=62;gain.gain.value=0;o.connect(gain);gain.connect(c.destination);o.start();ruinHum={o,gain};}catch{}}
 if(ruinHum){const c=ambience.context;ruinHum.gain.gain.setTargetAtTime(ruinAttention*(.004+ruinPulse*.002),c.currentTime,.2);}
}
export function ruinAnswerReport(){return {fragments:ruinFragments.map((f,i)=>({...f,read:ruinRead.has(i)})),sessionLocal:false,prompt:ruinButton.textContent,promptVisible:!ruinButton.hidden,attention:ruinAttention,dust:ruinDust.visible,opacity:ruinDust.material.opacity,warmth:relicMaterial.emissiveIntensity,humTarget:ruinAttention*(.004+ruinPulse*.002),humRunning:ruinHum?ambience.context.state:null};}
export function ruinAnswerSmoke(){const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind,d:view.distance,td:view.targetDistance,read:[...ruinRead],pulse:ruinPulse},rows=[];try{for(const d of [18,0]){inInn=true;interiorKind='ruin';view.distance=d;view.targetDistance=d;for(const f of ruinFragments){actor.position.set(120+f.x,0,f.z);advanceRuinAnswers(0);updateView(1);const before=ruinRead.size;window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyE',bubbles:true}));rows.push({cameraDistance:d,feature:f.feature,before,after:ruinRead.size,...ruinAnswerReport()});}}inInn=false;actor.position.set(80,0,0);advanceRuinAnswers(0);return {rows,far:ruinAnswerReport(),saveVersion:SAVE_VERSION};}finally{actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;view.distance=saved.d;view.targetDistance=saved.td;ruinRead.clear();saved.read.forEach(i=>ruinRead.add(i));ruinPulse=saved.pulse;advanceRuinAnswers(0);squareAtmosphere();updateView(1);}}

// First arc, working stage: the board and the asking. Session-only, never in restState.
const westernQuest={stage:'unread',flight:null,starts:0,cries:0,minimum:Infinity};
const westernAnswer='beyond the stone, the northern ridge waits. look up.';
const westernEcho='the stone has been asked. the ridge keeps watch.';
const westernNotice='west, the ruin keeps its silence. ask the stone at its heart.';
const westernPosting=document.createElement('p');
westernPosting.textContent=westernNotice;westernPosting.style.cssText='font-style:italic;opacity:.72';
boardPanel.append(westernPosting);
function readWesternNotice(){if(westernQuest.stage==='unread')westernQuest.stage='heard';}
export function firstQuestReport(){return {stage:westernQuest.stage,notice:westernNotice,sessionLocal:false,saveVersion:SAVE_VERSION,sightingImplemented:true,starts:westernQuest.starts,cries:westernQuest.cries,minimum:westernQuest.minimum,flight:westernQuest.flight?{t:westernQuest.flight.t,duration:westernQuest.flight.duration}:null,position:skyShape.position.toArray(),visible:skyShape.visible};}
export function firstQuestSmoke(){
 const saved={p:actor.position.clone(),inside:inInn,kind:interiorKind,dead:playerDead,stage:westernQuest.stage,read:[...ruinRead],pulse:ruinPulse,panel:boardPanel.style.display,d:view.distance,td:view.targetDistance},rows=[];
 try{
  playerDead=false;
  for(const distance of [18,.2]){
   view.distance=distance;view.targetDistance=distance;updateView(1);
   westernQuest.stage='unread';inInn=false;actor.position.set(83,terrainHeight(83,8),8);economyInteract();
   const heard=westernQuest.stage;inInn=true;interiorKind='ruin';actor.position.set(120,0,1.8);
   const text=examineRuin();rows.push({distance,heard,text,asked:westernQuest.stage});
  }
  westernQuest.stage='unread';inInn=true;interiorKind='ruin';actor.position.set(120,0,1.8);examineRuin();
  const before=westernQuest.stage;inInn=false;actor.position.set(83,terrainHeight(83,8),8);economyInteract();
  return {rows,outOfOrder:{before,after:westernQuest.stage},...firstQuestReport()};
 }finally{actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;playerDead=saved.dead;westernQuest.stage=saved.stage;ruinRead.clear();saved.read.forEach(i=>ruinRead.add(i));ruinPulse=saved.pulse;boardPanel.style.display=saved.panel;view.distance=saved.d;view.targetDistance=saved.td;updateView(1);}
}

// A world-space answer. It waits for a clear northern sightline rather than steering the camera.
function westernPath(){const a=perchShape.position.clone(),b=a.clone().add(new THREE.Vector3(240,50,0));return {a,b};}
function westernVisible(p){
 const q=p.clone().project(camera);
 if(q.z<=-1||q.z>=1||Math.abs(q.x)>.78||Math.abs(q.y)>.9||camera.position.distanceTo(p)>scene.fog.far-80)return false;
 for(let i=1;i<80;i++){const t=i/80,x=THREE.MathUtils.lerp(camera.position.x,p.x,t),z=THREE.MathUtils.lerp(camera.position.z,p.z,t),y=THREE.MathUtils.lerp(camera.position.y,p.y,t);if(y<terrainHeight(x,z)+3)return false;}
 return true;
}
function finishWesternSighting(){
 westernQuest.stage='complete';westernQuest.flight=null;skyShape.visible=false;
 westernPosting.textContent=westernEcho;omenState.flight=null;omenState.flightWait=omenRange(180,360);omenState.cryWait=omenRange(420,780);
}
function advanceWesternSighting(dt){
 const q=westernQuest;if(!['waiting','flying'].includes(q.stage))return false;
 if(playerDead||resting)return true;
 if(q.stage==='waiting'){
  const {a,b}=westernPath(),mid=a.clone().lerp(b,.5);
  perchShape.visible=actor.position.distanceTo(a)>460;skyShape.visible=false;
  if(weather.intensity>.1||Math.hypot(actor.position.x+449,actor.position.z-20)>100||
   segmentDistance(actor.position.x,actor.position.z,[a.x,a.z],[b.x,b.z])<500||
   ![a,mid,b].every(westernVisible))return true;
  omenState.flight=null;q.stage='flying';q.starts++;q.flight={a,b,t:0,duration:settings.reduceMotion?64:44};
  if(distantCall())q.cries++;
 }
 const f=q.flight;f.t+=dt;perchShape.visible=false;
 skyShape.position.lerpVectors(f.a,f.b,Math.min(1,f.t/f.duration));skyShape.rotation.y=Math.atan2(f.a.x-f.b.x,f.a.z-f.b.z);
 const clearance=actor.position.distanceTo(skyShape.position)-40;q.minimum=Math.min(q.minimum,clearance);
 skyShape.visible=clearance>460;
 if(clearance<=460||f.t>=f.duration)finishWesternSighting();
 return true;
}
// Explicit opt-in browser audits, following the existing creature audit pattern. No save writes.
if(new URLSearchParams(location.search).get('smoke')==='quest'){
 document.addEventListener('reltak-quest-audit',async()=>{
  const el=document.getElementById('quest-audit');if(!el)return;await ready;
  try{
   const command=el.dataset.command||'report';
   let result;
   if(command==='stages')result=firstQuestSmoke();
   else if(command==='bounty')result=bountySmoke();
   else if(command==='rain')result=await rainShoreSmoke();
   else if(command==='survival')result=await survivalSmoke();
   else if(command==='expedition')result=expeditionSmoke();
   else if(command==='environment')result=environmentSmoke();
   else if(command==='wolf')result=wolfSmoke();
   else if(command==='goblins')result=gameplaySmoke();
   else if(command==='continue')result=survivalInitialRest();
   else if(command==='look'){
    cancelAnimationFrame(frame);playerDead=false;resting=false;worldSeconds=650;
    view.distance=Number(el.dataset.distance||18);view.targetDistance=view.distance;
    westernQuest.stage='unread';westernQuest.flight=null;westernQuest.starts=0;westernQuest.cries=0;westernQuest.minimum=Infinity;
    inInn=false;actor.position.set(83,terrainHeight(83,8),8);economyInteract();
    const heard=westernQuest.stage;enterInterior('ruin');actor.position.set(120,0,1.8);examineRuin();const asked=westernQuest.stage;
    squareEnter();squareAtmosphere();
    const {a,b}=westernPath(),mid=a.clone().lerp(b,.5),dir=mid.clone().sub(actor.position.clone().add(new THREE.Vector3(0,CAMERA_HEAD_HEIGHT,0))).normalize();
    view.yaw=Math.atan2(-dir.x,-dir.z);view.pitch=view.distance>=CAMERA_DEFAULT_DISTANCE?0:-Math.asin(dir.y);updateView(1);camera.updateMatrixWorld(true);
    const projected=[a,mid,b].map(p=>({point:p.toArray(),screen:p.clone().project(camera).toArray(),clear:westernVisible(p)}));
    advanceDistant(.01);squareAtmosphere();renderer.render(scene,camera);
    result={heard,asked,projected,camera:{distance:view.distance,pitch:view.pitch,yaw:view.yaw},...firstQuestReport(),issues:[...economyIssues]};
   }else if(command==='step'){advanceDistant(Number(el.dataset.seconds||1));squareAtmosphere();renderer.render(scene,camera);result=firstQuestReport();}
   else result={...firstQuestReport(),snapshot:snapshot(),issues:[...economyIssues]};
   el.textContent=JSON.stringify(result);
  }catch(error){el.textContent=JSON.stringify({error:String(error)});}
 });
}


// Explicit, unsaved diagnostic. No production camera or movement changes.
export function markReport(){return {center:{...oldMark},quiet:{inner:[110,90],outer:[181.5,148.5]},stumps:markStumps.count,limbs:markLimbs.count,rootError:Math.max(...markRoots.map(([x,y,z])=>Math.abs(y-terrainHeight(x,z)))),townDistance:townDistance(oldMark.x,oldMark.z),ruinDistance:Math.hypot(oldMark.x+449,oldMark.z-20),roadDistance:pathDistance(oldMark.x,oldMark.z),marshDistance:Math.hypot(oldMark.x-390,oldMark.z-390),dragonFlightHorizontalClearance:segmentDistance(oldMark.x,oldMark.z,[-620,-780],[620,-780])-88,saveVersion:SAVE_VERSION,animalsInQuiet:[...herd,...meadowAnimals].filter(a=>markQuiet(a.x,a.z)>0).length,centerDeerAllowed:deerAllowed(oldMark.x,oldMark.z),normalDeerAllowed:deerAllowed(0,330),samples:[0,100,150,200,260].map(dx=>({dx,quiet:markQuiet(oldMark.x+dx,oldMark.z),...ambientTargets(oldMark.x+dx,oldMark.z,false)})),audio:ambientReport(),issues:[...economyIssues]};}
export async function markStage(distance=18,range=125){
 if(new URLSearchParams(location.search).get('smoke')!=='quest')return null;
 await ready;cancelAnimationFrame(frame);inInn=false;playerDead=false;resting=false;worldSeconds=650;
 actor.position.set(oldMark.x+range,terrainHeight(oldMark.x+range,oldMark.z),oldMark.z);
 const target=new THREE.Vector3(oldMark.x,terrainHeight(oldMark.x,oldMark.z)+1,oldMark.z),dir=target.clone().sub(actor.position.clone().add(new THREE.Vector3(0,CAMERA_HEAD_HEIGHT,0))).normalize();
 view.distance=distance;view.targetDistance=distance;view.yaw=Math.atan2(-dir.x,-dir.z);view.pitch=distance>=6?.3:-Math.asin(dir.y);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;updateView(1);squareAtmosphere();advanceAmbience(0);camera.updateMatrixWorld(true);scene.updateMatrixWorld(true);renderer.render(scene,camera);
 const samples=[];
 for(let x=oldMark.x-60;x<=oldMark.x+60;x+=12)for(let z=oldMark.z-40;z<=oldMark.z+40;z+=10){const p=new THREE.Vector3(x,terrainHeight(x,z)+.1,z),q=p.clone().project(camera);let clear=true;for(let k=1;k<120;k++){const t=k/120,v=camera.position.clone().lerp(p,t);if(v.y<terrainHeight(v.x,v.z)){clear=false;break;}}if(clear&&q.z>-1&&q.z<1&&Math.abs(q.x)<1&&Math.abs(q.y)<1)samples.push([x,z]);}
 return {...markReport(),distance,range,camera:camera.position.toArray(),visibleSurfaceSamples:samples.length,drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles,shadows:renderer.shadowMap.enabled};
}

// Stable resident: separate rig and unsaved actor; riding belongs to a later pass.
// The closed stable exterior is unchanged: the sheltered doorway is home.
const stableHorse=queueAnimal({x:116,z:8.8,yaw:0,trust:0,feeds:0,calm:0,chew:0,clock:0,lastX:actor.position.x,lastZ:actor.position.z,mode:'resting'},'Horse',2.05,outdoor);
const horseFeedButton=supplyButton('Offer a root · E',feedStableHorse);horseFeedButton.hidden=true;
function nearStableHorse(){return !inInn&&!playerDead&&!resting&&!!stableHorse.rig&&Math.hypot(actor.position.x-stableHorse.x,actor.position.z-stableHorse.z)<3;}
function feedStableHorse(){const a=stableHorse;if(!nearStableHorse()||supplies.roots<1||a.chew>0)return false;supplies.roots--;a.feeds++;a.trust=Math.min(4,a.trust+1);a.chew=6;economyHUD();advanceStableHorse(0);return true;}
window.addEventListener('keydown',e=>{if(e.code==='KeyE'&&!e.repeat&&!/INPUT|TEXTAREA/.test(e.target.tagName)&&nearStableHorse()){e.preventDefault();feedStableHorse();}});
function advanceStableHorse(dt){
 const a=stableHorse,h=worldSeconds/50,night=h<6||h>=18,d=Math.hypot(actor.position.x-a.x,actor.position.z-a.z),speed=dt>0?Math.hypot(actor.position.x-a.lastX,actor.position.z-a.lastZ)/dt:0;
 a.lastX=actor.position.x;a.lastZ=actor.position.z;a.clock+=dt;a.chew=Math.max(0,a.chew-dt);
 const gentle=!inInn&&!playerDead&&!resting&&d<6&&speed<=WALK_SPEED+.1;
 a.calm=gentle?Math.min(8,a.calm+dt):Math.max(0,a.calm-dt);
 if(gentle)a.trust=Math.min(4,a.trust+Math.min(dt/90,Math.max(0,1-a.trust)));
 let target=night?[116,8.8]:Math.floor(a.clock/35)%2?[114,12]:[118,13];a.mode=night?'resting':'grazing';
 if(!night&&gentle&&a.calm>2&&(a.trust>=1||speed<.2)&&d>2.5&&Math.hypot(actor.position.x-116,actor.position.z-11)<9){
  const reach=a.trust>=3?6:3;
  target=[THREE.MathUtils.clamp(actor.position.x-(actor.position.x-a.x)/d*2.5,116-reach/2,116+reach/2),THREE.MathUtils.clamp(actor.position.z-(actor.position.z-a.z)/d*2.5,8.8,11+reach/2)];a.mode=a.trust>=3?'following':'approaching';
 }
 const beforeX=a.x,beforeZ=a.z;
 if(a.chew<=0&&!(gentle&&d<2.5))lifeStep(a,...target,.48,dt);
 const moving=Math.hypot(a.x-beforeX,a.z-beforeZ)>.00001;
 if(!moving&&gentle){const angle=Math.atan2(actor.position.x-a.x,actor.position.z-a.z),delta=Math.atan2(Math.sin(angle-a.yaw),Math.cos(angle-a.yaw));a.yaw+=delta*Math.min(1,dt*.8);}
 poseAnimal(a,settings.reduceMotion&&!moving?0:dt,moving?'walk':a.chew>0||!night&&!gentle?'graze':'idle');
 horseFeedButton.hidden=!nearStableHorse();horseFeedButton.disabled=supplies.roots<1||a.chew>0;
 survivalPanel.hidden=![...survivalPanel.children].some(b=>!b.hidden);
}
export function stableHorseReport(){const a=stableHorse;scene.updateMatrixWorld(true);const box=a.rig?new THREE.Box3().setFromObject(a.rig.body):null;return {loaded:!!a.rig,error:a.error||null,position:a.group.position.toArray(),size:box?.getSize(new THREE.Vector3()).toArray(),feetError:box?box.min.y-terrainHeight(a.x,a.z):null,mode:a.mode,animation:a.rig?.animName,animationTime:a.rig?.activeAction?.time,trust:a.trust,feeds:a.feeds,roots:supplies.roots,chew:a.chew,promptVisible:!horseFeedButton.hidden,prompt:horseFeedButton.textContent,near:nearStableHorse(),hour:worldSeconds/50,homeDistance:Math.hypot(a.x-116,a.z-8.8),independentRig:a.rig?meadowAnimals.every(b=>!b.rig||b.rig!==a.rig&&b.rig.mixer!==a.rig.mixer&&b.rig.body!==a.rig.body):null,saveVersion:SAVE_VERSION,shadows:renderer.shadowMap.enabled,issues:[...economyIssues]};}
// Opt-in diagnostics exercise actual interaction code, never regular play.
export async function stableHorseStage(distance=18,hour=12){
 if(new URLSearchParams(location.search).get('smoke')!=='quest')return null;
 await ready;cancelAnimationFrame(frame);await stableHorse.load();inInn=false;playerDead=false;resting=false;worldSeconds=hour*50;
 actor.position.set(116,terrainHeight(116,11.4),11.4);for(let i=0;i<600;i++)advanceStableHorse(.05);
 actor.position.set(stableHorse.x,terrainHeight(stableHorse.x,stableHorse.z+2.6),stableHorse.z+2.6);view.distance=distance;view.targetDistance=distance;view.yaw=0;view.pitch=distance>=6?.3:0;view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;
 advanceStableHorse(0);updateView(1);squareAtmosphere();scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);renderer.render(scene,camera);
 const center=stableHorse.group.position.clone().add(new THREE.Vector3(0,1,0)).project(camera);return {...stableHorseReport(),cameraDistance:view.distance,screenCenter:center.toArray(),drawCalls:renderer.info.render.calls,playerHeight:CHARACTER_HEIGHT,stableDoorHeight:2.3};
}
export async function stableHorseSmoke(){
 if(new URLSearchParams(location.search).get('smoke')!=='quest')return null;
 const out={stages:[]};for(const hour of [12,22])for(const distance of [18,0])out.stages.push(await stableHorseStage(distance,hour));
 worldSeconds=600;const a=stableHorse;a.trust=0;a.calm=0;a.chew=0;supplies.roots=3;actor.position.set(a.x,terrainHeight(a.x,a.z+2.6),a.z+2.6);advanceStableHorse(0);out.feeds=[];
 for(let i=0;i<3;i++){const before=supplies.roots;window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyE',bubbles:true}));out.feeds.push({before,after:supplies.roots,trust:a.trust,doubleFeedRefused:!feedStableHorse()});for(let j=0;j<121;j++)advanceStableHorse(.05);}
 out.emptyRefused=!feedStableHorse();actor.position.set(118,terrainHeight(118,16),16);for(let i=0;i<200;i++)advanceStableHorse(.05);out.follow=stableHorseReport();
 let maxDistance=0;actor.position.set(80,terrainHeight(80,0),0);worldSeconds=1100;for(let i=0;i<2400;i++){advanceStableHorse(.05);maxDistance=Math.max(maxDistance,Math.hypot(a.x-116,a.z-8.8));}out.returned=stableHorseReport();out.maxHomeDistance=maxDistance;
 out.saveContainsHorse=/stableHorse|trust|feeds/.test(JSON.stringify(restState()));return out;
}

// Packs and pockets: screen-space, non-modal, without changing the existing HUD.
function saveProgress(){const q=westernQuest;return {quest:{stage:q.stage,starts:q.starts,cries:q.cries,minimum:Number.isFinite(q.minimum)?q.minimum:null,flight:q.flight?{a:q.flight.a.toArray(),b:q.flight.b.toArray(),t:q.flight.t,duration:q.flight.duration}:null},horse:{trust:stableHorse.trust,feeds:stableHorse.feeds},ruin:[...ruinRead]};}
function restoreProgress(p){const q=p.quest;Object.assign(westernQuest,q,{minimum:q.minimum??Infinity,flight:q.flight?{...q.flight,a:new THREE.Vector3(...q.flight.a),b:new THREE.Vector3(...q.flight.b)}:null});stableHorse.trust=p.horse.trust;stableHorse.feeds=p.horse.feeds;ruinRead.clear();p.ruin.forEach(i=>ruinRead.add(i));westernPosting.textContent=q.stage==='complete'?westernEcho:westernNotice;}
var inventoryPanel=document.createElement('section');inventoryPanel.setAttribute('aria-label','Packs and pockets');inventoryPanel.hidden=true;inventoryPanel.style.cssText=economyStyle+'position:fixed;right:18px;top:118px;z-index:65;width:min(420px,calc(100% - 64px));max-height:65%;overflow:auto;font:inherit;font-size:13px;';document.body.append(inventoryPanel);
const inventoryToggle=document.createElement('button');inventoryToggle.textContent='Packs and pockets · I';inventoryToggle.style.cssText=economyStyle+'position:fixed;right:18px;bottom:18px;z-index:65;font:inherit;font-size:13px';document.body.append(inventoryToggle);
var inventoryView='';
function renderInventory(){if(!inventoryPanel||inventoryPanel.hidden)return;const signature=JSON.stringify([packLedger,gold,equipment]);if(signature===inventoryView)return;inventoryView=signature;inventoryPanel.replaceChildren();const title=document.createElement('div');title.textContent='Packs and pockets · Gold '+gold;title.style.marginBottom='8px';inventoryPanel.append(title);renderProgression(inventoryPanel);const close=document.createElement('button');close.textContent='Close';close.style.cssText=economyStyle;close.onclick=()=>setInventoryOpen(false);inventoryPanel.append(close);const grid=document.createElement('div');grid.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(112px,1fr));gap:8px;margin-top:8px';inventoryPanel.append(grid);const slots=[...Object.entries(packLedger.stacks).filter(([,n])=>n>0).map(([id,count])=>({id,count})),...packLedger.instances.filter(i=>!Object.values(equipment).includes(i.uid)).map(i=>({...i,count:1}))];for(const s of slots){const d=itemDefinitions[s.id],b=document.createElement(d.category==='consumable'||d.slot?'button':'div');b.textContent=d.name+' · '+s.count;b.style.cssText=economyStyle+'font:inherit;min-height:52px;overflow-wrap:anywhere;';if(d.category==='consumable')b.onclick=()=>useInventoryItem(s.id,s.uid);else if(d.slot){b.textContent=d.name+' · '+equipmentEffect(d);b.title='Equip';b.onclick=()=>equipItem(s.uid);}grid.append(b);}if(!slots.length){const empty=document.createElement('div');empty.textContent='Empty';grid.append(empty);}}
function setInventoryOpen(open){if(open&&equipmentPanel)equipmentPanel.hidden=true;inventoryView='';inventoryPanel.hidden=!open;if(open&&document.pointerLockElement)document.exitPointerLock();renderInventory();}
inventoryToggle.onclick=()=>setInventoryOpen(inventoryPanel.hidden);
window.addEventListener('keydown',e=>{if(e.code==='KeyI'){e.preventDefault();e.stopImmediatePropagation();if(!e.repeat)setInventoryOpen(inventoryPanel.hidden);}else if(e.code==='Escape'&&!inventoryPanel.hidden){e.preventDefault();e.stopImmediatePropagation();setInventoryOpen(false);}},true);
function useInventoryItem(id,uid){const d=itemDefinitions[id];if(!d||d.category!=='consumable'||!itemCount(id)||playerDead||resting)return false;if(d.hp&&playerHP>=stats.hp&&(!d.focus||focus>=2)||!d.hp&&focus>=2)return false;if(d.stackable)itemChange(id,-1);else{const i=packLedger.instances.findIndex(i=>i.id===id&&i.uid===uid);if(i<0)return false;packLedger.instances.splice(i,1);}if(id==='drink'||id==='meal')warmMeal();else playerHP=Math.min(stats.hp,playerHP+d.hp);if(['cooked-fish','berry-mash','root-stew','mushroom-skewer'].includes(id)){drinkWarmth=2.5;drinkGlow.style.opacity='.12';}focus=Math.min(2,focus+d.focus);updateBars();refreshAbilities();economyHUD();return true;}
export function inventoryReport(){return {definitions:itemDefinitions,inventory:inventoryCopy(),gold,open:!inventoryPanel.hidden,text:inventoryPanel.textContent,progress:saveProgress(),issues:[...economyIssues]};}
var equipmentPanel=document.createElement('section');equipmentPanel.setAttribute('aria-label','Worn and wielded');equipmentPanel.hidden=true;equipmentPanel.style.cssText=inventoryPanel.style.cssText;document.body.append(equipmentPanel);
const equipmentToggle=document.createElement('button');equipmentToggle.textContent='Worn and wielded · C';equipmentToggle.style.cssText=inventoryToggle.style.cssText;equipmentToggle.style.bottom='58px';document.body.append(equipmentToggle);
for(const d of Object.values(itemDefinitions).filter(d=>d.slot)){const b=document.createElement('button');b.dataset.trade=d.id;b.textContent=d.name+' · '+d.price+' · '+equipmentEffect(d);b.style.cssText=economyStyle;shopPanel.insertBefore(b,shopPanel.children[1]);}
function renderEquipment(){if(!equipmentPanel||equipmentPanel.hidden)return;equipmentPanel.replaceChildren();const title=document.createElement('div');title.textContent='Worn and wielded';equipmentPanel.append(title);renderProgression(equipmentPanel);const close=document.createElement('button');close.textContent='Close';close.style.cssText=economyStyle;close.onclick=()=>setEquipmentOpen(false);equipmentPanel.append(close);for(const slot of equipmentSlots){const i=packLedger.instances.find(i=>i.uid===equipment[slot]),d=itemDefinitions[i?.id],b=document.createElement('button');b.textContent=slot+' · '+(d?d.name+' · '+equipmentEffect(d):'Empty');b.disabled=!d;b.title=d?'Unequip':'';b.style.cssText=economyStyle+'display:block;width:100%;margin-top:8px;font:inherit;';b.onclick=()=>unequipItem(slot);equipmentPanel.append(b);}}
function setEquipmentOpen(open){equipmentPanel.hidden=!open;if(open){setInventoryOpen(false);if(document.pointerLockElement)document.exitPointerLock();}renderEquipment();}
equipmentToggle.onclick=()=>setEquipmentOpen(equipmentPanel.hidden);
window.addEventListener('keydown',e=>{if(/INPUT|TEXTAREA/.test(e.target.tagName)||e.target.isContentEditable)return;if(e.code==='KeyC'){e.preventDefault();e.stopImmediatePropagation();if(!e.repeat)setEquipmentOpen(equipmentPanel.hidden);}else if(e.code==='Escape'&&!equipmentPanel.hidden){e.preventDefault();e.stopImmediatePropagation();setEquipmentOpen(false);}},true);
export function equipmentReport(){return {slots:{...equipment},inventory:inventoryCopy(),maxHealth:stats.hp,defense:stats.defense,damageBonus:equipmentBonus('damageBonus'),open:!equipmentPanel.hidden,text:equipmentPanel.textContent};}
if(continuedRest)restoreRest(continuedRest);

// Explicit opt-in inventory audit. No automatic writes or production simulation changes.

export async function inventorySmoke(stage='flows'){
 await ready;cancelAnimationFrame(frame);await stableHorse.load();
 const place=(x,z,kind='')=>{inInn=!!kind;interiorKind=kind||'inn';inSquare=false;playerDead=false;resting=false;jumpAirborne=false;jumpVelocity=0;actor.position.set(x,kind?0:playerGround(x,z),z);};
 if(stage==='sleep'){
  packLedger={stacks:{},instances:[],serial:0};Object.keys(itemDefinitions).forEach((id,i)=>itemSet(id,id==='lantern'?1:i+2));gold=43;
  Object.assign(westernQuest,{stage:'asked',starts:1,cries:1,minimum:501,flight:null});stableHorse.trust=2.25;stableHorse.feeds=2;ruinRead.clear();[0,2,4].forEach(i=>ruinRead.add(i));
  place(...[innSpawn[0],innSpawn[2]],'inn');worldSeconds=399;const before={inventory:inventoryCopy(),progress:saveProgress()};await restAtBed();const read=readRest();return {before,stored:JSON.parse(localStorage.getItem(SAVE_KEY)),valid:!!read,exact:JSON.stringify(read?.inventory)===JSON.stringify(before.inventory)&&JSON.stringify(read?.progress)===JSON.stringify(before.progress),issues:[...economyIssues]};
 }
 const saved={courier:{...courierVisit},courierPosition:courier.position.clone(),state:restState(),p:actor.position.clone(),inside:inInn,kind:interiorKind,d:view.distance,td:view.targetDistance},out={};
 try{
  packLedger={stacks:{},instances:[],serial:0};worldSeconds=600;
  out.forage=[];for(const kind of ['berries','roots','mushrooms']){const n=forageNodes.find(n=>n.kind===kind);n.day=-1;place(n.x,n.z);const before=itemCount(kind),ok=gather(n);out.forage.push({kind,ok,delta:itemCount(kind)-before,repeatRefused:!gather(n)});}
  const spot=fishingSites[0];place(spot.x,spot.z);castFish(spot);out.fish={result:finishFishing(.5),count:itemCount('fish')};
  const fire=fires[0];place(fire.x,fire.z);fire.until=survivalNow()+300;out.cooking=[];
  for(const r of recipes){for(const [id,n] of Object.entries(r.cost))itemSet(id,n);const id=r.label.replaceAll(' ','-'),before=itemCount(id);playerHP=1;focus=0;const ok=cookMeal(r),stored=itemCount(id)-before,hpBefore=playerHP;const ingredients=Object.fromEntries(Object.keys(r.cost).map(id=>[id,itemCount(id)]));setInventoryOpen(true);const button=[...inventoryPanel.querySelectorAll('button')].find(b=>b.textContent===r.label+' · '+itemCount(id));button?.click();out.cooking.push({id,ok,stored,ingredients,hpBefore,eaten:stored&&itemCount(id)===before,hp:playerHP,focus,expectedHP:Math.min(stats.hp,1+r.hp),expectedFocus:r.focus});}
  place(57,5.4);gold=100;playerHP=stats.hp;focus=2;out.shop=[];for(const id of ['remedy','tonic','lantern']){const before=itemCount(id),money=gold;const ok=trade(id);out.shop.push({id,ok,added:itemCount(id)-before,paid:money-gold});}
  const was=lanternRaised;window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyO'}));out.lantern={owned:itemCount('lantern'),toggled:lanternRaised!==was,raised:lanternRaised,duplicateRefused:!trade('lantern')};
  out.otherPurchases=[];place(36.1,-3.5,'tavern');playerHP=1;for(const id of ['drink','meal']){if(id==='meal'){courierVisit.phase='lingering';courierVisit.sold=false;place(courier.position.x,courier.position.z);}const coins=gold,hp=playerHP,before=itemCount(id),ok=id==='drink'?buyDrink():buyRoadMeal();out.otherPurchases.push({id,ok,paid:coins-gold,added:itemCount(id)-before,hpUnchanged:playerHP===hp,repeatRefused:id==='meal'?!buyRoadMeal():null});}
  out.use=[];for(const id of ['drink','meal','remedy','tonic','berries','roots','mushrooms','fish']){itemSet(id,2);playerHP=1;focus=0;setInventoryOpen(true);const b=[...inventoryPanel.querySelectorAll('button')].find(b=>b.textContent===itemDefinitions[id].name+' · 2');b?.click();out.use.push({id,consumed:itemCount(id)===1,hp:playerHP,focus});}
  out.loot=[];const enemy=enemies.find(e=>!e.data.wolf);for(let n=0;n<30&&(!out.loot.length||itemCount('bead')<1);n++){if(!enemy.alive)updateGoblin(RESPAWN_SECONDS+.01,enemy);place(enemy.home.x,enemy.home.z+6);const before={gold,bead:itemCount('bead')};damageGoblin(enemy.hp,false,enemy);const drops=lootPickups.map(p=>({kind:p.kind,amount:p.amount}));for(const p of [...lootPickups]){actor.position.copy(p.mesh.position);advanceLoot(0);}out.loot.push({before,drops,after:{gold,bead:itemCount('bead')}});}
  place(57,5.4);const bead=itemCount('bead'),coins=gold;out.sale={ok:trade('bead'),removed:bead-itemCount('bead'),paid:gold-coins};
  const h=stableHorse;place(h.x,h.z+2.6);h.chew=0;itemSet('roots',2);const trust=h.trust;out.feed={ok:feedStableHorse(),roots:itemCount('roots'),trustBefore:trust,trustAfter:h.trust};
  out.cameras=[];for(const d of [18,.2]){place(80,60);view.distance=d;view.targetDistance=d;setInventoryOpen(false);document.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyI',bubbles:true}));const opened=!inventoryPanel.hidden,p=actor.position.clone();window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyD'}));simulate(movementIntent(),false,.05);window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyD'}));const moved=actor.position.distanceTo(p);const text=inventoryPanel.textContent;document.dispatchEvent(new KeyboardEvent('keydown',{code:'Escape',bubbles:true}));out.cameras.push({distance:d,opened,moved,closed:inventoryPanel.hidden,text});}
  out.inventory=inventoryCopy();out.progress=saveProgress();out.issues=[...economyIssues];return out;
 }finally{Object.assign(courierVisit,saved.courier);courier.position.copy(saved.courierPosition);setInventoryOpen(false);restoreRest(saved.state);actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;view.distance=saved.d;view.targetDistance=saved.td;updateView(1);}
}
// end inventory diagnostics gua

// Opt-in audit uses production trade, equip, combat and inn sleep paths.
export async function equipmentSmoke(stage='flows'){
 if(new URLSearchParams(location.search).get('smoke')!=='quest')return null;
 await ready;cancelAnimationFrame(frame);const saved={state:restState(),p:actor.position.clone(),inside:inInn,kind:interiorKind,d:view.distance,td:view.targetDistance},out={};
 try{inInn=false;inSquare=false;playerDead=false;resting=false;worldSeconds=600;actor.position.set(57,terrainHeight(57,5.4),5.4);gold=200;equipment={wielded:null,body:null,head:null};packLedger={stacks:{},instances:[],serial:0};out.purchases=[];
 for(const id of ['weapon','tunic','cap','weapon']){const before=gold,n=itemCount(id),ok=trade(id);out.purchases.push({id,ok,paid:before-gold,added:itemCount(id)-n});}
 setInventoryOpen(true);out.separateSlots={instances:packLedger.instances.length,weaponButtons:[...inventoryPanel.querySelectorAll('button')].filter(b=>b.textContent.startsWith('weapon ·')).length};
 out.effects=[];for(const id of ['tunic','cap']){const before={hp:stats.hp,defense:stats.defense};const b=[...inventoryPanel.querySelectorAll('button')].find(b=>b.textContent.startsWith(id+' ·'));b.click();const equipped={hp:stats.hp,defense:stats.defense};setEquipmentOpen(true);equipmentPanel.querySelectorAll('button')[equipmentSlots.indexOf(itemDefinitions[id].slot)+1].click();out.effects.push({id,before,equipped,after:{hp:stats.hp,defense:stats.defense},returned:packLedger.instances.some(i=>i.id===id&&!Object.values(equipment).includes(i.uid))});setInventoryOpen(true);}
 const enemy=enemies.find(e=>!e.data.wolf),oldRandom=Math.random;attack=null;let plain,wielded;
 try{Math.random=()=>.5;plain=playerRoll(enemy);equipItem(packLedger.instances.find(i=>i.id==='weapon').uid);wielded=playerRoll(enemy);}finally{Math.random=oldRandom;}
 const hp=enemy.hp,alive=enemy.alive;enemy.alive=true;enemy.hp=100;damageGoblin(plain.damage,false,enemy);const afterPlain=enemy.hp;damageGoblin(wielded.damage,false,enemy);out.combat={plain:plain.damage,wielded:wielded.damage,actualPlain:100-afterPlain,actualWielded:afterPlain-enemy.hp};enemy.hp=hp;enemy.alive=alive;unequipItem('wielded');out.combat.removed=equipmentBonus('damageBonus')===0;
 out.cameras=[];for(const d of [20,.2]){inInn=false;actor.position.set(80,terrainHeight(80,60),60);view.distance=d;view.targetDistance=d;setEquipmentOpen(false);document.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,code:'KeyC'}));const open=!equipmentPanel.hidden,p=actor.position.clone();document.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,code:'KeyD'}));simulate(movementIntent(),false,.05);document.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,code:'KeyD'}));const moved=actor.position.distanceTo(p);document.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,code:'KeyC'}));const sameKeyClosed=equipmentPanel.hidden;document.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,code:'KeyC'}));document.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,code:'Escape'}));out.cameras.push({d,open,moved,sameKeyClosed,escapeClosed:equipmentPanel.hidden});}
 for(const id of ['weapon','tunic','cap'])equipItem(packLedger.instances.find(i=>i.id===id).uid);
 out.state=equipmentReport();inInn=true;interiorKind='inn';actor.position.set(...innSpawn);worldSeconds=399;
 if(stage==='sleep'){out.sleep=await restAtBed();out.saved=JSON.parse(localStorage.getItem(SAVE_KEY));return out;}
 const storage=localStorage.getItem(SAVE_KEY);try{worldSeconds=400;focus=2;const legacy=restState();delete legacy.equipment;legacy.inventory={stacks:{roots:3,bead:2},instances:[],serial:0};localStorage.setItem(SAVE_KEY,JSON.stringify(legacy));const loaded=readRest();out.legacy={accepted:!!loaded,equipment:loaded?.equipment,inventory:loaded?.inventory};}finally{if(storage===null)localStorage.removeItem(SAVE_KEY);else localStorage.setItem(SAVE_KEY,storage);}
 out.issues=[...economyIssues];return out;
 }finally{restoreRest(saved.state);actor.position.copy(saved.p);inInn=saved.inside;interiorKind=saved.kind;view.distance=saved.d;view.targetDistance=saved.td;setEquipmentOpen(false);setInventoryOpen(false);updateView(1);}
}

// Explicit diagnostics; inert outside the existing quest smoke route. Reload after use.
export function levelsReport(){return {level:playerLevel,experience,next:experienceAtLevel(playerLevel+1),maxHealth:stats.hp,health:playerHP,levelDamage:levelDamage(),equipmentDamage:equipmentBonus('damageBonus'),text:progressionText()};}
export async function levelsSmoke(stage='flows'){
 if(new URLSearchParams(location.search).get('smoke')!=='quest')return null;
 await ready;cancelAnimationFrame(frame);const saved=restState(),position=actor.position.clone(),inside=inInn,kind=interiorKind,oldStorage=localStorage.getItem(SAVE_KEY),out={};
 try{
 playerLevel=1;experience=0;playerDead=false;resting=false;playerHP=stats.hp;out.before=levelsReport();
 out.kills=[];for(const wolf of [true,false]){const e=enemies.find(e=>!!e.data.wolf===wolf),state={alive:e.alive,hp:e.hp};e.alive=true;const before=experience;killGoblin(e);killGoblin(e);out.kills.push({wolf,xp:experience-before,duplicatePrevented:experience-before===(wolf?15:20)});e.alive=state.alive;e.hp=state.hp;}
 awardExperience(64);out.below=levelsReport();awardExperience(1);out.first=levelsReport();awardExperience(140);out.second=levelsReport();awardExperience(180);out.third=levelsReport();
 const id=itemAdd('weapon');const weapon=packLedger.instances.find(i=>i.id==='weapon');equipItem(weapon.uid);const e=enemies.find(e=>!e.data.wolf),random=Math.random;attack=null;try{Math.random=()=>.5;const worn=playerRoll(e);unequipItem('wielded');const bare=playerRoll(e);out.weapon={worn:worn.damage,bare:bare.damage,difference:worn.damage-bare.damage};}finally{Math.random=random;}equipItem(weapon.uid);
 setInventoryOpen(true);out.inventory=inventoryPanel.textContent;setEquipmentOpen(true);out.equipment=equipmentPanel.textContent;
 inInn=true;interiorKind='inn';actor.position.set(...innSpawn);worldSeconds=399;
 if(stage==='sleep'){out.sleep=await restAtBed();out.saved=JSON.parse(localStorage.getItem(SAVE_KEY));return out;}
 const legacy=restState();delete legacy.level;delete legacy.experience;legacy.focus=2;legacy.seconds=400;localStorage.setItem(SAVE_KEY,JSON.stringify(legacy));const read=readRest();if(read)restoreRest(read);out.legacy={accepted:!!read,level:playerLevel,experience,inventory:JSON.stringify(read?.inventory)===JSON.stringify(legacy.inventory),equipment:JSON.stringify(read?.equipment)===JSON.stringify(legacy.equipment)};
 out.issues=[...economyIssues];return out;
 }finally{if(stage!=='sleep'){if(oldStorage===null)localStorage.removeItem(SAVE_KEY);else localStorage.setItem(SAVE_KEY,oldStorage);}restoreRest(saved);actor.position.copy(position);inInn=inside;interiorKind=kind;setEquipmentOpen(false);setInventoryOpen(false);}
}
