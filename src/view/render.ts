import {
  Color, DepthTexture, GLSL3, HalfFloatType, LinearFilter, Matrix4, Mesh, NoBlending, OrthographicCamera, PCFShadowMap, PlaneGeometry, RawShaderMaterial, RGFormat, Scene, Vector2, WebGLRenderer, WebGLRenderTarget,
  type IUniform, type PerspectiveCamera, type Texture,
} from 'three';
import { dpr } from './assets';
import { HALF_HEIGHT } from './look';

/** 2 = everything, 1 = no ambient occlusion and coarser shadows, 0 = no glow either. */
export type Tier = 0 | 1 | 2;
/** Steps taken one after another on slow devices: first a slightly coarser picture, then fewer effects. */
const STEPS: [Tier, number][] = [[2, 1], [1, 1], [1, 0.82], [1, 0.7], [0, 0.7], [0, 0.55]];
/** Where a slow device ended up, so the next scene starts there. */
let settled = -1;

const VERT = `precision highp float; in vec3 position; out vec2 uv; void main(){ uv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }`;
const HEAD = `precision highp float; in vec2 uv; out vec4 color; uniform sampler2D map; uniform vec2 texel;\n`;
/** Darkens creases and contact points: compares each spot with its surroundings in the depth picture. */
const OCCLUSION = `${HEAD}
uniform mat4 proj, unproj; uniform float reach;
vec3 at(vec2 p){ vec4 v = unproj * vec4(vec3(p, texture(map, p).r) * 2. - 1., 1.); return v.xyz / v.w; }
void main(){
  float d = texture(map, uv).r; vec3 p = at(uv);
  if (d >= 1. || -p.z > 420.) { color = vec4(1., -p.z, 0., 1.); return; }
  vec3 l = p - at(uv - vec2(texel.x, 0.)), r = at(uv + vec2(texel.x, 0.)) - p, b = p - at(uv - vec2(0., texel.y)), t = at(uv + vec2(0., texel.y)) - p;
  vec3 n = normalize(cross(abs(l.z) < abs(r.z) ? l : r, abs(b.z) < abs(t.z) ? b : t));
  float turn = 6.2831 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
  float size = min(reach * proj[1][1] * .5 / -p.z, .16), sum = 0.; vec2 aspect = vec2(texel.x / texel.y, 1.);
  for (int i = 0; i < 12; i++) {
    float k = (float(i) + .5) / 12., a = turn + float(i) * 2.3999632; vec3 v = at(uv + vec2(cos(a), sin(a)) * aspect * size * k) - p;
    float far = dot(v, v);
    sum += max(0., dot(v, n) - .02 - .0012 * -p.z) / (far + .05) * smoothstep(reach * reach * 2., 0., far) ;
  }
  color = vec4(max(0., 1. - sum * reach * .2), -p.z, 0., 1.);
}`;
const SMOOTH = `${HEAD}
uniform vec2 dir;
void main(){
  vec2 c = texture(map, uv).rg; float sum = c.r, w = 1.;
  for (int i = -3; i <= 3; i++) { if (i == 0) continue; vec2 s = texture(map, uv + dir * texel * float(i)).rg; float k = exp(-float(i * i) * .14) * max(0., 1. - abs(s.g - c.g) * .6); sum += s.r * k; w += k; }
  color = vec4(sum / w, c.g, 0., 1.);
}`;
const BRIGHT = `${HEAD}
void main(){ vec3 c = vec3(0.); for (int i = 0; i < 4; i++) c += min(texture(map, uv + (vec2(i & 1, i >> 1) * 2. - 1.) * texel).rgb, 6.); c *= .25; float m = max(c.r, max(c.g, c.b)); color = vec4(c * smoothstep(1.45, 2.6, m), 1.); }`;
const BLUR = `${HEAD}
uniform vec2 dir;
void main(){ vec3 c = texture(map, uv).rgb * .227; vec2 a = dir * texel * 1.385, b = dir * texel * 3.231; c += (texture(map, uv + a).rgb + texture(map, uv - a).rgb) * .316 + (texture(map, uv + b).rgb + texture(map, uv - b).rgb) * .0703; color = vec4(c, 1.); }`;
const FINISH = `${HEAD}
uniform sampler2D shade, glow1, glow2; uniform float ao, bloom, vignette, mood, danger; uniform vec3 hue;
void main(){
  vec3 c = texture(map, uv).rgb;
  if (ao > 0.) c *= mix(vec3(1.), mix(vec3(.34, .26, .44), vec3(1.), texture(shade, uv).r), ao);
  if (bloom > 0.) c += (texture(glow1, uv).rgb * .55 + texture(glow2, uv).rgb * .6) * bloom;
  // A strong spell fills the room with its own light; what shines by itself stays bright.
  if (mood > 0.) { float l = dot(c, vec3(.3, .55, .15)); c = mix(c, hue * (l * 1.25 + .01) + c * .16, mood * (1. - .55 * smoothstep(.75, 1.6, max(c.r, max(c.g, c.b))))); }
  vec3 over = max(c - .82, 0.); c = min(c, .82) + .18 * (1. - exp(-over / .3));
  c = max(vec3(0.), mix(vec3(dot(c, vec3(.2126, .7152, .0722))), c, 1.08));
  vec2 e = (uv - .5) * 1.25; float rim = dot(e, e) * 1.5; c *= 1. - vignette * smoothstep(.25, 1.05, rim);
  c = mix(c, vec3(.42, .02, .03), danger * .6 * smoothstep(.22, 1., rim));
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c));
  color = vec4(c + (fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(.0671, .00584)))) - .5) / 255., 1.);
}`;

