/*
 * Gravity Flip Runner
 * A 3D endless runner. The runner moves on its own; each tap or Space press
 * flips gravity, so it runs on the floor or on the ceiling. Blocks come from
 * both sides, coins sit on the free side. No network calls, no sound.
 */
(function () {
  'use strict';

  var THREE = window.THREE;
  var fatalEl = document.getElementById('fatal');

  if (!THREE) {
    fatalEl.classList.remove('hidden');
    return;
  }

  // ---------- tuning ----------
  var TRACK_W = 6;              // lane runs from x = -3 to x = 3
  var FLOOR_Y = 0;
  var CEIL_Y = 3.2;
  var FLOOR = -1;               // side values
  var CEIL = 1;
  var PLAYER_H = 1.0;
  var PLAYER_W = 0.8;
  var PLAYER_D = 0.6;
  var OBS_H = 1.4;
  var OBS_D = 0.8;
  var COIN_R = 0.26;
  var HIT_Z = 0.6;              // half depth of the block hit zone around the runner
  var COIN_HIT_Z = 0.7;         // half depth of the coin pickup zone
  var SPAWN_AHEAD = 110;        // generate blocks this far ahead (distance units)
  var DESPAWN_Z = 10;           // remove items once they pass behind the camera
  var START_SPEED = 12;
  var MAX_SPEED = 24;
  var SPEED_PER_SEC = 0.12;     // speed rises slowly: about 100 s to reach max
  var FIRST_BLOCK_D = 24;       // first block arrives a little after the start
  var RESTART_COOLDOWN = 0.6;   // seconds after game over before a tap restarts
  var COIN_SCORE = 10;
  var BEST_KEY = 'gravityFlipRunner.best';

  // ---------- seeded random (?seed=123 gives the same run every time) ----------
  function makeRng(seed) {
    var s = seed >>> 0;
    return function () {
      s += 0x6D2B79F5;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var params = new URLSearchParams(window.location.search);
  var seed = params.has('seed') ? parseInt(params.get('seed'), 10) : (Date.now() & 0x7fffffff);
  var rand = makeRng(isFinite(seed) ? seed : 1);

  // ---------- helpers ----------
  function sideY(side) { return side < 0 ? FLOOR_Y + PLAYER_H / 2 : CEIL_Y - PLAYER_H / 2; }
  function coinY(side) { return side < 0 ? FLOOR_Y + 0.6 : CEIL_Y - 0.6; }
  function blockY(side) { return side < 0 ? FLOOR_Y + OBS_H / 2 : CEIL_Y - OBS_H / 2; }
  function speedNow() { return Math.min(MAX_SPEED, START_SPEED + SPEED_PER_SEC * elapsed); }
  function score() { return coins * COIN_SCORE + Math.floor(scroll / 4); }

  function loadBest() {
    try {
      var v = parseInt(window.localStorage.getItem(BEST_KEY), 10);
      return isFinite(v) && v > 0 ? v : 0;
    } catch (e) {
      return 0;
    }
  }
  function saveBest(v) {
    try { window.localStorage.setItem(BEST_KEY, String(v)); } catch (e) { /* storage blocked: ignore */ }
  }

  // ---------- renderer and scene ----------
  var canvas = document.getElementById('game');
  var renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
  } catch (e) {
    fatalEl.classList.remove('hidden');
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  var BG = 0x0a0e1f;
  var scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  scene.fog = new THREE.Fog(BG, 22, 95);

  var camera = new THREE.PerspectiveCamera(70, 1, 0.1, 200);
  var camZ = 7;

  scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x202040, 0.9));
  var sun = new THREE.DirectionalLight(0xffffff, 0.6);
  sun.position.set(3, 8, 6);
  scene.add(sun);

  // grid textures for floor and ceiling; the offset makes the grid rush past
  function makeGridTexture(lineHex, bgHex) {
    var c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    var g = c.getContext('2d');
    g.fillStyle = bgHex;
    g.fillRect(0, 0, 64, 64);
    g.strokeStyle = lineHex;
    g.lineWidth = 4;
    g.strokeRect(0, 0, 64, 64);
    var t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(TRACK_W, FLOW_LEN);   // one grid cell per unit
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }
  var FLOW_LEN = 260;
  var FLOW_CENTER_Z = 30 - FLOW_LEN / 2;   // plane runs from z = 30 to z = -230

  var floorTex = makeGridTexture('#3b5bdb', '#121a38');
  var ceilTex = makeGridTexture('#8b3dff', '#170f36');
  var floorMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(TRACK_W, FLOW_LEN),
    new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.8 })
  );
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.set(0, FLOOR_Y, FLOW_CENTER_Z);
  scene.add(floorMesh);

  var ceilMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(TRACK_W, FLOW_LEN),
    new THREE.MeshStandardMaterial({ map: ceilTex, roughness: 0.8 })
  );
  ceilMesh.rotation.x = Math.PI / 2;
  ceilMesh.position.set(0, CEIL_Y, FLOW_CENTER_Z);
  scene.add(ceilMesh);

  // neon rails along both edges of the lane
  var railMat = new THREE.MeshBasicMaterial({ color: 0x7dffb2 });
  var railGeo = new THREE.BoxGeometry(0.08, 0.08, FLOW_LEN);
  [-TRACK_W / 2, TRACK_W / 2].forEach(function (x) {
    var r1 = new THREE.Mesh(railGeo, railMat);
    r1.position.set(x, FLOOR_Y + 0.04, FLOW_CENTER_Z);
    scene.add(r1);
    var r2 = new THREE.Mesh(railGeo, railMat);
    r2.position.set(x, CEIL_Y - 0.04, FLOW_CENTER_Z);
    scene.add(r2);
  });

  // streaks that rush toward the camera, for a sense of speed
  var STREAKS = 90;
  var streakPos = new Float32Array(STREAKS * 3);
  function resetStreak(i, anywhere) {
    streakPos[i * 3] = (rand() * 2 - 1) * (TRACK_W / 2 - 0.1);
    streakPos[i * 3 + 1] = 0.1 + rand() * (CEIL_Y - 0.2);
    streakPos[i * 3 + 2] = anywhere ? -100 + rand() * 110 : -100;
  }
  for (var si = 0; si < STREAKS; si++) resetStreak(si, true);
  var streakGeo = new THREE.BufferGeometry();
  streakGeo.setAttribute('position', new THREE.BufferAttribute(streakPos, 3));
  var streaks = new THREE.Points(
    streakGeo,
    new THREE.PointsMaterial({ color: 0xcfe0ff, size: 0.07, transparent: true, opacity: 0.55, depthWrite: false })
  );
  scene.add(streaks);

  // ---------- runner ----------
  var player = new THREE.Mesh(
    new THREE.BoxGeometry(PLAYER_W, PLAYER_H, PLAYER_D),
    new THREE.MeshStandardMaterial({ color: 0x5cff9d, emissive: 0x18733f, roughness: 0.4 })
  );
  player.add(new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(PLAYER_W, PLAYER_H, PLAYER_D)),
    new THREE.LineBasicMaterial({ color: 0xffffff })
  ));
  scene.add(player);

  // ---------- blocks and coins ----------
  var blockGeo = new THREE.BoxGeometry(TRACK_W, OBS_H, OBS_D);
  var blockMats = {};
  blockMats[FLOOR] = new THREE.MeshStandardMaterial({ color: 0xff7a3d, emissive: 0x7a2a08, roughness: 0.5 });
  blockMats[CEIL] = new THREE.MeshStandardMaterial({ color: 0xff3d9a, emissive: 0x7a1040, roughness: 0.5 });
  var coinGeo = new THREE.TorusGeometry(COIN_R, 0.08, 10, 20);
  var coinMat = new THREE.MeshStandardMaterial({ color: 0xffd84a, emissive: 0x7a5a00, metalness: 0.3, roughness: 0.3 });

  var blocks = [];   // { d, side, mesh }
  var coinItems = []; // { d, side, mesh, taken }

  function addBlock(d, side) {
    var mesh = new THREE.Mesh(blockGeo, blockMats[side]);
    mesh.position.set(0, blockY(side), 0);
    scene.add(mesh);
    blocks.push({ d: d, side: side, mesh: mesh });
  }

  function addCoin(d, side) {
    var mesh = new THREE.Mesh(coinGeo, coinMat);
    mesh.position.set(0, coinY(side), 0);
    scene.add(mesh);
    coinItems.push({ d: d, side: side, mesh: mesh, taken: false });
  }

  // ---------- game state ----------
  var state = 'ready';     // 'ready' | 'playing' | 'over'
  var side = FLOOR;        // which side the runner is on
  var scroll = 0;          // distance travelled
  var elapsed = 0;         // seconds of running
  var coins = 0;
  var cursorD = FIRST_BLOCK_D;   // arrival distance of the last generated block
  var lastSide = CEIL;
  var best = loadBest();
  var overTimer = 0;
  var shake = 0;
  var flash = 0;
  var rotTarget = 0;
  var rotVis = 0;
  var yVis = sideY(FLOOR);
  var lastScore = -1, lastCoins = -1, lastBest = -1;

  var hudScore = document.getElementById('score');
  var hudCoins = document.getElementById('coins');
  var hudBest = document.getElementById('best');
  var titleEl = document.getElementById('title');
  var overEl = document.getElementById('over');
  var flashEl = document.getElementById('flash');

  function spawnAhead() {
    while (cursorD < scroll + SPAWN_AHEAD) {
      var gap = Math.max(6.5, speedNow() * 0.45 + rand() * 3);
      var newD = cursorD + gap;
      var newSide = rand() < 0.35 ? lastSide : -lastSide;
      // coins sit on the side opposite the next block, in the open stretch
      // before it, so the runner has to flip early to collect them
      if (rand() < 0.75) {
        for (var x = cursorD + 1.6; x <= newD - 1.6; x += 1.3) {
          if (rand() < 0.9) addCoin(x, -newSide);
        }
      }
      addBlock(newD, newSide);
      cursorD = newD;
      lastSide = newSide;
    }
  }

  function clearWorld() {
    blocks.forEach(function (b) { scene.remove(b.mesh); });
    coinItems.forEach(function (c) { scene.remove(c.mesh); });
    blocks = [];
    coinItems = [];
  }

  function resetRun() {
    clearWorld();
    side = FLOOR;
    scroll = 0;
    elapsed = 0;
    coins = 0;
    cursorD = FIRST_BLOCK_D;
    lastSide = CEIL;
    rotTarget = 0;
    rotVis = 0;
    yVis = sideY(FLOOR);
    shake = 0;
    flash = 0;
    spawnAhead();
  }

  function startRun() {
    resetRun();
    state = 'playing';
    titleEl.classList.add('hidden');
    overEl.classList.add('hidden');
  }

  function flip() {
    if (state !== 'playing') return;
    side = -side;
    rotTarget += Math.PI;
    shake = Math.max(shake, 0.08);
  }

  function gameOver() {
    state = 'over';
    overTimer = 0;
    shake = 0.5;
    flash = 0.6;
    var s = score();
    if (s > best) {
      best = s;
      saveBest(best);
    }
    document.getElementById('final-score').textContent = String(s);
    document.getElementById('final-coins').textContent = String(coins);
    document.getElementById('final-best').textContent = String(best);
    overEl.classList.remove('hidden');
  }

  function onTap() {
    if (state === 'ready') startRun();
    else if (state === 'playing') flip();
    else if (state === 'over' && overTimer >= RESTART_COOLDOWN) startRun();
  }

  // ---------- input ----------
  window.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    onTap();
  }, { passive: false });

  window.addEventListener('keydown', function (e) {
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'ArrowDown') {
      e.preventDefault();
      if (!e.repeat) onTap();
    }
  });

  window.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // ---------- resize ----------
  function resize() {
    var w = window.innerWidth;
    var h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // on narrow screens pull the camera back so more of the lane fits
    camZ = 7 * Math.min(1.5, Math.max(1, 0.9 / camera.aspect));
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  // ---------- main loop ----------
  function update(dt) {
    var dz = 0;

    if (state === 'playing') {
      elapsed += dt;
      dz = speedNow() * dt;
      scroll += dz;
      spawnAhead();

      // blocks: the runner is hit if it is on the same side and the block
      // sweeps through the hit zone this frame
      var hit = false;
      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i];
        var z = scroll - b.d;
        var prevZ = z - dz;
        if (b.side === side && prevZ < HIT_Z && z > -HIT_Z) { hit = true; break; }
      }
      if (hit) {
        gameOver();
      } else {
        for (var j = 0; j < coinItems.length; j++) {
          var c = coinItems[j];
          if (c.taken) continue;
          var cz = scroll - c.d;
          var cPrev = cz - dz;
          if (c.side === side && cPrev < COIN_HIT_Z && cz > -COIN_HIT_Z) {
            c.taken = true;
            coins += 1;
            scene.remove(c.mesh);
          }
        }
      }
    } else if (state === 'over') {
      overTimer += dt;
    }

    // move everything to match the scroll distance
    for (var k = 0; k < blocks.length; k++) {
      blocks[k].mesh.position.z = scroll - blocks[k].d;
    }
    for (var m = 0; m < coinItems.length; m++) {
      var ci = coinItems[m];
      if (ci.taken) continue;
      ci.mesh.position.z = scroll - ci.d;
      ci.mesh.rotation.y += dt * 4;
    }

    // drop items that are behind the camera
    if (state === 'playing') {
      blocks = blocks.filter(function (b) {
        if (scroll - b.d > DESPAWN_Z) { scene.remove(b.mesh); return false; }
        return true;
      });
      coinItems = coinItems.filter(function (c) {
        if (c.taken) return false;
        if (scroll - c.d > DESPAWN_Z) { scene.remove(c.mesh); return false; }
        return true;
      });
    }

    // grid: the pattern moves with the scroll (floor and ceiling run opposite ways in texture space)
    floorTex.offset.y = scroll % 1;
    ceilTex.offset.y = -scroll % 1;

    // streaks
    var streakSpeed = state === 'playing' ? speedNow() * 1.3 : 2;
    for (var s = 0; s < STREAKS; s++) {
      streakPos[s * 3 + 2] += streakSpeed * dt;
      if (streakPos[s * 3 + 2] > DESPAWN_Z) resetStreak(s, false);
    }
    streakGeo.attributes.position.needsUpdate = true;

    // runner visuals: glide to the chosen side and spin when flipping
    var targetY = sideY(side);
    yVis += (targetY - yVis) * (1 - Math.exp(-dt * 22));
    rotVis += (rotTarget - rotVis) * (1 - Math.exp(-dt * 18));
    player.position.y = yVis;
    player.rotation.x = rotVis;

    // flash and shake
    flash = Math.max(0, flash - dt * 1.5);
    shake = Math.max(0, shake - dt * 1.2);
    flashEl.style.opacity = String(flash * 0.55);
  }

  function updateHud() {
    var s = score();
    var shownBest = Math.max(best, s);
    if (s !== lastScore) { hudScore.textContent = 'Score ' + s; lastScore = s; }
    if (coins !== lastCoins) { hudCoins.textContent = 'Coins ' + coins; lastCoins = coins; }
    if (shownBest !== lastBest) { hudBest.textContent = 'Best ' + shownBest; lastBest = shownBest; }
  }

  function render() {
    var sx = shake > 0 ? (rand() - 0.5) * shake * 0.6 : 0;
    var sy = shake > 0 ? (rand() - 0.5) * shake * 0.6 : 0;
    camera.position.set(sx, 1.6 + sy, camZ);
    camera.lookAt(0, 1.6, -10);
    renderer.render(scene, camera);
  }

  var last = performance.now();
  function frame(now) {
    var dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    update(dt);
    updateHud();
    render();
    requestAnimationFrame(frame);
  }

  // read-only view of the game, used by the automated checks
  window.gravityFlipRunner = {
    getState: function () {
      return {
        state: state,
        side: side,
        scroll: scroll,
        elapsed: elapsed,
        overTimer: overTimer,
        coins: coins,
        score: score(),
        best: best,
        speed: speedNow(),
        playerY: yVis,
        blocks: blocks.map(function (b) { return { side: b.side, z: scroll - b.d }; }),
        coinList: coinItems.map(function (c) { return { side: c.side, z: scroll - c.d, taken: c.taken }; })
      };
    }
  };

  resetRun();   // show a first set of blocks and coins behind the title panel
  requestAnimationFrame(function (t) {
    last = t;
    requestAnimationFrame(frame);
  });
})();
