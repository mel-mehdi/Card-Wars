import {
  BufferAttribute, Color, DataTexture, DirectionalLight, HemisphereLight, LinearFilter, Mesh, MeshBasicMaterial, MeshStandardMaterial, MeshToonMaterial, RedFormat, Scene, Vector3,
  type BufferGeometry, type Material, type Object3D, type Texture,
} from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

/** Seconds since the page opened, shared by every moving material. */
export const TIME = { value: 0 };
/** Half the height of the picture in pixels, for points that keep their size in the scene. */
export const HALF_HEIGHT = { value: 360 };
/** Per piece: flash (0-1) towards a colour when hit, and `gone` (0-1) to dissolve it with a glowing edge. */
export interface Skin { flash: { value: number }; tint: { value: Color }; gone: { value: number }; edge: { value: Color }; dim: { value: number } }
export const skin = (edge = '#ffffff'): Skin => ({ flash: { value: 0 }, tint: { value: new Color('#ffffff') }, gone: { value: 0 }, edge: { value: new Color(edge) }, dim: { value: 0 } });

/** Two soft steps of light, like the shading of a cartoon cel. */
export const ramp = ((): DataTexture => {
  const n = 64, step = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const t = new DataTexture(Uint8Array.from({ length: n }, (_, i) => { const x = i / (n - 1); return 255 * (0.62 * step(0.46, 0.6, x) + 0.38 * step(0.74, 0.92, x)); }), n, 1, RedFormat);
  t.minFilter = t.magFilter = LinearFilter; t.needsUpdate = true;
  return t;
})();

