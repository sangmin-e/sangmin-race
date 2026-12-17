/* ============================================================
   TILT RACER 3D
   - Three.js 3D 렌더링 (1인 / 2인 화면 분할)
   - 모드: 노멀 · 타임어택 · 2인 대결 · 경기장 레이스
   - Web Serial API (115200 baud) 마이크로비트 컨트롤러 2개
   - 통신 규격
       마이크로비트 → 웹 : "D,x,y,z,a,b\n" (50ms 간격)
       웹 → 마이크로비트 : "V\n" 체크 / "X\n" 충돌 X / "G\n" 게임 중 / "1\n","2\n" 플레이어 번호
   ============================================================ */
(function () {
  'use strict';

  // ---------------------------------------------------------------
  // 유틸리티
  // ---------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[(Math.random() * arr.length) | 0];
  const nowMs = () => performance.now();
  const fmtNum = (n) => Math.floor(n).toLocaleString('ko-KR');
  const fmtTime = (sec) => {
    sec = Math.max(0, Math.ceil(sec));
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  };
  const fmtLap = (sec) => (sec ? Math.floor(sec / 60) + ':' + (sec % 60).toFixed(2).padStart(5, '0') : '—');

  const store = {
    get(key, def) {
      try {
        const v = localStorage.getItem('tiltracer.' + key);
        return v === null ? def : JSON.parse(v);
      } catch (e) { return def; }
    },
    set(key, val) {
      try { localStorage.setItem('tiltracer.' + key, JSON.stringify(val)); } catch (e) { /* 저장 불가 무시 */ }
    }
  };

  // ---------------------------------------------------------------
  // 상수
  // ---------------------------------------------------------------
  const LANES = 4;
  const LANE_W = 3.6;
  const ROAD_W = LANES * LANE_W;          // 14.4 m
  const ROAD_HALF = ROAD_W / 2;
  const SHOULDER = 1.0;
  const MIN_SPEED = 8;                     // 고속도로 최저 속도 (m/s)
  const LANE_SPEED = [4, 6, 8, 10];        // 일반 차량 속도 (m/s)
  const VS_DIST = 4000;                    // 2인 도착 대결 거리 (m)
  const MISSILE_INF = 201;                 // 미사일 슬라이더 맨 끝 = 무한대
  const RAM_POINTS = 200;                  // 2인 점수 대결: 상대를 뒤에서 들이받으면 얻는 점수
  const SLOW_TIME = 3;                     // 미사일에 맞으면 감속되는 시간 (초)
  const SPAWN_AHEAD = 230;                 // 앞쪽 몇 m에 차량을 만들지
  const RACE_TIME = 120;                   // 경기장 레이스 (시간제) 2분
  const RACE_LAPS = 8;                     // 경기장 레이스 (완주제) 바퀴 수
  const RACE_LAP_TIME = 180;               // 완주제 제한 시간 3분
  const TRACK_SCALE = 0.66;                // 서킷 크기 (1등이 8바퀴를 약 2분 20초에 돎)
  const RACE_CARS = 8;
  const RACE_VMAX = 64;                    // 경기장 최고 속도 (m/s ≈ 230 km/h)
  const TRACK_HW = 9;                      // 서킷 노면 반폭 (폭 18 m)
  const KERB_W = 1.4;
  const WALL_OFF = TRACK_HW + 1.7;
  const PLAYER_COLORS = [0xe0102e, 0x1e6bff];
  const PLAYER_CSS = ['#ff3d5a', '#3d8bff'];
  const AI_DEFS = [
    ['번개', 0xffc21a], ['질주', 0x18c79a], ['폭풍', 0x8e44ff], ['유성', 0xff7a1a],
    ['터보', 0xf2f2f7], ['혜성', 0xff5fc8], ['블레이즈', 0x2a2c33]
  ];

  const MODES = {
    normal:     { name: '노멀', icon: '🏁', track: 'highway' },
    timeattack: { name: '타임어택', icon: '⏱️', track: 'highway' },
    versus:     { name: '2인 대결', icon: '⚔️', track: 'highway' },
    race:       { name: '경기장 레이스', icon: '🏟️', track: 'circuit' }
  };
  const MODE_ORDER = ['normal', 'timeattack', 'versus', 'race'];

  // 난이도
  //   ai: 컴퓨터 차 최고 속도 배율, corner: 커브를 얼마나 과감하게 도는지
  //   catchFrom/catchMax/catchRange: 플레이어보다 catchFrom m 넘게 뒤처진 차는 최대 catchMax만큼 빨라짐
  //   (고급일수록 바로 뒤에서부터 강하게 따라붙어서, 속도를 줄이면 뒷차가 금방 쫓아옴)
  //   aheadFrom/aheadSlow: 플레이어보다 앞선 차가 기다려 주는 정도
  //   road/level/gap: 고속도로 모드의 기본 속도, 레벨 오르는 간격, 장애물 간격 배율
  const DIFFS = {
    easy:   { name: '초급', ai: 0.9,  corner: 0.8,  catchFrom: 200, catchMax: 0.03, catchRange: 600, aheadFrom: 60,  aheadSlow: 0.88, road: 0.9,  level: 1.3, gap: 1.2 },
    normal: { name: '중급', ai: 1.0,  corner: 0.9,  catchFrom: 120, catchMax: 0.06, catchRange: 400, aheadFrom: 120, aheadSlow: 0.94, road: 1.0,  level: 1.0, gap: 1.0 },
    hard:   { name: '고급', ai: 1.03, corner: 0.95, catchFrom: 25,  catchMax: 0.16, catchRange: 300, aheadFrom: 220, aheadSlow: 0.97, road: 1.06, level: 0.8, gap: 0.85 }
  };
  const DIFF_ORDER = ['easy', 'normal', 'hard'];
  const diff = () => DIFFS[settings.diff] || DIFFS.normal;
  // 미사일 개수 (0 ~ 무한대)
  const missileMax = () => (settings.missiles >= MISSILE_INF ? Infinity : settings.missiles);
  const mstr = (n) => (n === Infinity ? '∞' : String(n));

  const cruiseSpeed = (lv) => (22 + lv * 3) * diff().road;
  const maxSpeed = (lv) => cruiseSpeed(lv) * 1.45;
  const laneX = (i) => -ROAD_HALF + LANE_W * (i + 0.5);

  // ---------------------------------------------------------------
  // 설정 (localStorage)
  // ---------------------------------------------------------------
  const savedMode = store.get('mode', 'normal');
  const settings = {
    mode: MODE_ORDER.indexOf(savedMode) >= 0 ? savedMode : 'normal',
    timeMin: clamp(Number(store.get('timeMin', 2)) || 2, 1, 5),
    raceP: store.get('raceP', 1) === 2 ? 2 : 1,
    raceType: store.get('raceType', 'time') === 'laps' ? 'laps' : 'time',
    vsType: store.get('vsType', 'score') === 'finish' ? 'finish' : 'score',
    // 'missileCount' (0~200, 201=∞). 예전 'missiles' 값은 21이 ∞였으므로 옮겨 줌
    missiles: clamp(Math.round(Number(store.get('missileCount', (() => { const o = Number(store.get('missiles', 10)); return o >= 21 ? 201 : o; })()))), 0, MISSILE_INF) || 0,
    diff: ['easy', 'normal', 'hard'].indexOf(store.get('diff', 'normal')) >= 0 ? store.get('diff', 'normal') : 'normal',
    musicVol: clamp(Number(store.get('musicVol', 60)), 0, 100),
    sfxVol: clamp(Number(store.get('sfxVol', 80)), 0, 100),
    music: store.get('music', 'synth'),
    engineStyle: store.get('engineStyle', 'arcade'),
    engineVol: clamp(Number(store.get('engineVol', store.get('sfxVol', 80))), 0, 100)   // 처음엔 효과음 볼륨과 같게
  };
  if (!Number.isFinite(settings.musicVol)) settings.musicVol = 60;
  if (!Number.isFinite(settings.sfxVol)) settings.sfxVol = 80;
  if (!Number.isFinite(settings.engineVol)) settings.engineVol = 80;

  // ---------------------------------------------------------------
  // 배경음악 곡 목록 (모두 Web Audio로 직접 합성, 4마디 반복)
  //   play(S, st, bar, t, sd): st = 마디 안의 16분음표 위치(0~15), bar = 마디(0~3)
  // ---------------------------------------------------------------
  const nf = (r, semi) => r * Math.pow(2, semi / 12);
  const MUSIC_TRACKS = {
    synth: {
      name: '네온 드라이브', bpm: 116,
      play(S, st, bar, t, sd) {
        const r = [110, 87.31, 130.81, 98][bar];
        const ch = [[0, 3, 7, 12], [0, 4, 7, 12], [0, 4, 7, 12], [0, 4, 7, 11]][bar];
        const M = S.musicBus;
        if (st % 4 === 0) S.tone(95, 0.3, 'sine', 0.3, t, 45, M);
        if (st === 4 || st === 12) S.noise(0.14, 0.09, 1200, 'bandpass', t, M);
        if (st % 4 === 2) S.noise(0.04, 0.035, 6500, 'highpass', t, M);
        if (st % 2 === 0) S.soft(st % 4 === 0 ? r : r * 2, 0.26, 'triangle', 0.3, t, 0.015, S.bassF);
        const semi = ch[st % 4] + (st >= 8 ? 12 : 0);
        if (st % 2 === 0) S.soft(nf(r * 4, semi), 0.3, 'sine', 0.06, t, 0.02, S.leadF);
        if (st === 0) ch.slice(0, 3).forEach((n) => S.soft(nf(r * 2, n), 16 * sd, 'triangle', 0.035, t, 0.5, S.padF));
      }
    },
    chill: {
      name: '선셋 칠', bpm: 84,
      play(S, st, bar, t, sd) {
        const r = [73.42, 98, 65.41, 110][bar];
        const ch = [[0, 3, 7, 10], [0, 4, 7, 10], [0, 4, 7, 11], [0, 3, 7, 10]][bar];
        const M = S.musicBus;
        if (st === 0 || st === 10) S.tone(80, 0.35, 'sine', 0.26, t, 40, M);
        if (st === 4 || st === 12) S.noise(0.2, 0.045, 900, 'bandpass', t, M);
        if (st % 2 === 0) S.noise(0.03, 0.014, 7000, 'highpass', t, M);
        if (st === 0 || st === 6 || st === 10) S.soft(st === 6 ? r * 2 : r, 0.5, 'sine', 0.34, t, 0.02, S.bassF);
        if (st === 0 || st === 7) ch.forEach((n) => S.soft(nf(r * 4, n), 0.9, 'sine', 0.03, t, 0.02, S.leadF));
        if (st === 0) ch.slice(0, 3).forEach((n) => S.soft(nf(r * 2, n), 16 * sd, 'triangle', 0.03, t, 0.8, S.padF));
      }
    },
    rock: {
      name: '하이 스피드', bpm: 148,
      play(S, st, bar, t) {
        const r = [82.41, 65.41, 73.42, 61.74][bar];
        const M = S.musicBus;
        if (st % 4 === 0 || st === 10) S.tone(110, 0.22, 'sine', 0.36, t, 40, M);
        if (st === 4 || st === 12) { S.noise(0.16, 0.14, 1800, 'bandpass', t, M); S.tone(190, 0.1, 'triangle', 0.07, t, 140, M); }
        if (st % 2 === 0) S.noise(0.03, 0.035, 8000, 'highpass', t, M);
        if (st % 2 === 0) S.tone(r, 0.14, 'sawtooth', 0.15, t, null, S.bassF);
        const riff = { 0: 12, 3: 12, 6: 19, 8: 17, 11: 15, 14: 14 };
        if (riff[st] !== undefined) S.tone(nf(r * 2, riff[st]), 0.16, 'square', 0.035, t, null, S.leadF);
      }
    },
    retro: {
      name: '8비트 아케이드', bpm: 132,
      play(S, st, bar, t) {
        const r = [130.81, 110, 87.31, 98][bar];
        const mel = [[0, 4, 7, 12, 7, 4, 7, 4], [-3, 0, 4, 9, 4, 0, 4, 0], [-7, -3, 0, 5, 0, -3, 0, 5], [-5, -1, 2, 7, 11, 7, 2, -1]][bar];
        const M = S.musicBus;
        if (st % 8 === 0) S.noise(0.08, 0.1, 400, 'lowpass', t, M);
        if (st % 4 === 2) S.noise(0.03, 0.03, 7000, 'highpass', t, M);
        if (st % 2 === 0) S.tone(st % 4 === 0 ? r / 2 : r, 0.13, 'triangle', 0.22, t, null, S.bassF);
        if (st % 2 === 0) S.tone(nf(523.25, mel[st / 2]), 0.12, 'square', 0.03, t, null, S.leadF);
      }
    },
    off: { name: '음악 끄기', bpm: 120, play: null }
  };
  const MUSIC_ORDER = ['synth', 'chill', 'rock', 'retro', 'off'];

  // 엔진 소리 스타일
  //   base/span: 회전수에 따른 음 높이(Hz), growl: 그르릉 소리 크기 [평소, 가속], open: 필터가 열리는 정도
  const ENGINE_STYLES = {
    arcade: { name: '아케이드', base: 55, span: 95, gearStep: 4, mainType: 'sawtooth', growlType: 'square', growl: [0.16, 0.26], open: [2.2, 3.2], gears: true, vol: 1, noise: 1 },
    sport:  { name: '스포츠카', base: 85, span: 165, gearStep: 6, mainType: 'sawtooth', growlType: 'square', growl: [0.05, 0.09], open: [2.4, 3.8], gears: true, vol: 0.85, noise: 1.2 },
    muscle: { name: '머슬카', base: 36, span: 58, gearStep: 3, mainType: 'sawtooth', growlType: 'square', growl: [0.34, 0.44], open: [2.6, 3.0], gears: true, vol: 1.15, noise: 1.6 },
    ev:     { name: '전기차', base: 140, span: 520, gearStep: 0, mainType: 'sine', growlType: 'triangle', growl: [0.22, 0.28], open: [6, 8], gears: false, vol: 0.9, noise: 0.3 }
  };
  const ENGINE_ORDER = ['arcade', 'sport', 'muscle', 'ev'];

  // ---------------------------------------------------------------
  // 사운드 (Web Audio로 직접 합성)
  // ---------------------------------------------------------------
  const Sound = {
    ctx: null, master: null, musicBus: null, sfxBus: null, bassF: null, leadF: null, padF: null,
    noiseBuf: null, engine: null, timer: null, step: 0, nextTime: 0, duck: false, lastBump: 0,

    init() {
      try {
        if (!this.ctx) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return;
          const c = this.ctx = new AC();
          const comp = c.createDynamicsCompressor();
          comp.connect(c.destination);
          this.master = c.createGain(); this.master.gain.value = 0.9; this.master.connect(comp);
          this.musicBus = c.createGain(); this.musicBus.connect(this.master);
          this.sfxBus = c.createGain(); this.sfxBus.connect(this.master);
          this.engineBus = c.createGain(); this.engineBus.connect(this.master);
          // 음악: 공명 없는 부드러운 필터 + 은은한 메아리(딜레이)
          this.bassF = c.createBiquadFilter(); this.bassF.type = 'lowpass'; this.bassF.frequency.value = 360; this.bassF.Q.value = 0.7;
          this.bassF.connect(this.musicBus);
          this.leadF = c.createBiquadFilter(); this.leadF.type = 'lowpass'; this.leadF.frequency.value = 1400; this.leadF.Q.value = 0.5;
          this.leadF.connect(this.musicBus);
          const echo = c.createDelay(1); echo.delayTime.value = 0.39;
          const fb = c.createGain(); fb.gain.value = 0.28;
          const wet = c.createGain(); wet.gain.value = 0.35;
          const echoF = c.createBiquadFilter(); echoF.type = 'lowpass'; echoF.frequency.value = 1100;
          this.leadF.connect(echo); echo.connect(echoF); echoF.connect(fb); fb.connect(echo); echoF.connect(wet); wet.connect(this.musicBus);
          this.padF = c.createBiquadFilter(); this.padF.type = 'lowpass'; this.padF.frequency.value = 900; this.padF.Q.value = 0.5;
          this.padF.connect(this.musicBus); this.padF.connect(echo);
          const len = c.sampleRate * 2;
          this.noiseBuf = c.createBuffer(1, len, c.sampleRate);
          const d = this.noiseBuf.getChannelData(0);
          for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
          this.applyVolumes();
          this.startEngine();
          this.startMusic();
        }
        if (this.ctx.state === 'suspended') this.ctx.resume();
      } catch (e) { console.warn('오디오 초기화 실패', e); }
    },

    // 볼륨: 슬라이더 0~100 → 사람 귀에 자연스럽도록 제곱 곡선
    applyVolumes() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      const m = settings.musicVol / 100, s = settings.sfxVol / 100, en = settings.engineVol / 100;
      this.musicBus.gain.setTargetAtTime(m * m * 0.75 * (this.duck ? 0.3 : 1), t, 0.08);
      this.sfxBus.gain.setTargetAtTime(s * s * 1.2, t, 0.05);
      this.engineBus.gain.setTargetAtTime(en * en * 1.2, t, 0.05);
    },

    tone(f, dur, type, vol, t0, f2, dest) {
      const c = this.ctx; if (!c) return;
      const t = t0 || c.currentTime;
      const o = c.createOscillator(), g = c.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(f, t);
      if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(dest || this.sfxBus);
      o.start(t); o.stop(t + dur + 0.05);
    },

    noise(dur, vol, freq, ftype, t0, dest) {
      const c = this.ctx; if (!c) return;
      const t = t0 || c.currentTime;
      const s = c.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true;
      const f = c.createBiquadFilter(); f.type = ftype || 'lowpass'; f.frequency.value = freq;
      const g = c.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(f); f.connect(g); g.connect(dest || this.sfxBus);
      s.start(t, Math.random()); s.stop(t + dur + 0.05);
    },

    click() { this.tone(1400, 0.05, 'square', 0.05); },
    launch() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      this.noise(0.4, 0.22, 2200, 'bandpass', t);
      this.tone(260, 0.35, 'sawtooth', 0.06, t, 1100);
    },
    boom() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      this.noise(0.6, 0.7, 700, 'lowpass', t);
      this.tone(120, 0.45, 'sine', 0.35, t, 38);
    },
    empty() { this.tone(220, 0.12, 'square', 0.06); },
    // 불꽃놀이: 휘이익 올라가서 펑, 지지직
    fireworks(times) {
      if (!this.ctx) return;
      const t0 = this.ctx.currentTime;
      times.forEach((bt) => {
        const t = t0 + bt;
        this.tone(rand(700, 900), 0.45, 'sine', 0.025, t - 0.5, rand(1500, 1900));
        this.noise(0.7, 0.55, 420, 'lowpass', t);
        this.tone(90, 0.5, 'sine', 0.25, t, 40);
        this.noise(0.9, 0.09, 6500, 'highpass', t + 0.12);
      });
    },
    beep(high) { this.tone(high ? 988 : 494, high ? 0.5 : 0.22, 'square', 0.16); },
    tick() { this.tone(1200, 0.08, 'square', 0.1); },
    pass() { this.tone(700, 0.09, 'triangle', 0.12, 0, 1050); },
    near() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      this.tone(880, 0.1, 'square', 0.1, t, 1320);
      this.tone(1320, 0.14, 'square', 0.1, t + 0.08, 1980);
      this.noise(0.25, 0.25, 3000, 'bandpass', t);
    },
    crash(light) {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      this.noise(light ? 0.7 : 1.3, light ? 0.7 : 1.0, 900, 'lowpass', t);
      this.noise(0.5, 0.6, 5000, 'highpass', t);
      this.tone(140, 0.7, 'sawtooth', 0.45, t, 35);
      if (!light) this.tone(90, 0.9, 'square', 0.3, t + 0.05, 30);
    },
    bump() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      if (t - this.lastBump < 0.12) return;
      this.lastBump = t;
      this.tone(110, 0.16, 'square', 0.22, t, 55);
      this.noise(0.14, 0.35, 900, 'lowpass', t);
    },
    scrape() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      if (t - this.lastBump < 0.09) return;
      this.lastBump = t;
      this.noise(0.12, 0.18, 2600, 'bandpass', t);
    },
    levelUp() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.18, 'square', 0.1, t + i * 0.07));
    },
    fanfare() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => this.tone(f, i === 6 ? 0.6 : 0.16, 'square', 0.11, t + i * 0.11));
    },

    // 엔진음 (아케이드 레이서 스타일): 또렷하고 경쾌한 '부릉~부아앙'
    //  - 톱니파 1개(주음) + 한 옥타브 아래 사각파(그르릉 하는 힘)
    //  - 서로 어긋난 음을 겹치지 않아 웅웅거리는 울림(공포 영화 느낌)이 없음
    //  - 회전수에 따라 열리는 저역 필터(공명 거의 없음) → 가속할 때 시원하게 열림
    //  - 6단 기어 변속으로 음이 올라갔다가 뚝 떨어짐
    startEngine() {
      const c = this.ctx;
      const osc = (type, f) => { const o = c.createOscillator(); o.type = type; o.frequency.value = f; o.start(); return o; };
      const gain = (v) => { const g = c.createGain(); g.gain.value = v; return g; };

      const main = osc('sawtooth', 70);
      const growl = osc('square', 35);
      const mix = gain(1);
      main.connect(gain(0.5)).connect(mix);
      const growlG = gain(0.22);
      growl.connect(growlG).connect(mix);

      // 살짝만 포화시켜 소리를 단단하게
      const shaper = c.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; curve[i] = Math.tanh(x * 1.4) / Math.tanh(1.4); }
      shaper.curve = curve; shaper.oversample = '2x';
      mix.connect(shaper);

      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.9; lp.frequency.value = 400;
      const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.Q.value = 0.5; hp.frequency.value = 45;   // 바닥 웅웅거림 제거
      shaper.connect(lp).connect(hp);

      // 배기 바람 소리 (아주 약하게)
      const ns = c.createBufferSource(); ns.buffer = this.noiseBuf; ns.loop = true;
      const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 900; nf.Q.value = 0.8;
      const ng = gain(0);
      ns.connect(nf).connect(ng); ns.start();

      const out = gain(0);
      hp.connect(out); ng.connect(out); out.connect(this.engineBus);
      this.engine = { main, growl, growlG, lp, nf, ng, out, last: 0, rpm: 0.3 };
    },
    // 미리 듣기: 엔진 (출발 → 기어 올리며 가속 → 엑셀 떼고 감속)
    previewEngine() {
      this.init();
      if (!this.ctx) return;
      this.preview = { t0: this.ctx.currentTime, dur: 4.2 };
    },
    previewSpeed() {
      const p = this.preview;
      if (!p || !this.ctx) return null;
      const t = this.ctx.currentTime - p.t0;
      if (t > p.dur) { this.preview = null; return null; }
      if (t < 0.5) return { v: 0, accel: false };                       // 공회전
      if (t < 3.0) return { v: Math.min(62, (t - 0.5) * 26), accel: true }; // 가속
      return { v: Math.max(0, 62 - (t - 3.0) * 30), accel: false };      // 감속
    },
    // 미리 듣기: 효과음 몇 가지
    previewSfx() {
      this.init();
      if (!this.ctx) return;
      const seq = [() => this.pass(), () => this.near(), () => this.bump(), () => this.levelUp()];
      seq.forEach((f, i) => setTimeout(f, i * 550));
    },
    // 미리 듣기: 배경음악 (일시정지 중이면 잠깐 원래 크기로)
    previewMusic() {
      this.init();
      if (!this.ctx) return;
      if (this.duck) {
        this.duck = false; this.applyVolumes();
        clearTimeout(this.previewDuckT);
        this.previewDuckT = setTimeout(() => { if (game.state === 'paused') { this.duck = true; this.applyVolumes(); } }, 4000);
      }
    },
    updateEngine(speed, on, accel, boost) {
      boost = boost || 1;   // 경기장 레이스는 조금 크게
      const e = this.engine; if (!e) return;
      const t = this.ctx.currentTime;
      if (t - e.last < 0.04) return;
      e.last = t;
      // 6단 기어
      const S = ENGINE_STYLES[settings.engineStyle] || ENGINE_STYLES.arcade;
      if (e.main.type !== S.mainType) e.main.type = S.mainType;
      if (e.growl.type !== S.growlType) e.growl.type = S.growlType;
      const v = Math.max(0, speed);
      let gear = 0, rpm;
      if (S.gears) {
        // 6단 기어: 음이 올라갔다가 변속할 때 뚝 떨어짐
        const GEAR = 14;
        gear = Math.min(5, Math.floor(v / GEAR));
        rpm = gear === 5 ? 0.35 + Math.min(1, (v - 5 * GEAR) / 25) * 0.6 : 0.35 + ((v % GEAR) / GEAR) * 0.6;
        if (v < 1) rpm = 0.2;                      // 공회전
      } else {
        rpm = Math.min(1, v / 70);                 // 전기차: 변속 없이 쭉 올라감
      }
      rpm += accel ? 0.05 : 0;
      e.rpm += (rpm - e.rpm) * 0.55;
      const fund = S.base + e.rpm * S.span + gear * S.gearStep;
      const tc = 0.06;
      e.main.frequency.setTargetAtTime(fund, t, tc);
      e.growl.frequency.setTargetAtTime(fund * 0.5, t, tc);
      // 가속 중이면 필터가 활짝 열리고 그르릉 소리가 커짐
      const open = accel ? 1 : 0.55;
      e.lp.frequency.setTargetAtTime(Math.min(9000, fund * (S.open[0] + S.open[1] * open) + 120), t, 0.08);
      e.growlG.gain.setTargetAtTime(S.growl[accel ? 1 : 0], t, 0.1);
      e.nf.frequency.setTargetAtTime(600 + e.rpm * 900, t, 0.1);
      e.ng.gain.setTargetAtTime(on ? (0.02 + e.rpm * (accel ? 0.05 : 0.025)) * boost * S.noise : 0, t, 0.12);
      e.out.gain.setTargetAtTime(on ? (accel ? 0.075 : 0.055) * boost * S.vol : 0, t, 0.12);
    },

    startMusic() {
      if (this.timer || !this.ctx) return;
      this.step = 0;
      this.nextTime = this.ctx.currentTime + 0.15;
      this.timer = setInterval(() => this.tickMusic(), 25);
    },
    tickMusic() {
      const c = this.ctx;
      if (!c || c.state !== 'running') return;
      const tr = MUSIC_TRACKS[settings.music] || MUSIC_TRACKS.synth;
      const sd = 60 / tr.bpm / 4;
      if (this.nextTime < c.currentTime - 0.2) this.nextTime = c.currentTime + 0.05;
      while (this.nextTime < c.currentTime + 0.15) {
        if (settings.musicVol > 0 && tr.play) tr.play(this, this.step % 16, (this.step / 16) | 0, this.nextTime, sd);
        this.nextTime += sd;
        this.step = (this.step + 1) % 64;
      }
    },
    // 곡 바꾸기: 처음 마디부터 바로 시작
    setMusic(id) {
      settings.music = MUSIC_TRACKS[id] ? id : 'synth';
      store.set('music', settings.music);
      this.step = 0;
      if (this.ctx) this.nextTime = this.ctx.currentTime + 0.08;
    },
    // 부드러운 음: 천천히 올라오고 천천히 사라짐
    soft(f, dur, type, vol, t, atk, dest) {
      const c = this.ctx; if (!c) return;
      const o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.value = f;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + atk);
      g.gain.setTargetAtTime(0, t + Math.max(atk, dur * 0.4), dur * 0.3);
      o.connect(g); g.connect(dest || this.musicBus);
      o.start(t); o.stop(t + dur * 1.6 + atk);
    }
  };

  // ---------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------
  const app = $('app');
  const ui = {
    screenStart: $('screen-start'), screenPause: $('screen-pause'), screenResult: $('screen-result'),
    pauseReason: $('pause-reason'),
    resTitle: $('res-title'), resSub: $('res-sub'), resRecord: $('res-record'), resBody: $('res-body'),
    countdown: $('countdown'), banner: $('banner'), popups: $('popups'), toast: $('toast'), flash: $('flash'),
    vignette: $('speed-vignette'), timer: $('timer'), timerVal: $('timer-val'),
    modeIcon: $('mode-icon'), modeName: $('mode-name'), minimap: $('minimap'),
    modal: $('modal'), modalTitle: $('modal-title'), modalMsg: $('modal-msg'), modalTips: $('modal-tips'),
    soundPop: $('sound-pop'), btnSound: $('btn-sound'),
    volMusic: $('vol-music'), volMusicVal: $('vol-music-val'), volSfx: $('vol-sfx'), volSfxVal: $('vol-sfx-val'),
    volEngine: $('vol-engine'), volEngineVal: $('vol-engine-val'),
    timeRange: $('time-range'), timeVal: $('time-val'), optTime: $('opt-time'), optPlayers: $('opt-players'),
    modeDesc: $('mode-desc')
  };

  let toastTimer = 0;
  function toast(msg, kind, ms) {
    ui.toast.textContent = msg;
    ui.toast.className = 'show ' + (kind || '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.className = ''; }, ms || 3200);
  }
  function showModal(title, msg, tips) {
    ui.modalTitle.textContent = title;
    ui.modalMsg.textContent = msg;
    ui.modalTips.innerHTML = '';
    (tips || []).forEach((t) => {
      const li = document.createElement('li');
      li.textContent = t;
      ui.modalTips.appendChild(li);
    });
    ui.modal.hidden = false;
  }
  function hideModal() { ui.modal.hidden = true; }

  function popup(text, kind, pIndex) {
    const d = document.createElement('div');
    d.className = 'popup' + (kind ? ' ' + kind : '');
    d.textContent = text;
    const base = isSplit() ? (pIndex ? 75 : 25) : 50;
    d.style.left = (base + rand(-4, 4)) + '%';
    ui.popups.appendChild(d);
    setTimeout(() => d.remove(), 950);
  }
  function banner(text) {
    ui.banner.textContent = text;
    ui.banner.classList.remove('on');
    void ui.banner.offsetWidth;
    ui.banner.classList.add('on');
  }
  function flashScreen() {
    ui.flash.classList.remove('on'); void ui.flash.offsetWidth; ui.flash.classList.add('on');
  }

  // 플레이어 HUD 2개 생성
  const SPEED_PATH = 'M 43.43 156.57 A 80 80 0 1 1 156.57 156.57';
  const huds = [0, 1].map((i) => {
    const el = document.createElement('div');
    el.className = 'phud p' + (i + 1);
    el.innerHTML =
      '<div class="score-card hud-card">' +
        '<div class="pl-row"><span class="pl-tag">P' + (i + 1) + '</span><span class="label">점수</span></div>' +
        '<div class="value">0</div><div class="sub"></div><div class="combo"></div>' +
      '</div>' +
      '<div class="speedo hud-card">' +
        '<svg viewBox="0 0 200 200"><path class="track" pathLength="100" d="' + SPEED_PATH + '"/>' +
        '<path class="arc" pathLength="100" d="' + SPEED_PATH + '"/></svg>' +
        '<div class="speed-num"><span class="spd">0</span><small>km/h</small></div>' +
        '<div class="level-row"><span class="lv-label">레벨</span> <b class="lv">1</b><span class="lv-max">/ 10</span></div>' +
        '<div class="diff-bar"><i></i></div>' +
        '<div class="pedals"><span class="acc">▲ 가속</span><span class="brk">■ 브레이크</span></div>' +
      '</div>';
    $('huds').appendChild(el);
    const q = (s) => el.querySelector(s);
    return {
      el, label: q('.label'), value: q('.value'), sub: q('.sub'), combo: q('.combo'),
      speed: q('.spd'), arc: q('.arc'), lvLabel: q('.lv-label'), lv: q('.lv'), lvMax: q('.lv-max'),
      diff: q('.diff-bar i'), acc: q('.acc'), brk: q('.brk'), cache: {}
    };
  });
  function hset(h, key, el, val) {
    if (h.cache[key] !== val) { h.cache[key] = val; el.textContent = val; }
  }
  function hstyle(h, key, el, prop, val) {
    if (h.cache[key] !== val) { h.cache[key] = val; el.style[prop] = val; }
  }

  // ===============================================================
  //  3D 기본 설정
  // ===============================================================
  const canvas = $('game');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  const scene = new THREE.Scene();
  const FOG_COLOR = 0x6a2c6e;
  scene.fog = new THREE.Fog(FOG_COLOR, 70, 340);
  const cameras = [new THREE.PerspectiveCamera(62, 1, 0.1, 2500), new THREE.PerspectiveCamera(62, 1, 0.1, 2500)];

  function canvasTexture(w, h, draw, srgb) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    if (srgb !== false) t.encoding = THREE.sRGBEncoding;
    t.anisotropy = maxAniso;
    return t;
  }
  function radialTexture(inner, outer) {
    return canvasTexture(128, 128, (g, w, h) => {
      const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      gr.addColorStop(0, inner);
      gr.addColorStop(1, outer);
      g.fillStyle = gr;
      g.fillRect(0, 0, w, h);
    });
  }
  function box(w, h, d, mat, x, y, z) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x || 0, y || 0, z || 0);
    return m;
  }

  // ---------- 하늘 (카메라를 따라다님) ----------
  const skyTex = canvasTexture(8, 512, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0.0, '#070720');
    gr.addColorStop(0.25, '#1c1145');
    gr.addColorStop(0.42, '#4a1a62');
    gr.addColorStop(0.52, '#a2366f');
    gr.addColorStop(0.58, '#ef6a5a');
    gr.addColorStop(0.62, '#6a2c6e');
    gr.addColorStop(1.0, '#6a2c6e');
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
  });
  scene.background = skyTex;

  const skyGroup = new THREE.Group();
  scene.add(skyGroup);
  {
    const pos = [];
    for (let i = 0; i < 700; i++) {
      const a = rand(0, Math.PI * 2), e = rand(0.12, 0.9), r = 1300;
      pos.push(Math.sin(a) * Math.cos(e) * r, Math.sin(e) * r, -Math.cos(a) * Math.cos(e) * r);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    skyGroup.add(new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff, size: 2, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.8 })));
  }
  const sunTex = canvasTexture(512, 512, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, '#fff3a8');
    gr.addColorStop(0.5, '#ff9a4a');
    gr.addColorStop(1, '#ff2d7a');
    g.fillStyle = gr;
    g.beginPath(); g.arc(w / 2, h / 2, w / 2 - 4, 0, Math.PI * 2); g.fill();
    g.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 8; i++) g.fillRect(0, h * 0.55 + i * i * 4.2 + i * 10, w, 3 + i * 1.6);
  });
  const sun = new THREE.Mesh(new THREE.PlaneGeometry(300, 300), new THREE.MeshBasicMaterial({ map: sunTex, transparent: true, fog: false, depthWrite: false }));
  sun.position.set(0, 80, -1150);
  skyGroup.add(sun);
  const sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: radialTexture('rgba(255,120,120,0.55)', 'rgba(255,60,140,0)'), fog: false, depthWrite: false, blending: THREE.AdditiveBlending }));
  sunGlow.scale.set(800, 800, 1);
  sunGlow.position.set(0, 80, -1160);
  skyGroup.add(sunGlow);

  // 산 + 도시 실루엣 (원통으로 360° 둘러쌈)
  const mountainTex = canvasTexture(2048, 256, (g, w, h) => {
    const ridge = (color, base, amp, seed, step) => {
      g.fillStyle = color;
      g.beginPath(); g.moveTo(0, h);
      for (let x = 0; x <= w; x += step) {
        const p = (x / w) * Math.PI * 2;     // 양 끝이 이어지도록 주기 함수 사용
        const y = base - Math.abs(Math.sin(p * 3 + seed) * amp + Math.sin(p * 11 + seed * 2) * amp * 0.4 + Math.sin(p * 37 + seed) * amp * 0.12);
        g.lineTo(x, y);
      }
      g.lineTo(w, h); g.closePath(); g.fill();
    };
    ridge('#3a1650', 200, 120, 1.3, 8);
    ridge('#2a0f3d', 220, 80, 4.1, 6);
    for (let x = 0; x < w; x += rand(14, 30)) {
      const bw = rand(14, 34), bh = Math.random() < 0.15 ? rand(60, 110) : rand(16, 55);
      g.fillStyle = '#170a26';
      g.fillRect(x, h - 20 - bh, bw, bh + 20);
      g.fillStyle = 'rgba(255, 200, 120, 0.8)';
      for (let wy = h - 16 - bh; wy < h - 22; wy += 6) {
        for (let wx = x + 3; wx < x + bw - 3; wx += 5) if (Math.random() < 0.22) g.fillRect(wx, wy, 2, 2);
      }
    }
    g.fillStyle = '#170a26';
    g.fillRect(0, h - 22, w, 22);
  });
  mountainTex.wrapS = THREE.RepeatWrapping;
  mountainTex.repeat.set(3, 1);
  const ring = new THREE.Mesh(
    new THREE.CylinderGeometry(1500, 1500, 380, 64, 1, true),
    new THREE.MeshBasicMaterial({ map: mountainTex, transparent: true, fog: false, depthWrite: false, side: THREE.BackSide })
  );
  ring.position.y = 150;
  skyGroup.add(ring);

  // ---------- 조명 ----------
  scene.add(new THREE.HemisphereLight(0x9aa6ff, 0x40204a, 1.05));
  const sunLight = new THREE.DirectionalLight(0xffc8a0, 1.6);
  sunLight.position.set(-30, 40, -60);
  scene.add(sunLight);
  const fillLight = new THREE.DirectionalLight(0x7fd8ff, 0.55);
  fillLight.position.set(20, 30, 40);
  scene.add(fillLight);
  {
    const pm = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide })));
    const bright = new THREE.Mesh(new THREE.PlaneGeometry(40, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    bright.position.set(0, 30, 0); bright.rotation.x = Math.PI / 2;
    envScene.add(bright);
    const warm = new THREE.Mesh(new THREE.PlaneGeometry(30, 10), new THREE.MeshBasicMaterial({ color: 0xff9a6a }));
    warm.position.set(0, 5, -40);
    envScene.add(warm);
    scene.environment = pm.fromScene(envScene, 0.03).texture;
    pm.dispose();
  }

  const grassTex = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = '#1d3b33';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 5000; i++) {
      const v = (Math.random() * 50) | 0;
      g.fillStyle = 'rgba(' + (20 + v * 0.4) + ',' + (60 + v) + ',' + (50 + v * 0.6) + ',0.5)';
      g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
    }
    g.fillStyle = 'rgba(0,0,0,0.12)';
    g.fillRect(0, 0, w, h / 2);
  });
  grassTex.wrapS = grassTex.wrapT = THREE.RepeatWrapping;

  function asphaltNoise(g, w, h) {
    g.fillStyle = '#26242f';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) {
      const v = (Math.random() * 40) | 0;
      g.fillStyle = 'rgba(' + (60 + v) + ',' + (58 + v) + ',' + (70 + v) + ',' + rand(0.15, 0.4) + ')';
      g.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5);
    }
  }

  // ===============================================================
  //  고속도로 환경 (카메라 위치에 맞춰 재배치되는 무한 도로)
  // ===============================================================
  const hwGroup = new THREE.Group();
  scene.add(hwGroup);
  const ROAD_TILE = 20, ROAD_LEN = 1300, GRASS_TILE = 16, GROUND_W = 900;

  const roadTex = canvasTexture(512, 512, (g, w, h) => {
    const px = w / (ROAD_W + SHOULDER * 2);
    asphaltNoise(g, w, h);
    for (let i = 0; i < 10; i++) {
      g.fillStyle = i % 2 ? '#e8e8f0' : '#d8263f';
      const y = (h / 10) * i;
      g.fillRect(0, y, SHOULDER * px * 0.75, h / 10);
      g.fillRect(w - SHOULDER * px * 0.75, y, SHOULDER * px * 0.75, h / 10);
    }
    g.fillStyle = '#f4f4ff';
    g.fillRect(SHOULDER * px, 0, 0.16 * px, h);
    g.fillRect(w - SHOULDER * px - 0.16 * px, 0, 0.16 * px, h);
    g.fillStyle = '#ffffff';
    for (let k = 1; k < LANES; k++) g.fillRect((SHOULDER + LANE_W * k) * px - 0.07 * px, 0, 0.14 * px, h * 0.4);
    g.fillStyle = 'rgba(0,0,0,0.18)';
    for (let k = 0; k < LANES; k++) {
      const cx = (SHOULDER + LANE_W * (k + 0.5)) * px;
      g.fillRect(cx - 0.9 * px, 0, 0.45 * px, h);
      g.fillRect(cx + 0.45 * px, 0, 0.45 * px, h);
    }
  });
  roadTex.wrapS = roadTex.wrapT = THREE.RepeatWrapping;
  roadTex.repeat.set(1, ROAD_LEN / ROAD_TILE);
  const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_W + SHOULDER * 2, ROAD_LEN), new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.82, metalness: 0.05 }));
  road.rotation.x = -Math.PI / 2;
  road.position.y = 0.02;
  hwGroup.add(road);

  const hwGrassTex = grassTex.clone();
  hwGrassTex.needsUpdate = true;
  hwGrassTex.repeat.set(GROUND_W / GRASS_TILE, ROAD_LEN / GRASS_TILE);
  const hwGround = new THREE.Mesh(new THREE.PlaneGeometry(GROUND_W, ROAD_LEN), new THREE.MeshStandardMaterial({ map: hwGrassTex, roughness: 1 }));
  hwGround.rotation.x = -Math.PI / 2;
  hwGround.position.y = -0.02;
  hwGroup.add(hwGround);

  const railMat = new THREE.MeshStandardMaterial({ color: 0xb8bccc, metalness: 0.85, roughness: 0.3 });
  const hwRails = [];
  [-1, 1].forEach((side) => {
    const x = side * (ROAD_HALF + SHOULDER + 0.6);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.35, ROAD_LEN), railMat);
    rail.position.set(x, 0.75, 0);
    const neon = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, ROAD_LEN), new THREE.MeshBasicMaterial({ color: side < 0 ? 0xff3d7f : 0x3df2ff }));
    neon.position.set(x, 0.96, 0);
    hwGroup.add(rail); hwGroup.add(neon);
    hwRails.push(rail, neon);
  });

  const hwScenery = [];   // { obj, s0, span }
  function addHw(obj, s0, span) { hwScenery.push({ obj, s0, span }); hwGroup.add(obj); }

  const postGeo = new THREE.BoxGeometry(0.18, 0.9, 0.18);
  for (let i = 0; i < 70; i++) {
    [-1, 1].forEach((side) => {
      const p = new THREE.Mesh(postGeo, railMat);
      p.position.set(side * (ROAD_HALF + SHOULDER + 0.6), 0.45, 0);
      addHw(p, i * 8, 560);
    });
  }

  const glowTex = radialTexture('rgba(255,210,150,1)', 'rgba(255,150,80,0)');
  const lampPoleMat = new THREE.MeshStandardMaterial({ color: 0x2c2c3a, metalness: 0.7, roughness: 0.4 });
  const lampHeadMat = new THREE.MeshBasicMaterial({ color: 0xffe2b0 });
  function makeLamp(side) {
    const H = 9;
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, H, 8), lampPoleMat);
    pole.position.y = H / 2;
    g.add(pole);
    g.add(box(2.6, 0.14, 0.14, lampPoleMat, -side * 1.2, H - 0.1, 0));
    g.add(box(0.9, 0.16, 0.4, lampHeadMat, -side * 2.3, H - 0.22, 0));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.85 }));
    glow.scale.set(6, 6, 1);
    glow.position.set(-side * 2.3, H - 0.5, 0);
    g.add(glow);
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false }));
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(-side * 3.2, 0.05, 0);
    g.add(pool);
    return g;
  }
  for (let i = 0; i < 16; i++) {
    const side = i % 2 ? 1 : -1;
    const lamp = makeLamp(side);
    lamp.position.x = side * (ROAD_HALF + SHOULDER + 1.6);
    addHw(lamp, i * 45, 720);
  }

  const treeMats = [0x1f5a45, 0x24684d, 0x1a4d40].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9 }));
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3226, roughness: 1 });
  const coneGeo = new THREE.ConeGeometry(1.8, 5, 7);
  const trunkGeo = new THREE.CylinderGeometry(0.2, 0.3, 1.6, 6);
  for (let i = 0; i < 70; i++) {
    const g = new THREE.Group();
    const trunk = new THREE.Mesh(trunkGeo, trunkMat); trunk.position.y = 0.8; g.add(trunk);
    const c1 = new THREE.Mesh(coneGeo, pick(treeMats)); c1.position.y = 3.6; g.add(c1);
    const c2 = new THREE.Mesh(coneGeo, pick(treeMats)); c2.position.y = 5.4; c2.scale.setScalar(0.7); g.add(c2);
    const s = rand(0.8, 1.6);
    g.scale.set(s, s * rand(0.9, 1.3), s);
    g.position.x = (Math.random() < 0.5 ? -1 : 1) * rand(13, 40);
    addHw(g, Math.random() * 720, 720);
  }

  const winTex = canvasTexture(128, 256, (g, w, h) => {
    g.fillStyle = '#1a1730'; g.fillRect(0, 0, w, h);
    for (let y = 6; y < h - 6; y += 12) {
      for (let x = 6; x < w - 6; x += 12) {
        const r = Math.random();
        g.fillStyle = r < 0.35 ? '#ffd28a' : r < 0.45 ? '#8fe8ff' : '#252140';
        g.fillRect(x, y, 7, 7);
      }
    }
  });
  const buildingGeo = new THREE.BoxGeometry(1, 1, 1);
  for (let i = 0; i < 34; i++) {
    const w = rand(10, 22), h = rand(16, 60), d = rand(10, 22);
    const tex = winTex.clone();
    tex.needsUpdate = true;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(Math.round(w / 8), Math.round(h / 10));
    const mat = new THREE.MeshStandardMaterial({ color: 0x8a86a8, map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.6 });
    const b = new THREE.Mesh(buildingGeo, mat);
    b.scale.set(w, h, d);
    b.position.set((i % 2 ? 1 : -1) * rand(52, 120), h / 2, 0);
    addHw(b, Math.random() * 760, 760);
  }

  const streaks = [];
  const streakMat = new THREE.MeshBasicMaterial({ color: 0xcfefff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  {
    const geo = new THREE.BoxGeometry(0.04, 0.04, 5);
    for (let i = 0; i < 60; i++) {
      const m = new THREE.Mesh(geo, streakMat);
      m.position.set((Math.random() < 0.5 ? -1 : 1) * rand(2.5, 11), rand(0.4, 7), 0);
      m.userData.s0 = rand(0, 100);
      hwGroup.add(m);
      streaks.push(m);
    }
  }

  // 카메라 위치(s) 기준으로 도로·풍경을 배치 (차들은 실제 좌표 z = -s 에 있음)
  function layoutHighway(camS, speed) {
    const base = -camS;
    road.position.z = -(Math.floor(camS / ROAD_TILE) * ROAD_TILE) - ROAD_LEN / 2 + 60;
    hwGround.position.z = -(Math.floor(camS / GRASS_TILE) * GRASS_TILE) - ROAD_LEN / 2 + 60;
    for (const r of hwRails) r.position.z = base - ROAD_LEN / 2 + 60;
    for (const it of hwScenery) {
      const rel = (((it.s0 - camS) % it.span) + it.span) % it.span - 40;
      it.obj.position.z = base - rel;
    }
    streakMat.opacity = clamp((speed - 24) / 40, 0, 1) * 0.55;
    for (const m of streaks) {
      const rel = (((m.userData.s0 - camS * 1.6) % 100) + 100) % 100 - 12;
      m.position.z = base - rel;
    }
  }

  // ===============================================================
  //  서킷 (경기장) - 닫힌 곡선 트랙
  // ===============================================================
  const Track = (function () {
    const ctrl = [[0, 0], [0, -250], [40, -360], [150, -400], [260, -360], [300, -260], [250, -170],
      [260, -80], [330, 0], [330, 120], [260, 200], [130, 210], [40, 150]];
    const curve = new THREE.CatmullRomCurve3(ctrl.map((p) => new THREE.Vector3(p[0] * TRACK_SCALE, 0, p[1] * TRACK_SCALE)), true, 'centripetal');
    const L = curve.getLength();
    const N = Math.round(L / 2);
    const ds = L / N;
    const pts = curve.getSpacedPoints(N);
    const px = new Float64Array(N), pz = new Float64Array(N), tx = new Float64Array(N), tz = new Float64Array(N);
    const k = new Float64Array(N), kr = new Float64Array(N);
    for (let i = 0; i < N; i++) { px[i] = pts[i].x; pz[i] = pts[i].z; }
    for (let i = 0; i < N; i++) {
      const a = (i - 1 + N) % N, b = (i + 1) % N;
      const dx = px[b] - px[a], dz = pz[b] - pz[a];
      const l = Math.hypot(dx, dz) || 1;
      tx[i] = dx / l; tz[i] = dz / l;
    }
    for (let i = 0; i < N; i++) {
      const a = (i - 1 + N) % N, b = (i + 1) % N;
      const cr = tx[a] * tz[b] - tz[a] * tx[b];      // + = 오른쪽으로 꺾임
      kr[i] = Math.asin(clamp(cr, -1, 1)) / (2 * ds);
    }
    let kMax = 0;
    for (let i = 0; i < N; i++) {
      let sum = 0;
      for (let j = -6; j <= 6; j++) sum += kr[(i + j + N) % N];
      k[i] = sum / 13;
      kMax = Math.max(kMax, Math.abs(k[i]));
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < N; i++) {
      minX = Math.min(minX, px[i]); maxX = Math.max(maxX, px[i]);
      minZ = Math.min(minZ, pz[i]); maxZ = Math.max(maxZ, pz[i]);
    }
    function locate(s) {
      const u = ((s % L) + L) % L / ds;
      const i = Math.floor(u) % N;
      return { i, j: (i + 1) % N, f: u - Math.floor(u) };
    }
    // 트랙 거리 s, 좌우 오프셋 x(+ = 오른쪽) → 월드 좌표와 진행 방향
    function pose(s, x, out) {
      const q = locate(s);
      const cx = px[q.i] + (px[q.j] - px[q.i]) * q.f, cz = pz[q.i] + (pz[q.j] - pz[q.i]) * q.f;
      let ttx = tx[q.i] + (tx[q.j] - tx[q.i]) * q.f, ttz = tz[q.i] + (tz[q.j] - tz[q.i]) * q.f;
      const l = Math.hypot(ttx, ttz) || 1;
      ttx /= l; ttz /= l;
      out.x = cx - ttz * x;
      out.z = cz + ttx * x;
      out.yaw = Math.atan2(-ttx, -ttz);
      return out;
    }
    function curv(s) {
      const q = locate(s);
      return k[q.i] + (k[q.j] - k[q.i]) * q.f;
    }
    function distTo(x, z) {
      let best = Infinity;
      for (let i = 0; i < N; i += 2) best = Math.min(best, Math.hypot(px[i] - x, pz[i] - z));
      return best;
    }
    return { L, N, ds, px, pz, tx, tz, k, kMax, pose, curv, distTo, bounds: { minX, maxX, minZ, maxZ } };
  })();

  // 커브 원심력 세기: 가장 급한 커브를 최고 속도로 돌면 조향을 꽉 꺾어도 살짝 밀려나도록 맞춤
  const DRIFT = (1.15 * (10 + 0.12 * RACE_VMAX) * 7) / (RACE_VMAX * RACE_VMAX * Track.kMax);

  const ccGroup = new THREE.Group();
  ccGroup.visible = false;
  scene.add(ccGroup);
  {
    const ribbon = (a, b, y, vLen, mat) => {
      const N = Track.N;
      const pos = new Float32Array((N + 1) * 6), uv = new Float32Array((N + 1) * 4), idx = [];
      for (let i = 0; i <= N; i++) {
        const m = i % N, rx = -Track.tz[m], rz = Track.tx[m];
        pos.set([Track.px[m] + rx * a, y, Track.pz[m] + rz * a, Track.px[m] + rx * b, y, Track.pz[m] + rz * b], i * 6);
        const v = (i * Track.ds) / vLen;
        uv.set([0, v, 1, v], i * 4);
        if (i < N) { const q = i * 2; idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      ccGroup.add(new THREE.Mesh(geo, mat));
    };
    const wall = (off, y0, y1, uLen, mat) => {
      const N = Track.N;
      const pos = new Float32Array((N + 1) * 6), uv = new Float32Array((N + 1) * 4), idx = [];
      for (let i = 0; i <= N; i++) {
        const m = i % N, rx = -Track.tz[m], rz = Track.tx[m];
        const x = Track.px[m] + rx * off, z = Track.pz[m] + rz * off;
        pos.set([x, y0, z, x, y1, z], i * 6);
        const u = (i * Track.ds) / uLen;
        uv.set([u, 0, u, 1], i * 4);
        if (i < N) { const q = i * 2; idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      ccGroup.add(new THREE.Mesh(geo, mat));
    };

    const trackTex = canvasTexture(512, 512, (g, w, h) => {
      asphaltNoise(g, w, h);
      g.fillStyle = '#f4f4ff';
      g.fillRect(w * 0.012, 0, w * 0.012, h);
      g.fillRect(w * 0.976, 0, w * 0.012, h);
      g.fillStyle = 'rgba(0,0,0,0.16)';
      g.fillRect(w * 0.28, 0, w * 0.08, h);
      g.fillRect(w * 0.64, 0, w * 0.08, h);
    });
    trackTex.wrapS = trackTex.wrapT = THREE.RepeatWrapping;
    ribbon(-TRACK_HW, TRACK_HW, 0.03, 24, new THREE.MeshStandardMaterial({ map: trackTex, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide }));

    const kerbTex = canvasTexture(32, 64, (g, w, h) => {
      g.fillStyle = '#d8263f'; g.fillRect(0, 0, w, h / 2);
      g.fillStyle = '#f2f2f7'; g.fillRect(0, h / 2, w, h / 2);
    });
    kerbTex.wrapS = kerbTex.wrapT = THREE.RepeatWrapping;
    const kerbMat = new THREE.MeshStandardMaterial({ map: kerbTex, roughness: 0.6, side: THREE.DoubleSide });
    ribbon(TRACK_HW, TRACK_HW + KERB_W, 0.04, 4, kerbMat);
    ribbon(-TRACK_HW - KERB_W, -TRACK_HW, 0.04, 4, kerbMat);
    const runoff = new THREE.MeshStandardMaterial({ color: 0x3a3546, roughness: 0.9, side: THREE.DoubleSide });
    ribbon(TRACK_HW + KERB_W, WALL_OFF + 0.4, 0.025, 10, runoff);
    ribbon(-WALL_OFF - 0.4, -TRACK_HW - KERB_W, 0.025, 10, runoff);

    const wallTex = canvasTexture(256, 64, (g, w, h) => {
      g.fillStyle = '#f0f0f6'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#2a2fd0'; g.fillRect(0, 0, w / 2, h);
      g.fillStyle = '#ff3d7f'; g.fillRect(0, h * 0.42, w, h * 0.16);
    });
    wallTex.wrapS = THREE.RepeatWrapping;
    const wallMat = new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.5, side: THREE.DoubleSide });
    wall(WALL_OFF, 0, 1.15, 14, wallMat);
    wall(-WALL_OFF, 0, 1.15, 14, wallMat);
    wall(WALL_OFF, 1.15, 1.25, 50, new THREE.MeshBasicMaterial({ color: 0x3df2ff, side: THREE.DoubleSide }));
    wall(-WALL_OFF, 1.15, 1.25, 50, new THREE.MeshBasicMaterial({ color: 0xff3d7f, side: THREE.DoubleSide }));

    // 바닥 잔디
    const b = Track.bounds;
    const ccGrass = grassTex.clone();
    ccGrass.needsUpdate = true;
    ccGrass.repeat.set(2400 / 16, 2400 / 16);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), new THREE.MeshStandardMaterial({ map: ccGrass, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
    ccGroup.add(ground);

    const P = { x: 0, z: 0, yaw: 0 };

    // 출발선 + 게이트
    {
      const g = new THREE.Group();
      Track.pose(0, 0, P);
      g.position.set(P.x, 0, P.z);
      g.rotation.y = P.yaw;
      const checker = canvasTexture(256, 32, (c, w, h) => {
        const n = 16, s = w / n;
        for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) {
          c.fillStyle = (i + j) % 2 ? '#111' : '#fff';
          c.fillRect(i * s, j * (h / 2), s, h / 2);
        }
      });
      const line = new THREE.Mesh(new THREE.PlaneGeometry(TRACK_HW * 2, 2.4), new THREE.MeshStandardMaterial({ map: checker, roughness: 0.6 }));
      line.rotation.x = -Math.PI / 2;
      line.position.y = 0.05;
      g.add(line);
      const gateMat = new THREE.MeshStandardMaterial({ color: 0x23233a, metalness: 0.6, roughness: 0.4 });
      g.add(box(0.8, 8, 0.8, gateMat, -(WALL_OFF + 0.8), 4, 0));
      g.add(box(0.8, 8, 0.8, gateMat, WALL_OFF + 0.8, 4, 0));
      const signTex = canvasTexture(1024, 128, (c, w, h) => {
        const gr = c.createLinearGradient(0, 0, w, 0);
        gr.addColorStop(0, '#ff3d7f'); gr.addColorStop(0.5, '#b56bff'); gr.addColorStop(1, '#3df2ff');
        c.fillStyle = gr; c.fillRect(0, 0, w, h);
        c.fillStyle = '#fff';
        c.font = 'italic 900 78px sans-serif';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('SANGMIN RACE  ·  START / FINISH', w / 2, h / 2 + 4);
      });
      const sign = new THREE.Mesh(new THREE.BoxGeometry((WALL_OFF + 1.2) * 2, 1.8, 0.5), new THREE.MeshBasicMaterial({ map: signTex }));
      sign.position.y = 8;
      g.add(sign);
      ccGroup.add(g);
    }

    // 관중석
    const crowdTex = canvasTexture(256, 64, (c, w, h) => {
      c.fillStyle = '#2b2440'; c.fillRect(0, 0, w, h);
      const cols = ['#ff3d7f', '#3df2ff', '#ffd27a', '#ffffff', '#b56bff', '#3dff9a', '#ff9a4a'];
      for (let i = 0; i < 700; i++) {
        c.fillStyle = cols[(Math.random() * cols.length) | 0];
        c.beginPath(); c.arc(Math.random() * w, Math.random() * h, 2.2, 0, Math.PI * 2); c.fill();
      }
    });
    crowdTex.wrapS = crowdTex.wrapT = THREE.RepeatWrapping;
    const crowdMat = new THREE.MeshStandardMaterial({ map: crowdTex, roughness: 0.9, emissive: 0x221a33 });
    const standMat = new THREE.MeshStandardMaterial({ color: 0x3b3552, roughness: 0.7 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0xdcdcf0, metalness: 0.4, roughness: 0.4 });
    [30, 90, 150].forEach((s) => {
      const g = new THREE.Group();
      Track.pose(s, -(WALL_OFF + 6), P);
      g.position.set(P.x, 0, P.z);
      g.rotation.y = P.yaw;
      const len = 56;
      for (let k = 0; k < 6; k++) g.add(box(2.4, (k + 1) * 1.3, len, crowdMat, -k * 2.4, ((k + 1) * 1.3) / 2, 0));
      g.add(box(16, 0.5, len, standMat, -6, 0.25, 0));
      g.add(box(15, 0.3, len + 2, roofMat, -6.5, 11, 0));
      [-len / 2, 0, len / 2].forEach((z) => g.add(box(0.4, 11, 0.4, standMat, -13, 5.5, z)));
      ccGroup.add(g);
    });

    // 조명탑
    for (let i = 0; i < 8; i++) {
      const s = (Track.L * (i + 0.5)) / 8;
      const side = i % 2 ? 1 : -1;
      Track.pose(s, side * (WALL_OFF + 5), P);
      const g = new THREE.Group();
      g.position.set(P.x, 0, P.z);
      g.rotation.y = P.yaw;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.6, 22, 8), lampPoleMat);
      pole.position.y = 11;
      g.add(pole);
      g.add(box(5, 2.2, 0.6, lampHeadMat, 0, 22.5, 0));
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.9 }));
      glow.scale.set(20, 14, 1);
      glow.position.y = 22.5;
      g.add(glow);
      ccGroup.add(g);
    }

    // 트랙 주변 나무 (인스턴스 메시로 가볍게)
    const spots = [];
    for (let n = 0; n < 900 && spots.length < 170; n++) {
      const x = rand(b.minX - 220, b.maxX + 220), z = rand(b.minZ - 220, b.maxZ + 220);
      if (Track.distTo(x, z) > WALL_OFF + 14) spots.push([x, z, rand(0.9, 1.9)]);
    }
    const trunkI = new THREE.InstancedMesh(trunkGeo, trunkMat, spots.length);
    const coneI = new THREE.InstancedMesh(coneGeo, treeMats[1], spots.length);
    const cone2I = new THREE.InstancedMesh(coneGeo, treeMats[0], spots.length);
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), v = new THREE.Vector3();
    spots.forEach((sp, i) => {
      const s = sp[2];
      sc.set(s, s, s);
      mtx.compose(v.set(sp[0], 0.8 * s, sp[1]), q, sc); trunkI.setMatrixAt(i, mtx);
      mtx.compose(v.set(sp[0], 3.6 * s, sp[1]), q, sc); coneI.setMatrixAt(i, mtx);
      sc.set(s * 0.7, s * 0.7, s * 0.7);
      mtx.compose(v.set(sp[0], 5.4 * s, sp[1]), q, sc); cone2I.setMatrixAt(i, mtx);
    });
    ccGroup.add(trunkI); ccGroup.add(coneI); ccGroup.add(cone2I);
  }

  // ===============================================================
  //  자동차 모델
  // ===============================================================
  const shadowTex = radialTexture('rgba(0,0,0,0.75)', 'rgba(0,0,0,0)');
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x0b1020, metalness: 0.9, roughness: 0.08, envMapIntensity: 1.6 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x111114, roughness: 0.85 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xd0d4e0, metalness: 1, roughness: 0.25 });
  const headMat = new THREE.MeshBasicMaterial({ color: 0xfff6dc });
  const tailMatBase = new THREE.MeshBasicMaterial({ color: 0xff2030 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x16161c, roughness: 0.6, metalness: 0.3 });
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
  const wheelGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.34, 20);
  const rimGeo = new THREE.CylinderGeometry(0.25, 0.25, 0.36, 12);
  const flameGeo = new THREE.ConeGeometry(0.12, 0.9, 10);
  const brakeGlowTex = radialTexture('rgba(255,40,40,1)', 'rgba(255,0,0,0)');
  const cyanGlowTex = radialTexture('rgba(61,242,255,0.9)', 'rgba(61,242,255,0)');
  const blueGlowTex = radialTexture('rgba(80,140,255,0.95)', 'rgba(80,140,255,0)');

  function addWheels(g, xs, zs, list) {
    xs.forEach((x) => zs.forEach((z) => {
      const w = new THREE.Group();
      const t = new THREE.Mesh(wheelGeo, tireMat); t.rotation.z = Math.PI / 2;
      const r = new THREE.Mesh(rimGeo, rimMat); r.rotation.z = Math.PI / 2;
      w.add(t); w.add(r);
      w.position.set(x, 0.4, z);
      g.add(w);
      list.push(w);
    }));
  }
  function addShadow(g, w, l) {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(w, l), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
    s.rotation.x = -Math.PI / 2;
    s.position.y = 0.05;
    g.add(s);
  }
  function paintMaterial(color) {
    return new THREE.MeshPhysicalMaterial({ color, metalness: 0.5, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.08 });
  }

  // 스포츠카 (플레이어 / 레이스 AI). 앞쪽 = -Z
  function buildSportCar(color, underTex) {
    const root = new THREE.Group();
    const g = new THREE.Group();     // 차체 (기울기용)
    root.add(g);
    const paint = paintMaterial(color);
    const wheels = [];
    g.add(box(2.0, 0.42, 4.5, paint, 0, 0.6, 0));
    const hood = box(1.9, 0.22, 1.6, paint, 0, 0.88, -1.35); hood.rotation.x = -0.08; g.add(hood);
    g.add(box(1.95, 0.3, 1.2, paint, 0, 0.92, 1.55));
    g.add(box(1.6, 0.48, 1.9, glassMat, 0, 1.18, 0.25));
    g.add(box(1.5, 0.07, 1.25, paint, 0, 1.44, 0.3));
    g.add(box(2.06, 0.18, 4.3, darkMat, 0, 0.36, 0));
    g.add(box(0.1, 0.32, 0.2, darkMat, -0.7, 1.18, 2.0));
    g.add(box(0.1, 0.32, 0.2, darkMat, 0.7, 1.18, 2.0));
    g.add(box(2.0, 0.07, 0.48, paint, 0, 1.36, 2.05));
    const stripe = box(0.34, 0.01, 1.62, stripeMat, 0, 1.0, -1.35); stripe.rotation.x = -0.08; g.add(stripe);
    g.add(box(0.34, 0.01, 1.28, stripeMat, 0, 1.48, 0.3));
    g.add(box(0.5, 0.12, 0.06, headMat, -0.66, 0.72, -2.26));
    g.add(box(0.5, 0.12, 0.06, headMat, 0.66, 0.72, -2.26));
    const tailMat = tailMatBase.clone();
    g.add(box(0.62, 0.12, 0.06, tailMat, -0.6, 0.86, 2.26));
    g.add(box(0.62, 0.12, 0.06, tailMat, 0.6, 0.86, 2.26));
    g.add(box(1.0, 0.16, 0.08, darkMat, 0, 0.55, 2.26));
    addWheels(g, [-0.98, 0.98], [-1.45, 1.45], wheels);
    addShadow(root, 3.2, 6.2);
    if (underTex) {
      const under = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 6.4), new THREE.MeshBasicMaterial({ map: underTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      under.rotation.x = -Math.PI / 2; under.position.y = 0.07;
      root.add(under);
    }
    const flameMat = new THREE.MeshBasicMaterial({ color: 0x66ccff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
    const flames = [-0.45, 0.45].map((x) => {
      const f = new THREE.Mesh(flameGeo, flameMat);
      f.rotation.x = Math.PI / 2;
      f.position.set(x, 0.48, 2.7);
      g.add(f);
      return f;
    });
    const brakeGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: brakeGlowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.15 }));
    brakeGlow.scale.set(4, 1.6, 1);
    brakeGlow.position.set(0, 0.86, 2.4);
    g.add(brakeGlow);
    root.userData = { body: g, wheels, tailMat, flames, brakeGlow, paint };
    return root;
  }

  function buildSedan() {
    const g = new THREE.Group();
    const paint = paintMaterial(0xffffff);
    const wheels = [];
    g.add(box(1.95, 0.62, 4.3, paint, 0, 0.68, 0));
    g.add(box(1.7, 0.56, 2.2, glassMat, 0, 1.26, 0.25));
    g.add(box(1.62, 0.07, 1.7, paint, 0, 1.56, 0.3));
    g.add(box(2.0, 0.2, 4.36, darkMat, 0, 0.42, 0));
    g.add(box(0.46, 0.14, 0.06, headMat, -0.64, 0.8, -2.16));
    g.add(box(0.46, 0.14, 0.06, headMat, 0.64, 0.8, -2.16));
    g.add(box(0.5, 0.16, 0.06, tailMatBase, -0.62, 0.86, 2.16));
    g.add(box(0.5, 0.16, 0.06, tailMatBase, 0.62, 0.86, 2.16));
    addWheels(g, [-0.95, 0.95], [-1.35, 1.35], wheels);
    addShadow(g, 3.0, 6.0);
    const tg = new THREE.Sprite(new THREE.SpriteMaterial({ map: brakeGlowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.5 }));
    tg.scale.set(3.4, 1.2, 1); tg.position.set(0, 0.86, 2.3);
    g.add(tg);
    g.userData = { wheels, paint };
    return g;
  }

  const cargoTex = canvasTexture(256, 128, (g, w, h) => {
    g.fillStyle = '#e9e9f0'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(0,0,0,0.08)';
    for (let x = 0; x < w; x += 16) g.fillRect(x, 0, 3, h);
    g.fillStyle = '#ff3d7f'; g.fillRect(0, h * 0.62, w, h * 0.12);
    g.fillStyle = '#3df2ff'; g.fillRect(0, h * 0.76, w, h * 0.05);
  });
  const cargoMat = new THREE.MeshStandardMaterial({ map: cargoTex, roughness: 0.5 });
  function buildTruck() {
    const g = new THREE.Group();
    const paint = paintMaterial(0xffffff);
    const wheels = [];
    g.add(box(2.3, 1.5, 1.9, paint, 0, 1.35, -2.6));
    g.add(box(2.1, 0.6, 0.06, glassMat, 0, 1.75, -3.56));
    g.add(box(2.4, 2.6, 5.4, cargoMat, 0, 1.95, 1.0));
    g.add(box(2.36, 0.3, 7.2, darkMat, 0, 0.6, -0.2));
    g.add(box(0.4, 0.2, 0.06, headMat, -0.8, 0.95, -3.56));
    g.add(box(0.4, 0.2, 0.06, headMat, 0.8, 0.95, -3.56));
    g.add(box(0.3, 0.3, 0.06, tailMatBase, -1.0, 0.9, 3.72));
    g.add(box(0.3, 0.3, 0.06, tailMatBase, 1.0, 0.9, 3.72));
    addWheels(g, [-1.08, 1.08], [-2.6, 1.2, 2.6], wheels);
    addShadow(g, 3.6, 9.0);
    g.userData = { wheels, paint };
    return g;
  }

  const barrierTex = canvasTexture(256, 64, (g, w, h) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#ff6a00';
    for (let x = -h; x < w + h; x += 48) {
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 24, 0); g.lineTo(x + 24 + h, h); g.lineTo(x + h, h); g.closePath(); g.fill();
    }
  });
  const coneMat = new THREE.MeshStandardMaterial({ color: 0xff6a00, roughness: 0.5, emissive: 0x401000 });
  const blinkMat = new THREE.MeshBasicMaterial({ color: 0xffb000 });
  const amberGlowTex = radialTexture('rgba(255,170,0,0.9)', 'rgba(255,120,0,0)');
  function buildBarrier() {
    const g = new THREE.Group();
    const bm = new THREE.MeshStandardMaterial({ map: barrierTex, roughness: 0.5, emissive: 0x331100, emissiveMap: barrierTex, emissiveIntensity: 0.6 });
    g.add(box(2.8, 0.5, 0.18, bm, 0, 1.0, 0));
    g.add(box(2.8, 0.4, 0.18, bm, 0, 0.45, 0));
    g.add(box(0.12, 1.3, 0.5, darkMat, -1.2, 0.65, 0));
    g.add(box(0.12, 1.3, 0.5, darkMat, 1.2, 0.65, 0));
    const lights = [-1.1, 1.1].map((x) => {
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), blinkMat);
      l.position.set(x, 1.4, 0);
      g.add(l);
      return l;
    });
    [-0.8, 0.8].forEach((x) => {
      const c = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.75, 12), coneMat);
      c.position.set(x, 0.38, -1.0);
      g.add(c);
    });
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: amberGlowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    glow.scale.set(5, 2.4, 1); glow.position.set(0, 1.2, 0.2);
    g.add(glow);
    addShadow(g, 3.6, 2.4);
    g.userData = { wheels: [], lights, glow };
    return g;
  }

  function makeLabel(text, css) {
    const tex = canvasTexture(128, 64, (g, w, h) => {
      const r = 14;
      g.fillStyle = css;
      g.beginPath();
      g.moveTo(r, 4); g.lineTo(w - r, 4); g.quadraticCurveTo(w - 4, 4, w - 4, r);
      g.lineTo(w - 4, h - r); g.quadraticCurveTo(w - 4, h - 4, w - r, h - 4);
      g.lineTo(r, h - 4); g.quadraticCurveTo(4, h - 4, 4, h - r);
      g.lineTo(4, r); g.quadraticCurveTo(4, 4, r, 4);
      g.fill();
      g.fillStyle = '#fff';
      g.font = '900 40px sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(text, w / 2, h / 2 + 2);
    });
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
    sp.scale.set(1.8, 0.9, 1);
    sp.position.y = 2.8;
    sp.renderOrder = 10;
    return sp;
  }

  // ===============================================================
  //  차량 객체
  // ===============================================================
  function makeCar(mesh, opts) {
    scene.add(mesh);
    mesh.visible = false;
    return Object.assign({
      mesh, s: 0, x: 0, vx: 0, speed: 0, hw: 0.9, hl: 2.0,
      stun: 0, invuln: 0, spinA: 0, spinRate: 0, yawVis: 0, rollVis: 0,
      score: 0, dodged: 0, combo: 0, maxCombo: 0, crashes: 0, topSpeed: 0, distance: 0,
      lapIdx: -1, lapStart: 0, bestLap: 0, lastLap: 0, rank: 1, prevRank: 1, finalS: null, finished: false, finishT: 0, finishPos: 0,
      accelOn: false, brakeOn: false, kbSteer: 0, scrapeT: 0,
      aiMax: 0, aiPref: 0, aiPrefT: 0,
      cam: { pos: new THREE.Vector3(), look: new THREE.Vector3(), shake: 0 }
    }, opts);
  }
  const players = [0, 1].map((i) => {
    const c = makeCar(buildSportCar(PLAYER_COLORS[i], i ? blueGlowTex : cyanGlowTex), { isHuman: true, pIndex: i, name: 'P' + (i + 1), css: PLAYER_CSS[i] });
    c.label = makeLabel('P' + (i + 1), PLAYER_CSS[i]);
    c.mesh.add(c.label);
    return c;
  });
  const aiCars = AI_DEFS.map((d) => makeCar(buildSportCar(d[1], null), {
    isHuman: false, name: d[0], css: '#' + d[1].toString(16).padStart(6, '0')
  }));

  // ---------- 고속도로 장애물 (재활용 풀) ----------
  const TRAFFIC_COLORS = [0xf2f2f7, 0x1c1d22, 0xc0392b, 0x2e6bd8, 0xf1c40f, 0x16a085, 0x8e44ad, 0x9aa3ad, 0xe67e22, 0x0fb9b1];
  const TYPE_INFO = {
    sedan: { build: buildSedan, hw: 0.98, hl: 2.15 },
    truck: { build: buildTruck, hw: 1.2, hl: 3.65 },
    barrier: { build: buildBarrier, hw: 1.42, hl: 0.4 }
  };
  const pools = { sedan: [], truck: [], barrier: [] };
  const traffic = [];
  function acquire(type) {
    let o = pools[type].pop();
    if (!o) {
      const info = TYPE_INFO[type];
      o = { type, mesh: info.build(), hw: info.hw, hl: info.hl };
      scene.add(o.mesh);
    }
    o.mesh.visible = true;
    o.passed = [false, false];
    o.dead = false;
    o.blinkT = Math.random() * 3;
    traffic.push(o);
    return o;
  }
  function release(o) { o.mesh.visible = false; pools[o.type].push(o); }
  function clearTraffic() { while (traffic.length) release(traffic.pop()); }

  // ---------- 파티클 ----------
  const particles = [];
  {
    const geo = new THREE.BoxGeometry(0.16, 0.16, 0.16);
    const colors = [0xffd27a, 0xff8a3d, 0xff3d3d, 0xffffff];
    for (let i = 0; i < 200; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: pick(colors), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      scene.add(m);
      particles.push({ m, vx: 0, vy: 0, vz: 0, life: 0, max: 1 });
    }
  }
  function burst(x, y, z, count, power) {
    let n = 0;
    for (const p of particles) {
      if (p.life > 0) continue;
      p.m.position.set(x + rand(-0.5, 0.5), y + rand(0, 0.5), z + rand(-0.5, 0.5));
      const a = Math.random() * Math.PI * 2, s = rand(4, 14) * power;
      p.vx = Math.cos(a) * s; p.vz = Math.sin(a) * s; p.vy = rand(3, 12) * power;
      p.max = p.life = rand(0.5, 1.3) * Math.max(0.5, power);
      p.m.visible = true;
      p.m.scale.setScalar(rand(0.6, 2.2) * Math.max(0.5, power));
      if (++n >= count) break;
    }
  }
  function clearParticles() { for (const p of particles) { p.life = 0; p.m.visible = false; } }
  function updateParticles(dt) {
    for (const p of particles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.m.visible = false; continue; }
      p.vy -= 22 * dt;
      p.m.position.x += p.vx * dt; p.m.position.y += p.vy * dt; p.m.position.z += p.vz * dt;
      if (p.m.position.y < 0.08) { p.m.position.y = 0.08; p.vy *= -0.35; p.vx *= 0.7; p.vz *= 0.7; }
      p.m.material.opacity = p.life / p.max;
      p.m.rotation.x += dt * 8; p.m.rotation.y += dt * 6;
    }
  }

  // ---------- 미사일 (2인 대결) ----------
  const missiles = [];
  const missilePool = [];
  const missileBodyMat = new THREE.MeshStandardMaterial({ color: 0xe8e8f0, metalness: 0.6, roughness: 0.3 });
  const missileNoseMat = new THREE.MeshStandardMaterial({ color: 0xff3d5e, emissive: 0x661020, roughness: 0.4 });
  function buildMissile() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.9, 10), missileBodyMat);
    body.rotation.x = Math.PI / 2;
    g.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.35, 10), missileNoseMat);
    nose.rotation.x = -Math.PI / 2; nose.position.z = -0.62;
    g.add(nose);
    const flame = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffa040, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    flame.scale.set(1.6, 1.6, 1); flame.position.z = 0.7;
    g.add(flame);
    scene.add(g);
    return g;
  }
  function clearMissiles() {
    while (missiles.length) { const m = missiles.pop(); m.mesh.visible = false; missilePool.push(m.mesh); }
  }
  function fireMissile(h) {
    if (!h || game.state !== 'playing' || game.mode !== 'versus' || h.fireCD > 0) return;
    if (h.missiles <= 0) { popup('미사일 없음', 'bad', h.pIndex); Sound.empty(); h.fireCD = 0.3; return; }
    h.missiles--;
    h.mShots++;
    h.fireCD = 0.35;
    const mesh = missilePool.pop() || buildMissile();
    mesh.visible = true;
    missiles.push({ mesh, owner: h, s: h.s + h.hl + 0.4, x: h.x, vs: h.speed + 70, life: 2.4 });
    Sound.launch();
  }
  function explodeMissile(i, x, s) {
    const m = missiles[i];
    burst(x, 0.9, -s, 26, 0.9);
    Sound.boom();
    m.mesh.visible = false;
    missilePool.push(m.mesh);
    missiles.splice(i, 1);
  }
  function updateMissiles(dt, live) {
    for (let i = missiles.length - 1; i >= 0; i--) {
      const m = missiles[i];
      const s0 = m.s;
      m.s += m.vs * dt;
      m.life -= dt;
      m.mesh.position.set(m.x, 0.75, -m.s);
      if (m.life <= 0) { m.mesh.visible = false; missilePool.push(m.mesh); missiles.splice(i, 1); continue; }
      if (!live) continue;
      // 상대 차에 명중
      const foe = game.humans.find((p) => p !== m.owner);
      if (foe && Math.abs(foe.x - m.x) < foe.hw + 0.35 && foe.s + foe.hl > s0 && foe.s - foe.hl < m.s) {
        foe.slowT = SLOW_TIME;
        foe.slowBy = m.owner;
        foe.cam.shake = 0.8;
        m.owner.mHits++;
        popup('🚀 미사일에 맞음! ' + SLOW_TIME + '초 감속', 'bad', foe.pIndex);
        popup('🎯 명중!', 'near', m.owner.pIndex);
        ctrlSend(foe.pIndex, 'X');
        explodeMissile(i, foe.x, foe.s);
        continue;
      }
      // 앞의 차량·장애물 제거
      for (const o of traffic) {
        if (o.dead) continue;
        if (Math.abs(o.x - m.x) < o.hw + 0.3 && o.s + o.hl > s0 && o.s - o.hl < m.s) {
          o.dead = true;
          m.owner.mKills++;
          popup('💥 격파!', '', m.owner.pIndex);
          explodeMissile(i, o.x, o.s);
          break;
        }
      }
    }
  }


  // ---------- 경기장: 한 바퀴마다 하늘 불꽃 + SANGMIN RACE 글자 ----------
  const SKY_N = 1600;
  const sky = {
    pos: new Float32Array(SKY_N * 3), col: new Float32Array(SKY_N * 3), base: new Float32Array(SKY_N * 3),
    vel: new Float32Array(SKY_N * 3), life: new Float32Array(SKY_N), max: new Float32Array(SKY_N),
    next: 0, rockets: [], shows: []
  };
  for (let i = 0; i < SKY_N; i++) sky.pos[i * 3 + 1] = -5000;
  const skyGeo = new THREE.BufferGeometry();
  skyGeo.setAttribute('position', new THREE.BufferAttribute(sky.pos, 3));
  skyGeo.setAttribute('color', new THREE.BufferAttribute(sky.col, 3));
  const skyPoints = new THREE.Points(skyGeo, new THREE.PointsMaterial({
    size: 10, map: radialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)'), vertexColors: true,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, sizeAttenuation: true
  }));
  skyPoints.frustumCulled = false;
  scene.add(skyPoints);

  const skyText = (function () {
    const tex = canvasTexture(1024, 256, (g, w, h) => {
      let fs = 150;
      g.font = 'italic 900 ' + fs + 'px sans-serif';
      // 기울임 글자 끝(E)이 잘리지 않게 폭에 맞춰 줄임
      const mw = g.measureText('SANGMIN RACE').width;
      if (mw > w * 0.86) { fs = Math.floor(fs * w * 0.86 / mw); g.font = 'italic 900 ' + fs + 'px sans-serif'; }
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const gr = g.createLinearGradient(80, 0, w - 80, 0);
      gr.addColorStop(0, '#3df2ff'); gr.addColorStop(0.5, '#ffffff'); gr.addColorStop(1, '#ff3d7f');
      g.shadowColor = 'rgba(255, 120, 220, 0.9)'; g.shadowBlur = 36;
      g.fillStyle = gr;
      g.fillText('SANGMIN RACE', w / 2, h / 2 + 6);
      g.shadowBlur = 0;
      g.fillText('SANGMIN RACE', w / 2, h / 2 + 6);
    });
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: true, fog: false, opacity: 0, blending: THREE.AdditiveBlending });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(150, 37.5, 1);
    sp.visible = false;
    sp.renderOrder = 5;
    scene.add(sp);
    return sp;
  })();

  const FW_COLORS = [[1, 0.24, 0.5], [0.24, 0.95, 1], [1, 0.82, 0.48], [0.71, 0.42, 1], [0.24, 1, 0.6], [1, 1, 1]];
  function skySpark(x, y, z, vx, vy, vz, life, c) {
    const i = sky.next; sky.next = (sky.next + 1) % SKY_N;
    const k = i * 3;
    sky.pos[k] = x; sky.pos[k + 1] = y; sky.pos[k + 2] = z;
    sky.vel[k] = vx; sky.vel[k + 1] = vy; sky.vel[k + 2] = vz;
    sky.base[k] = c[0]; sky.base[k + 1] = c[1]; sky.base[k + 2] = c[2];
    sky.life[i] = sky.max[i] = life;
  }
  function skyBurst(x, y, z, c, n) {
    const c2 = Math.random() < 0.5 ? c : pick(FW_COLORS);
    for (let j = 0; j < n; j++) {
      // 구 모양으로 고르게 퍼지게
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      const sp = rand(28, 40);
      skySpark(x, y, z, Math.cos(a) * r * sp, u * sp + 4, Math.sin(a) * r * sp, rand(1.3, 2.2), j % 3 ? c : c2);
    }
    for (let j = 0; j < 14; j++) skySpark(x, y, z, rand(-6, 6), rand(-6, 6), rand(-6, 6), rand(0.3, 0.6), [1, 1, 1]);
  }
  const SKY_P = { x: 0, z: 0, yaw: 0 };
  // 플레이어 앞쪽 하늘에서 불꽃놀이 시작
  const SKY_DIR = new THREE.Vector3();
  const SKY_TD = 1500;                    // 글자는 아주 먼 하늘 (불꽃보다 훨씬 뒤)
  const SKY_FD = 420;                     // 불꽃이 터지는 거리
  // 카메라 기준, 화면 위쪽 하늘에 오도록 글자 높이 계산
  function skyTextY(cam) {
    cam.getWorldDirection(SKY_DIR);
    const pitch = Math.asin(clamp(SKY_DIR.y, -1, 1));
    const vHalf = THREE.MathUtils.degToRad(cam.fov / 2);
    return cam.position.y + SKY_TD * Math.tan(pitch + vHalf * 0.6);
  }
  function skyShow(c) {
    // 그 플레이어 카메라가 보는 방향 정면 하늘에 띄움
    const cam = cameras[Math.max(0, game.humans.indexOf(c))] || cameras[0];
    cam.getWorldDirection(SKY_DIR);
    SKY_DIR.y = 0;
    if (SKY_DIR.lengthSq() < 1e-4) { Track.pose(c.s, c.x, SKY_P); SKY_DIR.set(-Math.sin(SKY_P.yaw), 0, -Math.cos(SKY_P.yaw)); }
    SKY_DIR.normalize();
    const fx = SKY_DIR.x, fz = SKY_DIR.z;                        // 보는 방향
    const rx = -fz, rz = fx;                                     // 오른쪽
    const cx = cam.position.x + fx * SKY_FD, cz = cam.position.z + fz * SKY_FD;
    // 먼 하늘에 크게: 화면 폭의 대부분을 채우되(세로 화면·2인 분할도) 잘리지 않게
    const hHalf = Math.atan(Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * cam.aspect);
    sky.textW = Math.min(SKY_TD * 1.1, 2 * SKY_TD * Math.tan(hHalf) * 0.94);
    const spread = Math.min(150, 2 * SKY_FD * Math.tan(hHalf) * 0.42);
    const times = [0.55, 0.85, 1.15, 1.5, 1.9, 2.3];
    times.forEach((t, k) => {
      const off = (k % 2 ? 1 : -1) * rand(spread * 0.3, spread) * (k < 2 ? 0.6 : 1);
      sky.rockets.push({ x: cx + rx * off, z: cz + rz * off, y: 0, vy: 0, top: rand(110, 170), launchAt: t - 0.5, burstAt: t, col: pick(FW_COLORS), done: false, flying: false });
    });
    // 타임어택: 멀리 떠 있는 달 위로 글자가 떠오름
    const moon = game.mode === 'timeattack';
    if (moon) sky.textW = Math.min(470, 2 * 1140 * Math.tan(hHalf) * 0.8);   // 달 지름(300)보다 조금 넓게
    sky.shows.push({ t: 0, x: cam.position.x + fx * SKY_TD, z: cam.position.z + fz * SKY_TD, y: skyTextY(cam), cam, moon });
    Sound.fireworks(times);
  }
  function clearSky() {
    sky.rockets.length = 0; sky.shows.length = 0;
    for (let i = 0; i < SKY_N; i++) { sky.life[i] = 0; sky.pos[i * 3 + 1] = -5000; }
    skyText.visible = false;
    skyGeo.attributes.position.needsUpdate = true;
  }
  function updateSky(dt) {
    // 로켓: 위로 솟구치며 꼬리 → 목표 높이에서 펑
    for (let i = sky.rockets.length - 1; i >= 0; i--) {
      const r = sky.rockets[i];
      r.launchAt -= dt; r.burstAt -= dt;
      if (r.launchAt > 0) continue;
      if (!r.flying) { r.flying = true; r.y = 0; r.vy = r.top / 0.5; }
      r.y = Math.min(r.top, r.y + r.vy * dt);
      skySpark(r.x + rand(-0.6, 0.6), r.y, r.z + rand(-0.6, 0.6), rand(-1, 1), rand(-8, -3), rand(-1, 1), 0.45, [1, 0.8, 0.5]);
      if (r.burstAt <= 0) { skyBurst(r.x, r.top, r.z, r.col, 120); sky.rockets.splice(i, 1); }
    }
    // 불꽃 입자
    let any = false;
    for (let i = 0; i < SKY_N; i++) {
      const k = i * 3;
      if (sky.life[i] <= 0) {
        if (sky.pos[k + 1] > -4000) { sky.pos[k + 1] = -5000; sky.col[k] = sky.col[k + 1] = sky.col[k + 2] = 0; any = true; }
        continue;
      }
      any = true;
      sky.life[i] -= dt;
      const drag = 1 - 1.1 * dt;
      sky.vel[k] *= drag; sky.vel[k + 1] = sky.vel[k + 1] * drag - 7 * dt; sky.vel[k + 2] *= drag;
      sky.pos[k] += sky.vel[k] * dt; sky.pos[k + 1] += sky.vel[k + 1] * dt; sky.pos[k + 2] += sky.vel[k + 2] * dt;
      const f = Math.max(0, sky.life[i] / sky.max[i]);
      const tw = f < 0.35 ? (Math.random() < 0.5 ? 0.3 : 1) : 1;          // 사라질 때 반짝반짝
      const b = Math.pow(f, 1.3) * tw;
      sky.col[k] = sky.base[k] * b; sky.col[k + 1] = sky.base[k + 1] * b; sky.col[k + 2] = sky.base[k + 2] * b;
    }
    if (any) { skyGeo.attributes.position.needsUpdate = true; skyGeo.attributes.color.needsUpdate = true; }
    // 하늘 글자: 아래에서 떠오름 → 잠시 머묾 → 위로 흩어지며 천천히 사라짐
    const show = sky.shows[sky.shows.length - 1];
    if (show) {
      show.t += dt;
      const t = show.t - 0.8;
      // 먼 하늘에서 천천히 떠오름 → 머묾 → 더 높이 올라가며 그라데이션으로 사라짐
      const RU = SKY_TD / 300;
      let op = 0, rise = -18 * RU, sc = 1;
      if (t > 0 && t < 1.2) { const e = t / 1.2; op = e * e * (3 - 2 * e); rise = -18 * RU * (1 - e) * (1 - e); sc = 0.94 + 0.06 * e; }
      else if (t >= 1.2 && t < 2.8) { op = 1; rise = 0; }
      else if (t >= 2.8 && t < 5) { const e = (t - 2.8) / 2.2; op = 1 - e * e * (3 - 2 * e); rise = 10 * RU * e; sc = 1 + 0.06 * e; }
      op *= 0.92;
      skyText.visible = t > 0 && t < 5;
      skyText.material.opacity = op;
      // 차가 커브를 돌아도 글자가 화면 가운데 하늘에 머물도록 카메라 앞쪽을 부드럽게 따라감
      show.cam.getWorldDirection(SKY_DIR); SKY_DIR.y = 0;
      if (show.moon) {
        // 달(하늘 그룹: 카메라 x·z 기준 (0, 80, -1150), 지름 300) 바로 앞에서, 달 속에서 솟아올라 달 위에 머묾
        const th = (sky.textW || 640) * 0.25;
        const top = 80 + 150 + th * 0.5 + 12;
        let y = top;
        if (t > 0 && t < 1.4) { const e = t / 1.4; y = 80 + (top - 80) * (1 - (1 - e) * (1 - e) * (1 - e)); }
        else if (t >= 2.8) y = top + 40 * Math.min(1, (t - 2.8) / 2.2);
        show.x = show.cam.position.x; show.z = show.cam.position.z - 1140; show.y = y; rise = 0;
      } else if (SKY_DIR.lengthSq() > 1e-4) {
        SKY_DIR.normalize();
        const k = 1 - Math.exp(-4 * dt);
        show.x += (show.cam.position.x + SKY_DIR.x * SKY_TD - show.x) * k;
        show.z += (show.cam.position.z + SKY_DIR.z * SKY_TD - show.z) * k;
        show.y += (skyTextY(show.cam) - show.y) * k;
      }
      skyText.position.set(show.x, show.y + rise, show.z);
      const tw = sky.textW || 1200;
      skyText.scale.set(tw * sc, tw * 0.25 * sc, 1);
      if (t >= 5) sky.shows.length = 0;
    }
  }

  // ---------- 2인 도착 대결 결승선 ----------
  const finishGate = new THREE.Group();
  {
    const checker = canvasTexture(256, 32, (c, w, h) => {
      const n = 16, sq = w / n;
      for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) { c.fillStyle = (i + j) % 2 ? '#111' : '#fff'; c.fillRect(i * sq, j * (h / 2), sq, h / 2); }
    });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_HALF * 2, 3), new THREE.MeshStandardMaterial({ map: checker, roughness: 0.6 }));
    line.rotation.x = -Math.PI / 2; line.position.y = 0.04;
    finishGate.add(line);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x23233a, metalness: 0.6, roughness: 0.4 });
    finishGate.add(box(0.7, 8, 0.7, poleMat, -(ROAD_HALF + 1.2), 4, 0));
    finishGate.add(box(0.7, 8, 0.7, poleMat, ROAD_HALF + 1.2, 4, 0));
    const signTex = canvasTexture(1024, 128, (c, w, h) => {
      const gr = c.createLinearGradient(0, 0, w, 0);
      gr.addColorStop(0, '#ff3d7f'); gr.addColorStop(0.5, '#b56bff'); gr.addColorStop(1, '#3df2ff');
      c.fillStyle = gr; c.fillRect(0, 0, w, h);
      c.fillStyle = '#fff'; c.font = 'italic 900 80px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('🏁  FINISH  🏁', w / 2, h / 2 + 4);
    });
    const sign = new THREE.Mesh(new THREE.BoxGeometry((ROAD_HALF + 1.6) * 2, 1.8, 0.4), new THREE.MeshBasicMaterial({ map: signTex }));
    sign.position.y = 8;
    finishGate.add(sign);
    finishGate.position.set(0, 0, -VS_DIST);
    finishGate.visible = false;
    scene.add(finishGate);
  }

  // ===============================================================
  //  게임 상태
  // ===============================================================
  const game = {
    mode: 'normal', track: 'highway', state: 'menu', pausedFrom: null,
    humans: [], raceCars: [], timed: false, timeLimit: 0, timeLeft: 0, elapsed: 0,
    level: 1, levelTime: 20, nextSpawnS: 0, countT: 0, countN: 0, endT: 0, readyAt: 0,
    menuT: 0, warnSec: 99, endReason: ''
  };

  const isSplit = () => game.humans.length === 2 && game.state !== 'menu';
  const wrapDs = (d) => {
    if (game.track !== 'circuit') return d;
    d = ((d % Track.L) + Track.L) % Track.L;
    return d > Track.L / 2 ? d - Track.L : d;
  };

  // 차량의 월드 좌표
  const TMP = { x: 0, z: 0, yaw: 0 };
  function carWorld(c, dx, ds, out) {
    if (game.track === 'circuit') {
      Track.pose(c.s + (ds || 0), c.x + (dx || 0), out);
    } else {
      out.x = c.x + (dx || 0); out.z = -(c.s + (ds || 0)); out.yaw = 0;
    }
    return out;
  }

  function showScreen(name) {
    ui.screenStart.classList.toggle('show', name === 'start');
    ui.screenPause.classList.toggle('show', name === 'pause');
    ui.screenResult.classList.toggle('show', name === 'result');
  }

  function setTrack(t) {
    game.track = t;
    hwGroup.visible = t === 'highway';
    ccGroup.visible = t === 'circuit';
    scene.fog.near = t === 'circuit' ? 120 : 70;
    scene.fog.far = t === 'circuit' ? 750 : 340;
  }

  function resetCar(c, s, x, speed) {
    Object.assign(c, {
      s, x, vx: 0, speed: speed || 0, stun: 0, invuln: 0, spinA: 0, spinRate: 0, yawVis: 0, rollVis: 0,
      score: 0, dodged: 0, combo: 0, maxCombo: 0, crashes: 0, topSpeed: 0, distance: 0,
      lapIdx: Math.floor(s / Track.L), lapStart: 0, bestLap: 0, lastLap: 0, rank: 1, prevRank: 1, finalS: null, finished: false, finishT: 0, finishPos: 0,
      accelOn: false, brakeOn: false, kbSteer: 0, scrapeT: 0,
      missiles: missileMax(), mShots: 0, rams: 0, ramCD: 0, mHits: 0, mKills: 0, slowT: 0, slowBy: null, fireCD: 0, smokeT: 0
    });
    c.mesh.visible = true;
    c.mesh.rotation.set(0, 0, 0);
    c.mesh.userData.body.rotation.set(0, 0, 0);
    c.mesh.userData.body.visible = true;
  }

  // ---------- 게임 시작 ----------
  function startGame(mode) {
    mode = mode || settings.mode;
    Sound.init();
    hideModal();
    closeSoundPop();
    game.mode = mode;
    const nH = mode === 'versus' ? 2 : mode === 'race' ? settings.raceP : 1;
    setTrack(MODES[mode].track);
    clearTraffic();
    clearParticles();
    game.humans = players.slice(0, nH);
    players.forEach((p, i) => { p.mesh.visible = i < nH; });
    aiCars.forEach((a) => { a.mesh.visible = false; });
    game.vsFinish = mode === 'versus' && settings.vsType === 'finish';
    game.timed = mode !== 'normal' && !game.vsFinish;
    game.winner = null;
    clearMissiles();
    clearSky();
    finishGate.visible = game.vsFinish;
    game.laps = mode === 'race' && settings.raceType === 'laps';
    game.finishCount = 0;
    game.timeLimit = mode === 'race' ? (game.laps ? RACE_LAP_TIME : RACE_TIME) : settings.timeMin * 60;
    game.timeLeft = game.timeLimit;
    game.levelTime = (mode === 'normal' ? 20 : game.vsFinish ? 14 : Math.max(10, game.timeLimit / 9)) * diff().level;
    game.level = 1;
    game.elapsed = 0;
    game.warnSec = 11;
    game.endReason = '';
    game.readyAt = 0;

    if (game.track === 'highway') {
      game.humans.forEach((h, i) => resetCar(h, 0, nH === 2 ? (i ? 1.8 : -1.8) : 0, 14));
      game.raceCars = [];
    } else {
      // 출발 그리드 (2열 × 4줄, 엇갈림)
      const slots = [];
      for (let k = 0; k < RACE_CARS; k++) {
        const row = Math.floor(k / 2), col = k % 2;
        slots.push({ s: -5 - row * 9 - col * 4.5, x: col ? 3.6 : -3.6 });
      }
      const humanSlots = nH === 2 ? [4, 5] : [5];
      const skills = [1.0, 0.985, 0.97, 0.955, 0.94, 0.925, 0.91].sort(() => Math.random() - 0.5);
      game.raceCars = [];
      let ai = 0;
      for (let k = 0; k < RACE_CARS; k++) {
        const hIdx = humanSlots.indexOf(k);
        let c;
        if (hIdx >= 0) c = game.humans[hIdx];
        else {
          c = aiCars[ai];
          c.aiMax = RACE_VMAX * skills[ai] * diff().ai;
          c.aiPref = rand(-4, 4);
          c.aiPrefT = rand(2, 6);
          ai++;
        }
        resetCar(c, slots[k].s, slots[k].x, 0);
        game.raceCars.push(c);
      }
    }
    game.humans.forEach((h) => computeCamTarget(h, h.cam.pos, h.cam.look));
    game.state = 'countdown';
    game.countT = 0;
    game.countN = 4;
    ui.countdown.classList.remove('tick');
    showScreen(null);
    refreshModeUI();
    game.humans.forEach((h) => ctrlSend(h.pIndex, 'G'));
  }

  function beginRace() {
    game.state = 'playing';
    game.elapsed = 0;
    if (game.track === 'highway') {
      for (const h of game.humans) h.speed = Math.max(h.speed, cruiseSpeed(1) * 0.8);
      game.nextSpawnS = leadS() + 110;
    } else {
      for (const c of game.raceCars) c.lapStart = 0;
    }
  }

  function leadS() { let m = -Infinity; for (const h of game.humans) m = Math.max(m, h.s); return m; }
  function trailS() { let m = Infinity; for (const h of game.humans) m = Math.min(m, h.s); return m; }

  function pauseGame(reason) {
    if (game.state !== 'playing' && game.state !== 'countdown') return;
    game.pausedFrom = game.state;
    game.state = 'paused';
    ui.pauseReason.textContent = reason || '';
    showScreen('pause');
    Sound.duck = true; Sound.applyVolumes();
  }
  function resumeGame() {
    if (game.state !== 'paused') return;
    Sound.init();
    game.state = game.pausedFrom || 'playing';
    showScreen(null);
    Sound.duck = false; Sound.applyVolumes();
    game.humans.forEach((h) => ctrlSend(h.pIndex, h.stun > 0 ? 'X' : 'G'));
  }

  function goMenu() {
    clearMissiles();
    clearSky();
    finishGate.visible = false;
    clearTraffic();
    clearParticles();
    aiCars.forEach((a) => { a.mesh.visible = false; });
    players[1].mesh.visible = false;
    game.humans = [players[0]];
    game.raceCars = [];
    setTrack('highway');
    resetCar(players[0], 0, 0, 20);
    game.state = 'menu';
    Sound.duck = false; Sound.applyVolumes();
    showScreen('start');
    refreshModeUI();
    selectMode(settings.mode);
    ctrls.forEach((c) => c.send('V'));
  }

  // ---------- 충돌 / 종료 ----------
  function hitTraffic(h, o) {
    burst(lerp(h.x, o.x, 0.5), 0.8, -(h.s + o.s) / 2, game.mode === 'normal' ? 90 : 50, 1);
    h.cam.shake = 1.2;
    h.spinRate = (h.x < o.x ? -1 : 1) * rand(5, 8);
    h.combo = 0;
    h.crashes++;
    ctrlSend(h.pIndex, 'X');
    if (game.mode === 'normal') {
      h.stun = 999;
      Sound.crash(false);
      flashScreen();
      endGame('crash', 1.4);
    } else {
      h.stun = 1.25;
      h.speed *= 0.3;
      Sound.crash(true);
      popup('충돌! 콤보 초기화', 'bad', h.pIndex);
      if (game.humans.length === 1) flashScreen();
      o.dead = true;          // 부딪힌 차량은 치워서 연속 충돌을 막는다
    }
  }

  function endGame(reason, delay) {
    if (game.state !== 'playing') return;
    game.state = 'ending';
    game.endReason = reason;
    game.endT = delay;
    if (reason === 'arrive') {
      banner('🏁 ' + game.winner.name + ' 도착!');
      Sound.fanfare();
      game.humans.forEach((h) => ctrlSend(h.pIndex, h === game.winner ? 'V' : 'X'));
    }
    if (reason === 'finish') {
      for (const c of game.raceCars) c.finalS = c.s;
      banner('🏁 FINISH!');
      Sound.fanfare();
      game.humans.forEach((h) => ctrlSend(h.pIndex, 'V'));
    }
    if (reason === 'time') {
      for (const c of game.raceCars) c.finalS = c.s;   // 결승 순간의 순위 고정
      banner(game.mode === 'race' && !game.laps ? '🏁 FINISH!' : '⏱ TIME UP!');
      Sound.fanfare();
      game.humans.forEach((h) => ctrlSend(h.pIndex, 'V'));
    }
  }

  // ---------- 결과 ----------
  function statGrid(items) {
    return '<div class="result-grid">' + items.map((it) => '<div><span>' + it[0] + '</span><b>' + it[1] + '</b></div>').join('') + '</div>';
  }
  function showResults() {
    game.state = 'results';
    game.readyAt = nowMs() + 800;
    const m = game.mode;
    let title = '', sub = '', body = '', record = false, cls = 'win';
    if (m === 'normal' || m === 'timeattack') {
      const h = game.humans[0];
      const score = Math.floor(h.score);
      const key = m === 'normal' ? 'best' : 'best_ta' + settings.timeMin;
      const prev = Number(store.get(key, 0)) || 0;
      if (score > prev) { store.set(key, score); record = true; }
      title = m === 'normal' ? '충돌!' : '⏱ TIME UP!';
      cls = m === 'normal' ? 'crash' : 'win';
      sub = m === 'timeattack' ? settings.timeMin + '분 타임어택 결과' : '';
      body = statGrid([
        ['점수', fmtNum(score)], ['최고 점수', fmtNum(Math.max(prev, score))],
        ['주행 거리', fmtNum(h.distance) + ' m'], ['최고 속도', Math.round(h.topSpeed * 3.6) + ' km/h'],
        ['피한 장애물', h.dodged], [m === 'normal' ? '도달 레벨' : '충돌 횟수', m === 'normal' ? game.level : h.crashes],
        ['최대 콤보', h.maxCombo], ['주행 시간', fmtTime(game.elapsed)]
      ]);
    } else if (m === 'versus') {
      const a = game.humans[0], b = game.humans[1];
      const sa = Math.floor(a.score), sb = Math.floor(b.score);
      const row = (name, va, vb, fmt, higher) => {
        const wa = higher ? va > vb : va < vb, wb = higher ? vb > va : vb < va;
        return '<tr><td>' + name + '</td><td class="' + (wa ? 'win' : '') + '">' + fmt(va) + '</td><td class="' + (wb ? 'win' : '') + '">' + fmt(vb) + '</td></tr>';
      };
      const missileRows = row('🎯 미사일 명중', a.mHits, b.mHits, String, true) +
        row('💥 장애물 격파', a.mKills, b.mKills, String, true) +
        row('🚀 사용한 미사일', a.mShots, b.mShots, (v) => v + ' / ' + mstr(missileMax()), false);
      if (game.vsFinish) {
        const w = game.winner;
        title = w ? '🏆 ' + w.name + ' 승리!' : '무승부!';
        sub = (VS_DIST / 1000) + 'km 도착 대결 · 먼저 도착한 사람이 이겨요';
        const res = (c) => (c.finished ? '🏁 ' + fmtLap(c.finishT) : '남은 ' + fmtNum(Math.max(0, VS_DIST - c.s)) + ' m');
        const ra = a === w ? 'win' : '', rb = b === w ? 'win' : '';
        body = '<table class="vs-table"><tr><th></th><th class="p1">P1</th><th class="p2">P2</th></tr>' +
          '<tr><td>결과</td><td class="' + ra + '">' + res(a) + '</td><td class="' + rb + '">' + res(b) + '</td></tr>' +
          missileRows +
          row('충돌 횟수', a.crashes, b.crashes, String, false) +
          row('최고 속도', Math.round(a.topSpeed * 3.6), Math.round(b.topSpeed * 3.6), (v) => v + ' km/h', true) +
          '</table>';
        ui.resTitle.textContent = title;
      } else {
      title = sa === sb ? '무승부!' : (sa > sb ? '🏆 P1 승리!' : '🏆 P2 승리!');
      sub = settings.timeMin + '분 점수 대결 · 점수가 높은 사람이 이겨요';
      body = '<table class="vs-table"><tr><th></th><th class="p1">P1</th><th class="p2">P2</th></tr>' +
        row('점수', sa, sb, fmtNum, true) + row('💥 뒤에서 추돌 (+' + RAM_POINTS + ')', a.rams, b.rams, String, true) + missileRows +
        row('주행 거리', a.distance, b.distance, (v) => fmtNum(v) + ' m', true) +
        row('피한 장애물', a.dodged, b.dodged, String, true) +
        row('충돌 횟수', a.crashes, b.crashes, String, false) +
        row('최대 콤보', a.maxCombo, b.maxCombo, String, true) +
        row('최고 속도', Math.round(a.topSpeed * 3.6), Math.round(b.topSpeed * 3.6), (v) => v + ' km/h', true) +
        '</table>';
      }
    } else {
      const sv = (c) => (c.finalS !== null ? c.finalS : c.s);
      const order = game.raceCars.slice().sort(raceCmp);
      const humans = game.humans;
      if (humans.length === 1) {
        const r = order.indexOf(humans[0]) + 1;
        title = r === 1 ? '🏆 우승!' : (game.laps && !humans[0].finished ? '⏱ 시간 초과 · ' + r + '위' : r + '위로 완주!');
        cls = r <= 3 ? 'win' : '';
      } else {
        const r1 = order.indexOf(humans[0]) + 1, r2 = order.indexOf(humans[1]) + 1;
        title = r1 < r2 ? '🏆 P1 승리!' : '🏆 P2 승리!';
        sub = 'P1 ' + r1 + '위 · P2 ' + r2 + '위';
      }
      if (!sub) sub = game.laps ? RACE_LAPS + '바퀴 완주 레이스 · 먼저 들어온 차가 우승 (제한 ' + fmtTime(RACE_LAP_TIME) + ')'
        : '2분 경기장 레이스 · 가장 멀리 달린 차가 우승';
      if (game.laps) {
        const fin = humans.filter((h) => h.finished).map((h) => h.finishT);
        if (fin.length) {
          const prevF = Number(store.get('bestFinish', 0)) || 0;
          const nowF = Math.min.apply(null, fin);
          if (!prevF || nowF < prevF) { store.set('bestFinish', nowF); record = true; }
        }
      }
      const bestLapPrev = Number(store.get('bestLap', 0)) || 0;
      let bestLapNow = bestLapPrev;
      humans.forEach((h) => { if (h.bestLap && (!bestLapNow || h.bestLap < bestLapNow)) bestLapNow = h.bestLap; });
      if (bestLapNow && bestLapNow !== bestLapPrev) { store.set('bestLap', bestLapNow); record = true; }
      const bestRankPrev = Number(store.get('bestRank', 99)) || 99;
      const myBest = Math.min.apply(null, humans.map((h) => order.indexOf(h) + 1));
      if (myBest < bestRankPrev) store.set('bestRank', myBest);
      body = '<table class="rank-table">' + order.map((c, i) => {
        const rc = c === humans[0] ? 'me' : c === humans[1] ? 'me2' : '';
        return '<tr class="' + rc + '"><td>' + (i + 1) + '</td><td><span class="sw" style="background:' + c.css + '"></span>' +
          (c.isHuman ? c.name + ' (플레이어)' : c.name) + '</td><td>' + (c.finished ? '🏁 ' + fmtLap(c.finishT) : game.laps ? Math.min(RACE_LAPS, Math.max(0, sv(c)) / Track.L).toFixed(2) + ' / ' + RACE_LAPS + ' 랩' : (Math.max(0, sv(c)) / Track.L).toFixed(2) + ' 랩') + '</td><td>' +
          (c.bestLap ? '최고 ' + fmtLap(c.bestLap) : '') + '</td></tr>';
      }).join('') + '</table>';
    }
    ui.resTitle.textContent = title;
    ui.resTitle.className = cls;
    ui.resSub.textContent = sub;
    ui.resRecord.hidden = !record;
    ui.resBody.innerHTML = body;
    showScreen('result');
    if (record || cls === 'win') Sound.levelUp();
  }

  // ---------- 고속도로 장애물 ----------
  function spawnRow(atS) {
    const lv = game.level;
    const occupied = new Set();
    for (const o of traffic) if (Math.abs(o.s - atS) < 28) occupied.add(o.lane);
    const maxBlocked = lv >= 6 ? 3 : 2;
    let want = 1;
    if (Math.random() < 0.25 + lv * 0.06) want++;
    if (lv >= 6 && Math.random() < 0.15 + (lv - 6) * 0.06) want++;
    if (game.humans.length === 2 && Math.random() < 0.3) want++;
    const free = [0, 1, 2, 3].filter((l) => !occupied.has(l)).sort(() => Math.random() - 0.5);
    const n = Math.min(want, maxBlocked - occupied.size, free.length - 1);
    for (let i = 0; i < n; i++) {
      const lane = free[i];
      const r = Math.random();
      const type = r < 0.12 + lv * 0.012 ? 'barrier' : r < 0.36 ? 'truck' : 'sedan';
      const o = acquire(type);
      o.lane = lane;
      o.x = laneX(lane) + (type === 'barrier' ? 0 : rand(-0.25, 0.25));
      o.s = atS + rand(0, 14);
      o.baseSpeed = o.speed = type === 'barrier' ? 0 : LANE_SPEED[lane] * (0.9 + lv * 0.06) + rand(-0.8, 0.8);
      if (o.mesh.userData.paint) o.mesh.userData.paint.color.setHex(type === 'truck' ? pick([0xf2f2f7, 0x2e6bd8, 0xc0392b, 0x16a085]) : pick(TRAFFIC_COLORS));
      o.mesh.position.set(o.x, 0, -o.s);
    }
  }
  const nextGap = () => (Math.max(15, 46 - game.level * 3) + rand(0, 22) - (game.humans.length === 2 ? 4 : 0)) * diff().gap;

  function updateTraffic(dt, live) {
    // 같은 차선의 앞차보다 빠르면 속도를 맞춰 겹치지 않게 함
    for (const o of traffic) {
      if (o.type === 'barrier') continue;
      o.speed = o.baseSpeed;
      for (const l of traffic) {
        if (l === o || l.lane !== o.lane) continue;
        const gap = l.s - o.s;
        if (gap > 0 && gap < o.hl + l.hl + 5 && l.speed < o.speed) o.speed = l.speed;
      }
    }
    const minS = trailS(), maxS = leadS();
    for (let i = traffic.length - 1; i >= 0; i--) {
      const o = traffic[i];
      o.s += o.speed * dt;
      o.mesh.position.set(o.x, 0, -o.s);
      const ud = o.mesh.userData;
      for (const w of ud.wheels) w.rotation.x -= o.speed * dt / 0.4;
      if (ud.lights) {
        o.blinkT += dt;
        const on = (o.blinkT % 0.6) < 0.3;
        ud.lights[0].visible = on; ud.lights[1].visible = !on;
        ud.glow.material.opacity = 0.5 + (on ? 0.3 : 0);
      }
      if (live) {
        for (const h of game.humans) {
          if (o.dead) break;
          if (h.stun <= 0 && h.invuln <= 0 &&
              Math.abs(o.x - h.x) < o.hw + h.hw && Math.abs(o.s - h.s) < o.hl + h.hl) {
            hitTraffic(h, o);
            if (game.state !== 'playing') return;
            continue;
          }
          if (!o.passed[h.pIndex] && h.s - h.hl > o.s + o.hl) {
            o.passed[h.pIndex] = true;
            if (h.stun > 0) continue;
            h.dodged++;
            h.combo++;
            h.maxCombo = Math.max(h.maxCombo, h.combo);
            const mult = 1 + Math.min(h.combo, 20) * 0.05;
            const pts = Math.round(10 * game.level * mult);
            const gap = Math.abs(o.x - h.x) - (o.hw + h.hw);
            if (gap < 0.75) {
              const bonus = Math.round(30 * game.level * mult);
              h.score += pts + bonus;
              popup('아슬아슬! +' + (pts + bonus), 'near', h.pIndex);
              Sound.near();
            } else {
              h.score += pts;
              popup('+' + pts, '', h.pIndex);
              Sound.pass();
            }
          }
        }
      }
      if (o.dead) {
        burst(o.x, 0.8, -o.s, 20, 0.7);
        release(o);
        traffic.splice(i, 1);
        continue;
      }
      if (o.s < minS - 45 || o.s > maxS + 520) {
        release(o);
        traffic.splice(i, 1);
      }
    }
  }

  // ---------- 차량 주행 (공통) ----------
  const NO_INPUT = { steer: 0, accel: false, brake: false, stop: true };
  function driveCar(c, inp, dt) {
    const circuit = game.track === 'circuit';
    if (c.stun > 0) {
      c.stun -= dt;
      if (c.stun <= 0) {
        c.stun = 0;
        c.invuln = 1.6;
        if (c.isHuman && game.state === 'playing') ctrlSend(c.pIndex, 'G');
      }
    } else if (c.invuln > 0) {
      c.invuln = Math.max(0, c.invuln - dt);
    }
    const stunned = c.stun > 0;
    let steer = inp.steer || 0;
    const accel = !stunned && !inp.stop && inp.accel;
    const brake = !stunned && !inp.stop && inp.brake;
    if (stunned || inp.stop) steer = 0;
    c.accelOn = !!(accel && !brake);
    c.brakeOn = !!brake;

    // 앞뒤 속도
    if (stunned) c.speed = Math.max(c.stun > 50 ? 0 : 4, c.speed - 30 * dt);
    else if (inp.target !== undefined) c.speed += clamp(inp.target - c.speed, -20 * dt, 11 * dt);
    else if (inp.stop) c.speed = Math.max(0, c.speed - (circuit ? 6 : 10) * dt);
    else {
      const vmax = circuit ? RACE_VMAX : maxSpeed(game.level);
      const cruise = circuit ? RACE_VMAX * 0.72 : cruiseSpeed(game.level);
      const minV = circuit ? 0 : MIN_SPEED;
      if (brake) c.speed -= 30 * dt;
      else if (accel) c.speed += (circuit ? 12 : 13) * dt;
      else c.speed += clamp(cruise - c.speed, -7 * dt, 8 * dt);
      c.speed = clamp(c.speed, minV, vmax);
    }

    // 좌우 이동
    const latMax = 10 + c.speed * 0.12;
    c.vx += (steer * latMax - c.vx) * Math.min(1, dt * 7);
    if (circuit) c.vx -= DRIFT * c.speed * c.speed * Track.curv(c.s) * dt;   // 커브 원심력
    c.x += c.vx * dt;
    if (circuit) {
      const lim = TRACK_HW + 1.4 - c.hw;
      if (Math.abs(c.x) > lim) {
        const sg = Math.sign(c.x);
        c.x = sg * lim;
        if (c.vx * sg > 0) c.vx = -sg * Math.min(3, Math.abs(c.vx) * 0.35);
        c.speed *= 1 - 1.3 * dt;
        c.scrapeT -= dt;
        if (c.scrapeT <= 0 && c.speed > 8) {
          c.scrapeT = 0.08;
          const w = carWorld(c, sg * c.hw, 0, TMP);
          burst(w.x, 0.5, w.z, 3, 0.45);
          if (c.isHuman) Sound.scrape();
        }
      } else if (Math.abs(c.x) + c.hw > TRACK_HW + 0.2) {
        c.speed *= 1 - 0.25 * dt;           // 연석 위 덜컹
      }
    } else {
      const lim = ROAD_HALF + SHOULDER * 0.6 - c.hw;
      if (c.x > lim) { c.x = lim; c.vx = Math.min(0, c.vx); }
      if (c.x < -lim) { c.x = -lim; c.vx = Math.max(0, c.vx); }
    }
    // 미사일에 맞은 차: SLOW_TIME초 동안 상대 속도의 절반까지만
    if (c.slowT > 0) {
      c.slowT -= dt;
      const cap = Math.max(MIN_SPEED * 0.5, (c.slowBy ? c.slowBy.speed : c.speed) * 0.5);
      if (c.speed > cap) c.speed += (cap - c.speed) * Math.min(1, dt * 6);
      c.smokeT -= dt;
      if (c.smokeT <= 0) { c.smokeT = 0.12; const w = carWorld(c, 0, -1.5, TMP); burst(w.x, 0.9, w.z, 2, 0.35); }
      if (c.slowT <= 0) {
        c.slowT = 0; c.slowBy = null;
        if (c.isHuman && game.state === 'playing') { popup('복귀!', 'near', c.pIndex); ctrlSend(c.pIndex, 'G'); }
      }
    }
    if (c.fireCD > 0) c.fireCD -= dt;
    if (c.ramCD > 0) c.ramCD -= dt;
    c.s += c.speed * dt;
    c.distance += c.speed * dt;
    c.topSpeed = Math.max(c.topSpeed, c.speed);
  }

  // ---------- 차끼리 밀어내기 (일정 범위 안에서 부드럽게) ----------
  function resolveContacts(cars) {
    for (let i = 0; i < cars.length; i++) {
      for (let j = i + 1; j < cars.length; j++) {
        const a = cars[i], b = cars[j];
        const ds = wrapDs(b.s - a.s), dx = b.x - a.x;
        const sx = a.hw + b.hw, ss = a.hl + b.hl;
        if (Math.abs(dx) >= sx || Math.abs(ds) >= ss) continue;
        const px = sx - Math.abs(dx), ps = ss - Math.abs(ds);
        if (px / sx < ps / ss) {
          // 옆으로 닿음 → 좌우로 밀어냄 (밀리는 속도는 최대 3.2 m/s로 제한)
          const dir = dx >= 0 ? 1 : -1;
          const push = px / 2 + 0.02;
          a.x -= dir * push; b.x += dir * push;
          const closing = (a.vx - b.vx) * dir;
          const imp = clamp(Math.max(0, closing) * 0.55 + 1.2, 0, 3.2);
          a.vx = clamp(a.vx - dir * imp, -7, 7);
          b.vx = clamp(b.vx + dir * imp, -7, 7);
        } else {
          // 앞뒤로 닿음 → 뒤차는 느려지고 앞차는 살짝 밀림
          const front = ds >= 0 ? b : a, back = ds >= 0 ? a : b;
          back.s -= ps / 2 + 0.02; front.s += ps / 2 + 0.02;
          // 2인 점수 대결: 상대를 뒤에서 들이받으면 +200점 (1초에 한 번)
          if (game.mode === 'versus' && !game.vsFinish && game.state === 'playing' &&
              back.isHuman && front.isHuman && back.speed > front.speed + 1 && back.ramCD <= 0) {
            back.ramCD = 1;
            back.rams++;
            back.score += RAM_POINTS;
            popup('💥 추돌 +' + RAM_POINTS, 'near', back.pIndex);
            popup('뒤에서 받혔다!', 'bad', front.pIndex);
          }
          if (back.speed > front.speed) {
            const dv = back.speed - front.speed;
            back.speed -= dv * 0.6;
            front.speed += dv * 0.3;
          }
        }
        if (a.isHuman || b.isHuman) {
          const w = carWorld(a, dx / 2, ds / 2, TMP);
          burst(w.x, 0.7, w.z, 4, 0.5);
          Sound.bump();
          if (a.isHuman) a.cam.shake = Math.max(a.cam.shake, 0.2);
          if (b.isHuman) b.cam.shake = Math.max(b.cam.shake, 0.2);
        }
      }
    }
  }

  // ---------- 레이스 AI ----------
  function aiInput(c, dt) {
    const latMax = 10 + 0.12 * c.speed;
    let kMax = 0;
    for (let d = 5; d <= 85; d += 10) kMax = Math.max(kMax, Math.abs(Track.curv(c.s + d)));
    const D = diff();
    const cornerV = kMax > 1e-4 ? Math.sqrt((D.corner * latMax * 7) / (DRIFT * kMax)) : 999;
    let band = 1;
    if (game.humans.length && game.state === 'playing') {
      const lead = c.s - leadS();
      if (lead > D.aheadFrom) band = D.aheadSlow;                     // 너무 앞서면 기다려 줌
      else if (-lead > D.catchFrom)                                    // 뒤처지면 따라붙음 (고급일수록 강하게)
        band = 1 + D.catchMax * Math.min(1, (-lead - D.catchFrom) / D.catchRange * 3);
    }
    let target = Math.min(c.aiMax * band * (c.finished ? 0.55 : 1), cornerV);
    c.aiPrefT -= dt;
    if (c.aiPrefT <= 0) { c.aiPrefT = rand(3, 8); c.aiPref = rand(-4.5, 4.5); }
    const kAhead = Track.curv(c.s + 25);
    let tx = c.aiPref + Math.sign(kAhead) * Math.min(4, Math.abs(kAhead) * 260);
    const lim = TRACK_HW - 1.4;
    for (const o of game.raceCars) {
      if (o === c) continue;
      const ds = wrapDs(o.s - c.s);
      if (ds > 0 && ds < 26 && Math.abs(o.x - c.x) < 2.8 && o.speed < c.speed + 2) {
        const left = o.x - 3.8, right = o.x + 3.8;
        tx = (Math.abs(left - c.x) < Math.abs(right - c.x) && left > -lim) || right > lim ? left : right;
        if (ds < 8) target = Math.min(target, o.speed);
      }
    }
    tx = clamp(tx, -lim, lim);
    const vxW = clamp((tx - c.x) * 1.6, -8, 8);
    const steer = clamp((vxW + (DRIFT * c.speed * c.speed * Track.curv(c.s)) / 7) / latMax, -1, 1);
    return { steer, target, accel: target > c.speed + 1, brake: target < c.speed - 3 };
  }

  // ---------- 레이스 순위 / 랩 ----------
  // 완주한 차가 먼저(먼저 들어온 순), 그다음은 멀리 간 순
  function raceCmp(a, b) {
    if (a.finished || b.finished) {
      if (a.finished && b.finished) return a.finishT - b.finishT;
      return a.finished ? -1 : 1;
    }
    const sa = a.finalS !== null ? a.finalS : a.s, sb = b.finalS !== null ? b.finalS : b.s;
    return sb - sa;
  }
  function updateRaceStandings() {
    for (const c of game.raceCars) {
      const li = Math.floor(c.s / Track.L);
      if (li > c.lapIdx) {
        if (c.lapIdx >= 0) {
          const t = game.elapsed - c.lapStart;
          c.lastLap = t;
          if (!c.bestLap || t < c.bestLap) c.bestLap = t;
          // 하늘 불꽃 + 글자: 4바퀴째, 그리고 8바퀴 완주 도착 때만
          if (c.isHuman && (li === 4 || (game.laps && li === RACE_LAPS))) skyShow(c);
          if (c.isHuman && !(game.laps && li >= RACE_LAPS)) {
            popup((game.laps && li === RACE_LAPS - 1 ? '마지막 랩! · ' : 'LAP ' + (li + 1) + ' · ') + fmtLap(t), 'near', c.pIndex);
            Sound.levelUp();
          }
        }
        c.lapStart = game.elapsed;
        c.lapIdx = li;
        // 완주제: 8바퀴를 다 돌면 완주
        if (game.laps && !c.finished && li >= RACE_LAPS && game.state === 'playing') {
          c.finished = true;
          c.finishT = game.elapsed;
          c.finishPos = ++game.finishCount;
          if (c.isHuman) {
            popup('🏁 완주! ' + c.finishPos + '위 · ' + fmtTime(c.finishT), 'near', c.pIndex);
            Sound.fanfare();
            ctrlSend(c.pIndex, 'V');
          }
        }
      }
    }
    if (game.laps && game.state === 'playing' && game.humans.every((h) => h.finished)) endGame('finish', 4.6);
    const order = game.raceCars.slice().sort(raceCmp);
    order.forEach((c, i) => {
      c.rank = i + 1;
      if (c.isHuman && c.rank < c.prevRank) popup('▲ ' + c.rank + '위', '', c.pIndex);
      c.prevRank = c.rank;
    });
  }

  // ---------- 입력 ----------
  const keys = {};
  function kbAxes(p) {
    const two = game.humans.length === 2 && game.state !== 'menu';
    const arrows = !two || p === 1, wasd = !two || p === 0;
    const L = (arrows && keys.ArrowLeft) || (wasd && keys.KeyA);
    const R = (arrows && keys.ArrowRight) || (wasd && keys.KeyD);
    return {
      steer: (R ? 1 : 0) - (L ? 1 : 0),
      up: !!((arrows && keys.ArrowUp) || (wasd && keys.KeyW)),
      down: !!((arrows && keys.ArrowDown) || (wasd && keys.KeyS))
    };
  }
  function controllerFor(p) {
    if (game.humans.length >= 2) return ctrls[p].isLive() ? ctrls[p] : null;
    if (ctrls[0].isLive()) return ctrls[0];
    if (ctrls[1].isLive()) return ctrls[1];
    return null;
  }
  function readInput(h, dt) {
    const kb = kbAxes(h.pIndex);
    h.kbSteer += (kb.steer - h.kbSteer) * Math.min(1, dt * 9);
    if (kb.steer === 0 && Math.abs(h.kbSteer) < 0.01) h.kbSteer = 0;
    const c = controllerFor(h.pIndex);
    if (c) c.usedAt = nowMs();
    const versus = game.mode === 'versus';      // 2인 대결: 브레이크 없이 계속 질주 (B = 미사일)
    return {
      steer: kb.steer !== 0 || !c ? h.kbSteer : c.steer,
      accel: kb.up || !!(c && c.a),
      brake: !versus && (kb.down || !!(c && c.b))
    };
  }

  // ---------- 시뮬레이션 ----------
  function simulate(dt, live) {
    if (live) {
      game.elapsed += dt;
      if (game.timed) {
        const tPrev = game.timeLeft;
        game.timeLeft -= dt;
        // 타임어택: 전체 시간의 딱 중간에 하늘 불꽃 + 글자
        if (game.mode === 'timeattack' && tPrev > game.timeLimit / 2 && game.timeLeft <= game.timeLimit / 2) skyShow(game.humans[0]);
        const sec = Math.ceil(game.timeLeft);
        if (sec <= 10 && sec < game.warnSec && sec > 0) { game.warnSec = sec; Sound.tick(); }
        if (game.timeLeft <= 0) {
          game.timeLeft = 0;
          // 시간제 레이스: 마지막 도착 때 하늘 불꽃 + 글자 (끝까지 보고 결과 화면으로)
          // 타임어택도 마지막에 한 번
          const showSky = game.mode === 'race' || game.mode === 'timeattack';
          if (showSky) skyShow(game.humans[0]);
          endGame('time', showSky ? 4.6 : 2);
        }
      }
    }
    const playing = game.state === 'playing';
    if (game.track === 'highway') {
      if (playing) {
        const lv = Math.min(10, 1 + Math.floor(game.elapsed / game.levelTime));
        if (lv > game.level) {
          game.level = lv;
          banner('LEVEL UP!  레벨 ' + lv);
          Sound.levelUp();
        }
      }
      for (const h of game.humans) {
        driveCar(h, playing ? readInput(h, dt) : NO_INPUT, dt);
        if (playing && h.stun <= 0) h.score += h.speed * dt * 0.1 * (1 + (game.level - 1) * 0.1);
      }
      if (game.humans.length === 2) resolveContacts(game.humans);
      if (playing) {
        while (game.nextSpawnS < leadS() + SPAWN_AHEAD) {
          if (game.vsFinish && game.nextSpawnS > VS_DIST - 40) break;   // 결승선 너머엔 장애물 없음
          spawnRow(game.nextSpawnS);
          game.nextSpawnS += nextGap();
        }
      }
      updateTraffic(dt, playing);
      updateMissiles(dt, playing);
      if (playing && game.vsFinish) {
        for (const h of game.humans) {
          if (!h.finished && h.s >= VS_DIST) {
            h.finished = true;
            h.finishT = game.elapsed;
            if (!game.winner) { game.winner = h; endGame('arrive', 3); }
          }
        }
      }
    } else {
      for (const c of game.raceCars) {
        const inp = c.isHuman ? (playing ? readInput(c, dt) : NO_INPUT) : aiInput(c, dt);
        driveCar(c, inp, dt);
      }
      resolveContacts(game.raceCars);
      if (playing) updateRaceStandings();
    }
  }

  // ---------- 차량 모델 갱신 ----------
  function updateCarMesh(c, dt) {
    if (!c.mesh.visible) return;
    const ud = c.mesh.userData;
    c.yawVis = lerp(c.yawVis, -c.vx * 0.028, Math.min(1, dt * 10));
    c.rollVis = lerp(c.rollVis, c.vx * 0.012, Math.min(1, dt * 8));
    if (c.stun > 0) {
      c.spinA += c.spinRate * dt;
      c.spinRate *= Math.exp(-2.2 * dt);
    } else if (c.spinA !== 0) {
      let a = ((c.spinA + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      a = lerp(a, 0, Math.min(1, dt * 5));
      c.spinA = Math.abs(a) < 0.001 ? 0 : a;
    }
    carWorld(c, 0, 0, TMP);
    c.mesh.position.set(TMP.x, 0, TMP.z);
    c.mesh.rotation.y = TMP.yaw + c.yawVis + c.spinA;
    ud.body.rotation.z = c.rollVis;
    ud.body.position.y = Math.sin(nowMs() * 0.03 + c.s) * 0.012 * (c.speed / 40);
    for (const w of ud.wheels) w.rotation.x -= c.speed * dt / 0.4;
    const t = nowMs() * 0.05;
    ud.flames.forEach((f, i) => {
      const s = c.accelOn ? 1 + Math.sin(t + i * 2) * 0.25 : 0.001;
      f.scale.set(s, s * (c.accelOn ? 1.4 : 1), s);
    });
    const braking = c.brakeOn || c.stun > 0;
    ud.brakeGlow.material.opacity = lerp(ud.brakeGlow.material.opacity, braking ? 0.95 : 0.15, Math.min(1, dt * 12));
    ud.tailMat.color.setHex(braking ? 0xff4040 : 0xb01020);
    ud.body.visible = !(c.invuln > 0 && Math.floor(nowMs() / 90) % 2);
  }

  // ---------- 카메라 ----------
  const CAM_V = new THREE.Vector3(), LOOK_V = new THREE.Vector3();
  const CAM_P = { x: 0, z: 0, yaw: 0 };
  function computeCamTarget(c, outPos, outLook) {
    const vref = game.track === 'circuit' ? RACE_VMAX : 70;
    const r = clamp((c.speed - MIN_SPEED) / vref, 0, 1);
    if (game.track === 'circuit') {
      Track.pose(c.s - 8.6 + r * 0.8, c.x * 0.8, CAM_P);
      outPos.set(CAM_P.x, 3.4 - r * 0.35, CAM_P.z);
      Track.pose(c.s + 14, c.x * 0.85, CAM_P);
      outLook.set(CAM_P.x, 1.0, CAM_P.z);
    } else {
      outPos.set(c.x * 0.5, 3.3 - r * 0.35, -c.s + 8.6 - r * 0.8);
      outLook.set(c.x * 0.5, 1.0, -c.s - 12);
    }
    return game.track === 'circuit' ? 60 + r * 18 : 60 + r * 8;
  }
  function updateCamera(i, dt) {
    const cam = cameras[i];
    let fov;
    if (game.state === 'menu') {
      const c = players[0];
      game.menuT += dt;
      const a = game.menuT * 0.18;
      cam.position.set(c.x + Math.sin(a) * 7.5, 2.2 + Math.sin(a * 0.7) * 0.6, -c.s + Math.cos(a) * 7.5 - 0.5);
      cam.lookAt(c.x, 0.8, -c.s);
      fov = 52;
    } else {
      const c = game.humans[i];
      if (!c) return;
      fov = computeCamTarget(c, CAM_V, LOOK_V);
      const circuit = game.track === 'circuit';
      if (circuit) {
        c.cam.pos.lerp(CAM_V, Math.min(1, dt * 6));
        c.cam.look.lerp(LOOK_V, Math.min(1, dt * 8));
      } else {
        // 고속도로: 카메라는 좌우로 천천히 평행 이동만 하고 회전·기울임은 하지 않음 (멀미 방지)
        const kx = Math.min(1, dt * 2.2);
        c.cam.pos.x += (CAM_V.x - c.cam.pos.x) * kx;
        c.cam.pos.y += (CAM_V.y - c.cam.pos.y) * Math.min(1, dt * 4);
        c.cam.pos.z = CAM_V.z;
        c.cam.look.set(c.cam.pos.x, LOOK_V.y, LOOK_V.z);
      }
      cam.position.copy(c.cam.pos);
      if (c.cam.shake > 0) {
        const amp = circuit ? 1 : 0.4;
        cam.position.x += rand(-1, 1) * c.cam.shake * 0.35 * amp;
        cam.position.y += rand(-1, 1) * c.cam.shake * 0.25 * amp;
        c.cam.shake = Math.max(0, c.cam.shake - dt * (circuit ? 1.6 : 2.4));
      }
      cam.lookAt(c.cam.look);
      if (circuit) cam.rotateZ(-c.vx * 0.003);
    }
    if (Math.abs(cam.fov - fov) > 0.05) {
      cam.fov = lerp(cam.fov, fov, Math.min(1, dt * 3));
      cam.updateProjectionMatrix();
    }
  }

  // ---------- HUD ----------
  function refreshModeUI() {
    const M = MODES[game.mode];
    const inGame = game.state !== 'menu';
    ui.modeIcon.textContent = inGame ? M.icon : '🏎️';
    ui.modeName.textContent = inGame
      ? M.name + (game.mode === 'race' && game.humans.length === 2 ? ' · 2인' : '') +
        (game.mode === 'timeattack' || (game.mode === 'versus' && !game.vsFinish) ? ' · ' + settings.timeMin + '분' : '') +
        (game.vsFinish ? ' · 도착 ' + (VS_DIST / 1000) + 'km' : '') + ' · ' + diff().name
      : '모드 선택';
    app.classList.toggle('playing', inGame);
    app.classList.toggle('split', isSplit());
    huds.forEach((h, i) => {
      h.el.classList.toggle('on', inGame && i < game.humans.length);
      h.el.classList.toggle('show-tag', game.humans.length === 2 || game.mode === 'race');
      h.cache = {};
    });
    ui.timer.hidden = !(inGame && game.timed);
    ui.timer.classList.remove('warn');
    ui.minimap.hidden = !(inGame && game.track === 'circuit');
  }

  function updateHUD() {
    if (game.state === 'menu') return;
    const circuit = game.track === 'circuit';
    game.humans.forEach((c, i) => {
      const h = huds[i];
      const kmh = Math.round(c.speed * 3.6);
      hset(h, 'spd', h.speed, String(kmh));
      hstyle(h, 'arc', h.arc, 'strokeDasharray', Math.round(clamp(kmh / 260, 0, 1) * 100) + ' 100');
      h.acc.classList.toggle('on', game.state === 'playing' && c.accelOn);
      const versus = game.mode === 'versus';
      hset(h, 'brkTxt', h.brk, versus ? '🚀 발사 ' + mstr(c.missiles) : '■ 브레이크');
      h.brk.classList.toggle('on', game.state === 'playing' && (versus ? c.fireCD > 0.15 : c.brakeOn));
      if (circuit) {
        hset(h, 'label', h.label, '순위');
        hset(h, 'value', h.value, c.rank + ' / ' + RACE_CARS);
        const lapNo = game.laps ? Math.min(RACE_LAPS, Math.max(1, c.lapIdx + 1)) : Math.max(1, c.lapIdx + 1);
        hset(h, 'sub', h.sub, (c.finished ? '🏁 완주 ' + fmtLap(c.finishT) : '랩 ' + lapNo + (game.laps ? '/' + RACE_LAPS : '')) + ' · 최고 랩 ' + fmtLap(c.bestLap));
        hset(h, 'combo', h.combo, c.lapIdx >= 0 && !c.finished && game.state === 'playing' ? '현재 랩 ' + fmtLap(game.elapsed - c.lapStart) : '');
        hset(h, 'lvl', h.lvLabel, '랩');
        hset(h, 'lv', h.lv, String(lapNo));
        hset(h, 'lvm', h.lvMax, game.laps ? '/ ' + RACE_LAPS : '');
        hstyle(h, 'diff', h.diff, 'width', Math.round(((((c.s % Track.L) + Track.L) % Track.L) / Track.L) * 100) + '%');
      } else {
        if (game.vsFinish) {
          const left = Math.max(0, VS_DIST - c.s);
          const gap = c.s - game.humans[1 - i].s;
          hset(h, 'label', h.label, '남은 거리');
          hset(h, 'value', h.value, c.finished ? '🏁 도착' : fmtNum(left) + ' m');
          hset(h, 'sub', h.sub, '상대보다 ' + (gap >= 0 ? fmtNum(gap) + ' m 앞섬' : fmtNum(-gap) + ' m 뒤짐'));
          hset(h, 'combo', h.combo, '🚀 미사일 ' + mstr(c.missiles) + ' / ' + mstr(missileMax()) + (c.slowT > 0 ? ' · 💫 감속 ' + c.slowT.toFixed(1) + '초' : ''));
          hset(h, 'lvl', h.lvLabel, '레벨');
          hset(h, 'lv', h.lv, String(game.level));
          hset(h, 'lvm', h.lvMax, '/ 10');
          hstyle(h, 'diff', h.diff, 'width', Math.round(clamp(c.s / VS_DIST, 0, 1) * 100) + '%');
          return;
        }
        hset(h, 'label', h.label, '점수');
        hset(h, 'value', h.value, fmtNum(c.score));
        let sub;
        if (game.mode === 'versus') {
          const d = Math.floor(c.score) - Math.floor(game.humans[1 - i].score);
          sub = '상대보다 ' + (d >= 0 ? '+' : '') + fmtNum(d);
        } else if (game.mode === 'timeattack') {
          sub = settings.timeMin + '분 최고 ' + fmtNum(Math.max(Number(store.get('best_ta' + settings.timeMin, 0)) || 0, c.score));
        } else {
          sub = '최고 점수 ' + fmtNum(Math.max(Number(store.get('best', 0)) || 0, c.score));
        }
        hset(h, 'sub', h.sub, sub);
        const comboTxt = c.combo >= 3 ? '🔥 콤보 ' + c.combo + ' (x' + (1 + Math.min(c.combo, 20) * 0.05).toFixed(2) + ')' : '';
        hset(h, 'combo', h.combo, game.mode === 'versus'
          ? '🚀 미사일 ' + mstr(c.missiles) + ' / ' + mstr(missileMax()) + (c.slowT > 0 ? ' · 💫 감속 ' + c.slowT.toFixed(1) + '초' : '') + (comboTxt ? ' · ' + comboTxt : '')
          : comboTxt);
        hset(h, 'lvl', h.lvLabel, '레벨');
        hset(h, 'lv', h.lv, String(game.level));
        hset(h, 'lvm', h.lvMax, '/ 10');
        hstyle(h, 'diff', h.diff, 'width', game.level * 10 + '%');
      }
    });
    if (game.timed) {
      ui.timerVal.textContent = fmtTime(game.timeLeft);
      ui.timer.classList.toggle('warn', game.timeLeft <= 10 && game.state === 'playing');
    }
    ui.vignette.style.opacity = isSplit() ? '0.3' : (0.35 + clamp((game.humans[0].speed - 25) / 50, 0, 0.6)).toFixed(2);
  }

  // ---------- 미니맵 ----------
  const mm = (function () {
    const W = 200, pad = 16;
    const b = Track.bounds;
    const sc = Math.min((W - pad * 2) / (b.maxX - b.minX), (W - pad * 2) / (b.maxZ - b.minZ));
    const ox = (W - (b.maxX - b.minX) * sc) / 2, oz = (W - (b.maxZ - b.minZ) * sc) / 2;
    const map = (x, z) => [ox + (x - b.minX) * sc, oz + (z - b.minZ) * sc];
    const bg = document.createElement('canvas');
    bg.width = bg.height = W;
    const g = bg.getContext('2d');
    g.lineJoin = 'round';
    g.beginPath();
    for (let i = 0; i <= Track.N; i++) {
      const p = map(Track.px[i % Track.N], Track.pz[i % Track.N]);
      if (i === 0) g.moveTo(p[0], p[1]); else g.lineTo(p[0], p[1]);
    }
    g.strokeStyle = 'rgba(255,255,255,0.15)'; g.lineWidth = 12; g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 3; g.stroke();
    const st = map(Track.px[0], Track.pz[0]);
    g.fillStyle = '#fff'; g.fillRect(st[0] - 6, st[1] - 1.5, 12, 3);
    return { map, bg, ctx: ui.minimap.getContext('2d'), last: 0 };
  })();
  const MM_P = { x: 0, z: 0, yaw: 0 };
  function drawMinimap() {
    if (ui.minimap.hidden) return;
    const t = nowMs();
    if (t - mm.last < 70) return;
    mm.last = t;
    const g = mm.ctx;
    g.clearRect(0, 0, 200, 200);
    g.drawImage(mm.bg, 0, 0);
    const draw = (c, r, outline) => {
      Track.pose(c.s, c.x, MM_P);
      const p = mm.map(MM_P.x, MM_P.z);
      g.beginPath(); g.arc(p[0], p[1], r, 0, Math.PI * 2);
      g.fillStyle = c.css; g.fill();
      if (outline) { g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); }
    };
    for (const c of game.raceCars) if (!c.isHuman) draw(c, 3.5, false);
    for (const c of game.humans) draw(c, 6, true);
  }

  // ===============================================================
  //  메인 루프 / 렌더링
  // ===============================================================
  function update(dt) {
    for (const c of ctrls) c.smooth(dt);
    const st = game.state;
    if (st === 'menu') {
      const c = players[0];
      c.speed = lerp(c.speed, 20, dt);
      c.s += c.speed * dt;
      c.x = lerp(c.x, 0, dt * 2);
      c.vx = 0;
    } else if (st === 'countdown') {
      game.countT -= dt;
      if (game.countT <= 0) {
        game.countN--;
        game.countT = 1;
        if (game.countN > 0) {
          ui.countdown.textContent = game.countN;
          Sound.beep(false);
        } else {
          ui.countdown.textContent = 'GO!';
          Sound.beep(true);
          beginRace();
        }
        ui.countdown.classList.remove('tick'); void ui.countdown.offsetWidth; ui.countdown.classList.add('tick');
      }
      if (game.track === 'highway') {
        for (const h of game.humans) {
          h.speed = lerp(h.speed, 16, dt);
          h.s += h.speed * dt;
        }
      }
    } else if (st === 'playing') {
      simulate(dt, true);
    } else if (st === 'ending') {
      simulate(dt, false);
      game.endT -= dt;
      if (game.endT <= 0) showResults();
    } else if (st === 'results') {
      simulate(dt, false);
    }

    if (st !== 'paused') {
      const cars = st === 'menu' ? [players[0]] : (game.track === 'circuit' ? game.raceCars : game.humans);
      for (const c of cars) updateCarMesh(c, dt);
      updateParticles(dt);
      updateSky(dt);
      const views = isSplit() ? 2 : 1;
      for (let i = 0; i < views; i++) updateCamera(i, dt);
    }
    updateHUD();
    drawMinimap();
    const p1 = st === 'menu' ? players[0] : game.humans[0];
    const engineOn = st === 'playing' || st === 'countdown';
    const pv = engineOn ? null : Sound.previewSpeed();
    if (pv) Sound.updateEngine(pv.v, true, pv.accel, 1);
    else Sound.updateEngine(p1.speed, engineOn, engineOn && p1.accelOn, game.track === 'circuit' ? 1.35 : 1);
  }

  function render() {
    const W = window.innerWidth, H = window.innerHeight;
    const split = isSplit();
    const views = split ? 2 : 1;
    renderer.setScissorTest(split);
    for (let i = 0; i < views; i++) {
      const cam = cameras[i];
      const vw = split ? Math.floor(W / 2) : W;
      const x = i * (W - vw);
      if (Math.abs(cam.aspect - vw / H) > 0.001) { cam.aspect = vw / H; cam.updateProjectionMatrix(); }
      renderer.setViewport(x, 0, vw, H);
      renderer.setScissor(x, 0, vw, H);
      skyGroup.position.set(cam.position.x, 0, cam.position.z);
      const focus = game.state === 'menu' ? players[0] : game.humans[i];
      if (game.track === 'highway') layoutHighway(-cam.position.z, focus ? focus.speed : 0);
      for (const p of players) p.label.visible = split && p !== focus;
      renderer.render(scene, cam);
    }
  }

  let lastT = nowMs();
  function frame() {
    requestAnimationFrame(frame);
    const t = nowMs();
    const dt = Math.min(0.05, (t - lastT) / 1000);
    lastT = t;
    update(dt);
    render();
  }

  function resize() { renderer.setSize(window.innerWidth, window.innerHeight, false); }
  window.addEventListener('resize', resize);

  // ===============================================================
  //  Web Serial - 마이크로비트 컨트롤러 (P1, P2)
  // ===============================================================
  const serialSupported = 'serial' in navigator;
  const encoder = new TextEncoder();

  function explainError(err, phase) {
    const name = (err && err.name) || '';
    const msg = (err && err.message) || String(err);
    console.warn('[Serial]', phase, name, msg);
    if (phase === 'request') {
      if (name === 'NotFoundError') {
        showModal('마이크로비트를 선택하지 않았습니다', '장치 선택 창에서 마이크로비트를 선택하고 [연결]을 눌러야 합니다.', [
          '목록에 “BBC micro:bit CMSIS-DAP” 또는 “mbed Serial Port”가 보이면 선택 후 [연결]을 누르세요.',
          '2명이 할 때는 P1, P2 카드에서 각각 [연결]을 눌러 서로 다른 마이크로비트(COM 번호가 다름)를 고르세요.',
          '목록이 비어 있다면 USB 케이블이 “데이터 전송용”인지 확인하세요. (충전 전용 케이블은 인식되지 않습니다)',
          '케이블을 뺐다가 다시 꽂고, 다른 USB 포트(가급적 PC 본체 뒷면)에 꽂아 보세요.'
        ]);
      } else if (name === 'SecurityError') {
        showModal('보안 정책으로 차단되었습니다', '이 페이지에서 시리얼 포트 사용이 허용되지 않았습니다.', [
          'https:// 또는 http://localhost 주소로 열었는지 확인하세요.',
          '다른 사이트 안(iframe)에서 열지 말고 게임 주소를 직접 여세요.',
          '학교/회사 관리 정책으로 Web Serial이 막혀 있을 수 있습니다. 관리자에게 문의하세요.'
        ]);
      } else {
        showModal('장치 선택 중 오류가 발생했습니다', msg, ['페이지를 새로고침(F5)한 뒤 다시 시도하세요.']);
      }
      return;
    }
    if (name === 'NetworkError' || /open|access|denied|busy/i.test(msg)) {
      showModal('시리얼 포트를 열 수 없습니다 (사용 중)', '다른 프로그램이 마이크로비트 포트를 이미 사용하고 있을 가능성이 큽니다. (오류: ' + msg + ')', [
        'Mu Editor를 완전히 종료하세요. (Mu의 REPL·Plotter 창이 열려 있으면 포트를 점유합니다)',
        'MakeCode, Arduino IDE, PuTTY, 시리얼 모니터 등 다른 프로그램도 닫으세요.',
        '이 게임이 열린 다른 브라우저 탭/창이 있다면 닫거나 그 탭에서 [해제]를 누르세요.',
        'USB 케이블을 뺐다가 다시 꽂은 뒤 [연결]을 다시 누르세요.'
      ]);
    } else {
      showModal('마이크로비트 연결에 실패했습니다', '오류: ' + (name ? name + ' - ' : '') + msg, [
        'USB 케이블을 뺐다가 다시 꽂으세요.',
        'Mu Editor 등 포트를 사용하는 프로그램을 종료하세요.',
        '페이지를 새로고침(F5)한 뒤 다시 연결하세요.'
      ]);
    }
  }

  function checkSupport(showError) {
    if (!window.isSecureContext) {
      if (showError) showModal('보안 연결이 필요합니다', 'Web Serial은 https:// 주소(GitHub Pages) 또는 http://localhost 에서만 사용할 수 있습니다.', [
        'GitHub Pages 주소(https://…github.io/…)로 접속하세요.',
        '내 컴퓨터에서 실행할 때는 README의 “로컬 서버로 실행하기”를 따라 http://localhost 주소로 여세요.'
      ]);
      return false;
    }
    if (!serialSupported) {
      if (showError) showModal('이 브라우저는 마이크로비트 연결을 지원하지 않습니다', 'Web Serial API를 지원하는 PC용 Chrome 또는 Microsoft Edge (89 버전 이상)가 필요합니다.', [
        'PC(Windows / macOS / ChromeOS)에서 Chrome 또는 Edge 최신 버전으로 여세요.',
        'Firefox, Safari, 모바일(휴대폰·태블릿) 브라우저는 지원하지 않습니다.',
        '마이크로비트 없이 키보드로는 바로 플레이할 수 있습니다.'
      ]);
      return false;
    }
    return true;
  }

  class Controller {
    constructor(idx) {
      this.idx = idx;
      this.n = idx + 1;
      this.port = null; this.reader = null; this.writer = null; this.readPromise = null;
      this.state = 'disconnected';
      this.keepReading = false; this.closing = false; this.autoReconnect = false;
      this.lineBuf = ''; this.lastData = 0; this.connectedAt = 0; this.everData = false; this.noDataWarned = false;
      this.packets = 0; this.rate = 0; this.rateT = nowMs(); this.badLines = 0; this.usedAt = 0;
      this.x = 0; this.y = 0; this.z = 0; this.a = false; this.b = false; this.prevA = false; this.prevB = false;
      this.roll = 0; this.rollF = 0; this.steer = 0; this.steerTarget = 0;
      this.sens = clamp(Number(store.get('sens' + this.n, idx === 0 ? store.get('sens', 5) : 5)) || 5, 1, 10);
      this.calib = Number(store.get('calib' + this.n, idx === 0 ? store.get('calib', 0) : 0)) || 0;
      this.cache = {};
      this.buildUI();
    }

    buildUI() {
      const noSerial = !serialSupported || !window.isSecureContext;
      const el = document.createElement('div');
      el.className = 'ctrl-card p' + this.n;
      el.innerHTML =
        '<div class="cc-head"><span class="pl-badge p' + this.n + '">P' + this.n + '</span><span class="cc-name">micro:bit</span>' +
        '<span class="dot"></span><span class="cc-status">연결 안 됨</span><span class="cc-rate"></span>' +
        '<button class="mini-btn cc-more" title="감도·보정 설정">⚙</button></div>' +
        '<div class="cc-main"><button class="btn primary cc-connect">🔌 연결</button><button class="btn cc-disconnect" disabled>해제</button>' +
        '<span class="ab cc-a">A</span><span class="ab cc-b">B</span></div>' +
        '<div class="cc-tilt"><div class="tilt-bar"><div class="dead"></div><div class="center"></div><div class="marker"></div></div><b class="cc-angle">—</b></div>' +
        '<div class="cc-detail">' +
          '<div class="tilt-raw"><span class="cc-raw">x — · y — · z —</span><span class="cc-dir"></span></div>' +
          '<label class="slider"><span>기울기 감도</span><input type="range" min="1" max="10" step="1" class="cc-sens"><b class="cc-sens-val">5</b></label>' +
          '<div class="btn-row"><button class="btn cc-calib">⊙ 수평 보정</button><button class="btn cc-calib-reset">보정 초기화</button></div>' +
          '<p class="hint">직진 자세로 잡고 <b>수평 보정</b>을 누르세요. 평평하게 눕혀 잡아도, 핸들처럼 세워 잡아도 됩니다.</p>' +
          (this.idx === 0 && noSerial ? '<div class="warn-box">' + (!window.isSecureContext
            ? '⚠ 이 주소에서는 마이크로비트를 연결할 수 없습니다. GitHub Pages(https) 또는 http://localhost 로 열어 주세요.'
            : '⚠ 이 브라우저는 Web Serial을 지원하지 않습니다. PC용 Chrome 또는 Edge를 사용하세요.') + ' 키보드로는 플레이할 수 있어요.</div>' : '') +
        '</div>';
      $('ctrl-dock').appendChild(el);
      const q = (s) => el.querySelector(s);
      this.el = {
        card: el, dot: q('.dot'), status: q('.cc-status'), rate: q('.cc-rate'), more: q('.cc-more'),
        connect: q('.cc-connect'), disconnect: q('.cc-disconnect'), a: q('.cc-a'), b: q('.cc-b'),
        marker: q('.marker'), dead: q('.dead'), angle: q('.cc-angle'), raw: q('.cc-raw'), dir: q('.cc-dir'),
        sens: q('.cc-sens'), sensVal: q('.cc-sens-val')
      };
      if (this.idx === 0 && noSerial) el.classList.add('open');
      this.el.more.addEventListener('click', () => {
        el.classList.toggle('open');
        this.el.more.classList.toggle('active', el.classList.contains('open'));
      });
      this.el.connect.addEventListener('click', () => this.connect());
      this.el.disconnect.addEventListener('click', () => this.disconnect('user'));
      this.el.sens.value = this.sens;
      this.el.sensVal.textContent = this.sens;
      this.el.sens.addEventListener('input', () => {
        this.sens = clamp(Number(this.el.sens.value) || 5, 1, 10);
        this.el.sensVal.textContent = this.sens;
        store.set('sens' + this.n, this.sens);
        this.updateDeadZone();
      });
      q('.cc-calib').addEventListener('click', () => {
        if (!this.isLive()) { toast('P' + this.n + ' 마이크로비트가 연결되어 센서 데이터를 받는 중일 때 보정할 수 있습니다.', 'warn'); return; }
        this.calib = Math.round(this.rollF * 10) / 10;
        store.set('calib' + this.n, this.calib);
        toast('P' + this.n + ' 수평 보정 완료! 지금 자세가 “직진” 기준이 됩니다. (기준 ' + this.calib.toFixed(1) + '°)', 'ok');
      });
      q('.cc-calib-reset').addEventListener('click', () => {
        this.calib = 0;
        store.set('calib' + this.n, 0);
        toast('P' + this.n + ' 수평 보정을 초기화했습니다.');
      });
      this.updateDeadZone();
    }

    fullAngle() { return 45 - (this.sens - 1) * 3.6; }   // 감도 1 → 45°, 10 → 12.6° 에서 최대 조향
    updateDeadZone() {
      const w = (4 / this.fullAngle()) * 100;
      this.el.dead.style.left = (50 - w / 2) + '%';
      this.el.dead.style.width = w + '%';
    }

    isLive() { return this.state === 'connected' && this.everData && nowMs() - this.lastData < 700; }

    async connect() {
      Sound.init();
      if (!checkSupport(true)) return;
      if (this.port || this.state !== 'disconnected') {
        toast('P' + this.n + ' 마이크로비트가 이미 연결되어 있거나 연결 중입니다.', 'warn');
        return;
      }
      let port;
      try {
        // 마이크로비트 USB 공급업체 ID(0x0D28)로 목록을 좁혀 보여준다 (COM 번호 고정 없음)
        port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x0d28 }] });
      } catch (err) {
        explainError(err, 'request');
        return;
      }
      await this.open(port);
    }

    async open(port) {
      if (this.port || this.state !== 'disconnected') return;
      const other = ctrls.find((c) => c !== this && c.port === port);
      if (other) {
        showModal('이미 P' + other.n + '에 연결된 마이크로비트입니다', '한 마이크로비트는 한 플레이어만 사용할 수 있습니다.', [
          'P' + this.n + '용으로는 다른 마이크로비트(COM 번호가 다른 장치)를 선택하세요.',
          '연결된 마이크로비트의 LED에 플레이어 번호(1 또는 2)가 잠시 표시되니 확인해 보세요.'
        ]);
        return;
      }
      this.state = 'connecting';
      this.updateUI();
      try {
        await port.open({ baudRate: 115200 });
      } catch (err) {
        if (err && err.name === 'InvalidStateError') {
          try { await port.close(); await port.open({ baudRate: 115200 }); }
          catch (err2) { this.state = 'disconnected'; this.updateUI(); explainError(err2, 'open'); return; }
        } else {
          this.state = 'disconnected';
          this.updateUI();
          explainError(err, 'open');
          return;
        }
      }
      this.port = port;
      this.state = 'connected';
      this.keepReading = true;
      this.closing = false;
      this.lineBuf = '';
      this.everData = false;
      this.noDataWarned = false;
      this.lastData = 0;
      this.connectedAt = nowMs();
      this.packets = 0; this.rate = 0; this.badLines = 0;
      this.prevA = this.prevB = false;
      try { this.writer = port.writable ? port.writable.getWriter() : null; } catch (e) { this.writer = null; }
      this.readPromise = this.readLoop(port);
      this.updateUI();
      toast('P' + this.n + ' 포트를 열었습니다. 센서 데이터를 기다리는 중…', 'ok');
    }

    async readLoop(port) {
      const decoder = new TextDecoder();
      while (port.readable && this.keepReading && this.port === port) {
        let reader;
        try { reader = port.readable.getReader(); } catch (e) { break; }
        this.reader = reader;
        let fatal = false;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) this.onText(decoder.decode(value, { stream: true }));
          }
        } catch (err) {
          console.warn('시리얼 읽기 오류:', err);
          if (err && err.name === 'NetworkError') fatal = true;   // 장치 분리
        } finally {
          try { reader.releaseLock(); } catch (e) { /* 무시 */ }
          this.reader = null;
        }
        if (fatal) break;
      }
      if (this.keepReading && this.port === port) setTimeout(() => this.disconnect('lost'), 0);
    }

    // 데이터가 여러 조각으로 나뉘어 와도 줄 단위로 다시 조립한다
    onText(text) {
      this.lineBuf += text;
      if (this.lineBuf.length > 4000) this.lineBuf = this.lineBuf.slice(-200);
      let i;
      while ((i = this.lineBuf.indexOf('\n')) >= 0) {
        const line = this.lineBuf.slice(0, i).replace(/\r/g, '').trim();
        this.lineBuf = this.lineBuf.slice(i + 1);
        if (line) this.onLine(line);
      }
    }

    onLine(line) {
      if (line.charAt(0) === 'D' && line.charAt(1) === ',') {
        const p = line.split(',');
        if (p.length !== 6) { this.badLines++; return; }
        const x = Number(p[1]), y = Number(p[2]), z = Number(p[3]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
            Math.abs(x) > 4096 || Math.abs(y) > 4096 || Math.abs(z) > 4096 ||
            (p[4] !== '0' && p[4] !== '1') || (p[5] !== '0' && p[5] !== '1')) {
          this.badLines++;
          return;
        }
        this.onPacket(x, y, z, p[4] === '1', p[5] === '1');
      } else if (/Traceback|Error/i.test(line)) {
        toast('P' + this.n + ' 마이크로비트 코드 오류: ' + line.slice(0, 80) + ' → microbit.py를 다시 Flash 하세요.', 'warn', 6000);
      } else if (line.indexOf('>>>') === 0 || line.indexOf('MicroPython') >= 0) {
        toast('P' + this.n + ' 마이크로비트가 명령 대기(REPL) 상태입니다. microbit.py를 Flash 했는지 확인하고 리셋 버튼을 눌러 주세요.', 'warn', 6000);
      }
    }

    onPacket(x, y, z, a, b) {
      const first = !this.everData;
      this.x = x; this.y = y; this.z = z;
      this.a = a; this.b = b;
      this.lastData = nowMs();
      this.everData = true;
      this.packets++;
      // 평평하게 잡든 핸들처럼 세워 잡든 좌우 회전각(roll)을 구한다
      this.roll = Math.atan2(x, Math.sqrt(y * y + z * z)) * 180 / Math.PI;
      this.rollF = first ? this.roll : this.rollF * 0.5 + this.roll * 0.5;
      const rel = this.rollF - this.calib;
      const full = this.fullAngle(), dead = 4;
      this.steerTarget = Math.sign(rel) * clamp((Math.abs(rel) - dead) / (full - dead), 0, 1);
      if (first) {
        toast('P' + this.n + ' 마이크로비트 연결 완료! LED에 숫자 ' + this.n + '이(가) 잠시 보입니다.', 'ok');
        this.send(String(this.n));
        setTimeout(() => {
          if (this.state !== 'connected') return;
          const inGame = game.state === 'playing' || game.state === 'countdown';
          this.send(inGame ? 'G' : 'V');
        }, 1500);
      }
      const aDown = a && !this.prevA, bDown = b && !this.prevB;
      this.prevA = a; this.prevB = b;
      if (aDown) onCtrlButton(this.idx, 'A');
      if (bDown) onCtrlButton(this.idx, 'B');
    }

    smooth(dt) { this.steer += (this.steerTarget - this.steer) * Math.min(1, dt * 14); }

    send(cmd) {
      if (!this.writer || this.state !== 'connected') return;
      try { this.writer.write(encoder.encode(cmd + '\n')).catch(() => {}); } catch (e) { /* 무시 */ }
    }

    async disconnect(reason) {
      if (!this.port || this.closing) return;
      this.closing = true;
      const port = this.port;
      if (reason === 'user') {
        this.autoReconnect = false;
        if (this.writer) { try { await this.writer.write(encoder.encode('V\n')); } catch (e) { /* 무시 */ } }
      } else {
        this.autoReconnect = true;
      }
      this.keepReading = false;
      if (this.reader) { try { await this.reader.cancel(); } catch (e) { /* 무시 */ } }
      if (this.readPromise) { try { await this.readPromise; } catch (e) { /* 무시 */ } }
      if (this.writer) { try { this.writer.releaseLock(); } catch (e) { /* 무시 */ } }
      try { await port.close(); } catch (e) { /* 이미 닫힘 */ }
      this.writer = null; this.reader = null; this.readPromise = null;
      this.port = null;
      this.state = 'disconnected';
      this.everData = false;
      this.a = this.b = false;
      this.steer = this.steerTarget = 0;
      this.closing = false;
      this.updateUI();
      if (reason === 'lost') {
        pauseGame('P' + this.n + ' 마이크로비트 연결이 끊어져 게임을 멈췄습니다. USB 케이블을 다시 꽂으면 자동으로 다시 연결합니다.');
        toast('P' + this.n + ' 마이크로비트 연결이 끊어졌습니다. USB 케이블을 확인하세요.', 'warn', 5000);
      } else {
        toast('P' + this.n + ' 마이크로비트 연결을 해제했습니다.');
      }
    }

    monitor() {
      const t = nowMs();
      if (t - this.rateT >= 1000) {
        this.rate = Math.round(this.packets * 1000 / (t - this.rateT));
        this.packets = 0;
        this.rateT = t;
      }
      if (this.state === 'connected') {
        if (!this.everData && !this.noDataWarned && t - this.connectedAt > 3500) {
          this.noDataWarned = true;
          showModal('P' + this.n + ' 포트는 열렸지만 센서 데이터가 들어오지 않습니다', '마이크로비트에서 게임용 코드(microbit.py)가 실행되고 있지 않은 것 같습니다.', [
            '시작 화면의 [📥 코드 받기] 또는 [📋 코드 복사]로 microbit.py를 받아, Mu Editor에서 [Flash]로 업로드하세요.',
            '업로드 후 마이크로비트 LED에 체크(✔) 표시가 나타나는지 확인하세요.',
            '마이크로비트 뒷면의 리셋 버튼을 한 번 눌러 보세요.',
            'Flash가 끝나면 Mu Editor를 완전히 종료한 뒤 [해제] → [연결]을 다시 누르세요.'
          ]);
        }
        // 게임에 쓰던 컨트롤러의 수신이 끊기면 자동 일시 정지
        if (this.everData && t - this.lastData > 1500 && game.state === 'playing' && t - this.usedAt < 4000) {
          this.usedAt = 0;
          pauseGame('P' + this.n + ' 마이크로비트 데이터 수신이 멈춰 게임을 일시 정지했습니다. 케이블 연결을 확인하세요.');
        }
      }
      this.updateUI();
    }

    set(key, el, val) { if (this.cache[key] !== val) { this.cache[key] = val; el.textContent = val; } }

    updateUI() {
      let cls = '', text = '연결 안 됨';
      if (this.state === 'connecting') { cls = 'wait'; text = '연결 중…'; }
      else if (this.state === 'connected') {
        if (!this.everData) { cls = 'wait'; text = '데이터 대기 중'; }
        else if (nowMs() - this.lastData < 700) { cls = 'ok'; text = '연결됨 · 수신 중'; }
        else { cls = 'bad'; text = '데이터 끊김'; }
      }
      if (this.cache.cls !== cls) { this.cache.cls = cls; this.el.dot.className = 'dot ' + cls; }
      this.set('status', this.el.status, text);
      this.set('rate', this.el.rate, this.state === 'connected' && this.everData ? this.rate + 'Hz' : '');
      this.el.connect.disabled = this.state !== 'disconnected';
      this.el.disconnect.disabled = this.state !== 'connected';
      const live = this.isLive();
      const rel = this.rollF - this.calib;
      this.set('ang', this.el.angle, live ? (rel >= 0 ? '+' : '') + rel.toFixed(1) + '°' : '—');
      this.set('raw', this.el.raw, live ? 'x ' + this.x + ' · y ' + this.y + ' · z ' + this.z : 'x — · y — · z —');
      this.set('dir', this.el.dir, live ? (this.steer > 0.05 ? '오른쪽 ▶' : this.steer < -0.05 ? '◀ 왼쪽' : '수평') : '');
      this.el.a.classList.toggle('on', live && this.a);
      this.el.b.classList.toggle('on', live && this.b);
    }

    drawMarker() {
      let s = 0;
      if (this.isLive()) s = this.steer;
      else if (game.humans.indexOf(players[this.idx]) >= 0) s = players[this.idx].kbSteer;
      this.el.marker.style.left = (50 + s * 48).toFixed(1) + '%';
    }
  }

  const ctrls = [new Controller(0), new Controller(1)];
  function ctrlSend(pIndex, cmd) {
    const c = game.humans.length >= 2 ? ctrls[pIndex] : (controllerFor(0) || ctrls[0]);
    if (c) c.send(cmd);
  }

  // ---------- 마이크로비트 버튼 (누르는 순간) ----------
  function onCtrlButton(idx, btn) {
    const ready = nowMs() > game.readyAt;
    if (game.state === 'playing' && game.mode === 'versus') {
      if (btn === 'B') fireMissile(game.humans[idx]);
      return;
    }
    if (game.state === 'menu') {
      if (btn === 'A') startGame();
      else selectMode(MODE_ORDER[(MODE_ORDER.indexOf(settings.mode) + 1) % MODE_ORDER.length]);
    } else if (game.state === 'paused') {
      if (btn === 'A') resumeGame(); else startGame(game.mode);
    } else if (game.state === 'results' && ready) {
      if (btn === 'A') startGame(game.mode); else goMenu();
    }
  }

  // ===============================================================
  //  모드 선택 화면
  // ===============================================================
  function selectMode(mode) {
    settings.mode = mode;
    store.set('mode', mode);
    document.querySelectorAll('.mode-card').forEach((el) => el.classList.toggle('selected', el.dataset.mode === mode));
    ui.optTime.hidden = !(mode === 'timeattack' || (mode === 'versus' && settings.vsType === 'score'));
    $('opt-vstype').hidden = mode !== 'versus';
    $('opt-missiles').hidden = mode !== 'versus';
    $('missile-range').value = settings.missiles;
    $('missile-val').textContent = settings.missiles >= MISSILE_INF ? '∞' : settings.missiles + '발';
    document.querySelectorAll('.seg-btn[data-vs]').forEach((el) => el.classList.toggle('selected', el.dataset.vs === settings.vsType));
    ui.optPlayers.hidden = mode !== 'race';
    $('opt-racetype').hidden = mode !== 'race';
    document.querySelectorAll('.seg-btn[data-diff]').forEach((el) => el.classList.toggle('selected', el.dataset.diff === settings.diff));
    document.querySelectorAll('.seg-btn[data-p]').forEach((el) => el.classList.toggle('selected', Number(el.dataset.p) === settings.raceP));
    document.querySelectorAll('.seg-btn[data-rt]').forEach((el) => el.classList.toggle('selected', el.dataset.rt === settings.raceType));
    const bestFinish = Number(store.get('bestFinish', 0)) || 0;
    ui.timeRange.value = settings.timeMin;
    ui.timeVal.textContent = settings.timeMin + '분';
    const best = Number(store.get('best', 0)) || 0;
    const bestTa = Number(store.get('best_ta' + settings.timeMin, 0)) || 0;
    const bestLap = Number(store.get('bestLap', 0)) || 0;
    const bestRank = Number(store.get('bestRank', 0)) || 0;
    const desc = {
      normal: '도로의 차와 공사 바리케이드를 피해 달리세요. <b>충돌하면 게임 끝!</b> 20초마다 레벨이 올라 빨라집니다. 연속으로 피하면 <b>콤보 보너스</b>.<br>🏆 최고 점수: <b>' + fmtNum(best) + '</b>',
      timeattack: '<b>' + settings.timeMin + '분</b> 안에 최대한 높은 점수를 만드세요. 충돌해도 끝나지 않지만 <b>잠시 멈추고 콤보가 끊깁니다</b>. 시간이 갈수록 빨라져요.<br>🏆 ' + settings.timeMin + '분 최고 점수: <b>' + fmtNum(bestTa) + '</b>',
      versus: (settings.vsType === 'finish'
        ? '두 대가 같은 도로에서 <b>' + (VS_DIST / 1000) + 'km 앞 결승선</b>까지 달려요. <b>먼저 도착하면 승리!</b>'
        : '두 대가 같은 도로를 달리는 <b>' + settings.timeMin + '분 점수 대결</b>!') +
        ' 브레이크 없이 계속 달리고, <b>B = 🚀 미사일 발사 (' + (missileMax() === Infinity ? '무한' : missileMax() + '발') + ')</b>.' +
        (settings.vsType === 'score' ? ' 상대를 <b>뒤에서 들이받으면 +' + RAM_POINTS + '점</b>!' : '') + ' 앞의 차·장애물을 부수거나, 상대를 맞히면 <b>' + SLOW_TIME + '초 동안 내 속도의 절반</b>으로 느려져요.' +
        '<br>P1 = 마이크로비트 1 (또는 <b>W A D</b>, 발사 <b>S</b>) · P2 = 마이크로비트 2 (또는 <b>← → ↑</b>, 발사 <b>↓</b>)',
      race: (settings.raceType === 'laps'
        ? '경기장에서 <b>8대가 동시에 출발해 ' + RACE_LAPS + '바퀴</b>를 돕니다. <b>먼저 결승선에 들어온 차가 우승!</b> 제한 시간은 <b>3분</b>, 시간 안에 못 들어오면 멀리 간 순서로 순위가 정해져요.'
        : '경기장에서 <b>8대가 동시에 출발하는 2분 레이스</b>. 2분 뒤 가장 멀리 간 차가 우승!') + ' 커브에서는 바깥으로 밀리니 <b>B로 속도를 줄이며</b> 돌아요. 2인을 고르면 두 명이 함께 출발합니다.<br>🏆 최고 랩: <b>' + fmtLap(bestLap) + '</b>' + (settings.raceType === 'laps' && bestFinish ? ' · 최고 완주: <b>' + fmtLap(bestFinish) + '</b>' : '') + (bestRank ? ' · 최고 순위: <b>' + bestRank + '위</b>' : '')
    };
    ui.modeDesc.innerHTML = desc[mode];
  }

  // ===============================================================
  //  이벤트
  // ===============================================================
  document.querySelectorAll('.mode-card').forEach((el) => el.addEventListener('click', () => { Sound.init(); Sound.click(); selectMode(el.dataset.mode); }));
  document.querySelectorAll('.seg-btn[data-diff]').forEach((el) => el.addEventListener('click', () => {
    Sound.init(); Sound.click();
    el.blur();
    settings.diff = DIFFS[el.dataset.diff] ? el.dataset.diff : 'normal';
    store.set('diff', settings.diff);
    selectMode(settings.mode);
  }));
  document.querySelectorAll('.seg-btn[data-vs]').forEach((el) => el.addEventListener('click', () => {
    Sound.init(); Sound.click();
    el.blur();
    settings.vsType = el.dataset.vs === 'finish' ? 'finish' : 'score';
    store.set('vsType', settings.vsType);
    selectMode(settings.mode);
  }));
  document.querySelectorAll('.seg-btn[data-rt]').forEach((el) => el.addEventListener('click', () => {
    Sound.init(); Sound.click();
    settings.raceType = el.dataset.rt === 'laps' ? 'laps' : 'time';
    store.set('raceType', settings.raceType);
    selectMode(settings.mode);
  }));
  document.querySelectorAll('.seg-btn[data-p]').forEach((el) => el.addEventListener('click', () => {
    settings.raceP = Number(el.dataset.p) === 2 ? 2 : 1;
    store.set('raceP', settings.raceP);
    selectMode(settings.mode);
  }));
  $('missile-range').addEventListener('input', () => {
    settings.missiles = clamp(Math.round(Number($('missile-range').value) || 0), 0, MISSILE_INF);
    store.set('missileCount', settings.missiles);
    selectMode(settings.mode);
  });
  ui.timeRange.addEventListener('input', () => {
    settings.timeMin = clamp(Number(ui.timeRange.value) || 2, 1, 5);
    store.set('timeMin', settings.timeMin);
    selectMode(settings.mode);
  });

  // 마이크로비트 코드 복사: Mu의 빈 창에 붙여 넣고 Flash 하면 됨
  let microbitCode = '';
  fetch('microbit.py', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).then((t) => { microbitCode = t; }).catch(() => {});
  function copyText(text) {
    // 1) 클립보드 API → 2) 안 되면 예전 방식(execCommand)
    const legacy = () => {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      return ok;
    };
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true, () => legacy());
    }
    return Promise.resolve(legacy());
  }
  $('btn-copy-code').addEventListener('click', (e) => {
    e.currentTarget.blur();
    if (!microbitCode) { toast('코드를 아직 불러오는 중이에요. 잠시 후 다시 누르거나 📥 코드 받기를 쓰세요.', 'warn', 4000); return; }
    copyText(microbitCode).then((ok) => {
      if (!ok) { toast('복사하지 못했어요. 📥 코드 받기로 파일을 내려받아 Mu에서 [Load]로 여세요.', 'warn', 5000); return; }
      showModal('📋 마이크로비트 코드를 복사했어요', 'Mu Editor에서 아래 순서대로 하면 됩니다. (마이크로비트마다 처음 한 번만)', [
        'Mu Editor를 열고 모드를 [BBC micro:bit]로 고릅니다.',
        '[New]로 빈 창을 열고 Ctrl+V로 붙여 넣습니다.',
        '마이크로비트를 USB로 꽂고 [Flash]를 누릅니다. LED에 ✔가 나오면 성공!',
        'Mu를 완전히 종료한 뒤, 이 화면의 🔌 연결 버튼을 누르세요.'
      ]);
    });
  });

  $('btn-start').addEventListener('click', () => { Sound.click(); startGame(); });
  $('btn-resume').addEventListener('click', () => resumeGame());
  $('btn-pause-restart').addEventListener('click', () => startGame(game.mode));
  $('btn-pause-menu').addEventListener('click', () => goMenu());
  $('btn-again').addEventListener('click', () => startGame(game.mode));
  $('btn-res-menu').addEventListener('click', () => goMenu());
  $('btn-pause').addEventListener('click', () => { Sound.init(); togglePause(); });
  $('btn-restart').addEventListener('click', () => { Sound.init(); startGame(game.state === 'menu' ? settings.mode : game.mode); });
  $('btn-menu').addEventListener('click', () => goMenu());
  $('btn-fullscreen').addEventListener('click', toggleFullscreen);
  $('modal-close').addEventListener('click', hideModal);

  // 소리 설정 팝업
  function closeSoundPop() { ui.soundPop.hidden = true; ui.btnSound.classList.remove('active'); }
  ui.btnSound.addEventListener('click', (e) => {
    e.stopPropagation();
    Sound.init();
    ui.soundPop.hidden = !ui.soundPop.hidden;
    ui.btnSound.classList.toggle('active', !ui.soundPop.hidden);
  });
  ui.soundPop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => { if (!ui.soundPop.hidden) closeSoundPop(); });
  // 볼륨 슬라이더(시작 화면 + 🔊 팝업)와 곡/엔진 선택은 모두 같은 설정을 함께 씀
  function syncVolumeUI() {
    document.querySelectorAll('[data-vol]').forEach((el) => { el.value = settings[el.dataset.vol]; });
    document.querySelectorAll('[data-vol-val]').forEach((el) => { el.textContent = settings[el.dataset.volVal]; });
    document.querySelectorAll('[data-cyc-name]').forEach((el) => {
      el.textContent = el.dataset.cycName === 'music'
        ? (MUSIC_TRACKS[settings.music] || MUSIC_TRACKS.synth).name
        : (ENGINE_STYLES[settings.engineStyle] || ENGINE_STYLES.arcade).name;
    });
    ui.btnSound.firstChild.textContent = settings.musicVol + settings.sfxVol + settings.engineVol === 0 ? '🔇 ' : '🔊 ';
  }
  document.querySelectorAll('[data-vol]').forEach((el) => {
    el.addEventListener('input', () => {
      const k = el.dataset.vol;
      settings[k] = clamp(Number(el.value) || 0, 0, 100);
      store.set(k, settings[k]);
      Sound.init(); Sound.applyVolumes(); syncVolumeUI();
    });
    // 슬라이더를 놓으면 그 소리를 짧게 들려줌
    el.addEventListener('change', () => {
      const k = el.dataset.vol;
      if (k === 'sfxVol') Sound.pass();
      else if (k === 'engineVol' && game.state !== 'playing') Sound.previewEngine();
    });
    el.addEventListener('keydown', (e) => e.stopPropagation());   // 슬라이더 방향키가 모드를 바꾸지 않게
  });
  const flashBtn = (el, ms) => { el.classList.add('on'); setTimeout(() => el.classList.remove('on'), ms); };
  document.querySelectorAll('[data-play]').forEach((el) => el.addEventListener('click', (e) => {
    e.stopPropagation();
    el.blur();
    const k = el.dataset.play;
    if (k === 'music') { Sound.previewMusic(); flashBtn(el, 1500); }
    else if (k === 'sfx') { Sound.previewSfx(); flashBtn(el, 2200); }
    else { Sound.previewEngine(); flashBtn(el, 4200); }
  }));
  document.querySelectorAll('[data-cyc]').forEach((el) => el.addEventListener('click', (e) => {
    e.stopPropagation();
    el.blur();
    Sound.init();
    const d = Number(el.dataset.d) || 1;
    if (el.dataset.cyc === 'music') {
      const i = MUSIC_ORDER.indexOf(settings.music);
      Sound.setMusic(MUSIC_ORDER[(i + d + MUSIC_ORDER.length) % MUSIC_ORDER.length]);
      Sound.previewMusic();
    } else {
      const i = ENGINE_ORDER.indexOf(settings.engineStyle);
      settings.engineStyle = ENGINE_ORDER[(i + d + ENGINE_ORDER.length) % ENGINE_ORDER.length];
      store.set('engineStyle', settings.engineStyle);
      if (game.state !== 'playing') Sound.previewEngine();
    }
    syncVolumeUI();
  }));

  function togglePause() {
    if (game.state === 'paused') resumeGame();
    else pauseGame('');
  }
  function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        const el = document.documentElement;
        (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
      } else {
        (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      }
    } catch (e) { toast('전체 화면을 사용할 수 없습니다.', 'warn'); }
  }

  // 클릭 후 버튼 포커스를 풀어 Space 키가 버튼을 다시 누르지 않게 함
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button');
    if (b) setTimeout(() => b.blur(), 0);
  }, true);

  const GAME_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyA', 'KeyD', 'KeyW', 'KeyS'];
  window.addEventListener('keydown', (e) => {
    const tag = e.target && e.target.tagName;
    if (GAME_KEYS.indexOf(e.code) >= 0) {
      if (tag === 'INPUT') e.target.blur();
      e.preventDefault();
      if (!e.repeat && game.state === 'playing' && game.mode === 'versus') {
        if (e.code === 'KeyS') fireMissile(game.humans[0]);
        if (e.code === 'ArrowDown') fireMissile(game.humans[1]);
      }
      keys[e.code] = true;
      Sound.init();
      if (game.state === 'menu' && !e.repeat && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
        const d = e.code === 'ArrowRight' ? 1 : MODE_ORDER.length - 1;
        selectMode(MODE_ORDER[(MODE_ORDER.indexOf(settings.mode) + d) % MODE_ORDER.length]);
      }
      return;
    }
    if (e.repeat) return;
    switch (e.code) {
      case 'Space': case 'Enter':
        e.preventDefault();
        if (!ui.modal.hidden) { hideModal(); return; }
        Sound.init();
        if (game.state === 'menu') startGame();
        else if (game.state === 'paused') resumeGame();
        else if (game.state === 'results' && nowMs() > game.readyAt - 400) startGame(game.mode);
        break;
      case 'KeyP': case 'Escape':
        if (!ui.modal.hidden) { hideModal(); return; }
        if (!ui.soundPop.hidden) { closeSoundPop(); return; }
        Sound.init(); togglePause();
        break;
      case 'KeyR':
        Sound.init(); startGame(game.state === 'menu' ? settings.mode : game.mode);
        break;
      case 'KeyM':
        if (game.state !== 'menu') goMenu();
        break;
      case 'KeyF':
        toggleFullscreen();
        break;
      case 'Digit1': case 'Digit2': case 'Digit3': case 'Digit4':
        if (game.state === 'menu') selectMode(MODE_ORDER[Number(e.code.slice(-1)) - 1]);
        break;
      default: break;
    }
  });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseGame('다른 창으로 이동해서 게임을 멈췄습니다.');
  });

  // USB 분리 / 재연결 감지
  if (serialSupported) {
    navigator.serial.addEventListener('disconnect', (e) => {
      const c = ctrls.find((k) => k.port && (k.port === e.target || k.port === e.port));
      if (c) c.disconnect('lost');
    });
    navigator.serial.addEventListener('connect', (e) => {
      const port = e.target && e.target.open ? e.target : e.port;
      const c = ctrls.find((k) => k.autoReconnect && k.state === 'disconnected');
      if (!port || !c) return;
      toast('P' + c.n + ' 마이크로비트가 다시 연결되었습니다. 자동으로 연결하는 중…', 'ok');
      setTimeout(() => { if (c.state === 'disconnected') c.open(port); }, 900);
    });
  }

  // ---------- 시작 ----------
  syncVolumeUI();
  goMenu();
  resize();
  setInterval(() => ctrls.forEach((c) => c.monitor()), 250);
  (function markers() { ctrls.forEach((c) => c.drawMarker()); requestAnimationFrame(markers); })();
  requestAnimationFrame(frame);

  // 검증용 (개발자 도구 콘솔에서 사용)
  window.__tiltRacer = {
    game, players, aiCars, traffic, ctrls, Track, settings, keys, startGame, goMenu, DRIFT,
    simulate(sec) { for (let i = 0; i < sec * 60; i++) update(1 / 60); render(); }
  };
})();
