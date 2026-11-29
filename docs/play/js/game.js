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
 const floor=terrainHeight(actor.position.x,actor.position.z);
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
const fallback={name:'Wanderer',race:'Human',class:'Ranger'};
function loadCharacter(){
 try{
  const c=JSON.parse(localStorage.getItem('reltak.character'));
  return {name:typeof c?.name==='string'&&c.name.trim()?c.name.trim().slice(0,24):fallback.name,
   race:['Human','Elf','Orc'].includes(c?.race)?c.race:fallback.race,
   class:['Warrior','Ranger','Mage'].includes(c?.class)?c.class:fallback.class};
 }catch{return {...fallback};}
}
const character=loadCharacter();
const stats=CREATURES[character.class],goblinData=CREATURES.Goblin;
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
 const town=1-smooth((Math.max(Math.abs(x-80)/1.1,Math.abs(z))-29)/30);h*=1-town;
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
const terrainGeo=new THREE.PlaneGeometry(WORLD_SIZE,WORLD_SIZE,GRID,GRID);terrainGeo.rotateX(-Math.PI/2);
const vertices=terrainGeo.attributes.position,colors=new Float32Array(vertices.count*3),paint=new THREE.Color();
for(let i=0;i<vertices.count;i++){
 const x=vertices.getX(i),z=vertices.getZ(i),h=terrainHeights[i];vertices.setY(i,h);
 const slope=Math.hypot(rawHeight(x+3,z)-rawHeight(x-3,z),rawHeight(x,z+3)-rawHeight(x,z-3))/6;
 let color=h>165?0xd9e0d4:slope>1||h>75?0x747d79:h<.2?0xb6aa7e:z>170?0x375b4c:0x78855a;
 if(h>.2&&h<30&&Math.abs(x-80)<210&&Math.abs(z)<160)color=(Math.floor(x/34)+Math.floor(z/45))%3===0?0xb39a59:0x8c935e;
 if(pathDistance(x,z)<4&&h>-.2)color=0xa28c68;
 paint.setHex(color).multiplyScalar(.96+.04*Math.sin(x*.08)*Math.sin(z*.07));paint.toArray(colors,i*3);
}
terrainGeo.setAttribute('color',new THREE.BufferAttribute(colors,3));terrainGeo.computeVertexNormals();
outdoor.add(new THREE.Mesh(terrainGeo,new THREE.MeshStandardMaterial({vertexColors:true,roughness:1})));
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
// Broken stone shell on the western hills; interior detail intentionally deferred.
const ruin=new THREE.InstancedMesh(new THREE.BoxGeometry(2,2,1.5),new THREE.MeshStandardMaterial({color:0x777d70,roughness:1}),32);
for(let i=0;i<32;i++){const a=i/32*Math.PI*2,x=-460+Math.cos(a)*10,z=20+Math.sin(a)*10;dummy.position.set(x,terrainHeight(x,z)+1+(i%3)*.25,z);dummy.scale.set(1,1+(i%3)*.25,1);dummy.rotation.y=-a;dummy.updateMatrix();ruin.setMatrixAt(i,dummy.matrix);}outdoor.add(ruin);
// Local low-opacity ground haze in valleys and wet flats, not camera-facing sprites.
const haze=new THREE.InstancedMesh(new THREE.SphereGeometry(1,8,4),new THREE.MeshBasicMaterial({color:0xa8bcb0,transparent:true,opacity:.035,depthWrite:false}),24);
for(let i=0;i<24;i++){const x=300+random()*220,z=330+random()*430;dummy.position.set(x,terrainHeight(x,z)+1.2,z);dummy.rotation.set(0,0,0);dummy.scale.set(35,1.5,28);dummy.updateMatrix();haze.setMatrixAt(i,dummy.matrix);}outdoor.add(haze);
const doorVeil=document.createElement('div');doorVeil.style.cssText='position:fixed;inset:0;background:#101c21;opacity:0;pointer-events:none;z-index:1000;transition:opacity 160ms';document.body.append(doorVeil);
function doorFade(){worldEvents.push({type:'door',position:actor.position.toArray()});doorVeil.style.opacity='1';setTimeout(()=>doorVeil.style.opacity='0',170);}
function outdoorMove(direction,speed,dt){
 const p=actor.position;
 const valid=(x,z)=>Math.abs(x)<890&&Math.abs(z)<890&&terrainHeight(x,z)>-.65&&!squareSolids.some(s=>Math.abs(x-80-s.x)<s.w/2+.25&&Math.abs(z-s.z)<s.d/2+.25);
 const x=p.x+direction.x*speed*dt;if(valid(x,p.z))p.x=x;
 const z=p.z+direction.z*speed*dt;if(valid(p.x,z))p.z=z;
 if(!jumpAirborne)p.y=terrainHeight(p.x,p.z);
 if(p.z<-11.8&&p.z>-13&&Math.abs(p.x-80)<1.25){doorFade();inInn=true;inSquare=false;p.set(40,0,6.8);view.anchor.copy(p).y+=CAMERA_HEAD_HEIGHT;log('SESSION','Inside the inn.');}
}
function resetEnemyHome(enemy){enemy.aggro=false;enemy.state='idle';enemy.attackT=0;enemy.attackHit=false;enemy.group.position.set(enemy.home.x,terrainHeight(enemy.home.x,enemy.home.z),enemy.home.z);playGoblin('idle',enemy);}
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
 const box=new THREE.Box3().setFromObject(object),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());
 const scale=height/(size.y||1);object.scale.multiplyScalar(scale);
 object.position.set(-center.x*scale,-box.min.y*scale,-center.z*scale);return object;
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