/** Draws scenes with soft shadows, edges smoothed by multisampling, ambient occlusion and a glow for bright effects.
 *  It watches how long the graphics chip needs and drops the expensive steps on devices that cannot keep up. */
export class Pipeline {
  readonly gl: WebGLRenderer;
  private step: number;
  /** Called after the quality changed by itself. */
  onTier: (() => void) | null = null;
  private W = 1; private H = 1;
  private main: WebGLRenderTarget | null = null; private half: WebGLRenderTarget[] = []; private glow: WebGLRenderTarget[] = [];
  private quad = new Mesh(new PlaneGeometry(2, 2)); private stage = new Scene(); private flat = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private passes = new Map<string, RawShaderMaterial>();
  private timer: { ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null; open: WebGLQuery[]; seen: number[]; skip: number };

  constructor(canvas: HTMLCanvasElement) {
    this.gl = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    const small = matchMedia('(pointer: coarse)').matches;
    this.step = Math.max(settled, small ? 2 : 0);
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = PCFShadowMap;
    this.gl.info.autoReset = false;
    this.gl.shadowMap.autoUpdate = false;
    this.quad.frustumCulled = false; this.stage.add(this.quad);
    this.timer = { ext: this.gl.getContext().getExtension('EXT_disjoint_timer_query_webgl2') as never, open: [], seen: [], skip: 50 };
  }
  get tier(): Tier { return STEPS[this.step][0]; }
  get shadowSize(): number { return [1024, 1536, 2048][this.tier]; }
  size(w: number, h: number): void {
    const k = dpr() * STEPS[this.step][1];
    this.gl.setPixelRatio(k); this.gl.setSize(w, h, false);
    const W = Math.max(2, Math.floor(w * k)), H = Math.max(2, Math.floor(h * k));
    if (W === this.W && H === this.H && this.main) return;
    this.W = W; this.H = H;
    this.free();
    const depth = new DepthTexture(W, H);
    this.main = new WebGLRenderTarget(W, H, { samples: this.tier ? 4 : 2, type: HalfFloatType, depthTexture: depth });
    const target = (d: number, ao = false) => new WebGLRenderTarget(Math.max(1, W >> d), Math.max(1, H >> d), { type: HalfFloatType, format: ao ? RGFormat : undefined, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
    if (this.tier === 2) this.half = [target(1, true), target(1, true)];
    if (this.tier) this.glow = [target(2), target(2), target(4), target(4)];
  }
  private pass(name: string, frag: string, map: Texture, to: WebGLRenderTarget | null, more: Record<string, unknown> = {}): void {
    let m = this.passes.get(name);
    if (!m) { m = new RawShaderMaterial({ glslVersion: GLSL3, vertexShader: VERT, fragmentShader: frag, uniforms: { map: { value: null }, texel: { value: new Vector2() } }, depthTest: false, depthWrite: false, blending: NoBlending }); this.passes.set(name, m); }
    const set = (k: string, v: unknown) => { const u = m.uniforms as Record<string, IUniform>; (u[k] ??= { value: null }).value = v; };
    const { width, height } = map.image as { width: number; height: number };
    set('map', map); (m.uniforms.texel.value as Vector2).set(1 / width, 1 / height);
    for (const k in more) set(k, more[k]);
    this.quad.material = m;
    this.gl.setRenderTarget(to);
    this.gl.render(this.stage, this.flat);
  }
  /** `front` is drawn on top without ambient occlusion or glow, for cards in the hand. */
  render(scene: Scene, camera: PerspectiveCamera, front: { scene: Scene; camera: PerspectiveCamera } | null = null, vignette = 0.3): void {
    const { gl, main } = this;
    if (!main) return;
    gl.info.reset();
    this.clock(true);
    HALF_HEIGHT.value = main.height / 2;
    // Shadows follow every second frame where the graphics chip is weak; the eye does not notice.
    this.beat++; if (this.tier === 2 || scene !== this.drawn || this.beat % 2) gl.shadowMap.needsUpdate = true;
    this.drawn = scene;
    gl.setRenderTarget(main); gl.render(scene, camera);
    if (this.half.length) {
      const [a, b] = this.half;
      this.pass('ao', OCCLUSION, main.depthTexture!, a, { proj: camera.projectionMatrix, unproj: (this.inverse ??= new Matrix4()).copy(camera.projectionMatrixInverse), reach: 3.4 });
      this.pass('smooth', SMOOTH, a.texture, b, { dir: new Vector2(1, 0) }); this.pass('smooth', SMOOTH, b.texture, a, { dir: new Vector2(0, 1) });
    }
    if (this.glow.length) {
      const [a, b, c, d] = this.glow, x = new Vector2(1, 0), y = new Vector2(0, 1);
      this.pass('bright', BRIGHT, main.texture, a);
      this.pass('blur', BLUR, a.texture, b, { dir: x }); this.pass('blur', BLUR, b.texture, a, { dir: y });
      this.pass('blur', BLUR, a.texture, c, { dir: x }); this.pass('blur', BLUR, c.texture, d, { dir: y }); this.pass('blur', BLUR, d.texture, c, { dir: x }); this.pass('blur', BLUR, c.texture, d, { dir: y });
    }
    this.pass('finish', FINISH, main.texture, null, { shade: this.half[0]?.texture ?? null, glow1: this.glow[0]?.texture ?? null, glow2: this.glow[3]?.texture ?? null, ao: this.half.length ? 0.85 : 0, bloom: this.glow.length ? 1 : 0, vignette, mood: this.mood, hue: this.hue, danger: this.danger });
    if (front) { gl.autoClear = false; gl.clearDepth(); gl.render(front.scene, front.camera); gl.autoClear = true; }
    this.clock(false);
  }
  /** Coloured light over the whole picture, 0 to 1. */
  mood = 0;
  /** Red closing in from the edges while the player is nearly beaten, 0 to 1. */
  danger = 0; readonly hue = new Color('#ff5a2a');
  private beat = 0; private drawn: Scene | null = null;
  private inverse: Matrix4 | null = null;
  /** Graphics time of a few recent frames in milliseconds, where the browser reveals it. */
  get cost(): number { const s = [...this.timer.seen].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; }
  private asking = false;
  /** Backup for browsers that do not reveal graphics time: how far apart frames come while the scene runs at full speed. */
  private gaps: number[] = []; private before = 0;
  private pace(): void {
    const now = performance.now(), gap = now - this.before; this.before = now;
    if (this.timer.seen.length || !this.tier || gap > 90 || document.hidden) return; // long gaps are pauses, not slowness
    this.gaps.push(gap);
    if (this.gaps.length < 150) return;
    const mid = this.gaps.sort((a, b) => a - b)[75]; this.gaps = [];
    if (mid > 27) this.lower();
  }
  private clock(start: boolean): void {
    if (start) this.pace();
    const { ext, open, seen } = this.timer, gl = this.gl.getContext() as WebGL2RenderingContext;
    if (!ext) return;
    if (!start) { if (this.asking) gl.endQuery(ext.TIME_ELAPSED_EXT); this.asking = false; return; }
    while (open.length && gl.getQueryParameter(open[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = open.shift()!;
      if (this.timer.skip > 0) this.timer.skip--; // the first frames still prepare shaders
      else if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) { seen.push(Number(gl.getQueryParameter(q, gl.QUERY_RESULT)) / 1e6); if (seen.length > 60) seen.shift(); }
      gl.deleteQuery(q);
    }
    if (open.length < 4) { const q = gl.createQuery(); if (q) { gl.beginQuery(ext.TIME_ELAPSED_EXT, q); open.push(q); this.asking = true; } }
    if (seen.length === 60 && this.cost > 14.5) { seen.length = 0; this.timer.skip = 20; this.lower(); }
  }
  /** One step down in quality. */
  lower(): void { if (this.step >= STEPS.length - 1) return; settled = ++this.step; this.W = 0; this.onTier?.(); }
  private free(): void { for (const t of [this.main, ...this.half, ...this.glow]) { t?.depthTexture?.dispose(); t?.dispose(); } this.main = null; this.half = []; this.glow = []; }
  dispose(): void {
    this.free();
    for (const m of this.passes.values()) m.dispose();
    this.quad.geometry.dispose();
    this.gl.dispose(); this.gl.forceContextLoss();
  }
}