const NOISE = 'float hash3(vec3 p){ p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }\nfloat grain(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f); return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y), mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z); }\n';
/** Adds a rim of light, hit flashes and dissolving to a material. */
/** `ghost` makes it a projection, like the creatures the cards call up in the show: lit from inside, see-through, brightest at its edges. */
export function wear(m: Material, s: Skin, rim: number, ghost = false): void {
  m.onBeforeCompile = (p) => {
    Object.assign(p.uniforms, { uTime: TIME, uFlash: s.flash, uTint: s.tint, uGone: s.gone, uEdge: s.edge, uDim: s.dim });
    p.vertexShader = p.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRest;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;');
    p.fragmentShader = p.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vRest; uniform float uTime, uFlash, uGone, uDim; uniform vec3 uTint, uEdge;\n${NOISE}`)
      .replace('#include <map_fragment>', '#include <map_fragment>\nfloat left_ = 1.; if (uGone > 0.) { left_ = grain(vRest * 3.2) * .8 + grain(vRest * 9.) * .2 - uGone * 1.12 + .06; if (left_ < 0.) discard; }')
      .replace('#include <opaque_fragment>', `${rim ? `float rim_ = pow(1. - clamp(dot(normal, normalize(vViewPosition)), 0., 1.), 2.6); outgoingLight += (diffuseColor.rgb * .75 + .16) * rim_ * ${rim.toFixed(2)};` : ''}
        outgoingLight = mix(outgoingLight, outgoingLight * vec3(.42, .38, .58), uDim);
        outgoingLight = mix(outgoingLight, uTint, uFlash);
        ${ghost ? `float side_ = pow(1. - clamp(abs(dot(normal, normalize(vViewPosition))), 0., 1.), 1.7), line_ = .5 + .5 * sin(gl_FragCoord.y * 1.1 + uTime * 5.);
        outgoingLight = outgoingLight * (.92 + .05 * line_) + diffuseColor.rgb * .3 + mix(diffuseColor.rgb, uEdge, .3) * side_ * .45;
        diffuseColor.a *= mix(.86, 1., max(side_, max(uFlash, uDim * .5)));` : ''}
        if (uGone > 0.) outgoingLight = mix(uEdge * 2.6, outgoingLight, smoothstep(0., .13, left_));
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => `wear${rim}${ghost}`;
}
/** Bends plants in the wind. `up` is the axis that grows, `from` the height where they start to move. */
export function sway(m: Material, amount: number, up: 'y' | 'z', from = 0): void {
  m.onBeforeCompile = (p) => {
    p.uniforms.uTime = TIME;
    const side = up === 'z' ? 'xy' : 'xz';
    p.vertexShader = p.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
      vec3 spot_ = (modelMatrix * instanceMatrix * vec4(position, 1.)).xyz;
      #else
      vec3 spot_ = (modelMatrix * vec4(position, 1.)).xyz;
      #endif
      float bend_ = pow(max(0., position.${up} - ${from.toFixed(2)}), 1.5) * ${amount.toFixed(3)}, gust_ = .55 + .45 * sin(uTime * .5 + spot_.x * .06 + spot_.z * .04);
      transformed.${side} += vec2(sin(uTime * 1.9 + spot_.x * .5 + spot_.z * .3), cos(uTime * 1.5 + spot_.z * .55)) * bend_ * gust_;`);
  };
  m.customProgramCacheKey = () => `sway${amount}${up}${from}`;
}
/** Cartoon water: the picture drifts, light lines wander over it and the surface glints. */
function water(m: MeshStandardMaterial, scale: number, foam = false): void {
  m.onBeforeCompile = (p) => {
    p.uniforms.uTime = TIME;
    p.vertexShader = p.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; varying vec3 vSpot;').replace('#include <begin_vertex>', `#include <begin_vertex>\n vSpot = (modelMatrix * vec4(position, 1.)).xyz;${foam ? ' transformed.xy += normalize(position.xy + .001) * sin(uTime * .7) * 9.;' : ''}`);
    p.fragmentShader = p.fragmentShader.replace('#include <common>', `#include <common>\nuniform float uTime; varying vec3 vSpot;
      vec2 r2(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
      float web(vec2 x){ vec2 n = floor(x), f = fract(x); float a = 8., b = 8.; for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { vec2 g = vec2(i, j), o = .5 + .5 * sin(uTime * .8 + 6.2831 * r2(n + g)); float d = length(g + o - f); if (d < a) { b = a; a = d; } else if (d < b) b = d; } return b - a; }`)
      .replace('#include <map_fragment>', `
      vec2 flow_ = vec2(sin(vSpot.z * .02 + uTime * .5), cos(vSpot.x * .018 + uTime * .4)) * .012 + uTime * .004;
      diffuseColor *= texture2D(map, vMapUv + flow_);
      ${foam ? '' : `float line_ = 1. - smoothstep(.02, .1, web(vSpot.xz * ${scale.toFixed(3)} + vec2(uTime * .05, 0.))); float line2_ = 1. - smoothstep(.0, .14, web(vSpot.xz * ${(scale * 0.45).toFixed(3)} - vec2(uTime * .04)));
      diffuseColor.rgb += diffuseColor.rgb * line_ * .45 + vec3(.5, .8, .9) * line2_ * .1;`}`);
  };
  m.customProgramCacheKey = () => `water${scale}${foam}`;
}

/** Normals that ignore texture seams, so rounded bodies shade smoothly. The game's own models come without any. */
function smooth(g: BufferGeometry): void {
  const p = g.attributes.position, index = g.index!, sums = new Map<string, Vector3>(), keys: string[] = [], a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < p.count; i++) { const k = `${Math.round(p.getX(i) * 500)},${Math.round(p.getY(i) * 500)},${Math.round(p.getZ(i) * 500)}`; keys.push(k); if (!sums.has(k)) sums.set(k, new Vector3()); }
  for (let i = 0; i < index.count; i += 3) {
    const [x, y, z] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    a.fromBufferAttribute(p, x); b.fromBufferAttribute(p, y).sub(a); c.fromBufferAttribute(p, z).sub(a); b.cross(c);
    for (const v of [x, y, z]) sums.get(keys[v])!.add(b);
  }
  const out = new Float32Array(p.count * 3);
  for (const s of sums.values()) s.normalize();
  keys.forEach((k, i) => sums.get(k)!.toArray(out, i * 3));
  g.setAttribute('normal', new BufferAttribute(out, 3));
}