// The inn: roofless, complete walls; dimensions in metres, no place names.
const innRoot=new THREE.Group(),innUpper=new THREE.Group(),innWalls=[],innSolids=[];
innRoot.position.x=40;scene.add(innRoot);innRoot.add(innUpper);
let inInn=true;const innAssets=[];
function innBox(x,y,z,w,h,d,color,group=innRoot,solid=false){
 const geometry=new THREE.BoxGeometry(w,h,d);
 const m=new THREE.Mesh(geometry,innSurface(geometry,color));
 m.position.set(x,y,z);group.add(m);
 if(solid)innSolids.push({x,z,w,d,y:y-h/2,top:y+h/2});return m;
}
function innWall(x,y,z,w,h,d,group=innRoot){const m=innBox(x,y,z,w,h,d,0x343039,group,true);innWalls.push(m);return m;}
function innLamp(x,y,z,color=0xffb36a,power=16){const light=new THREE.PointLight(color,power,8,2);light.position.set(x,y,z);innRoot.add(light);return light;}
function innProp(file,x,y,z,height,turn=0,w=.9,d=.9){
 innAssets.push(async()=>{const gltf=await loader.loadAsync('assets/environment/dungeon/'+file+'.gltf');
 const g=new THREE.Group();g.add(fit(gltf.scene.clone(true),height));g.position.set(x,y,z);g.rotation.y=turn;
 (y>=3?innUpper:innRoot).add(g);});
 innSolids.push({x,z,w,d,y,top:y+height});
}
// Keep oak above the world plane (y=0), avoiding coplanar teal ground bleed.
innBox(0,-.13,0,12,.3,12,0x3a3030);
// Local stone apron only: do not change terrain elsewhere in the world.
for(const x of [-7,7])innBox(x,-.045,0,2,.1,16,0x56505a);
for(const z of [-7,7])innBox(0,-.045,z,12,.1,2,0x56505a);
innBox(-1.5,3.05,0,9,.3,12,0x47372f,innUpper);
innBox(4.5,3.05,-5,3,.3,2,0x47372f,innUpper);
for(let i=0;i<16;i++){const h=3.2*(16-i)/16;innBox(4.4,h/2,-3.75+i*.5,2.5,h,.5,0x594435);}
for(const [y,h] of [[1.6,3.2],[4.9,3.4]]){
 const g=innRoot;
 innWall(-6,y,0,.25,h,12,g);innWall(6,y,0,.25,h,12,g);
 innWall(0,y,-6,12,h,.25,g);
 if(y<3){innWall(-3.7,y,6,4.6,h,.25,g);innWall(3.7,y,6,4.6,h,.25,g);innBox(0,2.85,6,2.8,.3,.3,0x563b2d);}
 else innWall(0,y,6,12,h,.25,g);
 for(const z of [-5.8,5.8])for(const x of [-5.8,0,5.8]){
  if(z>0&&x===0&&y<3)continue; // Keep the doorway open.
  innBox(x,y,z,.22,h,.3,0x231c21,g);
 }
}
// Matching oak sills, floor band and top caps close the half-timbered frame.
for(const y of [.15,3.1,6.5]){
 for(const x of [-5.8,5.8])innBox(x,y,0,.3,.22,12,0x231c21);
 innBox(0,y,-5.8,12,.22,.3,0x231c21);
 if(y<1)for(const x of [-3.7,3.7])innBox(x,y,5.8,4.6,.22,.3,0x231c21);
 else innBox(0,y,5.8,12,.22,.3,0x231c21);
}
// Oak fascia seals the exposed slab edge around the stairwell.
innBox(3,3.05,1,.12,.3,10,0x47372f,innUpper);
innBox(4.5,3.05,-4,3,.3,.12,0x47372f,innUpper);
// Bedroom door into a short landing; the stairwell is open to the common room.
innWall(1,4.7,-3.5,.18,3,5,innUpper);innWall(1,4.7,3,.18,3,6,innUpper);
innBox(1,6,-.5,.26,.3,1,0x684b34,innUpper);
// Closed oak shutters cover the inset; no bright pane or window light.
for(const z of [-2.42,-1.58])innBox(-5.78,4.9,z,.12,1.5,.84,0x392b2b,innUpper);
innProp('bed_decorated',-3.9,3.2,-3.3,1.05,0,1.7,2.8);
innProp('chest',-4.6,3.2,1,.7,0,1.3,.8);
innProp('table_small',-3.8,3.2,4.7,.85,0,1.3,.8);
const basin=new THREE.Mesh(new THREE.TorusGeometry(.3,.08,8,20),new THREE.MeshStandardMaterial({color:0xaaa698}));basin.rotation.x=Math.PI/2;basin.position.set(-3.8,4.1,4.7);innUpper.add(basin);
innBox(-2,3.215,0,2.8,.025,3.2,0x5e2734,innUpper);
// Bar, shelves, bottles and three seating clusters leave a clear central aisle.
innBox(-3.9,.6,-3.5,3.3,1.2,.8,0x4d302b,innRoot,true);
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
innBox(-5.45,.14,2.2,1,.28,2.3,0x56505a,innRoot,true);
for(const z of [1.2,3.2])innBox(-5.45,1,z,1,1.8,.3,0x4a444d,innRoot,true);
innBox(-5.45,1.9,2.2,1.2,.3,2.5,0x69616a);
for(let i=0;i<5;i++){const f=new THREE.Mesh(new THREE.ConeGeometry(.14,.5+i%2*.25,6),new THREE.MeshBasicMaterial({color:i%2?0xffd47d:0xf27436}));f.position.set(-5.2,.5,1.6+i*.3);innRoot.add(f);}
const innFire=innLamp(-4.9,.9,2.2,0xff8a43,28);
innBox(0,.012,2.2,1.8,.025,4,0x622e3a);
innBox(0,-.04,7.1,3,.15,2.2,0x56505a);
// Exterior slice: neutral architecture, world-space collision, no camera assumptions.
const squareRoot=new THREE.Group(),squareSolids=[],squareRoofs=[];
squareRoot.position.x=80;scene.add(squareRoot);let inSquare=false;
// Painted exterior maps: metres per full image, independent of the player's camera.
const exteriorMaterials=new Map(),exteriorSurfaces=[];
const exteriorTiles={'town-cobblestones':3,'exterior-plaster-timber':6,'roof-shingles':2};
function exteriorSurface(geometry,color,name,instanced=false){
 const metres=exteriorTiles[name],key=name+':'+color;
 if(!exteriorMaterials.has(key)){
  const material=new THREE.MeshStandardMaterial({color,roughness:name==='town-cobblestones'?1:.95});
  const texture=surfaceLoader.load('assets/textures/painted/'+name+'.jpg',()=>{
   material.map=texture;material.color.setHex(0xffffff);material.needsUpdate=true;log('ASSET','Texture ready: '+name);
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
// Inn frontage has an open doorway; its interior remains the original separate cutaway.
squareBox(-4,2.7,-15,5,5.4,5,0x51444c,true,'exterior-plaster-timber');squareBox(4,2.7,-15,5,5.4,5,0x51444c,true,'exterior-plaster-timber');
squareBox(0,4.05,-15,3,2.7,5,0x51444c,false,'exterior-plaster-timber');
squareBox(0,1.3,-17.4,3,2.6,.2,0x211e29);
for(const x of [-6.4,-1.55,1.55,6.4])squareBox(x,2.7,-12.4,.2,5.4,.22,0x29242b);
for(const x of [-4,4]){squareBox(x,3.8,-12.4,1.3,1.4,.15,0xc6b895);squareBox(x,3.8,-12.25,.1,1.4,.18,0x302832);}
for(const side of [-1,1]){const r=squareBox(side*3.25,6.3,-15,7.5,.2,5.7,0x302e3c,false,'roof-shingles');r.rotation.z=-side*.4;squareRoofs.push(r);}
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
function squareEnter(z){doorFade();inInn=false;inSquare=false;actor.position.set(80,terrainHeight(80,z),z);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;log('SESSION','Outside. The road continues south through the forest.');}
function squareAtmosphere(){
 outdoor.visible=!inInn;squareRoot.visible=!inInn;morning.visible=!inInn;moon.visible=inInn;moonlight.visible=inInn;innRoot.visible=inInn;
 scene.background.setHex(inInn?0x080f22:0xb9c4b4);scene.fog.color.copy(scene.background);
 scene.fog.near=inInn?22:100;scene.fog.far=inInn?85:1100;
 for(const roof of squareRoofs)roof.visible=true;
 for(const enemy of enemies)enemy.group.visible=!inInn;
}

actor.position.set(37.5,3.2,-.5);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;
function innBlocked(x,z,y){return innSolids.some(b=>y>=b.y-.1&&y<b.top-.15&&Math.abs(x-b.x)<b.w/2+.22&&Math.abs(z-b.z)<b.d/2+.22);}
function innMove(direction,speed,dt){
 const p=actor.position,upper=p.y>3.05;
 const valid=(x,z)=>{
  if(x<-5.6||x>5.6||z<-5.6||z>7.8)return false;
  if(upper&&x>3&&z>4.1)return false;
  return !innBlocked(x,z,p.y);
 };
 let x=p.x-40,z=p.z;
 const nx=x+direction.x*speed*dt;const crossStair=(x<=3&&nx>3||x>3&&nx<=3)&&p.y>.12&&z> -3.8;if(!crossStair&&valid(nx,z))x=nx;
 const nz=z+direction.z*speed*dt;if(valid(x,nz))z=nz;
 // The stair ramp is the walk surface; visible treads remain discrete.
 if(x>3&&z>=-4&&z<=4)p.y=3.2*(4-z)/8;
 else if(x>3&&z<-4)p.y=3.2;
 else if(p.y<.15)p.y=0;
 p.x=x+40;p.z=z;
 if(z>7.4){squareEnter(-10.7);}
}
function innCutaway(time){
 innUpper.visible=inInn&&actor.position.y>2.9;
 // Walls remain complete at every view angle; only upstairs contents are hidden below.
 innFire.intensity=26+Math.sin(time*7)*2;
}
const innReady=Promise.all(innAssets.map(fn=>fn()));

// The duel. Everything here is game logic and staging; none of it knows the camera.
let playerHP=stats.hp,playerDead=false,playerStagger=0,attack=null,attackCooldown=0,arrowTemplate=null;
const projectiles=[],enemies=[];let goblin=null;
function chooseEnemy(){
 return enemies.filter(e=>e.alive).sort((a,b)=>actor.position.distanceToSquared(a.group.position)-actor.position.distanceToSquared(b.group.position))[0]||null;
}
HUD.build(character.name,character.class);
const helpFoot=document.getElementById('hud-help-foot');
if(helpFoot){const row=document.createElement('div');row.className='hud-help-row';const key=document.createElement('span');key.className='hud-help-key';key.textContent='Space';const label=document.createElement('span');label.textContent='Jump (outdoors)';row.append(key,label);helpFoot.before(row);}
function updateBars(){HUD.setHealth(playerHP,stats.hp);}
updateBars();
const kit=ABILITIES[character.class],spentCombat=new Set(),spentCamp=new Set();
let focus=2,guard=null,quarry=false;
HUD.setAbilities(kit);
function abilityState(a){
 if(spentCombat.has(a.key)||spentCamp.has(a.key))return 'spent';
 if(playerDead||!model||a.type==='attack'&&(playerStagger>0||attack||attackCooldown>0)||guard?.ability===a||quarry&&a.type==='advantage'||a.cost.startsWith('focus')&&focus===0)return 'unavailable';
 return 'ready';
}
function refreshAbilities(){
 for(const a of kit)HUD.setAbilityState(a.key,abilityState(a));
 if(character.class==='Mage')HUD.setFocus(focus);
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
 const a=attack?.ability,result=resolveAttack(a?.damage?{...stats,damage:a.damage}:stats,goblinData,{advantage:attack?.advantage||false});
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
 goblin.alive=false;goblin.state='dead';goblin.deadClock=0;goblin.rootSeconds=0;
 if(enemies.every(e=>!e.alive)){spentCombat.clear();quarry=false;guard=null;refreshAbilities();log('COMBAT','The clearing is still. Combat abilities renewed.');}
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
 if(inInn||inSquare||townDistance(actor.position.x,actor.position.z)<TOWN_SAFE_RADIUS){resetEnemyHome(goblin);return;}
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
 spawnGoblin(goblinGltf,CREATURES.AshSlinger,{x:91,z:327});
 for(const spawn of NEAR_SPAWNS){if(terrainHeight(spawn.x,spawn.z)>-.65&&pathDistance(spawn.x,spawn.z)>6)spawnGoblin(goblinGltf,goblinData,spawn);}
 introTimer=setTimeout(dismiss,INTRO_SECONDS*1000);
 log('SESSION','You wake upstairs. Through the bedroom door, turn left along the landing to the stairs. The front door below leads to the square; the southern road leads to the clearing.');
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
 if(event.code==='Escape'){if(!document.pointerLockElement)location.href='index.html';return;}
 if(/^Digit[1-3]$/.test(event.code)){event.preventDefault();if(!event.repeat)useAbility(Number(event.code.slice(-1)));return;}
 if(event.code==='Space'){event.preventDefault();if(!event.repeat)startJump();return;}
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
function updateEnemyPlates(){
 // Clip-space depth rejects behind-camera points instead of mirroring them.
 HUD.setEnemies(enemies.map((e,i)=>{
  platePosition.copy(e.group.position);platePosition.y+=e.data.model.height+.35;platePosition.project(camera);
  return {id:String(i),name:e.data.name,hp:e.hp,max:e.data.hp,x:(platePosition.x+1)*innerWidth/2,y:(1-platePosition.y)*innerHeight/2,
   visible:!inInn&&!inSquare&&platePosition.z>=-1&&platePosition.z<=1&&Math.abs(platePosition.x)<=1.15&&Math.abs(platePosition.y)<=1.15,
   opacity:e.alive?1:e.deadClock===null?0:Math.max(0,1-e.deadClock/GOBLIN_FADE_SECONDS)};
 }));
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
 const dt=Math.min(MAX_FRAME_DELTA,(now-last)/1000);last=now;
 HUD.setPlayerPosition(actor.position.x,actor.position.z,enemies.map(e=>({x:e.group.position.x,z:e.group.position.z,alive:e.alive})));
 if(attackCooldown>0)attackCooldown-=dt;
 if(playerStagger>0)playerStagger-=dt;
 if(guard){guard.seconds-=dt;if(guard.seconds<=0)guard=null;}
 refreshAbilities();
 updateAttack(dt);
 simulate(movementIntent(),keys.has('ShiftLeft')||keys.has('ShiftRight'),dt);
 for(const enemy of enemies)updateGoblin(dt,enemy);
 updateProjectiles(dt);
 updateView(dt);updateEnemyPlates();innCutaway(performance.now()/1000);squareAtmosphere();renderer.render(scene,camera);frame=requestAnimationFrame(tick);
}
updateView(0);frame=requestAnimationFrame(tick);
// Read-only diagnostics for live verification; no simulation depends on this view.
export function snapshot(){return {location:inInn?'inn':'outdoors',world:{size:WORLD_SIZE,resolution:GRID,trees:treeSites.length,terrainTriangles:GRID*GRID*2,triangles:renderer.info.render.triangles,events:[...worldEvents],ground:terrainHeight(actor.position.x,actor.position.z),waterBlocks:true},square:{buildings:5,solids:squareSolids.length,models:3},innAssets:innAssets.length,character:{...character},hp:{player:Math.max(0,playerHP),max:stats.hp},goblin:goblin?{hp:Math.max(0,goblin.hp),max:goblinData.hp,alive:goblin.alive,aggro:goblin.aggro,state:goblin.state,animation:goblin.animName}:null,enemies:enemies.map(e=>({name:e.data.name,hp:Math.max(0,e.hp),max:e.data.hp,alive:e.alive,position:e.group.position.toArray(),state:e.state,rootSeconds:e.rootSeconds})),combatUses:[...spentCombat],campUses:[...spentCamp],projectiles:projectiles.length,position:actor.position.toArray(),rotation:actor.rotation.y,camera:{yaw:view.yaw,pitch:view.pitch,distance:view.distance,targetDistance:view.targetDistance},modelLoaded:!!model,modelVisible:model?.visible,animation:animationName,clips:Object.keys(actions),drawCalls:renderer.info.render.calls,pixelRatio:renderer.getPixelRatio(),theme:settings.theme};}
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
 inInn=true;inSquare=false;actor.position.set(40,0,7.3);worldEvents.length=0;walk(0,1,2);record('front door');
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
 const report={ready:true,jump,firstAggroDistance:first,minEnemyRadius,safeAggro,respawns,spawns,road,rows,acceleratedRespawnSeconds:RESPAWN_SECONDS};console.info('GAMEPLAY_SMOKE',JSON.stringify(report));return report;import * as THREE from 'three';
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
 const floor=terrainHeight(actor.position.x,actor.position.z);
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
const fallback={name:'Wanderer',race:'Human',class:'Ranger'};
function loadCharacter(){
 try{
  const c=JSON.parse(localStorage.getItem('reltak.character'));
  return {name:typeof c?.name==='string'&&c.name.trim()?c.name.trim().slice(0,24):fallback.name,
   race:['Human','Elf','Orc'].includes(c?.race)?c.race:fallback.race,
   class:['Warrior','Ranger','Mage'].includes(c?.class)?c.class:fallback.class};
 }catch{return {...fallback};}
}
const character=loadCharacter();
const stats=CREATURES[character.class],goblinData=CREATURES.Goblin;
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
 const town=1-smooth((Math.max(Math.abs(x-80)/1.1,Math.abs(z))-29)/30);h*=1-town;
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
const terrainGeo=new THREE.PlaneGeometry(WORLD_SIZE,WORLD_SIZE,GRID,GRID);terrainGeo.rotateX(-Math.PI/2);
const vertices=terrainGeo.attributes.position,colors=new Float32Array(vertices.count*3),paint=new THREE.Color();
for(let i=0;i<vertices.count;i++){
 const x=vertices.getX(i),z=vertices.getZ(i),h=terrainHeights[i];vertices.setY(i,h);
 const slope=Math.hypot(rawHeight(x+3,z)-rawHeight(x-3,z),rawHeight(x,z+3)-rawHeight(x,z-3))/6;
 let color=h>165?0xd9e0d4:slope>1||h>75?0x747d79:h<.2?0xb6aa7e:z>170?0x375b4c:0x78855a;
 if(h>.2&&h<30&&Math.abs(x-80)<210&&Math.abs(z)<160)color=(Math.floor(x/34)+Math.floor(z/45))%3===0?0xb39a59:0x8c935e;
 if(pathDistance(x,z)<4&&h>-.2)color=0xa28c68;
 paint.setHex(color).multiplyScalar(.96+.04*Math.sin(x*.08)*Math.sin(z*.07));paint.toArray(colors,i*3);
}
terrainGeo.setAttribute('color',new THREE.BufferAttribute(colors,3));terrainGeo.computeVertexNormals();
outdoor.add(new THREE.Mesh(terrainGeo,new THREE.MeshStandardMaterial({vertexColors:true,roughness:1})));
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
// Broken stone shell on the western hills; interior detail intentionally deferred.
const ruin=new THREE.InstancedMesh(new THREE.BoxGeometry(2,2,1.5),new THREE.MeshStandardMaterial({color:0x777d70,roughness:1}),32);
for(let i=0;i<32;i++){const a=i/32*Math.PI*2,x=-460+Math.cos(a)*10,z=20+Math.sin(a)*10;dummy.position.set(x,terrainHeight(x,z)+1+(i%3)*.25,z);dummy.scale.set(1,1+(i%3)*.25,1);dummy.rotation.y=-a;dummy.updateMatrix();ruin.setMatrixAt(i,dummy.matrix);}outdoor.add(ruin);
// Local low-opacity ground haze in valleys and wet flats, not camera-facing sprites.
const haze=new THREE.InstancedMesh(new THREE.SphereGeometry(1,8,4),new THREE.MeshBasicMaterial({color:0xa8bcb0,transparent:true,opacity:.035,depthWrite:false}),24);
for(let i=0;i<24;i++){const x=300+random()*220,z=330+random()*430;dummy.position.set(x,terrainHeight(x,z)+1.2,z);dummy.rotation.set(0,0,0);dummy.scale.set(35,1.5,28);dummy.updateMatrix();haze.setMatrixAt(i,dummy.matrix);}outdoor.add(haze);
const doorVeil=document.createElement('div');doorVeil.style.cssText='position:fixed;inset:0;background:#101c21;opacity:0;pointer-events:none;z-index:1000;transition:opacity 160ms';document.body.append(doorVeil);
function doorFade(){worldEvents.push({type:'door',position:actor.position.toArray()});doorVeil.style.opacity='1';setTimeout(()=>doorVeil.style.opacity='0',170);}
function outdoorMove(direction,speed,dt){
 const p=actor.position;
 const valid=(x,z)=>Math.abs(x)<890&&Math.abs(z)<890&&terrainHeight(x,z)>-.65&&!squareSolids.some(s=>Math.abs(x-80-s.x)<s.w/2+.25&&Math.abs(z-s.z)<s.d/2+.25);
 const x=p.x+direction.x*speed*dt;if(valid(x,p.z))p.x=x;
 const z=p.z+direction.z*speed*dt;if(valid(p.x,z))p.z=z;
 if(!jumpAirborne)p.y=terrainHeight(p.x,p.z);
 if(p.z<-11.8&&p.z>-13&&Math.abs(p.x-80)<1.25){doorFade();inInn=true;inSquare=false;p.set(40,0,6.8);view.anchor.copy(p).y+=CAMERA_HEAD_HEIGHT;log('SESSION','Inside the inn.');}
}
function resetEnemyHome(enemy){enemy.aggro=false;enemy.state='idle';enemy.attackT=0;enemy.attackHit=false;enemy.group.position.set(enemy.home.x,terrainHeight(enemy.home.x,enemy.home.z),enemy.home.z);playGoblin('idle',enemy);}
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
 const box=new THREE.Box3().setFromObject(object),size=box.getSize(new THREE.Vector3()),center=box.getCenter(new THREE.Vector3());
 const scale=height/(size.y||1);object.scale.multiplyScalar(scale);
 object.position.set(-center.x*scale,-box.min.y*scale,-center.z*scale);return object;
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

// The inn: roofless, complete walls; dimensions in metres, no place names.
const innRoot=new THREE.Group(),innUpper=new THREE.Group(),innWalls=[],innSolids=[];
innRoot.position.x=40;scene.add(innRoot);innRoot.add(innUpper);
let inInn=true;const innAssets=[];
function innBox(x,y,z,w,h,d,color,group=innRoot,solid=false){
 const geometry=new THREE.BoxGeometry(w,h,d);
 const m=new THREE.Mesh(geometry,innSurface(geometry,color));
 m.position.set(x,y,z);group.add(m);
 if(solid)innSolids.push({x,z,w,d,y:y-h/2,top:y+h/2});return m;
}
function innWall(x,y,z,w,h,d,group=innRoot){const m=innBox(x,y,z,w,h,d,0x343039,group,true);innWalls.push(m);return m;}
function innLamp(x,y,z,color=0xffb36a,power=16){const light=new THREE.PointLight(color,power,8,2);light.position.set(x,y,z);innRoot.add(light);return light;}
function innProp(file,x,y,z,height,turn=0,w=.9,d=.9){
 innAssets.push(async()=>{const gltf=await loader.loadAsync('assets/environment/dungeon/'+file+'.gltf');
 const g=new THREE.Group();g.add(fit(gltf.scene.clone(true),height));g.position.set(x,y,z);g.rotation.y=turn;
 (y>=3?innUpper:innRoot).add(g);});
 innSolids.push({x,z,w,d,y,top:y+height});
}
// Keep oak above the world plane (y=0), avoiding coplanar teal ground bleed.
innBox(0,-.13,0,12,.3,12,0x3a3030);
// Local stone apron only: do not change terrain elsewhere in the world.
for(const x of [-7,7])innBox(x,-.045,0,2,.1,16,0x56505a);
for(const z of [-7,7])innBox(0,-.045,z,12,.1,2,0x56505a);
innBox(-1.5,3.05,0,9,.3,12,0x47372f,innUpper);
innBox(4.5,3.05,-5,3,.3,2,0x47372f,innUpper);
for(let i=0;i<16;i++){const h=3.2*(16-i)/16;innBox(4.4,h/2,-3.75+i*.5,2.5,h,.5,0x594435);}
for(const [y,h] of [[1.6,3.2],[4.9,3.4]]){
 const g=innRoot;
 innWall(-6,y,0,.25,h,12,g);innWall(6,y,0,.25,h,12,g);
 innWall(0,y,-6,12,h,.25,g);
 if(y<3){innWall(-3.7,y,6,4.6,h,.25,g);innWall(3.7,y,6,4.6,h,.25,g);innBox(0,2.85,6,2.8,.3,.3,0x563b2d);}
 else innWall(0,y,6,12,h,.25,g);
 for(const z of [-5.8,5.8])for(const x of [-5.8,0,5.8]){
  if(z>0&&x===0&&y<3)continue; // Keep the doorway open.
  innBox(x,y,z,.22,h,.3,0x231c21,g);
 }
}
// Matching oak sills, floor band and top caps close the half-timbered frame.
for(const y of [.15,3.1,6.5]){
 for(const x of [-5.8,5.8])innBox(x,y,0,.3,.22,12,0x231c21);
 innBox(0,y,-5.8,12,.22,.3,0x231c21);
 if(y<1)for(const x of [-3.7,3.7])innBox(x,y,5.8,4.6,.22,.3,0x231c21);
 else innBox(0,y,5.8,12,.22,.3,0x231c21);
}
// Oak fascia seals the exposed slab edge around the stairwell.
innBox(3,3.05,1,.12,.3,10,0x47372f,innUpper);
innBox(4.5,3.05,-4,3,.3,.12,0x47372f,innUpper);
// Bedroom door into a short landing; the stairwell is open to the common room.
innWall(1,4.7,-3.5,.18,3,5,innUpper);innWall(1,4.7,3,.18,3,6,innUpper);
innBox(1,6,-.5,.26,.3,1,0x684b34,innUpper);
// Closed oak shutters cover the inset; no bright pane or window light.
for(const z of [-2.42,-1.58])innBox(-5.78,4.9,z,.12,1.5,.84,0x392b2b,innUpper);
innProp('bed_decorated',-3.9,3.2,-3.3,1.05,0,1.7,2.8);
innProp('chest',-4.6,3.2,1,.7,0,1.3,.8);
innProp('table_small',-3.8,3.2,4.7,.85,0,1.3,.8);
const basin=new THREE.Mesh(new THREE.TorusGeometry(.3,.08,8,20),new THREE.MeshStandardMaterial({color:0xaaa698}));basin.rotation.x=Math.PI/2;basin.position.set(-3.8,4.1,4.7);innUpper.add(basin);
innBox(-2,3.215,0,2.8,.025,3.2,0x5e2734,innUpper);
// Bar, shelves, bottles and three seating clusters leave a clear central aisle.
innBox(-3.9,.6,-3.5,3.3,1.2,.8,0x4d302b,innRoot,true);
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
innBox(-5.45,.14,2.2,1,.28,2.3,0x56505a,innRoot,true);
for(const z of [1.2,3.2])innBox(-5.45,1,z,1,1.8,.3,0x4a444d,innRoot,true);
innBox(-5.45,1.9,2.2,1.2,.3,2.5,0x69616a);
for(let i=0;i<5;i++){const f=new THREE.Mesh(new THREE.ConeGeometry(.14,.5+i%2*.25,6),new THREE.MeshBasicMaterial({color:i%2?0xffd47d:0xf27436}));f.position.set(-5.2,.5,1.6+i*.3);innRoot.add(f);}
const innFire=innLamp(-4.9,.9,2.2,0xff8a43,28);
innBox(0,.012,2.2,1.8,.025,4,0x622e3a);
innBox(0,-.04,7.1,3,.15,2.2,0x56505a);
// Exterior slice: neutral architecture, world-space collision, no camera assumptions.
const squareRoot=new THREE.Group(),squareSolids=[],squareRoofs=[];
squareRoot.position.x=80;scene.add(squareRoot);let inSquare=false;
// Painted exterior maps: metres per full image, independent of the player's camera.
const exteriorMaterials=new Map(),exteriorSurfaces=[];
const exteriorTiles={'town-cobblestones':3,'exterior-plaster-timber':6,'roof-shingles':2};
function exteriorSurface(geometry,color,name,instanced=false){
 const metres=exteriorTiles[name],key=name+':'+color;
 if(!exteriorMaterials.has(key)){
  const material=new THREE.MeshStandardMaterial({color,roughness:name==='town-cobblestones'?1:.95});
  const texture=surfaceLoader.load('assets/textures/painted/'+name+'.jpg',()=>{
   material.map=texture;material.color.setHex(0xffffff);material.needsUpdate=true;log('ASSET','Texture ready: '+name);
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
// Inn frontage has an open doorway; its interior remains the original separate cutaway.
squareBox(-4,2.7,-15,5,5.4,5,0x51444c,true,'exterior-plaster-timber');squareBox(4,2.7,-15,5,5.4,5,0x51444c,true,'exterior-plaster-timber');
squareBox(0,4.05,-15,3,2.7,5,0x51444c,false,'exterior-plaster-timber');
squareBox(0,1.3,-17.4,3,2.6,.2,0x211e29);
for(const x of [-6.4,-1.55,1.55,6.4])squareBox(x,2.7,-12.4,.2,5.4,.22,0x29242b);
for(const x of [-4,4]){squareBox(x,3.8,-12.4,1.3,1.4,.15,0xc6b895);squareBox(x,3.8,-12.25,.1,1.4,.18,0x302832);}
for(const side of [-1,1]){const r=squareBox(side*3.25,6.3,-15,7.5,.2,5.7,0x302e3c,false,'roof-shingles');r.rotation.z=-side*.4;squareRoofs.push(r);}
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
function squareEnter(z){doorFade();inInn=false;inSquare=false;actor.position.set(80,terrainHeight(80,z),z);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;log('SESSION','Outside. The road continues south through the forest.');}
function squareAtmosphere(){
 outdoor.visible=!inInn;squareRoot.visible=!inInn;morning.visible=!inInn;moon.visible=inInn;moonlight.visible=inInn;innRoot.visible=inInn;
 scene.background.setHex(inInn?0x080f22:0xb9c4b4);scene.fog.color.copy(scene.background);
 scene.fog.near=inInn?22:100;scene.fog.far=inInn?85:1100;
 for(const roof of squareRoofs)roof.visible=true;
 for(const enemy of enemies)enemy.group.visible=!inInn;
}

actor.position.set(37.5,3.2,-.5);view.anchor.copy(actor.position).y+=CAMERA_HEAD_HEIGHT;
function innBlocked(x,z,y){return innSolids.some(b=>y>=b.y-.1&&y<b.top-.15&&Math.abs(x-b.x)<b.w/2+.22&&Math.abs(z-b.z)<b.d/2+.22);}
function innMove(direction,speed,dt){
 const p=actor.position,upper=p.y>3.05;
 const valid=(x,z)=>{
  if(x<-5.6||x>5.6||z<-5.6||z>7.8)return false;
  if(upper&&x>3&&z>4.1)return false;
  return !innBlocked(x,z,p.y);
 };
 let x=p.x-40,z=p.z;
 const nx=x+direction.x*speed*dt;const crossStair=(x<=3&&nx>3||x>3&&nx<=3)&&p.y>.12&&z> -3.8;if(!crossStair&&valid(nx,z))x=nx;
 const nz=z+direction.z*speed*dt;if(valid(x,nz))z=nz;
 // The stair ramp is the walk surface; visible treads remain discrete.
 if(x>3&&z>=-4&&z<=4)p.y=3.2*(4-z)/8;
 else if(x>3&&z<-4)p.y=3.2;
 else if(p.y<.15)p.y=0;
 p.x=x+40;p.z=z;
 if(z>7.4){squareEnter(-10.7);}
}
function innCutaway(time){
 innUpper.visible=inInn&&actor.position.y>2.9;
 // Walls remain complete at every view angle; only upstairs contents are hidden below.
 innFire.intensity=26+Math.sin(time*7)*2;
}
const innReady=Promise.all(innAssets.map(fn=>fn()));

// The duel. Everything here is game logic and staging; none of it knows the camera.
let playerHP=stats.hp,playerDead=false,playerStagger=0,attack=null,attackCooldown=0,arrowTemplate=null;
const projectiles=[],enemies=[];let goblin=null;
function chooseEnemy(){
 return enemies.filter(e=>e.alive).sort((a,b)=>actor.position.distanceToSquared(a.group.position)-actor.position.distanceToSquared(b.group.position))[0]||null;
}
HUD.build(character.name,character.class);
const helpFoot=document.getElementById('hud-help-foot');
if(helpFoot){const row=document.createElement('div');row.className='hud-help-row';const key=document.createElement('span');key.className='hud-help-key';key.textContent='Space';const label=document.createElement('span');label.textContent='Jump (outdoors)';row.append(key,label);helpFoot.before(row);}
function updateBars(){HUD.setHealth(playerHP,stats.hp);}
updateBars();
const kit=ABILITIES[character.class],spentCombat=new Set(),spentCamp=new Set();
let focus=2,guard=null,quarry=false;
HUD.setAbilities(kit);
function abilityState(a){
 if(spentCombat.has(a.key)||spentCamp.has(a.key))return 'spent';
 if(playerDead||!model||a.type==='attack'&&(playerStagger>0||attack||attackCooldown>0)||guard?.ability===a||quarry&&a.type==='advantage'||a.cost.startsWith('focus')&&focus===0)return 'unavailable';
 return 'ready';
}
function refreshAbilities(){
 for(const a of kit)HUD.setAbilityState(a.key,abilityState(a));
 if(character.class==='Mage')HUD.setFocus(focus);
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
 const a=attack?.ability,result=resolveAttack(a?.damage?{...stats,damage:a.damage}:stats,goblinData,{advantage:attack?.advantage||false});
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
 goblin.alive=false;goblin.state='dead';goblin.deadClock=0;goblin.rootSeconds=0;
 if(enemies.every(e=>!e.alive)){spentCombat.clear();quarry=false;guard=null;refreshAbilities();log('COMBAT','The clearing is still. Combat abilities renewed.');}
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
 if(inInn||inSquare||townDistance(actor.position.x,actor.position.z)<TOWN_SAFE_RADIUS){resetEnemyHome(goblin);return;}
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
 spawnGoblin(goblinGltf,CREATURES.AshSlinger,{x:91,z:327});
 for(const spawn of NEAR_SPAWNS){if(terrainHeight(spawn.x,spawn.z)>-.65&&pathDistance(spawn.x,spawn.z)>6)spawnGoblin(goblinGltf,goblinData,spawn);}
 introTimer=setTimeout(dismiss,INTRO_SECONDS*1000);
 log('SESSION','You wake upstairs. Through the bedroom door, turn left along the landing to the stairs. The front door below leads to the square; the southern road leads to the clearing.');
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
 if(event.code==='Escape'){if(!document.pointerLockElement)location.href='index.html';return;}
 if(/^Digit[1-3]$/.test(event.code)){event.preventDefault();if(!event.repeat)useAbility(Number(event.code.slice(-1)));return;}
 if(event.code==='Space'){event.preventDefault();if(!event.repeat)startJump();return;}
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
function updateEnemyPlates(){
 // Clip-space depth rejects behind-camera points instead of mirroring them.
 HUD.setEnemies(enemies.map((e,i)=>{
  platePosition.copy(e.group.position);platePosition.y+=e.data.model.height+.35;platePosition.project(camera);
  return {id:String(i),name:e.data.name,hp:e.hp,max:e.data.hp,x:(platePosition.x+1)*innerWidth/2,y:(1-platePosition.y)*innerHeight/2,
   visible:!inInn&&!inSquare&&platePosition.z>=-1&&platePosition.z<=1&&Math.abs(platePosition.x)<=1.15&&Math.abs(platePosition.y)<=1.15,
   opacity:e.alive?1:e.deadClock===null?0:Math.max(0,1-e.deadClock/GOBLIN_FADE_SECONDS)};
 }));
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
 const dt=Math.min(MAX_FRAME_DELTA,(now-last)/1000);last=now;
 HUD.setPlayerPosition(actor.position.x,actor.position.z,enemies.map(e=>({x:e.group.position.x,z:e.group.position.z,alive:e.alive})));
 if(attackCooldown>0)attackCooldown-=dt;
 if(playerStagger>0)playerStagger-=dt;
 if(guard){guard.seconds-=dt;if(guard.seconds<=0)guard=null;}
 refreshAbilities();
 updateAttack(dt);
 simulate(movementIntent(),keys.has('ShiftLeft')||keys.has('ShiftRight'),dt);
 for(const enemy of enemies)updateGoblin(dt,enemy);
 updateProjectiles(dt);
 updateView(dt);updateEnemyPlates();innCutaway(performance.now()/1000);squareAtmosphere();renderer.render(scene,camera);frame=requestAnimationFrame(tick);
}
updateView(0);frame=requestAnimationFrame(tick);
// Read-only diagnostics for live verification; no simulation depends on this view.
export function snapshot(){return {location:inInn?'inn':'outdoors',world:{size:WORLD_SIZE,resolution:GRID,trees:treeSites.length,terrainTriangles:GRID*GRID*2,triangles:renderer.info.render.triangles,events:[...worldEvents],ground:terrainHeight(actor.position.x,actor.position.z),waterBlocks:true},square:{buildings:5,solids:squareSolids.length,models:3},innAssets:innAssets.length,character:{...character},hp:{player:Math.max(0,playerHP),max:stats.hp},goblin:goblin?{hp:Math.max(0,goblin.hp),max:goblinData.hp,alive:goblin.alive,aggro:goblin.aggro,state:goblin.state,animation:goblin.animName}:null,enemies:enemies.map(e=>({name:e.data.name,hp:Math.max(0,e.hp),max:e.data.hp,alive:e.alive,position:e.group.position.toArray(),state:e.state,rootSeconds:e.rootSeconds})),combatUses:[...spentCombat],campUses:[...spentCamp],projectiles:projectiles.length,position:actor.position.toArray(),rotation:actor.rotation.y,camera:{yaw:view.yaw,pitch:view.pitch,distance:view.distance,targetDistance:view.targetDistance},modelLoaded:!!model,modelVisible:model?.visible,animation:animationName,clips:Object.keys(actions),drawCalls:renderer.info.render.calls,pixelRatio:renderer.getPixelRatio(),theme:settings.theme};}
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
 inInn=true;inSquare=false;actor.position.set(40,0,7.3);worldEvents.length=0;walk(0,1,2);record('front door');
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
 
