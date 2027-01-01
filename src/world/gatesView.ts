import { AdditiveBlending, Color, DoubleSide, Group, Mesh, PlaneGeometry, ShaderMaterial, TorusGeometry, Vector3 } from 'three';
import { damp } from '../core/math';
import type { Gate } from '../missions/gates';
import { atmosphere } from '../render/atmosphere';

const COLORS = {
  ahead: new Color(0.06, 0.32, 0.4),
  next: new Color(0.25, 1.5, 1.7),
  passed: new Color(0.3, 2.2, 0.7),
  missed: new Color(2.2, 0.25, 0.12),
};

/** Holographic ring with a faint rotating pattern inside. */
export class GateView {
  readonly root = new Group();
  private readonly material: ShaderMaterial;
  private readonly color = COLORS.ahead.clone();
  private fade = 1;
  private done: boolean | null = null;

  constructor(gate: Gate) {
    this.material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: AdditiveBlending,
      uniforms: { uTime: atmosphere.uTime, uColor: { value: this.color }, uFade: { value: 1 } },
      vertexShader: /* glsl */ `
        varying vec2 vPlan;
        varying float vDist;
        void main() {
          vPlan = position.xy;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vDist = length(mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vPlan;
        varying float vDist;
        uniform float uTime, uFade;
        uniform vec3 uColor;
        void main() {
          float r = length(vPlan);
          float a = atan(vPlan.y, vPlan.x);
          float edge = smoothstep(0.93, 0.97, r) * (1.0 - smoothstep(1.03, 1.08, r));
          float ticks = step(0.5, fract(a * 36.0 / 6.2832)) * smoothstep(0.84, 0.86, r) * (1.0 - smoothstep(0.9, 0.92, r));
          float arcs = step(0.35, fract(a * 3.0 / 6.2832 + uTime * 0.12)) * smoothstep(0.76, 0.77, r) * (1.0 - smoothstep(0.78, 0.79, r));
          float scan = (0.5 + 0.5 * sin(r * 46.0 - uTime * 5.0)) * 0.05 * smoothstep(1.0, 0.3, r) * step(r, 1.0);
          float halo = exp(-abs(r - 1.0) * 16.0) * 0.5;
          float a_ = edge * 1.5 + ticks * 0.5 + arcs * 0.5 + scan + halo;
          gl_FragColor = vec4(uColor * a_ * uFade * smoothstep(20.0, 160.0, vDist), 1.0);
        }`,
    });
    const plane = new Mesh(new PlaneGeometry(2.5, 2.5), this.material);
    const torus = new Mesh(new TorusGeometry(1, 0.018, 8, 96), this.material);
    this.root.add(plane, torus);
    this.root.scale.setScalar(gate.radius);
    this.root.position.copy(gate.pos);
    this.root.lookAt(new Vector3().copy(gate.pos).add(gate.normal));
    this.root.renderOrder = 9;
  }

  update(state: 'ahead' | 'next' | 'passed' | 'missed', dt: number): void {
    if (state === 'passed' || state === 'missed') {
      this.done ??= state === 'passed';
      this.color.copy(this.done ? COLORS.passed : COLORS.missed);
      this.fade = damp(this.fade, 0, 1.6, dt);
    } else {
      this.color.lerp(COLORS[state], 1 - Math.exp(-5 * dt));
    }
    this.material.uniforms.uFade.value = this.fade;
    this.root.visible = this.fade > 0.02;
  }
}