/** How a kind of file is lit: characters like cel drawings, rooms and tables like painted wood and stone. */
export function dress(scene: Object3D, file: string): void {
  if (file.startsWith('m_')) return; // the map is folded from paper and brings its own shading
  const kind = file[0], swaps = new Map<string, Material>(), table = file.endsWith('_table');
  scene.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const old = o.material as MeshBasicMaterial, name = o.name, { map } = old;
    if (map) map.anisotropy = 8;
    if (kind === 'a' && !(o as { isSkinnedMesh?: boolean }).isSkinnedMesh) {
      if (/Sky|Cloud|Star|Vortex/.test(name)) { o.renderOrder = -5; return; }
      if (/Alphas/.test(name)) return;
      if (/Shadow/.test(name)) { // Real shadows replace the ones painted on the table top; those of the room stay.
        o.geometry.computeBoundingBox(); const { min, max } = o.geometry.boundingBox!;
        if (table && max.x - min.x < 100 && max.z > -10) o.visible = false;
        return; }
    }
    if (/Outline/.test(name)) { o.userData.hull = true; if (old.userData.solid) { old.transparent = false; old.alphaTest = 0.3; } return; }
    const see = old.transparent && !(old.userData.solid && !SHEER.test(file)), key = `${old.uuid}${/Water|Ocean|Wave/.test(name) ? name : ''}`;
    let m = swaps.get(key);
    if (!m) {
      const base = { map, transparent: see, alphaTest: old.transparent ? (see ? 0.05 : 0.35) : 0, depthWrite: !see || !!old.userData.solid, blending: old.blending, name: old.name };
      if (old.userData.additive) { old.color.multiplyScalar(0.5); swaps.set(key, old); return; } // several such layers overlap
      if (kind === 'a' || kind === 'g') {
        const water_ = /Water|Ocean|Wave/.test(name), std = new MeshStandardMaterial({ ...base, roughness: water_ ? 0.25 : table && !/Object|Stuff/.test(name) ? 0.62 : 0.86, metalness: 0 });
        if (water_) water(std, 0.045, /Wave/.test(name));
        // The far side of a thin leaf is seen as well.
        if (kind === 'g' && old.transparent) { std.transparent = false; std.depthWrite = true; std.alphaTest = 0.4; sway(std, /sand/.test(file) ? 0.02 : /swamp/.test(file) ? 0.012 : 0.05, 'z', /sand/.test(file) ? 1.6 : 0.2); }
        m = std;
      } else { m = new MeshToonMaterial({ ...base, gradientMap: ramp }); wear(m, skin(), 0.55); }
      m.userData = { ...old.userData };
      swaps.set(key, m);
    }
    if (m === old) return;
    o.material = m;
    const { geometry: g } = o;
    if (!g.attributes.normal) { if (kind === 'a' || (kind === 'g' && !old.transparent)) o.geometry = toCreasedNormals(g, 0.75); else if (kind === 'g') leaves(g); else smooth(g); }
    o.receiveShadow = true;
    o.castShadow = kind !== 'a' || table || file === 'a_board' || file.endsWith('_chair');
    if (/MOUTH|EYES/.test(name)) o.castShadow = false;
  });
}
/** Creatures that are meant to be see-through. */
const SHEER = /ghosthag|cornlord|diamonddan|ghostjake/;
/** Plants take the light of the ground they stand on. */
function leaves(g: BufferGeometry): void {
  const n = new Float32Array(g.attributes.position.count * 3);
  for (let i = 2; i < n.length; i += 3) n[i] = 1;
  g.setAttribute('normal', new BufferAttribute(n, 3));
}
/** Gives one copy of a character its own materials, so it can flash and dissolve alone. */
export function ownSkin(root: Object3D, edge: string): Skin {
  const s = skin(edge), done = new Map<Material, Material>(), fronts: Mesh[] = [];
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const old = o.material as Material & { map?: Texture | null };
    let m = done.get(old);
    const body = !o.userData.hull && old instanceof MeshToonMaterial, ghost = body && !old.transparent;
    if (!m) {
      m = old.clone(); wear(m, s, body ? 0.55 : 0, ghost); done.set(old, m);
      if (ghost) { m.transparent = true; m.depthWrite = false; }
      if (o.userData.hull) { m.transparent = true; (m as MeshBasicMaterial).color.multiplyScalar(1.25); }
    }
    o.material = m;
    // The outline is drawn after the body's depth, so it frames the shape and does not fill it.
    if (o.userData.hull) o.renderOrder = 6;
    if (ghost) { o.renderOrder = 7; fronts.push(o); }
  });
  // Only the nearest surface may show, or arms and wings would be seen through each other: lay the depth down first.
  const veils = new Map<Material, Material>();
  for (const o of fronts) {
    const front = o.material as MeshToonMaterial; let veil = veils.get(front);
    if (!veil) { veil = new MeshBasicMaterial({ map: front.map, alphaTest: front.alphaTest, side: front.side, colorWrite: false, transparent: true }); wear(veil, s, 0); veils.set(front, veil); }
    const copy = o.clone(false) as Mesh; copy.material = veil; copy.renderOrder = 5; copy.castShadow = copy.receiveShadow = false; copy.userData = { veil: true };
    o.parent!.add(copy);
  }
  return s;
}

// ---- light ----
export interface Air { sky: string; ground: string; fill: number; key: string; power: number; from: [number, number, number] }
/** Light by place: colour of sky and ground light, and the sun, lamp or moon. It shines over the player's left shoulder, so faces are lit. */
export const AIR: Record<string, Air> = {
  TreeFort: { sky: '#fff6e6', ground: '#a99a86', fill: 2.2, key: '#ffedcb', power: 2.35, from: [0.42, 1, 0.62] },
  Picnic: { sky: '#f3f9ff', ground: '#aab58c', fill: 2.05, key: '#fff6dc', power: 2.4, from: [0.4, 1, 0.6] },
  Candy: { sky: '#fff8fd', ground: '#d9b6c2', fill: 2.05, key: '#fff8ec', power: 2.2, from: [0.42, 1, 0.62] },
  BeachParty: { sky: '#f4faff', ground: '#d2bb98', fill: 2.05, key: '#fff4da', power: 2.35, from: [0.45, 1, 0.6] },
  Cave: { sky: '#dcdcff', ground: '#8a80aa', fill: 2.15, key: '#fff0e0', power: 2.1, from: [0.42, 1, 0.6] },
  Ice: { sky: '#eef7ff', ground: '#a4bfe0', fill: 2.1, key: '#fffaf2', power: 2.1, from: [0.42, 1, 0.65] },
  Sand: { sky: '#fffaf0', ground: '#cda582', fill: 2.0, key: '#fff0cc', power: 2.4, from: [0.45, 1, 0.58] },
  DarkForest: { sky: '#d4d6ff', ground: '#776d94', fill: 2.15, key: '#eceaff', power: 2.05, from: [0.4, 1, 0.65] },
};
export interface Rig { key: DirectionalLight; hemi: HemisphereLight; resize(n: number): void }
/** A plain painted surface that takes light and shadow. */
export const solid = (color: string, roughness = 0.75): MeshStandardMaterial => new MeshStandardMaterial({ color, roughness });
/** Lights a scene. `reach` is half the width of the area that gets real shadows, around `at`; `turn` swings the light round for cameras that do not look from +x. */
export function rig(scene: Scene, place: string, size: number, reach = 46, at = new Vector3(-10, 0, 0), turn = 0): Rig {
  const a = AIR[place] ?? AIR.TreeFort, hemi = new HemisphereLight(a.sky, a.ground, a.fill), key = new DirectionalLight(a.key, a.power);
  key.position.copy(at).addScaledVector(new Vector3(...a.from).normalize().applyAxisAngle(new Vector3(0, 1, 0), turn), 130); key.target.position.copy(at);
  key.castShadow = true;
  const { camera } = key.shadow;
  camera.left = camera.bottom = -reach; camera.right = camera.top = reach; camera.near = 20; camera.far = 260;
  key.shadow.mapSize.set(size, size); key.shadow.bias = -0.0006; key.shadow.normalBias = 0.12; key.shadow.radius = 3.2;
  scene.add(hemi, key, key.target);
  return { key, hemi, resize(n) { key.shadow.mapSize.set(n, n); key.shadow.map?.dispose(); key.shadow.map = null; } };
}
